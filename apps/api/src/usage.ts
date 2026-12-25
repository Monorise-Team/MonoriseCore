/**
 * Wspólny limit miejsca na pliki firmy (ADR-0121). Każdy produkt zgłasza sumę swoich plików, Core sumuje je,
 * porównuje z limitem firmy i ostrzega e-mailem przy 80% i 100%.
 */
import {
  PORTAL_CLIENT_ID,
  USAGE_LIMIT_KEYS,
  usageState,
  type OrganizationUsage,
  type UsageLimitKey,
  type UsageStatus,
} from "@core/contracts";
import { uuidv7, type Tx } from "@core/db";
import {
  createPlatformNotification,
  isOrganizationBlockedForNotifications,
  listCompanyRecipientAccountIds,
} from "./notifications.js";

const GIB = 1024 ** 3;

/** Limit firmy, której nie ustawiono własnego. Ostateczne wartości przyjdą z planami i cennikiem. */
export const DEFAULT_STORAGE_LIMIT_BYTES = 10 * GIB;

/** Poniżej tej części limitu ostrzeżenia zaczynają się od nowa. */
const ALERT_RESET_RATIO = 0.75;
/** Każdy próg najwyżej raz w miesiącu. */
const ALERT_REPEAT_MS = 30 * 24 * 60 * 60 * 1000;

const PORTAL_STORAGE_PATH = "/settings/storage";

export type UsageLimits = Record<UsageLimitKey, number>;

export class UsageError extends Error {
  constructor(
    readonly status: 403 | 404,
    readonly code: "PERMISSION_DENIED" | "NOT_FOUND",
    message: string,
  ) {
    super(message);
  }
}

/** Domyślny limit z `CORE_STORAGE_LIMIT_BYTES`; błędna wartość zatrzymuje start serwera. */
export function parseStorageLimitBytes(value: string | undefined): number {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_STORAGE_LIMIT_BYTES;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error("CORE_STORAGE_LIMIT_BYTES musi być dodatnią liczbą całkowitą bajtów");
  }
  return parsed;
}

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Rozmiar po polsku, np. `8,2 GB` (1 GB = 1024 MB, jak w aplikacjach). */
export function formatSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 1 }).format(value)} ${SIZE_UNITS[unit]}`;
}

/** Odczytuje rozmiar z polecenia: bajty albo liczba z jednostką, np. `50GB`. */
export function parseSize(value: string): number | null {
  const match = /^(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB|TB)?$/i.exec(value.trim());
  if (!match) return null;
  const unit = SIZE_UNITS.findIndex((name) => name === (match[2] ?? "B").toUpperCase());
  const bytes = Math.round(Number(match[1]!.replace(",", ".")) * 1024 ** unit);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

async function readLimit(
  tx: Tx,
  organizationId: string,
  limitKey: UsageLimitKey,
  defaults: UsageLimits,
): Promise<number> {
  const own = await tx.organizationLimit.findUnique({
    where: { organizationId_limitKey: { organizationId, limitKey } },
    select: { value: true },
  });
  return own ? Number(own.value) : defaults[limitKey];
}

function toStatus(limitKey: UsageLimitKey, used: number, limit: number): UsageStatus {
  return { limitKey, used, limit, state: usageState(used, limit) };
}

/** Raporty produktów i zmiany limitu jednej firmy idą po kolei, żeby ostrzeżenie wyszło tylko raz. */
export async function lockUsage(tx: Tx, organizationId: string, limitKey: UsageLimitKey): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`usage:${organizationId}:${limitKey}`}::text, 0))`;
}

