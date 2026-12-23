import { Card } from "@monorise-team/ui";

export const metadata = { title: "Tryb wsparcia — Monorise" };

/** Bilet wejścia był już użyty, wygasł albo zgoda firmy przestała działać (ADR-0119). */
export default function SupportExpiredPage() {
  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-1 p-6">
      <h1 className="font-display text-xl font-semibold">Nie można otworzyć aplikacji</h1>
      <p className="text-sm text-text-secondary">
        To przejście do trybu wsparcia działa tylko raz i przez minutę. Wróć do MonoriseAdmin i otwórz aplikację jeszcze
        raz. Jeśli to nie pomoże, sprawdź, czy zgoda firmy nadal działa.
      </p>
    </Card>
  );
}
