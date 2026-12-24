import { randomBytes } from "node:crypto";
import { INVITATION_TTL_MS } from "@core/contracts";
import { createDb, hashToken, uuidv7, withOrganization } from "@core/db";
import { monoriseAppEnvironment } from "@monorise-team/config/apps";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as acceptInvitationRoute } from "@/app/api/invitations/accept/route";
import { appLinks } from "@/server/app-links";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { ensureFirstPartyClients, PORTAL_CLIENT_ID } from "@/server/oauth-clients";
import { findSignInReturn, LAST_APP_COOKIE } from "@/server/return-to-product";

/**
 * „Twoje aplikacje” i powrót do aplikacji po aktywacji zaproszenia (ADR-0118), na prawdziwej bazie. Anna
 * z Acme zaprasza Jana i włącza mu TimoTime; firma ma też KivoTasks, ale Jan nie ma do niego dostępu.
 */

const BASE = "http://localhost:3100";
const PASSWORD = "bardzo-bezpieczne-haslo-44";
const SUFFIX = crypto.randomUUID().slice(0, 8);
const RESOURCE = `http://time-apps-${SUFFIX}.localhost:3300`;
const TIME_CLIENT = `timotime-web-apps-${SUFFIX}`;
const KIVO_CLIENT = `kivotasks-web-apps-${SUFFIX}`;
const REDIRECT = "http://timo-time.localhost:3300/api/auth/callback";

const ownerDb = createDb(
  process.env.CORE_TEST_DATABASE_URL ?? "postgresql://core_owner:core_owner@localhost:5433/monorise_core_test",
);

const organizationId = uuidv7();
const domain = `${organizationId.slice(-8)}-apps.test`;
const createdUserIds: string[] = [];
let ownerAccountId: string;
let timeProductId: string;
let productIds: string[];

async function createAccount(firstName: string, status: "ACTIVE" | "INVITED") {
  const accountId = uuidv7();
  const employeeId = uuidv7();
  const email = `${firstName.toLowerCase()}-${accountId.slice(-6)}@${domain}`;
  await db.authUser.create({
    data: { id: accountId, name: `${firstName} Testowa`, email, emailVerified: status === "ACTIVE" },
  });
  createdUserIds.push(accountId);
  await withOrganization(db, organizationId, async (tx) => {
    await tx.employee.create({
      data: { id: employeeId, organizationId, firstName, lastName: "Testowa", workEmail: email },
    });
    await tx.account.create({
      data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status },
    });
  });
  return { accountId, email };
}

/** Zaproszona osoba z włączonym TimoTime i linkiem aktywacyjnym. */
async function invitePerson(firstName: string) {
  const { accountId, email } = await createAccount(firstName, "INVITED");
  const token = randomBytes(32).toString("base64url");
  await withOrganization(db, organizationId, async (tx) => {
    await tx.invitation.create({
      data: {
        id: uuidv7(),
        organizationId,
        accountId,
        email,
        normalizedEmail: email,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        invitedByAccountId: ownerAccountId,
      },
    });
    await tx.appAccess.create({
      data: { id: uuidv7(), organizationId, accountId, productId: timeProductId, grantedByAccountId: ownerAccountId },
    });
  });
  return { accountId, token };
}

/** Aktywacja w przeglądarce, która wcześniej próbowała zalogować się z danej aplikacji. */
async function activate(token: string, lastApp?: string) {
  const response = await acceptInvitationRoute(
    new NextRequest(`${BASE}/api/invitations/accept`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(lastApp ? { cookie: `${LAST_APP_COOKIE}=${lastApp}` } : {}) },
      body: JSON.stringify({ token, password: PASSWORD }),
    }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: { activated: boolean; returnClientId: string | null } }).data;
}

