import { withOrganization } from "@core/db";
import { afterAll, describe, expect, it } from "vitest";
import { signInBlockedMessage, waitLabel } from "@/lib/password-attempts";
import { auth } from "@/server/auth";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { sentMails } from "@/server/mail";
import { verifyAccountPassword } from "@/server/mfa-account";
import {
  giveBackAttempt,
  knownDevice,
  MAX_ACCOUNT_ATTEMPTS,
  MAX_ADDRESS_ATTEMPTS,
  MAX_KNOWN_ACCOUNTS,
  PASSWORD_ATTEMPT_WINDOW_SECONDS,
  rememberDevice,
  signInCounters,
  takeAttempt,
} from "@/server/password-attempts";
import { signUpOrganization } from "@/server/signup";

const PASSWORD = "bardzo-dlugie-haslo-1";
const WRONG = "bledne-dlugie-haslo-1";
const created: { organizationId: string; email: string }[] = [];

const newEmail = () => `anna@${crypto.randomUUID().slice(0, 8)}-limit.test`;
let addresses = 0;
/** Za każdym razem inny adres sieciowy osoby (sieć 10.0.0.0/8 tylko w teście, bez load balancera). */
const newAddress = () => {
  addresses += 1;
  const run = Math.floor(Math.random() * 65_536);
  return `10.${run >> 8}.${run & 255}.${(addresses % 250) + 1}`;
};

/** Przeglądarka: ciasteczka i żądania HTTP przez cały serwer logowania, jak z internetu. */
class Browser {
  private readonly cookies = new Map<string, string>();

  has(name: string): boolean {
    return this.cookies.has(name);
  }

  drop(name: string): void {
    this.cookies.delete(name);
  }

