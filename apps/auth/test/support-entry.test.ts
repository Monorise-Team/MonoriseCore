import { createHash, randomBytes } from "node:crypto";
import { ADMIN_CLIENT_ID, AccessTokenClaims, SUPPORT_ENTER_SCOPE, SupportTokenClaims } from "@core/contracts";
import { createSupportTicket, deleteSupportUsers, uuidv7, withOrganization } from "@core/db";
import { decodeJwt } from "jose";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as enterSupport } from "@/app/support/enter/route";
import { auth } from "@/server/auth";
import { listBrowserAccounts } from "@/server/browser-accounts";
import { db } from "@/server/db";
import { ensureFirstPartyClients } from "@/server/oauth-clients";
import { SUPPORT_ACCESS_ENDED, SUPPORT_SIGN_IN_WINDOW_MS } from "@/server/support";

/** Wejście operatora Monorise w trybie wsparcia (ADR-0119, MonoriseCore#224), na prawdziwej bazie. */

const BASE = "http://localhost:3100";
const ADMIN = "http://admin.localhost:3800";
const HOUR = 60 * 60 * 1000;
const suffix = crypto.randomUUID().slice(0, 8);

interface TestProduct {
  id: string;
  key: string;
  clientId: string;
  origin: string;
}
const product = (name: string): TestProduct => ({
  id: uuidv7(),
  key: `${name}${suffix}`,
  clientId: `${name}-web-${suffix}`,
  origin: `http://${name}-${suffix}.localhost:3300`,
});
const time = product("time");
const hira = product("hira");
const callback = (app: TestProduct) => `${app.origin}/api/auth/callback`;

let secrets: Record<string, string>;
let adminExisted = false;
const organizationId = uuidv7();
const operatorId = uuidv7();
const ownerId = uuidv7();

/** Ciasteczka jednej przeglądarki. */
class Browser {
  private readonly cookies = new Map<string, string>();

  absorb(response: Response) {
    for (const raw of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (expired) this.cookies.delete(pair.slice(0, separator));
      else this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return response;
  }

  headers(extra: Record<string, string> = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Headers({ Origin: BASE, ...extra, ...(cookie ? { cookie } : {}) });
  }

  async call(path: string, json?: unknown) {
    return this.absorb(
      await auth.handler(
        new Request(`${BASE}/api/auth${path}`, {
          method: json === undefined ? "GET" : "POST",
          headers: this.headers(json === undefined ? {} : { "Content-Type": "application/json" }),
          ...(json === undefined ? {} : { body: JSON.stringify(json) }),
          redirect: "manual",
        }),
      ),
    );
  }

  /** Formularz z biletem wysłany z MonoriseAdmin; zwraca adres, pod który idzie przeglądarka. */
  async enter(ticket: string, origin: string | null = ADMIN) {
    const headers = this.headers({ "Content-Type": "application/x-www-form-urlencoded" });
    if (origin) headers.set("Origin", origin);
    else headers.delete("Origin");
    const response = this.absorb(
      await enterSupport(
        new NextRequest(`${BASE}/support/enter`, { method: "POST", headers, body: new URLSearchParams({ ticket }) }),
      ),
    );
    expect(response.status).toBe(303);
    return response.headers.get("location")!;
  }

  /** Logowanie aplikacji: od /oauth2/authorize do adresu, pod który wraca przeglądarka. */
  async authorize(app: TestProduct) {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: app.clientId,
      redirect_uri: callback(app),
      scope: "openid profile email offline_access",
      state: "stan-wsparcia",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: app.origin,
    });
    const response = await this.call(`/oauth2/authorize?${query}`);
    return { verifier, next: new URL(response.headers.get("location")!, BASE) };
  }
}

function tokenRequest(app: { clientId: string }, form: Record<string, string>) {
  return auth.handler(
    new Request(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
      body: new URLSearchParams({ client_id: app.clientId, client_secret: secrets[app.clientId]!, ...form }),
    }),
  );
}

async function exchange(app: TestProduct, signIn: { verifier: string; next: URL }) {
  expect(signIn.next.origin + signIn.next.pathname).toBe(callback(app));
  return tokenRequest(app, {
    grant_type: "authorization_code",
    code: signIn.next.searchParams.get("code")!,
    redirect_uri: callback(app),
    code_verifier: signIn.verifier,
    resource: app.origin,
  });
}

const refresh = (app: TestProduct, refreshToken: string) =>
  tokenRequest(app, { grant_type: "refresh_token", refresh_token: refreshToken, resource: app.origin });

const inCompany = <T>(run: Parameters<typeof withOrganization<T>>[2]) => withOrganization(db, organizationId, run);

