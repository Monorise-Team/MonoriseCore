import {
  AUDIT_WRITE_SCOPE,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  RESOURCE_ROLES_WRITE_SCOPE,
  type AuditLogEntry,
  type ProductResourceRole,
} from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { registerCorePermissions, registerPermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates, registerRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Przypisania gotowych ról produktu w zakresie RESOURCE przez serwer produktu (ADR-0109, MonoriseCore#132). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);

interface Company {
  id: string;
  accountId: string;
  employeeId: string;
  domain: string;
  extraAccountIds: string[];
}

interface Member {
  accountId: string;
  employeeId: string;
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acme: Company;
let globex: Company;
let anna: Member;
let marek: Member;

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const kivoKey = `kv${suffix}`;
const kivoClient = `${kivoKey}-web`;
const otherKey = `ot${suffix}`;
const otherClient = `${otherKey}-web`;

let kivoProductId: string;

async function createCompany(name: string): Promise<Company> {
  const id = uuidv7();
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const domain = `${id.slice(-8)}-${name.toLowerCase()}.test`;
  const email = `jan@${domain}`;
  await db.authUser.create({ data: { id: accountId, name: `Jan ${name}`, email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
    await tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } });
    await tx.employee.create({ data: { id: employeeId, organizationId: id, firstName: "Jan", lastName: name } });
    await tx.account.create({
      data: { id: accountId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: accountId } });
    await tx.organizationDomain.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        domain,
        status: "VERIFIED",
        verificationMethod: "DNS_TXT",
        verifiedAt: new Date("2026-11-20T00:00:00.000Z"),
        isPrimary: true,
      },
    });
  });
  return { id, accountId, employeeId, domain, extraAccountIds: [] };
}

async function createMember(company: Company, firstName: string, lastName: string): Promise<Member> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName.toLowerCase()}.${accountId.slice(-6)}@${company.domain}`;
  await db.authUser.create({ data: { id: accountId, name: `${firstName} ${lastName}`, email, emailVerified: true } });
  await withOrganization(db, company.id, async (tx) => {
    await tx.employee.create({
      data: { id: employeeId, organizationId: company.id, firstName, lastName },
    });
    await tx.account.create({
      data: {
        id: accountId,
        organizationId: company.id,
        employeeId,
        email,
        normalizedEmail: email,
        status: "ACTIVE",
      },
    });
  });
  company.extraAccountIds.push(accountId);
  return { accountId, employeeId };
}

function machineToken(client: string, scope: string) {
  return new SignJWT({ client_id: client, azp: client, scope })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(client)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

function memberToken(company: Company, member: Member) {
  return new SignJWT({ org_id: company.id, employee_id: member.employeeId, authz_rev: 0, amr: ["pwd"] })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(member.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

function ownerToken(company: Company) {
  return new SignJWT({ org_id: company.id, employee_id: company.employeeId, authz_rev: 0, amr: ["pwd"] })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(company.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

async function assignResourceRole(
  company: Company,
  body: unknown,
  options: { productKey?: string; bearer?: string; key?: string } = {},
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.bearer ?? (await machineToken(kivoClient, RESOURCE_ROLES_WRITE_SCOPE))}`,
  };
  if (options.key) headers[IDEMPOTENCY_KEY_HEADER] = options.key;
  return app.inject({
    method: "POST",
    url: `/core/v1/organizations/${company.id}/products/${options.productKey ?? kivoKey}/resource-roles`,
    headers,
    payload: body as Record<string, unknown>,
  });
}

async function listResourceRoles(
  company: Company,
  resourceId: string,
  options: { productKey?: string; bearer?: string } = {},
) {
  return app.inject({
    method: "GET",
    url: `/core/v1/organizations/${company.id}/products/${options.productKey ?? kivoKey}/resource-roles?resourceId=${encodeURIComponent(resourceId)}`,
    headers: {
      authorization: `Bearer ${options.bearer ?? (await machineToken(kivoClient, RESOURCE_ROLES_WRITE_SCOPE))}`,
    },
  });
}

