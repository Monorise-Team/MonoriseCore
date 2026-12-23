import { createOperatorDb, inviteOperator } from "@core/operator-db";
import { Browser, newKey } from "./browser";

/** Połączenie właściciela tabel, jak polecenia w terminalu: aplikacja nie zakłada kont. */
export const ownerDb = createOperatorDb(
  process.env.OPERATORS_TEST_DATABASE_URL ??
    "postgresql://operators_owner:operators_owner@localhost:5433/monorise_operators_test",
);

const created: string[] = [];

export async function invited(displayName = "Anna Kowalska") {
  const email = `operator-${crypto.randomUUID().slice(0, 8)}@monorise.test`;
  const invitation = await inviteOperator(ownerDb, { email, displayName });
  created.push(invitation.operatorId);
  return { email, ...invitation };
}

/** Operator z jednym kluczem, zalogowany w swojej przeglądarce. */
export async function signedInOperator(displayName?: string) {
  const invitation = await invited(displayName);
  const browser = new Browser();
  const key = newKey();
  await browser.request("/operator/open-invitation", { body: { token: invitation.token } });
  const added = await browser.addKey(key, { createSession: true });
  if (added.status !== 200) throw new Error(`Klucz nie został dodany: ${added.text}`);
  return { ...invitation, browser, key };
}

export async function eventTypes(operatorId: string): Promise<string[]> {
  const events = await ownerDb.operatorEvent.findMany({ where: { operatorId }, orderBy: { createdAt: "asc" } });
  return events.map((event) => event.type);
}

/** Sprząta konta testu; dziennik może usunąć tylko właściciel tabel. */
export async function cleanUp(): Promise<void> {
  await ownerDb.operatorEvent.deleteMany({ where: { operatorId: { in: created } } });
  await ownerDb.operator.deleteMany({ where: { id: { in: created } } });
  await ownerDb.$disconnect();
}
