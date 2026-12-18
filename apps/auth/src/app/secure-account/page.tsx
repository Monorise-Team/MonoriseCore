import { accountClaims, withOrganization } from "@core/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { signedOAuthQuery } from "@/server/account-chooser";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import { mfaRequirement } from "@/server/mfa";
import { getMfaStatus } from "@/server/mfa-account";
import { findReturnClient } from "@/server/return-to-product";
import { SecureAccount } from "./SecureAccount";

export const dynamic = "force-dynamic";
export const metadata = { title: "Zabezpiecz konto — Monorise" };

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
 * „Zabezpiecz konto” (ADR-0117). Core kieruje tu po logowaniu konto, które musi mieć MFA (Owner, rola
 * z uprawnieniem zmieniającym dane, firma wymagająca MFA od wszystkich), a ta sesja go nie przeszła.
 * Ekranu nie da się pominąć: serwer OAuth i strona konta sprawdzają to przy każdym powrocie.
 */
export default async function SecureAccountPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const raw = toSearch(await searchParams);
  const search = signedOAuthQuery(raw) ? raw : null;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(search ? `/sign-in?${search}` : "/sign-in");
  const claims = await accountClaims(db, session.user.id);
  if (!claims) redirect("/sign-in");

  const [reason, status, organizationName, client] = await Promise.all([
    mfaRequirement(session.user.id),
    getMfaStatus(session.user.id),
    withOrganization(db, claims.organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({
        where: { id: claims.organizationId },
        select: { name: true },
      });
      return organization?.name ?? null;
    }),
    search ? findReturnClient(new URLSearchParams(search).get("client_id")) : Promise.resolve(null),
  ]);
  const sessionHasMfa = (session.session as { mfa?: unknown }).mfa === true;

  return (
    <SecureAccount
      reason={reason}
      status={status}
      satisfied={reason === null || sessionHasMfa}
      search={search}
      sessionId={session.session.id}
      organizationName={organizationName}
      productName={client?.name ?? null}
    />
  );
}
