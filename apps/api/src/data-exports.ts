/**
 * Eksport danych firmy (ADR-0120, MonoriseCore#212).
 * Owner zleca eksport wszystkich danych firmy; Core tworzy część dla siebie i po jednej dla każdego produktu,
 * pilnuje terminów (24 h na przygotowanie, 7 dni na pobranie), wysyła e-maile do Ownera i usuwa pliki po wygaśnięciu.
 */
import {
  DATA_EXPORT_CORE_PART_NAME,
  DATA_EXPORT_MAX_FILES_PER_ATTEMPT,
  organizationDataExportRequested,
  PORTAL_CLIENT_ID,
  type ApiErrorBody,
  type ClaimedDataExport,
  type CompletedDataExportPart,
  type DataExport,
  type DataExportDownload,
  type DataExportFileUpload,
  type ErrorCode,
} from "@core/contracts";
import {
  claimDataExportPart,
  listAttentionDataExports,
  uuidv7,
  withOrganization,
  type Prisma,
  type PrismaClient,
  type Tx,
} from "@core/db";
import { productsToNotify } from "./data-requests.js";
import { exportStorageKey, type ExportStorage } from "./export-storage.js";
import { createPlatformNotification, isOrganizationBlockedForNotifications } from "./notifications.js";
import { emitCoreEvent } from "./outbox.js";

/** Minimalny odstęp między kolejnymi eksportami tej samej firmy (24 godziny). */
export const EXPORT_RATE_LIMIT_MS = 24 * 60 * 60 * 1000;

/** Po tym czasie eksport `PREPARING` przechodzi w `PARTIAL` (24 godziny). */
export const EXPORT_DEADLINE_MS = 24 * 60 * 60 * 1000;

/** Czas dostępności plików eksportu do pobrania (7 dni). */
export const EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Dzierżawa części eksportu dla produktu albo samego Core (30 minut). */
export const EXPORT_LEASE_MS = 30 * 60 * 1000;

/** Domyślny odstęp pętli workera eksportów w ms (30 s). */
export const DEFAULT_DATA_EXPORTS_INTERVAL_MS = 30_000;

/** Maksymalny bezpieczny odstęp dla `setTimeout` w Node.js. */
export const MAX_DATA_EXPORTS_INTERVAL_MS = 2_147_483_647;

/** Maksymalna liczba eksportów pobieranych w jednym przebiegu workera. */
export const DATA_EXPORTS_ATTENTION_BATCH_SIZE = 100;

const PORTAL_DATA_EXPORT_PATH = "/settings/data-export";

const WARSAW_DATE_TIME_FORMAT = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  dateStyle: "long",
  timeStyle: "short",
});

export class DataExportError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: ErrorCode,
    message: string,
    readonly details: ApiErrorBody["details"] = [],
  ) {
    super(message);
  }
}

/**
 * Waliduje zmienną `CORE_DATA_EXPORTS_INTERVAL_MS` przy starcie procesu.
 * Brak zmiennej oznacza 30 000 ms, `0` wyłącza worker, a błędna wartość zatrzymuje start.
 */
export function parseDataExportsIntervalMs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_DATA_EXPORTS_INTERVAL_MS;
  const trimmed = raw.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) {
    throw new Error(
      `Nieprawidłowa wartość CORE_DATA_EXPORTS_INTERVAL_MS="${raw}": wymagana liczba całkowita z zakresu 0..${MAX_DATA_EXPORTS_INTERVAL_MS}`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value > MAX_DATA_EXPORTS_INTERVAL_MS) {
    throw new Error(
      `Nieprawidłowa wartość CORE_DATA_EXPORTS_INTERVAL_MS="${raw}": wymagana liczba całkowita z zakresu 0..${MAX_DATA_EXPORTS_INTERVAL_MS}`,
    );
  }
  return value;
}

async function readDbNow(tx: Tx): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return rows[0]?.now ?? new Date();
}

function formatWarsawDateTime(date: Date): string {
  return WARSAW_DATE_TIME_FORMAT.format(date);
}

