-- Uprawnienia roli aplikacji logowania operatorów (operators_app). Zasada: aplikacja sprawdza, kim jest operator,
-- ale nie może go dodać, włączyć ani wystawić mu linku. Przejęcie samej aplikacji nie daje więc nowego konta;
-- konta zakłada polecenie w terminalu rolą właściciela tabel (operators_owner).
REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM PUBLIC;
GRANT USAGE ON SCHEMA "public" TO operators_app;

GRANT SELECT ON "operators", "operator_invitations" TO operators_app;
-- Link do dodania klucza aplikacja może tylko oznaczyć jako użyty
GRANT UPDATE ("usedAt") ON "operator_invitations" TO operators_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON "operator_passkeys", "operator_sessions", "operator_verifications" TO operators_app;
GRANT SELECT, INSERT ON "operator_events", "jwks" TO operators_app;

-- Aplikacje i ich API rejestruje tylko polecenie w terminalu (pnpm operator client)
GRANT SELECT ON "oauth_clients", "oauth_resources", "oauth_client_resources" TO operators_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON "oauth_refresh_tokens", "oauth_access_tokens", "oauth_consents", "oauth_client_assertions" TO operators_app;

-- Operator nie ma hasła ani konta z innego serwisu. Tabelę wymusza biblioteka logowania, a baza trzyma ją pustą.
ALTER TABLE "operator_credentials" ADD CONSTRAINT "operator_credentials_always_empty_check" CHECK (false);

-- Link: ważny najwyżej 24 godziny (z minutą na różnicę zegarów)
ALTER TABLE "operator_invitations"
  ADD CONSTRAINT "operator_invitations_expiry_check"
  CHECK ("expiresAt" <= "createdAt" + interval '24 hours 1 minute');

-- Wpisów dziennika nie zmieni nikt, także właściciel tabel (jak audit_log w Core). Usuwać może tylko właściciel,
-- na potrzeby okresu przechowywania (ADR-0041).
CREATE FUNCTION "public"."prevent_operator_event_update"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  RAISE EXCEPTION 'Operator events are immutable and cannot be updated'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER "operator_events_prevent_update"
  BEFORE UPDATE
  ON "public"."operator_events"
  FOR EACH STATEMENT
  EXECUTE FUNCTION "public"."prevent_operator_event_update"();
