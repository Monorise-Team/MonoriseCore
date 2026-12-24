import { createHash } from "node:crypto";
import { beforeEach } from "vitest";

/**
 * Atrapa usługi z wyciekami dla wszystkich testów: zakładanie kont w testach nie pyta internetu.
 * Pozostałe żądania idą zwykłą drogą.
 */
const SERVICE = "https://api.pwnedpasswords.com/";
const realFetch = globalThis.fetch;

interface ServiceState {
  requests: { url: string; headers: Headers }[];
  leaked: Set<string>;
  /** Odpowiedź zamiast listy: awaria, zawieszenie albo obcy format. */
  answer: ((signal: AbortSignal) => Promise<Response>) | null;
}

// Plik działa jako setup i jako import w teście: oba muszą widzieć ten sam stan
const shared = globalThis as typeof globalThis & { leakedPasswordsService?: ServiceState };
export const service: ServiceState = (shared.leakedPasswordsService ??= {
  requests: [],
  leaked: new Set(),
  answer: null,
});

export const sha1 = (password: string) => createHash("sha1").update(password).digest("hex").toUpperCase();

/** Lista końcówek jak w usłudze: obce hasło, dopełnienie z liczbą 0 i hasła z tego testu. */
function range(prefix: string): string {
  const listed = [...service.leaked].map(sha1).filter((hash) => hash.startsWith(prefix));
  return [`${"0".repeat(35)}:7`, ...listed.map((hash) => `${hash.slice(5)}:12`), `${"F".repeat(35)}:0`].join("\r\n");
}

if (!("leakedPasswordsFetch" in globalThis.fetch)) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith(SERVICE)) return realFetch(input, init);
      service.requests.push({ url: request.url, headers: request.headers });
      if (service.answer) return service.answer(request.signal);
      return new Response(range(request.url.slice(-5)));
    },
    { leakedPasswordsFetch: true },
  );
}

beforeEach(() => {
  service.requests.length = 0;
  service.leaked.clear();
  service.answer = null;
});
