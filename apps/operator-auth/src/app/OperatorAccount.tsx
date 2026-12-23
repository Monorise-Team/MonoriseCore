"use client";

import { Button, Card, ConfirmDialog, InputDialog } from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { authClient, failureCode } from "@/lib/auth-client";
import { keyErrorMessage } from "@/lib/key-errors";
import type { EventView, KeyView } from "@/server/account";

const formatDate = (value: string) =>
  new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Warsaw" }).format(
    new Date(value),
  );

export function OperatorAccount({
  name,
  email,
  keys,
  events,
  adminUrl,
}: {
  name: string;
  email: string;
  keys: KeyView[];
  events: EventView[];
  adminUrl: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<KeyView | null>(null);

  /** Zmiana kluczy. Gdy od logowania minęło 10 minut, serwer prosi najpierw o użycie klucza jeszcze raz. */
  async function change(action: () => Promise<{ error: object | null }>) {
    setBusy(true);
    setError(null);
    let { error: failure } = await action();
    if (failureCode(failure) === "SESSION_NOT_FRESH") {
      ({ error: failure } = await authClient.signIn.passkey());
      if (!failure) ({ error: failure } = await action());
    }
    setBusy(false);
    if (failure) setError(keyErrorMessage(failureCode(failure)));
    router.refresh();
  }

  async function signOut() {
    setBusy(true);
    await authClient.signOut();
    window.location.href = "/sign-in";
  }

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-lg flex-col gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-xl font-semibold">{name}</h1>
        <p className="text-sm break-words text-text-tertiary">{email} · operator Monorise</p>
      </div>

      <section className="flex flex-col gap-3" aria-labelledby="keys-heading">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="keys-heading" className="text-sm font-medium text-text-primary">
              Klucze dostępu
            </h2>
            <p className="text-sm text-text-tertiary">
              {keys.length === 1
                ? "Dodaj drugi klucz, najlepiej na innym urządzeniu. Bez niego zgubienie tego jednego odetnie dostęp."
                : "Logujesz się dowolnym z nich."}
            </p>
          </div>
          <Button
            variant={keys.length === 1 ? "primary" : "secondary"}
            size="sm"
            className="shrink-0"
            disabled={busy}
            onClick={() => setAdding(true)}
          >
            Dodaj klucz
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <ul className="flex flex-col rounded-lg border border-border-primary bg-bg-secondary px-3">
          {keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 border-t border-border-primary py-2 first:border-t-0">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-text-primary">{key.name ?? "Klucz bez nazwy"}</span>
                <span className="text-xs text-text-tertiary">
                  {key.createdAt ? `Dodany ${formatDate(key.createdAt)}` : null}
                  {key.synced ? " · zsynchronizowany między urządzeniami" : null}
                </span>
              </span>
              {keys.length > 1 ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  aria-label={`Usuń klucz ${key.name ?? "bez nazwy"}`}
                  onClick={() => setRemoving(key)}
                >
                  Usuń
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="events-heading">
        <h2 id="events-heading" className="text-sm font-medium text-text-primary">
          Ostatnia aktywność
        </h2>
        <ul className="flex flex-col gap-2">
          {events.map((event) => (
            <li key={event.id} className="flex flex-col text-sm">
              <span className="break-words text-text-secondary">{event.label}</span>
              <span className="text-xs text-text-tertiary">
                {formatDate(event.createdAt)} · {event.origin}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <div className="flex flex-wrap gap-2 border-t border-border-primary pt-4">
        {adminUrl ? (
          <Button asChild variant="primary">
            <a href={adminUrl}>Otwórz MonoriseAdmin</a>
          </Button>
        ) : null}
        <Button variant="ghost" disabled={busy} onClick={signOut}>
          Wyloguj się
        </Button>
      </div>

      <InputDialog
        open={adding}
        onOpenChange={setAdding}
        title="Dodaj klucz"
        description="Po zapisaniu nazwy przeglądarka poprosi o klucz: to urządzenie, telefon albo klucz sprzętowy."
        label="Nazwa klucza"
        placeholder="np. telefon"
        validate={(value) => (value.trim().length > 60 ? "Najwyżej 60 znaków" : null)}
        confirmLabel="Dalej"
        onConfirm={(value) => {
          setAdding(false);
          void change(() => authClient.passkey.addPasskey({ name: value.trim() }));
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title="Usunąć klucz?"
        description={`Klucz „${removing?.name ?? "bez nazwy"}” przestanie logować do MonoriseAdmin.`}
        confirmLabel="Usuń klucz"
        danger
        onConfirm={() => {
          const id = removing?.id;
          setRemoving(null);
          if (id) void change(() => authClient.$fetch("/operator/remove-key", { method: "POST", body: { id } }));
        }}
      />
    </Card>
  );
}
