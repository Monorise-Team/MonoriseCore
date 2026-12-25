import { EVENTS_PUBLISH_SCOPE, EVENTS_READ_SCOPE, ProductEvent } from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import {
  hirahrLaborCostMonthPublished,
  hirahrLaborCostMonthResourceId,
  kivotasksProjectChanged,
  kivotasksTimeLogDailyTotalChanged,
  type EventEnvelope,
  type HirahrLaborCostMonthPart,
} from "@monorise-team/events";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { publishAllPendingEvents } from "../src/event-feed.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

// Odbiorcy są zapisani w bibliotece pod prawdziwymi kluczami, więc ten test używa prawdziwych produktów
const PRODUCTS = ["hirahr", "fynrafinance", "kivotasks", "timotime"] as const;
type Product = (typeof PRODUCTS)[number];

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
const acmeId = uuidv7();
const products = new Map<Product, { id: string; previousClient: string | null; created: boolean }>();

const clientOf = (product: Product) => `${product}-directed-test`;

async function call(product: Product, scope: string, method: "GET" | "POST", query = "", payload?: object) {
  const token = await new SignJWT({ client_id: clientOf(product), azp: clientOf(product), scope })
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(clientOf(product))
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
  return app.inject({
    method,
    url: `/core/v1/products/${product}/events${query}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

function publish(product: Product, event: EventEnvelope | Record<string, unknown>) {
  const { source: _source, ...input } = event;
  return call(product, EVENTS_PUBLISH_SCOPE, "POST", "", { events: [input] });
}

/** Zdarzenia Acme, które widzi produkt. */
async function feedOf(product: Product): Promise<ProductEvent[]> {
  await publishAllPendingEvents(db);
  const items: ProductEvent[] = [];
  let cursor = "0";
  for (;;) {
    const response = await call(product, EVENTS_READ_SCOPE, "GET", `?cursor=${cursor}&limit=500`);
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    items.push(...body.data.map((item: unknown) => ProductEvent.parse(item)));
    if (!body.meta.nextCursor) return items.filter((item) => item.organizationId === acmeId);
    cursor = body.meta.nextCursor;
  }
}

function projectEvent() {
  const projectId = uuidv7();
  return kivotasksProjectChanged.create({
    source: "kivotasks",
    organizationId: acmeId,
    resourceType: "project",
    resourceId: projectId,
    resourceVersion: 1,
    data: { projectId, name: "Nowy magazyn", status: "STARTED", archived: false },
  });
}

function laborCostEvent() {
  const row = { amountMinor: 2_720_000, employeeCount: 3, includesSmaller: false };
  const data: HirahrLaborCostMonthPart = {
    month: "2026-11",
    revision: 1,
    part: 1,
    parts: 1,
    currency: "PLN",
    amountMinor: 2_720_000,
    employeeCount: 3,
    missingCount: 0,
    units: [{ unitId: null, ...row }],
    projects: [{ kind: "OUTSIDE_PROJECTS", projectId: null, minutes: 28_800, ...row }],
  };
  return hirahrLaborCostMonthPublished.create({
    source: "hirahr",
    organizationId: acmeId,
    resourceType: "labor_cost_month",
    resourceId: hirahrLaborCostMonthResourceId(data.month, data.part),
    resourceVersion: data.revision,
    data,
  });
}

beforeAll(async () => {
  process.env.CORE_SMTP_URL = "memory";
  await registerCorePermissions(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-directed-events" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  await withOrganization(db, acmeId, (tx) =>
    tx.organization.create({ data: { id: acmeId, name: "Acme", createdVia: "SELF_SIGNUP", status: "ACTIVE" } }),
  );
  for (const key of PRODUCTS) {
    const existing = await ownerDb.product.findUnique({ where: { key } });
    const id = existing?.id ?? uuidv7();
    products.set(key, { id, previousClient: existing?.registrationClientId ?? null, created: !existing });
    if (existing) {
      await ownerDb.product.update({ where: { id }, data: { registrationClientId: clientOf(key) } });
    } else {
      await ownerDb.product.create({ data: { id, key, name: key, registrationClientId: clientOf(key) } });
    }
    await grantEntitlement(db, { organization: acmeId, product: key });
  }
});

afterAll(async () => {
  await app?.close();
  await withOrganization(db, acmeId, (tx) => tx.organization.delete({ where: { id: acmeId } }));
  for (const { id, previousClient, created } of products.values()) {
    if (created) await ownerDb.product.delete({ where: { id } });
    else await ownerDb.product.update({ where: { id }, data: { registrationClientId: previousClient } });
  }
  await Promise.all([db.$disconnect(), ownerDb.$disconnect()]);
});

describe("Zdarzenia skierowane (ADR-0128, MonoriseCore#292)", () => {
  it("dostarcza zdarzenie tylko wskazanym produktom i nie zdradza listy odbiorców", async () => {
    const project = projectEvent();
    const laborCost = laborCostEvent();
    expect((await publish("kivotasks", project)).json().data).toEqual({ accepted: 1, duplicates: 0 });
    expect((await publish("hirahr", laborCost)).json().data).toEqual({ accepted: 1, duplicates: 0 });

    const seen = async (product: Product) =>
      (await feedOf(product)).map((item) => item.id).filter((id) => id === project.id || id === laborCost.id);
    expect(await seen("hirahr")).toEqual([project.id]);
    expect(await seen("fynrafinance")).toEqual([project.id, laborCost.id]);
    expect(await seen("kivotasks")).toEqual([]);
    expect(await seen("timotime")).toEqual([]);

    const delivered = (await feedOf("fynrafinance")).find((item) => item.id === laborCost.id);
    expect(delivered?.data).toEqual(laborCost.data);
    expect(delivered).not.toHaveProperty("recipients");
  });

  it("zwykłe zdarzenie nadal dostają wszystkie produkty firmy", async () => {
    const employeeId = uuidv7();
    const daily = kivotasksTimeLogDailyTotalChanged.create({
      source: "kivotasks",
      organizationId: acmeId,
      resourceType: "employee_day",
      resourceId: `${employeeId}:2026-12-01`,
      resourceVersion: 1,
      data: { employeeId, date: "2026-12-01", minutes: 60 },
    });
    expect((await publish("kivotasks", daily)).statusCode).toBe(202);
    for (const product of ["hirahr", "fynrafinance", "timotime"] as const) {
      expect((await feedOf(product)).some((item) => item.id === daily.id)).toBe(true);
    }
  });

  it("odrzuca zdarzenie skierowane bez odbiorców, z innymi odbiorcami i odbiorców przy zwykłym typie", async () => {
    const event = projectEvent();
    const { recipients: _recipients, ...withoutRecipients } = event;
    const wrong: [Record<string, unknown>, string][] = [
      [withoutRecipients, "events.0.recipients"],
      [{ ...event, recipients: ["hirahr"] }, "events.0.recipients"],
      [{ ...event, recipients: ["hirahr", "fynrafinance", "timotime"] }, "events.0.recipients"],
      [{ ...event, type: "kivotasks.issue.created", recipients: ["hirahr"] }, "events.0.recipients"],
      [{ ...event, version: 2 }, "events.0.version"],
    ];
    for (const [input, field] of wrong) {
      const response = await publish("kivotasks", input);
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error.details[0].field).toBe(field);
    }
    for (const recipients of [[], ["hirahr", "hirahr"], ["Hira HR"]]) {
      expect((await publish("kivotasks", { ...event, recipients })).statusCode).toBe(422);
    }
  });

  it("odrzuca koszt pracy grupy mniejszej niż trzy osoby i nie powtarza danych w odpowiedzi", async () => {
    const event = laborCostEvent();
    const [unit] = event.data.units;
    const response = await publish("hirahr", {
      ...event,
      data: { ...event.data, units: [{ ...unit!, employeeCount: 2 }] },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json().error.details).toEqual([
      { field: "events.0.data", message: "Dane nie zgadzają się ze schematem zdarzenia" },
    ]);
    expect(response.body).not.toContain("2720000");
  });

  it("ponowna wysyłka tego samego zdarzenia skierowanego jest duplikatem", async () => {
    const event = projectEvent();
    expect((await publish("kivotasks", event)).json().data).toEqual({ accepted: 1, duplicates: 0 });
    expect((await publish("kivotasks", event)).json().data).toEqual({ accepted: 0, duplicates: 1 });
  });
});
