import { CORE_PERMISSIONS, type AuditLogEntry, type SupportAccessGrant } from "@core/contracts";
import { createDb, listExpiredSupportAccess, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { expireSupportAccessGrant, expireSupportAccessGrants } from "../src/support-access.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Zgody na dostęp serwisowy zespołu Monorise (ADR-0119, MonoriseCore#220). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const HOUR = 60 * 60 * 1000;
const REASON = "Zgłoszenie 123: zniknęły godziny Jana";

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
}

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const time = { id: uuidv7(), key: `supt${suffix}`, name: "TimoTime" };
const tasks = { id: uuidv7(), key: `supk${suffix}`, name: "KivoTasks" };
const files = { id: uuidv7(), key: `suph${suffix}`, name: "HiraHR" };

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let anna: Person;
let marek: Person;
let olga: Person;
let counter = 0;

async function addPerson(organizationId: string, firstName: string): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName}.${suffix}.${++counter}@support.test`.toLowerCase();
  await db.authUser.create({ data: { id: accountId, name: `${firstName} Testowy`, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({
      data: { id: employeeId, organizationId, firstName, lastName: "Testowy", workEmail: email, status: "ACTIVE" },
    });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  return { organizationId, accountId, employeeId };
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

async function entitle(organizationId: string, productId: string, endsAt: Date | null = null) {
  await withOrganization(db, organizationId, async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    await tx.entitlement.create({
      data: {
        id: uuidv7(),
        organizationId,
        productId,
        sourceType: "MANUAL",
        status: "ACTIVE",
        startsAt: new Date(Date.now() - 48 * HOUR),
        endsAt,
      },
    });
  });
}

async function call(
  person: Person,
  method: "GET" | "POST" | "DELETE",
  path: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const token = await new SignJWT({
    org_id: person.organizationId,
    employee_id: person.employeeId,
    authz_rev: 0,
    amr: ["pwd"],
  })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(person.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}`, ...headers },
    ...(payload ? { payload } : {}),
  });
}

async function grant(person: Person, payload: Record<string, unknown> = { products: [time.key] }) {
  const response = await call(person, "POST", "/support-access", payload);
  expect(response.statusCode).toBe(201);
  return response.json().data as SupportAccessGrant;
}

const auditOf = async (person: Person, grantId: string) => {
  const response = await call(person, "GET", `/audit-log?supportAccessGrantId=${grantId}`);
  expect(response.statusCode).toBe(200);
  return response.json().data as AuditLogEntry[];
};

/** Przesuwa zgodę w przeszłość, żeby minął jej termin. Robi to właściciel tabel, bo aplikacja nie może. */
const moveToPast = (person: Person, grantId: string) =>
  withOrganization(
    ownerDb,
    person.organizationId,
    (tx) =>
      tx.$executeRaw`
      UPDATE "public"."support_access_grants"
      SET "startsAt" = now() - interval '3 hours', "expiresAt" = now() - interval '1 second'
      WHERE "id" = ${grantId}::uuid`,
  );

beforeAll(async () => {
  await registerCorePermissions(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-support-access" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });
  for (const { id, key, name } of [time, tasks, files]) {
    await db.product.create({ data: { id, key, name, registrationClientId: `${key}-web` } });
  }
  anna = await createCompany("Acme Wsparcie", "Anna");
  marek = await addPerson(anna.organizationId, "Marek");
  olga = await createCompany("Globex Wsparcie", "Olga");
  await entitle(anna.organizationId, time.id);
  await entitle(anna.organizationId, tasks.id);
  await entitle(anna.organizationId, files.id, new Date(Date.now() - HOUR));
  await entitle(olga.organizationId, time.id);

  // Marek zarządza firmą i czyta dziennik, ale nie jest Ownerem
  await withOrganization(db, anna.organizationId, async (tx) => {
    const permissions = await tx.permission.findMany({
      where: { key: { in: [CORE_PERMISSIONS.keys["organization.manage"], CORE_PERMISSIONS.keys["audit.read"]] } },
      select: { id: true },
    });
    expect(permissions).toHaveLength(2);
    const roleId = uuidv7();
    await tx.role.create({ data: { id: roleId, organizationId: anna.organizationId, name: "Zarząd" } });
    await tx.rolePermission.createMany({ data: permissions.map(({ id }) => ({ roleId, permissionId: id })) });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: anna.organizationId,
        accountId: marek.accountId,
        roleId,
        scopeType: "ORGANIZATION",
        grantedByAccountId: anna.accountId,
      },
    });
  });
});

