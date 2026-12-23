/**
 * Zgody na dostęp serwisowy zespołu Monorise (ADR-0040, ADR-0119, MonoriseCore#220).
 * Zgoda działa tylko przy stanie `ACTIVE` i przed `expiresAt` według zegara bazy. Pętla w tle dopisuje jedynie stan
 * `EXPIRED` i wpis w dzienniku, więc jej opóźnienie nie przedłuża dostępu.
 */
import type {
  ApiErrorBody,
  CreateSupportAccessGrant,
  ErrorCode,
  OrganizationStatus,
  SupportAccessEntry,
  SupportAccessGrant,
  SupportAccessPerson,
  SupportAccessStatus,
} from "@core/contracts";
import {
  createSupportTicket,
  deleteSupportUsers,
  listExpiredSupportAccess,
  SUPPORT_ENTRY_MAX_MS,
  SUPPORT_TICKET_TTL_MS,
  supportEntryClaims,
  uuidv7,
  withOrganization,
  type Prisma,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { permissionSnapshotSchema, type PermissionSnapshot } from "@monorise-team/permissions";
import { writeOperatorAudit, type Operator } from "./audit.js";
import type { ProductSnapshotTarget } from "./authorization.js";
import { formatWarsawDateTime, polishList, readDbNow } from "./data-exports.js";
import { queueOwnerNotification } from "./notifications.js";
import { startWorkerLoop } from "./worker-loop.js";

export const HOUR_MS = 60 * 60 * 1000;

/** Strona „Dostęp serwisowy” w Portalu. */
export const PORTAL_SUPPORT_ACCESS_PATH = "/settings/support-access";

export const SUPPORT_ACCESS_RESOURCE_TYPE = "support_access_grant";

export class SupportAccessError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422,
    readonly code: ErrorCode,
    message: string,
    readonly details: ApiErrorBody["details"] = [],
  ) {
    super(message);
  }
}

const GRANT_INCLUDE = {
  products: { include: { product: { select: { key: true, name: true } } } },
  emergencyRequest: { select: { requestedByOperatorName: true, decidedByOperatorName: true } },
} satisfies Prisma.SupportAccessGrantInclude;

type GrantRow = Prisma.SupportAccessGrantGetPayload<{ include: typeof GRANT_INCLUDE }>;

/** Stan zgody w chwili `now`: po terminie jest wygasła, nawet jeśli baza ma jeszcze `ACTIVE`. */
export function effectiveSupportAccessStatus(
  grant: { status: SupportAccessStatus; expiresAt: Date },
  now: Date,
): SupportAccessStatus {
  return grant.status === "ACTIVE" && grant.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : grant.status;
}

async function serializeGrants(tx: Tx, rows: readonly GrantRow[], now: Date): Promise<SupportAccessGrant[]> {
  const accountIds = rows
    .flatMap((row) => [row.grantedByAccountId, row.revokedByAccountId])
    .filter((id): id is string => id !== null);
  const accounts = await tx.account.findMany({
    where: { id: { in: [...new Set(accountIds)] } },
    select: { id: true, employee: { select: { firstName: true, lastName: true } } },
  });
  const names = new Map(
    accounts.map(({ id, employee }) => [id, `${employee.firstName} ${employee.lastName}`.trim() || null]),
  );
  const person = (accountId: string | null): SupportAccessPerson | null =>
    accountId === null ? null : { accountId, name: names.get(accountId) ?? null };

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: effectiveSupportAccessStatus(row, now),
    products: row.products
      .map(({ product }) => ({ key: product.key, name: product.name }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    reason: row.reason,
    startsAt: row.startsAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    grantedBy: person(row.grantedByAccountId),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    revokedBy: person(row.revokedByAccountId),
    revokedByOperator: row.revokedByOperatorName,
    emergency: row.emergencyRequest && {
      requestedBy: row.emergencyRequest.requestedByOperatorName,
      approvedBy: row.emergencyRequest.decidedByOperatorName ?? "",
    },
  }));
}

/** Dostęp firmy do aplikacji, który działa w chwili `now`. */
export const activeEntitlement = (organizationId: string, now: Date) =>
  ({
    organizationId,
    status: "ACTIVE",
    startsAt: { lte: now },
    OR: [{ endsAt: null }, { endsAt: { gt: now } }],
  }) satisfies Prisma.EntitlementWhereInput;

