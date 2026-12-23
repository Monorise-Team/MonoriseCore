/**
 * Zlecenia danych (ADR-0120): usunięcie danych osoby i potwierdzenia produktów. Core od razu czyści dane osoby
 * u siebie i wysyła zdarzenie `organization.employee.anonymized`, a każdy produkt firmy robi swoją część i ją
 * potwierdza. Usunięcie całej firmy (`organization-deletion.ts`) korzysta z tych samych potwierdzeń.
 */
import {
  HR_PRODUCT_KEY,
  organizationAccountDeactivated,
  organizationAppAccessRevoked,
  organizationEmployeeAnonymized,
  organizationUnitMemberRemoved,
  type ApiErrorBody,
  type CompleteDataRequest,
  type DataRequest,
  type DataRequestKind,
  type DataRequestProduct,
  type ErrorCode,
} from "@core/contracts";
import { Prisma, resetAccountMfa, uuidv7, type Tx } from "@core/db";
import { bumpAuthzRevisions, emitCoreEvent } from "./outbox.js";

/** Tyle samo czasu po końcu dostępu kanał zdarzeń doręcza zdarzenia końca życia (`product_event_feed`, ADR-0105). */
const LIFECYCLE_EVENTS_AFTER_ACCESS_MS = 90 * 24 * 60 * 60 * 1000;

const NOTIFICATION_TITLE_MAX = 200;
const NOTIFICATION_BODY_MAX = 4000;
const REMOVED_CONTENT = "Treść usunięta";

export class DataRequestError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: ErrorCode,
    message: string,
    readonly details: ApiErrorBody["details"] = [],
  ) {
    super(message);
  }
}

/**
 * Blokuje wiersz pracownika do końca transakcji. Każda zmiana danych pracownika bierze ją przed odczytem, żeby
 * równoległa zmiana (np. z HiraHR) nie zapisała z powrotem usuniętego imienia i nazwiska.
 */
export async function lockEmployee(tx: Tx, employeeId: string): Promise<void> {
  await tx.$executeRaw`SELECT "id" FROM "public"."employees" WHERE "id" = ${employeeId}::uuid FOR UPDATE`;
}

/** Wpisane potwierdzenie nie musi mieć tych samych odstępów ani wielkości liter. */
export function normalizeName(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pl");
}

