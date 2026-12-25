"use server";

import { accountClaims } from "@core/db";
import { headers } from "next/headers";
import { passwordBlockedMessage, waitLabel } from "@/lib/password-attempts";
import { canSignIn } from "./account-chooser";
import { auth } from "./auth";
import { db } from "./db";
import { qrDataUrl } from "./mfa-account";
import { MAX_QR_CODES_PER_HOUR } from "./password-attempts";
import { confirmedWithPasskey, confirmWithPassword, qrConfirmationMethods } from "./qr-confirmation";
import {
  cancelQrSignIn,
  computerQrStatus,
  confirmQrNumber,
  createQrSignIn,
  qrSignInUrl,
  type ComputerQrStatus,
  type QrComputer,
} from "./qr-sign-in";
import { requestInfo } from "./request-info";

/** Akcje okna „Zaloguj telefon” na stronie konta (ADR-0126). */

export type StartQrResult = { ok: true; id: string; qr: string } | { ok: false; error: string };
export type ConfirmQrNumberResult = { ok: true } | { ok: false; error: string; ended: boolean };

const SIGNED_OUT = "Sesja wygasła. Zaloguj się ponownie.";
const ACCOUNT_CHANGED = "Aktywne konto się zmieniło. Odśwież stronę i spróbuj ponownie.";
const NOT_ALLOWED = "Z tego konta nie można teraz zalogować telefonu.";
const PASSKEY_AGAIN = "Potwierdź się kluczem dostępu jeszcze raz.";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function currentComputer() {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) return null;
  const computer: QrComputer = { userId: session.user.id, sessionId: session.session.id };
  return { computer, session: session.session, requestHeaders };
}

/**
 * Potwierdzenie osoby i nowy kod QR. `accountId` to konto, które pokazuje okno: gdy w innej karcie zmieniono konto,
 * kod nie może powstać dla tego drugiego.
 */
export async function startQrSignIn(
  accountId: string,
  confirmation: { method: "password"; password: string; code?: string } | { method: "passkey" },
): Promise<StartQrResult> {
  const current = await currentComputer();
  if (!current) return { ok: false, error: SIGNED_OUT };
  const { computer, session, requestHeaders } = current;
  if (computer.userId !== accountId) return { ok: false, error: ACCOUNT_CHANGED };
  // Osoba wsparcia (ADR-0119) nie ma konta w firmie, więc też tu odpada
  if (!canSignIn(await accountClaims(db, computer.userId))) return { ok: false, error: NOT_ALLOWED };

  const byPasskey = confirmation?.method === "passkey";
  const factors = byPasskey
    ? confirmedWithPasskey(session)
    : await confirmWithPassword(computer.userId, confirmation, requestHeaders);
  if (factors === "wrong") {
    if (byPasskey) return { ok: false, error: PASSKEY_AGAIN };
    const { code } = await qrConfirmationMethods(computer.userId);
    return { ok: false, error: code ? "Nieprawidłowe hasło albo kod z aplikacji." : "Nieprawidłowe hasło." };
  }
  if ("retryAfter" in factors) return { ok: false, error: passwordBlockedMessage(factors.retryAfter) };

  const created = await createQrSignIn(computer, factors);
  if ("retryAfter" in created) {
    const wait = waitLabel(created.retryAfter);
    return {
      ok: false,
      error: `W ciągu godziny można utworzyć ${MAX_QR_CODES_PER_HOUR} kodów. Spróbuj ponownie za ${wait}.`,
    };
  }
  return { ok: true, id: created.id, qr: qrDataUrl(qrSignInUrl(created.code)) };
}

export async function readQrSignIn(id: string): Promise<ComputerQrStatus> {
  const current = await currentComputer();
  if (!current || !UUID.test(id)) return { step: "ended" };
  return computerQrStatus(id, current.computer);
}

export async function submitQrNumber(id: string, value: string): Promise<ConfirmQrNumberResult> {
  // Niepełny numer to pomyłka przy pisaniu, a nie zły numer: kod działa dalej
  if (typeof value !== "string" || !/^[1-9]\d$/.test(value.trim())) {
    return { ok: false, error: "Wpisz dwie cyfry z ekranu telefonu.", ended: false };
  }
  const current = await currentComputer();
  if (!current || !UUID.test(id)) return { ok: false, error: SIGNED_OUT, ended: true };
  const result = await confirmQrNumber(id, current.computer, Number(value), requestInfo(current.requestHeaders));
  if (result === "approved") return { ok: true };
  return {
    ok: false,
    error:
      result === "rejected"
        ? "To nie ten numer, więc kod przestał działać. Jeśli telefon z numerem nie jest Twój, ktoś inny zeskanował kod."
        : "Kod wygasł.",
    ended: true,
  };
}

export async function closeQrSignIn(id: string): Promise<void> {
  const current = await currentComputer();
  if (current && UUID.test(id)) await cancelQrSignIn(id, current.computer);
}
