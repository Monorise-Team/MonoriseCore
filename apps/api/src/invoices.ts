/**
 * Faktury za Monorise z numerem KSeF (ADR-0127). Dodaje je zespół Monorise z trzech plików (XML FA(3), UPO i PDF),
 * a firma widzi je w Portalu i dostaje jako wydatek w FynraFinance. Faktury nie da się zmienić ani usunąć: błąd
 * poprawia faktura korygująca, a operator zapisuje tylko datę wpłaty.
 */
import {
  billingInvoiceCreated,
  INVOICE_FILE_MAX_BYTES,
  INVOICE_FILES,
  isValidNip,
  NOTIFICATION_TITLE_MAX_LENGTH,
  PORTAL_CLIENT_ID,
  type ApiErrorDetail,
  type Invoice,
  type InvoiceDocument,
  type InvoiceFile,
  type InvoiceFileDownload,
  type InvoiceFiles,
  type InvoicePaymentStatus,
  type InvoiceVatLine,
  type UpdateInvoicePayment,
} from "@core/contracts";
import type { AdminInvoice, RetainedInvoice } from "@core/contracts/admin";
import {
  listExpiredInvoices,
  uuidv7,
  withOrganization,
  type OrganizationRecordRef,
  type Prisma,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { writeOperatorAudit, type Operator } from "./audit.js";
import type { ExportStorage } from "./export-storage.js";
import { ApiFailure } from "./http.js";
import { KsefFilesError, ksefVerificationUrl, readKsefInvoice, type KsefInvoice } from "./ksef.js";
import {
  createPlatformNotification,
  isOrganizationBlockedForNotifications,
  listCompanyRecipientAccountIds,
} from "./notifications.js";
import { emitCoreEvent } from "./outbox.js";
import { startWorkerLoop } from "./worker-loop.js";

const PORTAL_INVOICES_PATH = "/billing";
const INVOICE_RESOURCE_TYPE = "invoice";
/** Dokumenty księgowe trzymamy do 31 grudnia szóstego roku po roku wystawienia; tak samo liczy baza. */
const RETENTION_YEARS = 6;

export interface InvoiceSettings {
  /** NIP Monorise. Bez niego Core nie przyjmuje faktur, bo nie sprawdzi sprzedawcy. */
  readonly sellerTaxId: string | null;
  /** Czy przyjmować faktury ze środowisk testowych KSeF. */
  readonly allowTestKsef: boolean;
}

/** Ustawienia z `CORE_BILLING_SELLER_TAX_ID` i `CORE_KSEF_ALLOW_TEST`; błędny NIP zatrzymuje start serwera. */
export function resolveInvoiceSettings(env: Record<string, string | undefined>): InvoiceSettings {
  const sellerTaxId = env.CORE_BILLING_SELLER_TAX_ID?.trim() || null;
  if (sellerTaxId !== null && !isValidNip(sellerTaxId)) {
    throw new Error("CORE_BILLING_SELLER_TAX_ID musi być poprawnym numerem NIP (10 cyfr)");
  }
  return {
    sellerTaxId,
    allowTestKsef: env.NODE_ENV !== "production" || env.CORE_KSEF_ALLOW_TEST?.trim() === "1",
  };
}

const POLISH_DATE = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw", dateStyle: "short" });
/** Dzisiejsza data w Polsce jako `RRRR-MM-DD`. */
const polishToday = (now: Date): string => POLISH_DATE.format(now);

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);
const toDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const toDateOrNull = (day: string | null): Date | null => (day === null ? null : toDate(day));

// ── Odczyt ──────────────────────────────────────────────────────────────────

type InvoiceRow = Prisma.InvoiceModel;
type CorrectedRef = KsefInvoice["corrects"][number];

export const correctedInvoices = (row: Pick<InvoiceRow, "corrects">) => row.corrects as unknown as CorrectedRef[];

/** To, co jest potrzebne, żeby policzyć wpływ korekt na kwotę do zapłaty. */
type Correction = Pick<InvoiceRow, "ksefNumber" | "currency" | "grossMinor" | "corrects">;

/** Korekta w innej walucie niż faktura nie zmienia jej kwoty do zapłaty. */
const reductionKey = (ksefNumber: string, currency: string) => `${ksefNumber} ${currency}`;

