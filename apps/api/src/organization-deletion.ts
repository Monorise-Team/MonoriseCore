/**
 * Koniec umowy firmy i usunięcie jej danych (ADR-0041, ADR-0120, MonoriseCore#216).
 *
 * 1. Zespół Monorise kończy umowę poleceniem: aplikacje wyłączają się od razu, a firma przechodzi w `OFFBOARDING`.
 * 2. Przez 30 dni Owner loguje się do Portalu i pobiera dane. 7 dni przed końcem dostaje przypomnienie.
 * 3. Po terminie firma przechodzi w `DELETED`, a każdy produkt, z którego kiedykolwiek korzystała, dostaje zlecenie.
 * 4. Gdy potwierdzą wszystkie produkty, Core usuwa firmę u siebie. Zostaje wpis w `organization_deletions`.
 */
import { organizationDataDeletionRequested, type ClaimDataDeletionResult } from "@core/contracts";
import {
  claimDataDeletionPart,
  deleteSupportUsers,
  listAttentionOrganizationDeletions,
  uuidv7,
  withOrganization,
  type OrganizationStatus,
  type Prisma,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { formatWarsawDateTime, queueOwnerDataNotification, readDbNow } from "./data-exports.js";
import { normalizeName, productsEverUsed } from "./data-requests.js";
import { closeEntitlement, EntitlementCliError, lockOrganization, resolveOrganizationId } from "./entitlements.js";
import type { ExportStorage } from "./export-storage.js";
import { bumpAuthzRevisions, emitCoreEvent } from "./outbox.js";
import { startWorkerLoop } from "./worker-loop.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Tyle dni po końcu umowy Owner może pobrać dane firmy (ADR-0041). */
export const OFFBOARDING_DAYS = 30;

/** Najdłuższe jednorazowe przesunięcie terminu: chroni przed literówką w poleceniu. */
export const MAX_EXTENSION_DAYS = 365;

/** Tyle przed usunięciem Owner dostaje przypomnienie; tę samą granicę ma `organization_deletions_attention`. */
const REMINDER_MS = 7 * DAY_MS;

/** Po tylu dniach bez potwierdzeń wszystkich produktów Core zgłasza błąd; granica jak w funkcji bazy. */
const OVERDUE_MS = 7 * DAY_MS;

/** Dzierżawa zlecenia usunięcia dla produktu (30 minut), taka jak przy eksporcie. */
export const DELETION_LEASE_MS = 30 * 60 * 1000;

/** Usunięcie dużej firmy w jednej transakcji trwa dłużej niż domyślne 5 sekund Prismy. */
const DELETION_TIMEOUT_MS = 10 * 60 * 1000;

async function writeSystemAudit(
  tx: Tx,
  organizationId: string,
  action: string,
  metadata: Prisma.InputJsonObject,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId,
      actorType: "SYSTEM",
      action,
      resourceType: "organization",
      resourceId: organizationId,
      metadata,
    },
  });
}

// ── Polecenia zespołu Monorise ───────────────────────────────────────────────────────────────────────

export interface OffboardingResult {
  organizationId: string;
  name: string;
  deletionScheduledAt: Date | null;
  /** Aplikacje wyłączone przy końcu umowy. */
  products: string[];
  /** `false`, gdy firma nie ma Ownera, który mógłby dostać e-mail. */
  mailQueued: boolean;
}

/** Otwiera transakcję polecenia na jednej firmie i blokuje jej wiersz. */
async function changeOffboarding<T>(
  db: PrismaClient,
  organization: string,
  fn: (tx: Tx, organization: Prisma.OrganizationGetPayload<object>) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      const organizationId = await resolveOrganizationId(tx, organization);
      await lockOrganization(tx, organizationId);
      return fn(tx, await tx.organization.findUniqueOrThrow({ where: { id: organizationId } }));
    },
    { timeout: 60_000 },
  );
}

function requireOffboarding(organization: { status: OrganizationStatus; deletionScheduledAt: Date | null }): Date {
  if (organization.status !== "OFFBOARDING" || !organization.deletionScheduledAt) {
    throw new EntitlementCliError(
      organization.status === "DELETED"
        ? "Usuwanie danych tej firmy już trwa i nie da się go cofnąć"
        : "Umowa tej firmy nie jest zakończona",
      "CONFLICT",
    );
  }
  return organization.deletionScheduledAt;
}

