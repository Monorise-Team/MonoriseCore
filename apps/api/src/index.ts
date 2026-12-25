import { parseTrustedProxies } from "@core/contracts";
import { createDb, isDevTrustDomainsEnabled, resolveDomainVerificationSecret } from "@core/db";
import { createCoreDataExports } from "./core-data-export-loop.js";
import { parseDataExportsIntervalMs, startDataExportsWorker } from "./data-exports.js";
import { startOutboxPublisher } from "./event-feed.js";
import { createExpoPushClient, resolveExpoAccessToken } from "./expo-push.js";
import { createS3ExportStorage, resolveExportS3Config } from "./export-storage.js";
import { parseIdempotencyCleanupIntervalMs, startIdempotencyCleanup } from "./idempotency.js";
import { resolveInvoiceSettings, startInvoiceRetention } from "./invoices.js";
import { resolveNotificationsMailConfig } from "./mail.js";
import { parseMailOutboxIntervalMs, startMailOutboxWorker, type MailOutboxWorker } from "./mail-outbox.js";
import { resolveApiUrl, resolveNotificationsUnsubscribeSecret } from "./notifications.js";
import { startOrganizationDeletionsWorker } from "./organization-deletion.js";
import { registerCorePermissions } from "./permissions-registry.js";
import { startPushCleanup } from "./push-devices.js";
import { parsePushOutboxIntervalMs, startPushOutboxWorker } from "./push-outbox.js";
import { registerCoreRoleTemplates } from "./role-templates-registry.js";
import { buildServer } from "./server.js";
import { startSupportAccessWorker } from "./support-access.js";
import {
  createMachineTokenVerifier,
  createOperatorTokenVerifier,
  createTokenVerifier,
  remoteKeys,
  resolveOperatorAuthConfig,
} from "./tokens.js";
import { parseStorageLimitBytes } from "./usage.js";
import type { WorkerLoop } from "./worker-loop.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Brak zmiennej środowiskowej ${name} (lokalnie: pnpm setup:env)`);
  return value;
}

const db = createDb(required("CORE_DATABASE_URL"));
const authIssuer = required("CORE_AUTH_ISSUER");
const authUrl = process.env.CORE_AUTH_URL?.trim() || authIssuer;
const apiAudience = required("CORE_API_AUDIENCE");
const apiUrl = resolveApiUrl(process.env.CORE_API_URL, {
  NODE_ENV: process.env.NODE_ENV,
  CORE_API_URL: process.env.CORE_API_URL,
  CORE_API_AUDIENCE: apiAudience,
});
const tokenOptions = {
  keys: remoteKeys(required("CORE_AUTH_JWKS_URL")),
  issuer: authIssuer,
  audience: apiAudience,
};

// Wejście administracyjne dla MonoriseAdmin (ADR-0025, ADR-0119): tokeny z osobnego logowania operatorów
const operatorAuth = resolveOperatorAuthConfig(process.env);

const domainVerificationSecret = resolveDomainVerificationSecret({ env: process.env });
const notificationsUnsubscribeSecret = resolveNotificationsUnsubscribeSecret({
  env: process.env,
  fallbackSecret: domainVerificationSecret,
});
// Walidacja konfiguracji kanału powiadomień przy starcie (na produkcji wymagane CORE_NOTIFICATIONS_SMTP_URL i CORE_NOTIFICATIONS_FROM)
resolveNotificationsMailConfig(process.env);

const mailOutboxIntervalMs = parseMailOutboxIntervalMs(process.env.CORE_MAIL_OUTBOX_INTERVAL_MS);
const pushOutboxIntervalMs = parsePushOutboxIntervalMs(process.env.CORE_PUSH_OUTBOX_INTERVAL_MS);
// Bez klucza Expo (np. lokalnie) Core nie wysyła push, a kolejka push zostaje pusta (ADR-0124)
const expoAccessToken = resolveExpoAccessToken(process.env.CORE_EXPO_ACCESS_TOKEN);
const dataExportsIntervalMs = parseDataExportsIntervalMs(process.env.CORE_DATA_EXPORTS_INTERVAL_MS);
const idempotencyCleanupIntervalMs = parseIdempotencyCleanupIntervalMs(
  process.env.CORE_IDEMPOTENCY_CLEANUP_INTERVAL_MS,
);
const exportStorage = createS3ExportStorage(resolveExportS3Config(process.env));

