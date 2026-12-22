-- Wspólny limit miejsca na pliki firmy (ADR-0058, ADR-0121, MonoriseCore#204, ADR-0037):
-- 1. public.usage_records: ostatni raport produktu o zużyciu zasobu (jeden wiersz na firmę, produkt i limitKey).
-- 2. public.organization_limits: limit ustawiony jednej firmie poleceniem (brak wiersza = limit domyślny z konfiguracji).
-- 3. public.limit_alerts: kiedy wysłano ostrzeżenie o progu 80% i 100%.
-- 4. Uprawnienia roli core_app oraz RLS (ENABLE + FORCE, izolacja po current_organization_id()).

-- CreateTable
CREATE TABLE "public"."usage_records" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "limitKey" TEXT NOT NULL,
    "used" BIGINT NOT NULL,
    "measuredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."organization_limits" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "limitKey" TEXT NOT NULL,
    "value" BIGINT NOT NULL,
    "sourceType" "public"."EntitlementSourceType" NOT NULL DEFAULT 'MANUAL',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "organization_limits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."limit_alerts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "limitKey" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL,
    "sentAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "limit_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "usage_records_organizationId_productId_limitKey_key"
  ON "public"."usage_records"("organizationId", "productId", "limitKey");

-- CreateIndex
CREATE INDEX "usage_records_productId_idx" ON "public"."usage_records"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "organization_limits_organizationId_limitKey_key"
  ON "public"."organization_limits"("organizationId", "limitKey");

-- CreateIndex
CREATE UNIQUE INDEX "limit_alerts_organizationId_limitKey_threshold_key"
  ON "public"."limit_alerts"("organizationId", "limitKey", "threshold");

-- AddForeignKey
ALTER TABLE "public"."usage_records"
  ADD CONSTRAINT "usage_records_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."usage_records"
  ADD CONSTRAINT "usage_records_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."organization_limits"
  ADD CONSTRAINT "organization_limits_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."limit_alerts"
  ADD CONSTRAINT "limit_alerts_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia spójności
ALTER TABLE "public"."usage_records"
  ADD CONSTRAINT "usage_records_used_not_negative" CHECK ("used" >= 0);

ALTER TABLE "public"."organization_limits"
  ADD CONSTRAINT "organization_limits_value_positive" CHECK ("value" > 0);

ALTER TABLE "public"."limit_alerts"
  ADD CONSTRAINT "limit_alerts_threshold_known" CHECK ("threshold" IN (80, 100));

-- Uprawnienia roli aplikacji (zużycia nie usuwamy: produkt zgłasza nową sumę, także zero)
REVOKE ALL ON "public"."usage_records", "public"."organization_limits", "public"."limit_alerts" FROM core_app;
GRANT SELECT, INSERT, UPDATE ON "public"."usage_records" TO core_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."organization_limits", "public"."limit_alerts" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."usage_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."usage_records" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_limits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_limits" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."limit_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."limit_alerts" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."usage_records"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."organization_limits"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."limit_alerts"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());
