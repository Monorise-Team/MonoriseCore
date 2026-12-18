import "server-only";
import { accountClaims, uuidv7, withOrganization } from "@core/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { generateRandomString, symmetricEncrypt, type SecretConfig } from "better-auth/crypto";
import { db } from "./db";
import { securityMail, sendMailInBackground } from "./mail";

/** Najwyżej 10 kluczy dostępu na konto (ADR-0117). */
export const MAX_PASSKEYS = 10;
/** „Nie pytaj o kod na tym urządzeniu przez 30 dni” (ADR-0117). */
export const TRUST_DEVICE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Najwyżej 5 błędnych kodów na konto, potem 5 minut przerwy (ADR-0117). */
export const MFA_MAX_FAILED_ATTEMPTS = 5;
export const MFA_LOCKOUT_SECONDS = 5 * 60;
/** Najdłuższa nazwa klucza dostępu, np. „MacBook Anny”. */
export const PASSKEY_NAME_MAX_LENGTH = 60;
/** Identyfikatory zaufanych urządzeń w tabeli weryfikacji (wtyczka twoFactor). */
const TRUST_DEVICE_PREFIX = "trust-device-";

/** Trasy, po których sesja przeszła drugi składnik, z metodami logowania według RFC 8176. */
const SECOND_FACTOR_PATHS: Readonly<Record<string, string>> = {
  "/two-factor/verify-totp": "pwd otp",
  "/two-factor/verify-backup-code": "pwd otp",
  "/passkey/verify-authentication": "pop",
};

export interface SessionFactors {
  mfa: boolean;
  amr: string;
}

/**
 * Drugi składnik nowej sesji. Sesja z kodu, kodu zapasowego albo klucza dostępu ma `mfa`. Sesja tworzona
 * w miejsce bieżącej (np. po zmianie hasła albo potwierdzeniu aplikacji z kodami) zachowuje jej stan, jeśli
 * należy do tego samego konta. Pozostałe sesje (samo hasło, potwierdzenie adresu) nie mają `mfa`.
 */
export function sessionFactors(
  path: string | undefined,
  userId: string,
  current: { userId?: unknown; mfa?: unknown; amr?: unknown } | null | undefined,
): SessionFactors {
  const amr = path ? SECOND_FACTOR_PATHS[path] : undefined;
  if (amr) return { mfa: true, amr };
  if (current && current.userId === userId && current.mfa === true) {
    return { mfa: true, amr: typeof current.amr === "string" && current.amr ? current.amr : "pwd otp" };
  }
  return { mfa: false, amr: "pwd" };
}

/** Metody logowania sesji jako lista do pola `amr` tokenu Core. */
export function amrList(amr: unknown): string[] {
  const list = typeof amr === "string" ? amr.split(" ").filter(Boolean) : [];
  return list.length > 0 ? list : ["pwd"];
}

/** Dopisuje metodę do `amr` sesji bez powtórzeń, np. "pwd" + "pop" = "pwd pop". */
export function withAmr(amr: unknown, method: string): string {
  const list = amrList(amr);
  return list.includes(method) ? list.join(" ") : [...list, method].join(" ");
}

/** Czyta nazwę klucza z treści żądania: przycięta, najwyżej 60 znaków, pusta = brak nazwy. */
export function normalizePasskeyName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.slice(0, PASSKEY_NAME_MAX_LENGTH);
}

// ── Stan MFA konta ────────────────────────────────────────────────────────────────────────────────

/**
 * Włącza drugi krok logowania hasłem dla konta, które dostało pierwszy klucz dostępu, a nie ma aplikacji
 * z kodami. Wtyczka twoFactor potrzebuje wiersza z sekretem i kodami zapasowymi: sekret jest losowy
 * i niepotwierdzony (`verified = false`, więc kod z aplikacji nie zadziała), a listę kodów osoba dostaje
 * zaraz potem przez „Nowe kody zapasowe”.
 */
