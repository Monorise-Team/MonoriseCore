import { Card } from "@monorise-team/ui";
import { ForgetQrCode } from "./ForgetQrCode";

export const metadata = { title: "Zeskanuj kod w aplikacji — Monorise" };

/** Kod QR otwarty zwykłym aparatem albo w przeglądarce (ADR-0126): nie loguje, tylko mówi, co zrobić. */
export default function QrPage() {
  return (
    <Card surface="float" className="mr-enter flex w-full max-w-sm flex-col gap-3 p-6">
      <ForgetQrCode />
      <h1 className="font-display text-xl font-semibold">Zeskanuj ten kod w aplikacji</h1>
      <p className="text-sm text-text-secondary">
        Sam aparat tylko otworzył tę stronę. Otwórz na telefonie aplikację Monorise, na przykład TimoTime, wybierz
        „Zaloguj kodem QR” i zeskanuj kod jeszcze raz.
      </p>
      <p className="text-sm text-text-tertiary">
        Kod przyszedł w wiadomości albo ktoś prosi Cię o jego zdjęcie? Nie używaj go. Monorise nigdy tak nie loguje.
      </p>
    </Card>
  );
}