beforeAll(async () => {
  const client = (clientId: string, name: string, uri: string) => ({
    clientId,
    name,
    uri,
    redirectUris: [REDIRECT],
    confidential: true,
    resources: [RESOURCE],
  });
  const products = [
    { key: `timo${SUFFIX}`, name: "TimoTime", registrationClientId: TIME_CLIENT },
    { key: `kivo${SUFFIX}`, name: "KivoTasks", registrationClientId: KIVO_CLIENT },
  ];
  await ensureFirstPartyClients({
    resources: [{ identifier: RESOURCE, name: "TimoTime API (test K-23)" }],
    clients: [
      client(TIME_CLIENT, "TimoTime", "http://timo-time.localhost:3300/app"),
      client(KIVO_CLIENT, "KivoTasks", "http://kivotasks.localhost:3500/"),
      client(PORTAL_CLIENT_ID, "MonorisePortal", "http://portal.localhost:3400/"),
    ],
    products,
  });
  const rows = await db.product.findMany({ where: { key: { in: products.map((product) => product.key) } } });
  productIds = rows.map((row) => row.id);
  timeProductId = rows.find((row) => row.registrationClientId === TIME_CLIENT)!.id;

  await withOrganization(db, organizationId, (tx) =>
    tx.organization.create({
      data: { id: organizationId, name: "Acme Aplikacje", createdVia: "SELF_SIGNUP", status: "ACTIVE" },
    }),
  );
  ownerAccountId = (await createAccount("Anna", "ACTIVE")).accountId;
  await withOrganization(db, organizationId, async (tx) => {
    await tx.organization.update({ where: { id: organizationId }, data: { ownerAccountId } });
    // Dostęp firmy do produktu zapisuje tylko operator (flaga transakcji)
    await tx.$executeRaw`SELECT set_config('app.entitlement_write', 'on', true)`;
    for (const productId of productIds) {
      await tx.entitlement.create({
        data: {
          id: uuidv7(),
          organizationId,
          productId,
          sourceType: "MANUAL",
          startsAt: new Date(Date.now() - 60_000),
        },
      });
    }
  });
});

afterAll(async () => {
  await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
  await db.authUser.deleteMany({ where: { id: { in: createdUserIds } } });
  await ownerDb.product.deleteMany({ where: { id: { in: productIds } } });
  await db.authOAuthClient.deleteMany({ where: { clientId: { in: [TIME_CLIENT, KIVO_CLIENT, PORTAL_CLIENT_ID] } } });
  await db.authOAuthResource.deleteMany({ where: { identifier: RESOURCE } });
  await db.$disconnect();
  await ownerDb.$disconnect();
});

describe("powrót do aplikacji po aktywacji zaproszenia (ADR-0118)", () => {
  it("wejście z aplikacji na logowanie zapamiętuje ją w ciasteczku HttpOnly na godzinę", async () => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: TIME_CLIENT,
      redirect_uri: REDIRECT,
      scope: "openid",
      state: "stan-k23",
      code_challenge: randomBytes(32).toString("base64url"),
      code_challenge_method: "S256",
    });
    const response = await auth.handler(new Request(`${BASE}/api/auth/oauth2/authorize?${query}`));
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!, BASE).pathname).toBe("/sign-in");
    const cookie = response.headers.getSetCookie().find((header) => header.startsWith(`${LAST_APP_COOKIE}=`));
    expect(cookie).toContain(`${LAST_APP_COOKIE}=${TIME_CLIENT};`);
    expect(cookie).toContain("Max-Age=3600");
    expect(cookie).toContain("HttpOnly");
  });

  it("wraca tylko do aplikacji, do której osoba ma dostęp", async () => {
    // Jan przyszedł z TimoTime, które Anna mu włączyła
    expect(await activate((await invitePerson("Jan")).token, TIME_CLIENT)).toEqual({
      activated: true,
      returnClientId: TIME_CLIENT,
    });
    // KivoTasks ma firma, ale nie Ewa; Portal wymaga uprawnienia core.*; adres zamiast identyfikatora odpada
    for (const lastApp of [KIVO_CLIENT, PORTAL_CLIENT_ID, "nieznany-klient", encodeURIComponent("https://zly.test/")]) {
      expect((await activate((await invitePerson("Ewa")).token, lastApp)).returnClientId).toBeNull();
    }
    expect((await activate((await invitePerson("Piotr")).token)).returnClientId).toBeNull();
  });

  it("do Portalu wraca osoba z uprawnieniem core.* w dowolnym zakresie", async () => {
    const marta = await invitePerson("Marta");
    const permission = await db.permission.findFirst({ where: { key: "core.structure.manage" } });
    const permissionId =
      permission?.id ??
      (await db.permission.create({ data: { id: uuidv7(), key: "core.structure.manage", description: "Struktura" } }))
        .id;
    await withOrganization(db, organizationId, async (tx) => {
      const unitId = uuidv7();
      await tx.organizationUnit.create({ data: { id: unitId, organizationId, name: "Magazyn", type: "DEPARTMENT" } });
      const role = await tx.role.create({
        data: { id: uuidv7(), organizationId, name: "Kierownik działu", permissions: { create: [{ permissionId }] } },
      });
      await tx.roleAssignment.create({
        data: {
          id: uuidv7(),
          organizationId,
          accountId: marta.accountId,
          roleId: role.id,
          scopeType: "UNIT",
          scopeId: unitId,
          grantedByAccountId: ownerAccountId,
        },
      });
    });
    expect((await activate(marta.token, PORTAL_CLIENT_ID)).returnClientId).toBe(PORTAL_CLIENT_ID);
  });
});

