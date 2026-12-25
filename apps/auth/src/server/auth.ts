import "server-only";
import { getOAuthProviderState, oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { accountClaims, uuidv7, withOrganization } from "@core/db";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, setShouldSkipSessionRefresh } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { jwt, multiSession, twoFactor } from "better-auth/plugins";
import {
  BLOCKED_ORGANIZATIONS,
  loginHintFromOAuthQuery,
  MAX_BROWSER_ACCOUNTS,
  mayRefreshSession,
  needsAccountSelection,
  normalizeLoginHint,
} from "./account-chooser";
import { config } from "./config";
import { db } from "./db";
import { leakedPasswords } from "./leaked-passwords";
import { linkMail, passwordResetMail, sendMailInBackground } from "./mail";
import {
  amrList,
  MFA_LOCKOUT_SECONDS,
  MFA_MAX_FAILED_ATTEMPTS,
  mfaRequirement,
  mfaTokenClaims,
  mfaTokenReference,
  monoriseMfa,
  sessionFactors,
  TRUST_DEVICE_MAX_AGE_SECONDS,
} from "./mfa";
import { hashClientSecret, PRODUCT_MACHINE_SCOPES, PRODUCT_SCOPES } from "./oauth-clients";
import { passwordAttempts, QR_SIGN_IN_PATH, rememberPasswordReset } from "./password-attempts";
import {
  canRequestPasswordReset,
  handlePasswordReset,
  PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS,
} from "./password-reset";
import { monoriseQrSignIn } from "./qr-sign-in";
import {
  LAST_APP_COOKIE,
  LAST_APP_MAX_AGE_SECONDS,
  parseClientId,
  returnClientCookieOptions,
} from "./return-to-product";
import { requestInfo } from "./request-info";
import { isSupportUser, monoriseSupport, SUPPORT_ENTER_PATH, supportSessionData, supportTokenClaims } from "./support";

/** Konta zalogowane w przeglądarce z żądania (import w chwili użycia, bo moduł korzysta z `auth`). */
async function browserAccounts(headers: Headers | undefined) {
  if (!headers) return [];
  const { listBrowserAccounts } = await import("./browser-accounts");
  return listBrowserAccounts(headers);
}

/** Logowanie hasłem i drugi krok z jednego adresu: 30 prób, potem 10 sekund przerwy. */
const SHARED_ADDRESS_LIMIT = { window: 10, max: 30 };

/**
 * Logowanie Monorise (ADR-0017): Better Auth z bazą monorise_core. Tabele biblioteki są w schemacie
 * „auth”, a konto firmy (Account) ma ten sam identyfikator co konto logowania (sub w tokenie).
 */
