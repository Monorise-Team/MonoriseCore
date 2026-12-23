-- Uprawnienia, które operator Monorise dostaje w trybie wsparcia (ADR-0119, MonoriseCore#222).
-- Domyślnie żadne: oznacza je dopiero produkt w swoim manifeście.
ALTER TABLE "public"."permissions" ADD COLUMN "supportAccess" BOOLEAN NOT NULL DEFAULT false;

-- Dane wrażliwe i ustawienia firmy (requiresMfa) oraz uprawnienia platformy (bez produktu) nie są dla wsparcia.
ALTER TABLE "public"."permissions" ADD CONSTRAINT "permissions_support_access_check"
  CHECK (NOT "supportAccess" OR (NOT "requiresMfa" AND "productId" IS NOT NULL));