/** Kończy umowę: wyłącza wszystkie aplikacje firmy i ustawia usunięcie danych za 30 dni. */
export async function startOffboarding(
  db: PrismaClient,
  input: { organization: string; confirmName: string; now?: Date },
): Promise<OffboardingResult> {
  return changeOffboarding(db, input.organization, async (tx, organization) => {
    const { id: organizationId, name, status } = organization;
    if (status === "OFFBOARDING" || status === "DELETED") {
      throw new EntitlementCliError("Umowa tej firmy jest już zakończona", "CONFLICT");
    }
    if (normalizeName(input.confirmName) !== normalizeName(name)) {
      throw new EntitlementCliError(`Potwierdź nazwę firmy: --confirm-name "${name}"`, "VALIDATION_FAILED");
    }

    const now = input.now ?? new Date();
    const deletionScheduledAt = new Date(now.getTime() + OFFBOARDING_DAYS * DAY_MS);
    await tx.organization.update({
      where: { id: organizationId },
      data: { status: "OFFBOARDING", offboardingStartedAt: now, deletionScheduledAt, deletionRemindedAt: null },
    });

    const open = await tx.entitlement.findMany({
      where: { organizationId, status: { not: "ENDED" } },
      include: { product: { select: { key: true } } },
      orderBy: { product: { key: "asc" } },
    });
    for (const entitlement of open) await closeEntitlement(tx, entitlement, now);
    await bumpAuthzRevisions(tx, organizationId, { organizationId });

    const products = open.map(({ product }) => product.key);
    await writeSystemAudit(tx, organizationId, "organization.offboarding.started", {
      source: "cli",
      products,
      deletionScheduledAt: deletionScheduledAt.toISOString(),
    });
    const mailQueued = await queueOwnerDataNotification(tx, {
      organizationId,
      title: `Umowa firmy ${name} została zakończona`,
      body:
        `Aplikacje Monorise są już wyłączone dla wszystkich osób w firmie ${name}.\n\n` +
        `Do ${formatWarsawDateTime(deletionScheduledAt)} możesz pobrać komplet danych firmy w Panelu firmy. ` +
        "Potem trwale usuniemy wszystkie dane ze wszystkich aplikacji. Dotyczy to też akt pracowników i dokumentów " +
        "finansowych, które firma musi przechowywać na podstawie przepisów, więc pobierz je przed tym terminem.",
      now,
    });
    return { organizationId, name, deletionScheduledAt, products, mailQueued };
  });
}

/** Przesuwa termin usunięcia danych na prośbę klienta (ADR-0041). */
export async function extendOffboarding(
  db: PrismaClient,
  input: { organization: string; days: number; now?: Date },
): Promise<OffboardingResult> {
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > MAX_EXTENSION_DAYS) {
    throw new EntitlementCliError(`Podaj liczbę dni od 1 do ${MAX_EXTENSION_DAYS} (--days)`, "VALIDATION_FAILED");
  }
  return changeOffboarding(db, input.organization, async (tx, organization) => {
    const previous = requireOffboarding(organization);
    const { id: organizationId, name } = organization;
    const now = input.now ?? new Date();
    const deletionScheduledAt = new Date(previous.getTime() + input.days * DAY_MS);
    // Termin za mniej niż 7 dni podajemy w tym e-mailu, więc osobne przypomnienie nie jest już potrzebne
    const reminded = deletionScheduledAt.getTime() - now.getTime() <= REMINDER_MS;
    await tx.organization.update({
      where: { id: organizationId },
      data: { deletionScheduledAt, deletionRemindedAt: reminded ? now : null },
    });
    await writeSystemAudit(tx, organizationId, "organization.offboarding.extended", {
      source: "cli",
      previousDeletionScheduledAt: previous.toISOString(),
      deletionScheduledAt: deletionScheduledAt.toISOString(),
    });
    const mailQueued = await queueOwnerDataNotification(tx, {
      organizationId,
      title: `Dane firmy ${name} usuniemy później`,
      body:
        `Nowy termin usunięcia danych firmy ${name} to ${formatWarsawDateTime(deletionScheduledAt)}.\n\n` +
        "Do tego czasu możesz pobrać komplet danych w Panelu firmy.",
      now,
    });
    return { organizationId, name, deletionScheduledAt, products: [], mailQueued };
  });
}

