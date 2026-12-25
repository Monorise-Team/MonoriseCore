import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { accountClaims, hashToken, isPhoneOAuthClient, uuidv7, withOrganization, type Tx } from "@core/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { QR_STEP_SECONDS } from "@/lib/qr-sign-in";
import { canSignIn } from "./account-chooser";
import { config } from "./config";
import { db } from "./db";
import { securityMail, sendMailInBackground } from "./mail";
import type { SessionFactors } from "./mfa";
import { QR_SIGN_IN_PATH, qrCodeCounter, takeAttempt } from "./password-attempts";
import { requestInfo, type RequestInfo } from "./request-info";
import { parseClientId } from "./return-to-product";

/**
 * Logowanie telefonu kodem QR (ADR-0126). Kod powstaje tylko na zalogowanym komputerze i loguje tylko na konto tej
 * osoby, więc podsunięty cudzy kod nikomu nie da dostępu. Przebieg, każdy krok najwyżej 2 minuty:
 * 1. komputer: osoba potwierdza się (`qr-confirmation.ts`) i widzi kod,
 * 2. telefon: aplikacja otwiera logowanie Core z kodem, a Core pokazuje numer kontrolny,
 * 3. komputer: osoba wpisuje numer; jeden błędny unieważnia kod,
 * 4. telefon: osoba potwierdza nazwisko i firmę, a Core zakłada telefonowi własną sesję.
 *
 * Każdy krok to jedno zapytanie z warunkiem, według zegara bazy, więc dwa telefony naraz nie użyją jednego kodu.
 */
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const randomSecret = () => randomBytes(32).toString("base64url");

/** Adres w kodzie QR. Otwarty zwykłym aparatem pokazuje tylko podpowiedź, żeby zeskanować go w aplikacji. */
export const qrSignInUrl = (code: string): string => new URL(`/qr#${code}`, config.authUrl).toString();

// ── Komputer ──────────────────────────────────────────────────────────────────────────────────────

/** Sesja komputera, na którym powstał kod: tylko ona widzi jego stan i może wpisać numer. */
export interface QrComputer {
  userId: string;
  sessionId: string;
}

/**
 * Nowy kod dla konta; poprzedni od razu przestaje działać. `factors` opisuje, czym osoba potwierdziła się przed
 * pokazaniem kodu, i takie pola dostanie sesja telefonu. Najwyżej 10 kodów na godzinę na konto.
 */
export async function createQrSignIn(
  computer: QrComputer,
  factors: SessionFactors,
): Promise<{ id: string; code: string } | { retryAfter: number }> {
  const retryAfter = await takeAttempt([qrCodeCounter(computer.userId)]);
  if (retryAfter !== null) return { retryAfter };
  const id = uuidv7();
  const code = randomSecret();
  await db.$executeRaw`
    INSERT INTO "auth"."qr_sign_ins" ("id", "codeHash", "userId", "sessionId", "mfa", "amr", "expiresAt")
    VALUES (${id}::uuid, ${hashToken(code)}, ${computer.userId}::uuid, ${computer.sessionId}::uuid,
      ${factors.mfa}, ${factors.amr}, now() + make_interval(secs => ${QR_STEP_SECONDS}::int))
    ON CONFLICT ("userId") DO UPDATE SET
      "id" = EXCLUDED."id", "codeHash" = EXCLUDED."codeHash", "sessionId" = EXCLUDED."sessionId",
      "mfa" = EXCLUDED."mfa", "amr" = EXCLUDED."amr", "expiresAt" = EXCLUDED."expiresAt",
      "phoneKeyHash" = NULL, "clientId" = NULL, "device" = NULL, "number" = NULL, "approvedAt" = NULL`;
  void deleteExpired();
  return { id, code };
}