/** Aplikacje z listy, do których firma ma teraz dostęp; pozostałe kończą się błędem z nazwą pola. */
export async function entitledProducts(
  tx: Tx,
  organizationId: string,
  keys: readonly string[],
  now: Date,
): Promise<{ id: string; key: string; name: string }[]> {
  const products = await tx.product.findMany({
    where: {
      key: { in: [...keys] },
      entitlements: { some: activeEntitlement(organizationId, now) },
    },
    select: { id: true, key: true, name: true },
    orderBy: { key: "asc" },
  });
  const found = new Set(products.map(({ key }) => key));
  const details = keys.flatMap((key, index) =>
    found.has(key) ? [] : [{ field: `products.${index}`, message: `Firma nie ma dostępu do aplikacji „${key}”` }],
  );
  if (details.length > 0) throw new SupportAccessError(422, "VALIDATION_FAILED", "Niepoprawne dane", details);
  return products;
}

/** Udziela zgody i wysyła Ownerowi potwierdzenie. Powód zostaje tylko przy zgodzie. */
export async function createSupportAccessGrant(
  tx: Tx,
  input: CreateSupportAccessGrant & { organizationId: string; accountId: string; now?: Date | undefined },
  hooks: {
    audit: (entry: { grantId: string; products: string[]; expiresAt: string }) => Promise<void>;
  },
): Promise<SupportAccessGrant> {
  const { organizationId, accountId } = input;
  const now = input.now ?? (await readDbNow(tx));
  const products = await entitledProducts(tx, organizationId, input.products, now);
  const expiresAt = new Date(now.getTime() + input.durationHours * HOUR_MS);
  const grantId = uuidv7(now.getTime());

  await tx.supportAccessGrant.create({
    data: {
      id: grantId,
      organizationId,
      reason: input.reason ?? null,
      grantedByAccountId: accountId,
      startsAt: now,
      expiresAt,
      createdAt: now,
    },
  });
  await tx.supportAccessGrantProduct.createMany({
    data: products.map(({ id }) => ({ organizationId, grantId, productId: id })),
  });
  await hooks.audit({ grantId, products: products.map(({ key }) => key), expiresAt: expiresAt.toISOString() });

  const names = polishList(products.map(({ name }) => name));
  await queueOwnerNotification(tx, {
    organizationId,
    category: "security",
    portalPath: PORTAL_SUPPORT_ACCESS_PATH,
    title: `Zespół Monorise ma dostęp serwisowy do ${names}`,
    body:
      `Do ${formatWarsawDateTime(expiresAt)} zespół Monorise może oglądać dane Twojej firmy w ${names}. ` +
      "Nie może niczego zmienić, a każde wejście zapisujemy w dzienniku firmy.\n\n" +
      "Dostęp możesz odwołać w każdej chwili w Panelu firmy. Jeśli to nie Ty go udzielasz, odwołaj go i zmień hasło.",
    now,
  });

  const row = await tx.supportAccessGrant.findUniqueOrThrow({ where: { id: grantId }, include: GRANT_INCLUDE });
  return (await serializeGrants(tx, [row], now))[0]!;
}

/** Operatorzy nie wchodzą do firmy wstrzymanej ani usuniętej. */
export function assertSupportableOrganization(organization: { status: OrganizationStatus }): void {
  if (organization.status === "SUSPENDED" || organization.status === "DELETED") {
    throw new SupportAccessError(409, "CONFLICT", "Firma jest wstrzymana albo usunięta");
  }
}

/**
 * Wejście operatora do jednej aplikacji ze zgody: jednorazowy bilet dla MonoriseAdmin. W tej samej transakcji
 * powstaje wpis w dzienniku firmy, a przy pierwszym wejściu e-mail do Ownera, więc nikt nie wejdzie bez śladu.
 */
