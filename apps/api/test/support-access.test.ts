import {
  AUDIT_WRITE_SCOPE,
  CORE_PERMISSIONS,
  PERMISSIONS_READ_SCOPE,
  type AuditLogEntry,
  type SupportAccessEntry,
  type SupportAccessGrant,
} from "@core/contracts";
import { ADMIN_API_PREFIX, ADMIN_CLIENT_ID } from "@core/contracts/admin";
import {
  createDb,
  listExpiredSupportAccess,
  redeemSupportTicket,
  SUPPORT_ENTRY_MAX_MS,
  supportEntryClaims,
  uuidv7,
  withOrganization,
} from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { expireSupportAccessGrant, expireSupportAccessGrants } from "../src/support-access.js";
import { createMachineTokenVerifier, createOperatorTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Zgody na dostęp serwisowy zespołu Monorise (ADR-0119, MonoriseCore#220). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const OPERATOR_ISSUER = "http://operators.localhost:3110";
const OPERATOR_AUDIENCE = `${AUDIENCE}${ADMIN_API_PREFIX}`;
const HOUR = 60 * 60 * 1000;
const REASON = "Zgłoszenie 123: zniknęły godziny Jana";
const OPERATOR = { id: uuidv7(), name: "Ola Operator" };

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

/** Żądanie serwera produktu (token `client_credentials`). */
async function machine(
  { clientId, scope }: { clientId: string; scope: string },
  method: "GET" | "POST",
  path: string,
  payload?: Record<string, unknown>,
) {
  const token = await new SignJWT({ client_id: clientId, azp: clientId, scope })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(clientId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

/** Wejście operatora z MonoriseAdmin (`/core/admin/v1`). */
async function enter(person: Person, grantId: string, payload: Record<string, unknown> = { product: time.key }) {
  const token = await new SignJWT({ azp: ADMIN_CLIENT_ID, operator_name: OPERATOR.name })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(OPERATOR_ISSUER)
    .setAudience(OPERATOR_AUDIENCE)
    .setSubject(OPERATOR.id)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
  return app.inject({
    method: "POST",
    url: `${ADMIN_API_PREFIX}/organizations/${person.organizationId}/support-access/${grantId}/entries`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

/** Operator w aplikacji: użyty bilet. Zwraca `sub` jego tokenów. */
async function enterApp(person: Person, grantId: string): Promise<string> {
  const { ticket } = (await enter(person, grantId)).json().data as SupportAccessEntry;
  return (await redeemSupportTicket(db, ticket))!.userId;
}

const entryMails = (person: Person) =>
  withOrganization(db, person.organizationId, (tx) =>
    tx.notification.findMany({ where: { title: { startsWith: "Zespół Monorise wszedł" } } }),
  );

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
    verifyOperatorToken: createOperatorTokenVerifier({
      ...tokenOptions,
      issuer: OPERATOR_ISSUER,
      audience: OPERATOR_AUDIENCE,
    }),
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
  const productIds = [time.id, tasks.id, files.id];
  await ownerDb.permission.deleteMany({ where: { productId: { in: productIds } } });
  await ownerDb.product.deleteMany({ where: { id: { in: productIds } } });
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

describe("wejście operatora (ADR-0119)", () => {
  it("wydaje bilet, zapisuje każde wejście w dzienniku i wysyła Ownerowi jeden e-mail na zgodę", async () => {
    const created = await grant(anna, { products: [time.key, tasks.key], durationHours: 24 });
    const responses = await Promise.all([enter(anna, created.id), enter(anna, created.id, { product: tasks.key })]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([201, 201]);
    const [first, second] = responses.map((response) => response.json().data as SupportAccessEntry);
    // Zgoda trwa dobę, a jedno wejście najwyżej 12 godzin
    const { createdAt } = await withOrganization(db, anna.organizationId, (tx) =>
      tx.supportAccessEntry.findUniqueOrThrow({ where: { id: first!.id }, select: { createdAt: true } }),
    );
    expect(first!.accessExpiresAt).toBe(new Date(createdAt.getTime() + SUPPORT_ENTRY_MAX_MS).toISOString());
    expect(first!.ticket).not.toBe(second!.ticket);
    expect(responses[0]!.headers["cache-control"]).toBe("no-store");

    const audit = await auditOf(anna, created.id);
    expect(audit).toHaveLength(3);
    expect(audit.find(({ metadata }) => metadata?.entryId === first!.id)).toMatchObject({
      actorType: "OPERATOR",
      actorDisplayName: "Ola Operator",
      action: "support_access.entered",
      actionLabel: "Operator Monorise wszedł do aplikacji w trybie wsparcia",
      metadata: { product: time.key },
    });

    const mails = await entryMails(anna);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ category: "security", recipientAccountId: anna.accountId });
    expect(mails[0]!.body).toContain("Ola Operator");
    // Biletu nie ma nigdzie poza odpowiedzią
    const stored = await withOrganization(db, anna.organizationId, async (tx) =>
      JSON.stringify([await tx.supportAccessEntry.findMany(), await tx.auditLog.findMany(), mails]),
    );
    expect(stored).not.toContain(first!.ticket);
  });

  it("odmawia przy cudzej lub zakończonej zgodzie i aplikacji spoza zgody", async () => {
    const created = await grant(anna);
    const before = (await auditOf(anna, created.id)).length;
    expect((await enter(olga, created.id)).statusCode).toBe(404);
    for (const payload of [
      { product: tasks.key },
      {},
      // Operator jest zawsze z tokenu, a firma ze ścieżki
      { product: time.key, operator: { id: uuidv7(), name: "Ktoś Inny" } },
      { product: time.key, organizationId: olga.organizationId },
    ]) {
      expect((await enter(anna, created.id, payload)).statusCode).toBe(422);
    }
    expect(await auditOf(anna, created.id)).toHaveLength(before);

    await call(anna, "DELETE", `/support-access/${created.id}`);
    expect((await enter(anna, created.id)).statusCode).toBe(409);
    const late = await grant(anna);
    await moveToPast(anna, late.id);
    expect((await enter(anna, late.id)).statusCode).toBe(409);
  });

  it("wstrzymana firma i aplikacja po końcu dostępu nie wpuszczają, także z wydanym już biletem", async () => {
    const owner = await createCompany("Initech Wsparcie", "Iga");
    try {
      await entitle(owner.organizationId, time.id);
      const created = await grant(owner);
      const { ticket } = (await enter(owner, created.id)).json().data as SupportAccessEntry;
      const setStatus = (status: "ACTIVE" | "SUSPENDED") =>
        withOrganization(db, owner.organizationId, (tx) =>
          tx.organization.update({ where: { id: owner.organizationId }, data: { status } }),
        );
      await setStatus("SUSPENDED");
      expect((await enter(owner, created.id)).statusCode).toBe(409);
      expect(await redeemSupportTicket(db, ticket)).toBeNull();
      await setStatus("ACTIVE");

      const next = (await enter(owner, created.id)).json().data as SupportAccessEntry;
      expect(await redeemSupportTicket(db, next.ticket)).toEqual({ userId: next.id, clientId: `${time.key}-web` });
      expect(await supportEntryClaims(db, next.id)).toMatchObject({
        organizationId: owner.organizationId,
        grantId: created.id,
        operatorId: OPERATOR.id,
        productId: time.id,
      });
      await withOrganization(db, owner.organizationId, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
        await tx.entitlement.updateMany({
          where: { productId: time.id },
          data: { endsAt: new Date(Date.now() - HOUR) },
        });
      });
      expect(await supportEntryClaims(db, next.id)).toBeNull();
      expect((await enter(owner, created.id)).statusCode).toBe(422);
    } finally {
      await withOrganization(ownerDb, owner.organizationId, (tx) =>
        tx.organization.delete({ where: { id: owner.organizationId } }),
      );
      await db.authUser.deleteMany({ where: { id: owner.accountId } });
    }
  });

  it("odwołanie i koniec zgody usuwają osoby wsparcia, a wejścia zostają w historii", async () => {
    const revoked = await grant(anna);
    const expired = await grant(anna);
    const userIds = [await enterApp(anna, revoked.id), await enterApp(anna, expired.id)];
    const users = () => db.authUser.count({ where: { id: { in: userIds } } });
    expect(await users()).toBe(2);

    await call(anna, "DELETE", `/support-access/${revoked.id}`);
    expect(await users()).toBe(1);
    await moveToPast(anna, expired.id);
    await expireSupportAccessGrant(db, { organizationId: anna.organizationId, grantId: expired.id });
    expect(await users()).toBe(0);
    const entries = await withOrganization(db, anna.organizationId, (tx) =>
      tx.supportAccessEntry.count({ where: { id: { in: userIds } } }),
    );
    expect(entries).toBe(2);
    // Konto Ownera nie jest osobą wsparcia, więc zostaje
    expect(await db.authUser.count({ where: { id: anna.accountId } })).toBe(1);
  });
});

describe("uprawnienia i dziennik w trybie wsparcia (ADR-0119)", () => {
  const snapshotOf = (person: Person, accountId: string, product = time) =>
    machine(
      { clientId: `${product.key}-web`, scope: PERMISSIONS_READ_SCOPE },
      "GET",
      `/products/${product.key}/permission-snapshot?organizationId=${person.organizationId}&accountId=${accountId}`,
    );
  const writeEntry = (person: Person, actorAccountId: string, product = time) =>
    machine(
      { clientId: `${product.key}-web`, scope: AUDIT_WRITE_SCOPE },
      "POST",
      `/organizations/${person.organizationId}/audit-log`,
      {
        action: `${product.key}.support.viewed`,
        resourceType: "timesheet",
        resourceId: "2026-11",
        actorAccountId,
        metadata: { screen: "timesheet" },
      },
    );

  beforeAll(async () => {
    const permission = (
      product: typeof time,
      name: string,
      flags: { supportAccess?: boolean; deprecatedAt?: Date },
    ) => ({
      id: uuidv7(),
      key: `${product.key}.${name}`,
      productId: product.id,
      description: name,
      ...flags,
    });
    await db.permission.createMany({
      data: [
        permission(time, "entries.read", { supportAccess: true }),
        permission(time, "entries.old", { supportAccess: true, deprecatedAt: new Date() }),
        permission(time, "entries.approve", {}),
        permission(tasks, "issues.read", { supportAccess: true }),
      ],
    });
  });

  it("migawka ma tylko odczyty oznaczone dla wsparcia, w całej firmie i do końca zgody", async () => {
    const created = await grant(anna, { products: [time.key, tasks.key], durationHours: 3 });
    const entryId = await enterApp(anna, created.id);

    const response = await snapshotOf(anna, entryId);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({
      accountId: entryId,
      organizationId: anna.organizationId,
      authzRevision: 0,
      isOwner: false,
      products: [time.key],
      grants: [
        { permission: `${time.key}.entries.read`, scope: { type: "ORGANIZATION" }, validUntil: created.expiresAt },
      ],
      units: [],
    });
    // Zgoda obejmuje też KivoTasks, ale to wejście było do TimoTime
    expect((await snapshotOf(anna, entryId, tasks)).json().data).toMatchObject({ products: [], grants: [] });
    expect((await snapshotOf(olga, entryId)).statusCode).toBe(404);
    // Bilet bez użycia nie daje uprawnień
    const unused = (await enter(anna, created.id)).json().data as SupportAccessEntry;
    expect((await snapshotOf(anna, unused.id)).json().data).toMatchObject({ products: [], grants: [] });

    await call(anna, "DELETE", `/support-access/${created.id}`);
    expect((await snapshotOf(anna, entryId)).json().data).toMatchObject({ products: [], grants: [] });
  });

  it("wpis aplikacji o osobie wsparcia jest wpisem operatora przy właściwej zgodzie", async () => {
    const created = await grant(anna, { products: [time.key, tasks.key], durationHours: 24 });
    const entryId = await enterApp(anna, created.id);
    expect((await writeEntry(anna, entryId)).statusCode).toBe(201);
    expect((await auditOf(anna, created.id))[0]).toMatchObject({
      actorType: "OPERATOR",
      actorAccountId: null,
      actorDisplayName: "Ola Operator",
      product: time.key,
      action: `${time.key}.support.viewed`,
      resourceId: "2026-11",
    });

    // Inna aplikacja, inna firma i nieużyty bilet: taka osoba dla nich nie istnieje
    const unused = (await enter(anna, created.id)).json().data as SupportAccessEntry;
    expect((await writeEntry(anna, entryId, tasks)).statusCode).toBe(422);
    expect((await writeEntry(olga, entryId)).statusCode).toBe(422);
    expect((await writeEntry(anna, unused.id)).statusCode).toBe(422);

    // Wpis o odczycie sprzed odwołania dochodzi chwilę później i nie ginie
    await call(anna, "DELETE", `/support-access/${created.id}`);
    expect((await writeEntry(anna, entryId)).statusCode).toBe(201);
    // Zwykła osoba nadal jest zwykłą osobą, bez numeru zgody
    const before = (await auditOf(anna, created.id)).length;
    expect((await writeEntry(anna, anna.accountId)).statusCode).toBe(201);
    expect(await auditOf(anna, created.id)).toHaveLength(before);
  });
});
