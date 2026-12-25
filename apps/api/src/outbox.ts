import type { Prisma, Tx } from "@core/db";
import {
  organizationPermissionsChanged,
  toOutboxRecord,
  type AnyEventDefinition,
  type EventEnvelope,
} from "@monorise-team/events";
import type { z } from "zod";

/** Zasób w zdarzeniu Core (ADR-0105): typ, identyfikator i wersja rosnąca przy każdym zdarzeniu tego zasobu. */
export interface CoreEventTarget {
  organizationId: string;
  resourceType: "organization" | "unit" | "employee" | "account" | "data_export" | "data_request" | "invoice";
  resourceId: string;
  resourceVersion: number;
}

/**
 * Zapisuje zdarzenie Core w `outbox_events` w bieżącej transakcji (ten sam zapis co zmiana, ADR-0045, ADR-0105).
 * `data` przechodzi przez schemat zdarzenia, więc niedozwolone pola (np. dane osobowe) kończą się błędem.
 */
export async function emitCoreEvent<TDefinition extends AnyEventDefinition>(
  tx: Tx,
  definition: TDefinition,
  target: CoreEventTarget,
  data: z.input<TDefinition["dataSchema"]>,
): Promise<void> {
  const envelope = definition.create({
    source: "core",
    organizationId: target.organizationId,
    resourceType: target.resourceType,
    resourceId: target.resourceId,
    resourceVersion: target.resourceVersion,
    data,
  });
  const record = toOutboxRecord(envelope as EventEnvelope);
  await tx.outboxEvent.create({
    data: {
      id: record.id,
      organizationId: record.organizationId,
      source: "core",
      type: record.type,
      version: record.version,
      resourceType: record.resourceType,
      resourceId: record.resourceId,
      resourceVersion: record.resourceVersion,
      payload: record.payload as Prisma.InputJsonValue,
      occurredAt: record.occurredAt,
      publishedAt: record.publishedAt,
    },
  });
}

export interface PermissionsChangedInput {
  organizationId: string;
  accountId: string;
  authzRevision: number;
}

export interface BumpedAccountRevision {
  accountId: string;
  authzRevision: number;
}

/**
 * Buduje rekord `OutboxEvent` ze zdarzeniem `organization.permissions.changed` przez `@monorise-team/events`.
 * `resourceType = "account"`, `resourceId = accountId`, a `resourceVersion` i `data.authzRevision` niosą nową rewizję.
 */
export function buildPermissionsChangedRecord(input: PermissionsChangedInput): Prisma.OutboxEventUncheckedCreateInput {
  const envelope = organizationPermissionsChanged.create({
    source: "core",
    organizationId: input.organizationId,
    resourceType: "account",
    resourceId: input.accountId,
    resourceVersion: input.authzRevision,
    data: { authzRevision: input.authzRevision },
  });
  const record = toOutboxRecord(envelope);
  return {
    id: record.id,
    organizationId: record.organizationId,
    type: record.type,
    version: record.version,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    resourceVersion: record.resourceVersion,
    payload: record.payload as Prisma.InputJsonValue,
    occurredAt: record.occurredAt,
    publishedAt: record.publishedAt,
  };
}

/**
 * Zapisuje zdarzenie `organization.permissions.changed` w tabeli `outbox_events`
 * w tej samej transakcji co zmiana uprawnień (ADR-0045).
 */
export async function emitPermissionsChanged(tx: Tx, input: PermissionsChangedInput): Promise<void> {
  await tx.outboxEvent.create({ data: buildPermissionsChangedRecord(input) });
}

/**
 * Podbija `accounts.authzRevision` wszystkim kontom spełniającym `where` w bieżącej transakcji firmy
 * i zapisuje po jednym zdarzeniu `organization.permissions.changed` w `outbox_events` dla każdego zmienionego konta.
 */
export async function bumpAuthzRevisions(
  tx: Tx,
  organizationId: string,
  where: Prisma.AccountWhereInput,
): Promise<BumpedAccountRevision[]> {
  const updated = await tx.account.updateManyAndReturn({
    where,
    data: { authzRevision: { increment: 1 } },
    select: { id: true, authzRevision: true },
  });
  if (updated.length === 0) return [];

  const records = updated.map((account) =>
    buildPermissionsChangedRecord({
      organizationId,
      accountId: account.id,
      authzRevision: account.authzRevision,
    }),
  );

  if (records.length === 1) {
    await tx.outboxEvent.create({ data: records[0]! });
  } else {
    await tx.outboxEvent.createMany({ data: records });
  }

  return updated.map((account) => ({ accountId: account.id, authzRevision: account.authzRevision }));
}