/** Wycofuje koniec umowy przed usunięciem danych. Dostęp do aplikacji przyznaje osobno `entitlement:grant`. */
export async function cancelOffboarding(
  db: PrismaClient,
  input: { organization: string; now?: Date },
): Promise<OffboardingResult & { status: OrganizationStatus }> {
  return changeOffboarding(db, input.organization, async (tx, organization) => {
    requireOffboarding(organization);
    const { id: organizationId, name, offboardingStartedAt, suspendedAt } = organization;
    const now = input.now ?? new Date();
    const verified = await tx.organizationDomain.count({ where: { organizationId, status: "VERIFIED" } });
    const status = suspendedAt ? "SUSPENDED" : verified > 0 ? "ACTIVE" : "PENDING_VERIFICATION";
    await tx.organization.update({
      where: { id: organizationId },
      data: { status, offboardingStartedAt: null, deletionScheduledAt: null, deletionRemindedAt: null },
    });
    const ended = await tx.product.findMany({
      where: { entitlements: { some: { organizationId, status: "ENDED", endsAt: offboardingStartedAt } } },
      select: { key: true },
      orderBy: { key: "asc" },
    });
    await writeSystemAudit(tx, organizationId, "organization.offboarding.cancelled", { source: "cli", status });
    const mailQueued = await queueOwnerDataNotification(tx, {
      organizationId,
      title: `Umowa firmy ${name} trwa dalej`,
      body: `Wycofaliśmy zakończenie umowy firmy ${name}. Dane firmy zostają, a dostęp do aplikacji włączymy osobno.`,
      now,
    });
    const products = ended.map(({ key }) => key);
    return { organizationId, name, status, deletionScheduledAt: null, products, mailQueued };
  });
}

// ── Zlecenia dla produktów ───────────────────────────────────────────────────────────────────────────

/** Rezerwuje dla produktu następne zlecenie usunięcia danych firmy; `null`, gdy nie ma pracy. */
export async function claimDataDeletion(db: PrismaClient, productId: string): Promise<ClaimDataDeletionResult> {
  const claimed = await claimDataDeletionPart(db, { productId, leaseMs: DELETION_LEASE_MS });
  return claimed ? { ...claimed, leaseUntil: claimed.leaseUntil.toISOString() } : null;
}

// ── Terminy i usunięcie w Core ───────────────────────────────────────────────────────────────────────

export interface OverdueDeletionAlert {
  organizationId: string;
  requestId: string;
  missingProducts: string[];
}

export interface OrganizationDeletionOptions {
  /** Tylko do testów; domyślnie zegar bazy. */
  now?: Date | undefined;
  onOverdue?: ((alert: OverdueDeletionAlert) => void) | undefined;
  onDeleted?: ((result: { organizationId: string }) => void) | undefined;
  wakeMailWorker?: (() => void) | undefined;
}

/** Warunek „konto tej firmy” dla tabel logowania, które nie mają identyfikatora firmy. */
const ownedBy = (organizationId: string) => ({ user: { account: { organizationId } } });

