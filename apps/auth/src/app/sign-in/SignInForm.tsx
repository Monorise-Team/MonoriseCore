"use client";

import { Button, Card, Checkbox, TextField } from "@monorise-team/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { TOO_MANY_PASSWORD_ATTEMPTS } from "@/lib/password-attempts";

const TOO_MANY_REQUESTS = "Za dużo prób naraz z tego połączenia. Spróbuj ponownie za kilkanaście sekund.";

type SecondFactor = { methods: string[]; mode: "totp" | "backup" };

/** Kod błędu z odpowiedzi Better Auth (kody wtyczek twoFactor i passkey). */
function failureCode(failure: object | null | undefined): string | undefined {
  const code = failure && "code" in failure ? (failure as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

export function SignInForm({
  activated = false,
  passwordReset = false,
  clientId,
  phone = false,
  returnTo,
  loginHint,
  addingAccount = false,
}: {
  activated?: boolean;
  passwordReset?: boolean;
  clientId?: string;
  /** Logowanie z aplikacji na telefon: bez zakładania firmy (ADR-0124). */
  phone?: boolean;
  /** Aplikacja, do której osoba wraca po zalogowaniu, gdy właśnie aktywowała zaproszenie (ADR-0118). */
  returnTo?: { name: string; url: string };
  /** Adres wskazany przez aplikację (`login_hint`, ADR-0116). */
  loginHint?: string;
  /** W tej przeglądarce jest już zalogowane inne konto: logowanie doda kolejne, bez wylogowania. */
  addingAccount?: boolean;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(loginHint ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secondFactor, setSecondFactor] = useState<SecondFactor | null>(null);
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const clientQuery = clientId ? `?${new URLSearchParams({ client_id: clientId }).toString()}` : "";

  /** Logowanie z produktu (OAuth): powrót do produktu z kodem; po aktywacji: aplikacja; inaczej: strona konta. */
  function finish(data: unknown) {
    const url = (data as { url?: unknown } | null)?.url;
    if (typeof url === "string" && url) window.location.href = url;
    else if (returnTo) window.location.href = returnTo.url;
    else router.push("/account");
  }

  // Podpowiedź klucza dostępu w polu e-mail (przeglądarki z „conditional mediation”), bez hasła i kodu
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (typeof window === "undefined" || !window.PublicKeyCredential?.isConditionalMediationAvailable) return;
      if (!(await window.PublicKeyCredential.isConditionalMediationAvailable())) return;
      const { data, error: failure } = await authClient.signIn.passkey({ autoFill: true });
      if (!cancelled && !failure && data) finish(data);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tylko przy pierwszym wyświetleniu
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error: failure } = await authClient.signIn.email({ email, password });
    setBusy(false);
    if (!failure) {
      // Konto z MFA (ADR-0117): drugi krok w tym samym miejscu, żeby powrót do produktu działał dalej
      const pending = data as { twoFactorRedirect?: unknown; twoFactorMethods?: unknown } | null;
      if (pending?.twoFactorRedirect === true) {
        const methods = Array.isArray(pending.twoFactorMethods) ? pending.twoFactorMethods.map(String) : [];
        setSecondFactor({ methods, mode: methods.includes("totp") ? "totp" : "backup" });
        setCode("");
        return;
      }
      finish(data);
      return;
    }
    // Komunikaty bez zdradzania, czy konto istnieje (ADR-0019)
    setError(
      failure.status === 403
        ? "Najpierw potwierdź adres e-mail: link jest w wiadomości od Monorise."
        : failure.code === "TOO_MANY_ACCOUNTS"
          ? "W tej przeglądarce jest już 5 zalogowanych kont. Wyloguj jedno na stronie konta, żeby dodać kolejne."
          : failure.status === 429
            ? // Limit na konto podaje, ile trwa przerwa; limit połączenia nie ma kodu
              failure.code === TOO_MANY_PASSWORD_ATTEMPTS && failure.message
              ? failure.message
              : TOO_MANY_REQUESTS
            : "Nieprawidłowy adres e-mail albo hasło.",
    );
  }

  function backToPassword(message: string) {
    setSecondFactor(null);
    setPassword("");
    setCode("");
    setError(message);
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!secondFactor) return;
    const value = code.replace(/\s+/g, "");
    setBusy(true);
    setError(null);
    const { data, error: failure } =
      secondFactor.mode === "totp"
        ? await authClient.twoFactor.verifyTotp({ code: value, trustDevice })
        : await authClient.twoFactor.verifyBackupCode({ code: value, trustDevice });
    setBusy(false);
    if (!failure) {
      finish(data);
      return;
    }
    switch (failureCode(failure)) {
      case "INVALID_TWO_FACTOR_COOKIE":
      case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
        backToPassword("Logowanie wygasło albo było za dużo prób. Zaloguj się ponownie.");
        return;
      case "ACCOUNT_TEMPORARILY_LOCKED":
        backToPassword("Za dużo błędnych kodów. Spróbuj ponownie za 5 minut.");
        return;
      default:
        if (failure.status === 429) {
          setError(TOO_MANY_REQUESTS);
          return;
        }
        setCode("");
        setError(
          secondFactor.mode === "totp"
            ? "Nieprawidłowy kod. Wpisz nowy kod z aplikacji."
            : "Nieprawidłowy kod zapasowy.",
        );
    }
  }

  async function signInWithPasskey() {
    setBusy(true);
    setError(null);
    const { data, error: failure } = await authClient.signIn.passkey();
    setBusy(false);
    if (!failure) {
      finish(data);
      return;
    }
    const code = failureCode(failure);
    setError(
      code === "AUTH_CANCELLED" || code === "ERROR_CEREMONY_ABORTED"
        ? "Logowanie kluczem dostępu przerwane."
        : "Nie udało się zalogować kluczem dostępu. Spróbuj ponownie albo zaloguj się hasłem.",
    );
  }

  if (secondFactor) {
    const hasTotp = secondFactor.methods.includes("totp");
    return (
      <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-xl font-semibold">Potwierdź, że to Ty</h1>
          <p className="text-sm text-text-tertiary">
            {secondFactor.mode === "totp"
              ? "Wpisz 6-cyfrowy kod z aplikacji z kodami albo użyj klucza dostępu."
              : hasTotp
                ? "Wpisz jeden z kodów zapasowych. Każdy działa jeden raz."
                : "Potwierdź kluczem dostępu albo wpisz jeden z kodów zapasowych."}
          </p>
        </div>
        <form className="flex flex-col gap-3" onSubmit={submitCode}>
          <TextField
            label={secondFactor.mode === "totp" ? "Kod z aplikacji" : "Kod zapasowy"}
            inputMode={secondFactor.mode === "totp" ? "numeric" : "text"}
            autoComplete="one-time-code"
            maxLength={secondFactor.mode === "totp" ? 7 : 24}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
            autoFocus
          />
          <Checkbox
            checked={trustDevice}
            onCheckedChange={(checked) => setTrustDevice(checked === true)}
            label="Nie pytaj o kod na tym urządzeniu przez 30 dni"
          />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" variant="primary" size="lg" disabled={busy}>
            {busy ? "Sprawdzanie…" : "Potwierdź"}
          </Button>
        </form>
        <div className="flex flex-col gap-2">
          <Button variant="secondary" disabled={busy} onClick={signInWithPasskey}>
            Potwierdź kluczem dostępu
          </Button>
          {hasTotp ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setSecondFactor({ ...secondFactor, mode: secondFactor.mode === "totp" ? "backup" : "totp" });
                setCode("");
                setError(null);
              }}
            >
              {secondFactor.mode === "totp" ? "Użyj kodu zapasowego" : "Użyj kodu z aplikacji"}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => backToPassword("")}>
            Wróć do logowania
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-5 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-xl font-semibold">Zaloguj się do Monorise</h1>
        <p className="text-sm text-text-tertiary">
          {addingAccount
            ? "Dodajesz kolejne konto. Konta, na które już się logujesz, zostaną zalogowane."
            : "Jedno konto do wszystkich produktów Twojej firmy."}
        </p>
      </div>
      {activated ? (
        <p role="status" className="rounded-lg bg-bg-tertiary p-3 text-sm text-text-primary">
          {returnTo
            ? `Konto zostało aktywowane. Po zalogowaniu otworzy się ${returnTo.name}.`
            : "Konto zostało aktywowane. Zaloguj się, żeby zobaczyć swoje aplikacje."}
        </p>
      ) : null}
      {passwordReset ? (
        <p role="status" className="rounded-lg bg-bg-tertiary p-3 text-sm text-text-primary">
          Hasło zostało zmienione. Możesz się teraz zalogować nowym hasłem.
        </p>
      ) : null}
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <TextField
          label="Adres e-mail"
          type="email"
          autoComplete="username webauthn"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <TextField
          label="Hasło"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <div className="flex justify-end">
          <Link
            className="text-sm text-accent underline-offset-2 hover:underline"
            href={phone ? `/forgot-password${clientQuery}` : "/forgot-password"}
          >
            Nie pamiętam hasła
          </Link>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <Button type="submit" variant="primary" size="lg" disabled={busy}>
          {busy ? "Logowanie…" : "Zaloguj się"}
        </Button>
      </form>
      <Button variant="secondary" disabled={busy} onClick={signInWithPasskey}>
        Zaloguj kluczem dostępu
      </Button>
      {phone ? null : (
        <p className="text-sm text-text-tertiary">
          Nowa firma?{" "}
          <Link className="text-accent underline-offset-2 hover:underline" href={`/sign-up${clientQuery}`}>
            Załóż konto firmy
          </Link>
        </p>
      )}
    </Card>
  );
}
