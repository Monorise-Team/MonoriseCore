-- Zlecenia danych: usunięcie danych osoby (ADR-0041, ADR-0120, MonoriseCore#208, ADR-0037):
-- 1. public.employees."anonymizedNumber": numer z nazwy „Usunięta osoba #1”, rosnący w obrębie firmy.
-- 2. public.data_requests: zlecenie firmy (dziś tylko usunięcie danych osoby).
-- 3. public.data_request_parts: część zlecenia jednego produktu i jego potwierdzenie.
-- 4. Uprawnienia roli core_app oraz RLS (ENABLE + FORCE, izolacja po current_organization_id()).

-- AlterTable
ALTER TABLE "public"."employees" ADD COLUMN "anonymizedNumber" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "employees_organizationId_anonymizedNumber_key"
  ON "public"."employees"("organizationId", "anonymizedNumber");

-- CreateEnum
CREATE TYPE "public"."DataRequestKind" AS ENUM ('PERSON_ANONYMIZATION');

-- CreateEnum
CREATE TYPE "public"."DataRequestStatus" AS ENUM ('PENDING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "public"."DataRetentionReason" AS ENUM ('EMPLOYEE_FILES', 'WORKING_TIME_RECORDS', 'ACCOUNTING_DOCUMENTS');

-- CreateTable
CREATE TABLE "public"."data_requests" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "kind" "public"."DataRequestKind" NOT NULL,
    "status" "public"."DataRequestStatus" NOT NULL DEFAULT 'PENDING',
    "employeeId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "data_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."data_request_parts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "status" "public"."DataRequestStatus" NOT NULL DEFAULT 'PENDING',
    "completedAt" TIMESTAMPTZ(3),
    "retentionReason" "public"."DataRetentionReason",
    "retainedUntil" DATE,

    CONSTRAINT "data_request_parts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_requests_organizationId_id_key" ON "public"."data_requests"("organizationId", "id");

-- CreateIndex
CREATE INDEX "data_requests_organizationId_employeeId_idx" ON "public"."data_requests"("organizationId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "data_request_parts_requestId_productId_key"
  ON "public"."data_request_parts"("requestId", "productId");

-- CreateIndex
CREATE INDEX "data_request_parts_organizationId_requestId_idx"
  ON "public"."data_request_parts"("organizationId", "requestId");

-- CreateIndex
CREATE INDEX "data_request_parts_productId_idx" ON "public"."data_request_parts"("productId");

-- AddForeignKey
ALTER TABLE "public"."data_requests"
  ADD CONSTRAINT "data_requests_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."data_requests"
  ADD CONSTRAINT "data_requests_organizationId_employeeId_fkey"
  FOREIGN KEY ("organizationId", "employeeId") REFERENCES "public"."employees"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."data_request_parts"
  ADD CONSTRAINT "data_request_parts_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."data_request_parts"
  ADD CONSTRAINT "data_request_parts_organizationId_requestId_fkey"
  FOREIGN KEY ("organizationId", "requestId") REFERENCES "public"."data_requests"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."data_request_parts"
  ADD CONSTRAINT "data_request_parts_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ograniczenia spójności
ALTER TABLE "public"."employees"
  ADD CONSTRAINT "employees_anonymized_number_positive" CHECK ("anonymizedNumber" > 0);

ALTER TABLE "public"."data_requests"
  ADD CONSTRAINT "data_requests_person_has_employee" CHECK ("kind" <> 'PERSON_ANONYMIZATION' OR "employeeId" IS NOT NULL),
  ADD CONSTRAINT "data_requests_completed_at" CHECK (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL));

ALTER TABLE "public"."data_request_parts"
  ADD CONSTRAINT "data_request_parts_completed_at" CHECK (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL)),
  ADD CONSTRAINT "data_request_parts_retention_pair" CHECK (("retentionReason" IS NULL) = ("retainedUntil" IS NULL)),
  ADD CONSTRAINT "data_request_parts_retention_completed" CHECK ("retentionReason" IS NULL OR "status" = 'COMPLETED');

-- Uprawnienia roli aplikacji (zleceń nie usuwamy: to dowód, że dane zniknęły)
REVOKE ALL ON "public"."data_requests", "public"."data_request_parts" FROM core_app;
GRANT SELECT, INSERT, UPDATE ON "public"."data_requests", "public"."data_request_parts" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."data_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_request_parts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_request_parts" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."data_requests"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."data_request_parts"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());
