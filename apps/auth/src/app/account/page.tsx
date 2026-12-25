import { accountApps, accountClaims, withOrganization } from "@core/db";
import { Badge, Card } from "@monorise-team/ui";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { canSignIn, MAX_BROWSER_ACCOUNTS } from "@/server/account-chooser";
import { appLinks } from "@/server/app-links";
import { auth } from "@/server/auth";
import { describeBrowserAccounts, listBrowserAccounts } from "@/server/browser-accounts";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { canAccountManageOrganization, resolveAccountPendingDomainView } from "@/server/domains";
import { mfaRequirement } from "@/server/mfa";
import { getMfaStatus } from "@/server/mfa-account";
import { qrConfirmationMethods } from "@/server/qr-confirmation";
import { findReturnClient, resolveAccountReturnButton, RETURN_CLIENT_COOKIE } from "@/server/return-to-product";
import { BrowserAccounts, DomainActions, ReturnToProductAction } from "./AccountActions";
import { PhoneSignIn } from "./PhoneSignIn";
import { SecuritySection } from "./SecuritySection";
import { YourApps } from "./YourApps";

export const dynamic = "force-dynamic";
export const metadata = { title: "Konto firmy — Monorise" };

const STATUS = {
  PENDING_VERIFICATION: { label: "czeka na potwierdzenie domeny", tone: "warning" },
  ACTIVE: { label: "aktywna", tone: "success" },
  SUSPENDED: { label: "wstrzymana", tone: "danger" },
  OFFBOARDING: { label: "kończy współpracę", tone: "warning" },
  DELETED: { label: "usunięta", tone: "danger" },
} as const;

export default async function AccountPage() {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) redirect("/sign-in");
  const claims = await accountClaims(db, session.user.id);
  if (!claims) redirect("/sign-in");
  // Konto, które musi mieć MFA, a ta sesja go nie przeszła: najpierw „Zabezpiecz konto” (ADR-0117)
  const mfaRequired = (await mfaRequirement(session.user.id)) !== null;
  if (mfaRequired && (session.session as { mfa?: unknown }).mfa !== true) redirect("/secure-account");
  const { organization, employee, canManageDomains, apps } = await withOrganization(
    db,
    claims.organizationId,
    async (tx) => {
      const [organization, employee] = await Promise.all([
        tx.organization.findUniqueOrThrow({
          where: { id: claims.organizationId },
          include: { domains: { orderBy: { createdAt: "asc" } } },
        }),
        tx.employee.findUniqueOrThrow({ where: { id: claims.employeeId } }),
      ]);
      const hasPendingPrimary = organization.domains.some((d) => d.isPrimary && d.status !== "VERIFIED");
      const canManageDomains = hasPendingPrimary
        ? await canAccountManageOrganization(tx, {
            accountId: session.user.id,
            organizationId: claims.organizationId,
            ownerAccountId: organization.ownerAccountId,
            authzRevision: claims.authzRevision,
          })
        : false;
      const apps = await accountApps(tx, {
        id: session.user.id,
        status: claims.accountStatus,
        isOwner: organization.ownerAccountId === session.user.id,
      });
      return { organization, employee, canManageDomains, apps };
    },
  );
  const links = organization.status === "ACTIVE" ? appLinks(apps, session.user.email) : null;
  const status = STATUS[organization.status];
  const pending = organization.domains.find((d) => d.isPrimary && d.status !== "VERIFIED");
  const pendingView = pending
    ? resolveAccountPendingDomainView({
        organizationId: organization.id,
        domain: pending.domain,
        status: pending.status,
        canManage: canManageDomains,
        devTrust: config.devTrustDomains,
      })
    : null;
  const cookieStore = await cookies();
  const returnClientId = cookieStore.get(RETURN_CLIENT_COOKIE)?.value;
  const returnClient =
    organization.status === "ACTIVE" && !pending && session.user.emailVerified
      ? await findReturnClient(returnClientId)
      : null;
  // Konta zalogowane w tej przeglądarce (ADR-0116); aktywne jest to, którego dotyczy ta strona
  const browserAccounts = await describeBrowserAccounts(await listBrowserAccounts(requestHeaders), session.session.id);
  const mfaStatus = await getMfaStatus(session.user.id);
  const qrMethods = await qrConfirmationMethods(session.user.id);
  const returnButton = resolveAccountReturnButton({
    organizationStatus: organization.status,
    hasPendingPrimaryDomain: Boolean(pending),
    emailVerified: session.user.emailVerified,
    client: returnClient,
  });

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-lg flex-col gap-5 p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-xl font-semibold">{organization.name}</h1>
          <p className="text-sm text-text-tertiary">
            {employee.firstName} {employee.lastName} · {session.user.email}
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {pendingView ? (
        pendingView.canManage ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-text-secondary">
              Potwierdź, że domena <strong>{pendingView.domain}</strong> należy do firmy: dodaj w jej DNS rekord TXT,
              potem kliknij „Sprawdź rekord”.
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-bg-tertiary p-3 font-mono text-xs">
              <dt className="text-text-tertiary">Nazwa</dt>
              <dd className="break-all">{pendingView.txtHost}</dd>
              <dt className="text-text-tertiary">Wartość</dt>
              <dd className="break-all">{pendingView.txtValue}</dd>
            </dl>
            <DomainActions devTrust={pendingView.devTrust} />
          </div>
        ) : (
          <p className="text-sm text-text-secondary">
            Domena <strong>{pendingView.domain}</strong> czeka na potwierdzenie przez właściciela lub administratora
            firmy.
          </p>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-text-secondary">
            Domeny firmy: {organization.domains.map((d) => d.domain).join(", ")}. Produkty Monorise zalogują Cię tym
            kontem.
          </p>
          {returnButton ? <ReturnToProductAction href={returnButton.href} label={returnButton.label} /> : null}
        </div>
      )}

      {links ? <YourApps links={links} organizationName={organization.name} /> : null}

      {canSignIn(claims) ? (
        <PhoneSignIn
          accountId={session.user.id}
          email={session.user.email}
          organizationName={organization.name}
          methods={qrMethods}
        />
      ) : null}

      <SecuritySection status={mfaStatus} required={mfaRequired} />

      <BrowserAccounts accounts={browserAccounts} canAddAccount={browserAccounts.length < MAX_BROWSER_ACCOUNTS} />
    </Card>
  );
}
