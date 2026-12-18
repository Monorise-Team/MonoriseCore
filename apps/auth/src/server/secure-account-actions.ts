"use server";

import { headers } from "next/headers";
import { signedOAuthQuery } from "./account-chooser";
import { auth } from "./auth";
import { mfaRequirement } from "./mfa";

/** Wynik powrotu do produktu z ekranu „Zabezpiecz konto” (ADR-0117). */
export type SecureAccountResult = { ok: true; url: string } | { ok: false; error: string };

const SIGN_IN_EXPIRED = "Logowanie wygasło. Wróć do aplikacji i zacznij jeszcze raz.";
const STILL_REQUIRED = "Najpierw dodaj klucz dostępu albo aplikację z kodami.";

/**
 * „Kontynuuj” po dodaniu drugiego składnika: logowanie OAuth idzie dalej (`/oauth2/continue` z `postLogin`).
 * Serwer OAuth jeszcze raz sprawdza, czy sesja ma MFA, więc pominięcie tego ekranu nic nie da.
 */
export async function continueAfterMfa(search: string): Promise<SecureAccountResult> {
  const oauthQuery = typeof search === "string" ? signedOAuthQuery(search) : null;
  if (!oauthQuery) return { ok: false, error: SIGN_IN_EXPIRED };
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) return { ok: false, error: SIGN_IN_EXPIRED };
  if ((session.session as { mfa?: unknown }).mfa !== true && (await mfaRequirement(session.user.id)) !== null) {
    return { ok: false, error: STILL_REQUIRED };
  }
  try {
    const result = (await auth.api.oauth2Continue({
      headers: requestHeaders,
      body: { postLogin: true, oauth_query: oauthQuery },
    })) as unknown as { url?: unknown } | null;
    return typeof result?.url === "string" ? { ok: true, url: result.url } : { ok: false, error: SIGN_IN_EXPIRED };
  } catch {
    return { ok: false, error: SIGN_IN_EXPIRED };
  }
}
