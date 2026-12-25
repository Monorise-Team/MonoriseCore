import { describe, expect, it } from "vitest";
import { isValidEuVatNumber, isValidNip, normalizeTaxId, UpdateBillingProfile } from "../src/index.js";

/** Dane do faktury za Monorise (ADR-0127, MonoriseCore#286). */

const acme = {
  legalName: "Acme sp. z o.o.",
  taxId: "123-456-32-18",
  addressLine1: "ul. Długa 1",
  addressLine2: null,
  postalCode: "30-001",
  city: "Kraków",
  countryCode: "pl",
  invoiceEmail: "faktury@acme.test",
};

describe("dane do faktury", () => {
  it("sprawdza cyfrę kontrolną NIP", () => {
    expect(isValidNip("1234563218")).toBe(true);
    expect(isValidNip("5265877635")).toBe(true);
    for (const wrong of ["1234563219", "123456321", "12345632180", "123-456-32-18", ""]) {
      expect(isValidNip(wrong), wrong).toBe(false);
    }
  });

  it("odrzuca NIP, którego suma kontrolna daje 10", () => {
    // 1·6 + 1·5 + 0·7 + 0·2 + 0·3 + 0·4 + 0·5 + 0·6 + 3·7 = 32, a 32 mod 11 = 10: takiej cyfry nie ma
    for (const last of "0123456789") expect(isValidNip(`110000003${last}`)).toBe(false);
  });

  it("przyjmuje numer VAT UE tylko z prefiksem kraju Unii innego niż Polska", () => {
    for (const valid of ["DE123456789", "ATU12345678", "EL123456789", "XI123456789"]) {
      expect(isValidEuVatNumber(valid), valid).toBe(true);
    }
    for (const wrong of ["US123456789", "PL1234563218", "GR123456789", "DE1", "DE1234567890123", "DE12 34"]) {
      expect(isValidEuVatNumber(wrong), wrong).toBe(false);
    }
  });

  it("zapisuje numer w jednej postaci, a polski VAT UE jako NIP", () => {
    expect(normalizeTaxId(" 123-456-32-18 ")).toBe("1234563218");
    expect(normalizeTaxId("PL 1234563218")).toBe("1234563218");
    expect(normalizeTaxId("de 123.456.789")).toBe("DE123456789");
  });

  it("przyjmuje poprawne dane i mówi, co jest nie tak", () => {
    expect(UpdateBillingProfile.parse(acme)).toEqual({ ...acme, taxId: "1234563218", countryCode: "PL" });
    const wrong = UpdateBillingProfile.safeParse({ ...acme, taxId: "1234563219", city: " ", countryCode: "XQ" });
    expect(wrong.error?.issues.map(({ path }) => path.join("."))).toEqual(["taxId", "city", "countryCode"]);
    expect(UpdateBillingProfile.safeParse({ ...acme, paid: true }).success).toBe(false);
  });
});
