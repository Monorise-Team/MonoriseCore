"use client";

import type { MfaRequirementReason } from "@core/db";
import { Button, Card } from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SecuritySection } from "@/app/account/SecuritySection";
import { signOutAccount } from "@/server/account-actions";
import type { MfaStatus } from "@/server/mfa-account";
import { continueAfterMfa } from "@/server/secure-account-actions";

function reasonText(reason: MfaRequirementReason | null, organizationName: string | null): string {
  const company = organizationName ? `firmy ${organizationName}` : "firmy";
  switch (reason) {
    case "OWNER":
      return `Jesteś właścicielem ${company}, więc Twoje konto musi mieć drugi składnik logowania.`;
    case "ORGANIZATION":
      return organizationName
        ? `Firma ${organizationName} wymaga drugiego składnika logowania od wszystkich.`
        : "Twoja firma wymaga drugiego składnika logowania od wszystkich.";
    default:
      return "Twoja rola w firmie pozwala zmieniać dane, więc Twoje konto musi mieć drugi składnik logowania.";
  }
}

/** Ekran „Zabezpiecz konto” (ADR-0117): dodanie drugiego składnika, zanim osoba wróci do produktu. */
export function SecureAccount({
  reason,
  status,
  satisfied,
  search,
  sessionId,
  organizationName,
  productName,
}: {
  reason: MfaRequirementReason | null;
  status: MfaStatus;
  satisfied: boolean;
  search: string | null;
  sessionId: string;
  organizationName: string | null;
  productName: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Sesja miała MFA już przy wejściu: przechodzimy dalej bez klikania. Po dodaniu metody na tym ekranie
  // czekamy na „Kontynuuj”, żeby osoba zdążyła zapisać kody zapasowe.
  const [satisfiedOnEntry] = useState(satisfied);
  const continued = useRef(false);

  async function proceed() {
    setBusy(true);
    setError(null);
    if (!search) {
      router.replace("/account");
      return;
    }
    const result = await continueAfterMfa(search);
    if (result.ok) {
      window.location.assign(result.url);
      return;
    }
    setBusy(false);
    setError(result.error);
  }

  async function signInAgain() {
    setBusy(true);
    setError(null);
    const result = await signOutAccount(sessionId);
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    window.location.assign(search ? `/sign-in?${search}` : "/sign-in");
  }

  useEffect(() => {
    if (!satisfiedOnEntry || continued.current) return;
    continued.current = true;
    void proceed();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tylko raz, przy wejściu na stronę
  }, [satisfiedOnEntry]);

  if (satisfiedOnEntry) {
    return (
      <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-2 p-6">
        <h1 className="font-display text-xl font-semibold">Logowanie</h1>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : (
          <p role="status" className="text-sm text-text-tertiary">
            Przechodzisz dalej…
          </p>
        )}
      </Card>
    );
  }

  const destination = productName ? `do ${productName}` : search ? "do aplikacji" : "do konta";
  // Konto ma już drugi składnik, ale ta sesja go nie przeszła (np. zalogowana przed jego dodaniem)
  const confirmOnly = status.enabled && !satisfied;

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-lg flex-col gap-5 p-6">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-xl font-semibold">Zabezpiecz konto</h1>
        <p className="text-sm text-text-secondary">{reasonText(reason, organizationName)}</p>
        <p className="text-sm text-text-tertiary">
          {confirmOnly
            ? `Konto ma już drugi składnik. Zaloguj się ponownie hasłem i kodem albo kluczem dostępu, żeby przejść ${destination}.`
            : `Dodaj klucz dostępu (odcisk palca, twarz, PIN urządzenia) albo aplikację z kodami. Potem przejdziesz ${destination}.`}
        </p>
      </div>

      {confirmOnly ? null : <SecuritySection status={status} required />}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-border-primary pt-4">
        {confirmOnly ? (
          <Button variant="primary" disabled={busy} onClick={signInAgain}>
            {busy ? "Wylogowywanie…" : "Zaloguj się ponownie"}
          </Button>
        ) : (
          <>
            {satisfied ? (
              <p role="status" className="text-sm text-success">
                Drugi składnik jest dodany.
              </p>
            ) : null}
            <Button variant="primary" disabled={busy || !satisfied} onClick={proceed}>
              {busy ? "Przechodzenie…" : "Kontynuuj"}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
