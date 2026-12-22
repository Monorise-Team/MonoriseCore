import {
  AUDIT_WRITE_SCOPE,
  CORE_EVENT_CATALOG,
  EVENTS_PUBLISH_SCOPE,
  EVENTS_READ_SCOPE,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  MAX_PRODUCT_EVENT_DATA_BYTES,
  organizationEmployeeAnonymized,
  organizationUpdated,
  ProductEvent,
  type AuditLogEntry,
} from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { endEntitlement, grantEntitlement } from "../src/entitlements.js";
import { publishAllPendingEvents } from "../src/event-feed.js";
import { emitCoreEvent } from "../src/outbox.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const DAY_MS = 24 * 60 * 60 * 1000;

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);

interface Company {
  id: string;
  accountId: string;
  employeeId: string;
}

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let acme: Company;
let globex: Company;
let initech: Company;
let consumerProductId: string;

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
// Produkt publikujący (jak HiraHR) i produkt czytający kanał (jak TimoTime)
const publisherKey = `hr${suffix}`;
const consumerKey = `tt${suffix}`;
const publisherClient = `${publisherKey}-web`;
const consumerClient = `${consumerKey}-web`;

async function createCompany(name: string): Promise<Company> {
  const id = uuidv7();
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `anna@${id.slice(-8)}-${name.toLowerCase()}.test`;
  await db.authUser.create({ data: { id: accountId, name: `Anna ${name}`, email, emailVerified: true } });
  await withOrganization(db, id, async (tx) => {
    await tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } });
    await tx.employee.create({ data: { id: employeeId, organizationId: id, firstName: "Anna", lastName: name } });
    await tx.account.create({
      data: { id: accountId, organizationId: id, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.organization.update({ where: { id }, data: { ownerAccountId: accountId } });
  });
  return { id, accountId, employeeId };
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

function productEvent(company: Company, overrides: Record<string, unknown> = {}) {
  return {
    id: uuidv7(),
    organizationId: company.id,
    type: `${publisherKey}.absence.approved`,
    version: 1,
    resourceType: "absence",
    resourceId: uuidv7(),
    resourceVersion: 1,
    occurredAt: new Date().toISOString(),
    data: { employeeId: company.employeeId, from: "2026-12-07", to: "2026-12-11" },
    ...overrides,
  };
}

async function publish(events: unknown[], bearer?: string, product = publisherKey) {
  return app.inject({
    method: "POST",
    url: `/core/v1/products/${product}/events`,
    headers: { authorization: `Bearer ${bearer ?? (await machineToken(publisherClient, EVENTS_PUBLISH_SCOPE))}` },
    payload: { events },
  });
}

async function writeAudit(
  organizationId: string,
  body: Record<string, unknown>,
  options: { bearer?: string; idempotencyKey?: string } = {},
) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.bearer ?? (await machineToken(publisherClient, AUDIT_WRITE_SCOPE))}`,
  };
  if (options.idempotencyKey) headers[IDEMPOTENCY_KEY_HEADER] = options.idempotencyKey;
  return app.inject({
    method: "POST",
    url: `/core/v1/organizations/${organizationId}/audit-log`,
    headers,
    payload: body,
  });
}

/** Cały kanał produktu od początku (nowe produkty widzą tylko firmy z tego testu). */
async function feedOf(client: string, product: string): Promise<ProductEvent[]> {
  const items: ProductEvent[] = [];
  let cursor = "0";
  for (;;) {
    const response = await app.inject({
      method: "GET",
      url: `/core/v1/products/${product}/events?cursor=${cursor}&limit=500`,
      headers: { authorization: `Bearer ${await machineToken(client, EVENTS_READ_SCOPE)}` },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    items.push(...body.data.map((item: unknown) => ProductEvent.parse(item)));
    if (!body.meta.nextCursor) return items;
    cursor = body.meta.nextCursor;
  }
}

async function consumerFeed() {
  await publishAllPendingEvents(db);
  return feedOf(consumerClient, consumerKey);
}

async function asOwner(company: Company, method: "PATCH" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) {
  const response = await app.inject({
    method,
    url: `/core/v1${url}`,
    headers: { authorization: `Bearer ${await ownerToken(company)}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json().data;
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);
  await registerCoreRoleTemplates(db);

  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-product-events" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  await db.product.create({
    data: { id: uuidv7(), key: publisherKey, name: "Kadry testowe", registrationClientId: publisherClient },
  });
  consumerProductId = uuidv7();
  await db.product.create({
    data: { id: consumerProductId, key: consumerKey, name: "Czas testowy", registrationClientId: consumerClient },
  });

  acme = await createCompany("Acme");
  globex = await createCompany("Globex");
  initech = await createCompany("Initech");
  // Acme ma oba produkty, Globex tylko produkt czytający, Initech oba (do testów końca dostępu i kolizji id)
  for (const [company, products] of [
    [acme, [publisherKey, consumerKey]],
    [globex, [consumerKey]],
    [initech, [publisherKey, consumerKey]],
  ] as const) {
    for (const product of products) await grantEntitlement(db, { organization: company.id, product });
  }
});

