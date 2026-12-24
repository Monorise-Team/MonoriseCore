-- Rola core_lookup bez BYPASSRLS (MonoriseCore#256). Na AWS (RDS) nie da się nadać tej cechy, bo konto główne bazy
-- nie jest superużytkownikiem. Funkcje SECURITY DEFINER tej roli dostają dostęp ponad granicą firm przez polityki RLS.
--
-- Warunek `current_user = 'core_lookup'` jest konieczny: core_owner jest członkiem core_lookup, więc polityka z samym
-- `USING (true)` zdjęłaby RLS także z właściciela tabel. `current_user` to core_lookup tylko wewnątrz tych funkcji.
-- Zakres działań (SELECT, UPDATE kolumn, DELETE) dalej ograniczają prawa do tabel, a core_app nie dotyczy nic z tego.

CREATE POLICY "core_lookup_access" ON "public"."accounts" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."data_export_parts" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."data_exports" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."data_request_parts" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."data_requests" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."emergency_access_requests" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."entitlements" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."idempotency_keys" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."invitations" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."mail_outbox" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."organization_domains" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."organizations" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."outbox_events" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."push_devices" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."push_outbox" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."support_access_entries" TO core_lookup USING (current_user = 'core_lookup');
CREATE POLICY "core_lookup_access" ON "public"."support_access_grants" TO core_lookup USING (current_user = 'core_lookup');
