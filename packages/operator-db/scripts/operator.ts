/**
 * Konta operatorów Monorise (ADR-0025). Uruchamia je osoba z dostępem do bazy; w przeglądarce się tego nie zrobi.
 *
 *   pnpm operator invite --email anna@monorise.test --name "Anna Kowalska"   jednorazowy link (24 godziny)
 *   pnpm operator invite --email anna@monorise.test                          nowy link po zgubieniu kluczy
 *   pnpm operator list
 *   pnpm operator disable --email anna@monorise.test
 *   pnpm operator enable --email anna@monorise.test
 *   pnpm operator client [--rotate-secret]                                   rejestracja MonoriseAdmin
 *
 * Na serwerze sekret MonoriseAdmin podaje infrastruktura (OPERATOR_ADMIN_CLIENT_SECRET), tu i panelowi.
 *
 * Potrzebuje DATABASE_URL właściciela tabel (lokalnie packages/operator-db/.env z pnpm setup:env).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { monoriseAppEnvironment } from "@monorise-team/config/apps";
import {
  createOperatorDb,
  inviteOperator,
  OPERATOR_CLIENT_ID,
  OperatorError,
  registerOperatorClient,
  setOperatorStatus,
} from "../src/index.js";

const USAGE = `Użycie:
  pnpm operator invite --email <e-mail> [--name "<imię i nazwisko>"]
  pnpm operator list
  pnpm operator disable --email <e-mail>
  pnpm operator enable --email <e-mail>
  pnpm operator client [--rotate-secret]`;

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback;
const authUrl = env("OPERATOR_AUTH_URL", "http://operators.localhost:3110");
const adminUrl = env("OPERATOR_ADMIN_WEB_URL", "http://admin.localhost:3800");
const audience = env("OPERATOR_TOKEN_AUDIENCE", "http://localhost:3200/core/admin/v1");

const formatDate = (date: Date) =>
  new Intl.DateTimeFormat("pl-PL", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Warsaw" }).format(date);

/** Sekret MonoriseAdmin: do pliku poza repozytorium (tylko do odczytu dla właściciela), nigdy na ekran. */
function saveClientSecret(secret: string): string {
  const dir = new URL("../../../apps/operator-auth/.data/", import.meta.url);
  const file = new URL("oauth-clients.json", dir);
  mkdirSync(dir, { recursive: true });
  const previous = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
  writeFileSync(file, `${JSON.stringify({ ...previous, [OPERATOR_CLIENT_ID]: secret }, null, 2)}\n`, { mode: 0o600 });
  return "apps/operator-auth/.data/oauth-clients.json";
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" }, "rotate-secret": { type: "boolean" } },
  });
  const [command] = positionals;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new OperatorError("Brak zmiennej DATABASE_URL (lokalnie: pnpm setup:env)");
  const email = () => {
    if (!values.email) throw new OperatorError(`Podaj adres (--email).\n\n${USAGE}`);
    return values.email;
  };
  const db = createOperatorDb(databaseUrl);
  try {
    switch (command) {
      case "invite": {
        const invitation = await inviteOperator(db, { email: email(), displayName: values.name });
        const url = new URL("/add-key", authUrl);
        // Token po znaku #: przeglądarka nie wysyła go w adresie, więc nie trafia do dzienników serwera
        url.hash = invitation.token;
        console.log(
          `${invitation.created ? "Konto operatora założone" : "Nowy link dla istniejącego konta"}: ${email()}\n` +
            `Link działa raz, do ${formatDate(invitation.expiresAt)}. Przekaż go tylko tej osobie:\n\n  ${url.toString()}\n` +
            (invitation.created ? "" : "\nPo użyciu linku dotychczasowe klucze i sesje tej osoby przestaną działać."),
        );
        break;
      }
      case "list": {
        const operators = await db.operator.findMany({
          orderBy: { createdAt: "asc" },
          select: {
            email: true,
            displayName: true,
            status: true,
            _count: { select: { passkeys: true } },
            events: { where: { type: "operator.signed_in" }, orderBy: { createdAt: "desc" }, take: 1 },
          },
        });
        if (operators.length === 0) console.log("Nie ma jeszcze żadnego operatora.");
        for (const operator of operators) {
          const lastSignIn = operator.events[0] ? formatDate(operator.events[0].createdAt) : "nigdy";
          console.log(
            `${operator.email}  ${operator.displayName}  ${operator.status === "ACTIVE" ? "aktywny" : "wyłączony"}  ` +
              `klucze: ${operator._count.passkeys}  ostatnie logowanie: ${lastSignIn}`,
          );
        }
        break;
      }
      case "enable":
      case "disable": {
        const { changed } = await setOperatorStatus(db, email(), command === "enable" ? "ACTIVE" : "DISABLED");
        const state = command === "enable" ? "włączone" : "wyłączone, sesje i tokeny zakończone";
        console.log(changed ? `Konto ${email()}: ${state}.` : `Konto ${email()} jest już w tym stanie.`);
        break;
      }
      case "client": {
        const suppliedSecret = process.env.OPERATOR_ADMIN_CLIENT_SECRET?.trim() || undefined;
        if (!suppliedSecret && monoriseAppEnvironment(authUrl) !== "local") {
          throw new OperatorError("Na serwerze sekret podaje infrastruktura: ustaw OPERATOR_ADMIN_CLIENT_SECRET");
        }
        const secret = await registerOperatorClient(db, {
          suppliedSecret,
          adminUrl,
          audience,
          rotateSecret: values["rotate-secret"] === true,
        });
        console.log(
          secret
            ? `MonoriseAdmin zarejestrowany (${adminUrl}). Sekret zapisany w ${saveClientSecret(secret)}.`
            : `MonoriseAdmin jest aktualny (${adminUrl}).`,
        );
        break;
      }
      default:
        throw new OperatorError(USAGE);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof OperatorError ? error.message : error);
  process.exitCode = 1;
});
