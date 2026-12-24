import "server-only";
import type { OAuthProviderExtension } from "@better-auth/oauth-provider";
import type { PasskeyOptions } from "@better-auth/passkey";
import {
  isActiveOperator,
  operatorByInvitation,
  recordAdditionalPasskey,
  recordOperatorEvent,
  redeemInvitation,
  removeOperatorPasskey,
  type RequestInfo,
} from "@core/operator-db";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getIP, getSessionFromCtx } from "better-auth/api";
import { z } from "zod";
import { config } from "./config";
import { db } from "./db";

/** Najdłuższy czas pracy bez ponownego użycia klucza. Potem kończą się sesja i tokeny MonoriseAdmin. */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
/** Zmiana kluczy wymaga świeżego logowania: sama skradziona sesja nie doda trwałego klucza. */
export const FRESH_SESSION_MS = 10 * 60_000;
/** Ile czasu od otwarcia linku jest na dodanie klucza. */
const INVITATION_COOKIE_SECONDS = 10 * 60;

export const OPEN_INVITATION_PATH = "/operator/open-invitation";
export const REMOVE_KEY_PATH = "/operator/remove-key";

/**
 * Jedyne trasy logowania operatorów. Reszta biblioteki (rejestracja, hasła, zmiana danych, usuwanie konta, tokeny
 * poza MonoriseAdmin, także trasy dodane w jej kolejnych wersjach) odpowiada 404.
 */
export const ALLOWED_PATHS: ReadonlySet<string> = new Set([
  "/get-session",
  "/sign-out",
  "/jwks",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-authentication",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  OPEN_INVITATION_PATH,
  REMOVE_KEY_PATH,
  "/oauth2/authorize",
  "/oauth2/token",
  "/oauth2/userinfo",
  "/oauth2/revoke",
  "/oauth2/end-session",
]);

const REGISTRATION_PATHS: ReadonlySet<string> = new Set([
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
]);
/** Sesję daje tylko podpis kluczem: przy logowaniu albo zaraz po dodaniu klucza z linku. */
const SESSION_PATHS: ReadonlySet<string> = new Set(["/passkey/verify-authentication", "/passkey/verify-registration"]);

/** Adres osoby według load balancera (`OPERATOR_TRUSTED_PROXIES`): początek `X-Forwarded-For` może wpisać ona sama. */
export function requestInfo(headers: Headers | undefined, trustedProxies = config.trustedProxies): RequestInfo {
  const ipAddress = { trustedProxies: [...trustedProxies], ipv6Subnet: 128 };
  return {
    ipAddress: headers ? getIP(headers, { advanced: { ipAddress } }) : null,
    userAgent: headers?.get("user-agent") ?? null,
  };
}

const invitationInvalid = () =>
  new APIError("BAD_REQUEST", { code: "INVITATION_INVALID", message: "Ten link nie działa albo był już użyty" });

const invitationCookie = (ctx: GenericEndpointContext) =>
  ctx.context.createAuthCookie("operator_invitation", { maxAge: INVITATION_COOKIE_SECONDS });

async function invitationToken(ctx: GenericEndpointContext): Promise<string | null> {
  return (await ctx.getSignedCookie(invitationCookie(ctx).name, ctx.context.secret)) || null;
}

/** Sesja z logowania sprzed najwyżej 10 minut; starsza musi najpierw użyć klucza jeszcze raz. */
async function requireFreshSession(ctx: GenericEndpointContext) {
  const session = await getSessionFromCtx(ctx);
  if (!session) throw new APIError("UNAUTHORIZED", { code: "SESSION_REQUIRED", message: "Zaloguj się" });
  if (Date.now() - new Date(session.session.createdAt).getTime() > FRESH_SESSION_MS) {
    throw new APIError("FORBIDDEN", { code: "SESSION_NOT_FRESH", message: "Potwierdź najpierw swoim kluczem" });
  }
  return session;
}