afterAll(async () => {
  await app?.close();
  for (const company of [acme, globex, initech]) {
    if (!company) continue;
    await withOrganization(db, company.id, (tx) => tx.organization.delete({ where: { id: company.id } }));
    await db.authUser.deleteMany({ where: { id: company.accountId } });
  }
  await db.$disconnect();
});

describe("Zdarzenia produktów w kanale Core (ADR-0105, MonoriseCore#113)", () => {
  it("przyjmuje zdarzenie, dostarcza je innym produktom ze źródłem i nie odsyła nadawcy", async () => {
    const event = productEvent(acme);
    const response = await publish([event]);
    expect(response.statusCode, response.body).toBe(202);
    expect(response.json().data).toEqual({ accepted: 1, duplicates: 0 });

    const delivered = (await consumerFeed()).find((item) => item.id === event.id);
    expect(delivered).toMatchObject({
      source: publisherKey,
      type: event.type,
      organizationId: acme.id,
      resourceType: "absence",
      resourceId: event.resourceId,
      resourceVersion: 1,
      data: event.data,
    });

    const own = await feedOf(publisherClient, publisherKey);
    expect(own.find((item) => item.id === event.id)).toBeUndefined();
  });

  it("traktuje ponowną wysyłkę tej samej treści jako duplikat, a innej treści jako konflikt", async () => {
    const event = productEvent(acme);
    expect((await publish([event])).json().data).toEqual({ accepted: 1, duplicates: 0 });

    const fresh = productEvent(acme);
    const again = await publish([event, fresh]);
    expect(again.statusCode).toBe(202);
    expect(again.json().data).toEqual({ accepted: 1, duplicates: 1 });

    // Ta sama chwila zapisana inaczej to nadal ta sama treść
    const sameInstant = { ...event, occurredAt: event.occurredAt.replace("Z", "+00:00") };
    expect((await publish([sameInstant])).json().data).toEqual({ accepted: 0, duplicates: 1 });

    const changed = await publish([{ ...event, data: { ...event.data, to: "2026-12-12" } }]);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error.code).toBe("CONFLICT");

    // Identyfikator zajęty w innej firmie (niewidoczny przez RLS) też jest konfliktem
    const crossCompany = await publish([{ ...event, organizationId: initech.id }]);
    expect(crossCompany.statusCode).toBe(409);
  });

  it("równoległe wysłanie tego samego zdarzenia zapisuje je raz, a drugie liczy jako duplikat", async () => {
    const event = productEvent(acme);
    const responses = await Promise.all([publish([event]), publish([event]), publish([event])]);
    expect(responses.map((response) => response.statusCode)).toEqual([202, 202, 202]);
    const totals = responses.map((response) => response.json().data as { accepted: number; duplicates: number });
    expect(totals.reduce((sum, item) => sum + item.accepted, 0)).toBe(1);
    expect(totals.reduce((sum, item) => sum + item.duplicates, 0)).toBe(2);
  });

  it("odrzuca obcy prefiks typu, powtórzony identyfikator i za duże dane", async () => {
    const wrongPrefix = await publish([productEvent(acme, { type: `${consumerKey}.entry.created` })]);
    expect(wrongPrefix.statusCode).toBe(422);
    expect(wrongPrefix.json().error.details[0].field).toBe("events.0.type");

    const event = productEvent(acme);
    expect((await publish([event, event])).statusCode).toBe(422);

    const big = productEvent(acme, { data: { note: "x".repeat(MAX_PRODUCT_EVENT_DATA_BYTES) } });
    expect((await publish([big])).statusCode).toBe(422);
    expect((await publish([])).statusCode).toBe(422);
  });

  it("odmawia całej paczki, gdy jedna firma nie ma dostępu do produktu", async () => {
    const allowed = productEvent(acme);
    const response = await publish([allowed, productEvent(globex)]);
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("PERMISSION_DENIED");

    const stored = await withOrganization(db, acme.id, (tx) =>
      tx.outboxEvent.findUnique({ where: { id: allowed.id } }),
    );
    expect(stored).toBeNull();
  });

  it("wymaga zakresu core:events.publish i klienta tego produktu", async () => {
    const event = productEvent(acme);
    expect((await publish([event], await machineToken(publisherClient, EVENTS_READ_SCOPE))).statusCode).toBe(403);
    expect((await publish([event], await machineToken(consumerClient, EVENTS_PUBLISH_SCOPE))).statusCode).toBe(403);
    expect((await publish([event], await ownerToken(acme))).statusCode).toBe(401);
    expect(
      (await publish([event], await machineToken(publisherClient, EVENTS_PUBLISH_SCOPE), `brak${suffix}`)).statusCode,
    ).toBe(404);
  });
});

