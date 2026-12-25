import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchBucket,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Limit czasu jednorazowego adresu wysyłki archiwum (1 godzina). */
export const EXPORT_UPLOAD_URL_TTL_SECONDS = 3600;

/** Limit czasu krótkotrwałego adresu pobrania archiwum (5 minut). */
export const EXPORT_DOWNLOAD_URL_TTL_SECONDS = 300;

/** Limit nawiązania połączenia z magazynem S3/MinIO w ms. */
export const S3_CONNECTION_TIMEOUT_MS = 3_000;

/** Limit czasu pojedynczego żądania S3/MinIO w ms. */
export const S3_REQUEST_TIMEOUT_MS = 60_000;

/** Maksymalna liczba prób SDK przy operacjach S3/MinIO. */
export const S3_MAX_ATTEMPTS = 2;

/** Limit czasu usuwania obiektu S3/MinIO w ms. */
export const S3_DELETE_TIMEOUT_MS = 5_000;

/** Limit czasu zapisu i odczytu pliku faktury (najwyżej 5 MB) w ms. */
const S3_FILE_TIMEOUT_MS = 30_000;

const EXPORT_CONTENT_TYPE = "application/zip";

export const LOCAL_MINIO_ENDPOINT = "http://127.0.0.1:9042";
export const LOCAL_MINIO_REGION = "eu-central-1";
export const LOCAL_MINIO_BUCKET = "monorise-core-exports";
export const LOCAL_MINIO_ACCESS_KEY_ID = "monorise_core_storage";
export const LOCAL_MINIO_SECRET_ACCESS_KEY = "monorise_core_storage_local";

export interface ExportStorage {
  createUploadUrl(input: { key: string; sizeBytes: number }): Promise<{ url: string; expiresAt: Date }>;
  /** Bez `contentType` plik jest archiwum ZIP eksportu. */
  createDownloadUrl(input: {
    key: string;
    fileName: string;
    contentType?: string;
  }): Promise<{ url: string; expiresAt: Date }>;
  /** Zapisuje plik, który Core ma w pamięci (faktury z ADR-0127). */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Zawartość pliku; błąd, gdy go nie ma. */
  get(key: string): Promise<Uint8Array>;
  /** Rozmiar obiektu albo `null`, gdy go nie ma. */
  size(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
  close?: () => void;
}

export interface ExportS3Config {
  readonly bucket: string;
  readonly clientConfig: S3ClientConfig;
}

export interface ExportS3Env {
  NODE_ENV?: string | undefined;
  CORE_S3_ENDPOINT?: string | undefined;
  CORE_S3_REGION?: string | undefined;
  CORE_S3_BUCKET?: string | undefined;
  CORE_S3_FORCE_PATH_STYLE?: string | undefined;
  CORE_S3_ACCESS_KEY_ID?: string | undefined;
  CORE_S3_SECRET_ACCESS_KEY?: string | undefined;
}

/** Stały format klucza archiwum w magazynie S3. */
export function exportStorageKey(organizationId: string, exportId: string, fileId: string): string {
  return `exports/${organizationId}/${exportId}/${fileId}.zip`;
}

function parseOptionalBoolean(raw: string | undefined, fallback: boolean): boolean {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return fallback;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  throw new Error("CORE_S3_FORCE_PATH_STYLE musi mieć wartość true albo false");
}

/**
 * Waliduje konfigurację S3 dla eksportów firmy i buduje opcje `S3Client` (wzorzec jak w HiraHR):
 * - odrzuca częściowo ustawione klucze dostępu,
 * - na produkcji wymaga jawnego `CORE_S3_BUCKET` i wyłącznie HTTPS dla `CORE_S3_ENDPOINT`,
 * - poza produkcją domyślnie wskazuje lokalne MinIO z `pnpm storage:up`.
 */
export function resolveExportS3Config(env: ExportS3Env = process.env): ExportS3Config {
  const isProd = env.NODE_ENV === "production";
  const rawEndpoint = env.CORE_S3_ENDPOINT?.trim() ?? "";
  const rawRegion = env.CORE_S3_REGION?.trim() ?? "";
  const rawBucket = env.CORE_S3_BUCKET?.trim() ?? "";
  const rawAccessKeyId = env.CORE_S3_ACCESS_KEY_ID?.trim() ?? "";
  const rawSecretAccessKey = env.CORE_S3_SECRET_ACCESS_KEY?.trim() ?? "";

  const hasAccessKey = rawAccessKeyId.length > 0;
  const hasSecretKey = rawSecretAccessKey.length > 0;
  if (hasAccessKey !== hasSecretKey) {
    throw new Error(
      "Ustawiono tylko jedną ze zmiennych CORE_S3_ACCESS_KEY_ID / CORE_S3_SECRET_ACCESS_KEY; ustaw obie albo pozostaw obie puste.",
    );
  }

  if (isProd && rawBucket.length === 0) {
    throw new Error("W środowisku produkcyjnym zmienna CORE_S3_BUCKET musi być jawnie ustawiona.");
  }

  if (isProd && rawEndpoint.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(rawEndpoint);
    } catch {
      throw new Error("W środowisku produkcyjnym CORE_S3_ENDPOINT musi być poprawnym adresem https://.");
    }
    if (parsed.protocol !== "https:" || !parsed.hostname) {
      throw new Error("W środowisku produkcyjnym CORE_S3_ENDPOINT musi używać HTTPS.");
    }
  }

