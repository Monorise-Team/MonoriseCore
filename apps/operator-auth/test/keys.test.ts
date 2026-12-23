import { inviteOperator, setOperatorStatus } from "@core/operator-db";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { FRESH_SESSION_MS, SESSION_TTL_SECONDS } from "@/server/operator-rules";
import { Browser, newKey } from "./browser";
import { cleanUp, eventTypes, invited, ownerDb, signedInOperator } from "./helpers";

afterAll(async () => {
  await cleanUp();
  await db.$disconnect();
});

const ageSessions = (operatorId: string) =>
  ownerDb.operatorSession.updateMany({
    where: { userId: operatorId },
    data: { createdAt: new Date(Date.now() - FRESH_SESSION_MS - 1000) },
  });

describe("pierwszy klucz z linku", () => {
  it("dodaje klucz, loguje na 12 godzin i zużywa link", async () => {
    const { operatorId, token, email } = await invited();
    const browser = new Browser();
    const opened = await browser.request("/operator/open-invitation", { body: { token } });
    expect(opened.json).toEqual({ email, name: "Anna Kowalska" });
    expect((await browser.addKey(newKey(), { createSession: true })).status).toBe(200);
    expect(await browser.session()).toEqual({ userId: operatorId });
    const session = await ownerDb.operatorSession.findFirstOrThrow({ where: { userId: operatorId } });
    const lifetime = session.expiresAt.getTime() - session.createdAt.getTime();
    expect(Math.abs(lifetime - SESSION_TTL_SECONDS * 1000)).toBeLessThan(5000);
    expect(session.ipAddress).toBe("203.0.113.7");
    expect(await eventTypes(operatorId)).toEqual([
      "operator.created",
      "operator.invited",
      "operator.key_added",
      "operator.signed_in",
    ]);
    const second = await new Browser().request("/operator/open-invitation", { body: { token } });
    expect(second).toMatchObject({ status: 400, json: { code: "INVITATION_INVALID" } });
  });

  it("dwie przeglądarki z jednym linkiem: klucz doda tylko pierwsza", async () => {
    const { operatorId, token } = await invited();
    const browsers = [new Browser(), new Browser()];
    for (const browser of browsers) await browser.request("/operator/open-invitation", { body: { token } });
    const results = await Promise.all(browsers.map((browser) => browser.addKey(newKey(), { createSession: true })));
    expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
    expect(await ownerDb.operatorPasskey.count({ where: { userId: operatorId } })).toBe(1);
  });

  it("nie działa bez linku, po terminie, po nowym linku ani dla wyłączonego konta", async () => {
    expect((await new Browser().addKey(newKey())).json.code).toBe("INVITATION_INVALID");

    const expired = await invited();
    await ownerDb.operatorInvitation.updateMany({
      where: { operatorId: expired.operatorId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const replaced = await invited();
    await inviteOperator(ownerDb, { email: replaced.email });
    const disabled = await invited();
    await setOperatorStatus(ownerDb, disabled.email, "DISABLED");
    for (const { token } of [expired, replaced, disabled]) {
      const result = await new Browser().request("/operator/open-invitation", { body: { token } });
      expect(result.json.code).toBe("INVITATION_INVALID");
    }
  });

  it("link wyłączony po otwarciu nie doda klucza", async () => {
    const { email, token, operatorId } = await invited();
    const browser = new Browser();
    await browser.request("/operator/open-invitation", { body: { token } });
    const start = await browser.request("/passkey/generate-register-options");
    await setOperatorStatus(ownerDb, email, "DISABLED");
    const response = newKey().register(start.json.challenge as string);
    const result = await browser.request("/passkey/verify-registration", { body: { response, createSession: true } });
    expect(result.json.code).toBe("INVITATION_INVALID");
    expect(await ownerDb.operatorPasskey.count({ where: { userId: operatorId } })).toBe(0);
  });

  it("w przeglądarce zalogowanego operatora trzeba się najpierw wylogować", async () => {
    const jan = await signedInOperator("Jan Nowak");
    const { token } = await invited();
    const result = await jan.browser.request("/operator/open-invitation", { body: { token } });
    expect(result).toMatchObject({ status: 409, json: { code: "SIGNED_IN" } });
  });

  it("nowy link po zgubieniu kluczy usuwa stare klucze i kończy sesje", async () => {
    const anna = await signedInOperator();
    const again = await inviteOperator(ownerDb, { email: anna.email });
    expect(again.created).toBe(false);
    expect(await anna.browser.session()).not.toBeNull();
    const browser = new Browser();
    await browser.request("/operator/open-invitation", { body: { token: again.token } });
    const key = newKey();
    expect((await browser.addKey(key, { createSession: true })).status).toBe(200);
    expect(await anna.browser.session()).toBeNull();
    expect((await new Browser().signIn(anna.key)).status).toBe(401);
    expect((await new Browser().signIn(key)).status).toBe(200);
    expect(await eventTypes(anna.operatorId)).toContain("operator.keys_reset");
  });
});

describe("logowanie", () => {
  it("wymaga własnego klucza, potwierdzenia osoby i właściwego adresu", async () => {
    const { key, operatorId } = await signedInOperator();
    const browser = new Browser();
    expect((await browser.signIn(key)).status).toBe(200);
    expect(await browser.session()).toEqual({ userId: operatorId });

    expect((await new Browser().signIn(newKey())).status).toBe(401);
    for (const wrong of [
      { userVerified: false },
      { origin: "http://localhost:3100" },
      { origin: "https://operators.monorise.example" },
      { rpId: "localhost" },
    ]) {
      const other = new Browser();
      expect((await other.signIn(key, wrong)).status).toBeGreaterThanOrEqual(400);
      expect(await other.session()).toBeNull();
    }
  });

  it("klucz bez potwierdzenia osoby nie da się też dodać", async () => {
    const { token } = await invited();
    const browser = new Browser();
    await browser.request("/operator/open-invitation", { body: { token } });
    expect((await browser.addKey(newKey(), { userVerified: false })).status).toBe(400);
  });

  it("wyłączenie operatora kończy sesję i blokuje logowanie, a włączenie je przywraca", async () => {
    const { email, key, browser, operatorId } = await signedInOperator();
    await setOperatorStatus(ownerDb, email, "DISABLED");
    expect(await browser.session()).toBeNull();
    const refused = await new Browser().signIn(key);
    expect(refused).toMatchObject({ status: 403, json: { code: "OPERATOR_DISABLED" } });
    expect(await ownerDb.operatorSession.count({ where: { userId: operatorId } })).toBe(0);
    expect(await eventTypes(operatorId)).toContain("operator.sign_in_refused");
    await setOperatorStatus(ownerDb, email, "ACTIVE");
    expect((await new Browser().signIn(key)).status).toBe(200);
  });
});

describe("kolejne klucze", () => {
  it("dodaje drugi klucz i pozwala usunąć pierwszy, ale nie ostatni", async () => {
    const { browser, operatorId, key } = await signedInOperator();
    const spare = newKey();
    expect((await browser.addKey(spare, { name: "Klucz w sejfie" })).status).toBe(200);
    const keys = await ownerDb.operatorPasskey.findMany({
      where: { userId: operatorId },
      orderBy: { createdAt: "asc" },
    });
    expect(keys.map((item) => item.name)).toEqual(["Laptop", "Klucz w sejfie"]);
    const remove = (id: string) => browser.request("/operator/remove-key", { body: { id } });
    expect((await remove(keys[0]!.id)).status).toBe(200);
    expect(await remove(keys[1]!.id)).toMatchObject({ status: 409, json: { code: "LAST_KEY" } });
    expect((await new Browser().signIn(key)).status).toBe(401);
    expect((await new Browser().signIn(spare)).status).toBe(200);
  });

  it("nie usunie klucza innej osoby", async () => {
    const [anna, jan] = [await signedInOperator(), await signedInOperator("Jan Nowak")];
    const target = await ownerDb.operatorPasskey.findFirstOrThrow({ where: { userId: jan.operatorId } });
    expect((await anna.browser.request("/operator/remove-key", { body: { id: target.id } })).status).toBe(404);
  });

  it("po 10 minutach zmiana kluczy wymaga ponownego użycia klucza", async () => {
    const { browser, operatorId, key } = await signedInOperator();
    const { id } = await ownerDb.operatorPasskey.findFirstOrThrow({ where: { userId: operatorId } });
    await ageSessions(operatorId);
    expect((await browser.addKey(newKey())).json.code).toBe("SESSION_NOT_FRESH");
    const removed = await browser.request("/operator/remove-key", { body: { id } });
    expect(removed.json.code).toBe("SESSION_NOT_FRESH");
    await browser.signIn(key);
    expect((await browser.addKey(newKey())).status).toBe(200);
  });
});

describe("zamknięte trasy", () => {
  it("rejestracja, hasła, zmiana konta i trasy kluczy z pominięciem zasad odpowiadają 404", async () => {
    const { browser } = await signedInOperator();
    for (const path of [
      "/sign-up/email",
      "/sign-in/email",
      "/request-password-reset",
      "/update-user",
      "/change-email",
      "/delete-user",
      "/token",
      "/passkey/delete-passkey",
      "/passkey/update-passkey",
      "/oauth2/register",
      "/oauth2/create-client",
      "/list-sessions",
    ]) {
      expect((await browser.request(path, { body: {} })).status, path).toBe(404);
      expect((await browser.request(path)).status, path).toBe(404);
    }
  });
});
