-- Wejścia operatorów Monorise w trybie wsparcia (ADR-0119, MonoriseCore#224).

CREATE TABLE "public"."support_access_entries" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "grantId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "operatorId" UUID NOT NULL,
  "operatorName" TEXT NOT NULL,
  "ticketHash" TEXT NOT NULL,
  "ticketExpiresAt" TIMESTAMPTZ(3) NOT NULL,
  "enteredAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "support_access_entries_pkey" PRIMARY KEY ("id"),
  -- Bilet żyje najwyżej 60 sekund i tylko w tym czasie da się go użyć
  CONSTRAINT "support_access_entries_ticket_lifetime"
    CHECK ("ticketExpiresAt" > "createdAt" AND "ticketExpiresAt" <= "createdAt" + interval '60 seconds'),
  CONSTRAINT "support_access_entries_entered_in_time"
    CHECK ("enteredAt" >= "createdAt" AND "enteredAt" < "ticketExpiresAt"),
  CONSTRAINT "support_access_entries_ticket_hash" CHECK ("ticketHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "support_access_entries_operator_name" CHECK (char_length("operatorName") BETWEEN 1 AND 120)
);

CREATE UNIQUE INDEX "support_access_entries_ticketHash_key" ON "public"."support_access_entries"("ticketHash");
CREATE INDEX "support_access_entries_organizationId_grantId_idx"
  ON "public"."support_access_entries"("organizationId", "grantId");
CREATE INDEX "support_access_entries_organizationId_operatorId_idx"
  ON "public"."support_access_entries"("organizationId", "operatorId");

-- Klucz obcy do aplikacji zgody: baza nie przyjmie wejścia do aplikacji, której zgoda nie obejmuje
ALTER TABLE "public"."support_access_entries"
  ADD CONSTRAINT "support_access_entries_organizationId_grantId_productId_fkey"
  FOREIGN KEY ("organizationId", "grantId", "productId")
  REFERENCES "public"."support_access_grant_products"("organizationId", "grantId", "productId")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Rola aplikacji może wejście dodać i raz zapisać, że bilet został użyty
REVOKE ALL ON "public"."support_access_entries" FROM core_app;
GRANT SELECT, INSERT ON "public"."support_access_entries" TO core_app;
GRANT UPDATE ("enteredAt") ON "public"."support_access_entries" TO core_app;

CREATE FUNCTION "public"."support_access_entries_single_use"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    RAISE EXCEPTION 'Bilet wejścia w trybie wsparcia jest jednorazowy';
  END;
  $$;

CREATE TRIGGER support_access_entries_single_use
  BEFORE UPDATE ON "public"."support_access_entries"
  FOR EACH ROW
  WHEN (OLD."enteredAt" IS NOT NULL)
  EXECUTE FUNCTION "public"."support_access_entries_single_use"();

-- RLS: pełna izolacja firm
ALTER TABLE "public"."support_access_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."support_access_entries" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."support_access_entries"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Wyszukiwanie ponad granicą firm ───────────────────────────────────────────────────────────────
-- Funkcje należą do roli core_lookup (BYPASSRLS) i używają zegara bazy now(). Serwer logowania nie zna firmy,
-- dopóki nie odczyta wejścia: ma tylko bilet albo identyfikator osoby wsparcia z tokenu.

-- Wejście z ważnym, nieużytym biletem
CREATE FUNCTION "public"."support_access_entry_by_ticket"(p_ticket_hash text)
  RETURNS TABLE (
    "organizationId" uuid,
    "entryId" uuid
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e."organizationId", e."id" AS "entryId"
    FROM "public"."support_access_entries" e
    WHERE e."ticketHash" = p_ticket_hash AND e."enteredAt" IS NULL AND e."ticketExpiresAt" > now();
  $$;

-- Dane do tokenu wsparcia: tylko dla użytego biletu, działającej zgody, firmy z dostępem do aplikacji
CREATE FUNCTION "public"."support_access_entry_claims"(p_entry_id uuid)
  RETURNS TABLE (
    "organizationId" uuid,
    "grantId" uuid,
    "operatorId" uuid,
    "productId" uuid,
    "clientId" text,
    "enteredAt" timestamptz,
    "expiresAt" timestamptz
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT e."organizationId", e."grantId", e."operatorId", e."productId",
           p."registrationClientId" AS "clientId", e."enteredAt", g."expiresAt"
    FROM "public"."support_access_entries" e
    JOIN "public"."support_access_grants" g
      ON g."organizationId" = e."organizationId" AND g."id" = e."grantId"
    JOIN "public"."organizations" o ON o."id" = e."organizationId"
    JOIN "public"."products" p ON p."id" = e."productId"
    WHERE e."id" = p_entry_id
      AND e."enteredAt" IS NOT NULL
      AND g."status" = 'ACTIVE' AND g."startsAt" <= now() AND g."expiresAt" > now()
      AND o."status" NOT IN ('SUSPENDED', 'DELETED')
      AND p."registrationClientId" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "public"."entitlements" t
        WHERE t."organizationId" = e."organizationId" AND t."productId" = e."productId"
          AND t."status" = 'ACTIVE' AND t."startsAt" <= now() AND (t."endsAt" IS NULL OR t."endsAt" > now())
      );
  $$;

GRANT SELECT ("id", "organizationId", "grantId", "productId", "operatorId", "ticketHash", "ticketExpiresAt", "enteredAt")
  ON "public"."support_access_entries" TO core_lookup;
GRANT SELECT ("startsAt") ON "public"."support_access_grants" TO core_lookup;
GRANT SELECT ("registrationClientId") ON "public"."products" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."support_access_entry_by_ticket"(text) OWNER TO core_lookup;
ALTER FUNCTION "public"."support_access_entry_claims"(uuid) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."support_access_entry_by_ticket"(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."support_access_entry_claims"(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."support_access_entry_by_ticket"(text) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."support_access_entry_claims"(uuid) TO core_app;
