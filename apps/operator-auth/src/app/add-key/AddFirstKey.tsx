"use client";

import { Button, Card, TextField } from "@monorise-team/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { authClient, failureCode } from "@/lib/auth-client";
import { keyErrorMessage } from "@/lib/key-errors";

type Invitation = { email: string; name: string };

export function AddFirstKey() {
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [keyName, setKeyName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const token = window.location.hash.slice(1);
    // Token znika z paska adresu i historii od razu po odczytaniu
    window.history.replaceState(null, "", window.location.pathname);
    void (async () => {
      const { data, error: failure } = await authClient.$fetch<Invitation>("/operator/open-invitation", {
        method: "POST",
        body: { token: token || "-" },
      });
      if (data) {
        setInvitation(data);
        return;
      }
      const code = failureCode(failure);
      setSignedIn(code === "SIGNED_IN");
      setError(keyErrorMessage(code));
    })();
  }, []);

  async function addKey(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error: failure } = await authClient.passkey.addPasskey({ name: keyName.trim(), createSession: true });
    if (failure) {
      setBusy(false);
      setError(keyErrorMessage(failureCode(failure)));
      return;
    }
    window.location.href = "/";
  }

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-xl font-semibold">Dodaj swój klucz dostępu</h1>
        <p className="text-sm text-text-tertiary">
          {invitation
            ? `Konto operatora: ${invitation.name} (${invitation.email}). Klucz zastąpi hasło: potwierdzisz go odciskiem palca, twarzą albo PIN-em urządzenia.`
            : error
              ? "Nie można dodać klucza z tego linku."
              : "Sprawdzam link…"}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {signedIn ? (
        <Button asChild variant="secondary">
          <a href="/">Pokaż zalogowane konto</a>
        </Button>
      ) : null}
      {invitation ? (
        <form className="flex flex-col gap-3" onSubmit={addKey}>
          <TextField
            label="Nazwa klucza"
            placeholder="np. MacBook"
            maxLength={60}
            value={keyName}
            onChange={(event) => setKeyName(event.target.value)}
            required
          />
          <Button type="submit" variant="primary" size="lg" disabled={busy}>
            {busy ? "Czekam na klucz…" : "Dodaj klucz"}
          </Button>
        </form>
      ) : null}
    </Card>
  );
}
