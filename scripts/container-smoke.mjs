#!/usr/bin/env node
/**
 * Próba gotowych obrazów kontenerów (Dockerfile) bez AWS: `node scripts/container-smoke.mjs [przedrostek obrazów]`.
 * Zakłada pustą bazę kontem o prawach takich jak konto główne RDS (bez superużytkownika), która tak jak RDS
 * przyjmuje tylko połączenia szyfrowane, uruchamia migracje
 * i rejestrację klientów OAuth z obrazu `tools`, startuje trzy serwery z ustawieniami produkcyjnymi, pobiera
 * token maszynowy z logowania i czyta nim Core API, a na końcu sprawdza, czy API kończy pracę po SIGTERM.
 * Wszystko działa w osobnej sieci Dockera i znika po próbie. Hasła są losowe albo lokalne (docker/*.sql).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const images = process.argv[2] ?? "monorise-core";
const run = `core-smoke-${randomBytes(4).toString("hex")}`;
const names = { database: `${run}-database`, auth: `${run}-auth`, api: `${run}-api`, operators: `${run}-operators` };
const secret = () => randomBytes(32).toString("base64");
/** Sekret aplikacji w Core: tylko znaki bezpieczne w adresach. */
const clientSecretValue = () => randomBytes(32).toString("base64url");

const docker = (args, options = {}) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], ...options }).trim();
const env = (values) => Object.entries(values).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
const step = (text) => console.log(`• ${text}`);

function psql(user, sql, database = "postgres") {
  const login = ["--username", user, "--dbname", database, "--host", "127.0.0.1"];
  const args = ["exec", "--interactive", "--env", "PGPASSWORD=postgres", names.database, "psql", ...login];
  return docker([...args, "--quiet", "--set", "ON_ERROR_STOP=1"], { input: sql });
}

async function until(label, check, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label}: brak gotowości po ${seconds} s`, { cause: last });
}

/** Certyfikat bazy tej próby; w kontenerach zastępuje certyfikaty RDS. */
const certificates = mkdtempSync(join(tmpdir(), `${run}-`));
const DATABASE_CA = "/etc/ssl/smoke.pem";
const trustDatabase = ["--volume", `${join(certificates, "server.crt")}:${DATABASE_CA}:ro`];

/** Włącza TLS i odrzuca połączenia nieszyfrowane, jak RDS (`rds.force_ssl`). */
function requireTls() {
  const [key, crt] = ["server.key", "server.crt"].map((file) => join(certificates, file));
  const subject = ["-subj", `/CN=${names.database}`, "-addext", `subjectAltName=DNS:${names.database}`];
  const request = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", ...subject];
  execFileSync("openssl", [...request, "-keyout", key, "-out", crt], { stdio: "ignore" });
  const data = "/var/lib/postgresql/data";
  const asPostgres = (command, input) =>
    docker(["exec", "--interactive", "--user", "postgres", names.database, "sh", "-c", command], { input });
  asPostgres(`umask 077 && cat > ${data}/server.key`, readFileSync(key));
  asPostgres(`umask 077 && cat > ${data}/server.crt`, readFileSync(crt));
  asPostgres(`sed -i 's/^host all all all/hostssl all all all/' ${data}/pg_hba.conf`);
  psql("postgres", "ALTER SYSTEM SET ssl = on;");
  psql("postgres", "SELECT pg_reload_conf();");
}

const start = (name, image, port, values) => {
  docker([
    "run",
    "--detach",
    "--name",
    name,
    "--network",
    run,
    "--publish",
    `127.0.0.1::${port}`,
    ...trustDatabase,
    ...env(values),
    image,
  ]);
  return `http://${docker(["port", name, `${port}/tcp`]).split("\n")[0]}`;
};

/** Polecenia z obrazu `tools`; połączenie z bazą idzie po sieci próby. */
const tools = (values, command) =>
  docker(["run", "--rm", "--network", run, ...trustDatabase, ...env(values), `${images}-tools`, ...command]);

