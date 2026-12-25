import { createHash, randomBytes } from "node:crypto";
import { withOrganization } from "@core/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_BROWSER_ACCOUNTS, signedOAuthQuery } from "@/server/account-chooser";
import { auth } from "@/server/auth";
import { listBrowserAccounts } from "@/server/browser-accounts";
import { db } from "@/server/db";
import { sentMails } from "@/server/mail";
import { ensureFirstPartyClients } from "@/server/oauth-clients";
import { signUpOrganization } from "@/server/signup";
import { withoutMfaRequirement } from "./helpers";

/**
 * Kilka kont w jednej przeglądarce i „Kontynuuj jako…” (ADR-0116), na prawdziwej bazie. Anna pracuje
 * w kilku firmach (Acme, Beta, …) i w każdej ma osobne konto z innym adresem.
 */

const BASE = "http://localhost:3100";
const PASSWORD = "bardzo-dlugie-haslo-1";
const RESOURCE = `http://kivo-${crypto.randomUUID().slice(0, 8)}.localhost:3500`;
const REDIRECT = "http://kivotasks.localhost:3500/api/auth/callback";
const CLIENT_ID = `kivotasks-web-test-${crypto.randomUUID().slice(0, 8)}`;
const COMPANIES = ["acme", "beta", "gamma", "delta", "epsilon", "zeta"] as const;

let clientSecret: string;
const people: { organizationId: string; email: string; accountId: string }[] = [];

/** Ciasteczka jednej przeglądarki: zapamiętuje Set-Cookie z odpowiedzi i wysyła je dalej. */
class Browser {
  private readonly cookies = new Map<string, string>();

