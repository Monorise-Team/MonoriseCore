import { createHash, createHmac, randomBytes } from "node:crypto";
import { accountMfaRequirement, uuidv7, withOrganization } from "@core/db";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { sentMails } from "@/server/mail";
import { blocksLastMethodRemoval, MFA_TOKEN_REFERENCE } from "@/server/mfa";
import { ensureFirstPartyClients } from "@/server/oauth-clients";
import { signUpOrganization } from "@/server/signup";
import { withoutMfaRequirement } from "./helpers";

/**
 * Wymuszanie MFA (ADR-0117, część B), na prawdziwej bazie: kto musi mieć drugi składnik, ekran
 * „Zabezpiecz konto” po logowaniu z produktu, pole `mfa` w tokenach produktów i odmowa `mfa_required`.
 */

const BASE = "http://localhost:3100";
const PASSWORD = "bardzo-dlugie-haslo-1";
const RESOURCE = `http://timo-${crypto.randomUUID().slice(0, 8)}.localhost:3400`;
const REDIRECT = "http://timotime.localhost:3400/api/auth/callback";
const CLIENT_ID = `timotime-web-test-${crypto.randomUUID().slice(0, 8)}`;

let clientSecret: string;
const created: { organizationId: string; email: string }[] = [];
const PRODUCT_KEY = `mfatest${crypto.randomUUID().slice(0, 8)}`;
let productId: string;

const base64url = (buffer: Buffer) => buffer.toString("base64url");

/** Ciasteczka jednej przeglądarki: zapamiętuje Set-Cookie z odpowiedzi i wysyła je dalej. */
class Browser {
  private readonly cookies = new Map<string, string>();

