import { AUDIT_LOG_RETENTION_MS, IsoDatetime, type AuditLogEntry, type ListAuditLogQuery } from "@core/contracts";
import { uuidv7, type Prisma, type Tx } from "@core/db";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

export interface AuditActorAccount {
  accountId: string;
  organizationId: string;
}

export interface AuditEntryInput {
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Prisma.InputJsonValue;
  /** Zgoda na dostęp serwisowy, której dotyczy wpis (ADR-0119). */
  supportAccessGrantId?: string;
}

export interface AuditLogCursor {
  t: Date;
  id: string;
}

export interface ListAuditLogOptions {
  organizationId: string;
  query: ListAuditLogQuery;
  cursor?: AuditLogCursor;
  now: Date;
}

export class AuditCursorError extends Error {
  constructor(message = "Nieprawidłowy kursor stronicowania") {
    super(message);
  }
}

/** Czytelne polskie etykiety znanych akcji platformy Core; dla nieznanych akcji (np. z produktów) zwracamy surową nazwę. */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  "organization.owner.transferred": "Przekazano rolę Ownera firmy",
  "organization.activated": "Aktywowano firmę",
  "organization.updated": "Zaktualizowano dane firmy",
  "organization.mfa_requirement.changed": "Zmieniono wymóg MFA w firmie",
  "organization.domain.added": "Dodano domenę firmy",
  "organization.domain.verified": "Zweryfikowano domenę firmy",
  "organization.domain.removed": "Usunięto domenę firmy",
  "organization.domain.primary_changed": "Zmieniono główną domenę firmy",
  "organization.day_off.created": "Dodano dzień wolny firmy",
  "organization.day_off.deleted": "Usunięto dzień wolny firmy",
  "organization.data_export.requested": "Zlecono eksport danych firmy",
  "organization.data_export.downloaded": "Pobrano plik eksportu danych firmy",
  "organization.data_export.product_completed": "Aplikacja przygotowała część eksportu danych firmy",
  "organization.data_export.core_completed": "Przygotowano część eksportu z danymi firmy i pracowników",
  "organization.offboarding.started": "Zakończono umowę firmy",
  "organization.offboarding.extended": "Przesunięto termin usunięcia danych firmy",
  "organization.offboarding.cancelled": "Wycofano zakończenie umowy firmy",
  "organization.data_deletion.requested": "Zlecono usunięcie danych firmy",
  "organization.data_deletion.product_completed": "Aplikacja usunęła dane firmy",
  "billing.profile.updated": "Zmieniono dane do faktury",
  "billing.invoice.created": "Zespół Monorise dodał fakturę",
  "billing.invoice.paid": "Zespół Monorise oznaczył fakturę jako zapłaconą",
  "billing.invoice.payment_reverted": "Zespół Monorise cofnął oznaczenie wpłaty za fakturę",
  "employee.created": "Dodano pracownika",
  "employee.updated": "Zaktualizowano dane pracownika",
  "employee.anonymized": "Usunięto dane osoby",
  "data_request.product_completed": "Aplikacja usunęła dane osoby",
  "account.deactivated": "Wyłączono konto pracownika",
  "account.reactivated": "Przywrócono konto pracownika",
  "account.qr_sign_in.approved": "Zalogowano telefon kodem QR",
  "account.qr_sign_in.rejected": "Odrzucono logowanie telefonu kodem QR (błędny numer)",
  "account.mfa.totp_enabled": "Dodano aplikację z kodami",
  "account.mfa.totp_removed": "Usunięto aplikację z kodami",
  "account.mfa.passkey_added": "Dodano klucz dostępu",
  "account.mfa.passkey_removed": "Usunięto klucz dostępu",
  "account.mfa.backup_codes_regenerated": "Utworzono nowe kody zapasowe",
  "account.mfa.disabled": "Wyłączono MFA",
  "account.mfa.reset": "Zresetowano MFA pracownika",
  "account.mfa.owner_reset": "Zespół Monorise zresetował MFA Ownera",
  "invitation.created": "Wysłano zaproszenie pracownika",
  "invitation.resent": "Ponownie wysłano zaproszenie pracownika",
  "invitation.revoked": "Cofnięto zaproszenie pracownika",
  "invitation.accepted": "Zaakceptowano zaproszenie pracownika",
  "unit.created": "Utworzono jednostkę organizacyjną",
  "unit.updated": "Zaktualizowano jednostkę organizacyjną",
  "unit.deleted": "Usunięto jednostkę organizacyjną",
  "unit.member.set": "Zapisano członkostwo w jednostce organizacyjnej",
  "unit.member.removed": "Usunięto pracownika z jednostki organizacyjnej",
  "role.created": "Utworzono rolę",
  "role.updated": "Zaktualizowano rolę",
  "role.archived": "Zarchiwizowano rolę",
  "role.deleted": "Usunięto rolę",
  "role.assigned": "Nadano rolę",
  "role.revoked": "Odebrano rolę",
  "app_access.granted": "Włączono dostęp do aplikacji",
  "app_access.revoked": "Wyłączono dostęp do aplikacji",
  "entitlement.granted": "Przyznano firmie dostęp do produktu",
  "entitlement.ended": "Zakończono dostęp firmy do produktu",
  "support_access.granted": "Udzielono dostępu serwisowego zespołowi Monorise",
  "support_access.entered": "Operator Monorise wszedł do aplikacji w trybie wsparcia",
  "support_access.revoked": "Odwołano dostęp serwisowy zespołu Monorise",
  "support_access.emergency_requested": "Zespół Monorise poprosił o dostęp awaryjny",
  "support_access.emergency_rejected": "Zespół Monorise odrzucił prośbę o dostęp awaryjny",
  "support_access.emergency_granted": "Zespół Monorise uruchomił dostęp awaryjny bez zgody Ownera",
  "support_access.expired": "Dostęp serwisowy zespołu Monorise wygasł",
  "notification.preference_changed": "Zmieniono ustawienia powiadomień",
};

