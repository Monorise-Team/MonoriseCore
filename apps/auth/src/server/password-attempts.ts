import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getIP, getSessionFromCtx, isAPIError } from "better-auth/api";
import { passwordBlockedMessage, signInBlockedMessage, TOO_MANY_PASSWORD_ATTEMPTS } from "@/lib/password-attempts";
import { config } from "./config";
import { db } from "./db";

/**
 * Limit błędnych haseł (ADR-0024). Liczniki są w bazie, więc działają przy kilku serwerach logowania:
 * - konto: 10 błędnych haseł w 15 minut ze wszystkich nieznanych urządzeń razem, więc zmiana adresu nic nie da,
 * - znane urządzenie: osobny licznik przeglądarki, w której ta osoba już się zalogowała. Obca osoba może
 *   zatrzymać tylko licznik nieznanych urządzeń, więc nie zablokuje Annie logowania na jej laptopie,
 * - adres sieciowy: 100 błędnych haseł w 15 minut na dowolne konta (jedno hasło sprawdzane na wielu osobach).
 *   Poprawne hasła się nie liczą, więc cała firma za jednym łączem loguje się bez przeszkód,
 * - sesja: 10 błędnych haseł w 15 minut na stronie konta, gdy ktoś przejął zalogowaną przeglądarkę.
 *
 * Próba liczy się przed sprawdzeniem hasła, a poprawne hasło ją oddaje. Dzięki temu wiele zapytań naraz nie
 * przekroczy limitu. W przerwie nie sprawdzamy hasła, więc odpowiedź nie mówi, czy było poprawne, ani czy konto
 * istnieje. Zapytania w przerwie jej nie wydłużają.
 */
export const PASSWORD_ATTEMPT_WINDOW_SECONDS = 15 * 60;
export const MAX_ACCOUNT_ATTEMPTS = 10;
export const MAX_ADDRESS_ATTEMPTS = 100;

/** Znane urządzenie: ciasteczko po pełnym logowaniu albo ustawieniu nowego hasła z linku. */
export const KNOWN_DEVICE_COOKIE = "known_device";
export const KNOWN_DEVICE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
/** Ostatnio używane konta w jednym ciasteczku: wspólny komputer nie może go powiększać bez końca. */
export const MAX_KNOWN_ACCOUNTS = 10;

/** Trasy ze sprawdzeniem hasła osoby, która ma już sesję. */
const SESSION_PASSWORD_PATHS: ReadonlySet<string> = new Set([
  "/change-password",
  "/verify-password",
  "/two-factor/enable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
]);

/** Dokończenie logowania telefonu kodem QR (ADR-0126, `qr-sign-in.ts`). */
export const QR_SIGN_IN_PATH = "/qr-sign-in/finish";

/** Trasy, które kończą logowanie: po nich przeglądarka jest znanym urządzeniem konta. */
const SIGNED_IN_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/passkey/verify-authentication",
  "/verify-email",
  QR_SIGN_IN_PATH,
]);

/** Błędy po poprawnym haśle. Każdy inny błąd zostawia próbę policzoną. */
const RIGHT_PASSWORD_ERRORS: ReadonlySet<string> = new Set(["EMAIL_NOT_VERIFIED", "FAILED_TO_CREATE_SESSION"]);

interface Counter {
  key: string;
  max: number;
  /** Okno licznika w sekundach; domyślnie 15 minut. */
  window?: number;
}

function hmac(purpose: string, ...values: string[]): string {
  return createHmac("sha256", config.secret)
    .update(["password-attempts", purpose, ...values].join("\n"))
    .digest("hex");
}

const normalizeEmail = (email: string) => email.toLowerCase();

const sessionCounter = (userId: string): Counter => ({ key: hmac("session", userId), max: MAX_ACCOUNT_ATTEMPTS });

/** Kody QR do logowania telefonu: najwyżej 10 na godzinę na konto (ADR-0126). */
export const MAX_QR_CODES_PER_HOUR = 10;
export const qrCodeCounter = (userId: string): Counter => ({
  key: hmac("qr-code", userId),
  max: MAX_QR_CODES_PER_HOUR,
  window: 60 * 60,
});

/** Liczniki logowania hasłem w kolejności sprawdzania. Znane urządzenie ma tylko swój. */
export function signInCounters(email: string, device: string | null, address: string | null): Counter[] {
  const account = normalizeEmail(email);
  if (device) return [{ key: hmac("device", account, device), max: MAX_ACCOUNT_ATTEMPTS }];
  return [
    ...(address ? [{ key: hmac("address", address), max: MAX_ADDRESS_ATTEMPTS }] : []),
    { key: hmac("account", account), max: MAX_ACCOUNT_ATTEMPTS },
  ];
}

