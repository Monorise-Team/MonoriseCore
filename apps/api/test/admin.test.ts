import { DIRECTORY_READ_SCOPE, type AuditLogEntry, type SupportAccessGrant } from "@core/contracts";
import {
  ADMIN_API_PREFIX,
  ADMIN_CLIENT_ID,
  type AdminOrganization,
  type AdminSupportAccessGrant,
  type EmergencyAccessRequest,
} from "@core/contracts/admin";
import { createDb, redeemSupportTicket, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_ROUTE_LIST } from "../src/admin/routes.js";
import { buildServer, requestLogSerializer } from "../src/server.js";
import {
  createMachineTokenVerifier,
  createOperatorTokenVerifier,
  createTokenVerifier,
  resolveOperatorAuthConfig,
} from "../src/tokens.js";

/** Wejście administracyjne dla operatorów Monorise (ADR-0025, ADR-0040, ADR-0119, MonoriseCore#232). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const OPERATOR_ISSUER = "http://operators.localhost:3110";
const OPERATOR_AUDIENCE = `${AUDIENCE}${ADMIN_API_PREFIX}`;
const HOUR = 60 * 60 * 1000;
const REASON = "Awaria bazy TimoTime z utratą danych";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

interface Operator {
  id: string;
  name: string;
}
interface Company {
  id: string;
  name: string;
  domain: string;
  ownerId: string;
  employeeId: string;
}

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const ola: Operator = { id: uuidv7(), name: "Ola Operator" };
const piotr: Operator = { id: uuidv7(), name: "Piotr Operator" };
const time = { id: uuidv7(), key: `admt${suffix}`, name: "TimoTime" };
const tasks = { id: uuidv7(), key: `admk${suffix}`, name: "KivoTasks" };

let customerKey: CryptoKey;
let operatorKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acme: Company;
let globex: Company;
const companies: Company[] = [];

async function createCompany(name: string, products: { id: string }[]): Promise<Company> {
  const id = uuidv7();
  const ownerId = uuidv7();
  const employeeId = uuidv7();
  const domain = `${name.toLowerCase()}-${suffix}.test`;
  const email = `anna@${domain}`;
  await db.authUser.create({ data: { id: ownerId, name: "Anna Kowalska", email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
    await tx.organization.create({
      data: { id, name: `${name} ${suffix}`, createdVia: "SELF_SIGNUP", status: "ACTIVE" },
    });
    await tx.organizationDomain.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        domain,
        status: "VERIFIED",
        isPrimary: true,
        verificationMethod: "DNS_TXT",
        verifiedAt: new Date(),
      },
    });
    await tx.employee.create({
      data: { id: employeeId, organizationId: id, firstName: "Anna", lastName: "Kowalska", workEmail: email },
    });
    await tx.account.create({
      data: { id: ownerId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: ownerId } });
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    for (const { id: productId } of products) {
      await tx.entitlement.create({
        data: {
          id: uuidv7(),
          organizationId: id,
          productId,
          sourceType: "MANUAL",
          status: "ACTIVE",
          startsAt: new Date(Date.now() - 48 * HOUR),
        },
      });
    }
  });
  const company = { id, name: `${name} ${suffix}`, domain, ownerId, employeeId };
  companies.push(company);
  return company;
}

const inCompany = <T>(company: Company, run: Parameters<typeof withOrganization<T>>[2]) =>
  withOrganization(db, company.id, run);

interface TokenOptions {
  key?: CryptoKey;
  issuer?: string;
  audience?: string;
  subject?: string;
  expiresAt?: number;
}

const sign = (claims: Record<string, unknown>, options: TokenOptions = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(options.issuer ?? OPERATOR_ISSUER)
    .setAudience(options.audience ?? OPERATOR_AUDIENCE)
    .setSubject(options.subject ?? ola.id)
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? "5m")
    .sign(options.key ?? operatorKey);

const operatorClaims = (operator: Operator) => ({ azp: ADMIN_CLIENT_ID, operator_name: operator.name });
const ownerToken = (company: Company, options: TokenOptions = {}) =>
  sign(
    { org_id: company.id, employee_id: company.employeeId, authz_rev: 0, amr: ["pwd"], mfa: true },
    { key: customerKey, issuer: ISSUER, audience: AUDIENCE, subject: company.ownerId, ...options },
  );

type Method = "GET" | "POST" | "DELETE";

const inject = (
  token: string,
  method: Method,
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...headers },
    ...(payload ? { payload } : {}),
  });

/** Żądanie operatora z MonoriseAdmin. */
const admin = async (
  operator: Operator,
  method: Method,
  path: string,
  payload?: Record<string, unknown>,
  headers?: Record<string, string>,
) =>
  inject(
    await sign(operatorClaims(operator), { subject: operator.id }),
    method,
    `${ADMIN_API_PREFIX}${path}`,
    payload,
    headers,
  );

