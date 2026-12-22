import { CORE_PERMISSIONS } from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadPermissionSnapshot } from "../src/authorization.js";
import { grantEntitlement } from "../src/entitlements.js";
import { clearSentMails, sentMails } from "../src/mail.js";
import { deliverPendingMail } from "../src/mail-outbox.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/**
 * Zaproszenie z ustawieniami (ADR-0118): dział, wymiar pracy, aplikacje i role w jednej transakcji,
 * dostęp do aplikacji dla konta `INVITED` oraz `apps` w `GET /core/v1/me`.
 */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const AUTH_URL = "http://localhost:3100";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

interface Identity {
  organizationId: string;
  employeeId: string;
  accountId: string;
}

const suffix = uuidv7().replaceAll("-", "").slice(-6);
const timeKey = `inv${suffix}t`;
const tasksKey = `inv${suffix}k`;
const financeKey = `inv${suffix}f`;
const productIds = { time: uuidv7(), tasks: uuidv7(), finance: uuidv7() };
const productPermission = `${timeKey}.entries.read`;

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let organizationId: string;
let domain: string;
let owner: Identity;
let piotr: Identity;
let marta: Identity;
let tomasz: Identity;
let warehouseId: string;
let officeId: string;
let timeRoleId: string;
const extraAccountIds: string[] = [];