  headers(): Headers {
    return new Headers({ cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") });
  }

  async post(path: string, body: unknown, address = newAddress()) {
    const headers = this.headers();
    headers.set("content-type", "application/json");
    headers.set("origin", config.authUrl);
    headers.set("x-forwarded-for", address);
    const response = await auth.handler(
      new Request(`${config.authUrl}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
    );
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const index = pair!.indexOf("=");
      if (attributes.some((a) => /max-age=0\b/i.test(a))) this.cookies.delete(pair!.slice(0, index));
      else this.cookies.set(pair!.slice(0, index), pair!.slice(index + 1));
    }
    const answer = (await response.json()) as { code?: string; message?: string } | null;
    return { status: response.status, code: answer?.code, message: answer?.message, headers: response.headers };
  }

  signIn(email: string, password: string, address?: string) {
    return this.post("/sign-in/email", { email, password }, address);
  }
}

/** Błędne hasła z nieznanych urządzeń, każde z innego adresu. */
async function strangersGuess(email: string, times: number) {
  const statuses: number[] = [];
  for (let i = 0; i < times; i += 1) statuses.push((await new Browser().signIn(email, WRONG)).status);
  return statuses;
}

async function activeAccount() {
  const email = newEmail();
  const { organizationId } = await signUpOrganization({
    organizationName: "Acme",
    firstName: "Anna",
    lastName: "Kowalska",
    email,
    password: PASSWORD,
  });
  created.push({ organizationId, email });
  const token = new URL(/https?:\/\/\S+/.exec(lastMail(email))![0]).searchParams.get("token")!;
  await auth.api.verifyEmail({ query: { token } });
  const user = await db.authUser.findUniqueOrThrow({ where: { email } });
  return { email, userId: user.id };
}

const lastMail = (email: string) => [...sentMails()].reverse().find((mail) => mail.to === email)!.text;

/** Kończy przerwę tak, jak zrobiłby to upływ czasu. */
async function endWindow(key: string) {
  const { count } = await db.authPasswordAttempt.updateMany({
    where: { key },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  expect(count).toBe(1);
}

const accountKey = (email: string) => signInCounters(email, null, null)[0]!.key;
const failuresOf = async (key: string) =>
  (await db.authPasswordAttempt.findUnique({ where: { key }, select: { failures: true } }))?.failures ?? 0;

afterAll(async () => {
  for (const { organizationId, email } of created) {
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { email } });
  }
  await db.$disconnect();
});

describe("limit błędnych haseł na konto (ADR-0024)", () => {
  it("zatrzymuje próby z wielu adresów, także z poprawnym hasłem, i kończy się po przerwie", async () => {
    const { email } = await activeAccount();
    expect(await strangersGuess(email, MAX_ACCOUNT_ATTEMPTS)).toEqual(Array(MAX_ACCOUNT_ATTEMPTS).fill(401));

    // W przerwie poprawne hasło dostaje tę samą odpowiedź co błędne; wielkość liter w adresie nic nie zmienia
    for (const [address, password] of [
      [email, WRONG],
      [email, PASSWORD],
      [email.toUpperCase(), PASSWORD],
    ] as const) {
      const blocked = await new Browser().signIn(address, password);
      expect(blocked).toMatchObject({ status: 429, code: "TOO_MANY_PASSWORD_ATTEMPTS" });
      const seconds = Number(blocked.headers.get("retry-after"));
      expect(seconds).toBeGreaterThan(PASSWORD_ATTEMPT_WINDOW_SECONDS - 60);
      expect(seconds).toBeLessThanOrEqual(PASSWORD_ATTEMPT_WINDOW_SECONDS);
      expect(blocked.message).toBe(signInBlockedMessage(seconds));
    }

    await endWindow(accountKey(email));
    expect((await new Browser().signIn(email, PASSWORD)).status).toBe(200);
  });

  it("nieistniejące konto odpowiada dokładnie tak samo jak istniejące", async () => {
    const { email } = await activeAccount();
    const answers = async (address: string) => {
      const list = [];
      for (let i = 0; i <= MAX_ACCOUNT_ATTEMPTS; i += 1) {
        const { status, code, message } = await new Browser().signIn(address, WRONG);
        list.push({ status, code, message });
      }
      return list;
    };
    const [existing, missing] = await Promise.all([answers(email), answers(newEmail())]);
    expect(missing).toEqual(existing);
    expect(existing.at(-1)).toMatchObject({ status: 429 });
  });

  it("wiele prób naraz nie przekroczy limitu", async () => {
    const email = newEmail();
    const statuses = await Promise.all(
      Array.from({ length: 25 }, async () => (await new Browser().signIn(email, WRONG)).status),
    );
    expect(statuses.filter((status) => status === 401)).toHaveLength(MAX_ACCOUNT_ATTEMPTS);
    expect(statuses.filter((status) => status === 429)).toHaveLength(25 - MAX_ACCOUNT_ATTEMPTS);
  });

  it("poprawne hasło nie zużywa prób, a liczniki nie zawierają adresu e-mail", async () => {
    const { email } = await activeAccount();
    await strangersGuess(email, 2);
    for (let i = 0; i < 3; i += 1) expect((await new Browser().signIn(email, PASSWORD)).status).toBe(200);
    expect(await failuresOf(accountKey(email))).toBe(2);
    expect(accountKey(email)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("znane urządzenie", () => {
  it("obca osoba nie zablokuje Annie logowania w jej przeglądarce", async () => {
    const { email } = await activeAccount();
    const laptop = new Browser();
    expect((await laptop.signIn(email, PASSWORD)).status).toBe(200);
    expect(laptop.has("monorise.known_device")).toBe(true);

    await strangersGuess(email, MAX_ACCOUNT_ATTEMPTS);
    expect((await new Browser().signIn(email, PASSWORD)).status).toBe(429);
    expect((await laptop.signIn(email, PASSWORD)).status).toBe(200);

    // Znane urządzenie ma własny limit, więc przejęta przeglądarka też nie zgaduje bez końca
    for (let i = 0; i < MAX_ACCOUNT_ATTEMPTS; i += 1) {
      expect((await laptop.signIn(email, WRONG)).status).toBe(401);
    }
    expect((await laptop.signIn(email, PASSWORD)).status).toBe(429);
  });

  it("ciasteczko jednego konta nie pomaga przy innym koncie ani po podrobieniu", async () => {
    const [anna, jan] = [await activeAccount(), await activeAccount()];
    const laptop = new Browser();
    await laptop.signIn(anna.email, PASSWORD);
    await strangersGuess(jan.email, MAX_ACCOUNT_ATTEMPTS);
    expect((await laptop.signIn(jan.email, PASSWORD)).status).toBe(429);

    const forged = await auth.handler(
      new Request(`${config.authUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: config.authUrl,
          cookie: `monorise.known_device=${rememberDevice(null, jan.email)}.podpis`,
        },
        body: JSON.stringify({ email: jan.email, password: PASSWORD }),
      }),
    );
    expect(forged.status).toBe(429);
  });

  it("nowe hasło z linku pozwala zalogować się od razu, mimo trwającego zgadywania", async () => {
    const { email } = await activeAccount();
    await strangersGuess(email, MAX_ACCOUNT_ATTEMPTS);
    const phone = new Browser();
    expect((await phone.signIn(email, PASSWORD)).status).toBe(429);

    await phone.post("/request-password-reset", { email });
    await expect.poll(() => lastMail(email)).toContain("/reset-password?token=");
    const token = new URL(/https?:\/\/\S+/.exec(lastMail(email))![0]).searchParams.get("token")!;
    const newPassword = "nowe-bardzo-dlugie-haslo";
    expect((await phone.post("/reset-password", { token: "zly-token", newPassword })).status).toBe(400);
    expect(phone.has("monorise.known_device")).toBe(false);
    expect((await phone.post("/reset-password", { token, newPassword })).status).toBe(200);

    expect((await phone.signIn(email, newPassword)).status).toBe(200);
    expect((await new Browser().signIn(email, newPassword)).status).toBe(429);
  });