/** Zgoda i bilet, jak po `POST …/support-access/{grantId}/entries` w Core API. */
async function grantWithTicket(options: { expiresInMs?: number; ticketAgeMs?: number } = {}) {
  const now = Date.now();
  const expiresAt = new Date(now + (options.expiresInMs ?? 48 * HOUR));
  const grantId = uuidv7();
  const entryId = uuidv7();
  const { ticket, ticketHash } = createSupportTicket();
  const createdAt = new Date(now - (options.ticketAgeMs ?? 0) - 1000);
  await inCompany(async (tx) => {
    await tx.supportAccessGrant.create({
      data: {
        id: grantId,
        organizationId,
        grantedByAccountId: ownerId,
        startsAt: new Date(expiresAt.getTime() - 48 * HOUR),
        expiresAt,
        products: { create: [{ productId: time.id }] },
      },
    });
    await tx.supportAccessEntry.create({
      data: {
        id: entryId,
        organizationId,
        grantId,
        productId: time.id,
        operatorId,
        operatorName: "Ola Operator",
        ticketHash,
        ticketExpiresAt: new Date(createdAt.getTime() + 60_000),
        createdAt,
      },
    });
  });
  return { grantId, entryId, ticket, expiresAt };
}

const endGrant = (grantId: string, status: "REVOKED" | "EXPIRED" = "EXPIRED") =>
  inCompany((tx) =>
    tx.supportAccessGrant.updateMany({
      where: { id: grantId },
      data: { status, ...(status === "REVOKED" ? { revokedAt: new Date(), revokedByAccountId: ownerId } : {}) },
    }),
  );

async function expectEnded(response: Response) {
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: "invalid_grant", error_description: SUPPORT_ACCESS_ENDED });
}

beforeAll(async () => {
  adminExisted = (await db.authOAuthClient.count({ where: { clientId: ADMIN_CLIENT_ID } })) > 0;
  secrets = await ensureFirstPartyClients({
    resources: [time, hira].map(({ origin, key }) => ({ identifier: origin, name: `${key} API` })),
    clients: [
      ...[time, hira].map((app) => ({
        clientId: app.clientId,
        name: app.key,
        uri: `${app.origin}/app`,
        redirectUris: [callback(app)],
        confidential: true,
        resources: [app.origin],
      })),
      {
        clientId: ADMIN_CLIENT_ID,
        name: "MonoriseAdmin",
        uri: `${ADMIN}/`,
        redirectUris: [],
        confidential: true,
        resources: [],
        clientCredentialsScopes: [SUPPORT_ENTER_SCOPE],
      },
    ],
  });
  for (const { id, key, clientId } of [time, hira]) {
    await db.product.create({ data: { id, key, name: key, registrationClientId: clientId } });
  }
  await inCompany(async (tx) => {
    await tx.organization.create({
      data: { id: organizationId, name: `Acme ${suffix}`, createdVia: "SELF_SIGNUP", status: "ACTIVE" },
    });
    const email = `anna@${suffix}-wsparcie.test`;
    await tx.authUser.create({ data: { id: ownerId, name: "Anna Kowalska", email, emailVerified: true } });
    const employeeId = uuidv7();
    await tx.employee.create({
      data: { id: employeeId, organizationId, firstName: "Anna", lastName: "Kowalska", workEmail: email },
    });
    await tx.account.create({
      data: { id: ownerId, organizationId, employeeId, email, normalizedEmail: email, status: "ACTIVE" },
    });
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    for (const { id } of [time, hira]) {
      await tx.entitlement.create({
        data: {
          id: uuidv7(),
          organizationId,
          productId: id,
          sourceType: "MANUAL",
          status: "ACTIVE",
          startsAt: new Date(Date.now() - 72 * HOUR),
        },
      });
    }
  });
});

afterAll(async () => {
  await inCompany(async (tx) => {
    await deleteSupportUsers(tx, { organizationId });
    await tx.authUser.deleteMany({ where: { id: ownerId } });
    await tx.organization.deleteMany({ where: { id: organizationId } });
  });
  const clientIds = [time.clientId, hira.clientId, ...(adminExisted ? [] : [ADMIN_CLIENT_ID])];
  await db.authOAuthClient.deleteMany({ where: { clientId: { in: clientIds } } });
  await db.authOAuthResource.deleteMany({ where: { identifier: { in: [time.origin, hira.origin] } } });
  await db.$disconnect();
});

