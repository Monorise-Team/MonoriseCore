import "server-only";
import type { Prisma, Tx } from "@core/db";
import { toOutboxRecord, type AnyEventDefinition, type EventEnvelope } from "@monorise-team/events";
import type { z } from "zod";

/** Zasób w zdarzeniu Core (ADR-0105): typ, identyfikator i wersja rosnąca przy każdym zdarzeniu tego zasobu. */
export interface CoreEventTarget {
  organizationId: string;
  resourceType: "organization" | "employee" | "account";
  resourceId: string;
  resourceVersion: number;
}

/**
 * Zapisuje zdarzenie Core w `outbox_events` w bieżącej transakcji (ten sam zapis co zmiana, ADR-0045, ADR-0105),
 * tak jak `emitCoreEvent` w `apps/api`. `data` przechodzi przez schemat zdarzenia z katalogu Core.
 */
export async function emitCoreEvent<TDefinition extends AnyEventDefinition>(
  tx: Tx,
  definition: TDefinition,
  target: CoreEventTarget,
  data: z.input<TDefinition["dataSchema"]>,
  occurredAt?: Date,
): Promise<void> {
  const envelope = definition.create({
    source: "core",
    organizationId: target.organizationId,
    resourceType: target.resourceType,
    resourceId: target.resourceId,
    resourceVersion: target.resourceVersion,
    ...(occurredAt ? { occurredAt } : {}),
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
