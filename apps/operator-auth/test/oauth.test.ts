import { createHash, randomBytes } from "node:crypto";
import { OPERATOR_CLIENT_ID, registerOperatorClient, setOperatorStatus } from "@core/operator-db";
import { createLocalJWKSet, decodeProtectedHeader, type JSONWebKeySet, jwtVerify } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { Browser, ORIGIN } from "./browser";
import { cleanUp, ownerDb, signedInOperator } from "./helpers";

const AUDIENCE = "http://localhost:3200/core/admin/v1";
const CALLBACK = "http://admin.localhost:3800/api/auth/callback";
let clientSecret = "";

beforeAll(async () => {
  clientSecret = (await registerOperatorClient(ownerDb, {
    adminUrl: "http://admin.localhost:3800",
    audience: AUDIENCE,
    rotateSecret: true,
  }))!;
});

afterAll(async () => {
  await cleanUp();
  await db.$disconnect();
});

function authorizeQuery(overrides: Record<string, string | null> = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: OPERATOR_CLIENT_ID,
    redirect_uri: CALLBACK,
    response_type: "code",
    scope: "openid profile email offline_access",
    state: "stan",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: AUDIENCE,
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) query.delete(name);
    else query.set(name, value);
  }
  return { verifier, query: query.toString() };
}

const token = (form: Record<string, string>) =>
  new Browser().request("/oauth2/token", {
    form: { client_id: OPERATOR_CLIENT_ID, client_secret: clientSecret, ...form },
  });

const refresh = (refreshToken: string) =>
  token({ grant_type: "refresh_token", refresh_token: refreshToken, resource: AUDIENCE });

/** MonoriseAdmin loguje operatora, który ma już sesję w przeglądarce. */
async function adminTokens(browser: Browser) {
  const { verifier, query } = authorizeQuery();
  const { location } = await browser.request(`/oauth2/authorize?${query}`);
  const code = new URL(location!).searchParams.get("code")!;
  const result = await token({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: CALLBACK,
    resource: AUDIENCE,
  });
  return { result, access: result.json.access_token as string, refresh: result.json.refresh_token as string };
}

async function verifyOperatorToken(accessToken: string) {
  const { json } = await new Browser().request("/jwks");
  return jwtVerify(accessToken, createLocalJWKSet(json as unknown as JSONWebKeySet), {
    issuer: ORIGIN,
    audience: AUDIENCE,
  });
}

