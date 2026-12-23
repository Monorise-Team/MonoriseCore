-- Kanał push i kolejka powiadomień na telefon (ADR-0124, MonoriseCore#246):
-- 1. products."phoneClientId": aplikacja na telefon produktu, tak jak "registrationClientId" to jego serwer.
-- 2. notifications."pushBody" i "pushPath": krótka treść i ścieżka w aplikacji, tylko gdy powiadomienie idzie na telefon.
-- 3. public.push_outbox: jeden wiersz na powiadomienie i telefon, z RLS (ENABLE + FORCE). Klucze złożone pilnują
--    granicy firmy, a usunięcie telefonu usuwa jego wiersze, więc push nie trafi do osoby, która przejęła telefon.

-- AlterTable
ALTER TABLE "public"."products" ADD COLUMN "phoneClientId" TEXT;
CREATE UNIQUE INDEX "products_phoneClientId_key" ON "public"."products"("phoneClientId");

-- AlterTable
ALTER TABLE "public"."notifications"
  ADD COLUMN "pushBody" TEXT,
  ADD COLUMN "pushPath" TEXT,
  ADD CONSTRAINT "notifications_push_consistency" CHECK (("pushBody" IS NULL) = ("pushPath" IS NULL)),
  ADD CONSTRAINT "notifications_push_length"
    CHECK (char_length("pushBody") BETWEEN 1 AND 200 AND char_length("pushPath") BETWEEN 1 AND 512);

-- CreateEnum
CREATE TYPE "public"."PushStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'CANCELLED');

-- CreateIndex (wymagany przez złożony klucz obcy z push_outbox do push_devices)
CREATE UNIQUE INDEX "push_devices_organizationId_id_key" ON "public"."push_devices"("organizationId", "id");

-- CreateTable
CREATE TABLE "public"."push_outbox" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "notificationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "status" "public"."PushStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMPTZ(3),
    "lastAttemptAt" TIMESTAMPTZ(3),
    "sentAt" TIMESTAMPTZ(3),
    "failedAt" TIMESTAMPTZ(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "push_outbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_outbox_attempts_nonnegative" CHECK ("attempts" >= 0),
    CONSTRAINT "push_outbox_status_sent_consistency" CHECK (("status" = 'SENT') = ("sentAt" IS NOT NULL)),
    CONSTRAINT "push_outbox_status_failed_consistency" CHECK (("status" = 'FAILED') = ("failedAt" IS NOT NULL)),
    CONSTRAINT "push_outbox_last_error_length" CHECK (char_length("lastError") <= 500)
);

-- CreateIndex
CREATE UNIQUE INDEX "push_outbox_organizationId_notificationId_deviceId_key"
  ON "public"."push_outbox"("organizationId", "notificationId", "deviceId");
CREATE INDEX "push_outbox_organizationId_deviceId_idx" ON "public"."push_outbox"("organizationId", "deviceId");

-- AddForeignKey
ALTER TABLE "public"."push_outbox"
  ADD CONSTRAINT "push_outbox_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "push_outbox_organizationId_notificationId_fkey"
  FOREIGN KEY ("organizationId", "notificationId") REFERENCES "public"."notifications"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "push_outbox_organizationId_deviceId_fkey"
  FOREIGN KEY ("organizationId", "deviceId") REFERENCES "public"."push_devices"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Uprawnienia roli aplikacji: bez DELETE, a po zapisie nie da się zmienić telefonu ani powiadomienia
REVOKE ALL ON "public"."push_outbox" FROM core_app;
GRANT SELECT, INSERT ON "public"."push_outbox" TO core_app;
GRANT UPDATE ("status", "attempts", "nextAttemptAt", "lockedUntil", "lastAttemptAt", "sentAt", "failedAt",
  "lastError", "updatedAt") ON "public"."push_outbox" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."push_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."push_outbox" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."push_outbox"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());
