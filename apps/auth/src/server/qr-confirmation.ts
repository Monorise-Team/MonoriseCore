import "server-only";
import { isAPIError } from "better-auth/api";
import { auth } from "./auth";
import { db } from "./db";
import type { SessionFactors } from "./mfa";
import { matchesPassword } from "./mfa-account";
import { checkWithSessionLimit } from "./password-attempts";

/** Ile czasu po logowaniu kluczem dostępu na stronie konta można pokazać kod QR. */
export const PASSKEY_CONFIRMATION_MS = 60_000;

/** Czym osoba może potwierdzić się przed pokazaniem kodu QR (ADR-0126). */
export interface QrConfirmationMethods {
  /** Hasło; na koncie z MFA razem z kodem z aplikacji. */
  password: boolean;
  /** Do hasła potrzebny jest kod z aplikacji. */
  code: boolean;
  passkey: boolean;
}

/**
 * Konto bez MFA potwierdza się hasłem, a konto z MFA hasłem i kodem z aplikacji. Klucz dostępu zawsze wystarcza.
 * Zaufane urządzenie i kody zapasowe tu nie działają: ktoś mógł podejść do odblokowanego komputera.
 */
export async function qrConfirmationMethods(userId: string): Promise<QrConfirmationMethods> {
  const [user, twoFactor, passkeys] = await Promise.all([
    db.authUser.findUnique({ where: { id: userId }, select: { twoFactorEnabled: true } }),
    db.authTwoFactor.findUnique({ where: { userId }, select: { verified: true } }),
    db.authPasskey.count({ where: { userId } }),
  ]);
  const mfa = user?.twoFactorEnabled === true;
  const totp = twoFactor?.verified === true;
  return { password: !mfa || totp, code: mfa, passkey: passkeys > 0 };
}

export type QrConfirmation = SessionFactors | "wrong" | { retryAfter: number };

/**
 * Hasło (i kod z aplikacji, gdy konto ma MFA). Oba sprawdzamy razem i liczymy jednym limitem 10 prób w 15 minut,
 * bo biblioteka nie liczy błędnych kodów w otwartej sesji. Odpowiedź nie mówi, co było błędne.
 */
export async function confirmWithPassword(
  userId: string,
  input: { password: unknown; code?: unknown },
  headers: Headers,
): Promise<QrConfirmation> {
  const methods = await qrConfirmationMethods(userId);
  if (!methods.password) return "wrong";
  const { password } = input;
  const code = typeof input.code === "string" ? input.code.replace(/\s+/g, "") : "";
  if (typeof password !== "string" || password.length === 0 || password.length > 128) return "wrong";
  const result = await checkWithSessionLimit(
    userId,
    async () =>
      (await matchesPassword(userId, password)) && (!methods.code || (await matchesTotpCode(userId, code, headers))),
  );
  if (result !== "correct") return result;
  return methods.code ? { mfa: true, amr: "pwd otp" } : { mfa: false, amr: "pwd" };
}

/** Kod z aplikacji osoby z sesji. Sesja w nagłówkach musi należeć do tego konta. */
async function matchesTotpCode(userId: string, code: string, headers: Headers): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  try {
    const { user } = await auth.api.verifyTOTP({ headers, body: { code } });
    return user.id === userId;
  } catch (error) {
    if (isAPIError(error)) return false;
    throw error;
  }
}

/**
 * Klucz dostępu: strona konta loguje kluczem jeszcze raz, więc przeglądarka ma nową sesję z samym kluczem (`pop`).
 * Liczy się tylko przez minutę.
 */
export function confirmedWithPasskey(session: { amr?: unknown; createdAt: Date | string }): SessionFactors | "wrong" {
  const age = Date.now() - new Date(session.createdAt).getTime();
  return session.amr === "pop" && age <= PASSKEY_CONFIRMATION_MS ? { mfa: true, amr: "pop" } : "wrong";
}