  absorb(response: Response) {
    for (const raw of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = raw.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1);
      const expired = value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  headers(extra: Record<string, string> = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Headers({ Origin: BASE, ...extra, ...(cookie ? { cookie } : {}) });
  }

  async call(path: string, init: { method?: string; json?: unknown } = {}) {
    // Przejście na stronę wygląda jak w przeglądarce, bo wtyczka OAuth odpowiada na nie inaczej niż na zapytanie skryptu
    const headers = this.headers(
      init.json === undefined ? { "Sec-Fetch-Mode": "navigate" } : { "Content-Type": "application/json" },
    );
    const response = await auth.handler(
      new Request(`${BASE}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
        redirect: "manual",
      }),
    );
    this.absorb(response);
    return response;
  }

  async signIn(email: string) {
    return this.call("/api/auth/sign-in/email", { method: "POST", json: { email, password: PASSWORD } });
  }
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function authorizePath(challenge: string, extra: Record<string, string> = {}) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    state: "stan-k01",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
    ...extra,
  });
  return `/api/auth/oauth2/authorize?${query}`;
}

/** Wymienia kod na tokeny i zwraca `sub` z tokenu dostępu (czyje konto weszło do produktu). */
async function subjectForCode(code: string, verifier: string): Promise<string> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        client_secret: clientSecret,
        code_verifier: verifier,
        resource: RESOURCE,
      }).toString(),
    }),
  );
  expect(response.status).toBe(200);
  const { access_token: accessToken } = (await response.json()) as { access_token: string };
  const payload = JSON.parse(Buffer.from(accessToken.split(".")[1]!, "base64url").toString()) as { sub: string };
  return payload.sub;
}

function location(response: Response): URL {
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location")!, BASE);
}

beforeAll(async () => {
  const secrets = await ensureFirstPartyClients({
    resources: [{ identifier: RESOURCE, name: "KivoTasks API (test K-01)" }],
    clients: [
      {
        clientId: CLIENT_ID,
        name: "KivoTasks (test K-01)",
        redirectUris: [REDIRECT],
        confidential: true,
        resources: [RESOURCE],
      },
    ],
  });
  clientSecret = secrets[CLIENT_ID]!;

  for (const company of COMPANIES) {
    const email = `anna@${crypto.randomUUID().slice(0, 8)}-${company}.test`;
    const { organizationId } = await signUpOrganization({
      organizationName: company,
      firstName: "Anna",
      lastName: "Kowalska",
      email,
      password: PASSWORD,
    });
    await withoutMfaRequirement(organizationId);
    const mail = [...sentMails()].reverse().find((m) => m.to === email)!;
    const token = new URL(/https?:\/\/\S+/.exec(mail.text)![0]).searchParams.get("token")!;
    await auth.api.verifyEmail({ query: { token } });
    const user = await db.authUser.findUniqueOrThrow({ where: { email } });
    people.push({ organizationId, email, accountId: user.id });
  }
});

afterAll(async () => {
  for (const { organizationId, email } of people) {
    await withOrganization(db, organizationId, (tx) => tx.organization.deleteMany({ where: { id: organizationId } }));
    await db.authUser.deleteMany({ where: { email } });
  }
  await db.authOAuthClient.deleteMany({ where: { clientId: CLIENT_ID } });
  await db.authOAuthResource.deleteMany({ where: { identifier: RESOURCE } });
  await db.$disconnect();
});

describe("kilka kont w jednej przeglądarce i wybór konta (ADR-0116)", () => {
  it("z jednym kontem wraca do produktu od razu, bez ekranu wyboru", async () => {
    const [acme] = people;
    const browser = new Browser();
    expect((await browser.signIn(acme!.email)).status).toBe(200);

    const { verifier, challenge } = pkce();
    const back = location(await browser.call(authorizePath(challenge)));
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(await subjectForCode(back.searchParams.get("code")!, verifier)).toBe(acme!.accountId);
  });

  it("z dwoma kontami pokazuje wybór, a wybrane konto wchodzi do produktu", async () => {
    const [acme, beta] = people;
    const browser = new Browser();
    await browser.signIn(acme!.email);
    await browser.signIn(beta!.email);
    const accounts = await listBrowserAccounts(browser.headers());
    expect(accounts.map((account) => account.email).sort()).toEqual([acme!.email, beta!.email].sort());

    const { verifier, challenge } = pkce();
    const chooser = location(await browser.call(authorizePath(challenge)));
    expect(chooser.pathname).toBe("/select-account");
    const oauthQuery = signedOAuthQuery(chooser.search);
    expect(oauthQuery).toBeTruthy();

    // Akcja serwera „Kontynuuj jako…”: aktywne staje się konto Acme, a logowanie OAuth idzie dalej
    const acmeSession = accounts.find((account) => account.email === acme!.email)!;
    const result = (await auth.api.setActiveSession({
      headers: browser.headers(),
      body: { sessionToken: acmeSession.sessionToken, oauth_query: oauthQuery } as { sessionToken: string },
    })) as unknown as { url: string };
    const back = new URL(result.url);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("stan-k01");
    expect(await subjectForCode(back.searchParams.get("code")!, verifier)).toBe(acme!.accountId);
  });

  it("login_hint: aktywne konto przechodzi od razu, inne prowadzi do wyboru razem z podpowiedzią", async () => {
    const [acme, beta] = people;
    const browser = new Browser();
    await browser.signIn(acme!.email);
    await browser.signIn(beta!.email); // aktywne jest konto Beta

    const active = pkce();
    const back = location(
      await browser.call(authorizePath(active.challenge, { login_hint: beta!.email.toUpperCase() })),
    );
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(await subjectForCode(back.searchParams.get("code")!, active.verifier)).toBe(beta!.accountId);

    const other = pkce();
    const chooser = location(await browser.call(authorizePath(other.challenge, { login_hint: acme!.email })));
    expect(chooser.pathname).toBe("/select-account");
    expect(chooser.searchParams.get("login_hint")).toBe(acme!.email);

    // Adresu nie ma w przeglądarce: ekran wyboru przekieruje do logowania z wpisanym adresem
    const unknown = pkce();
    const hinted = location(await browser.call(authorizePath(unknown.challenge, { login_hint: "jan@nieznana.test" })));
    expect(hinted.pathname).toBe("/select-account");
  });

  it("prompt=select_account wymusza wybór także przy jednym koncie", async () => {
    const [acme] = people;
    const browser = new Browser();
    await browser.signIn(acme!.email);
    const { challenge } = pkce();
    const chooser = location(await browser.call(authorizePath(challenge, { prompt: "select_account" })));
    expect(chooser.pathname).toBe("/select-account");
  });

  describe("sesja starsza niż doba, którą biblioteka przedłuża", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const makeStale = (accountId: string) =>
      db.authSession.updateMany({
        where: { userId: accountId },
        data: { expiresAt: new Date(Date.now() + 5 * DAY_MS) },
      });

    it("dalej pokazuje logowanie i wybór konta, o które prosi aplikacja", async () => {
      const [acme] = people;
      const browser = new Browser();
      await browser.signIn(acme!.email);
      await makeStale(acme!.accountId);

      const login = location(await browser.call(authorizePath(pkce().challenge, { prompt: "login" })));
      expect(login.pathname).toBe("/sign-in");
      const chooser = location(await browser.call(authorizePath(pkce().challenge, { prompt: "select_account" })));
      expect(chooser.pathname).toBe("/select-account");
      const hinted = location(await browser.call(authorizePath(pkce().challenge, { login_hint: "jan@nieznana.test" })));
      expect(hinted.pathname).toBe("/select-account");
    });

    it("dalej pyta o konto, gdy w przeglądarce są dwa", async () => {
      const [acme, beta] = people;
      const browser = new Browser();
      await browser.signIn(acme!.email);
      await browser.signIn(beta!.email);
      await makeStale(acme!.accountId);
      await makeStale(beta!.accountId);
      const chooser = location(await browser.call(authorizePath(pkce().challenge)));
      expect(chooser.pathname).toBe("/select-account");
    });

    it("z jednym kontem wraca od razu do produktu i przedłuża sesję", async () => {
      const [acme] = people;
      const browser = new Browser();
      await browser.signIn(acme!.email);
      const { sessionId } = (await listBrowserAccounts(browser.headers()))[0]!;
      await makeStale(acme!.accountId);
      const { verifier, challenge } = pkce();
      const response = await browser.call(authorizePath(challenge));
      const back = location(response);
      expect(back.origin + back.pathname).toBe(REDIRECT);
      expect(await subjectForCode(back.searchParams.get("code")!, verifier)).toBe(acme!.accountId);
      expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith("monorise.session_token="))).toBe(true);
      const session = await db.authSession.findUniqueOrThrow({ where: { id: sessionId } });
      expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS);
    });
  });

  it("nie pokazuje konta dezaktywowanego", async () => {
    const [acme, beta] = people;
    const browser = new Browser();
    await browser.signIn(acme!.email);
    await browser.signIn(beta!.email);
    const setStatus = (status: "ACTIVE" | "DEACTIVATED") =>
      withOrganization(db, beta!.organizationId, (tx) =>
        tx.account.update({ where: { id: beta!.accountId }, data: { status } }),
      );
    await setStatus("DEACTIVATED");
    try {
      const accounts = await listBrowserAccounts(browser.headers());
      expect(accounts.map((account) => account.email)).toEqual([acme!.email]);
    } finally {
      await setStatus("ACTIVE");
    }
  });

  it("wylogowuje jedno konto, a drugie zostaje i staje się aktywne", async () => {
    const [acme, beta] = people;
    const browser = new Browser();
    await browser.signIn(acme!.email);
    await browser.signIn(beta!.email);
    const betaSession = (await listBrowserAccounts(browser.headers())).find((a) => a.email === beta!.email)!;

    const revoke = await browser.call("/api/auth/multi-session/revoke", {
      method: "POST",
      json: { sessionToken: betaSession.sessionToken },
    });
    expect(revoke.status).toBe(200);
    expect((await listBrowserAccounts(browser.headers())).map((a) => a.email)).toEqual([acme!.email]);
    const session = await auth.api.getSession({ headers: browser.headers() });
    expect(session?.user.email).toBe(acme!.email);
    expect(await db.authSession.findUnique({ where: { id: betaSession.sessionId } })).toBeNull();
  });

  it(`pozwala na ${MAX_BROWSER_ACCOUNTS} kont; szóste dopiero po wylogowaniu jednego`, async () => {
    const browser = new Browser();
    for (const person of people.slice(0, MAX_BROWSER_ACCOUNTS)) {
      expect((await browser.signIn(person.email)).status).toBe(200);
    }
    expect(await listBrowserAccounts(browser.headers())).toHaveLength(MAX_BROWSER_ACCOUNTS);

    const sixth = people[MAX_BROWSER_ACCOUNTS]!;
    const refused = await browser.signIn(sixth.email);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code?: string }).code).toBe("TOO_MANY_ACCOUNTS");

    // Ponowne logowanie konta, które już jest w przeglądarce, przechodzi
    expect((await browser.signIn(people[0]!.email)).status).toBe(200);
    expect(await listBrowserAccounts(browser.headers())).toHaveLength(MAX_BROWSER_ACCOUNTS);

    // Wylogowanie ze wszystkich kont kończy wszystkie sesje tej przeglądarki
    const sessionIds = (await listBrowserAccounts(browser.headers())).map((account) => account.sessionId);
    const signOut = await browser.call("/api/auth/sign-out", { method: "POST", json: {} });
    expect(signOut.status).toBe(200);
    expect(await listBrowserAccounts(browser.headers())).toHaveLength(0);
    expect(await db.authSession.count({ where: { id: { in: sessionIds } } })).toBe(0);
  });
});
