/** Kod błędu przy zbyt wielu błędnych hasłach (odpowiedź 429 logowania). */
export const TOO_MANY_PASSWORD_ATTEMPTS = "TOO_MANY_PASSWORD_ATTEMPTS";

/** „12 min”: pełne minuty w górę, najmniej jedna. Twarda spacja trzyma liczbę przy jednostce. */
export function waitLabel(retryAfterSeconds: number): string {
  return `${Math.max(1, Math.ceil(retryAfterSeconds / 60))}\u00a0min`;
}

/** Ekran logowania: ten sam komunikat dla konta, które istnieje, i dla adresu bez konta. */
export function signInBlockedMessage(retryAfterSeconds: number): string {
  return `Za dużo błędnych haseł. Spróbuj ponownie za ${waitLabel(retryAfterSeconds)}, zaloguj się kluczem dostępu albo ustaw nowe hasło.`;
}

/** Strona konta: hasło przed zmianą zabezpieczeń. */
export function passwordBlockedMessage(retryAfterSeconds: number): string {
  return `Za dużo błędnych haseł. Spróbuj ponownie za ${waitLabel(retryAfterSeconds)}.`;
}
