import { DATA_REQUESTS_WRITE_SCOPE, DIRECTORY_READ_SCOPE } from "@core/contracts";
import {
  createDb,
  createSupportTicket,
  listAttentionOrganizationDeletions,
  redeemSupportTicket,
  uuidv7,
  withOrganization,
} from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { publishAllPendingEvents, readProductEventFeed } from "../src/event-feed.js";
import { createInMemoryExportStorage, type InMemoryExportStorage } from "../src/export-storage.js";
import {
  cancelOffboarding,
  extendOffboarding,
  processOrganizationDeletion,
  startOffboarding,
  type OverdueDeletionAlert,
} from "../src/organization-deletion.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";
import { createInvoiceRow } from "./ksef-files.js";

/** Koniec umowy i usunięcie danych firmy (ADR-0041, ADR-0120, MonoriseCore#216). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const DAY = 24 * 60 * 60 * 1000;

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const tasks = { key: `dtask${suffix}`, client: `dtask${suffix}-web`, name: "Zadania testowe" };
const old = { key: `dold${suffix}`, client: `dold${suffix}-web`, name: "Dawna aplikacja" };

interface Company {
  id: string;
  name: string;
  accountId: string;
  employeeId: string;
  email: string;
  exportFileKey: string;
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let storage: InMemoryExportStorage;
let sequence = 0;
const companies: Company[] = [];
const accountIds: string[] = [];

/** Firma z danymi w każdej tabeli Core, w tym z relacjami bez kaskady (Owner, role, jednostka w jednostce). */
async function createCompany(label: string, options: { products?: boolean } = {}): Promise<Company> {
  const id = uuidv7();
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const name = `${label} ${suffix}${++sequence}`;
  const email = `anna.${suffix}${sequence}@deletion.test`;
  const exportFileKey = `exports/${id}/${uuidv7()}.zip`;
  accountIds.push(accountId);
  await db.authUser.create({ data: { id: accountId, name: `Anna ${name}`, email, emailVerified: true } });
  await db.authSession.create({
    data: { id: uuidv7(), userId: accountId, token: `sesja-${id}`, expiresAt: new Date(Date.now() + DAY) },
  });
  await db.authVerification.create({
    data: {
      id: uuidv7(),
      identifier: `kod-${id}`,
      value: JSON.stringify({ userId: accountId }),
      expiresAt: new Date(Date.now() + DAY),
    },
  });
  await withOrganization(db, id, async (tx) => {
    const now = new Date();
    await tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } });
    await tx.employee.create({ data: { id: employeeId, organizationId: id, firstName: "Anna", lastName: name } });
    await tx.account.create({
      data: { id: accountId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: accountId } });
    await tx.organizationDomain.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        domain: `firma-${suffix}${sequence}.test`,
        verificationMethod: "DNS_TXT",
        status: "VERIFIED",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    await tx.organizationDayOff.create({
      data: { id: uuidv7(), organizationId: id, date: new Date("2026-12-31"), name: "Sylwester" },
    });
    const parentId = uuidv7();
    const unitId = uuidv7();
    await tx.organizationUnit.create({
      data: { id: parentId, organizationId: id, name: "Oddział Kraków", type: "BRANCH" },
    });
    await tx.organizationUnit.create({
      data: { id: unitId, organizationId: id, name: "Kadry", type: "DEPARTMENT", parentId },
    });
    await tx.unitMembership.create({ data: { id: uuidv7(), organizationId: id, unitId, employeeId, role: "LEADER" } });
    const roleId = uuidv7();
    await tx.role.create({ data: { id: roleId, organizationId: id, name: "Kadry" } });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        accountId,
        roleId,
        scopeType: "ORGANIZATION",
        grantedByAccountId: accountId,
      },
    });
    await tx.invitation.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        accountId,
        email,
        normalizedEmail: email,
        tokenHash: `zaproszenie-${id}`,
        expiresAt: now,
        status: "ACCEPTED",
        acceptedAt: now,
      },
    });
    await tx.notificationPreference.create({
      data: { id: uuidv7(), organizationId: id, accountId, category: "billing", enabled: false },
    });
    await tx.organizationLimit.create({
      data: { id: uuidv7(), organizationId: id, limitKey: "storage.bytes", value: 1024n },
    });
    await tx.limitAlert.create({
      data: { id: uuidv7(), organizationId: id, limitKey: "storage.bytes", threshold: 80, sentAt: now },
    });
    await tx.billingProfile.create({
      data: {
        organizationId: id,
        legalName: "Acme sp. z o.o.",
        taxId: "1234563218",
        addressLine1: "ul. Długa 1",
        postalCode: "30-001",
        city: "Kraków",
        countryCode: "PL",
        invoiceEmail: "faktury@acme.test",
      },
    });
    await tx.idempotencyKey.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        principal: `account:${accountId}`,
        key: uuidv7(),
        method: "POST",
        path: "/test",
        requestHash: "a".repeat(64),
        responseStatus: 201,
        responseBody: {},
        expiresAt: new Date(now.getTime() + DAY),
      },
    });
    const exportId = uuidv7();
    const partId = uuidv7();
    await tx.dataExport.create({
      data: {
        id: exportId,
        organizationId: id,
        requestedByAccountId: accountId,
        status: "READY",
        readyAt: now,
        expiresAt: new Date(now.getTime() + 400 * DAY),
      },
    });
    await tx.dataExportPart.create({
      data: { id: partId, organizationId: id, exportId, attempt: 1, completedAt: now },
    });
    await tx.dataExportFile.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        partId,
        attempt: 1,
        number: 1,
        storageKey: exportFileKey,
        sizeBytes: 3n,
      },
    });
    if (options.products === false) return;

    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    for (const [key, endsAt] of [
      [tasks.key, null],
      [old.key, new Date(now.getTime() - 400 * DAY)],
    ] as const) {
      const product = await tx.product.findUniqueOrThrow({ where: { key }, select: { id: true } });
      await tx.entitlement.create({
        data: {
          id: uuidv7(),
          organizationId: id,
          productId: product.id,
          sourceType: "MANUAL",
          status: endsAt ? "ENDED" : "ACTIVE",
          startsAt: new Date(now.getTime() - 500 * DAY),
          endsAt,
        },
      });
      await tx.appAccess.create({
        data: { id: uuidv7(), organizationId: id, accountId, productId: product.id, grantedByAccountId: accountId },
      });
      await tx.usageRecord.create({
        data: {
          id: uuidv7(),
          organizationId: id,
          productId: product.id,
          limitKey: "storage.bytes",
          used: 4096n,
          measuredAt: now,
        },
      });
    }
  });
  storage.setObject(exportFileKey, 3);
  const company = { id, name, accountId, employeeId, email, exportFileKey };
  companies.push(company);
  return company;
}

