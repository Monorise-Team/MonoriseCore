-- Zgody na dostęp serwisowy zespołu Monorise (ADR-0040, ADR-0119, MonoriseCore#220):
-- 1. public.support_access_grants i public.support_access_grant_products: czasowa zgoda Ownera na wybrane aplikacje.
-- 2. RLS (ENABLE + FORCE, izolacja po current_organization_id()); aplikacja nie zmieni terminu, powodu ani aplikacji
--    udzielonej zgody i jej nie usunie.
-- 3. Funkcja SECURITY DEFINER roli core_lookup: support_access_expired (zgody po terminie, tylko identyfikatory).
-- 4. Indeks dziennika po zgodzie.

-- CreateEnum
CREATE TYPE "public"."SupportAccessKind" AS ENUM ('CONSENT', 'EMERGENCY');
CREATE TYPE "public"."SupportAccessStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "public"."support_access_grants" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "kind" "public"."SupportAccessKind" NOT NULL DEFAULT 'CONSENT',
    "status" "public"."SupportAccessStatus" NOT NULL DEFAULT 'ACTIVE',
    "reason" TEXT,
    "grantedByAccountId" UUID,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedByAccountId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."support_access_grant_products" (
    "organizationId" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "productId" UUID NOT NULL,

    CONSTRAINT "support_access_grant_products_pkey" PRIMARY KEY ("organizationId", "grantId", "productId")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_access_grants_organizationId_id_key"
  ON "public"."support_access_grants"("organizationId", "id");

CREATE INDEX "support_access_grants_active_expiresAt_idx"
  ON "public"."support_access_grants"("expiresAt")
  WHERE "status" = 'ACTIVE';

CREATE INDEX "support_access_grant_products_productId_idx"
  ON "public"."support_access_grant_products"("productId");

-- Dziennik jednej zgody: wpisów z dostępu serwisowego jest mało, więc indeks obejmuje tylko je
CREATE INDEX "audit_log_org_support_grant_created_id_idx"
  ON "public"."audit_log"("organizationId", "supportAccessGrantId", "createdAt" DESC, "id" DESC)
  WHERE "supportAccessGrantId" IS NOT NULL;

-- AddForeignKey
ALTER TABLE "public"."support_access_grants"
  ADD CONSTRAINT "support_access_grants_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."support_access_grant_products"
  ADD CONSTRAINT "support_access_grant_products_organizationId_grantId_fkey"
  FOREIGN KEY ("organizationId", "grantId") REFERENCES "public"."support_access_grants"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "support_access_grant_products_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ograniczenia spójności
ALTER TABLE "public"."support_access_grants"
  -- Od 1 godziny do 7 dni (ADR-0119)
  ADD CONSTRAINT "support_access_grants_duration"
  CHECK ("expiresAt" >= "startsAt" + interval '1 hour' AND "expiresAt" <= "startsAt" + interval '7 days'),
  ADD CONSTRAINT "support_access_grants_revoked_at"
  CHECK (("status" = 'REVOKED') = ("revokedAt" IS NOT NULL)),
  ADD CONSTRAINT "support_access_grants_consent_author"
  CHECK ("kind" <> 'CONSENT' OR "grantedByAccountId" IS NOT NULL),
  ADD CONSTRAINT "support_access_grants_reason_length"
  CHECK (char_length("reason") BETWEEN 1 AND 500);

-- Uprawnienia roli aplikacji: zgodę można tylko udzielić, odwołać albo oznaczyć jako wygasłą
REVOKE ALL ON "public"."support_access_grants", "public"."support_access_grant_products" FROM core_app;
GRANT SELECT, INSERT ON "public"."support_access_grants", "public"."support_access_grant_products" TO core_app;
GRANT UPDATE ("status", "revokedAt", "revokedByAccountId") ON "public"."support_access_grants" TO core_app;

-- Zakończonej zgody nie da się przywrócić, także z roli właściciela tabel
CREATE FUNCTION "public"."support_access_grants_no_reactivation"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    RAISE EXCEPTION 'Zakończonej zgody na dostęp serwisowy nie można zmienić';
  END;
  $$;

CREATE TRIGGER support_access_grants_no_reactivation
  BEFORE UPDATE ON "public"."support_access_grants"
  FOR EACH ROW
  WHEN (OLD."status" <> 'ACTIVE')
  EXECUTE FUNCTION "public"."support_access_grants_no_reactivation"();

-- RLS: pełna izolacja firm
ALTER TABLE "public"."support_access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."support_access_grants" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."support_access_grant_products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."support_access_grant_products" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."support_access_grants"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."support_access_grant_products"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Zgody po terminie ponad granicą firm ──────────────────────────────────────────────────────────
-- Funkcja należy do roli core_lookup (BYPASSRLS), zwraca wyłącznie identyfikatory i używa zegara bazy now().
CREATE FUNCTION "public"."support_access_expired"(p_limit integer)
  RETURNS TABLE (
    "organizationId" uuid,
    "grantId" uuid
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..1000';
    END IF;

    RETURN QUERY
    SELECT g."organizationId", g."id" AS "grantId"
    FROM "public"."support_access_grants" g
    WHERE g."status" = 'ACTIVE' AND g."expiresAt" <= now()
    ORDER BY g."expiresAt" ASC, g."id" ASC
    LIMIT p_limit;
  END;
  $$;

GRANT SELECT ("id", "organizationId", "status", "expiresAt") ON "public"."support_access_grants" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."support_access_expired"(integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."support_access_expired"(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."support_access_expired"(integer) TO core_app;
