import { afterAll, describe, expect, it } from "vitest";
import { createOperatorDb, INVITATION_TTL_MS, inviteOperator, OperatorError, setOperatorStatus } from "../src/index.js";

const url = (role: string) => `postgresql://${role}:${role}@localhost:5433/monorise_operators_test`;
const ownerUrl = process.env.OPERATORS_TEST_DATABASE_URL ?? url("operators_owner");
const appUrl = process.env.OPERATORS_TEST_APP_DATABASE_URL ?? url("operators_app");
const owner = createOperatorDb(ownerUrl);
const app = createOperatorDb(appUrl);
const created: string[] = [];

async function newOperator() {
  const email = `rola-${crypto.randomUUID().slice(0, 8)}@monorise.test`;
  const invitation = await inviteOperator(owner, { email, displayName: "Anna Kowalska" });
  created.push(invitation.operatorId);
  return { email, ...invitation };
}

afterAll(async () => {
  await owner.operatorEvent.deleteMany({ where: { operatorId: { in: created } } });
  await owner.operator.deleteMany({ where: { id: { in: created } } });
  await Promise.all([owner.$disconnect(), app.$disconnect()]);
});

describe("rola aplikacji logowania", () => {
  it("nie doda operatora, nie zmieni jego danych ani stanu i nie wystawi linku", async () => {
    const { operatorId, email } = await newOperator();
    const denied = /permission denied/;
    await expect(app.operator.create({ data: { email: "x@monorise.test", displayName: "X" } })).rejects.toThrow(denied);
    await expect(app.operator.update({ where: { id: operatorId }, data: { status: "DISABLED" } })).rejects.toThrow(
      denied,
    );
    await expect(app.operator.delete({ where: { id: operatorId } })).rejects.toThrow(denied);
    await expect(inviteOperator(app, { email })).rejects.toThrow(denied);
    await expect(
      app.operatorInvitation.updateMany({ where: { operatorId }, data: { expiresAt: new Date() } }),
    ).rejects.toThrow(denied);
    await expect(app.oAuthClient.updateMany({ data: { redirectUris: ["https://evil.test"] } })).rejects.toThrow(denied);
  });

  it("dopisuje do dziennika, ale go nie zmienia i nie usuwa; zmiany nie zrobi też właściciel tabel", async () => {
    const { operatorId } = await newOperator();
    await app.operatorEvent.create({ data: { operatorId, source: "BROWSER", type: "operator.signed_in" } });
    const change = { where: { operatorId }, data: { type: "operator.key_added" } };
    await expect(app.operatorEvent.updateMany(change)).rejects.toThrow(/permission denied|immutable/);
    await expect(app.operatorEvent.deleteMany({ where: { operatorId } })).rejects.toThrow(/permission denied/);
    await expect(owner.operatorEvent.updateMany(change)).rejects.toThrow(/immutable/);
  });
});

describe("baza operatorów", () => {
  it("nie przyjmie hasła ani konta z innego serwisu, także od właściciela tabel", async () => {
    const { operatorId } = await newOperator();
    const data = { accountId: operatorId, providerId: "credential", userId: operatorId, password: "x" };
    await expect(owner.operatorCredential.create({ data })).rejects.toThrow(/always_empty/);
    await expect(app.operatorCredential.create({ data })).rejects.toThrow(/permission denied/);
  });

  it("nie wpuszcza ról Core", async () => {
    const target = new URL(ownerUrl);
    target.username = "core_app";
    target.password = "core_app";
    const core = createOperatorDb(target.toString());
    await expect(core.operator.count()).rejects.toThrow(/permission denied|denied access/i);
    await core.$disconnect();
  });

  it("link jest ważny 24 godziny, a w bazie jest tylko jego skrót", async () => {
    const { operatorId, token, expiresAt } = await newOperator();
    const invitation = await owner.operatorInvitation.findFirstOrThrow({ where: { operatorId } });
    expect(expiresAt.getTime() - invitation.createdAt.getTime()).toBe(INVITATION_TTL_MS);
    expect(JSON.stringify(invitation)).not.toContain(token);
    const later = new Date(invitation.createdAt.getTime() + 2 * INVITATION_TTL_MS);
    await expect(
      owner.operatorInvitation.update({ where: { id: invitation.id }, data: { expiresAt: later } }),
    ).rejects.toThrow(/expiry_check/);
  });
});

describe("polecenia", () => {
  it("nowa osoba potrzebuje nazwy, a wyłączona włączenia przed nowym linkiem", async () => {
    await expect(inviteOperator(owner, { email: "nowa@monorise.test" })).rejects.toThrow(OperatorError);
    await expect(inviteOperator(owner, { email: "bez-malpy", displayName: "X" })).rejects.toThrow(OperatorError);
    const { email } = await newOperator();
    expect(await setOperatorStatus(owner, email.toUpperCase(), "DISABLED")).toMatchObject({ changed: true });
    expect(await setOperatorStatus(owner, email, "DISABLED")).toMatchObject({ changed: false });
    await expect(inviteOperator(owner, { email })).rejects.toThrow(/wyłączone/);
    await expect(setOperatorStatus(owner, "nikt@monorise.test", "ACTIVE")).rejects.toThrow(OperatorError);
  });
});
