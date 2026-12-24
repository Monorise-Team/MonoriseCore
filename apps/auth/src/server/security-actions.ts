"use server";

import { headers } from "next/headers";
import { passwordBlockedMessage } from "@/lib/password-attempts";
import { auth } from "./auth";
import { db } from "./db";
import { blocksLastMethodRemoval, disableTwoFactorIfNoMethods, normalizePasskeyName, recordMfaChange } from "./mfa";
import { totpQrDataUrl, totpSecretFromUri, verifyAccountPassword } from "./mfa-account";
import { requestInfo, type RequestInfo } from "./request-info";

/** Wynik akcji w sekcji „Bezpieczeństwo” na stronie konta (ADR-0117). */
export type SecurityActionResult =
  | {
      ok: true;
      /** Kody zapasowe do zapisania: pokazujemy je tylko raz. */
      backupCodes?: string[];
      /** Kod QR aplikacji z kodami (`data:image/svg+xml`). */
      qr?: string;
      /** Sekret do ręcznego wpisania w aplikacji. */
      secret?: string;
      /** MFA zostało wyłączone, bo konto nie ma już żadnej metody. */
      mfaDisabled?: boolean;
    }
  | { ok: false; error: string };

const SIGNED_OUT = "Sesja wygasła. Zaloguj się ponownie.";
const WRONG_PASSWORD = "Nieprawidłowe hasło.";
const SOMETHING_FAILED = "Nie udało się. Odśwież stronę i spróbuj ponownie.";
const WRONG_CODE = "Nieprawidłowy kod. Sprawdź, czy czas w telefonie ustawia się automatycznie, i wpisz nowy kod.";
const LAST_METHOD_REQUIRED =
  "Twoje konto musi mieć drugi składnik logowania. Najpierw dodaj inną metodę, potem usuń tę.";

async function currentAccount(): Promise<{ userId: string; requestHeaders: Headers; request: RequestInfo } | null> {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) return null;
  return { userId: session.user.id, requestHeaders, request: requestInfo(requestHeaders) };
}

/** Odmowa po błędnym haśle albo w przerwie po zbyt wielu błędnych hasłach; `null`, gdy hasło jest poprawne. */
async function refuseWrongPassword(userId: string, password: unknown): Promise<{ ok: false; error: string } | null> {
  const result = await verifyAccountPassword(userId, password);
  if (result === "correct") return null;
  return { ok: false, error: result === "wrong" ? WRONG_PASSWORD : passwordBlockedMessage(result.retryAfter) };
}

async function backupCodesCount(userId: string): Promise<number> {
  const result = await auth.api.viewBackupCodes({ body: { userId } }).catch(() => null);
  return Array.isArray(result?.backupCodes) ? result.backupCodes.length : 0;
}

/**
 * Pierwszy krok aplikacji z kodami: po haśle tworzy sekret i zwraca kod QR. Aplikacja działa dopiero po
 * potwierdzeniu pierwszym kodem. Konto, które ma już kody zapasowe (z kluczem dostępu), zachowuje je.
 */
export async function startTotpSetup(password: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const refusal = await refuseWrongPassword(account.userId, password);
  if (refusal) return refusal;
  const previous = await db.authTwoFactor.findUnique({
    where: { userId: account.userId },
    select: { verified: true, backupCodes: true },
  });
  if (previous?.verified) return { ok: false, error: "Aplikacja z kodami jest już włączona." };
  const keepCodes = previous ? (await backupCodesCount(account.userId)) > 0 : false;
  try {
    const result = await auth.api.enableTwoFactor({
      headers: account.requestHeaders,
      body: { password, issuer: "Monorise" },
    });
    if (!("totpURI" in result) || typeof result.totpURI !== "string") return { ok: false, error: SOMETHING_FAILED };
    if (keepCodes && previous) {
      await db.authTwoFactor.update({ where: { userId: account.userId }, data: { backupCodes: previous.backupCodes } });
    }
    return {
      ok: true,
      qr: totpQrDataUrl(result.totpURI),
      secret: totpSecretFromUri(result.totpURI) ?? undefined,
      backupCodes: keepCodes ? undefined : result.backupCodes,
    };
  } catch {
    return { ok: false, error: SOMETHING_FAILED };
  }
}

