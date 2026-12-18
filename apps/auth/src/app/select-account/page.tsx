import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MAX_BROWSER_ACCOUNTS, normalizeLoginHint, promptIncludes, signedOAuthQuery } from "@/server/account-chooser";
import { auth } from "@/server/auth";
import { describeBrowserAccounts, listBrowserAccounts } from "@/server/browser-accounts";
import { findReturnClient } from "@/server/return-to-product";
import { AccountChooser } from "./AccountChooser";

export const dynamic = "force-dynamic";
export const metadata = { title: "Wybierz konto — Monorise" };

type SearchParams = Record<string, string | string[] | undefined>;

/** Parametry strony z powrotem w postaci adresu (powtarzane klucze, np. `ba_param`, zostają). */
function toSearch(params: SearchParams): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(key, item);
  }
  return search.toString();
}

/**
 * „Kontynuuj jako…” (ADR-0116). Core kieruje tu logowanie z produktu, gdy w przeglądarce jest kilka kont,
 * gdy aplikacja wymusiła wybór (`prompt=select_account`) albo wskazała w `login_hint` inne konto niż aktywne.
 */
export default async function SelectAccountPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const search = toSearch(await searchParams);
  if (!signedOAuthQuery(search)) redirect("/account");

  const requestHeaders = await headers();
  const [accounts, session] = await Promise.all([
    listBrowserAccounts(requestHeaders),
    auth.api.getSession({ headers: requestHeaders }),
  ]);
  // Logowanie z tymi samymi podpisanymi parametrami: po zalogowaniu wraca do produktu, a inne konta zostają
  const signInHref = `/sign-in?${search}`;
  if (accounts.length === 0) redirect(signInHref);

  const query = new URLSearchParams(search);
  const loginHint = normalizeLoginHint(query.get("login_hint"));
  const forced = promptIncludes(query.get("prompt"), "select_account");
  const hinted = loginHint ? accounts.find((account) => account.email === loginHint) : undefined;
  // Wskazanego konta nie ma w przeglądarce: logowanie z wpisanym adresem
  if (loginHint && !hinted && !forced) redirect(signInHref);

  const [views, client] = await Promise.all([
    describeBrowserAccounts(accounts, session?.session.id ?? null),
    findReturnClient(query.get("client_id")),
  ]);
  return (
    <AccountChooser
      accounts={views}
      search={search}
      productName={client?.name ?? null}
      autoSelectSessionId={!forced && hinted ? hinted.sessionId : null}
      addAccountHref={accounts.length < MAX_BROWSER_ACCOUNTS ? signInHref : null}
      maxAccounts={MAX_BROWSER_ACCOUNTS}
    />
  );
}
