import { INVOICES_READ_SCOPE, type Invoice, type ProductInvoice } from "@core/contracts";
import { ADMIN_API_PREFIX, ADMIN_CLIENT_ID, type AdminInvoice, type RetainedInvoice } from "@core/contracts/admin";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { createInMemoryExportStorage, type InMemoryExportStorage } from "../src/export-storage.js";
import { deleteExpiredInvoices, resolveInvoiceSettings } from "../src/invoices.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { registerCoreRoleTemplates } from "../src/role-templates-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createOperatorTokenVerifier, createTokenVerifier } from "../src/tokens.js";
import {
  asPayload,
  createKsefFiles,
  createKsefNumber,
  SELLER_TAX_ID,
  TEST_ISSUER,
  type ExampleFiles,
  type ExampleInvoice,
} from "./ksef-files.js";

/**
 * Faktury za Monorise (ADR-0127, MonoriseCore#287). Faktur nie da się usunąć nawet z bazy testowej, więc firmy z tego
 * pliku zostają, a numery KSeF są losowe.
 */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const OPERATOR_ISSUER = "http://operators.localhost:3110";
const OPERATOR_AUDIENCE = `${AUDIENCE}${ADMIN_API_PREFIX}`;
const BUYER = "1234563218";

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

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const finance = { key: `fin${suffix}`, client: `fin${suffix}-web`, name: "Finanse testowe" };
const operator = { id: uuidv7(), name: "Ola Operator" };

let customerKey: CryptoKey;
let operatorKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
/** Core w trybie produkcyjnym: bez środowisk testowych KSeF. */
let productionApp: ReturnType<typeof buildServer>;
let storage: InMemoryExportStorage;
let now = new Date("2026-12-28T10:00:00.000Z");

