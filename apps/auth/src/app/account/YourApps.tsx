import { AdaptiveMonoriseMark, ProductIcon } from "@monorise-team/ui";
import type { AppLink } from "@/server/app-links";

/** „Twoje aplikacje” (ADR-0118): po aktywacji zaproszenia osoba od razu widzi, z czego może korzystać. */
export function YourApps({ links, organizationName }: { links: AppLink[]; organizationName: string }) {
  return (
    <section aria-labelledby="your-apps" className="flex flex-col gap-3">
      <h2 id="your-apps" className="text-sm font-medium text-text-primary">
        Twoje aplikacje
      </h2>
      {links.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {links.map(({ app, name, href }) => (
            <li key={app}>
              <a
                href={href}
                className="mr-press flex h-full flex-col items-center gap-2 rounded-lg border border-border-primary bg-bg-secondary px-2 py-4 text-center text-sm font-medium text-text-primary hover:bg-bg-hover"
              >
                {app === "portal" ? (
                  <AdaptiveMonoriseMark mark="monorise-portal" size={40} alt="" />
                ) : (
                  <ProductIcon product={app} size={40} alt="" />
                )}
                <span className="max-w-full truncate">{name}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-text-tertiary">
          Nie masz jeszcze żadnej aplikacji. Gdy {organizationName} włączy Ci dostęp, znajdziesz ją tutaj.
        </p>
      )}
    </section>
  );
}