afterAll(async () => {
  await app?.close();
  const accountIds: string[] = [];
  for (const owner of [anna, olga]) {
    if (!owner) continue;
    await withOrganization(ownerDb, owner.organizationId, async (tx) => {
      accountIds.push(...(await tx.account.findMany({ select: { id: true } })).map(({ id }) => id));
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: owner.organizationId } });
    });
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await ownerDb.product.deleteMany({ where: { id: { in: [time.id, tasks.id, files.id] } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("zgody na dostęp serwisowy (ADR-0119)", () => {
  it("Owner udziela dostępu, a dziennik i e-mail nie zawierają powodu", async () => {
    const created = await grant(anna, { products: [time.key, tasks.key], durationHours: 24, reason: `  ${REASON} ` });
    expect(created).toMatchObject({
      kind: "CONSENT",
      status: "ACTIVE",
      reason: REASON,
      products: [
        { key: tasks.key, name: "KivoTasks" },
        { key: time.key, name: "TimoTime" },
      ],
      grantedBy: { accountId: anna.accountId, name: "Anna Testowy" },
      revokedAt: null,
      revokedBy: null,
    });
    expect(Date.parse(created.expiresAt) - Date.parse(created.startsAt)).toBe(24 * HOUR);

    const audit = await auditOf(anna, created.id);
    expect(audit).toMatchObject([
      {
        action: "support_access.granted",
        resourceType: "support_access_grant",
        resourceId: created.id,
        supportAccessGrantId: created.id,
        metadata: { products: [tasks.key, time.key], expiresAt: created.expiresAt },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("Zgłoszenie 123");

    const [notification, ...rest] = await withOrganization(db, anna.organizationId, (tx) =>
      tx.notification.findMany({ include: { mailOutbox: true } }),
    );
    expect(rest).toEqual([]);
    expect(notification).toMatchObject({
      category: "security",
      recipientAccountId: anna.accountId,
      title: "Zespół Monorise ma dostęp serwisowy do KivoTasks i TimoTime",
    });
    expect(notification!.body).not.toContain("Zgłoszenie 123");
    expect(notification!.mailOutbox).toHaveLength(1);
  });

  it("bez podanego czasu daje 48 godzin, a powtórzone żądanie nie tworzy drugiej zgody", async () => {
    const headers = { "idempotency-key": `support-${suffix}` };
    const first = await call(anna, "POST", "/support-access", { products: [time.key] }, headers);
    const second = await call(anna, "POST", "/support-access", { products: [time.key] }, headers);
    expect(second.headers["idempotency-replayed"]).toBe("true");
    const created = first.json().data as SupportAccessGrant;
    expect(second.json().data.id).toBe(created.id);
    expect(created.reason).toBeNull();
    expect(Date.parse(created.expiresAt) - Date.parse(created.startsAt)).toBe(48 * HOUR);
  });

  it.each([
    ["czas poniżej godziny", { products: [time.key], durationHours: 0 }],
    ["czas ponad 7 dni", { products: [time.key], durationHours: 169 }],
    ["niepełne godziny", { products: [time.key], durationHours: 1.5 }],
    ["brak aplikacji", { products: [] }],
    ["powtórzona aplikacja", { products: [time.key, time.key] }],
    ["aplikacja, której umowa się skończyła", { products: [time.key, files.key] }],
    ["nieznana aplikacja", { products: ["nieznana"] }],
    ["za długi powód", { products: [time.key], reason: "a".repeat(501) }],
    ["dodatkowe pole", { products: [time.key], kind: "EMERGENCY" }],
  ])("odrzuca: %s", async (_name, payload) => {
    const response = await call(anna, "POST", "/support-access", payload);
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("VALIDATION_FAILED");
  });

  it("tylko Owner widzi i zmienia zgody, a inna firma ich nie zna", async () => {
    const created = await grant(anna);
    for (const response of [
      await call(marek, "GET", "/support-access"),
      await call(marek, "POST", "/support-access", { products: [time.key] }),
      await call(marek, "DELETE", `/support-access/${created.id}`),
    ]) {
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe("PERMISSION_DENIED");
    }
    // Osoba z prawem do dziennika widzi, że dostęp udzielono
    expect(await auditOf(marek, created.id)).toHaveLength(1);

    expect((await call(olga, "GET", "/support-access")).json().data).toEqual([]);
    expect((await call(olga, "DELETE", `/support-access/${created.id}`)).statusCode).toBe(404);
    expect(await auditOf(olga, created.id)).toEqual([]);
  });

  it("odwołuje zgodę jeden raz i zostawia ją na liście", async () => {
    const created = await grant(anna);
    expect((await call(anna, "DELETE", `/support-access/${created.id}`)).statusCode).toBe(204);
    const again = await call(anna, "DELETE", `/support-access/${created.id}`);
    expect(again.statusCode).toBe(409);

    const first = await call(anna, "GET", "/support-access?limit=1");
    expect(first.json().data).toMatchObject([
      { id: created.id, status: "REVOKED", revokedBy: { accountId: anna.accountId, name: "Anna Testowy" } },
    ]);
    const next = await call(anna, "GET", `/support-access?limit=1&cursor=${first.json().meta.nextCursor}`);
    expect(next.json().data).toHaveLength(1);
    expect(next.json().data[0].id).not.toBe(created.id);
    expect((await auditOf(anna, created.id)).map(({ action }) => action)).toEqual([
      "support_access.revoked",
      "support_access.granted",
    ]);
  });

  it("zgoda po terminie nie działa od razu, a pętla zapisuje wygaśnięcie jeden raz", async () => {
    const created = await grant(anna);
    const active = await grant(anna);
    expect(await expireSupportAccessGrant(db, { organizationId: anna.organizationId, grantId: created.id })).toBe(
      false,
    );
    await moveToPast(anna, created.id);

    const listed = (await call(anna, "GET", "/support-access")).json().data as SupportAccessGrant[];
    expect(listed.find(({ id }) => id === created.id)?.status).toBe("EXPIRED");
    expect((await call(anna, "DELETE", `/support-access/${created.id}`)).statusCode).toBe(409);
    expect(await listExpiredSupportAccess(db, 1000)).toContainEqual({
      organizationId: anna.organizationId,
      grantId: created.id,
    });

    await Promise.all([expireSupportAccessGrants({ db }), expireSupportAccessGrants({ db })]);
    expect((await auditOf(anna, created.id)).map(({ action, actorType }) => [action, actorType])).toEqual([
      ["support_access.expired", "SYSTEM"],
      ["support_access.granted", "ACCOUNT"],
    ]);
    const after = (await call(anna, "GET", "/support-access")).json().data as SupportAccessGrant[];
    expect(after.find(({ id }) => id === active.id)?.status).toBe("ACTIVE");
  });
});
