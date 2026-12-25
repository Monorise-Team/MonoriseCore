/**
 * Core przygotowuje własną część eksportu tą samą pętlą co produkty (ADR-0120, MonoriseCore#214),
 * tylko bez HTTP do samego siebie i bez tokenu maszynowego.
 */
import { DATA_EXPORT_CORE_PART_NAME } from "@core/contracts";
import { uuidv7, type PrismaClient } from "@core/db";
import { createDataExports, type DataExports, type DataExportsOptions } from "@monorise-team/sdk/exports";
import { collectCoreData } from "./core-data-export.js";
import { addDataExportPartFile, claimDataExport, completeDataExportPart } from "./data-exports.js";
import type { ExportStorage } from "./export-storage.js";

export interface CoreDataExportsOptions extends Pick<DataExportsOptions, "onError" | "intervalMs" | "fetch"> {
  db: PrismaClient;
  storage: ExportStorage;
  storageLimitBytes?: number;
  /** Budzi wysyłkę poczty, gdy część Core była ostatnia i e-mail do Ownera czeka w kolejce. */
  wakeMailWorker?: () => void;
}

export function createCoreDataExports(options: CoreDataExportsOptions): DataExports {
  const { db, storage, storageLimitBytes, wakeMailWorker, ...loop } = options;
  return createDataExports({
    ...loop,
    productKey: "core",
    title: DATA_EXPORT_CORE_PART_NAME,
    collect: (writer, job, signal) =>
      collectCoreData(db, writer, job, signal, {
        storage,
        ...(storageLimitBytes === undefined ? {} : { storageLimitBytes }),
      }),
    core: {
      claimProductDataExport: () => claimDataExport(db, null),
      createProductDataExportFile: ({ path, body }) =>
        addDataExportPartFile(db, storage, {
          organizationId: path.organizationId,
          exportId: path.exportId,
          productId: null,
          ...body,
        }),
      completeProductDataExport: async ({ path, body }) => {
        const { organizationId, exportId } = path;
        const completed = await completeDataExportPart(
          db,
          storage,
          { organizationId, exportId, productId: null, ...body },
          {
            audit: async (tx, { fileCount }) => {
              await tx.auditLog.create({
                data: {
                  id: uuidv7(),
                  organizationId,
                  actorType: "SYSTEM",
                  action: "organization.data_export.core_completed",
                  resourceType: "data_export",
                  resourceId: exportId,
                  metadata: { fileCount },
                },
              });
            },
          },
        );
        if (completed.mailQueued) wakeMailWorker?.();
        return { completedAt: completed.completedAt };
      },
    },
  });
}