async function revokeResourceRole(
  company: Company,
  assignmentId: string,
  actorAccountId: string,
  options: { productKey?: string; bearer?: string } = {},
) {
  return app.inject({
    method: "DELETE",
    url: `/core/v1/organizations/${company.id}/products/${options.productKey ?? kivoKey}/resource-roles/${assignmentId}?actorAccountId=${actorAccountId}`,
    headers: {
      authorization: `Bearer ${options.bearer ?? (await machineToken(kivoClient, RESOURCE_ROLES_WRITE_SCOPE))}`,
    },
  });
}

async function revokeAllResourceRoles(
  company: Company,
  resourceId: string,
  actorAccountId: string,
  options: { productKey?: string; bearer?: string } = {},
) {
  return app.inject({
    method: "DELETE",
    url: `/core/v1/organizations/${company.id}/products/${options.productKey ?? kivoKey}/resource-roles?resourceId=${encodeURIComponent(resourceId)}&actorAccountId=${actorAccountId}`,
    headers: {
      authorization: `Bearer ${options.bearer ?? (await machineToken(kivoClient, RESOURCE_ROLES_WRITE_SCOPE))}`,
    },
  });
}

async function authzRevisionOf(company: Company, accountId: string): Promise<number> {
  const account = await withOrganization(db, company.id, (tx) =>
    tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { authzRevision: true } }),
  );
  return account.authzRevision;
}

async function outboxForAccount(company: Company, accountId: string) {
  return withOrganization(db, company.id, (tx) =>
    tx.outboxEvent.findMany({
      where: { resourceType: "account", resourceId: accountId },
      orderBy: { resourceVersion: "asc" },
    }),
  );
}

async function auditForResource(company: Company, assignmentId: string): Promise<AuditLogEntry[]> {
  const response = await app.inject({
    method: "GET",
    url: `/core/v1/audit-log?actorType=PRODUCT&resourceId=${assignmentId}`,
    headers: { authorization: `Bearer ${await ownerToken(company)}` },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().data as AuditLogEntry[];
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);
  await registerCoreRoleTemplates(db);

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-product-resource-roles" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  kivoProductId = uuidv7();
  await db.product.create({
    data: { id: kivoProductId, key: kivoKey, name: "Zadania testowe", registrationClientId: kivoClient },
  });
  const otherProductId = uuidv7();
  await db.product.create({
    data: { id: otherProductId, key: otherKey, name: "Inny produkt", registrationClientId: otherClient },
  });

  await registerPermissions({
    db,
    product: { id: kivoProductId, key: kivoKey },
    manifest: [
      { key: `${kivoKey}.projects.read`, description: "Odczyt projektu" },
      { key: `${kivoKey}.tasks.write`, description: "Edycja zadań" },
    ],
    actor: { type: "SYSTEM" },
  });
  await registerRoleTemplates({
    db,
    product: { id: kivoProductId, key: kivoKey },
    manifest: [
      { key: `${kivoKey}.guest`, name: "Gość projektu", permissions: [`${kivoKey}.projects.read`] },
      {
        key: `${kivoKey}.member`,
        name: "Uczestnik projektu",
        permissions: [`${kivoKey}.projects.read`, `${kivoKey}.tasks.write`],
      },
    ],
    actor: { type: "SYSTEM" },
  });

  await registerPermissions({
    db,
    product: { id: otherProductId, key: otherKey },
    manifest: [{ key: `${otherKey}.items.read`, description: "Odczyt pozycji" }],
    actor: { type: "SYSTEM" },
  });
  await registerRoleTemplates({
    db,
    product: { id: otherProductId, key: otherKey },
    manifest: [{ key: `${otherKey}.guest`, name: "Gość innego produktu", permissions: [`${otherKey}.items.read`] }],
    actor: { type: "SYSTEM" },
  });

  acme = await createCompany("Acme");
  globex = await createCompany("Globex");
  anna = await createMember(acme, "Anna", "Nowak");
  marek = await createMember(acme, "Marek", "BezDostepu");

  await grantEntitlement(db, { organization: acme.id, product: kivoKey });

  // Jan (owner) i Anna mają AppAccess; Marek nie ma włączonej aplikacji
  await withOrganization(db, acme.id, async (tx) => {
    for (const accountId of [acme.accountId, anna.accountId]) {
      await tx.appAccess.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          accountId,
          productId: kivoProductId,
          status: "ACTIVE",
          grantedByAccountId: acme.accountId,
        },
      });
    }
  });
});

