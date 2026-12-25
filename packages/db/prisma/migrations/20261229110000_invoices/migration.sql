-- Faktury za Monorise z numerem KSeF (ADR-0127, ADR-0037, MonoriseCore#287):
-- 1. public.invoices bez klucza do firmy: faktura jako dokument księgowy zostaje po usunięciu danych firmy (ADR-0120).
-- 2. Po dodaniu zmienia się tylko data wpłaty, a usunąć fakturę można dopiero, gdy firmy już nie ma i minął termin
--    przechowywania: 31 grudnia szóstego roku po roku wystawienia.
-- 3. Funkcje SECURITY DEFINER roli core_lookup: admin_retained_invoices i expired_invoices, tylko identyfikatory.

-- CreateEnum
CREATE TYPE "public"."InvoiceKind" AS ENUM ('INVOICE', 'CORRECTION');
CREATE TYPE "public"."KsefEnvironment" AS ENUM ('PRODUCTION', 'DEMO', 'TEST');

-- CreateTable
CREATE TABLE "public"."invoices" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "kind" "public"."InvoiceKind" NOT NULL,
    "number" TEXT NOT NULL,
    "ksefNumber" TEXT NOT NULL,
    "ksefEnvironment" "public"."KsefEnvironment" NOT NULL,
    "issueDate" DATE NOT NULL,
    "periodFrom" DATE,
    "periodTo" DATE,
    "dueDate" DATE,
    "currency" CHAR(3) NOT NULL,
    "netMinor" BIGINT NOT NULL,
    "vatMinor" BIGINT NOT NULL,
    "grossMinor" BIGINT NOT NULL,
    "vatLines" JSONB NOT NULL,
    "sellerName" TEXT NOT NULL,
    "sellerTaxId" TEXT NOT NULL,
    "buyerName" TEXT NOT NULL,
    "buyerTaxId" TEXT NOT NULL,
    "bankAccount" TEXT,
    "corrects" JSONB NOT NULL,
    "correctionReason" TEXT,
    "paidDate" DATE,
    "xmlSha256" TEXT NOT NULL,
    "createdByOperatorId" UUID NOT NULL,
    "createdByOperatorName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invoices_ksefNumber_format"
      CHECK ("ksefNumber" ~ '^[0-9]{10}-[0-9]{8}-[0-9A-F]{12}-[0-9A-F]{2}$' AND starts_with("ksefNumber", "sellerTaxId")),
    CONSTRAINT "invoices_xmlSha256_format" CHECK ("xmlSha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "invoices_period"
      CHECK (("periodFrom" IS NULL) = ("periodTo" IS NULL) AND ("periodFrom" IS NULL OR "periodFrom" <= "periodTo")),
    CONSTRAINT "invoices_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "invoices_amounts" CHECK ("grossMinor" = "netMinor" + "vatMinor"),
    -- Korekta wskazuje co najmniej jedną poprawianą fakturę, zwykła faktura żadnej
    CONSTRAINT "invoices_corrects"
      CHECK (jsonb_typeof("corrects") = 'array' AND ("kind" = 'CORRECTION') = (jsonb_array_length("corrects") > 0)),
    CONSTRAINT "invoices_vatLines" CHECK (jsonb_typeof("vatLines") = 'array'),
    -- Wpłatę ma tylko faktura, za którą jest co płacić
    CONSTRAINT "invoices_paidDate" CHECK ("paidDate" IS NULL OR "grossMinor" > 0),
    CONSTRAINT "invoices_operator_name" CHECK (char_length("createdByOperatorName") BETWEEN 1 AND 120)
);

-- CreateIndex
CREATE UNIQUE INDEX "invoices_ksefNumber_key" ON "public"."invoices"("ksefNumber");
CREATE INDEX "invoices_organizationId_id_idx" ON "public"."invoices"("organizationId", "id");

-- Uprawnienia roli aplikacji: zmienić można tylko datę wpłaty
REVOKE ALL ON "public"."invoices" FROM core_app;
GRANT SELECT, INSERT, DELETE ON "public"."invoices" TO core_app;
GRANT UPDATE ("paidDate") ON "public"."invoices" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."invoices" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."invoices"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Przechowywanie ────────────────────────────────────────────────────────────────────────────────
-- Faktura z 2026 r. jest potrzebna do 31.12.2032, więc usunąć ją można od 1.01.2033 według polskiego czasu
CREATE FUNCTION "public"."invoice_retention_ended"(p_issue_date date)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  AS $$
    SELECT date_part('year', p_issue_date) + 6 < date_part('year', now() AT TIME ZONE 'Europe/Warsaw');
  $$;

CREATE FUNCTION "public"."invoices_delete_after_retention"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    -- Wiersz faktury widać tylko w kontekście jej firmy, więc i sama firma jest tu widoczna, jeśli jeszcze istnieje
    IF NOT "public"."invoice_retention_ended"(OLD."issueDate")
      OR EXISTS (SELECT 1 FROM "public"."organizations" o WHERE o."id" = OLD."organizationId") THEN
      RAISE EXCEPTION 'Faktury nie można usunąć przed końcem terminu przechowywania';
    END IF;
    RETURN OLD;
  END;
  $$;

CREATE TRIGGER invoices_delete_after_retention
  BEFORE DELETE ON "public"."invoices"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."invoices_delete_after_retention"();

-- ── Wyszukiwanie ponad granicą firm ───────────────────────────────────────────────────────────────
-- Faktury firm, których danych już nie ma, od najnowszych: widzi je tylko zespół Monorise
CREATE FUNCTION "public"."admin_retained_invoices"(p_after uuid, p_limit integer)
  RETURNS TABLE (
    "organizationId" uuid,
    "id" uuid
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 201 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..201';
    END IF;

    RETURN QUERY
    SELECT i."organizationId", i."id"
    FROM "public"."invoices" i
    WHERE (p_after IS NULL OR i."id" < p_after)
      AND NOT EXISTS (SELECT 1 FROM "public"."organizations" o WHERE o."id" = i."organizationId")
    ORDER BY i."id" DESC
    LIMIT p_limit;
  END;
  $$;

-- Te z nich, których termin przechowywania minął: Core usuwa je razem z plikami
CREATE FUNCTION "public"."expired_invoices"(p_after uuid, p_limit integer)
  RETURNS TABLE (
    "organizationId" uuid,
    "id" uuid
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 201 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..201';
    END IF;

    RETURN QUERY
    SELECT i."organizationId", i."id"
    FROM "public"."invoices" i
    WHERE (p_after IS NULL OR i."id" > p_after)
      AND "public"."invoice_retention_ended"(i."issueDate")
      AND NOT EXISTS (SELECT 1 FROM "public"."organizations" o WHERE o."id" = i."organizationId")
    ORDER BY i."id"
    LIMIT p_limit;
  END;
  $$;

GRANT SELECT ("id", "organizationId", "issueDate") ON "public"."invoices" TO core_lookup;
CREATE POLICY "core_lookup_access" ON "public"."invoices" TO core_lookup USING (current_user = 'core_lookup');

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."admin_retained_invoices"(uuid, integer) OWNER TO core_lookup;
ALTER FUNCTION "public"."expired_invoices"(uuid, integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."admin_retained_invoices"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."expired_invoices"(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."admin_retained_invoices"(uuid, integer) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."expired_invoices"(uuid, integer) TO core_app;
