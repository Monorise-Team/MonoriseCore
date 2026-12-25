import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/prisma/client.js";
import type { AccountStatus, DomainStatus, MailKind, OrganizationStatus } from "./generated/prisma/enums.js";

export * from "./generated/prisma/enums.js";
export { Prisma, PrismaClient } from "./generated/prisma/client.js";
export type * from "./generated/prisma/models.js";
export { uuidv7 } from "./ids.js";
export * from "./admin.js";
export * from "./support-entry.js";

const DOMAIN_TXT_PREFIX = "monorise-verification=";
export const MIN_DOMAIN_VERIFICATION_SECRET_LENGTH = 32;

/** Skrót SHA-256 (hex) tokenu (np. weryfikacji domeny lub zaproszenia), przechowywany w bazie zamiast samego tokenu. */
export function hashToken(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Wartość rekordu DNS TXT potwierdzającego domenę firmy (`monorise-verification=<32 znaki base64url>`).
 * Wyliczana deterministycznie z sekretu, identyfikatora firmy i domeny (w małych literach); w bazie
 * przechowujemy wyłącznie jej skrót (`verificationTokenHash`).
 */
export function domainTxtValue(secret: string, organizationId: string, domain: string): string {
  const code = createHmac("sha256", secret).update(`${organizationId}:${domain.toLowerCase()}`).digest("base64url");
  return `${DOMAIN_TXT_PREFIX}${code.slice(0, 32)}`;
}

/**
 * Porównuje skrót SHA-256 rekordu DNS TXT z zapisanym `verificationTokenHash` w stałym czasie
 * (`timingSafeEqual`), dzięki czemu rotacja sekretu nie unieważnia istniejących wierszy w bazie.
 */
export function matchesDomainTokenHash(txtRecord: string, expectedHash: string | null): boolean {
  if (!expectedHash) return false;
  const actual = Buffer.from(hashToken(txtRecord), "utf8");
  const expected = Buffer.from(expectedHash, "utf8");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Zbiera zdeduplikowane dopuszczalne skróty SHA-256 rekordu DNS TXT: zapisany w bazie
 * `verificationTokenHash` oraz (gdy podano bieżący sekret) skrót wartości wyliczonej z bieżącego
 * sekretu. Dzięki temu zmiana sekretu nie psuje oczekujących weryfikacji — pasuje zarówno stary
 * (już opublikowany w DNS), jak i nowy (pokazywany obecnie w interfejsie) rekord TXT.
 */
export function expectedDomainTokenHashes(options: {
  storedHash: string | null;
  currentSecret?: string | undefined;
  organizationId: string;
  domain: string;
}): string[] {
  const hashes = new Set<string>();
  if (options.storedHash) {
    hashes.add(options.storedHash);
  }
  const secret = options.currentSecret?.trim();
  if (secret) {
    hashes.add(hashToken(domainTxtValue(secret, options.organizationId, options.domain)));
  }
  return [...hashes];
}

/**
 * Porównuje rekord DNS TXT w stałym czasie z każdym z dopuszczalnych skrótów SHA-256
 * (bez wczesnego przerwania pętli).
 */
export function matchesAnyDomainTokenHash(txtRecord: string, expectedHashes: readonly string[]): boolean {
  let matched = false;
  for (const expectedHash of expectedHashes) {
    if (matchesDomainTokenHash(txtRecord, expectedHash)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * Czy dozwolone jest potwierdzanie domen bez DNS (`trustLocally: true`): wyłącznie gdy
 * `CORE_DEV_TRUST_DOMAINS=1` oraz `NODE_ENV` ma wartość `"development"` albo `"test"`.
 */
export function isDevTrustDomainsEnabled(
  env: { NODE_ENV?: string | undefined; CORE_DEV_TRUST_DOMAINS?: string | undefined } = process.env,
): boolean {
  return env.CORE_DEV_TRUST_DOMAINS === "1" && (env.NODE_ENV === "development" || env.NODE_ENV === "test");
}

/**
 * Wyznacza i waliduje sekret `CORE_DOMAIN_VERIFICATION_SECRET` (po przycięciu spacji):
 * - na produkcji (`NODE_ENV === "production"`) zawsze wymagany i musi mieć co najmniej 32 znaki
 *   (z pominięciem fazy budowania Next.js `isBuildPhase`), bez powrotu do `BETTER_AUTH_SECRET`,
 * - poza produkcją dopuszcza opcjonalny `fallback` (używany w `apps/auth` dla `BETTER_AUTH_SECRET`).
 */
export function resolveDomainVerificationSecret(options: {
  env?: { NODE_ENV?: string | undefined; CORE_DOMAIN_VERIFICATION_SECRET?: string | undefined };
  fallback?: () => string;
  isBuildPhase?: boolean;
}): string {
  const env = options.env ?? process.env;
  const trimmed = env.CORE_DOMAIN_VERIFICATION_SECRET?.trim() ?? "";
  const isProd = env.NODE_ENV === "production";

  if (isProd) {
    if (options.isBuildPhase) {
      return "build-time-domain-verification-secret-0000";
    }
    if (trimmed.length < MIN_DOMAIN_VERIFICATION_SECRET_LENGTH) {
      throw new Error(
        `Zmienna środowiskowa CORE_DOMAIN_VERIFICATION_SECRET jest wymagana na produkcji i musi mieć co najmniej ${MIN_DOMAIN_VERIFICATION_SECRET_LENGTH} znaki`,
      );
    }
    return trimmed;
  }

  if (trimmed.length > 0) {
    return trimmed;
  }
  if (options.fallback) {
    return options.fallback();
  }
  throw new Error("Brak zmiennej środowiskowej CORE_DOMAIN_VERIFICATION_SECRET (lokalnie: pnpm setup:env)");
}

/** Klient transakcji: to samo API co PrismaClient, bez metod sterujących połączeniem. */
export type Tx = Prisma.TransactionClient;

/**
 * Klient bazy monorise_core. Aplikacje łączą się rolą core_app (bez uprawnień właściciela tabel i bez
 * BYPASSRLS), więc dane firm są dostępne tylko przez withOrganization (ADR-0037).
 */
export function createDb(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

/**
 * Działanie w imieniu jednej firmy. Ustawia zmienną transakcji app.organization_id, z której korzystają
 * polityki RLS; po zakończeniu transakcji wartość znika, więc nie przecieka między połączeniami z puli.
 * Identyfikator firmy pochodzi zawsze z zaufanego źródła (token, sesja), nigdy z treści żądania.
 */
export async function withOrganization<T>(
  db: PrismaClient,
  organizationId: string,
  fn: (tx: Tx) => Promise<T>,
  options: { timeout?: number } = {},
): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${organizationId}, true)`;
    return fn(tx);
  }, options);
}

export interface AccountClaims {
  organizationId: string;
  employeeId: string;
  authzRevision: number;
  accountStatus: AccountStatus;
  organizationStatus: OrganizationStatus;
}

/** Dane do tokenu (ADR-0023) po identyfikatorze konta; jedyne wyszukiwanie kont ponad granicą firm. */
export async function accountClaims(db: PrismaClient | Tx, accountId: string): Promise<AccountClaims | null> {
  const rows = await db.$queryRaw<
    {
      organization_id: string;
      employee_id: string;
      authz_revision: number;
      account_status: AccountStatus;
      organization_status: OrganizationStatus;
    }[]
  >`SELECT * FROM public.account_claims(${accountId}::uuid)`;
  const row = rows[0];
  return row
    ? {
        organizationId: row.organization_id,
        employeeId: row.employee_id,
        authzRevision: row.authz_revision,
        accountStatus: row.account_status,
        organizationStatus: row.organization_status,
      }
    : null;
}

/** Dlaczego konto musi mieć drugi składnik logowania (ADR-0117). */
export type MfaRequirementReason = "OWNER" | "ORGANIZATION" | "PERMISSION";

/**
 * Czy konto musi mieć MFA (ADR-0117) i dlaczego: Owner firmy, firma wymaga MFA od wszystkich
 * (`mfaRequiredForAll`) albo konto ma teraz aktywną rolę z uprawnieniem `requiresMfa` (każde `core.*` poza
 * `core.audit.read` i uprawnienia produktów oznaczone `mfa: true`), w dowolnym zakresie. Zarchiwizowane
 * role, wycofane uprawnienia oraz przypisania wygasłe i przyszłe się nie liczą (jak w migawce uprawnień).
 * Zwraca `null`, gdy MFA nie jest wymagane albo konto nie należy do żadnej firmy.
 */
export async function accountMfaRequirement(
  db: PrismaClient,
  accountId: string,
  now: Date = new Date(),
): Promise<MfaRequirementReason | null> {
  const claims = await accountClaims(db, accountId);
  if (!claims) return null;
  return withOrganization(db, claims.organizationId, async (tx) => {
    const organization = await tx.organization.findUnique({
      where: { id: claims.organizationId },
      select: { ownerAccountId: true, mfaRequiredForAll: true },
    });
    if (!organization) return null;
    if (organization.ownerAccountId === accountId) return "OWNER";
    if (organization.mfaRequiredForAll) return "ORGANIZATION";
    const assignment = await tx.roleAssignment.findFirst({
      where: { accountId, ...mfaRoleAssignmentWhere(now) },
      select: { id: true },
    });
    return assignment ? "PERMISSION" : null;
  });
}

/** Aktywne teraz przypisanie roli, która ma niewycofane uprawnienie spełniające warunek `permission`. */
function activeRoleAssignmentWhere(
  now: Date,
  permission: Prisma.PermissionWhereInput,
): Prisma.RoleAssignmentWhereInput {
  return {
    AND: [
      { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
      { OR: [{ validUntil: null }, { validUntil: { gt: now } }] },
    ],
    role: {
      archivedAt: null,
      permissions: { some: { permission: { ...permission, deprecatedAt: null } } },
    },
  };
}

/** Aktywne przypisanie roli, która ma uprawnienie wymagające MFA (ADR-0117). */
function mfaRoleAssignmentWhere(now: Date): Prisma.RoleAssignmentWhereInput {
  return activeRoleAssignmentWhere(now, { requiresMfa: true });
}

/** Aplikacje, które osoba może otworzyć (ADR-0118). */
export interface AccountApps {
  /** Klucze produktów z aktywnym dostępem, posortowane, np. `["kivotasks", "timotime"]`. */
  products: string[];
  /** Czy osoba może otworzyć Portal („Panel firmy”). */
  portal: boolean;
}

/**
 * Aplikacje konta (ADR-0118), jedna reguła dla `GET /core/v1/me` (przełącznik aplikacji) i strony konta
 * w `apps/auth`: produkty z aktywnym dostępem firmy (`Entitlement`) i konta (`AppAccess`), a dla Ownera
 * wszystkie produkty firmy. Portal otwiera Owner i osoba, która ma choć jedno aktywne uprawnienie `core.*`
 * w dowolnym zakresie. Konto nieaktywne nie ma aplikacji. Wywołuj w transakcji `withOrganization` tej firmy.
 */
export async function accountApps(
  tx: Tx,
  account: { id: string; status: AccountStatus; isOwner: boolean },
  now: Date = new Date(),
): Promise<AccountApps> {
  if (account.status !== "ACTIVE") return { products: [], portal: false };
  const entitlements = await tx.entitlement.findMany({
    where: {
      status: "ACTIVE",
      startsAt: { lte: now },
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      ...(account.isOwner
        ? {}
        : { product: { appAccesses: { some: { accountId: account.id, status: "ACTIVE" as const } } } }),
    },
    select: { product: { select: { key: true } } },
  });
  const portalAssignment = account.isOwner
    ? null
    : await tx.roleAssignment.findFirst({
        where: { accountId: account.id, ...activeRoleAssignmentWhere(now, { key: { startsWith: "core." } }) },
        select: { id: true },
      });
  return {
    products: [...new Set(entitlements.map((entitlement) => entitlement.product.key))].sort(),
    portal: account.isOwner || portalAssignment !== null,
  };
}

/**
 * Które z podanych kont firmy muszą mieć MFA (ta sama reguła co `accountMfaRequirement`), jednym zapytaniem
 * dla strony listy. Wywołuj w transakcji `withOrganization` tej firmy.
 */
export async function mfaRequiredAccountIds(
  tx: Tx,
  organizationId: string,
  accountIds: readonly string[],
  now: Date = new Date(),
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { ownerAccountId: true, mfaRequiredForAll: true },
  });
  if (!organization) return new Set();
  if (organization.mfaRequiredForAll) return new Set(accountIds);
  const assignments = await tx.roleAssignment.findMany({
    where: { accountId: { in: [...accountIds] }, ...mfaRoleAssignmentWhere(now) },
    select: { accountId: true },
    distinct: ["accountId"],
  });
  const required = new Set(assignments.map((assignment) => assignment.accountId));
  if (organization.ownerAccountId && accountIds.includes(organization.ownerAccountId)) {
    required.add(organization.ownerAccountId);
  }
  return required;
}

/**
 * Reset MFA konta przez administratora (ADR-0117): usuwa aplikację z kodami i kody zapasowe, klucze dostępu
 * i zaufane urządzenia, wyłącza drugi krok logowania oraz kończy sesje i cofa tokeny OAuth konta. Przy
 * następnym logowaniu osoba ustawia MFA od nowa, jeśli jest wymagane.
 */
export async function resetAccountMfa(tx: Tx, userId: string): Promise<ResetAccountMfaResult> {
  const totp = await tx.authTwoFactor.deleteMany({ where: { userId, verified: true } });
  await tx.authTwoFactor.deleteMany({ where: { userId } });
  const passkeys = await tx.authPasskey.deleteMany({ where: { userId } });
  const trustedDevices = await tx.authVerification.deleteMany({
    where: { value: userId, identifier: { startsWith: TRUSTED_DEVICE_IDENTIFIER_PREFIX } },
  });
  await tx.authUser.update({ where: { id: userId }, data: { twoFactorEnabled: false } });
  const revoked = await revokeUserAuthTokens(tx, userId);
  return {
    removedTotp: totp.count > 0,
    removedPasskeys: passkeys.count,
    forgottenTrustedDevices: trustedDevices.count,
    ...revoked,
  };
}

/** Przedrostek identyfikatora zaufanego urządzenia w `auth.verifications` (wtyczka twoFactor Better Auth). */
export const TRUSTED_DEVICE_IDENTIFIER_PREFIX = "trust-device-";

export interface ResetAccountMfaResult extends RevokedUserAuthTokens {
  removedTotp: boolean;
  removedPasskeys: number;
  forgottenTrustedDevices: number;
}

/** Do której firmy należy zweryfikowana (`VERIFIED`) domena (samorejestracja, CLI, domeny; ADR-0019). */
export async function domainOwner(
  db: PrismaClient | Tx,
  domain: string,
): Promise<{ organizationId: string; status: DomainStatus } | null> {
  const rows = await db.$queryRaw<{ organization_id: string; domain_status: DomainStatus }[]>`
    SELECT * FROM public.domain_owner(${domain}::citext)`;
  const row = rows[0];
  return row ? { organizationId: row.organization_id, status: row.domain_status } : null;
}

/**
 * Usuwa niezweryfikowane, niegłówne roszczenia innych firm do `domain` w tej samej transakcji
 * `withOrganization`, w której bieżąca firma zweryfikowała domenę (zasada „wygrywa weryfikacja”).
 * Nie usuwa głównych niezweryfikowanych domen innych firm (samorejestracja w toku).
 */
export async function releaseCompetingDomainClaims(tx: Tx, domain: string): Promise<number> {
  const rows = await tx.$queryRaw<{ deleted: number }[]>`
    SELECT "public"."organization_domains_release_competing_claims"(${domain}::citext) AS deleted`;
  return rows[0]?.deleted ?? 0;
}

/** Wyszukiwanie firmy i zaproszenia po skrócie tokenu z linku aktywacyjnego (ADR-0021). */
export async function invitationByTokenHash(
  db: PrismaClient | Tx,
  tokenHash: string,
): Promise<{ organizationId: string; invitationId: string } | null> {
  const rows = await db.$queryRaw<{ organization_id: string; invitation_id: string }[]>`
    SELECT * FROM public.invitation_by_token_hash(${tokenHash}::text)`;
  const row = rows[0];
  return row ? { organizationId: row.organization_id, invitationId: row.invitation_id } : null;
}

/** Usuwa porcję wygasłych kluczy `Idempotency-Key` ponad granicą firm (funkcja `SECURITY DEFINER`). */
export async function cleanupExpiredIdempotencyKeys(db: PrismaClient | Tx, limit = 1000): Promise<number> {
  const rows = await db.$queryRaw<{ deleted: number }[]>`
    SELECT "public"."idempotency_keys_cleanup_expired"(${limit}::integer) AS deleted`;
  return rows[0]?.deleted ?? 0;
}

/**
 * Usuwa zapis tego samego telefonu u innej osoby, także z innej firmy (`public.push_device_release`,
 * `SECURITY DEFINER`), i blokuje ten telefon do końca transakcji. Zwraca liczbę usuniętych zapisów.
 */
export async function releasePushDevice(tx: Tx, token: string, accountId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ released: number }[]>`
    SELECT "public"."push_device_release"(${token}::text, ${accountId}::uuid) AS released`;
  return rows[0]?.released ?? 0;
}

/** Usuwa porcję telefonów bez otwarcia aplikacji od 30 dni (`public.push_devices_cleanup`, `SECURITY DEFINER`). */
export async function cleanupUnusedPushDevices(db: PrismaClient | Tx, limit = 1000): Promise<number> {
  const rows = await db.$queryRaw<{ deleted: number }[]>`
    SELECT "public"."push_devices_cleanup"(${limit}::integer) AS deleted`;
  return rows[0]?.deleted ?? 0;
}

export interface ClaimedPushJob {
  id: string;
  organizationId: string;
  attempts: number;
  /** Od zlecenia minęła godzina: takiego powiadomienia już nie wysyłamy. */
  expired: boolean;
}

/**
 * Rezerwuje porcję powiadomień push gotowych do wysłania (`public.push_outbox_claim`, `SECURITY DEFINER`), według
 * zegara bazy. `organizationId` zawęża ją do jednej firmy; bez niego obejmuje wszystkie (proces w tle).
 */
export async function claimPushJobs(
  db: PrismaClient | Tx,
  options: { limit: number; leaseMs: number; organizationId?: string | undefined },
): Promise<ClaimedPushJob[]> {
  return db.$queryRaw<ClaimedPushJob[]>`
    SELECT * FROM "public"."push_outbox_claim"(
      ${options.limit}::integer, ${options.leaseMs}::integer, ${options.organizationId ?? null}::uuid)`;
}

export interface ClaimedPushReceipt {
  id: string;
  organizationId: string;
  ticketId: string;
}

/**
 * Rezerwuje wysłane powiadomienia, o których potwierdzenie trzeba zapytać Expo
 * (`public.push_outbox_claim_receipts`, `SECURITY DEFINER`). Kolejne pytanie jest możliwe po `retryMs`.
 */
export async function claimPushReceipts(
  db: PrismaClient | Tx,
  options: { limit: number; retryMs: number; organizationId?: string | undefined },
): Promise<ClaimedPushReceipt[]> {
  return db.$queryRaw<ClaimedPushReceipt[]>`
    SELECT * FROM "public"."push_outbox_claim_receipts"(
      ${options.limit}::integer, ${options.retryMs}::integer, ${options.organizationId ?? null}::uuid)`;
}

/** Usuwa porcję wpisów kolejki push starszych niż 30 dni (`public.push_outbox_cleanup`, `SECURITY DEFINER`). */
export async function cleanupPushOutbox(db: PrismaClient | Tx, limit = 1000): Promise<number> {
  const rows = await db.$queryRaw<{ deleted: number }[]>`
    SELECT "public"."push_outbox_cleanup"(${limit}::integer) AS deleted`;
  return rows[0]?.deleted ?? 0;
}

/**
 * Czy to aplikacja na telefon (ADR-0124): klient publiczny z rejestru, który wraca własnym adresem aplikacji
 * (np. `kivotasks://oauth/callback`). Aplikacja na komputer wraca na 127.0.0.1, więc nią nie jest.
 */
export async function isPhoneOAuthClient(db: PrismaClient | Tx, clientId: string): Promise<boolean> {
  const client = await db.authOAuthClient.findUnique({
    where: { clientId },
    select: { applicationType: true, redirectUris: true, disabled: true },
  });
  if (!client || client.disabled || client.applicationType !== "native") return false;
  return client.redirectUris.some((uri) => !/^https?:/i.test(uri));
}

export interface ClaimedMailOutboxJob {
  id: string;
  organizationId: string;
  kind: MailKind;
  invitationId: string | null;
  notificationId: string | null;
  attempts: number;
}

/**
 * Atomowo rezerwuje porcję gotowych zadań z kolejki poczty (`public.mail_outbox_claim`, `SECURITY DEFINER`),
 * zawsze według zegara bazy `now()`, ustawiając dzierżawę `lockedUntil` i podbijając `attempts` oraz `lastAttemptAt`.
 */
export async function claimMailOutboxJobs(
  db: PrismaClient | Tx,
  options: { limit?: number | undefined; leaseMs?: number | undefined } = {},
): Promise<ClaimedMailOutboxJob[]> {
  const limit = options.limit ?? 20;
  const leaseMs = options.leaseMs ?? 90_000;
  return db.$queryRaw<ClaimedMailOutboxJob[]>`
    SELECT * FROM "public"."mail_outbox_claim"(${limit}::integer, ${leaseMs}::integer)`;
}

/**
 * Usuwa porcję zadań `SENT`, `CANCELLED` oraz zastąpionych `FAILED` starszych niż 30 dni ponad granicą firm
 * (`public.mail_outbox_cleanup`, `SECURITY DEFINER`, zawsze według zegara bazy `now()`).
 */
export async function cleanupMailOutbox(db: PrismaClient | Tx, limit = 1000): Promise<number> {
  const rows = await db.$queryRaw<{ deleted: number }[]>`
    SELECT "public"."mail_outbox_cleanup"(${limit}::integer) AS deleted`;
  return rows[0]?.deleted ?? 0;
}

export interface ClaimedDataExportPart {
  organizationId: string;
  exportId: string;
  partId: string;
  attempt: number;
  leaseUntil: Date;
  createdAt: Date;
}

/**
 * Atomowo rezerwuje najstarszą otwartą część eksportu wskazanego produktu (`null` = część samego Core)
 * przez `public.data_export_claim` (`SECURITY DEFINER`, `core_lookup`, zawsze według zegara bazy `now()`).
 */
export async function claimDataExportPart(
  db: PrismaClient | Tx,
  options: { productId: string | null; leaseMs: number },
): Promise<ClaimedDataExportPart | null> {
  const rows = await db.$queryRaw<ClaimedDataExportPart[]>`
    SELECT * FROM "public"."data_export_claim"(${options.productId}::uuid, ${options.leaseMs}::integer)`;
  return rows[0] ?? null;
}

export interface AttentionDataExport {
  organizationId: string;
  exportId: string;
}

/**
 * Zwraca eksporty wymagające obsługi przez worker (`PREPARING` starsze niż 24 h albo `PARTIAL`/`READY`
 * po `expiresAt`) przez `public.data_exports_attention` (`SECURITY DEFINER`, `core_lookup`).
 */
export async function listAttentionDataExports(db: PrismaClient | Tx, limit = 100): Promise<AttentionDataExport[]> {
  return db.$queryRaw<AttentionDataExport[]>`
    SELECT * FROM "public"."data_exports_attention"(${limit}::integer)`;
}

export interface ClaimedDataDeletionPart {
  organizationId: string;
  requestId: string;
  attempt: number;
  leaseUntil: Date;
}

/**
 * Atomowo rezerwuje dla produktu najstarsze niepotwierdzone zlecenie usunięcia firmy
 * (`public.data_deletion_claim`, `SECURITY DEFINER`, `core_lookup`, według zegara bazy `now()`).
 */
export async function claimDataDeletionPart(
  db: PrismaClient | Tx,
  options: { productId: string; leaseMs: number },
): Promise<ClaimedDataDeletionPart | null> {
  const rows = await db.$queryRaw<ClaimedDataDeletionPart[]>`
    SELECT * FROM "public"."data_deletion_claim"(${options.productId}::uuid, ${options.leaseMs}::integer)`;
  return rows[0] ?? null;
}

/**
 * Firmy po końcu umowy, którymi musi zająć się worker: przypomnienie, zlecenie usunięcia, ponaglenie albo usunięcie
 * z Core (`public.organization_deletions_attention`, `SECURITY DEFINER`, `core_lookup`).
 */
export async function listAttentionOrganizationDeletions(db: PrismaClient | Tx, limit = 100): Promise<string[]> {
  const rows = await db.$queryRaw<{ organizationId: string }[]>`
    SELECT * FROM "public"."organization_deletions_attention"(${limit}::integer)`;
  return rows.map(({ organizationId }) => organizationId);
}

export interface ExpiredSupportAccess {
  organizationId: string;
  grantId: string;
}

/**
 * Zgody na dostęp serwisowy, którym minął termin, a mają jeszcze stan `ACTIVE`
 * (`public.support_access_expired`, `SECURITY DEFINER`, `core_lookup`, według zegara bazy `now()`).
 */
export async function listExpiredSupportAccess(db: PrismaClient | Tx, limit = 100): Promise<ExpiredSupportAccess[]> {
  return db.$queryRaw<ExpiredSupportAccess[]>`
    SELECT * FROM "public"."support_access_expired"(${limit}::integer)`;
}

/**
 * Faktury firm, których danych już nie ma, z minionym terminem przechowywania, według `id`
 * (`public.expired_invoices`, `SECURITY DEFINER`, `core_lookup`, według zegara bazy, ADR-0127).
 */
export async function listExpiredInvoices(
  db: PrismaClient | Tx,
  query: { afterId?: string | undefined; take: number },
): Promise<{ organizationId: string; id: string }[]> {
  return db.$queryRaw<{ organizationId: string; id: string }[]>`
    SELECT * FROM "public"."expired_invoices"(${query.afterId ?? null}::uuid, ${query.take}::integer)`;
}

export interface RevokedUserAuthTokens {
  accessTokens: number;
  refreshTokens: number;
  sessions: number;
}

/**
 * Usuwa wszystkie tokeny dostępu i odświeżania OAuth (włącznie z obróconymi w 20-sekundowym oknie powtórki)
 * oraz sesje Better Auth i telefony do powiadomień push wskazanego konta w bieżącej transakcji.
 * Wywoływane wyłącznie dla `userId` rozwiązanego wcześniej z danych bieżącej firmy pod RLS.
 */
export async function revokeUserAuthTokens(tx: Tx, userId: string): Promise<RevokedUserAuthTokens> {
  const accessTokens = await tx.authOAuthAccessToken.deleteMany({ where: { userId } });
  const refreshTokens = await tx.authOAuthRefreshToken.deleteMany({ where: { userId } });
  const sessions = await tx.authSession.deleteMany({ where: { userId } });
  // Po tokenach: zapis telefonu trzyma blokadę na tokenie odświeżania, więc nie prześlizgnie się obok (ADR-0124)
  await tx.pushDevice.deleteMany({ where: { accountId: userId } });
  return {
    accessTokens: accessTokens.count,
    refreshTokens: refreshTokens.count,
    sessions: sessions.count,
  };
}
