#!/usr/bin/env node
/**
 * Czeka na gotowość lokalnego magazynu plików MinIO (`/minio/health/ready`, maks. 30 s)
 * i tworzy brakujący zasobnik (bucket) dla archiwów eksportu firmy.
 * Odczytuje ustawienia ze zmiennych środowiskowych albo `apps/api/.env.local` z lokalnymi wartościami domyślnymi.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const requireFromApi = createRequire(join(root, "apps/api/package.json"));
const { CreateBucketCommand, S3Client } = requireFromApi("@aws-sdk/client-s3");

function readEnvFile(path) {
  const values = {};
  if (!existsSync(path)) return values;
  const content = readFileSync(path, "utf8");
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

const fileEnv = readEnvFile(join(root, "apps/api/.env.local"));
const env = (key, fallback) => {
  const value = process.env[key]?.trim() || fileEnv[key]?.trim();
  return value || fallback;
};

const endpoint = env("CORE_S3_ENDPOINT", "http://127.0.0.1:9042").replace(/\/+$/, "");
const region = env("CORE_S3_REGION", "eu-central-1");
const bucket = env("CORE_S3_BUCKET", "monorise-core-exports");
const accessKeyId = env("CORE_S3_ACCESS_KEY_ID", "monorise_core_storage");
const secretAccessKey = env("CORE_S3_SECRET_ACCESS_KEY", "monorise_core_storage_local");
const forcePathStyle = env("CORE_S3_FORCE_PATH_STYLE", "true").toLowerCase() !== "false";

async function waitForReady(healthUrl, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // MinIO wciąż się uruchamia
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`MinIO nie odpowiedział na ${healthUrl} w ciągu ${Math.round(timeoutMs / 1000)} s.`);
}

async function ensureBucket(client, name) {
  try {
    await client.send(new CreateBucketCommand({ Bucket: name }));
    console.log(`Utworzono zasobnik: ${name}`);
  } catch (error) {
    const code = error?.name ?? error?.Code ?? "";
    if (code === "BucketAlreadyOwnedByYou" || code === "BucketAlreadyExists") {
      console.log(`Zasobnik już istnieje: ${name}`);
      return;
    }
    throw error;
  }
}

await waitForReady(`${endpoint}/minio/health/ready`);

const client = new S3Client({
  endpoint,
  region,
  forcePathStyle,
  credentials: { accessKeyId, secretAccessKey },
});

try {
  await ensureBucket(client, bucket);
} finally {
  client.destroy();
}
