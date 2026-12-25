import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  isValidKsefNumber,
  KsefFilesError,
  ksefVerificationUrl,
  parseMinorAmount,
  readKsefInvoice,
} from "../src/ksef.js";
import { createKsefFiles, createKsefNumber, TEST_ISSUER, type ExampleInvoice } from "./ksef-files.js";

/** Odczyt plików KSeF (ADR-0127, MonoriseCore#287). */

const BUYER = "1234563218";

const read = (input: Partial<ExampleInvoice> = {}) => readKsefInvoice(createKsefFiles({ buyer: BUYER, ...input }));

/** Opisy problemów z polami albo `[]`, gdy pliki są dobre. */
function problemsOf(files: { xml: Uint8Array; upo: Uint8Array }): string[] {
  try {
    readKsefInvoice(files);
    return [];
  } catch (error) {
    if (!(error instanceof KsefFilesError)) throw error;
    return error.details.map(({ field, message }) => `${field}: ${message}`);
  }
}
const problems = (input: Partial<ExampleInvoice>) => problemsOf(createKsefFiles({ buyer: BUYER, ...input }));

const change = (from: string | RegExp, to: string, input: Partial<ExampleInvoice> = {}) => {
  const files = createKsefFiles({ buyer: BUYER, ...input });
  return { ...files, xml: Buffer.from(files.xml.toString().replace(from, to)) };
};

describe("numer KSeF", () => {
  it("sprawdza budowę i sumę kontrolną na numerach z dokumentacji Ministerstwa Finansów", () => {
    expect(isValidKsefNumber("5265877635-20250826-0100001AF629-AF")).toBe(true);
    expect(isValidKsefNumber("5265877635-20250916-010040741B3E-46")).toBe(true);
    for (const wrong of [
      "5265877635-20250826-0100001AF629-AE",
      "5265877636-20250826-0100001AF629-AF",
      "5265877635-20250826-0100001af629-af",
      "5265877635-20250826-010000-1AF629-AF",
      "",
    ]) {
      expect(isValidKsefNumber(wrong), wrong).toBe(false);
    }
  });

  it("buduje oficjalny link sprawdzający", () => {
    const xmlSha256 = createHash("sha256").update("faktura").digest("hex");
    const digest = createHash("sha256").update("faktura").digest("base64url");
    const invoice = { sellerTaxId: "1111111111", issueDate: "2026-12-28", xmlSha256 };
    expect(ksefVerificationUrl({ ...invoice, ksefEnvironment: "PRODUCTION" })).toBe(
      `https://qr.ksef.mf.gov.pl/invoice/1111111111/28-12-2026/${digest}`,
    );
    expect(ksefVerificationUrl({ ...invoice, ksefEnvironment: "TEST" })).toContain("https://qr-test.ksef.mf.gov.pl/");
  });
});

describe("kwoty", () => {
  it("liczy grosze bez zaokrągleń", () => {
    expect(["1230.00", "0.1", "-12.05", "5", "-0.00", "90071992547409.91"].map(parseMinorAmount)).toEqual([
      123000, 10, -1205, 500, 0, 9007199254740991,
    ]);
    for (const wrong of ["", "1,50", "1.234", "1e3", "+1", " 1", "90071992547409.92", "99999999999999999.00"]) {
      expect(parseMinorAmount(wrong), wrong).toBeNull();
    }
  });
});