const organizationOf = (company: Company) =>
  withOrganization(db, company.id, (tx) => tx.organization.findUnique({ where: { id: company.id } }));

/** Przesuwa daty w bazie, bo lista firm dla workera zawsze używa zegara bazy. */
const setDates = (company: Company, data: { deletionScheduledAt?: Date; deletionRemindedAt?: Date | null }) =>
  withOrganization(db, company.id, (tx) => tx.organization.update({ where: { id: company.id }, data }));

const ownerMails = (company: Company) =>
  withOrganization(db, company.id, (tx) =>
    tx.notification.findMany({
      where: { recipientAccountId: company.accountId },
      select: { title: true, body: true, category: true, actionUrl: true },
      orderBy: { createdAt: "desc" },
    }),
  );

const needsAttention = async (company: Company) =>
  (await listAttentionOrganizationDeletions(db, 1000)).includes(company.id);

function sign(claims: Record<string, unknown>, subject: string) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

async function asOwner(company: Company, path: string) {
  const token = await sign(
    { org_id: company.id, employee_id: company.employeeId, authz_rev: 0, amr: ["pwd"] },
    company.accountId,
  );
  return app.inject({ method: "GET", url: `/core/v1${path}`, headers: { authorization: `Bearer ${token}` } });
}

async function asProduct(
  client: string,
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: Record<string, unknown>,
  scope: string = DATA_REQUESTS_WRITE_SCOPE,
) {
  const token = await sign({ client_id: client, azp: client, scope }, client);
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

const claim = (product: { key: string; client: string }, client = product.client) =>
  asProduct(client, "POST", `/products/${product.key}/data-deletions/claim`);

const confirm = (company: Company, requestId: string, product: { key: string; client: string }, retention: unknown) =>
  asProduct(product.client, "PUT", `/organizations/${company.id}/data-requests/${requestId}/products/${product.key}`, {
    retention,
  });

/** Liczba wierszy z podanym tekstem w każdej tabeli Core. Nowa tabela sama trafia do tego sprawdzenia. */
async function rowsContaining(organizationId: string, texts: string[]): Promise<Record<string, number>> {
  return withOrganization(ownerDb, organizationId, async (tx) => {
    const tables = await tx.$queryRaw<{ name: string }[]>`
      SELECT format('%I.%I', table_schema, table_name) AS name
      FROM information_schema.tables
      WHERE table_schema IN ('public', 'auth') AND table_type = 'BASE TABLE'`;
    const found: Record<string, number> = {};
    for (const { name } of tables) {
      const rows = await tx.$queryRawUnsafe<{ hits: number }[]>(
        `SELECT count(*)::int AS hits FROM ${name} AS t
         WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS x WHERE strpos(lower(to_jsonb(t)::text), lower(x)) > 0)`,
        texts,
      );
      if (rows[0]!.hits > 0) found[name] = rows[0]!.hits;
    }
    return found;
  });
}

const traces = (company: Company) =>
  rowsContaining(company.id, [company.id, company.accountId, company.employeeId, company.name, company.email]);

beforeAll(async () => {
  await registerCorePermissions(db);
  storage = createInMemoryExportStorage();
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-organization-deletion" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
    exportStorage: storage,
  });
  for (const product of [tasks, old]) {
    await db.product.create({
      data: { id: uuidv7(), key: product.key, name: product.name, registrationClientId: product.client },
    });
  }
});

