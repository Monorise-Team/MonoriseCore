import {
  claimPushJobs,
  claimPushReceipts,
  withOrganization,
  type ClaimedPushJob,
  type PrismaClient,
  type Tx,
} from "@core/db";
import {
  DEVICE_NOT_REGISTERED,
  EXPO_MESSAGES_PER_REQUEST,
  EXPO_RECEIPTS_PER_REQUEST,
  ExpoPushError,
  MESSAGE_RATE_EXCEEDED,
  type ExpoPushClient,
  type ExpoPushMessage,
  type ExpoPushTicket,
} from "./expo-push.js";
import {
  isOrganizationBlockedForNotifications,
  isPushPreferenceEnabled,
  resolveNotificationDelivery,
} from "./notifications.js";
import { createWorkerLoop, startWorkerLoop, type WorkerLoop } from "./worker-loop.js";

export const DEFAULT_PUSH_OUTBOX_INTERVAL_MS = 1000;
/** Najdłuższy odstęp, który przyjmuje `setTimeout` w Node.js. */
export const MAX_PUSH_OUTBOX_INTERVAL_MS = 2_147_483_647;

/** Tyle najdłużej trwa wysłanie jednej porcji; reszta czeka na ponowienie. */
export const PUSH_SEND_DEADLINE_MS = 60_000;
/** Pełna porcja jednej firmy to kilkaset zapytań, więc domyślne 5 s transakcji mogłoby nie wystarczyć. */
const PUSH_TRANSACTION = { timeout: 20_000 };
/** Rezerwacja porcji: dłuższa niż sprawdzenie, wysłanie i zapis wyniku razem. */
export const PUSH_LEASE_MS = 120_000;
/** Najwięcej porcji w jednym przebiegu. */
export const PUSH_MAX_BATCHES_PER_TICK = 10;

/** Ponawiamy przez godzinę od zlecenia i rezygnujemy (ADR-0124); wpis i tak czeka w skrzynce produktu. */
export const PUSH_RETRY_WINDOW_MS = 60 * 60 * 1000;
export const PUSH_BACKOFF_BASE_MS = 10_000;
export const PUSH_BACKOFF_MAX_MS = 10 * 60 * 1000;

/** Telefon wyłączony dłużej niż dobę nie pokaże już starego powiadomienia. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/** Kiedy pytamy Expo o potwierdzenie, jak często ponawiamy pytanie i jak często sprawdzamy, czy jest o co pytać. */
export const PUSH_RECEIPT_DELAY_MS = 15 * 60 * 1000;
export const PUSH_RECEIPT_RETRY_MS = 30 * 60 * 1000;
export const PUSH_RECEIPTS_INTERVAL_MS = 60_000;

export interface PushDeliveryOptions {
  expo: ExpoPushClient;
  /** Tylko ta firma. Testy obsługują własne firmy, żeby równoległe pliki nie zabierały sobie zadań. */
  organizationId?: string | undefined;
  limit?: number | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

export interface PushDeliverySummary {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
  /** Telefony, których Expo już nie zna. */
  removedPhones: number;
}

/** Waliduje `CORE_PUSH_OUTBOX_INTERVAL_MS` przy starcie: brak to 1 s, `0` wyłącza proces, a błąd przerywa start. */
export function parsePushOutboxIntervalMs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PUSH_OUTBOX_INTERVAL_MS;
  const value = /^(0|[1-9][0-9]*)$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(value) || value > MAX_PUSH_OUTBOX_INTERVAL_MS) {
    throw new Error(
      `Nieprawidłowa wartość CORE_PUSH_OUTBOX_INTERVAL_MS="${raw}": wymagana liczba całkowita z zakresu 0..${MAX_PUSH_OUTBOX_INTERVAL_MS}`,
    );
  }
  return value;
}

/** Odstęp przed kolejną próbą: 10 s, 20 s, 40 s… do 10 minut. */
export function computePushBackoffMs(attempts: number): number {
  const exponent = Math.min(Math.max(0, attempts - 1), 20);
  return Math.min(PUSH_BACKOFF_MAX_MS, PUSH_BACKOFF_BASE_MS * 2 ** exponent);
}

type CancelReason = "NOT_AVAILABLE" | "NO_ACCESS" | "PREFERENCE_OFF" | "SIGNED_OUT";

type PushOutcome =
  | { type: "sent"; ticketId: string }
  | { type: "retry" | "failed"; code: string }
  | { type: "cancelled"; code: CancelReason }
  | { type: "phone_gone" };

