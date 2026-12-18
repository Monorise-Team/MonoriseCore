import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Klient logowania w przeglądarce (ta sama domena co serwer logowania). Wtyczka OAuth przekazuje przy
 * logowaniu podpisane parametry z adresu strony, żeby po zalogowaniu wrócić do produktu (AvenMail, TimoTime).
 * Drugi krok logowania (kod, kod zapasowy, klucz dostępu) wysyła je tak samo, więc po nim też wracamy do
 * produktu (ADR-0117). Bez automatycznego przekierowania: drugi krok pokazuje formularz logowania.
 */
export const authClient = createAuthClient({
  plugins: [oauthProviderClient(), twoFactorClient(), passkeyClient()],
});