export async function createSupportAccessEntry(
  tx: Tx,
  input: { organizationId: string; grantId: string; product: string; operator: Operator; requestId: string },
): Promise<SupportAccessEntry> {
  const { organizationId, grantId, operator } = input;
  // Blokada zgody: odwołanie czeka na zapis wejścia, a dwa wejścia naraz wyślą jeden e-mail
  await tx.$queryRaw`SELECT "id" FROM "public"."support_access_grants" WHERE "id" = ${grantId}::uuid FOR UPDATE`;
  const now = await readDbNow(tx);
  const grant = await tx.supportAccessGrant.findUnique({
    where: { id: grantId },
    include: { ...GRANT_INCLUDE, organization: { select: { status: true } } },
  });
  if (!grant) throw new SupportAccessError(404, "NOT_FOUND", "Nie znaleziono zgody na dostęp serwisowy");
  if (effectiveSupportAccessStatus(grant, now) !== "ACTIVE") {
    throw new SupportAccessError(409, "CONFLICT", "Ta zgoda już nie działa");
  }
  assertSupportableOrganization(grant.organization);
  const granted = grant.products.find(({ product }) => product.key === input.product);
  const usable =
    granted &&
    (await tx.entitlement.count({
      where: { productId: granted.productId, ...activeEntitlement(organizationId, now) },
    })) > 0;
  if (!usable) {
    throw new SupportAccessError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "product", message: "Zgoda nie obejmuje tej aplikacji albo firma nie ma już do niej dostępu" },
    ]);
  }

  const isFirst = (await tx.supportAccessEntry.count({ where: { organizationId, grantId } })) === 0;
  const { ticket, ticketHash } = createSupportTicket();
  const ticketExpiresAt = new Date(now.getTime() + SUPPORT_TICKET_TTL_MS);
  const id = uuidv7(now.getTime());
  await tx.supportAccessEntry.create({
    data: {
      id,
      organizationId,
      grantId,
      productId: granted.productId,
      operatorId: operator.id,
      operatorName: operator.name,
      ticketHash,
      ticketExpiresAt,
      createdAt: now,
    },
  });
  await writeOperatorAudit(tx, input, {
    action: "support_access.entered",
    resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
    resourceId: grantId,
    metadata: { product: input.product, entryId: id },
    supportAccessGrantId: grantId,
  });
  if (isFirst) {
    const application = granted.product.name;
    await queueOwnerNotification(tx, {
      organizationId,
      category: "security",
      portalPath: PORTAL_SUPPORT_ACCESS_PATH,
      title: `Zespół Monorise wszedł do ${application}`,
      body:
        `${operator.name} z zespołu Monorise korzysta z dostępu ` +
        `${grant.kind === "EMERGENCY" ? "awaryjnego" : "serwisowego"} i ogląda dane Twojej firmy w ` +
        `${application}. Nie może niczego zmienić, a dostęp kończy się ${formatWarsawDateTime(grant.expiresAt)}.\n\n` +
        "O kolejnych wejściach nie wysyłamy e-maili: wszystkie są w dzienniku firmy." +
        (grant.kind === "EMERGENCY" ? "" : " Dostęp możesz odwołać w każdej chwili w Panelu firmy."),
      now,
    });
  }
  return {
    id,
    ticket,
    ticketExpiresAt: ticketExpiresAt.toISOString(),
    accessExpiresAt: new Date(Math.min(grant.expiresAt.getTime(), now.getTime() + SUPPORT_ENTRY_MAX_MS)).toISOString(),
  };
}

/**
 * Migawka osoby wsparcia: uprawnienia aplikacji oznaczone `support`, w zakresie całej firmy i najdłużej do końca
 * zgody. Gdy zgoda już nie działa albo pyta inna aplikacja, jest pusta jak dla konta bez dostępu. `null` znaczy, że
 * w tej firmie nie ma takiego wejścia.
 */
export async function loadSupportSnapshot(
  tx: Tx,
  { entryId, product }: { entryId: string; product: ProductSnapshotTarget },
): Promise<PermissionSnapshot | null> {
  const entry = await tx.supportAccessEntry.findUnique({ where: { id: entryId }, select: { organizationId: true } });
  if (!entry) return null;
  const claims = await supportEntryClaims(tx, entryId);
  const validUntil = claims?.productId === product.id ? claims.expiresAt.toISOString() : null;
  const permissions =
    validUntil === null
      ? []
      : await tx.permission.findMany({
          where: { productId: product.id, supportAccess: true, deprecatedAt: null },
          select: { key: true },
          orderBy: { key: "asc" },
        });
  return permissionSnapshotSchema.parse({
    accountId: entryId,
    organizationId: entry.organizationId,
    authzRevision: 0,
    isOwner: false,
    products: validUntil === null ? [] : [product.key],
    grants: permissions.map(({ key }) => ({ permission: key, scope: { type: "ORGANIZATION" }, validUntil })),
    units: await tx.organizationUnit.findMany({ select: { id: true, parentId: true } }),
  });
}

/** Wskazane zgody firmy od najnowszych. */
export async function getSupportAccessGrants(tx: Tx, ids: readonly string[]): Promise<SupportAccessGrant[]> {
  const rows = await tx.supportAccessGrant.findMany({
    where: { id: { in: [...ids] } },
    include: GRANT_INCLUDE,
    orderBy: { id: "desc" },
  });
  return serializeGrants(tx, rows, await readDbNow(tx));
}

