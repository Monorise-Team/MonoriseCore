import { CORE_PERMISSIONS, USAGE_REPORT_SCOPE, type OrganizationUsage } from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endEntitlement, grantEntitlement } from "../src/entitlements.js";
import { deliverMailJob } from "../src/mail-outbox.js";
import type { OutgoingMail } from "../src/mail.js";
import { createUnsubscribeToken } from "../src/notifications.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";
import {
  DEFAULT_STORAGE_LIMIT_BYTES,
  formatSize,
  parseSize,
  parseStorageLimitBytes,
  resetOrganizationLimit,
  setOrganizationLimit,
} from "../src/usage.js";

/** Wspólny limit miejsca na pliki firmy (ADR-0121, MonoriseCore#204). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const SECRET = "test-usage-unsubscribe-secret-0123456789abcdef";
const LIMIT = 1000;
const DAY = 24 * 60 * 60 * 1000;

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
  email: string;
}

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const tasks = { key: `tasks${suffix}`, client: `tasks${suffix}-web`, name: "Zadania testowe" };
const hr = { key: `hr${suffix}`, client: `hr${suffix}-web`, name: "Kadry testowe" };

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let now: Date;
let anna: Person; // Owner Acme
let jan: Person; // zwykła osoba w Acme
let ewa: Person; // zarządza danymi Acme własną rolą
let globexOwner: Person;

async function addPerson(organizationId: string, firstName: string): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-8)}@usage.test`;
  await db.authUser.create({ data: { id: accountId, name: firstName, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName, lastName: "Testowa" } });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  return { organizationId, accountId, employeeId, email };
}

async function createCompany(name: string, ownerName: string): Promise<Person> {
  const id = uuidv7();
  await withOrganization(db, id, (tx) =>
    tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } }),
  );
  const owner = await addPerson(id, ownerName);
  await withOrganization(db, id, (tx) =>
    tx.organization.update({ where: { id }, data: { ownerAccountId: owner.accountId } }),
  );
  return owner;
}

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

async function report(
  organizationId: string,
  product: { key: string; client: string },
  used: unknown,
  options: { client?: string; scope?: string } = {},
) {
  const client = options.client ?? product.client;
  const token = await sign({ client_id: client, azp: client, scope: options.scope ?? USAGE_REPORT_SCOPE }, client);
  return app.inject({
    method: "PUT",
    url: `/core/v1/products/${product.key}/usage/${organizationId}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { limitKey: "storage.bytes", used },
  });
}

async function as(person: Person, method: "GET" | "PUT", path: string, payload?: Record<string, unknown>) {
  const token = await sign(
    { org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0, amr: ["pwd"] },
    person.accountId,
  );
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

/** Tytuły i odbiorcy ostrzeżeń firmy w kolejności wysłania. */
async function warnings(organizationId: string) {
  return withOrganization(db, organizationId, (tx) =>
    tx.notification.findMany({
      where: { category: "billing" },
      select: { title: true, recipientAccountId: true, status: true, actionUrl: true, body: true },
      orderBy: [{ createdAt: "asc" }, { recipientAccountId: "asc" }],
    }),
  );
}

async function clearCompany(organizationId: string) {
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.mailOutbox.deleteMany({});
    await tx.notification.deleteMany({});
    await tx.notificationPreference.deleteMany({});
    await tx.usageRecord.deleteMany({});
    await tx.organizationLimit.deleteMany({});
    await tx.limitAlert.deleteMany({});
  });
}

beforeAll(async () => {
  await registerCorePermissions(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-usage" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
    notificationsUnsubscribeSecret: SECRET,
    storageLimitBytes: LIMIT,
    now: () => now,
  });
  for (const product of [tasks, hr]) {
    await db.product.create({
      data: { id: uuidv7(), key: product.key, name: product.name, registrationClientId: product.client },
    });
  }
  anna = await createCompany("Acme", "Anna");
  jan = await addPerson(anna.organizationId, "Jan");
  ewa = await addPerson(anna.organizationId, "Ewa");
  globexOwner = await createCompany("Globex", "Olga");
  await grantEntitlement(db, { organization: anna.organizationId, product: tasks.key });
  await grantEntitlement(db, { organization: anna.organizationId, product: hr.key });
  await grantEntitlement(db, { organization: globexOwner.organizationId, product: tasks.key });

  await withOrganization(db, anna.organizationId, async (tx) => {
    const permission = await tx.permission.findUniqueOrThrow({
      where: { key: CORE_PERMISSIONS.keys["organization.manage"] },
      select: { id: true },
    });
    const role = await tx.role.create({
      data: { id: uuidv7(), organizationId: anna.organizationId, productId: null, name: "Biuro zarządu" },
    });
    await tx.rolePermission.create({
      data: { roleId: role.id, permissionId: permission.id },
    });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: anna.organizationId,
        accountId: ewa.accountId,
        roleId: role.id,
        scopeType: "ORGANIZATION",
        grantedByAccountId: anna.accountId,
      },
    });
  });
});