/** Żądanie Ownera w Portalu. */
const owner = async (company: Company, method: Method, path: string, payload?: Record<string, unknown>) =>
  inject(await ownerToken(company), method, `/core/v1${path}`, payload);

async function consent(company: Company, products = [time.key]) {
  const response = await owner(company, "POST", "/support-access", { products });
  expect(response.statusCode).toBe(201);
  return response.json().data as SupportAccessGrant;
}

async function requestEmergency(company: Company, payload: Record<string, unknown> = {}) {
  const response = await admin(ola, "POST", `/organizations/${company.id}/emergency-access`, {
    products: [time.key],
    durationHours: 4,
    reason: REASON,
    ...payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json().data as EmergencyAccessRequest;
}

const decide = (operator: Operator, company: Company, requestId: string, decision: "approve" | "reject") =>
  admin(operator, "POST", `/organizations/${company.id}/emergency-access/${requestId}/${decision}`);

const enter = (operator: Operator, company: Company, grantId: string, product = time.key) =>
  admin(operator, "POST", `/organizations/${company.id}/support-access/${grantId}/entries`, { product });

const auditOf = async (company: Company) =>
  (await owner(company, "GET", "/audit-log?limit=100")).json().data as AuditLogEntry[];

const mailsTo = (company: Company, title: string) =>
  inCompany(company, (tx) =>
    tx.notification.findMany({ where: { title: { startsWith: title } }, include: { mailOutbox: true } }),
  );

const setStatus = (company: Company, status: "ACTIVE" | "SUSPENDED") =>
  inCompany(company, (tx) => tx.organization.update({ where: { id: company.id }, data: { status } }));

/** Wszystkie strony listy, bo inne testy też zakładają firmy. */
async function allPages<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `limit=100${cursor ? `&cursor=${cursor}` : ""}`;
    const response = await admin(ola, "GET", `${path}${path.includes("?") ? "&" : "?"}${query}`);
    expect(response.statusCode).toBe(200);
    items.push(...(response.json().data as T[]));
    cursor = response.json().meta.nextCursor as string | null;
  } while (cursor);
  return items;
}

beforeAll(async () => {
  const [customer, operators] = await Promise.all([
    generateKeyPair("EdDSA", { crv: "Ed25519" }),
    generateKeyPair("EdDSA", { crv: "Ed25519" }),
  ]);
  customerKey = customer.privateKey;
  operatorKey = operators.privateKey;
  const keysOf = async (key: CryptoKey) =>
    createLocalJWKSet({ keys: [{ ...(await exportJWK(key)), alg: "EdDSA", kid: "test-admin" }] });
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
  for (const { id, key, name } of [time, tasks]) {
    await db.product.create({ data: { id, key, name, registrationClientId: `${key}-web` } });
  }
  acme = await createCompany("Acme", [time, tasks]);
  globex = await createCompany("Globex", [time]);
});

