import { config } from "@/server/config";

export const dynamic = "force-dynamic";

/** Kontrola stanu dla load balancera: jak w logowaniu klientów, sprawdza ustawienia, a nie bazę. */
export function GET(): Response {
  const ready = [config.secret, config.databaseUrl, config.tokenAudience].every(Boolean);
  return Response.json({ status: ready ? "ok" : "error" }, { status: ready ? 200 : 503 });
}
