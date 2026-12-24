import { randomBytes } from "node:crypto";
import { hashToken, uuidv7, withOrganization } from "@core/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { POST as acceptInvitationRoute } from "@/app/api/invitations/accept/route";
import { POST as signUpRoute } from "@/app/api/signup/route";
import { LEAKED_PASSWORD_MESSAGE } from "@/lib/leaked-passwords";
import { auth } from "@/server/auth";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { isLeakedPassword } from "@/server/leaked-passwords";
import { sentMails } from "@/server/mail";
import { service, sha1 } from "./leaked-passwords-service";

const PASSWORD = "bardzo-dlugie-haslo-1";
const LEAKED = "haslo-z-wycieku-2019";
const created: { organizationId: string; email: string }[] = [];

const newEmail = () => `anna@${crypto.randomUUID().slice(0, 8)}-wyciek.test`;
const lastLink = (email: string) =>
  new URL(/https?:\/\/\S+/.exec([...sentMails()].reverse().find((mail) => mail.to === email)!.text)![0]);

/** Żądanie do tras Better Auth, jak z przeglądarki. */
async function post(path: string, body: unknown, cookie = "") {
  const response = await auth.handler(
    new Request(`${config.authUrl}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: config.authUrl, cookie },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  const answer = text.startsWith("{") ? (JSON.parse(text) as { code?: string }) : null;
  const cookies = response.headers.getSetCookie().map((header) => header.split(";")[0]);
  return { status: response.status, code: answer?.code, cookies: cookies.join("; ") };
}

async function signUp(email: string, password: string) {
  const response = await signUpRoute(
    new NextRequest(`${config.authUrl}/api/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationName: "Acme", firstName: "Anna", lastName: "Kowalska", email, password }),
    }),
  );
  const body = (await response.json()) as { data: { organizationId: string } | null; error: unknown };
  if (body.data) created.push({ organizationId: body.data.organizationId, email });
  return { status: response.status, body };
}

async function activeAccount() {
  const email = newEmail();
  expect((await signUp(email, PASSWORD)).status).toBe(201);
  await auth.api.verifyEmail({ query: { token: lastLink(email).searchParams.get("token")! } });
  service.requests.length = 0;
  return email;
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const { organizationId, email } of created) {
    const users = await withOrganization(db, organizationId, (tx) => tx.account.findMany({ select: { id: true } }));
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { OR: [{ email }, { id: { in: users.map(({ id }) => id) } }] } });
  }
  await db.$disconnect();
});

describe("sprawdzanie hasła w bazie wycieków (ADR-0024)", () => {
  it("rozpoznaje hasło z listy i wysyła tylko 5 znaków skrótu", async () => {
    service.leaked.add(LEAKED);
    expect(await isLeakedPassword(LEAKED)).toBe(true);
    expect(await isLeakedPassword(PASSWORD)).toBe(false);

    expect(service.requests[0]!.url).toBe(`https://api.pwnedpasswords.com/range/${sha1(LEAKED).slice(0, 5)}`);
    const sent = JSON.stringify([service.requests[0]!.url, ...service.requests[0]!.headers]);
    expect(sent).not.toContain(LEAKED);
    expect(sent).not.toContain(sha1(LEAKED).slice(0, 6));
    expect(service.requests[0]!.headers.get("add-padding")).toBe("true");
  });

  it("nie uznaje dopełnienia listy za wyciek", async () => {
    service.answer = async () => new Response(`${sha1(PASSWORD).slice(5)}:0`);
    expect(await isLeakedPassword(PASSWORD)).toBe(false);
  });

  it.each([
    ["błąd usługi", async () => new Response("", { status: 503 }), "HTTP 503"],
    ["obcy format", async () => new Response("<html>Zaloguj się do sieci</html>"), "nieznany format"],
    ["brak sieci", () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })), "ENOTFOUND"],
    [
      "brak odpowiedzi",
      (signal: AbortSignal) =>
        new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error))),
      "TimeoutError",
    ],
  ])("%s: hasło przechodzi, a w logach zostaje tylko powód", async (_name, answer, reason) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    service.answer = answer;
    expect(await isLeakedPassword(LEAKED)).toBe(false);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(reason);
    expect(logged).not.toContain(LEAKED);
    expect(logged).not.toContain(sha1(LEAKED).slice(0, 5));
  });
});

