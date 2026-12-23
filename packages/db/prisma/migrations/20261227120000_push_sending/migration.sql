-- Wysyłka powiadomień push przez Expo (ADR-0124, MonoriseCore#248):
-- 1. push_outbox."ticketId" i "receiptCheckAt": numer nadany przez Expo i chwila, w której pytamy o potwierdzenie.
-- 2. Funkcje SECURITY DEFINER roli core_lookup: push_outbox_claim, push_outbox_claim_receipts i push_outbox_cleanup.
--    Obsługują kolejkę wszystkich firm według zegara bazy now() i zwracają tylko odwołania.

-- AlterTable
ALTER TABLE "public"."push_outbox"
  ADD COLUMN "ticketId" TEXT,
  ADD COLUMN "receiptCheckAt" TIMESTAMPTZ(3),
  ADD CONSTRAINT "push_outbox_ticket_length" CHECK (char_length("ticketId") BETWEEN 1 AND 100),
  ADD CONSTRAINT "push_outbox_receipt_consistency"
    CHECK ("receiptCheckAt" IS NULL OR ("ticketId" IS NOT NULL AND "status" = 'SENT'));

-- CreateIndex
CREATE INDEX "push_outbox_pending_claim_idx" ON "public"."push_outbox"("nextAttemptAt", "id")
  WHERE "status" = 'PENDING';
CREATE INDEX "push_outbox_receipt_claim_idx" ON "public"."push_outbox"("receiptCheckAt", "id")
  WHERE "receiptCheckAt" IS NOT NULL;
CREATE INDEX "push_outbox_createdAt_idx" ON "public"."push_outbox"("createdAt");

GRANT UPDATE ("ticketId", "receiptCheckAt") ON "public"."push_outbox" TO core_app;

-- ── Powiadomienia gotowe do wysłania ──────────────────────────────────────────────────────────────
-- "expired" mówi, że od zlecenia minęła godzina: takiego powiadomienia już nie wysyłamy. p_organization_id zawęża
-- rezerwację do jednej firmy; bez niego funkcja bierze zadania wszystkich firm (proces w tle).
CREATE FUNCTION "public"."push_outbox_claim"(
  p_limit integer,
  p_lease_ms integer,
  p_organization_id uuid DEFAULT NULL
)
  RETURNS TABLE ("id" uuid, "organizationId" uuid, "attempts" integer, "expired" boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_now timestamptz := now();
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..1000';
    END IF;
    IF p_lease_ms IS NULL OR p_lease_ms < 1 OR p_lease_ms > 3600000 THEN
      RAISE EXCEPTION 'p_lease_ms musi być w zakresie 1..3600000';
    END IF;

    RETURN QUERY
    WITH candidates AS (
      SELECT p."id"
      FROM "public"."push_outbox" p
      WHERE p."status" = 'PENDING'
        AND p."nextAttemptAt" <= v_now
        AND (p."lockedUntil" IS NULL OR p."lockedUntil" < v_now)
        AND (p_organization_id IS NULL OR p."organizationId" = p_organization_id)
      ORDER BY p."nextAttemptAt", p."id"
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "public"."push_outbox" p
    SET "lockedUntil" = v_now + (p_lease_ms * interval '1 millisecond'),
        "attempts" = p."attempts" + 1,
        "lastAttemptAt" = v_now,
        "updatedAt" = v_now
    FROM candidates
    WHERE p."id" = candidates."id"
    RETURNING p."id", p."organizationId", p."attempts", p."createdAt" <= v_now - interval '1 hour';
  END;
  $$;

-- ── Wysłane powiadomienia, o które trzeba zapytać Expo ────────────────────────────────────────────
-- Rezerwacja przesuwa kolejne pytanie o p_retry_ms, więc brak odpowiedzi oznacza ponowienie. Expo trzyma
-- potwierdzenia 24 godziny, dlatego pytanie po 23 godzinach jest ostatnie.
CREATE FUNCTION "public"."push_outbox_claim_receipts"(
  p_limit integer,
  p_retry_ms integer,
  p_organization_id uuid DEFAULT NULL
)
  RETURNS TABLE ("id" uuid, "organizationId" uuid, "ticketId" text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_now timestamptz := now();
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..1000';
    END IF;
    IF p_retry_ms IS NULL OR p_retry_ms < 1 OR p_retry_ms > 3600000 THEN
      RAISE EXCEPTION 'p_retry_ms musi być w zakresie 1..3600000';
    END IF;

    RETURN QUERY
    WITH candidates AS (
      SELECT p."id"
      FROM "public"."push_outbox" p
      WHERE p."receiptCheckAt" <= v_now
        AND (p_organization_id IS NULL OR p."organizationId" = p_organization_id)
      ORDER BY p."receiptCheckAt", p."id"
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "public"."push_outbox" p
    SET "receiptCheckAt" = CASE
          WHEN p."sentAt" > v_now - interval '23 hours' THEN v_now + (p_retry_ms * interval '1 millisecond')
        END,
        "updatedAt" = v_now
    FROM candidates
    WHERE p."id" = candidates."id"
    RETURNING p."id", p."organizationId", p."ticketId";
  END;
  $$;

-- ── Wpisy starsze niż 30 dni ──────────────────────────────────────────────────────────────────────
-- Bez względu na stan: po godzinie i tak nic już nie wysyłamy, a wyłączona wysyłka nie może zostawić ich na zawsze.
CREATE FUNCTION "public"."push_outbox_cleanup"(p_limit integer DEFAULT 1000)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_deleted integer := 0;
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..10000';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('push_outbox:cleanup', 0));
    WITH expired AS (
      SELECT p."id"
      FROM "public"."push_outbox" p
      WHERE p."createdAt" < now() - interval '30 days'
      ORDER BY p."createdAt", p."id"
      LIMIT p_limit
    )
    DELETE FROM "public"."push_outbox" p
    USING expired
    WHERE p."id" = expired."id";
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
  END;
  $$;

GRANT SELECT, DELETE ON "public"."push_outbox" TO core_lookup;
GRANT UPDATE ("lockedUntil", "attempts", "lastAttemptAt", "receiptCheckAt", "updatedAt")
  ON "public"."push_outbox" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."push_outbox_claim"(integer, integer, uuid) OWNER TO core_lookup;
ALTER FUNCTION "public"."push_outbox_claim_receipts"(integer, integer, uuid) OWNER TO core_lookup;
ALTER FUNCTION "public"."push_outbox_cleanup"(integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."push_outbox_claim"(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."push_outbox_claim_receipts"(integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."push_outbox_cleanup"(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."push_outbox_claim"(integer, integer, uuid) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."push_outbox_claim_receipts"(integer, integer, uuid) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."push_outbox_cleanup"(integer) TO core_app;
