-- Eksport danych firmy (ADR-0120, MonoriseCore#212, ADR-0037):
-- 1. public.data_exports: zlecenie eksportu firmy przez Ownera (PREPARING, PARTIAL, READY, EXPIRED).
-- 2. public.data_export_parts: część produktu albo samego Core (productId IS NULL) z dzierżawą i numerem próby.
-- 3. public.data_export_files: pliki ZIP każdej próby (usuwane po wygaśnięciu wraz z obiektami S3).
-- 4. Uprawnienia roli core_app oraz RLS (ENABLE + FORCE, izolacja po current_organization_id()).
-- 5. Funkcje SECURITY DEFINER roli core_lookup: data_export_claim i data_exports_attention.
-- 6. Rozszerzenie product_event_feed o zdarzenie organization.data_export.requested przez 90 dni po końcu dostępu.

-- CreateEnum
CREATE TYPE "public"."DataExportStatus" AS ENUM ('PREPARING', 'PARTIAL', 'READY', 'EXPIRED');

-- CreateTable
CREATE TABLE "public"."data_exports" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "requestedByAccountId" UUID NOT NULL,
    "status" "public"."DataExportStatus" NOT NULL DEFAULT 'PREPARING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),

    CONSTRAINT "data_exports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."data_export_parts" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "exportId" UUID NOT NULL,
    "productId" UUID,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),

    CONSTRAINT "data_export_parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."data_export_files" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "partId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_export_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_exports_organizationId_id_key"
  ON "public"."data_exports"("organizationId", "id");

CREATE INDEX "data_exports_organizationId_createdAt_idx"
  ON "public"."data_exports"("organizationId", "createdAt" DESC);

CREATE UNIQUE INDEX "data_export_parts_organizationId_id_key"
  ON "public"."data_export_parts"("organizationId", "id");

CREATE UNIQUE INDEX "data_export_parts_exportId_productId_key"
  ON "public"."data_export_parts"("exportId", "productId");

-- Jedna część samego Core (productId IS NULL) na eksport.
CREATE UNIQUE INDEX "data_export_parts_exportId_core_key"
  ON "public"."data_export_parts"("exportId")
  WHERE "productId" IS NULL;

CREATE INDEX "data_export_parts_organizationId_exportId_idx"
  ON "public"."data_export_parts"("organizationId", "exportId");

CREATE INDEX "data_export_parts_productId_idx"
  ON "public"."data_export_parts"("productId");

CREATE UNIQUE INDEX "data_export_files_storageKey_key"
  ON "public"."data_export_files"("storageKey");

CREATE UNIQUE INDEX "data_export_files_partId_attempt_number_key"
  ON "public"."data_export_files"("partId", "attempt", "number");

CREATE INDEX "data_export_files_organizationId_partId_idx"
  ON "public"."data_export_files"("organizationId", "partId");

-- AddForeignKey
ALTER TABLE "public"."data_exports"
  ADD CONSTRAINT "data_exports_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."data_export_parts"
  ADD CONSTRAINT "data_export_parts_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."data_export_parts"
  ADD CONSTRAINT "data_export_parts_organizationId_exportId_fkey"
  FOREIGN KEY ("organizationId", "exportId") REFERENCES "public"."data_exports"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."data_export_parts"
  ADD CONSTRAINT "data_export_parts_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "public"."data_export_files"
  ADD CONSTRAINT "data_export_files_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."data_export_files"
  ADD CONSTRAINT "data_export_files_organizationId_partId_fkey"
  FOREIGN KEY ("organizationId", "partId") REFERENCES "public"."data_export_parts"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia spójności
ALTER TABLE "public"."data_exports"
  ADD CONSTRAINT "data_exports_status_timestamps"
  CHECK (
    ("status" = 'PREPARING' AND "readyAt" IS NULL AND "expiresAt" IS NULL)
    OR ("status" = 'PARTIAL' AND "readyAt" IS NULL AND "expiresAt" IS NOT NULL)
    OR ("status" = 'READY' AND "readyAt" IS NOT NULL AND "expiresAt" IS NOT NULL)
    OR ("status" = 'EXPIRED' AND "expiresAt" IS NOT NULL)
  );

ALTER TABLE "public"."data_export_parts"
  ADD CONSTRAINT "data_export_parts_attempt_nonnegative"
  CHECK ("attempt" >= 0);

ALTER TABLE "public"."data_export_files"
  ADD CONSTRAINT "data_export_files_size_positive"
  CHECK ("sizeBytes" > 0),
  ADD CONSTRAINT "data_export_files_attempt_positive"
  CHECK ("attempt" > 0),
  ADD CONSTRAINT "data_export_files_number_positive"
  CHECK ("number" > 0);

