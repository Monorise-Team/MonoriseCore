import { CORE_PERMISSIONS, IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from "@core/contracts";
import { createDb, TRUSTED_DEVICE_IDENTIFIER_PREFIX, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearSentMails, sentMails } from "../src/mail.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Przełącznik MFA firmy, reset MFA pracownika i stan MFA na liście pracowników (ADR-0117, MonoriseCore#190). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";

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
  email: string;
}

interface Company extends Identity {
  id: string;
  domain: string;
  extraAccountIds: string[];
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acme: Company;
let globex: Company;
let marta: Identity; // Kadry w całej firmie (core.employees.manage, ORGANIZATION)
let tomasz: Identity; // Kadry w oddziale Kraków (core.employees.manage, UNIT)
let jan: Identity; // pracownik w Krakowie
let ewa: Identity; // pracownica bez jednostki
let krakowId: string;

async function createCompany(name: string): Promise<Company> {
  const id = uuidv7();
  const domain = `${id.slice(-8)}-${name.toLowerCase()}-mfa.test`;
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `anna@${domain}`;

  await db.authUser.create({ data: { id: accountId, name: `Anna ${name}`, email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
    await tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } });
    await tx.employee.create({
      data: { id: employeeId, organizationId: id, firstName: "Anna", lastName: name, workEmail: email },
    });
    await tx.account.create({
      data: { id: accountId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: accountId } });
  });
  return { id, domain, organizationId: id, employeeId, accountId, email, extraAccountIds: [] };
}

async function createMember(
  company: Company,
  firstName: string,
  options: { status?: "ACTIVE" | "INVITED"; unitId?: string } = {},
): Promise<Identity> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-6)}@${company.domain}`;
  const status = options.status ?? "ACTIVE";
  await db.authUser.create({
    data: { id: accountId, name: `${firstName} Testowy`, email, emailVerified: status === "ACTIVE" },
  });
  await withOrganization(db, company.id, async (tx) => {
    await tx.employee.create({
      data: { id: employeeId, organizationId: company.id, firstName, lastName: "Testowy", workEmail: email },
    });
    await tx.account.create({
      data: { id: accountId, organizationId: company.id, employeeId, email, normalizedEmail: email, status },
    });
    if (options.unitId) {
      await tx.unitMembership.create({
        data: { id: uuidv7(), organizationId: company.id, unitId: options.unitId, employeeId },
      });
    }
  });
  company.extraAccountIds.push(accountId);
  return { organizationId: company.id, employeeId, accountId, email };
}

/** Konto z aplikacją z kodami, kodami zapasowymi, dwoma kluczami, zaufanym urządzeniem, sesją i tokenami OAuth. */
async function giveFullMfa(identity: Identity): Promise<{ sessionId: string }> {
  const userId = identity.accountId;
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.authTwoFactor.create({
    data: { id: uuidv7(), userId, secret: "zaszyfrowany-sekret", backupCodes: "zaszyfrowane-kody", verified: true },
  });
  for (const name of ["MacBook", "Telefon"]) {
    await db.authPasskey.create({
      data: {
        id: uuidv7(),
        userId,
        name,
        publicKey: "klucz-publiczny",
        credentialID: `cred-${uuidv7()}`,
        counter: 0,
        deviceType: "multiDevice",
        backedUp: true,
      },
    });
  }
  await db.authVerification.create({
    data: {
      id: uuidv7(),
      identifier: `${TRUSTED_DEVICE_IDENTIFIER_PREFIX}${uuidv7()}`,
      value: userId,
      expiresAt: future,
    },
  });
  await db.authUser.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
  const sessionId = uuidv7();
  await db.authSession.create({
    data: { id: sessionId, userId, token: `sess-${uuidv7()}`, expiresAt: future, mfa: true, amr: "pwd otp" },
  });
  return { sessionId };
}

function token(identity: Identity) {
  return new SignJWT({ org_id: identity.organizationId, employee_id: identity.employeeId, authz_rev: 0, amr: ["pwd"] })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(identity.accountId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

async function call(
  method: "GET" | "POST" | "PUT",
  url: string,
  identity: Identity,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${await token(identity)}`, ...headers },
    ...(payload !== undefined ? { payload } : {}),
  });
}