/**
 * O ile korekty obniżyły kwotę do zapłaty każdej faktury, według `reductionKey`. Korekta zmniejszająca do korekty
 * zmniejszającej dotyczy faktury pierwotnej, a korekta kilku faktur naraz nie mówi, ile przypada na każdą, więc
 * zostaje osobną pozycją.
 */
export function reductionsByInvoice(corrections: readonly Correction[]): Map<string, number> {
  const byNumber = new Map(corrections.map((correction) => [correction.ksefNumber, correction]));
  const onlyTarget = (correction: Correction): string | null => {
    const refs = correctedInvoices(correction);
    return refs.length === 1 ? refs[0]!.ksefNumber : null;
  };
  const reductions = new Map<string, number>();
  for (const correction of corrections) {
    if (correction.grossMinor >= 0n) continue;
    const visited = new Set([correction.ksefNumber]);
    let target = onlyTarget(correction);
    while (target !== null) {
      const next = byNumber.get(target);
      if (!next || next.grossMinor > 0n) break;
      if (visited.has(target)) target = null;
      else {
        visited.add(target);
        target = onlyTarget(next);
      }
    }
    if (target !== null) {
      const key = reductionKey(target, correction.currency);
      reductions.set(key, (reductions.get(key) ?? 0) - Number(correction.grossMinor));
    }
  }
  return reductions;
}

function paymentOf(
  row: Pick<InvoiceRow, "ksefNumber" | "currency" | "grossMinor" | "dueDate" | "paidDate">,
  reductions: ReadonlyMap<string, number>,
  today: string,
): { paymentStatus: InvoicePaymentStatus; amountDueMinor: number } {
  if (row.paidDate !== null) return { paymentStatus: "PAID", amountDueMinor: 0 };
  const reduction = reductions.get(reductionKey(row.ksefNumber, row.currency)) ?? 0;
  const amountDueMinor = Math.max(0, Number(row.grossMinor) - reduction);
  if (amountDueMinor === 0) return { paymentStatus: "NOTHING_DUE", amountDueMinor };
  const overdue = row.dueDate !== null && isoDay(row.dueDate) < today;
  return { paymentStatus: overdue ? "OVERDUE" : "DUE", amountDueMinor };
}

/** Faktury z bazy razem z powiązaniami i stanem płatności, w podanej kolejności. */
async function describeInvoices(tx: Tx, rows: readonly InvoiceRow[], now: Date): Promise<Invoice[]> {
  if (rows.length === 0) return [];
  const corrections = await tx.invoice.findMany({
    where: { organizationId: rows[0]!.organizationId, kind: "CORRECTION" },
    select: { ksefNumber: true, currency: true, grossMinor: true, corrects: true },
  });
  const reductions = reductionsByInvoice(corrections);
  const linked = await findInvoiceIds(tx, rows.flatMap(correctedInvoices));
  const today = polishToday(now);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    number: row.number,
    ksefNumber: row.ksefNumber,
    verificationUrl: ksefVerificationUrl({ ...row, issueDate: isoDay(row.issueDate) }),
    issueDate: isoDay(row.issueDate),
    periodFrom: row.periodFrom && isoDay(row.periodFrom),
    periodTo: row.periodTo && isoDay(row.periodTo),
    dueDate: row.dueDate && isoDay(row.dueDate),
    currency: row.currency,
    netMinor: Number(row.netMinor),
    vatMinor: Number(row.vatMinor),
    grossMinor: Number(row.grossMinor),
    vatLines: row.vatLines as unknown as InvoiceVatLine[],
    seller: { name: row.sellerName, taxId: row.sellerTaxId },
    buyer: { name: row.buyerName, taxId: row.buyerTaxId },
    bankAccount: row.bankAccount,
    corrects: withInvoiceIds(correctedInvoices(row), linked),
    correctionReason: row.correctionReason,
    paidDate: row.paidDate && isoDay(row.paidDate),
    ...paymentOf(row, reductions, today),
    createdAt: row.createdAt.toISOString(),
  }));
}