afterAll(async () => {
  await app?.close();
  for (const { id } of companies) {
    await withOrganization(ownerDb, id, (tx) => tx.organization.deleteMany({ where: { id } }));
  }
  await db.authUser.deleteMany({ where: { id: { in: companies.map(({ ownerId }) => ownerId) } } });
  await ownerDb.product.deleteMany({ where: { id: { in: [time.id, tasks.id] } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("kto wchodzi (ADR-0025)", () => {
  it("token klienta, produktu i niepełny token operatora nie otwierają żadnej trasy", async () => {
    const claims = operatorClaims(ola);
    const machineClaims = { client_id: ADMIN_CLIENT_ID, azp: ADMIN_CLIENT_ID, scope: DIRECTORY_READ_SCOPE };
    const customer = { key: customerKey, issuer: ISSUER, audience: AUDIENCE };
    const refused = {
      "bez tokenu": "",
      Owner: await ownerToken(acme),
      "Owner z odbiorcą operatorów": await ownerToken(acme, { audience: OPERATOR_AUDIENCE, issuer: OPERATOR_ISSUER }),
      "serwer produktu": await sign(machineClaims, { ...customer, subject: ADMIN_CLIENT_ID }),
      "klucz logowania klientów": await sign(claims, { key: customerKey }),
      "inny wystawca": await sign(claims, { issuer: ISSUER }),
      "inny odbiorca": await sign(claims, { audience: AUDIENCE }),
      "inny klient": await sign({ ...claims, azp: "portal-web" }),
      "z firmą": await sign({ ...claims, org_id: acme.id }),
      "bez nazwiska": await sign({ azp: ADMIN_CLIENT_ID }),
      "po terminie": await sign(claims, { expiresAt: Math.floor(Date.now() / 1000) - 60 }),
    };
    for (const { method, path } of ADMIN_ROUTE_LIST) {
      const url = path.replace(/\{organizationId\}/, acme.id).replace(/\{[^}]+\}/g, uuidv7());
      for (const [name, token] of Object.entries(refused)) {
        const response = await inject(token, method as Method, url);
        expect(response.statusCode, `${name}: ${method} ${path}`).toBe(401);
      }
    }
  });

  it("token operatora nie działa w zwykłym Core API", async () => {
    const token = await sign(operatorClaims(ola));
    for (const path of ["/me", "/employees", "/support-access", `/products/${time.key}/directory/organization`]) {
      expect((await inject(token, "GET", `/core/v1${path}`)).statusCode).toBe(401);
    }
  });

  it("ustawienia są wszystkie albo żadne, a logi nie mają wyszukiwanych słów", () => {
    const env = {
      CORE_OPERATOR_AUTH_ISSUER: OPERATOR_ISSUER,
      CORE_OPERATOR_AUTH_JWKS_URL: `${OPERATOR_ISSUER}/api/auth/jwks`,
      CORE_ADMIN_API_AUDIENCE: OPERATOR_AUDIENCE,
    };
    expect(resolveOperatorAuthConfig({})).toBeNull();
    expect(resolveOperatorAuthConfig(env)).toEqual({
      issuer: OPERATOR_ISSUER,
      jwksUrl: `${OPERATOR_ISSUER}/api/auth/jwks`,
      audience: OPERATOR_AUDIENCE,
    });
    expect(() => resolveOperatorAuthConfig({ ...env, CORE_ADMIN_API_AUDIENCE: " " })).toThrow(/wszystkie zmienne/);
    expect(requestLogSerializer({ url: `${ADMIN_API_PREFIX}/organizations?search=Kowalska` }).url).toBe(
      `${ADMIN_API_PREFIX}/organizations`,
    );
  });
});

describe("firmy (ADR-0040)", () => {
  it("szuka po nazwie i domenie i stronicuje listę", async () => {
    const both = await admin(ola, "GET", `/organizations?search=${suffix.toUpperCase()}&limit=1`);
    expect(both.statusCode).toBe(200);
    expect(both.json().data).toHaveLength(1);
    const next = await admin(
      ola,
      "GET",
      `/organizations?search=${suffix}&limit=1&cursor=${both.json().meta.nextCursor}`,
    );
    expect(next.json().meta.nextCursor).toBeNull();
    expect([...both.json().data, ...next.json().data].map(({ id }: AdminOrganization) => id)).toEqual([
      globex.id,
      acme.id,
    ]);

    const byDomain = await admin(ola, "GET", `/organizations?search=acme-${suffix}.test`);
    expect(byDomain.json().data).toEqual([
      {
        id: acme.id,
        name: acme.name,
        status: "ACTIVE",
        primaryDomain: acme.domain,
        activeAccounts: 1,
        products: [
          { key: tasks.key, name: "KivoTasks" },
          { key: time.key, name: "TimoTime" },
        ],
        createdAt: expect.any(String),
      },
    ]);
    // Znaki wzorca LIKE nie są specjalne
    expect((await admin(ola, "GET", `/organizations?search=${encodeURIComponent(`%${suffix}`)}`)).json().data).toEqual(
      [],
    );
  });

  it("pokazuje Ownera, domeny i stan MFA, a nieznanej firmy nie zna", async () => {
    const response = await admin(ola, "GET", `/organizations/${acme.id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      id: acme.id,
      domains: [{ domain: acme.domain, status: "VERIFIED", isPrimary: true }],
      owner: {
        accountId: acme.ownerId,
        name: "Anna Kowalska",
        email: `anna@${acme.domain}`,
        status: "ACTIVE",
        mfaEnabled: false,
        lastLoginAt: null,
      },
      deletionScheduledAt: null,
    });
    for (const path of ["", "/support-access"]) {
      expect((await admin(ola, "GET", `/organizations/${uuidv7()}${path}`)).statusCode).toBe(404);
    }
  });
});

describe("zgody Ownerów", () => {
  it("lista działających zgód obejmuje wszystkie firmy, a operator kończy dostęp przed terminem", async () => {
    const [first, second] = [await consent(acme), await consent(globex)];
    const active = await allPages<AdminSupportAccessGrant>("/support-access");
    expect(active.find(({ id }) => id === first.id)).toEqual({
      ...first,
      organization: { id: acme.id, name: acme.name },
    });
    expect(active.find(({ id }) => id === second.id)?.organization.id).toBe(globex.id);

    const { ticket } = (await enter(ola, acme, first.id)).json().data as { ticket: string };
    const { userId } = (await redeemSupportTicket(db, ticket))!;
    const path = `/organizations/${acme.id}/support-access/${first.id}`;
    expect((await admin(piotr, "DELETE", `/organizations/${globex.id}/support-access/${first.id}`)).statusCode).toBe(
      404,
    );
    expect((await admin(piotr, "DELETE", path)).statusCode).toBe(204);
    expect((await admin(piotr, "DELETE", path)).statusCode).toBe(409);
    expect(await db.authUser.count({ where: { id: userId } })).toBe(0);

    const ended = { id: first.id, status: "REVOKED", revokedBy: null, revokedByOperator: "Piotr Operator" };
    expect((await admin(ola, "GET", `/organizations/${acme.id}/support-access`)).json().data[0]).toMatchObject(ended);
    expect((await owner(acme, "GET", "/support-access")).json().data[0]).toMatchObject(ended);
    expect((await auditOf(acme))[0]).toMatchObject({
      actorType: "OPERATOR",
      actorDisplayName: "Piotr Operator",
      action: "support_access.revoked",
      supportAccessGrantId: first.id,
    });
    const after = await allPages<AdminSupportAccessGrant>("/support-access");
    expect(after.some(({ id }) => id === first.id)).toBe(false);
    expect(after.some(({ id }) => id === second.id)).toBe(true);
  });
});

describe("dostęp awaryjny (ADR-0119)", () => {
  it("działa dopiero po zatwierdzeniu przez drugą osobę, a Owner od razu dostaje e-mail z powodem", async () => {
    const request = await requestEmergency(acme);
    expect(request).toMatchObject({
      status: "PENDING",
      organization: { id: acme.id, name: acme.name },
      products: [{ key: time.key, name: "TimoTime" }],
      requestedBy: { operatorId: ola.id, name: ola.name },
      decidedBy: null,
      grantId: null,
    });
    const grantsBefore = await inCompany(acme, (tx) => tx.supportAccessGrant.count({ where: { kind: "EMERGENCY" } }));
    expect(grantsBefore).toBe(0);
    const title = "Zespół Monorise uruchomił dostęp awaryjny";
    expect(await mailsTo(acme, title)).toEqual([]);

    // Własnej prośby nie da się zatwierdzić, a firma w ścieżce musi się zgadzać
    expect((await decide(ola, acme, request.id, "approve")).statusCode).toBe(403);
    expect((await decide(piotr, globex, request.id, "approve")).statusCode).toBe(404);
    const pending = await allPages<EmergencyAccessRequest>("/emergency-access?pending=true");
    expect(pending.find(({ id }) => id === request.id)).toEqual(request);

    const both = await Promise.all([
      decide(piotr, acme, request.id, "approve"),
      decide(piotr, acme, request.id, "approve"),
    ]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const approved = both.find(({ statusCode }) => statusCode === 200)!.json().data as EmergencyAccessRequest;
    expect(approved).toMatchObject({ status: "APPROVED", decidedBy: { operatorId: piotr.id, name: piotr.name } });
    const grantId = approved.grantId!;

    const grant = ((await owner(acme, "GET", "/support-access")).json().data as SupportAccessGrant[]).find(
      ({ id }) => id === grantId,
    )!;
    expect(grant).toMatchObject({
      kind: "EMERGENCY",
      status: "ACTIVE",
      reason: REASON,
      grantedBy: null,
      emergency: { requestedBy: ola.name, approvedBy: piotr.name },
      products: [{ key: time.key }],
    });
    expect(Date.parse(grant.expiresAt) - Date.parse(grant.startsAt)).toBe(4 * HOUR);

    const [mail, ...rest] = await mailsTo(acme, title);
    expect(rest).toEqual([]);
    expect(mail).toMatchObject({ category: "security", recipientAccountId: acme.ownerId });
    expect(mail!.mailOutbox).toHaveLength(1);
    for (const text of [REASON, ola.name, piotr.name, "bez Twojej zgody"]) expect(mail!.body).toContain(text);

    const audit = await auditOf(acme);
    expect(audit[0]).toMatchObject({
      actorType: "OPERATOR",
      actorDisplayName: piotr.name,
      action: "support_access.emergency_granted",
      supportAccessGrantId: grantId,
      metadata: { products: [time.key], reason: REASON, expiresAt: grant.expiresAt },
    });
    expect(audit.find(({ resourceId }) => resourceId === request.id)).toMatchObject({
      actorDisplayName: ola.name,
      action: "support_access.emergency_requested",
      metadata: { reason: REASON },
    });

    // Wejście tylko do aplikacji z prośby, a e-mail o nim nie obiecuje odwołania
    expect((await enter(ola, acme, grantId, tasks.key)).statusCode).toBe(422);
    expect((await enter(ola, acme, grantId)).statusCode).toBe(201);
    const [entryMail] = await inCompany(acme, (tx) =>
      tx.notification.findMany({
        where: { title: { startsWith: "Zespół Monorise wszedł" } },
        orderBy: { id: "desc" },
        take: 1,
      }),
    );
    expect(entryMail!.body).toContain("awaryjnego");
    expect(entryMail!.body).not.toContain("odwołać");

    // Owner nie może go odwołać, za to operator kończy go po pracy
    const refused = await owner(acme, "DELETE", `/support-access/${grantId}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toContain("Dostępu awaryjnego nie można odwołać");
    expect((await admin(ola, "DELETE", `/organizations/${acme.id}/support-access/${grantId}`)).statusCode).toBe(204);
    expect((await enter(ola, acme, grantId)).statusCode).toBe(409);
  });

  it("odrzucona i wygasła prośba nie da się zatwierdzić, a odrzucić może też osoba, która prosi", async () => {
    const rejected = await requestEmergency(acme);
    const response = await decide(ola, acme, rejected.id, "reject");
    expect(response.json().data).toMatchObject({ status: "REJECTED", decidedBy: { name: ola.name }, grantId: null });
    expect((await decide(piotr, acme, rejected.id, "approve")).statusCode).toBe(409);
    expect((await auditOf(acme))[0]).toMatchObject({
      action: "support_access.emergency_rejected",
      resourceId: rejected.id,
    });

    const late = await requestEmergency(acme);
    await withOrganization(
      ownerDb,
      acme.id,
      (tx) => tx.$executeRaw`
        UPDATE "public"."emergency_access_requests"
        SET "createdAt" = now() - interval '25 hours', "expiresAt" = now() - interval '1 hour'
        WHERE "id" = ${late.id}::uuid`,
    );
    for (const decision of ["approve", "reject"] as const) {
      expect((await decide(piotr, acme, late.id, decision)).statusCode).toBe(409);
    }
    const listed = await allPages<EmergencyAccessRequest>("/emergency-access");
    expect(listed.find(({ id }) => id === late.id)?.status).toBe("EXPIRED");
    const pending = await allPages<EmergencyAccessRequest>("/emergency-access?pending=true");
    expect(pending.some(({ id }) => id === late.id || id === rejected.id)).toBe(false);
  });

  it("zatwierdzenie sprawdza jeszcze raz stan firmy i jej aplikacje", async () => {
    const initech = await createCompany("Initech", [time]);
    const request = await requestEmergency(initech);
    await setStatus(initech, "SUSPENDED");
    expect((await decide(piotr, initech, request.id, "approve")).statusCode).toBe(409);
    expect(
      (
        await admin(ola, "POST", `/organizations/${initech.id}/emergency-access`, {
          products: [time.key],
          durationHours: 4,
          reason: REASON,
        })
      ).statusCode,
    ).toBe(409);
    await setStatus(initech, "ACTIVE");
    await inCompany(initech, async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
      await tx.entitlement.updateMany({ data: { endsAt: new Date(Date.now() - HOUR) } });
    });
    expect((await decide(piotr, initech, request.id, "approve")).statusCode).toBe(409);
    expect(await inCompany(initech, (tx) => tx.supportAccessGrant.count())).toBe(0);
  });

  it.each([
    ["ponad 24 godziny", { durationHours: 25 }],
    ["bez powodu", { reason: undefined }],
    ["za krótki powód", { reason: "awaria   " }],
    ["aplikacja bez dostępu firmy", { products: [tasks.key] }],
    ["operator w treści", { requestedBy: piotr.id }],
  ])("odrzuca prośbę: %s", async (_name, payload) => {
    const response = await admin(ola, "POST", `/organizations/${globex.id}/emergency-access`, {
      products: [time.key],
      durationHours: 4,
      reason: REASON,
      ...payload,
    });
    expect(response.statusCode).toBe(422);
  });

  it("powtórzone żądanie z tym samym kluczem nie tworzy drugiej prośby, a klucz należy do operatora", async () => {
    const path = `/organizations/${globex.id}/emergency-access`;
    const payload = { products: [time.key], durationHours: 1, reason: REASON };
    const headers = { "idempotency-key": `awaria-${suffix}` };
    const first = await admin(ola, "POST", path, payload, headers);
    const again = await admin(ola, "POST", path, payload, headers);
    const other = await admin(piotr, "POST", path, payload, headers);
    expect(again.headers["idempotency-replayed"]).toBe("true");
    expect(again.json().data.id).toBe(first.json().data.id);
    expect(other.json().data.id).not.toBe(first.json().data.id);
  });
});

describe("reset MFA Ownera (ADR-0117)", () => {
  const reset = (company: Company, ownerAccountId: string) =>
    admin(ola, "POST", `/organizations/${company.id}/owner/mfa-reset`, {
      ownerAccountId,
      identityCheck: "Rozmowa wideo i potwierdzenie z adresu firmy",
    });

  it("usuwa drugi składnik i sesje, zostawia wpis i wysyła e-mail", async () => {
    const userId = globex.ownerId;
    await db.authTwoFactor.create({
      data: { id: uuidv7(), userId, secret: "zaszyfrowany", backupCodes: "zaszyfrowane", verified: true },
    });
    await db.authUser.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
    await db.authSession.create({
      data: { id: uuidv7(), userId, token: `sess-${uuidv7()}`, expiresAt: new Date(Date.now() + HOUR), mfa: true },
    });
    expect((await admin(ola, "GET", `/organizations/${globex.id}`)).json().data.owner.mfaEnabled).toBe(true);

    const response = await reset(globex, userId);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({
      accountId: userId,
      removedTotp: true,
      removedPasskeys: 0,
      revokedSessions: 1,
    });
    expect((await admin(ola, "GET", `/organizations/${globex.id}`)).json().data.owner.mfaEnabled).toBe(false);
    expect((await auditOf(globex)).find(({ action }) => action === "account.mfa.owner_reset")).toMatchObject({
      actorType: "OPERATOR",
      actorDisplayName: ola.name,
      actionLabel: "Zespół Monorise zresetował MFA Ownera",
      resourceId: userId,
      metadata: { identityCheck: "Rozmowa wideo i potwierdzenie z adresu firmy", removedTotp: true },
    });
    const [mail] = await mailsTo(globex, "Zespół Monorise zresetował drugi składnik");
    expect(mail).toMatchObject({ category: "security", recipientAccountId: userId });
  });

  it("nie dotyka innej osoby ani wstrzymanej firmy", async () => {
    // Ownerem jest już ktoś inny niż osoba, której tożsamość sprawdzono
    expect((await reset(globex, acme.ownerId)).statusCode).toBe(409);
    expect((await reset(acme, globex.ownerId)).statusCode).toBe(409);
    await db.authUser.update({ where: { id: globex.ownerId }, data: { twoFactorEnabled: true } });
    await setStatus(globex, "SUSPENDED");
    try {
      expect((await reset(globex, globex.ownerId)).statusCode).toBe(409);
      const user = await db.authUser.findUniqueOrThrow({ where: { id: globex.ownerId } });
      expect(user.twoFactorEnabled).toBe(true);
    } finally {
      await setStatus(globex, "ACTIVE");
    }
  });
});
