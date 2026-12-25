import { createHash, createHmac, randomBytes } from "node:crypto";
import { withOrganization } from "@core/db";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { qrCodeFromHash } from "@/lib/qr-sign-in";
import { MAX_BROWSER_ACCOUNTS } from "@/server/account-chooser";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { sentMails } from "@/server/mail";
import { ensureFirstPartyClients } from "@/server/oauth-clients";
import { MAX_QR_CODES_PER_HOUR, qrCodeCounter } from "@/server/password-attempts";
import { closeQrSignIn, readQrSignIn, startQrSignIn, submitQrNumber } from "@/server/qr-computer-actions";
import { confirmedWithPasskey, PASSKEY_CONFIRMATION_MS } from "@/server/qr-confirmation";
import { abandonPhoneQrSignIn, claimQrCode, finishPhoneQrSignIn, readPhoneQrSignIn } from "@/server/qr-phone-actions";
import { claimQrSignIn, phoneKind } from "@/server/qr-sign-in";
import { signUpOrganization } from "@/server/signup";
import { withoutMfaRequirement } from "./helpers";

/**
 * Logowanie telefonu kodem QR z zalogowanego komputera (ADR-0126), na prawdziwej bazie i przez te same akcje serwera,
 * których używają ekrany. Anna z Acme loguje aplikację TimoTime na telefonie.
 */

const BASE = "http://localhost:3100";
const PASSWORD = "bardzo-dlugie-haslo-1";
const suffix = crypto.randomUUID().slice(0, 8);
const RESOURCE = `http://timo-${suffix}.localhost:3300`;
const PHONE_CLIENT = `timotime-mobile-${suffix}`;
const PHONE_REDIRECT = "timotime://oauth/callback";
const WEB_CLIENT = `timotime-web-${suffix}`;
const WEB_REDIRECT = `${RESOURCE}/api/auth/callback`;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

/** Ciasteczka jednej przeglądarki. Akcje serwera widzą tę, która je wywołała (`as`). */
class Browser {
  readonly cookies = new Map<string, string>();
  constructor(private readonly userAgent = "Mozilla/5.0 (Macintosh)") {}

  headers(extra: Record<string, string> = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Headers({ Origin: BASE, "User-Agent": this.userAgent, ...extra, ...(cookie ? { cookie } : {}) });
  }

  absorb(headers: Headers) {
    for (const raw of headers.getSetCookie()) {
      const [pair = "", ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      const value = pair.slice(separator + 1);
      const expired = value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (expired) this.cookies.delete(pair.slice(0, separator));
      else this.cookies.set(pair.slice(0, separator), value);
    }
  }

  async call(path: string, json?: unknown) {
    const response = await auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: json === undefined ? "GET" : "POST",
        // Przejście na stronę wygląda jak w przeglądarce; wtyczka OAuth odpowiada na nie inaczej niż na zapytanie skryptu
        headers: this.headers(
          json === undefined ? { "Sec-Fetch-Mode": "navigate" } : { "Content-Type": "application/json" },
        ),
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        redirect: "manual",
      }),
    );
    this.absorb(response.headers);
    return response;
  }

  async signIn(email: string) {
    expect((await this.call("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    return this;
  }

  /** Wywołuje akcję serwera z ciasteczkami tej przeglądarki. */
  as<T>(run: () => Promise<T>): Promise<T> {
    next.browser = this;
    return run();
  }
}

const next = vi.hoisted(() => ({
  browser: null as unknown as { headers(): Headers; cookies: Map<string, string> },
  /** Tekst ostatniego kodu QR, czyli to, co przeczyta aparat telefonu. */
  qrText: "",
}));

vi.mock("next/headers", () => ({
  headers: async () => next.browser.headers(),
  cookies: async () => ({
    get: (name: string) => {
      const value = next.browser.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => void next.browser.cookies.set(name, value),
    delete: (name: string) => void next.browser.cookies.delete(name),
  }),
}));
vi.mock("uqr", () => ({
  renderSVG: (text: string) => {
    next.qrText = text;
    return "<svg/>";
  },
}));

interface Person {
  organizationId: string;
  email: string;
  accountId: string;
}
const created: Person[] = [];

/** Konto Anny w nowej, aktywnej firmie. Domyślnie bez obowiązku MFA. */
async function person(company: string, options: { owner?: boolean } = {}): Promise<Person> {
  const email = `anna@${crypto.randomUUID().slice(0, 8)}-${company}.test`;
  const { organizationId } = await signUpOrganization({
    organizationName: `${company} ${suffix}`,
    firstName: "Anna",
    lastName: "Kowalska",
    email,
    password: PASSWORD,
  });
  if (!options.owner) await withoutMfaRequirement(organizationId);
  const mail = [...sentMails()].reverse().find((m) => m.to === email)!;
  const token = new URL(/https?:\/\/\S+/.exec(mail.text)![0]).searchParams.get("token")!;
  await auth.api.verifyEmail({ query: { token } });
  const user = await db.authUser.findUniqueOrThrow({ where: { email } });
  const result = { organizationId, email, accountId: user.id };
  created.push(result);
  return result;
}

/** Aplikacja otwiera logowanie z kodem; zwraca parametry strony `/sign-in`, na którą prowadzi Core. */
async function openSignIn(phone: Browser, client: "phone" | "web" = "phone") {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client === "phone" ? PHONE_CLIENT : WEB_CLIENT,
    redirect_uri: client === "phone" ? PHONE_REDIRECT : WEB_REDIRECT,
    scope: "openid profile email offline_access",
    state: "stan-k03",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: RESOURCE,
    prompt: "login",
  });
  const response = await phone.call(`/oauth2/authorize?${query}`);
  const page = new URL(response.headers.get("location")!, BASE);
  expect(page.pathname).toBe("/sign-in");
  return { verifier, search: page.search };
}

/** Aplikacja wymienia kod z adresu powrotu na token; zwraca pola tokenu dostępu. */
async function tokenClaims(returnUrl: string, verifier: string) {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: new URL(returnUrl).searchParams.get("code")!,
        redirect_uri: PHONE_REDIRECT,
        client_id: PHONE_CLIENT,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    }),
  );
  expect(response.status).toBe(200);
  const { access_token: accessToken } = (await response.json()) as { access_token: string };
  return decodeJwt(accessToken);
}