function polishList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} i ${names[names.length - 1]}`;
}

function partDisplayName(part: { product: { name: string } | null }): string {
  return part.product ? part.product.name : DATA_EXPORT_CORE_PART_NAME;
}

function exportFileName(partName: string, number: number): string {
  return `${partName}-${number}.zip`;
}

async function lockExport(tx: Tx, exportId: string): Promise<void> {
  await tx.$executeRaw`SELECT "id" FROM "public"."data_exports" WHERE "id" = ${exportId}::uuid FOR UPDATE`;
}

const DATA_EXPORT_INCLUDE = {
  parts: {
    include: {
      product: { select: { key: true, name: true } },
      files: {
        select: { id: true, attempt: true, number: true, sizeBytes: true },
        orderBy: { number: "asc" as const },
      },
    },
  },
} satisfies Prisma.DataExportInclude;

type DataExportRow = Prisma.DataExportGetPayload<{ include: typeof DATA_EXPORT_INCLUDE }>;

function serializeDataExport(row: DataExportRow): DataExport {
  const sortedParts = [...row.parts].sort((a, b) => {
    if (a.product === null && b.product === null) return 0;
    if (a.product === null) return -1;
    if (b.product === null) return 1;
    return a.product.key.localeCompare(b.product.key);
  });

  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    readyAt: row.readyAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    parts: sortedParts.map((part) => {
      const name = partDisplayName(part);
      const files =
        part.completedAt === null
          ? []
          : part.files
              .filter((file) => file.attempt === part.attempt)
              .map((file) => ({
                id: file.id,
                name: exportFileName(name, file.number),
                sizeBytes: Number(file.sizeBytes),
              }));
      return {
        product: part.product?.key ?? null,
        name,
        completedAt: part.completedAt?.toISOString() ?? null,
        files,
      };
    }),
  };
}

async function loadDataExport(tx: Tx, exportId: string): Promise<DataExport> {
  return serializeDataExport(
    await tx.dataExport.findUniqueOrThrow({
      where: { id: exportId },
      include: DATA_EXPORT_INCLUDE,
    }),
  );
}

/**
 * Tworzy zlecenie eksportu firmy pod blokadą doradczą firmy (najwyżej raz na 24 godziny).
 * Zakłada część samego Core oraz po jednej części dla każdego produktu z `productsToNotify` i emituje zdarzenie.
 */
export async function createDataExport(
  tx: Tx,
  input: { organizationId: string; requestedByAccountId: string; now?: Date | undefined },
  hooks: { audit: (entry: { exportId: string; products: string[] }) => Promise<void> },
): Promise<DataExport> {
  const { organizationId, requestedByAccountId } = input;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('data_export_create:' || ${organizationId}::uuid::text, 0))`;
  const now = input.now ?? (await readDbNow(tx));

  const latest = await tx.dataExport.findFirst({
    where: { organizationId },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (latest && now.getTime() - latest.createdAt.getTime() < EXPORT_RATE_LIMIT_MS) {
    const nextAllowedAt = new Date(latest.createdAt.getTime() + EXPORT_RATE_LIMIT_MS);
    throw new DataExportError(
      409,
      "CONFLICT",
      `Kolejny eksport danych firmy możesz zlecić od ${formatWarsawDateTime(nextAllowedAt)}.`,
    );
  }

  const products = await productsToNotify(tx, organizationId, now);
  const exportId = uuidv7(now.getTime());

  await tx.dataExport.create({
    data: {
      id: exportId,
      organizationId,
      requestedByAccountId,
      status: "PREPARING",
      createdAt: now,
    },
  });
  await tx.dataExportPart.createMany({
    data: [
      { id: uuidv7(now.getTime()), organizationId, exportId, productId: null },
      ...products.map((product) => ({ id: uuidv7(now.getTime()), organizationId, exportId, productId: product.id })),
    ],
  });
  await emitCoreEvent(
    tx,
    organizationDataExportRequested,
    { organizationId, resourceType: "data_export", resourceId: exportId, resourceVersion: 1 },
    { exportId },
  );
  await hooks.audit({ exportId, products: products.map((product) => product.key) });
  return loadDataExport(tx, exportId);
}

/** Lista eksportów firmy od najnowszych. */
export async function listDataExports(
  tx: Tx,
  query: { afterId?: string | undefined; take: number },
): Promise<DataExport[]> {
  const rows = await tx.dataExport.findMany({
    where: query.afterId ? { id: { lt: query.afterId } } : undefined,
    include: DATA_EXPORT_INCLUDE,
    orderBy: { id: "desc" },
    take: query.take,
  });
  return rows.map(serializeDataExport);
}

/**
 * Wystawia krótkotrwały adres pobrania pliku eksportu (5 min) wyłącznie dla pliku z bieżącej próby
 * ukończonej części w statusie `PARTIAL` albo `READY` przed `expiresAt`.
 */
export async function createDataExportDownload(
  db: PrismaClient,
  storage: ExportStorage,
  input: { organizationId: string; exportId: string; fileId: string; now?: Date | undefined },
  hooks: {
    audit: (tx: Tx, entry: { fileId: string; fileName: string; product: string | null }) => Promise<void>;
  },
): Promise<DataExportDownload> {
  const fileInfo = await withOrganization(db, input.organizationId, async (tx) => {
    const now = input.now ?? (await readDbNow(tx));
    const file = await tx.dataExportFile.findUnique({
      where: { id: input.fileId },
      select: {
        id: true,
        attempt: true,
        number: true,
        storageKey: true,
        part: {
          select: {
            attempt: true,
            completedAt: true,
            product: { select: { key: true, name: true } },
            export: { select: { id: true, status: true, expiresAt: true } },
          },
        },
      },
    });
    if (
      !file ||
      file.part.export.id !== input.exportId ||
      file.part.completedAt === null ||
      file.attempt !== file.part.attempt ||
      (file.part.export.status !== "PARTIAL" && file.part.export.status !== "READY") ||
      file.part.export.expiresAt === null ||
      file.part.export.expiresAt.getTime() <= now.getTime()
    ) {
      throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono pliku eksportu");
    }
    return {
      id: file.id,
      storageKey: file.storageKey,
      fileName: exportFileName(partDisplayName(file.part), file.number),
      product: file.part.product?.key ?? null,
    };
  });

  const download = await storage.createDownloadUrl({
    key: fileInfo.storageKey,
    fileName: fileInfo.fileName,
  });

  await withOrganization(db, input.organizationId, (tx) =>
    hooks.audit(tx, { fileId: fileInfo.id, fileName: fileInfo.fileName, product: fileInfo.product }),
  );

  return {
    url: download.url,
    expiresAt: download.expiresAt.toISOString(),
  };
}

export interface InternalClaimedDataExport extends ClaimedDataExport {
  partId: string;
  createdAt: string;
}

/**
 * Rezerwuje najstarszą otwartą część eksportu dla produktu albo samego Core (`productId = null`).
 * Wykorzystywana przez endpoint maszynowy produktów oraz w kolejnym kroku przez generator części Core.
 */
export async function claimDataExport(
  db: PrismaClient,
  productId: string | null,
  options: { leaseMs?: number | undefined } = {},
): Promise<InternalClaimedDataExport | null> {
  const claimed = await claimDataExportPart(db, {
    productId,
    leaseMs: options.leaseMs ?? EXPORT_LEASE_MS,
  });
  if (!claimed) return null;

  const organization = await withOrganization(db, claimed.organizationId, (tx) =>
    tx.organization.findUnique({ where: { id: claimed.organizationId }, select: { name: true } }),
  );
  if (!organization) return null;

  return {
    organizationId: claimed.organizationId,
    organizationName: organization.name,
    exportId: claimed.exportId,
    partId: claimed.partId,
    attempt: claimed.attempt,
    leaseUntil: claimed.leaseUntil.toISOString(),
    createdAt: claimed.createdAt.toISOString(),
  };
}

function isExportExpired(exportRow: { status: string; expiresAt: Date | null }, now: Date): boolean {
  return (
    exportRow.status === "EXPIRED" || (exportRow.expiresAt !== null && exportRow.expiresAt.getTime() <= now.getTime())
  );
}

/**
 * Rejestruje nowy plik dla bieżącej próby części eksportu (`productId = null` dla Core),
 * nadaje mu kolejny numer (maks. 200 w próbie), przedłuża dzierżawę o 30 minut i zwraca jednorazowy adres wysyłki.
 */
export async function addDataExportPartFile(
  db: PrismaClient,
  storage: ExportStorage,
  input: {
    organizationId: string;
    exportId: string;
    productId: string | null;
    attempt: number;
    sizeBytes: number;
    leaseMs?: number | undefined;
    now?: Date | undefined;
  },
): Promise<DataExportFileUpload> {
  const fileRecord = await withOrganization(db, input.organizationId, async (tx) => {
    await lockExport(tx, input.exportId);
    const now = input.now ?? (await readDbNow(tx));

    const exportRow = await tx.dataExport.findUnique({
      where: { id: input.exportId },
      select: { id: true, status: true, expiresAt: true },
    });
    if (!exportRow) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono eksportu danych firmy");

    const part = await tx.dataExportPart.findFirst({
      where: { exportId: input.exportId, productId: input.productId },
      select: { id: true, attempt: true, completedAt: true },
    });
    if (!part) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono części eksportu dla tego produktu");

    if (isExportExpired(exportRow, now)) {
      throw new DataExportError(409, "CONFLICT", "Eksport danych firmy już wygasł");
    }
    if (part.completedAt !== null) {
      throw new DataExportError(409, "CONFLICT", "Ta część eksportu została już zakończona");
    }
    if (part.attempt <= 0 || part.attempt !== input.attempt) {
      throw new DataExportError(409, "CONFLICT", "Nieaktualna próba przygotowania części eksportu");
    }

    const stats = await tx.dataExportFile.aggregate({
      where: { partId: part.id, attempt: input.attempt },
      _count: { _all: true },
      _max: { number: true },
    });
    if (stats._count._all >= DATA_EXPORT_MAX_FILES_PER_ATTEMPT) {
      throw new DataExportError(
        409,
        "CONFLICT",
        `Osiągnięto limit ${DATA_EXPORT_MAX_FILES_PER_ATTEMPT} plików dla jednej próby eksportu`,
      );
    }

    const fileId = uuidv7(now.getTime());
    const number = (stats._max.number ?? 0) + 1;
    const storageKey = exportStorageKey(input.organizationId, input.exportId, fileId);
    const leaseUntil = new Date(now.getTime() + (input.leaseMs ?? EXPORT_LEASE_MS));

    await tx.dataExportFile.create({
      data: {
        id: fileId,
        organizationId: input.organizationId,
        partId: part.id,
        attempt: input.attempt,
        number,
        storageKey,
        sizeBytes: BigInt(input.sizeBytes),
        createdAt: now,
      },
    });
    // `data_export_claim` nie bierze blokady eksportu, więc nowa próba mogła zacząć się po odczycie części.
    const extended = await tx.dataExportPart.updateMany({
      where: { id: part.id, attempt: input.attempt, completedAt: null },
      data: { leaseUntil },
    });
    if (extended.count === 0) {
      throw new DataExportError(409, "CONFLICT", "Nieaktualna próba przygotowania części eksportu");
    }

    return { id: fileId, storageKey };
  });

  const upload = await storage.createUploadUrl({
    key: fileRecord.storageKey,
    sizeBytes: input.sizeBytes,
  });

  return {
    id: fileRecord.id,
    uploadUrl: upload.url,
    uploadHeaders: {
      "Content-Type": "application/zip",
      "Content-Length": String(input.sizeBytes),
    },
    expiresAt: upload.expiresAt.toISOString(),
  };
}

async function queueExportOwnerNotification(
  tx: Tx,
  input: {
    organizationId: string;
    title: string;
    body: string;
    now: Date;
  },
): Promise<boolean> {
  const organization = await tx.organization.findUnique({
    where: { id: input.organizationId },
    select: { name: true, status: true, ownerAccountId: true },
  });
  if (!organization || !organization.ownerAccountId || isOrganizationBlockedForNotifications(organization.status)) {
    return false;
  }
  const portal = await tx.authOAuthClient.findUnique({
    where: { clientId: PORTAL_CLIENT_ID },
    select: { uri: true },
  });
  const actionUrl = portal?.uri ? new URL(PORTAL_DATA_EXPORT_PATH, portal.uri).href : null;
  const created = await createPlatformNotification(tx, {
    organizationId: input.organizationId,
    category: "account",
    recipientAccountId: organization.ownerAccountId,
    title: input.title,
    body: input.body,
    actionUrl,
    now: input.now,
  });
  return created.queued;
}

function readyExportMail(input: { organizationName: string; partNames: readonly string[]; expiresAt: Date }): {
  title: string;
  body: string;
} {
  const parts = input.partNames.length > 0 ? ` Gotowe części: ${polishList(input.partNames)}.` : "";
  return {
    title: "Eksport danych firmy jest gotowy do pobrania",
    body:
      `Kompletny eksport danych firmy ${input.organizationName} jest gotowy.${parts}\n\n` +
      `Pliki możesz pobrać w Panelu firmy do ${formatWarsawDateTime(input.expiresAt)}. ` +
      "Po tym terminie zostaną usunięte. Pobierać może wyłącznie Owner firmy.",
  };
}

function partialExportMail(input: {
  organizationName: string;
  readyNames: readonly string[];
  missingNames: readonly string[];
  expiresAt: Date;
}): { title: string; body: string } {
  const missing = polishList(input.missingNames);
  if (input.readyNames.length === 0) {
    return {
      title: "Eksport danych firmy jest jeszcze niekompletny",
      body:
        `Po 24 godzinach żadna część eksportu danych firmy ${input.organizationName} nie jest jeszcze gotowa do pobrania. ` +
        `Brakujące części: ${missing}.\n\n` +
        `Gdy pliki się pojawią, otrzymasz kolejną wiadomość. Zlecenie wygaśnie ${formatWarsawDateTime(input.expiresAt)}. ` +
        "Pobierać może wyłącznie Owner firmy.",
    };
  }
  return {
    title: "Część eksportu danych firmy jest gotowa do pobrania",
    body:
      `Część eksportu danych firmy ${input.organizationName} jest gotowa. ` +
      `Dostępne części: ${polishList(input.readyNames)}. ` +
      `Brakujące części: ${missing}.\n\n` +
      `Dostępne pliki możesz pobrać w Panelu firmy do ${formatWarsawDateTime(input.expiresAt)}. ` +
      "Jeśli brakujące części dotrą później, otrzymasz kolejną wiadomość z nowym terminem pobrania. " +
      "Pobierać może wyłącznie Owner firmy.",
  };
}

/**
 * Kończy część eksportu (`productId = null` dla Core): sprawdza obecność i dokładny rozmiar wszystkich plików
 * próby w magazynie poza transakcją, a następnie ponownie sprawdza próbę pod blokadą eksportu i oznacza część.
 * Gdy to ostatnia część, zmienia status eksportu na `READY`, ustawia nowy 7-dniowy termin i kolejkuje e-mail do Ownera.
 */
export async function completeDataExportPart(
  db: PrismaClient,
  storage: ExportStorage,
  input: {
    organizationId: string;
    exportId: string;
    productId: string | null;
    attempt: number;
    now?: Date | undefined;
  },
  hooks: {
    audit?: (tx: Tx, entry: { fileCount: number }) => Promise<void>;
  } = {},
): Promise<CompletedDataExportPart & { mailQueued: boolean }> {
  const snapshot = await withOrganization(db, input.organizationId, async (tx) => {
    const now = input.now ?? (await readDbNow(tx));
    const exportRow = await tx.dataExport.findUnique({
      where: { id: input.exportId },
      select: { id: true, status: true, expiresAt: true },
    });
    if (!exportRow) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono eksportu danych firmy");

    const part = await tx.dataExportPart.findFirst({
      where: { exportId: input.exportId, productId: input.productId },
      select: { id: true, attempt: true, completedAt: true },
    });
    if (!part) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono części eksportu dla tego produktu");

    if (isExportExpired(exportRow, now)) {
      throw new DataExportError(409, "CONFLICT", "Eksport danych firmy już wygasł");
    }
    if (part.completedAt !== null) {
      if (part.attempt === input.attempt) {
        return { alreadyCompletedAt: part.completedAt, partId: part.id, files: [] };
      }
      throw new DataExportError(409, "CONFLICT", "Ta część eksportu została już zakończona w innej próbie");
    }
    if (part.attempt <= 0 || part.attempt !== input.attempt) {
      throw new DataExportError(409, "CONFLICT", "Nieaktualna próba przygotowania części eksportu");
    }

    const files = await tx.dataExportFile.findMany({
      where: { partId: part.id, attempt: input.attempt },
      select: { id: true, storageKey: true, sizeBytes: true },
      orderBy: { number: "asc" },
    });
    if (files.length === 0) {
      throw new DataExportError(409, "CONFLICT", "Ta próba nie zawiera jeszcze żadnego pliku");
    }
    return { alreadyCompletedAt: null, partId: part.id, files };
  });

  if (snapshot.alreadyCompletedAt !== null) {
    return { completedAt: snapshot.alreadyCompletedAt.toISOString(), mailQueued: false };
  }

  // Sprawdzamy magazyn poza transakcją bazy, żeby nie trzymać blokady podczas zapytań sieciowych.
  for (const file of snapshot.files) {
    const actualSize = await storage.size(file.storageKey);
    if (actualSize === null) {
      throw new DataExportError(409, "CONFLICT", "Brakuje jednego z plików eksportu w magazynie");
    }
    if (actualSize !== Number(file.sizeBytes)) {
      throw new DataExportError(409, "CONFLICT", "Rozmiar pliku eksportu w magazynie nie zgadza się z zadeklarowanym");
    }
  }

  const verifiedFileIds = new Set(snapshot.files.map((file) => file.id));

  return withOrganization(db, input.organizationId, async (tx) => {
    await lockExport(tx, input.exportId);
    const now = input.now ?? (await readDbNow(tx));

    const exportRow = await tx.dataExport.findUnique({
      where: { id: input.exportId },
      select: { id: true, status: true, expiresAt: true },
    });
    if (!exportRow) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono eksportu danych firmy");

    const part = await tx.dataExportPart.findUnique({
      where: { id: snapshot.partId },
      select: { id: true, attempt: true, completedAt: true },
    });
    if (!part) throw new DataExportError(404, "NOT_FOUND", "Nie znaleziono części eksportu dla tego produktu");

    if (isExportExpired(exportRow, now)) {
      throw new DataExportError(409, "CONFLICT", "Eksport danych firmy już wygasł");
    }
    if (part.completedAt !== null) {
      if (part.attempt === input.attempt) {
        return { completedAt: part.completedAt.toISOString(), mailQueued: false };
      }
      throw new DataExportError(409, "CONFLICT", "Ta część eksportu została już zakończona w innej próbie");
    }
    if (part.attempt !== input.attempt) {
      throw new DataExportError(409, "CONFLICT", "Nieaktualna próba przygotowania części eksportu");
    }

    const currentFiles = await tx.dataExportFile.findMany({
      where: { partId: part.id, attempt: input.attempt },
      select: { id: true },
    });
    if (currentFiles.length !== verifiedFileIds.size || currentFiles.some((file) => !verifiedFileIds.has(file.id))) {
      throw new DataExportError(409, "CONFLICT", "Lista plików próby zmieniła się podczas potwierdzania; ponów próbę");
    }

    // `data_export_claim` nie bierze blokady eksportu: bez warunku gotowa mogłaby się stać nowa próba bez plików.
    const finished = await tx.dataExportPart.updateMany({
      where: { id: part.id, attempt: input.attempt, completedAt: null },
      data: { completedAt: now, leaseUntil: null },
    });
    if (finished.count === 0) {
      throw new DataExportError(409, "CONFLICT", "Nieaktualna próba przygotowania części eksportu");
    }

    const allParts = await tx.dataExportPart.findMany({
      where: { exportId: input.exportId },
      select: { completedAt: true, product: { select: { key: true, name: true } } },
    });
    const allCompleted = allParts.every((item) => item.completedAt !== null);

    let mailQueued = false;
    if (allCompleted) {
      const expiresAt = new Date(now.getTime() + EXPORT_TTL_MS);
      await tx.dataExport.update({
        where: { id: input.exportId },
        data: { status: "READY", readyAt: now, expiresAt },
      });
      const organization = await tx.organization.findUnique({
        where: { id: input.organizationId },
        select: { name: true },
      });
      const partNames = [...allParts]
        .sort((a, b) => {
          if (a.product === null && b.product === null) return 0;
          if (a.product === null) return -1;
          if (b.product === null) return 1;
          return a.product.key.localeCompare(b.product.key);
        })
        .map((item) => partDisplayName(item));
      const { title, body } = readyExportMail({
        organizationName: organization?.name ?? "",
        partNames,
        expiresAt,
      });
      mailQueued = await queueExportOwnerNotification(tx, {
        organizationId: input.organizationId,
        title,
        body,
        now,
      });
    }

    await hooks.audit?.(tx, { fileCount: currentFiles.length });
    return { completedAt: now.toISOString(), mailQueued };
  });
}

export interface PartialExportAlert {
  exportId: string;
  organizationId: string;
  missingProducts: string[];
}

export interface ProcessAttentionOptions {
  now?: Date | undefined;
  onPartialAlert?: ((alert: PartialExportAlert) => void) | undefined;
  wakeMailWorker?: (() => void) | undefined;
}

/** Obsługuje jeden eksport wymagający uwagi: przejście w `PARTIAL` po 24 h albo usunięcie plików po wygaśnięciu. */
export async function processAttentionDataExport(
  db: PrismaClient,
  storage: ExportStorage,
  target: { organizationId: string; exportId: string },
  options: ProcessAttentionOptions = {},
): Promise<"noop" | "partial" | "expired"> {
  const inspection = await withOrganization(db, target.organizationId, async (tx) => {
    const now = options.now ?? (await readDbNow(tx));
    const exportRow = await tx.dataExport.findUnique({
      where: { id: target.exportId },
      select: {
        id: true,
        status: true,
        createdAt: true,
        expiresAt: true,
        parts: {
          select: {
            files: { select: { storageKey: true } },
          },
        },
      },
    });
    if (!exportRow || exportRow.status === "EXPIRED") {
      return { action: "noop" as const, storageKeys: [] as string[] };
    }
    if (
      (exportRow.status === "PARTIAL" || exportRow.status === "READY") &&
      exportRow.expiresAt !== null &&
      exportRow.expiresAt.getTime() <= now.getTime()
    ) {
      const storageKeys = exportRow.parts.flatMap((part) => part.files.map((file) => file.storageKey));
      return { action: "expire" as const, storageKeys };
    }
    if (exportRow.status === "PREPARING" && now.getTime() - exportRow.createdAt.getTime() >= EXPORT_DEADLINE_MS) {
      return { action: "partial" as const, storageKeys: [] as string[] };
    }
    return { action: "noop" as const, storageKeys: [] as string[] };
  });

  if (inspection.action === "noop") return "noop";

  if (inspection.action === "expire") {
    // Najpierw usuwamy obiekty ze wszystkich prób poza transakcją; błąd magazynu zostawia eksport na następny przebieg.
    for (const key of inspection.storageKeys) {
      await storage.delete(key);
    }
    const deletedKeys = new Set(inspection.storageKeys);
    return withOrganization(db, target.organizationId, async (tx) => {
      await lockExport(tx, target.exportId);
      const now = options.now ?? (await readDbNow(tx));
      const exportRow = await tx.dataExport.findUnique({
        where: { id: target.exportId },
        select: { status: true, expiresAt: true },
      });
      if (
        !exportRow ||
        (exportRow.status !== "PARTIAL" && exportRow.status !== "READY") ||
        exportRow.expiresAt === null ||
        exportRow.expiresAt.getTime() > now.getTime()
      ) {
        return "noop" as const;
      }
      const remainingFiles = await tx.dataExportFile.findMany({
        where: { part: { exportId: target.exportId } },
        select: { storageKey: true },
      });
      if (remainingFiles.some((file) => !deletedKeys.has(file.storageKey))) {
        throw new Error("W trakcie wygasania pojawiły się nowe pliki eksportu; ponowię usuwanie");
      }
      await tx.dataExportFile.deleteMany({ where: { part: { exportId: target.exportId } } });
      await tx.dataExport.update({
        where: { id: target.exportId },
        data: { status: "EXPIRED" },
      });
      return "expired" as const;
    });
  }

  const outcome = await withOrganization(db, target.organizationId, async (tx) => {
    await lockExport(tx, target.exportId);
    const now = options.now ?? (await readDbNow(tx));
    const exportRow = await tx.dataExport.findUnique({
      where: { id: target.exportId },
      select: {
        status: true,
        createdAt: true,
        organization: { select: { name: true } },
        parts: {
          select: { completedAt: true, product: { select: { key: true, name: true } } },
        },
      },
    });
    if (
      !exportRow ||
      exportRow.status !== "PREPARING" ||
      now.getTime() - exportRow.createdAt.getTime() < EXPORT_DEADLINE_MS
    ) {
      return null;
    }

    const sortedParts = [...exportRow.parts].sort((a, b) => {
      if (a.product === null && b.product === null) return 0;
      if (a.product === null) return -1;
      if (b.product === null) return 1;
      return a.product.key.localeCompare(b.product.key);
    });
    const readyParts = sortedParts.filter((part) => part.completedAt !== null);
    const missingParts = sortedParts.filter((part) => part.completedAt === null);
    const expiresAt = new Date(now.getTime() + EXPORT_TTL_MS);

    await tx.dataExport.update({
      where: { id: target.exportId },
      data: { status: "PARTIAL", expiresAt },
    });

    const { title, body } = partialExportMail({
      organizationName: exportRow.organization.name,
      readyNames: readyParts.map((part) => partDisplayName(part)),
      missingNames: missingParts.map((part) => partDisplayName(part)),
      expiresAt,
    });
    const mailQueued = await queueExportOwnerNotification(tx, {
      organizationId: target.organizationId,
      title,
      body,
      now,
    });

    return {
      mailQueued,
      missingProducts: missingParts.map((part) => part.product?.key ?? "core"),
    };
  });

  if (!outcome) return "noop";
  options.onPartialAlert?.({
    exportId: target.exportId,
    organizationId: target.organizationId,
    missingProducts: outcome.missingProducts,
  });
  if (outcome.mailQueued) options.wakeMailWorker?.();
  return "partial";
}

export interface ProcessAttentionSummary {
  checked: number;
  partial: number;
  expired: number;
  failed: number;
}

/** Jednorazowy przebieg workera eksportów: błąd jednego eksportu nie zatrzymuje obsługi pozostałych. */
export async function processAttentionDataExports(
  db: PrismaClient,
  storage: ExportStorage,
  options: ProcessAttentionOptions & {
    limit?: number | undefined;
    onError?: ((error: unknown, target: { organizationId: string; exportId: string }) => void) | undefined;
  } = {},
): Promise<ProcessAttentionSummary> {
  const targets = await listAttentionDataExports(db, options.limit ?? DATA_EXPORTS_ATTENTION_BATCH_SIZE);
  const summary: ProcessAttentionSummary = { checked: targets.length, partial: 0, expired: 0, failed: 0 };

  for (const target of targets) {
    try {
      const result = await processAttentionDataExport(db, storage, target, options);
      if (result === "partial") summary.partial += 1;
      if (result === "expired") summary.expired += 1;
    } catch (error) {
      summary.failed += 1;
      options.onError?.(error, target);
    }
  }
  return summary;
}

export interface DataExportsWorkerOptions extends ProcessAttentionOptions {
  db: PrismaClient;
  storage: ExportStorage;
  intervalMs: number;
  onError?: ((error: unknown, target?: { organizationId: string; exportId: string }) => void) | undefined;
}

/**
 * Proces w tle obsługujący terminy eksportów (24 h -> `PARTIAL`, po `expiresAt` -> usuwanie plików i `EXPIRED`).
 * Przebiegi nie nakładają się, a zwracana funkcja zatrzymuje pętlę i czeka na bieżący przebieg.
 */
export function startDataExportsWorker(options: DataExportsWorkerOptions): () => Promise<void> {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      inFlight = tick().finally(() => {
        inFlight = null;
      });
    }, delayMs);
    timer.unref?.();
  };

  const tick = async () => {
    try {
      await processAttentionDataExports(options.db, options.storage, {
        now: options.now,
        onPartialAlert: options.onPartialAlert,
        wakeMailWorker: options.wakeMailWorker,
        onError: (error, target) => options.onError?.(error, target),
      });
    } catch (error) {
      options.onError?.(error);
    }
    schedule(options.intervalMs);
  };

  schedule(0);

  return async () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (inFlight) {
      await inFlight;
    }
  };
}
