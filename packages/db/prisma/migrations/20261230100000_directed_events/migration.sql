-- Zdarzenia skierowane do wskazanych produktów (ADR-0128, MonoriseCore#292).
--
-- 1. outbox_events: klucze produktów, które mogą dostać zdarzenie. NULL oznacza wszystkie produkty firmy.
-- 2. product_event_feed: zdarzenie skierowane dostają tylko jego odbiorcy.

ALTER TABLE "public"."outbox_events" ADD COLUMN "recipients" TEXT[];

-- Pusta lista nie znaczy „wszyscy” ani „nikt”: zdarzenie skierowane ma zawsze co najmniej jednego odbiorcę.
-- Nadawca nie kieruje zdarzenia do siebie, bo kanał i tak go nie odsyła.
ALTER TABLE "public"."outbox_events"
  ADD CONSTRAINT "outbox_events_recipients_valid" CHECK (
    "recipients" IS NULL
    OR (
      cardinality("recipients") BETWEEN 1 AND 10
      AND array_position("recipients", NULL) IS NULL
      AND NOT ("source" = ANY ("recipients"))
    )
  );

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
      -- Zdarzenie skierowane dostają tylko wskazane produkty (ADR-0128)
      AND (
        o."recipients" IS NULL
        OR (SELECT p."key" FROM "public"."products" p WHERE p."id" = p_product_id) = ANY (o."recipients")
      )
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

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."product_event_feed"(uuid, bigint, integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."product_event_feed"(uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."product_event_feed"(uuid, bigint, integer) TO core_app;