async function addPerson(organizationId: string, firstName: string): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName}-${accountId.slice(-8)}@invoices.test`.toLowerCase();
  await db.authUser.create({ data: { id: accountId, name: firstName, email, emailVerified: true } });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName, lastName: "Testowa" } });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  return { organizationId, accountId, employeeId };
}

async function createCompany(name: string, taxId: string | null = BUYER): Promise<Person> {
  const id = uuidv7();
  await withOrganization(db, id, (tx) =>
    tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } }),
  );
  const owner = await addPerson(id, "Anna");
  await withOrganization(db, id, async (tx) => {
    await tx.organization.update({ where: { id }, data: { ownerAccountId: owner.accountId } });
    if (taxId === null) return;
    await tx.billingProfile.create({
      data: {
        organizationId: id,
        legalName: `${name} sp. z o.o.`,
        taxId,
        addressLine1: "ul. Długa 1",
        postalCode: "30-001",
        city: "Kraków",
        countryCode: "PL",
        invoiceEmail: "faktury@acme.test",
      },
    });
  });
  return owner;
}

async function grantRole(person: Person, grantedBy: Person, key: string) {
  await withOrganization(db, person.organizationId, async (tx) => {
    const role = await tx.role.findFirstOrThrow({ where: { key }, select: { id: true } });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        accountId: person.accountId,
        roleId: role.id,
        scopeType: "ORGANIZATION",
        grantedByAccountId: grantedBy.accountId,
      },
    });
  });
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

type Method = "GET" | "POST" | "PUT";

async function admin(method: Method, path: string, payload?: Record<string, unknown>, server = app) {
  const token = await sign({ azp: ADMIN_CLIENT_ID, operator_name: operator.name }, operator.id, true);
  return server.inject({
    method,
    url: `${ADMIN_API_PREFIX}${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

async function as(person: Person, method: Method, path: string) {
  const claims = { org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0 };
  const token = await sign(claims, person.accountId);
  return app.inject({ method, url: `/core/v1${path}`, headers: { authorization: `Bearer ${token}` } });
}

async function asProduct(path: string, options: { client?: string; scope?: string } = {}) {
  const { client = finance.client, scope = INVOICES_READ_SCOPE } = options;
  const token = await sign({ client_id: client, azp: client, scope }, client);
  return app.inject({ method: "GET", url: `/core/v1${path}`, headers: { authorization: `Bearer ${token}` } });
}

const invoicesOf = ({ organizationId }: Person) => `/organizations/${organizationId}/invoices`;

/** Dodaje fakturę firmie i zwraca ją razem z plikami. */
async function add(company: Person, input: Partial<ExampleInvoice> = {}) {
  const files = createKsefFiles({ buyer: BUYER, ...input });
  // Kolejność na liście wynika z czasu dodania
  now = new Date(now.getTime() + 1);
  const response = await admin("POST", invoicesOf(company), asPayload(files));
  expect(response.statusCode, response.body).toBe(201);
  return { files, invoice: response.json().data as AdminInvoice };
}

const readInvoice = async (person: Person, id: string) =>
  (await as(person, "GET", `/organization/invoices/${id}`)).json().data as Invoice;

/** Czego Core nie przyjął: pola i opisy, a przy dobrej fakturze `[]`. */
async function problems(company: Person, files: Pick<ExampleFiles, "xml" | "upo" | "pdf">, server = app) {
  const responses = await Promise.all(
    [`${invoicesOf(company)}/preview`, invoicesOf(company)].map((path) =>
      admin("POST", path, asPayload(files), server),
    ),
  );
  const [preview, added] = responses.map((response) => {
    expect(response.statusCode, response.body).toBe(422);
    return response.json().error.details as { field: string; message: string }[];
  });
  // Podgląd i dodanie sprawdzają to samo
  expect(preview).toEqual(added);
  return added!.map(({ field, message }) => `${field}: ${message}`);
}

const mailsOf = ({ organizationId }: Person) =>
  withOrganization(db, organizationId, (tx) =>
    tx.notification.findMany({
      where: { category: "billing" },
      select: { recipientAccountId: true, title: true, body: true, actionUrl: true },
      orderBy: { id: "asc" },
    }),
  );

const auditOf = ({ organizationId }: Person) =>
  withOrganization(db, organizationId, (tx) =>
    tx.auditLog.findMany({
      where: { action: { startsWith: "billing.invoice." } },
      select: { action: true, actorType: true, actorOperatorName: true, resourceId: true, metadata: true },
      orderBy: { id: "asc" },
    }),
  );

const countInvoices = ({ organizationId }: Person) => withOrganization(db, organizationId, (tx) => tx.invoice.count());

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
    createLocalJWKSet({ keys: [{ ...(await exportJWK(key)), alg: "EdDSA", kid: "test-invoices" }] });
  const tokenOptions = { keys: await keysOf(customer.publicKey), issuer: ISSUER, audience: AUDIENCE };
  storage = createInMemoryExportStorage();
  const options = {
    db,
    exportStorage: storage,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
    verifyOperatorToken: createOperatorTokenVerifier({
      keys: await keysOf(operators.publicKey),
      issuer: OPERATOR_ISSUER,
      audience: OPERATOR_AUDIENCE,
    }),
    now: () => now,
  };
  app = buildServer({ ...options, invoiceSettings: { sellerTaxId: SELLER_TAX_ID, allowTestKsef: true } });
  productionApp = buildServer({ ...options, invoiceSettings: { sellerTaxId: SELLER_TAX_ID, allowTestKsef: false } });
  await db.product.create({
    data: { id: uuidv7(), key: finance.key, name: finance.name, registrationClientId: finance.client },
  });
});