// ── Liczniki w bazie ──────────────────────────────────────────────────────────────────────────────

/** Zajmuje jedną próbę (jedno atomowe zapytanie, czas bazy). Zwraca sekundy do końca przerwy albo `null`. */
async function takeOne({ key, max, window = PASSWORD_ATTEMPT_WINDOW_SECONDS }: Counter): Promise<number | null> {
  const taken = await db.$queryRaw<{ failures: number }[]>`
    INSERT INTO "auth"."password_attempts" AS p ("key", "failures", "expiresAt")
    VALUES (${key}, 1, now() + make_interval(secs => ${window}::int))
    ON CONFLICT ("key") DO UPDATE SET
      "failures" = CASE WHEN p."expiresAt" <= now() THEN 1 ELSE p."failures" + 1 END,
      "expiresAt" = CASE WHEN p."expiresAt" <= now() THEN EXCLUDED."expiresAt" ELSE p."expiresAt" END
    WHERE p."expiresAt" <= now() OR p."failures" < ${max}::int
    RETURNING p."failures"`;
  if (taken[0]) {
    if (taken[0].failures === 1) void deleteExpired();
    return null;
  }
  const [blocked] = await db.$queryRaw<{ seconds: number }[]>`
    SELECT CEIL(EXTRACT(EPOCH FROM "expiresAt" - now()))::int AS "seconds"
    FROM "auth"."password_attempts" WHERE "key" = ${key}`;
  return Math.max(1, blocked?.seconds ?? 1);
}

async function giveBackOne({ key }: Counter): Promise<void> {
  await db.$executeRaw`
    UPDATE "auth"."password_attempts" SET "failures" = "failures" - 1
    WHERE "key" = ${key} AND "failures" > 0 AND "expiresAt" > now()`;
}

/** Sprzątanie przy okazji nowego licznika, po kawałku i bez czekania na nie. */
async function deleteExpired(): Promise<void> {
  try {
    await db.$executeRaw`
      DELETE FROM "auth"."password_attempts" WHERE "key" IN (
        SELECT "key" FROM "auth"."password_attempts" WHERE "expiresAt" <= now()
        ORDER BY "expiresAt" LIMIT 100 FOR UPDATE SKIP LOCKED)`;
  } catch (error) {
    console.error("Nie udało się usunąć wygasłych liczników haseł", error);
  }
}

/** Zajmuje próbę we wszystkich licznikach albo w żadnym. Zwraca sekundy do końca przerwy albo `null`. */
export async function takeAttempt(counters: readonly Counter[]): Promise<number | null> {
  for (const [index, counter] of counters.entries()) {
    const retryAfter = await takeOne(counter);
    if (retryAfter === null) continue;
    await giveBackAttempt(counters.slice(0, index));
    return retryAfter;
  }
  return null;
}

/** Oddaje próbę, gdy hasło było poprawne. */
export async function giveBackAttempt(counters: readonly Counter[]): Promise<void> {
  for (const counter of counters) await giveBackOne(counter);
}

export type LimitedPasswordCheck = "correct" | "wrong" | { retryAfter: number };

/** Hasło osoby z sesją sprawdzane poza trasami Better Auth (akcje na stronie konta). */
export async function checkWithSessionLimit(
  userId: string,
  check: () => Promise<boolean>,
): Promise<LimitedPasswordCheck> {
  const counters = [sessionCounter(userId)];
  const retryAfter = await takeAttempt(counters);
  if (retryAfter !== null) return { retryAfter };
  if (!(await check())) return "wrong";
  await giveBackAttempt(counters);
  return "correct";
}

// ── Znane urządzenie ──────────────────────────────────────────────────────────────────────────────

/** Wpis ciasteczka: skrót konta (bez adresu e-mail) i losowy znacznik tej przeglądarki dla tego konta. */
const KNOWN_ACCOUNT = /^([0-9a-f]{16})\.([0-9a-f]{32})$/;
const accountTag = (email: string) => hmac("tag", normalizeEmail(email)).slice(0, 16);

function knownAccounts(cookie: string | null | undefined | false): { tag: string; device: string }[] {
  if (!cookie) return [];
  return cookie.split("~").flatMap((entry) => {
    const match = KNOWN_ACCOUNT.exec(entry);
    return match ? [{ tag: match[1]!, device: match[2]! }] : [];
  });
}

/** Znacznik tej przeglądarki dla konta z podpisanego ciasteczka albo `null` (nieznane urządzenie). */
export function knownDevice(cookie: string | null | undefined | false, email: string): string | null {
  const tag = accountTag(email);
  return knownAccounts(cookie).find((entry) => entry.tag === tag)?.device ?? null;
}