describe("Wpisy audytu z produktów (ADR-0105)", () => {
  it("zapisuje wpis produktu i pokazuje go w dzienniku firmy z nazwą produktu", async () => {
    const resourceId = uuidv7();
    const response = await writeAudit(acme.id, {
      action: `${publisherKey}.absence.approved`,
      resourceType: "absence",
      resourceId,
      actorAccountId: acme.accountId,
      metadata: { days: 5 },
    });
    expect(response.statusCode, response.body).toBe(201);
    const { id } = response.json().data;

    const list = await app.inject({
      method: "GET",
      url: `/core/v1/audit-log?actorType=PRODUCT&resourceId=${resourceId}`,
      headers: { authorization: `Bearer ${await ownerToken(acme)}` },
    });
    expect(list.statusCode, list.body).toBe(200);
    const entries = list.json().data as AuditLogEntry[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id,
      actorType: "PRODUCT",
      actorAccountId: acme.accountId,
      product: publisherKey,
      productName: "Kadry testowe",
      action: `${publisherKey}.absence.approved`,
      resourceType: "absence",
      resourceId,
      metadata: { days: 5 },
    });
  });

  it("usuwa z metadanych tokeny, sekrety i hasła już przy zapisie", async () => {
    const response = await writeAudit(acme.id, {
      action: `${publisherKey}.integration.connected`,
      resourceType: "integration",
      resourceId: uuidv7(),
      metadata: { provider: "kalendarz", accessToken: "abc", nested: { password: "x", scope: "read" } },
    });
    expect(response.statusCode).toBe(201);
    const stored = await withOrganization(db, acme.id, (tx) =>
      tx.auditLog.findUniqueOrThrow({ where: { id: response.json().data.id }, select: { metadata: true } }),
    );
    expect(stored.metadata).toEqual({ provider: "kalendarz", nested: { scope: "read" } });
  });

  it("powtarza odpowiedź dla tego samego Idempotency-Key", async () => {
    const body = { action: `${publisherKey}.document.uploaded`, resourceType: "document", resourceId: uuidv7() };
    const key = `audit-${uuidv7()}`;
    const first = await writeAudit(acme.id, body, { idempotencyKey: key });
    expect(first.statusCode).toBe(201);
    const second = await writeAudit(acme.id, body, { idempotencyKey: key });
    expect(second.statusCode).toBe(201);
    expect(second.headers[IDEMPOTENCY_REPLAYED_HEADER.toLowerCase()]).toBe("true");
    expect(second.json().data.id).toBe(first.json().data.id);
  });

  it("odrzuca obcy prefiks akcji, konto innej firmy, firmę bez dostępu i zły zakres", async () => {
    const base = { action: `${publisherKey}.absence.approved`, resourceType: "absence", resourceId: uuidv7() };

    const wrongPrefix = await writeAudit(acme.id, { ...base, action: `${consumerKey}.entry.created` });
    expect(wrongPrefix.statusCode).toBe(422);
    expect(wrongPrefix.json().error.details[0].field).toBe("action");

    const foreignActor = await writeAudit(acme.id, { ...base, actorAccountId: globex.accountId });
    expect(foreignActor.statusCode).toBe(422);
    expect(foreignActor.json().error.details[0].field).toBe("actorAccountId");

    expect((await writeAudit(globex.id, base)).statusCode).toBe(403);
    expect(
      (await writeAudit(acme.id, base, { bearer: await machineToken(publisherClient, EVENTS_PUBLISH_SCOPE) }))
        .statusCode,
    ).toBe(403);
    expect(
      (await writeAudit(acme.id, base, { bearer: await machineToken(`nikt${suffix}-web`, AUDIT_WRITE_SCOPE) }))
        .statusCode,
    ).toBe(403);
    expect((await writeAudit(acme.id, { ...base, metadata: { note: "x".repeat(5000) } })).statusCode).toBe(422);
  });
});

