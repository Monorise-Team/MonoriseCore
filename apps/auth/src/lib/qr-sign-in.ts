/** Wspólne dla serwera i ekranów logowania telefonu kodem QR (ADR-0126). */

/** Czas na każdy krok: zeskanowanie kodu, wpisanie numeru na komputerze i „Kontynuuj” na telefonie. */
export const QR_STEP_SECONDS = 2 * 60;

/** Parametr po `#` w adresie, z którym aplikacja otwiera logowanie: `…/oauth2/authorize?…#qr=<kod>`. */
export const QR_FRAGMENT_PARAM = "qr";

/** Kod z adresu strony logowania (`#qr=…`) albo `null`. Część po `#` nie idzie na serwer, więc nie trafia do logów. */
export function qrCodeFromHash(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, "")).get(QR_FRAGMENT_PARAM) || null;
}
