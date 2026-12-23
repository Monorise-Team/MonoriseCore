import { NOTIFICATIONS_SEND_SCOPE } from "@core/contracts";
import { createDb, releasePushDevice, uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { createNotification } from "../src/notifications.js";
import { buildServer } from "../src/server.js";
import { createMachineTokenVerifier, createTokenVerifier } from "../src/tokens.js";

/** Kanał push: jedno zlecenie produktu, osobno e-mail i telefony (ADR-0124, MonoriseCore#246). */

const ISSUER = "http://localhost:3100";
const AUDIENCE = "http://localhost:3200";
const CATEGORY = "kivotasks.assignments";
const PUSH = { body: "Nowe zadanie dla Ciebie: MAG-12", path: "/issues/MAG-12" };

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

const suffix = uuidv7().slice(-8);
const PHONE_CLIENT = `kivotasks-mobile-${suffix}`;
const OTHER_PHONE_CLIENT = `timotime-mobile-${suffix}`;
const WEB_CLIENT = `kivotasks-web-${suffix}`;

interface Person {
  organizationId: string;
  employeeId: string;
  accountId: string;
}

const organizationId = uuidv7();
const accountIds: string[] = [];
let signingKey: CryptoKey;
let app: ReturnType<typeof buildServer>;
let appWithoutPush: ReturnType<typeof buildServer>;
let anna: Person; // Owner Acme
let jan: Person;
let marek: Person; // bez dostępu do KivoTasks
let productId: string;
let pushWakes = 0;
/** Wartości produktu sprzed testów albo `null`, gdy utworzył go ten plik. */
let previousProduct: { registrationClientId: string | null; phoneClientId: string | null } | null = null;

const inAcme = <T>(run: Parameters<typeof withOrganization<T>>[2]) => withOrganization(db, organizationId, run);

async function createPerson(firstName: string, owner = false): Promise<Person> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-8)}@push-channel.test`;
  await db.authUser.create({ data: { id: accountId, name: `${firstName} Testowa`, email, emailVerified: true } });
  await inAcme(async (tx) => {
    if (owner) {
      await tx.organization.create({
        data: { id: organizationId, name: "Acme", createdVia: "SELF_SIGNUP", status: "ACTIVE" },
      });
    }
    await tx.employee.create({ data: { id: employeeId, organizationId, firstName, lastName: "Testowa" } });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    if (owner) await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId: accountId } });
  });
  accountIds.push(accountId);
  return { organizationId, employeeId, accountId };
}

async function addPhone(person: Person, clientId = PHONE_CLIENT) {
  const token = `ExponentPushToken[${uuidv7()}]`;
  const device = await inAcme((tx) =>
    tx.pushDevice.create({
      data: { id: uuidv7(), organizationId, accountId: person.accountId, clientId, platform: "IOS", token },
    }),
  );
  return device;
}

const sign = (claims: Record<string, unknown>, subject: string) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);

async function send(
  person: Person,
  extra: Record<string, unknown> = { push: PUSH },
  server = app,
  headers: Record<string, string> = {},
) {
  const token = await sign({ client_id: WEB_CLIENT, azp: WEB_CLIENT, scope: NOTIFICATIONS_SEND_SCOPE }, WEB_CLIENT);
  return server.inject({
    method: "POST",
    url: `/core/v1/organizations/${organizationId}/notifications`,
    headers: { authorization: `Bearer ${token}`, ...headers },
    payload: {
      recipientAccountId: person.accountId,
      category: CATEGORY,
      title: "Nowe zadanie: Umowa z drukarnią",
      body: "Anna przypisała Ci zadanie MAG-12.",
      ...extra,
    },
  });
}

async function preferences(person: Person, method: "GET" | "PUT", payload?: Record<string, unknown>, key = CATEGORY) {
  const token = await sign(
    { org_id: person.organizationId, employee_id: person.employeeId, authz_rev: 0 },
    person.accountId,
  );
  return app.inject({
    method,
    url: `/core/v1/me/notification-preferences${method === "PUT" ? `/${key}` : ""}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

