import { createDb, uuidv7, withOrganization } from "@core/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { grantEntitlement } from "../src/entitlements.js";
import { createExpoPushClient, resolveExpoAccessToken } from "../src/expo-push.js";
import { createNotification } from "../src/notifications.js";
import {
  checkPushReceipts,
  computePushBackoffMs,
  deliverPendingPush,
  parsePushOutboxIntervalMs,
  startPushOutboxWorker,
} from "../src/push-outbox.js";
import { expoError, expoFailure, FAKE_EXPO_KEY, FakeExpo } from "./fake-expo.js";

/** Wysyłka push przez Expo na atrapie (ADR-0124, MonoriseCore#248). */

const db = createDb(
  process.env.CORE_TEST_APP_DATABASE_URL ?? "postgresql://core_app:core_app@localhost:5433/monorise_core_test",
);
const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

const CATEGORY = "kivotasks.assignments";
const PUSH = { body: "Nowe zadanie dla Ciebie: MAG-12", path: "/issues/MAG-12" };
const suffix = uuidv7().slice(-8);
const PHONE_CLIENT = `kivotasks-mobile-${suffix}`;
const OTHER_PHONE_CLIENT = `timotime-mobile-${suffix}`;

const organizationId = uuidv7();
const accountIds: string[] = [];
const expo = new FakeExpo();
let errors: string[] = [];
let productId: string;
let createdProduct = false;
let anna: string; // Owner Acme
let jan: string;

const inAcme = <T>(run: Parameters<typeof withOrganization<T>>[2]) => withOrganization(db, organizationId, run);