  absorb(response: Response) {
    for (const raw of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1);
      const expired = value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  headers(extra: Record<string, string> = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Headers({ Origin: BASE, ...extra, ...(cookie ? { cookie } : {}) });
  }

  async call(path: string, init: { method?: string; json?: unknown } = {}) {
    const headers = this.headers(init.json === undefined ? {} : { "Content-Type": "application/json" });
    const response = await auth.handler(
      new Request(`${BASE}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
        redirect: "manual",
      }),
    );
    this.absorb(response);
    return response;
  }
}

/** Kod TOTP (RFC 6238, SHA-1, 6 cyfr, 30 s) z adresu otpauth:// — jak w aplikacji z kodami. */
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
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

async function activeAccount(name: string) {
  const email = `anna@${crypto.randomUUID().slice(0, 8)}-${name}.test`;
  const { organizationId } = await signUpOrganization({
    organizationName: name,
    firstName: "Anna",
    lastName: "Kowalska",
    email,
    password: PASSWORD,
  });
  created.push({ organizationId, email });
  const mail = [...sentMails()].reverse().find((m) => m.to === email)!;
  const token = new URL(/https?:\/\/\S+/.exec(mail.text)![0]).searchParams.get("token")!;
  await auth.api.verifyEmail({ query: { token } });
  const user = await db.authUser.findUniqueOrThrow({ where: { email } });
  return { email, organizationId, accountId: user.id };
}

/** Logowanie z produktu: od /oauth2/authorize do adresu, który dostaje przeglądarka po haśle. */
async function signInFromProduct(browser: Browser, email: string) {
  const verifier = base64url(randomBytes(32));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    state: "stan-mfa",
    code_challenge: base64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const first = await browser.call(`/api/auth/oauth2/authorize?${authorize}`);
  const login = new URL(first.headers.get("location")!, BASE);
  expect(login.pathname).toBe("/sign-in");
  const signIn = await browser.call("/api/auth/sign-in/email", {
    method: "POST",
    json: { email, password: PASSWORD, oauth_query: login.search.slice(1) },
  });
  const body = (await signIn.json()) as { url?: string };
  return { verifier, next: new URL(signIn.headers.get("location") ?? body.url!, BASE) };
}

async function tokenRequest(form: Record<string, string>) {
  return auth.handler(
    new Request(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: clientSecret, ...form }).toString(),
    }),
  );
}

async function exchange(code: string, verifier: string) {
  const response = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { access_token: string; refresh_token: string };
}

function refresh(refreshToken: string) {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, resource: RESOURCE });
}

/** Rola firmy z jednym uprawnieniem produktu i przypisanie jej osobie (domyślnie aktywne, w zakresie zasobu). */
async function assignRole(
  organizationId: string,
  accountId: string,
  permissionId: string,
  options: { validFrom?: Date; validUntil?: Date; archived?: boolean } = {},
) {
  return withOrganization(db, organizationId, async (tx) => {
    const role = await tx.role.create({
      data: {
        id: uuidv7(),
        organizationId,
        productId,
        name: `Kierownik ${crypto.randomUUID().slice(0, 8)}`,
        permissions: { create: [{ permissionId }] },
      },
    });
    const assignment = await tx.roleAssignment.create({
      data: {
        id: uuidv7(),
        organizationId,
        accountId,
        roleId: role.id,
        scopeType: "RESOURCE",
        scopeId: "project:magazyn",
        validFrom: options.validFrom ?? null,
        validUntil: options.validUntil ?? null,
        grantedByAccountId: accountId,
      },
    });
    // Rolę archiwizuje się po nadaniu: przypisanie zostaje, ale przestaje działać
    if (options.archived) await tx.role.update({ where: { id: role.id }, data: { archivedAt: new Date() } });
    return assignment;
  });
}

async function createPermission(name: string, requiresMfa: boolean) {
  const permission = await db.permission.create({
    data: {
      id: uuidv7(),
      key: `${PRODUCT_KEY}.${name}`,
      productId,
      description: `Test MFA: ${name}`,
      requiresMfa,
    },
  });
  return permission;
}

beforeAll(async () => {
  const secrets = await ensureFirstPartyClients({
    resources: [{ identifier: RESOURCE, name: "TimoTime API (test MFA)" }],
    clients: [
      {
        clientId: CLIENT_ID,
        name: "TimoTime (test MFA)",
        redirectUris: [REDIRECT],
        confidential: true,
        resources: [RESOURCE],
      },
    ],
  });
  clientSecret = secrets[CLIENT_ID]!;
  productId = uuidv7();
  await db.product.create({ data: { id: productId, key: PRODUCT_KEY, name: "Produkt testowy MFA" } });
});

afterAll(async () => {
  for (const { organizationId, email } of created) {
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { email } });
  }
  await db.authOAuthClient.deleteMany({ where: { clientId: CLIENT_ID } });
  await db.authOAuthResource.deleteMany({ where: { identifier: RESOURCE } });
  await db.$disconnect();
});

describe("kto musi mieć MFA (ADR-0117)", () => {
  it("Owner, wymóg firmy i aktywna rola z uprawnieniem wymagającym MFA; odczyt, wygasła, przyszła i zarchiwizowana rola nie", async () => {
    const { organizationId, accountId } = await activeAccount("regula");
    expect(await accountMfaRequirement(db, accountId)).toBe("OWNER");

    // Jan nie jest Ownerem i nie ma ról: nie musi mieć MFA
    await withoutMfaRequirement(organizationId);
    expect(await accountMfaRequirement(db, accountId)).toBeNull();

    const read = await createPermission("reports.read", false);
    const write = await createPermission("records.update", true);
    await assignRole(organizationId, accountId, read.id);
    await assignRole(organizationId, accountId, write.id, { validUntil: new Date(Date.now() - 60_000) });
    await assignRole(organizationId, accountId, write.id, { validFrom: new Date(Date.now() + 3_600_000) });
    await assignRole(organizationId, accountId, write.id, { archived: true });
    expect(await accountMfaRequirement(db, accountId)).toBeNull();

    // Rola z uprawnieniem zmieniającym dane, nawet w zakresie jednego projektu: MFA wymagane
    await assignRole(organizationId, accountId, write.id);
    expect(await accountMfaRequirement(db, accountId)).toBe("PERMISSION");
    expect(await blocksLastMethodRemoval(accountId, 0)).toBe(true);
    expect(await blocksLastMethodRemoval(accountId, 1)).toBe(false);

    // Wycofane uprawnienie przestaje wymagać MFA
    await db.permission.update({ where: { id: write.id }, data: { deprecatedAt: new Date() } });
    expect(await accountMfaRequirement(db, accountId)).toBeNull();
    expect(await blocksLastMethodRemoval(accountId, 0)).toBe(false);

    // Firma wymaga MFA od wszystkich
    await withOrganization(db, organizationId, (tx) =>
      tx.organization.update({ where: { id: organizationId }, data: { mfaRequiredForAll: true } }),
    );
    expect(await accountMfaRequirement(db, accountId)).toBe("ORGANIZATION");
  });

  it("uprawnienia core.* wymagają MFA, a sam odczyt dziennika i faktur nie", async () => {
    // Migracja oznacza istniejące uprawnienia Core, a Core API robi to przy każdym starcie
    const core = await db.permission.findMany({ where: { productId: null, key: { startsWith: "core." } } });
    for (const permission of core) {
      expect(permission.requiresMfa, permission.key).toBe(
        !["core.audit.read", "core.billing.read"].includes(permission.key),
      );
    }
  });
});

describe("wymuszanie MFA przy logowaniu produktu i odświeżaniu tokenu (ADR-0117)", () => {
  it("Owner bez MFA trafia na „Zabezpiecz konto”, nie przejdzie dalej bez drugiego składnika, a po nim wraca do produktu z mfa w tokenie", async () => {
    const { email } = await activeAccount("owner");
    const browser = new Browser();
    const { verifier, next } = await signInFromProduct(browser, email);
    expect(next.pathname).toBe("/secure-account");
    const oauthQuery = next.search.slice(1);

    // „Kontynuuj” bez MFA wraca na ten sam ekran
    const skipped = await browser.call("/api/auth/oauth2/continue", {
      method: "POST",
      json: { postLogin: true, oauth_query: oauthQuery },
    });
    expect(new URL(((await skipped.json()) as { url: string }).url, BASE).pathname).toBe("/secure-account");

    // Aplikacja z kodami: pierwszy kod potwierdza ją i daje sesję z mfa
    const enabled = await auth.api.enableTwoFactor({ headers: browser.headers(), body: { password: PASSWORD } });
    if (!("totpURI" in enabled)) throw new Error("brak totpURI");
    const verified = await auth.api.verifyTOTP({
      headers: browser.headers(),
      body: { code: totpCode(enabled.totpURI) },
      asResponse: true,
    });
    expect(verified.status).toBe(200);
    browser.absorb(verified);

    const continued = await browser.call("/api/auth/oauth2/continue", {
      method: "POST",
      json: { postLogin: true, oauth_query: oauthQuery },
    });
    const back = new URL(((await continued.json()) as { url: string }).url);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    const tokens = await exchange(back.searchParams.get("code")!, verifier);
    const claims = decodeJwt(tokens.access_token);
    expect(claims.mfa).toBe(true);
    expect(claims.amr).toBeUndefined();

    // Sesja Core wygasła, a token odświeżania (offline_access) nadal pamięta MFA logowania
    const user = await db.authUser.findUniqueOrThrow({ where: { email } });
    const family = await db.authOAuthRefreshToken.findMany({ where: { userId: user.id, clientId: CLIENT_ID } });
    expect(family.every((token) => token.referenceId === MFA_TOKEN_REFERENCE)).toBe(true);
    await db.authSession.deleteMany({ where: { userId: user.id } });
    const refreshed = await refresh(tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    expect(decodeJwt(((await refreshed.json()) as { access_token: string }).access_token).mfa).toBe(true);
  });

  it("osoba bez wymogu dostaje token z mfa false, a gdy firma zacznie wymagać MFA, odświeżenie kończy się mfa_required", async () => {
    const { email, organizationId } = await activeAccount("pracownik");
    await withoutMfaRequirement(organizationId);
    const browser = new Browser();
    const { verifier, next } = await signInFromProduct(browser, email);
    expect(`${next.origin}${next.pathname}`).toBe(REDIRECT);
    const tokens = await exchange(next.searchParams.get("code")!, verifier);
    expect(decodeJwt(tokens.access_token).mfa).toBe(false);

    await withOrganization(db, organizationId, (tx) =>
      tx.organization.update({ where: { id: organizationId }, data: { mfaRequiredForAll: true } }),
    );
    const refused = await refresh(tokens.refresh_token);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant", error_description: "mfa_required" });

    // Ponowne logowanie z produktu prowadzi na „Zabezpiecz konto”
    const again = await signInFromProduct(new Browser(), email);
    expect(again.next.pathname).toBe("/secure-account");
  });

  it("zaufane urządzenie: logowanie hasłem wraca do produktu od razu, z mfa w tokenie", async () => {
    const { email } = await activeAccount("zaufane");
    const browser = new Browser();
    // Pierwsze logowanie: hasło, kod z aplikacji i „Nie pytaj na tym urządzeniu”
    const setup = await browser.call("/api/auth/sign-in/email", {
      method: "POST",
      json: { email, password: PASSWORD },
    });
    expect(setup.status).toBe(200);
    const enabled = await auth.api.enableTwoFactor({ headers: browser.headers(), body: { password: PASSWORD } });
    if (!("totpURI" in enabled)) throw new Error("brak totpURI");
    browser.absorb(
      await auth.api.verifyTOTP({
        headers: browser.headers(),
        body: { code: totpCode(enabled.totpURI) },
        asResponse: true,
      }),
    );
    await browser.call("/api/auth/sign-out", { method: "POST", json: {} });
    const second = await browser.call("/api/auth/sign-in/email", {
      method: "POST",
      json: { email, password: PASSWORD },
    });
    expect(await second.json()).toMatchObject({ twoFactorRedirect: true });
    // Kod z następnego okna 30 s (aplikacja z kodami dopuszcza sąsiednie okno), żeby nie powtarzać kodu
    const trusted = await browser.call("/api/auth/two-factor/verify-totp", {
      method: "POST",
      json: { code: totpCode(enabled.totpURI, 1), trustDevice: true },
    });
    expect(trusted.status).toBe(200);
    await browser.call("/api/auth/sign-out", { method: "POST", json: {} });

    const { verifier, next } = await signInFromProduct(browser, email);
    expect(`${next.origin}${next.pathname}`).toBe(REDIRECT);
    const tokens = await exchange(next.searchParams.get("code")!, verifier);
    expect(decodeJwt(tokens.access_token).mfa).toBe(true);
  });

  it("trasy wtyczek, które zmieniają MFA z pominięciem zasad, są wyłączone", async () => {
    const { email } = await activeAccount("trasy");
    const browser = new Browser();
    await browser.call("/api/auth/sign-in/email", { method: "POST", json: { email, password: PASSWORD } });
    for (const path of ["/two-factor/disable", "/passkey/delete-passkey", "/passkey/update-passkey"]) {
      const response = await browser.call(`/api/auth${path}`, {
        method: "POST",
        json: { password: PASSWORD, id: uuidv7(), name: "x" },
      });
      expect(response.status, path).toBe(404);
    }
  });
});
