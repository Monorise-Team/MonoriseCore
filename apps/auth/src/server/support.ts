import "server-only";
import type { OAuthProviderExtension } from "@better-auth/oauth-provider";
import { ADMIN_CLIENT_ID, type SupportTokenClaims } from "@core/contracts";
import { isSupportUser, redeemSupportTicket, supportEntryClaims } from "@core/db";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { db } from "./db";
import { findReturnClient } from "./return-to-product";

/**
 * Wejście operatora Monorise do aplikacji firmy w trybie wsparcia (ADR-0119). MonoriseAdmin wysyła formularzem
 * jednorazowy bilet, a Core zakłada krótką sesję osoby wsparcia. Ta osoba nie ma hasła ani konta w firmie, więc
 * nie zaloguje się inaczej, a jej tokeny dostaje tylko aplikacja, dla której wydano bilet.
 */
export const SUPPORT_ENTER_PATH = "/support/enter";
/** Ile czasu od wejścia operator ma na przejście przez logowanie aplikacji. Potem potrzebny jest nowy bilet. */
export const SUPPORT_SIGN_IN_WINDOW_MS = 5 * 60_000;
/** Odmowa wydania i odświeżenia tokenu, gdy zgoda już nie działa albo pyta inna aplikacja. */
export const SUPPORT_ACCESS_ENDED = "support_access_ended";

export { isSupportUser };

/** Dane sesji wsparcia albo `null`, gdy zgoda już nie działa. Sesja kończy się najpóźniej razem ze zgodą. */
export async function supportSessionData(userId: string) {
  const entry = await supportEntryClaims(db, userId);
  if (!entry) return null;
  const expiresAt = new Date(Math.min(Date.now() + SUPPORT_SIGN_IN_WINDOW_MS, entry.expiresAt.getTime()));
  return { expiresAt, mfa: true, amr: "support" };
}

/**
 * Pola tokenu wsparcia zamiast `employee_id`. Zgodę sprawdzamy przy każdym wydaniu i odświeżeniu, więc po jej
 * odwołaniu dostęp gaśnie najpóźniej z końcem 5-minutowego tokenu.
 */
export function supportTokenClaims(): OAuthProviderExtension {
  return {
    claims: {
      accessToken: async ({ user, client, grantType }) => {
        if (!user || !isSupportUser(user)) return {};
        const entry = await supportEntryClaims(db, user.id);
        const inTime =
          grantType !== "authorization_code" ||
          (entry !== null && Date.now() - entry.enteredAt.getTime() <= SUPPORT_SIGN_IN_WINDOW_MS);
        if (!entry || entry.clientId !== client.clientId || !inTime) {
          throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: SUPPORT_ACCESS_ENDED });
        }
        return {
          org_id: entry.organizationId,
          support_grant_id: entry.grantId,
          support_exp: Math.floor(entry.expiresAt.getTime() / 1000),
          act: { sub: entry.operatorId },
          authz_rev: 0,
        } satisfies Omit<SupportTokenClaims, "sub" | "mfa">;
      },
    },
  };
}

/** Trasy, którymi osoba wsparcia mogłaby zmienić swoje dane albo dodać sobie trwałe logowanie. */
const BLOCKED_PATHS: ReadonlySet<string> = new Set([
  "/update-user",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
]);

export function monoriseSupport() {
  return {
    id: "monorise-support",
    endpoints: {
      /** Tylko z serwera (`SERVER_ONLY`): trasa `/support/enter` sprawdza najpierw, skąd przyszedł formularz. */
      enterSupport: createAuthEndpoint(
        SUPPORT_ENTER_PATH,
        { method: "POST", body: z.object({ ticket: z.string() }), metadata: { SERVER_ONLY: true } },
        async (ctx) => {
          const entry = await redeemSupportTicket(db, ctx.body.ticket);
          const user = entry && (await ctx.context.internalAdapter.findUserById(entry.userId));
          const session = user && (await ctx.context.internalAdapter.createSession(user.id, true));
          if (!session) {
            throw new APIError("FORBIDDEN", { code: "SUPPORT_TICKET_INVALID", message: "Bilet wejścia nie działa" });
          }
          // Bez „pamiętaj mnie”: odczyt sesji nie wydłuży jej do 7 dni
          await setSessionCookie(ctx, { session, user }, true);
          return ctx.json({ clientId: entry.clientId });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => BLOCKED_PATHS.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (session && isSupportUser(session.user)) {
              throw new APIError("FORBIDDEN", { message: "W trybie wsparcia nie można zmieniać konta" });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** Czy formularz z biletem przyszedł z MonoriseAdmin; adres znamy tylko z rejestru klientów OAuth. */
export async function isAdminOrigin(origin: string | null): Promise<boolean> {
  const admin = origin ? await findReturnClient(ADMIN_CLIENT_ID) : null;
  return admin !== null && new URL(admin.uri).origin === origin;
}
