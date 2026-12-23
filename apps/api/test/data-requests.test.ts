import { CORE_PERMISSIONS, DATA_REQUESTS_WRITE_SCOPE, HR_PRODUCT_KEY, type DataRequest } from "@core/contracts";
import { createDb, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lockEmployee } from "../src/data-requests.js";
import { registerCorePermissions } from "../src/permissions-registry.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Usunięcie danych osoby i potwierdzenia produktów (ADR-0120, MonoriseCore#208). */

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
  firstName: string;
  lastName: string;
  email: string;
}

const suffix = uuidv7()
  .slice(-6)
  .replace(/[^a-z0-9]/g, "a");
const tasks = { key: `tasks${suffix}`, client: `tasks${suffix}-web`, name: "Zadania testowe" };
const time = { key: `time${suffix}`, client: `time${suffix}-web`, name: "Czas testowy" };
const old = { key: `old${suffix}`, client: `old${suffix}-web`, name: "Dawna aplikacja" };

let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let anna: Person; // Owner Acme (bez HiraHR)
let ewa: Person; // kadry Acme: `core.employees.manage` w całej firmie
let olga: Person; // Owner Globexu (z HiraHR)
let unitId: string;
let created = 0;

async function addPerson(
  organizationId: string,
  firstName: string,
  options: { status?: "ACTIVE" | "DEACTIVATED"; employeeStatus?: "ACTIVE" | "FORMER" } = {},
): Promise<Person> {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  // Niepowtarzalne nazwisko pozwala potem przeszukać całą bazę
  const lastName = `Testowy${suffix}${++created}`;
  const email = `${firstName}.${lastName}@data.test`.toLowerCase();
  await db.authUser.create({
    data: { id: accountId, name: `${firstName} ${lastName}`, email, emailVerified: true },
  });
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({
      data: {
        id: employeeId,
        organizationId,
        firstName,
        lastName,
        workEmail: email,
        jobTitle: `Stanowisko ${lastName}`,
        status: options.employeeStatus ?? "ACTIVE",
      },
    });
    await tx.account.create({
      data: {
        id: accountId,
        organizationId,
        employeeId,
        email,
        normalizedEmail: email,
        status: options.status ?? "ACTIVE",
      },
    });
  });
  return { organizationId, accountId, employeeId, firstName, lastName, email };
}

const leaver = (organizationId: string, firstName = "Jan") =>
  addPerson(organizationId, firstName, { status: "DEACTIVATED" });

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

