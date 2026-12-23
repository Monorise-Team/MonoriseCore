import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/react";

/**
 * Klient logowania w przeglądarce. Wtyczka OAuth przekazuje przy logowaniu podpisane parametry z adresu strony,
 * żeby po użyciu klucza wrócić do MonoriseAdmin.
 */
export const authClient = createAuthClient({ plugins: [oauthProviderClient(), passkeyClient()] });

/** Kod błędu z odpowiedzi serwera albo z okna klucza w przeglądarce. */
export function failureCode(failure: object | null | undefined): string | undefined {
  const code = failure && "code" in failure ? (failure as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}