  it("ciasteczko pamięta najwyżej 10 kont, zachowuje znacznik konta i nie zawiera adresów", () => {
    const emails = Array.from({ length: MAX_KNOWN_ACCOUNTS + 2 }, (_, i) => `osoba${i}@acme.test`);
    const cookie = emails.reduce<string | null>((value, email) => rememberDevice(value, email), null)!;
    expect(cookie.split("~")).toHaveLength(MAX_KNOWN_ACCOUNTS);
    expect(cookie).not.toContain("osoba");
    expect(knownDevice(cookie, emails[0]!)).toBeNull();
    const device = knownDevice(cookie, emails[5]!);
    expect(device).toMatch(/^[0-9a-f]{32}$/);
    expect(knownDevice(rememberDevice(cookie, "OSOBA5@acme.test"), emails[5]!)).toBe(device);
    expect(knownDevice(rememberDevice(cookie, emails[5]!, true), emails[5]!)).not.toBe(device);
    expect(knownDevice("smieci~x.y", emails[5]!)).toBeNull();
  });
});

describe("limit na adres sieciowy", () => {
  it("liczy błędne hasła na różne konta, a zatrzymany adres nie zużywa prób konta", async () => {
    const address = newAddress();
    const first = signInCounters(newEmail(), null, address);
    expect(first).toHaveLength(2);
    // Adres prawie na limicie: bez setek liczonych skrótów haseł
    await takeAttempt([first[0]!]);
    await db.authPasswordAttempt.update({
      where: { key: first[0]!.key },
      data: { failures: MAX_ADDRESS_ATTEMPTS - 1 },
    });
    expect((await new Browser().signIn(newEmail(), WRONG, address)).status).toBe(401);

    const { email } = await activeAccount();
    expect((await new Browser().signIn(email, PASSWORD, address)).status).toBe(429);
    expect(await failuresOf(accountKey(email))).toBe(0);
    expect((await new Browser().signIn(email, PASSWORD)).status).toBe(200);
  });

  it("konto w przerwie nie zużywa limitu adresu, z którego loguje się reszta firmy", async () => {
    const email = newEmail();
    await strangersGuess(email, MAX_ACCOUNT_ATTEMPTS);
    const address = newAddress();
    for (let i = 0; i < 3; i += 1) expect((await new Browser().signIn(email, WRONG, address)).status).toBe(429);
    expect(await failuresOf(signInCounters(email, null, address)[0]!.key)).toBe(0);
  });
});

describe("hasło na stronie konta", () => {
  it("po 10 błędnych hasłach sesja ma przerwę, a logowanie działa dalej", async () => {
    const { email, userId } = await activeAccount();
    expect(await verifyAccountPassword(userId, PASSWORD)).toBe("correct");
    const laptop = new Browser();
    await laptop.signIn(email, PASSWORD);

    // Akcje strony konta i trasy biblioteki mają wspólny licznik
    for (let i = 0; i < MAX_ACCOUNT_ATTEMPTS - 1; i += 1)
      expect(await verifyAccountPassword(userId, WRONG)).toBe("wrong");
    expect((await laptop.post("/two-factor/enable", { password: WRONG })).status).toBe(400);

    expect(await verifyAccountPassword(userId, PASSWORD)).toMatchObject({ retryAfter: expect.any(Number) });
    expect(await laptop.post("/two-factor/enable", { password: PASSWORD })).toMatchObject({
      status: 429,
      code: "TOO_MANY_PASSWORD_ATTEMPTS",
    });
    expect(
      (await laptop.post("/change-password", { currentPassword: PASSWORD, newPassword: "inne-dlugie-haslo-2" })).status,
    ).toBe(429);
    expect((await new Browser().signIn(email, PASSWORD)).status).toBe(200);
  });
});

describe("liczniki w bazie", () => {
  it("nowy licznik sprząta wygasłe, a oddanie próby nie schodzi poniżej zera", async () => {
    const old = `test-${crypto.randomUUID()}`;
    await db.authPasswordAttempt.create({ data: { key: old, failures: 3, expiresAt: new Date(Date.now() - 1_000) } });
    const counters = [{ key: `test-${crypto.randomUUID()}`, max: 2 }];
    expect(await takeAttempt(counters)).toBeNull();
    await giveBackAttempt(counters);
    await giveBackAttempt(counters);
    expect(await failuresOf(counters[0]!.key)).toBe(0);
    await expect.poll(() => db.authPasswordAttempt.count({ where: { key: old } })).toBe(0);
    await db.authPasswordAttempt.deleteMany({ where: { key: counters[0]!.key } });
  });

  it("czas przerwy w minutach zaokrągla w górę", () => {
    expect([1, 60, 61, 900].map(waitLabel)).toEqual([1, 1, 2, 15].map((minutes) => `${minutes}\u00a0min`));
  });
});