describe("adres powrotu na ekranie logowania", () => {
  it("logowanie aplikacji pod adresem z rejestru; bez klienta albo z adresem URL nie ma powrotu", async () => {
    expect(await findSignInReturn(PORTAL_CLIENT_ID)).toEqual({
      name: "Panel firmy",
      url: "http://portal.localhost:3400/api/auth/sign-in?returnTo=%2F",
    });
    // Produkt spoza @monorise-team/config: sam adres z rejestru
    expect(await findSignInReturn(TIME_CLIENT)).toEqual({
      name: "TimoTime",
      url: "http://timo-time.localhost:3300/app",
    });
    for (const clientId of [undefined, "nieznany-klient", "https://zly.test/"]) {
      expect(await findSignInReturn(clientId)).toBeNull();
    }
  });
});

describe("linki „Twoje aplikacje”", () => {
  it("stała kolejność, Panel firmy na końcu, login_hint w adresie, nieznane produkty pominięte", () => {
    const links = appLinks(
      { products: ["timotime", "toolbox", "kivotasks"], portal: true },
      "jan+a@acme.test",
      "local",
    );
    expect(links?.map(({ app, name }) => [app, name])).toEqual([
      ["kivotasks", "KivoTasks"],
      ["timotime", "TimoTime"],
      ["portal", "Panel firmy"],
    ]);
    const time = new URL(links![1]!.href);
    expect(`${time.origin}${time.pathname}`).toBe("http://timo-time.localhost:3300/api/auth/sign-in");
    expect(time.searchParams.get("login_hint")).toBe("jan+a@acme.test");
    expect(appLinks({ products: [], portal: false }, "jan@acme.test", "production")).toEqual([]);
  });

  it("środowisko według adresu logowania; w podglądzie adresów nie znamy, więc nie ma listy", () => {
    const links = (authUrl: string) =>
      appLinks({ products: ["timotime"], portal: false }, "jan@acme.test", monoriseAppEnvironment(authUrl));
    expect(links("https://auth.staging.monorise.studio")?.[0]?.href).toContain(
      "https://timo-time.staging.monorise.studio/api/auth/sign-in",
    );
    expect(links("https://auth.monorise.studio")?.[0]?.href).toContain("https://timo-time.monorise.studio/");
    expect(links("https://auth-git-dev.example.test")).toBeNull();
    expect(appLinks({ products: ["timotime"], portal: true }, "jan@acme.test", null)).toBeNull();
  });
});
