import { IDEMPOTENCY_KEY_HEADER } from "@core/contracts";
import { createDb, revokeUserAuthTokens, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupAllUnusedPushDevices,
  MAX_PUSH_DEVICES_PER_APP,
  registerPushDevice,
  type PushDeviceCaller,
} from "../src/push-devices.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Telefony osób dla powiadomień push (ADR-0124, MonoriseCore#244). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const PATH = "/core/v1/me/push-devices";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

interface Person {
  organizationId: string;
  employeeId: string;
  accountId: string;
}

const suffix = uuidv7().slice(-8);
const PHONE_CLIENT = `push-phone-${suffix}`;
const OTHER_PHONE_CLIENT = `push-other-phone-${suffix}`;
const DESKTOP_CLIENT = `push-desktop-${suffix}`;
const WEB_CLIENT = `push-web-${suffix}`;

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let anna: Person; // Owner Acme
let jan: Person;
let ewa: Person;
let olga: Person; // Owner Globex
const accountIds: string[] = [];

const newToken = () => `ExponentPushToken[${uuidv7()}]`;

async function createPerson(organizationId: string, firstName: string, owner = false): Promise<Person> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-8)}@push.test`;
  await db.authUser.create({ data: { id: accountId, name: `${firstName} Testowa`, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    if (owner) {
      await tx.organization.create({
        data: { id: organizationId, name: `Firma ${firstName}`, createdVia: "SELF_SIGNUP", status: "ACTIVE" },
      });
    }
    await tx.employee.create({
      data: { id: employeeId, organizationId, firstName, lastName: "Testowa", workEmail: email },
    });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    if (owner) await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId: accountId } });
  });
  accountIds.push(accountId);
  return { organizationId, employeeId, accountId };
}

/** Trwające logowanie na telefonie: token odświeżania z czasem logowania sprzed minuty. */
function signIn(
  person: Person,
  options: { clientId?: string; authTime?: Date; expiresAt?: Date; revoked?: Date } = {},
): Promise<unknown> {
  return db.authOAuthRefreshToken.create({
    data: {
      id: uuidv7(),
      token: `rt-${uuidv7()}`,
      clientId: options.clientId ?? PHONE_CLIENT,
      userId: person.accountId,
      expiresAt: options.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000),
      authTime: options.authTime ?? new Date(Date.now() - 60_000),
      revoked: options.revoked ?? null,
      scopes: ["openid", "offline_access"],
    },
  });
}

async function call(
  method: "POST" | "DELETE",
  url: string,
  person: Person,
  options: { payload?: Record<string, unknown>; clientId?: string | null; headers?: Record<string, string> } = {},
) {
  const clientId = options.clientId === undefined ? PHONE_CLIENT : options.clientId;
  const token = await new SignJWT({
    org_id: person.organizationId,
    employee_id: person.employeeId,
    authz_rev: 0,
    ...(clientId === null ? {} : { azp: clientId }),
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
    url,
    headers: { authorization: `Bearer ${token}`, ...options.headers },
    ...(options.payload !== undefined ? { payload: options.payload } : {}),
  });
}

const register = (person: Person, token: string, clientId?: string | null) =>
  call("POST", PATH, person, { payload: { token, platform: "IOS" }, ...(clientId === undefined ? {} : { clientId }) });

const devicesOf = (person: Person) =>
  withOrganization(db, person.organizationId, (tx) =>
    tx.pushDevice.findMany({ where: { accountId: person.accountId }, orderBy: { createdAt: "asc" } }),
  );

const callerOf = (person: Person): PushDeviceCaller => ({
  organizationId: person.organizationId,
  accountId: person.accountId,
  clientId: PHONE_CLIENT,
  tokenIssuedAt: Math.floor(Date.now() / 1000),
});

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-push" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  await db.authOAuthClient.createMany({
    data: [
      { clientId: PHONE_CLIENT, applicationType: "native", redirectUris: ["acme://oauth/callback"] },
      { clientId: OTHER_PHONE_CLIENT, applicationType: "native", redirectUris: ["inna://oauth/callback"] },
      { clientId: DESKTOP_CLIENT, applicationType: "native", redirectUris: ["http://127.0.0.1/oauth/callback"] },
      { clientId: WEB_CLIENT, applicationType: "web", redirectUris: ["https://acme.test/api/auth/callback"] },
    ].map((client) => ({ id: uuidv7(), name: client.clientId, ...client })),
  });

  const acmeId = uuidv7();
  anna = await createPerson(acmeId, "Anna", true);
  jan = await createPerson(acmeId, "Jan");
  ewa = await createPerson(acmeId, "Ewa");
  olga = await createPerson(uuidv7(), "Olga", true);
});

beforeEach(async () => {
  await db.authOAuthRefreshToken.deleteMany({ where: { userId: { in: accountIds } } });
  for (const { organizationId } of [anna, olga]) {
    await withOrganization(db, organizationId, (tx) => tx.pushDevice.deleteMany({}));
  }
});

afterAll(async () => {
  await app?.close();
  for (const company of [anna, olga]) {
    if (!company) continue;
    await withOrganization(db, company.organizationId, (tx) =>
      tx.organization.delete({ where: { id: company.organizationId } }),
    );
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await db.authOAuthClient.deleteMany({
    where: { clientId: { in: [PHONE_CLIENT, OTHER_PHONE_CLIENT, DESKTOP_CLIENT, WEB_CLIENT] } },
  });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("zapis telefonu (POST /core/v1/me/push-devices)", () => {
  it("zapisuje telefon osoby z tokenu, a ponowne otwarcie aplikacji tylko go odświeża", async () => {
    await signIn(jan);
    const token = newToken();
    const first = await register(jan, token);
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toMatchObject({ platform: "IOS" });
    // Core nigdy nie oddaje identyfikatora z Expo
    expect(first.body).not.toContain(token);

    const old = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    await withOrganization(db, jan.organizationId, (tx) => tx.pushDevice.updateMany({ data: { lastSeenAt: old } }));
    const again = await register(jan, token);
    expect(again.json().data.id).toBe(first.json().data.id);

    const devices = await devicesOf(jan);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ accountId: jan.accountId, clientId: PHONE_CLIENT, token });
    expect(devices[0]!.lastSeenAt.getTime()).toBeGreaterThan(old.getTime());
  });

  it("nie zapisuje identyfikatora telefonu przy Idempotency-Key ani w dzienniku", async () => {
    await signIn(jan);
    const token = newToken();
    const response = await call("POST", PATH, jan, {
      payload: { token, platform: "ANDROID" },
      headers: { [IDEMPOTENCY_KEY_HEADER]: `push-${uuidv7()}` },
    });
    expect(response.statusCode).toBe(200);
    const stored = await withOrganization(ownerDb, jan.organizationId, async (tx) => [
      await tx.idempotencyKey.findMany({}),
      await tx.auditLog.findMany({}),
    ]);
    expect(stored[0]).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("przyjmuje tylko aplikacje na telefon", async () => {
    for (const clientId of [WEB_CLIENT, DESKTOP_CLIENT]) await signIn(jan, { clientId });
    for (const clientId of [WEB_CLIENT, DESKTOP_CLIENT, "nieznana-aplikacja", null]) {
      const response = await register(jan, newToken(), clientId);
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe("PERMISSION_DENIED");
    }
    expect(await devicesOf(jan)).toHaveLength(0);
  });

  it("wymaga trwającego logowania w tej aplikacji, starszego niż token", async () => {
    const refused = async () => {
      const response = await register(jan, newToken());
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("UNAUTHENTICATED");
    };
    await refused();
    await signIn(jan, { clientId: OTHER_PHONE_CLIENT });
    await refused();
    await signIn(jan, { revoked: new Date() });
    await refused();
    await signIn(jan, { expiresAt: new Date(Date.now() - 1000) });
    await refused();
    // Po resecie hasła osoba loguje się od nowa, a token wydany wcześniej na cudzym telefonie nadal nie wystarcza
    await signIn(jan, { authTime: new Date(Date.now() + 60_000) });
    await refused();
    expect(await devicesOf(jan)).toHaveLength(0);
  });

  it("odrzuca niepoprawne dane i nie powtarza ich w odpowiedzi", async () => {
    await signIn(jan);
    for (const payload of [
      { token: "podejrzany-identyfikator", platform: "IOS" },
      { token: newToken(), platform: "WINDOWS" },
      { token: newToken(), platform: "IOS", accountId: ewa.accountId },
    ]) {
      const response = await call("POST", PATH, jan, { payload });
      expect(response.statusCode).toBe(422);
      expect(response.body).not.toContain(payload.token);
    }
  });

  it("telefon przechodzi na osobę, która się na nim zalogowała, także z innej firmy", async () => {
    await Promise.all([jan, ewa, olga].map((person) => signIn(person)));
    const token = newToken();
    const kept = newToken();
    await register(jan, token);
    await register(jan, kept);

    expect((await register(ewa, token)).statusCode).toBe(200);
    expect((await devicesOf(jan)).map((device) => device.token)).toEqual([kept]);
    expect((await devicesOf(ewa)).map((device) => device.token)).toEqual([token]);

    expect((await register(olga, token)).statusCode).toBe(200);
    expect(await devicesOf(ewa)).toHaveLength(0);
    expect((await devicesOf(olga)).map((device) => device.token)).toEqual([token]);
  });

  it("dwa zapisy tego samego telefonu naraz zostawiają jedną osobę", async () => {
    await Promise.all([jan, olga].map((person) => signIn(person)));
    const token = newToken();
    const responses = await Promise.all([jan, olga, jan, olga].map((person) => register(person, token)));
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200, 200]);
    expect((await devicesOf(jan)).length + (await devicesOf(olga)).length).toBe(1);
  });

  it("pamięta ograniczoną liczbę telefonów osoby w jednej aplikacji", async () => {
    await signIn(jan);
    await signIn(jan, { clientId: OTHER_PHONE_CLIENT });
    const other = newToken();
    await register(jan, other, OTHER_PHONE_CLIENT);
    const tokens = Array.from({ length: MAX_PUSH_DEVICES_PER_APP + 1 }, newToken);
    for (const token of tokens) await register(jan, token);
    expect((await devicesOf(jan)).map((device) => device.token)).toEqual([other, ...tokens.slice(1)]);
  });
});

describe("usuwanie telefonu", () => {
  it("osoba usuwa tylko swój telefon", async () => {
    await Promise.all([jan, ewa, olga].map((person) => signIn(person)));
    const id = (await register(jan, newToken())).json().data.id as string;
    for (const stranger of [ewa, olga]) {
      expect((await call("DELETE", `${PATH}/${id}`, stranger)).statusCode).toBe(404);
    }
    expect((await call("DELETE", `${PATH}/${id}`, jan)).statusCode).toBe(204);
    expect(await devicesOf(jan)).toHaveLength(0);
    expect((await call("DELETE", `${PATH}/${id}`, jan)).statusCode).toBe(404);
    expect((await call("DELETE", `${PATH}/nie-uuid`, jan)).statusCode).toBe(422);
  });

  it("reset MFA i wyłączenie konta usuwają telefony tylko tej osoby", async () => {
    await Promise.all([jan, ewa].map((person) => signIn(person)));
    await register(ewa, newToken());

    await register(jan, newToken());
    const reset = await call("POST", `/core/v1/employees/${jan.employeeId}/mfa/reset`, anna);
    expect(reset.statusCode).toBe(200);
    expect(await devicesOf(jan)).toHaveLength(0);

    await signIn(jan);
    await register(jan, newToken());
    const deactivated = await call("POST", `/core/v1/employees/${jan.employeeId}/deactivate`, anna);
    expect(deactivated.statusCode).toBe(200);
    expect(await devicesOf(jan)).toHaveLength(0);
    expect(await devicesOf(ewa)).toHaveLength(1);

    const reactivated = await call("POST", `/core/v1/employees/${jan.employeeId}/reactivate`, anna);
    expect(reactivated.statusCode).toBe(200);
  });

  it("zapis trwający w chwili cofania sesji nie zostawia telefonu", async () => {
    await signIn(jan);
    let finishRegistration!: () => void;
    const hold = new Promise<void>((resolve) => (finishRegistration = resolve));
    let registered!: () => void;
    const saved = new Promise<void>((resolve) => (registered = resolve));

    const registration = withOrganization(db, jan.organizationId, async (tx) => {
      await registerPushDevice(tx, callerOf(jan), { token: newToken(), platform: "ANDROID" });
      registered();
      await hold;
    });
    await saved;
    let revoked = false;
    const revocation = withOrganization(db, jan.organizationId, (tx) => revokeUserAuthTokens(tx, jan.accountId)).then(
      () => (revoked = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(revoked).toBe(false);
    finishRegistration();
    await Promise.all([registration, revocation]);

    expect(await devicesOf(jan)).toHaveLength(0);
    expect((await register(jan, newToken())).statusCode).toBe(401);
  });

  it("po 30 dniach bez otwarcia aplikacji telefon znika", async () => {
    await Promise.all([jan, olga].map((person) => signIn(person)));
    const day = 24 * 60 * 60 * 1000;
    await register(jan, newToken());
    await register(olga, newToken());
    const age = (person: Person, days: number) =>
      withOrganization(db, person.organizationId, (tx) =>
        tx.pushDevice.updateMany({ data: { lastSeenAt: new Date(Date.now() - days * day) } }),
      );
    await age(jan, 31);
    await age(olga, 29);
    expect(await cleanupAllUnusedPushDevices(db, 1)).toBeGreaterThanOrEqual(1);
    expect(await devicesOf(jan)).toHaveLength(0);
    expect(await devicesOf(olga)).toHaveLength(1);
  });
});