afterAll(async () => {
  await app?.close();
  for (const company of [acme, globex]) {
    if (!company) continue;
    const allAccounts = await withOrganization(db, company.id, (tx) => tx.account.findMany({ select: { id: true } }));
    const ids = [...new Set([company.accountId, ...company.extraAccountIds, ...allAccounts.map((a) => a.id)])];
    await withOrganization(db, company.id, (tx) => tx.organization.delete({ where: { id: company.id } }));
    await db.authUser.deleteMany({ where: { id: { in: ids } } });
  }
  await db.$disconnect();
});

describe("gotowe role produktu w zakresie zasobu (ADR-0109)", () => {
  it("nadaje, zwraca na liście i odbiera pojedyncze przypisanie z rewizją, outboxem i audytem produktu", async () => {
    const resourceId = "project:01a2-main";
    const revisionBefore = await authzRevisionOf(acme, anna.accountId);

    const createRes = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId,
      actorAccountId: acme.accountId,
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const created = createRes.json().data as ProductResourceRole;
    expect(created).toMatchObject({
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId,
      validUntil: null,
      grantedByAccountId: acme.accountId,
    });

    const dbRow = await withOrganization(db, acme.id, (tx) =>
      tx.roleAssignment.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(dbRow.scopeType).toBe("RESOURCE");
    expect(dbRow.scopeId).toBe(resourceId);
    expect(dbRow.validFrom).toBeNull();
    expect(dbRow.grantedByAccountId).toBe(acme.accountId);

    expect(await authzRevisionOf(acme, anna.accountId)).toBe(revisionBefore + 1);
    const outboxAfterCreate = await outboxForAccount(acme, anna.accountId);
    expect(outboxAfterCreate.at(-1)).toMatchObject({
      type: "organization.permissions.changed",
      resourceVersion: revisionBefore + 1,
    });

    const auditAfterCreate = await auditForResource(acme, created.id);
    expect(auditAfterCreate).toEqual([
      expect.objectContaining({
        action: "role.assigned",
        actorType: "PRODUCT",
        product: kivoKey,
        actorAccountId: acme.accountId,
        metadata: {
          accountId: anna.accountId,
          roleKey: `${kivoKey}.guest`,
          scopeType: "RESOURCE",
          scopeId: resourceId,
          validUntil: null,
        },
      }),
    ]);

    const listRes = await listResourceRoles(acme, resourceId);
    expect(listRes.statusCode, listRes.body).toBe(200);
    expect(listRes.json().meta.nextCursor).toBeNull();
    expect(listRes.json().data).toEqual([created]);

    const deleteRes = await revokeResourceRole(acme, created.id, acme.accountId);
    expect(deleteRes.statusCode, deleteRes.body).toBe(204);

    const listAfterDelete = await listResourceRoles(acme, resourceId);
    expect(listAfterDelete.statusCode).toBe(200);
    expect(listAfterDelete.json().data).toEqual([]);

    expect(await authzRevisionOf(acme, anna.accountId)).toBe(revisionBefore + 2);
    const auditAfterDelete = await auditForResource(acme, created.id);
    expect(auditAfterDelete[0]).toMatchObject({
      action: "role.revoked",
      actorType: "PRODUCT",
      product: kivoKey,
      actorAccountId: acme.accountId,
      metadata: {
        accountId: anna.accountId,
        roleKey: `${kivoKey}.guest`,
        scopeType: "RESOURCE",
        scopeId: resourceId,
        validUntil: null,
      },
    });
  });

  it("powtórka z tym samym Idempotency-Key zwraca ten sam wynik bez duplikowania przypisania", async () => {
    const key = `res-role-${uuidv7()}`;
    const body = {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-idem",
      actorAccountId: acme.accountId,
    };

    const first = await assignResourceRole(acme, body, { key });
    expect(first.statusCode, first.body).toBe(201);
    const created = first.json().data as ProductResourceRole;
    const revAfterFirst = await authzRevisionOf(acme, anna.accountId);

    const replay = await assignResourceRole(acme, body, { key });
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.headers[IDEMPOTENCY_REPLAYED_HEADER.toLowerCase()]).toBe("true");
    expect(replay.json().data.id).toBe(created.id);
    expect(await authzRevisionOf(acme, anna.accountId)).toBe(revAfterFirst);

    expect((await revokeResourceRole(acme, created.id, acme.accountId)).statusCode).toBe(204);
  });

  it("odrzuca token bez wymaganego zakresu, dla innego produktu, firmę bez dostępu i token użytkownika", async () => {
    const body = {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-auth",
      actorAccountId: acme.accountId,
    };

    expect(
      (await assignResourceRole(acme, body, { bearer: await machineToken(kivoClient, AUDIT_WRITE_SCOPE) })).statusCode,
    ).toBe(403);
    expect((await assignResourceRole(acme, body, { productKey: otherKey })).statusCode).toBe(403);
    expect((await listResourceRoles(acme, "project:01a2-auth", { productKey: otherKey })).statusCode).toBe(403);
    expect(
      (
        await assignResourceRole(acme, body, {
          bearer: await machineToken(`nikt${suffix}-web`, RESOURCE_ROLES_WRITE_SCOPE),
        })
      ).statusCode,
    ).toBe(403);
    expect((await assignResourceRole(globex, body)).statusCode).toBe(403);
    expect((await listResourceRoles(globex, "project:01a2-auth")).statusCode).toBe(403);
    expect((await assignResourceRole(acme, body, { bearer: await ownerToken(acme) })).statusCode).toBe(401);
  });

  it("odrzuca rolę innego produktu oraz nieznany klucz roli jako 404", async () => {
    const foreignRole = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${otherKey}.guest`,
      resourceId: "project:01a2-role",
      actorAccountId: acme.accountId,
    });
    expect(foreignRole.statusCode, foreignRole.body).toBe(404);

    const unknownRole = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.nieznana`,
      resourceId: "project:01a2-role",
      actorAccountId: acme.accountId,
    });
    expect(unknownRole.statusCode, unknownRole.body).toBe(404);
  });

  it("odrzuca brak AppAccess kodem APP_ACCESS_REQUIRED, duplikat jako 409 i przeterminowane validUntil jako 422", async () => {
    const noAppAccess = await assignResourceRole(acme, {
      accountId: marek.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-access",
      actorAccountId: acme.accountId,
    });
    expect(noAppAccess.statusCode, noAppAccess.body).toBe(409);
    expect(noAppAccess.json().error.code).toBe("APP_ACCESS_REQUIRED");

    const pastDate = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-access",
      validUntil: "2020-01-01T00:00:00.000Z",
      actorAccountId: acme.accountId,
    });
    expect(pastDate.statusCode, pastDate.body).toBe(422);

    const body = {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-dup",
      actorAccountId: acme.accountId,
    };
    const created = await assignResourceRole(acme, body);
    expect(created.statusCode, created.body).toBe(201);

    const duplicate = await assignResourceRole(acme, body);
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error.code).toBe("CONFLICT");

    expect((await revokeResourceRole(acme, created.json().data.id, acme.accountId)).statusCode).toBe(204);
  });

  it("odbiera wszystkie przypisania produktu dla wskazanego zasobu, zostawiając inne zasoby nietknięte", async () => {
    const alpha = "project:01a2-alpha";
    const beta = "project:01a2-beta";

    const a1 = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: alpha,
      actorAccountId: acme.accountId,
    });
    const a2 = await assignResourceRole(acme, {
      accountId: acme.accountId,
      roleKey: `${kivoKey}.member`,
      resourceId: alpha,
      actorAccountId: acme.accountId,
    });
    const b1 = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: beta,
      actorAccountId: acme.accountId,
    });
    expect(a1.statusCode).toBe(201);
    expect(a2.statusCode).toBe(201);
    expect(b1.statusCode).toBe(201);

    const annaRevBefore = await authzRevisionOf(acme, anna.accountId);
    const janRevBefore = await authzRevisionOf(acme, acme.accountId);

    const deleteAll = await revokeAllResourceRoles(acme, alpha, acme.accountId);
    expect(deleteAll.statusCode, deleteAll.body).toBe(204);

    expect((await listResourceRoles(acme, alpha)).json().data).toEqual([]);
    const betaList = (await listResourceRoles(acme, beta)).json().data as ProductResourceRole[];
    expect(betaList).toHaveLength(1);
    expect(betaList[0]?.id).toBe(b1.json().data.id);

    expect(await authzRevisionOf(acme, anna.accountId)).toBe(annaRevBefore + 1);
    expect(await authzRevisionOf(acme, acme.accountId)).toBe(janRevBefore + 1);

    expect((await auditForResource(acme, a1.json().data.id))[0]).toMatchObject({ action: "role.revoked" });
    expect((await auditForResource(acme, a2.json().data.id))[0]).toMatchObject({ action: "role.revoked" });

    // Powtórne usunięcie pustego zasobu również zwraca 204
    expect((await revokeAllResourceRoles(acme, alpha, acme.accountId)).statusCode).toBe(204);
    expect((await revokeAllResourceRoles(acme, beta, acme.accountId)).statusCode).toBe(204);
  });

  it("Administrator firmy bez uprawnień produktu odbiera w Portalu przypisanie RESOURCE, ale nie rolę produktu w całej firmie", async () => {
    // Marek dostaje gotową rolę Core „Administrator firmy” (core.roles.assign w całej firmie), bez ról produktu
    const [adminRole, memberRole] = await Promise.all([
      db.role.findUniqueOrThrow({ where: { key: "core.company_admin" }, select: { id: true } }),
      db.role.findUniqueOrThrow({ where: { key: `${kivoKey}.member` }, select: { id: true } }),
    ]);
    const orgWideMemberId = uuidv7();
    await withOrganization(db, acme.id, async (tx) => {
      await tx.roleAssignment.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          accountId: marek.accountId,
          roleId: adminRole.id,
          scopeType: "ORGANIZATION",
          grantedByAccountId: acme.accountId,
        },
      });
      await tx.roleAssignment.create({
        data: {
          id: orgWideMemberId,
          organizationId: acme.id,
          accountId: anna.accountId,
          roleId: memberRole.id,
          scopeType: "ORGANIZATION",
          grantedByAccountId: acme.accountId,
        },
      });
    });

    const guest = await assignResourceRole(acme, {
      accountId: anna.accountId,
      roleKey: `${kivoKey}.guest`,
      resourceId: "project:01a2-portal",
      actorAccountId: acme.accountId,
    });
    expect(guest.statusCode, guest.body).toBe(201);

    const bearer = await memberToken(acme, marek);
    const revokeGuest = await app.inject({
      method: "DELETE",
      url: `/core/v1/role-assignments/${guest.json().data.id}`,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(revokeGuest.statusCode, revokeGuest.body).toBe(204);

    // W zakresie firmy zostaje reguła delegowania (ADR-0035): Marek nie ma uprawnień tej roli
    const revokeOrgWide = await app.inject({
      method: "DELETE",
      url: `/core/v1/role-assignments/${orgWideMemberId}`,
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(revokeOrgWide.statusCode, revokeOrgWide.body).toBe(403);
  });
});
