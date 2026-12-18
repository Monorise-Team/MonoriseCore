import { createHmac, randomBytes } from "node:crypto";
import { uuidv7, withOrganization } from "@core/db";
import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";
import { afterAll, describe, expect, it } from "vitest";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { clearSentMails, sentMails } from "@/server/mail";
import {
  disableTwoFactorIfNoMethods,
  ensureTwoFactorEnabled,
  MAX_PASSKEYS,
  MFA_MAX_FAILED_ATTEMPTS,
  recordMfaChange,
} from "@/server/mfa";
import { handlePasswordReset } from "@/server/password-reset";
import { signUpOrganization } from "@/server/signup";

const PASSWORD = "bardzo-dlugie-haslo-1";
const created: { organizationId: string; email: string }[] = [];

/** Prosty słoik ciasteczek: kolejne odpowiedzi nadpisują i usuwają ciasteczka jak przeglądarka. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const index = pair!.indexOf("=");
      const name = pair!.slice(0, index).trim();
      const value = pair!.slice(index + 1).trim();
      const expired = attributes.some((a) => /max-age=0\b/i.test(a.trim())) || value === "";
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  has(fragment: string): boolean {
    return [...this.cookies.keys()].some((name) => name.includes(fragment));
  }

  drop(fragment: string): void {
    for (const name of [...this.cookies.keys()]) if (name.includes(fragment)) this.cookies.delete(name);
  }

  headers(): Headers {
    return new Headers({ cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") });
  }
}

/** Kod TOTP (RFC 6238, SHA-1, 6 cyfr, 30 s) z sekretu w adresie otpauth:// — jak w aplikacji z kodami. */
function totpCode(totpURI: string, offsetSteps = 0): string {
  const secret = new URL(totpURI).searchParams.get("secret")!;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30) + offsetSteps));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const value = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, "0");
}

async function activeAccount(name: string) {
  const email = `anna@${crypto.randomUUID().slice(0, 8)}-${name}.test`;
  const result = await signUpOrganization({
    organizationName: name,
    firstName: "Anna",
    lastName: "Kowalska",
    email,
    password: PASSWORD,
  });
  created.push({ organizationId: result.organizationId, email });
  const mail = [...sentMails()].reverse().find((m) => m.to === email)!;
  const url = new URL(/https?:\/\/\S+/.exec(mail.text)![0]);
  await auth.api.verifyEmail({ query: { token: url.searchParams.get("token")! } });
  const user = await db.authUser.findUniqueOrThrow({ where: { email } });
  return { email, userId: user.id, organizationId: result.organizationId };
}

async function signIn(email: string, jar = new CookieJar()) {
  const response = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    headers: jar.headers(),
    asResponse: true,
  });
  jar.store(response);
  return { jar, body: (await response.json()) as Record<string, unknown> };
}

/** Konto z włączoną aplikacją z kodami; zwraca adres otpauth:// i kody zapasowe. */
async function withTotp(name: string) {
  const account = await activeAccount(name);
  const { jar } = await signIn(account.email);
  const enabled = await auth.api.enableTwoFactor({ headers: jar.headers(), body: { password: PASSWORD } });
  if (!("totpURI" in enabled)) throw new Error("brak totpURI");
  const verified = await auth.api.verifyTOTP({
    headers: jar.headers(),
    body: { code: totpCode(enabled.totpURI) },
    asResponse: true,
  });
  expect(verified.status).toBe(200);
  return { ...account, totpURI: enabled.totpURI, backupCodes: enabled.backupCodes as string[] };
}

async function sessionOf(jar: CookieJar) {
  const session = await auth.api.getSession({ headers: jar.headers() });
  expect(session).not.toBeNull();
  return db.authSession.findUniqueOrThrow({ where: { id: session!.session.id }, select: { mfa: true, amr: true } });
}

afterAll(async () => {
  for (const { organizationId, email } of created) {
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { email } });
  }
  await db.$disconnect();
});