async function findInvoiceIds(tx: Tx, refs: readonly CorrectedRef[]): Promise<Map<string, string>> {
  const ksefNumbers = [...new Set(refs.flatMap(({ ksefNumber }) => ksefNumber ?? []))];
  if (ksefNumbers.length === 0) return new Map();
  const rows = await tx.invoice.findMany({
    where: { ksefNumber: { in: ksefNumbers } },
    select: { id: true, ksefNumber: true },
  });
  return new Map(rows.map(({ id, ksefNumber }) => [ksefNumber, id]));
}

const withInvoiceIds = (refs: readonly CorrectedRef[], ids: ReadonlyMap<string, string>) =>
  refs.map(({ number, ksefNumber }) => ({
    number,
    ksefNumber,
    invoiceId: (ksefNumber !== null && ids.get(ksefNumber)) || null,
  }));

const withAuthors = (rows: readonly InvoiceRow[], invoices: readonly Invoice[]): AdminInvoice[] =>
  invoices.map((invoice, index) => {
    const { createdByOperatorId, createdByOperatorName } = rows[index]!;
    return { ...invoice, createdBy: { operatorId: createdByOperatorId, name: createdByOperatorName } };
  });

export interface InvoicePage {
  organizationId: string;
  afterId?: string | undefined;
  take: number;
  now: Date;
}

const findPage = (tx: Tx, { organizationId, afterId, take }: InvoicePage) =>
  tx.invoice.findMany({
    where: { organizationId, ...(afterId && { id: { lt: afterId } }) },
    orderBy: { id: "desc" },
    take,
  });

/** Faktury firmy od ostatnio dodanej. */
export async function listInvoices(tx: Tx, page: InvoicePage): Promise<Invoice[]> {
  return describeInvoices(tx, await findPage(tx, page), page.now);
}

export async function listInvoicesForOperator(tx: Tx, page: InvoicePage): Promise<AdminInvoice[]> {
  const rows = await findPage(tx, page);
  return withAuthors(rows, await describeInvoices(tx, rows, page.now));
}

async function findInvoice(tx: Tx, organizationId: string, invoiceId: string): Promise<InvoiceRow> {
  const row = await tx.invoice.findFirst({ where: { id: invoiceId, organizationId } });
  if (!row) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono faktury");
  return row;
}

export async function getInvoice(tx: Tx, organizationId: string, invoiceId: string, now: Date): Promise<Invoice> {
  const [invoice] = await describeInvoices(tx, [await findInvoice(tx, organizationId, invoiceId)], now);
  return invoice!;
}

/** Faktury firm, których danych już nie ma (ADR-0120): każda firma w jej własnej transakcji, w kolejności z listy. */
export async function getRetainedInvoices(
  db: PrismaClient,
  refs: readonly OrganizationRecordRef[],
  now: Date,
): Promise<RetainedInvoice[]> {
  const found = new Map<string, RetainedInvoice>();
  for (const organizationId of new Set(refs.map((ref) => ref.organizationId))) {
    const ids = refs.filter((ref) => ref.organizationId === organizationId).map(({ id }) => id);
    await withOrganization(db, organizationId, async (tx) => {
      const rows = await tx.invoice.findMany({ where: { id: { in: ids } } });
      for (const invoice of withAuthors(rows, await describeInvoices(tx, rows, now))) {
        const lastYear = Number(invoice.issueDate.slice(0, 4)) + RETENTION_YEARS;
        found.set(invoice.id, { ...invoice, organizationId, deleteAfter: `${lastYear}-12-31` });
      }
    });
  }
  return refs.flatMap(({ id }) => found.get(id) ?? []);
}

// ── Pliki ───────────────────────────────────────────────────────────────────

const CONTENT_TYPES: Record<InvoiceFile, string> = {
  pdf: "application/pdf",
  xml: "application/xml",
  upo: "application/xml",
};

/** Nazwa pliku w magazynie i w eksporcie danych firmy. */
export const storedInvoiceFileName = (file: InvoiceFile): string => (file === "upo" ? "upo.xml" : `faktura.${file}`);

const storageKey = (organizationId: string, invoiceId: string, file: InvoiceFile) =>
  `invoices/${organizationId}/${invoiceId}/${storedInvoiceFileName(file)}`;

