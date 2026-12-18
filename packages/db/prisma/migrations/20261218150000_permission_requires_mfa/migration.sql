-- Uprawnienia wymagające MFA (ADR-0117). Osoba, która ma takie uprawnienie w dowolnym zakresie, musi mieć
-- drugi składnik logowania. Produkty oznaczają je w manifeście (`mfa: true`); w Core wymaga go każde
-- uprawnienie `core.*` poza `core.audit.read` (Core API ustawia to też przy starcie, przy rejestracji
-- swoich uprawnień).

-- AlterTable
ALTER TABLE "permissions" ADD COLUMN     "requiresMfa" BOOLEAN NOT NULL DEFAULT false;

UPDATE "permissions" SET "requiresMfa" = true WHERE "productId" IS NULL AND "key" <> 'core.audit.read';
