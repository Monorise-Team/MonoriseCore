-- Usunięcie firmy po końcu umowy (ADR-0041, ADR-0120, MonoriseCore#216, ADR-0037):
-- 1. public.organizations: termin usunięcia danych i znacznik przypomnienia dla Ownera.
-- 2. public.data_requests i public.data_request_parts: zlecenie usunięcia firmy z dzierżawą i ponaglaniem.
-- 3. public.organization_deletions: krótki wpis po usuniętej firmie (nazwa, daty, produkty).
-- 4. Funkcje SECURITY DEFINER roli core_lookup: data_deletion_claim i organization_deletions_attention.
-- 5. product_event_feed: organization.data_deletion.requested bez limitu 90 dni po końcu dostępu.

-- AlterTable
ALTER TABLE "public"."organizations"
  ADD COLUMN "deletionScheduledAt" TIMESTAMPTZ(3),
  ADD COLUMN "deletionRemindedAt" TIMESTAMPTZ(3);

ALTER TABLE "public"."data_requests" ADD COLUMN "overdueAlertedAt" TIMESTAMPTZ(3);

ALTER TABLE "public"."data_request_parts"
  ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "leaseUntil" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "public"."organization_deletions" (
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "offboardingStartedAt" TIMESTAMPTZ(3) NOT NULL,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3) NOT NULL,
    "products" TEXT[] NOT NULL,

    CONSTRAINT "organization_deletions_pkey" PRIMARY KEY ("organizationId")
);

-- Ograniczenia spójności
ALTER TABLE "public"."organizations"
  -- Firma po końcu umowy zawsze ma termin usunięcia, więc nie zostanie w tym stanie na zawsze
  ADD CONSTRAINT "organizations_offboarding_has_dates"
  CHECK ("status" <> 'OFFBOARDING' OR ("offboardingStartedAt" IS NOT NULL AND "deletionScheduledAt" IS NOT NULL));

ALTER TABLE "public"."data_request_parts"
  ADD CONSTRAINT "data_request_parts_attempt_nonnegative" CHECK ("attempt" >= 0);

-- CreateIndex
CREATE INDEX "organizations_deletionScheduledAt_idx"
  ON "public"."organizations"("deletionScheduledAt")
  WHERE "deletionScheduledAt" IS NOT NULL;

-- Jedno zlecenie usunięcia na firmę
CREATE UNIQUE INDEX "data_requests_organization_deletion_key"
  ON "public"."data_requests"("organizationId")
  WHERE "kind" = 'ORGANIZATION_DELETION';

-- Wpis po firmie dopisuje Core w kontekście tej firmy, a czyta go tylko właściciel tabel (zespół Monorise).
-- Firma już nie istnieje, więc wiersza nie da się zmienić ani usunąć z aplikacji.
REVOKE ALL ON "public"."organization_deletions" FROM core_app;
GRANT INSERT ON "public"."organization_deletions" TO core_app;

ALTER TABLE "public"."organization_deletions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_deletions" FORCE ROW LEVEL SECURITY;

CREATE POLICY organization_deletions_tenant_insert ON "public"."organization_deletions"
  FOR INSERT
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY organization_deletions_owner_select ON "public"."organization_deletions"
  FOR SELECT
  TO core_owner
  USING (true);

CREATE POLICY organization_deletions_owner_delete ON "public"."organization_deletions"
  FOR DELETE
  TO core_owner
  USING (true);

-- ── Pobieranie zlecenia usunięcia firmy przez produkt ponad granicą firm ─────────────────────────
-- Funkcja należy do roli core_lookup (BYPASSRLS), zwraca wyłącznie identyfikatory i używa zegara bazy now().
CREATE FUNCTION "public"."data_deletion_claim"(
  p_product_id uuid,
  p_lease_ms integer
)
  RETURNS TABLE (
    "organizationId" uuid,
    "requestId" uuid,
    "attempt" integer,
    "leaseUntil" timestamptz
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
      SELECT p."id" AS "partId"
      FROM "public"."data_request_parts" p
      JOIN "public"."data_requests" r
        ON r."organizationId" = p."organizationId"
       AND r."id" = p."requestId"
      WHERE p."productId" = p_product_id
        AND p."status" = 'PENDING'
        AND (p."leaseUntil" IS NULL OR p."leaseUntil" <= v_now)
        AND r."kind" = 'ORGANIZATION_DELETION'
      ORDER BY r."createdAt" ASC, r."id" ASC
      LIMIT 1
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE "public"."data_request_parts" p
    SET "attempt" = p."attempt" + 1,
        "leaseUntil" = v_now + (p_lease_ms * interval '1 millisecond')
    FROM candidate c
    WHERE p."id" = c."partId"
    RETURNING p."organizationId", p."requestId", p."attempt", p."leaseUntil";
  END;
  $$;

-- ── Firmy po końcu umowy, którymi musi się zająć worker, ponad granicą firm ──────────────────────
CREATE FUNCTION "public"."organization_deletions_attention"(p_limit integer)
  RETURNS TABLE ("organizationId" uuid)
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
    SELECT o."id"
    FROM "public"."organizations" o
    WHERE (
        -- Minął termin albo zostało najwyżej 7 dni i Owner nie dostał jeszcze przypomnienia
        o."status" = 'OFFBOARDING'
        AND (
          o."deletionScheduledAt" <= v_now
          OR (o."deletionRemindedAt" IS NULL AND o."deletionScheduledAt" <= v_now + interval '7 days')
        )
      )
      OR (
        -- Wszystkie produkty potwierdziły albo minęło 7 dni bez potwierdzenia (ponaglenie najwyżej raz na dobę)
        o."status" = 'DELETED'
        AND EXISTS (
          SELECT 1
          FROM "public"."data_requests" r
          WHERE r."organizationId" = o."id"
            AND r."kind" = 'ORGANIZATION_DELETION'
            AND (
              r."status" = 'COMPLETED'
              OR (
                r."createdAt" <= v_now - interval '7 days'
                AND (r."overdueAlertedAt" IS NULL OR r."overdueAlertedAt" <= v_now - interval '1 day')
              )
            )
        )
      )
    ORDER BY o."deletionScheduledAt" ASC, o."id" ASC
    LIMIT p_limit;
  END;
  $$;

GRANT SELECT ("id", "organizationId", "kind", "status", "createdAt", "overdueAlertedAt")
  ON "public"."data_requests" TO core_lookup;
GRANT SELECT ("id", "organizationId", "requestId", "productId", "status", "attempt", "leaseUntil")
  ON "public"."data_request_parts" TO core_lookup;
GRANT UPDATE ("attempt", "leaseUntil") ON "public"."data_request_parts" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."data_deletion_claim"(uuid, integer) OWNER TO core_lookup;
ALTER FUNCTION "public"."organization_deletions_attention"(integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."data_deletion_claim"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."organization_deletions_attention"(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."data_deletion_claim"(uuid, integer) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."organization_deletions_attention"(integer) TO core_app;

-- ── Kanał zdarzeń dla produktu: zlecenie usunięcia danych firmy ───────────────────────────────────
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
            -- Bez limitu czasu: dane firmy usuwa każdy produkt, z którego firma kiedykolwiek korzystała (ADR-0120)
            OR o."type" = 'organization.data_deletion.requested'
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