/** Nazwa pliku dla człowieka, np. „Faktura 12/2026.pdf” (ukośnik zamieni dopiero nagłówek pobrania). */
export function invoiceFileName(invoice: { number: string; ksefNumber: string }, file: InvoiceFile): string {
  return file === "upo" ? `UPO ${invoice.ksefNumber}.xml` : `Faktura ${invoice.number}.${file}`;
}

/** Krótkotrwały adres pobrania. Działa też dla faktury firmy, której danych już nie ma. */
export async function createInvoiceDownload(
  db: PrismaClient,
  storage: ExportStorage,
  { organizationId, invoiceId, file }: { organizationId: string; invoiceId: string; file: InvoiceFile },
): Promise<InvoiceFileDownload> {
  const invoice = await withOrganization(db, organizationId, (tx) => findInvoice(tx, organizationId, invoiceId));
  const { url, expiresAt } = await storage.createDownloadUrl({
    key: storageKey(organizationId, invoiceId, file),
    fileName: invoiceFileName(invoice, file),
    contentType: CONTENT_TYPES[file],
  });
  return { url, expiresAt: expiresAt.toISOString() };
}

/** Zawartość pliku do eksportu danych firmy. */
export async function readInvoiceFile(
  storage: Pick<ExportStorage, "get">,
  invoice: { organizationId: string; id: string },
  file: InvoiceFile,
): Promise<Uint8Array> {
  return storage.get(storageKey(invoice.organizationId, invoice.id, file));
}

async function deleteInvoiceFiles(storage: ExportStorage, organizationId: string, invoiceId: string): Promise<void> {
  await Promise.all(INVOICE_FILES.map((file) => storage.delete(storageKey(organizationId, invoiceId, file))));
}

const FILE_NAMES: Record<InvoiceFile, string> = { pdf: "PDF", xml: "faktury XML", upo: "UPO" };
const PDF_HEADER = Buffer.from("%PDF-");

type InvoiceBytes = Record<InvoiceFile, Buffer>;

function decodeFiles(files: InvoiceFiles): InvoiceBytes {
  const problems: ApiErrorDetail[] = [];
  const decode = (field: InvoiceFile): Buffer => {
    const bytes = Buffer.from(files[field], "base64");
    const problem =
      bytes.length === 0
        ? "jest pusty"
        : bytes.length > INVOICE_FILE_MAX_BYTES[field]
          ? `jest większy niż ${INVOICE_FILE_MAX_BYTES[field] / 1024 ** 2} MB`
          : // Dekoder pomija znaki spoza Base64, więc porównujemy w drugą stronę
            bytes.toString("base64") !== files[field]
            ? "nie jest zapisany w Base64"
            : field === "pdf" && !bytes.subarray(0, PDF_HEADER.length).equals(PDF_HEADER)
              ? "nie jest plikiem PDF"
              : null;
    if (problem !== null) problems.push({ field, message: `Plik ${FILE_NAMES[field]} ${problem}` });
    return bytes;
  };
  const bytes = { xml: decode("xml"), upo: decode("upo"), pdf: decode("pdf") };
  if (problems.length > 0) throw new KsefFilesError(problems);
  return bytes;
}

// ── Dodawanie ───────────────────────────────────────────────────────────────

const rejected = (details: ApiErrorDetail[]) =>
  new ApiFailure(422, "VALIDATION_FAILED", "Nie można dodać tej faktury", details);

/** Sprawdza wszystko, co da się sprawdzić bez bazy: pliki, sprzedawcę i środowisko KSeF. */
function readFiles(files: InvoiceFiles, settings: InvoiceSettings): { bytes: InvoiceBytes; invoice: KsefInvoice } {
  if (settings.sellerTaxId === null) {
    throw new ApiFailure(409, "CONFLICT", "Nie można dodawać faktur, bo Core nie ma ustawionego NIP Monorise");
  }
  let bytes: InvoiceBytes;
  let invoice: KsefInvoice;
  try {
    bytes = decodeFiles(files);
    invoice = readKsefInvoice(bytes);
  } catch (error) {
    if (error instanceof KsefFilesError) throw rejected(error.details);
    throw error;
  }
  const problems: ApiErrorDetail[] = [];
  if (invoice.seller.taxId !== settings.sellerTaxId) {
    problems.push({ field: "xml", message: "Sprzedawcą na fakturze nie jest Monorise" });
  }
  if (invoice.ksefEnvironment !== "PRODUCTION" && !settings.allowTestKsef) {
    problems.push({ field: "upo", message: "UPO pochodzi ze środowiska testowego KSeF" });
  }
  if (problems.length > 0) throw rejected(problems);
  return { bytes, invoice };
}

