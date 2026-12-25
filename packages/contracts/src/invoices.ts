/**
 * Faktury za Monorise z numerem KSeF (ADR-0127). Core odczytuje je z plików wgranych przez zespół Monorise; po dodaniu
 * zmienia się tylko data wpłaty. Kwoty są w najmniejszej jednostce waluty (grosze) i w korekcie mogą być ujemne.
 */
import { z } from "zod";

/** Odczyt faktury dla serwera produktu; dostaje go tylko FynraFinance. */
export const INVOICES_READ_SCOPE = "core:invoices.read";

export const INVOICE_KINDS = ["INVOICE", "CORRECTION"] as const;
export const InvoiceKind = z.enum(INVOICE_KINDS);
export type InvoiceKind = z.infer<typeof InvoiceKind>;

/** `NOTHING_DUE`: nie ma czego płacić, bo korekta obniża kwotę albo wyzerowała fakturę. */
export const INVOICE_PAYMENT_STATUSES = ["DUE", "OVERDUE", "PAID", "NOTHING_DUE"] as const;
export const InvoicePaymentStatus = z.enum(INVOICE_PAYMENT_STATUSES);
export type InvoicePaymentStatus = z.infer<typeof InvoicePaymentStatus>;

/** Stawki VAT nazwane tak jak w FynraFinance: `zw` zwolniona, `np` poza Polską, `oo` odwrotne obciążenie. */
export const INVOICE_VAT_RATES = ["23", "8", "5", "0", "zw", "np", "oo"] as const;
export const InvoiceVatRate = z.enum(INVOICE_VAT_RATES);
export type InvoiceVatRate = z.infer<typeof InvoiceVatRate>;

/** `upo` to urzędowe poświadczenie odbioru z KSeF. */
export const INVOICE_FILES = ["pdf", "xml", "upo"] as const;
export const InvoiceFile = z.enum(INVOICE_FILES);
export type InvoiceFile = z.infer<typeof InvoiceFile>;

const MEBIBYTE = 1024 * 1024;
export const INVOICE_FILE_MAX_BYTES: Readonly<Record<InvoiceFile, number>> = {
  pdf: 5 * MEBIBYTE,
  xml: MEBIBYTE,
  upo: MEBIBYTE,
};

/** Ile faktur może wskazywać jedna korekta. */
export const INVOICE_MAX_CORRECTED = 100;

const minorAmount = z.number().int();
const isoDate = z.iso.date();

export const InvoiceVatLine = z.object({
  vatRate: InvoiceVatRate,
  netMinor: minorAmount,
  vatMinor: minorAmount,
});
export type InvoiceVatLine = z.infer<typeof InvoiceVatLine>;

export const InvoiceParty = z.object({
  name: z.string(),
  /** NIP albo numer VAT UE z prefiksem kraju, bez separatorów. */
  taxId: z.string(),
});
export type InvoiceParty = z.infer<typeof InvoiceParty>;

export const CorrectedInvoice = z.object({
  number: z.string(),
  ksefNumber: z.string().nullable(),
  /** Poprawiana faktura tej firmy, gdy jest w Core. */
  invoiceId: z.uuid().nullable(),
});
export type CorrectedInvoice = z.infer<typeof CorrectedInvoice>;

/** Dane odczytane z plików: to widzi operator, zanim zatwierdzi fakturę. */
export const InvoiceDocument = z.object({
  kind: InvoiceKind,
  number: z.string(),
  /** 35 znaków; od 1.01.2027 podaje się go w tytule przelewu. */
  ksefNumber: z.string(),
  /** Oficjalna strona KSeF, która potwierdza tę fakturę. */
  verificationUrl: z.url().meta({ format: "uri" }),
  issueDate: isoDate,
  periodFrom: isoDate.nullable(),
  periodTo: isoDate.nullable(),
  dueDate: isoDate.nullable(),
  currency: z.string().length(3),
  netMinor: minorAmount,
  vatMinor: minorAmount,
  grossMinor: minorAmount,
  vatLines: z.array(InvoiceVatLine),
  seller: InvoiceParty,
  buyer: InvoiceParty,
  bankAccount: z.string().nullable(),
  /** Poprawiane faktury; pusta lista, gdy to nie korekta. */
  corrects: z.array(CorrectedInvoice),
  correctionReason: z.string().nullable(),
  paidDate: isoDate.nullable(),
});
export type InvoiceDocument = z.infer<typeof InvoiceDocument>;

export const Invoice = InvoiceDocument.extend({
  id: z.uuid(),
  paymentStatus: InvoicePaymentStatus,
  /** Ile zostało do zapłaty po korektach, które obniżyły kwotę; 0 po wpłacie. */
  amountDueMinor: minorAmount.nonnegative(),
  createdAt: z.iso.datetime(),
});
export type Invoice = z.infer<typeof Invoice>;

export const InvoiceFileDownload = z.object({
  url: z.url().meta({ format: "uri" }),
  expiresAt: z.iso.datetime(),
});
export type InvoiceFileDownload = z.infer<typeof InvoiceFileDownload>;

/** Faktura dla serwera FynraFinance razem z krótkotrwałym adresem pliku PDF. */
export const ProductInvoice = Invoice.extend({ pdf: InvoiceFileDownload });
export type ProductInvoice = z.infer<typeof ProductInvoice>;

/** Najwięcej znaków Base64 (z dopełnieniem), które mieszczą plik o tym rozmiarze. */
const base64File = (file: InvoiceFile) => z.string().max(Math.ceil(INVOICE_FILE_MAX_BYTES[file] / 3) * 4);

/** Trzy pliki z programu do faktur, każdy w Base64. */
export const InvoiceFiles = z
  .object({
    xml: base64File("xml"),
    upo: base64File("upo"),
    pdf: base64File("pdf"),
  })
  .strict();
export type InvoiceFiles = z.infer<typeof InvoiceFiles>;

/** `null` cofa oznaczenie wpłaty. */
export const UpdateInvoicePayment = z.object({ paidDate: isoDate.nullable() }).strict();
export type UpdateInvoicePayment = z.infer<typeof UpdateInvoicePayment>;
