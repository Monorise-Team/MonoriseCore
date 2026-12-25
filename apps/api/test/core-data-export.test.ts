import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, Prisma, uuidv7, withOrganization } from "@core/db";
import { writeExport, type ExportWriter } from "@monorise-team/sdk/exports";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  collectCoreData,
  EXPORTED_MODELS,
  NOT_EXPORTED_MODELS,
  workScheduleText,
  type CollectCoreDataOptions,
} from "../src/core-data-export.js";
import { createCoreDataExports } from "../src/core-data-export-loop.js";
import { createDataExport } from "../src/data-exports.js";
import { anonymizeEmployee } from "../src/data-requests.js";
import { createInMemoryExportStorage } from "../src/export-storage.js";
import { createInvoiceRow } from "./ksef-files.js";

/** Część samego Core w eksporcie danych firmy (ADR-0120, MonoriseCore#214). */

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const SECRETS = [
  "tajny-skrot-hasla",
  "tajny-skrot-domeny",
  "tajny-skrot-zaproszenia",
  "tajny-sekret-mfa",
  "tajny-token",
].map((value) => `${value}-${suffix}`);
const [PASSWORD_HASH, DOMAIN_HASH, INVITATION_HASH, MFA_SECRET, AUDIT_SECRET] = SECRETS as [
  string,
  string,
  string,
  string,
  string,
];
const AUDIT_ENTRIES = 7;

type Row = Record<string, unknown>;

interface Company {
  id: string;
  accountId: string;
  employeeId: string;
  unitId: string;
}

let acme: Company;
let beta: Company;
let jan: { accountId: string; employeeId: string };
let productId: string;
let templateId: string;

