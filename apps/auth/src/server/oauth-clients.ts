import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  AUDIT_WRITE_SCOPE,
  DATA_REQUESTS_WRITE_SCOPE,
  DIRECTORY_READ_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  EVENTS_PUBLISH_SCOPE,
  EVENTS_READ_SCOPE,
  NOTIFICATIONS_SEND_SCOPE,
  PERMISSIONS_READ_SCOPE,
  PERMISSIONS_REGISTER_SCOPE,
  PORTAL_CLIENT_ID,
  RESOURCE_ROLES_WRITE_SCOPE,
  INVOICES_READ_SCOPE,
  USAGE_REPORT_SCOPE,
} from "@core/contracts";
import { uuidv7 } from "@core/db";
import { monoriseAppEnvironment } from "@monorise-team/config/apps";
import { db } from "./db";

export const PRODUCT_SCOPES = ["openid", "profile", "email", "offline_access"];
/** Podstawowe zakresy maszynowe (client_credentials) dla poufnych serwerów produktów w Core API. */
export const BASE_PRODUCT_MACHINE_SCOPES = [
  PERMISSIONS_REGISTER_SCOPE,
  PERMISSIONS_READ_SCOPE,
  DIRECTORY_READ_SCOPE,
  EVENTS_READ_SCOPE,
  // Każdy produkt usuwa u siebie dane osoby i to potwierdza (ADR-0120)
  DATA_REQUESTS_WRITE_SCOPE,
];
/** Wszystkie zakresy maszynowe (client_credentials) obsługiwane przez Core API dla poufnych serwerów produktów. */
export const PRODUCT_MACHINE_SCOPES = [
  ...BASE_PRODUCT_MACHINE_SCOPES,
  EVENTS_PUBLISH_SCOPE,
  AUDIT_WRITE_SCOPE,
  NOTIFICATIONS_SEND_SCOPE,
  // Tylko dla klienta produktu kadrowego, nadawane w rejestracji klienta (ADR-0106)
  EMPLOYEES_SYNC_SCOPE,
  // Tylko dla klienta KivoTasks, nadawane w rejestracji klienta (ADR-0109)
  RESOURCE_ROLES_WRITE_SCOPE,
  // Tylko dla produktów z plikami, nadawane w rejestracji klienta (ADR-0121)
  USAGE_REPORT_SCOPE,
  // Tylko dla klienta FynraFinance, nadawane w rejestracji klienta (ADR-0127)
  INVOICES_READ_SCOPE,
];

export { PORTAL_CLIENT_ID };

/**
 * Adres powrotu do Expo Go (serwer Metro z `expo start --localhost`) dla aplikacji na telefon. Tylko przy lokalnym
 * Core: na serwerze aplikacja wraca wyłącznie własnym adresem.
 */
export function expoGoRedirects(authUrl: string, redirect = "exp://127.0.0.1:8081/--/oauth/callback"): string[] {
  return monoriseAppEnvironment(authUrl) === "local" ? [redirect] : [];
}

/** Skrót sekretu klienta (ten sam w konfiguracji wtyczki OAuth i przy rejestracji aplikacji). */
export function hashClientSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("base64url");
}

/** Sekret trafia do formularza logowania aplikacji, więc dopuszczamy tylko znaki bezpieczne w adresach. */
const SUPPLIED_SECRET = /^[\w~.-]{32,128}$/;

/**
 * Sekrety klientów poufnych od infrastruktury (`CORE_OAUTH_CLIENT_SECRETS`): JSON `{"kivotasks-web": "<sekret>"}`.
 * Tę samą wartość dostaje aplikacja, dlatego Core jej nie losuje. Komunikaty błędów nigdy nie pokazują wartości.
 */
