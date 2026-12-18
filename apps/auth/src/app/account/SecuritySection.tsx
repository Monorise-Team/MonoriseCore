"use client";

import { Badge, Button, ConfirmDialog, Dialog, InputDialog, TextField } from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";
import type { MfaStatus, PasskeyView } from "@/server/mfa-account";
import {
  confirmTotpSetup,
  regenerateBackupCodes,
  removePasskey,
  removeTotp,
  renamePasskey,
  type SecurityActionResult,
  startTotpSetup,
} from "@/server/security-actions";

const MAX_PASSKEYS = 10;

type PasswordAction =
  | { kind: "totp-start" }
  | { kind: "totp-remove" }
  | { kind: "backup-codes" }
  | { kind: "passkey-remove"; passkey: PasskeyView };

const PASSWORD_TITLES: Record<PasswordAction["kind"], string> = {
  "totp-start": "Ustaw aplikację z kodami",
  "totp-remove": "Usuń aplikację z kodami",
  "backup-codes": "Nowe kody zapasowe",
  "passkey-remove": "Usuń klucz dostępu",
};

function formatDate(value: string | null): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric" }).format(new Date(value));
}

function passkeyErrorMessage(code: string | undefined): string {
  switch (code) {
    case "TOO_MANY_PASSKEYS":
      return `Konto ma już ${MAX_PASSKEYS} kluczy dostępu. Usuń jeden, żeby dodać nowy.`;
    case "SESSION_NOT_FRESH":
      return "Ze względów bezpieczeństwa wyloguj się i zaloguj ponownie, potem dodaj klucz.";
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
      return "Ten klucz jest już dodany do konta.";
    case "ERROR_CEREMONY_ABORTED":
    case "AUTH_CANCELLED":
      return "Dodawanie klucza przerwane.";
    default:
      return "Nie udało się dodać klucza. Spróbuj ponownie albo użyj innego urządzenia.";
  }
}

