import type { PushDevice, RegisterPushDevice } from "@core/contracts";
import {
  cleanupPushOutbox,
  cleanupUnusedPushDevices,
  isPhoneOAuthClient,
  releasePushDevice,
  uuidv7,
  type PrismaClient,
  type PushPlatform,
  type Tx,
} from "@core/db";
import { ApiFailure } from "./http.js";
import { startWorkerLoop } from "./worker-loop.js";

/** Ile telefonów jednej osoby pamiętamy w jednej aplikacji; przy kolejnym znika najdawniej używany. */
export const MAX_PUSH_DEVICES_PER_APP = 10;
/** Ile telefonów albo wpisów kolejki usuwamy w jednej transakcji. */
export const PUSH_CLEANUP_BATCH_SIZE = 1000;

export interface PushDeviceCaller {
  organizationId: string;
  accountId: string;
  /** Aplikacja z pola `azp` tokenu. */
  clientId: string | null;
  /** Kiedy wydano token (`iat`, sekundy od 1970). */
  tokenIssuedAt: number;
}

interface PushDeviceRow {
  id: string;
  platform: PushPlatform;
  createdAt: Date;
  lastSeenAt: Date;
}

function serializePushDevice(row: PushDeviceRow): PushDevice {
  return {
    id: row.id,
    platform: row.platform,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

/**
 * Sprawdza, czy logowanie, z którego pochodzi token, nadal trwa. Token dostępu działa jeszcze do 5 minut po resecie
 * hasła albo wyłączeniu konta, więc bez tego cudzy telefon zapisałby się na nowo. Logowanie nowsze niż token się
 * nie liczy. `FOR KEY SHARE` każe `revokeUserAuthTokens` poczekać na ten zapis i potem usunąć także ten telefon.
 */
async function requireLiveSignIn(tx: Tx, who: PushDeviceCaller, clientId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT r."id"
    FROM "auth"."oauth_refresh_tokens" r
    WHERE r."userId" = ${who.accountId}::uuid
      AND r."clientId" = ${clientId}::text
      AND r."revoked" IS NULL
      AND r."expiresAt" > now()
      AND coalesce(r."authTime", r."createdAt") < to_timestamp(${who.tokenIssuedAt}::double precision + 1)
    ORDER BY r."createdAt" DESC
    LIMIT 1
    FOR KEY SHARE`;
  if (rows.length === 0) {
    throw new ApiFailure(401, "UNAUTHENTICATED", "Logowanie na tym telefonie wygasło");
  }
}

/**
 * Zapisuje albo odświeża telefon osoby (ADR-0124). Osoba, firma i aplikacja pochodzą z tokenu. Telefon zapisany
 * wcześniej na inną osobę, także z innej firmy, przechodzi na tę, która się na nim zalogowała.
 */
export async function registerPushDevice(
  tx: Tx,
  who: PushDeviceCaller,
  input: RegisterPushDevice,
): Promise<PushDevice> {
  const { clientId } = who;
  if (!clientId || !(await isPhoneOAuthClient(tx, clientId))) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Telefon może zapisać tylko aplikacja na telefon");
  }
  await requireLiveSignIn(tx, who, clientId);
  await releasePushDevice(tx, input.token, who.accountId);

  // Zegar bazy, bo według niego `push_devices_cleanup` liczy 30 dni
  const rows = await tx.$queryRaw<PushDeviceRow[]>`
    INSERT INTO "public"."push_devices"
      ("id", "organizationId", "accountId", "clientId", "platform", "token", "createdAt", "lastSeenAt")
    VALUES (
      ${uuidv7()}::uuid,
      ${who.organizationId}::uuid,
      ${who.accountId}::uuid,
      ${clientId}::text,
      ${input.platform}::"public"."PushPlatform",
      ${input.token}::text,
      now(),
      now()
    )
    ON CONFLICT ("token") DO UPDATE
    SET "clientId" = EXCLUDED."clientId", "platform" = EXCLUDED."platform", "lastSeenAt" = now()
    RETURNING "id", "platform", "createdAt", "lastSeenAt"`;
  const device = rows[0]!;

  const surplus = await tx.pushDevice.findMany({
    where: { accountId: who.accountId, clientId, id: { not: device.id } },
    orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }],
    skip: MAX_PUSH_DEVICES_PER_APP - 1,
    select: { id: true },
  });
  if (surplus.length > 0) {
    await tx.pushDevice.deleteMany({ where: { id: { in: surplus.map(({ id }) => id) } } });
  }
  return serializePushDevice(device);
}

/** Usuwa telefon przy wylogowaniu; cudzy i nieistniejący telefon dają tę samą odpowiedź. */
export async function removePushDevice(tx: Tx, who: PushDeviceCaller, deviceId: string): Promise<void> {
  const { count } = await tx.pushDevice.deleteMany({ where: { id: deviceId, accountId: who.accountId } });
  if (count === 0) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono telefonu");
}

/**
 * Usuwa w porcjach telefony bez otwarcia aplikacji od 30 dni i tak samo stare wpisy kolejki push; przerywa między
 * porcjami przy zamykaniu serwera.
 */
export async function cleanupOldPushData(
  db: PrismaClient,
  batchSize = PUSH_CLEANUP_BATCH_SIZE,
  shouldStop?: () => boolean,
): Promise<number> {
  let total = 0;
  for (const cleanup of [cleanupUnusedPushDevices, cleanupPushOutbox]) {
    let deleted = batchSize;
    while (deleted >= batchSize && !shouldStop?.()) {
      deleted = await cleanup(db, batchSize);
      total += deleted;
    }
  }
  return total;
}

/** Okresowe sprzątanie telefonów i kolejki push w procesie Core API, także przy wyłączonej wysyłce. */
export function startPushCleanup(options: {
  db: PrismaClient;
  intervalMs: number;
  onError?: (error: unknown) => void;
}): () => Promise<void> {
  let stopped = false;
  const stop = startWorkerLoop({
    intervalMs: options.intervalMs,
    run: () => cleanupOldPushData(options.db, PUSH_CLEANUP_BATCH_SIZE, () => stopped),
    onError: options.onError,
  });
  return async () => {
    stopped = true;
    await stop();
  };
}
