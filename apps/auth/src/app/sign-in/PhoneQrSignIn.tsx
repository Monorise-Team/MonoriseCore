"use client";

import { Avatar, Button, Card } from "@monorise-team/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { qrCodeFromHash } from "@/lib/qr-sign-in";
import type { PhoneQrStatus } from "@/server/qr-sign-in";
import {
  abandonPhoneQrSignIn,
  claimQrCode,
  finishPhoneQrSignIn,
  readPhoneQrSignIn,
  type ClaimQrResult,
} from "@/server/qr-phone-actions";

const POLL_MS = 2_000;
const FAILED = "Nie udało się połączyć z Monorise.";
const ENDED = "Kod wygasł albo na komputerze wpisano inny numer.";

type Step =
  /** Czytamy adres strony i sprawdzamy kod. */
  | { name: "starting" }
  | { name: "number"; number: string }
  | { name: "account"; person: Extract<PhoneQrStatus, { step: "approved" }> }
  | { name: "ended"; reason: string }
  /** Bez kodu albo po rezygnacji: zwykłe logowanie. */
  | { name: "form" };

/** Kod z adresu strony albo `null`. Znika z adresu i z historii przeglądarki, zanim cokolwiek pójdzie do serwera. */
async function claimFromAddress(): Promise<ClaimQrResult | null> {
  const code = qrCodeFromHash(window.location.hash);
  if (!code) return null;
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  return claimQrCode(code, window.location.search).catch(() => ({ ok: false as const, error: FAILED }));
}

function QrCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
      <h1 className="font-display text-xl font-semibold">{title}</h1>
      {children}
    </Card>
  );
}

/**
 * Ekran po zeskanowaniu kodu QR w aplikacji (ADR-0126): numer do przepisania na komputer, a potem pytanie, czy to
 * właściwe konto. Bez kodu w adresie pokazuje `children`, czyli zwykłe logowanie.
 */
export function PhoneQrSignIn({ children }: { children: ReactNode }) {
  const [step, setStep] = useState<Step>({ name: "starting" });
  const [busy, setBusy] = useState(false);
  /** `null`: w adresie nie ma kodu. */
  const claim = useRef<Promise<ClaimQrResult | null> | null>(null);

  useEffect(() => {
    let stopped = false;
    // W trybie deweloperskim React uruchamia efekt dwa razy, a kod można zająć tylko raz
    claim.current ??= claimFromAddress();
    void claim.current.then((result) => {
      if (stopped) return;
      if (!result) setStep({ name: "form" });
      else setStep(result.ok ? { name: "number", number: result.number } : { name: "ended", reason: result.error });
    });
    return () => {
      stopped = true;
    };
  }, []);

  const waiting = step.name === "number";
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const status = await readPhoneQrSignIn().catch(() => null);
      if (stopped) return;
      if (status?.step === "approved") setStep({ name: "account", person: status });
      else if (status?.step === "ended") setStep({ name: "ended", reason: ENDED });
      else timer = setTimeout(() => void poll(), POLL_MS);
    }
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting]);

  async function finish() {
    setBusy(true);
    const result = await finishPhoneQrSignIn(window.location.search).catch(() => ({
      ok: false as const,
      error: FAILED,
    }));
    if (result.ok) {
      window.location.href = result.url;
      return;
    }
    setBusy(false);
    setStep({ name: "ended", reason: result.error });
  }

  function leave() {
    void abandonPhoneQrSignIn().catch(() => undefined);
    setStep({ name: "form" });
  }

  switch (step.name) {
    case "form":
      return children;
    case "starting":
      return (
        <QrCard title="Logowanie">
          <p role="status" className="text-sm text-text-tertiary">
            Sprawdzanie…
          </p>
        </QrCard>
      );
    case "number":
      return (
        <QrCard title="Wpisz ten numer na komputerze">
          <p
            role="status"
            aria-label={`Numer ${step.number}`}
            className="rounded-lg bg-bg-tertiary py-6 text-center font-display text-6xl font-semibold tracking-widest text-text-primary tabular-nums"
          >
            {step.number}
          </p>
          <p className="text-sm text-text-secondary">
            Okno „Zaloguj telefon” na komputerze pyta o ten numer. Masz na to 2 minuty. Zostaw ten ekran otwarty.
          </p>
          <Button variant="ghost" size="sm" onClick={leave}>
            Zaloguj się hasłem
          </Button>
        </QrCard>
      );
    case "account":
      return (
        <QrCard title="Czy to Twoje konto?">
          <div className="flex items-center gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3">
            <Avatar name={step.person.name} seed={step.person.name} size="md" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium break-words text-text-primary">{step.person.name}</span>
              <span className="text-xs break-words text-text-tertiary">{step.person.organizationName}</span>
            </span>
          </div>
          <div className="flex flex-col gap-2">
            <Button variant="primary" size="lg" disabled={busy} onClick={() => void finish()}>
              {busy ? "Logowanie…" : "Kontynuuj"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={leave}>
              To nie moje konto
            </Button>
          </div>
        </QrCard>
      );
    case "ended":
      return (
        <QrCard title="Nie udało się zalogować kodem">
          <p role="alert" className="text-sm text-text-secondary">
            {step.reason} Zamknij ten ekran, utwórz na komputerze nowy kod i zeskanuj go jeszcze raz.
          </p>
          <Button variant="secondary" onClick={() => setStep({ name: "form" })}>
            Zaloguj się hasłem
          </Button>
        </QrCard>
      );
  }
}