describe("MFA: aplikacja z kodami (ADR-0117)", () => {
  it("sesja z samym hasłem nie ma mfa, a token Core mówi amr pwd i mfa false", async () => {
    const { email } = await activeAccount("haslo");
    const { jar, body } = await signIn(email);
    expect(body.twoFactorRedirect).toBeUndefined();
    expect(await sessionOf(jar)).toEqual({ mfa: false, amr: "pwd" });
    const { token } = await auth.api.getToken({ headers: jar.headers() });
    const { payload } = await jwtVerify(token, createLocalJWKSet(await auth.api.getJwks()));
    expect(payload.mfa).toBe(false);
    expect(payload.amr).toEqual(["pwd"]);
  });

  it("po haśle prosi o kod, a po kodzie sesja i token mają mfa", async () => {
    const { email, totpURI } = await withTotp("kod");
    const { jar, body } = await signIn(email);
    expect(body).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect(jar.has("session_token")).toBe(false);

    const response = await auth.api.verifyTOTP({
      headers: jar.headers(),
      body: { code: totpCode(totpURI) },
      asResponse: true,
    });
    expect(response.status).toBe(200);
    jar.store(response);
    expect(await sessionOf(jar)).toEqual({ mfa: true, amr: "pwd otp" });
    const { token } = await auth.api.getToken({ headers: jar.headers() });
    expect(decodeJwt(token)).toMatchObject({ mfa: true, amr: ["pwd", "otp"] });
  });

  it("potwierdzenie aplikacji z kodami włącza MFA i oznacza bieżącą sesję", async () => {
    const account = await activeAccount("wlaczenie");
    const { jar } = await signIn(account.email);
    const enabled = await auth.api.enableTwoFactor({ headers: jar.headers(), body: { password: PASSWORD } });
    if (!("totpURI" in enabled)) throw new Error("brak totpURI");
    const user = await db.authUser.findUniqueOrThrow({ where: { id: account.userId } });
    expect(user.twoFactorEnabled).toBe(false);
    const response = await auth.api.verifyTOTP({
      headers: jar.headers(),
      body: { code: totpCode(enabled.totpURI) },
      asResponse: true,
    });
    jar.store(response);
    expect((await db.authUser.findUniqueOrThrow({ where: { id: account.userId } })).twoFactorEnabled).toBe(true);
    expect(await sessionOf(jar)).toEqual({ mfa: true, amr: "pwd otp" });
  });

  it("kod zapasowy działa raz", async () => {
    const { email, backupCodes } = await withTotp("zapasowy");
    expect(backupCodes).toHaveLength(10);
    const { jar } = await signIn(email);
    const first = await auth.api.verifyBackupCode({
      headers: jar.headers(),
      body: { code: backupCodes[0]! },
      asResponse: true,
    });
    expect(first.status).toBe(200);
    jar.store(first);
    expect((await sessionOf(jar)).mfa).toBe(true);

    const again = await signIn(email);
    const reused = await auth.api.verifyBackupCode({
      headers: again.jar.headers(),
      body: { code: backupCodes[0]! },
      asResponse: true,
    });
    expect(reused.status).toBe(401);
  });

  it("zaufane urządzenie: następne logowanie hasłem bez kodu, sesja z mfa; zmiana hasła je unieważnia", async () => {
    const { email, userId, totpURI } = await withTotp("zaufane");
    const { jar } = await signIn(email);
    const response = await auth.api.verifyTOTP({
      headers: jar.headers(),
      body: { code: totpCode(totpURI), trustDevice: true },
      asResponse: true,
    });
    jar.store(response);
    expect(jar.has("trust_device")).toBe(true);
    jar.drop("session_token");

    const next = await signIn(email, jar);
    expect(next.body.twoFactorRedirect).toBeUndefined();
    expect(await sessionOf(jar)).toMatchObject({ mfa: true });

    await handlePasswordReset(userId);
    jar.drop("session_token");
    const afterReset = await signIn(email, jar);
    expect(afterReset.body.twoFactorRedirect).toBe(true);
  });

  it(`po ${MFA_MAX_FAILED_ATTEMPTS} błędnych kodach konto ma przerwę`, async () => {
    const { email, totpURI, userId } = await withTotp("blokada");
    const wrong = totpCode(totpURI, 10);
    for (let attempt = 0; attempt < MFA_MAX_FAILED_ATTEMPTS; attempt++) {
      // Każde wyzwanie przyjmuje kilka prób; nowe logowanie zaczyna nowe, licznik konta rośnie dalej
      const { jar } = await signIn(email);
      const response = await auth.api.verifyTOTP({ headers: jar.headers(), body: { code: wrong }, asResponse: true });
      expect(response.status).toBe(401);
    }
    const twoFactor = await db.authTwoFactor.findUniqueOrThrow({ where: { userId } });
    expect(twoFactor.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    const { jar } = await signIn(email);
    const locked = await auth.api.verifyTOTP({
      headers: jar.headers(),
      body: { code: totpCode(totpURI) },
      asResponse: true,
    });
    expect(locked.status).toBe(429);
  });
});

describe("MFA: klucze dostępu i stan konta (ADR-0117)", () => {
  async function addPasskeyRow(userId: string, name = "MacBook Anny") {
    return db.authPasskey.create({
      data: {
        id: uuidv7(),
        name,
        userId,
        publicKey: randomBytes(32).toString("base64url"),
        credentialID: randomBytes(16).toString("base64url"),
        counter: 0,
        deviceType: "multiDevice",
        backedUp: true,
      },
    });
  }

  it("konto z samym kluczem dostępu ma drugi krok po haśle, a potem może dodać aplikację z kodami", async () => {
    const account = await activeAccount("klucz");
    await addPasskeyRow(account.userId);
    await ensureTwoFactorEnabled(account.userId, (await auth.$context).secretConfig);

    const pending = await signIn(account.email);
    expect(pending.body).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: [] });
    expect(pending.jar.has("two_factor")).toBe(true);
    expect(pending.jar.has("session_token")).toBe(false);

    // Kody zapasowe tworzy dopiero osoba; zastępczy wpis nie ma żadnego kodu
    expect((await auth.api.viewBackupCodes({ body: { userId: account.userId } })).backupCodes).toEqual([]);

    // Zalogowana osoba dodaje aplikację z kodami: wpis zastępczy nie blokuje włączenia. Sesję bez klucza
    // (ceremonii WebAuthn nie da się tu odegrać) dostajemy na chwilę bez drugiego kroku.
    await db.authUser.update({ where: { id: account.userId }, data: { twoFactorEnabled: false } });
    const jar = new CookieJar();
    jar.store(await auth.api.signInEmail({ body: { email: account.email, password: PASSWORD }, asResponse: true }));
    await db.authUser.update({ where: { id: account.userId }, data: { twoFactorEnabled: true } });
    const enabled = await auth.api.enableTwoFactor({ headers: jar.headers(), body: { password: PASSWORD } });
    if (!("totpURI" in enabled)) throw new Error("brak totpURI");
    await auth.api.verifyTOTP({ headers: jar.headers(), body: { code: totpCode(enabled.totpURI) } });
    expect((await db.authTwoFactor.findUniqueOrThrow({ where: { userId: account.userId } })).verified).toBe(true);
    const next = await signIn(account.email);
    expect(next.body).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
  });

  it("usunięcie ostatniego klucza bez aplikacji z kodami wyłącza MFA i zaufane urządzenia", async () => {
    const account = await activeAccount("ostatni");
    const passkey = await addPasskeyRow(account.userId);
    await ensureTwoFactorEnabled(account.userId, (await auth.$context).secretConfig);
    await db.authVerification.create({
      data: {
        id: uuidv7(),
        identifier: `trust-device-${randomBytes(8).toString("hex")}`,
        value: account.userId,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(await disableTwoFactorIfNoMethods(account.userId)).toBe(false);
    await db.authPasskey.delete({ where: { id: passkey.id } });
    expect(await disableTwoFactorIfNoMethods(account.userId)).toBe(true);
    expect((await db.authUser.findUniqueOrThrow({ where: { id: account.userId } })).twoFactorEnabled).toBe(false);
    expect(await db.authTwoFactor.count({ where: { userId: account.userId } })).toBe(0);
    expect(
      await db.authVerification.count({
        where: { value: account.userId, identifier: { startsWith: "trust-device-" } },
      }),
    ).toBe(0);
  });

  it(`najwyżej ${MAX_PASSKEYS} kluczy dostępu na konto`, async () => {
    const account = await activeAccount("limit");
    for (let index = 0; index < MAX_PASSKEYS; index++) await addPasskeyRow(account.userId, `Klucz ${index + 1}`);
    const { jar } = await signIn(account.email);
    await expect(auth.api.generatePasskeyRegistrationOptions({ headers: jar.headers() })).rejects.toMatchObject({
      body: { code: "TOO_MANY_PASSKEYS" },
    });
  });

  it("zmiana zabezpieczeń trafia do dziennika firmy i do skrzynki osoby", async () => {
    const account = await activeAccount("dziennik");
    clearSentMails();
    await recordMfaChange(
      account.userId,
      { kind: "passkey_added", name: "MacBook Anny" },
      { ipAddress: "203.0.113.5" },
    );
    const entry = await withOrganization(db, account.organizationId, (tx) =>
      tx.auditLog.findFirstOrThrow({ where: { action: "account.mfa.passkey_added", actorAccountId: account.userId } }),
    );
    expect(entry.metadata).toEqual({ name: "MacBook Anny" });
    expect(entry.ipAddress).toBe("203.0.113.5");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const mail = sentMails().find((m) => m.to === account.email);
    expect(mail?.subject).toBe("Dodano klucz dostępu do konta Monorise");
    expect(mail?.text).toContain("„MacBook Anny”");
  });
});