afterAll(async () => {
  await app?.close();
  await productionApp?.close();
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("dodawanie faktury przez zespół Monorise", () => {
  it("zapisuje fakturę z plikami, wpisem w dzienniku, zdarzeniem i e-mailem do osób z rozliczeń", async () => {
    const anna = await createCompany("Acme");
    const ewa = await addPerson(anna.organizationId, "Ewa");
    await addPerson(anna.organizationId, "Jan");
    await grantRole(ewa, anna, "core.billing");
    const files = createKsefFiles({ buyer: BUYER, number: "FV 12/2026" });

    const preview = await admin("POST", `${invoicesOf(anna)}/preview`, asPayload(files));
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().data).toMatchObject({ number: "FV 12/2026", grossMinor: 123000, dueDate: "2027-01-11" });
    expect(await countInvoices(anna)).toBe(0);
    expect([...storage.objects.keys()].filter((key) => key.includes(anna.organizationId))).toEqual([]);

    const added = await admin("POST", invoicesOf(anna), asPayload(files));
    expect(added.statusCode, added.body).toBe(201);
    const invoice = added.json().data as AdminInvoice;
    expect(invoice).toEqual({
      ...preview.json().data,
      id: invoice.id,
      paymentStatus: "DUE",
      amountDueMinor: 123000,
      createdAt: now.toISOString(),
      createdBy: { operatorId: operator.id, name: operator.name },
    });
    const folder = `invoices/${anna.organizationId}/${invoice.id}`;
    expect(Buffer.from(storage.contents.get(`${folder}/faktura.xml`)!).equals(files.xml)).toBe(true);
    expect(Buffer.from(storage.contents.get(`${folder}/upo.xml`)!).equals(files.upo)).toBe(true);
    expect(Buffer.from(storage.contents.get(`${folder}/faktura.pdf`)!).equals(files.pdf)).toBe(true);

    expect(await auditOf(anna)).toEqual([
      {
        action: "billing.invoice.created",
        actorType: "OPERATOR",
        actorOperatorName: operator.name,
        resourceId: invoice.id,
        metadata: { number: "FV 12/2026", kind: "INVOICE" },
      },
    ]);
    const events = await withOrganization(db, anna.organizationId, (tx) =>
      tx.outboxEvent.findMany({ where: { type: "billing.invoice.created" } }),
    );
    expect(events).toHaveLength(1);
    // Zdarzenie dostają wszystkie aplikacje firmy, więc nie ma w nim kwoty, numeru ani NIP
    expect(events[0]).toMatchObject({ resourceType: "invoice", resourceId: invoice.id });
    expect(events[0]!.payload).toEqual({ kind: "INVOICE" });

    const mails = await mailsOf(anna);
    expect(mails.map(({ recipientAccountId }) => recipientAccountId).sort()).toEqual(
      [anna.accountId, ewa.accountId].sort(),
    );
    expect(mails[0]!.title).toBe("Nowa faktura FV 12/2026");
    expect(mails[0]!.body.replaceAll(/\s/g, " ")).toContain(
      "Do zapłaty: 1230,00 zł, termin płatności: 11 stycznia 2027.",
    );
  });

  it("ten sam numer KSeF przyjmuje tylko raz w całym Core, także przy dwóch żądaniach naraz", async () => {
    const [anna, olga] = [await createCompany("Acme"), await createCompany("Globex")];
    const files = asPayload(createKsefFiles({ buyer: BUYER }));
    const responses = await Promise.all([1, 2, 3].map(() => admin("POST", invoicesOf(anna), files)));
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409, 409]);
    const other = await admin("POST", invoicesOf(olga), files);
    expect(other.statusCode).toBe(409);
    expect(other.json().error.message).toBe("Faktura z tym numerem KSeF jest już dodana");
    expect(await countInvoices(anna)).toBe(1);
    expect(await mailsOf(anna)).toHaveLength(1);
    // Po odrzuconych próbach nie zostają żadne pliki
    const ids = [anna, olga].map(({ organizationId }) => organizationId);
    expect([...storage.objects.keys()].filter((key) => ids.some((id) => key.includes(id)))).toHaveLength(3);
  });

  it("odrzuca fakturę dla kogoś innego, od kogoś innego i ze środowiska testowego", async () => {
    const anna = await createCompany("Acme");
    const noProfile = await createCompany("Globex", null);
    expect(await problems(anna, createKsefFiles({ buyer: "5265877635" }))).toEqual([
      "xml: Nabywca na fakturze ma inny NIP albo numer VAT UE niż ta firma",
    ]);
    expect(await problems(anna, createKsefFiles({ buyer: BUYER, sellerTaxId: "5265877635" }))).toEqual([
      "xml: Sprzedawcą na fakturze nie jest Monorise",
    ]);
    expect(await problems(noProfile, createKsefFiles({ buyer: BUYER }))).toEqual([
      "billingProfile: Firma nie ma jeszcze danych do faktury z NIP albo VAT UE",
    ]);
    expect(await problems(anna, createKsefFiles({ buyer: BUYER, issuer: TEST_ISSUER }), productionApp)).toEqual([
      "upo: UPO pochodzi ze środowiska testowego KSeF",
    ]);
    const good = createKsefFiles({ buyer: BUYER });
    expect(await problems(anna, { ...good, pdf: Buffer.from("to nie PDF") })).toEqual([
      "pdf: Plik PDF nie jest plikiem PDF",
    ]);
    expect(await problems(anna, { ...good, xml: Buffer.alloc(1024 * 1024 + 1, " ") })).toEqual([
      "xml: Plik faktury XML jest większy niż 1 MB",
    ]);
    expect(await countInvoices(anna)).toBe(0);
    expect((await admin("POST", `/organizations/${uuidv7()}/invoices`, asPayload(good))).statusCode).toBe(404);
  });

  it("nie przyjmuje plików bez tokenu operatora ani ponad limit", async () => {
    const anna = await createCompany("Acme");
    const url = `${ADMIN_API_PREFIX}${invoicesOf(anna)}`;
    const customer = await sign({ org_id: anna.organizationId, employee_id: anna.employeeId }, anna.accountId);
    const huge = { xml: "A".repeat(11 * 1024 * 1024), upo: "", pdf: "" };
    // Treść ponad limit od nieznanej osoby kończy się na tokenie, zanim serwer ją przyjmie
    for (const headers of [{}, { authorization: `Bearer ${customer}` }]) {
      expect((await app.inject({ method: "POST", url, headers, payload: huge })).statusCode).toBe(401);
    }
    const tooLarge = await admin("POST", invoicesOf(anna), huge);
    expect(tooLarge.statusCode).toBe(422);
    expect(tooLarge.json().error).toMatchObject({
      code: "VALIDATION_FAILED",
      message: "Treść żądania jest za duża",
    });
  });

  it("błąd magazynu plików nie zostawia faktury ani plików", async () => {
    const anna = await createCompany("Acme");
    const files = asPayload(createKsefFiles({ buyer: BUYER }));
    const put = storage.put.bind(storage);
    storage.put = (key, body, contentType) =>
      key.endsWith(".pdf") ? Promise.reject(new Error("magazyn nie działa")) : put(key, body, contentType);
    const failed = await admin("POST", invoicesOf(anna), files);
    storage.put = put;
    expect(failed.statusCode).toBe(500);
    expect(await countInvoices(anna)).toBe(0);
    expect([...storage.objects.keys()].filter((key) => key.includes(anna.organizationId))).toEqual([]);
    expect((await admin("POST", invoicesOf(anna), files)).statusCode).toBe(201);
  });

  it("bez NIP Monorise w ustawieniach nie dodaje faktur, a błędny NIP zatrzymuje start", () => {
    expect(resolveInvoiceSettings({ NODE_ENV: "production" })).toEqual({ sellerTaxId: null, allowTestKsef: false });
    expect(
      resolveInvoiceSettings({
        NODE_ENV: "production",
        CORE_BILLING_SELLER_TAX_ID: SELLER_TAX_ID,
        CORE_KSEF_ALLOW_TEST: "1",
      }),
    ).toEqual({ sellerTaxId: SELLER_TAX_ID, allowTestKsef: true });
    expect(resolveInvoiceSettings({}).allowTestKsef).toBe(true);
    expect(() => resolveInvoiceSettings({ CORE_BILLING_SELLER_TAX_ID: "1234567890" })).toThrow(
      "CORE_BILLING_SELLER_TAX_ID",
    );
  });
});