describe("wejście operatora w trybie wsparcia (ADR-0119)", () => {
  it("bilet otwiera logowanie aplikacji, a ona dostaje token wsparcia bez pracownika", async () => {
    const { grantId, entryId, ticket, expiresAt } = await grantWithTicket();
    const operator = new Browser();
    // Aplikacje Monorise od razu zaczynają logowanie; testowa nie jest na ich liście, więc wraca pod swój adres
    expect(await operator.enter(ticket)).toBe(`${time.origin}/app`);

    const session = await db.authSession.findFirstOrThrow({ where: { userId: entryId } });
    expect(session).toMatchObject({ mfa: true, amr: "support" });
    expect(session.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SUPPORT_SIGN_IN_WINDOW_MS);

    const response = await exchange(time, await operator.authorize(time));
    expect(response.status).toBe(200);
    const tokens = (await response.json()) as { access_token: string; refresh_token: string; id_token: string };
    const claims = decodeJwt(tokens.access_token);
    expect(claims).toMatchObject({
      sub: entryId,
      org_id: organizationId,
      support_grant_id: grantId,
      support_exp: Math.floor(expiresAt.getTime() / 1000),
      act: { sub: operatorId },
      mfa: true,
      authz_rev: 0,
    });
    expect(claims.exp! - claims.iat!).toBe(300);
    expect(SupportTokenClaims.safeParse(claims).success).toBe(true);
    // Zwykły token wymaga pracownika, więc ani Core API, ani produkt bez trybu wsparcia go nie przyjmie
    expect(claims).not.toHaveProperty("employee_id");
    expect(AccessTokenClaims.safeParse(claims).success).toBe(false);
    expect(decodeJwt(tokens.id_token)).toMatchObject({ sub: entryId });

    // Sesja w Core trwa 5 minut, a zgoda do 7 dni: aplikacja odświeża token także po końcu sesji
    await db.authSession.deleteMany({ where: { userId: entryId } });
    const refreshed = await refresh(time, tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
    expect(decodeJwt(next.access_token)).toMatchObject({ support_grant_id: grantId, mfa: true });

    // Sama zmiana stanu zgody (zanim ktoś usunie osobę wsparcia) już zatrzymuje odświeżanie
    await endGrant(grantId, "REVOKED");
    await expectEnded(await refresh(time, next.refresh_token));
    await inCompany((tx) => deleteSupportUsers(tx, { organizationId, grantId }));
    expect(await db.authUser.count({ where: { id: entryId } })).toBe(0);
    expect((await refresh(time, next.refresh_token)).status).toBe(400);
  });

  it("bilet działa raz, przez minutę, przy działającej zgodzie i tylko z formularza MonoriseAdmin", async () => {
    const refused = `${BASE}/support/expired`;
    const used = await grantWithTicket();
    for (const origin of [null, "null", BASE, "https://zly.example"]) {
      expect(await new Browser().enter(used.ticket, origin)).toBe(refused);
    }
    const both = await Promise.all([new Browser().enter(used.ticket), new Browser().enter(used.ticket)]);
    expect(both.filter((location) => location === refused)).toHaveLength(1);
    expect(await new Browser().enter(used.ticket)).toBe(refused);

    const late = await grantWithTicket({ ticketAgeMs: 60_000 });
    const ended = await grantWithTicket();
    await endGrant(ended.grantId);
    for (const ticket of [late.ticket, ended.ticket, createSupportTicket().ticket, "", "x".repeat(5000)]) {
      expect(await new Browser().enter(ticket)).toBe(refused);
    }
    expect(await db.authUser.count({ where: { id: { in: [late.entryId, ended.entryId] } } })).toBe(0);
    // Przez HTTP serwera logowania biletu nie da się użyć z pominięciem sprawdzenia adresu
    expect((await new Browser().call("/support/enter", { ticket: used.ticket })).status).toBe(404);
  });

  it("sesja wsparcia nie wpuszcza do innej aplikacji ani na strony konta i nie da się jej przedłużyć", async () => {
    const { entryId, ticket } = await grantWithTicket({ expiresInMs: 2 * 60_000 });
    const operator = new Browser();
    await operator.enter(ticket);
    const { expiresAt } = await db.authSession.findFirstOrThrow({ where: { userId: entryId } });
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * 60_000);

    await expectEnded(await exchange(hira, await operator.authorize(hira)));
    expect(await listBrowserAccounts(operator.headers())).toEqual([]);
    expect((await operator.call("/token")).status).toBeGreaterThanOrEqual(400);
    // Strony konta odczytują sesję i same kierują do logowania, bo osoba wsparcia nie ma konta w firmie
    expect((await auth.api.getSession({ headers: operator.headers() }))?.user.id).toBe(entryId);
    for (const path of ["/update-user", "/passkey/generate-register-options"]) {
      const body = path === "/update-user" ? { name: "Anna Kowalska" } : undefined;
      expect((await operator.call(path, body)).status).toBe(403);
    }

    // Nawet z przedłużoną sesją kod logowania działa tylko 5 minut od wejścia: potem potrzebny jest nowy bilet
    await db.authSession.updateMany({
      where: { userId: entryId },
      data: { expiresAt: new Date(Date.now() + HOUR) },
    });
    const later = await operator.authorize(time);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + SUPPORT_SIGN_IN_WINDOW_MS + 1000 });
    try {
      await expectEnded(await exchange(time, later));
    } finally {
      vi.useRealTimers();
    }
  });

  it("klient MonoriseAdmin dostaje tylko token serwera, bez logowania osób", async () => {
    expect(await db.authOAuthClient.findUniqueOrThrow({ where: { clientId: ADMIN_CLIENT_ID } })).toMatchObject({
      grantTypes: ["client_credentials"],
      responseTypes: [],
      redirectUris: [],
      scopes: [],
      clientCredentialsScopes: [SUPPORT_ENTER_SCOPE],
    });
    const query = new URLSearchParams({
      response_type: "code",
      client_id: ADMIN_CLIENT_ID,
      redirect_uri: `${ADMIN}/`,
      scope: "openid",
      state: "x",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
    });
    const response = await new Browser().call(`/oauth2/authorize?${query}`);
    expect(response.headers.get("location") ?? "").not.toContain("code=");
    expect(response.headers.get("location") ?? "").not.toContain("/sign-in");
  });
});
