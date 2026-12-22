import { productNameSchema } from "@monorise-team/permissions";
import { z } from "zod";

/** Maksymalny rozmiar jednego pliku archiwum eksportu: 5 GiB. */
export const DATA_EXPORT_MAX_FILE_BYTES = 5 * 1024 * 1024 * 1024;

/** Maksymalna liczba plików w jednej próbie przygotowania części eksportu. */
export const DATA_EXPORT_MAX_FILES_PER_ATTEMPT = 200;

/** Nazwa części samego Core wyświetlana Ownerowi. */
export const DATA_EXPORT_CORE_PART_NAME = "Firma i pracownicy";

export const DATA_EXPORT_STATUSES = ["PREPARING", "PARTIAL", "READY", "EXPIRED"] as const;
export const DataExportStatus = z.enum(DATA_EXPORT_STATUSES);
export type DataExportStatus = z.infer<typeof DataExportStatus>;

export const DataExportFile = z.object({
  id: z.uuid(),
  name: z.string(),
  sizeBytes: z.number().int().positive(),
});
export type DataExportFile = z.infer<typeof DataExportFile>;

export const DataExportPart = z.object({
  product: productNameSchema.nullable(),
  name: z.string(),
  completedAt: z.iso.datetime().nullable(),
  files: z.array(DataExportFile),
});
export type DataExportPart = z.infer<typeof DataExportPart>;

export const DataExport = z.object({
  id: z.uuid(),
  status: DataExportStatus,
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  parts: z.array(DataExportPart),
});
export type DataExport = z.infer<typeof DataExport>;

export const DataExportDownload = z.object({
  url: z.url().meta({ format: "uri" }),
  expiresAt: z.iso.datetime(),
});
export type DataExportDownload = z.infer<typeof DataExportDownload>;

export const ClaimedDataExport = z.object({
  organizationId: z.uuid(),
  organizationName: z.string(),
  exportId: z.uuid(),
  attempt: z.number().int().positive(),
  leaseUntil: z.iso.datetime(),
});
export type ClaimedDataExport = z.infer<typeof ClaimedDataExport>;

export const ClaimDataExportResult = ClaimedDataExport.nullable();
export type ClaimDataExportResult = z.infer<typeof ClaimDataExportResult>;

export const CreateDataExportFile = z
  .object({
    attempt: z.number().int().positive(),
    sizeBytes: z.number().int().min(1).max(DATA_EXPORT_MAX_FILE_BYTES),
  })
  .strict();
export type CreateDataExportFile = z.infer<typeof CreateDataExportFile>;

export const DataExportFileUpload = z.object({
  id: z.uuid(),
  uploadUrl: z.url().meta({ format: "uri" }),
  uploadHeaders: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
});
export type DataExportFileUpload = z.infer<typeof DataExportFileUpload>;

export const CompleteDataExportPart = z
  .object({
    attempt: z.number().int().positive(),
  })
  .strict();
export type CompleteDataExportPart = z.infer<typeof CompleteDataExportPart>;

export const CompletedDataExportPart = z.object({
  completedAt: z.iso.datetime(),
});
export type CompletedDataExportPart = z.infer<typeof CompletedDataExportPart>;