describe("faktury w Portalu", () => {
  it("widzi je Owner i rola „Rozliczenia”, tylko swojej firmy, od najnowszej", async () => {
    const [anna, olga] = [await createCompany("Acme"), await createCompany("Globex")];
    const [ewa, jan] = [await addPerson(anna.organizationId, "Ewa"), await addPerson(anna.organizationId, "Jan")];
    await grantRole(ewa, anna, "core.billing");
    const first = await add(anna);
    const second = await add(anna);

    const page = await as(ewa, "GET", "/organization/invoices?limit=1");
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().data).toMatchObject([{ id: second.invoice.id }]);
    // Operator widzi, kto dodał fakturę, a firma nie
    expect(page.json().data[0]).not.toHaveProperty("createdBy");
    const next = await as(ewa, "GET", `/organization/invoices?limit=1&cursor=${page.json().meta.nextCursor}`);
    expect(next.json().data).toMatchObject([{ id: first.invoice.id }]);
    expect(next.json().meta.nextCursor).toBeNull();

    const path = `/organization/invoices/${first.invoice.id}`;
    expect((await as(jan, "GET", "/organization/invoices")).statusCode).toBe(403);
    expect((await as(jan, "GET", path)).statusCode).toBe(403);
    expect((await as(jan, "POST", `${path}/files/pdf/download`)).statusCode).toBe(403);
    expect((await as(olga, "GET", "/organization/invoices")).json().data).toEqual([]);
    expect((await as(olga, "GET", path)).statusCode).toBe(404);
    expect((await as(olga, "POST", `${path}/files/pdf/download`)).statusCode).toBe(404);

    const download = await as(anna, "POST", `${path}/files/upo/download`);
    expect(download.statusCode, download.body).toBe(200);
    expect(download.json().data).toEqual({ url: expect.any(String), expiresAt: expect.any(String) });
    expect((await as(anna, "POST", `${path}/files/docx/download`)).statusCode).toBe(422);
    expect((await admin("GET", `${invoicesOf(anna)}?limit=1`)).json().data).toMatchObject([
      { id: second.invoice.id, createdBy: { name: operator.name } },
    ]);
  });

  it("korekta zmniejsza kwotę do zapłaty, a do dopłaty jest osobną pozycją", async () => {
    const anna = await createCompany("Acme");
    const original = await add(anna);
    const corrects = [{ number: original.files.number, ksefNumber: original.files.ksefNumber }];
    const minus = { P_13_1: "-100.00", P_14_1: "-23.00", P_15: "-123.00" };
    const lower = await add(anna, { corrects, amounts: minus });
    expect(lower.invoice).toMatchObject({
      kind: "CORRECTION",
      corrects: [{ ...corrects[0], invoiceId: original.invoice.id }],
      correctionReason: "Mniej kont",
      paymentStatus: "NOTHING_DUE",
      amountDueMinor: 0,
    });
    expect(await readInvoice(anna, original.invoice.id)).toMatchObject({
      paymentStatus: "DUE",
      amountDueMinor: 110700,
      grossMinor: 123000,
    });
    // Korekta korekty też dotyczy pierwszej faktury
    await add(anna, {
      corrects: [{ number: lower.files.number, ksefNumber: lower.files.ksefNumber }],
      amounts: { P_13_1: "-900.00", P_14_1: "-207.00", P_15: "-1107.00" },
    });
    expect(await readInvoice(anna, original.invoice.id)).toMatchObject({
      paymentStatus: "NOTHING_DUE",
      amountDueMinor: 0,
    });
    const higher = await add(anna, { corrects, amounts: { P_13_1: "10.00", P_14_1: "2.30", P_15: "12.30" } });
    expect(higher.invoice).toMatchObject({ paymentStatus: "DUE", amountDueMinor: 1230 });

    const [, lowered, , extra] = (await mailsOf(anna)).map(({ title, body }) => `${title}: ${body}`);
    expect(lowered!.replaceAll(/\s/g, " ")).toContain("Korekta zmniejsza kwotę o 123,00 zł.");
    expect(extra!.replaceAll(/\s/g, " ")).toContain("Do dopłaty: 12,30 zł, termin płatności: 11 stycznia 2027.");
  });

  it("korekta dodana przed fakturą i korekta kilku faktur niczego nie psują", async () => {
    const anna = await createCompany("Acme");
    const minus = { P_13_1: "-100.00", P_14_1: "-23.00", P_15: "-123.00" };
    const later = createKsefFiles({ buyer: BUYER });
    const early = await add(anna, {
      corrects: [{ number: later.number, ksefNumber: later.ksefNumber }],
      amounts: minus,
    });
    expect(early.invoice.corrects).toEqual([{ number: later.number, ksefNumber: later.ksefNumber, invoiceId: null }]);
    const original = await admin("POST", invoicesOf(anna), asPayload(later));
    expect(original.json().data).toMatchObject({ amountDueMinor: 110700 });
    expect((await readInvoice(anna, early.invoice.id)).corrects[0]!.invoiceId).toBe(original.json().data.id);

    const collective = [later, createKsefFiles({ buyer: BUYER })];
    await add(anna, { corrects: collective.map(({ number, ksefNumber }) => ({ number, ksefNumber })), amounts: minus });
    expect(await readInvoice(anna, original.json().data.id)).toMatchObject({ amountDueMinor: 110700 });
  });
});