export async function ensureTwoFactorEnabled(userId: string, secretConfig: string | SecretConfig): Promise<void> {
  const existing = await db.authTwoFactor.findUnique({ where: { userId }, select: { id: true } });
  if (!existing) {
    await db.authTwoFactor.create({
      data: {
        id: uuidv7(),
        userId,
        secret: await symmetricEncrypt({ key: secretConfig, data: generateRandomString(32) }),
        backupCodes: await symmetricEncrypt({ key: secretConfig, data: JSON.stringify([]) }),
        verified: false,
      },
    });
  }
  await db.authUser.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
}

/** Usuwa zaufane urządzenia konta (zmiana hasła, wyłączenie MFA, reset MFA). */
export async function forgetTrustedDevices(userId: string): Promise<number> {
  const { count } = await db.authVerification.deleteMany({
    where: { value: userId, identifier: { startsWith: TRUST_DEVICE_PREFIX } },
  });
  return count;
}

/**
 * Wyłącza MFA, gdy konto nie ma już żadnej metody: bez kluczy dostępu i bez potwierdzonej aplikacji
 * z kodami. Usuwa kody zapasowe i zaufane urządzenia. Zwraca `true`, gdy MFA zostało wyłączone.
 */
export async function disableTwoFactorIfNoMethods(userId: string): Promise<boolean> {
  const [passkeys, twoFactor] = await Promise.all([
    db.authPasskey.count({ where: { userId } }),
    db.authTwoFactor.findUnique({ where: { userId }, select: { verified: true } }),
  ]);
  if (passkeys > 0 || twoFactor?.verified === true) return false;
  await db.$transaction([
    db.authTwoFactor.deleteMany({ where: { userId } }),
    db.authUser.update({ where: { id: userId }, data: { twoFactorEnabled: false } }),
  ]);
  await forgetTrustedDevices(userId);
  return true;
}

// ── Dziennik firmy i e-mail do osoby ──────────────────────────────────────────────────────────────

export type MfaChange =
  | { kind: "totp_enabled" }
  | { kind: "totp_removed" }
  | { kind: "passkey_added"; name: string | null }
  | { kind: "passkey_removed"; name: string | null }
  | { kind: "backup_codes_regenerated" }
  | { kind: "disabled" };

export interface MfaRequestInfo {
  ipAddress?: string | null | undefined;
  userAgent?: string | null | undefined;
}

const passkeyLabel = (name: string | null) => (name ? `„${name}”` : "bez nazwy");

/** Temat i treść wiadomości do osoby po zmianie zabezpieczeń konta. */
export function mfaChangeMail(change: MfaChange): { subject: string; intro: string } {
  switch (change.kind) {
    case "totp_enabled":
      return {
        subject: "Dodano aplikację z kodami do konta Monorise",
        intro: "Do Twojego konta Monorise dodano aplikację z kodami jako drugi składnik logowania.",
      };
    case "totp_removed":
      return {
        subject: "Usunięto aplikację z kodami z konta Monorise",
        intro: "Z Twojego konta Monorise usunięto aplikację z kodami.",
      };
    case "passkey_added":
      return {
        subject: "Dodano klucz dostępu do konta Monorise",
        intro: `Do Twojego konta Monorise dodano klucz dostępu ${passkeyLabel(change.name)}.`,
      };
    case "passkey_removed":
      return {
        subject: "Usunięto klucz dostępu z konta Monorise",
        intro: `Z Twojego konta Monorise usunięto klucz dostępu ${passkeyLabel(change.name)}.`,
      };
    case "backup_codes_regenerated":
      return {
        subject: "Nowe kody zapasowe do konta Monorise",
        intro: "Utworzono nowe kody zapasowe do Twojego konta Monorise. Poprzednie kody przestały działać.",
      };
    case "disabled":
      return {
        subject: "Wyłączono MFA na koncie Monorise",
        intro: "Na Twoim koncie Monorise wyłączono drugi składnik logowania. Do logowania wystarczy teraz hasło.",
      };
  }
}

