import "server-only";
import type { AccountApps } from "@core/db";
import { monoriseAppSwitchUrl, type MonoriseAppEnvironment } from "@monorise-team/config/apps";
import { productNames, productSlugs, type ProductSlug } from "@monorise-team/ui";
import { config } from "./config";

/** Aplikacja na liście „Twoje aplikacje” (ADR-0118). */
export interface AppLink {
  app: ProductSlug | "portal";
  name: string;
  href: string;
}

/**
 * Środowisko adresów aplikacji według adresu serwera logowania. Stałych adresów podglądu jeszcze nie ma
 * (ADR-0097), więc poza lokalnym i produkcyjnym zwraca `null`.
 */
export function appEnvironment(authUrl: string = config.authUrl): MonoriseAppEnvironment | null {
  const { hostname } = new URL(authUrl);
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1") return "local";
  return hostname === "auth.monorise.studio" ? "production" : null;
}

/**
 * Linki do aplikacji osoby w stałej kolejności, „Panel firmy” na końcu. Każdy prowadzi przez logowanie
 * aplikacji z `login_hint`, więc przy kilku kontach w przeglądarce osoba zostaje na tym samym (ADR-0116).
 * `null`: w tym środowisku nie znamy adresów aplikacji.
 */
export function appLinks(
  apps: AccountApps,
  email: string,
  environment: MonoriseAppEnvironment | null = appEnvironment(),
): AppLink[] | null {
  if (!environment) return null;
  const candidates: { app: AppLink["app"]; name: string }[] = [
    ...productSlugs.filter((slug) => apps.products.includes(slug)).map((app) => ({ app, name: productNames[app] })),
    ...(apps.portal ? [{ app: "portal" as const, name: "Panel firmy" }] : []),
  ];
  return candidates.flatMap(({ app, name }) => {
    const href = monoriseAppSwitchUrl(app, { environment, loginHint: email });
    return href ? [{ app, name, href }] : [];
  });
}