async function employeeRow(caller: Identity, employeeId: string) {
  const res = await call("GET", "/core/v1/employees?limit=100", caller);
  expect(res.statusCode).toBe(200);
  return (res.json().data as { id: string; mfa?: unknown }[]).find((employee) => employee.id === employeeId);
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-emp-mfa" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  acme = await createCompany("Acme");
  globex = await createCompany("Globex");
  krakowId = uuidv7();
  await withOrganization(db, acme.id, (tx) =>
    tx.organizationUnit.create({ data: { id: krakowId, organizationId: acme.id, name: "Kraków", type: "BRANCH" } }),
  );
  marta = await createMember(acme, "Marta");
  tomasz = await createMember(acme, "Tomasz");
  jan = await createMember(acme, "Jan", { unitId: krakowId });
  ewa = await createMember(acme, "Ewa");

  const manage = await db.permission.findUniqueOrThrow({
    where: { key: CORE_PERMISSIONS.keys["employees.manage"] },
    select: { id: true },
  });
  const roleId = uuidv7();
  await withOrganization(db, acme.id, async (tx) => {
    await tx.role.create({ data: { id: roleId, organizationId: acme.id, productId: null, name: "Kadry MFA" } });
    await tx.rolePermission.create({ data: { roleId, permissionId: manage.id } });
    await tx.roleAssignment.createMany({
      data: [
        {
          id: uuidv7(),
          organizationId: acme.id,
          accountId: marta.accountId,
          roleId,
          scopeType: "ORGANIZATION",
          grantedByAccountId: acme.accountId,
        },
        {
          id: uuidv7(),
          organizationId: acme.id,
          accountId: tomasz.accountId,
          roleId,
          scopeType: "UNIT",
          scopeId: krakowId,
          grantedByAccountId: acme.accountId,
        },
      ],
    });
  });
});

beforeEach(() => {
  clearSentMails();
});

