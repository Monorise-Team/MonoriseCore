import {
  CORE_PERMISSIONS,
  DATA_REQUESTS_WRITE_SCOPE,
  PORTAL_CLIENT_ID,
  type DataExport,
  type DataExportFileUpload,
} from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimDataExport,
  completeDataExportPart,
  EXPORT_DEADLINE_MS,
  EXPORT_TTL_MS,
  processAttentionDataExport,
} from "../src/data-exports.js";
import { createInMemoryExportStorage, type InMemoryExportStorage } from "../src/export-storage.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Eksport danych firmy (ADR-0120, MonoriseCore#212). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const DAY = 24 * 60 * 60 * 1000;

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
  email: string;
}

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const tasks = { key: `expt${suffix}`, client: `expt${suffix}-web`, name: "KivoTasks" };
const time = { key: `expm${suffix}`, client: `expm${suffix}-web`, name: "TimoTime" };

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let storage: InMemoryExportStorage;
let anna: Person;
let manager: Person;
let olga: Person;
let tasksProductId: string;
let timeProductId: string;
let createdPortalClient = false;
let counter = 0;

async function addPerson(organizationId: string, firstName: string): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName}.${suffix}.${++counter}@export.test`.toLowerCase();
  await db.authUser.create({
    data: { id: accountId, name: `${firstName} Testowy`, email, emailVerified: true },
  });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({
      data: { id: employeeId, organizationId, firstName, lastName: "Testowy", workEmail: email, status: "ACTIVE" },
    });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
  });
  return { organizationId, accountId, employeeId, email };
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

async function entitle(organizationId: string, productKey: string) {
  await withOrganization(db, organizationId, async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    const product = await tx.product.findUniqueOrThrow({ where: { key: productKey }, select: { id: true } });
    await tx.entitlement.create({
      data: {
        id: uuidv7(),
        organizationId,
        productId: product.id,
        sourceType: "MANUAL",
        status: "ACTIVE",
        startsAt: new Date(Date.now() - 10 * DAY),
      },
    });
  });
}

function sign(claims: Record<string, unknown>, subject: string) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

async function asUser(
  person: Person,
  method: "GET" | "POST",
  path: string,
  options: { headers?: Record<string, string>; payload?: Record<string, unknown> } = {},
) {
  const token = await sign(
    { org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0, amr: ["pwd"] },
    person.accountId,
  );
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
    ...(options.payload ? { payload: options.payload } : {}),
  });
}

async function asProduct(
  client: string,
  method: "POST" | "PUT",
  path: string,
  payload?: Record<string, unknown>,
  scope = DATA_REQUESTS_WRITE_SCOPE,
) {
  const token = await sign({ client_id: client, azp: client, scope }, client);
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

async function cleanCompanyExports(organizationId: string) {
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.dataExportFile.deleteMany({ where: { organizationId } });
    await tx.dataExportPart.deleteMany({ where: { organizationId } });
    await tx.dataExport.deleteMany({ where: { organizationId } });
    await tx.mailOutbox.deleteMany({ where: { organizationId } });
    await tx.notification.deleteMany({ where: { organizationId } });
  });
}

async function setExportCreatedAt(organizationId: string, exportId: string, createdAt: Date) {
  await withOrganization(ownerDb, organizationId, (tx) =>
    tx.dataExport.update({ where: { id: exportId }, data: { createdAt } }),
  );
}

beforeAll(async () => {
  await registerCorePermissions(db);
  storage = createInMemoryExportStorage();
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-data-exports" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    exportStorage: storage,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });

  const existingPortal = await ownerDb.authOAuthClient.findUnique({ where: { clientId: PORTAL_CLIENT_ID } });
  if (!existingPortal) {
    await ownerDb.authOAuthClient.create({
      data: { id: uuidv7(), clientId: PORTAL_CLIENT_ID, uri: "http://portal.localhost:3400", redirectUris: [] },
    });
    createdPortalClient = true;
  }

  tasksProductId = uuidv7();
  timeProductId = uuidv7();
  await db.product.create({
    data: { id: tasksProductId, key: tasks.key, name: tasks.name, registrationClientId: tasks.client },
  });
  await db.product.create({
    data: { id: timeProductId, key: time.key, name: time.name, registrationClientId: time.client },
  });

  anna = await createCompany("Acme Export", "Anna");
  manager = await addPerson(anna.organizationId, "Marek");
  olga = await createCompany("Globex Export", "Olga");
  await entitle(anna.organizationId, tasks.key);

  await withOrganization(db, anna.organizationId, async (tx) => {
    const permission = await tx.permission.findUniqueOrThrow({
      where: { key: CORE_PERMISSIONS.keys["organization.manage"] },
      select: { id: true },
    });
    const role = await tx.role.create({
      data: { id: uuidv7(), organizationId: anna.organizationId, productId: null, name: "Zarząd" },
    });
    await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: anna.organizationId,
        accountId: manager.accountId,
        roleId: role.id,
        scopeType: "ORGANIZATION",
        grantedByAccountId: anna.accountId,
      },
    });
  });
});

afterAll(async () => {
  await app?.close();
  const accountIds: string[] = [];
  for (const owner of [anna, olga]) {
    if (!owner) continue;
    await cleanCompanyExports(owner.organizationId);
    await withOrganization(ownerDb, owner.organizationId, async (tx) => {
      accountIds.push(...(await tx.account.findMany({ select: { id: true } })).map(({ id }) => id));
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: owner.organizationId } });
    });
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await ownerDb.product.deleteMany({ where: { id: { in: [tasksProductId, timeProductId] } } });
  if (createdPortalClient) {
    await ownerDb.authOAuthClient.deleteMany({ where: { clientId: PORTAL_CLIENT_ID } });
  }
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("eksport danych firmy (ADR-0120)", () => {
  it("ogranicza dostęp do Ownera, izoluje firmy i pilnuje limitu jednego eksportu na 24 godziny", async () => {
    await cleanCompanyExports(anna.organizationId);
    await cleanCompanyExports(olga.organizationId);

    const deniedCreate = await asUser(manager, "POST", "/data-exports");
    expect(deniedCreate.statusCode).toBe(403);
    expect(deniedCreate.json().error.code).toBe("PERMISSION_DENIED");

    const deniedList = await asUser(manager, "GET", "/data-exports");
    expect(deniedList.statusCode).toBe(403);

    const created = await asUser(anna, "POST", "/data-exports");
    expect(created.statusCode).toBe(201);
    const data = created.json().data as DataExport;
    expect(data.status).toBe("PREPARING");
    expect(data.parts.map((part) => part.product)).toEqual([null, tasks.key]);

    const tooSoon = await asUser(anna, "POST", "/data-exports");
    expect(tooSoon.statusCode).toBe(409);
    expect(tooSoon.json().error.message).toContain("Kolejny eksport danych firmy możesz zlecić od");

    const olgaList = await asUser(olga, "GET", "/data-exports");
    expect(olgaList.statusCode).toBe(200);
    expect(olgaList.json().data).toEqual([]);
  });

  it("przechodzi pełną ścieżkę od zlecenia i weryfikacji rozmiaru do READY, e-maila i pobrania", async () => {
    await cleanCompanyExports(anna.organizationId);

    const createRes = await asUser(anna, "POST", "/data-exports", {
      headers: { "idempotency-key": `exp-full-${suffix}` },
    });
    expect(createRes.statusCode).toBe(201);
    const replayRes = await asUser(anna, "POST", "/data-exports", {
      headers: { "idempotency-key": `exp-full-${suffix}` },
    });
    expect(replayRes.headers["idempotency-replayed"]).toBe("true");
    const exported = createRes.json().data as DataExport;

    // Izolacja produktów: inny klient nie może pobrać, dodać ani zamknąć części KivoTasks
    const wrongClaim = await asProduct(time.client, "POST", `/products/${tasks.key}/data-exports/claim`);
    expect(wrongClaim.statusCode).toBe(403);

    const claimRes = await asProduct(tasks.client, "POST", `/products/${tasks.key}/data-exports/claim`);
    expect(claimRes.statusCode).toBe(200);
    const claimed = claimRes.json().data as {
      organizationId: string;
      organizationName: string;
      exportId: string;
      attempt: number;
      leaseUntil: string;
    };
    expect(claimed.exportId).toBe(exported.id);
    expect(claimed.organizationId).toBe(anna.organizationId);
    expect(claimed.attempt).toBe(1);

    const otherProductFile = await asProduct(
      time.client,
      "POST",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${time.key}/files`,
      { attempt: 1, sizeBytes: 100 },
    );
    expect(otherProductFile.statusCode).toBe(404);

    const otherProductComplete = await asProduct(
      time.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${time.key}`,
      { attempt: 1 },
    );
    expect(otherProductComplete.statusCode).toBe(404);

    const file1Res = await asProduct(
      tasks.client,
      "POST",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}/files`,
      { attempt: 1, sizeBytes: 100 },
    );
    expect(file1Res.statusCode).toBe(201);
    const file1 = file1Res.json().data as DataExportFileUpload;

    const file2Res = await asProduct(
      tasks.client,
      "POST",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}/files`,
      { attempt: 1, sizeBytes: 250 },
    );
    expect(file2Res.statusCode).toBe(201);
    const file2 = file2Res.json().data as DataExportFileUpload;

    // Brak pliku w magazynie -> 409
    const missingRes = await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}`,
      { attempt: 1 },
    );
    expect(missingRes.statusCode).toBe(409);

    storage.setObject(`exports/${anna.organizationId}/${exported.id}/${file1.id}.zip`, 100);
    storage.setObject(`exports/${anna.organizationId}/${exported.id}/${file2.id}.zip`, 999);
    const wrongSizeRes = await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}`,
      { attempt: 1 },
    );
    expect(wrongSizeRes.statusCode).toBe(409);

    storage.setObject(`exports/${anna.organizationId}/${exported.id}/${file2.id}.zip`, 250);
    const completeRes = await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}`,
      { attempt: 1 },
    );
    expect(completeRes.statusCode).toBe(200);
    const repeatRes = await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${exported.id}/products/${tasks.key}`,
      { attempt: 1 },
    );
    expect(repeatRes.statusCode).toBe(200);
    expect(repeatRes.json().data.completedAt).toBe(completeRes.json().data.completedAt);

    // Część Core kończymy funkcją wewnętrzną
    const coreClaim = await withOrganization(ownerDb, anna.organizationId, async (tx) => {
      const part = await tx.dataExportPart.findFirstOrThrow({
        where: { exportId: exported.id, productId: null },
      });
      return tx.dataExportPart.update({
        where: { id: part.id },
        data: { attempt: 1, leaseUntil: new Date(Date.now() + 30 * 60 * 1000) },
      });
    });
    const coreFileId = uuidv7();
    const coreKey = `exports/${anna.organizationId}/${exported.id}/${coreFileId}.zip`;
    await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExportFile.create({
        data: {
          id: coreFileId,
          organizationId: anna.organizationId,
          partId: coreClaim.id,
          attempt: 1,
          number: 1,
          storageKey: coreKey,
          sizeBytes: 64n,
        },
      }),
    );
    storage.setObject(coreKey, 64);
    const coreDone = await completeDataExportPart(db, storage, {
      organizationId: anna.organizationId,
      exportId: exported.id,
      productId: null,
      attempt: 1,
    });
    expect(coreDone.mailQueued).toBe(true);

    const listRes = await asUser(anna, "GET", "/data-exports");
    const ready = (listRes.json().data as DataExport[])[0]!;
    expect(ready.status).toBe("READY");
    expect(ready.readyAt).not.toBeNull();
    expect(ready.expiresAt).not.toBeNull();
    expect(ready.parts[1]?.files.map((file) => file.name)).toEqual(["KivoTasks-1.zip", "KivoTasks-2.zip"]);

    const notifications = await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.notification.findMany({ where: { category: "account" } }),
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.actionUrl).toContain("/settings/data-export");

    // Inna firma dostaje 404 przy pobieraniu pliku
    const foreignDownload = await asUser(olga, "POST", `/data-exports/${exported.id}/files/${file1.id}/download`);
    expect(foreignDownload.statusCode).toBe(404);

    const downloadRes = await asUser(anna, "POST", `/data-exports/${exported.id}/files/${file1.id}/download`);
    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.json().data.url).toContain("https://");

    const audit = await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.auditLog.findFirst({ where: { action: "organization.data_export.downloaded", resourceId: exported.id } }),
    );
    expect(audit).not.toBeNull();
  });

  it("odrzuca starą próbę po wygaśnięciu dzierżawy i ukrywa jej pliki", async () => {
    await cleanCompanyExports(anna.organizationId);
    const created = (await asUser(anna, "POST", "/data-exports")).json().data as DataExport;

    const first = await claimDataExport(db, tasksProductId);
    expect(first?.attempt).toBe(1);

    const oldFile = (
      await asProduct(
        tasks.client,
        "POST",
        `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}/files`,
        { attempt: 1, sizeBytes: 50 },
      )
    ).json().data as DataExportFileUpload;
    storage.setObject(`exports/${anna.organizationId}/${created.id}/${oldFile.id}.zip`, 50);

    await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExportPart.updateMany({
        where: { exportId: created.id, productId: tasksProductId },
        data: { leaseUntil: new Date(Date.now() - 1000) },
      }),
    );

    const second = await claimDataExport(db, tasksProductId);
    expect(second?.attempt).toBe(2);

    const staleAdd = await asProduct(
      tasks.client,
      "POST",
      `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}/files`,
      { attempt: 1, sizeBytes: 50 },
    );
    expect(staleAdd.statusCode).toBe(409);

    const staleComplete = await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}`,
      { attempt: 1 },
    );
    expect(staleComplete.statusCode).toBe(409);

    const newFile = (
      await asProduct(
        tasks.client,
        "POST",
        `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}/files`,
        { attempt: 2, sizeBytes: 80 },
      )
    ).json().data as DataExportFileUpload;
    storage.setObject(`exports/${anna.organizationId}/${created.id}/${newFile.id}.zip`, 80);

    await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}`,
      { attempt: 2 },
    );

    const listed = ((await asUser(anna, "GET", "/data-exports")).json().data as DataExport[])[0]!;
    const tasksPart = listed.parts.find((part) => part.product === tasks.key)!;
    expect(tasksPart.files.map((file) => file.id)).toEqual([newFile.id]);

    const staleDownload = await asUser(anna, "POST", `/data-exports/${created.id}/files/${oldFile.id}/download`);
    expect(staleDownload.statusCode).toBe(404);
  });

  it("nie kończy części, gdy nowa próba zaczyna się w trakcie potwierdzania", async () => {
    await cleanCompanyExports(anna.organizationId);
    const created = (await asUser(anna, "POST", "/data-exports")).json().data as DataExport;
    await claimDataExport(db, tasksProductId);
    const path = `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}`;
    const file = (await asProduct(tasks.client, "POST", `${path}/files`, { attempt: 1, sizeBytes: 50 })).json()
      .data as DataExportFileUpload;
    storage.setObject(`exports/${anna.organizationId}/${created.id}/${file.id}.zip`, 50);

    // Druga próba trzyma wiersz części, więc potwierdzenie pierwszej odczyta jeszcze starą próbę i poczeka na zapis.
    let completion: ReturnType<typeof asProduct> | undefined;
    await withOrganization(ownerDb, anna.organizationId, async (tx) => {
      await tx.dataExportPart.updateMany({
        where: { exportId: created.id, productId: tasksProductId },
        data: { attempt: 2 },
      });
      completion = asProduct(tasks.client, "PUT", path, { attempt: 1 });
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    expect((await completion!).statusCode).toBe(409);
    const part = await withOrganization(db, anna.organizationId, (tx) =>
      tx.dataExportPart.findFirstOrThrow({ where: { exportId: created.id, productId: tasksProductId } }),
    );
    expect(part).toMatchObject({ attempt: 2, completedAt: null });
  });

  it("po 24 h oznacza PARTIAL raz z jednym alertem, a spóźniona część kończy eksport jako READY", async () => {
    await cleanCompanyExports(anna.organizationId);
    const created = (await asUser(anna, "POST", "/data-exports")).json().data as DataExport;
    await setExportCreatedAt(anna.organizationId, created.id, new Date(Date.now() - EXPORT_DEADLINE_MS - 60_000));

    const alerts: string[][] = [];
    const results = await Promise.all([
      processAttentionDataExport(
        db,
        storage,
        { organizationId: anna.organizationId, exportId: created.id },
        { onPartialAlert: (alert) => alerts.push(alert.missingProducts) },
      ),
      processAttentionDataExport(
        db,
        storage,
        { organizationId: anna.organizationId, exportId: created.id },
        { onPartialAlert: (alert) => alerts.push(alert.missingProducts) },
      ),
    ]);
    expect(results.filter((item) => item === "partial")).toHaveLength(1);
    expect(alerts).toHaveLength(1);

    const firstMails = await withOrganization(ownerDb, anna.organizationId, (tx) => tx.notification.findMany());
    expect(firstMails).toHaveLength(1);
    expect(firstMails[0]?.body).toContain("żadna część");

    // Spóźnione ukończenie obu części daje READY i drugi e-mail
    const claimed = await claimDataExport(db, tasksProductId);
    const upload = (
      await asProduct(
        tasks.client,
        "POST",
        `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}/files`,
        { attempt: claimed!.attempt, sizeBytes: 42 },
      )
    ).json().data as DataExportFileUpload;
    storage.setObject(`exports/${anna.organizationId}/${created.id}/${upload.id}.zip`, 42);
    await asProduct(
      tasks.client,
      "PUT",
      `/organizations/${anna.organizationId}/data-exports/${created.id}/products/${tasks.key}`,
      { attempt: claimed!.attempt },
    );

    const corePart = await withOrganization(ownerDb, anna.organizationId, async (tx) => {
      const part = await tx.dataExportPart.findFirstOrThrow({ where: { exportId: created.id, productId: null } });
      return tx.dataExportPart.update({
        where: { id: part.id },
        data: { attempt: 1, leaseUntil: new Date(Date.now() + 30 * 60 * 1000) },
      });
    });
    const coreFileId = uuidv7();
    const coreKey = `exports/${anna.organizationId}/${created.id}/${coreFileId}.zip`;
    await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExportFile.create({
        data: {
          id: coreFileId,
          organizationId: anna.organizationId,
          partId: corePart.id,
          attempt: 1,
          number: 1,
          storageKey: coreKey,
          sizeBytes: 12n,
        },
      }),
    );
    storage.setObject(coreKey, 12);
    await completeDataExportPart(db, storage, {
      organizationId: anna.organizationId,
      exportId: created.id,
      productId: null,
      attempt: 1,
    });

    const refreshed = ((await asUser(anna, "GET", "/data-exports")).json().data as DataExport[])[0]!;
    expect(refreshed.status).toBe("READY");
    const allMails = await withOrganization(ownerDb, anna.organizationId, (tx) => tx.notification.findMany());
    expect(allMails).toHaveLength(2);
  });

  it("przy wygasaniu usuwa obiekty wszystkich prób i nie oznacza EXPIRED przy błędzie magazynu", async () => {
    await cleanCompanyExports(anna.organizationId);
    const created = (await asUser(anna, "POST", "/data-exports")).json().data as DataExport;

    const part = await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExportPart.findFirstOrThrow({ where: { exportId: created.id, productId: tasksProductId } }),
    );
    const attempt1File = uuidv7();
    const attempt2File = uuidv7();
    const key1 = `exports/${anna.organizationId}/${created.id}/${attempt1File}.zip`;
    const key2 = `exports/${anna.organizationId}/${created.id}/${attempt2File}.zip`;
    storage.setObject(key1, 10);
    storage.setObject(key2, 20);
    await withOrganization(ownerDb, anna.organizationId, async (tx) => {
      await tx.dataExportFile.createMany({
        data: [
          {
            id: attempt1File,
            organizationId: anna.organizationId,
            partId: part.id,
            attempt: 1,
            number: 1,
            storageKey: key1,
            sizeBytes: 10n,
          },
          {
            id: attempt2File,
            organizationId: anna.organizationId,
            partId: part.id,
            attempt: 2,
            number: 1,
            storageKey: key2,
            sizeBytes: 20n,
          },
        ],
      });
      await tx.dataExport.update({
        where: { id: created.id },
        data: {
          status: "READY",
          readyAt: new Date(Date.now() - EXPORT_TTL_MS - 60_000),
          expiresAt: new Date(Date.now() - 60_000),
        },
      });
    });

    storage.setDeleteFailure(new Error("S3 niedostępne"));
    await expect(
      processAttentionDataExport(db, storage, { organizationId: anna.organizationId, exportId: created.id }),
    ).rejects.toThrow("S3 niedostępne");
    const stillReady = await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExport.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(stillReady.status).toBe("READY");

    storage.setDeleteFailure(null);
    const expired = await processAttentionDataExport(db, storage, {
      organizationId: anna.organizationId,
      exportId: created.id,
    });
    expect(expired).toBe("expired");
    expect(storage.objects.has(key1)).toBe(false);
    expect(storage.objects.has(key2)).toBe(false);

    const remainingFiles = await withOrganization(ownerDb, anna.organizationId, (tx) =>
      tx.dataExportFile.count({ where: { part: { exportId: created.id } } }),
    );
    expect(remainingFiles).toBe(0);
  });
});