/** Sprawdza, czy to faktura tej firmy i czy nie ma jej już w Core. Zwraca nazwę i stan firmy. */
async function checkCompany(tx: Tx, organizationId: string, invoice: KsefInvoice) {
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { name: true, status: true, billingProfile: { select: { taxId: true } } },
  });
  if (!organization) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono firmy");
  if (organization.status === "DELETED") {
    throw new ApiFailure(409, "CONFLICT", "Trwa usuwanie danych tej firmy, więc nie można dodać faktury");
  }
  if (!organization.billingProfile) {
    throw rejected([{ field: "billingProfile", message: "Firma nie ma jeszcze danych do faktury z NIP albo VAT UE" }]);
  }
  if (organization.billingProfile.taxId !== invoice.buyer.taxId) {
    throw rejected([{ field: "xml", message: "Nabywca na fakturze ma inny NIP albo numer VAT UE niż ta firma" }]);
  }
  if (await tx.invoice.findFirst({ where: { ksefNumber: invoice.ksefNumber }, select: { id: true } })) {
    throw alreadyAdded();
  }
  return organization;
}

const alreadyAdded = () => new ApiFailure(409, "CONFLICT", "Faktura z tym numerem KSeF jest już dodana");

/** Odczytuje i sprawdza pliki, ale niczego nie zapisuje. */
export async function previewInvoice(
  db: PrismaClient,
  settings: InvoiceSettings,
  { organizationId, files }: { organizationId: string; files: InvoiceFiles },
): Promise<InvoiceDocument> {
  const { invoice } = readFiles(files, settings);
  const linked = await withOrganization(db, organizationId, async (tx) => {
    await checkCompany(tx, organizationId, invoice);
    return findInvoiceIds(tx, invoice.corrects);
  });
  const { ksefEnvironment, xmlSha256, ...document } = invoice;
  return {
    ...document,
    verificationUrl: ksefVerificationUrl({
      ksefEnvironment,
      xmlSha256,
      sellerTaxId: invoice.seller.taxId,
      issueDate: invoice.issueDate,
    }),
    corrects: withInvoiceIds(invoice.corrects, linked),
  };
}

export interface AddInvoiceInput {
  organizationId: string;
  operator: Operator;
  requestId: string;
  files: InvoiceFiles;
  now: Date;
}

/**
 * Dodaje fakturę: pliki trafiają do magazynu, a potem w jednej transakcji powstają faktura, wpis w dzienniku, zdarzenie
 * dla FynraFinance i e-maile. Powtórzone żądanie zatrzyma numer KSeF, jedyny w całym Core.
 */
