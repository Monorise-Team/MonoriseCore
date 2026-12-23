import { auth } from "@/server/auth";
import { SoftwareKey } from "./software-key";

export const ORIGIN = "http://operators.localhost:3110";
export const RP_ID = "operators.localhost";

type Json = Record<string, unknown>;

/** Przeglądarka w pamięci: ciasteczka i żądania przez te same trasy HTTP co prawdziwa strona. */
export class Browser {
  private readonly cookies = new Map<string, string>();

  async request(path: string, init: { method?: string; body?: unknown; form?: Record<string, string> } = {}) {
    const headers = new Headers({ origin: ORIGIN, "user-agent": "vitest", "x-forwarded-for": "203.0.113.7" });
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    let body: string | undefined;
    if (init.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(init.form).toString();
    } else if (init.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.body);
    }
    const method = init.method ?? (body === undefined ? "GET" : "POST");
    const response = await auth.handler(new Request(`${ORIGIN}/api/auth${path}`, { method, headers, body }));
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const index = pair!.indexOf("=");
      const name = pair!.slice(0, index).trim();
      const value = pair!.slice(index + 1).trim();
      if (value === "" || attributes.some((attribute) => /max-age=0\b/i.test(attribute))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    let json: Json = {};
    try {
      json = (JSON.parse(text) as Json | null) ?? {};
    } catch {
      // Odpowiedź bez treści albo przekierowanie
    }
    return { status: response.status, json, location: response.headers.get("location"), text };
  }

  cookieNames(): string[] {
    return [...this.cookies.keys()];
  }

  /** Dodanie klucza: bez sesji działa tylko po otwarciu linku. */
  async addKey(
    key: SoftwareKey,
    options: { name?: string; createSession?: boolean } & Parameters<SoftwareKey["register"]>[1] = {},
  ) {
    const { name, createSession, ...ceremony } = options;
    const start = await this.request("/passkey/generate-register-options");
    if (start.status !== 200) return start;
    const response = key.register(start.json.challenge as string, ceremony);
    return this.request("/passkey/verify-registration", {
      body: { response, name: name ?? "Laptop", ...(createSession ? { createSession: true } : {}) },
    });
  }

  async signIn(key: SoftwareKey, options: Parameters<SoftwareKey["signIn"]>[1] & { oauthQuery?: string } = {}) {
    const { oauthQuery, ...ceremony } = options;
    const start = await this.request("/passkey/generate-authenticate-options");
    const response = key.signIn(start.json.challenge as string, ceremony);
    return this.request("/passkey/verify-authentication", {
      body: { response, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) },
    });
  }

  async session(): Promise<{ userId: string } | null> {
    const { json } = await this.request("/get-session");
    const user = json.user as { id: string } | undefined;
    return user ? { userId: user.id } : null;
  }
}

export const newKey = () => new SoftwareKey(ORIGIN, RP_ID);