const AUTH_URL = "https://auth.smoke.test";
const API_URL = "https://api.smoke.test";
const OPERATORS_URL = "https://operators.smoke.test";
const ADMIN_AUDIENCE = `${API_URL}/core/admin/v1`;
const database = (role, name, options = `?sslmode=verify-full&sslrootcert=${DATABASE_CA}`) =>
  `postgresql://${role}:${role}@${names.database}:5432/${name}${options}`;
const loadBalancer = "10.0.0.0/20";
const coreApp = database("core_app", "monorise_core");
const domainSecret = secret();

async function main() {
  docker(["network", "create", run]);
  step("Baza założona przez konto bez superużytkownika, jak w RDS");
  const password = ["--env", "POSTGRES_PASSWORD=postgres"];
  const storage = ["--tmpfs", "/var/lib/postgresql/data"];
  docker([
    "run",
    "--detach",
    "--name",
    names.database,
    "--network",
    run,
    ...password,
    ...storage,
    "postgres:17-alpine",
  ]);
  await until("baza", () => psql("postgres", "SELECT 1"));
  psql("postgres", "CREATE ROLE rds_master LOGIN PASSWORD 'postgres' NOSUPERUSER CREATEDB CREATEROLE;");
  for (const file of ["postgres-init.sql", "operators-init.sql"]) {
    psql("rds_master", readFileSync(join(root, "docker", file), "utf8"));
  }

  requireTls();
  await until("baza z TLS", () => psql("postgres", "SHOW ssl;").includes("on"));

  step("Bez szyfrowania i z obcym certyfikatem baza jest niedostępna, a certyfikaty RDS są w każdym obrazie");
  // Pakiet bazy z obrazu `tools`, żeby sprawdzić dokładnie tę drogę, którą idą serwery
  const connect = `import { createDb } from "./packages/db/dist/index.js";
    const db = createDb(process.env.DATABASE_URL);
    await db.$queryRaw\`SELECT 1\`.then(() => console.log("polaczono"), () => console.log("odmowa"));
    await db.$disconnect();`;
  for (const options of ["", "?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem"]) {
    const DATABASE_URL = database("core_app", "monorise_core", options);
    const answer = tools({ DATABASE_URL }, ["node", "--input-type=module", "--eval", connect]);
    if (answer !== "odmowa") throw new Error(`Baza przyjęła połączenie „${options}”: ${answer}`);
  }
  const readCertificates = `const { X509Certificate } = require("node:crypto");
    const all = require("node:fs").readFileSync("/etc/ssl/rds.pem", "utf8").match(/-----BEGIN[^]+?END CERTIFICATE-----/g);
    if (!all.every((pem) => new X509Certificate(pem).subject.includes("Amazon RDS eu-central-1"))) process.exit(1);
    console.log(all.length);`;
  for (const image of ["tools", "auth", "operator-auth", "api"]) {
    docker(["run", "--rm", `${images}-${image}`, "node", "--eval", readCertificates]);
  }

  step("Migracje i rejestracja klientów OAuth z obrazu tools");
  // Migracje Prismy domyślnie tylko szyfrują połączenie; certyfikat sprawdzają dopiero z tymi ustawieniami
  const migrate = (filter, role, name, ca = DATABASE_CA) =>
    tools({ DATABASE_URL: `${database(role, name)}&sslaccept=strict&sslcert=${ca}` }, [
      "pnpm",
      "--filter",
      filter,
      "run",
      "migrate:deploy",
    ]);
  let trusted = true;
  try {
    migrate("@core/db", "core_owner", "monorise_core", "/etc/ssl/rds.pem");
  } catch {
    trusted = false;
  }
  if (trusted) throw new Error("Migracje przyjęły bazę z obcym certyfikatem");
  migrate("@core/db", "core_owner", "monorise_core");
  migrate("@core/operator-db", "operators_owner", "monorise_operators");
  // Jak na serwerze: sekrety aplikacji losuje infrastruktura i podaje je Core. Drugie uruchomienie wymienia sekret
  const products = ["avenmail-web", "timotime-web", "kivotasks-web", "hirahr-web", "fynrafinance-web"];
  const secrets = () => Object.fromEntries([...products, "monorise-portal"].map((id) => [id, clientSecretValue()]));
  const seed = (clientSecrets) =>
    tools(
      {
        BETTER_AUTH_URL: AUTH_URL,
        CORE_DATABASE_URL: coreApp,
        CORE_API_URL: API_URL,
        CORE_OAUTH_CLIENT_SECRETS: JSON.stringify(clientSecrets),
      },
      ["pnpm", "oauth:seed"],
    );
  seed(secrets());
  const current = secrets();
  seed(current);
  const clientSecret = current["kivotasks-web"];
  tools(
    {
      DATABASE_URL: database("operators_owner", "monorise_operators"),
      OPERATOR_AUTH_URL: OPERATORS_URL,
      OPERATOR_ADMIN_WEB_URL: "https://admin.smoke.test",
      OPERATOR_TOKEN_AUDIENCE: ADMIN_AUDIENCE,
      OPERATOR_ADMIN_CLIENT_SECRET: clientSecretValue(),
    },
    ["pnpm", "operator", "client"],
  );

  step("Start logowania, logowania operatorów i Core API");
  const auth = start(names.auth, `${images}-auth`, 3100, {
    BETTER_AUTH_URL: AUTH_URL,
    BETTER_AUTH_SECRET: secret(),
    CORE_DATABASE_URL: coreApp,
    CORE_DOMAIN_VERIFICATION_SECRET: domainSecret,
    CORE_TOKEN_AUDIENCE: API_URL,
    CORE_TRUSTED_PROXIES: loadBalancer,
  });
  const operators = start(names.operators, `${images}-operator-auth`, 3110, {
    OPERATOR_AUTH_URL: OPERATORS_URL,
    OPERATOR_AUTH_SECRET: secret(),
    OPERATORS_DATABASE_URL: database("operators_app", "monorise_operators"),
    OPERATOR_TOKEN_AUDIENCE: ADMIN_AUDIENCE,
    OPERATOR_TRUSTED_PROXIES: loadBalancer,
  });
  const api = start(names.api, `${images}-api`, 3200, {
    CORE_DATABASE_URL: coreApp,
    CORE_DOMAIN_VERIFICATION_SECRET: domainSecret,
    CORE_AUTH_ISSUER: AUTH_URL,
    CORE_AUTH_JWKS_URL: `http://${names.auth}:3100/api/auth/jwks`,
    CORE_API_AUDIENCE: API_URL,
    CORE_API_URL: API_URL,
    CORE_TRUSTED_PROXIES: loadBalancer,
    CORE_OPERATOR_AUTH_ISSUER: OPERATORS_URL,
    CORE_OPERATOR_AUTH_JWKS_URL: `http://${names.operators}:3110/api/auth/jwks`,
    CORE_ADMIN_API_AUDIENCE: ADMIN_AUDIENCE,
    CORE_S3_BUCKET: "smoke",
    CORE_NOTIFICATIONS_SMTP_URL: "smtp://mail.smoke.test:25",
    CORE_NOTIFICATIONS_FROM: "Monorise <powiadomienia@smoke.test>",
    CORE_NOTIFICATIONS_UNSUBSCRIBE_SECRET: secret(),
  });
  const pages = [
    `${auth}/api/health`,
    `${auth}/sign-in`,
    `${auth}/api/auth/jwks`,
    `${operators}/api/health`,
    `${operators}/sign-in`,
    `${api}/core/v1/health`,
  ];
  for (const url of pages) await until(url, async () => (await fetch(url)).status === 200);

  step("Token maszynowy z logowania i zapytanie do Core API");
  const requestToken = () =>
    fetch(`${auth}/api/auth/oauth2/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: "kivotasks-web",
        client_secret: clientSecret,
        scope: "core:events.read",
        resource: API_URL,
      }),
    });
  const issued = await requestToken();
  if (issued.status !== 200) throw new Error(`Logowanie nie wydało tokenu (HTTP ${issued.status})`);
  const { access_token: token } = await issued.json();
  const events = `${api}/core/v1/products/kivotasks/events`;
  const answers = await Promise.all([
    fetch(events, { headers: { authorization: `Bearer ${token}` } }),
    fetch(events),
    fetch(`${api}/core/admin/v1/organizations`),
  ]);
  const statuses = answers.map((answer) => answer.status).join(", ");
  if (statuses !== "200, 401, 401") throw new Error(`Core API odpowiedziało ${statuses} zamiast 200, 401, 401`);

  // Limity biblioteki logowania działają tylko w trybie produkcyjnym, więc zwykłe testy ich nie widzą
  step("Limity: produkt odświeża wiele tokenów, a zgadywanie hasła zatrzymuje się mimo dopisanych adresów");
  const tokens = await Promise.all(Array.from({ length: 50 }, requestToken));
  const refused = tokens.filter((answer) => answer.status !== 200).length;
  if (refused > 0) throw new Error(`Logowanie odrzuciło ${refused} z 50 zapytań o token`);
  const signIn = async (email, forwardedFor) => {
    const answer = await fetch(`${auth}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: AUTH_URL, "x-forwarded-for": forwardedFor },
      body: JSON.stringify({ email, password: "nieprawidlowe-haslo" }),
    });
    const { code } = await answer.json();
    return answer.status === 429 ? `429 ${code ?? "adres"}` : String(answer.status);
  };
  const count = (list, value) => list.filter((item) => item === value).length;
  // Jeden adres dopisany przez load balancer: 30 prób na różne konta, a wpisane przez klienta adresy nic nie dają
  const flood = await Promise.all(
    Array.from({ length: 32 }, (_, i) => signIn(`osoba${i}@smoke.test`, `198.51.100.${i}, 203.0.113.7`)),
  );
  if (count(flood, "401") !== 30 || count(flood, "429 adres") !== 2) throw new Error(`Limit adresu: ${flood}`);
  // Jedno konto z wielu adresów: 10 błędnych haseł, potem przerwa. Inne konto z tego samego adresu działa dalej
  const guesses = await Promise.all(
    Array.from({ length: 12 }, (_, i) => signIn("nikt@smoke.test", `203.0.113.${100 + i}`)),
  );
  if (count(guesses, "401") !== 10 || count(guesses, "429 TOO_MANY_PASSWORD_ATTEMPTS") !== 2) {
    throw new Error(`Limit konta: ${guesses}`);
  }
  const other = await signIn("ktos@smoke.test", "203.0.113.111");
  if (other !== "401") throw new Error(`Limit konta zatrzymał inne konto: ${other}`);

  step("Uprawnienia procesów i zamknięcie po SIGTERM");
  for (const name of [names.auth, names.operators, names.api]) {
    if (docker(["exec", name, "id", "-u"]) === "0") throw new Error(`${name} działa jako root`);
  }
  for (const name of [names.api, names.auth, names.operators]) {
    const before = Date.now();
    docker(["stop", "--time", "20", name]);
    const code = docker(["inspect", "--format", "{{.State.ExitCode}}", name]);
    const seconds = Math.round((Date.now() - before) / 1000);
    if (code === "137" || (name === names.api && code !== "0")) throw new Error(`${name}: kod ${code} po ${seconds} s`);
  }
  console.log("Obrazy działają.");
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  for (const name of Object.values(names).slice(1)) {
    try {
      console.error(`--- ${name}\n${docker(["logs", "--tail", "40", name], { stdio: ["ignore", "pipe", "pipe"] })}`);
    } catch {
      // Ten kontener nie wystartował
    }
  }
} finally {
  for (const args of [
    ["rm", "--force", "--volumes", ...Object.values(names)],
    ["network", "rm", run],
  ]) {
    try {
      docker(args, { stdio: "ignore" });
    } catch {
      // Sprzątanie po częściowej próbie
    }
  }
  rmSync(certificates, { recursive: true, force: true });
}
