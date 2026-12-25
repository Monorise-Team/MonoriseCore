/** Rozliczenia firmy z Monorise (ADR-0127): dane do faktury, które podaje firma albo zespół Monorise. */
import { z } from "zod";

const NIP_WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7] as const;

/** Polski NIP: 10 cyfr z poprawną cyfrą kontrolną. */
export function isValidNip(value: string): boolean {
  if (!/^\d{10}$/.test(value)) return false;
  const sum = NIP_WEIGHTS.reduce((total, weight, index) => total + weight * Number(value[index]), 0);
  return sum % 11 === Number(value[9]);
}

/** Kraje Unii poza Polską z prefiksem numeru VAT UE (Grecja to `EL`) oraz Irlandia Północna (`XI`). */
const EU_VAT_PREFIXES: ReadonlySet<string> = new Set(
  "AT BE BG CY CZ DE DK EE EL ES FI FR HR HU IE IT LT LU LV MT NL PT RO SE SI SK XI".split(" "),
);

/** Numer VAT UE firmy spoza Polski: prefiks kraju i 2–12 znaków. */
export function isValidEuVatNumber(value: string): boolean {
  return EU_VAT_PREFIXES.has(value.slice(0, 2)) && /^[0-9A-Z+*]{2,12}$/.test(value.slice(2));
}

/** Bez spacji, kropek i myślników; polski numer VAT UE (`PL…`) to ten sam NIP. */
export function normalizeTaxId(value: string): string {
  const compact = value.replace(/[\s.-]/g, "").toUpperCase();
  return /^PL\d{10}$/.test(compact) ? compact.slice(2) : compact;
}

const countryNames = new Intl.DisplayNames(["pl"], { type: "region", fallback: "none" });

function isCountryCode(value: string): boolean {
  return /^[A-Z]{2}$/.test(value) && countryNames.of(value) !== undefined;
}

const requiredText = (max: number, message: string) => z.string().trim().min(1, message).max(max);

/** Dane do faktury zapisywane w całości (`PUT …/billing-profile`). */
export const UpdateBillingProfile = z
  .object({
    legalName: requiredText(300, "Podaj pełną nazwę firmy"),
    /** NIP (10 cyfr) albo numer VAT UE z prefiksem kraju. */
    taxId: z
      .string()
      .max(30)
      .overwrite(normalizeTaxId)
      .refine((value) => isValidNip(value) || isValidEuVatNumber(value), {
        error: "Podaj poprawny NIP (10 cyfr) albo numer VAT UE z prefiksem kraju, np. DE123456789",
      }),
    addressLine1: requiredText(200, "Podaj ulicę i numer"),
    addressLine2: z.string().trim().min(1).max(200).nullable(),
    postalCode: requiredText(20, "Podaj kod pocztowy"),
    city: requiredText(100, "Podaj miejscowość"),
    /** Kod kraju ISO 3166-1, np. `PL`. */
    countryCode: z.string().trim().toUpperCase().refine(isCountryCode, { error: "Wybierz kraj z listy" }),
    /** Adres, na który program do faktur wysyła faktury, np. biura rachunkowego. */
    invoiceEmail: z.email("Podaj poprawny adres e-mail").max(254),
  })
  .strict();
export type UpdateBillingProfile = z.infer<typeof UpdateBillingProfile>;

export const BillingProfile = z.object({
  legalName: z.string(),
  taxId: z.string(),
  addressLine1: z.string(),
  addressLine2: z.string().nullable(),
  postalCode: z.string(),
  city: z.string(),
  countryCode: z.string(),
  invoiceEmail: z.string(),
  updatedAt: z.iso.datetime(),
});
export type BillingProfile = z.infer<typeof BillingProfile>;

/** `null`, dopóki nikt nie uzupełni danych do faktury. */
export const BillingProfileResult = BillingProfile.nullable();
export type BillingProfileResult = z.infer<typeof BillingProfileResult>;