const storageLimitBytes = parseStorageLimitBytes(process.env.CORE_STORAGE_LIMIT_BYTES);
const invoiceSettings = resolveInvoiceSettings(process.env);

let mailOutboxWorker: MailOutboxWorker | undefined;
let pushOutboxWorker: WorkerLoop | undefined;

const coreDataExports = createCoreDataExports({
  db,
  storage: exportStorage,
  storageLimitBytes,
  intervalMs: dataExportsIntervalMs,
  wakeMailWorker: () => mailOutboxWorker?.wake(),
  onError: (error, job) => {
    app.log.error(
      { err: error, exportId: job?.exportId, organizationId: job?.organizationId },
      "przygotowanie części Core w eksporcie danych firmy nie powiodło się",
    );
  },
});

const app = buildServer({
  db,
  verifyToken: createTokenVerifier(tokenOptions),
  verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  verifyOperatorToken:
    operatorAuth === null
      ? undefined
      : createOperatorTokenVerifier({
          keys: remoteKeys(operatorAuth.jwksUrl),
          issuer: operatorAuth.issuer,
          audience: operatorAuth.audience,
        }),
  domainVerificationSecret,
  notificationsUnsubscribeSecret,
  devTrustDomains: isDevTrustDomainsEnabled(process.env),
  trustedProxies: parseTrustedProxies("CORE_TRUSTED_PROXIES", process.env.CORE_TRUSTED_PROXIES),
  storageLimitBytes,
  invoiceSettings,
  exportStorage,
  mailOutboxWorker: { wake: () => mailOutboxWorker?.wake() },
  pushEnabled: expoAccessToken !== null,
  pushOutboxWorker: { wake: () => pushOutboxWorker?.wake() },
  coreDataExports,
  logger: true,
});

// Haki onClose działają od ostatniego do pierwszego, więc baza rozłącza się po zatrzymaniu wszystkich zadań w tle
app.addHook("onClose", async () => {
  exportStorage.close?.();
  await db.$disconnect();
});

// Przy wdrożeniu AWS wysyła SIGTERM, a po 30 sekundach wyłącza serwer siłą. Kończymy trwające żądania i zadania w tle
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, "zamykanie Core API");
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, "zamykanie Core API nie powiodło się");
        process.exit(1);
      },
    );
  });
}

const summary = await registerCorePermissions(db);
app.log.info({ summary }, "zarejestrowano uprawnienia platformy Core");

const templatesSummary = await registerCoreRoleTemplates(db);
app.log.info({ summary: templatesSummary }, "zarejestrowano gotowe role platformy Core");

// Wysyłka zdarzeń z outboxa do kanału produktów (MonoriseCore#53); 0 wyłącza (np. gdy wysyła inna instancja)
const publishIntervalMs = Number(process.env.CORE_OUTBOX_PUBLISH_INTERVAL_MS ?? 1000);
if (publishIntervalMs > 0) {
  const stopPublisher = startOutboxPublisher({
    db,
    intervalMs: publishIntervalMs,
    onError: (error) => app.log.error({ err: error }, "wysyłka zdarzeń z outboxa nie powiodła się"),
  });
  app.addHook("onClose", async () => stopPublisher());
}

// Transakcyjna kolejka wysyłki poczty (MonoriseCore#60, MonoriseCore#86); 0 wyłącza (np. gdy wysyła inna instancja)
if (mailOutboxIntervalMs > 0) {
  mailOutboxWorker = startMailOutboxWorker({
    db,
    intervalMs: mailOutboxIntervalMs,
    authUrl,
    apiUrl,
    notificationsUnsubscribeSecret,
    onError: (error) => app.log.error({ err: error }, "wysyłka poczty z kolejki outbox nie powiodła się"),
  });
  app.addHook("onClose", async () => {
    await mailOutboxWorker?.stop();
  });
}

