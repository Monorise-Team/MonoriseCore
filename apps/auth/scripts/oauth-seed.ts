/**
 * Rejestruje aplikacje Monorise jako klientów OAuth Core, a ich API jako zasoby (odbiorców tokenów).
 * Działa wielokrotnie; sekrety nowych klientów poufnych zapisuje w apps/auth/.data/oauth-clients.json
 * (tylko lokalnie, plik poza repozytorium), bo w bazie zostaje wyłącznie ich skrót.
 *
 *   pnpm oauth:seed
 *
 * Na serwerze sekrety losuje infrastruktura i podaje je w CORE_OAUTH_CLIENT_SECRETS tutaj i aplikacjom. Plik
 * w kontenerze zniknąłby razem z nim, więc bez tej zmiennej rejestracja kończy się błędem.
 *
 * Adresy produktów można zmienić zmiennymi środowiskowymi (domyślnie lokalne *.localhost).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  AUDIT_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  EVENTS_PUBLISH_SCOPE,
  NOTIFICATIONS_SEND_SCOPE,
  RESOURCE_ROLES_WRITE_SCOPE,
  INVOICES_READ_SCOPE,
  USAGE_REPORT_SCOPE,
} from "@core/contracts";
import { monoriseAppEnvironment } from "@monorise-team/config/apps";
import { config } from "../src/server/config";
import { db } from "../src/server/db";
import {
  BASE_PRODUCT_MACHINE_SCOPES,
  ensureFirstPartyClients,
  expoGoRedirects,
  parseSuppliedSecrets,
  PORTAL_CLIENT_ID,
  PRODUCT_MACHINE_SCOPES,
  PRODUCT_SCOPES,
} from "../src/server/oauth-clients";

const env = (name: string, fallback: string) => process.env[name] ?? fallback;
const AVEN_API = env("CORE_AVENMAIL_API_URL", "http://aven.localhost:3000");
const AVEN_WEB = env("CORE_AVENMAIL_WEB_URL", "http://aven-mail.localhost:3000");
const TIME_API = env("CORE_TIMOTIME_API_URL", "http://time.localhost:3300");
const TIME_WEB = env("CORE_TIMOTIME_WEB_URL", "http://timo-time.localhost:3300");
const KIVO_API = env("CORE_KIVOTASKS_API_URL", "http://kivo.localhost:3500");
const KIVO_WEB = env("CORE_KIVOTASKS_WEB_URL", "http://kivotasks.localhost:3500");
const HIRA_API = env("CORE_HIRAHR_API_URL", "http://hira.localhost:3600");
const HIRA_WEB = env("CORE_HIRAHR_WEB_URL", "http://hirahr.localhost:3600");
const FYNRA_API = env("CORE_FYNRAFINANCE_API_URL", "http://fynra.localhost:3700");
const FYNRA_WEB = env("CORE_FYNRAFINANCE_WEB_URL", "http://fynrafinance.localhost:3700");
const CORE_API = env("CORE_API_URL", "http://localhost:3200");
const PORTAL_WEB = env("CORE_PORTAL_WEB_URL", "http://portal.localhost:3400");
const EXPO_GO = expoGoRedirects(config.authUrl, process.env.CORE_EXPO_GO_REDIRECT);

const suppliedSecrets = parseSuppliedSecrets(process.env.CORE_OAUTH_CLIENT_SECRETS);
if (!suppliedSecrets && monoriseAppEnvironment(config.authUrl) !== "local") {
  throw new Error("Na serwerze sekrety klientów podaje infrastruktura: ustaw CORE_OAUTH_CLIENT_SECRETS");
}

const secrets = await ensureFirstPartyClients({
  suppliedSecrets,
  resources: [
    { identifier: AVEN_API, name: "AvenMail API" },
    { identifier: TIME_API, name: "TimoTime API" },
    { identifier: KIVO_API, name: "KivoTasks API" },
    { identifier: HIRA_API, name: "HiraHR API" },
    { identifier: FYNRA_API, name: "FynraFinance API" },
    { identifier: CORE_API, name: "Core API", allowedScopes: [...PRODUCT_SCOPES, ...PRODUCT_MACHINE_SCOPES] },
  ],
  clients: [
    {
      clientId: "avenmail-web",
      name: "AvenMail",
      uri: `${AVEN_WEB}/`,
      redirectUris: [`${AVEN_WEB}/api/auth/callback`],
      confidential: true,
      resources: [AVEN_API, CORE_API],
      clientCredentialsScopes: [
        ...BASE_PRODUCT_MACHINE_SCOPES,
        EVENTS_PUBLISH_SCOPE,
        AUDIT_WRITE_SCOPE,
        NOTIFICATIONS_SEND_SCOPE,
      ],
    },
    {
      clientId: "avenmail-desktop",
      name: "AvenMail na komputer",
      // RFC 8252: aplikacja na komputer odbiera powrót na 127.0.0.1; port wybiera przy każdym logowaniu
      redirectUris: ["http://127.0.0.1/oauth/callback"],
      confidential: false,
      resources: [AVEN_API, CORE_API],
    },
    {
      clientId: "avenmail-mobile",
      name: "AvenMail na telefon",
      redirectUris: ["avenmail://oauth/callback", ...EXPO_GO],
      confidential: false,
      resources: [AVEN_API, CORE_API],
    },
    {
      clientId: "timotime-web",
      name: "TimoTime",
      uri: `${TIME_WEB}/app`,
      redirectUris: [`${TIME_WEB}/api/auth/callback`],
      confidential: true,
      resources: [TIME_API, CORE_API],
      clientCredentialsScopes: [
        ...BASE_PRODUCT_MACHINE_SCOPES,
        EVENTS_PUBLISH_SCOPE,
        AUDIT_WRITE_SCOPE,
        NOTIFICATIONS_SEND_SCOPE,
      ],
    },
    {
      clientId: "timotime-mobile",
      name: "TimoTime na telefon",
      redirectUris: ["timotime://oauth/callback", ...EXPO_GO],
      confidential: false,
      resources: [TIME_API, CORE_API],
    },
    {
      // KivoTasks (ADR-0103): przeglądarka, BFF jak TimoTime, z tokenami serwerowymi do Core
      clientId: "kivotasks-web",
      name: "KivoTasks",
      uri: `${KIVO_WEB}/`,
      redirectUris: [`${KIVO_WEB}/api/auth/callback`],
      confidential: true,
      resources: [KIVO_API, CORE_API],
      clientCredentialsScopes: [
        ...BASE_PRODUCT_MACHINE_SCOPES,
        EVENTS_PUBLISH_SCOPE,
        AUDIT_WRITE_SCOPE,
        NOTIFICATIONS_SEND_SCOPE,
        // Tylko dla klienta KivoTasks, nadawane w rejestracji klienta (ADR-0109)
        RESOURCE_ROLES_WRITE_SCOPE,
        // Tylko produkty, które trzymają pliki firmy (ADR-0121)
        USAGE_REPORT_SCOPE,
      ],
    },
    {
      // Aplikacja na telefon (ADR-0124); bez tokenów serwerowych, jak każdy klient publiczny
      clientId: "kivotasks-mobile",
      name: "KivoTasks na telefon",
      redirectUris: ["kivotasks://oauth/callback", ...EXPO_GO],
      confidential: false,
      resources: [KIVO_API, CORE_API],
    },
    {
      // HiraHR (ADR-0104): tylko przeglądarka, BFF jak KivoTasks; e-maile o urlopach (`hirahr.leave`, etap 2b)
      clientId: "hirahr-web",
      name: "HiraHR",
      uri: `${HIRA_WEB}/`,
      redirectUris: [`${HIRA_WEB}/api/auth/callback`],
      confidential: true,
      resources: [HIRA_API, CORE_API],
      clientCredentialsScopes: [
        ...BASE_PRODUCT_MACHINE_SCOPES,
        EVENTS_PUBLISH_SCOPE,
        AUDIT_WRITE_SCOPE,
        NOTIFICATIONS_SEND_SCOPE,
        // Tylko produkt kadrowy zatrudnia i zmienia pracowników w Core (ADR-0106)
        EMPLOYEES_SYNC_SCOPE,
        // Tylko produkty, które trzymają pliki firmy (ADR-0121)
        USAGE_REPORT_SCOPE,
      ],
    },
    {
      // FynraFinance (ADR-0111): tylko przeglądarka, BFF jak HiraHR, bez zmian pracowników w Core; e-maile o wydatkach i budżetach (`fynrafinance.expenses`, `fynrafinance.budgets`)
      clientId: "fynrafinance-web",
      name: "FynraFinance",
      uri: `${FYNRA_WEB}/`,
      redirectUris: [`${FYNRA_WEB}/api/auth/callback`],
      confidential: true,
      resources: [FYNRA_API, CORE_API],
      clientCredentialsScopes: [
        ...BASE_PRODUCT_MACHINE_SCOPES,
        EVENTS_PUBLISH_SCOPE,
        AUDIT_WRITE_SCOPE,
        NOTIFICATIONS_SEND_SCOPE,
        // Tylko produkty, które trzymają pliki firmy (ADR-0121)
        USAGE_REPORT_SCOPE,
        // Tylko FynraFinance zapisuje faktury za Monorise jako wydatki (ADR-0127)
        INVOICES_READ_SCOPE,
      ],
    },
    {
      // Panel klienta (BFF bez własnej bazy): tylko Core API, bez tokenów serwerowych i bez wpisu w products
      clientId: PORTAL_CLIENT_ID,
      name: "MonorisePortal",
      uri: `${PORTAL_WEB}/`,
      redirectUris: [`${PORTAL_WEB}/api/auth/callback`],
      confidential: true,
      resources: [CORE_API],
    },
  ],
  products: [
    { key: "avenmail", name: "AvenMail", registrationClientId: "avenmail-web" },
    { key: "timotime", name: "TimoTime", registrationClientId: "timotime-web" },
    // Z aplikacji na telefon powiadomienia push wysyła na razie tylko KivoTasks (ADR-0124)
    {
      key: "kivotasks",
      name: "KivoTasks",
      registrationClientId: "kivotasks-web",
      phoneClientId: "kivotasks-mobile",
    },
    { key: "hirahr", name: "HiraHR", registrationClientId: "hirahr-web" },
    { key: "fynrafinance", name: "FynraFinance", registrationClientId: "fynrafinance-web" },
  ],
});

if (suppliedSecrets) {
  console.log("Klienci OAuth są aktualni, z sekretami od infrastruktury.");
} else {
  const dir = new URL("../.data/", import.meta.url);
  const file = new URL("oauth-clients.json", dir);
  mkdirSync(dir, { recursive: true });
  const previous = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
  writeFileSync(file, `${JSON.stringify({ ...previous, ...secrets }, null, 2)}\n`, { mode: 0o600 });
  const created = Object.keys(secrets);
  console.log(
    created.length
      ? `Nowi klienci z sekretami: ${created.join(", ")} (zapisane w apps/auth/.data/oauth-clients.json).`
      : "Klienci OAuth są aktualni.",
  );
}
await db.$disconnect();