/** Zgody firmy od najnowszych. */
export async function listSupportAccessGrants(
  tx: Tx,
  query: { afterId?: string | undefined; take: number; now?: Date | undefined },
): Promise<SupportAccessGrant[]> {
  const rows = await tx.supportAccessGrant.findMany({
    where: query.afterId ? { id: { lt: query.afterId } } : {},
    include: GRANT_INCLUDE,
    orderBy: { id: "desc" },
    take: query.take,
  });
  return serializeGrants(tx, rows, query.now ?? (await readDbNow(tx)));
}

/**
 * Kończy działającą zgodę przed terminem: Owner odwołuje swoją, a operator także dostęp awaryjny. Jedna zmiana
 * warunkowa rozstrzyga wyścig z wygaśnięciem i drugim odwołaniem.
 */
export async function revokeSupportAccessGrant(
  tx: Tx,
  input: {
    organizationId: string;
    grantId: string;
    by: { accountId: string } | { operator: Operator };
    now?: Date | undefined;
  },
  hooks: { audit: () => Promise<void> },
): Promise<void> {
  const { by } = input;
  const now = input.now ?? (await readDbNow(tx));
  const { count } = await tx.supportAccessGrant.updateMany({
    where: {
      id: input.grantId,
      status: "ACTIVE",
      expiresAt: { gt: now },
      ...("accountId" in by ? { kind: "CONSENT" as const } : {}),
    },
    data: {
      status: "REVOKED",
      revokedAt: now,
      ...("accountId" in by
        ? { revokedByAccountId: by.accountId }
        : { revokedByOperatorId: by.operator.id, revokedByOperatorName: by.operator.name }),
    },
  });
  if (count === 1) {
    await deleteSupportUsers(tx, { organizationId: input.organizationId, grantId: input.grantId });
    return hooks.audit();
  }
  const grant = await tx.supportAccessGrant.findUnique({ where: { id: input.grantId } });
  if (!grant) throw new SupportAccessError(404, "NOT_FOUND", "Nie znaleziono zgody na dostęp serwisowy");
  throw new SupportAccessError(
    409,
    "CONFLICT",
    effectiveSupportAccessStatus(grant, now) === "ACTIVE"
      ? "Dostępu awaryjnego nie można odwołać. Skończy się sam."
      : "Ta zgoda już nie działa",
  );
}

/** Zapisuje wygaśnięcie zgody i wpis w dzienniku; `false`, gdy ktoś zrobił to wcześniej albo zgoda jeszcze trwa. */
export async function expireSupportAccessGrant(
  db: PrismaClient,
  input: { organizationId: string; grantId: string; now?: Date | undefined },
): Promise<boolean> {
  const { organizationId, grantId } = input;
  return withOrganization(db, organizationId, async (tx) => {
    const now = input.now ?? (await readDbNow(tx));
    const { count } = await tx.supportAccessGrant.updateMany({
      where: { id: grantId, status: "ACTIVE", expiresAt: { lte: now } },
      data: { status: "EXPIRED" },
    });
    if (count === 0) return false;
    await deleteSupportUsers(tx, { organizationId, grantId });
    await tx.auditLog.create({
      data: {
        id: uuidv7(),
        organizationId,
        actorType: "SYSTEM",
        action: "support_access.expired",
        resourceType: SUPPORT_ACCESS_RESOURCE_TYPE,
        resourceId: grantId,
        metadata: {},
        supportAccessGrantId: grantId,
      },
    });
    return true;
  });
}

export interface SupportAccessWorkerOptions {
  db: PrismaClient;
  intervalMs: number;
  onError?: ((error: unknown, target?: { organizationId: string; grantId: string }) => void) | undefined;
}

/** Jeden przebieg: błąd jednej zgody nie zatrzymuje pozostałych. */
export async function expireSupportAccessGrants({
  db,
  onError,
}: Omit<SupportAccessWorkerOptions, "intervalMs">): Promise<void> {
  for (const target of await listExpiredSupportAccess(db)) {
    try {
      await expireSupportAccessGrant(db, target);
    } catch (error) {
      onError?.(error, target);
    }
  }
}

export function startSupportAccessWorker(options: SupportAccessWorkerOptions): () => Promise<void> {
  return startWorkerLoop({
    intervalMs: options.intervalMs,
    run: () => expireSupportAccessGrants(options),
    onError: (error) => options.onError?.(error),
  });
}
