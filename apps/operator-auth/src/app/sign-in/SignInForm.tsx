"use client";

import { Button, Card } from "@monorise-team/ui";
import { useState } from "react";
import { authClient, failureCode } from "@/lib/auth-client";
import { keyErrorMessage } from "@/lib/key-errors";

export function SignInForm({ fromAdmin }: { fromAdmin: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn() {
    setBusy(true);
    setError(null);
    const { data, error: failure } = await authClient.signIn.passkey();
    if (failure) {
      setBusy(false);
      setError(keyErrorMessage(failureCode(failure)));
      return;
    }
    // Logowanie z MonoriseAdmin: klient biblioteki sam przechodzi pod adres powrotu z kodem
    if ((data as { redirect?: unknown } | null)?.redirect !== true) window.location.href = "/";
  }

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-xl font-semibold">Logowanie operatorów</h1>
        <p className="text-sm text-text-tertiary">
          {fromAdmin
            ? "Użyj klucza dostępu, żeby otworzyć MonoriseAdmin."
            : "Dla zespołu Monorise. Loguje tylko klucz dostępu, bez hasła."}
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button variant="primary" size="lg" disabled={busy} onClick={signIn}>
        {busy ? "Czekam na klucz…" : "Zaloguj kluczem dostępu"}
      </Button>
      <p className="text-sm text-text-tertiary">
        Nie masz już żadnego swojego klucza? Poproś osobę, która zarządza kontami operatorów, o nowy link.
      </p>
    </Card>
  );
}
