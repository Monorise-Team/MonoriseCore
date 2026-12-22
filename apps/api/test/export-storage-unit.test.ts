import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS } from "../src/audit.js";
import { DEFAULT_DATA_EXPORTS_INTERVAL_MS, parseDataExportsIntervalMs } from "../src/data-exports.js";
import {
  buildAttachmentContentDisposition,
  createS3ExportStorage,
  EXPORT_DOWNLOAD_URL_TTL_SECONDS,
  EXPORT_UPLOAD_URL_TTL_SECONDS,
  exportStorageKey,
  LOCAL_MINIO_BUCKET,
  LOCAL_MINIO_ENDPOINT,
  resolveExportS3Config,
} from "../src/export-storage.js";

describe("magazyn eksportu danych firmy (testy jednostkowe)", () => {
  it("podpisuje nagłówek content-length i content-type w adresie wysyłki bez wymuszonej sumy kontrolnej", async () => {
    const fixedNow = new Date("2026-12-23T10:00:00.000Z");
    const storage = createS3ExportStorage(
      resolveExportS3Config({
        NODE_ENV: "test",
        CORE_S3_ENDPOINT: "https://s3.eu-central-1.amazonaws.com",
        CORE_S3_REGION: "eu-central-1",
        CORE_S3_BUCKET: "monorise-test-exports",
        CORE_S3_FORCE_PATH_STYLE: "false",
        CORE_S3_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
        CORE_S3_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      }),
      { now: () => fixedNow },
    );
    try {
      const key = exportStorageKey("org-1", "exp-1", "file-1");
      expect(key).toBe("exports/org-1/exp-1/file-1.zip");

      const upload = await storage.createUploadUrl({ key, sizeBytes: 4096 });
      const uploadUrl = new URL(upload.url);
      const signedHeaders = (uploadUrl.searchParams.get("X-Amz-SignedHeaders") ?? "").split(";");
      expect(signedHeaders).toContain("content-length");
      expect(signedHeaders).toContain("content-type");
      expect(uploadUrl.searchParams.get("X-Amz-Expires")).toBe(String(EXPORT_UPLOAD_URL_TTL_SECONDS));
      expect(uploadUrl.searchParams.has("x-amz-checksum-crc32")).toBe(false);
      expect(upload.expiresAt.getTime()).toBe(fixedNow.getTime() + EXPORT_UPLOAD_URL_TTL_SECONDS * 1000);

      const download = await storage.createDownloadUrl({ key, fileName: "Firma i pracownicy-1.zip" });
      const downloadUrl = new URL(download.url);
      expect(downloadUrl.searchParams.get("X-Amz-Expires")).toBe(String(EXPORT_DOWNLOAD_URL_TTL_SECONDS));
      const disposition = downloadUrl.searchParams.get("response-content-disposition") ?? "";
      expect(disposition).toContain("attachment;");
      expect(disposition).toContain("Firma%20i%20pracownicy-1.zip");
      expect(download.expiresAt.getTime()).toBe(fixedNow.getTime() + EXPORT_DOWNLOAD_URL_TTL_SECONDS * 1000);
    } finally {
      storage.close?.();
    }
  });

  it("buduje bezpieczny nagłówek Content-Disposition także dla polskich znaków", () => {
    const disposition = buildAttachmentContentDisposition('Zażółć gęślą-"jaźń"/1.zip');
    expect(disposition.startsWith('attachment; filename="')).toBe(true);
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).not.toMatch(/[\r\n\0]/);
  });

  it("pilnuje reguł konfiguracji S3 na produkcji i domyślnych wartości MinIO poza produkcją", () => {
    const dev = resolveExportS3Config({ NODE_ENV: "development" });
    expect(dev.bucket).toBe(LOCAL_MINIO_BUCKET);
    expect(dev.clientConfig.endpoint).toBe(LOCAL_MINIO_ENDPOINT);
    expect(dev.clientConfig.forcePathStyle).toBe(true);
    expect(dev.clientConfig.requestChecksumCalculation).toBe("WHEN_REQUIRED");

    expect(() =>
      resolveExportS3Config({
        NODE_ENV: "development",
        CORE_S3_ACCESS_KEY_ID: "only-key",
      }),
    ).toThrow(/CORE_S3_ACCESS_KEY_ID/);

    expect(() =>
      resolveExportS3Config({
        NODE_ENV: "production",
      }),
    ).toThrow(/CORE_S3_BUCKET/);

    expect(() =>
      resolveExportS3Config({
        NODE_ENV: "production",
        CORE_S3_BUCKET: "prod-exports",
        CORE_S3_ENDPOINT: "http://insecure.example.com",
      }),
    ).toThrow(/HTTPS/);

    const prod = resolveExportS3Config({
      NODE_ENV: "production",
      CORE_S3_BUCKET: "prod-exports",
      CORE_S3_ENDPOINT: "https://s3.eu-central-1.amazonaws.com",
    });
    expect(prod.bucket).toBe("prod-exports");
    expect(prod.clientConfig.forcePathStyle).toBe(false);
    expect(prod.clientConfig.credentials).toBeUndefined();
    expect(prod.clientConfig.requestChecksumCalculation).toBe("WHEN_REQUIRED");
  });

  it("zwraca null dla brakującego obiektu w size() i rzuca błąd dla 404 w delete() oraz NoSuchBucket", async () => {
    const baseConfig = resolveExportS3Config({
      NODE_ENV: "test",
      CORE_S3_ENDPOINT: "http://127.0.0.1:9",
      CORE_S3_BUCKET: "missing-bucket",
      CORE_S3_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      CORE_S3_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    });
    const storage = createS3ExportStorage({
      bucket: baseConfig.bucket,
      clientConfig: {
        ...baseConfig.clientConfig,
        requestHandler: {
          handle: async (request: { path?: string }) => {
            const path = request.path ?? "";
            const isMissingObject = path.includes("missing-object.zip");
            const body = isMissingObject
              ? ""
              : "<Error><Code>NoSuchBucket</Code><Message>No such bucket</Message></Error>";
            return {
              response: {
                statusCode: 404,
                headers: isMissingObject ? { "x-amz-request-id": "req-1" } : { "content-type": "application/xml" },
                body: new ReadableStream({
                  start(controller) {
                    if (body) controller.enqueue(Buffer.from(body, "utf8"));
                    controller.close();
                  },
                }),
              },
            };
          },
          destroy: () => {},
          updateHttpClientConfig: () => {},
          httpHandlerConfigs: () => ({}),
        } as never,
      },
    });
    try {
      await expect(storage.size("exports/a/b/missing-object.zip")).resolves.toBeNull();
      await expect(storage.size("exports/a/b/no-bucket.zip")).rejects.toThrow();
      await expect(storage.delete("exports/a/b/missing-object.zip")).rejects.toThrow();
    } finally {
      storage.close?.();
    }
  });

  it("waliduje interwał workera eksportów i udostępnia polskie etykiety audytu", () => {
    expect(parseDataExportsIntervalMs(undefined)).toBe(DEFAULT_DATA_EXPORTS_INTERVAL_MS);
    expect(parseDataExportsIntervalMs("0")).toBe(0);
    expect(parseDataExportsIntervalMs("5000")).toBe(5000);
    expect(() => parseDataExportsIntervalMs("-1")).toThrow(/CORE_DATA_EXPORTS_INTERVAL_MS/);
    expect(() => parseDataExportsIntervalMs("abc")).toThrow(/CORE_DATA_EXPORTS_INTERVAL_MS/);

    expect(AUDIT_ACTION_LABELS["organization.data_export.requested"]).toBe("Zlecono eksport danych firmy");
    expect(AUDIT_ACTION_LABELS["organization.data_export.downloaded"]).toBe("Pobrano plik eksportu danych firmy");
    expect(AUDIT_ACTION_LABELS["organization.data_export.product_completed"]).toBe(
      "Aplikacja przygotowała część eksportu danych firmy",
    );
  });
});