export async function addInvoice(
  db: PrismaClient,
  storage: ExportStorage,
  settings: InvoiceSettings,
  { organizationId, operator, requestId, files, now }: AddInvoiceInput,
): Promise<{ invoice: AdminInvoice; mailQueued: boolean }> {
  const { bytes, invoice } = readFiles(files, settings);
  await withOrganization(db, organizationId, (tx) => checkCompany(tx, organizationId, invoice));

  const id = uuidv7(now.getTime());
  try {
    await Promise.all(
      INVOICE_FILES.map((file) => storage.put(storageKey(organizationId, id, file), bytes[file], CONTENT_TYPES[file])),
    );
    return await withOrganization(db, organizationId, async (tx) => {
      const organization = await checkCompany(tx, organizationId, invoice);
      const row = await tx.invoice.create({
        data: {
          id,
          organizationId,
          kind: invoice.kind,
          number: invoice.number,
          ksefNumber: invoice.ksefNumber,
          ksefEnvironment: invoice.ksefEnvironment,
          issueDate: toDate(invoice.issueDate),
          periodFrom: toDateOrNull(invoice.periodFrom),
          periodTo: toDateOrNull(invoice.periodTo),
          dueDate: toDateOrNull(invoice.dueDate),
          currency: invoice.currency,
          netMinor: invoice.netMinor,
          vatMinor: invoice.vatMinor,
          grossMinor: invoice.grossMinor,
          vatLines: invoice.vatLines,
          sellerName: invoice.seller.name,
          sellerTaxId: invoice.seller.taxId,
          buyerName: invoice.buyer.name,
          buyerTaxId: invoice.buyer.taxId,
          bankAccount: invoice.bankAccount,
          corrects: invoice.corrects,
          correctionReason: invoice.correctionReason,
          paidDate: toDateOrNull(invoice.paidDate),
          xmlSha256: invoice.xmlSha256,
          createdByOperatorId: operator.id,
          createdByOperatorName: operator.name,
          createdAt: now,
        },
      });
      await writeOperatorAudit(
        tx,
        { organizationId, operator, requestId },
        {
          action: "billing.invoice.created",
          resourceType: INVOICE_RESOURCE_TYPE,
          resourceId: id,
          metadata: { number: row.number, kind: row.kind },
        },
      );
      await emitCoreEvent(
        tx,
        billingInvoiceCreated,
        { organizationId, resourceType: INVOICE_RESOURCE_TYPE, resourceId: id, resourceVersion: 1 },
        { kind: row.kind },
      );
      const [described] = withAuthors([row], await describeInvoices(tx, [row], now));
      const mailQueued = isOrganizationBlockedForNotifications(organization.status)
        ? false
        : await notifyAboutInvoice(tx, {
            organizationId,
            organizationName: organization.name,
            invoice: described!,
            now,
          });
      return { invoice: described!, mailQueued };
    });
  } catch (error) {
    // Przy zerwanym połączeniu zapis mógł się jednak udać, więc pliki usuwamy tylko, gdy faktury na pewno nie ma
    const saved = await withOrganization(db, organizationId, (tx) =>
      tx.invoice.findFirst({ where: { id }, select: { id: true } }),
    );
    if (!saved) await deleteInvoiceFiles(storage, organizationId, id);
    throw isKsefNumberTaken(error) ? alreadyAdded() : error;
  }
}

