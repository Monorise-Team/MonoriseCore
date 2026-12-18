"use client";

import type { ApiResponse } from "@core/contracts";
import { Avatar, Button } from "@monorise-team/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { type AccountActionResult, signOutAccount, switchAccount } from "@/server/account-actions";
import type { BrowserAccountView } from "@/server/browser-accounts";

export function DomainActions({ devTrust }: { devTrust: boolean }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify(trustLocally: boolean) {
    setBusy(true);
    setMessage(null);
    const response = await fetch("/api/organization/domain/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trustLocally }),
    });
    const body = (await response.json()) as ApiResponse<{ status: string }>;
    setBusy(false);
    if (body.data?.status === "VERIFIED") router.refresh();
    else
      setMessage(
        body.error?.message ??
          "Nie widzimy jeszcze rekordu. Zmiany w DNS potrafią potrwać do kilku godzin; spróbuj później.",
      );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => verify(false)}>
          Sprawdź rekord
        </Button>
        {devTrust ? (
          <Button variant="ghost" disabled={busy} onClick={() => verify(true)}>
            Potwierdź bez DNS (tylko lokalnie)
          </Button>
        ) : null}
      </div>
      {message ? <p className="text-sm text-text-tertiary">{message}</p> : null}
    </div>
  );
}

export function ReturnToProductAction({ href, label }: { href: string; label: string }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-bg-tertiary p-4">
      <p className="text-sm text-text-primary">Firma jest gotowa. Możesz wrócić do aplikacji, z której zaczynasz.</p>
      <div>
        <Button asChild variant="primary" size="md">
          <a href={href}>{label}</a>
        </Button>
      </div>
    </div>
  );
}

export function BrowserAccounts({
  accounts,
  canAddAccount,
}: {
  accounts: BrowserAccountView[];
  canAddAccount: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = accounts.filter((account) => !account.active);
  const active = accounts.find((account) => account.active);

  async function run(action: () => Promise<AccountActionResult>, afterSuccess: (result: AccountActionResult) => void) {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (result.ok) afterSuccess(result);
    else setError(result.error);
  }

  return (
    <div className="flex flex-col gap-3 border-t border-border-primary pt-4">
      {others.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-text-secondary">Inne konta w tej przeglądarce</h2>
          <ul className="flex flex-col gap-2">
            {others.map((account) => (
              <li
                key={account.sessionId}
                className="flex items-center gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3"
              >
                <Avatar name={account.name} seed={account.email} size="sm" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-text-primary">{account.email}</span>
                  <span className="truncate text-xs text-text-tertiary">{account.organizationName}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    run(
                      () => switchAccount(account.sessionId),
                      () => router.refresh(),
                    )
                  }
                >
                  Przełącz
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {canAddAccount ? (
          <Button asChild variant="ghost">
            <Link href="/sign-in">Dodaj konto</Link>
          </Button>
        ) : null}
        {active && others.length > 0 ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              run(
                () => signOutAccount(active.sessionId),
                (result) => (result.ok && (result.remaining ?? 0) > 0 ? router.refresh() : router.push("/sign-in")),
              )
            }
          >
            Wyloguj z tego konta
          </Button>
        ) : null}
        <Button
          variant="secondary"
          disabled={busy}
          onClick={async () => {
            await authClient.signOut();
            router.push("/sign-in");
          }}
        >
          {others.length > 0 ? "Wyloguj ze wszystkich kont" : "Wyloguj się"}
        </Button>
      </div>
    </div>
  );
}