describe("Katalog zdarzeń Core (ADR-0105)", () => {
  function eventsFor(items: ProductEvent[], resourceId: string, type?: string) {
    return items.filter((item) => item.resourceId === resourceId && (!type || item.type === type));
  }

  it("wysyła zmiany firmy, jednostek, członkostwa i pracownika z rosnącą wersją zasobu", async () => {
    await asOwner(acme, "PATCH", "/organization", { name: "Acme Polska" });

    const unit = await asOwner(acme, "POST", "/units", { name: "Zespół wsparcia", type: "TEAM" });
    await asOwner(acme, "PUT", `/units/${unit.id}/members/${acme.employeeId}`, { role: "MEMBER" });
    // Ta sama rola drugi raz niczego nie zmienia, więc nie ma zdarzenia
    await asOwner(acme, "PUT", `/units/${unit.id}/members/${acme.employeeId}`, { role: "MEMBER" });
    await asOwner(acme, "PUT", `/units/${unit.id}/members/${acme.employeeId}`, { role: "LEADER" });
    await asOwner(acme, "DELETE", `/units/${unit.id}/members/${acme.employeeId}`);
    await asOwner(acme, "PATCH", `/units/${unit.id}`, { name: "Zespół obsługi" });
    await asOwner(acme, "PATCH", `/units/${unit.id}`, { status: "ARCHIVED" });

    await asOwner(acme, "PATCH", `/employees/${acme.employeeId}`, { jobTitle: "Kierowniczka zespołu" });

    const items = await consumerFeed();
    for (const item of items.filter((entry) => entry.source === "core")) {
      const { sequence: _sequence, ...envelope } = item;
      expect(CORE_EVENT_CATALOG.parse(envelope), item.type).toMatchObject({ status: "known" });
    }

    expect(eventsFor(items, acme.id, "organization.updated")).toEqual([
      expect.objectContaining({ resourceType: "organization", resourceVersion: 2, data: { changed: ["name"] } }),
    ]);

    const unitEvents = eventsFor(items, unit.id).map((item) => [item.type, item.resourceVersion, item.data]);
    expect(unitEvents).toEqual([
      ["organization.unit.created", 1, { name: "Zespół wsparcia", type: "TEAM", parentId: null, status: "ACTIVE" }],
      ["organization.unit.member.added", 2, { employeeId: acme.employeeId, role: "MEMBER", previousRole: null }],
      ["organization.unit.member.added", 3, { employeeId: acme.employeeId, role: "LEADER", previousRole: "MEMBER" }],
      ["organization.unit.member.removed", 4, { employeeId: acme.employeeId, role: "LEADER" }],
      ["organization.unit.updated", 5, { name: "Zespół obsługi", type: "TEAM", parentId: null, status: "ACTIVE" }],
      ["organization.unit.archived", 6, { name: "Zespół obsługi", type: "TEAM", parentId: null, status: "ARCHIVED" }],
    ]);

    expect(eventsFor(items, acme.employeeId, "organization.employee.updated")).toEqual([
      expect.objectContaining({
        resourceType: "employee",
        resourceVersion: 2,
        data: { status: "ACTIVE", changed: ["jobTitle"] },
      }),
    ]);

    // Minimum danych: żadnych imion, nazwisk ani adresów e-mail w zdarzeniach Core
    const serialized = JSON.stringify(
      items.filter((item) => item.organizationId === acme.id && item.source === "core"),
    );
    expect(serialized).not.toContain("Anna");
    expect(serialized).not.toContain("@");
  });

  it("wysyła utworzenie pracownika, zaproszenie oraz wyłączenie i włączenie konta", async () => {
    const created = await asOwner(acme, "POST", "/employees", { firstName: "Jan", lastName: "Nowak" });
    const domain = `${suffix}-${acme.id.slice(-8)}.test`;
    await withOrganization(db, acme.id, (tx) =>
      tx.organizationDomain.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          domain,
          status: "VERIFIED",
          verificationMethod: "DNS_TXT",
          verifiedAt: new Date("2026-11-20T00:00:00.000Z"),
          isPrimary: true,
        },
      }),
    );
    const invitation = await asOwner(acme, "POST", "/invitations", {
      email: `ola@${domain}`,
      firstName: "Ola",
      lastName: "Lis",
    });

    // Drugie aktywne konto Acme (własnego konta Owner nie może wyłączyć)
    const bob = { employeeId: uuidv7(), accountId: uuidv7(), email: `bob@${suffix}-acme.test` };
    await db.authUser.create({ data: { id: bob.accountId, name: "Bob", email: bob.email, emailVerified: true } });
    await withOrganization(db, acme.id, async (tx) => {
      await tx.employee.create({
        data: { id: bob.employeeId, organizationId: acme.id, firstName: "Bob", lastName: "Acme" },
      });
      await tx.account.create({
        data: {
          id: bob.accountId,
          organizationId: acme.id,
          employeeId: bob.employeeId,
          email: bob.email,
          normalizedEmail: bob.email,
          status: "ACTIVE",
        },
      });
    });
    await asOwner(acme, "POST", `/employees/${bob.employeeId}/deactivate`);
    await asOwner(acme, "POST", `/employees/${bob.employeeId}/reactivate`);

    const items = await consumerFeed();
    expect(eventsFor(items, created.id, "organization.employee.created")).toEqual([
      expect.objectContaining({ resourceVersion: 1, data: { status: "ACTIVE", changed: [] } }),
    ]);
    expect(eventsFor(items, invitation.employeeId, "organization.employee.created")).toHaveLength(1);
    expect(eventsFor(items, invitation.accountId, "organization.account.invited")).toEqual([
      expect.objectContaining({
        resourceType: "account",
        data: expect.objectContaining({ employeeId: invitation.employeeId }),
      }),
    ]);

    const bobEvents = eventsFor(items, bob.accountId).filter((item) => item.type.startsWith("organization.account."));
    expect(bobEvents.map((item) => item.type)).toEqual([
      "organization.account.deactivated",
      "organization.account.reactivated",
    ]);
    for (const event of bobEvents) {
      expect(event.data).toEqual({ employeeId: bob.employeeId, authzRevision: event.resourceVersion });
    }
    expect(bobEvents[1]!.resourceVersion).toBeGreaterThan(bobEvents[0]!.resourceVersion);

    await db.authUser.deleteMany({ where: { id: bob.accountId } });
  });

  it("wysyła nadanie i odebranie dostępu do aplikacji z rewizją uprawnień konta", async () => {
    const access = await asOwner(acme, "POST", "/app-access", { accountId: acme.accountId, product: consumerKey });
    await asOwner(acme, "DELETE", `/app-access/${access.id}`);

    const items = eventsFor(await consumerFeed(), acme.accountId).filter((item) => item.type.includes("app_access"));
    expect(items.map((item) => item.type)).toEqual([
      "organization.app_access.granted",
      "organization.app_access.revoked",
    ]);
    const [granted, revoked] = items;
    expect(granted!.data).toEqual({ productKey: consumerKey, authzRevision: granted!.resourceVersion });
    expect(revoked!.data).toEqual({ productKey: consumerKey, authzRevision: revoked!.resourceVersion });
    expect(revoked!.resourceVersion).toBeGreaterThan(granted!.resourceVersion);
  });

  it("po końcu dostępu przez 90 dni dostarcza tylko zdarzenia końca życia", async () => {
    await withOrganization(db, initech.id, async (tx) => {
      await emitCoreEvent(
        tx,
        organizationUpdated,
        { organizationId: initech.id, resourceType: "organization", resourceId: initech.id, resourceVersion: 2 },
        { changed: ["name"] },
      );
      await emitCoreEvent(
        tx,
        organizationEmployeeAnonymized,
        { organizationId: initech.id, resourceType: "employee", resourceId: initech.employeeId, resourceVersion: 3 },
        { requestId: uuidv7(), accountId: null },
      );
    });

    await endEntitlement(db, { organization: initech.id, product: consumerKey });
    const endedAgo = async (days: number) => {
      // Zapis umów wymaga flagi ścieżki operatora (jak w entitlements.ts)
      const { count } = await withOrganization(db, initech.id, async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
        return tx.entitlement.updateMany({
          where: { organizationId: initech.id, productId: consumerProductId },
          data: { startsAt: new Date(Date.now() - 400 * DAY_MS), endsAt: new Date(Date.now() - days * DAY_MS) },
        });
      });
      expect(count).toBe(1);
      return (await consumerFeed()).filter((item) => item.organizationId === initech.id).map((item) => item.type);
    };

    expect(await endedAgo(30)).toEqual(["organization.employee.anonymized"]);
    expect(await endedAgo(100)).toEqual([]);
  });
});