describe("logowanie MonoriseAdmin", () => {
  it("bez sesji prowadzi na stronę logowania, a po użyciu klucza wraca z kodem", async () => {
    const { key } = await signedInOperator();
    const browser = new Browser();
    const { query } = authorizeQuery();
    const { location } = await browser.request(`/oauth2/authorize?${query}`);
    const signInUrl = new URL(location!, ORIGIN);
    expect(signInUrl.pathname).toBe("/sign-in");
    const signedIn = await browser.signIn(key, { oauthQuery: signInUrl.search.slice(1) });
    expect(signedIn.status).toBe(200);
    const back = new URL(signedIn.json.url as string);
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get("code")).toBeTruthy();
    expect(back.searchParams.get("state")).toBe("stan");
  });

  it("daje 5-minutowy token z operatorem, własnym wystawcą i odbiorcą", async () => {
    const { browser, operatorId } = await signedInOperator("Anna Kowalska");
    const { access } = await adminTokens(browser);
    const { payload } = await verifyOperatorToken(access);
    expect(payload).toMatchObject({ sub: operatorId, operator_name: "Anna Kowalska", azp: OPERATOR_CLIENT_ID });
    expect(payload.exp! - payload.iat!).toBe(300);
    expect(decodeProtectedHeader(access).alg).toBe("EdDSA");
    // Nic, co Core API wzięłoby za osobę z firmy
    for (const claim of ["org_id", "employee_id", "support_grant_id", "mfa"]) expect(payload).not.toHaveProperty(claim);
  });

  it("przyjmuje sekret panelu od infrastruktury zamiast losować własny", async () => {
    const input = { adminUrl: "http://admin.localhost:3800", audience: AUDIENCE };
    const suppliedSecret = randomBytes(32).toString("base64url");
    const attempt = (secret: string) =>
      token({ client_secret: secret, grant_type: "refresh_token", refresh_token: "nieznany", resource: AUDIENCE });
    try {
      expect(await registerOperatorClient(ownerDb, { ...input, suppliedSecret })).toBeNull();
      // Dobry sekret dochodzi do sprawdzenia tokenu, a poprzedni przestaje działać
      expect((await attempt(suppliedSecret)).json.error).toBe("invalid_grant");
      expect((await attempt(clientSecret)).json.error).toBe("invalid_client");
      await expect(registerOperatorClient(ownerDb, { ...input, suppliedSecret, rotateSecret: true })).rejects.toThrow(
        "--rotate-secret",
      );
      const weak = registerOperatorClient(ownerDb, { ...input, suppliedSecret: "za krotki" });
      await expect(weak).rejects.toThrow("OPERATOR_ADMIN_CLIENT_SECRET");
      await expect(weak).rejects.not.toThrow("za krotki");
    } finally {
      await registerOperatorClient(ownerDb, { ...input, suppliedSecret: clientSecret });
    }
  });

  it("odświeża token tylko w trwającej sesji", async () => {
    const { browser, operatorId } = await signedInOperator();
    const first = await adminTokens(browser);
    const next = await refresh(first.refresh);
    expect(next.status).toBe(200);
    await verifyOperatorToken(next.json.access_token as string);
    // Mija 12 godzin
    await ownerDb.operatorSession.updateMany({
      where: { userId: operatorId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await refresh(next.json.refresh_token as string)).toMatchObject({
      status: 400,
      json: { error: "invalid_grant" },
    });
  });

  it("wylogowanie i wyłączenie konta kończą odświeżanie", async () => {
    const anna = await signedInOperator();
    const annaTokens = await adminTokens(anna.browser);
    expect((await anna.browser.request("/sign-out", { body: {} })).status).toBe(200);
    expect((await refresh(annaTokens.refresh)).json.error).toBe("invalid_grant");

    const jan = await signedInOperator("Jan Nowak");
    const janTokens = await adminTokens(jan.browser);
    await setOperatorStatus(ownerDb, jan.email, "DISABLED");
    expect((await refresh(janTokens.refresh)).status).toBe(400);
  });

  it("konto wyłączone z trwającą jeszcze sesją nie odświeży tokenu", async () => {
    const { browser, operatorId } = await signedInOperator();
    const tokens = await adminTokens(browser);
    // Sama zmiana stanu, bez kończenia sesji: tak wygląda logowanie, które zbiegło się z wyłączeniem konta
    await ownerDb.operator.update({ where: { id: operatorId }, data: { status: "DISABLED" } });
    expect(await refresh(tokens.refresh)).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
  });

  it("kod wydany przed wyłączeniem konta nie da już tokenu", async () => {
    const { browser, email } = await signedInOperator();
    const { verifier, query } = authorizeQuery();
    const { location } = await browser.request(`/oauth2/authorize?${query}`);
    await setOperatorStatus(ownerDb, email, "DISABLED");
    const result = await token({
      grant_type: "authorization_code",
      code: new URL(location!).searchParams.get("code")!,
      code_verifier: verifier,
      redirect_uri: CALLBACK,
      resource: AUDIENCE,
    });
    expect(result.status).toBe(400);
    expect(result.json).not.toHaveProperty("access_token");
  });

  it("odrzuca inny adres powrotu, brak PKCE, obcego odbiorcę, zły sekret i tokeny bez osoby", async () => {
    const { browser } = await signedInOperator();
    const refused: Record<string, string | null>[] = [
      { redirect_uri: "http://evil.localhost:3800/api/auth/callback" },
      { client_id: "avenmail-web" },
      { code_challenge: null, code_challenge_method: null },
    ];
    for (const overrides of refused) {
      const { location, text } = await browser.request(`/oauth2/authorize?${authorizeQuery(overrides).query}`);
      expect(`${location ?? ""}${text}`).not.toMatch(/[?&]code=/);
    }
    const { refresh: refreshToken } = await adminTokens(browser);
    const base = { grant_type: "refresh_token", refresh_token: refreshToken };
    expect((await token({ ...base, resource: "http://localhost:3200" })).status).toBe(400);
    expect((await token({ ...base, resource: AUDIENCE, client_secret: "zly" })).status).toBeGreaterThanOrEqual(400);
    expect((await token({ grant_type: "client_credentials", resource: AUDIENCE })).status).toBe(400);
  });
});

describe("rejestracja MonoriseAdmin", () => {
  it("powtórzona nie zmienia sekretu, a po zmianie adresu API zostaje jeden odbiorca", async () => {
    const input = { adminUrl: "http://admin.localhost:3800/", audience: AUDIENCE };
    expect(await registerOperatorClient(ownerDb, input)).toBeNull();
    const other = "http://localhost:3299/core/admin/v1";
    await registerOperatorClient(ownerDb, { ...input, audience: other });
    const links = () => ownerDb.oAuthClientResource.findMany({ where: { clientId: OPERATOR_CLIENT_ID } });
    expect((await links()).map((link) => link.resourceId)).toEqual([other]);
    await registerOperatorClient(ownerDb, input);
    expect((await links()).map((link) => link.resourceId)).toEqual([AUDIENCE]);
    await ownerDb.oAuthResource.deleteMany({ where: { identifier: other } });
  });
});