/** Stan zasobów firmy z podziałem na produkty (Portal). */
export async function getOrganizationUsage(
  tx: Tx,
  organizationId: string,
  defaults: UsageLimits,
): Promise<OrganizationUsage[]> {
  const records = await tx.usageRecord.findMany({
    select: { limitKey: true, used: true, measuredAt: true, product: { select: { key: true, name: true } } },
  });
  const items: OrganizationUsage[] = [];
  for (const limitKey of USAGE_LIMIT_KEYS) {
    const products = records
      .filter((record) => record.limitKey === limitKey)
      .map((record) => ({
        product: record.product.key,
        name: record.product.name,
        used: Number(record.used),
        measuredAt: record.measuredAt.toISOString(),
      }))
      .sort((a, b) => b.used - a.used || a.name.localeCompare(b.name, "pl"));
    const used = products.reduce((sum, product) => sum + product.used, 0);
    items.push({ ...toStatus(limitKey, used, await readLimit(tx, organizationId, limitKey, defaults)), products });
  }
  return items;
}

/**
 * Zapisuje sumę zgłoszoną przez produkt i zwraca stan całej firmy.
 *
 * Raport przyjmujemy też po zakończeniu dostępu do produktu: pliki dalej zajmują miejsce firmy, a ich usunięcie musi
 * dać się zgłosić. Produkt, którego firma nigdy nie miała, dostaje odmowę.
 */
export async function reportProductUsage(
  tx: Tx,
  input: {
    organizationId: string;
    productId: string;
    limitKey: UsageLimitKey;
    used: number;
    defaults: UsageLimits;
    now: Date;
  },
): Promise<{ status: UsageStatus; mailQueued: boolean }> {
  const { organizationId, productId, limitKey, now } = input;
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { name: true, status: true },
  });
  if (!organization) throw new UsageError(404, "NOT_FOUND", "Nie znaleziono firmy");
  const entitlement = await tx.entitlement.findFirst({ where: { productId }, select: { id: true } });
  if (!entitlement) {
    throw new UsageError(403, "PERMISSION_DENIED", "Firma nie miała dostępu do tego produktu");
  }

  await lockUsage(tx, organizationId, limitKey);
  const reported = { used: BigInt(input.used), measuredAt: now };
  await tx.usageRecord.upsert({
    where: { organizationId_productId_limitKey: { organizationId, productId, limitKey } },
    create: { id: uuidv7(now.getTime()), organizationId, productId, limitKey, ...reported },
    update: reported,
  });
  const total = await tx.usageRecord.aggregate({ where: { limitKey }, _sum: { used: true } });
  const status = toStatus(
    limitKey,
    Number(total._sum.used ?? 0n),
    await readLimit(tx, organizationId, limitKey, input.defaults),
  );

  const mailQueued = isOrganizationBlockedForNotifications(organization.status)
    ? false
    : await warnAboutUsage(tx, { organizationId, organizationName: organization.name, status, now });
  return { status, mailQueued };
}

function usageMail(organizationName: string, status: UsageStatus): { title: string; body: string } {
  const taken = `Pliki firmy ${organizationName} we wszystkich aplikacjach Monorise zajmują ${formatSize(status.used)} z ${formatSize(status.limit)}.`;
  const rest = "Pobieranie i usuwanie plików oraz reszta pracy w aplikacjach działają bez zmian.";
  const advice = "Usuń niepotrzebne pliki albo poproś Monorise o więcej miejsca.";
  if (status.state === "EXCEEDED") {
    return {
      title: "Skończyło się miejsce na pliki firmy",
      body: `${taken} Do czasu zwolnienia miejsca nie można dodawać nowych plików. ${rest}\n\n${advice}`,
    };
  }
  return {
    title: `Firma wykorzystała ${Math.floor((status.used / status.limit) * 100)}% miejsca na pliki`,
    body: `${taken} Gdy miejsce się skończy, nie będzie można dodawać nowych plików. ${rest}\n\n${advice}`,
  };
}

