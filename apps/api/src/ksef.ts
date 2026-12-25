/**
 * Odczyt faktury z plików KSeF (ADR-0127): faktura ustrukturyzowana FA(3) i UPO, czyli urzędowe poświadczenie odbioru.
 * To pliki z zewnątrz, więc nie przechodzą tu definicje DTD ani encje, a żadnej wartości nie zgadujemy: brak pola albo
 * niezgodność kończy się opisem dla operatora. Budowa plików i numeru: https://github.com/CIRFMF/ksef-docs
 */
import { createHash } from "node:crypto";
import {
  INVOICE_MAX_CORRECTED,
  isValidNip,
  normalizeTaxId,
  type ApiErrorDetail,
  type InvoiceKind,
  type InvoiceParty,
  type InvoiceVatLine,
  type InvoiceVatRate,
} from "@core/contracts";
import type { KsefEnvironment } from "@core/db";
import { XMLParser } from "fast-xml-parser";

export interface KsefInvoice {
  kind: InvoiceKind;
  number: string;
  ksefNumber: string;
  ksefEnvironment: KsefEnvironment;
  /** Daty jako `RRRR-MM-DD`. */
  issueDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  dueDate: string | null;
  currency: string;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  vatLines: InvoiceVatLine[];
  seller: InvoiceParty;
  buyer: InvoiceParty;
  bankAccount: string | null;
  corrects: { number: string; ksefNumber: string | null }[];
  correctionReason: string | null;
  paidDate: string | null;
  /** Skrót SHA-256 pliku XML (hex): z niego powstaje link sprawdzający fakturę. */
  xmlSha256: string;
}

/** Pliki, których nie da się przyjąć; każdy opis mówi, czego dotyczy. */
export class KsefFilesError extends Error {
  constructor(readonly details: ApiErrorDetail[]) {
    super("Nie można przyjąć tych plików");
  }
}

// ── Numer KSeF ──────────────────────────────────────────────────────────────

const KSEF_NUMBER_RE = /^\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}$/;
/** Numer w polu faktury korygowanej; w starszych numerach część techniczna ma jeszcze myślnik w środku. */
const CORRECTED_KSEF_NUMBER_RE = /^\d{10}-\d{8}-[0-9A-F]{6}-?[0-9A-F]{6}-[0-9A-F]{2}$/;

/** CRC-8 (wielomian 0x07) z pierwszych 32 znaków numeru: suma kontrolna z jego końca. */
export function ksefChecksum(value: string): string {
  let crc = 0;
  for (const byte of Buffer.from(value, "ascii")) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : crc << 1;
  }
  return crc.toString(16).toUpperCase().padStart(2, "0");
}

export function isValidKsefNumber(value: string): boolean {
  return KSEF_NUMBER_RE.test(value) && ksefChecksum(value.slice(0, 32)) === value.slice(-2);
}

const VERIFICATION_HOSTS: Record<KsefEnvironment, string> = {
  PRODUCTION: "https://qr.ksef.mf.gov.pl",
  DEMO: "https://qr-demo.ksef.mf.gov.pl",
  TEST: "https://qr-test.ksef.mf.gov.pl",
};

/** Oficjalny link „Sprawdź w KSeF”: NIP sprzedawcy, data wystawienia (DD-MM-RRRR) i skrót pliku XML. */
export function ksefVerificationUrl(invoice: {
  ksefEnvironment: KsefEnvironment;
  sellerTaxId: string;
  issueDate: string;
  xmlSha256: string;
}): string {
  const date = invoice.issueDate.split("-").reverse().join("-");
  const digest = Buffer.from(invoice.xmlSha256, "hex").toString("base64url");
  return `${VERIFICATION_HOSTS[invoice.ksefEnvironment]}/invoice/${invoice.sellerTaxId}/${date}/${digest}`;
}

// ── XML ─────────────────────────────────────────────────────────────────────

type XmlNode = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  // Także encje liczbowe, np. &#261; zamiast „ą”; własne encje odrzucamy razem z DTD
  htmlEntities: true,
});

const isNode = (value: unknown): value is XmlNode =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Element główny pliku albo opis, dlaczego nie da się go odczytać. */
function parseXml(bytes: Uint8Array, rootName: string, what: string): XmlNode | string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return `Plik ${what} nie jest zapisany w UTF-8`;
  }
  if (/<!(DOCTYPE|ENTITY)/i.test(text)) return `Plik ${what} ma definicję DTD, której nie przyjmujemy`;
  let document: unknown;
  try {
    document = parser.parse(text, true);
  } catch {
    return `Plik ${what} nie jest poprawnym plikiem XML`;
  }
  const root = isNode(document) ? document[rootName] : undefined;
  return isNode(root) ? root : `To nie jest plik ${what}`;
}

