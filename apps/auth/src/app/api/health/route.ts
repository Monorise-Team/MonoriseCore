import { config } from "@/server/config";

export const dynamic = "force-dynamic";

/**
 * Kontrola stanu dla load balancera. Odczyt wymaganych ustawień zatrzymuje wdrożenie, w którym którejś zmiennej
 * brakuje. Bazy nie sprawdza: jej przerwa nie może wyłączyć wszystkich serwerów naraz.
 */
export function GET(): Response {
  const ready = [config.secret, config.databaseUrl, config.domainVerificationSecret].every(Boolean);
  return Response.json({ status: ready ? "ok" : "error" }, { status: ready ? 200 : 503 });
}