  const endpoint = rawEndpoint || (isProd ? "" : LOCAL_MINIO_ENDPOINT);
  const region = rawRegion || LOCAL_MINIO_REGION;
  const bucket = rawBucket || (isProd ? "" : LOCAL_MINIO_BUCKET);
  const forcePathStyle = parseOptionalBoolean(env.CORE_S3_FORCE_PATH_STYLE, !isProd);

  const useLocalDefaultCreds = !isProd && !hasAccessKey && endpoint === LOCAL_MINIO_ENDPOINT;
  const accessKeyId = useLocalDefaultCreds ? LOCAL_MINIO_ACCESS_KEY_ID : rawAccessKeyId;
  const secretAccessKey = useLocalDefaultCreds ? LOCAL_MINIO_SECRET_ACCESS_KEY : rawSecretAccessKey;

  const clientConfig: S3ClientConfig = {
    region,
    forcePathStyle,
    maxAttempts: S3_MAX_ATTEMPTS,
    // Bez wymuszonych nagłówków sum kontrolnych, żeby klient wysłał plik pod samym podpisem PUT.
    requestChecksumCalculation: "WHEN_REQUIRED",
    requestHandler: {
      connectionTimeout: S3_CONNECTION_TIMEOUT_MS,
      requestTimeout: S3_REQUEST_TIMEOUT_MS,
    },
    ...(endpoint ? { endpoint } : {}),
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
  };

  return { bucket, clientConfig };
}