/** Wszystkie elementy o tej nazwie; pojedynczy element parser podaje bez tablicy. */
function all(node: unknown, name: string): unknown[] {
  const value = isNode(node) ? node[name] : undefined;
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Element pod ścieżką, tylko gdy na każdym poziomie jest dokładnie jeden. */
function one(node: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((current, name) => {
    const found = all(current, name);
    return found.length === 1 ? found[0] : undefined;
  }, node);
}

/** Tekst elementu bez zbędnych odstępów albo `null`, gdy go nie ma, jest pusty albo powtórzony. */
function text(node: unknown, ...path: string[]): string | null {
  const value = one(node, ...path);
  const raw = isNode(value) ? value["#text"] : value;
  if (typeof raw !== "string") return null;
  return raw.replace(/\s+/g, " ").trim() || null;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** Kwota w groszach albo `null`, gdy zapis jest inny niż w schemacie FA(3). */
export function parseMinorAmount(value: string): number | null {
  const match = /^(-?)(\d{1,16})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const amount = Number(BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0")));
  if (!Number.isSafeInteger(amount)) return null;
  return match[1] && amount !== 0 ? -amount : amount;
}

// ── Faktura FA(3) ───────────────────────────────────────────────────────────

/** Sumy netto i VAT z faktury według stawek. */
const VAT_FIELDS: readonly { rate: InvoiceVatRate; net: readonly string[]; vat?: string }[] = [
  { rate: "23", net: ["P_13_1"], vat: "P_14_1" },
  { rate: "8", net: ["P_13_2"], vat: "P_14_2" },
  { rate: "5", net: ["P_13_3"], vat: "P_14_3" },
  { rate: "0", net: ["P_13_6_1", "P_13_6_2", "P_13_6_3"] },
  { rate: "zw", net: ["P_13_7"] },
  { rate: "np", net: ["P_13_8", "P_13_9"] },
  { rate: "oo", net: ["P_13_10"] },
];
/** Ryczałt taksówek, procedura OSS i marża: Monorise tak nie sprzedaje, a FynraFinance nie ma takich stawek. */
const UNSUPPORTED_VAT_FIELDS = ["P_13_4", "P_14_4", "P_13_5", "P_14_5", "P_13_11"];

/** Najdłuższy tekst, na jaki pozwala schemat FA(3) (nazwa firmy). */
const MAX_TEXT_LENGTH = 512;
const BANK_ACCOUNT_RE = /^[0-9A-Z]{10,34}$/;

type InvoiceFields = Omit<KsefInvoice, "ksefNumber" | "ksefEnvironment" | "xmlSha256">;

function readInvoice(bytes: Uint8Array, problem: (message: string) => void): InvoiceFields | null {
  const root = parseXml(bytes, "Faktura", "faktury");
  if (typeof root === "string") {
    problem(root);
    return null;
  }
  const form = one(root, "Naglowek", "KodFormularza");
  if (!isNode(form) || form["@kodSystemowy"] !== "FA (3)") {
    problem("To nie jest faktura we wzorze FA(3)");
    return null;
  }

  let complete = true;
  const reject = (message: string) => {
    complete = false;
    problem(message);
  };
  const fa = one(root, "Fa");
  const required = (value: string | null, name: string): string => {
    if (value === null) reject(`Brak pola: ${name}`);
    else if (value.length > MAX_TEXT_LENGTH) reject(`Za długa wartość w polu: ${name}`);
    return value ?? "";
  };
  const optionalDate = (name: string, ...path: string[]): string | null => {
    const value = text(fa, ...path);
    if (value === null || isIsoDate(value)) return value;
    reject(`Niepoprawna data w polu: ${name}`);
    return null;
  };
  let amountsReadable = true;
  const amount = (field: string): number | null => {
    if (all(fa, field).length === 0) return null;
    const value = parseMinorAmount(text(fa, field) ?? "");
    if (value !== null) return value;
    amountsReadable = false;
    reject(`Niepoprawna kwota w polu ${field}`);
    return null;
  };

  const sellerNode = one(root, "Podmiot1", "DaneIdentyfikacyjne");
  const sellerTaxId = required(text(sellerNode, "NIP"), "NIP sprzedawcy");
  if (sellerTaxId && !isValidNip(sellerTaxId)) reject("NIP sprzedawcy jest niepoprawny");
  const buyerNode = one(root, "Podmiot2", "DaneIdentyfikacyjne");
  const euCountry = text(buyerNode, "KodUE");
  const euNumber = text(buyerNode, "NrVatUE");
  const buyerTaxId = text(buyerNode, "NIP") ?? (euCountry && euNumber && `${euCountry}${euNumber}`);

  if (all(fa, "P_1").length === 0) reject("Brak pola: data wystawienia");
  const issueDate = optionalDate("data wystawienia", "P_1");
  const type = required(text(fa, "RodzajFaktury"), "rodzaj faktury");
  const kind: InvoiceKind = type.startsWith("KOR") ? "CORRECTION" : "INVOICE";
  const currency = required(text(fa, "KodWaluty"), "waluta");
  if (currency && !/^[A-Z]{3}$/.test(currency)) reject("Niepoprawny kod waluty");

  // Okres: jedna data sprzedaży albo zakres
  const saleDate = optionalDate("data sprzedaży", "P_6");
  const periodFrom = optionalDate("początek okresu", "OkresFa", "P_6_Od") ?? saleDate;
  const periodTo = optionalDate("koniec okresu", "OkresFa", "P_6_Do") ?? saleDate;
  if ((periodFrom === null) !== (periodTo === null) || (periodFrom && periodTo && periodFrom > periodTo)) {
    reject("Niepoprawny okres faktury");
  }

  const vatLines: InvoiceVatLine[] = [];
  for (const { rate, net, vat } of VAT_FIELDS) {
    const netMinor = net.reduce((sum, field) => sum + (amount(field) ?? 0), 0);
    const vatMinor = vat === undefined ? 0 : (amount(vat) ?? 0);
    if (netMinor !== 0 || vatMinor !== 0) vatLines.push({ vatRate: rate, netMinor, vatMinor });
  }
  if (UNSUPPORTED_VAT_FIELDS.some((field) => (amount(field) ?? 0) !== 0)) {
    reject("Faktura ma sprzedaż w procedurze, której nie obsługujemy (taksówki, OSS albo marża)");
  }
  const netMinor = vatLines.reduce((sum, line) => sum + line.netMinor, 0);
  const vatMinor = vatLines.reduce((sum, line) => sum + line.vatMinor, 0);
  const grossMinor = amount("P_15");
  if (amountsReadable && grossMinor === null) reject("Brak pola: kwota należności ogółem");
  else if (amountsReadable && grossMinor !== netMinor + vatMinor) {
    reject("Sumy się nie zgadzają: netto i VAT według stawek nie dają kwoty należności ogółem");
  }

  const corrected = kind === "CORRECTION" ? all(fa, "DaneFaKorygowanej") : [];
  if (kind === "CORRECTION" && corrected.length === 0) reject("Korekta nie wskazuje poprawianej faktury");
  if (corrected.length > INVOICE_MAX_CORRECTED) {
    reject(`Korekta może poprawiać najwyżej ${INVOICE_MAX_CORRECTED} faktur`);
  }
  const corrects = corrected.slice(0, INVOICE_MAX_CORRECTED).map((node) => {
    const ksefNumber = text(node, "NrKSeFFaKorygowanej");
    if (ksefNumber !== null && !CORRECTED_KSEF_NUMBER_RE.test(ksefNumber)) {
      reject("Numer KSeF poprawianej faktury jest niepoprawny");
    }
    return { number: required(text(node, "NrFaKorygowanej"), "numer poprawianej faktury"), ksefNumber };
  });

  const payment = one(fa, "Platnosc");
  const settlement = one(fa, "Rozliczenie");
  const toPay = settlement === undefined ? null : text(settlement, "DoZaplaty");
  // Klient zobaczy w Portalu kwotę do przelewu, więc musi być nią cała kwota faktury
  if (
    text(payment, "ZnacznikZaplatyCzesciowej") === "1" ||
    all(settlement, "DoRozliczenia").length > 0 ||
    (toPay !== null && parseMinorAmount(toPay) !== grossMinor)
  ) {
    reject("Do zapłaty jest inna kwota niż należność ogółem. Wystaw fakturę bez częściowej wpłaty i bez odliczeń");
  }
  const dates = (nodes: unknown[], field: string, name: string): string[] =>
    nodes.flatMap((node) => {
      const value = text(node, field);
      if (value === null || isIsoDate(value)) return value ?? [];
      reject(`Niepoprawna data w polu: ${name}`);
      return [];
    });
  // Przy ratach liczy się ostatnia, żeby faktura nie była „Po terminie” za wcześnie
  const dueDate = dates(all(payment, "TerminPlatnosci"), "Termin", "termin płatności").sort().at(-1) ?? null;
  const paidDates =
    text(payment, "Zaplacono") === "1"
      ? dates([payment], "DataZaplaty", "data zapłaty")
      : text(payment, "ZnacznikZaplatyCzesciowej") === "2"
        ? dates(all(payment, "ZaplataCzesciowa"), "DataZaplatyCzesciowej", "data zapłaty")
        : [];

  const bankAccount = text(all(payment, "RachunekBankowy")[0], "NrRB")?.replace(/[\s-]/g, "") ?? null;
  if (bankAccount !== null && !BANK_ACCOUNT_RE.test(bankAccount)) reject("Niepoprawny numer rachunku bankowego");

  const invoice: InvoiceFields = {
    kind,
    number: required(text(fa, "P_2"), "numer faktury"),
    issueDate: issueDate ?? "",
    periodFrom,
    periodTo,
    dueDate,
    currency,
    netMinor,
    vatMinor,
    grossMinor: grossMinor ?? 0,
    vatLines,
    seller: { name: required(text(sellerNode, "Nazwa"), "nazwa sprzedawcy"), taxId: sellerTaxId },
    buyer: {
      name: required(text(buyerNode, "Nazwa"), "nazwa nabywcy"),
      taxId: normalizeTaxId(required(buyerTaxId, "NIP albo numer VAT UE nabywcy")),
    },
    bankAccount,
    corrects,
    correctionReason: (kind === "CORRECTION" ? text(fa, "PrzyczynaKorekty") : null)?.slice(0, MAX_TEXT_LENGTH) ?? null,
    // Korekta zmniejszająca nie ma wpłaty, nawet gdy program do faktur oznaczył ją jako rozliczoną
    paidDate: (grossMinor ?? 0) > 0 ? (paidDates.sort().at(-1) ?? null) : null,
  };
  return complete ? invoice : null;
}

// ── UPO ─────────────────────────────────────────────────────────────────────

/** Produkcyjne UPO ma w schemacie dokładnie tę nazwę, a pozostałe środowiska dopisują do niej swoją. */
const PRODUCTION_ISSUER = "Ministerstwo Finansów";

function environmentOf(issuer: string | null): KsefEnvironment | null {
  if (issuer === PRODUCTION_ISSUER) return "PRODUCTION";
  if (!issuer?.startsWith(PRODUCTION_ISSUER)) return null;
  return /testowe|\(TE\)/i.test(issuer) ? "TEST" : "DEMO";
}

/** Numer KSeF z UPO, ale tylko z wpisu ze skrótem dokładnie tego pliku XML. */
function readConfirmation(
  bytes: Uint8Array,
  xmlSha256: string,
  invoice: InvoiceFields | null,
  problem: (message: string) => void,
): { ksefNumber: string; ksefEnvironment: KsefEnvironment } | null {
  const root = parseXml(bytes, "Potwierdzenie", "UPO");
  if (typeof root === "string") {
    problem(root);
    return null;
  }
  const ksefEnvironment = environmentOf(text(root, "NazwaPodmiotuPrzyjmujacego"));
  if (ksefEnvironment === null) {
    problem("Tego UPO nie wystawiło Ministerstwo Finansów");
    return null;
  }
  const digest = Buffer.from(xmlSha256, "hex").toString("base64");
  const entry = all(root, "Dokument").find((node) => text(node, "SkrotDokumentu") === digest);
  if (!entry) {
    problem("UPO nie dotyczy tego pliku XML: ma inny skrót pliku");
    return null;
  }
  const ksefNumber = text(entry, "NumerKSeFDokumentu") ?? "";
  if (!isValidKsefNumber(ksefNumber)) {
    problem("Numer KSeF w UPO ma złą budowę albo sumę kontrolną");
    return null;
  }
  if (
    invoice &&
    (text(entry, "NipSprzedawcy") !== invoice.seller.taxId ||
      !ksefNumber.startsWith(`${invoice.seller.taxId}-`) ||
      text(entry, "NumerFaktury") !== invoice.number ||
      text(entry, "DataWystawieniaFaktury") !== invoice.issueDate)
  ) {
    problem("UPO ma inny NIP sprzedawcy, numer albo datę niż faktura");
    return null;
  }
  return { ksefNumber, ksefEnvironment };
}

/** Odczytuje fakturę z pary plików XML i UPO. Rzuca `KsefFilesError` ze wszystkimi problemami naraz. */
export function readKsefInvoice(files: { xml: Uint8Array; upo: Uint8Array }): KsefInvoice {
  const problems: ApiErrorDetail[] = [];
  const problem = (field: "xml" | "upo") => (message: string) => void problems.push({ field, message });
  const xmlSha256 = createHash("sha256").update(files.xml).digest("hex");
  const invoice = readInvoice(files.xml, problem("xml"));
  const confirmation = readConfirmation(files.upo, xmlSha256, invoice, problem("upo"));
  if (!invoice || !confirmation) throw new KsefFilesError(problems);
  return { ...invoice, ...confirmation, xmlSha256 };
}