/** Wysyła ostrzeżenie o przekroczonym progu do Ownera i osób zarządzających firmą. Zwraca, czy coś trafiło do kolejki. */
async function warnAboutUsage(
  tx: Tx,
  input: { organizationId: string; organizationName: string; status: UsageStatus; now: Date },
): Promise<boolean> {
  const { organizationId, status, now } = input;
  const { limitKey } = status;
  if (status.used < status.limit * ALERT_RESET_RATIO) {
    await tx.limitAlert.deleteMany({ where: { limitKey } });
    return false;
  }
  if (status.state === "OK") return false;

  const threshold = status.state === "EXCEEDED" ? 100 : 80;
  const previous = await tx.limitAlert.findUnique({
    where: { organizationId_limitKey_threshold: { organizationId, limitKey, threshold } },
    select: { sentAt: true },
  });
  if (previous && now.getTime() - previous.sentAt.getTime() < ALERT_REPEAT_MS) return false;

  // E-mail o 100% zastępuje ten o 80%, także gdy firma od razu przeskoczyła oba progi
  for (const reached of threshold === 100 ? [80, 100] : [80]) {
    await tx.limitAlert.upsert({
      where: { organizationId_limitKey_threshold: { organizationId, limitKey, threshold: reached } },
      create: { id: uuidv7(now.getTime()), organizationId, limitKey, threshold: reached, sentAt: now },
      update: { sentAt: now },
    });
  }

  const portal = await tx.authOAuthClient.findUnique({ where: { clientId: PORTAL_CLIENT_ID }, select: { uri: true } });
  const actionUrl = portal?.uri ? new URL(PORTAL_STORAGE_PATH, portal.uri).href : null;
  const { title, body } = usageMail(input.organizationName, status);
  let queued = false;
  for (const recipientAccountId of await listCompanyRecipientAccountIds(
    tx,
    organizationId,
    "organization.manage",
    now,
  )) {
    const created = await createPlatformNotification(tx, {
      organizationId,
      category: "billing",
      recipientAccountId,
      title,
      body,
      actionUrl,
      now,
    });
    queued ||= created.queued;
  }
  return queued;
}

/** Ustawia limit jednej firmie (polecenie zespołu Monorise) z wpisem w dzienniku firmy. */
export async function setOrganizationLimit(
  tx: Tx,
  input: { organizationId: string; limitKey: UsageLimitKey; value: number },
): Promise<{ previous: number | null }> {
  const { organizationId, limitKey } = input;
  await lockUsage(tx, organizationId, limitKey);
  const where = { organizationId_limitKey: { organizationId, limitKey } };
  const existing = await tx.organizationLimit.findUnique({ where, select: { value: true } });
  const previous = existing ? Number(existing.value) : null;
  const saved = await tx.organizationLimit.upsert({
    where,
    create: { id: uuidv7(), organizationId, limitKey, value: BigInt(input.value) },
    update: { value: BigInt(input.value) },
    select: { id: true },
  });
  await writeLimitAudit(tx, "organization.limit.set", saved.id, organizationId, {
    limitKey,
    previous,
    value: input.value,
  });
  return { previous };
}

/** Przywraca firmie limit domyślny. Zwraca `null`, gdy firma nie miała własnego. */
export async function resetOrganizationLimit(
  tx: Tx,
  input: { organizationId: string; limitKey: UsageLimitKey },
): Promise<{ previous: number } | null> {
  const { organizationId, limitKey } = input;
  await lockUsage(tx, organizationId, limitKey);
  const where = { organizationId_limitKey: { organizationId, limitKey } };
  const existing = await tx.organizationLimit.findUnique({ where, select: { id: true, value: true } });
  if (!existing) return null;
  await tx.organizationLimit.delete({ where });
  const previous = Number(existing.value);
  await writeLimitAudit(tx, "organization.limit.reset", existing.id, organizationId, { limitKey, previous });
  return { previous };
}

async function writeLimitAudit(
  tx: Tx,
  action: "organization.limit.set" | "organization.limit.reset",
  resourceId: string,
  organizationId: string,
  metadata: Record<string, string | number | null>,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId,
      actorType: "SYSTEM",
      action,
      resourceType: "organization_limit",
      resourceId,
      metadata: { source: "cli", ...metadata },
    },
  });
}
