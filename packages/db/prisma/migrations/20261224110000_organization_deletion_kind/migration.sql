-- Usunięcie firmy po końcu umowy (ADR-0041, ADR-0120, MonoriseCore#216): nowy rodzaj zlecenia danych.
-- Osobna migracja, bo PostgreSQL pozwala użyć nowej wartości typu dopiero po zatwierdzeniu transakcji.
ALTER TYPE "public"."DataRequestKind" ADD VALUE 'ORGANIZATION_DELETION';