/** Kody zapasowe pokazywane tylko raz: lista, kopiowanie i plik do pobrania. */
function BackupCodesDialog({ codes, onClose }: { codes: string[] | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = codes ? `Kody zapasowe Monorise\n\n${codes.join("\n")}\n\nKażdy kod działa jeden raz.\n` : "";
  return (
    <Dialog
      open={codes !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Zapisz kody zapasowe"
      description="Każdy kod działa jeden raz. Użyjesz go, gdy nie masz telefonu ani klucza dostępu. Nie pokażemy ich ponownie."
      className="max-w-md"
      footer={
        <Button variant="primary" onClick={onClose}>
          Kody są zapisane
        </Button>
      }
    >
      <ul className="grid grid-cols-2 gap-2 rounded-lg bg-bg-tertiary p-3 font-mono text-sm">
        {codes?.map((code) => (
          <li key={code} className="text-center tracking-wider">
            {code}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
          }}
        >
          {copied ? "Skopiowano" : "Kopiuj"}
        </Button>
        <Button asChild variant="secondary" size="sm">
          <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`} download="monorise-kody-zapasowe.txt">
            Pobierz plik
          </a>
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * Sekcja „Bezpieczeństwo” na stronie konta: aplikacja z kodami, klucze dostępu i kody zapasowe (ADR-0117).
 * `required`: konto musi mieć MFA (Owner, rola zmieniająca dane, wymóg firmy), więc ostatniej metody nie usunie.
 */
export function SecuritySection({ status, required = false }: { status: MfaStatus; required?: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passwordAction, setPasswordAction] = useState<PasswordAction | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [totpSetup, setTotpSetup] = useState<{ qr: string; secret?: string; backupCodes?: string[] } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [totpError, setTotpError] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [renaming, setRenaming] = useState<PasskeyView | null>(null);
  const [offerBackupCodes, setOfferBackupCodes] = useState(false);

  function closePasswordDialog() {
    setPasswordAction(null);
    setPassword("");
    setPasswordError(null);
  }

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (!passwordAction) return;
    setBusy(true);
    setPasswordError(null);
    let result: SecurityActionResult;
    switch (passwordAction.kind) {
      case "totp-start":
        result = await startTotpSetup(password);
        break;
      case "totp-remove":
        result = await removeTotp(password);
        break;
      case "backup-codes":
        result = await regenerateBackupCodes(password);
        break;
      case "passkey-remove":
        result = await removePasskey(passwordAction.passkey.id, password);
        break;
    }
    setBusy(false);
    if (!result.ok) {
      setPasswordError(result.error);
      return;
    }
    const action = passwordAction;
    closePasswordDialog();
    if (action.kind === "totp-start" && result.qr) {
      setTotpSetup({ qr: result.qr, secret: result.secret, backupCodes: result.backupCodes });
      return;
    }
    if (result.backupCodes) setBackupCodes(result.backupCodes);
    router.refresh();
  }

  async function submitTotpCode(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setTotpError(null);
    const result = await confirmTotpSetup(totpCode);
    setBusy(false);
    if (!result.ok) {
      setTotpError(result.error);
      return;
    }
    const codes = totpSetup?.backupCodes;
    setTotpSetup(null);
    setTotpCode("");
    if (codes && codes.length > 0) setBackupCodes(codes);
    router.refresh();
  }

  async function addPasskey(name: string) {
    setAddingPasskey(false);
    setBusy(true);
    setError(null);
    const { error: failure } = await authClient.passkey.addPasskey({ name: name.trim() });
    setBusy(false);
    if (failure) {
      setError(passkeyErrorMessage("code" in failure && typeof failure.code === "string" ? failure.code : undefined));
      return;
    }
    // Pierwsza metoda MFA: od razu proponujemy kody zapasowe
    if (status.backupCodesLeft === 0) setOfferBackupCodes(true);
    router.refresh();
  }

  async function submitRename(name: string) {
    if (!renaming) return;
    const target = renaming;
    setRenaming(null);
    const result = await renamePasskey(target.id, name);
    if (!result.ok) setError(result.error);
    router.refresh();
  }

  return (
    <section className="flex flex-col gap-4 border-t border-border-primary pt-4" aria-labelledby="security-heading">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="security-heading" className="text-sm font-medium text-text-primary">
            Bezpieczeństwo
          </h2>
          <p className="text-sm text-text-tertiary">
            Drugi składnik chroni konto, gdy ktoś pozna Twoje hasło: kod z aplikacji albo klucz dostępu (odcisk palca,
            twarz, PIN urządzenia).
          </p>
          {required && status.enabled ? (
            <p className="text-sm text-text-tertiary">
              Twoje konto musi mieć drugi składnik, więc ostatniej metody nie usuniesz. Najpierw dodaj inną.
            </p>
          ) : null}
        </div>
        <Badge
          tone={status.enabled ? "success" : required ? "warning" : "neutral"}
          className="shrink-0 whitespace-nowrap"
        >
          {status.enabled ? "MFA włączone" : required ? "MFA wymagane" : "MFA wyłączone"}
        </Badge>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col">
            <span className="text-sm text-text-primary">Aplikacja z kodami</span>
            <span className="text-xs text-text-tertiary">
              {status.totp ? "Włączona: po haśle wpisujesz 6-cyfrowy kod" : "Kody co 30 sekund w telefonie"}
            </span>
          </div>
          {status.totp ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setPasswordAction({ kind: "totp-remove" })}
            >
              Usuń
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setPasswordAction({ kind: "totp-start" })}
            >
              Ustaw
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col">
            <span className="text-sm text-text-primary">Klucze dostępu</span>
            <span className="text-xs text-text-tertiary">
              Logowanie bez hasła odciskiem palca, twarzą albo PIN-em urządzenia
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || status.passkeys.length >= MAX_PASSKEYS}
            onClick={() => setAddingPasskey(true)}
          >
            Dodaj klucz
          </Button>
        </div>
        {status.passkeys.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {status.passkeys.map((passkey) => (
              <li key={passkey.id} className="flex items-center gap-3 border-t border-border-primary pt-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-text-primary">{passkey.name ?? "Klucz bez nazwy"}</span>
                  <span className="truncate text-xs text-text-tertiary">
                    Dodany {formatDate(passkey.createdAt)}
                    {passkey.synced ? " · zsynchronizowany między urządzeniami" : ""}
                  </span>
                </span>
                <Button variant="ghost" size="xs" disabled={busy} onClick={() => setRenaming(passkey)}>
                  Zmień nazwę
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => setPasswordAction({ kind: "passkey-remove", passkey })}
                >
                  Usuń
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {status.passkeys.length >= MAX_PASSKEYS ? (
          <p className="text-xs text-text-tertiary">Konto ma już {MAX_PASSKEYS} kluczy. Usuń jeden, żeby dodać nowy.</p>
        ) : null}
      </div>

      {status.enabled ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border-primary bg-bg-secondary p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col">
              <span className="text-sm text-text-primary">Kody zapasowe</span>
              <span className="text-xs text-text-tertiary">
                {status.backupCodesLeft > 0
                  ? `Zostało ${status.backupCodesLeft} z 10 jednorazowych kodów`
                  : "Brak kodów. Utwórz je, żeby nie stracić dostępu, gdy zgubisz telefon."}
              </span>
            </div>
            <Button
              variant={status.backupCodesLeft > 0 ? "ghost" : "primary"}
              size="sm"
              disabled={busy}
              onClick={() => setPasswordAction({ kind: "backup-codes" })}
            >
              Nowe kody
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <Dialog
        open={passwordAction !== null}
        onOpenChange={(open) => (open ? undefined : closePasswordDialog())}
        title={passwordAction ? PASSWORD_TITLES[passwordAction.kind] : ""}
        description={
          passwordAction?.kind === "passkey-remove"
            ? `Klucz ${passwordAction.passkey.name ? `„${passwordAction.passkey.name}”` : "bez nazwy"} przestanie działać.`
            : passwordAction?.kind === "backup-codes"
              ? "Dotychczasowe kody przestaną działać."
              : "Podaj hasło, żeby zmienić zabezpieczenia konta."
        }
        className="max-w-sm"
      >
        <form className="flex flex-col gap-3" onSubmit={submitPassword}>
          <TextField
            label="Hasło"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={passwordError ?? undefined}
            required
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={closePasswordDialog}>
              Anuluj
            </Button>
            <Button
              type="submit"
              variant={
                passwordAction?.kind === "totp-start" || passwordAction?.kind === "backup-codes" ? "primary" : "danger"
              }
              disabled={busy}
            >
              {passwordAction?.kind === "totp-start"
                ? "Dalej"
                : passwordAction?.kind === "backup-codes"
                  ? "Utwórz kody"
                  : "Usuń"}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={totpSetup !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTotpSetup(null);
            setTotpCode("");
            setTotpError(null);
          }
        }}
        title="Zeskanuj kod QR"
        description="Otwórz aplikację z kodami (np. Google Authenticator albo 1Password), dodaj konto kodem QR i wpisz kod, który pokaże."
        className="max-w-sm"
      >
        {totpSetup ? (
          <form className="flex flex-col gap-3" onSubmit={submitTotpCode}>
            <img
              src={totpSetup.qr}
              alt="Kod QR do aplikacji z kodami"
              width={192}
              height={192}
              className="mx-auto rounded-lg bg-white p-2"
            />
            {totpSetup.secret ? (
              <p className="text-center text-xs text-text-tertiary">
                Nie możesz zeskanować? Wpisz w aplikacji klucz:{" "}
                <span className="break-all font-mono text-text-secondary">{totpSetup.secret}</span>
              </p>
            ) : null}
            <TextField
              label="Kod z aplikacji"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              error={totpError ?? undefined}
              required
              autoFocus
            />
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Sprawdzanie…" : "Włącz"}
            </Button>
          </form>
        ) : null}
      </Dialog>

      <InputDialog
        open={addingPasskey}
        onOpenChange={setAddingPasskey}
        title="Dodaj klucz dostępu"
        description="Nazwij klucz, żeby rozpoznać go później. Potem przeglądarka poprosi o odcisk palca, twarz albo PIN."
        label="Nazwa klucza"
        placeholder="np. MacBook Anny"
        confirmLabel="Dalej"
        validate={(value) => (value.trim().length > 60 ? "Najwyżej 60 znaków." : null)}
        onConfirm={addPasskey}
      />

      <InputDialog
        open={renaming !== null}
        onOpenChange={(open) => (open ? undefined : setRenaming(null))}
        title="Zmień nazwę klucza"
        label="Nazwa klucza"
        defaultValue={renaming?.name ?? ""}
        confirmLabel="Zapisz"
        validate={(value) => (value.trim().length > 60 ? "Najwyżej 60 znaków." : null)}
        onConfirm={submitRename}
      />

      <ConfirmDialog
        open={offerBackupCodes}
        onOpenChange={setOfferBackupCodes}
        title="Utwórz kody zapasowe"
        description="Klucz jest dodany. Kody zapasowe pozwolą Ci się zalogować, gdy nie będziesz mieć tego urządzenia."
        confirmLabel="Utwórz kody"
        cancelLabel="Później"
        onConfirm={() => {
          setOfferBackupCodes(false);
          setPasswordAction({ kind: "backup-codes" });
        }}
      />

      <BackupCodesDialog codes={backupCodes} onClose={() => setBackupCodes(null)} />
    </section>
  );
}