beforeEach(async () => {
  now = new Date();
  await clearCompany(anna.organizationId);
  await clearCompany(globexOwner.organizationId);
});

afterAll(async () => {
  await app?.close();
  for (const owner of [anna, globexOwner]) {
    if (!owner) continue;
    await clearCompany(owner.organizationId);
    await withOrganization(ownerDb, owner.organizationId, async (tx) => {
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: owner.organizationId } });
    });
  }
  await db.authUser.deleteMany({
    where: { id: { in: [anna, jan, ewa, globexOwner].filter(Boolean).map((person) => person.accountId) } },
  });
  await ownerDb.product.deleteMany({ where: { key: { in: [tasks.key, hr.key] } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("raport zużycia z produktu (ADR-0121)", () => {
  it("sumuje pliki wszystkich produktów firmy, a kolejny raport zastępuje poprzedni", async () => {
    const first = await report(anna.organizationId, tasks, 400);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().data).toEqual({ limitKey: "storage.bytes", used: 400, limit: LIMIT, state: "OK" });

    expect((await report(anna.organizationId, hr, 300)).json().data).toMatchObject({ used: 700, state: "OK" });
    expect((await report(anna.organizationId, tasks, 100)).json().data).toMatchObject({ used: 400, state: "OK" });
    expect((await report(anna.organizationId, tasks, 700)).json().data).toMatchObject({
      used: 1000,
      state: "EXCEEDED",
    });
    // Zużycie innej firmy liczy się osobno
    expect((await report(globexOwner.organizationId, tasks, 5)).json().data).toMatchObject({ used: 5, state: "OK" });
  });

  it("nie przyjmuje raportu cudzego produktu, bez zakresu, dla obcej firmy ani z błędną liczbą", async () => {
    const attempts = [
      { response: await report(anna.organizationId, tasks, 1, { client: hr.client }), status: 403 },
      { response: await report(anna.organizationId, tasks, 1, { scope: "core:audit.write" }), status: 403 },
      { response: await report(globexOwner.organizationId, hr, 1), status: 403 },
      { response: await report(uuidv7(), tasks, 1), status: 404 },
      { response: await report(anna.organizationId, tasks, -1), status: 422 },
      { response: await report(anna.organizationId, tasks, 1.5), status: 422 },
    ];
    expect(attempts.map(({ response }) => response.statusCode)).toEqual(attempts.map(({ status }) => status));
    expect((await as(anna, "GET", "/organization/usage")).json().data[0].used).toBe(0);
  });

  it("przyjmuje raport po zakończeniu dostępu do produktu, bo jego pliki nadal zajmują miejsce", async () => {
    await grantEntitlement(db, { organization: globexOwner.organizationId, product: hr.key });
    await report(globexOwner.organizationId, hr, 200);
    await endEntitlement(db, { organization: globexOwner.organizationId, product: hr.key });
    const response = await report(globexOwner.organizationId, hr, 50);
    expect(response.json().data).toMatchObject({ used: 50 });
  });
});

describe("stan i limit firmy", () => {
  it("pokazuje podział na produkty Ownerowi i osobie zarządzającej firmą, a zwykłej osobie nie", async () => {
    await report(anna.organizationId, tasks, 100);
    await report(anna.organizationId, hr, 250);
    for (const person of [anna, ewa]) {
      const response = await as(person, "GET", "/organization/usage");
      expect(response.statusCode, response.body).toBe(200);
      const [storage] = response.json().data as OrganizationUsage[];
      expect(storage).toEqual({
        limitKey: "storage.bytes",
        used: 350,
        limit: LIMIT,
        state: "OK",
        products: [
          { product: hr.key, name: hr.name, used: 250, measuredAt: now.toISOString() },
          { product: tasks.key, name: tasks.name, used: 100, measuredAt: now.toISOString() },
        ],
      });
    }
    expect((await as(jan, "GET", "/organization/usage")).statusCode).toBe(403);
    const [other] = (await as(globexOwner, "GET", "/organization/usage")).json().data as OrganizationUsage[];
    expect(other).toMatchObject({ used: 0, products: [] });
  });

  it("limit ustawiony jednej firmie zastępuje domyślny, wraca po resecie i zostawia ślad w dzienniku", async () => {
    const organizationId = anna.organizationId;
    const limitKey = "storage.bytes" as const;
    await withOrganization(db, organizationId, (tx) =>
      setOrganizationLimit(tx, { organizationId, limitKey, value: 5000 }),
    );
    expect((await report(organizationId, tasks, 1200)).json().data).toMatchObject({ limit: 5000, state: "OK" });
    expect((await report(globexOwner.organizationId, tasks, 1)).json().data).toMatchObject({ limit: LIMIT });

    await withOrganization(db, organizationId, (tx) => resetOrganizationLimit(tx, { organizationId, limitKey }));
    expect((await report(organizationId, tasks, 1200)).json().data).toMatchObject({ limit: LIMIT, state: "EXCEEDED" });

    const audit = await withOrganization(db, organizationId, (tx) =>
      tx.auditLog.findMany({
        where: { resourceType: "organization_limit" },
        select: { action: true, actorType: true, metadata: true },
        orderBy: { id: "asc" },
      }),
    );
    expect(audit).toEqual([
      {
        action: "organization.limit.set",
        actorType: "SYSTEM",
        metadata: { source: "cli", limitKey, previous: null, value: 5000 },
      },
      {
        action: "organization.limit.reset",
        actorType: "SYSTEM",
        metadata: { source: "cli", limitKey, previous: 5000 },
      },
    ]);
  });
});

describe("ostrzeżenia e-mail", () => {
  it("ostrzega Ownera i osobę zarządzającą przy 80% i 100%, każdy próg raz, a zwykłej osoby nie", async () => {
    const { organizationId } = anna;
    const managers = [anna.accountId, ewa.accountId].sort();
    await report(organizationId, tasks, 799);
    expect(await warnings(organizationId)).toEqual([]);

    await report(organizationId, tasks, 829);
    await report(organizationId, hr, 10);
    const warned = await warnings(organizationId);
    expect(warned.map((item) => item.recipientAccountId)).toEqual(managers);
    expect(warned[0]).toMatchObject({ title: "Firma wykorzystała 82% miejsca na pliki", status: "QUEUED" });

    now = new Date(now.getTime() + 1000);
    await report(organizationId, tasks, 1000);
    await report(organizationId, tasks, 1100);
    const all = await warnings(organizationId);
    expect(all).toHaveLength(4);
    expect(all.at(-1)?.title).toBe("Skończyło się miejsce na pliki firmy");
  });

  it("przeskok ponad 100% wysyła jeden e-mail, próg wraca po 30 dniach albo po spadku poniżej 75%", async () => {
    const { organizationId } = globexOwner;
    const titles = async () => (await warnings(organizationId)).map((item) => item.title);
    const full = "Skończyło się miejsce na pliki firmy";
    await report(organizationId, tasks, 1500);
    await report(organizationId, tasks, 900);
    expect(await titles()).toEqual([full]);

    now = new Date(now.getTime() + 29 * DAY);
    await report(organizationId, tasks, 1500);
    expect(await titles()).toEqual([full]);
    now = new Date(now.getTime() + 2 * DAY);
    await report(organizationId, tasks, 1500);
    expect(await titles()).toEqual([full, full]);

    now = new Date(now.getTime() + 1000);
    await report(organizationId, tasks, 760);
    await report(organizationId, tasks, 810);
    expect(await titles()).toEqual([full, full]);
    await report(organizationId, tasks, 749);
    await report(organizationId, tasks, 810);
    expect(await titles()).toEqual([full, full, "Firma wykorzystała 81% miejsca na pliki"]);
  });

  it("Owner dostaje e-mail bez linku wypisania, a osoba zarządzająca może wyłączyć kategorię", async () => {
    const { organizationId } = anna;
    await report(organizationId, tasks, 850);
    const jobs = await withOrganization(db, organizationId, (tx) =>
      tx.mailOutbox.findMany({ include: { notification: { select: { recipientAccountId: true } } } }),
    );
    const mails = new Map<string, OutgoingMail>();
    for (const job of jobs) {
      const result = await deliverMailJob(
        db,
        {
          id: job.id,
          organizationId,
          kind: job.kind,
          invitationId: null,
          notificationId: job.notificationId,
          attempts: job.attempts,
        },
        {
          notificationsUnsubscribeSecret: SECRET,
          apiUrl: "https://api.monorise.test",
          notificationsMailer: async (mail) => void mails.set(job.notification!.recipientAccountId, mail),
        },
      );
      expect(result.status).toBe("SENT");
    }
    const ownerMail = mails.get(anna.accountId)!;
    expect(ownerMail).toMatchObject({ to: anna.email, subject: "[Monorise] Firma wykorzystała 85% miejsca na pliki" });
    expect(ownerMail.text).toContain("850 B z 1000 B");
    expect(ownerMail.text).toContain("jako Owner firmy Acme");
    expect(ownerMail.headers).toBeUndefined();
    expect(`${ownerMail.text}${ownerMail.html}`).not.toContain("unsubscribe");
    expect(mails.get(ewa.accountId)!.headers).toHaveProperty("List-Unsubscribe");

    // Ustawienia: Owner widzi kategorię bez wyłącznika, Ewa z wyłącznikiem, Jan wcale
    const billing = async (person: Person) =>
      (await as(person, "GET", "/me/notification-preferences"))
        .json()
        .data.find((item: { category: string }) => item.category === "billing");
    expect(await billing(anna)).toMatchObject({ optional: false, enabled: true, product: null });
    expect(await billing(ewa)).toMatchObject({ optional: true, enabled: true });
    expect(await billing(jan)).toBeUndefined();
    const off = { enabled: false };
    expect((await as(anna, "PUT", "/me/notification-preferences/billing", off)).statusCode).toBe(422);
    expect((await as(ewa, "PUT", "/me/notification-preferences/billing", off)).statusCode).toBe(200);
    expect(await billing(ewa)).toMatchObject({ enabled: false });

    // Stary link Ownera (np. sprzed przekazania firmy) nie wyłącza kategorii
    const token = createUnsubscribeToken({ organizationId, accountId: anna.accountId, category: "billing" }, SECRET);
    const link = await app.inject({ method: "POST", url: `/core/v1/notifications/unsubscribe/${token}` });
    expect(link.statusCode).toBe(404);

    now = new Date(now.getTime() + 1000);
    await report(organizationId, tasks, 1000);
    const last = (await warnings(organizationId)).slice(-2);
    expect(new Map(last.map((item) => [item.recipientAccountId, item.status]))).toEqual(
      new Map([
        [anna.accountId, "QUEUED"],
        [ewa.accountId, "SKIPPED"],
      ]),
    );
  });
});

describe("rozmiary i konfiguracja", () => {
  it("czyta i pokazuje rozmiary tak samo jak aplikacje", () => {
    expect(formatSize(8.2 * 1024 ** 3)).toBe("8,2 GB");
    expect(formatSize(DEFAULT_STORAGE_LIMIT_BYTES)).toBe("10 GB");
    expect(parseSize("50GB")).toBe(50 * 1024 ** 3);
    expect(parseSize("1,5 mb")).toBe(1_572_864);
    expect(["0GB", "-1GB", "dużo", "5 PB"].map(parseSize)).toEqual([null, null, null, null]);
  });

  it("błędny limit w konfiguracji zatrzymuje start, brak daje 10 GB", () => {
    expect(parseStorageLimitBytes(undefined)).toBe(DEFAULT_STORAGE_LIMIT_BYTES);
    expect(parseStorageLimitBytes(" 2048 ")).toBe(2048);
    for (const value of ["0", "-5", "10GB", "1.5"]) {
      expect(() => parseStorageLimitBytes(value)).toThrow("CORE_STORAGE_LIMIT_BYTES");
    }
  });
});