afterAll(async () => {
  await app?.close();
  for (const { id } of companies) {
    await withOrganization(ownerDb, id, async (tx) => {
      await tx.roleAssignment.deleteMany({});
      await tx.organization.deleteMany({ where: { id } });
      await tx.organizationDeletion.deleteMany({ where: { organizationId: id } });
    });
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await db.authVerification.deleteMany({ where: { identifier: { in: companies.map(({ id }) => `kod-${id}`) } } });
  await ownerDb.product.deleteMany({ where: { key: { in: [tasks.key, old.key] } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("koniec umowy firmy", () => {
  it("wymaga nazwy firmy, wyłącza aplikacje i daje 30 dni na pobranie danych", async () => {
    const acme = await createCompany("Acme");
    await expect(startOffboarding(db, { organization: acme.id, confirmName: "Inna firma" })).rejects.toThrow(
      "Potwierdź nazwę firmy",
    );
    expect(await organizationOf(acme)).toMatchObject({ status: "ACTIVE", deletionScheduledAt: null });

    const now = new Date();
    const result = await startOffboarding(db, {
      organization: acme.id,
      confirmName: ` ${acme.name.toUpperCase()} `,
      now,
    });
    const deletionScheduledAt = new Date(now.getTime() + 30 * DAY);
    expect(result).toMatchObject({ products: [tasks.key], deletionScheduledAt, mailQueued: true });
    expect(await organizationOf(acme)).toMatchObject({
      status: "OFFBOARDING",
      offboardingStartedAt: now,
      deletionScheduledAt,
    });
    const active = await withOrganization(db, acme.id, (tx) =>
      tx.entitlement.count({ where: { status: { not: "ENDED" } } }),
    );
    expect(active).toBe(0);
    const [mail] = await ownerMails(acme);
    expect(mail).toMatchObject({ category: "account", title: `Umowa firmy ${acme.name} została zakończona` });

    // Owner nadal ma dostęp i widzi termin, a nowej aplikacji nie da się już włączyć
    const organization = await asOwner(acme, "/organization");
    expect(organization.json().data).toMatchObject({
      status: "OFFBOARDING",
      deletionScheduledAt: deletionScheduledAt.toISOString(),
    });
    await expect(grantEntitlement(db, { organization: acme.id, product: tasks.key })).rejects.toThrow(
      "Umowa tej firmy jest zakończona",
    );
    await expect(startOffboarding(db, { organization: acme.id, confirmName: acme.name })).rejects.toThrow(
      "już zakończona",
    );
    expect(await needsAttention(acme)).toBe(false);
  });

  it("pozwala przesunąć termin i wycofać koniec umowy", async () => {
    const acme = await createCompany("Acme");
    await expect(extendOffboarding(db, { organization: acme.id, days: 10 })).rejects.toThrow("nie jest zakończona");
    await expect(cancelOffboarding(db, { organization: acme.id })).rejects.toThrow("nie jest zakończona");

    const now = new Date();
    await startOffboarding(db, { organization: acme.id, confirmName: acme.name, now });
    await setDates(acme, { deletionRemindedAt: now });
    for (const days of [0, 1.5, Number.NaN, 5000]) {
      await expect(extendOffboarding(db, { organization: acme.id, days })).rejects.toThrow("Podaj liczbę dni");
    }
    await extendOffboarding(db, { organization: acme.id, days: 10, now });
    expect(await organizationOf(acme)).toMatchObject({
      deletionScheduledAt: new Date(now.getTime() + 40 * DAY),
      // Nowy termin jest odległy, więc przypomnienie wyjdzie jeszcze raz
      deletionRemindedAt: null,
    });

    const cancelled = await cancelOffboarding(db, { organization: acme.id });
    expect(cancelled).toMatchObject({ status: "ACTIVE", products: [tasks.key] });
    expect(await organizationOf(acme)).toMatchObject({
      status: "ACTIVE",
      offboardingStartedAt: null,
      deletionScheduledAt: null,
    });
    await expect(grantEntitlement(db, { organization: acme.id, product: tasks.key })).resolves.toMatchObject({
      status: "ACTIVE",
    });
  });

  it("po końcu dostępu produkt czyta katalog tylko w trakcie przygotowania swojej części eksportu", async () => {
    const acme = await createCompany("Acme");
    await startOffboarding(db, { organization: acme.id, confirmName: acme.name });
    const directory = () =>
      asProduct(
        tasks.client,
        "GET",
        `/products/${tasks.key}/directory/employees?organizationId=${acme.id}`,
        undefined,
        DIRECTORY_READ_SCOPE,
      );
    expect((await directory()).statusCode).toBe(403);

    const setLease = (leaseUntil: Date, completedAt: Date | null = null) =>
      withOrganization(db, acme.id, async (tx) => {
        const product = await tx.product.findUniqueOrThrow({ where: { key: tasks.key }, select: { id: true } });
        const { id: exportId } = await tx.dataExport.findFirstOrThrow({ select: { id: true } });
        await tx.dataExportPart.upsert({
          where: { exportId_productId: { exportId, productId: product.id } },
          create: { id: uuidv7(), organizationId: acme.id, exportId, productId: product.id, attempt: 1, leaseUntil },
          update: { leaseUntil, completedAt },
        });
      });
    await setLease(new Date(Date.now() + 60_000));
    const reading = await directory();
    expect(reading.statusCode).toBe(200);
    expect(reading.json().data).toEqual([expect.objectContaining({ id: acme.employeeId, firstName: "Anna" })]);
    await setLease(new Date(Date.now() - 60_000));
    expect((await directory()).statusCode).toBe(403);
    await setLease(new Date(Date.now() + 60_000), new Date());
    expect((await directory()).statusCode).toBe(403);
  });
});

/** Operator Monorise w aplikacji firmy (ADR-0119): zgoda, użyty bilet i osoba wsparcia. */
async function enterAsSupport({ id: organizationId, accountId }: { id: string; accountId: string }): Promise<string> {
  const { id: productId } = await db.product.findUniqueOrThrow({ where: { key: tasks.key }, select: { id: true } });
  const { ticket, ticketHash } = createSupportTicket();
  const [grantId, startsAt] = [uuidv7(), new Date()];
  await withOrganization(db, organizationId, async (tx) => {
    await tx.supportAccessGrant.create({
      data: {
        id: grantId,
        organizationId,
        grantedByAccountId: accountId,
        startsAt,
        expiresAt: new Date(startsAt.getTime() + DAY),
      },
    });
    await tx.supportAccessGrantProduct.create({ data: { organizationId, grantId, productId } });
    await tx.supportAccessEntry.create({
      data: {
        id: uuidv7(),
        organizationId,
        grantId,
        productId,
        operatorId: uuidv7(),
        operatorName: "Ola Operator",
        ticketHash,
        ticketExpiresAt: new Date(startsAt.getTime() + 60_000),
        createdAt: startsAt,
      },
    });
  });
  return (await redeemSupportTicket(db, ticket))!.userId;
}

describe("usunięcie danych firmy", () => {
  it("przypomina, zleca usunięcie, czeka na wszystkie aplikacje i usuwa firmę bez śladu", async () => {
    const acme = await createCompany("Acme");
    const beta = await createCompany("Beta");
    const betaBefore = await traces(beta);
    const now = new Date();
    const supportUserId = await enterAsSupport(acme);
    // Faktura za Monorise jest dokumentem księgowym, więc zostaje po firmie (ADR-0127)
    await withOrganization(db, acme.id, (tx) => tx.invoice.create({ data: createInvoiceRow(acme.id) }));
    await startOffboarding(db, { organization: acme.id, confirmName: acme.name, now });

    // Przypomnienie 7 dni przed terminem, tylko raz
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("noop");
    await setDates(acme, { deletionScheduledAt: new Date(Date.now() + 6 * DAY) });
    expect(await needsAttention(acme)).toBe(true);
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("reminded");
    expect((await ownerMails(acme))[0]!.title).toBe(`Wkrótce usuniemy dane firmy ${acme.name}`);
    expect(await needsAttention(acme)).toBe(false);
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("noop");

    await publishAllPendingEvents(db);
    const { _max: published } = await withOrganization(db, acme.id, (tx) =>
      tx.outboxEvent.aggregate({ _max: { sequence: true } }),
    );
    const feedStart = published.sequence ?? 0n;

    // Termin minął: nikt się nie zaloguje, eksport wygasa, a zlecenie dostaje też dawno wyłączona aplikacja
    await setDates(acme, { deletionScheduledAt: new Date(Date.now() - 1000) });
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("requested");
    expect((await organizationOf(acme))?.status).toBe("DELETED");
    expect(await db.authSession.count({ where: { userId: acme.accountId } })).toBe(0);
    expect(await db.authSession.count({ where: { userId: beta.accountId } })).toBe(1);
    expect((await asOwner(acme, "/organization")).statusCode).toBe(401);
    const { expiresAt } = await withOrganization(db, acme.id, (tx) => tx.dataExport.findFirstOrThrow());
    expect(expiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
    await expect(extendOffboarding(db, { organization: acme.id, days: 5 })).rejects.toThrow("już trwa");

    await publishAllPendingEvents(db);
    for (const product of [tasks, old]) {
      const { id } = await db.product.findUniqueOrThrow({ where: { key: product.key }, select: { id: true } });
      const events = await readProductEventFeed(db, id, feedStart, 500);
      expect(events.filter((event) => event.organizationId === acme.id).map((event) => event.type)).toContain(
        "organization.data_deletion.requested",
      );
    }

    // Produkt bierze zlecenie, a zajętego nie dostaje drugi raz
    expect((await claim(tasks, old.client)).statusCode).toBe(403);
    const claimed = (await claim(tasks)).json().data;
    expect(claimed).toEqual({
      organizationId: acme.id,
      requestId: expect.any(String),
      attempt: 1,
      leaseUntil: expect.any(String),
    });
    expect((await claim(tasks)).json().data).toBeNull();
    const { requestId } = claimed;
    const retained = await confirm(acme, requestId, tasks, { reason: "ACCOUNTING_DOCUMENTS", until: "2099-12-31" });
    expect(retained.statusCode).toBe(422);
    expect((await confirm(acme, requestId, tasks, null)).json().data.status).toBe("PENDING");

    // Bez drugiego potwierdzenia firma zostaje, a po 7 dniach idzie alert, najwyżej raz na dobę
    const alerts: OverdueDeletionAlert[] = [];
    const onOverdue = (alert: OverdueDeletionAlert) => alerts.push(alert);
    const later = (days: number) => ({ now: new Date(Date.now() + days * DAY), onOverdue });
    expect(await processOrganizationDeletion(db, storage, acme.id, later(6))).toBe("noop");
    expect(await processOrganizationDeletion(db, storage, acme.id, later(7.1))).toBe("overdue");
    expect(await processOrganizationDeletion(db, storage, acme.id, later(7.5))).toBe("noop");
    expect(await processOrganizationDeletion(db, storage, acme.id, later(8.2))).toBe("overdue");
    expect(alerts).toEqual(Array(2).fill({ organizationId: acme.id, requestId, missingProducts: [old.key] }));
    expect(await organizationOf(acme)).not.toBeNull();

    // Ostatnie potwierdzenie: Core usuwa firmę, a zostaje tylko krótki wpis bez danych osób
    expect((await claim(old)).json().data).toMatchObject({ organizationId: acme.id, requestId });
    expect((await confirm(acme, requestId, old, null)).json().data.status).toBe("COMPLETED");
    expect(await needsAttention(acme)).toBe(true);
    const deleted: string[] = [];
    const step = await processOrganizationDeletion(db, storage, acme.id, {
      onDeleted: ({ organizationId }) => deleted.push(organizationId),
    });
    expect(step).toBe("deleted");
    expect(deleted).toEqual([acme.id]);
    expect(await traces(acme)).toEqual({ "public.invoices": 1, "public.organization_deletions": 1 });
    // Osoba wsparcia nie ma konta w firmie, więc baza nie usunęłaby jej razem z firmą
    expect(await db.authUser.count({ where: { id: supportUserId } })).toBe(0);
    expect(await rowsContaining(acme.id, [acme.accountId, acme.employeeId, acme.email])).toEqual({});
    expect(await storage.size(acme.exportFileKey)).toBeNull();
    expect(await ownerDb.organizationDeletion.findUnique({ where: { organizationId: acme.id } })).toMatchObject({
      name: acme.name,
      offboardingStartedAt: now,
      products: [old.key, tasks.key].sort(),
    });
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("noop");
    expect((await confirm(acme, requestId, old, null)).statusCode).toBe(404);

    // Druga firma jest nietknięta
    expect(await traces(beta)).toEqual(betaBefore);
    expect(await storage.size(beta.exportFileKey)).toBe(3);
  });

  it("firmę bez aplikacji usuwa od razu po zleceniu", async () => {
    const acme = await createCompany("Acme", { products: false });
    await startOffboarding(db, { organization: acme.id, confirmName: acme.name });
    await setDates(acme, { deletionScheduledAt: new Date(Date.now() - 1000) });
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("requested");
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("deleted");
    expect(await organizationOf(acme)).toBeNull();
  });

  it("błąd magazynu plików zostawia firmę na następny przebieg", async () => {
    const acme = await createCompany("Acme", { products: false });
    await startOffboarding(db, { organization: acme.id, confirmName: acme.name });
    await setDates(acme, { deletionScheduledAt: new Date(Date.now() - 1000) });
    await processOrganizationDeletion(db, storage, acme.id);
    storage.setDeleteFailure(new Error("magazyn nie działa"));
    await expect(processOrganizationDeletion(db, storage, acme.id)).rejects.toThrow("magazyn nie działa");
    storage.setDeleteFailure(null);
    expect(await organizationOf(acme)).not.toBeNull();
    expect(await processOrganizationDeletion(db, storage, acme.id)).toBe("deleted");
  });

  it("wpisu po firmie aplikacja nie odczyta, nie zmieni i nie doda w imieniu innej firmy", async () => {
    const acme = await createCompany("Acme");
    const row = (organizationId: string) => ({
      organizationId,
      name: "Podrobiony wpis",
      offboardingStartedAt: new Date(),
      requestedAt: new Date(),
      deletedAt: new Date(),
      products: [],
    });
    await expect(
      withOrganization(db, acme.id, (tx) => tx.organizationDeletion.createMany({ data: [row(uuidv7())] })),
    ).rejects.toThrow(/row-level security/);
    for (const attempt of [
      () => withOrganization(db, acme.id, (tx) => tx.organizationDeletion.findMany()),
      () => withOrganization(db, acme.id, (tx) => tx.organizationDeletion.updateMany({ data: { name: "x" } })),
      () => withOrganization(db, acme.id, (tx) => tx.organizationDeletion.deleteMany()),
    ]) {
      await expect(attempt()).rejects.toThrow(/permission denied/);
    }
  });
});