async function createPerson(firstName: string, owner = false): Promise<string> {
  const employeeId = uuidv7();
  const accountId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-8)}@push-outbox.test`;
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
  return accountId;
}

async function signIn(accountId: string, clientId = PHONE_CLIENT): Promise<string> {
  const { id } = await db.authOAuthRefreshToken.create({
    data: {
      id: uuidv7(),
      token: `rt-${uuidv7()}`,
      clientId,
      userId: accountId,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      scopes: ["openid", "offline_access"],
    },
  });
  return id;
}

async function addPhone(accountId: string, clientId = PHONE_CLIENT) {
  const { id, token } = await inAcme((tx) =>
    tx.pushDevice.create({
      data: {
        id: uuidv7(),
        organizationId,
        accountId,
        clientId,
        platform: "IOS",
        token: `ExponentPushToken[${uuidv7()}]`,
      },
    }),
  );
  return { id, token };
}

const order = (recipientAccountId = jan, phoneClientId = PHONE_CLIENT) =>
  inAcme((tx) =>
    createNotification(tx, {
      organizationId,
      productId,
      productKey: "kivotasks",
      category: CATEGORY,
      recipientAccountId,
      title: "Nowe zadanie: Umowa z drukarnią",
      body: "Anna przypisała Ci zadanie MAG-12.",
      actionUrl: null,
      push: { ...PUSH, phoneClientId },
    }),
  );

const client = (key = FAKE_EXPO_KEY, timeoutMs?: number) =>
  createExpoPushClient({ accessToken: key, baseUrl: expo.url, timeoutMs });

const onError = (error: unknown) => void errors.push(String(error));
const deliver = (expoClient = client()) => deliverPendingPush(db, { expo: expoClient, organizationId, onError });
const receipts = () => checkPushReceipts(db, { expo: client(), organizationId, onError });

const jobs = () => inAcme((tx) => tx.pushOutbox.findMany({ orderBy: { createdAt: "asc" } }));
const phones = async () => (await inAcme((tx) => tx.pushDevice.findMany({}))).map(({ id }) => id).sort();

/** Przesuwa czasy zadań względem zegara bazy, bo to on decyduje o wysyłce. */
const shift = (column: "createdAt" | "nextAttemptAt" | "receiptCheckAt" | "sentAt", minutes: number) =>
  withOrganization(ownerDb, organizationId, (tx) =>
    tx.$executeRawUnsafe(
      `UPDATE "public"."push_outbox" SET "${column}" = now() + ($1::integer * interval '1 minute')`,
      minutes,
    ),
  );

beforeAll(async () => {
  await expo.start();
  const existing = await ownerDb.product.findUnique({ where: { key: "kivotasks" } });
  createdProduct = existing === null;
  productId = existing?.id ?? uuidv7();
  if (!existing) await ownerDb.product.create({ data: { id: productId, key: "kivotasks", name: "KivoTasks" } });
  await db.authOAuthClient.createMany({
    data: [PHONE_CLIENT, OTHER_PHONE_CLIENT].map((clientId) => ({
      id: uuidv7(),
      name: clientId,
      clientId,
      applicationType: "native",
      redirectUris: ["acme://oauth/callback"],
    })),
  });
  anna = await createPerson("Anna", true);
  jan = await createPerson("Jan");
  await grantEntitlement(db, { organization: organizationId, product: "kivotasks" });
});

/** Jan jest zalogowany na telefonie i ma dostęp do KivoTasks; bez telefonów i powiadomień. */
async function resetPeople(): Promise<void> {
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.notification.deleteMany({});
    await tx.notificationPreference.deleteMany({});
    await tx.pushDevice.deleteMany({});
    await tx.appAccess.deleteMany({});
    await tx.organization.update({ where: { id: organizationId }, data: { status: "ACTIVE" } });
  });
  await inAcme((tx) =>
    tx.appAccess.create({
      data: { id: uuidv7(), organizationId, accountId: jan, productId, status: "ACTIVE", grantedByAccountId: anna },
    }),
  );
  await db.authOAuthRefreshToken.deleteMany({ where: { userId: { in: accountIds } } });
  await signIn(jan);
}

beforeEach(async () => {
  expo.reset();
  errors = [];
  await resetPeople();
});

afterAll(async () => {
  await expo.close();
  await db.authOAuthRefreshToken.deleteMany({ where: { userId: { in: accountIds } } });
  await withOrganization(ownerDb, organizationId, async (tx) => {
    await tx.roleAssignment.deleteMany({});
    await tx.organization.deleteMany({ where: { id: organizationId } });
  });
  await db.authUser.deleteMany({ where: { id: { in: accountIds } } });
  await db.authOAuthClient.deleteMany({ where: { clientId: { in: [PHONE_CLIENT, OTHER_PHONE_CLIENT] } } });
  if (createdProduct) await ownerDb.product.deleteMany({ where: { id: productId } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("Wysyłka push przez Expo (ADR-0124)", () => {
  it("wysyła na każdy telefon samą krótką treść i zapisuje, kiedy zapytać o potwierdzenie", async () => {
    const devices = [await addPhone(jan), await addPhone(jan)];
    const { result } = await order();

    expect(await deliver()).toMatchObject({ claimed: 2, sent: 2, failed: 0 });
    expect(expo.requests).toHaveLength(1);
    const messages = expo.requests[0]!;
    expect(messages.map(({ to }) => to).sort()).toEqual(devices.map(({ token }) => token).sort());
    for (const message of messages) {
      expect(message).toEqual({
        to: message.to,
        body: PUSH.body,
        data: { path: PUSH.path },
        sound: "default",
        priority: "high",
        channelId: "default",
        ttl: 86_400,
        collapseId: result.id,
        tag: result.id,
      });
    }

    for (const job of await jobs()) {
      expect(job).toMatchObject({ status: "SENT", attempts: 1, lockedUntil: null, lastError: null });
      expect(job.ticketId).toEqual(expect.any(String));
      expect(job.receiptCheckAt!.getTime() - job.sentAt!.getTime()).toBe(15 * 60 * 1000);
    }
    expect((await deliver()).claimed).toBe(0);
    expect(errors).toEqual([]);
  });

  it("ponawia, gdy Expo nie odpowiada, i rezygnuje po godzinie, a e-mail czeka osobno", async () => {
    await addPhone(jan);
    await order();
    const unavailable = [
      { reply: expoFailure(503, "SERVICE_UNAVAILABLE"), code: "SERVICE_UNAVAILABLE" },
      { reply: expoFailure(429, "TOO_MANY_REQUESTS"), code: "TOO_MANY_REQUESTS" },
      { reply: { status: 200, body: { data: [] } }, code: "INVALID_RESPONSE" },
    ];
    for (const [index, { reply, code }] of unavailable.entries()) {
      expo.replyToAll = () => reply;
      expect(await deliver()).toMatchObject({ claimed: 1, retried: 1 });
      const [job] = await jobs();
      expect(job).toMatchObject({ status: "PENDING", attempts: index + 1, lockedUntil: null, lastError: code });
      expect(job!.nextAttemptAt.getTime() - job!.updatedAt.getTime()).toBe(computePushBackoffMs(index + 1));
      expect((await deliver()).claimed).toBe(0); // jeszcze nie pora
      await shift("nextAttemptAt", 0);
    }

    // Klucz wpisany z błędem też można poprawić w ciągu godziny
    expect(await deliver(client("zly-klucz"))).toMatchObject({ retried: 1 });
    expect((await jobs())[0]!.lastError).toBe("UNAUTHORIZED");
    expect(errors).toEqual([
      "ExpoPushError: Expo Push Service: SERVICE_UNAVAILABLE",
      "ExpoPushError: Expo Push Service: TOO_MANY_REQUESTS",
      "ExpoPushError: Expo Push Service: INVALID_RESPONSE",
      "ExpoPushError: Expo Push Service: UNAUTHORIZED",
    ]);

    // Następna próba wypadłaby po godzinie od zlecenia
    await shift("nextAttemptAt", 0);
    await shift("createdAt", -59);
    expect(await deliver()).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect((await jobs())[0]).toMatchObject({ status: "FAILED", lastError: "INVALID_RESPONSE" });
    expect(await inAcme((tx) => tx.mailOutbox.findMany({ select: { status: true, attempts: true } }))).toEqual([
      { status: "PENDING", attempts: 0 },
    ]);
  });

  it("nie wysyła zlecenia sprzed ponad godziny, np. po przerwie w działaniu Core", async () => {
    await addPhone(jan);
    await order();
    await shift("createdAt", -61);
    expect(await deliver()).toMatchObject({ claimed: 1, failed: 1 });
    expect((await jobs())[0]).toMatchObject({ status: "FAILED", lastError: "EXPIRED", sentAt: null });
    expect(expo.requests).toEqual([]);
  });

  it("odcina żądanie, na które Expo nie odpowiada", async () => {
    await addPhone(jan);
    await order();
    let release = () => {};
    const slow = createExpoPushClient({ accessToken: FAKE_EXPO_KEY, baseUrl: expo.url, timeoutMs: 50 });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        release = () => reject(new Error("koniec testu"));
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason as Error));
      });
    try {
      expect(await deliver(slow)).toMatchObject({ retried: 1 });
    } finally {
      globalThis.fetch = originalFetch;
      release();
    }
    expect((await jobs())[0]).toMatchObject({ status: "PENDING", lastError: "TIMEOUT" });
  });

  it("jedno błędne powiadomienie nie zatrzymuje pozostałych", async () => {
    const devices = [];
    for (let index = 0; index < 5; index += 1) devices.push(await addPhone(jan));
    const broken = devices[3]!;
    await order();
    expo.replyToAll = (messages) =>
      messages.some(({ to }) => to === broken.token) ? expoFailure(400, "VALIDATION_ERROR") : null;

    expect(await deliver()).toMatchObject({ claimed: 5, sent: 4, failed: 1 });
    const failed = (await jobs()).filter(({ status }) => status === "FAILED");
    expect(failed).toMatchObject([{ deviceId: broken.id, lastError: "VALIDATION_ERROR" }]);
    // Przyjęte powiadomienia poszły tylko raz
    const accepted = expo.requests.filter((messages) => !messages.some(({ to }) => to === broken.token)).flat();
    expect(accepted.map(({ to }) => to).sort()).toEqual(
      devices
        .filter(({ id }) => id !== broken.id)
        .map(({ token }) => token)
        .sort(),
    );
  });

  it("telefon nieznany w Expo znika, a kod błędu nie zdradza jego identyfikatora", async () => {
    const gone = await addPhone(jan);
    const slow = await addPhone(jan);
    const tooBig = await addPhone(jan);
    const working = await addPhone(jan);
    await order();
    const codes = new Map([
      [gone.token, "DeviceNotRegistered"],
      [slow.token, "MessageRateExceeded"],
      [tooBig.token, "MessageTooBig"],
    ]);
    expo.replyToOne = ({ to }) => (codes.has(to) ? expoError(codes.get(to)!, to) : null);

    expect(await deliver()).toEqual({ claimed: 4, sent: 1, retried: 1, failed: 1, cancelled: 0, removedPhones: 1 });
    expect(await phones()).toEqual([slow.id, tooBig.id, working.id].sort());
    const stored = await jobs();
    expect(new Map(stored.map(({ deviceId, status, lastError }) => [deviceId, `${status} ${lastError}`]))).toEqual(
      new Map([
        [slow.id, "PENDING MessageRateExceeded"],
        [tooBig.id, "FAILED MessageTooBig"],
        [working.id, "SENT null"],
      ]),
    );
    expect(JSON.stringify([stored, errors])).not.toContain("ExponentPushToken");
  });

  it("zostawia telefon, który zapisał się na nowo w trakcie wysyłki", async () => {
    const phone = await addPhone(jan);
    await order();
    const expoClient = client();
    expo.replyToOne = ({ to }) => expoError("DeviceNotRegistered", to);
    const outcome = await deliver({
      ...expoClient,
      send: async (messages, signal) => {
        await inAcme((tx) => tx.$executeRaw`UPDATE "public"."push_devices" SET "lastSeenAt" = clock_timestamp()`);
        return expoClient.send(messages, signal);
      },
    });
    expect(outcome).toMatchObject({ failed: 1, removedPhones: 0 });
    expect(await phones()).toEqual([phone.id]);
  });

  it("tuż przed wysłaniem sprawdza ustawienie, dostęp, firmę i logowanie", async () => {
    const revoke = (data: { revoked: Date; rotatedAt?: Date }) =>
      db.authOAuthRefreshToken.updateMany({ where: { userId: jan }, data });
    const cases: [string, () => Promise<unknown>][] = [
      [
        "PREFERENCE_OFF",
        () =>
          inAcme((tx) =>
            tx.notificationPreference.create({
              data: {
                id: uuidv7(),
                organizationId,
                accountId: jan,
                category: CATEGORY,
                channel: "PUSH",
                enabled: false,
              },
            }),
          ),
      ],
      ["SIGNED_OUT", () => revoke({ revoked: new Date() })],
      ["SIGNED_OUT", () => revoke({ revoked: new Date(), rotatedAt: new Date(Date.now() - 60_000) })],
      [
        "NO_ACCESS",
        () => inAcme((tx) => tx.appAccess.updateMany({ data: { status: "REVOKED", revokedAt: new Date() } })),
      ],
      [
        "NO_ACCESS",
        () =>
          withOrganization(ownerDb, organizationId, (tx) =>
            tx.organization.update({ where: { id: organizationId }, data: { status: "SUSPENDED" } }),
          ),
      ],
    ];
    for (const [reason, change] of cases) {
      await resetPeople();
      await addPhone(jan);
      await order();
      await change();
      expect(await deliver()).toMatchObject({ claimed: 1, cancelled: 1, sent: 0 });
      expect((await jobs())[0]).toMatchObject({ status: "CANCELLED", lastError: reason });
    }
    expect(expo.requests).toEqual([]);
  });

  it("wysyła także wtedy, gdy telefon właśnie odświeża logowanie", async () => {
    await addPhone(jan);
    await order();
    await db.authOAuthRefreshToken.updateMany({
      where: { userId: jan },
      data: { revoked: new Date(), rotatedAt: new Date() },
    });
    expect(await deliver()).toMatchObject({ sent: 1 });
  });

  it("każdą aplikację wysyła w osobnym żądaniu, bo Expo nie przyjmuje mieszanych", async () => {
    await signIn(jan, OTHER_PHONE_CLIENT);
    const kivo = await addPhone(jan);
    const timo = await addPhone(jan, OTHER_PHONE_CLIENT);
    await order();
    await order(jan, OTHER_PHONE_CLIENT);
    expo.projectOf = (token) => (token === kivo.token ? "kivotasks" : "timotime");
    expect(await deliver()).toMatchObject({ claimed: 2, sent: 2 });
    expect(expo.requests.map((messages) => messages.map(({ to }) => to)).sort()).toEqual(
      [[kivo.token], [timo.token]].sort(),
    );
  });

  it("spóźniona odpowiedź nie nadpisuje wyniku następnej próby", async () => {
    await addPhone(jan);
    await order();
    const expoClient = client();
    const late = await deliver({
      ...expoClient,
      send: async (messages, signal) => {
        const tickets = await expoClient.send(messages, signal);
        await withOrganization(
          ownerDb,
          organizationId,
          (tx) => tx.$executeRaw`UPDATE "public"."push_outbox" SET "lockedUntil" = now() - interval '1 second'`,
        );
        expo.replyToOne = ({ to }) => expoError("MessageRateExceeded", to);
        await deliver();
        return tickets;
      },
    });
    expect(late).toMatchObject({ claimed: 1, sent: 0 });
    expect(await jobs()).toMatchObject([{ status: "PENDING", attempts: 2, lastError: "MessageRateExceeded" }]);
  });
});

describe("Potwierdzenia z Expo", () => {
  it("po kwadransie zamyka doręczone, usuwa nieznany telefon i zapisuje błąd kluczy", async () => {
    const delivered = await addPhone(jan);
    const gone = await addPhone(jan);
    const rejected = await addPhone(jan);
    const waiting = await addPhone(jan);
    await order();
    await deliver();
    expect((await receipts()).claimed).toBe(0); // nie minął kwadrans

    const ticketOf = new Map((await jobs()).map(({ deviceId, ticketId }) => [deviceId, ticketId!]));
    expo.receipts.set(ticketOf.get(delivered.id)!, { status: "ok" });
    expo.receipts.set(ticketOf.get(gone.id)!, expoError("DeviceNotRegistered", gone.token));
    expo.receipts.set(ticketOf.get(rejected.id)!, expoError("InvalidCredentials", rejected.token));
    await shift("receiptCheckAt", 0);

    expect(await receipts()).toEqual({ claimed: 4, delivered: 1, failed: 1, removedPhones: 1 });
    expect(await phones()).toEqual([delivered.id, rejected.id, waiting.id].sort());
    const stored = new Map((await jobs()).map((job) => [job.deviceId, job]));
    expect(stored.get(delivered.id)).toMatchObject({ status: "SENT", ticketId: null, receiptCheckAt: null });
    expect(stored.get(rejected.id)).toMatchObject({ status: "FAILED", lastError: "InvalidCredentials", sentAt: null });
    // Expo jeszcze nie ma odpowiedzi: zapytamy znowu za pół godziny
    const unanswered = stored.get(waiting.id)!;
    expect(unanswered).toMatchObject({ status: "SENT", ticketId: ticketOf.get(waiting.id) });
    expect(unanswered.receiptCheckAt!.getTime() - unanswered.updatedAt.getTime()).toBe(30 * 60 * 1000);
    expect((await receipts()).claimed).toBe(0);
    expect(errors).toEqual(["ExpoPushError: Expo Push Service: InvalidCredentials"]);
  });

  it("po 23 godzinach pyta ostatni raz, bo Expo trzyma odpowiedzi przez dobę", async () => {
    await addPhone(jan);
    await order();
    await deliver();
    await shift("sentAt", -23 * 60 - 1);
    await shift("receiptCheckAt", 0);
    expect(await receipts()).toMatchObject({ claimed: 1, delivered: 0 });
    expect(await jobs()).toMatchObject([{ status: "SENT", receiptCheckAt: null }]);
    expect((await receipts()).claimed).toBe(0);
  });
});

describe("Proces wysyłki push", () => {
  it("budzi się od razu po zleceniu, a po zatrzymaniu nic nie wysyła", async () => {
    await addPhone(jan);
    await order();
    const allSent = () =>
      expect.poll(async () => (await jobs()).every(({ status }) => status === "SENT"), { timeout: 5000 }).toBe(true);
    const worker = startPushOutboxWorker({ db, expo: client(), organizationId, intervalMs: 60_000, onError });
    try {
      await allSent();
      await order();
      worker.wake();
      await allSent();
    } finally {
      await worker.stop();
    }
    await order();
    worker.wake();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(expo.requests).toHaveLength(2);
  });

  it("czyta ustawienia ze środowiska i odrzuca błędne", () => {
    expect(resolveExpoAccessToken(undefined)).toBeNull();
    expect(resolveExpoAccessToken("  ")).toBeNull();
    expect(resolveExpoAccessToken(" klucz-1 ")).toBe("klucz-1");
    expect(() => resolveExpoAccessToken("klucz 1")).toThrow(/CORE_EXPO_ACCESS_TOKEN/);
    expect(parsePushOutboxIntervalMs(undefined)).toBe(1000);
    expect(parsePushOutboxIntervalMs("0")).toBe(0);
    for (const wrong of ["", "-1", "1.5", "abc", "2147483648"]) {
      expect(() => parsePushOutboxIntervalMs(wrong)).toThrow(/CORE_PUSH_OUTBOX_INTERVAL_MS/);
    }
    expect([1, 2, 3, 7, 50].map(computePushBackoffMs)).toEqual([10_000, 20_000, 40_000, 600_000, 600_000]);
  });
});
