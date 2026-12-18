"use client";

import { Avatar, Badge, Button, Card } from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { continueAsAccount } from "@/server/account-actions";
import type { BrowserAccountView } from "@/server/browser-accounts";

export function AccountChooser({
  accounts,
  search,
  productName,
  autoSelectSessionId,
  addAccountHref,
  maxAccounts,
}: {
  accounts: BrowserAccountView[];
  search: string;
  productName: string | null;
  autoSelectSessionId: string | null;
  addAccountHref: string | null;
  maxAccounts: number;
}) {
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoSelected = useRef(false);

  async function choose(sessionId: string) {
    setBusySessionId(sessionId);
    setError(null);
    const result = await continueAsAccount(sessionId, search);
    if (result.ok && result.url) {
      window.location.assign(result.url);
      return;
    }
    setBusySessionId(null);
    setError(result.ok ? "Nie udało się. Odśwież stronę i spróbuj ponownie." : result.error);
  }

  // Aplikacja wskazała konto, które jest w tej przeglądarce: wybór bez klikania
  useEffect(() => {
    if (!autoSelectSessionId || autoSelected.current) return;
    autoSelected.current = true;
    void choose(autoSelectSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tylko raz, przy wejściu na stronę
  }, [autoSelectSessionId]);

  const autoAccount = autoSelectSessionId ? accounts.find((a) => a.sessionId === autoSelectSessionId) : undefined;
  if (autoAccount && busySessionId === autoAccount.sessionId) {
    return (
      <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-2 p-6">
        <h1 className="font-display text-xl font-semibold">Logowanie</h1>
        <p role="status" className="text-sm text-text-tertiary">
          Kontynuujesz jako {autoAccount.email}…
        </p>
      </Card>
    );
  }

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-xl font-semibold">Wybierz konto</h1>
        <p className="text-sm text-text-tertiary">
          {productName ? `Którym kontem chcesz przejść do ${productName}?` : "Którym kontem chcesz kontynuować?"}
        </p>
      </div>

      <ul className="flex flex-col gap-2" aria-label="Konta zalogowane w tej przeglądarce">
        {accounts.map((account) => (
          <li key={account.sessionId}>
            <button
              type="button"
              disabled={busySessionId !== null}
              onClick={() => void choose(account.sessionId)}
              className="flex w-full items-center gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3 text-left transition-colors hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
            >
              <Avatar name={account.name} seed={account.email} size="md" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium break-words text-text-primary">
                  {busySessionId === account.sessionId ? "Kontynuowanie…" : `Kontynuuj jako ${account.name}`}
                </span>
                <span className="truncate text-xs text-text-tertiary">
                  {account.email}
                  {account.organizationName ? ` · ${account.organizationName}` : ""}
                </span>
              </span>
              {account.active ? <Badge tone="neutral">aktywne</Badge> : null}
            </button>
          </li>
        ))}
      </ul>

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      {addAccountHref ? (
        <Button asChild variant="secondary" size="md">
          <Link href={addAccountHref}>Dodaj konto</Link>
        </Button>
      ) : (
        <p className="text-sm text-text-tertiary">
          W tej przeglądarce jest już {maxAccounts} kont. Żeby dodać kolejne, wyloguj jedno na stronie konta.
        </p>
      )}
    </Card>
  );
}