const withPassword = (code?: string) => ({ method: "password" as const, password: PASSWORD, code });

/** Zalogowany komputer z otwartym kodem QR. */
async function computerWithCode(anna: Person, confirmation: Parameters<typeof startQrSignIn>[1] = withPassword()) {
  const computer = await new Browser().signIn(anna.email);
  const started = await computer.as(() => startQrSignIn(anna.accountId, confirmation));
  if (!started.ok) throw new Error(started.error);
  return { computer, id: started.id, code: new URL(next.qrText).hash.slice(1) };
}

/** Telefon, który zeskanował kod i pokazuje numer. */
async function phoneWithNumber(code: string) {
  const phone = new Browser(IPHONE);
  const { verifier, search } = await openSignIn(phone);
  const claimed = await phone.as(() => claimQrCode(code, search));
  if (!claimed.ok) throw new Error(claimed.error);
  return { phone, verifier, search, number: claimed.number };
}

const otherNumber = (number: string) => (number === "42" ? "43" : "42");
const expire = (id: string) =>
  db.$executeRaw`UPDATE "auth"."qr_sign_ins" SET "expiresAt" = now() - interval '1 second' WHERE "id" = ${id}::uuid`;
const pending = (id: string) => db.authQrSignIn.count({ where: { id } });
const phoneSessions = (accountId: string) =>
  db.authSession.findMany({ where: { userId: accountId, userAgent: { contains: "iPhone" } } });
const auditOf = (anna: Person) =>
  withOrganization(db, anna.organizationId, (tx) =>
    tx.auditLog.findMany({
      where: { organizationId: anna.organizationId, action: { startsWith: "account.qr_sign_in." } },
      select: { action: true, metadata: true, actorAccountId: true, resourceId: true },
    }),
  );

let anna: Person;

beforeAll(async () => {
  await ensureFirstPartyClients({
    resources: [{ identifier: RESOURCE, name: "TimoTime API (test K-03)" }],
    clients: [
      {
        clientId: PHONE_CLIENT,
        name: "TimoTime na telefon",
        redirectUris: [PHONE_REDIRECT],
        confidential: false,
        resources: [RESOURCE],
      },
      {
        clientId: WEB_CLIENT,
        name: "TimoTime",
        redirectUris: [WEB_REDIRECT],
        confidential: true,
        resources: [RESOURCE],
      },
    ],
  });
  anna = await person("acme");
});

