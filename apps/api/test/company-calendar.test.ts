import { DIRECTORY_READ_SCOPE, IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Kalendarz dni wolnych firmy w Core (ADR-0107, MonoriseCore#124). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acmeOwner: Person;
let acmeEmployee: Person;
let globexOwner: Person;

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const productKey = `cal${suffix}`;
const productClient = `${productKey}-web`;

async function createPerson(organizationId: string, name: string, owner: boolean): Promise<Person> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${name.toLowerCase()}@${organizationId.slice(-8)}.test`;
  await db.authUser.create({ data: { id: accountId, name, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    if (owner) {
      await tx.organization.create({ data: { id: organizationId, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } });
    }
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName: name, lastName: "Test" } });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    if (owner) await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId: accountId } });
  });
  return { organizationId, accountId, employeeId };
}

function userToken(person: Person) {
  return new SignJWT({ org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0, amr: ["pwd"] })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(person.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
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

async function calendar(person: Person, year: number) {
  return app.inject({
    method: "GET",
    url: `/core/v1/organization/calendar?year=${year}`,
    headers: { authorization: `Bearer ${await userToken(person)}` },
  });
}

async function addDayOff(person: Person, body: Record<string, unknown>, key?: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${await userToken(person)}` };
  if (key) headers[IDEMPOTENCY_KEY_HEADER] = key;
  return app.inject({ method: "POST", url: "/core/v1/organization/days-off", headers, payload: body });
}

async function removeDayOff(person: Person, dayOffId: string) {
  return app.inject({
    method: "DELETE",
    url: `/core/v1/organization/days-off/${dayOffId}`,
    headers: { authorization: `Bearer ${await userToken(person)}` },
  });
}

async function directory(organizationId: string, year: number, bearer?: string) {
  return app.inject({
    method: "GET",
    url: `/core/v1/products/${productKey}/directory/calendar?organizationId=${organizationId}&year=${year}`,
    headers: { authorization: `Bearer ${bearer ?? (await machineToken(productClient, DIRECTORY_READ_SCOPE))}` },
  });
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);
  await registerCoreRoleTemplates(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-company-calendar" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });
  await db.product.create({
    data: { id: uuidv7(), key: productKey, name: "Kalendarz testowy", registrationClientId: productClient },
  });
  const acmeId = uuidv7();
  acmeOwner = await createPerson(acmeId, "Anna", true);
  acmeEmployee = await createPerson(acmeId, "Jan", false);
  globexOwner = await createPerson(uuidv7(), "Ewa", true);
  await grantEntitlement(db, { organization: acmeId, product: productKey });
});

afterAll(async () => {
  await app?.close();
  for (const person of [acmeOwner, globexOwner]) {
    if (!person) continue;
    await withOrganization(db, person.organizationId, (tx) =>
      tx.organization.delete({ where: { id: person.organizationId } }),
    );
  }
  await db.authUser.deleteMany({
    where: { id: { in: [acmeOwner, acmeEmployee, globexOwner].filter(Boolean).map((p) => p.accountId) } },
  });
  await db.$disconnect();
});

describe("kalendarz dni wolnych firmy (ADR-0107)", () => {
  it("łączy święta ustawowe z dniem wolnym firmy i podpowiada święto w sobotę", async () => {
    const created = await addDayOff(
      acmeOwner,
      { date: "2026-08-14", name: "Dzień wolny za 15 sierpnia" },
      `day-${uuidv7()}`,
    );
    expect(created.statusCode, created.body).toBe(201);
    const dayOff = created.json().data;

    const response = await calendar(acmeEmployee, 2026);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json().data;
    expect(body.year).toBe(2026);
    const august = body.days.filter((day: { date: string }) => day.date.startsWith("2026-08"));
    expect(august).toEqual([
      { date: "2026-08-14", name: "Dzień wolny za 15 sierpnia", kind: "COMPANY_DAY_OFF", id: dayOff.id },
      expect.objectContaining({ date: "2026-08-15", kind: "STATUTORY" }),
    ]);
    expect(body.days.some((day: { date: string }) => day.date === "2026-12-24")).toBe(true);
    expect(body.weekendHolidays).toContainEqual(expect.objectContaining({ date: "2026-08-15" }));

    const outbox = await withOrganization(db, acmeOwner.organizationId, (tx) =>
      tx.outboxEvent.findMany({ where: { type: "organization.calendar.updated" } }),
    );
    expect(outbox.at(-1)?.payload).toEqual({ year: 2026 });

    const removed = await removeDayOff(acmeOwner, dayOff.id);
    expect(removed.statusCode).toBe(204);
    expect((await removeDayOff(acmeOwner, dayOff.id)).statusCode).toBe(404);
  });

  it("chroni zapis uprawnieniem, odrzuca duplikat i powtarza odpowiedź dla tego samego klucza", async () => {
    expect((await addDayOff(acmeEmployee, { date: "2026-11-02", name: "Dzień wolny" })).statusCode).toBe(403);

    const key = `day-${uuidv7()}`;
    const first = await addDayOff(acmeOwner, { date: "2026-11-02", name: "Most listopadowy" }, key);
    expect(first.statusCode).toBe(201);
    const replay = await addDayOff(acmeOwner, { date: "2026-11-02", name: "Most listopadowy" }, key);
    expect(replay.headers[IDEMPOTENCY_REPLAYED_HEADER.toLowerCase()]).toBe("true");
    expect(replay.json().data.id).toBe(first.json().data.id);

    expect((await addDayOff(acmeOwner, { date: "2026-11-02", name: "Inny" })).statusCode).toBe(409);
    expect((await addDayOff(acmeOwner, { date: "2026-02-30", name: "Zła data" })).statusCode).toBe(422);
    expect((await addDayOff(acmeOwner, { date: "2026-05-04", name: "" })).statusCode).toBe(422);

    const audit = await withOrganization(db, acmeOwner.organizationId, (tx) =>
      tx.auditLog.findMany({ where: { action: "organization.day_off.created" } }),
    );
    expect(audit.length).toBeGreaterThanOrEqual(2);

    // Inna firma nie widzi dni wolnych Acme
    const globex = (await calendar(globexOwner, 2026)).json().data;
    expect(globex.days.some((day: { date: string }) => day.date === "2026-11-02")).toBe(false);
    expect((await removeDayOff(globexOwner, first.json().data.id)).statusCode).toBe(404);
  });

  it("udostępnia kalendarz produktom z aktywnym dostępem przez katalog", async () => {
    const response = await directory(acmeOwner.organizationId, 2026);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json().data;
    expect(
      body.days.some(
        (day: { date: string; kind: string }) => day.date === "2026-11-02" && day.kind === "COMPANY_DAY_OFF",
      ),
    ).toBe(true);
    expect(body).not.toHaveProperty("weekendHolidays");

    expect((await directory(globexOwner.organizationId, 2026)).statusCode).toBe(403);
    expect(
      (await directory(acmeOwner.organizationId, 2026, await machineToken(`nikt${suffix}-web`, DIRECTORY_READ_SCOPE)))
        .statusCode,
    ).toBe(403);
    expect((await directory(acmeOwner.organizationId, 1999)).statusCode).toBe(422);
  });
});