/** Co po zleceniu jest w bazie: stan e-maila i telefony w kolejce. */
async function stored(response: { json: () => { data: { id: string } } }) {
  const { id } = response.json().data;
  return inAcme(async (tx) => {
    const { status, skipReason, pushBody, pushPath } = await tx.notification.findUniqueOrThrow({ where: { id } });
    const jobs = await tx.pushOutbox.findMany({ where: { notificationId: id }, orderBy: { deviceId: "asc" } });
    return {
      email: skipReason ?? status,
      mailJobs: await tx.mailOutbox.count({ where: { notificationId: id } }),
      push: pushBody === null ? null : { body: pushBody, path: pushPath },
      phones: jobs.filter((job) => job.status === "PENDING").map((job) => job.deviceId),
    };
  });
}

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  signingKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: "EdDSA", kid: "test-push-channel" };
  const tokenOptions = { keys: createLocalJWKSet({ keys: [jwk] }), issuer: ISSUER, audience: AUDIENCE };
  const options = {
    db,
    verifyToken: createTokenVerifier(tokenOptions),
    verifyMachineToken: createMachineTokenVerifier(tokenOptions),
  };
  app = buildServer({ ...options, pushEnabled: true, pushOutboxWorker: { wake: () => (pushWakes += 1) } });
  appWithoutPush = buildServer(options);

  const clients = { registrationClientId: WEB_CLIENT, phoneClientId: PHONE_CLIENT };
  const existing = await ownerDb.product.findUnique({ where: { key: "kivotasks" } });
  if (existing) {
    productId = existing.id;
    previousProduct = { registrationClientId: existing.registrationClientId, phoneClientId: existing.phoneClientId };
    await ownerDb.product.update({ where: { id: productId }, data: clients });
  } else {
    productId = uuidv7();
    await ownerDb.product.create({ data: { id: productId, key: "kivotasks", name: "KivoTasks", ...clients } });
  }

  anna = await createPerson("Anna", true);
  jan = await createPerson("Jan");
  marek = await createPerson("Marek");
  await grantEntitlement(db, { organization: organizationId, product: "kivotasks" });
  await inAcme((tx) =>
    tx.appAccess.create({
      data: {
        id: uuidv7(),
        organizationId,
        accountId: jan.accountId,
        productId,
        status: "ACTIVE",
        grantedByAccountId: anna.accountId,
      },
    }),
  );
});

beforeEach(async () => {
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.notification.deleteMany({});
    await tx.notificationPreference.deleteMany({});
    await tx.pushDevice.deleteMany({});
  });
});

