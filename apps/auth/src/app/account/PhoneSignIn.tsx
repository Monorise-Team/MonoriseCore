"use client";

import { Button, Dialog, TextField } from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { QR_STEP_SECONDS } from "@/lib/qr-sign-in";
import type { QrConfirmationMethods } from "@/server/qr-confirmation";
import { closeQrSignIn, readQrSignIn, startQrSignIn, submitQrNumber } from "@/server/qr-computer-actions";

type Step =
  | { name: "confirm" }
  | { name: "code"; id: string; qr: string }
  | { name: "number"; id: string; phone: string }
  | { name: "done" }
  | { name: "ended"; reason: string };

const POLL_MS = 2_000;
const CODE_EXPIRED = "Kod działa 2 minuty i już wygasł.";
const FAILED = "Nie udało się. Sprawdź połączenie i spróbuj ponownie.";

const TITLES: Record<Step["name"], string> = {
  confirm: "Potwierdź, że to Ty",
  code: "Zeskanuj kod w aplikacji",
  number: "Jaki numer widzisz na telefonie?",
  done: "Numer się zgadza",
  ended: "Kod już nie działa",
};

function TimeLeft() {
  const [left, setLeft] = useState(QR_STEP_SECONDS);
  useEffect(() => {
    const end = Date.now() + QR_STEP_SECONDS * 1000;
    const timer = setInterval(() => setLeft(Math.max(0, Math.round((end - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums">
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
    </span>
  );
}

/**
 * „Zaloguj telefon” na stronie konta (ADR-0126): potwierdzenie osoby, kod QR na 2 minuty i numer, który pokazuje
 * telefon. Zamknięcie okna unieważnia kod.
 */
export function PhoneSignIn({
  accountId,
  email,
  organizationName,
  methods,
}: {
  accountId: string;
  email: string;
  organizationName: string;
  methods: QrConfirmationMethods;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingId = step?.name === "code" || step?.name === "number" ? step.id : null;

  function show(next: Step | null) {
    setStep(next);
    setError(null);
    setPassword("");
    setCode("");
    setNumber("");
  }

  function close() {
    if (pendingId) void closeQrSignIn(pendingId);
    show(null);
  }

  // Telefon zeskanował kod albo minął czas
  useEffect(() => {
    if (!pendingId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(id: string) {
      // Chwilowy brak sieci: pytamy dalej, a czas i tak pilnuje serwer
      const status = await readQrSignIn(id).catch(() => null);
      if (stopped) return;
      if (status?.step === "scanned") {
        const phone = `${status.phone.device}, ${status.phone.app}`;
        setStep((current) => (current?.name === "code" ? { name: "number", id, phone } : current));
      } else if (status?.step === "ended") {
        setStep((current) =>
          current?.name === "code" || current?.name === "number" ? { name: "ended", reason: CODE_EXPIRED } : current,
        );
        return;
      }
      timer = setTimeout(() => void poll(id), POLL_MS);
    }
    timer = setTimeout(() => void poll(pendingId), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pendingId]);

  async function start(confirmation: Parameters<typeof startQrSignIn>[1]) {
    const result = await startQrSignIn(accountId, confirmation).catch(() => ({ ok: false as const, error: FAILED }));
    setBusy(false);
    if (result.ok) show({ name: "code", id: result.id, qr: result.qr });
    else setError(result.error);
  }

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    await start({ method: "password", password, code });
  }

  async function confirmPasskey() {
    setBusy(true);
    setError(null);
    const { error: failure } = await authClient.signIn.passkey();
    if (failure) {
      setBusy(false);
      setError("Nie udało się potwierdzić kluczem dostępu. Spróbuj ponownie.");
      return;
    }
    await start({ method: "passkey" });
    // Klucz dał przeglądarce nową sesję: strona konta pokazuje ją jako aktywną
    router.refresh();
  }

  async function submitNumber(event: FormEvent) {
    event.preventDefault();
    if (step?.name !== "number") return;
    setBusy(true);
    setError(null);
    const result = await submitQrNumber(step.id, number).catch(() => ({
      ok: false as const,
      error: FAILED,
      ended: false,
    }));
    setBusy(false);
    if (result.ok) show({ name: "done" });
    else if (result.ended) show({ name: "ended", reason: result.error });
    else setError(result.error);
  }

  const failure = error ? (
    <p role="alert" className="text-sm text-danger">
      {error}
    </p>
  ) : null;

  return (
    <section
      id="phone"
      className="flex items-center justify-between gap-3 border-t border-border-primary pt-4"
      aria-labelledby="phone-heading"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="phone-heading" className="text-sm font-medium text-text-primary">
          Telefon
        </h2>
        <p className="text-sm text-text-tertiary">Zeskanuj kod w aplikacji Monorise zamiast wpisywać hasło.</p>
      </div>
      <Button variant="secondary" size="sm" className="shrink-0" onClick={() => show({ name: "confirm" })}>
        Zaloguj telefon
      </Button>

      <Dialog
        open={step !== null}
        onOpenChange={(open) => (open ? undefined : close())}
        title={step ? TITLES[step.name] : ""}
        description={
          step?.name === "code" || step?.name === "confirm"
            ? `Telefon zaloguje się na konto ${email} (${organizationName}).`
            : undefined
        }
        className="max-w-sm"
      >
        {step?.name === "confirm" ? (
          <div className="flex flex-col gap-3">
            {methods.password ? (
              <form className="flex flex-col gap-3" onSubmit={submitPassword}>
                <TextField
                  label="Hasło"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoFocus
                />
                {methods.code ? (
                  <TextField
                    label="Kod z aplikacji z kodami"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={7}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                  />
                ) : null}
                {failure}
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy ? "Sprawdzanie…" : "Pokaż kod QR"}
                </Button>
              </form>
            ) : (
              failure
            )}
            {methods.passkey ? (
              <Button variant={methods.password ? "secondary" : "primary"} disabled={busy} onClick={confirmPasskey}>
                Potwierdź kluczem dostępu
              </Button>
            ) : null}
          </div>
        ) : null}

        {step?.name === "code" ? (
          <div className="flex flex-col gap-3">
            <img
              src={step.qr}
              alt="Kod QR do zalogowania telefonu"
              width={224}
              height={224}
              className="mx-auto rounded-lg bg-white p-2"
            />
            <p className="text-sm text-text-secondary">
              Na telefonie otwórz aplikację Monorise, na przykład TimoTime, i wybierz „Zaloguj kodem QR”. Kod działa
              jeszcze <TimeLeft />.
            </p>
            <p className="rounded-lg bg-bg-tertiary p-3 text-sm text-text-primary">
              Nie wysyłaj nikomu tego kodu ani jego zdjęcia. Monorise nigdy o to nie prosi.
            </p>
          </div>
        ) : null}

        {step?.name === "number" ? (
          <form className="flex flex-col gap-3" onSubmit={submitNumber}>
            <p className="text-sm text-text-secondary">
              Kod zeskanowano: {step.phone}. Przepisz dwie cyfry z ekranu swojego telefonu. Jeśli ich tam nie ma,
              zamknij to okno, bo kod zeskanował ktoś inny.
            </p>
            <TextField
              label="Numer z telefonu"
              inputMode="numeric"
              autoComplete="off"
              maxLength={2}
              value={number}
              onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))}
              error={error ?? undefined}
              required
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={close}>
                Anuluj
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Sprawdzanie…" : "Potwierdź"}
              </Button>
            </div>
          </form>
        ) : null}

        {step?.name === "done" ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="text-sm text-text-secondary">
              Na telefonie wybierz „Kontynuuj”. Wyślemy Ci też e-mail o tym logowaniu.
            </p>
            <Button variant="primary" onClick={close}>
              Gotowe
            </Button>
          </div>
        ) : null}

        {step?.name === "ended" ? (
          <div className="flex flex-col gap-3">
            <p role="alert" className="text-sm text-text-secondary">
              {step.reason}
            </p>
            <Button variant="primary" onClick={() => show({ name: "confirm" })}>
              Utwórz nowy kod
            </Button>
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}
