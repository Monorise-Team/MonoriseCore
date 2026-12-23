import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { uuidv7 } from "@core/db";
import type { ExpoPushMessage } from "../src/expo-push.js";

export const FAKE_EXPO_KEY = "expo-test-key";

interface Reply {
  status: number;
  body: unknown;
}

/** Odpowiedź błędu dla jednego powiadomienia; tak jak w Expo komunikat zawiera identyfikator telefonu. */
export const expoError = (code: string, token: string) => ({
  status: "error",
  message: `"${token}" is not a registered push notification recipient`,
  details: { error: code },
});

/** Błąd całego żądania. */
export const expoFailure = (status: number, code: string): Reply => ({
  status,
  body: { errors: [{ code, message: code }] },
});

async function readJson(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  return JSON.parse(text);
}

/** Atrapa Expo Push Service: prawdziwy serwer HTTP, który pilnuje klucza, limitu i jednej aplikacji w żądaniu. */
export class FakeExpo {
  /** Żądania wysyłki, także odrzucone, w kolejności. */
  requests: ExpoPushMessage[][] = [];
  receiptRequests: string[][] = [];
  /** Potwierdzenia według numeru; brak wpisu oznacza, że Expo jeszcze go nie ma. */
  receipts = new Map<string, unknown>();
  /** Odpowiedź na całe żądanie zamiast zwykłej obsługi. */
  replyToAll: ((messages: ExpoPushMessage[]) => Reply | null) | null = null;
  /** Odpowiedź na jedno powiadomienie zamiast przyjęcia. */
  replyToOne: ((message: ExpoPushMessage) => unknown) | null = null;
  /** Aplikacja, do której należy telefon. */
  projectOf: (token: string) => string = () => "app";

  private readonly server = createServer((request, response) => {
    void this.handle(request).then(({ status, body }) => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  reset(): void {
    this.requests = [];
    this.receiptRequests = [];
    this.receipts.clear();
    this.replyToAll = null;
    this.replyToOne = null;
    this.projectOf = () => "app";
  }

  private async handle(request: IncomingMessage): Promise<Reply> {
    if (request.headers.authorization !== `Bearer ${FAKE_EXPO_KEY}`) return expoFailure(401, "UNAUTHORIZED");
    const body = await readJson(request);
    if (request.url === "/getReceipts") {
      const { ids } = body as { ids: string[] };
      this.receiptRequests.push(ids);
      const data = Object.fromEntries(
        ids.filter((id) => this.receipts.has(id)).map((id) => [id, this.receipts.get(id)]),
      );
      return { status: 200, body: { data } };
    }
    const messages = body as ExpoPushMessage[];
    this.requests.push(messages);
    const reply = this.replyToAll?.(messages);
    if (reply) return reply;
    if (messages.length > 100) return expoFailure(400, "PUSH_TOO_MANY_NOTIFICATIONS");
    if (new Set(messages.map(({ to }) => this.projectOf(to))).size > 1) {
      return expoFailure(400, "PUSH_TOO_MANY_EXPERIENCE_IDS");
    }
    const data = messages.map((message) => this.replyToOne?.(message) ?? { status: "ok", id: uuidv7() });
    return { status: 200, body: { data } };
  }
}