-- Uprawnienia roli aplikacji (eksporty i ich części zostają jako historia; pliki znikają po wygaśnięciu)
REVOKE ALL ON "public"."data_exports", "public"."data_export_parts", "public"."data_export_files" FROM core_app;
GRANT SELECT, INSERT, UPDATE ON "public"."data_exports", "public"."data_export_parts" TO core_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."data_export_files" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."data_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_exports" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_export_parts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_export_parts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_export_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_export_files" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."data_exports"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."data_export_parts"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."data_export_files"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Pobieranie części eksportu do wykonania ponad granicą firm ────────────────────────────────────
-- Funkcja należy do roli core_lookup (BYPASSRLS). Zawsze używa zegara bazy now().
CREATE FUNCTION "public"."data_export_claim"(
  p_product_id uuid,
  p_lease_ms integer
)
  RETURNS TABLE (
    "organizationId" uuid,
    "exportId" uuid,
    "partId" uuid,
    "attempt" integer,
    "leaseUntil" timestamptz,
    "createdAt" timestamptz
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_now timestamptz := now();
  BEGIN
    IF p_lease_ms IS NULL OR p_lease_ms < 1 OR p_lease_ms > 86400000 THEN
      RAISE EXCEPTION 'p_lease_ms musi być w zakresie 1..86400000';
    END IF;

    RETURN QUERY
    WITH candidate AS (
      SELECT p."id" AS "partId", e."createdAt"
      FROM "public"."data_export_parts" p
      JOIN "public"."data_exports" e
        ON e."organizationId" = p."organizationId"
       AND e."id" = p."exportId"
      WHERE p."productId" IS NOT DISTINCT FROM p_product_id
        AND p."completedAt" IS NULL
        AND (p."leaseUntil" IS NULL OR p."leaseUntil" <= v_now)
        AND e."status" IN ('PREPARING', 'PARTIAL')
        AND (e."expiresAt" IS NULL OR e."expiresAt" > v_now)
      ORDER BY e."createdAt" ASC, e."id" ASC, p."id" ASC
      LIMIT 1
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE "public"."data_export_parts" p
    SET "attempt" = p."attempt" + 1,
        "leaseUntil" = v_now + (p_lease_ms * interval '1 millisecond')
    FROM candidate c
    WHERE p."id" = c."partId"
    RETURNING p."organizationId", p."exportId", p."id" AS "partId", p."attempt", p."leaseUntil", c."createdAt";
  END;
  $$;

-- ── Lista eksportów wymagających obsługi przez worker ponad granicą firm ──────────────────────────
CREATE FUNCTION "public"."data_exports_attention"(p_limit integer)
  RETURNS TABLE (
    "organizationId" uuid,
    "exportId" uuid
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_now timestamptz := now();
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..1000';
    END IF;

    RETURN QUERY
    SELECT e."organizationId", e."id" AS "exportId"
    FROM "public"."data_exports" e
    WHERE (e."status" = 'PREPARING' AND e."createdAt" <= v_now - interval '24 hours')
       OR (e."status" IN ('PARTIAL', 'READY') AND e."expiresAt" <= v_now)
    ORDER BY e."createdAt" ASC, e."id" ASC
    LIMIT p_limit;
  END;
  $$;

GRANT SELECT ("id", "organizationId", "status", "createdAt", "expiresAt") ON "public"."data_exports" TO core_lookup;
GRANT SELECT ("id", "organizationId", "exportId", "productId", "attempt", "leaseUntil", "completedAt")
  ON "public"."data_export_parts" TO core_lookup;
GRANT UPDATE ("attempt", "leaseUntil") ON "public"."data_export_parts" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."data_export_claim"(uuid, integer) OWNER TO core_lookup;
ALTER FUNCTION "public"."data_exports_attention"(integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."data_export_claim"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."data_exports_attention"(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."data_export_claim"(uuid, integer) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."data_exports_attention"(integer) TO core_app;

-- ── Kanał zdarzeń dla produktu: dodanie eksportu firmy po końcu dostępu ───────────────────────────
DROP FUNCTION "public"."product_event_feed"(uuid, bigint, integer);

CREATE FUNCTION "public"."product_event_feed"(p_product_id uuid, p_after bigint, p_limit integer)
  RETURNS TABLE (
    "sequence" bigint,
    "id" uuid,
    "organizationId" uuid,
    "source" text,
    "type" text,
    "version" integer,
    "resourceType" text,
    "resourceId" text,
    "resourceVersion" integer,
    "payload" jsonb,
    "occurredAt" timestamptz
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT o."sequence", o."id", o."organizationId", o."source", o."type", o."version", o."resourceType",
           o."resourceId", o."resourceVersion", o."payload", o."occurredAt"
    FROM "public"."outbox_events" o
    WHERE o."sequence" > p_after
      AND o."organizationId" IS NOT NULL
      -- Produkt nie dostaje z powrotem własnych zdarzeń
      AND o."source" IS DISTINCT FROM (SELECT p."key" FROM "public"."products" p WHERE p."id" = p_product_id)
      AND EXISTS (
        SELECT 1
        FROM "public"."entitlements" e
        WHERE e."organizationId" = o."organizationId"
          AND e."productId" = p_product_id
          AND (
            -- Aktywny dostęp: wszystkie zdarzenia firmy
            (
              e."status" = 'ACTIVE'
              AND e."startsAt" <= now()
              AND (e."endsAt" IS NULL OR e."endsAt" > now())
            )
            -- Po końcu dostępu: jeszcze 90 dni zdarzeń końca życia i eksportu, żeby produkt posprzątał lub oddał dane (ADR-0041, ADR-0120)
            OR (
              o."type" IN (
                'organization.employee.anonymized',
                'organization.data_export.requested',
                'organization.offboarding.started',
                'organization.deleted'
              )
              AND COALESCE(e."endsAt", CASE WHEN e."status" <> 'ACTIVE' THEN e."updatedAt" END) > now() - interval '90 days'
            )
          )
      )
    ORDER BY o."sequence"
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
  $$;

GRANT SELECT ("id", "key") ON "public"."products" TO core_lookup;
GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."product_event_feed"(uuid, bigint, integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."product_event_feed"(uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."product_event_feed"(uuid, bigint, integer) TO core_app;