const SENSITIVE_METADATA_KEY_RE = /token|secret|password|hash|authorization|cookie/i;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const AuditCursorPayload = z
  .object({
    t: IsoDatetime,
    id: z.uuid(),
  })
  .strict();

/** Wpis produktu o widoku, który operator obejrzał w trybie wsparcia (ADR-0119), np. `timotime.support.viewed`. */
const SUPPORT_VIEWED_ACTION_RE = /^[a-z][a-z0-9]*\.support\.viewed$/;

/**
 * Opis zdarzenia dla ludzi. Akcje produktów Core zwraca bez opisu, poza widokiem obejrzanym w trybie wsparcia,
 * którego nazwę produkt podaje w `metadata.view`.
 */
export function getAuditActionLabel(action: string, metadata?: unknown): string {
  if (SUPPORT_VIEWED_ACTION_RE.test(action)) {
    const view = metadata !== null && typeof metadata === "object" && "view" in metadata ? metadata.view : undefined;
    return typeof view === "string" && view.trim()
      ? `Obejrzano w trybie wsparcia: ${view.trim()}`
      : "Obejrzano widok w trybie wsparcia";
  }
  return Object.hasOwn(AUDIT_ACTION_LABELS, action) ? AUDIT_ACTION_LABELS[action]! : action;
}

function sanitizeAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item));
  }
  if (value !== null && typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_METADATA_KEY_RE.test(key)) continue;
      clean[key] = sanitizeAuditValue(entry);
    }
    return clean;
  }
  return value;
}

/**
 * Usuwa rekurencyjnie wrażliwe klucze (tokeny, sekrety, hasła, skróty, nagłówki autoryzacji i ciasteczka)
 * z pola `metadata` przed zwrotem wpisu dziennika w API (obrona w głąb, ADR-0039).
 */
export function sanitizeAuditMetadata(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return sanitizeAuditValue(raw) as Record<string, unknown>;
}

/** Koduje kursor stronicowania `(createdAt, id)` jako nieprzezroczysty base64url JSON. */
export function encodeAuditCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt.toISOString(), id }), "utf8").toString("base64url");
}

/** Dekoduje i kanonicznie waliduje kursor stronicowania dziennika zdarzeń. */
export function decodeAuditCursor(cursor: string): AuditLogCursor {
  if (!BASE64URL_RE.test(cursor)) {
    throw new AuditCursorError();
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new AuditCursorError();
  }
  const parsed = AuditCursorPayload.safeParse(parsedJson);
  if (!parsed.success) {
    throw new AuditCursorError();
  }
  const t = new Date(parsed.data.t);
  if (Number.isNaN(t.getTime()) || encodeAuditCursor(t, parsed.data.id) !== cursor) {
    throw new AuditCursorError();
  }
  return { t, id: parsed.data.id };
}

