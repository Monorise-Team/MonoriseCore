-- Telefony osób dla powiadomień push (ADR-0124, MonoriseCore#244):
-- 1. public.push_devices: jedna aplikacja na jednym telefonie, identyfikator Expo unikalny w całej bazie.
-- 2. RLS (ENABLE + FORCE, izolacja po current_organization_id()); aplikacja nie przepisze telefonu na inną osobę.
-- 3. Funkcje SECURITY DEFINER roli core_lookup: push_device_release (telefon przechodzi na nową osobę, także
--    z innej firmy) i push_devices_cleanup (telefony bez otwarcia aplikacji od 30 dni).

-- CreateEnum
CREATE TYPE "public"."PushPlatform" AS ENUM ('IOS', 'ANDROID');

-- CreateTable
CREATE TABLE "public"."push_devices" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "clientId" TEXT NOT NULL,
    "platform" "public"."PushPlatform" NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_devices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_devices_token_length" CHECK (char_length("token") BETWEEN 1 AND 255),
    CONSTRAINT "push_devices_clientId_length" CHECK (char_length("clientId") BETWEEN 1 AND 255)
);

-- CreateIndex
CREATE UNIQUE INDEX "push_devices_token_key" ON "public"."push_devices"("token");
CREATE INDEX "push_devices_organizationId_accountId_clientId_idx"
  ON "public"."push_devices"("organizationId", "accountId", "clientId");
CREATE INDEX "push_devices_lastSeenAt_idx" ON "public"."push_devices"("lastSeenAt");

-- AddForeignKey
ALTER TABLE "public"."push_devices"
  ADD CONSTRAINT "push_devices_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "push_devices_organizationId_accountId_fkey"
  FOREIGN KEY ("organizationId", "accountId") REFERENCES "public"."accounts"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Uprawnienia roli aplikacji: telefon można zapisać, odświeżyć i usunąć, ale nie przepisać na inną osobę
REVOKE ALL ON "public"."push_devices" FROM core_app;
GRANT SELECT, INSERT, DELETE ON "public"."push_devices" TO core_app;
GRANT UPDATE ("clientId", "platform", "lastSeenAt") ON "public"."push_devices" TO core_app;

-- RLS: pełna izolacja firm
ALTER TABLE "public"."push_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."push_devices" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."push_devices"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Telefon przechodzi na nową osobę ──────────────────────────────────────────────────────────────
-- Usuwa zapis tego samego telefonu u innej osoby, także z innej firmy, i zwraca tylko liczbę usuniętych wierszy.
-- Blokada na telefonie szereguje równoczesne zapisy do końca transakcji.
CREATE FUNCTION "public"."push_device_release"(p_token text, p_account_id uuid)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_released integer := 0;
  BEGIN
    IF p_token IS NULL OR p_account_id IS NULL THEN
      RAISE EXCEPTION 'p_token i p_account_id są wymagane';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('push_device:' || p_token, 0));
    DELETE FROM "public"."push_devices" d
    WHERE d."token" = p_token AND d."accountId" <> p_account_id;
    GET DIAGNOSTICS v_released = ROW_COUNT;
    RETURN v_released;
  END;
  $$;

-- ── Telefony bez otwarcia aplikacji od 30 dni ─────────────────────────────────────────────────────
-- Tyle samo trwa logowanie na telefonie (ADR-0023). Zegar bazy now(), zwraca tylko liczbę usuniętych wierszy.
CREATE FUNCTION "public"."push_devices_cleanup"(p_limit integer DEFAULT 1000)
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
    PERFORM pg_advisory_xact_lock(hashtextextended('push_devices:cleanup', 0));
    WITH unused AS (
      SELECT d."id"
      FROM "public"."push_devices" d
      WHERE d."lastSeenAt" <= now() - interval '30 days'
      ORDER BY d."lastSeenAt", d."id"
      LIMIT p_limit
    )
    DELETE FROM "public"."push_devices" d
    USING unused
    WHERE d."id" = unused."id"
      AND d."lastSeenAt" <= now() - interval '30 days';
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
  END;
  $$;

GRANT SELECT ("id", "accountId", "token", "lastSeenAt"), DELETE ON "public"."push_devices" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."push_device_release"(text, uuid) OWNER TO core_lookup;
ALTER FUNCTION "public"."push_devices_cleanup"(integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."push_device_release"(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."push_devices_cleanup"(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."push_device_release"(text, uuid) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."push_devices_cleanup"(integer) TO core_app;
