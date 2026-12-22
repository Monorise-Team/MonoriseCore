import { AcceptInvitationRequest } from "@core/contracts";
import type { NextRequest } from "next/server";
import { fail, ok } from "@/server/http";
import { acceptInvitation } from "@/server/invitations";
import { findInvitationReturnClient, LAST_APP_COOKIE } from "@/server/return-to-product";

/**
 * Aktywacja konta pracownika na podstawie linku zaproszenia: ustawienie hasła i zmiana statusu na ACTIVE.
 * `returnClientId`: aplikacja, z której osoba przyszła się zalogować, jeśli ma do niej dostęp (ADR-0118).
 */
export async function POST(request: NextRequest) {
  try {
    const input = AcceptInvitationRequest.parse(await request.json());
    const account = await acceptInvitation(input, {
      ipAddress: request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip"),
      userAgent: request.headers.get("user-agent"),
    });
    // Konto jest już aktywne: błąd przy szukaniu aplikacji nie może wyglądać jak nieudana aktywacja
    const returnClient = await findInvitationReturnClient(request.cookies.get(LAST_APP_COOKIE)?.value, account).catch(
      (error: unknown) => {
        console.error("Nie udało się ustalić aplikacji do powrotu po aktywacji", error);
        return null;
      },
    );
    return ok({ activated: true, returnClientId: returnClient?.clientId ?? null }, 200);
  } catch (error) {
    return fail(error);
  }
}
