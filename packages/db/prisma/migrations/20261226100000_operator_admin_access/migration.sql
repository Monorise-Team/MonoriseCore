-- Wejście administracyjne operatorów Monorise (ADR-0040, ADR-0119, MonoriseCore#232):
-- 1. public.emergency_access_requests i public.emergency_access_request_products: prośba o dostęp awaryjny, który
--    zatwierdza inny operator.
-- 2. Dostęp awaryjny w public.support_access_grants tylko z zatwierdzonej prośby, z powodem i najwyżej na 24 godziny.
-- 3. Imię i nazwisko operatora w dzienniku firmy i przy zgodzie zakończonej przez operatora.
-- 4. Wejście w trybie wsparcia trwa najwyżej 12 godzin.
-- 5. Funkcje SECURITY DEFINER roli core_lookup: admin_organizations, admin_support_access_active
--    i admin_emergency_access_requests.
-- 6. Maszynowy klient monorise-admin znika z logowania klientów: operatorzy mają osobne logowanie (ADR-0025).

-- CreateEnum
CREATE TYPE "public"."EmergencyAccessStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "public"."emergency_access_requests" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "status" "public"."EmergencyAccessStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "durationHours" INTEGER NOT NULL,
    "requestedByOperatorId" UUID NOT NULL,
    "requestedByOperatorName" TEXT NOT NULL,
    "decidedByOperatorId" UUID,
    "decidedByOperatorName" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "emergency_access_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "emergency_access_requests_reason_length"
      CHECK (char_length(btrim("reason")) >= 10 AND char_length("reason") <= 500),
    -- Najwyżej 24 godziny (ADR-0119)
    CONSTRAINT "emergency_access_requests_duration" CHECK ("durationHours" BETWEEN 1 AND 24),
    -- Prośba czeka na drugą osobę najwyżej dobę, potem trzeba ją złożyć od nowa
    CONSTRAINT "emergency_access_requests_lifetime"
      CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '24 hours'),
    CONSTRAINT "emergency_access_requests_decision" CHECK (
      ("status" <> 'PENDING') = ("decidedAt" IS NOT NULL)
      AND ("decidedAt" IS NOT NULL) = ("decidedByOperatorId" IS NOT NULL)
      AND ("decidedAt" IS NOT NULL) = ("decidedByOperatorName" IS NOT NULL)
    ),
    -- Zasada dwóch osób: własnej prośby nie da się zatwierdzić, a po terminie nikt jej nie zatwierdzi
    CONSTRAINT "emergency_access_requests_second_operator" CHECK (
      "status" <> 'APPROVED'
      OR ("decidedByOperatorId" <> "requestedByOperatorId" AND "decidedAt" < "expiresAt")
    ),
    CONSTRAINT "emergency_access_requests_operator_names" CHECK (
      char_length("requestedByOperatorName") BETWEEN 1 AND 120
      AND char_length("decidedByOperatorName") BETWEEN 1 AND 120
    )
);

-- CreateTable
CREATE TABLE "public"."emergency_access_request_products" (
    "organizationId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "productId" UUID NOT NULL,

    CONSTRAINT "emergency_access_request_products_pkey" PRIMARY KEY ("organizationId", "requestId", "productId")
);

-- CreateIndex
CREATE UNIQUE INDEX "emergency_access_requests_organizationId_id_key"
  ON "public"."emergency_access_requests"("organizationId", "id");
CREATE INDEX "emergency_access_request_products_productId_idx"
  ON "public"."emergency_access_request_products"("productId");

-- AddForeignKey
ALTER TABLE "public"."emergency_access_requests"
  ADD CONSTRAINT "emergency_access_requests_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "public"."organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."emergency_access_request_products"
  ADD CONSTRAINT "emergency_access_request_products_organizationId_requestId_fkey"
  FOREIGN KEY ("organizationId", "requestId") REFERENCES "public"."emergency_access_requests"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "emergency_access_request_products_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "public"."products"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Uprawnienia roli aplikacji: prośbę można tylko złożyć i raz rozstrzygnąć