interface PreparedPush {
  job: ClaimedPushJob;
  /** Każda aplikacja to osobny projekt Expo, a jedno żądanie nie może ich mieszać. */
  clientId: string;
  message: ExpoPushMessage;
}

interface SettledPush {
  job: ClaimedPushJob;
  outcome: PushOutcome;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/**
 * Czy osoba jest nadal zalogowana w tej aplikacji na telefonie (ważny token odświeżania). Odświeżenie logowania gasi
 * stary token i dopiero osobnym zapisem tworzy nowy, więc token wymieniony przed chwilą też się liczy.
 */
async function isSignedIn(tx: Tx, accountId: string, clientId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ live: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "auth"."oauth_refresh_tokens" r
      WHERE r."userId" = ${accountId}::uuid
        AND r."clientId" = ${clientId}::text
        AND r."expiresAt" > now()
        AND (r."revoked" IS NULL OR r."rotatedAt" > now() - interval '10 seconds')
    ) AS live`;
  return rows[0]?.live ?? false;
}

/**
 * Sprawdza zadania jednej firmy tuż przed wysłaniem: od zlecenia osoba mogła stracić dostęp, wyłączyć powiadomienia
 * albo się wylogować. Zwraca gotowe wiadomości i zadania, których już nie wysyłamy.
 */
async function preparePushJobs(
  tx: Tx,
  organizationId: string,
  jobs: ClaimedPushJob[],
): Promise<{ ready: PreparedPush[]; settled: SettledPush[] }> {
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const now = clock?.now ?? new Date();
  const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { status: true } });
  const rows = await tx.pushOutbox.findMany({
    where: { organizationId, id: { in: jobs.map(({ id }) => id) }, status: "PENDING" },
    select: {
      id: true,
      attempts: true,
      device: { select: { accountId: true, clientId: true, token: true } },
      notification: {
        select: { id: true, product: true, category: true, recipientAccountId: true, pushBody: true, pushPath: true },
      },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  // Jedno powiadomienie idzie na kilka telefonów tej samej osoby, więc dostęp i ustawienie sprawdzamy raz
  const recipientChecks = new Map<string, CancelReason | null>();
  const checkRecipient = async (notification: (typeof rows)[number]["notification"]): Promise<CancelReason | null> => {
    const known = recipientChecks.get(notification.id);
    if (known !== undefined) return known;
    const delivery = await resolveNotificationDelivery(tx, { ...notification, organizationId }, now);
    const reason = !delivery?.email
      ? "NO_ACCESS"
      : (await isPushPreferenceEnabled(tx, organizationId, notification.recipientAccountId, notification.category))
        ? null
        : "PREFERENCE_OFF";
    recipientChecks.set(notification.id, reason);
    return reason;
  };

  const ready: PreparedPush[] = [];
  const settled: SettledPush[] = [];
  for (const job of jobs) {
    const row = byId.get(job.id);
    // Telefon zniknął razem z wierszem albo zadanie przejęła już kolejna próba
    if (!row || row.attempts !== job.attempts) continue;
    const { device, notification } = row;
    const { pushBody, pushPath, recipientAccountId } = notification;
    if (job.expired) {
      settled.push({ job, outcome: { type: "failed", code: "EXPIRED" } });
      continue;
    }
    if (pushBody === null || pushPath === null || device.accountId !== recipientAccountId) {
      settled.push({ job, outcome: { type: "cancelled", code: "NOT_AVAILABLE" } });
      continue;
    }
    const blocked =
      !organization || isOrganizationBlockedForNotifications(organization.status)
        ? "NO_ACCESS"
        : ((await checkRecipient(notification)) ??
          ((await isSignedIn(tx, device.accountId, device.clientId)) ? null : "SIGNED_OUT"));
    if (blocked) {
      settled.push({ job, outcome: { type: "cancelled", code: blocked } });
      continue;
    }
    ready.push({
      job,
      clientId: device.clientId,
      message: {
        to: device.token,
        body: pushBody,
        data: { path: pushPath },
        sound: "default",
        priority: "high",
        channelId: "default",
        ttl: PUSH_TTL_SECONDS,
        collapseId: notification.id,
        tag: notification.id,
      },
    });
  }
  return { ready, settled };
}

/**
 * Wysyła powiadomienia jednej aplikacji. Gdy Expo odrzuca całe żądanie, dzieli je na pół, żeby jedno błędne
 * powiadomienie nie zatrzymało pozostałych.
 */
async function sendMessages(
  expo: ExpoPushClient,
  messages: ExpoPushMessage[],
  signal: AbortSignal,
): Promise<(ExpoPushTicket | ExpoPushError)[]> {
  try {
    return await expo.send(messages, signal);
  } catch (error) {
    if (!(error instanceof ExpoPushError)) throw error;
    if (error.kind !== "rejected" || messages.length === 1) return messages.map(() => error);
    const middle = Math.ceil(messages.length / 2);
    return [
      ...(await sendMessages(expo, messages.slice(0, middle), signal)),
      ...(await sendMessages(expo, messages.slice(middle), signal)),
    ];
  }
}

function toOutcome(result: ExpoPushTicket | ExpoPushError): PushOutcome {
  if (result instanceof ExpoPushError) {
    return { type: result.kind === "unavailable" ? "retry" : "failed", code: result.code };
  }
  if (result.status === "ok") return { type: "sent", ticketId: result.id };
  if (result.code === DEVICE_NOT_REGISTERED) return { type: "phone_gone" };
  return { type: result.code === MESSAGE_RATE_EXCEEDED ? "retry" : "failed", code: result.code };
}

/**
 * Usuwa telefon, którego Expo już nie zna, razem z jego kolejką. Zostawia go, gdy aplikacja zdążyła zapisać się na
 * nowo po tej próbie. Zwraca, czy telefon zniknął.
 */
async function removeUnknownPhone(tx: Tx, organizationId: string, jobId: string): Promise<boolean> {
  const removed = await tx.$executeRaw`
    DELETE FROM "public"."push_devices" d
    USING "public"."push_outbox" p
    WHERE p."organizationId" = ${organizationId}::uuid
      AND p."id" = ${jobId}::uuid
      AND d."organizationId" = p."organizationId"
      AND d."id" = p."deviceId"
      AND d."lastSeenAt" <= p."lastAttemptAt"`;
  return removed > 0;
}

/** Zapisuje wynik próby. Numer próby pilnuje, żeby spóźniona odpowiedź nie nadpisała nowszej. */
async function settlePushJob(
  tx: Tx,
  { job, outcome }: SettledPush,
): Promise<Exclude<keyof PushDeliverySummary, "claimed"> | null> {
  const where = { organizationId: job.organizationId, id: job.id, status: "PENDING" as const, attempts: job.attempts };
  switch (outcome.type) {
    case "phone_gone": {
      const current = await tx.pushOutbox.count({ where });
      if (current === 0) return null;
      if (await removeUnknownPhone(tx, job.organizationId, job.id)) return "removedPhones";
      return settlePushJob(tx, { job, outcome: { type: "failed", code: DEVICE_NOT_REGISTERED } });
    }
    case "sent": {
      const updated = await tx.$executeRaw`
        UPDATE "public"."push_outbox"
        SET "status" = 'SENT', "sentAt" = now(), "lockedUntil" = NULL, "lastError" = NULL, "updatedAt" = now(),
            "ticketId" = ${outcome.ticketId}::text,
            "receiptCheckAt" = now() + (${PUSH_RECEIPT_DELAY_MS}::integer * interval '1 millisecond')
        WHERE "organizationId" = ${job.organizationId}::uuid AND "id" = ${job.id}::uuid
          AND "status" = 'PENDING' AND "attempts" = ${job.attempts}::integer`;
      return updated > 0 ? "sent" : null;
    }
    case "retry": {
      // Następna próba musi zmieścić się w godzinie od zlecenia
      const rows = await tx.$queryRaw<{ retried: boolean }[]>`
        UPDATE "public"."push_outbox" p
        SET "status" = (CASE WHEN next."inWindow" THEN 'PENDING' ELSE 'FAILED' END)::"public"."PushStatus",
            "failedAt" = CASE WHEN next."inWindow" THEN NULL ELSE now() END,
            "nextAttemptAt" = next."at", "lockedUntil" = NULL, "lastError" = ${outcome.code}::text, "updatedAt" = now()
        FROM (
          SELECT q."id", attempt."at",
                 attempt."at" < q."createdAt" + (${PUSH_RETRY_WINDOW_MS}::integer * interval '1 millisecond') AS "inWindow"
          FROM "public"."push_outbox" q,
               LATERAL (SELECT now() + (${computePushBackoffMs(job.attempts)}::integer * interval '1 millisecond') AS "at") attempt
          WHERE q."organizationId" = ${job.organizationId}::uuid AND q."id" = ${job.id}::uuid
        ) next
        WHERE p."organizationId" = ${job.organizationId}::uuid AND p."id" = next."id"
          AND p."status" = 'PENDING' AND p."attempts" = ${job.attempts}::integer
        RETURNING next."inWindow" AS retried`;
      if (rows.length === 0) return null;
      return rows[0]!.retried ? "retried" : "failed";
    }
    case "failed":
    case "cancelled": {
      const failed = outcome.type === "failed";
      const updated = await tx.$executeRaw`
        UPDATE "public"."push_outbox"
        SET "status" = ${failed ? "FAILED" : "CANCELLED"}::"public"."PushStatus",
            "failedAt" = CASE WHEN ${failed}::boolean THEN now() END,
            "lockedUntil" = NULL, "lastError" = ${outcome.code}::text, "updatedAt" = now()
        WHERE "organizationId" = ${job.organizationId}::uuid AND "id" = ${job.id}::uuid
          AND "status" = 'PENDING' AND "attempts" = ${job.attempts}::integer`;
      return updated > 0 ? outcome.type : null;
    }
  }
}

/** Zapis w jednej firmie; najpierw znikają telefony, tak jak przy wylogowaniu, żeby oba zapisy się nie zakleszczyły. */
async function settlePushJobs(
  db: PrismaClient,
  settled: SettledPush[],
  summary: PushDeliverySummary,
  onError: ((error: unknown) => void) | undefined,
): Promise<void> {
  for (const [organizationId, items] of groupBy(settled, ({ job }) => job.organizationId)) {
    const ordered = [...items].sort(
      (a, b) => Number(b.outcome.type === "phone_gone") - Number(a.outcome.type === "phone_gone"),
    );
    try {
      const results = await withOrganization(
        db,
        organizationId,
        async (tx) => {
          const done: Awaited<ReturnType<typeof settlePushJob>>[] = [];
          for (const item of ordered) done.push(await settlePushJob(tx, item));
          return done;
        },
        PUSH_TRANSACTION,
      );
      for (const result of results) if (result) summary[result] += 1;
    } catch (error) {
      onError?.(error);
    }
  }
}

/** Zgłasza kłopoty z Expo raz na porcję; zniknięcie telefonu to zwykła sprawa, a nie błąd. */
function reportExpoProblems(outcomes: PushOutcome[], onError: ((error: unknown) => void) | undefined): void {
  const problems = new Map<string, ExpoPushError>();
  for (const outcome of outcomes) {
    if (outcome.type !== "retry" && outcome.type !== "failed") continue;
    problems.set(outcome.code, new ExpoPushError(outcome.type === "retry" ? "unavailable" : "rejected", outcome.code));
  }
  for (const problem of problems.values()) onError?.(problem);
}

/** Rezerwuje jedną porcję, sprawdza ją firma po firmie, wysyła osobno dla każdej aplikacji i zapisuje wyniki. */
export async function deliverPendingPush(
  db: PrismaClient,
  { expo, organizationId, limit = EXPO_MESSAGES_PER_REQUEST, onError }: PushDeliveryOptions,
): Promise<PushDeliverySummary> {
  const jobs = await claimPushJobs(db, { limit, leaseMs: PUSH_LEASE_MS, organizationId });
  const summary: PushDeliverySummary = {
    claimed: jobs.length,
    sent: 0,
    retried: 0,
    failed: 0,
    cancelled: 0,
    removedPhones: 0,
  };
  if (jobs.length === 0) return summary;

  const ready: PreparedPush[] = [];
  const settled: SettledPush[] = [];
  for (const [id, organizationJobs] of groupBy(jobs, (job) => job.organizationId)) {
    try {
      const prepared = await withOrganization(
        db,
        id,
        (tx) => preparePushJobs(tx, id, organizationJobs),
        PUSH_TRANSACTION,
      );
      ready.push(...prepared.ready);
      settled.push(...prepared.settled);
    } catch (error) {
      // Zadania tej firmy wrócą po końcu rezerwacji, a pozostałe firmy nie czekają
      onError?.(error);
    }
  }

  const signal = AbortSignal.timeout(PUSH_SEND_DEADLINE_MS);
  const sent = await Promise.all(
    [...groupBy(ready, ({ clientId }) => clientId).values()].map(async (group): Promise<SettledPush[]> => {
      const results = await sendMessages(
        expo,
        group.map(({ message }) => message),
        signal,
      );
      return group.map(({ job }, index) => ({ job, outcome: toOutcome(results[index]!) }));
    }),
  );
  reportExpoProblems(
    sent.flat().map(({ outcome }) => outcome),
    onError,
  );
  await settlePushJobs(db, [...settled, ...sent.flat()], summary, onError);
  return summary;
}

export interface PushReceiptsSummary {
  claimed: number;
  delivered: number;
  failed: number;
  removedPhones: number;
}

/**
 * Pyta Expo, czy Apple i Google przyjęły wysłane powiadomienia. Stąd wiadomo, że aplikacja zniknęła z telefonu albo
 * że klucze Apple lub Google są nieważne. Nieudanego powiadomienia nie ponawiamy, bo minął co najmniej kwadrans.
 */
export async function checkPushReceipts(
  db: PrismaClient,
  { expo, organizationId, limit = EXPO_RECEIPTS_PER_REQUEST, onError }: PushDeliveryOptions,
): Promise<PushReceiptsSummary> {
  const claimed = await claimPushReceipts(db, { limit, retryMs: PUSH_RECEIPT_RETRY_MS, organizationId });
  const summary: PushReceiptsSummary = { claimed: claimed.length, delivered: 0, failed: 0, removedPhones: 0 };
  if (claimed.length === 0) return summary;

  const receipts = await expo.receipts(claimed.map(({ ticketId }) => ticketId));
  const problems: PushOutcome[] = [];
  for (const [id, rows] of groupBy(claimed, (row) => row.organizationId)) {
    try {
      await withOrganization(db, id, async (tx) => {
        const answered = rows.flatMap((row) => {
          const receipt = receipts.get(row.ticketId);
          return receipt ? [{ ...row, code: receipt.status === "ok" ? null : receipt.code }] : [];
        });
        // Najpierw telefony, tak jak w `settlePushJobs`
        for (const row of answered.filter(({ code }) => code === DEVICE_NOT_REGISTERED)) {
          if (await removeUnknownPhone(tx, id, row.id)) summary.removedPhones += 1;
        }
        const close = { ticketId: null, receiptCheckAt: null };
        const deliveredIds = answered.filter(({ code }) => code === null).map((row) => row.id);
        const delivered = await tx.pushOutbox.updateMany({
          where: { organizationId: id, id: { in: deliveredIds }, status: "SENT" },
          data: close,
        });
        summary.delivered += delivered.count;
        for (const { id: jobId, code } of answered) {
          if (code === null) continue;
          const failed = await tx.$executeRaw`
            UPDATE "public"."push_outbox"
            SET "status" = 'FAILED', "sentAt" = NULL, "failedAt" = now(), "lastError" = ${code}::text,
                "ticketId" = NULL, "receiptCheckAt" = NULL, "updatedAt" = now()
            WHERE "organizationId" = ${id}::uuid AND "id" = ${jobId}::uuid AND "status" = 'SENT'`;
          summary.failed += failed;
          if (failed > 0 && code !== DEVICE_NOT_REGISTERED) problems.push({ type: "failed", code });
        }
      });
    } catch (error) {
      onError?.(error);
    }
  }
  reportExpoProblems(problems, onError);
  return summary;
}

export interface PushOutboxWorkerOptions extends Omit<PushDeliveryOptions, "limit"> {
  db: PrismaClient;
  intervalMs: number;
  receiptsIntervalMs?: number | undefined;
}

/** Proces w tle osobny od poczty: awaria Expo nie zatrzyma e-maili (ADR-0124). */
export function startPushOutboxWorker({
  db,
  intervalMs,
  receiptsIntervalMs = PUSH_RECEIPTS_INTERVAL_MS,
  ...options
}: PushOutboxWorkerOptions): WorkerLoop {
  let stopped = false;
  const sending = createWorkerLoop({
    intervalMs,
    onError: options.onError,
    run: async () => {
      for (let batch = 0; batch < PUSH_MAX_BATCHES_PER_TICK && !stopped; batch += 1) {
        const { claimed, retried } = await deliverPendingPush(db, options);
        if (claimed < EXPO_MESSAGES_PER_REQUEST || retried > 0) return;
      }
    },
  });
  const stopReceipts = startWorkerLoop({
    intervalMs: receiptsIntervalMs,
    onError: options.onError,
    run: async () => {
      for (let batch = 0; batch < PUSH_MAX_BATCHES_PER_TICK && !stopped; batch += 1) {
        const { claimed } = await checkPushReceipts(db, options);
        if (claimed < EXPO_RECEIPTS_PER_REQUEST) return;
      }
    },
  });
  return {
    wake: sending.wake,
    stop: async () => {
      stopped = true;
      await Promise.all([sending.stop(), stopReceipts()]);
    },
  };
}