async function addPerson(organizationId: string, firstName: string, lastName: string) {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName}.${lastName}.${suffix}@core-export.test`.toLowerCase();
  await db.authUser.create({
    data: { id: accountId, name: `${firstName} ${lastName}`, email, emailVerified: true, twoFactorEnabled: true },
  });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({
      data: {
        id: employeeId,
        organizationId,
        firstName,
        lastName,
        workEmail: email,
        workSchedule: { "1": 480, "2": 450, "7": 0 },
      },
    });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  return { accountId, employeeId };
}

/** Firma z jednostką, własną rolą, zaproszeniem, dniem wolnym, domeną i wpisami w dzienniku. */
async function createCompany(name: string, ownerName: string): Promise<Company> {
  const id = uuidv7();
  await withOrganization(db, id, (tx) =>
    tx.organization.create({ data: { id, name, createdVia: "SELF_SIGNUP", status: "ACTIVE" } }),
  );
  const owner = await addPerson(id, ownerName, name);
  const unitId = uuidv7();
  await withOrganization(db, id, async (tx) => {
    await tx.organization.update({ where: { id }, data: { ownerAccountId: owner.accountId } });
    await tx.organizationDomain.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        domain: `${name}-${suffix}.test`.toLowerCase(),
        verificationMethod: "DNS_TXT",
        verificationTokenHash: DOMAIN_HASH,
      },
    });
    await tx.organizationDayOff.create({
      data: { id: uuidv7(), organizationId: id, date: new Date("2026-12-31"), name: `Sylwester ${name}` },
    });
    await tx.billingProfile.create({
      data: {
        organizationId: id,
        legalName: `${name} sp. z o.o.`,
        taxId: "1234563218",
        addressLine1: "ul. Długa 1",
        postalCode: "30-001",
        city: "Kraków",
        countryCode: "PL",
        invoiceEmail: `faktury-${name}@core-export.test`.toLowerCase(),
      },
    });
    await tx.organizationUnit.create({
      data: { id: unitId, organizationId: id, name: `Biuro ${name}`, type: "BRANCH" },
    });
    await tx.unitMembership.create({
      data: { id: uuidv7(), organizationId: id, unitId, employeeId: owner.employeeId, role: "LEADER" },
    });
    const roleId = uuidv7();
    await tx.role.create({ data: { id: roleId, organizationId: id, name: `Biuro podróży ${name}` } });
    for (const [assigned, scopeType] of [
      [roleId, "UNIT"],
      [templateId, "ORGANIZATION"],
    ] as const) {
      await tx.roleAssignment.create({
        data: {
          id: uuidv7(),
          organizationId: id,
          accountId: owner.accountId,
          roleId: assigned,
          scopeType,
          scopeId: scopeType === "UNIT" ? unitId : null,
          grantedByAccountId: owner.accountId,
        },
      });
    }
    await tx.usageRecord.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        productId,
        limitKey: "storage.bytes",
        used: 4096n,
        measuredAt: new Date(),
      },
    });
    const grantId = uuidv7();
    await tx.supportAccessGrant.create({
      data: {
        id: grantId,
        organizationId: id,
        reason: `Zgłoszenie ${name}`,
        grantedByAccountId: owner.accountId,
        startsAt: new Date("2026-12-20T10:00:00.000Z"),
        expiresAt: new Date("2026-12-22T10:00:00.000Z"),
      },
    });
    await tx.supportAccessGrantProduct.create({ data: { organizationId: id, grantId, productId } });
    const enteredAt = new Date("2026-12-20T11:00:00.000Z");
    await tx.supportAccessEntry.create({
      data: {
        id: uuidv7(),
        organizationId: id,
        grantId,
        productId,
        operatorId: uuidv7(),
        operatorName: `Operator ${name}`,
        ticketHash: createHash("sha256").update(`bilet ${id}`).digest("hex"),
        ticketExpiresAt: new Date(enteredAt.getTime() + 60_000),
        enteredAt,
        createdAt: enteredAt,
      },
    });
    // Kilka wpisów w tej samej milisekundzie, żeby strony dziennika dzieliły się także w środku jednego czasu
    const createdAt = new Date("2026-12-22T10:00:00.000Z");
    for (let index = 0; index < AUDIT_ENTRIES; index++) {
      await tx.auditLog.create({
        data: {
          id: uuidv7(createdAt.getTime() + index),
          organizationId: id,
          actorType: index === 0 ? "OPERATOR" : "ACCOUNT",
          actorAccountId: index === 0 ? null : owner.accountId,
          action: "organization.updated",
          resourceType: "organization",
          resourceId: id,
          metadata: { index, name, inviteToken: AUDIT_SECRET },
          createdAt: index < 5 ? createdAt : new Date(createdAt.getTime() + index),
        },
      });
    }
  });
  return { id, ...owner, unitId };
}

const storage = createInMemoryExportStorage();

/** Zbiera tabele do pamięci w kształcie pliku JSON, a pliki do `files`. */
async function collect(
  organizationId: string,
  options: Partial<CollectCoreDataOptions> = {},
  files = new Map<string, Uint8Array>(),
) {
  const tables = new Map<string, Row[]>();
  const writer: ExportWriter = {
    addTable: async ({ name, columns, rows }) => {
      const list: Row[] = [];
      for await (const row of rows) list.push(Object.fromEntries(columns.map(({ key, value }) => [key, value(row)])));
      tables.set(name, list);
    },
    addFile: async ({ path, data }) => {
      files.set(path, data as Uint8Array);
    },
    describeFolder: () => {},
  };
  const job = { organizationId, organizationName: "Acme", exportId: uuidv7(), attempt: 1 };
  await collectCoreData(db, writer, job, new AbortController().signal, { storage, ...options });
  return tables;
}

const asText = (tables: Map<string, Row[]>) =>
  JSON.stringify([...tables], (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));

beforeAll(async () => {
  const product = await db.product.create({
    data: { id: uuidv7(), key: `cexp${suffix}`, name: "KivoTasks", registrationClientId: `cexp${suffix}-web` },
  });
  productId = product.id;
  templateId = uuidv7();
  await ownerDb.role.create({ data: { id: templateId, key: `cexp${suffix}.manager`, name: "Kierownik", productId } });
  await ownerDb.role.create({ data: { id: uuidv7(), key: `cexp${suffix}.unused`, name: "Nieużywana", productId } });

  acme = await createCompany("Acme", "Anna");
  beta = await createCompany("Beta", "Olga");
  jan = await addPerson(acme.id, "Jan", "Kowalski");
  await withOrganization(db, acme.id, async (tx) => {
    await tx.invitation.create({
      data: {
        id: uuidv7(),
        organizationId: acme.id,
        accountId: acme.accountId,
        email: "anna@core-export.test",
        normalizedEmail: "anna@core-export.test",
        tokenHash: INVITATION_HASH,
        expiresAt: new Date(),
        status: "ACCEPTED",
        acceptedAt: new Date(),
      },
    });
  });
  await db.authCredential.create({
    data: {
      id: uuidv7(),
      accountId: acme.accountId,
      userId: acme.accountId,
      providerId: "credential",
      password: PASSWORD_HASH,
    },
  });
  await db.authTwoFactor.create({
    data: { id: uuidv7(), userId: acme.accountId, secret: MFA_SECRET, backupCodes: MFA_SECRET },
  });
});

afterAll(async () => {
  const accountIds: string[] = [];
  for (const company of [acme, beta]) {
    if (!company) continue;
    await withOrganization(ownerDb, company.id, async (tx) => {
      accountIds.push(...(await tx.account.findMany({ select: { id: true } })).map(({ id }) => id));
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: company.id } });
    });
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await ownerDb.role.deleteMany({ where: { productId } });
  await ownerDb.product.deleteMany({ where: { id: productId } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("część Core w eksporcie danych firmy", () => {
  it("oddaje dane firmy z nazwami, a z innej firmy i z sekretów nic", async () => {
    const tables = await collect(acme.id, { storageLimitBytes: 10_000 });

    expect(tables.get("firma")).toMatchObject([{ name: "Acme", status: "Aktywna", owner: "Anna Acme" }]);
    expect(tables.get("dni-wolne-firmy")).toMatchObject([{ date: "2026-12-31", name: "Sylwester Acme" }]);
    expect(tables.get("dane-do-faktury")).toMatchObject([{ legalName: "Acme sp. z o.o.", taxId: "1234563218" }]);
    expect(tables.get("osoby-w-jednostkach")).toMatchObject([
      { employee: "Anna Acme", unit: "Biuro Acme", role: "Kierownik" },
    ]);
    expect(tables.get("pracownicy")).toMatchObject([
      { firstName: "Anna", accountId: acme.accountId, workSchedule: "pon. 8 h, wt. 7 h 30 min" },
      { firstName: "Jan", status: "Zatrudnienie trwa" },
    ]);
    expect(tables.get("konta")).toMatchObject([
      { employee: "Anna Acme", status: "Aktywne", twoFactorEnabled: true },
      { employee: "Jan Kowalski" },
    ]);
    expect(tables.get("zaproszenia")).toMatchObject([{ employee: "Anna Acme", status: "Przyjęte" }]);
    expect(new Set(tables.get("role")!.map(({ name, origin }) => `${name}: ${origin}`))).toEqual(
      new Set(["Biuro podróży Acme: Rola firmy", "Kierownik: Gotowa rola"]),
    );
    expect(tables.get("przypisania-rol")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "Biuro podróży Acme", scopeType: "Jednostka", unit: "Biuro Acme" }),
        expect.objectContaining({ role: "Kierownik", scopeType: "Cała firma", unit: null }),
      ]),
    );
    expect(tables.get("miejsce-na-pliki")).toMatchObject([{ application: "KivoTasks", used: 4096n, limit: 10_000 }]);
    expect(tables.get("dostep-serwisowy")).toMatchObject([
      { application: "KivoTasks", kind: "Zgoda Ownera", reason: "Zgłoszenie Acme", grantedBy: "Anna Acme" },
    ]);
    const [entry, ...otherEntries] = tables.get("wejscia-serwisowe")!;
    expect(otherEntries).toEqual([]);
    expect(entry).toMatchObject({ application: "KivoTasks", operator: "Operator Acme" });
    expect(Object.keys(entry!)).not.toContain("ticketHash");

    const text = asText(tables);
    expect(text).not.toContain("Beta");
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it("oddaje faktury za Monorise z plikami", async () => {
    const row = createInvoiceRow(acme.id);
    const other = createInvoiceRow(beta.id);
    for (const invoice of [row, other]) {
      await withOrganization(db, invoice.organizationId, (tx) => tx.invoice.create({ data: invoice }));
      for (const name of ["faktura.pdf", "faktura.xml", "upo.xml"]) {
        const path = `invoices/${invoice.organizationId}/${invoice.id}/${name}`;
        await storage.put(path, Buffer.from(`${invoice.ksefNumber} ${name}`), "application/octet-stream");
      }
    }
    const files = new Map<string, Uint8Array>();
    const tables = await collect(acme.id, {}, files);
    expect(tables.get("faktury")).toMatchObject([
      { number: "FV 12/2026", ksefNumber: row.ksefNumber, kind: "Faktura", issueDate: "2026-12-28", gross: 1230 },
    ]);
    expect([...files].map(([path, data]) => [path, Buffer.from(data).toString()])).toEqual(
      ["faktura.pdf", "faktura.xml", "upo.xml"].map((name) => [
        `faktury/${row.ksefNumber}/${name}`,
        `${row.ksefNumber} ${name}`,
      ]),
    );
  });

  it("oddaje cały dziennik po kolei, także gdy strona kończy się w środku jednej milisekundy", async () => {
    for (const pageSize of [2, 3, AUDIT_ENTRIES]) {
      const rows = (await collect(acme.id, { pageSize })).get("dziennik")!;
      expect(rows.map(({ details }) => (JSON.parse(details as string) as { index: number }).index)).toEqual(
        Array.from({ length: AUDIT_ENTRIES }, (_, index) => index),
      );
      expect(rows.slice(0, 2)).toMatchObject([
        { actorType: "Wsparcie Monorise", actor: null },
        { actorType: "Osoba", actor: "Anna Acme", action: "Zaktualizowano dane firmy" },
      ]);
    }
  });

  it("po usunięciu danych osoby zna ją tylko jako „Usunięta osoba”", async () => {
    await withOrganization(db, acme.id, async (tx) => {
      await tx.employee.update({ where: { id: jan.employeeId }, data: { status: "FORMER" } });
      await tx.account.update({ where: { id: jan.accountId }, data: { status: "DEACTIVATED" } });
      await anonymizeEmployee(
        tx,
        { organizationId: acme.id, employeeId: jan.employeeId, confirmName: "Jan Kowalski", now: new Date() },
        { authorize: async () => {}, lockAccount: async () => {}, audit: async () => {} },
      );
    });
    const tables = await collect(acme.id);
    expect(tables.get("pracownicy")).toContainEqual(
      expect.objectContaining({
        id: jan.employeeId,
        firstName: "Usunięta osoba",
        status: "Dane usunięte",
        workEmail: null,
      }),
    );
    expect(tables.get("usuniecia-danych-osob")).toMatchObject([{ employeeId: jan.employeeId, application: null }]);
    expect(asText(tables)).not.toMatch(/jan\.|Kowalski/i);
  });

  it("tworzy prawdziwe archiwum", async () => {
    const tempDirectory = await mkdtemp(join(tmpdir(), "core-export-"));
    try {
      const sizes: number[] = [];
      const job = { organizationId: acme.id, organizationName: "Acme", exportId: uuidv7(), attempt: 1 };
      await writeExport({
        title: "Firma i pracownicy",
        tempDirectory,
        collect: (writer) => collectCoreData(db, writer, job, new AbortController().signal, { storage }),
        onArchive: async ({ path }) => {
          sizes.push((await stat(path)).size);
        },
      });
      expect(sizes).toHaveLength(1);
      expect(sizes[0]).toBeGreaterThan(1000);
      expect(await readdir(tempDirectory)).toEqual([]);
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("sama odbiera swoją część, wysyła archiwum i kończy eksport", async () => {
    const exported = await withOrganization(db, beta.id, (tx) =>
      createDataExport(
        tx,
        { organizationId: beta.id, requestedByAccountId: beta.accountId },
        { audit: async () => {} },
      ),
    );
    const wakeMailWorker = vi.fn();
    const onError = vi.fn();
    const loop = createCoreDataExports({
      db,
      storage,
      wakeMailWorker,
      onError,
      fetch: async (url, init) => {
        const key = decodeURIComponent(new URL(url).pathname.replace("/upload/", ""));
        storage.setObject(key, (init!.body as Blob).size);
        return new Response(null, { status: 200 });
      },
    });
    await loop.runOnce();

    expect(onError).not.toHaveBeenCalled();
    expect(wakeMailWorker).toHaveBeenCalledOnce();
    await withOrganization(db, beta.id, async (tx) => {
      expect(await tx.dataExport.findUniqueOrThrow({ where: { id: exported.id } })).toMatchObject({ status: "READY" });
      const [file, ...rest] = await tx.dataExportFile.findMany({});
      expect(rest).toEqual([]);
      expect(storage.objects.get(file!.storageKey)).toBe(Number(file!.sizeBytes));
      expect(
        await tx.auditLog.findFirst({ where: { action: "organization.data_export.core_completed" } }),
      ).toMatchObject({ actorType: "SYSTEM", resourceId: exported.id, metadata: { fileCount: 1 } });
    });
  });

  it("zna każdą tabelę w bazie", () => {
    expect([...EXPORTED_MODELS, ...Object.keys(NOT_EXPORTED_MODELS)].sort()).toEqual(
      Object.keys(Prisma.ModelName).sort(),
    );
  });

  it("zapisuje wymiar pracy tekstem", () => {
    expect(workScheduleText(null)).toBeNull();
    expect(workScheduleText({})).toBe("brak dni pracy");
    expect(workScheduleText({ "5": 45 })).toBe("pt. 45 min");
  });
});
