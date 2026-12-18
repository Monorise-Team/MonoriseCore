import "server-only";
import { accountClaims, withOrganization } from "@core/db";
import { canSignIn } from "./account-chooser";
import { auth } from "./auth";
import { db } from "./db";

/**
 * Konto zalogowane w tej przeglądarce (ADR-0116). `sessionToken` zostaje na serwerze: do przeglądarki
 * trafia tylko `sessionId`, a wybór i wylogowanie szukają tokenu ponownie po identyfikatorze sesji.
 */
export interface BrowserAccount {
  sessionId: string;
  sessionToken: string;
  accountId: string;
  email: string;
  organizationId: string;
  employeeId: string;
}

/** Konto do pokazania na ekranie wyboru i na stronie konta (bez tokenu sesji). */
export interface BrowserAccountView {
  sessionId: string;
  email: string;
  name: string;
  organizationName: string;
  active: boolean;
}

/**
 * Konta z sesjami w tej przeglądarce (ciasteczka wtyczki wielu sesji, sprawdzone podpisem i w bazie), tylko
 * te, które mogą się teraz logować: aktywne konto w firmie, która nie jest wstrzymana ani usunięta.
 */
export async function listBrowserAccounts(headers: Headers): Promise<BrowserAccount[]> {
  const deviceSessions = await auth.api.listDeviceSessions({ headers });
  const accounts = await Promise.all(
    deviceSessions.map(async ({ session, user }): Promise<BrowserAccount | null> => {
      const claims = await accountClaims(db, user.id);
      if (!claims || !canSignIn(claims)) return null;
      return {
        sessionId: session.id,
        sessionToken: session.token,
        accountId: user.id,
        email: user.email.toLowerCase(),
        organizationId: claims.organizationId,
        employeeId: claims.employeeId,
      };
    }),
  );
  return accounts.filter((account): account is BrowserAccount => account !== null);
}

/** Imię i nazwisko oraz nazwa firmy dla każdego konta (każda firma w swojej transakcji z RLS). */
export async function describeBrowserAccounts(
  accounts: BrowserAccount[],
  activeSessionId: string | null,
): Promise<BrowserAccountView[]> {
  return Promise.all(
    accounts.map(async (account) => {
      const { organization, employee } = await withOrganization(db, account.organizationId, async (tx) => {
        const [organization, employee] = await Promise.all([
          tx.organization.findUnique({ where: { id: account.organizationId }, select: { name: true } }),
          tx.employee.findUnique({
            where: { id: account.employeeId },
            select: { firstName: true, lastName: true },
          }),
        ]);
        return { organization, employee };
      });
      return {
        sessionId: account.sessionId,
        email: account.email,
        name: employee ? `${employee.firstName} ${employee.lastName}`.trim() : account.email,
        organizationName: organization?.name ?? "",
        active: account.sessionId === activeSessionId,
      };
    }),
  );
}