REVOKE ALL ON "public"."emergency_access_requests", "public"."emergency_access_request_products" FROM core_app;
GRANT SELECT, INSERT ON "public"."emergency_access_requests", "public"."emergency_access_request_products" TO core_app;
GRANT UPDATE ("status", "decidedAt", "decidedByOperatorId", "decidedByOperatorName")
  ON "public"."emergency_access_requests" TO core_app;

CREATE FUNCTION "public"."emergency_access_requests_decide_once"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'Prośba o dostęp awaryjny musi czekać na decyzję drugiego operatora';
    END IF;
    RAISE EXCEPTION 'Rozstrzygniętej prośby o dostęp awaryjny nie można zmienić';
  END;
  $$;

CREATE TRIGGER emergency_access_requests_starts_pending
  BEFORE INSERT ON "public"."emergency_access_requests"
  FOR EACH ROW
  WHEN (NEW."status" <> 'PENDING')
  EXECUTE FUNCTION "public"."emergency_access_requests_decide_once"();

CREATE TRIGGER emergency_access_requests_decide_once
  BEFORE UPDATE ON "public"."emergency_access_requests"
  FOR EACH ROW
  WHEN (OLD."status" <> 'PENDING')
  EXECUTE FUNCTION "public"."emergency_access_requests_decide_once"();

-- Drugi operator zatwierdza dokładnie to, co widzi: po decyzji nie da się dopisać aplikacji
CREATE FUNCTION "public"."emergency_access_request_products_pending"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM 1 FROM "public"."emergency_access_requests" r
    WHERE r."organizationId" = NEW."organizationId" AND r."id" = NEW."requestId" AND r."status" = 'PENDING'
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rozstrzygniętej prośby o dostęp awaryjny nie można zmienić';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER emergency_access_request_products_pending
  BEFORE INSERT ON "public"."emergency_access_request_products"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."emergency_access_request_products_pending"();

-- RLS: pełna izolacja firm
ALTER TABLE "public"."emergency_access_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."emergency_access_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."emergency_access_request_products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."emergency_access_request_products" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "public"."emergency_access_requests"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

CREATE POLICY tenant_isolation ON "public"."emergency_access_request_products"
  USING ("organizationId" = "public"."current_organization_id"())
  WITH CHECK ("organizationId" = "public"."current_organization_id"());

-- ── Dostęp awaryjny i zakończenie zgody przez operatora ───────────────────────────────────────────
ALTER TABLE "public"."support_access_grants"
  ADD COLUMN "emergencyRequestId" UUID,
  ADD COLUMN "revokedByOperatorId" UUID,
  ADD COLUMN "revokedByOperatorName" TEXT;

CREATE UNIQUE INDEX "support_access_grants_organizationId_emergencyRequestId_key"
  ON "public"."support_access_grants"("organizationId", "emergencyRequestId");

ALTER TABLE "public"."support_access_grants"
  ADD CONSTRAINT "support_access_grants_organizationId_emergencyRequestId_fkey"
  FOREIGN KEY ("organizationId", "emergencyRequestId")
  REFERENCES "public"."emergency_access_requests"("organizationId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "support_access_grants_emergency" CHECK (
    ("kind" = 'EMERGENCY') = ("emergencyRequestId" IS NOT NULL)
    AND ("kind" <> 'EMERGENCY' OR (
      "reason" IS NOT NULL AND "grantedByAccountId" IS NULL AND "expiresAt" <= "startsAt" + interval '24 hours'
    ))
  ),
  -- Zgodę kończy albo osoba z firmy, albo operator
  ADD CONSTRAINT "support_access_grants_revoked_by" CHECK (
    ("revokedByOperatorId" IS NULL) = ("revokedByOperatorName" IS NULL)
    AND ("revokedByOperatorId" IS NULL OR ("status" = 'REVOKED' AND "revokedByAccountId" IS NULL))
    AND char_length("revokedByOperatorName") BETWEEN 1 AND 120
  );

GRANT UPDATE ("revokedByOperatorId", "revokedByOperatorName") ON "public"."support_access_grants" TO core_app;