/** Minął termin: nikt się już nie zaloguje, pliki eksportu wygasają, a produkty dostają zlecenie usunięcia. */
async function requestDeletion(tx: Tx, organizationId: string, now: Date): Promise<void> {
  await tx.organization.update({ where: { id: organizationId }, data: { status: "DELETED" } });
  await tx.authOAuthAccessToken.deleteMany({ where: ownedBy(organizationId) });
  await tx.authOAuthRefreshToken.deleteMany({ where: ownedBy(organizationId) });
  await tx.authSession.deleteMany({ where: ownedBy(organizationId) });

  // Wygasłe eksporty sprząta ich własny worker, a produkty nie dostaną już ich części
  await tx.dataExport.updateMany({
    where: { organizationId, status: "PREPARING" },
    data: { status: "PARTIAL", expiresAt: now },
  });
  await tx.dataExport.updateMany({
    where: { organizationId, status: { in: ["PARTIAL", "READY"] }, expiresAt: { gt: now } },
    data: { expiresAt: now },
  });

  const products = await productsEverUsed(tx, organizationId);
  const requestId = uuidv7(now.getTime());
  await tx.dataRequest.create({
    data: {
      id: requestId,
      organizationId,
      kind: "ORGANIZATION_DELETION",
      createdAt: now,
      ...(products.length === 0 ? { status: "COMPLETED", completedAt: now } : {}),
    },
  });
  await tx.dataRequestPart.createMany({
    data: products.map(({ id }) => ({ id: uuidv7(), organizationId, requestId, productId: id })),
  });
  await emitCoreEvent(
    tx,
    organizationDataDeletionRequested,
    { organizationId, resourceType: "data_request", resourceId: requestId, resourceVersion: 1 },
    { requestId },
  );
  await writeSystemAudit(tx, organizationId, "organization.data_deletion.requested", {
    requestId,
    products: products.map(({ key }) => key),
  });
}

async function remindOwner(tx: Tx, organization: { id: string; name: string }, scheduledAt: Date, now: Date) {
  await tx.organization.update({ where: { id: organization.id }, data: { deletionRemindedAt: now } });
  const deadline = formatWarsawDateTime(scheduledAt);
  return queueOwnerDataNotification(tx, {
    organizationId: organization.id,
    title: `Wkrótce usuniemy dane firmy ${organization.name}`,
    body:
      `${deadline} trwale usuniemy wszystkie dane firmy ${organization.name}. Tego nie da się cofnąć.\n\n` +
      "Do tego czasu możesz pobrać ich komplet w Panelu firmy. Jeśli potrzebujesz więcej czasu, napisz do nas.",
    now,
  });
}

/**
 * Usuwa firmę z Core, gdy wszystkie produkty potwierdziły. Pliki eksportu znikają przed transakcją: błąd magazynu
 * zostawia firmę na następny przebieg. Klucze obce kaskadowo usuwają pozostałe tabele, także dziennik.
 */
async function deleteOrganization(db: PrismaClient, storage: ExportStorage, organizationId: string): Promise<boolean> {
  const files = await withOrganization(db, organizationId, (tx) =>
    tx.dataExportFile.findMany({ where: { organizationId }, select: { storageKey: true } }),
  );
  for (const { storageKey } of files) await storage.delete(storageKey);
  const deletedKeys = new Set(files.map(({ storageKey }) => storageKey));

  return withOrganization(
    db,
    organizationId,
    async (tx) => {
      await lockOrganization(tx, organizationId);
      const now = await readDbNow(tx);
      const organization = await tx.organization.findUnique({ where: { id: organizationId } });
      const request = await tx.dataRequest.findFirst({
        where: { organizationId, kind: "ORGANIZATION_DELETION" },
        include: { parts: { include: { product: { select: { key: true } } } } },
      });
      if (
        organization?.status !== "DELETED" ||
        request?.status !== "COMPLETED" ||
        request.parts.some(({ status }) => status !== "COMPLETED")
      ) {
        return false;
      }
      const remaining = await tx.dataExportFile.findMany({ where: { organizationId }, select: { storageKey: true } });
      if (remaining.some(({ storageKey }) => !deletedKeys.has(storageKey))) {
        throw new Error("W trakcie usuwania firmy pojawiły się nowe pliki eksportu; ponowię usuwanie");
      }

      // `createMany`, bo `create` odczytuje zapisany wiersz, a aplikacja nie ma prawa czytać tej tabeli
      await tx.organizationDeletion.createMany({
        data: [
          {
            organizationId,
            name: organization.name,
            offboardingStartedAt: organization.offboardingStartedAt ?? request.createdAt,
            requestedAt: request.createdAt,
            deletedAt: now,
            products: request.parts.map(({ product }) => product.key).sort(),
          },
        ],
      });

      // Jednorazowe kody logowania nie mają klucza obcego, tylko identyfikator konta w treści
      await tx.$executeRaw`
        DELETE FROM "auth"."verifications" AS v
        USING "public"."accounts" AS a
        WHERE a."organizationId" = ${organizationId}::uuid
          AND (strpos(v."value", a."id"::text) > 0 OR strpos(v."identifier", a."id"::text) > 0)`;
      // Kolejność wynika z kluczy obcych bez kaskady: Owner i role przed kontami, konta przed pracownikami
      await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId: null } });
      await tx.roleAssignment.deleteMany({ where: { organizationId } });
      await tx.authUser.deleteMany({ where: { account: { organizationId } } });
      await deleteSupportUsers(tx, { organizationId });
      await tx.organization.delete({ where: { id: organizationId } });
      return true;
    },
    { timeout: DELETION_TIMEOUT_MS },
  );
}