/** Drugi krok: pierwszy kod z aplikacji potwierdza ją i włącza MFA. */
export async function confirmTotpSetup(code: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const trimmed = typeof code === "string" ? code.replace(/\s+/g, "") : "";
  if (!/^\d{6}$/.test(trimmed)) return { ok: false, error: "Wpisz 6 cyfr z aplikacji." };
  try {
    await auth.api.verifyTOTP({ headers: account.requestHeaders, body: { code: trimmed } });
  } catch {
    return { ok: false, error: WRONG_CODE };
  }
  await recordMfaChange(account.userId, { kind: "totp_enabled" }, account.request);
  return { ok: true };
}

/** Usuwa aplikację z kodami. Bez kluczy dostępu wyłącza to MFA, chyba że konto musi je mieć (ADR-0117). */
export async function removeTotp(password: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const refusal = await refuseWrongPassword(account.userId, password);
  if (refusal) return refusal;
  const passkeys = await db.authPasskey.count({ where: { userId: account.userId } });
  if (await blocksLastMethodRemoval(account.userId, passkeys)) return { ok: false, error: LAST_METHOD_REQUIRED };
  const updated = await db.authTwoFactor.updateMany({
    where: { userId: account.userId, verified: true },
    data: { verified: false },
  });
  if (updated.count === 0) return { ok: false, error: "Aplikacja z kodami nie jest włączona." };
  const mfaDisabled = await disableTwoFactorIfNoMethods(account.userId);
  await recordMfaChange(account.userId, { kind: "totp_removed" }, account.request);
  if (mfaDisabled) await recordMfaChange(account.userId, { kind: "disabled" }, account.request);
  return { ok: true, mfaDisabled };
}

/** Nowy zestaw 10 kodów zapasowych; poprzednie przestają działać. */
export async function regenerateBackupCodes(password: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const refusal = await refuseWrongPassword(account.userId, password);
  if (refusal) return refusal;
  try {
    const result = await auth.api.generateBackupCodes({ headers: account.requestHeaders, body: { password } });
    await recordMfaChange(account.userId, { kind: "backup_codes_regenerated" }, account.request);
    return { ok: true, backupCodes: result.backupCodes };
  } catch {
    return { ok: false, error: "Najpierw włącz aplikację z kodami albo dodaj klucz dostępu." };
  }
}

/** Zmienia nazwę klucza dostępu, np. na „MacBook Anny”. */
export async function renamePasskey(passkeyId: string, name: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const normalized = normalizePasskeyName(name);
  if (!normalized) return { ok: false, error: "Podaj nazwę klucza, np. „MacBook Anny”." };
  const updated = await db.authPasskey.updateMany({
    where: { id: typeof passkeyId === "string" ? passkeyId : "", userId: account.userId },
    data: { name: normalized },
  });
  return updated.count === 1 ? { ok: true } : { ok: false, error: SOMETHING_FAILED };
}

/** Usuwa klucz dostępu. Ostatni klucz bez aplikacji z kodami wyłącza MFA, chyba że konto musi je mieć. */
export async function removePasskey(passkeyId: string, password: string): Promise<SecurityActionResult> {
  const account = await currentAccount();
  if (!account) return { ok: false, error: SIGNED_OUT };
  const refusal = await refuseWrongPassword(account.userId, password);
  if (refusal) return refusal;
  const passkey = await db.authPasskey.findFirst({
    where: { id: typeof passkeyId === "string" ? passkeyId : "", userId: account.userId },
    select: { id: true, name: true },
  });
  if (!passkey) return { ok: false, error: SOMETHING_FAILED };
  const [passkeys, twoFactor] = await Promise.all([
    db.authPasskey.count({ where: { userId: account.userId } }),
    db.authTwoFactor.findUnique({ where: { userId: account.userId }, select: { verified: true } }),
  ]);
  const remaining = passkeys - 1 + (twoFactor?.verified === true ? 1 : 0);
  if (await blocksLastMethodRemoval(account.userId, remaining)) return { ok: false, error: LAST_METHOD_REQUIRED };
  await db.authPasskey.delete({ where: { id: passkey.id } });
  const mfaDisabled = await disableTwoFactorIfNoMethods(account.userId);
  await recordMfaChange(account.userId, { kind: "passkey_removed", name: passkey.name }, account.request);
  if (mfaDisabled) await recordMfaChange(account.userId, { kind: "disabled" }, account.request);
  return { ok: true, mfaDisabled };
}