describe("wpłata", () => {
  it("operator zapisuje ją i cofa, a po terminie faktura jest zaległa", async () => {
    const anna = await createCompany("Acme");
    const { invoice } = await add(anna);
    const path = `${invoicesOf(anna)}/${invoice.id}/payment`;
    const before = now;
    // Termin 11 stycznia mija o północy polskiego czasu
    now = new Date("2027-01-11T22:59:00.000Z");
    expect((await readInvoice(anna, invoice.id)).paymentStatus).toBe("DUE");
    now = new Date("2027-01-11T23:01:00.000Z");
    expect((await readInvoice(anna, invoice.id)).paymentStatus).toBe("OVERDUE");

    const paid = await admin("PUT", path, { paidDate: "2027-01-12" });
    expect(paid.statusCode, paid.body).toBe(200);
    expect(paid.json().data).toMatchObject({ paymentStatus: "PAID", paidDate: "2027-01-12", amountDueMinor: 0 });
    // Powtórzenie niczego nie zmienia, więc nie ma drugiego wpisu
    expect((await admin("PUT", path, { paidDate: "2027-01-12" })).statusCode).toBe(200);
    expect((await admin("PUT", path, { paidDate: null })).json().data).toMatchObject({
      paymentStatus: "OVERDUE",
      paidDate: null,
    });
    expect((await auditOf(anna)).map(({ action }) => action)).toEqual([
      "billing.invoice.created",
      "billing.invoice.paid",
      "billing.invoice.payment_reverted",
    ]);
    const future = await admin("PUT", path, { paidDate: "2027-01-13" });
    expect(future.statusCode).toBe(422);
    expect(future.json().error.details[0].field).toBe("paidDate");
    expect((await admin("PUT", `${invoicesOf(anna)}/${uuidv7()}/payment`, { paidDate: null })).statusCode).toBe(404);
    now = before;

    // Faktura oznaczona jako zapłacona już w programie do faktur
    const prepaid = await add(anna, { paidDate: "2026-12-27", dueDate: null });
    expect(prepaid.invoice).toMatchObject({ paymentStatus: "PAID", paidDate: "2026-12-27" });
    const lower = await add(anna, {
      corrects: [{ number: prepaid.files.number, ksefNumber: prepaid.files.ksefNumber }],
      amounts: { P_13_1: "-1.00", P_14_1: "-0.23", P_15: "-1.23" },
    });
    const refund = await admin("PUT", `${invoicesOf(anna)}/${lower.invoice.id}/payment`, { paidDate: "2026-12-28" });
    expect(refund.statusCode).toBe(409);
  });
});

