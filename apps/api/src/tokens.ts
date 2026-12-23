import { AccessTokenClaims, MachineTokenClaims } from "@core/contracts";
import { OperatorTokenClaims } from "@core/contracts/admin";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface TokenVerifierOptions {
  /** Klucze publiczne serwera logowania (JWKS); w testach zestaw lokalny. */
  keys: JWTVerifyGetKey;
  issuer: string;
  audience: string;
}

export type TokenVerifier = (token: string) => Promise<AccessTokenClaims>;
export type MachineTokenVerifier = (token: string) => Promise<MachineTokenClaims>;
export type OperatorTokenVerifier = (token: string) => Promise<OperatorTokenClaims>;

/**
 * Weryfikacja tokenu dostępu lokalnie, bez pytania serwera logowania przy każdym żądaniu (ADR-0023):
 * podpis kluczem z JWKS, wystawca, odbiorca, ważność i komplet pól firmy.
 */
export function createTokenVerifier({ keys, issuer, audience }: TokenVerifierOptions): TokenVerifier {
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ["EdDSA"] });
    return AccessTokenClaims.parse(payload);
  };
}

/**
 * Weryfikacja tokenu maszynowego (OAuth 2.1 `client_credentials`) tym samym JWKS, wystawcą i odbiorcą,
 * ale osobnym schematem bez `org_id` i z wymaganym `client_id`.
 */
export function createMachineTokenVerifier({ keys, issuer, audience }: TokenVerifierOptions): MachineTokenVerifier {
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ["EdDSA"] });
    return MachineTokenClaims.parse(payload);
  };
}

/**
 * Weryfikacja tokenu operatora Monorise (ADR-0025). `options` dotyczą osobnego logowania operatorów: innych kluczy,
 * wystawcy i odbiorcy niż w logowaniu klientów, więc żaden token klienta tu nie przejdzie ani odwrotnie.
 */
export function createOperatorTokenVerifier({ keys, issuer, audience }: TokenVerifierOptions): OperatorTokenVerifier {
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ["EdDSA"] });
    return OperatorTokenClaims.parse(payload);
  };
}

const OPERATOR_AUTH_ENV = [
  "CORE_OPERATOR_AUTH_ISSUER",
  "CORE_OPERATOR_AUTH_JWKS_URL",
  "CORE_ADMIN_API_AUDIENCE",
] as const;

/** Ustawienia logowania operatorów albo `null`, gdy nie ma żadnego: wtedy Core API działa bez `/core/admin/v1`. */
export function resolveOperatorAuthConfig(
  env: Record<string, string | undefined>,
): { issuer: string; jwksUrl: string; audience: string } | null {
  const [issuer, jwksUrl, audience] = OPERATOR_AUTH_ENV.map((name) => env[name]?.trim());
  if (!issuer && !jwksUrl && !audience) return null;
  if (!issuer || !jwksUrl || !audience) {
    throw new Error(`Ustaw wszystkie zmienne wejścia administracyjnego albo żadną: ${OPERATOR_AUTH_ENV.join(", ")}`);
  }
  return { issuer, jwksUrl, audience };
}

export function remoteKeys(jwksUrl: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
}