-- Bez zatwierdzonej prośby nie ma dostępu awaryjnego, a jego czas i powód są z prośby
CREATE FUNCTION "public"."support_access_grants_emergency_approved"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM "public"."emergency_access_requests" r
      WHERE r."organizationId" = NEW."organizationId" AND r."id" = NEW."emergencyRequestId"
        AND r."status" = 'APPROVED' AND r."reason" = NEW."reason"
        AND NEW."startsAt" = r."decidedAt"
        AND NEW."expiresAt" = NEW."startsAt" + make_interval(hours => r."durationHours")
    ) THEN
      RAISE EXCEPTION 'Dostęp awaryjny wymaga prośby zatwierdzonej przez drugiego operatora';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER support_access_grants_emergency_approved
  BEFORE INSERT ON "public"."support_access_grants"
  FOR EACH ROW
  WHEN (NEW."kind" = 'EMERGENCY')
  EXECUTE FUNCTION "public"."support_access_grants_emergency_approved"();

-- Zakres dostępu awaryjnego też jest z prośby: aplikacji, której nikt nie zatwierdził, nie da się dopisać
CREATE FUNCTION "public"."support_access_grant_products_emergency_approved"()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM "public"."support_access_grants" g
      WHERE g."organizationId" = NEW."organizationId" AND g."id" = NEW."grantId" AND g."kind" = 'EMERGENCY'
        AND NOT EXISTS (
          SELECT 1 FROM "public"."emergency_access_request_products" p
          WHERE p."organizationId" = g."organizationId" AND p."requestId" = g."emergencyRequestId"
            AND p."productId" = NEW."productId"
        )
    ) THEN
      RAISE EXCEPTION 'Dostęp awaryjny nie obejmuje tej aplikacji';
    END IF;
    RETURN NEW;
  END;
  $$;

CREATE TRIGGER support_access_grant_products_emergency_approved
  BEFORE INSERT ON "public"."support_access_grant_products"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."support_access_grant_products_emergency_approved"();

-- ── Dziennik i powtórzenia żądań ──────────────────────────────────────────────────────────────────
-- Operator nie ma konta w firmie, więc jego imię i nazwisko zapisuje się przy wpisie, w brzmieniu z tej chwili
ALTER TABLE "public"."audit_log" ADD COLUMN "actorOperatorName" TEXT;
ALTER TABLE "public"."audit_log" ADD CONSTRAINT "audit_log_operator_name" CHECK (
  "actorOperatorName" IS NULL OR ("actorType" = 'OPERATOR' AND char_length("actorOperatorName") BETWEEN 1 AND 120)
);

ALTER TABLE "public"."idempotency_keys"
  DROP CONSTRAINT "idempotency_keys_principal_format",
  ADD CONSTRAINT "idempotency_keys_principal_format" CHECK ("principal" ~ '^(account|client|operator):.+');

-- ── Wyszukiwanie ponad granicą firm ───────────────────────────────────────────────────────────────
-- Funkcje należą do roli core_lookup (BYPASSRLS) i używają zegara bazy now().

-- Dane do tokenu wsparcia: od teraz jedno wejście trwa najwyżej 12 godzin, nawet przy dłuższej zgodzie. Operator,
-- któremu wyłączono konto, nie zostaje więc w aplikacji do końca zgody (do 7 dni).
CREATE OR REPLACE FUNCTION "public"."support_access_entry_claims"(p_entry_id uuid)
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
           p."registrationClientId" AS "clientId", e."enteredAt",
           LEAST(g."expiresAt", e."enteredAt" + interval '12 hours') AS "expiresAt"
    FROM "public"."support_access_entries" e
    JOIN "public"."support_access_grants" g
      ON g."organizationId" = e."organizationId" AND g."id" = e."grantId"
    JOIN "public"."organizations" o ON o."id" = e."organizationId"
    JOIN "public"."products" p ON p."id" = e."productId"
    WHERE e."id" = p_entry_id
      AND e."enteredAt" > now() - interval '12 hours'
      AND g."status" = 'ACTIVE' AND g."startsAt" <= now() AND g."expiresAt" > now()
      AND o."status" NOT IN ('SUSPENDED', 'DELETED')
      AND p."registrationClientId" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "public"."entitlements" t
        WHERE t."organizationId" = e."organizationId" AND t."productId" = e."productId"
          AND t."status" = 'ACTIVE' AND t."startsAt" <= now() AND (t."endsAt" IS NULL OR t."endsAt" > now())
      );
  $$;

