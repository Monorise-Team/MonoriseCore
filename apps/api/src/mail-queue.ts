import type { MailStatus, Tx } from "@core/db";

export interface PendingMailJobInput {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: "INVITATION" | "NOTIFICATION";
  readonly invitationId?: string | undefined;
  readonly notificationId?: string | undefined;
}

export interface InsertedMailJob {
  id: string;
  status: MailStatus;
  attempts: number;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
}

/**
 * Wstawia zadanie poczty `PENDING`, gotowe do wysyłki według zegara bazy (`now()`), a nie aplikacji.
 *
 * Prisma wypełnia `@default(now())` zegarem aplikacji. Pobieranie zadań porównuje `nextAttemptAt` z `now()`
 * bazy, więc gdy zegar aplikacji wyprzedza zegar bazy choćby o milisekundę (np. baza w Dockerze), świeże zadanie
 * jest dla bazy jeszcze „w przyszłości” i czeka na kolejny obieg procesu w tle.
 */
export async function insertPendingMailJob(tx: Tx, input: PendingMailJobInput): Promise<InsertedMailJob> {
  const rows = await tx.$queryRaw<InsertedMailJob[]>`
    INSERT INTO "public"."mail_outbox"
      ("id", "organizationId", "kind", "invitationId", "notificationId", "status", "attempts", "nextAttemptAt",
       "createdAt", "updatedAt")
    VALUES (
      ${input.id}::uuid,
      ${input.organizationId}::uuid,
      ${input.kind}::"public"."MailKind",
      ${input.invitationId ?? null}::uuid,
      ${input.notificationId ?? null}::uuid,
      'PENDING'::"public"."MailStatus",
      0,
      now(),
      now(),
      now()
    )
    RETURNING "id", "status", "attempts", "lastAttemptAt", "sentAt"`;
  return rows[0]!;
}