/** Sprzątanie przy okazji nowego kodu, po kawałku i bez czekania na nie. */
async function deleteExpired(): Promise<void> {
  try {
    await db.$executeRaw`
      DELETE FROM "auth"."qr_sign_ins" WHERE "id" IN (
        SELECT "id" FROM "auth"."qr_sign_ins" WHERE "expiresAt" <= now()
        ORDER BY "expiresAt" LIMIT 100 FOR UPDATE SKIP LOCKED)`;
  } catch (error) {
    console.error("Nie udało się usunąć wygasłych kodów QR", error);
  }
}

/** Telefon, który zeskanował kod, do pokazania na komputerze: „iPhone, TimoTime”. */
export interface QrPhone {
  device: string;
  app: string;
}

export type ComputerQrStatus = { step: "waiting" } | { step: "scanned"; phone: QrPhone } | { step: "ended" };

export async function computerQrStatus(id: string, computer: QrComputer): Promise<ComputerQrStatus> {
  const [row] = await db.$queryRaw<{ clientId: string | null; device: string | null }[]>`
    SELECT "clientId", "device" FROM "auth"."qr_sign_ins"
    WHERE "id" = ${id}::uuid AND "userId" = ${computer.userId}::uuid AND "sessionId" = ${computer.sessionId}::uuid
      AND "approvedAt" IS NULL AND "expiresAt" > now()`;
  if (!row) return { step: "ended" };
  if (!row.clientId || !row.device) return { step: "waiting" };
  return { step: "scanned", phone: { device: row.device, app: await phoneAppName(row.clientId) } };
}

/**
 * Numer z telefonu wpisany na komputerze. Dobry pozwala telefonowi dokończyć logowanie, a błędny od razu usuwa kod
 * i zostaje w dzienniku firmy.
 */
export async function confirmQrNumber(
  id: string,
  computer: QrComputer,
  number: number,
  request: RequestInfo,
): Promise<"approved" | "rejected" | "ended"> {
  const approved = await db.$executeRaw`
    UPDATE "auth"."qr_sign_ins"
    SET "approvedAt" = now(), "expiresAt" = now() + make_interval(secs => ${QR_STEP_SECONDS}::int)
    WHERE "id" = ${id}::uuid AND "userId" = ${computer.userId}::uuid AND "sessionId" = ${computer.sessionId}::uuid
      AND "number" = ${number}::int AND "approvedAt" IS NULL AND "expiresAt" > now()`;
  if (approved === 1) return "approved";
  const claims = await accountClaims(db, computer.userId);
  if (!claims) return "ended";
  return withOrganization(db, claims.organizationId, async (tx) => {
    const [rejected] = await tx.$queryRaw<{ clientId: string; device: string }[]>`
      DELETE FROM "auth"."qr_sign_ins"
      WHERE "id" = ${id}::uuid AND "userId" = ${computer.userId}::uuid AND "sessionId" = ${computer.sessionId}::uuid
        AND "number" IS NOT NULL AND "approvedAt" IS NULL AND "expiresAt" > now()
      RETURNING "clientId", "device"`;
    if (!rejected) return "ended";
    const phone = { device: rejected.device, app: await phoneAppName(rejected.clientId, tx) };
    await writeAudit(tx, claims.organizationId, computer.userId, "rejected", phone, request);
    return "rejected";
  });
}

/** Osoba zamknęła okno z kodem na komputerze: kod przestaje działać. Zatwierdzony już telefon może dokończyć. */
export async function cancelQrSignIn(id: string, computer: QrComputer): Promise<void> {
  await db.authQrSignIn.deleteMany({ where: { id, ...computer, approvedAt: null } });
}

// ── Telefon ───────────────────────────────────────────────────────────────────────────────────────

/** Rodzaj telefonu z nagłówka przeglądarki, tylko do pokazania człowiekowi. */
export function phoneKind(userAgent: string | null | undefined): string {
  if (/iPhone/i.test(userAgent ?? "")) return "iPhone";
  if (/iPad/i.test(userAgent ?? "")) return "iPad";
  if (/Android/i.test(userAgent ?? "")) return "telefon z Androidem";
  return "telefon";
}