/** Produkty, którym kanał zdarzeń doręczy zlecenie: dostęp aktywny albo zakończony w ostatnich 90 dniach. */
export async function productsToNotify(
  tx: Tx,
  organizationId: string,
  now: Date,
): Promise<{ id: string; key: string; active: boolean }[]> {
  const entitlements = await tx.entitlement.findMany({
    where: { organizationId, startsAt: { lte: now } },
    select: { status: true, endsAt: true, updatedAt: true, product: { select: { id: true, key: true } } },
  });
  const products = new Map<string, { id: string; key: string; active: boolean }>();
  for (const { status, endsAt, updatedAt, product } of entitlements) {
    const active = status === "ACTIVE" && (endsAt === null || endsAt > now);
    const endedAt = endsAt ?? updatedAt;
    if (!active && endedAt.getTime() <= now.getTime() - LIFECYCLE_EVENTS_AFTER_ACCESS_MS) continue;
    products.set(product.id, { ...product, active: active || (products.get(product.id)?.active ?? false) });
  }
  return [...products.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Wszystkie produkty, z których firma kiedykolwiek korzystała. Po końcu umowy eksport i usunięcie muszą objąć także
 * aplikację wyłączoną rok wcześniej, bo jej dane nadal tam są.
 */
export async function productsEverUsed(tx: Tx, organizationId: string): Promise<{ id: string; key: string }[]> {
  return tx.product.findMany({
    where: { entitlements: { some: { organizationId } } },
    select: { id: true, key: true },
    orderBy: { key: "asc" },
  });
}

/** Kolejny numer „Usunięta osoba #N” w firmie; blokada do końca transakcji, żeby numer się nie powtórzył. */
async function nextAnonymizedNumber(tx: Tx, organizationId: string): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('employee_anonymization:' || ${organizationId}::uuid::text, 0))`;
  const { _max: max } = await tx.employee.aggregate({ _max: { anonymizedNumber: true }, where: { organizationId } });
  return (max.anonymizedNumber ?? 0) + 1;
}

/**
 * Czyści konto logowania. Wiersz konta zostaje bez danych osobowych i bez możliwości zalogowania, bo dziennik i produkty
 * rozpoznają po jego identyfikatorze autora, a adres e-mail można od razu zaprosić od nowa.
 */
async function clearAccount(
  tx: Tx,
  input: { organizationId: string; employeeId: string; accountId: string; displayName: string; now: Date },
): Promise<void> {
  const { organizationId, employeeId, accountId, displayName, now } = input;
  const placeholderEmail = `usunieta-osoba-${accountId}@anonymized.invalid`;

  const invitations = await tx.invitation.findMany({ where: { accountId }, select: { id: true } });
  const notifications = await tx.notification.findMany({
    where: { recipientAccountId: accountId },
    select: { id: true },
  });
  await tx.invitation.updateMany({ where: { accountId, status: "PENDING" }, data: { status: "REVOKED" } });
  await tx.invitation.updateMany({
    where: { accountId },
    data: { email: placeholderEmail, normalizedEmail: placeholderEmail },
  });
  await tx.notification.updateMany({
    where: { recipientAccountId: accountId },
    data: { title: REMOVED_CONTENT, body: REMOVED_CONTENT, actionUrl: null, pushBody: null, pushPath: null },
  });
  // Serwer pocztowy potrafi podać adres odbiorcy w treści błędu
  await tx.mailOutbox.updateMany({
    where: {
      OR: [
        { invitationId: { in: invitations.map(({ id }) => id) } },
        { notificationId: { in: notifications.map(({ id }) => id) } },
      ],
    },
    data: { lastError: null },
  });

  await resetAccountMfa(tx, accountId);
  await tx.authCredential.deleteMany({ where: { userId: accountId } });
  await tx.authOAuthConsent.deleteMany({ where: { userId: accountId } });
  await tx.authVerification.deleteMany({ where: { value: accountId } });
  await tx.authUser.update({
    where: { id: accountId },
    data: { name: displayName, email: placeholderEmail, emailVerified: false, image: null },
  });

  const revokedAccess = await tx.appAccess.updateManyAndReturn({
    where: { accountId, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt: now },
    select: { productId: true },
  });
  await tx.roleAssignment.deleteMany({ where: { accountId } });
  await tx.notificationPreference.deleteMany({ where: { accountId } });

  const { status: previousStatus } = await tx.account.findUniqueOrThrow({
    where: { id: accountId },
    select: { status: true },
  });
  await tx.account.update({
    where: { id: accountId },
    data: {
      email: placeholderEmail,
      normalizedEmail: placeholderEmail,
      lastLoginAt: null,
      status: "DEACTIVATED",
      ...(previousStatus === "DEACTIVATED" ? {} : { deactivatedAt: now }),
    },
  });

  const [revision] = await bumpAuthzRevisions(tx, organizationId, { id: accountId });
  if (!revision) return;
  const target = {
    organizationId,
    resourceType: "account",
    resourceId: accountId,
    resourceVersion: revision.authzRevision,
  } as const;
  const products = await tx.product.findMany({
    where: { id: { in: revokedAccess.map(({ productId }) => productId) } },
    select: { key: true },
  });
  for (const { key } of products) {
    await emitCoreEvent(tx, organizationAppAccessRevoked, target, {
      productKey: key,
      authzRevision: revision.authzRevision,
    });
  }
  if (previousStatus !== "DEACTIVATED") {
    await emitCoreEvent(tx, organizationAccountDeactivated, target, {
      employeeId,
      authzRevision: revision.authzRevision,
    });
  }
}

/** Wypisuje osobę ze wszystkich jednostek, z tymi samymi zdarzeniami co ręczne usunięcie z jednostki. */
async function leaveUnits(tx: Tx, organizationId: string, employeeId: string): Promise<void> {
  const memberships = await tx.unitMembership.findMany({
    where: { employeeId },
    select: { id: true, unitId: true, role: true },
    orderBy: { unitId: "asc" },
  });
  for (const membership of memberships) {
    await tx.unitMembership.delete({ where: { id: membership.id } });
    const unit = await tx.organizationUnit.update({
      where: { id: membership.unitId },
      data: { version: { increment: 1 } },
      select: { version: true },
    });
    await emitCoreEvent(
      tx,
      organizationUnitMemberRemoved,
      { organizationId, resourceType: "unit", resourceId: membership.unitId, resourceVersion: unit.version },
      { employeeId, role: membership.role },
    );
  }
}

/** Zamienia imię i nazwisko w treści dawnych powiadomień innych osób, np. „Jan Kowalski przypisał Ci zadanie”. */
async function replaceNameInNotifications(
  tx: Tx,
  organizationId: string,
  fullName: string,
  displayName: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "public"."notifications"
    SET "title" = left(replace("title", ${fullName}, ${displayName}), ${NOTIFICATION_TITLE_MAX}),
        "body" = left(replace("body", ${fullName}, ${displayName}), ${NOTIFICATION_BODY_MAX})
    WHERE "organizationId" = ${organizationId}::uuid
      AND (strpos("title", ${fullName}) > 0 OR strpos("body", ${fullName}) > 0)`;
}

