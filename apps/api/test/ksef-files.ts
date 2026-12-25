/** Przykładowe pliki faktury z KSeF do testów (ADR-0127): XML FA(3), UPO i PDF. Wszystkie dane są zmyślone. */
import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@core/db";
import { ksefChecksum } from "../src/ksef.js";

/** Zmyślony NIP Monorise. */
export const SELLER_TAX_ID = "1111111111";
export const PRODUCTION_ISSUER = "Ministerstwo Finansów";
export const TEST_ISSUER = "Ministerstwo Finansów - środowisko testowe (TE)";

export interface ExampleInvoice {
  /** NIP albo numer VAT UE nabywcy. */
  buyer: string;
  number?: string;
  issueDate?: string;
  type?: string;
  /** Pola sum, np. `{ P_13_1: "1000.00", P_14_1: "230.00", P_15: "1230.00" }`. */
  amounts?: Record<string, string>;
  /** `null`: bez terminu płatności. */
  dueDate?: string | null;
  paidDate?: string;
  corrects?: { number: string; ksefNumber: string | null }[];
  /** Dodatkowe elementy w `Fa` przed `Platnosc`. */
  extra?: string;
  /** Całe pole `Platnosc` zamiast domyślnego. */
  payment?: string;
  currency?: string;
  sellerTaxId?: string;
  issuer?: string;
  ksefNumber?: string;
}

export interface ExampleFiles {
  xml: Buffer;
  upo: Buffer;
  pdf: Buffer;
  number: string;
  ksefNumber: string;
}

/** Numer KSeF z poprawną sumą kontrolną; losowa część daje inny numer przy każdym uruchomieniu testów. */
export function createKsefNumber(sellerTaxId = SELLER_TAX_ID, issueDate = "2026-12-28"): string {
  const base = `${sellerTaxId}-${issueDate.replaceAll("-", "")}-${randomBytes(6).toString("hex").toUpperCase()}`;
  return `${base}-${ksefChecksum(base)}`;
}

const element = (name: string, value: string) => `<${name}>${value}</${name}>`;

export function createKsefFiles(input: ExampleInvoice): ExampleFiles {
  const {
    sellerTaxId = SELLER_TAX_ID,
    issueDate = "2026-12-28",
    number = `FV/${randomBytes(4).toString("hex")}`,
    type = input.corrects ? "KOR" : "VAT",
    amounts = { P_13_1: "1000.00", P_14_1: "230.00", P_15: "1230.00" },
    dueDate = "2027-01-11",
    currency = "PLN",
    ksefNumber = createKsefNumber(sellerTaxId, issueDate),
  } = input;
  const { P_15: gross, ...sums } = amounts;
  const buyer = /^\d+$/.test(input.buyer)
    ? element("NIP", input.buyer)
    : element("KodUE", input.buyer.slice(0, 2)) + element("NrVatUE", input.buyer.slice(2));
  const corrects = (input.corrects ?? []).map(({ number: corrected, ksefNumber: ksef }) =>
    element(
      "DaneFaKorygowanej",
      element("DataWystFaKorygowanej", issueDate) +
        element("NrFaKorygowanej", corrected) +
        (ksef === null ? "<NrKSeFN>1</NrKSeFN>" : `<NrKSeF>1</NrKSeF>${element("NrKSeFFaKorygowanej", ksef)}`),
    ),
  );
  const payment =
    input.payment ??
    element(
      "Platnosc",
      (input.paidDate ? `<Zaplacono>1</Zaplacono>${element("DataZaplaty", input.paidDate)}` : "") +
        (dueDate === null ? "" : element("TerminPlatnosci", element("Termin", dueDate))) +
        element("RachunekBankowy", element("NrRB", "11 1111 1111 1111 1111 1111 1111")),
    );
  const xml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
  <Naglowek>
    <KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>
    <WariantFormularza>3</WariantFormularza>
  </Naglowek>
  <Podmiot1><DaneIdentyfikacyjne>${element("NIP", sellerTaxId)}<Nazwa>Monorise &amp; Wsp&#243;lnicy</Nazwa></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne>${buyer}<Nazwa>Acme sp. z o.o.</Nazwa></DaneIdentyfikacyjne></Podmiot2>
  <Fa>
    ${element("KodWaluty", currency)}
    ${element("P_1", issueDate)}
    ${element("P_2", number)}
    <OkresFa><P_6_Od>2027-01-01</P_6_Od><P_6_Do>2027-01-31</P_6_Do></OkresFa>
    ${Object.entries(sums)
      .map(([name, value]) => element(name, value))
      .join("")}
    ${gross === undefined ? "" : element("P_15", gross)}
    ${element("RodzajFaktury", type)}
    ${corrects.length > 0 ? `<PrzyczynaKorekty>Mniej kont</PrzyczynaKorekty>${corrects.join("")}` : ""}
    ${input.extra ?? ""}
    ${payment}
  </Fa>
</Faktura>
`,
  );
  const upo = Buffer.from(
    `<?xml version="1.0" encoding="utf-8"?>
<Potwierdzenie xmlns="http://upo.schematy.mf.gov.pl/KSeF/v4-3">
  ${element("NazwaPodmiotuPrzyjmujacego", input.issuer ?? PRODUCTION_ISSUER)}
  <KodFormularza>FA (3)</KodFormularza>
  <Dokument>
    <NipSprzedawcy>9999999999</NipSprzedawcy>
    <SkrotDokumentu>${createHash("sha256").update("inna faktura z tej samej sesji").digest("base64")}</SkrotDokumentu>
  </Dokument>
  <Dokument>
    ${element("NipSprzedawcy", sellerTaxId)}
    ${element("NumerKSeFDokumentu", ksefNumber)}
    ${element("NumerFaktury", number)}
    ${element("DataWystawieniaFaktury", issueDate)}
    ${element("SkrotDokumentu", createHash("sha256").update(xml).digest("base64"))}
    <TrybWysylki>Online</TrybWysylki>
  </Dokument>
</Potwierdzenie>
`,
  );
  return { xml, upo, pdf: Buffer.from("%PDF-1.7\nprzykładowa faktura\n%%EOF\n"), number, ksefNumber };
}

/** Wiersz faktury zapisywany wprost do bazy, dla testów, które nie sprawdzają dodawania. */
export function createInvoiceRow(organizationId: string, issueDate = "2026-12-28") {
  return {
    id: uuidv7(),
    organizationId,
    kind: "INVOICE" as const,
    number: "FV 12/2026",
    ksefNumber: createKsefNumber(SELLER_TAX_ID, issueDate),
    ksefEnvironment: "PRODUCTION" as const,
    issueDate: new Date(issueDate),
    currency: "PLN",
    netMinor: 100_000,
    vatMinor: 23_000,
    grossMinor: 123_000,
    vatLines: [{ vatRate: "23", netMinor: 100_000, vatMinor: 23_000 }],
    sellerName: "Monorise",
    sellerTaxId: SELLER_TAX_ID,
    buyerName: "Acme sp. z o.o.",
    buyerTaxId: "1234563218",
    corrects: [],
    xmlSha256: "0".repeat(64),
    createdByOperatorId: uuidv7(),
    createdByOperatorName: "Ola Operator",
  };
}

/** Treść żądania w wejściu administracyjnym. */
export const asPayload = ({ xml, upo, pdf }: Pick<ExampleFiles, "xml" | "upo" | "pdf">) => ({
  xml: xml.toString("base64"),
  upo: upo.toString("base64"),
  pdf: pdf.toString("base64"),
});
