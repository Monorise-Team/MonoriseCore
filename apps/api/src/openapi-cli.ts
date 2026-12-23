import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildAdminOpenApiDocument } from "./admin/openapi.js";
import { buildOpenApiDocument, serializeOpenApiDocument } from "./openapi.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const DOCUMENTS = {
  "openapi/core-api.json": buildOpenApiDocument,
  // Osobny plik, żeby klient produktów nie znał tras operatorów
  "openapi/core-admin-api.json": buildAdminOpenApiDocument,
};
const checkOnly = process.argv.includes("--check");

for (const [path, build] of Object.entries(DOCUMENTS)) {
  const file = resolve(ROOT, path);
  const expected = serializeOpenApiDocument(build());
  if (!checkOnly) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, expected, "utf8");
    console.log(`Zapisano ${path}.`);
  } else if (existsSync(file) && readFileSync(file, "utf8") === expected) {
    console.log(`${path} jest aktualny.`);
  } else {
    console.error(`Plik ${path} jest nieaktualny lub brakuje go. Uruchom: pnpm openapi`);
    process.exitCode = 1;
  }
}
