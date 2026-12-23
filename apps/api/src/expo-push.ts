/**
 * Jedyne miejsce rozmowy z Expo Push Service (ADR-0124). Klucz `CORE_EXPO_ACCESS_TOKEN` zna tylko Core.
 * Expo wpisuje identyfikatory telefonów do swoich komunikatów, więc dalej idą wyłącznie kody błędów.
 */

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push";
/** Najwięcej powiadomień w jednym żądaniu; wszystkie muszą dotyczyć jednej aplikacji. */
export const EXPO_MESSAGES_PER_REQUEST = 100;
/** Najwięcej potwierdzeń w jednym żądaniu. */
export const EXPO_RECEIPTS_PER_REQUEST = 1000;
export const EXPO_REQUEST_TIMEOUT_MS = 20_000;

/** Expo nie zna już telefonu (np. aplikacja odinstalowana): nie wolno więcej do niego wysyłać. */
export const DEVICE_NOT_REGISTERED = "DeviceNotRegistered";
/** Expo prosi, żeby wysyłać wolniej do tego telefonu. */
export const MESSAGE_RATE_EXCEEDED = "MessageRateExceeded";

export interface ExpoPushMessage {
  to: string;
  body: string;
  data: { path: string };
  sound: "default";
  priority: "high";
  /** Kanał Androida, który tworzy aplikacja (`PUSH_CHANNEL_ID` w `@monorise-team/mobile/push`); iPhone go pomija. */
  channelId: "default";
  /** Po ilu sekundach system nie pokaże już powiadomienia na telefonie, który był wyłączony. */
  ttl: number;
  /** Ten sam klucz w ponowieniu zastępuje powiadomienie, zamiast pokazać je drugi raz (iPhone i Android). */
  collapseId: string;
  tag: string;
}

export type ExpoPushTicket = { status: "ok"; id: string } | { status: "error"; code: string };
export type ExpoPushReceipt = { status: "ok" } | { status: "error"; code: string };

/**
 * `unavailable`: Expo nie odpowiada, ogranicza ruch albo nie przyjmuje klucza, więc warto ponowić.
 * `rejected`: żądanie jest błędne i takie samo nie przejdzie.
 */
export class ExpoPushError extends Error {
  constructor(
    readonly kind: "unavailable" | "rejected",
    readonly code: string,
  ) {
    super(`Expo Push Service: ${code}`);
    this.name = "ExpoPushError";
  }
}

export interface ExpoPushClient {
  /** Wyniki są w kolejności powiadomień. */
  send(messages: ExpoPushMessage[], signal?: AbortSignal): Promise<ExpoPushTicket[]>;
  /** Potwierdzenia według numerów; brakujących Expo jeszcze nie ma. */
  receipts(ticketIds: string[], signal?: AbortSignal): Promise<Map<string, ExpoPushReceipt>>;
}

export interface ExpoPushClientOptions {
  accessToken: string;
  /** Tylko dla testów na atrapie. */
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
}

/** Klucz Expo z otoczenia; bez niego wysyłka push jest wyłączona. */
export function resolveExpoAccessToken(raw: string | undefined): string | null {
  const token = raw?.trim();
  if (!token) return null;
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new Error("Nieprawidłowa wartość CORE_EXPO_ACCESS_TOKEN: klucz ma niedozwolone znaki");
  }
  return token;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toCode = (value: unknown): string =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : "UNKNOWN";

function readError(entry: Record<string, unknown>): { status: "error"; code: string } {
  return { status: "error", code: toCode(isRecord(entry.details) ? entry.details.error : undefined) };
}

function readTicket(entry: unknown): ExpoPushTicket {
  if (isRecord(entry)) {
    if (entry.status === "ok" && typeof entry.id === "string" && entry.id.length >= 1 && entry.id.length <= 100) {
      return { status: "ok", id: entry.id };
    }
    if (entry.status === "error") return readError(entry);
  }
  throw new ExpoPushError("unavailable", "INVALID_RESPONSE");
}

function requestFailure(status: number, body: unknown): ExpoPushError {
  const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];
  const first: unknown = errors[0];
  const code = isRecord(first) && first.code !== undefined ? toCode(first.code) : `HTTP_${status}`;
  const retryable =
    status >= 500 || [401, 403, 408, 429].includes(status) || code === "UNAUTHORIZED" || code === "TOO_MANY_REQUESTS";
  return new ExpoPushError(retryable ? "unavailable" : "rejected", code);
}

export function createExpoPushClient({
  accessToken,
  baseUrl = EXPO_PUSH_URL,
  timeoutMs = EXPO_REQUEST_TIMEOUT_MS,
}: ExpoPushClientOptions): ExpoPushClient {
  async function post(path: string, payload: unknown, signal: AbortSignal | undefined): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let status: number;
    let text: string;
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        // Klucz nie może pójść pod inny adres
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      const timedOut = error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name);
      throw new ExpoPushError("unavailable", timedOut ? "TIMEOUT" : "NETWORK_ERROR");
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (status !== 200 || (isRecord(body) && body.data === undefined && Array.isArray(body.errors))) {
      throw requestFailure(status, body);
    }
    return isRecord(body) ? body.data : undefined;
  }

  return {
    async send(messages, signal) {
      const data = await post("/send", messages, signal);
      if (!Array.isArray(data) || data.length !== messages.length) {
        throw new ExpoPushError("unavailable", "INVALID_RESPONSE");
      }
      return data.map(readTicket);
    },
    async receipts(ticketIds, signal) {
      const data = await post("/getReceipts", { ids: ticketIds }, signal);
      if (!isRecord(data)) throw new ExpoPushError("unavailable", "INVALID_RESPONSE");
      const receipts = new Map<string, ExpoPushReceipt>();
      for (const id of ticketIds) {
        const entry = Object.hasOwn(data, id) ? data[id] : undefined;
        if (!isRecord(entry)) continue;
        if (entry.status === "ok") receipts.set(id, { status: "ok" });
        else if (entry.status === "error") receipts.set(id, readError(entry));
      }
      return receipts;
    },
  };
}