/** Dostęp firmy do produktu z dowolnym okresem, także zakończonym. */
async function entitle(organizationId: string, productKey: string, endsAt: Date | null = null) {
  await withOrganization(db, organizationId, async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    const product = await tx.product.findUniqueOrThrow({ where: { key: productKey }, select: { id: true } });
    await tx.entitlement.create({
      data: {
        id: uuidv7(),
        organizationId,
        productId: product.id,
        sourceType: "MANUAL",
        status: endsAt ? "ENDED" : "ACTIVE",
        startsAt: new Date(Date.now() - 200 * DAY),
        endsAt,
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

async function as(
  person: Person,
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  payload?: Record<string, unknown>,
) {
  const token = await sign(
    { org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0, amr: ["pwd"] },
    person.accountId,
  );
  return app.inject({
    method,
    url: `/core/v1${path}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

const anonymize = (actor: Person, person: Person, confirmName = `${person.firstName} ${person.lastName}`) =>
  as(actor, "POST", `/employees/${person.employeeId}/anonymize`, { confirmName });

async function confirm(
  organizationId: string,
  requestId: string,
  product: { key: string; client: string },
  retention: unknown,
  options: { client?: string; scope?: string } = {},
) {
  const client = options.client ?? product.client;
  const token = await sign(
    { client_id: client, azp: client, scope: options.scope ?? DATA_REQUESTS_WRITE_SCOPE },
    client,
  );
  return app.inject({
    method: "PUT",
    url: `/core/v1/organizations/${organizationId}/data-requests/${requestId}/products/${product.key}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { retention },
  });
}

/** Tabele Core, w których został podany tekst. Nowa tabela z danymi osób sama trafia do tego sprawdzenia. */
async function tablesContaining(organizationId: string, text: string): Promise<string[]> {
  return withOrganization(ownerDb, organizationId, async (tx) => {
    const tables = await tx.$queryRaw<{ name: string }[]>`
      SELECT format('%I.%I', table_schema, table_name) AS name
      FROM information_schema.tables
      WHERE table_schema IN ('public', 'auth') AND table_type = 'BASE TABLE'`;
    const found: string[] = [];
    for (const { name } of tables) {
      const rows = await tx.$queryRawUnsafe<{ hits: number }[]>(
        `SELECT count(*)::int AS hits FROM ${name} AS t WHERE strpos(lower(to_jsonb(t)::text), $1) > 0`,
        text.toLowerCase(),
      );
      if (rows[0]!.hits > 0) found.push(name);
    }
    return found.sort();
  });
}

beforeAll(async () => {
  await registerCorePermissions(db);
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-data-requests" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  app = buildServer({
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  });
  for (const product of [tasks, time, old]) {
    await db.product.create({
      data: { id: uuidv7(), key: product.key, name: product.name, registrationClientId: product.client },
    });
  }
  await db.product.upsert({
    where: { key: HR_PRODUCT_KEY },
    create: { id: uuidv7(), key: HR_PRODUCT_KEY, name: "HiraHR" },
    update: {},
  });

  anna = await createCompany("Acme", "Anna");
  ewa = await addPerson(anna.organizationId, "Ewa");
  olga = await createCompany("Globex", "Olga");
  await entitle(anna.organizationId, tasks.key);
  await entitle(anna.organizationId, time.key, new Date(Date.now() - 10 * DAY));
  await entitle(anna.organizationId, old.key, new Date(Date.now() - 100 * DAY));
  await entitle(olga.organizationId, HR_PRODUCT_KEY);

  unitId = uuidv7();
  await withOrganization(db, anna.organizationId, async (tx) => {
    await tx.organizationUnit.create({
      data: { id: unitId, organizationId: anna.organizationId, name: "Oddział Kraków", type: "BRANCH" },
    });
    const permission = await tx.permission.findUniqueOrThrow({
      where: { key: CORE_PERMISSIONS.keys["employees.manage"] },
      select: { id: true },
    });
    const role = await tx.role.create({
      data: { id: uuidv7(), organizationId: anna.organizationId, productId: null, name: "Kadry" },
    });
    await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId: anna.organizationId,
        accountId: ewa.accountId,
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
    await withOrganization(ownerDb, owner.organizationId, async (tx) => {
      accountIds.push(...(await tx.account.findMany({ select: { id: true } })).map(({ id }) => id));
      await tx.roleAssignment.deleteMany({});
      await tx.organization.delete({ where: { id: owner.organizationId } });
    });
  }
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await ownerDb.product.deleteMany({ where: { key: { in: [tasks.key, time.key, old.key] } } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("usunięcie danych osoby (ADR-0120)", () => {
  it("czyści całą bazę Core z danych osoby i zleca to samo produktom firmy", async () => {
    const jan = await leaver(anna.organizationId);
    const fullName = `${jan.firstName} ${jan.lastName}`;
    await db.authCredential.create({
      data: {
        id: uuidv7(),
        userId: jan.accountId,
        accountId: jan.accountId,
        providerId: "credential",
        password: "skrót",
      },
    });
    const invitationId = uuidv7();
    await withOrganization(db, anna.organizationId, async (tx) => {
      await tx.unitMembership.create({
        data: {
          id: uuidv7(),
          organizationId: anna.organizationId,
          unitId,
          employeeId: jan.employeeId,
          role: "MEMBER",
        },
      });
      const { id: productId } = await tx.product.findUniqueOrThrow({ where: { key: tasks.key } });
      await tx.appAccess.create({
        data: {
          id: uuidv7(),
          organizationId: anna.organizationId,
          accountId: jan.accountId,
          productId,
          grantedByAccountId: anna.accountId,
        },
      });
      await tx.invitation.create({
        data: {
          id: invitationId,
          organizationId: anna.organizationId,
          accountId: jan.accountId,
          email: jan.email,
          normalizedEmail: jan.email,
          tokenHash: `skrót-${invitationId}`,
          status: "ACCEPTED",
          invitedByAccountId: anna.accountId,
          expiresAt: new Date(),
          acceptedAt: new Date(),
        },
      });
      await tx.pushDevice.create({
        data: {
          id: uuidv7(),
          organizationId: anna.organizationId,
          accountId: jan.accountId,
          clientId: "acme-mobile",
          platform: "IOS",
          token: `ExponentPushToken[${jan.accountId}]`,
        },
      });
      await tx.mailOutbox.create({
        data: {
          id: uuidv7(),
          organizationId: anna.organizationId,
          kind: "INVITATION",
          invitationId,
          status: "FAILED",
          failedAt: new Date(),
          lastError: `550 ${jan.email} user unknown`,
        },
      });
      for (const [recipient, title, body] of [
        [jan, "Nowe zadanie", `Cześć ${fullName}, masz nowe zadanie`],
        [anna, `${fullName} dodaje komentarz`, `${fullName}: gotowe`],
      ] as const) {
        await tx.notification.create({
          data: {
            id: uuidv7(),
            organizationId: anna.organizationId,
            product: tasks.key,
            category: "tasks",
            recipientAccountId: recipient.accountId,
            title,
            body,
            pushBody: "Nowy komentarz w MAG-12",
            pushPath: "/issues/MAG-12",
          },
        });
      }
    });
    expect(await tablesContaining(anna.organizationId, jan.lastName)).toEqual(
      expect.arrayContaining(["auth.users", "public.accounts", "public.employees", "public.invitations"]),
    );

    // Wielkość liter i odstępy w potwierdzeniu nie mają znaczenia
    const response = await anonymize(ewa, jan, `  ${fullName.toUpperCase().replace(" ", "   ")} `);
    expect(response.statusCode, response.body).toBe(201);
    const request = response.json().data as DataRequest;
    expect(request).toMatchObject({
      kind: "PERSON_ANONYMIZATION",
      status: "PENDING",
      employeeId: jan.employeeId,
      completedAt: null,
    });
    // Aktywna aplikacja i ta zakończona 10 dni temu, bez zakończonej 100 dni temu (jej kanał już nic nie doręczy)
    expect(request.products.map(({ product, status }) => [product, status])).toEqual([
      [tasks.key, "PENDING"],
      [time.key, "PENDING"],
    ]);

    expect(await tablesContaining(anna.organizationId, jan.lastName)).toEqual([]);

    await withOrganization(db, anna.organizationId, async (tx) => {
      expect(await tx.pushDevice.count({ where: { accountId: jan.accountId } })).toBe(0);
      expect(
        await tx.notification.count({ where: { recipientAccountId: jan.accountId, pushBody: { not: null } } }),
      ).toBe(0);
      const employee = await tx.employee.findUniqueOrThrow({
        where: { id: jan.employeeId },
        include: { account: { include: { roleAssignments: true, appAccesses: true } }, unitMemberships: true },
      });
      expect(employee).toMatchObject({
        firstName: "Usunięta osoba",
        lastName: `#${employee.anonymizedNumber}`,
        workEmail: null,
        jobTitle: null,
        status: "ANONYMIZED",
        unitMemberships: [],
        account: {
          id: jan.accountId,
          status: "DEACTIVATED",
          roleAssignments: [],
          appAccesses: [{ status: "REVOKED" }],
        },
      });
      const events = await tx.outboxEvent.findMany({
        where: { resourceId: { in: [jan.employeeId, unitId, jan.accountId] } },
        orderBy: { sequence: "asc" },
        select: { type: true, payload: true },
      });
      expect(events.map(({ type }) => type)).toEqual([
        "organization.permissions.changed",
        "organization.app_access.revoked",
        "organization.unit.member.removed",
        "organization.employee.anonymized",
      ]);
      expect(events.at(-1)!.payload).toEqual({ requestId: request.id, accountId: jan.accountId });
      const audit = await tx.auditLog.findMany({ where: { resourceId: jan.employeeId } });
      expect(audit).toMatchObject([
        {
          action: "employee.anonymized",
          actorAccountId: ewa.accountId,
          metadata: { requestId: request.id, products: [tasks.key, time.key] },
        },
      ]);
      const toAnna = await tx.notification.findFirstOrThrow({ where: { recipientAccountId: anna.accountId } });
      expect(toAnna.title).toBe(`Usunięta osoba #${employee.anonymizedNumber} dodaje komentarz`);
    });
    expect(await db.authCredential.count({ where: { userId: jan.accountId } })).toBe(0);

    // Adres jest wolny, więc ta sama osoba może kiedyś wrócić
    const again = await db.authUser.create({ data: { id: uuidv7(), name: "Nowe konto", email: jan.email } });
    await db.authUser.delete({ where: { id: again.id } });

    expect((await anonymize(ewa, jan, "Usunięta osoba #1")).statusCode).toBe(409);
  });

  it("bez aplikacji kończy zlecenie od razu, także dla osoby bez konta", async () => {
    const initech = await createCompany("Initech", "Piotr");
    const employeeId = uuidv7();
    await withOrganization(db, initech.organizationId, (tx) =>
      tx.employee.create({
        data: { id: employeeId, organizationId: initech.organizationId, firstName: "Iza", lastName: "Bez Konta" },
      }),
    );
    try {
      const response = await as(initech, "POST", `/employees/${employeeId}/anonymize`, {
        confirmName: "Iza Bez Konta",
      });
      expect(response.json().data, response.body).toMatchObject({ status: "COMPLETED", products: [] });
    } finally {
      await withOrganization(ownerDb, initech.organizationId, (tx) =>
        tx.organization.delete({ where: { id: initech.organizationId } }),
      );
      await db.authUser.delete({ where: { id: initech.accountId } });
    }
  });

  it("odmawia, gdy osoba ma aktywne konto, jest Ownerem albo potwierdzenie się nie zgadza", async () => {
    const active = await addPerson(anna.organizationId, "Adam");
    const jan = await leaver(anna.organizationId);
    expect((await anonymize(anna, active)).json().error.message).toBe("Najpierw wyłącz konto tej osoby");
    expect((await anonymize(ewa, anna)).json().error.message).toBe("Nie można usunąć danych Ownera firmy");
    const wrongName = await anonymize(anna, jan, "Jan Kowalski");
    expect(wrongName.statusCode).toBe(422);
    expect(wrongName.json().error.details[0].field).toBe("confirmName");
    // Bez uprawnienia i z innej firmy
    expect((await anonymize(active, jan)).statusCode).toBe(403);
    expect((await anonymize(olga, jan)).statusCode).toBe(404);
    expect(await tablesContaining(anna.organizationId, jan.lastName)).toContain("public.employees");
  });

  it("w firmie z HiraHR wymaga zakończonej umowy", async () => {
    const jan = await leaver(olga.organizationId);
    const refused = await anonymize(olga, jan);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toContain("HiraHR");

    await withOrganization(db, olga.organizationId, (tx) =>
      tx.employee.update({ where: { id: jan.employeeId }, data: { status: "FORMER" } }),
    );
    expect((await anonymize(olga, jan)).statusCode).toBe(201);
  });

  it("zmiana danych czekająca na usunięcie nie przywraca nazwiska", async () => {
    const jan = await leaver(anna.organizationId);
    let change: ReturnType<typeof as> | undefined;
    await withOrganization(db, anna.organizationId, async (tx) => {
      await lockEmployee(tx, jan.employeeId);
      // Zmiana startuje przed usunięciem, a kończy się po nim
      change = as(anna, "PATCH", `/employees/${jan.employeeId}`, { jobTitle: `Nowe ${jan.lastName}` });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.employee.update({
        where: { id: jan.employeeId },
        data: { firstName: "Usunięta osoba", lastName: "#999", jobTitle: null, status: "ANONYMIZED" },
      });
    });
    expect((await change!).statusCode).toBe(409);
  });

  it("dwa usunięcia naraz dostają różne numery", async () => {
    const people = await Promise.all([leaver(anna.organizationId), leaver(anna.organizationId, "Piotr")]);
    const results = await Promise.all(people.map((person) => anonymize(anna, person)));
    expect(results.map(({ statusCode }) => statusCode)).toEqual([201, 201]);
    const numbers = await withOrganization(db, anna.organizationId, (tx) =>
      tx.employee.findMany({
        where: { id: { in: people.map(({ employeeId }) => employeeId) } },
        select: { anonymizedNumber: true },
      }),
    );
    expect(new Set(numbers.map(({ anonymizedNumber }) => anonymizedNumber)).size).toBe(2);
  });

  it("nie pozwala dodać usuniętej osoby do jednostki ani przywrócić jej konta", async () => {
    const jan = await leaver(anna.organizationId);
    await anonymize(anna, jan);
    expect((await as(anna, "PUT", `/units/${unitId}/members/${jan.employeeId}`, { role: "MEMBER" })).statusCode).toBe(
      409,
    );
    expect((await as(anna, "POST", `/employees/${jan.employeeId}/reactivate`)).statusCode).toBe(409);
  });
});

describe("potwierdzenie produktu (ADR-0120)", () => {
  it("zapisuje zatrzymane dane i kończy zlecenie, gdy potwierdzą wszystkie produkty", async () => {
    const jan = await leaver(anna.organizationId);
    const { id } = (await anonymize(anna, jan)).json().data as DataRequest;

    const first = await confirm(anna.organizationId, id, time, { reason: "WORKING_TIME_RECORDS", until: "2099-12-31" });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().data).toMatchObject({
      status: "PENDING",
      products: [
        { product: tasks.key, status: "PENDING", retention: null },
        {
          product: time.key,
          status: "COMPLETED",
          retention: { reason: "WORKING_TIME_RECORDS", until: "2099-12-31" },
        },
      ],
    });
    const second = await confirm(anna.organizationId, id, tasks, null);
    expect(second.json().data).toMatchObject({ status: "COMPLETED" });
    expect(second.json().data.completedAt).not.toBeNull();

    // Powtórka niczego nie zmienia, a po terminie produkt zgłasza, że usunął resztę
    expect((await confirm(anna.organizationId, id, tasks, null)).json().data).toEqual(second.json().data);
    const cleared = await confirm(anna.organizationId, id, time, null);
    expect(cleared.json().data.products[1]).toMatchObject({ status: "COMPLETED", retention: null });

    const audit = await withOrganization(db, anna.organizationId, (tx) =>
      tx.auditLog.findMany({
        where: { resourceId: id },
        orderBy: { id: "asc" },
        select: { action: true, metadata: true },
      }),
    );
    expect(audit).toEqual([
      {
        action: "data_request.product_completed",
        metadata: { employeeId: jan.employeeId, retentionReason: "WORKING_TIME_RECORDS", retainedUntil: "2099-12-31" },
      },
      { action: "data_request.product_completed", metadata: { employeeId: jan.employeeId } },
      { action: "data_request.product_completed", metadata: { employeeId: jan.employeeId } },
    ]);
  });

  it("dwa produkty kończące naraz zamykają zlecenie", async () => {
    const jan = await leaver(anna.organizationId);
    const { id } = (await anonymize(anna, jan)).json().data as DataRequest;
    await Promise.all([tasks, time].map((product) => confirm(anna.organizationId, id, product, null)));
    const list = await as(anna, "GET", `/data-requests?employeeId=${jan.employeeId}`);
    expect(list.json().data).toMatchObject([{ id, status: "COMPLETED" }]);
  });

  it("odrzuca cudzy produkt, brak zakresu, inną firmę, nieznany powód i miniony termin", async () => {
    const jan = await leaver(anna.organizationId);
    const { id } = (await anonymize(anna, jan)).json().data as DataRequest;
    const status = async (...args: Parameters<typeof confirm>) => (await confirm(...args)).statusCode;

    expect(await status(anna.organizationId, id, tasks, null, { client: time.client })).toBe(403);
    expect(await status(anna.organizationId, id, tasks, null, { scope: "core:usage.report" })).toBe(403);
    expect(await status(olga.organizationId, id, tasks, null)).toBe(404);
    // Produkt bez części w tym zleceniu
    expect(await status(anna.organizationId, id, old, null)).toBe(404);
    expect(await status(anna.organizationId, id, tasks, { reason: "BO_TAK", until: "2099-12-31" })).toBe(422);
    expect(await status(anna.organizationId, id, tasks, { reason: "EMPLOYEE_FILES", until: "2020-12-31" })).toBe(422);
  });
});

describe("lista zleceń (ADR-0120)", () => {
  it("pokazuje zlecenia od najnowszych stronami, tylko swojej firmy i tylko z uprawnieniem", async () => {
    const jan = await leaver(anna.organizationId);
    const { id } = (await anonymize(anna, jan)).json().data as DataRequest;
    const firstPage = await as(ewa, "GET", "/data-requests?limit=1");
    expect(firstPage.json().data).toMatchObject([{ id }]);
    const nextPage = await as(ewa, "GET", `/data-requests?limit=1&cursor=${firstPage.json().meta.nextCursor}`);
    expect(nextPage.json().data).toHaveLength(1);
    expect(nextPage.json().data[0].id < id).toBe(true);

    expect((await as(olga, "GET", `/data-requests?employeeId=${jan.employeeId}`)).json().data).toEqual([]);
    const employee = await addPerson(anna.organizationId, "Adam");
    expect((await as(employee, "GET", "/data-requests")).statusCode).toBe(403);

    const foreign = await withOrganization(db, olga.organizationId, async (tx) => [
      await tx.dataRequest.count({ where: { id } }),
      await tx.dataRequestPart.count({ where: { requestId: id } }),
    ]);
    expect(foreign).toEqual([0, 0]);
  });
});
