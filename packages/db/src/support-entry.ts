/**
 * Wejście operatora Monorise do aplikacji firmy w trybie wsparcia (ADR-0119). Core API wydaje bilet, a serwer
 * logowania zamienia go na sesję i tokeny, dlatego wspólna część jest tutaj.
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "./generated/prisma/client.js";
import { hashToken, withOrganization, type Tx } from "./index.js";

/** Jak długo działa bilet; dłuższego nie przyjmie też baza. */
export const SUPPORT_TICKET_TTL_MS = 60_000;

/** Jak długo trwa jedno wejście, nawet przy dłuższej zgodzie; pilnuje tego baza w `support_access_entry_claims`. */
export const SUPPORT_ENTRY_MAX_MS = 12 * 60 * 60_000;

/** Osoba wsparcia w `auth.users`: identyfikator wejścia w domenie, która nigdy nie odbiera poczty (RFC 2606). */
const SUPPORT_EMAIL_SUFFIX = "@support.monorise.invalid";
const SUPPORT_USER_NAME = "Zespół Monorise";
const supportUserEmail = (entryId: string): string => `${entryId}${SUPPORT_EMAIL_SUFFIX}`;
export const isSupportUser = (user: { id: string; email: string }): boolean =>
  user.email.toLowerCase() === supportUserEmail(user.id);

const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function createSupportTicket(): { ticket: string; ticketHash: string } {
  const ticket = randomBytes(32).toString("base64url");
  return { ticket, ticketHash: hashToken(ticket) };
}

/** Firma i identyfikator wejścia z ważnym, nieużytym biletem albo `null`. */
export async function supportEntryByTicket(
  db: PrismaClient | Tx,
  ticket: string,
): Promise<{ organizationId: string; entryId: string } | null> {
  if (!TICKET_PATTERN.test(ticket)) return null;
  const rows = await db.$queryRaw<{ organizationId: string; entryId: string }[]>`
    SELECT * FROM "public"."support_access_entry_by_ticket"(${hashToken(ticket)})`;
  return rows[0] ?? null;
}

export interface SupportEntryClaims {
  organizationId: string;
  grantId: string;
  operatorId: string;
  productId: string;
  /** Klient OAuth jedynej aplikacji, która dostanie token. */
  clientId: string;
  /** Kiedy operator użył biletu. */
  enteredAt: Date;
  /** Koniec dostępu: razem ze zgodą, a najpóźniej 12 godzin po wejściu. */
  expiresAt: Date;
}

/**
 * Dane do tokenu wsparcia albo `null`, gdy wejście już nie działa: zgoda odwołana lub po terminie, minęło 12 godzin
 * od wejścia, firma wstrzymana lub usunięta albo bez dostępu do aplikacji. Sprawdzane przy każdym wydaniu tokenu.
 */
export async function supportEntryClaims(db: PrismaClient | Tx, entryId: string): Promise<SupportEntryClaims | null> {
  const rows = await db.$queryRaw<SupportEntryClaims[]>`
    SELECT * FROM "public"."support_access_entry_claims"(${entryId}::uuid)`;
  return rows[0] ?? null;
}

/**
 * Zamienia bilet na osobę wsparcia: działa raz, przed terminem i tylko przy działającej zgodzie. Zwraca
 * identyfikator tej osoby (ten sam co wejścia) i klienta OAuth aplikacji albo `null`.
 */
export async function redeemSupportTicket(
  db: PrismaClient,
  ticket: string,
): Promise<{ userId: string; clientId: string } | null> {
  const entry = await supportEntryByTicket(db, ticket);
  if (!entry) return null;
  const { organizationId, entryId } = entry;
  return withOrganization(db, organizationId, async (tx) => {
    // Blokada zgody: odwołanie w tej samej chwili albo zatrzyma wejście, albo usunie tę osobę
    await tx.$queryRaw`
      SELECT g."id" FROM "public"."support_access_grants" g
      JOIN "public"."support_access_entries" e ON e."organizationId" = g."organizationId" AND e."grantId" = g."id"
      WHERE e."id" = ${entryId}::uuid FOR SHARE OF g`;
    const used = await tx.$executeRaw`
      UPDATE "public"."support_access_entries" SET "enteredAt" = now()
      WHERE "id" = ${entryId}::uuid AND "enteredAt" IS NULL AND "ticketExpiresAt" > now()`;
    const claims = used === 1 ? await supportEntryClaims(tx, entryId) : null;
    if (!claims) return null;
    await tx.authUser.create({
      data: { id: entryId, name: SUPPORT_USER_NAME, email: supportUserEmail(entryId), emailVerified: true },
    });
    return { userId: entryId, clientId: claims.clientId };
  });
}

/**
 * Usuwa osoby wsparcia po końcu zgody, a z nimi ich sesje i tokeny odświeżania. Samo wejście zostaje w historii
 * zgody. Bez tego dostęp i tak by nie działał, bo `supportEntryClaims` sprawdza zgodę.
 */
export async function deleteSupportUsers(tx: Tx, where: { grantId?: string; organizationId: string }): Promise<void> {
  const entries = await tx.supportAccessEntry.findMany({ where, select: { id: true } });
  if (entries.length === 0) return;
  await tx.authUser.deleteMany({ where: { id: { in: entries.map(({ id }) => id) }, account: null } });
}
