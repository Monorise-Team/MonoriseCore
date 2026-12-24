import "server-only";
import type { AccountApps } from "@core/db";
import { monoriseAppEnvironment, monoriseAppSwitchUrl, type MonoriseAppEnvironment } from "@monorise-team/config/apps";
import { productNames, productSlugs, type ProductSlug } from "@monorise-team/ui";
import { config } from "./config";

/** Aplikacja na liście „Twoje aplikacje” (ADR-0118). */
export interface AppLink {
  app: ProductSlug | "portal";
  name: string;
  href: string;
}

/**
 * Linki do aplikacji osoby w stałej kolejności, „Panel firmy” na końcu. Każdy prowadzi przez logowanie
 * aplikacji z `login_hint`, więc przy kilku kontach w przeglądarce osoba zostaje na tym samym (ADR-0116).
 * `null`: w tym środowisku nie znamy adresów aplikacji.
 */
export function appLinks(
  apps: AccountApps,
  email: string,
  environment: MonoriseAppEnvironment | null = monoriseAppEnvironment(config.authUrl),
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