export function parseSuppliedSecrets(raw: string | undefined): Record<string, string> | undefined {
  if (!raw?.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Błąd JSON.parse cytuje fragment danych, więc go nie przekazujemy
    throw new Error("CORE_OAUTH_CLIENT_SECRETS nie jest poprawnym JSON-em");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("CORE_OAUTH_CLIENT_SECRETS musi być obiektem: identyfikator klienta i jego sekret");
  }
  const entries = Object.entries(value);
  const invalid = entries.filter(([, secret]) => typeof secret !== "string" || !SUPPLIED_SECRET.test(secret));
  if (invalid.length > 0) {
    throw new Error(
      `Sekret musi mieć od 32 do 128 znaków (litery, cyfry, - . _ ~): ${invalid.map(([clientId]) => clientId).join(", ")}`,
    );
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

/** Podane sekrety muszą dokładnie pasować do klientów poufnych: brak albo literówka wychodzi przed pierwszym zapisem. */
function assertSuppliedSecrets(clients: FirstPartyClient[], supplied: Record<string, string>): void {
  const confidential = clients.filter((client) => client.confidential).map((client) => client.clientId);
  const missing = confidential.filter((clientId) => !Object.hasOwn(supplied, clientId));
  if (missing.length > 0) throw new Error(`Brak sekretu w CORE_OAUTH_CLIENT_SECRETS: ${missing.join(", ")}`);
  const unknown = Object.keys(supplied).filter((clientId) => !confidential.includes(clientId));
  if (unknown.length > 0) throw new Error(`Nieznany klient w CORE_OAUTH_CLIENT_SECRETS: ${unknown.join(", ")}`);
}

export interface FirstPartyResource {
  /** Adres API produktu, a zarazem odbiorca tokenu (aud), np. https://aven.monorise.studio */
  identifier: string;
  name: string;
  /** Zakresy dopuszczone dla zasobu (domyślnie PRODUCT_SCOPES). */
  allowedScopes?: string[];
}

export interface FirstPartyClient {
  /** Stały identyfikator, np. avenmail-web */
  clientId: string;
  name: string;
  redirectUris: string[];
  /** Strona produktu, która zaczyna logowanie (OIDC `client_uri`), np. https://time.monorise.studio/app. */
  uri?: string;
  /** Serwer produktu (BFF) z sekretem; aplikacje na komputer i telefon są publiczne (tylko PKCE). */
  confidential: boolean;
  resources: string[];
  /** Zakresy maszynowe (grant `client_credentials`), dozwolone wyłącznie dla klientów poufnych. */
  clientCredentialsScopes?: string[];
}

export interface FirstPartyProduct {
  /** Stały klucz produktu, np. `timotime` (zgodny z prefiksem kluczy uprawnień). */
  key: string;
  name: string;
  /** Identyfikator poufnego klienta OAuth uprawnionego do rejestracji uprawnień produktu. */
  registrationClientId: string;
  /** Klient aplikacji na telefon, na którą Core wysyła powiadomienia push produktu (ADR-0124). */
  phoneClientId?: string;
}

/**
 * Rejestruje aplikacje Monorise jako klientów OAuth (bez ekranu zgody, z obowiązkowym PKCE), ich API jako
 * zasoby oraz opcjonalnie wpisy produktów w tabeli `products`. Działa wielokrotnie: istniejące wpisy aktualizuje.
 * Zwraca wylosowane sekrety nowych klientów poufnych; w bazie zostaje tylko ich skrót, więc trzeba je zapisać od
 * razu. Z `suppliedSecrets` niczego nie losuje, a podany sekret zastępuje dotychczasowy.
 */
export async function ensureFirstPartyClients({
  resources,
  clients,
  products = [],
  suppliedSecrets,
}: {
  resources: FirstPartyResource[];
  clients: FirstPartyClient[];
  products?: FirstPartyProduct[];
  suppliedSecrets?: Record<string, string>;
}): Promise<Record<string, string>> {
  if (suppliedSecrets) assertSuppliedSecrets(clients, suppliedSecrets);
  for (const resource of resources) {
    const allowedScopes = resource.allowedScopes ?? PRODUCT_SCOPES;
    await db.authOAuthResource.upsert({
      where: { identifier: resource.identifier },
      create: { id: uuidv7(), identifier: resource.identifier, name: resource.name, allowedScopes },
      update: { name: resource.name, disabled: false, allowedScopes },
    });
  }
  const secrets: Record<string, string> = {};
  for (const client of clients) {
    const m2mScopes = client.clientCredentialsScopes ?? [];
    if (m2mScopes.length > 0 && !client.confidential) {
      throw new Error(`Klient publiczny ${client.clientId} nie może mieć zakresów client_credentials`);
    }
    const grantTypes =
      m2mScopes.length > 0
        ? ["authorization_code", "refresh_token", "client_credentials"]
        : ["authorization_code", "refresh_token"];
    const data = {
      name: client.name,
      uri: client.uri ?? null,
      redirectUris: client.redirectUris,
      skipConsent: true,
      requirePKCE: true,
      disabled: false,
      enableEndSession: true,
      scopes: PRODUCT_SCOPES,
      clientCredentialsScopes: m2mScopes,
      grantTypes,
      responseTypes: ["code"],
      tokenEndpointAuthMethod: client.confidential ? "client_secret_post" : "none",
      applicationType: client.confidential ? "web" : "native",
    };
    const existing = await db.authOAuthClient.findUnique({ where: { clientId: client.clientId } });
    const supplied = client.confidential ? suppliedSecrets?.[client.clientId] : undefined;
    if (existing) {
      await db.authOAuthClient.update({
        where: { clientId: client.clientId },
        data: supplied ? { ...data, clientSecret: hashClientSecret(supplied) } : data,
      });
    } else {
      const secret = client.confidential ? (supplied ?? randomBytes(32).toString("base64url")) : undefined;
      await db.authOAuthClient.create({
        data: {
          id: uuidv7(),
          clientId: client.clientId,
          clientSecret: secret ? hashClientSecret(secret) : null,
          ...data,
        },
      });
      if (secret && !supplied) secrets[client.clientId] = secret;
    }
    for (const identifier of client.resources) {
      const linked = await db.authOAuthClientResource.findFirst({
        where: { clientId: client.clientId, resourceId: identifier },
      });
      if (!linked) {
        await db.authOAuthClientResource.create({
          data: { id: uuidv7(), clientId: client.clientId, resourceId: identifier },
        });
      }
    }
  }
  for (const product of products) {
    const data = {
      name: product.name,
      registrationClientId: product.registrationClientId,
      phoneClientId: product.phoneClientId ?? null,
    };
    await db.product.upsert({
      where: { key: product.key },
      create: { id: uuidv7(), key: product.key, ...data },
      update: data,
    });
  }
  return secrets;
}