// Wysyłka powiadomień push przez Expo (MonoriseCore#248); 0 wyłącza (np. gdy wysyła inna instancja)
if (expoAccessToken === null) {
  app.log.info("wysyłka powiadomień push jest wyłączona: brak CORE_EXPO_ACCESS_TOKEN");
} else if (pushOutboxIntervalMs > 0) {
  pushOutboxWorker = startPushOutboxWorker({
    db,
    expo: createExpoPushClient({ accessToken: expoAccessToken }),
    intervalMs: pushOutboxIntervalMs,
    onError: (error) => app.log.error({ err: error }, "wysyłka powiadomień push nie powiodła się"),
  });
  app.addHook("onClose", async () => {
    await pushOutboxWorker?.stop();
  });
}

// Sprzątanie wygasłych kluczy powtórzeń Idempotency-Key (MonoriseCore#30), telefonów bez otwarcia aplikacji
// od 30 dni (MonoriseCore#244), starych wpisów kolejki push (MonoriseCore#248) i faktur usuniętych firm po końcu
// terminu przechowywania (MonoriseCore#287); 0 wyłącza
if (idempotencyCleanupIntervalMs > 0) {
  const stopIdempotencyCleanup = startIdempotencyCleanup({
    db,
    intervalMs: idempotencyCleanupIntervalMs,
    onError: (error) => app.log.error({ err: error }, "sprzątanie wygasłych kluczy Idempotency-Key nie powiodło się"),
  });
  const stopPushCleanup = startPushCleanup({
    db,
    intervalMs: idempotencyCleanupIntervalMs,
    onError: (error) => app.log.error({ err: error }, "sprzątanie telefonów i kolejki push nie powiodło się"),
  });
  const stopInvoiceRetention = startInvoiceRetention({
    db,
    storage: exportStorage,
    intervalMs: idempotencyCleanupIntervalMs,
    onDeleted: (count) => app.log.info({ count }, "usunięto faktury po końcu terminu przechowywania"),
    onError: (error, ref) =>
      app.log.error({ err: error, ...ref }, "usuwanie faktur po końcu terminu przechowywania nie powiodło się"),
  });
  app.addHook("onClose", async () => {
    await Promise.all([stopIdempotencyCleanup(), stopPushCleanup(), stopInvoiceRetention()]);
  });
}

// Terminy, wygasanie i część Core w eksportach danych firmy (MonoriseCore#212 i #214, ADR-0120) oraz usuwanie firm
// po końcu umowy (MonoriseCore#216) i zapis wygasłych zgód na dostęp serwisowy (MonoriseCore#220); 0 wyłącza
if (dataExportsIntervalMs > 0) {
  const stopDataExportsWorker = startDataExportsWorker({
    db,
    storage: exportStorage,
    intervalMs: dataExportsIntervalMs,
    wakeMailWorker: () => mailOutboxWorker?.wake(),
    onPartialAlert: ({ exportId, organizationId, missingProducts }) => {
      app.log.error(
        { exportId, organizationId, missingProducts },
        "eksport danych firmy po 24 godzinach jest niekompletny",
      );
    },
    onError: (error, target) => {
      app.log.error({ err: error, ...target }, "obsługa terminów eksportu danych firmy nie powiodła się");
    },
  });
  const stopCoreDataExports = coreDataExports.start();
  const stopOrganizationDeletionsWorker = startOrganizationDeletionsWorker({
    db,
    storage: exportStorage,
    intervalMs: dataExportsIntervalMs,
    wakeMailWorker: () => mailOutboxWorker?.wake(),
    onOverdue: (alert) => {
      app.log.error(alert, "aplikacje nie potwierdziły usunięcia danych firmy w ciągu 7 dni");
    },
    onDeleted: ({ organizationId }) => {
      app.log.info({ organizationId }, "usunięto dane firmy po końcu umowy");
    },
    onError: (error, organizationId) => {
      app.log.error({ err: error, organizationId }, "obsługa końca umowy firmy nie powiodła się");
    },
  });
  const stopSupportAccessWorker = startSupportAccessWorker({
    db,
    intervalMs: dataExportsIntervalMs,
    onError: (error, target) => {
      app.log.error({ err: error, ...target }, "zapis wygaśnięcia dostępu serwisowego nie powiódł się");
    },
  });
  app.addHook("onClose", async () => {
    stopCoreDataExports();
    await Promise.all([stopDataExportsWorker(), stopOrganizationDeletionsWorker(), stopSupportAccessWorker()]);
  });
}

await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 3200) });