export interface AnonymizeEmployeeInput {
  organizationId: string;
  employeeId: string;
  confirmName: string;
  now: Date;
}

/**
 * Usuwa dane osoby w Core i zleca to samo produktom firmy. Uprawnienie sprawdza `authorize`, gdy wiadomo już, że
 * pracownik istnieje. Zwraca zlecenie; bez produktów jest od razu `COMPLETED`.
 */
export async function anonymizeEmployee(
  tx: Tx,
  input: AnonymizeEmployeeInput,
  hooks: {
    authorize: () => Promise<void>;
    lockAccount: (accountId: string) => Promise<void>;
    audit: (entry: { requestId: string; products: string[] }) => Promise<void>;
  },
): Promise<DataRequest> {
  const { organizationId, employeeId, now } = input;
  await lockEmployee(tx, employeeId);
  const employee = await tx.employee.findUnique({
    where: { id: employeeId },
    include: { account: { select: { id: true, invitations: { select: { id: true }, orderBy: { id: "asc" } } } } },
  });
  if (!employee) throw new DataRequestError(404, "NOT_FOUND", "Nie znaleziono pracownika");

  await hooks.authorize();

  if (employee.status === "ANONYMIZED") {
    throw new DataRequestError(409, "CONFLICT", "Dane tej osoby są już usunięte");
  }

  if (employee.account) {
    // Te same blokady co przyjęcie i ponowne wysłanie zaproszenia oraz wyłączenie i przywrócenie konta
    for (const { id } of employee.account.invitations) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('invitation:' || ${id}::uuid::text, 0))`;
    }
    await hooks.lockAccount(employee.account.id);
    const account = await tx.account.findUniqueOrThrow({
      where: { id: employee.account.id },
      select: { status: true },
    });
    const organization = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { ownerAccountId: true },
    });
    if (organization.ownerAccountId === employee.account.id) {
      throw new DataRequestError(409, "CONFLICT", "Nie można usunąć danych Ownera firmy");
    }
    if (account.status === "ACTIVE") {
      throw new DataRequestError(409, "CONFLICT", "Najpierw wyłącz konto tej osoby");
    }
  }

  const products = await productsToNotify(tx, organizationId, now);
  // Koniec zatrudnienia ustawia tylko HiraHR (ADR-0106), więc bez niego wystarczy brak aktywnego konta
  if (employee.status === "ACTIVE" && products.some(({ key, active }) => key === HR_PRODUCT_KEY && active)) {
    throw new DataRequestError(409, "CONFLICT", "Ta osoba nadal pracuje. Najpierw zakończ jej umowę w HiraHR");
  }

  const fullName = `${employee.firstName} ${employee.lastName}`;
  if (normalizeName(input.confirmName) !== normalizeName(fullName)) {
    throw new DataRequestError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "confirmName", message: "Wpisz dokładnie imię i nazwisko tej osoby" },
    ]);
  }

  const number = await nextAnonymizedNumber(tx, organizationId);
  const name = { firstName: "Usunięta osoba", lastName: `#${number}` };
  const displayName = `${name.firstName} ${name.lastName}`;

  if (employee.account) {
    await clearAccount(tx, { organizationId, employeeId, accountId: employee.account.id, displayName, now });
  }
  await leaveUnits(tx, organizationId, employeeId);
  await replaceNameInNotifications(tx, organizationId, fullName, displayName);
  const saved = await tx.employee.update({
    where: { id: employeeId },
    data: {
      ...name,
      workEmail: null,
      jobTitle: null,
      workSchedule: Prisma.DbNull,
      status: "ANONYMIZED",
      anonymizedAt: now,
      anonymizedNumber: number,
      version: { increment: 1 },
    },
    select: { version: true },
  });

  const requestId = uuidv7(now.getTime());
  await tx.dataRequest.create({
    data: {
      id: requestId,
      organizationId,
      kind: "PERSON_ANONYMIZATION",
      employeeId,
      createdAt: now,
      ...(products.length === 0 ? { status: "COMPLETED", completedAt: now } : {}),
    },
  });
  await tx.dataRequestPart.createMany({
    data: products.map(({ id }) => ({ id: uuidv7(), organizationId, requestId, productId: id })),
  });
  await emitCoreEvent(
    tx,
    organizationEmployeeAnonymized,
    { organizationId, resourceType: "employee", resourceId: employeeId, resourceVersion: saved.version },
    { requestId, accountId: employee.account?.id ?? null },
  );
  await hooks.audit({ requestId, products: products.map(({ key }) => key) });

  return loadDataRequest(tx, requestId);
}