async function createMember(firstName: string, lastName: string): Promise<Identity> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-6)}@${domain}`;
  await db.authUser.create({ data: { id: accountId, name: `${firstName} ${lastName}`, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName, lastName } });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  extraAccountIds.push(accountId);
  return { organizationId, employeeId, accountId };
}

async function createRoleWith(name: string, permissionKeys: string[], productId: string | null = null) {
  const roleId = uuidv7();
  const permissions = await db.permission.findMany({ where: { key: { in: permissionKeys } }, select: { id: true } });
  expect(permissions).toHaveLength(permissionKeys.length);
  await withOrganization(db, organizationId, async (tx) => {
    await tx.role.create({ data: { id: roleId, organizationId, productId, name } });
    for (const permission of permissions) {
      await tx.rolePermission.create({ data: { roleId, permissionId: permission.id } });
    }
  });
  return roleId;
}

async function assign(accountId: string, roleId: string, scope: { unitId?: string } = {}) {
  await withOrganization(db, organizationId, (tx) =>
    tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId,
        accountId,
        roleId,
        scopeType: scope.unitId ? "UNIT" : "ORGANIZATION",
        scopeId: scope.unitId ?? null,
        grantedByAccountId: owner.accountId,
      },
    }),
  );
}

function token(identity: Identity) {
  return new SignJWT({
    org_id: identity.organizationId,
    employee_id: identity.employeeId,
    authz_rev: 0,
    amr: ["pwd"],
  })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(identity.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

async function invite(identity: Identity, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/core/v1/invitations",
    headers: { authorization: `Bearer ${await token(identity)}` },
    payload,
  });
}

async function get(identity: Identity, url: string) {
  return app.inject({ method: "GET", url, headers: { authorization: `Bearer ${await token(identity)}` } });
}

function newEmail(name: string) {
  return `${name}-${uuidv7().slice(-6)}@${domain}`;
}

/** Nic nie zostało po wycofanym zaproszeniu: ani konto, ani pracownik z tym adresem. */
async function expectNothingCreated(email: string) {
  const [account, employee, authUser] = await Promise.all([
    withOrganization(db, organizationId, (tx) => tx.account.findFirst({ where: { normalizedEmail: email } })),
    withOrganization(db, organizationId, (tx) => tx.employee.findFirst({ where: { workEmail: email } })),
    db.authUser.findFirst({ where: { email } }),
  ]);
  expect(account).toBeNull();
  expect(employee).toBeNull();
  expect(authUser).toBeNull();
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-inv-settings" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  await db.product.create({
    data: { id: productIds.time, key: timeKey, name: "TimoTime test", registrationClientId: `${timeKey}-web` },
  });
  await db.product.create({
    data: { id: productIds.tasks, key: tasksKey, name: "KivoTasks test", registrationClientId: `${tasksKey}-web` },
  });
  await db.product.create({
    data: { id: productIds.finance, key: financeKey, name: "Finanse test", registrationClientId: `${financeKey}-web` },
  });
  await db.permission.create({
    data: { id: uuidv7(), key: productPermission, productId: productIds.time, description: "Odczyt wpisów" },
  });

  organizationId = uuidv7();
  domain = `${organizationId.slice(-8)}-acme.test`;
  const ownerEmployeeId = uuidv7();
  const ownerAccountId = uuidv7();
  const ownerEmail = `anna@${domain}`;
  await db.authUser.create({
    data: { id: ownerAccountId, name: "Anna Nowak", email: ownerEmail, emailVerified: true },
  });
  warehouseId = uuidv7();
  officeId = uuidv7();
  await withOrganization(db, organizationId, async (tx) => {
    await tx.organization.create({
      data: { id: organizationId, name: "Acme", createdVia: "SELF_SIGNUP", status: "ACTIVE" },
    });
    await tx.organizationDomain.create({
      data: {
        id: uuidv7(),
        organizationId,
        domain,
        status: "VERIFIED",
        verificationMethod: "DNS_TXT",
        verifiedAt: new Date("2026-11-20T00:00:00.000Z"),
        isPrimary: true,
      },
    });
    await tx.employee.create({ data: { id: ownerEmployeeId, organizationId, firstName: "Anna", lastName: "Nowak" } });
    await tx.account.create({
      data: {
        id: ownerAccountId,
        organizationId,
        employeeId: ownerEmployeeId,
        email: ownerEmail,
        normalizedEmail: ownerEmail,
        status: "ACTIVE",
      },
    });
    await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId } });
    await tx.organizationUnit.create({
      data: { id: warehouseId, organizationId, name: "Magazyn", type: "DEPARTMENT" },
    });
    await tx.organizationUnit.create({ data: { id: officeId, organizationId, name: "Biuro", type: "DEPARTMENT" } });
  });
  owner = { organizationId, employeeId: ownerEmployeeId, accountId: ownerAccountId };
  // Firma ma TimoTime i KivoTasks; „Finanse test” bez aktywnego dostępu firmy
  for (const product of [timeKey, tasksKey]) {
    await grantEntitlement(db, { organization: organizationId, product });
  }

  piotr = await createMember("Piotr", "Zwykly");
  marta = await createMember("Marta", "Kadry");
  tomasz = await createMember("Tomasz", "Kierownik");

  // Marta: tylko core.employees.manage w całej firmie (zaprasza, ale bez działów, aplikacji i ról)
  await assign(marta.accountId, await createRoleWith("Kadry", [CORE_PERMISSIONS.keys["employees.manage"]]));
  // Tomasz: zaprasza w całej firmie, a strukturą, aplikacjami i rolami zarządza tylko w Magazynie
  await assign(tomasz.accountId, await createRoleWith("Zapraszający", [CORE_PERMISSIONS.keys["employees.manage"]]));
  await assign(
    tomasz.accountId,
    await createRoleWith("Kierownik Magazynu", [
      CORE_PERMISSIONS.keys["structure.manage"],
      CORE_PERMISSIONS.keys["app_access.manage"],
      CORE_PERMISSIONS.keys["roles.assign"],
    ]),
    { unitId: warehouseId },
  );
  timeRoleId = await createRoleWith("Pracownik", [productPermission], productIds.time);
});

beforeEach(() => {
  clearSentMails();
});

afterAll(async () => {
  await app?.close();
  if (organizationId) {
    const accounts = await withOrganization(db, organizationId, (tx) => tx.account.findMany({ select: { id: true } }));
    const ids = [...new Set([owner?.accountId, ...extraAccountIds, ...accounts.map((a) => a.id)].filter(Boolean))];
    await withOrganization(db, organizationId, async (tx) => {
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: organizationId } });
    });
    await db.authUser.deleteMany({ where: { id: { in: ids as string[] } } });
  }
  await ownerDb.role.deleteMany({ where: { productId: { in: Object.values(productIds) } } });
  await ownerDb.auditLog.deleteMany({ where: { productId: { in: Object.values(productIds) } } });
  await ownerDb.permission.deleteMany({ where: { productId: { in: Object.values(productIds) } } });
  await ownerDb.product.deleteMany({ where: { id: { in: Object.values(productIds) } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("Zaproszenie z ustawieniami (ADR-0118)", () => {
  it("Owner zaprasza jednym żądaniem: dział, wymiar pracy, aplikacje i rola; e-mail wymienia aplikacje", async () => {
    const email = newEmail("jan");
    const workSchedule = { "1": 360, "2": 360, "3": 360, "4": 360, "5": 360 };
    const res = await invite(owner, {
      email,
      firstName: "Jan",
      lastName: "Kowalski",
      unitIds: [warehouseId],
      workSchedule,
      apps: [timeKey, tasksKey],
      roleAssignments: [{ roleId: timeRoleId, scopeType: "UNIT", scopeId: warehouseId }],
    });
    expect(res.statusCode).toBe(201);
    const invitation = res.json().data;

    const saved = await withOrganization(db, organizationId, async (tx) => ({
      employee: await tx.employee.findUniqueOrThrow({ where: { id: invitation.employeeId } }),
      memberships: await tx.unitMembership.findMany({ where: { employeeId: invitation.employeeId } }),
      accesses: await tx.appAccess.findMany({
        where: { accountId: invitation.accountId },
        include: { product: { select: { key: true } } },
      }),
      assignments: await tx.roleAssignment.findMany({ where: { accountId: invitation.accountId } }),
      account: await tx.account.findUniqueOrThrow({ where: { id: invitation.accountId } }),
      audit: await tx.auditLog.findMany({ where: { actorAccountId: owner.accountId }, select: { action: true } }),
    }));
    expect(saved.account.status).toBe("INVITED");
    expect(saved.employee.workSchedule).toEqual(workSchedule);
    expect(saved.memberships).toMatchObject([{ unitId: warehouseId, role: "MEMBER" }]);
    expect(saved.accesses.map((a) => [a.product.key, a.status]).sort()).toEqual(
      [
        [tasksKey, "ACTIVE"],
        [timeKey, "ACTIVE"],
      ].sort(),
    );
    expect(saved.assignments).toMatchObject([{ roleId: timeRoleId, scopeType: "UNIT", scopeId: warehouseId }]);
    const actions = saved.audit.map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining(["invitation.created", "unit.member.set", "app_access.granted", "role.assigned"]),
    );

    // Przed aktywacją produkt nadal widzi pustą migawkę (ADR-0118: dostęp działa po aktywacji)
    const snapshot = await withOrganization(db, organizationId, (tx) =>
      loadPermissionSnapshot(tx, {
        accountId: invitation.accountId,
        organizationId,
        authzRevision: saved.account.authzRevision,
        isOwner: false,
        product: { id: productIds.time, key: timeKey },
        accountStatus: "INVITED",
      }),
    );
    expect(snapshot.products).toEqual([]);
    expect(snapshot.grants).toEqual([]);

    await withOrganization(
      ownerDb,
      organizationId,
      (tx) => tx.$executeRaw`
        UPDATE "public"."mail_outbox" SET "nextAttemptAt" = now() - interval '1 second'
        WHERE "status" = 'PENDING' AND "nextAttemptAt" > now()`,
    );
    await deliverPendingMail(db, { organizationId, authUrl: AUTH_URL });
    const mail = sentMails().find((m) => m.to === email);
    expect(mail?.text).toContain("Anna Nowak zaprasza Cię do firmy Acme w Monorise.");
    expect(mail?.text).toContain("Będziesz korzystać z: KivoTasks test i TimoTime test.");
  });

  it("bez uprawnień do sekcji zwraca 403 z nazwą sekcji i niczego nie zapisuje", async () => {
    const appsEmail = newEmail("ewa");
    const noApps = await invite(marta, { email: appsEmail, firstName: "Ewa", lastName: "Nowa", apps: [timeKey] });
    expect(noApps.statusCode).toBe(403);
    expect(noApps.json().error).toMatchObject({ code: "PERMISSION_DENIED", details: [{ field: "apps" }] });
    await expectNothingCreated(appsEmail);

    const unitEmail = newEmail("ola");
    const noUnit = await invite(marta, {
      email: unitEmail,
      firstName: "Ola",
      lastName: "Nowa",
      unitIds: [warehouseId],
    });
    expect(noUnit.statusCode).toBe(403);
    expect(noUnit.json().error).toMatchObject({ code: "PERMISSION_DENIED", details: [{ field: "unitIds" }] });
    await expectNothingCreated(unitEmail);

    // Tomasz zarządza tylko Magazynem: Biuro to 403 w sekcji działu
    const officeEmail = newEmail("adam");
    const office = await invite(tomasz, {
      email: officeEmail,
      firstName: "Adam",
      lastName: "Nowy",
      unitIds: [officeId],
    });
    expect(office.statusCode).toBe(403);
    expect(office.json().error.details).toMatchObject([{ field: "unitIds" }]);
    await expectNothingCreated(officeEmail);

    // Reguła delegowania: Tomasz nie ma uprawnienia z roli produktu, więc nie może jej nadać
    const roleEmail = newEmail("iza");
    const role = await invite(tomasz, {
      email: roleEmail,
      firstName: "Iza",
      lastName: "Nowa",
      unitIds: [warehouseId],
      roleAssignments: [{ roleId: timeRoleId, scopeType: "UNIT", scopeId: warehouseId }],
    });
    expect(role.statusCode).toBe(403);
    expect(role.json().error.details).toMatchObject([{ field: "roleAssignments" }]);
    await expectNothingCreated(roleEmail);
  });

  it("kierownik działu zaprasza do swojego działu i włącza aplikację w jego zakresie", async () => {
    const res = await invite(tomasz, {
      email: newEmail("kuba"),
      firstName: "Kuba",
      lastName: "Nowy",
      unitIds: [warehouseId],
      apps: [timeKey],
    });
    expect(res.statusCode).toBe(201);
    const { accountId } = res.json().data;
    const accesses = await withOrganization(db, organizationId, (tx) =>
      tx.appAccess.findMany({ where: { accountId }, select: { grantedByAccountId: true } }),
    );
    expect(accesses).toEqual([{ grantedByAccountId: tomasz.accountId }]);
  });

  it("produkt bez dostępu firmy i nieznany dział wycofują całe zaproszenie ze wskazaniem sekcji", async () => {
    const financeEmail = newEmail("lena");
    const finance = await invite(owner, {
      email: financeEmail,
      firstName: "Lena",
      lastName: "Nowa",
      apps: [timeKey, financeKey],
    });
    expect(finance.statusCode).toBe(409);
    expect(finance.json().error).toMatchObject({ code: "CONFLICT", details: [{ field: "apps" }] });
    await expectNothingCreated(financeEmail);

    const unknownEmail = newEmail("max");
    const unknown = await invite(owner, {
      email: unknownEmail,
      firstName: "Max",
      lastName: "Nowy",
      unitIds: [uuidv7()],
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.details).toMatchObject([{ field: "unitIds" }]);
    await expectNothingCreated(unknownEmail);
  });

  it("włącza aplikację kontu INVITED, ale nie wyłączonemu", async () => {
    const res = await invite(owner, { email: newEmail("zofia"), firstName: "Zofia", lastName: "Nowa" });
    expect(res.statusCode).toBe(201);
    const { accountId } = res.json().data;
    const grant = await app.inject({
      method: "POST",
      url: "/core/v1/app-access",
      headers: { authorization: `Bearer ${await token(owner)}` },
      payload: { accountId, product: tasksKey },
    });
    expect(grant.statusCode).toBe(201);

    await withOrganization(db, organizationId, (tx) =>
      tx.account.update({ where: { id: accountId }, data: { status: "DEACTIVATED" } }),
    );
    const refused = await app.inject({
      method: "POST",
      url: "/core/v1/app-access",
      headers: { authorization: `Bearer ${await token(owner)}` },
      payload: { accountId, product: timeKey },
    });
    expect(refused.statusCode).toBe(409);
  });

  it("GET /me zwraca aplikacje do przełącznika i dostęp do Portalu", async () => {
    const ownerMe = await get(owner, "/core/v1/me");
    expect(ownerMe.statusCode).toBe(200);
    expect(ownerMe.json().data.apps).toEqual({ products: [tasksKey, timeKey].sort(), portal: true });

    // Zwykły pracownik bez aplikacji i bez uprawnień core.*
    expect((await get(piotr, "/core/v1/me")).json().data.apps).toEqual({ products: [], portal: false });

    await withOrganization(db, organizationId, (tx) =>
      tx.appAccess.create({
        data: {
          id: uuidv7(),
          organizationId,
          accountId: piotr.accountId,
          productId: productIds.time,
          status: "ACTIVE",
          grantedByAccountId: owner.accountId,
        },
      }),
    );
    expect((await get(piotr, "/core/v1/me")).json().data.apps).toEqual({ products: [timeKey], portal: false });

    // Kadry mają uprawnienie core.*, więc widzą „Panel firmy”
    expect((await get(marta, "/core/v1/me")).json().data.apps).toEqual({ products: [], portal: true });
  });
});