describe("odczyt faktury", () => {
  it("bierze z plików wszystko, co widzi firma", () => {
    const files = createKsefFiles({ buyer: BUYER, number: "FV 12/2026" });
    expect(readKsefInvoice(files)).toEqual({
      kind: "INVOICE",
      number: "FV 12/2026",
      ksefNumber: files.ksefNumber,
      ksefEnvironment: "PRODUCTION",
      issueDate: "2026-12-28",
      periodFrom: "2027-01-01",
      periodTo: "2027-01-31",
      dueDate: "2027-01-11",
      currency: "PLN",
      netMinor: 100000,
      vatMinor: 23000,
      grossMinor: 123000,
      vatLines: [{ vatRate: "23", netMinor: 100000, vatMinor: 23000 }],
      seller: { name: "Monorise & Wspólnicy", taxId: "1111111111" },
      buyer: { name: "Acme sp. z o.o.", taxId: BUYER },
      bankAccount: "11111111111111111111111111",
      corrects: [],
      correctionReason: null,
      paidDate: null,
      xmlSha256: createHash("sha256").update(files.xml).digest("hex"),
    });
  });

  it("czyta stawki, numer VAT UE, przedrostek XML i środowisko testowe", () => {
    const foreign = read({
      buyer: "DE123456789",
      currency: "EUR",
      issuer: TEST_ISSUER,
      amounts: { P_13_8: "10.00", P_13_9: "5.50", P_13_10: "1.00", P_13_7: "2.00", P_15: "18.50" },
    });
    expect(foreign).toMatchObject({ ksefEnvironment: "TEST", currency: "EUR", grossMinor: 1850 });
    expect(foreign.buyer.taxId).toBe("DE123456789");
    expect(foreign.vatLines).toEqual([
      { vatRate: "zw", netMinor: 200, vatMinor: 0 },
      { vatRate: "np", netMinor: 1550, vatMinor: 0 },
      { vatRate: "oo", netMinor: 100, vatMinor: 0 },
    ]);
    const prefixed = createKsefFiles({ buyer: BUYER });
    const xml = Buffer.from(
      prefixed.xml
        .toString()
        .replaceAll(/<(\/?)(?=[A-Z])/g, "<$1tns:")
        .replace("xmlns=", "xmlns:tns="),
    );
    const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64");
    const upo = Buffer.from(prefixed.upo.toString().replace(digest(prefixed.xml), digest(xml)));
    expect(readKsefInvoice({ xml, upo }).number).toBe(prefixed.number);
  });

  it("czyta korektę, wpłatę i ostatni termin rat", () => {
    const corrected = { number: "FV/1", ksefNumber: createKsefNumber() };
    const correction = read({
      paidDate: "2026-12-29",
      corrects: [corrected, { number: "FV/0", ksefNumber: null }],
      amounts: { P_13_1: "-100.00", P_14_1: "-23.00", P_15: "-123.00" },
    });
    expect(correction).toMatchObject({
      kind: "CORRECTION",
      grossMinor: -12300,
      corrects: [corrected, { number: "FV/0", ksefNumber: null }],
      correctionReason: "Mniej kont",
      paidDate: null,
    });
    expect(read({ paidDate: "2026-12-29" }).paidDate).toBe("2026-12-29");
    const payment =
      "<Platnosc><ZnacznikZaplatyCzesciowej>2</ZnacznikZaplatyCzesciowej>" +
      "<ZaplataCzesciowa><DataZaplatyCzesciowej>2026-12-30</DataZaplatyCzesciowej></ZaplataCzesciowa>" +
      "<ZaplataCzesciowa><DataZaplatyCzesciowej>2026-12-29</DataZaplatyCzesciowej></ZaplataCzesciowa>" +
      "<TerminPlatnosci><Termin>2027-02-10</Termin></TerminPlatnosci>" +
      "<TerminPlatnosci><Termin>2027-01-10</Termin></TerminPlatnosci></Platnosc>";
    expect(read({ payment })).toMatchObject({ paidDate: "2026-12-30", dueDate: "2027-02-10", bankAccount: null });
  });

  it("odrzuca pliki, które nie są fakturą FA(3) albo próbują wciągnąć inne dane", () => {
    const good = createKsefFiles({ buyer: BUYER });
    const withXml = (xml: string | Buffer) => problemsOf({ ...good, xml: Buffer.from(xml) })[0];
    expect(withXml("%PDF-1.7")).toBe("xml: Plik faktury nie jest poprawnym plikiem XML");
    expect(withXml("")).toBe("xml: Plik faktury nie jest poprawnym plikiem XML");
    expect(withXml("<Faktura><Fa></Faktura>")).toBe("xml: Plik faktury nie jest poprawnym plikiem XML");
    expect(withXml("<Inny/>")).toBe("xml: To nie jest plik faktury");
    expect(withXml(Buffer.from([0x3c, 0xff, 0x3e]))).toBe("xml: Plik faktury nie jest zapisany w UTF-8");
    expect(withXml('<!DOCTYPE Faktura [<!ENTITY x SYSTEM "file:///etc/passwd">]><Faktura>&x;</Faktura>')).toBe(
      "xml: Plik faktury ma definicję DTD, której nie przyjmujemy",
    );
    expect(problemsOf(change("FA (3)", "FA (2)"))[0]).toBe("xml: To nie jest faktura we wzorze FA(3)");
    expect(problemsOf({ ...good, upo: good.xml })).toEqual(["upo: To nie jest plik UPO"]);
  });

  it("podaje wszystkie błędy faktury naraz", () => {
    const amounts = { P_13_1: "1000.00", P_14_1: "230.00", P_15: "1200.00" };
    expect(problemsOf(change(/<P_2>.*<\/P_2>/, "", { amounts, currency: "zł" }))).toEqual([
      "xml: Niepoprawny kod waluty",
      "xml: Sumy się nie zgadzają: netto i VAT według stawek nie dają kwoty należności ogółem",
      "xml: Brak pola: numer faktury",
      "upo: UPO nie dotyczy tego pliku XML: ma inny skrót pliku",
    ]);
    expect(problems({ dueDate: "2027-02-30" })).toEqual(["xml: Niepoprawna data w polu: termin płatności"]);
    expect(problems({ amounts: { P_13_1: "1,00", P_15: "1.00" } })).toEqual(["xml: Niepoprawna kwota w polu P_13_1"]);
    expect(problems({ amounts: { P_13_11: "10.00", P_15: "10.00" } })[0]).toContain("której nie obsługujemy");
    expect(problems({ type: "KOR" })).toEqual(["xml: Korekta nie wskazuje poprawianej faktury"]);
  });

  it("nie przyjmuje faktury, w której do zapłaty jest inna kwota niż na fakturze", () => {
    const wrong = "xml: Do zapłaty jest inna kwota niż należność ogółem";
    expect(problems({ extra: "<Rozliczenie><DoZaplaty>1000.00</DoZaplaty></Rozliczenie>" })[0]).toContain(wrong);
    expect(problems({ extra: "<Rozliczenie><DoRozliczenia>10.00</DoRozliczenia></Rozliczenie>" })[0]).toContain(wrong);
    expect(
      problems({ payment: "<Platnosc><ZnacznikZaplatyCzesciowej>1</ZnacznikZaplatyCzesciowej></Platnosc>" })[0],
    ).toContain(wrong);
    expect(problems({ extra: "<Rozliczenie><DoZaplaty>1230.00</DoZaplaty></Rozliczenie>" })).toEqual([]);
  });

  it("wiąże UPO z fakturą i nie wierzy niczemu innemu", () => {
    const ksefNumber = createKsefNumber();
    const wrongChecksum = `${ksefNumber.slice(0, -2)}${ksefNumber.endsWith("00") ? "01" : "00"}`;
    expect(problems({ ksefNumber: wrongChecksum })).toEqual([
      "upo: Numer KSeF w UPO ma złą budowę albo sumę kontrolną",
    ]);
    expect(problems({ ksefNumber: createKsefNumber("1234563218") })).toEqual([
      "upo: UPO ma inny NIP sprzedawcy, numer albo datę niż faktura",
    ]);
    expect(problems({ issuer: "Ministerstwo Zdrowia" })).toEqual(["upo: Tego UPO nie wystawiło Ministerstwo Finansów"]);
    const first = createKsefFiles({ buyer: BUYER });
    const second = createKsefFiles({ buyer: BUYER });
    expect(problemsOf({ xml: first.xml, upo: second.upo })).toEqual([
      "upo: UPO nie dotyczy tego pliku XML: ma inny skrót pliku",
    ]);
  });
});