const DATA_REQUEST_INCLUDE = {
  parts: { include: { product: { select: { key: true, name: true } } }, orderBy: { product: { key: "asc" } } },
} satisfies Prisma.DataRequestInclude;

type DataRequestRow = Prisma.DataRequestGetPayload<{ include: typeof DATA_REQUEST_INCLUDE }>;

function serializeDataRequest(row: DataRequestRow): DataRequest {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    employeeId: row.employeeId,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    products: row.parts.map((part) => ({
      product: part.product.key as DataRequestProduct["product"],
      name: part.product.name,
      status: part.status,
      completedAt: part.completedAt?.toISOString() ?? null,
      retention:
        part.retentionReason && part.retainedUntil
          ? { reason: part.retentionReason, until: part.retainedUntil.toISOString().slice(0, 10) }
          : null,
    })),
  };
}

async function loadDataRequest(tx: Tx, id: string): Promise<DataRequest> {
  return serializeDataRequest(await tx.dataRequest.findUniqueOrThrow({ where: { id }, include: DATA_REQUEST_INCLUDE }));
}

/** Zlecenia firmy od najnowszych, opcjonalnie jednego pracownika. */
export async function listDataRequests(
  tx: Tx,
  query: { employeeId?: string | undefined; afterId?: string | undefined; take: number },
): Promise<DataRequest[]> {
  const rows = await tx.dataRequest.findMany({
    where: {
      ...(query.employeeId ? { employeeId: query.employeeId } : {}),
      ...(query.afterId ? { id: { lt: query.afterId } } : {}),
    },
    include: DATA_REQUEST_INCLUDE,
    orderBy: { id: "desc" },
    take: query.take,
  });
  return rows.map(serializeDataRequest);
}

/**
 * Zapisuje potwierdzenie produktu. Można je powtórzyć: ten sam wynik nic nie zmienia, a gdy minie czas
 * przechowywania i produkt usunie resztę danych, zgłasza to samo zlecenie jeszcze raz bez zatrzymanych danych.
 */
export async function completeDataRequestPart(
  tx: Tx,
  input: { requestId: string; productId: string; body: CompleteDataRequest; now: Date },
  hooks: {
    audit: (entry: { kind: DataRequestKind; employeeId: string | null; body: CompleteDataRequest }) => Promise<void>;
  },
): Promise<DataRequest> {
  const { requestId, productId, body, now } = input;
  // Blokada zlecenia: dwa produkty kończące naraz muszą zobaczyć nawzajem swoje potwierdzenia
  await tx.$executeRaw`SELECT "id" FROM "public"."data_requests" WHERE "id" = ${requestId}::uuid FOR UPDATE`;
  const part = await tx.dataRequestPart.findUnique({
    where: { requestId_productId: { requestId, productId } },
    include: { request: { select: { kind: true, employeeId: true, status: true } } },
  });
  if (!part) throw new DataRequestError(404, "NOT_FOUND", "Nie znaleziono zlecenia dla tego produktu");

  if (part.request.kind === "ORGANIZATION_DELETION" && body.retention !== null) {
    throw new DataRequestError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "retention", message: "Przy usuwaniu firmy nie można zatrzymać żadnych danych" },
    ]);
  }
  const until = body.retention?.until ?? null;
  if (until !== null && until < now.toISOString().slice(0, 10)) {
    throw new DataRequestError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "retention.until", message: "Data końca przechowywania już minęła" },
    ]);
  }

  const reason = body.retention?.reason ?? null;
  const unchanged =
    part.status === "COMPLETED" &&
    part.retentionReason === reason &&
    (part.retainedUntil?.toISOString().slice(0, 10) ?? null) === until;
  if (unchanged) return loadDataRequest(tx, requestId);

  await tx.dataRequestPart.update({
    where: { id: part.id },
    data: {
      status: "COMPLETED",
      completedAt: part.completedAt ?? now,
      retentionReason: reason,
      retainedUntil: until === null ? null : new Date(`${until}T00:00:00.000Z`),
    },
  });
  if (part.request.status === "PENDING") {
    const waiting = await tx.dataRequestPart.count({ where: { requestId, status: "PENDING" } });
    if (waiting === 0) {
      await tx.dataRequest.update({ where: { id: requestId }, data: { status: "COMPLETED", completedAt: now } });
    }
  }
  await hooks.audit({ kind: part.request.kind, employeeId: part.request.employeeId, body });
  return loadDataRequest(tx, requestId);
}