/** Ten sam numer KSeF dodany w tej samej chwili albo w innej firmie. */
function isKsefNumberTaken(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

const formatDay = (day: string) =>
  new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", dateStyle: "long" }).format(toDate(day));

function formatAmount(minor: number, currency: string): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

function invoiceMail(organizationName: string, invoice: Invoice): { title: string; body: string } {
  const amount = formatAmount(invoice.grossMinor, invoice.currency);
  const dueDate = invoice.dueDate === null ? "" : `, termin płatności: ${formatDay(invoice.dueDate)}`;
  if (invoice.kind === "CORRECTION") {
    const change =
      invoice.grossMinor > 0
        ? `Do dopłaty: ${amount}${dueDate}.`
        : invoice.grossMinor < 0
          ? `Korekta zmniejsza kwotę o ${formatAmount(-invoice.grossMinor, invoice.currency)}.`
          : "Korekta nie zmienia kwoty.";
    return {
      title: `Nowa korekta faktury ${invoice.number}`,
      body: `Jest nowa korekta faktury za Monorise dla firmy ${organizationName}. ${change}\n\nPobierzesz ją w Portalu, w zakładce Rozliczenia.`,
    };
  }
  const payment =
    invoice.paymentStatus === "PAID"
      ? `Kwota: ${amount}. Faktura jest już opłacona.`
      : `Do zapłaty: ${amount}${dueDate}.`;
  return {
    title: `Nowa faktura ${invoice.number}`,
    body: `Jest nowa faktura za Monorise dla firmy ${organizationName}. ${payment}\n\nFakturę i dane do przelewu znajdziesz w Portalu, w zakładce Rozliczenia.`,
  };
}

/** E-mail do osób, które widzą faktury. Bez załącznika, bo faktura jest w Portalu. Zwraca, czy coś jest w kolejce. */
async function notifyAboutInvoice(
  tx: Tx,
  input: { organizationId: string; organizationName: string; invoice: Invoice; now: Date },
): Promise<boolean> {
  const { organizationId, now } = input;
  const { title, body } = invoiceMail(input.organizationName, input.invoice);
  const portal = await tx.authOAuthClient.findUnique({ where: { clientId: PORTAL_CLIENT_ID }, select: { uri: true } });
  const actionUrl = portal?.uri ? new URL(PORTAL_INVOICES_PATH, portal.uri).href : null;
  let queued = false;
  for (const recipientAccountId of await listCompanyRecipientAccountIds(tx, organizationId, "billing.read", now)) {
    const created = await createPlatformNotification(tx, {
      organizationId,
      category: "billing",
      recipientAccountId,
      title: title.slice(0, NOTIFICATION_TITLE_MAX_LENGTH),
      body,
      actionUrl,
      now,
    });
    queued ||= created.queued;
  }
  return queued;
}

// ── Wpłata ──────────────────────────────────────────────────────────────────

/** Zapisuje albo cofa datę wpłaty. Powtórzenie bez zmiany nie zostawia wpisu w dzienniku. */
export async function updateInvoicePayment(
  tx: Tx,
  { paidDate }: UpdateInvoicePayment,
  by: { organizationId: string; invoiceId: string; operator: Operator; requestId: string; now: Date },
): Promise<AdminInvoice> {
  const { organizationId, invoiceId, now } = by;
  let row = await findInvoice(tx, organizationId, invoiceId);
  if (paidDate !== null && paidDate > polishToday(now)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Błędne dane wejściowe", [
      { field: "paidDate", message: "Data wpłaty nie może być w przyszłości" },
    ]);
  }
  if (paidDate !== null && row.grossMinor <= 0n) {
    throw new ApiFailure(409, "CONFLICT", "Za tę fakturę nie ma czego płacić");
  }
  if (paidDate !== (row.paidDate && isoDay(row.paidDate))) {
    row = await tx.invoice.update({ where: { id: invoiceId }, data: { paidDate: toDateOrNull(paidDate) } });
    await writeOperatorAudit(tx, by, {
      action: paidDate === null ? "billing.invoice.payment_reverted" : "billing.invoice.paid",
      resourceType: INVOICE_RESOURCE_TYPE,
      resourceId: invoiceId,
      metadata: { number: row.number, kind: row.kind },
    });
  }
  const [invoice] = withAuthors([row], await describeInvoices(tx, [row], now));
  return invoice!;
}

// ── Usuwanie po terminie ────────────────────────────────────────────────────

const RETENTION_BATCH = 100;

/** Usuwa faktury firm, których danych już nie ma, po końcu terminu przechowywania. Terminu pilnuje też baza. */
export async function deleteExpiredInvoices(
  db: PrismaClient,
  storage: ExportStorage,
  onError?: (error: unknown, ref: OrganizationRecordRef) => void,
): Promise<number> {
  let deleted = 0;
  let afterId: string | undefined;
  for (;;) {
    const refs = await listExpiredInvoices(db, { afterId, take: RETENTION_BATCH });
    for (const ref of refs) {
      try {
        // Najpierw pliki: gdy coś przerwie usuwanie, wiersz zostaje i następny przebieg dokończy
        await deleteInvoiceFiles(storage, ref.organizationId, ref.id);
        await withOrganization(db, ref.organizationId, (tx) => tx.invoice.delete({ where: { id: ref.id } }));
        deleted += 1;
      } catch (error) {
        onError?.(error, ref);
      }
    }
    if (refs.length < RETENTION_BATCH) return deleted;
    afterId = refs.at(-1)!.id;
  }
}

export function startInvoiceRetention(options: {
  db: PrismaClient;
  storage: ExportStorage;
  intervalMs: number;
  onDeleted?: (count: number) => void;
  onError?: (error: unknown, ref?: OrganizationRecordRef) => void;
}): () => Promise<void> {
  const { db, storage, intervalMs, onDeleted, onError } = options;
  return startWorkerLoop({
    intervalMs,
    onError,
    run: async () => {
      const deleted = await deleteExpiredInvoices(db, storage, onError);
      if (deleted > 0) onDeleted?.(deleted);
    },
  });
}