describe("faktura dla FynraFinance", () => {
  it("czyta ją tylko serwer produktu z zakresem i aktywnym dostępem firmy", async () => {
    const [anna, olga] = [await createCompany("Acme"), await createCompany("Globex")];
    const { invoice } = await add(anna);
    const path = `/products/${finance.key}/invoices/${anna.organizationId}/${invoice.id}`;
    expect((await asProduct(path)).statusCode).toBe(403);
    await grantEntitlement(db, { organization: anna.organizationId, product: finance.key });
    await grantEntitlement(db, { organization: olga.organizationId, product: finance.key });

    const response = await asProduct(path);
    expect(response.statusCode, response.body).toBe(200);
    const { createdBy, ...expected } = invoice;
    expect(createdBy.name).toBe(operator.name);
    expect(response.json().data satisfies ProductInvoice).toEqual({
      ...expected,
      pdf: { url: expect.any(String), expiresAt: expect.any(String) },
    });

    expect((await asProduct(path, { scope: "core:usage.report" })).statusCode).toBe(403);
    expect((await asProduct(path, { client: "inny-web" })).statusCode).toBe(403);
    const inOther = `/products/${finance.key}/invoices/${olga.organizationId}/${invoice.id}`;
    expect((await asProduct(inOther)).statusCode).toBe(404);
  });
});