/** Nazwa aplikacji z rejestru klientów, np. „TimoTime” dla klienta „TimoTime na telefon”. */
async function phoneAppName(clientId: string, tx: Tx | typeof db = db): Promise<string> {
  const client = await tx.authOAuthClient.findUnique({ where: { clientId }, select: { name: true } });
  return client?.name?.replace(/ na telefon$/, "").trim() || "aplikacja Monorise";
}

/** Konto, którego dotyczy kod, jeśli można go jeszcze zeskanować. */
export async function qrCodeAccount(code: string): Promise<string | null> {
  if (!SECRET_PATTERN.test(code)) return null;
  const [row] = await db.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "auth"."qr_sign_ins"
    WHERE "codeHash" = ${hashToken(code)} AND "phoneKeyHash" IS NULL AND "expiresAt" > now()`;
  return row?.userId ?? null;
}

/**
 * Telefon zajmuje kod: od tej chwili kod nie działa na innym. Zwraca numer do pokazania i klucz, który zostaje
 * w ciasteczku `HttpOnly` telefonu. `null`: kod wygasł, jest już użyty albo go nie ma.
 */
export async function claimQrSignIn(
  code: string,
  phone: { clientId: string; userAgent: string | null },
): Promise<{ key: string; number: number } | null> {
  if (!SECRET_PATTERN.test(code)) return null;
  const key = randomSecret();
  const number = randomInt(10, 100);
  const claimed = await db.$executeRaw`
    UPDATE "auth"."qr_sign_ins"
    SET "phoneKeyHash" = ${hashToken(key)}, "clientId" = ${phone.clientId}, "device" = ${phoneKind(phone.userAgent)},
      "number" = ${number}::int, "expiresAt" = now() + make_interval(secs => ${QR_STEP_SECONDS}::int)
    WHERE "codeHash" = ${hashToken(code)} AND "phoneKeyHash" IS NULL AND "expiresAt" > now()`;
  return claimed === 1 ? { key, number } : null;
}

export type PhoneQrStatus =
  | { step: "waiting" }
  /** Numer się zgadza: telefon pyta, czy to właściwe konto. */
  | { step: "approved"; name: string; organizationName: string }
  | { step: "ended" };

/** Nazwisko i firmę telefon poznaje dopiero po dobrym numerze, więc samo zdjęcie kodu ich nie zdradza. */
export async function phoneQrStatus(key: string): Promise<PhoneQrStatus> {
  if (!SECRET_PATTERN.test(key)) return { step: "ended" };
  const [row] = await db.$queryRaw<{ userId: string; approved: boolean }[]>`
    SELECT "userId", "approvedAt" IS NOT NULL AS "approved" FROM "auth"."qr_sign_ins"
    WHERE "phoneKeyHash" = ${hashToken(key)} AND "expiresAt" > now()`;
  if (!row) return { step: "ended" };
  if (!row.approved) return { step: "waiting" };
  const claims = await accountClaims(db, row.userId);
  if (!claims || !canSignIn(claims)) return { step: "ended" };
  return withOrganization(db, claims.organizationId, async (tx) => {
    const [organization, employee] = await Promise.all([
      tx.organization.findUniqueOrThrow({ where: { id: claims.organizationId }, select: { name: true } }),
      tx.employee.findUniqueOrThrow({
        where: { id: claims.employeeId },
        select: { firstName: true, lastName: true },
      }),
    ]);
    return {
      step: "approved" as const,
      name: `${employee.firstName} ${employee.lastName}`.trim(),
      organizationName: organization.name,
    };
  });
}

/** Osoba zrezygnowała na telefonie, np. bo to nie jej konto. */
export async function abandonQrSignIn(key: string): Promise<void> {
  if (SECRET_PATTERN.test(key)) await db.authQrSignIn.deleteMany({ where: { phoneKeyHash: hashToken(key) } });
}

/** Odmowa dokończenia logowania: kod wygasł, numeru nie potwierdzono albo konto nie może się logować. */
export const QR_SIGN_IN_ENDED = "QR_SIGN_IN_ENDED";

/**
 * „Kontynuuj” na telefonie. Zatwierdzony kod znika, a telefon dostaje własną sesję. Podpis parametrów logowania
 * (`oauth_query`) sprawdza wcześniej wtyczka OAuth, a po założeniu sesji prowadzi ją dalej do aplikacji, tak jak po
 * haśle: PKCE, `state`, `nonce` i ekran „Zabezpiecz konto” zostają bez zmian.
 */
export function monoriseQrSignIn() {
  return {
    id: "monorise-qr-sign-in",
    endpoints: {
      finishQrSignIn: createAuthEndpoint(
        QR_SIGN_IN_PATH,
        {
          method: "POST",
          body: z.object({ key: z.string().regex(SECRET_PATTERN), oauth_query: z.string().min(1) }),
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const clientId = parseClientId(new URLSearchParams(ctx.body.oauth_query).get("client_id"));
          const allowed = clientId !== null && (await isPhoneOAuthClient(db, clientId));
          const [entry] = allowed
            ? await db.$queryRaw<{ userId: string; mfa: boolean; amr: string; device: string }[]>`
                DELETE FROM "auth"."qr_sign_ins"
                WHERE "phoneKeyHash" = ${hashToken(ctx.body.key)} AND "clientId" = ${clientId}
                  AND "approvedAt" IS NOT NULL AND "expiresAt" > now()
                RETURNING "userId", "mfa", "amr", "device"`
            : [];
          const user = entry && (await ctx.context.internalAdapter.findUserById(entry.userId));
          // Hak tworzenia sesji jeszcze raz sprawdza konto i firmę (wyłączone, wstrzymana)
          const session =
            user &&
            (await ctx.context.internalAdapter.createSession(user.id, false, { mfa: entry.mfa, amr: entry.amr }, true));
          if (!clientId || !session) {
            throw new APIError("FORBIDDEN", { code: QR_SIGN_IN_ENDED, message: "Kod już nie działa" });
          }
          await setSessionCookie(ctx, { session, user });
          const phone = { device: entry.device, app: await phoneAppName(clientId) };
          await recordPhoneSignIn(user, phone, requestInfo(ctx.headers));
          return ctx.json({ url: null as string | null });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

// ── Dziennik firmy i e-mail do osoby ──────────────────────────────────────────────────────────────

/** Bez kodu i numeru: tylko konto, aplikacja i rodzaj telefonu. */
function writeAudit(
  tx: Tx,
  organizationId: string,
  accountId: string,
  result: "approved" | "rejected",
  phone: QrPhone,
  request: RequestInfo,
) {
  return tx.auditLog.create({
    data: {
      id: uuidv7(),
      organizationId,
      actorType: "ACCOUNT",
      actorAccountId: accountId,
      action: `account.qr_sign_in.${result}`,
      resourceType: "account",
      resourceId: accountId,
      metadata: { app: phone.app, device: phone.device },
      ipAddress: request.ipAddress,
      userAgent: request.userAgent,
    },
  });
}

async function recordPhoneSignIn(
  user: { id: string; email: string },
  phone: QrPhone,
  request: RequestInfo,
): Promise<void> {
  const claims = await accountClaims(db, user.id);
  if (claims) {
    await withOrganization(db, claims.organizationId, (tx) =>
      writeAudit(tx, claims.organizationId, user.id, "approved", phone, request),
    );
  }
  const mail = securityMail(
    user.email,
    "Zalogowano telefon na Twoje konto Monorise",
    `Na Twoje konto zalogowano telefon (${phone.device}, ${phone.app}).`,
    "Jeśli to nie Ty, od razu wybierz „Nie pamiętam hasła” na ekranie logowania i ustaw nowe hasło. To zakończy wszystkie sesje, także na telefonach. Potem powiadom administratora firmy.",
  );
  void sendMailInBackground(mail, "qr-sign-in");
}