export const auth = betterAuth({
  appName: "Monorise",
  baseURL: config.authUrl,
  secret: config.secret,
  database: prismaAdapter(db, { provider: "postgresql" }),
  telemetry: { enabled: false },
  user: { modelName: "authUser" },
  session: {
    modelName: "authSession",
    // Drugi składnik tej sesji (ADR-0117): ustawia go hak tworzenia sesji, nigdy żądanie
    additionalFields: {
      mfa: { type: "boolean", required: false, defaultValue: false, input: false },
      amr: { type: "string", required: false, defaultValue: "pwd", input: false },
    },
  },
  account: { modelName: "authCredential" },
  verification: { modelName: "authVerification" },
  advanced: {
    cookiePrefix: "monorise",
    // Limity prób liczą adres dopisany przez load balancer, a nie wpisany przez klienta
    ipAddress: { trustedProxies: config.trustedProxies },
    database: { generateId: () => uuidv7() },
  },
  // Limity biblioteki (tylko NODE_ENV=production) liczą wszystkie próby z jednego adresu, a za jednym łączem bywa
  // cała firma. Domyślne 3 na 10 s zatrzymywało kilka osób z Acme logujących się rano. Zgadywanie zatrzymują
  // limity na konto: hasła w password-attempts.ts, kody w accountLockout. Te chronią serwer przed zalewem zapytań.
  rateLimit: {
    customRules: {
      "/sign-in/email": SHARED_ADDRESS_LIMIT,
      "/two-factor/verify-totp": SHARED_ADDRESS_LIMIT,
      "/two-factor/verify-backup-code": SHARED_ADDRESS_LIMIT,
    },
  },
  // Metody MFA zmienia się tylko w sekcji „Bezpieczeństwo” na stronie konta (ADR-0117): po haśle, z wpisem
  // w dzienniku i e-mailem, bez usunięcia ostatniej metody, gdy MFA jest wymagane. Trasy wtyczek, które
  // robią to z pominięciem tych zasad, są wyłączone.
  // Konta powstają tylko przez założenie firmy (/api/signup) i zaproszenie (ADR-0021). Trasa biblioteki
  // zakładałaby konto logowania bez firmy, które zajmuje czyjś adres e-mail.
  disabledPaths: ["/sign-up/email", "/two-factor/disable", "/passkey/delete-passkey", "/passkey/update-passkey"],
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    autoSignIn: false,
    // Link do zmiany hasła ważny 30 minut i jednorazowy; po zmianie kończymy wszystkie sesje (02-identity/flows.md)
    resetPasswordTokenExpiresIn: PASSWORD_RESET_TOKEN_EXPIRES_IN_SECONDS,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, token }) => {
      if (!(await canRequestPasswordReset(user.id))) {
        await db.authVerification.deleteMany({ where: { identifier: `reset-password:${token}` } });
        return;
      }
      const resetUrl = new URL("/reset-password", config.authUrl);
      resetUrl.searchParams.set("token", token);
      // Wysyłka w tle bez await — czas odpowiedzi nie zdradza, czy konto istnieje
      void sendMailInBackground(passwordResetMail(user.email, resetUrl.toString()), "password-reset");
    },
    onPasswordReset: async ({ user }, request) => {
      await handlePasswordReset(user.id, requestInfo(request?.headers));
      rememberPasswordReset(request, user.email);
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      void sendMailInBackground(
        linkMail(
          user.email,
          "Potwierdź adres e-mail w Monorise",
          "Potwierdź, że ten adres należy do Ciebie, żeby zalogować się do Monorise.",
          "Potwierdź adres",
          url,
        ),
        "email-verification",
      );
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/oauth2/authorize") {
        const mayRefresh = await mayRefreshSession({
          method: ctx.method,
          query: ctx.query,
          countBrowserAccounts: async () => (await browserAccounts(ctx.headers)).length,
        });
        if (!mayRefresh) await setShouldSkipSessionRefresh(true);
        return;
      }
      // Najwyżej 5 kont w jednej przeglądarce (ADR-0116): szóste konto dopiero po wylogowaniu jednego z nich.
      // Ponowne logowanie konta, które już jest w przeglądarce, zawsze przechodzi.
      if (ctx.path !== "/sign-in/email") return;
      const email = normalizeLoginHint((ctx.body as { email?: unknown } | undefined)?.email);
      const accounts = await browserAccounts(ctx.headers);
      if (accounts.length < MAX_BROWSER_ACCOUNTS) return;
      if (email && accounts.some((account) => account.email === email)) return;
      throw new APIError("BAD_REQUEST", {
        code: "TOO_MANY_ACCOUNTS",
        message: `W tej przeglądarce jest już ${MAX_BROWSER_ACCOUNTS} zalogowanych kont. Wyloguj jedno, żeby dodać kolejne.`,
      });
    }),
    // Aplikacja, z której zaczęło się logowanie: po aktywacji zaproszenia osoba wraca do niej (ADR-0118)
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/oauth2/authorize") return;
      const clientId = parseClientId((ctx.query as { client_id?: unknown } | undefined)?.client_id);
      if (clientId) ctx.setCookie(LAST_APP_COOKIE, clientId, returnClientCookieOptions(LAST_APP_MAX_AGE_SECONDS));
    }),
  },
  databaseHooks: {
    session: {
      create: {
        // Konto zaproszone (INVITED), dezaktywowane albo firma wstrzymana: bez nowej sesji (spec §11)
        before: async (session, ctx) => {
          // Osoba wsparcia nie ma konta w firmie: sesję dostaje tylko za bilet operatora (ADR-0119)
          if (ctx?.path === SUPPORT_ENTER_PATH) {
            const support = await supportSessionData(session.userId);
            return support ? { data: { ...session, ...support } } : false;
          }
          const claims = await accountClaims(db, session.userId);
          if (!claims || claims.accountStatus !== "ACTIVE") return false;
          if (BLOCKED_ORGANIZATIONS.has(claims.organizationStatus)) return false;
          // Telefon z kodem QR: `mfa` i `amr` z potwierdzenia na komputerze ustawiła już trasa serwera (ADR-0126)
          if (ctx?.path === QR_SIGN_IN_PATH) return { data: session };
          // Czy sesja przeszła drugi składnik: kod, kod zapasowy albo klucz dostępu (ADR-0117)
          const twoFactorEnabled =
            ctx?.path === "/sign-in/email" &&
            (await db.authUser.findUnique({ where: { id: session.userId }, select: { twoFactorEnabled: true } }))
              ?.twoFactorEnabled === true;
          const factors = sessionFactors(ctx?.path, session.userId, ctx?.context.session?.session, twoFactorEnabled);
          return { data: { ...session, ...factors } };
        },
        after: async (session) => {
          const claims = await accountClaims(db, session.userId);
          if (!claims) return;
          await withOrganization(db, claims.organizationId, (tx) =>
            tx.account.update({ where: { id: session.userId }, data: { lastLoginAt: new Date() } }),
          );
        },
      },
    },
  },
  plugins: [
    jwt({
      // Token wydaje tylko /token. Domyślnie wtyczka dokłada go też do każdego odczytu sesji, a to kończyło się
      // błędem strony dla osoby bez aktywnego konta (konto wyłączone, tryb wsparcia)
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
      jwt: {
        issuer: config.authUrl,
        audience: config.tokenAudience,
        // Token dostępu ważny 5 minut (ADR-0023)
        expirationTime: "5m",
        definePayload: async ({ user, session }) => {
          const claims = await accountClaims(db, user.id);
          if (!claims || claims.accountStatus !== "ACTIVE") throw new Error("Konto nie może się logować");
          return {
            org_id: claims.organizationId,
            employee_id: claims.employeeId,
            authz_rev: claims.authzRevision,
            sid: session.id,
            amr: amrList((session as { amr?: unknown }).amr),
            mfa: (session as { mfa?: unknown }).mfa === true,
          };
        },
      },
      schema: { jwks: { modelName: "authJwks" } },
    }),
    // Logowanie produktów (OAuth 2.1 z PKCE): produkt dostaje token dla swojego API (aud = zasób, RFC 8707)
    oauthProvider({
      loginPage: "/sign-in",
      consentPage: "/consent",
      // „Kontynuuj jako…” (ADR-0116): przy prompt=select_account zawsze, a bez niego, gdy w przeglądarce jest
      // kilka kont albo aplikacja wskazała w login_hint inne konto niż aktywne.
      selectAccount: {
        page: "/select-account",
        shouldRedirect: async ({ headers, user }): Promise<boolean> => {
          // Operator wybrał już firmę i aplikację w MonoriseAdmin (ADR-0119)
          if (isSupportUser(user)) return false;
          const state = await getOAuthProviderState();
          return needsAccountSelection({
            activeEmail: user.email,
            loginHint: loginHintFromOAuthQuery(state?.query),
            countBrowserAccounts: async () => (await browserAccounts(headers)).length,
          });
        },
      },
      // „Zabezpiecz konto” (ADR-0117): konto, które musi mieć MFA, a ta sesja go nie przeszła, nie wraca do
      // produktu, dopóki nie doda drugiego składnika. Powrót przez /oauth2/continue sprawdza to ponownie.
      postLogin: {
        page: "/secure-account",
        // Znacznik MFA rodziny tokenów: zostaje po wygaśnięciu sesji Core (tokeny z offline_access)
        consentReferenceId: ({ session }) => mfaTokenReference(session as { mfa?: unknown }),
        shouldRedirect: async ({ user, session }): Promise<boolean> =>
          (session as { mfa?: unknown }).mfa !== true && (await mfaRequirement(user.id)) !== null,
      },
      // Pole mfa w tokenach produktów i odmowa mfa_required przy wymianie kodu i odświeżeniu tokenu
      extensions: [mfaTokenClaims(), supportTokenClaims()],
      // Zakresy maszynowe (core:permissions.*) działają wyłącznie w przepływie client_credentials (nie ma ich w client.scopes ani w metadanych).
      scopes: [...PRODUCT_SCOPES, ...PRODUCT_MACHINE_SCOPES],
      advertisedMetadata: { scopes_supported: PRODUCT_SCOPES },
      // Token dostępu (także maszynowy M2M) ważny 5 minut (ADR-0023), odświeżanie do 30 dni
      accessTokenExpiresIn: 300,
      m2mAccessTokenExpiresIn: 300,
      refreshTokenExpiresIn: 30 * 24 * 60 * 60,
      // Przez 20 s po obrocie ten sam stary token dostaje tę samą odpowiedź, zamiast unieważnić całą rodzinę.
      // Chroni przed wylogowaniem, gdy dwa żądania przeglądarki odświeżają naraz (ADR-0098). Później ponowne
      // użycie nadal unieważnia wszystkie tokeny tej osoby w tej aplikacji (ADR-0023).
      refreshTokenReuseInterval: 20,
      // Aplikacje rejestruje tylko Core (skrypt oauth:seed). Żadne działanie na klientach i zasobach przez
      // HTTP nie jest dozwolone, także dla zalogowanych (domyślnie wtyczka pozwala na nie każdej sesji).
      allowDynamicClientRegistration: false,
      // Produkt odświeża tokeny wszystkich osób ze swojego jednego adresu, a token żyje 5 minut: 1200 na minutę to
      // ok. 6000 osób pracujących naraz (domyślne 20 starcza na 100). Firma za jednym adresem otwiera aplikacje rano
      // w tej samej chwili. Limity logowania, kodów i zmiany hasła zostają domyślne.
      rateLimit: {
        token: { window: 60, max: 1200 },
        revoke: { window: 60, max: 300 },
        authorize: { window: 60, max: 300 },
      },
      clientPrivileges: async () => false,
      resourcePrivileges: async () => false,
      storeClientSecret: { hash: async (secret: string) => hashClientSecret(secret) },
      // Na produkcji tylko HTTPS; lokalnie także http://localhost i http://*.localhost
      allowInsecureRedirectUri: (url: URL) =>
        config.allowLocalHttpRedirects && (url.hostname === "localhost" || url.hostname.endsWith(".localhost")),
      customAccessTokenClaims: async ({ user }) => {
        // W przepływie client_credentials (M2M) brak usera -> brak org_id, employee_id i authz_rev
        if (!user) return {};
        // Pola tokenu wsparcia i sprawdzenie zgody: supportTokenClaims
        if (isSupportUser(user)) return {};
        const claims = await accountClaims(db, user.id);
        // Nieaktywne konto albo wstrzymana firma: zwykła odmowa (400 invalid_grant), żeby aplikacja zakończyła
        // sesję, a nie uznała tego za awarię Core
        if (!claims || claims.accountStatus !== "ACTIVE" || BLOCKED_ORGANIZATIONS.has(claims.organizationStatus)) {
          throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "account_inactive" });
        }
        // amr i acr ustala sam serwer OAuth (pola zastrzeżone), dlatego ich tu nie ma
        return { org_id: claims.organizationId, employee_id: claims.employeeId, authz_rev: claims.authzRevision };
      },
      schema: {
        oauthClient: { modelName: "authOAuthClient" },
        oauthResource: { modelName: "authOAuthResource" },
        oauthClientResource: { modelName: "authOAuthClientResource" },
        oauthRefreshToken: { modelName: "authOAuthRefreshToken" },
        oauthAccessToken: { modelName: "authOAuthAccessToken" },
        oauthConsent: { modelName: "authOAuthConsent" },
        oauthClientAssertion: { modelName: "authOAuthClientAssertion" },
      },
    }),
    // MFA (ADR-0117): aplikacja z kodami, kody zapasowe i zaufane urządzenie. Po haśle wtyczka usuwa sesję
    // i prosi o drugi składnik, gdy konto ma MFA (także konto z samymi kluczami dostępu).
    twoFactor({
      issuer: "Monorise",
      totpOptions: { digits: 6, period: 30 },
      backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
      trustDeviceMaxAge: TRUST_DEVICE_MAX_AGE_SECONDS,
      accountLockout: { maxFailedAttempts: MFA_MAX_FAILED_ATTEMPTS, durationSeconds: MFA_LOCKOUT_SECONDS },
      schema: { twoFactor: { modelName: "authTwoFactor" } },
    }),
    // Klucze dostępu (WebAuthn): zawsze z potwierdzeniem osoby na urządzeniu, tylko dla adresu logowania
    passkey({
      rpID: new URL(config.authUrl).hostname,
      rpName: "Monorise",
      origin: new URL(config.authUrl).origin,
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      schema: { passkey: { modelName: "authPasskey" } },
    }),
    // Zasady MFA Monorise: musi stać po twoFactor i passkey
    monoriseMfa(),
    // Nowe hasło nie może być na liście haseł z wycieków (ADR-0024): musi stać przed passwordAttempts
    leakedPasswords(),
    // Limit błędnych haseł na konto i na adres (ADR-0024): musi stać po twoFactor
    passwordAttempts(),
    // Wejście operatora Monorise w trybie wsparcia (ADR-0119)
    monoriseSupport(),
    // Logowanie telefonu kodem QR z zalogowanego komputera (ADR-0126)
    monoriseQrSignIn(),
    // Kilka kont w jednej przeglądarce (ADR-0116); limit pilnuje też hooks.before przy logowaniu
    multiSession({ maximumSessions: MAX_BROWSER_ACCOUNTS }),
    // Ciasteczka sesji z akcji serwera Next.js (musi być ostatnia)
    nextCookies(),
  ],
});
