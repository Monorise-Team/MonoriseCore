/**
 * Narzędzie CLI zespołu Monorise do końca umowy firmy (ADR-0041, ADR-0120), dopóki nie ma MonoriseAdmin.
 *
 *   pnpm organization:offboard           -- --organization <uuid|domena> --confirm-name "<nazwa firmy>"
 *   pnpm organization:extend             -- --organization <uuid|domena> --days <liczba dni>
 *   pnpm organization:cancel-offboarding -- --organization <uuid|domena>
 */
import { parseArgs } from "node:util";
import { createDb } from "@core/db";
import { EntitlementCliError } from "../src/entitlements.js";
import { cancelOffboarding, extendOffboarding, startOffboarding } from "../src/organization-deletion.js";

function usage(): never {
  console.error(
    "Użycie:\n" +
      '  pnpm organization:offboard -- --organization <uuid|domena> --confirm-name "<nazwa firmy>"\n' +
      "  pnpm organization:extend -- --organization <uuid|domena> --days <liczba dni>\n" +
      "  pnpm organization:cancel-offboarding -- --organization <uuid|domena>",
  );
  process.exit(1);
}

const command = process.argv[2];
const rawArgs = process.argv.slice(3);
const { values } = parseArgs({
  args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
  options: { organization: { type: "string" }, "confirm-name": { type: "string" }, days: { type: "string" } },
  strict: true,
});
const organization = values.organization;
if (!organization) usage();

const databaseUrl = process.env.CORE_DATABASE_URL;
if (!databaseUrl) {
  console.error("Brak zmiennej środowiskowej CORE_DATABASE_URL (lokalnie: pnpm setup:env)");
  process.exit(1);
}

const db = createDb(databaseUrl);
const list = (keys: string[]) => (keys.length > 0 ? keys.join(", ") : "brak");
const mail = (queued: boolean) =>
  queued ? "Owner dostanie e-mail." : "Uwaga: firma nie ma Ownera, więc nikt nie dostanie e-maila.";

try {
  if (command === "offboard") {
    const result = await startOffboarding(db, { organization, confirmName: values["confirm-name"] ?? "" });
    console.log(
      `Zakończono umowę firmy ${result.name} (${result.organizationId}). Wyłączone aplikacje: ${list(result.products)}. ` +
        `Usunięcie danych: ${result.deletionScheduledAt!.toISOString()}. ${mail(result.mailQueued)}`,
    );
  } else if (command === "extend") {
    const result = await extendOffboarding(db, { organization, days: Number(values.days) });
    console.log(
      `Nowy termin usunięcia danych firmy ${result.name} (${result.organizationId}): ` +
        `${result.deletionScheduledAt!.toISOString()}. ${mail(result.mailQueued)}`,
    );
  } else if (command === "cancel") {
    const result = await cancelOffboarding(db, { organization });
    console.log(
      `Wycofano koniec umowy firmy ${result.name} (${result.organizationId}), stan: ${result.status}. ` +
        `Aplikacje do ponownego przyznania (entitlement:grant): ${list(result.products)}. ${mail(result.mailQueued)}`,
    );
  } else {
    usage();
  }
} catch (error) {
  if (!(error instanceof EntitlementCliError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
