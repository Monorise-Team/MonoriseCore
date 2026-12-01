-- Pełny katalog zdarzeń Core, zdarzenia produktów i wpisy audytu z produktów (ADR-0105, MonoriseCore#113):
-- 1. Liczniki wersji zasobów w zdarzeniach: organizations.version, employees.version, organization_units.version
--    (od 1, rosną przy każdym zdarzeniu zasobu; członkostwo podbija wersję jednostki, konta używają authzRevision).
-- 2. outbox_events.source: `core` albo klucz produktu, który opublikował zdarzenie; typ zdarzenia produktu
--    musi zaczynać się od jego klucza (np. `hirahr.absence.approved`).
-- 3. Funkcja kanału product_event_feed zwraca źródło, nie odsyła produktowi jego własnych zdarzeń i przez 90 dni
--    od końca dostępu firmy do produktu przepuszcza zdarzenia końca życia (anonimizacja, koniec umowy, usunięcie).

ALTER TABLE "public"."organizations" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "public"."employees" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "public"."organization_units" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "public"."organizations" ADD CONSTRAINT "organizations_version_positive" CHECK ("version" >= 1);
ALTER TABLE "public"."employees" ADD CONSTRAINT "employees_version_positive" CHECK ("version" >= 1);
ALTER TABLE "public"."organization_units" ADD CONSTRAINT "organization_units_version_positive" CHECK ("version" >= 1);

ALTER TABLE "public"."outbox_events" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'core';

-- Źródło to `core` albo klucz produktu (jak products.key), a zdarzenie produktu ma typ z prefiksem tego klucza
-- i zawsze dotyczy firmy (zdarzenia platformy publikuje tylko Core)
ALTER TABLE "public"."outbox_events"
  ADD CONSTRAINT "outbox_events_source_valid"
  CHECK (
    "source" = 'core'
    OR (
      "source" ~ '^[a-z][a-z0-9-]{1,49}$'
      AND "type" LIKE "source" || '.%'
      AND "organizationId" IS NOT NULL
    )
  );

-- ── Kanał zdarzeń dla produktu ────────────────────────────────────────────────────────────────────
-- Typ wyniku się zmienia (dochodzi `source`), więc funkcję trzeba usunąć i utworzyć od nowa.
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
            -- Po końcu dostępu: jeszcze 90 dni zdarzeń końca życia, żeby produkt posprzątał dane (ADR-0041)
            OR (
              o."type" IN ('organization.employee.anonymized', 'organization.offboarding.started', 'organization.deleted')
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
