import { CORE_ROLE_TEMPLATES, type BillingProfile } from "@core/contracts";
import { ADMIN_API_PREFIX, ADMIN_CLIENT_ID } from "@core/contracts/admin";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createOperatorTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Dane do faktury za Monorise i rola „Rozliczenia” (ADR-0127, MonoriseCore#286). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const OPERATOR_ISSUER = "http://operators.localhost:3110";
const OPERATOR_AUDIENCE = `${AUDIENCE}${ADMIN_API_PREFIX}`;
const PATH = "/organization/billing-profile";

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

const operator = { id: uuidv7(), name: "Ola Operator" };
const acmeData = {
  legalName: "Acme sp. z o.o.",
  taxId: "PL 123-456-32-18",
  addressLine1: "ul. Długa 1",
  addressLine2: null,
  postalCode: "30-001",
  city: "Kraków",
  countryCode: "PL",
  invoiceEmail: "faktury@acme.test",
};

let customerKey: CryptoKey;
let operatorKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let anna: Person; // Owner Acme
let ewa: Person; // rola „Rozliczenia” w Acme
let jan: Person; // rola „Rozliczenia” tylko w jednej jednostce
let olga: Person; // Owner Globex

async function addPerson(organizationId: string, firstName: string): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName}-${accountId.slice(-8)}@billing.test`.toLowerCase();
  await db.authUser.create({ data: { id: accountId, name: firstName, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName, lastName: "Testowa" } });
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

const sign = (claims: Record<string, unknown>, subject: string, asOperator = false) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(asOperator ? OPERATOR_ISSUER : ISSUER)
    .setAudience(asOperator ? OPERATOR_AUDIENCE : AUDIENCE)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(asOperator ? operatorKey : customerKey);

const inject = (token: string, method: "GET" | "PUT", url: string, payload?: Record<string, unknown>) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

const as = async (person: Person, method: "GET" | "PUT", payload?: Record<string, unknown>) =>
  inject(
    await sign({ org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0 }, person.accountId),
    method,
    `/core/v1${PATH}`,
    payload,
  );

const admin = async (method: "GET" | "PUT", organizationId: string, payload?: Record<string, unknown>) =>
  inject(
    await sign({ azp: ADMIN_CLIENT_ID, operator_name: operator.name }, operator.id, true),
    method,
    `${ADMIN_API_PREFIX}/organizations/${organizationId}/billing-profile`,
    payload,
  );

const auditOf = (organizationId: string) =>
  withOrganization(db, organizationId, (tx) =>
    tx.auditLog.findMany({ where: { action: "billing.profile.updated" }, orderBy: { id: "asc" } }),
  );

beforeAll(async () => {
  await registerCorePermissions(db);
  await registerCoreRoleTemplates(db);
  const [customer, operators] = await Promise.all([
    generateKeyPair("EdDSA", { crv: "Ed25519" }),
    generateKeyPair("EdDSA", { crv: "Ed25519" }),
  ]);
  customerKey = customer.privateKey;
  operatorKey = operators.privateKey;
  const keysOf = async (key: CryptoKey) =>
    createLocalJWKSet({ keys: [{ ...(await exportJWK(key)), alg: "EdDSA", kid: "test-billing" }] });
  const tokenOptions = { keys: await keysOf(customer.publicKey), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
    verifyOperatorToken: createOperatorTokenVerifier({
      keys: await keysOf(operators.publicKey),
      issuer: OPERATOR_ISSUER,
      audience: OPERATOR_AUDIENCE,
    }),
  });

  anna = await createCompany("Acme", "Anna");
  ewa = await addPerson(anna.organizationId, "Ewa");
  jan = await addPerson(anna.organizationId, "Jan");
  olga = await createCompany("Globex", "Olga");
  await withOrganization(db, anna.organizationId, async (tx) => {
    const { organizationId, accountId: grantedByAccountId } = anna;
    const role = await tx.role.findFirstOrThrow({ where: { key: "core.billing" }, select: { id: true } });
    const unitId = uuidv7();
    await tx.organizationUnit.create({ data: { id: unitId, organizationId, name: "Biuro", type: "DEPARTMENT" } });
    const base = { organizationId, roleId: role.id, grantedByAccountId };
    await tx.roleAssignment.create({
      data: { ...base, id: uuidv7(), accountId: ewa.accountId, scopeType: "ORGANIZATION" },
    });
    await tx.roleAssignment.create({
      data: { ...base, id: uuidv7(), accountId: jan.accountId, scopeType: "UNIT", scopeId: unitId },
    });
  });
});

beforeEach(async () => {
  for (const { organizationId } of [anna, olga]) {
    await withOrganization(ownerDb, organizationId, (tx) => tx.billingProfile.deleteMany({}));
  }
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("dane do faktury", () => {
  it("Owner i osoba z rolą „Rozliczenia” czytają je i zapisują, a w dzienniku nie ma samych danych", async () => {
    const empty = await as(anna, "GET");
    expect(empty.statusCode).toBe(200);
    expect(empty.json().data).toBeNull();

    const saved = await as(anna, "PUT", acmeData);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({ ...acmeData, taxId: "1234563218" } satisfies Partial<BillingProfile>);

    const changed = await as(ewa, "PUT", { ...acmeData, city: "Warszawa", postalCode: "00-001" });
    expect(changed.statusCode).toBe(200);
    expect((await as(ewa, "GET")).json().data).toEqual(changed.json().data);
    // Zapis bez zmian nie dodaje wpisu
    expect((await as(ewa, "PUT", { ...acmeData, city: "Warszawa", postalCode: "00-001" })).json().data).toEqual(
      changed.json().data,
    );

    const audit = await auditOf(anna.organizationId);
    expect(audit.map(({ actorAccountId, metadata }) => ({ actorAccountId, metadata }))).toEqual([
      {
        actorAccountId: anna.accountId,
        metadata: {
          fields: ["legalName", "taxId", "addressLine1", "postalCode", "city", "countryCode", "invoiceEmail"],
        },
      },
      { actorAccountId: ewa.accountId, metadata: { fields: ["postalCode", "city"] } },
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/1234563218|Długa|acme\.test/);
  });

  it("rola w jednej jednostce nie wystarcza, a druga firma nie widzi cudzych danych", async () => {
    await as(anna, "PUT", acmeData);
    expect((await as(jan, "GET")).statusCode).toBe(403);
    expect((await as(jan, "PUT", acmeData)).statusCode).toBe(403);
    expect((await as(olga, "GET")).json().data).toBeNull();
  });

  it("odrzuca błędny NIP z czytelnym powodem", async () => {
    const response = await as(anna, "PUT", { ...acmeData, taxId: "123-456-32-19" });
    expect(response.statusCode).toBe(422);
    expect(response.json().error).toMatchObject({
      code: "VALIDATION_FAILED",
      details: [{ field: "taxId", message: expect.stringContaining("NIP") }],
    });
    expect((await as(anna, "GET")).json().data).toBeNull();
  });

  it("operator Monorise zapisuje je przy umowie, a firma widzi go w dzienniku", async () => {
    expect((await admin("GET", olga.organizationId)).json().data).toBeNull();
    const saved = await admin("PUT", olga.organizationId, { ...acmeData, taxId: "DE 123 456 789", countryCode: "DE" });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.taxId).toBe("DE123456789");
    expect((await as(olga, "GET")).json().data).toEqual(saved.json().data);
    expect(await auditOf(olga.organizationId)).toMatchObject([
      { actorType: "OPERATOR", actorOperatorId: operator.id, actorOperatorName: operator.name },
    ]);

    expect((await admin("GET", uuidv7())).statusCode).toBe(404);
    expect((await admin("PUT", uuidv7(), acmeData)).statusCode).toBe(404);
    const customerToken = await sign({ org_id: olga.organizationId, employee_id: olga.employeeId }, olga.accountId);
    const url = `${ADMIN_API_PREFIX}/organizations/${olga.organizationId}/billing-profile`;
    expect((await inject(customerToken, "GET", url)).statusCode).toBe(401);
  });

  it("gotowa rola „Rozliczenia” ma tylko dwa uprawnienia", () => {
    expect(CORE_ROLE_TEMPLATES.find(({ key }) => key === "core.billing")).toMatchObject({
      name: "Rozliczenia",
      permissions: ["core.billing.read", "core.billing.manage"],
    });
  });
});