-- Lista firm dla operatorów (ADR-0040): od najnowszych, bez żadnych danych z produktów
CREATE FUNCTION "public"."admin_organizations"(p_search text, p_after uuid, p_limit integer)
  RETURNS TABLE (
    "id" uuid,
    "name" text,
    "status" "public"."OrganizationStatus",
    "createdAt" timestamptz,
    "primaryDomain" text,
    "activeAccounts" integer,
    "products" text[]
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 201 THEN
      RAISE EXCEPTION 'p_limit musi być w zakresie 1..201';
    END IF;

    RETURN QUERY
    SELECT o."id", o."name", o."status", o."createdAt",
           (SELECT d."domain"::text FROM "public"."organization_domains" d
            WHERE d."organizationId" = o."id" AND d."isPrimary" LIMIT 1),
           (SELECT count(*)::integer FROM "public"."accounts" a
            WHERE a."organizationId" = o."id" AND a."status" = 'ACTIVE'),
           ARRAY(SELECT DISTINCT p."key" FROM "public"."entitlements" t
                 JOIN "public"."products" p ON p."id" = t."productId"
                 WHERE t."organizationId" = o."id" AND t."status" = 'ACTIVE' AND t."startsAt" <= now()
                   AND (t."endsAt" IS NULL OR t."endsAt" > now())
                 ORDER BY p."key")
    FROM "public"."organizations" o
    WHERE (p_after IS NULL OR o."id" < p_after)
      AND (
        p_search IS NULL
        OR strpos(lower(o."name"), lower(p_search)) > 0
        OR EXISTS (
          SELECT 1 FROM "public"."organization_domains" d
          WHERE d."organizationId" = o."id" AND strpos(lower(d."domain"::text), lower(p_search)) > 0
        )
      )
    ORDER BY o."id" DESC
    LIMIT p_limit;
  END;
  $$;

-- Działające zgody we wszystkich firmach, tylko identyfikatory
CREATE FUNCTION "public"."admin_support_access_active"(p_after uuid, p_limit integer)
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
    SELECT g."organizationId", g."id"
    FROM "public"."support_access_grants" g
    WHERE g."status" = 'ACTIVE' AND g."expiresAt" > now() AND (p_after IS NULL OR g."id" < p_after)
    ORDER BY g."id" DESC
    LIMIT p_limit;
  END;
  $$;

-- Prośby o dostęp awaryjny we wszystkich firmach, tylko identyfikatory; p_pending zostawia czekające na decyzję
CREATE FUNCTION "public"."admin_emergency_access_requests"(p_pending boolean, p_after uuid, p_limit integer)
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
    SELECT r."organizationId", r."id"
    FROM "public"."emergency_access_requests" r
    WHERE (NOT p_pending OR (r."status" = 'PENDING' AND r."expiresAt" > now()))
      AND (p_after IS NULL OR r."id" < p_after)
    ORDER BY r."id" DESC
    LIMIT p_limit;
  END;
  $$;

GRANT SELECT ("id", "organizationId", "status", "expiresAt") ON "public"."emergency_access_requests" TO core_lookup;

GRANT CREATE ON SCHEMA "public" TO core_lookup;
ALTER FUNCTION "public"."admin_organizations"(text, uuid, integer) OWNER TO core_lookup;
ALTER FUNCTION "public"."admin_support_access_active"(uuid, integer) OWNER TO core_lookup;
ALTER FUNCTION "public"."admin_emergency_access_requests"(boolean, uuid, integer) OWNER TO core_lookup;
REVOKE CREATE ON SCHEMA "public" FROM core_lookup;
REVOKE ALL ON FUNCTION "public"."admin_organizations"(text, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."admin_support_access_active"(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."admin_emergency_access_requests"(boolean, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."admin_organizations"(text, uuid, integer) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."admin_support_access_active"(uuid, integer) TO core_app;
GRANT EXECUTE ON FUNCTION "public"."admin_emergency_access_requests"(boolean, uuid, integer) TO core_app;

-- ── Koniec klienta maszynowego MonoriseAdmin ──────────────────────────────────────────────────────
DELETE FROM "auth"."oauth_clients" WHERE "clientId" = 'monorise-admin';
