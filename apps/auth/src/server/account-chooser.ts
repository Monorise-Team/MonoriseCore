/**
 * Reguły wyboru konta przy logowaniu (ADR-0116), bez dostępu do bazy, żeby dało się je łatwo testować.
 * Przykład: Anna ma w jednej przeglądarce `anna@acme.com` i `anna@beta.com`; przy wejściu do produktu
 * Core pokazuje „Kontynuuj jako…”, a przy jednym koncie od razu wraca do produktu.
 */

/** Najwięcej kont zalogowanych naraz w jednej przeglądarce. */
export const MAX_BROWSER_ACCOUNTS = 5;

/** Firmy w tych stanach nie logują się (wstrzymanie, usunięcie). */
export const BLOCKED_ORGANIZATIONS: ReadonlySet<string> = new Set(["SUSPENDED", "DELETED"]);

/** Najdłuższy adres e-mail (RFC 5321). */
const MAX_EMAIL_LENGTH = 254;

/**
 * Adres z parametru `login_hint` w postaci do porównań albo `null`, gdy to nie jest adres e-mail.
 * Podpowiedź tylko wybiera konto albo wpisuje adres w formularz; nigdy niczego nie odblokowuje.
 */
export function normalizeLoginHint(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hint = value.trim().toLowerCase();
  if (!hint || hint.length > MAX_EMAIL_LENGTH) return null;
  if (!/^[^\s@]+@[^\s@]+$/.test(hint)) return null;
  return hint;
}

/** `login_hint` z zapisanych parametrów logowania OAuth (np. `client_id=…&login_hint=…`). */
export function loginHintFromOAuthQuery(query: string | null | undefined): string | null {
  if (!query) return null;
  return normalizeLoginHint(new URLSearchParams(query).get("login_hint"));
}

/** Czy parametr `prompt` (lista rozdzielona spacjami) zawiera daną wartość. */
export function promptIncludes(prompt: string | null | undefined, value: string): boolean {
  return (prompt ?? "").split(" ").some((token) => token.trim() === value);
}

/**
 * Czy przy logowaniu z produktu pokazać ekran wyboru konta (gdy aplikacja nie wymusiła go sama przez
 * `prompt=select_account`).
 * - Aplikacja wskazała konto (`login_hint`): wybór, chyba że to konto jest już aktywne. Ekran wyboru sam
 *   wybierze wskazane konto z tej przeglądarki albo pokaże logowanie z wpisanym adresem.
 * - Bez wskazania: wybór tylko wtedy, gdy w przeglądarce jest więcej niż jedno konto.
 */
export async function needsAccountSelection(input: {
  activeEmail: string | null | undefined;
  loginHint: string | null;
  countBrowserAccounts: () => Promise<number>;
}): Promise<boolean> {
  if (input.loginHint) return input.activeEmail?.toLowerCase() !== input.loginHint;
  return (await input.countBrowserAccounts()) > 1;
}

/**
 * Czy wejście z produktu (`/oauth2/authorize`) może przy okazji przedłużyć sesję przeglądarki. Tylko wtedy, gdy osoba
 * nie ma zobaczyć logowania ani wyboru konta. Przedłużenie ustawia ciasteczko sesji od nowa, a wtyczka OAuth uznaje
 * to za świeże logowanie: usuwa `prompt=login`, pomija wybór konta i od razu wydaje kod.
 */
export async function mayRefreshSession(input: {
  method: string | undefined;
  query: Record<string, unknown> | undefined;
  countBrowserAccounts: () => Promise<number>;
}): Promise<boolean> {
  const query = input.query ?? {};
  // Parametry w treści żądania albo pod `request_uri` nie są tu widoczne, więc wtedy nie przedłużamy
  if (input.method !== "GET" || query.request_uri || query.prompt || query.login_hint) return false;
  return (await input.countBrowserAccounts()) <= 1;
}

/** Konto może się logować: aktywne konto w firmie, która nie jest wstrzymana ani usunięta. */
export function canSignIn(claims: { accountStatus: string; organizationStatus: string } | null): boolean {
  return claims !== null && claims.accountStatus === "ACTIVE" && !BLOCKED_ORGANIZATIONS.has(claims.organizationStatus);
}

/**
 * Podpisane parametry logowania OAuth z adresu strony (np. `/select-account?…&sig=…`), w takiej postaci,
 * w jakiej wtyczka klienta Better Auth wysyła je jako `oauth_query`. Zostają tylko parametry objęte podpisem
 * (lista `ba_param`), `sig` i sama lista. Bez podpisu: `null`.
 */
export function signedOAuthQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has("sig")) return null;
  const signedNames = new Set(params.getAll("ba_param"));
  if (signedNames.size === 0) return null;
  const signed = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) signed.append(key, value);
  }
  return signed.toString();
}