beforeEach(async () => {
  // Każdy test zaczyna z pustym licznikiem kodów na godzinę
  await db.authPasswordAttempt.deleteMany({ where: { key: qrCodeCounter(anna.accountId).key } });
});

afterAll(async () => {
  for (const { organizationId, email, accountId } of created) {
    await db.authPasswordAttempt.deleteMany({ where: { key: qrCodeCounter(accountId).key } });
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { email } });
  }
  await db.authOAuthClient.deleteMany({ where: { clientId: { in: [PHONE_CLIENT, WEB_CLIENT] } } });
  await db.authOAuthResource.deleteMany({ where: { identifier: RESOURCE } });
  await db.$disconnect();
});

describe("logowanie telefonu kodem QR (ADR-0126)", () => {
  it("od potwierdzenia na komputerze do tokenów aplikacji", async () => {
    const { computer, id, code } = await computerWithCode(anna);
    expect(next.qrText).toMatch(/^http:\/\/localhost:3100\/qr#[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(await db.authQrSignIn.findUniqueOrThrow({ where: { id } }))).not.toContain(code);
    expect(await computer.as(() => readQrSignIn(id))).toEqual({ step: "waiting" });

    const { phone, verifier, search, number } = await phoneWithNumber(code);
    expect(number).toMatch(/^[1-9]\d$/);
    // Przed wpisaniem numeru telefon nie zna ani nazwiska, ani firmy i nie dokończy logowania
    expect(await phone.as(readPhoneQrSignIn)).toEqual({ step: "waiting" });
    expect(await phone.as(() => finishPhoneQrSignIn(search))).toMatchObject({ ok: false });
    expect(await computer.as(() => readQrSignIn(id))).toEqual({
      step: "scanned",
      phone: { device: "iPhone", app: "TimoTime" },
    });

    expect(await computer.as(() => submitQrNumber(id, number))).toEqual({ ok: true });
    expect(await phone.as(readPhoneQrSignIn)).toEqual({
      step: "approved",
      name: "Anna Kowalska",
      organizationName: `acme ${suffix}`,
    });
    const finished = await phone.as(() => finishPhoneQrSignIn(search));
    if (!finished.ok) throw new Error(finished.error);
    const back = new URL(finished.url);
    expect(back.href.startsWith(`${PHONE_REDIRECT}?`)).toBe(true);
    expect(back.searchParams.get("state")).toBe("stan-k03");

    expect(await tokenClaims(finished.url, verifier)).toMatchObject({
      sub: anna.accountId,
      org_id: anna.organizationId,
      mfa: false,
    });

    // Telefon ma własną sesję, a kodu już nie ma, więc nikt nie użyje go drugi raz
    expect(await phoneSessions(anna.accountId)).toMatchObject([{ mfa: false, amr: "pwd" }]);
    expect(await pending(id)).toBe(0);
    expect(await phone.as(() => finishPhoneQrSignIn(search))).toMatchObject({ ok: false });

    const audit = await auditOf(anna);
    expect(audit).toEqual([
      {
        action: "account.qr_sign_in.approved",
        metadata: { app: "TimoTime", device: "iPhone" },
        actorAccountId: anna.accountId,
        resourceId: anna.accountId,
      },
    ]);
    const mail = [...sentMails()].reverse().find((m) => m.to === anna.email)!;
    expect(mail.text).toContain("zalogowano telefon (iPhone, TimoTime)");
    expect(mail.text).toContain("Nie pamiętam hasła");
    expect(mail.text).not.toContain(code);
  });

  it("telefon dostaje ciasteczko sesji, a zwykłe żądanie nie sięgnie do dokończenia logowania", async () => {
    const { computer, id, code } = await computerWithCode(anna);
    const { phone, search, number } = await phoneWithNumber(code);
    await computer.as(() => submitQrNumber(id, number));
    const key = phone.cookies.get("monorise-qr-sign-in")!;
    const body = { key, oauth_query: search.slice(1) };
    expect((await phone.call("/qr-sign-in/finish", body)).status).toBe(404);

    const { headers } = await auth.api.finishQrSignIn({ headers: phone.headers(), body, returnHeaders: true });
    phone.absorb(headers);
    const session = await auth.api.getSession({ headers: phone.headers() });
    expect(session?.user.id).toBe(anna.accountId);
  });

  it("przeglądarka telefonu pamięta sesję innej osoby sprzed kilku dni, a kod i tak loguje właściciela kodu", async () => {
    const other = await person("beta");
    const { computer, id, code } = await computerWithCode(anna);
    const phone = await new Browser(IPHONE).signIn(other.email);
    // Taką sesję biblioteka przedłuża przy wejściu z aplikacji i dawniej od razu wydawała kod dla tej osoby
    await db.authSession.updateMany({
      where: { userId: other.accountId },
      data: { expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) },
    });

    const { verifier, search } = await openSignIn(phone);
    const claimed = await phone.as(() => claimQrCode(code, search));
    if (!claimed.ok) throw new Error(claimed.error);
    expect(await computer.as(() => submitQrNumber(id, claimed.number))).toEqual({ ok: true });
    const finished = await phone.as(() => finishPhoneQrSignIn(search));
    if (!finished.ok) throw new Error(finished.error);
    expect(await tokenClaims(finished.url, verifier)).toMatchObject({ sub: anna.accountId });
  });

  it("błędny numer unieważnia kod i zostaje w dzienniku firmy, a niepełny jest tylko pomyłką", async () => {
    const before = (await auditOf(anna)).length;
    const { computer, id, code } = await computerWithCode(anna);
    // Numer przed zeskanowaniem niczego nie psuje w dzienniku i niczego nie potwierdza
    expect(await computer.as(() => submitQrNumber(id, "42"))).toMatchObject({ ok: false });
    expect(await pending(id)).toBe(1);
    const { phone, search, number } = await phoneWithNumber(code);
    for (const value of ["", "4", "123", "ab"]) {
      expect(await computer.as(() => submitQrNumber(id, value))).toMatchObject({ ok: false, ended: false });
    }

    expect(await computer.as(() => submitQrNumber(id, otherNumber(number)))).toMatchObject({ ok: false, ended: true });
    expect(await computer.as(() => submitQrNumber(id, number))).toMatchObject({ ok: false, ended: true });
    expect(await phone.as(readPhoneQrSignIn)).toEqual({ step: "ended" });
    expect(await phone.as(() => finishPhoneQrSignIn(search))).toMatchObject({ ok: false });
    const audit = await auditOf(anna);
    expect(audit).toHaveLength(before + 1);
    expect(audit).toContainEqual({
      action: "account.qr_sign_in.rejected",
      metadata: { app: "TimoTime", device: "iPhone" },
      actorAccountId: anna.accountId,
      resourceId: anna.accountId,
    });
  });

  it("jeden kod loguje jeden telefon, także gdy kilka zeskanuje go naraz", async () => {
    const { code } = await computerWithCode(anna);
    const phone = { clientId: PHONE_CLIENT, userAgent: IPHONE };
    const claims = await Promise.all([1, 2, 3, 4].map(() => claimQrSignIn(code, phone)));
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    await expect(phoneWithNumber(code)).rejects.toThrow("został już użyty");
  });

  it("kod działa dwie minuty w każdym kroku", async () => {
    const scanned = await computerWithCode(anna);
    await expire(scanned.id);
    await expect(phoneWithNumber(scanned.code)).rejects.toThrow("wygasł");
    expect(await scanned.computer.as(() => readQrSignIn(scanned.id))).toEqual({ step: "ended" });

    const numbered = await computerWithCode(anna);
    const waiting = await phoneWithNumber(numbered.code);
    await expire(numbered.id);
    expect(await numbered.computer.as(() => submitQrNumber(numbered.id, waiting.number))).toMatchObject({
      ended: true,
    });

    const approved = await computerWithCode(anna);
    const last = await phoneWithNumber(approved.code);
    await approved.computer.as(() => submitQrNumber(approved.id, last.number));
    await expire(approved.id);
    expect(await last.phone.as(readPhoneQrSignIn)).toEqual({ step: "ended" });
    expect(await last.phone.as(() => finishPhoneQrSignIn(last.search))).toMatchObject({ ok: false });
  });

  it("kod działa tylko w naszych aplikacjach na telefon i tylko z podpisanym logowaniem Core", async () => {
    const { id, code } = await computerWithCode(anna);
    const browser = new Browser(IPHONE);
    const web = await openSignIn(browser, "web");
    expect(await browser.as(() => claimQrCode(code, web.search))).toMatchObject({ ok: false });
    const { search } = await openSignIn(browser);
    const forged = search.replace("stan-k03", "inny-stan");
    expect(await browser.as(() => claimQrCode(code, forged))).toMatchObject({ ok: false });
    expect(await browser.as(() => claimQrCode(randomBytes(32).toString("base64url"), search))).toMatchObject({
      ok: false,
    });
    const row = await db.authQrSignIn.findUniqueOrThrow({ where: { id } });
    expect(row.phoneKeyHash).toBeNull();
  });

  it("numer wpisuje tylko komputer, na którym powstał kod, a wylogowanie tego komputera usuwa kod", async () => {
    const { computer, id, code } = await computerWithCode(anna);
    const { number } = await phoneWithNumber(code);
    const other = await new Browser().signIn(anna.email);
    expect(await other.as(() => readQrSignIn(id))).toEqual({ step: "ended" });
    expect(await other.as(() => submitQrNumber(id, number))).toMatchObject({ ok: false });
    await other.as(() => closeQrSignIn(id));
    expect(await pending(id)).toBe(1);

    await computer.call("/sign-out", {});
    expect(await pending(id)).toBe(0);
  });

  it("nowy kod zastępuje poprzedni, a zamknięcie okna i rezygnacja na telefonie unieważniają kod", async () => {
    const first = await computerWithCode(anna);
    const second = await computerWithCode(anna);
    expect(await pending(first.id)).toBe(0);
    await second.computer.as(() => closeQrSignIn(second.id));
    await expect(phoneWithNumber(second.code)).rejects.toThrow("wygasł");

    const third = await computerWithCode(anna);
    const { phone, number } = await phoneWithNumber(third.code);
    await third.computer.as(() => submitQrNumber(third.id, number));
    await phone.as(abandonPhoneQrSignIn);
    expect(await pending(third.id)).toBe(0);
  });

  it("najwyżej 10 kodów na godzinę na konto", async () => {
    const computer = await new Browser().signIn(anna.email);
    const start = () => computer.as(() => startQrSignIn(anna.accountId, withPassword()));
    for (let i = 0; i < MAX_QR_CODES_PER_HOUR; i++) expect(await start()).toMatchObject({ ok: true });
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining("10 kodów") });
  });

  it("bez dobrego hasła, z kontem z innej karty i bez sesji nie ma kodu", async () => {
    const computer = await new Browser().signIn(anna.email);
    const wrong = { method: "password" as const, password: "nie-to-haslo-123" };
    expect(await computer.as(() => startQrSignIn(anna.accountId, wrong))).toEqual({
      ok: false,
      error: "Nieprawidłowe hasło.",
    });
    expect(await computer.as(() => startQrSignIn(crypto.randomUUID(), withPassword()))).toMatchObject({ ok: false });
    // Sesja po haśle nie udaje potwierdzenia kluczem dostępu
    expect(await computer.as(() => startQrSignIn(anna.accountId, { method: "passkey" }))).toMatchObject({ ok: false });
    expect(await new Browser().as(() => startQrSignIn(anna.accountId, withPassword()))).toMatchObject({ ok: false });
  });

  it("klucz dostępu liczy się tylko zaraz po użyciu", () => {
    const now = Date.now();
    expect(confirmedWithPasskey({ amr: "pop", createdAt: new Date(now) })).toEqual({ mfa: true, amr: "pop" });
    expect(confirmedWithPasskey({ amr: "pop", createdAt: new Date(now - PASSKEY_CONFIRMATION_MS - 1000) })).toBe(
      "wrong",
    );
    expect(confirmedWithPasskey({ amr: "pwd otp", createdAt: new Date(now) })).toBe("wrong");
  });

  it("wyłączone konto i wstrzymana firma nie utworzą kodu ani nie dokończą logowania", async () => {
    const beta = await person("beta");
    const inBeta = <T>(run: Parameters<typeof withOrganization<T>>[2]) =>
      withOrganization(db, beta.organizationId, run);
    const setAccount = (status: "ACTIVE" | "DEACTIVATED") =>
      inBeta((tx) => tx.account.update({ where: { id: beta.accountId }, data: { status } }));
    const setCompany = (status: "ACTIVE" | "SUSPENDED") =>
      inBeta((tx) => tx.organization.update({ where: { id: beta.organizationId }, data: { status } }));

    for (const [block, unblock] of [
      [() => setAccount("DEACTIVATED"), () => setAccount("ACTIVE")],
      [() => setCompany("SUSPENDED"), () => setCompany("ACTIVE")],
    ] as const) {
      const { computer, id, code } = await computerWithCode(beta);
      const { phone, search, number } = await phoneWithNumber(code);
      await computer.as(() => submitQrNumber(id, number));
      await block();
      expect(await phone.as(readPhoneQrSignIn)).toEqual({ step: "ended" });
      expect(await phone.as(() => finishPhoneQrSignIn(search))).toMatchObject({ ok: false });
      expect(await computer.as(() => startQrSignIn(beta.accountId, withPassword()))).toMatchObject({ ok: false });
      await unblock();
    }
    expect(await phoneSessions(beta.accountId)).toEqual([]);
  });

  it("telefon z pięcioma kontami w przeglądarce nie zajmuje kodu szóstego", async () => {
    const phone = new Browser(IPHONE);
    for (let i = 0; i < MAX_BROWSER_ACCOUNTS; i++) await phone.signIn((await person(`firma${i}`)).email);
    const { id, code } = await computerWithCode(anna);
    const { search } = await openSignIn(phone);
    expect(await phone.as(() => claimQrCode(code, search))).toEqual({
      ok: false,
      error: expect.stringContaining("5 zalogowanych kont"),
    });
    expect((await db.authQrSignIn.findUniqueOrThrow({ where: { id } })).phoneKeyHash).toBeNull();
  });
});