/**
 * Nowa wartość ciasteczka po zalogowaniu: konto przechodzi na początek i zachowuje swój znacznik. `fresh` daje
 * nowy znacznik, a z nim pusty licznik: po ustawieniu nowego hasła z linku osoba loguje się od razu, także gdy
 * wcześniej zatrzymał ją limit.
 */
export function rememberDevice(cookie: string | null | undefined | false, email: string, fresh = false): string {
  const tag = accountTag(email);
  const entries = knownAccounts(cookie);
  const current = fresh ? undefined : entries.find((entry) => entry.tag === tag)?.device;
  return [{ tag, device: current ?? randomBytes(16).toString("hex") }, ...entries.filter((entry) => entry.tag !== tag)]
    .slice(0, MAX_KNOWN_ACCOUNTS)
    .map((entry) => `${entry.tag}.${entry.device}`)
    .join("~");
}

/** Konto, które w tym żądaniu ustawiło nowe hasło z linku (z haka `onPasswordReset`). */
const resetEmails = new WeakMap<Request, string>();

export function rememberPasswordReset(request: Request | undefined, email: string): void {
  if (request) resetEmails.set(request, email);
}

// ── Wtyczka Better Auth ───────────────────────────────────────────────────────────────────────────

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "::1"]);

/** Adres do limitu, ustalony tak samo jak w limitach Better Auth (IPv6: cała sieć /64). Lokalnie brak. */
function limitedAddress(ctx: HookContext): string | null {
  const address = ctx.headers ? getIP(ctx.headers, ctx.context.options) : null;
  return address && !LOOPBACK.has(address) ? address : null;
}

function readDeviceCookie(ctx: HookContext) {
  return ctx.getSignedCookie(ctx.context.createAuthCookie(KNOWN_DEVICE_COOKIE).name, ctx.context.secret);
}

async function writeDeviceCookie(ctx: HookContext, email: string, fresh: boolean): Promise<void> {
  const cookie = ctx.context.createAuthCookie(KNOWN_DEVICE_COOKIE, { maxAge: KNOWN_DEVICE_MAX_AGE_SECONDS });
  const value = rememberDevice(await readDeviceCookie(ctx), email, fresh);
  await ctx.setSignedCookie(cookie.name, value, ctx.context.secret, cookie.attributes);
}

/** Liczniki tego żądania; brak, gdy żądanie nie sprawdza hasła. Haki przed i po muszą dostać to samo. */
async function countersOf(ctx: HookContext): Promise<Counter[]> {
  if (ctx.path === "/sign-in/email") {
    const email = (ctx.body as { email?: unknown } | undefined)?.email;
    if (typeof email !== "string") return [];
    return signInCounters(email, knownDevice(await readDeviceCookie(ctx), email), limitedAddress(ctx));
  }
  const session = await getSessionFromCtx(ctx);
  return session ? [sessionCounter(session.user.id)] : [];
}

const checksPassword = (path: string | undefined) =>
  path !== undefined && (path === "/sign-in/email" || SESSION_PASSWORD_PATHS.has(path));

/** Limit błędnych haseł i znane urządzenia. Musi stać po wtyczce twoFactor: ona cofa sesję przed kodem. */
export function passwordAttempts(): BetterAuthPlugin {
  return {
    id: "monorise-password-attempts",
    hooks: {
      before: [
        {
          matcher: (ctx) => checksPassword(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const retryAfter = await takeAttempt(await countersOf(ctx));
            if (retryAfter === null) return;
            const message = ctx.path === "/sign-in/email" ? signInBlockedMessage : passwordBlockedMessage;
            throw new APIError(
              "TOO_MANY_REQUESTS",
              { code: TOO_MANY_PASSWORD_ATTEMPTS, message: message(retryAfter) },
              { "Retry-After": String(retryAfter) },
            );
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => checksPassword(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context;
            const code = isAPIError(returned) ? (returned.body as { code?: string } | undefined)?.code : undefined;
            if (returned instanceof Error && !RIGHT_PASSWORD_ERRORS.has(code ?? "")) return;
            await giveBackAttempt(await countersOf(ctx));
          }),
        },
        {
          matcher: (ctx) => ctx.path !== undefined && SIGNED_IN_PATHS.has(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const email = ctx.context.newSession?.user.email;
            if (email) await writeDeviceCookie(ctx, email, false);
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/reset-password",
          handler: createAuthMiddleware(async (ctx) => {
            const email = ctx.request ? resetEmails.get(ctx.request) : undefined;
            if (email && !(ctx.context.returned instanceof Error)) await writeDeviceCookie(ctx, email, true);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
