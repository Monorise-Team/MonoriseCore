-- Wspólny kalendarz dni wolnych firmy w Core (ADR-0107, MonoriseCore#124, ADR-0037):
-- 1. Tabela public.organization_days_off: dni wolne wyznaczone przez firmę (unikalne (organizationId, date),
--    CHECK długości nazwy 1..120 znaków bez pustych spacji, kaskadowe usunięcie z firmą).
-- 2. Uprawnienia roli aplikacji core_app oraz RLS (ENABLE + FORCE, izolacja po current_organization_id()).

-- CreateTable
CREATE TABLE "public"."organization_days_off" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdByAccountId" UUID,

    CONSTRAINT "organization_days_off_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_days_off_organizationId_date_key"
  ON "public"."organization_days_off"("organizationId", "date");

-- CreateIndex
CREATE INDEX "organization_days_off_organizationId_idx"
  ON "public"."organization_days_off"("organizationId");

-- AddForeignKey
ALTER TABLE "public"."organization_days_off"
  ADD CONSTRAINT "organization_days_off_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia spójności
ALTER TABLE "public"."organization_days_off"
  ADD CONSTRAINT "organization_days_off_name_length"
  CHECK (btrim("name") <> '' AND char_length("name") BETWEEN 1 AND 120);

-- Uprawnienia roli aplikacji
REVOKE ALL ON "public"."organization_days_off" FROM core_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."organization_days_off" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."organization_days_off" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_days_off" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."organization_days_off"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());
