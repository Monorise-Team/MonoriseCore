import type { PublishProductEventInput, PublishProductEventsResult } from "@core/contracts";
import { withOrganization, type Prisma, type PrismaClient, type Tx } from "@core/db";
import { directedEventRecipients, findProductEvent, sameRecipients } from "@monorise-team/events";
import { isDeepStrictEqual } from "node:util";

/**
 * Zdarzenia publikowane przez produkty w kanale zdarzeń Core (ADR-0105).
 *
 * - typ zdarzenia zaczyna się od klucza produktu (np. `hirahr.absence.approved`),
 * - firma każdego zdarzenia musi mieć aktywny dostęp do produktu (ten sam warunek co kanał),
 * - zdarzenie trafia do `outbox_events` ze źródłem równym kluczowi produktu i jest dostarczane innym produktom
 *   firmy (funkcja kanału nie odsyła go do nadawcy),
 * - zdarzenie skierowane (ADR-0128) dostają tylko jego odbiorcy; ich listę dla każdego typu ma na stałe biblioteka
 *   `@monorise-team/events`, a Core przyjmuje zdarzenie tylko z tą listą i z danymi zgodnymi ze schematem biblioteki,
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

/**
 * Współdzielona blokada pary (firma, produkt) do końca transakcji. `grantEntitlement` i `endEntitlement` biorą na
 * tym samym kluczu blokadę wyłączną, więc zmiana dostępu czeka, aż zapisy produktu się zatwierdzą, a zapisy
 * rozpoczęte po niej widzą już nowy stan. Zapisy jednego produktu nie blokują się nawzajem.
 */
async function lockEntitlementShared(tx: Tx, organizationId: string, productId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('entitlement:' || ${organizationId}::uuid::text || ':' || ${productId}::uuid::text, 0))`;
}

/** Aktywny dostęp firmy do produktu: `ACTIVE`, już rozpoczęty i jeszcze niezakończony (jak w kanale). */
async function hasActiveEntitlement(tx: Tx, productId: string, now: Date): Promise<boolean> {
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

/**
 * Sprawdza aktywny dostęp w transakcji zapisu pod współdzieloną blokadą (firma, produkt), żeby zakończenie dostępu
 * nie wcisnęło się między sprawdzenie a zapis zdarzenia albo wpisu audytu.
 */
export async function hasActiveEntitlementForWrite(
  tx: Tx,
  organizationId: string,
  productId: string,
  now: Date,
): Promise<boolean> {
  await lockEntitlementShared(tx, organizationId, productId);
  return hasActiveEntitlement(tx, productId, now);
}

function noAccess(): ProductEventsError {
  return new ProductEventsError(
    403,
    "PERMISSION_DENIED",
    "Firma nie ma aktywnego dostępu do tego produktu, więc produkt nie może publikować jej zdarzeń",
  );
}

function conflict(eventId: string): ProductEventsError {
  return new ProductEventsError(409, "CONFLICT", `Zdarzenie ${eventId} zostało już zapisane z inną treścią`);
}

/**
 * Zdarzenie skierowane musi mieć dokładnie tych odbiorców, których ma jego typ w bibliotece, bo inaczej dane trafiłyby
 * do złej aplikacji. Core sprawdza też same dane: dzięki temu np. koszt pracy grupy mniejszej niż trzy osoby nie
 * przejdzie nawet przy błędzie w produkcie. Typ, którego biblioteka nie zna, nie może mieć odbiorców.
 */
function directedEventProblem(event: PublishProductEventInput): { field: string; message: string } | null {
  const recipients = directedEventRecipients(event.type);
  if (!sameRecipients(event.recipients, recipients)) {
    return {
      field: "recipients",
      message: recipients
        ? `To zdarzenie musi być skierowane do: ${recipients.join(", ")}`
        : "Ten typ zdarzenia nie ma odbiorców w bibliotece zdarzeń",
    };
  }
  if (!recipients) return null;
  const definition = findProductEvent(event.type, event.version);
  if (!definition) return { field: "version", message: "Core nie zna tej wersji zdarzenia skierowanego" };
  // Bez szczegółów błędu, żeby treść danych nie trafiła do odpowiedzi ani logów
  if (!definition.dataSchema.safeParse(event.data).success) {
    return { field: "data", message: "Dane nie zgadzają się ze schematem zdarzenia" };
  }
  return null;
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
    recipients: string[];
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
    // Zdarzenie bez odbiorców ma w bazie NULL, a Prisma oddaje pustą listę
    sameRecipients(existing.recipients, event.recipients ?? []) &&
    isDeepStrictEqual(existing.payload, event.data)
  );
}

/**
 * Zapisuje zdarzenia produktu. Najpierw sprawdza wszystkie (prefiks typu, odbiorcy, dostęp każdej firmy), dopiero potem
 * zapisuje je po kolei w transakcjach firm (RLS wymaga kontekstu firmy przy zapisie do `outbox_events`). Transakcja
 * firmy sprawdza dostęp jeszcze raz pod blokadą; jeśli dostęp skończy się w trakcie paczki, wcześniejsze firmy są
 * już zapisane, a ponowienie całej paczki policzy je jako duplikaty.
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
    const problem = directedEventProblem(event);
    if (problem) {
      throw new ProductEventsError(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: `events.${index}.${problem.field}`, message: problem.message },
      ]);
    }
  }

  const byOrganization = new Map<string, PublishProductEventInput[]>();
  for (const event of input.events) {
    const list = byOrganization.get(event.organizationId) ?? [];
    list.push(event);
    byOrganization.set(event.organizationId, list);
  }

  // Cała paczka odpada, zanim cokolwiek zapiszemy, gdy któraś firma nie ma dostępu
  for (const organizationId of byOrganization.keys()) {
    const active = await withOrganization(db, organizationId, (tx) =>
      hasActiveEntitlement(tx, input.productId, input.now),
    );
    if (!active) throw noAccess();
  }

  let accepted = 0;
  let duplicates = 0;
  for (const [organizationId, events] of byOrganization) {
    await withOrganization(db, organizationId, async (tx) => {
      if (!(await hasActiveEntitlementForWrite(tx, organizationId, input.productId, input.now))) {
        throw noAccess();
      }
      for (const event of events) {
        // ON CONFLICT DO NOTHING: równoległa wysyłka tego samego `id` czeka na tamtą transakcję zamiast kończyć się
        // błędem unikalności, a potem porównujemy treść z zapisanym zdarzeniem
        const { count } = await tx.outboxEvent.createMany({
          data: [
            {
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
              ...(event.recipients ? { recipients: event.recipients } : {}),
            },
          ],
          skipDuplicates: true,
        });
        if (count === 1) {
          accepted++;
          continue;
        }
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
            recipients: true,
          },
        });
        // Brak wiersza mimo konfliktu: identyfikator zajęty w innej firmie (niewidoczny przez RLS)
        if (!existing || !sameEvent(existing, event, input.productKey)) throw conflict(event.id);
        duplicates++;
      }
    });
  }

  return { accepted, duplicates };
}