describe("faktury po usunięciu danych firmy", () => {
  it("widzi je tylko zespół Monorise, a po terminie Core usuwa je z plikami", async () => {
    const anna = await createCompany("Acme");
    const kept = await add(anna);
    // Faktura z 2019 roku była potrzebna do końca 2025
    const expired = await add(anna, {
      issueDate: "2019-12-31",
      ksefNumber: createKsefNumber(SELLER_TAX_ID, "2019-12-31"),
    });
    const filesOf = (id: string) => [...storage.objects.keys()].filter((key) => key.includes(id)).length;
    // Dopóki firma istnieje, jej faktury zostają wszystkie
    await deleteExpiredInvoices(db, storage);
    expect(await countInvoices(anna)).toBe(2);

    await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.organization.delete({ where: { id: anna.organizationId } }),
    );
    const retained = async () => {
      const response = await admin("GET", "/retained-invoices?limit=100");
      expect(response.statusCode, response.body).toBe(200);
      return (response.json().data as RetainedInvoice[]).filter(
        ({ organizationId }) => organizationId === anna.organizationId,
      );
    };
    expect(await retained()).toEqual([
      expect.objectContaining({ id: expired.invoice.id, deleteAfter: "2025-12-31" }),
      expect.objectContaining({ id: kept.invoice.id, deleteAfter: "2032-12-31", createdBy: kept.invoice.createdBy }),
    ]);
    const download = await admin("POST", `${invoicesOf(anna)}/${kept.invoice.id}/files/pdf/download`);
    expect(download.statusCode, download.body).toBe(200);
    // Bez firmy nie ma już listy firmy ani zmiany wpłaty
    expect((await admin("GET", invoicesOf(anna))).statusCode).toBe(404);
    const payment = await admin("PUT", `${invoicesOf(anna)}/${kept.invoice.id}/payment`, { paidDate: "2026-12-28" });
    expect(payment.statusCode).toBe(404);

    expect(await deleteExpiredInvoices(db, storage)).toBeGreaterThanOrEqual(1);
    expect((await retained()).map(({ id }) => id)).toEqual([kept.invoice.id]);
    expect(filesOf(expired.invoice.id)).toBe(0);
    expect(filesOf(kept.invoice.id)).toBe(3);
  });
});