/**
 * Odczytuje stronę wpisów dziennika zdarzeń bieżącej firmy (w transakcji `withOrganization`)
 * od najnowszych (`createdAt DESC, id DESC`), pilnując 730-dniowego okna retencji, uzupełniając nazwy
 * aktorów w jednym zapytaniu i usuwając wrażliwe pola z `metadata`.
 */
export async function listAuditLogEntries(
  tx: Tx,
  options: ListAuditLogOptions,
): Promise<{ items: AuditLogEntry[]; nextCursor: string | null }> {
  const { organizationId, query, cursor, now } = options;
  const retentionFloor = new Date(now.getTime() - AUDIT_LOG_RETENTION_MS);
  const fromDate = query.from ? new Date(query.from) : undefined;
  const toDate = query.to ? new Date(query.to) : undefined;
  const effectiveFrom = fromDate && fromDate > retentionFloor ? fromDate : retentionFloor;

  if (toDate && toDate < effectiveFrom) {
    return { items: [], nextCursor: null };
  }

  const effectiveTo = cursor ? (toDate && toDate < cursor.t ? toDate : cursor.t) : toDate;
  if (effectiveTo && effectiveTo < effectiveFrom) {
    return { items: [], nextCursor: null };
  }

  const filters: Prisma.AuditLogWhereInput[] = [
    { organizationId },
    {
      createdAt: {
        gte: effectiveFrom,
        ...(effectiveTo ? { lte: effectiveTo } : {}),
      },
    },
  ];

  if (query.actorAccountId !== undefined) {
    filters.push({ actorAccountId: query.actorAccountId });
  }
  if (query.actorType !== undefined) {
    filters.push({ actorType: query.actorType });
  }
  if (query.action !== undefined) {
    filters.push({ action: query.action });
  }
  if (query.resourceType !== undefined) {
    filters.push({ resourceType: query.resourceType });
  }
  if (query.resourceId !== undefined) {
    filters.push({ resourceId: query.resourceId });
  }
  if (query.supportAccessGrantId !== undefined) {
    filters.push({ supportAccessGrantId: query.supportAccessGrantId });
  }
  if (cursor) {
    filters.push({
      OR: [{ createdAt: { lt: cursor.t } }, { AND: [{ createdAt: cursor.t }, { id: { lt: cursor.id } }] }],
    });
  }

  const rows = await tx.auditLog.findMany({
    where: { AND: filters },
    select: {
      id: true,
      actorType: true,
      actorAccountId: true,
      actorOperatorName: true,
      product: { select: { key: true, name: true } },
      action: true,
      resourceType: true,
      resourceId: true,
      metadata: true,
      ipAddress: true,
      userAgent: true,
      requestId: true,
      supportAccessGrantId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
  });

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? encodeAuditCursor(last.createdAt, last.id) : null;

  const actorAccountIds = [
    ...new Set(pageRows.map((row) => row.actorAccountId).filter((id): id is string => id !== null)),
  ];

  const displayNameByAccountId = new Map<string, string>();
  if (actorAccountIds.length > 0) {
    const accounts = await tx.account.findMany({
      where: { id: { in: actorAccountIds } },
      select: {
        id: true,
        employee: { select: { firstName: true, lastName: true } },
      },
    });
    for (const account of accounts) {
      const fullName = `${account.employee.firstName} ${account.employee.lastName}`.trim();
      if (fullName.length > 0) {
        displayNameByAccountId.set(account.id, fullName);
      }
    }
  }

  const items: AuditLogEntry[] = pageRows.map((row) => ({
    id: row.id,
    actorType: row.actorType,
    actorAccountId: row.actorAccountId,
    // Operator Monorise nie ma konta w firmie, więc jego imię i nazwisko jest przy samym wpisie (ADR-0119)
    actorDisplayName:
      row.actorOperatorName ?? (row.actorAccountId && displayNameByAccountId.get(row.actorAccountId)) ?? null,
    product: row.product?.key ?? null,
    productName: row.product?.name ?? null,
    action: row.action,
    actionLabel: getAuditActionLabel(row.action, row.metadata),
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    metadata: sanitizeAuditMetadata(row.metadata),
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    requestId: row.requestId,
    supportAccessGrantId: row.supportAccessGrantId,
    createdAt: row.createdAt.toISOString(),
  }));

  return { items, nextCursor };
}

function extractUserAgent(request: FastifyRequest): string | null {
  const header = request.headers["user-agent"];
  return typeof header === "string" && header.length > 0 ? header : null;
}

/** Operator w trybie wsparcia (ADR-0119): produkt podaje tylko `sub` z tokenu, a resztę ustala Core. */
export interface ProductAuditSupportActor {
  operatorId: string;
  operatorName: string;
  grantId: string;
}

/**
 * Wejście operatora do tej aplikacji w bieżącej firmie albo `null`. Bez sprawdzania, czy zgoda nadal działa: wpis
 * o odczycie sprzed chwili może dojść już po jej końcu i nie może zginąć.
 */
export async function findSupportActor(
  tx: Tx,
  { entryId, productId }: { entryId: string; productId: string },
): Promise<ProductAuditSupportActor | null> {
  return tx.supportAccessEntry.findFirst({
    where: { id: entryId, productId, enteredAt: { not: null } },
    select: { operatorId: true, operatorName: true, grantId: true },
  });
}

/**
 * Wpis produktu we wspólnym dzienniku (ADR-0105): `actorType = PRODUCT`, produkt i opcjonalne konto osoby.
 * `metadata` przechodzi przy zapisie to samo czyszczenie co przy odczycie (bez tokenów, sekretów, haseł, skrótów,
 * nagłówków autoryzacji i ciasteczek), żeby takie dane z produktu w ogóle nie trafiły do bazy.
 * Wpis o osobie wsparcia (`support`) ma `actorType = OPERATOR` i numer zgody, a `actorAccountId` zostaje pusty.
 */
export async function writeProductAudit(
  tx: Tx,
  input: {
    organizationId: string;
    productId: string;
    actorAccountId: string | null;
    support?: ProductAuditSupportActor | null;
    action: string;
    resourceType: string;
    resourceId: string;
    metadata: Record<string, unknown>;
    requestId: string;
  },
): Promise<{ id: string; createdAt: Date }> {
  const actor = input.support
    ? ({
        actorType: "OPERATOR",
        actorOperatorId: input.support.operatorId,
        actorOperatorName: input.support.operatorName,
        supportAccessGrantId: input.support.grantId,
      } as const)
    : ({ actorType: "PRODUCT", actorAccountId: input.actorAccountId } as const);
  return tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId: input.organizationId,
      ...actor,
      productId: input.productId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      metadata: sanitizeAuditMetadata(input.metadata) as Prisma.InputJsonValue,
      ipAddress: null,
      userAgent: null,
      requestId: input.requestId,
    },
    select: { id: true, createdAt: true },
  });
}