afterAll(async () => {
  await app?.close();
  await appWithoutPush?.close();
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.roleAssignment.deleteMany({});
    await tx.organization.deleteMany({ where: { id: organizationId } });
  });
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  if (previousProduct) await ownerDb.product.update({ where: { id: productId }, data: previousProduct });
  else await ownerDb.product.deleteMany({ where: { id: productId } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("Kanał push (ADR-0124)", () => {
  it("budzi wysyłkę push tylko wtedy, gdy zlecenie trafiło na telefon, a powtórka zlecenia jej nie budzi", async () => {
    pushWakes = 0;
    await send(jan); // bez telefonu
    await addPhone(jan);
    await send(jan, {}); // bez krótkiej treści
    expect(pushWakes).toBe(0);
    await send(jan);
    expect(pushWakes).toBe(1);
    const key = { "idempotency-key": uuidv7() };
    const replies = [await send(jan, undefined, app, key), await send(jan, undefined, app, key)];
    expect(replies.map(({ statusCode }) => statusCode)).toEqual([202, 202]);
    expect(pushWakes).toBe(2);
  });

  it("rozdziela jedno zlecenie na e-mail i każdy telefon odbiorcy z aplikacją produktu, według osobnych ustawień", async () => {
    const phones = [(await addPhone(jan)).id, (await addPhone(jan)).id].sort();
    // Telefon Jana z inną aplikacją i telefon Anny nie dostają push o zadaniu Jana
    await addPhone(jan, OTHER_PHONE_CLIENT);
    await addPhone(anna);

    for (const [settings, expected] of [
      [{}, { email: "QUEUED", mailJobs: 1, push: PUSH, phones }],
      [{ enabled: false }, { email: "PREFERENCE_OFF", mailJobs: 0, push: PUSH, phones }],
      [{ pushEnabled: false }, { email: "PREFERENCE_OFF", mailJobs: 0, push: null, phones: [] }],
      [{ enabled: true }, { email: "QUEUED", mailJobs: 1, push: null, phones: [] }],
    ] as const) {
      if (Object.keys(settings).length > 0) {
        expect((await preferences(jan, "PUT", settings)).statusCode).toBe(200);
      }
      const response = await send(jan);
      expect(response.statusCode).toBe(202);
      expect(await stored(response), JSON.stringify(settings)).toEqual(expected);
    }
  });

  it("wysyła sam e-mail bez krótkiej treści, bez telefonu i przy wyłączonej wysyłce push, a bez dostępu nic", async () => {
    const mailOnly = { email: "QUEUED", mailJobs: 1, push: null, phones: [] };
    expect(await stored(await send(jan))).toEqual(mailOnly);

    await addPhone(jan);
    expect(await stored(await send(jan, {}))).toEqual(mailOnly);
    expect(await stored(await send(jan, { push: PUSH }, appWithoutPush))).toEqual(mailOnly);

    await addPhone(marek);
    expect(await stored(await send(marek))).toEqual({ email: "NO_ACCESS", mailJobs: 0, push: null, phones: [] });
  });

  it("odrzuca adres zamiast ścieżki, nieznane pola i push w kategorii bez powiadomień na telefon", async () => {
    await addPhone(jan);
    for (const push of [{ ...PUSH, path: "https://zlo.test" }, { ...PUSH, title: "Umowa" }, { body: PUSH.body }]) {
      expect((await send(jan, { push })).statusCode).toBe(422);
    }
    expect(await inAcme((tx) => tx.notification.count())).toBe(0);
    const response = await preferences(jan, "PUT", { pushEnabled: false }, "timotime.reminders");
    expect(response.statusCode).toBe(422);
    expect(response.json().error.details).toEqual([expect.objectContaining({ field: "pushEnabled" })]);
  });

  it("pokazuje i zmienia ustawienie telefonu osobno od e-maila, z wpisem w dzienniku tylko przy zmianie", async () => {
    const listed = (await preferences(jan, "GET")).json().data as {
      category: string;
      enabled: boolean;
      pushEnabled: boolean | null;
    }[];
    expect(listed.find((item) => item.category === "security")).toMatchObject({ enabled: true, pushEnabled: null });
    expect(listed.find((item) => item.category === CATEGORY)).toMatchObject({ enabled: true, pushEnabled: true });

    const change = async (payload: Record<string, unknown>) => (await preferences(jan, "PUT", payload)).json().data;
    expect(await change({ pushEnabled: false })).toMatchObject({ enabled: true, pushEnabled: false });
    expect(await change({ pushEnabled: false })).toMatchObject({ enabled: true, pushEnabled: false });
    // Starsza aplikacja zna tylko `enabled` i nie rusza telefonu
    expect(await change({ enabled: false })).toMatchObject({ enabled: false, pushEnabled: false });
    expect(await change({ enabled: true, pushEnabled: true })).toMatchObject({ enabled: true, pushEnabled: true });
    expect((await preferences(jan, "PUT", {})).statusCode).toBe(422);

    const audit = await inAcme((tx) =>
      tx.auditLog.findMany({
        where: { actorAccountId: jan.accountId, action: "notification.preference_changed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 4,
      }),
    );
    expect(
      audit.map(({ metadata }) => metadata as Record<string, unknown>).map((row) => `${row.channel}:${row.enabled}`),
    ).toEqual(expect.arrayContaining(["PUSH:false", "EMAIL:false", "EMAIL:true", "PUSH:true"]));
  });

  it("wylogowanie i przejęcie telefonu w trakcie zlecenia czekają na nie i zabierają push z kolejki", async () => {
    const released = [
      (phone: { id: string }) => inAcme((tx) => tx.pushDevice.deleteMany({ where: { id: phone.id } })),
      (phone: { token: string }) => inAcme((tx) => releasePushDevice(tx, phone.token, anna.accountId)),
    ];
    for (const release of released) {
      const phone = await addPhone(jan);
      let removal: Promise<unknown> | undefined;
      let finished = false;
      await inAcme(async (tx) => {
        await createNotification(tx, {
          organizationId,
          productId,
          productKey: "kivotasks",
          category: CATEGORY,
          recipientAccountId: jan.accountId,
          title: "Nowe zadanie",
          body: "Treść",
          actionUrl: null,
          push: { ...PUSH, phoneClientId: PHONE_CLIENT },
        });
        removal = release(phone).then(() => (finished = true));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(finished).toBe(false);
        expect(await tx.pushOutbox.count({ where: { deviceId: phone.id } })).toBe(1);
      });
      await removal;
      expect(await inAcme((tx) => tx.pushOutbox.count({ where: { deviceId: phone.id } }))).toBe(0);
    }
  });

  it("zlecenie w trakcie wylogowania czeka na nie i wysyła sam e-mail, zamiast się nie udać", async () => {
    const phone = await addPhone(jan);
    let order: ReturnType<typeof send> | undefined;
    await inAcme(async (tx) => {
      await tx.pushDevice.delete({ where: { id: phone.id } });
      order = send(jan);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const response = await order!;
    expect(response.statusCode).toBe(202);
    expect(await stored(response)).toEqual({ email: "QUEUED", mailJobs: 1, push: null, phones: [] });
  });
});
