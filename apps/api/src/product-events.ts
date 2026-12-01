import type { PublishProductEventInput, PublishProductEventsResult } from "@core/contracts";
import { withOrganization, type Prisma, type PrismaClient, type Tx } from "@core/db";
import { isDeepStrictEqual } from "node:util";

/**
 * Zdarzenia publikowane przez produkty w kanale zdarzeń Core (ADR-0105).
 *
 * - typ zdarzenia zaczyna się od klucza produktu (np. `hirahr.absence.approved`),
 * - firma każdego zdarzenia musi mieć aktywny dostęp do produktu (ten sam warunek co kanał),
 * - zdarzenie trafia do `outbox_events` ze źródłem równym kluczowi produktu i jest dostarczane innym produktom
 *   firmy (funkcja kanału nie odsyła go do nadawcy),
 * - ponowna wysyłka tego samego `id` z tą samą treścią jest duplikatem, a z inną treścią konfliktem.
 */

export class ProductEventsError extends Error {
  constructor(
    readonly status: 403 | 409 | 422,
    readonly code: "PERMISSION_DENIED" | "CONFLICT" | "VALIDATION_FAILED",
    message: string,
    readonly details: { field?: string; message: string }[] = [],
  ) {
    super(message);
    this.name = "ProductEventsError";
  }
}

/** Aktywny dostęp firmy do produktu: `ACTIVE`, już rozpoczęty i jeszcze niezakończony (jak w kanale). */
export async function hasActiveEntitlement(tx: Tx, productId: string, now: Date): Promise<boolean> {
  const entitlement = await tx.entitlement.findFirst({
    where: {
      productId,
      status: "ACTIVE",
      startsAt: { lte: now },
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    },
    select: { id: true },
  });
  return entitlement !== null;
}

function sameEvent(
  existing: {
    organizationId: string | null;
    source: string;
    type: string;
    version: number;
    resourceType: string;
    resourceId: string;
    resourceVersion: number;
    payload: unknown;
    occurredAt: Date;
  },
  event: PublishProductEventInput,
  productKey: string,
): boolean {
  return (
    existing.organizationId === event.organizationId &&
    existing.source === productKey &&
    existing.type === event.type &&
    existing.version === event.version &&
    existing.resourceType === event.resourceType &&
    existing.resourceId === event.resourceId &&
    existing.resourceVersion === event.resourceVersion &&
    existing.occurredAt.getTime() === new Date(event.occurredAt).getTime() &&
    isDeepStrictEqual(existing.payload, event.data)
  );
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

/**
 * Zapisuje zdarzenia produktu. Najpierw sprawdza wszystkie (prefiks typu, dostęp każdej firmy), dopiero potem
 * zapisuje je po kolei w transakcjach firm (RLS wymaga kontekstu firmy przy zapisie do `outbox_events`).
 */
export async function publishProductEvents(
  db: PrismaClient,
  input: { productId: string; productKey: string; events: PublishProductEventInput[]; now: Date },
): Promise<PublishProductEventsResult> {
  const prefix = `${input.productKey}.`;
  const badPrefix = input.events.findIndex((event) => !event.type.startsWith(prefix));
  if (badPrefix !== -1) {
    throw new ProductEventsError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: `events.${badPrefix}.type`, message: `Typ zdarzenia musi zaczynać się od „${prefix}”` },
    ]);
  }
  const ids = new Set<string>();
  for (const [index, event] of input.events.entries()) {
    if (ids.has(event.id)) {
      throw new ProductEventsError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: `events.${index}.id`, message: "Identyfikator zdarzenia powtarza się w żądaniu" },
      ]);
    }
    ids.add(event.id);
  }

  const byOrganization = new Map<string, PublishProductEventInput[]>();
  for (const event of input.events) {
    const list = byOrganization.get(event.organizationId) ?? [];
    list.push(event);
    byOrganization.set(event.organizationId, list);
  }

  for (const organizationId of byOrganization.keys()) {
    const active = await withOrganization(db, organizationId, (tx) =>
      hasActiveEntitlement(tx, input.productId, input.now),
    );
    if (!active) {
      throw new ProductEventsError(
        403,
        "PERMISSION_DENIED",
        "Firma nie ma aktywnego dostępu do tego produktu, więc produkt nie może publikować jej zdarzeń",
      );
    }
  }

  let accepted = 0;
  let duplicates = 0;
  for (const [organizationId, events] of byOrganization) {
    await withOrganization(db, organizationId, async (tx) => {
      for (const event of events) {
        const existing = await tx.outboxEvent.findUnique({
          where: { id: event.id },
          select: {
            organizationId: true,
            source: true,
            type: true,
            version: true,
            resourceType: true,
            resourceId: true,
            resourceVersion: true,
            payload: true,
            occurredAt: true,
          },
        });
        if (existing) {
          if (!sameEvent(existing, event, input.productKey)) {
            throw new ProductEventsError(409, "CONFLICT", `Zdarzenie ${event.id} zostało już zapisane z inną treścią`);
          }
          duplicates++;
          continue;
        }
        try {
          await tx.outboxEvent.create({
            data: {
              id: event.id,
              organizationId,
              source: input.productKey,
              type: event.type,
              version: event.version,
              resourceType: event.resourceType,
              resourceId: event.resourceId,
              resourceVersion: event.resourceVersion,
              payload: event.data as Prisma.InputJsonValue,
              occurredAt: new Date(event.occurredAt),
              publishedAt: null,
            },
          });
        } catch (error) {
          // Ten sam identyfikator zajęty w innej firmie (niewidoczny przez RLS)
          if (isUniqueViolation(error)) {
            throw new ProductEventsError(409, "CONFLICT", `Zdarzenie ${event.id} zostało już zapisane z inną treścią`);
          }
          throw error;
        }
        accepted++;
      }
    });
  }

  return { accepted, duplicates };
}