/** Kto dodaje klucz: osoba z linku (bez sesji) albo zalogowany operator. */
export const operatorRegistration: NonNullable<PasskeyOptions["registration"]> = {
  requireSession: false,
  resolveUser: async ({ ctx }) => {
    const token = await invitationToken(ctx);
    const operator = token ? await operatorByInvitation(db, token) : null;
    if (!operator) throw invitationInvalid();
    return { id: operator.id, name: operator.email, displayName: operator.displayName };
  },
  // Po sprawdzeniu podpisu, tuż przed zapisem klucza: tu link zostaje zużyty
  afterVerification: async ({ ctx, user }) => {
    const input = {
      operatorId: user.id,
      keyName: (ctx.body as { name?: string } | undefined)?.name,
      request: requestInfo(ctx.headers),
    };
    if (await getSessionFromCtx(ctx)) {
      if (await recordAdditionalPasskey(db, input)) return;
      throw new APIError("BAD_REQUEST", { code: "TOO_MANY_PASSKEYS", message: "Konto ma już komplet kluczy" });
    }
    const token = await invitationToken(ctx);
    if (!token || !(await redeemInvitation(db, { ...input, token }))) throw invitationInvalid();
    const cookie = invitationCookie(ctx);
    ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
  },
};

/** Nowa sesja: tylko z podpisu kluczem, tylko dla czynnego operatora i zawsze z wpisem w dzienniku. */
export async function allowOperatorSession(
  session: { userId: string },
  ctx: GenericEndpointContext | null | undefined,
): Promise<boolean> {
  if (!ctx || !SESSION_PATHS.has(ctx.path)) return false;
  const active = await isActiveOperator(db, session.userId);
  await recordOperatorEvent(db, {
    operatorId: session.userId,
    source: "BROWSER",
    type: active ? "operator.signed_in" : "operator.sign_in_refused",
    request: requestInfo(ctx.headers),
  });
  if (active) return true;
  throw new APIError("FORBIDDEN", { code: "OPERATOR_DISABLED", message: "To konto operatora jest wyłączone" });
}

/**
 * Token dla MonoriseAdmin powstaje tylko w trwającej sesji czynnego operatora. Biblioteka pozwala tokenowi
 * odświeżania przeżyć sesję (`offline_access`), a tu koniec sesji, wylogowanie i wyłączenie konta kończą dostęp
 * razem z 5-minutowym tokenem.
 */
export function operatorTokenClaims(): OAuthProviderExtension {
  return {
    claims: {
      accessToken: async ({ user, sessionId }) => {
        if (!user || !sessionId || !(await isActiveOperator(db, user.id))) {
          throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "operator_session_ended" });
        }
        return { operator_name: user.name };
      },
    },
  };
}

/** Zasady logowania operatorów wokół wtyczki passkey (ADR-0025). */
export function operatorRules() {
  return {
    id: "monorise-operator-rules",
    onRequest: async (request, ctx) => {
      const base = new URL(ctx.baseURL).pathname;
      const { pathname } = new URL(request.url);
      const path = pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
      if (ALLOWED_PATHS.has(path)) return;
      return { response: Response.json({ code: "NOT_FOUND", message: "Nie ma takiej trasy" }, { status: 404 }) };
    },
    endpoints: {
      /** Otwiera link: token zostaje w ciasteczku tylko dla serwera, więc nie trafia do adresów ani dzienników. */
      openInvitation: createAuthEndpoint(
        OPEN_INVITATION_PATH,
        { method: "POST", body: z.object({ token: z.string().min(1).max(100) }) },
        async (ctx) => {
          if (await getSessionFromCtx(ctx)) {
            throw new APIError("CONFLICT", { code: "SIGNED_IN", message: "Najpierw wyloguj zalogowane konto" });
          }
          const operator = await operatorByInvitation(db, ctx.body.token);
          if (!operator) throw invitationInvalid();
          const cookie = invitationCookie(ctx);
          await ctx.setSignedCookie(cookie.name, ctx.body.token, ctx.context.secret, cookie.attributes);
          return ctx.json({ email: operator.email, name: operator.displayName });
        },
      ),
      removeOperatorKey: createAuthEndpoint(
        REMOVE_KEY_PATH,
        { method: "POST", body: z.object({ id: z.uuid() }) },
        async (ctx) => {
          const { user } = await requireFreshSession(ctx);
          const result = await removeOperatorPasskey(db, {
            operatorId: user.id,
            passkeyId: ctx.body.id,
            request: requestInfo(ctx.headers),
          });
          if (result === "NOT_FOUND") {
            throw new APIError("NOT_FOUND", { code: "KEY_NOT_FOUND", message: "Nie ma takiego klucza" });
          }
          if (result === "LAST_KEY") {
            throw new APIError("CONFLICT", { code: "LAST_KEY", message: "Ostatniego klucza nie można usunąć" });
          }
          return ctx.json({ removed: true });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => REGISTRATION_PATHS.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            // Bez sesji decyduje link (resolveUser i afterVerification)
            if (await getSessionFromCtx(ctx)) await requireFreshSession(ctx);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
