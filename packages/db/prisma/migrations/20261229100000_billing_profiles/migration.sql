-- Dane do faktury firmy (ADR-0127, ADR-0037, MonoriseCore#286): jeden wiersz na firmę, znika razem z nią.

-- CreateTable
CREATE TABLE "public"."billing_profiles" (
    "organizationId" UUID NOT NULL,
    "legalName" TEXT NOT NULL,
    "taxId" TEXT NOT NULL,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "postalCode" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "invoiceEmail" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "billing_profiles_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "public"."billing_profiles"
  ADD CONSTRAINT "billing_profiles_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia spójności: NIP bez separatorów albo numer VAT UE z prefiksem kraju, żeby porównanie z fakturą było proste
ALTER TABLE "public"."billing_profiles"
  ADD CONSTRAINT "billing_profiles_taxId_normalized" CHECK ("taxId" ~ '^([0-9]{10}|[A-Z]{2}[0-9A-Z+*]{2,12})$'),
  ADD CONSTRAINT "billing_profiles_countryCode_valid" CHECK ("countryCode" ~ '^[A-Z]{2}$');

-- Uprawnienia roli aplikacji (danych nie usuwamy osobno, znikają z firmą)
REVOKE ALL ON "public"."billing_profiles" FROM core_app;
GRANT SELECT, INSERT, UPDATE ON "public"."billing_profiles" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."billing_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."billing_profiles" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."billing_profiles"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());
