import "server-only";
import { parseTrustedProxies } from "@core/contracts";

/** `next build` importuje kod tras, ale ich nie wykonuje: wtedy wystarczą wartości zastępcze. */
const building = process.env.NEXT_PHASE === "phase-production-build";

function required(name: string, buildValue: string): string {
  const value = process.env[name]?.trim();
  if (value) return value;
  if (building) return buildValue;
  throw new Error(`Brak zmiennej środowiskowej ${name} (lokalnie: pnpm setup:env)`);
}

/** Na produkcji tylko HTTPS: adres jest wystawcą tokenów, a klucze dostępu są przypisane do jego hosta. */
function authUrl(): string {
  const url = new URL(required("OPERATOR_AUTH_URL", "https://build.invalid"));
  if (process.env.NODE_ENV === "production" && !building && url.protocol !== "https:") {
    throw new Error("OPERATOR_AUTH_URL musi zaczynać się od https://");
  }
  return url.origin;
}

/** Ustawienia logowania operatorów. Lokalnie z apps/operator-auth/.env.local (pnpm setup:env). */
export const config = {
  /** Adres logowania operatorów, a zarazem wystawca tokenów (iss). Inny niż adres logowania klientów. */
  authUrl: authUrl(),
  get secret(): string {
    return required("OPERATOR_AUTH_SECRET", "build-time-secret-build-time-secret-0000");
  },
  get databaseUrl(): string {
    return required("OPERATORS_DATABASE_URL", "postgresql://build:build@localhost:5432/build");
  },
  /** Odbiorca tokenów (aud): administracyjne wejście Core API, osobne od wejścia dla firm. */
  tokenAudience: required("OPERATOR_TOKEN_AUDIENCE", "https://build.invalid/core/admin/v1"),
  /** Sieci load balancera, którym wierzymy przy ustalaniu adresu osoby. Lokalnie puste. */
  trustedProxies: parseTrustedProxies("OPERATOR_TRUSTED_PROXIES", process.env.OPERATOR_TRUSTED_PROXIES),
  /** Tylko lokalnie: powrót do MonoriseAdmin po HTTP (*.localhost). */
  allowLocalHttpRedirects: process.env.NODE_ENV !== "production",
};