afterAll(async () => {
  await app?.close();
  for (const company of [acme, globex]) {
    if (!company) continue;
    const ids = [company.accountId, ...company.extraAccountIds];
    await withOrganization(db, company.id, async (tx) => {
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: company.id } });
    });
    await db.authUser.deleteMany({ where: { id: { in: ids } } });
  }
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("wymóg MFA od wszystkich (PUT /core/v1/organization/mfa-requirement)", () => {
  it("zmienia tylko Owner, z wpisem w dzienniku przy realnej zmianie; dane firmy pokazują wymóg", async () => {
    const before = await call("GET", "/core/v1/organization", ewa);
    expect(before.json().data.mfaRequiredForAll).toBe(false);

    // Nawet osoba z uprawnieniami kadrowymi w całej firmie nie może
    const denied = await call("PUT", "/core/v1/organization/mfa-requirement", marta, { requiredForAll: true });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("PERMISSION_DENIED");

    const invalid = await call("PUT", "/core/v1/organization/mfa-requirement", acme, { requiredForAll: "tak" });
    expect(invalid.statusCode).toBe(422);

    const on = await call("PUT", "/core/v1/organization/mfa-requirement", acme, { requiredForAll: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().data.mfaRequiredForAll).toBe(true);
    const again = await call("PUT", "/core/v1/organization/mfa-requirement", acme, { requiredForAll: true });
    expect(again.json().data.mfaRequiredForAll).toBe(true);

    const entries = await ownerDb.auditLog.findMany({
      where: { organizationId: acme.id, action: "organization.mfa_requirement.changed" },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorAccountId: acme.accountId, metadata: { requiredForAll: true } });

    // Wymóg firmy: każdy pracownik na liście musi mieć MFA
    expect(await employeeRow(acme, ewa.employeeId)).toMatchObject({ mfa: { enabled: false, required: true } });

    const off = await call("PUT", "/core/v1/organization/mfa-requirement", acme, { requiredForAll: false });
    expect(off.json().data.mfaRequiredForAll).toBe(false);
    expect(await employeeRow(acme, ewa.employeeId)).toMatchObject({ mfa: { enabled: false, required: false } });

    // Inna firma nie widzi zmiany
    const other = await call("GET", "/core/v1/organization", globex);
    expect(other.json().data.mfaRequiredForAll).toBe(false);
  });
});

describe("stan MFA na liście pracowników (GET /core/v1/employees)", () => {
  it("pokazuje stan tylko pracownikom, którymi wywołujący może zarządzać", async () => {
    // Owner: wszyscy; Owner i kadry (uprawnienia core.* wymagają MFA) muszą mieć MFA
    expect(await employeeRow(acme, acme.employeeId)).toMatchObject({ mfa: { enabled: false, required: true } });
    expect(await employeeRow(acme, marta.employeeId)).toMatchObject({ mfa: { enabled: false, required: true } });
    expect(await employeeRow(acme, jan.employeeId)).toMatchObject({ mfa: { enabled: false, required: false } });

    // Kadry całej firmy widzą wszystkich
    expect(await employeeRow(marta, ewa.employeeId)).toMatchObject({ mfa: { enabled: false, required: false } });

    // Kadry oddziału: tylko pracownicy z Krakowa
    expect(await employeeRow(tomasz, jan.employeeId)).toMatchObject({ mfa: { enabled: false } });
    expect(await employeeRow(tomasz, ewa.employeeId)).toMatchObject({ mfa: null });

    // Zwykły pracownik nie widzi stanu MFA nikogo
    expect(await employeeRow(ewa, jan.employeeId)).toMatchObject({ mfa: null });
    expect(await employeeRow(ewa, ewa.employeeId)).toMatchObject({ mfa: null });

    // Po włączeniu metody stan się zmienia
    await db.authUser.update({ where: { id: ewa.accountId }, data: { twoFactorEnabled: true } });
    expect(await employeeRow(acme, ewa.employeeId)).toMatchObject({ mfa: { enabled: true, required: false } });
    await db.authUser.update({ where: { id: ewa.accountId }, data: { twoFactorEnabled: false } });
  });
});

describe("reset MFA pracownika (POST /core/v1/employees/{employeeId}/mfa/reset)", () => {
  it("usuwa metody, kody, zaufane urządzenia, sesje i tokeny; zapisuje dziennik i wysyła e-mail", async () => {
    const { sessionId } = await giveFullMfa(jan);
    const other = await giveFullMfa(ewa);
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const clientId = `mfa-reset-${uuidv7()}`;
    await db.authOAuthClient.create({
      data: { id: uuidv7(), clientId, name: "Test MFA", redirectUris: ["http://localhost:3300/cb"] },
    });
    await db.authOAuthRefreshToken.create({
      data: {
        id: uuidv7(),
        token: `rt-${uuidv7()}`,
        clientId,
        sessionId,
        userId: jan.accountId,
        expiresAt: future,
        scopes: ["openid", "offline_access"],
        referenceId: "mfa",
      },
    });

    try {
      const res = await call("POST", `/core/v1/employees/${jan.employeeId}/mfa/reset`, tomasz);
      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({
        id: jan.employeeId,
        accountId: jan.accountId,
        mfa: { enabled: false, required: false },
      });

      const userId = jan.accountId;
      expect(await db.authTwoFactor.count({ where: { userId } })).toBe(0);
      expect(await db.authPasskey.count({ where: { userId } })).toBe(0);
      expect(
        await db.authVerification.count({
          where: { value: userId, identifier: { startsWith: TRUSTED_DEVICE_IDENTIFIER_PREFIX } },
        }),
      ).toBe(0);
      expect((await db.authUser.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(false);
      expect(await db.authSession.count({ where: { userId } })).toBe(0);
      expect(await db.authOAuthRefreshToken.count({ where: { userId } })).toBe(0);

      // Ewy reset nie dotyczy
      expect(await db.authPasskey.count({ where: { userId: ewa.accountId } })).toBe(2);
      expect(await db.authSession.count({ where: { id: other.sessionId } })).toBe(1);

      const entry = await ownerDb.auditLog.findFirstOrThrow({
        where: { organizationId: acme.id, action: "account.mfa.reset", resourceId: userId },
      });
      expect(entry).toMatchObject({
        actorAccountId: tomasz.accountId,
        metadata: {
          employeeId: jan.employeeId,
          removedTotp: true,
          removedPasskeys: 2,
          forgottenTrustedDevices: 1,
          revokedSessions: 1,
          revokedOAuthRefreshes: 1,
        },
      });

      const mails = sentMails().filter((mail) => mail.to === jan.email);
      expect(mails).toHaveLength(1);
      expect(mails[0]!.subject).toBe("Zresetowano drugi składnik logowania na koncie Monorise");
      expect(mails[0]!.text).toContain("Administrator firmy Acme zresetował drugi składnik");
    } finally {
      await db.authOAuthClient.deleteMany({ where: { clientId } });
    }
  });

  it("odmawia bez uprawnienia w zakresie osoby, sobie, Ownerowi i kontom bez MFA do zresetowania", async () => {
    const reset = (target: Identity, caller: Identity) =>
      call("POST", `/core/v1/employees/${target.employeeId}/mfa/reset`, caller);

    // Kadry oddziału nie mogą resetować osoby spoza oddziału; zwykły pracownik nikogo
    const outside = await reset(ewa, tomasz);
    expect(outside.statusCode).toBe(403);
    expect(outside.json().error.code).toBe("PERMISSION_DENIED");
    expect((await reset(jan, ewa)).statusCode).toBe(403);

    // Owner firmy i własne konto: 409
    const owner = await reset(acme, marta);
    expect(owner.statusCode).toBe(409);
    expect(owner.json().error.message).toContain("Ownera");
    const self = await reset(marta, marta);
    expect(self.statusCode).toBe(409);
    expect(self.json().error.message).toContain("własnego");

    // Zaproszone konto i pracownik bez konta: 409
    const invited = await createMember(acme, "Zofia", { status: "INVITED" });
    expect((await reset(invited, acme)).statusCode).toBe(409);
    const noAccountId = uuidv7();
    await withOrganization(db, acme.id, (tx) =>
      tx.employee.create({ data: { id: noAccountId, organizationId: acme.id, firstName: "Bez", lastName: "Konta" } }),
    );
    const noAccount = await call("POST", `/core/v1/employees/${noAccountId}/mfa/reset`, acme);
    expect(noAccount.statusCode).toBe(409);

    // Pracownik innej firmy: 404 (RLS)
    expect((await reset(globex, acme)).statusCode).toBe(404);
    expect(sentMails()).toHaveLength(0);
  });

  it("z Idempotency-Key powtórka zwraca zapisaną odpowiedź bez drugiego e-maila", async () => {
    const piotr = await createMember(acme, "Piotr");
    await giveFullMfa(piotr);
    const headers = { [IDEMPOTENCY_KEY_HEADER]: uuidv7() };
    const url = `/core/v1/employees/${piotr.employeeId}/mfa/reset`;
    const first = await call("POST", url, marta, undefined, headers);
    expect(first.statusCode).toBe(200);
    const replay = await call("POST", url, marta, undefined, headers);
    expect(replay.statusCode).toBe(200);
    expect(replay.headers[IDEMPOTENCY_REPLAYED_HEADER.toLowerCase()]).toBe("true");
    expect(replay.json().data).toEqual(first.json().data);
    expect(sentMails().filter((mail) => mail.to === piotr.email)).toHaveLength(1);
    expect(
      await ownerDb.auditLog.count({
        where: { organizationId: acme.id, action: "account.mfa.reset", resourceId: piotr.accountId },
      }),
    ).toBe(1);
  });
});