function auditMetadata(change: MfaChange): Record<string, string> {
  return "name" in change && change.name ? { name: change.name } : {};
}

/**
 * Zapisuje zmianę zabezpieczeń w dzienniku firmy (`account.mfa.<rodzaj>`, aktor = to konto) i wysyła
 * do osoby wiadomość z kategorii `security`, bez możliwości wypisania (ADR-0117). Konto bez firmy:
 * tylko wiadomość.
 */
export async function recordMfaChange(userId: string, change: MfaChange, request: MfaRequestInfo = {}): Promise<void> {
  const user = await db.authUser.findUnique({ where: { id: userId }, select: { email: true } });
  const claims = await accountClaims(db, userId);
  if (claims) {
    await withOrganization(db, claims.organizationId, (tx) =>
      tx.auditLog.create({
        data: {
          id: uuidv7(),
          organizationId: claims.organizationId,
          actorType: "ACCOUNT",
          actorAccountId: userId,
          action: `account.mfa.${change.kind}`,
          resourceType: "account",
          resourceId: userId,
          metadata: auditMetadata(change),
          ipAddress: request.ipAddress ?? null,
          userAgent: request.userAgent ?? null,
        },
      }),
    );
  }
  if (user) {
    const { subject, intro } = mfaChangeMail(change);
    void sendMailInBackground(securityMail(user.email, subject, intro), `mfa-${change.kind}`);
  }
}

function requestInfo(headers: Headers | undefined): MfaRequestInfo {
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return { ipAddress: forwarded || headers?.get("x-real-ip") || null, userAgent: headers?.get("user-agent") || null };
}

// ── Wtyczka Monorise do Better Auth ───────────────────────────────────────────────────────────────

/**
 * Zasady MFA Monorise wokół wtyczek twoFactor i passkey (ADR-0117). Musi stać po nich na liście wtyczek,
 * bo jej haki „after” czytają wynik ich haków.
 * - limit 10 kluczy dostępu na konto,
 * - logowanie hasłem z zaufanego urządzenia: wtyczka twoFactor zostawia wtedy sesję, a ta oznacza ją jako `mfa`,
 * - nowy klucz dostępu: włącza drugi krok logowania hasłem, oznacza bieżącą sesję jako `mfa`, zapisuje zmianę
 *   w dzienniku i wysyła e-mail.
 */
export function monoriseMfa(): BetterAuthPlugin {
  return {
    id: "monorise-mfa",
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            ctx.path === "/passkey/generate-register-options" || ctx.path === "/passkey/verify-registration",
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) return;
            const count = await db.authPasskey.count({ where: { userId: session.user.id } });
            if (count >= MAX_PASSKEYS) {
              throw new APIError("BAD_REQUEST", {
                code: "TOO_MANY_PASSKEYS",
                message: `Konto ma już ${MAX_PASSKEYS} kluczy dostępu. Usuń jeden, żeby dodać nowy.`,
              });
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            // Wtyczka twoFactor usuwa sesję, gdy potrzebny jest kod; została tylko przy zaufanym urządzeniu
            const created = ctx.context.newSession;
            if (!created || (created.user as { twoFactorEnabled?: unknown }).twoFactorEnabled !== true) return;
            await db.authSession.update({ where: { id: created.session.id }, data: { mfa: true } });
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/passkey/verify-registration",
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.context.returned instanceof Error) return;
            const session = ctx.context.session ?? (await getSessionFromCtx(ctx));
            if (!session) return;
            const userId = session.user.id;
            await ensureTwoFactorEnabled(userId, ctx.context.secretConfig);
            const current = await db.authSession.findUnique({
              where: { id: session.session.id },
              select: { amr: true },
            });
            if (current) {
              await db.authSession.update({
                where: { id: session.session.id },
                data: { mfa: true, amr: withAmr(current.amr, "pop") },
              });
            }
            const name = normalizePasskeyName((ctx.body as { name?: unknown } | undefined)?.name);
            await recordMfaChange(userId, { kind: "passkey_added", name }, requestInfo(ctx.headers));
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