/** Kod TOTP (RFC 6238, SHA-1, 6 cyfr, 30 s) z adresu otpauth://, jak w aplikacji z kodami. */
function totpCode(totpURI: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const secret = new URL(totpURI).searchParams.get("secret")!.replace(/=+$/, "").toUpperCase();
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

describe("kod QR a MFA (ADR-0117)", () => {
  it("Owner bez MFA po kodzie QR trafia na „Zabezpiecz konto”, a nie do aplikacji", async () => {
    const owner = await person("gamma", { owner: true });
    const { computer, id, code } = await computerWithCode(owner);
    const { phone, search, number } = await phoneWithNumber(code);
    await computer.as(() => submitQrNumber(id, number));
    const finished = await phone.as(() => finishPhoneQrSignIn(search));
    if (!finished.ok) throw new Error(finished.error);
    expect(new URL(finished.url, BASE).pathname).toBe("/secure-account");
  });

  it("konto z MFA potrzebuje hasła i kodu z aplikacji, a telefon dostaje sesję z MFA", async () => {
    const owner = await person("delta", { owner: true });
    const computer = await new Browser().signIn(owner.email);
    const enabled = (await (await computer.call("/two-factor/enable", { password: PASSWORD })).json()) as {
      totpURI: string;
    };
    expect((await computer.call("/two-factor/verify-totp", { code: totpCode(enabled.totpURI) })).status).toBe(200);
    const start = (code?: string) => computer.as(() => startQrSignIn(owner.accountId, withPassword(code)));

    const refused = { ok: false, error: "Nieprawidłowe hasło albo kod z aplikacji." };
    expect(await start()).toEqual(refused);
    expect(await start("000000")).toEqual(refused);
    const started = await start(totpCode(enabled.totpURI));
    if (!started.ok) throw new Error(started.error);

    const { phone, search, number } = await phoneWithNumber(new URL(next.qrText).hash.slice(1));
    await computer.as(() => submitQrNumber(started.id, number));
    const finished = await phone.as(() => finishPhoneQrSignIn(search));
    if (!finished.ok) throw new Error(finished.error);
    expect(finished.url.startsWith(PHONE_REDIRECT)).toBe(true);
    expect(await phoneSessions(owner.accountId)).toMatchObject([{ mfa: true, amr: "pwd otp" }]);
  });
});

describe("pomocnicze", () => {
  it("rozpoznaje telefon i czyta kod z części adresu po #", () => {
    expect(phoneKind(IPHONE)).toBe("iPhone");
    expect(phoneKind("Mozilla/5.0 (Linux; Android 17; Pixel 9)")).toBe("telefon z Androidem");
    expect(phoneKind(null)).toBe("telefon");
    expect(qrCodeFromHash("#qr=abc_-1")).toBe("abc_-1");
    expect(qrCodeFromHash("")).toBeNull();
    expect(qrCodeFromHash("#phone")).toBeNull();
  });
});