describe("miejsca, w których ustawia się hasło", () => {
  it("założenie firmy odrzuca hasło z wycieku i nie zostawia konta", async () => {
    service.leaked.add(LEAKED);
    const email = newEmail();
    expect(await signUp(email, LEAKED)).toMatchObject({
      status: 422,
      body: {
        error: {
          code: "VALIDATION_FAILED",
          message: LEAKED_PASSWORD_MESSAGE,
          details: [{ field: "password", message: LEAKED_PASSWORD_MESSAGE }],
        },
      },
    });
    expect(await db.authUser.count({ where: { email } })).toBe(0);
    expect((await signUp(email, PASSWORD)).status).toBe(201);
  });

  it("awaria usługi nie zatrzymuje założenia firmy", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    service.answer = async () => new Response("", { status: 500 });
    expect((await signUp(newEmail(), PASSWORD)).status).toBe(201);
  });

  it("aktywacja zaproszenia odrzuca hasło z wycieku, a zaproszenie zostaje ważne", async () => {
    await activeAccount();
    const { organizationId, email: ownerEmail } = created.at(-1)!;
    const accountId = uuidv7();
    const employeeId = uuidv7();
    const email = `jan@${ownerEmail.split("@")[1]}`;
    const token = randomBytes(32).toString("base64url");
    await db.authUser.create({ data: { id: accountId, name: "Jan Nowak", email, emailVerified: false } });
    await withOrganization(db, organizationId, async (tx) => {
      const { ownerAccountId } = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
      await tx.employee.create({
        data: { id: employeeId, organizationId, firstName: "Jan", lastName: "Nowak", workEmail: email },
      });
      await tx.account.create({
        data: { id: accountId, organizationId, employeeId, email, normalizedEmail: email, status: "INVITED" },
      });
      await tx.invitation.create({
        data: {
          id: uuidv7(),
          organizationId,
          accountId,
          email,
          normalizedEmail: email,
          tokenHash: hashToken(token),
          status: "PENDING",
          expiresAt: new Date(Date.now() + 60_000),
          invitedByAccountId: ownerAccountId!,
        },
      });
    });
    const accept = (password: string) =>
      acceptInvitationRoute(
        new NextRequest(`${config.authUrl}/api/invitations/accept`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token, password }),
        }),
      );

    service.leaked.add(LEAKED);
    const refused = await accept(LEAKED);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { message: LEAKED_PASSWORD_MESSAGE } });
    expect((await accept(PASSWORD)).status).toBe(200);
  });

  it("zmiana hasła z linku odrzuca hasło z wycieku, a link działa dalej", async () => {
    const email = await activeAccount();
    await post("/request-password-reset", { email });
    await expect.poll(() => lastLink(email).pathname).toBe("/reset-password");
    const token = lastLink(email).searchParams.get("token")!;

    service.leaked.add(LEAKED);
    // Zły link i za krótkie hasło odrzuca trasa, bez pytania usługi
    expect(await post("/reset-password", { token: "zly-token", newPassword: LEAKED })).toMatchObject({
      status: 400,
      code: "INVALID_TOKEN",
    });
    expect(await post("/reset-password", { token, newPassword: "krotkie" })).toMatchObject({
      code: "PASSWORD_TOO_SHORT",
    });
    expect(service.requests).toHaveLength(0);

    expect(await post("/reset-password", { token, newPassword: LEAKED })).toMatchObject({
      status: 400,
      code: "LEAKED_PASSWORD",
    });
    // Token w adresie zamiast w treści nie omija sprawdzenia, także przy pustym tokenie w treści
    for (const body of [{ newPassword: LEAKED }, { newPassword: LEAKED, token: "" }]) {
      expect(await post(`/reset-password?token=${token}`, body)).toMatchObject({ code: "LEAKED_PASSWORD" });
    }
    expect((await post("/reset-password", { token, newPassword: "nowe-dlugie-haslo-1" })).status).toBe(200);
    expect((await post("/sign-in/email", { email, password: "nowe-dlugie-haslo-1" })).status).toBe(200);
  });

  it("zmiana hasła w sesji odrzuca hasło z wycieku i nie zużywa prób hasła", async () => {
    const email = await activeAccount();
    const { cookies } = await post("/sign-in/email", { email, password: PASSWORD });
    const user = await db.authUser.findUniqueOrThrow({ where: { email } });
    service.leaked.add(LEAKED);

    const change = { currentPassword: PASSWORD, newPassword: LEAKED };
    expect((await post("/change-password", change)).status).toBe(401);
    expect(service.requests).toHaveLength(0);

    const before = await db.authPasswordAttempt.aggregate({ _sum: { failures: true } });
    expect(await post("/change-password", change, cookies)).toMatchObject({ status: 400, code: "LEAKED_PASSWORD" });
    expect(await db.authPasswordAttempt.aggregate({ _sum: { failures: true } })).toEqual(before);
    const credential = await db.authCredential.findFirstOrThrow({ where: { userId: user.id } });
    const { password } = await auth.$context;
    expect(await password.verify({ hash: credential.password!, password: PASSWORD })).toBe(true);
  });

  it("konta nie da się założyć trasą biblioteki, z pominięciem firmy i zaproszenia", async () => {
    const email = newEmail();
    expect((await post("/sign-up/email", { email, name: "Obca Osoba", password: PASSWORD })).status).toBe(404);
    expect(await db.authUser.count({ where: { email } })).toBe(0);
  });
});
