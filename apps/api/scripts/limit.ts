/**
 * Narzędzie CLI zespołu Monorise do zmiany limitu miejsca na pliki jednej firmy (ADR-0121).
 *
 *   pnpm limit:set   -- --organization <uuid|domena> --storage <rozmiar, np. 50GB>
 *   pnpm limit:reset -- --organization <uuid|domena>
 */
import { parseArgs } from "node:util";
import { createDb } from "@core/db";
import { resolveOrganizationId } from "../src/entitlements.js";
import { formatSize, parseSize, resetOrganizationLimit, setOrganizationLimit } from "../src/usage.js";

function usage(): never {
  console.error(
    "Użycie:\n" +
      "  pnpm limit:set -- --organization <uuid|domena> --storage <rozmiar, np. 50GB>\n" +
      "  pnpm limit:reset -- --organization <uuid|domena>",
  );
  process.exit(1);
}

const command = process.argv[2];
if (command !== "set" && command !== "reset") {
  usage();
}

const rawArgs = process.argv.slice(3);
const { values } = parseArgs({
  args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
  options: { organization: { type: "string" }, storage: { type: "string" } },
  strict: true,
});

const organization = values.organization;
const value = values.storage === undefined ? null : parseSize(values.storage);
if (!organization || (command === "set" && value === null)) {
  usage();
}

const databaseUrl = process.env.CORE_DATABASE_URL;
if (!databaseUrl) {
  console.error("Brak zmiennej środowiskowej CORE_DATABASE_URL (lokalnie: pnpm setup:env)");
  process.exit(1);
}

const db = createDb(databaseUrl);
const limitKey = "storage.bytes";

try {
  await db.$transaction(async (tx) => {
    const organizationId = await resolveOrganizationId(tx, organization);
    if (value !== null && command === "set") {
      const { previous } = await setOrganizationLimit(tx, { organizationId, limitKey, value });
      console.log(
        `Limit miejsca na pliki firmy ${organizationId}: ${formatSize(value)} ` +
          `(wcześniej ${previous === null ? "domyślny" : formatSize(previous)}).`,
      );
    } else {
      const reset = await resetOrganizationLimit(tx, { organizationId, limitKey });
      console.log(
        reset
          ? `Firma ${organizationId} ma znowu domyślny limit miejsca na pliki (wcześniej ${formatSize(reset.previous)}).`
          : `Firma ${organizationId} już ma domyślny limit miejsca na pliki.`,
      );
    }
  });
} finally {
  await db.$disconnect();
}