/** Buduje nagłówek `Content-Disposition: attachment` bezpieczny dla znaków ASCII i polskich. */
export function buildAttachmentContentDisposition(fileName: string): string {
  const cleaned = fileName.replace(/[\r\n\0/\\]+/g, "_").trim() || "export.zip";
  const asciiFallback =
    cleaned
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7e]|["]/g, "_")
      .trim() || "export.zip";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function isMissingObjectError(error: unknown): boolean {
  if (error instanceof NoSuchBucket) return false;
  if (error instanceof NoSuchKey) return true;
  if (!error || typeof error !== "object") return false;
  const record = error as {
    name?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  if (record.name === "NoSuchBucket" || record.Code === "NoSuchBucket") return false;
  if (record.name === "NoSuchKey" || record.name === "NotFound") return true;
  if (record.Code === "NoSuchKey" || record.Code === "NotFound") return true;
  return record.$metadata?.httpStatusCode === 404;
}

/** Adapter magazynu plików eksportu oparty na S3 (albo lokalnym MinIO). Nigdy nie loguje adresów ani kluczy. */
export function createS3ExportStorage(
  config: ExportS3Config,
  options: { now?: (() => Date) | undefined } = {},
): ExportStorage {
  const client = new S3Client(config.clientConfig);
  const now = options.now ?? (() => new Date());

  return {
    async createUploadUrl({ key, sizeBytes }) {
      const expiresIn = EXPORT_UPLOAD_URL_TTL_SECONDS;
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ContentType: EXPORT_CONTENT_TYPE,
        ContentLength: sizeBytes,
      });
      const url = await getSignedUrl(client, command, {
        expiresIn,
        signableHeaders: new Set(["content-length", "content-type"]),
      });
      return { url, expiresAt: new Date(now().getTime() + expiresIn * 1000) };
    },

    async createDownloadUrl({ key, fileName, contentType = EXPORT_CONTENT_TYPE }) {
      const expiresIn = EXPORT_DOWNLOAD_URL_TTL_SECONDS;
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ResponseContentDisposition: buildAttachmentContentDisposition(fileName),
        ResponseContentType: contentType,
      });
      const url = await getSignedUrl(client, command, { expiresIn });
      return { url, expiresAt: new Date(now().getTime() + expiresIn * 1000) };
    },

    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: body, ContentType: contentType }),
        { abortSignal: AbortSignal.timeout(S3_FILE_TIMEOUT_MS) },
      );
    },

    async get(key) {
      const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(S3_FILE_TIMEOUT_MS),
      });
      if (!response.Body) throw new Error("Pusta odpowiedź magazynu plików");
      return response.Body.transformToByteArray();
    },

    async size(key) {
      try {
        const response = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        if (typeof response.ContentLength !== "number") {
          throw new Error("Brak rozmiaru obiektu w odpowiedzi magazynu plików");
        }
        return response.ContentLength;
      } catch (error) {
        if (isMissingObjectError(error)) return null;
        throw error;
      }
    },

    async delete(key) {
      // Nie tłumimy 404: dla DeleteObject w S3 brak obiektu to sukces, więc 404 oznacza brak zasobnika.
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(S3_DELETE_TIMEOUT_MS),
      });
    },

    close() {
      client.destroy();
    },
  };
}

export interface InMemoryExportStorage extends ExportStorage {
  readonly objects: Map<string, number>;
  readonly deletedKeys: string[];
  /** Zawartość plików zapisanych przez `put`. */
  readonly contents: Map<string, Uint8Array>;
  setObject(key: string, sizeBytes: number): void;
  setDeleteFailure(error: Error | null): void;
  setSizeFailure(error: Error | null): void;
}

/** Prosty magazyn eksportu w pamięci (do testów jednostkowych i integracyjnych bez MinIO). */
export function createInMemoryExportStorage(options: { now?: (() => Date) | undefined } = {}): InMemoryExportStorage {
  const objects = new Map<string, number>();
  const contents = new Map<string, Uint8Array>();
  const deletedKeys: string[] = [];
  let deleteFailure: Error | null = null;
  let sizeFailure: Error | null = null;
  const now = options.now ?? (() => new Date());

  return {
    objects,
    contents,
    deletedKeys,
    setObject(key, sizeBytes) {
      objects.set(key, sizeBytes);
    },
    setDeleteFailure(error) {
      deleteFailure = error;
    },
    setSizeFailure(error) {
      sizeFailure = error;
    },
    async createUploadUrl({ key, sizeBytes }) {
      const expiresAt = new Date(now().getTime() + EXPORT_UPLOAD_URL_TTL_SECONDS * 1000);
      return {
        url: `https://storage.test/upload/${encodeURIComponent(key)}?size=${sizeBytes}`,
        expiresAt,
      };
    },
    async createDownloadUrl({ key, fileName }) {
      const expiresAt = new Date(now().getTime() + EXPORT_DOWNLOAD_URL_TTL_SECONDS * 1000);
      return {
        url: `https://storage.test/download/${encodeURIComponent(key)}?name=${encodeURIComponent(fileName)}`,
        expiresAt,
      };
    },
    async put(key, body) {
      objects.set(key, body.byteLength);
      contents.set(key, body);
    },
    async get(key) {
      const body = contents.get(key);
      if (!body) throw new Error(`Brak pliku ${key}`);
      return body;
    },
    async size(key) {
      if (sizeFailure) throw sizeFailure;
      return objects.get(key) ?? null;
    },
    async delete(key) {
      if (deleteFailure) throw deleteFailure;
      deletedKeys.push(key);
      objects.delete(key);
      contents.delete(key);
    },
  };
}
