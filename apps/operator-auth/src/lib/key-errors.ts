/** Komunikaty błędów kluczy dostępu; `undefined` w kodzie to nieznany błąd. */
export function keyErrorMessage(code: string | undefined): string {
  switch (code) {
    case "INVITATION_INVALID":
      return "Ten link nie działa: był już użyty, minęły 24 godziny albo powstał nowszy. Poproś o nowy.";
    case "SIGNED_IN":
      return "W tej przeglądarce jest zalogowane inne konto. Wyloguj je i otwórz link jeszcze raz.";
    case "TOO_MANY_PASSKEYS":
      return "Konto ma już 10 kluczy. Usuń jeden, żeby dodać nowy.";
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
      return "Ten klucz jest już dodany do konta. Użyj innego urządzenia.";
    case "LAST_KEY":
      return "To jedyny klucz. Najpierw dodaj drugi, inaczej nie da się zalogować.";
    case "OPERATOR_DISABLED":
      return "To konto operatora jest wyłączone.";
    case "SESSION_REQUIRED":
      return "Sesja się skończyła. Zaloguj się jeszcze raz.";
    case "AUTH_CANCELLED":
    case "ERROR_CEREMONY_ABORTED":
      return "Przerwano. Spróbuj jeszcze raz i potwierdź odciskiem palca, twarzą albo PIN-em.";
    default:
      return "Nie udało się użyć klucza. Spróbuj jeszcze raz albo użyj innego klucza.";
  }
}
