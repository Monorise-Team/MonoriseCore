"use server";

import { headers } from "next/headers";
import { signedOAuthQuery } from "./account-chooser";
import { auth } from "./auth";
import { listBrowserAccounts } from "./browser-accounts";

/** Wynik akcji na kontach z przeglądarki (ADR-0116). */
export type AccountActionResult = { ok: true; url?: string; remaining?: number } | { ok: false; error: string };

const ACCOUNT_GONE = "Tego konta nie ma już w tej przeglądarce. Odśwież stronę i spróbuj ponownie.";
const SIGN_IN_EXPIRED = "Logowanie wygasło. Wróć do aplikacji i zacznij jeszcze raz.";
const SOMETHING_FAILED = "Nie udało się. Odśwież stronę i spróbuj ponownie.";

/** Konto z sesją w tej przeglądarce o danym identyfikatorze sesji (token zostaje na serwerze). */
async function findBrowserAccount(requestHeaders: Headers, sessionId: unknown) {
  if (typeof sessionId !== "string" || !sessionId) return null;
  const accounts = await listBrowserAccounts(requestHeaders);
  return { account: accounts.find((candidate) => candidate.sessionId === sessionId) ?? null, accounts };
}

/**
 * „Kontynuuj jako…”: wybrane konto staje się aktywne, a logowanie OAuth idzie dalej (wtyczka OAuth wykonuje
 * je po zmianie ciasteczka sesji, gdy w treści jest podpisane `oauth_query`). Zwraca adres powrotu do produktu.
 */
export async function continueAsAccount(sessionId: string, search: string): Promise<AccountActionResult> {
  const oauthQuery = typeof search === "string" ? signedOAuthQuery(search) : null;
  if (!oauthQuery) return { ok: false, error: SIGN_IN_EXPIRED };
  const requestHeaders = await headers();
  const found = await findBrowserAccount(requestHeaders, sessionId);
  if (!found?.account) return { ok: false, error: ACCOUNT_GONE };
  try {
    const result = (await auth.api.setActiveSession({
      headers: requestHeaders,
      // oauth_query nie jest w schemacie tej trasy, ale odczytuje je hook wtyczki OAuth przed jej wykonaniem
      body: { sessionToken: found.account.sessionToken, oauth_query: oauthQuery } as { sessionToken: string },
    })) as unknown as { url?: unknown } | null;
    return typeof result?.url === "string" ? { ok: true, url: result.url } : { ok: false, error: SIGN_IN_EXPIRED };
  } catch {
    return { ok: false, error: SIGN_IN_EXPIRED };
  }
}

/** Strona konta: inne konto z tej przeglądarki staje się aktywne. */
export async function switchAccount(sessionId: string): Promise<AccountActionResult> {
  const requestHeaders = await headers();
  const found = await findBrowserAccount(requestHeaders, sessionId);
  if (!found?.account) return { ok: false, error: ACCOUNT_GONE };
  try {
    await auth.api.setActiveSession({ headers: requestHeaders, body: { sessionToken: found.account.sessionToken } });
    return { ok: true };
  } catch {
    return { ok: false, error: SOMETHING_FAILED };
  }
}

/** Strona konta: wylogowanie jednego konta; pozostałe zostają, a jedno z nich staje się aktywne. */
export async function signOutAccount(sessionId: string): Promise<AccountActionResult> {
  const requestHeaders = await headers();
  const found = await findBrowserAccount(requestHeaders, sessionId);
  if (!found?.account) return { ok: false, error: ACCOUNT_GONE };
  try {
    await auth.api.revokeDeviceSession({ headers: requestHeaders, body: { sessionToken: found.account.sessionToken } });
    return { ok: true, remaining: found.accounts.length - 1 };
  } catch {
    return { ok: false, error: SOMETHING_FAILED };
  }
}
