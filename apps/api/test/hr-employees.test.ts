import {
  AUDIT_WRITE_SCOPE,
  EMPLOYEES_SYNC_SCOPE,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  type AuditLogEntry,
} from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Zmiany kadrowe z produktu kadrowego w Core (ADR-0106, MonoriseCore#117). */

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
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acme: Company;
let globex: Company;

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const hrKey = `hr${suffix}`;
const hrClient = `${hrKey}-web`;

async function createCompany(name: string): Promise<Company> {
  const id = uuidv7();
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const domain = `${id.slice(-8)}-${name.toLowerCase()}.test`;
  const email = `anna@${domain}`;
  await db.authUser.create({ data: { id: accountId, name: `Anna ${name}`, email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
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
        domain,
        status: "VERIFIED",
        verificationMethod: "DNS_TXT",
        verifiedAt: new Date("2026-11-20T00:00:00.000Z"),
        isPrimary: true,
      },
    });
  });
  return { id, accountId, employeeId, domain };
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

async function hire(company: Company, body: unknown, options: { bearer?: string; key?: string } = {}) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.bearer ?? (await machineToken(hrClient, EMPLOYEES_SYNC_SCOPE))}`,
  };
  if (options.key) headers[IDEMPOTENCY_KEY_HEADER] = options.key;
  return app.inject({
    method: "POST",
    url: `/core/v1/organizations/${company.id}/hr/employees`,
    headers,
    payload: body as Record<string, unknown>,
  });
}

async function change(company: Company, employeeId: string, body: unknown, bearer?: string) {
  return app.inject({
    method: "PATCH",
    url: `/core/v1/organizations/${company.id}/hr/employees/${employeeId}`,
    headers: { authorization: `Bearer ${bearer ?? (await machineToken(hrClient, EMPLOYEES_SYNC_SCOPE))}` },
    payload: body as Record<string, unknown>,
  });
}

async function outboxFor(company: Company, employeeId: string) {
  return withOrganization(db, company.id, (tx) =>
    tx.outboxEvent.findMany({ where: { resourceId: employeeId }, orderBy: { resourceVersion: "asc" } }),
  );
}

async function auditFor(company: Company, employeeId: string): Promise<AuditLogEntry[]> {
  const response = await app.inject({
    method: "GET",
    url: `/core/v1/audit-log?actorType=PRODUCT&resourceId=${employeeId}`,
    headers: { authorization: `Bearer ${await ownerToken(company)}` },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().data as AuditLogEntry[];
}

const FULL_TIME = { "1": 480, "2": 480, "3": 480, "4": 480, "5": 480, "6": 0, "7": 0 };
const THREE_QUARTERS = { "1": 360, "2": 360, "3": 360, "4": 360, "5": 360, "6": 0, "7": 0 };

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);
  await registerCoreRoleTemplates(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-hr-employees" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });
  await db.product.create({
    data: { id: uuidv7(), key: hrKey, name: "Kadry testowe", registrationClientId: hrClient },
  });
  acme = await createCompany("Acme");
  globex = await createCompany("Globex");
  // Tylko Acme ma produkt kadrowy
  await grantEntitlement(db, { organization: acme.id, product: hrKey });
});

afterAll(async () => {
  await app?.close();
  for (const company of [acme, globex]) {
    if (!company) continue;
    await withOrganization(db, company.id, (tx) => tx.organization.delete({ where: { id: company.id } }));
    await db.authUser.deleteMany({ where: { id: company.accountId } });
  }
  await db.$disconnect();
});

describe("zmiany kadrowe z produktu kadrowego (ADR-0106)", () => {
  it("zatrudnia pracownika bez konta, z wpisem w dzienniku i zdarzeniem, a powtórka z tym samym kluczem nic nie dubluje", async () => {
    const body = {
      firstName: "Marta",
      lastName: "Lis",
      jobTitle: "Magazynierka",
      workSchedule: FULL_TIME,
      workEmail: `marta@${acme.domain}`,
    };
    const key = `hire-${uuidv7()}`;
    const response = await hire(acme, body, { key });
    expect(response.statusCode, response.body).toBe(201);
    const marta = response.json().data;
    expect(marta).toMatchObject({
      firstName: "Marta",
      lastName: "Lis",
      jobTitle: "Magazynierka",
      workEmail: `marta@${acme.domain}`,
      accountId: null,
    });

    const replay = await hire(acme, body, { key });
    expect(replay.headers[IDEMPOTENCY_REPLAYED_HEADER.toLowerCase()]).toBe("true");
    expect(replay.json().data.id).toBe(marta.id);

    expect((await outboxFor(acme, marta.id)).map((row) => row.type)).toEqual(["organization.employee.created"]);
    const audit = await auditFor(acme, marta.id);
    expect(audit).toEqual([
      expect.objectContaining({ action: "employee.created", actorType: "PRODUCT", productName: "Kadry testowe" }),
    ]);
  });

  it("zmienia stanowisko, grafik i kończy umowę, nie ruszając konta logowania", async () => {
    const response = await change(acme, acme.employeeId, {
      jobTitle: "Starsza magazynierka",
      workSchedule: THREE_QUARTERS,
      status: "FORMER",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().data).toMatchObject({ jobTitle: "Starsza magazynierka", status: "FORMER" });

    const account = await withOrganization(db, acme.id, (tx) =>
      tx.account.findUniqueOrThrow({ where: { id: acme.accountId }, select: { status: true } }),
    );
    expect(account.status).toBe("ACTIVE");

    const events = await outboxFor(acme, acme.employeeId);
    expect(events.at(-1)).toMatchObject({
      type: "organization.employee.updated",
      payload: { status: "FORMER", changed: ["jobTitle", "workSchedule", "status"] },
    });
    const audit = await auditFor(acme, acme.employeeId);
    expect(audit[0]).toMatchObject({
      action: "employee.updated",
      actorType: "PRODUCT",
      metadata: { fields: ["jobTitle", "workSchedule", "status"] },
    });

    // Ta sama zmiana drugi raz niczego nie zapisuje
    const again = await change(acme, acme.employeeId, { jobTitle: "Starsza magazynierka", status: "FORMER" });
    expect(again.statusCode).toBe(200);
    expect(await outboxFor(acme, acme.employeeId)).toHaveLength(events.length);

    // Ponowne zatrudnienie
    expect((await change(acme, acme.employeeId, { status: "ACTIVE" })).json().data.status).toBe("ACTIVE");
  });

  it("odrzuca nieznanego i zanonimizowanego pracownika, e-mail spoza domeny i firmę bez dostępu", async () => {
    expect((await change(acme, uuidv7(), { jobTitle: "Kierowca" })).statusCode).toBe(404);

    const ghostId = uuidv7();
    await withOrganization(db, acme.id, (tx) =>
      tx.employee.create({
        data: { id: ghostId, organizationId: acme.id, firstName: "-", lastName: "-", status: "ANONYMIZED" },
      }),
    );
    expect((await change(acme, ghostId, { jobTitle: "Kierowca" })).statusCode).toBe(409);

    expect((await hire(acme, { firstName: "Ola", lastName: "Kot", workEmail: "ola@gmail.com" })).statusCode).toBe(422);
    expect((await change(acme, acme.employeeId, {})).statusCode).toBe(422);
    expect((await change(acme, acme.employeeId, { status: "ANONYMIZED" })).statusCode).toBe(422);

    expect((await hire(globex, { firstName: "Ola", lastName: "Kot" })).statusCode).toBe(403);
    expect((await change(globex, globex.employeeId, { jobTitle: "Kierowca" })).statusCode).toBe(403);
  });

  it("wymaga zakresu core:employees.sync i klienta przypisanego do produktu", async () => {
    const body = { firstName: "Ola", lastName: "Kot" };
    expect((await hire(acme, body, { bearer: await machineToken(hrClient, AUDIT_WRITE_SCOPE) })).statusCode).toBe(403);
    expect(
      (await hire(acme, body, { bearer: await machineToken(`nikt${suffix}-web`, EMPLOYEES_SYNC_SCOPE) })).statusCode,
    ).toBe(403);
    expect((await hire(acme, body, { bearer: await ownerToken(acme) })).statusCode).toBe(401);
    expect((await change(acme, acme.employeeId, { jobTitle: "X" }, await ownerToken(acme))).statusCode).toBe(401);
  });
});
