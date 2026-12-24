import "server-only";
import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { hashClientSecret, OPERATOR_SCOPES } from "@core/operator-db";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { jwt } from "better-auth/plugins";
import { config } from "./config";
import { db } from "./db";
import {
  allowOperatorSession,
  operatorRegistration,
  operatorRules,
  operatorTokenClaims,
  SESSION_TTL_SECONDS,
} from "./operator-rules";

const { hostname, origin } = new URL(config.authUrl);

/**
 * Logowanie operatorów Monorise (ADR-0025): osobna instancja, niezależna od kont klientów. Własna baza, klucze
 * podpisujące, ciasteczka i adres. Jedyny sposób logowania to klucz dostępu z potwierdzeniem osoby.
 */
export const auth = betterAuth({
  appName: "Monorise dla operatorów",
  baseURL: config.authUrl,
  secret: config.secret,
  database: prismaAdapter(db, { provider: "postgresql" }),
  telemetry: { enabled: false },
  user: { modelName: "operator", fields: { name: "displayName" } },
  session: {
    modelName: "operatorSession",
    // Twardy koniec: używanie panelu nie wydłuża sesji
    expiresIn: SESSION_TTL_SECONDS,
    disableSessionRefresh: true,
  },
  // Zawsze pusta tabela: biblioteka jej wymaga, ale operator nie ma hasła
  account: { modelName: "operatorCredential" },
  verification: { modelName: "operatorVerification" },
  advanced: {
    cookiePrefix: "monorise-operator",
    // Limity prób liczą adres dopisany przez load balancer, a nie wpisany przez klienta
    ipAddress: { trustedProxies: config.trustedProxies },
    database: { generateId: false },
  },
  emailAndPassword: { enabled: false },
  databaseHooks: {
    session: { create: { before: async (session, ctx) => allowOperatorSession(session, ctx) } },
  },
  plugins: [
    jwt({
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
      jwt: { issuer: config.authUrl, audience: config.tokenAudience, expirationTime: "5m" },
      schema: { jwks: { modelName: "jwks" } },
    }),
    // Jedyna aplikacja to MonoriseAdmin (pnpm operator client); token tylko dla administracyjnego wejścia Core
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/",
      extensions: [operatorTokenClaims()],
      scopes: OPERATOR_SCOPES,
      accessTokenExpiresIn: 300,
      refreshTokenExpiresIn: SESSION_TTL_SECONDS,
      // Dwa żądania odświeżające naraz dostają tę samą odpowiedź (jak w logowaniu klientów, ADR-0098)
      refreshTokenReuseInterval: 20,
      allowDynamicClientRegistration: false,
      clientPrivileges: async () => false,
      resourcePrivileges: async () => false,
      storeClientSecret: { hash: async (secret: string) => hashClientSecret(secret) },
      allowInsecureRedirectUri: (url: URL) =>
        config.allowLocalHttpRedirects && (url.hostname === "localhost" || url.hostname.endsWith(".localhost")),
      schema: {
        oauthClient: { modelName: "oAuthClient" },
        oauthResource: { modelName: "oAuthResource" },
        oauthClientResource: { modelName: "oAuthClientResource" },
        oauthRefreshToken: { modelName: "oAuthRefreshToken" },
        oauthAccessToken: { modelName: "oAuthAccessToken" },
        oauthConsent: { modelName: "oAuthConsent" },
        oauthClientAssertion: { modelName: "oAuthClientAssertion" },
      },
    }),
    // Klucz zapisany na urządzeniu (logowanie bez podawania adresu) i zawsze z odciskiem palca, twarzą albo PIN-em
    passkey({
      rpID: hostname,
      rpName: "Monorise dla operatorów",
      origin,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      registration: operatorRegistration,
      schema: { passkey: { modelName: "operatorPasskey" } },
    }),
    operatorRules(),
  ],
});
