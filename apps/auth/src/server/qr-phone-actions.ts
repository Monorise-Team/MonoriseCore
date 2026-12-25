"use server";

import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { cookies, headers } from "next/headers";
import { QR_STEP_SECONDS } from "@/lib/qr-sign-in";
import { MAX_BROWSER_ACCOUNTS, signedOAuthQuery } from "./account-chooser";
import { auth } from "./auth";
import { listBrowserAccounts } from "./browser-accounts";
import { config } from "./config";
import { abandonQrSignIn, claimQrSignIn, phoneQrStatus, qrCodeAccount, type PhoneQrStatus } from "./qr-sign-in";
import { requestInfo } from "./request-info";
import { isPhoneClient, parseClientId, returnClientCookieOptions } from "./return-to-product";

/** Akcje ekranu, który otwiera aplikacja na telefonie po zeskanowaniu kodu QR (ADR-0126). */

export type ClaimQrResult = { ok: true; number: string } | { ok: false; error: string };
export type FinishQrResult = { ok: true; url: string } | { ok: false; error: string };

/** Klucz telefonu, który zajął kod. `HttpOnly`, więc skrypt strony go nie odczyta. */
const PHONE_KEY_COOKIE = "monorise-qr-sign-in";

const CODE_ENDED = "Ten kod wygasł albo został już użyty.";
const SIGN_IN_EXPIRED = "Logowanie wygasło.";
const NOT_AN_APP = "Kod działa tylko w aplikacji Monorise na telefonie.";
const TOO_MANY_ACCOUNTS = `W przeglądarce tego telefonu jest już ${MAX_BROWSER_ACCOUNTS} zalogowanych kont. Wyloguj jedno na stronie konta Monorise.`;

/** Telefon zajmuje kod i dostaje numer do przepisania na komputer. Kod działa tylko w naszych aplikacjach. */
export async function claimQrCode(code: string, search: string): Promise<ClaimQrResult> {
  if (typeof code !== "string" || typeof search !== "string") return { ok: false, error: CODE_ENDED };
  const oauthQuery = signedOAuthQuery(search);
  if (!oauthQuery || !(await verifyOAuthQueryParams(oauthQuery, config.secret))) {
    return { ok: false, error: SIGN_IN_EXPIRED };
  }
  const clientId = parseClientId(new URLSearchParams(oauthQuery).get("client_id"));
  if (!clientId || !(await isPhoneClient(clientId))) return { ok: false, error: NOT_AN_APP };

  const accountId = await qrCodeAccount(code);
  if (!accountId) return { ok: false, error: CODE_ENDED };
  const requestHeaders = await headers();
  const accounts = await listBrowserAccounts(requestHeaders);
  if (accounts.length >= MAX_BROWSER_ACCOUNTS && !accounts.some((account) => account.accountId === accountId)) {
    return { ok: false, error: TOO_MANY_ACCOUNTS };
  }

  const claimed = await claimQrSignIn(code, { clientId, userAgent: requestInfo(requestHeaders).userAgent });
  if (!claimed) return { ok: false, error: CODE_ENDED };
  (await cookies()).set(PHONE_KEY_COOKIE, claimed.key, returnClientCookieOptions(2 * QR_STEP_SECONDS));
  return { ok: true, number: String(claimed.number) };
}

async function phoneKey(): Promise<string> {
  return (await cookies()).get(PHONE_KEY_COOKIE)?.value ?? "";
}

export async function readPhoneQrSignIn(): Promise<PhoneQrStatus> {
  return phoneQrStatus(await phoneKey());
}

/** „Kontynuuj”: telefon dostaje własną sesję, a logowanie OAuth idzie dalej. Zwraca adres powrotu do aplikacji. */
export async function finishPhoneQrSignIn(search: string): Promise<FinishQrResult> {
  const oauthQuery = typeof search === "string" ? signedOAuthQuery(search) : null;
  if (!oauthQuery) return { ok: false, error: SIGN_IN_EXPIRED };
  try {
    const { url } = await auth.api.finishQrSignIn({
      headers: await headers(),
      body: { key: await phoneKey(), oauth_query: oauthQuery },
    });
    (await cookies()).delete(PHONE_KEY_COOKIE);
    return url ? { ok: true, url } : { ok: false, error: SIGN_IN_EXPIRED };
  } catch {
    return { ok: false, error: CODE_ENDED };
  }
}

/** „To nie moje konto” albo powrót do zwykłego logowania: kod przestaje działać. */
export async function abandonPhoneQrSignIn(): Promise<void> {
  await abandonQrSignIn(await phoneKey());
  (await cookies()).delete(PHONE_KEY_COOKIE);
}