/** Operator Monorise z tokenu wejścia administracyjnego (ADR-0025). */
export interface Operator {
  id: string;
  name: string;
}

/** Wpis o czynności operatora Monorise w dzienniku firmy, której ona dotyczy (ADR-0025, ADR-0119). */
export async function writeOperatorAudit(
  tx: Tx,
  by: { organizationId: string; operator: Operator; requestId: string },
  entry: AuditEntryInput,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId: by.organizationId,
      actorType: "OPERATOR",
      actorOperatorId: by.operator.id,
      actorOperatorName: by.operator.name,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      metadata: entry.metadata ?? {},
      requestId: by.requestId,
      supportAccessGrantId: entry.supportAccessGrantId ?? null,
    },
  });
}

/**
 * Zapisuje wpis w centralnym dzienniku zdarzeń firmy w tej samej transakcji co zmiana (`withOrganization`).
 * W polu `metadata` nie zapisujemy danych osobowych poza identyfikatorami (ADR-0039).
 */
export async function writeAudit(
  tx: Tx,
  request: FastifyRequest,
  who: AuditActorAccount,
  entry: AuditEntryInput,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId: who.organizationId,
      actorType: "ACCOUNT",
      actorAccountId: who.accountId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      metadata: entry.metadata ?? {},
      ipAddress: request.ip || null,
      userAgent: extractUserAgent(request),
      requestId: request.id,
      supportAccessGrantId: entry.supportAccessGrantId ?? null,
    },
  });
}
