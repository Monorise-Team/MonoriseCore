import type { Prisma } from "./generated/prisma/client.js";
import type { OperatorEventSource } from "./generated/prisma/enums.js";

/** Rodzaje wpisów w dzienniku kont operatorów (ADR-0025). */
export const OPERATOR_EVENTS = [
  "operator.created",
  "operator.invited",
  "operator.enabled",
  "operator.disabled",
  "operator.key_added",
  "operator.key_removed",
  "operator.keys_reset",
  "operator.signed_in",
  "operator.sign_in_refused",
] as const;
export type OperatorEventType = (typeof OPERATOR_EVENTS)[number];

/** Skąd przyszło żądanie; polecenia w terminalu nie mają adresu ani przeglądarki. */
export interface RequestInfo {
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Klient bazy albo transakcja. */
export type OperatorTx = Prisma.TransactionClient;

export async function recordOperatorEvent(
  tx: OperatorTx,
  event: {
    operatorId: string;
    source: OperatorEventSource;
    type: OperatorEventType;
    detail?: string | null;
    request?: RequestInfo;
  },
): Promise<void> {
  await tx.operatorEvent.create({
    data: {
      operatorId: event.operatorId,
      source: event.source,
      type: event.type,
      detail: event.detail ?? null,
      ipAddress: event.request?.ipAddress?.slice(0, 200) ?? null,
      userAgent: event.request?.userAgent?.slice(0, 400) ?? null,
    },
  });
}
