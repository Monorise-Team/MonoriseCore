#!/usr/bin/env node
/**
 * Tworzy pliki .env.local aplikacji do pracy lokalnej: losowy sekret logowania, adresy lokalnej bazy
 * (docker compose) i poczty (Mailpit) oraz zgodę na pominięcie weryfikacji domeny rekordem DNS TXT.
 * Istniejących plików nie nadpisuje.
 */
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const appUrl = "postgresql://core_app:core_app@localhost:5433/monorise_core";
const domainVerificationSecret = randomBytes(32).toString("base64");
// Logowanie operatorów (ADR-0025): osobna baza, osobne role i osobny sekret
const operatorAudience = "http://localhost:3200/core/admin/v1";
const files = {
  "packages/db/.env": [`DATABASE_URL=postgresql://core_owner:core_owner@localhost:5433/monorise_core`],
  "apps/auth/.env.local": [
    `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`,
    `CORE_DOMAIN_VERIFICATION_SECRET=${domainVerificationSecret}`,
    "BETTER_AUTH_URL=http://localhost:3100",
    `CORE_DATABASE_URL=${appUrl}`,
    "CORE_SMTP_URL=smtp://localhost:1125",
    "CORE_MAIL_FROM=Monorise <no-reply@monorise.studio>",
    "CORE_TOKEN_AUDIENCE=http://localhost:3200",
    "CORE_DEV_TRUST_DOMAINS=1",
  ],
  "packages/operator-db/.env": [
    "DATABASE_URL=postgresql://operators_owner:operators_owner@localhost:5433/monorise_operators",
    "OPERATOR_AUTH_URL=http://operators.localhost:3110",
    "OPERATOR_ADMIN_WEB_URL=http://admin.localhost:3800",
    `OPERATOR_TOKEN_AUDIENCE=${operatorAudience}`,
  ],
  "apps/operator-auth/.env.local": [
    `OPERATOR_AUTH_SECRET=${randomBytes(32).toString("base64")}`,
    "OPERATOR_AUTH_URL=http://operators.localhost:3110",
    "OPERATORS_DATABASE_URL=postgresql://operators_app:operators_app@localhost:5433/monorise_operators",
    `OPERATOR_TOKEN_AUDIENCE=${operatorAudience}`,
  ],
  "apps/api/.env.local": [
    `CORE_DATABASE_URL=${appUrl}`,
    `CORE_DOMAIN_VERIFICATION_SECRET=${domainVerificationSecret}`,
    "CORE_AUTH_ISSUER=http://localhost:3100",
    "CORE_AUTH_JWKS_URL=http://localhost:3100/api/auth/jwks",
    "CORE_AUTH_URL=http://localhost:3100",
    "CORE_API_AUDIENCE=http://localhost:3200",
    "# Wejście administracyjne /core/admin/v1 dla MonoriseAdmin (tokeny z logowania operatorów)",
    "CORE_OPERATOR_AUTH_ISSUER=http://operators.localhost:3110",
    "CORE_OPERATOR_AUTH_JWKS_URL=http://operators.localhost:3110/api/auth/jwks",
    `CORE_ADMIN_API_AUDIENCE=${operatorAudience}`,
    "CORE_SMTP_URL=smtp://localhost:1125",
    "CORE_MAIL_FROM=Monorise <no-reply@monorise.studio>",
    "# Osobny kanał powiadomień (CORE_NOTIFICATIONS_SMTP_URL, CORE_NOTIFICATIONS_FROM, CORE_NOTIFICATIONS_UNSUBSCRIBE_SECRET) lokalnie korzysta z ustawień powyżej.",
    "# Powiadomienia na telefon są lokalnie wyłączone: brakuje CORE_EXPO_ACCESS_TOKEN (klucz Expo, tylko w Core).",
    "# Lokalny magazyn plików MinIO na eksporty firmy (pnpm storage:up)",
    "CORE_S3_ENDPOINT=http://127.0.0.1:9042",
    "CORE_S3_REGION=eu-central-1",
    "CORE_S3_BUCKET=monorise-core-exports",
    "CORE_S3_FORCE_PATH_STYLE=true",
    "CORE_S3_ACCESS_KEY_ID=monorise_core_storage",
    "CORE_S3_SECRET_ACCESS_KEY=monorise_core_storage_local",
    "CORE_DEV_TRUST_DOMAINS=1",
    "# Zmyślony NIP Monorise do przykładowych faktur (ADR-0127)",
    "CORE_BILLING_SELLER_TAX_ID=1111111111",
  ],
};
for (const [rel, lines] of Object.entries(files)) {
  const file = join(root, rel);
  if (existsSync(file)) {
    console.log(`${rel} już istnieje, zostawiam bez zmian.`);
    continue;
  }
  writeFileSync(file, ["# Tylko lokalnie. Nigdy nie commituj tego pliku.", ...lines, ""].join("\n"), { mode: 0o600 });
  console.log(`Zapisano ${rel}.`);
}
