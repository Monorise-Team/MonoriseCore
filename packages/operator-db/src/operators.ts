import { createHash, randomBytes } from "node:crypto";
import { type OperatorTx, recordOperatorEvent, type RequestInfo } from "./events.js";
import type { PrismaClient } from "./generated/prisma/client.js";
import type { OperatorStatus } from "./generated/prisma/enums.js";

/** Link do dodania klucza działa raz i przez 24 godziny. */
export const INVITATION_TTL_MS = 24 * 60 * 60_000;
export const MAX_OPERATOR_PASSKEYS = 10;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Błąd zrozumiały dla osoby przy terminalu, np. zły adres albo brak operatora. */
export class OperatorError extends Error {}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Zmiany kluczy i linków jednego operatora idą po kolei (rola aplikacji nie może blokować wiersza operatora). */
async function lockOperator(tx: OperatorTx, operatorId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`operator:${operatorId}`}, 0))`;
}

/**
 * Wystawia jednorazowy link do dodania klucza: nowej osobie (zakłada konto) albo osobie, która zgubiła wszystkie
 * klucze. Poprzedni nieużyty link przestaje działać. W bazie zostaje tylko skrót tokenu.
 */
export async function inviteOperator(
  db: PrismaClient,
  input: { email: string; displayName?: string },
  now = new Date(),
): Promise<{ operatorId: string; token: string; expiresAt: Date; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName?.trim();
  if (!EMAIL.test(email)) throw new OperatorError(`Niepoprawny adres e-mail: ${input.email}`);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
  return db.$transaction(async (tx) => {
    const existing = await tx.operator.findUnique({ where: { email } });
    if (existing?.status === "DISABLED") {
      throw new OperatorError("To konto jest wyłączone. Najpierw je włącz (pnpm operator enable).");
    }
    if (!existing && !displayName) throw new OperatorError("Podaj imię i nazwisko nowej osoby (--name).");
    const operator = existing ?? (await tx.operator.create({ data: { email, displayName: displayName! } }));
    await lockOperator(tx, operator.id);
    if (!existing)
      await recordOperatorEvent(tx, { operatorId: operator.id, source: "TERMINAL", type: "operator.created" });
    await tx.operatorInvitation.deleteMany({ where: { operatorId: operator.id, usedAt: null } });
    await tx.operatorInvitation.create({
      data: { operatorId: operator.id, tokenHash: hashToken(token), expiresAt, createdAt: now },
    });
    await recordOperatorEvent(tx, { operatorId: operator.id, source: "TERMINAL", type: "operator.invited" });
    return { operatorId: operator.id, token, expiresAt, created: !existing };
  });
}

/** Wyłącza operatora (kończy sesje i tokeny, unieważnia linki) albo włącza go z powrotem. */
export async function setOperatorStatus(
  db: PrismaClient,
  email: string,
  status: OperatorStatus,
): Promise<{ operatorId: string; changed: boolean }> {
  return db.$transaction(async (tx) => {
    const operator = await tx.operator.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!operator) throw new OperatorError(`Nie ma operatora z adresem ${email}.`);
    await lockOperator(tx, operator.id);
    const { count } = await tx.operator.updateMany({
      where: { id: operator.id, status: { not: status } },
      data: { status },
    });
    if (status === "DISABLED") {
      await endOperatorAccess(tx, operator.id);
      await tx.operatorInvitation.deleteMany({ where: { operatorId: operator.id, usedAt: null } });
    }
    if (count > 0) {
      const type = status === "ACTIVE" ? "operator.enabled" : "operator.disabled";
      await recordOperatorEvent(tx, { operatorId: operator.id, source: "TERMINAL", type });
    }
    return { operatorId: operator.id, changed: count > 0 };
  });
}

/** Kończy wszystkie sesje operatora razem z tokenami aplikacji. */
async function endOperatorAccess(tx: OperatorTx, operatorId: string): Promise<void> {
  await tx.oAuthRefreshToken.deleteMany({ where: { userId: operatorId } });
  await tx.oAuthAccessToken.deleteMany({ where: { userId: operatorId } });
  await tx.operatorSession.deleteMany({ where: { userId: operatorId } });
}

export async function isActiveOperator(db: OperatorTx, operatorId: string): Promise<boolean> {
  const operator = await db.operator.findUnique({ where: { id: operatorId }, select: { status: true } });
  return operator?.status === "ACTIVE";
}

/** Osoba, dla której jest link, albo `null`, gdy link jest zły, użyty, wygasł albo konto jest wyłączone. */
export async function operatorByInvitation(
  db: OperatorTx,
  token: string,
  now = new Date(),
): Promise<{ id: string; email: string; displayName: string } | null> {
  const invitation = await db.operatorInvitation.findFirst({
    where: { tokenHash: hashToken(token), usedAt: null, expiresAt: { gt: now }, operator: { status: "ACTIVE" } },
    select: { operator: { select: { id: true, email: true, displayName: true } } },
  });
  return invitation?.operator ?? null;
}

/**
 * Zużywa link w chwili dodania klucza. Wcześniejsze klucze i sesje tej osoby znikają: nowy link dostaje się po
 * zgubieniu kluczy, więc stare nie powinny już działać. `false`: link nie działa albo jest dla kogoś innego.
 */
export async function redeemInvitation(
  db: PrismaClient,
  input: { token: string; operatorId: string; keyName?: string | null; request?: RequestInfo },
  now = new Date(),
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockOperator(tx, input.operatorId);
    if (!(await isActiveOperator(tx, input.operatorId))) return false;
    const { count } = await tx.operatorInvitation.updateMany({
      where: {
        operatorId: input.operatorId,
        tokenHash: hashToken(input.token),
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });
    if (count !== 1) return false;
    const event = { operatorId: input.operatorId, source: "BROWSER", request: input.request } as const;
    const removed = await tx.operatorPasskey.deleteMany({ where: { userId: input.operatorId } });
    if (removed.count > 0) {
      await endOperatorAccess(tx, input.operatorId);
      await recordOperatorEvent(tx, { ...event, type: "operator.keys_reset" });
    }
    await recordOperatorEvent(tx, { ...event, type: "operator.key_added", detail: input.keyName });
    return true;
  });
}

/** Zapisuje dodanie kolejnego klucza przez zalogowaną osobę. `false`: operator ma już komplet kluczy. */
export async function recordAdditionalPasskey(
  db: PrismaClient,
  input: { operatorId: string; keyName?: string | null; request?: RequestInfo },
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockOperator(tx, input.operatorId);
    if ((await tx.operatorPasskey.count({ where: { userId: input.operatorId } })) >= MAX_OPERATOR_PASSKEYS)
      return false;
    await recordOperatorEvent(tx, {
      operatorId: input.operatorId,
      source: "BROWSER",
      type: "operator.key_added",
      detail: input.keyName,
      request: input.request,
    });
    return true;
  });
}

/** Usuwa klucz operatora, ale nigdy ostatni: bez klucza nie ma jak się zalogować. */
export async function removeOperatorPasskey(
  db: PrismaClient,
  input: { operatorId: string; passkeyId: string; request?: RequestInfo },
): Promise<"REMOVED" | "NOT_FOUND" | "LAST_KEY"> {
  return db.$transaction(async (tx) => {
    await lockOperator(tx, input.operatorId);
    const passkeys = await tx.operatorPasskey.findMany({
      where: { userId: input.operatorId },
      select: { id: true, name: true },
    });
    const passkey = passkeys.find((candidate) => candidate.id === input.passkeyId);
    if (!passkey) return "NOT_FOUND";
    if (passkeys.length === 1) return "LAST_KEY";
    await tx.operatorPasskey.delete({ where: { id: passkey.id } });
    await recordOperatorEvent(tx, {
      operatorId: input.operatorId,
      source: "BROWSER",
      type: "operator.key_removed",
      detail: passkey.name,
      request: input.request,
    });
    return "REMOVED";
  });
}
