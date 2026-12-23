import { headers } from "next/headers";
import { normalizeLoginHint } from "@/server/account-chooser";
import { listBrowserAccounts } from "@/server/browser-accounts";
import { findSignInReturn, isPhoneClient, parseClientId } from "@/server/return-to-product";
import { SignInForm } from "./SignInForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Zaloguj się — Monorise" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{
    activated?: string | string[];
    reset?: string | string[];
    client_id?: string | string[];
    login_hint?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const activated = params.activated === "1";
  const passwordReset = params.reset === "1";
  const clientId = parseClientId(params.client_id) ?? undefined;
  // Aplikacja wskazała konto (ADR-0116): adres wpisany w formularz, hasło zawsze trzeba podać
  const loginHint = normalizeLoginHint(params.login_hint) ?? undefined;
  const browserAccounts = await listBrowserAccounts(await headers());
  // Po aktywacji zaproszenia powrót do aplikacji (ADR-0118); adres wyłącznie z rejestru klientów OAuth
  const returnTo = activated ? await findSignInReturn(clientId) : null;
  const phone = await isPhoneClient(clientId);
  return (
    <SignInForm
      activated={activated}
      passwordReset={passwordReset}
      clientId={clientId}
      phone={phone}
      returnTo={returnTo ?? undefined}
      loginHint={loginHint}
      addingAccount={browserAccounts.length > 0}
    />
  );
}