export type OrganizationDeletionStep = "noop" | "reminded" | "requested" | "overdue" | "deleted";

/** Wykonuje jeden należny krok dla firmy po końcu umowy. Można go bezpiecznie powtórzyć. */
export async function processOrganizationDeletion(
  db: PrismaClient,
  storage: ExportStorage,
  organizationId: string,
  options: OrganizationDeletionOptions = {},
): Promise<OrganizationDeletionStep> {
  const outcome = await withOrganization(db, organizationId, async (tx) => {
    await lockOrganization(tx, organizationId);
    const now = options.now ?? (await readDbNow(tx));
    const organization = await tx.organization.findUnique({ where: { id: organizationId } });
    if (!organization) return { step: "noop" as const };

    const scheduledAt = organization.deletionScheduledAt;
    if (organization.status === "OFFBOARDING" && scheduledAt) {
      if (scheduledAt <= now) {
        await requestDeletion(tx, organizationId, now);
        return { step: "requested" as const };
      }
      if (!organization.deletionRemindedAt && scheduledAt.getTime() - now.getTime() <= REMINDER_MS) {
        return { step: "reminded" as const, mailQueued: await remindOwner(tx, organization, scheduledAt, now) };
      }
      return { step: "noop" as const };
    }
    if (organization.status !== "DELETED") return { step: "noop" as const };

    const request = await tx.dataRequest.findFirst({
      where: { organizationId, kind: "ORGANIZATION_DELETION" },
      include: {
        parts: { where: { status: "PENDING" }, include: { product: { select: { key: true } } } },
      },
    });
    if (!request) return { step: "noop" as const };
    if (request.status === "COMPLETED") return { step: "deleted" as const };

    const { overdueAlertedAt } = request;
    const overdue = now.getTime() - request.createdAt.getTime() >= OVERDUE_MS;
    if (!overdue || (overdueAlertedAt && now.getTime() - overdueAlertedAt.getTime() < DAY_MS)) {
      return { step: "noop" as const };
    }
    await tx.dataRequest.update({ where: { id: request.id }, data: { overdueAlertedAt: now } });
    const missingProducts = request.parts.map(({ product }) => product.key).sort();
    return { step: "overdue" as const, alert: { organizationId, requestId: request.id, missingProducts } };
  });

  if (outcome.step === "reminded" && outcome.mailQueued) options.wakeMailWorker?.();
  if (outcome.step === "overdue") options.onOverdue?.(outcome.alert);
  if (outcome.step === "deleted") {
    if (!(await deleteOrganization(db, storage, organizationId))) return "noop";
    options.onDeleted?.({ organizationId });
  }
  return outcome.step;
}

export interface OrganizationDeletionsWorkerOptions extends OrganizationDeletionOptions {
  db: PrismaClient;
  storage: ExportStorage;
  intervalMs: number;
  onError?: ((error: unknown, organizationId?: string) => void) | undefined;
}

/** Jeden przebieg: błąd jednej firmy nie zatrzymuje pozostałych. */
export async function processOrganizationDeletions(
  options: Omit<OrganizationDeletionsWorkerOptions, "intervalMs">,
): Promise<void> {
  const { db, storage, onError, ...step } = options;
  for (const organizationId of await listAttentionOrganizationDeletions(db)) {
    try {
      await processOrganizationDeletion(db, storage, organizationId, step);
    } catch (error) {
      onError?.(error, organizationId);
    }
  }
}

export function startOrganizationDeletionsWorker(options: OrganizationDeletionsWorkerOptions): () => Promise<void> {
  return startWorkerLoop({
    intervalMs: options.intervalMs,
    run: () => processOrganizationDeletions(options),
    onError: (error) => options.onError?.(error),
  });
}
