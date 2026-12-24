-- Limit błędnych haseł (ADR-0024, MonoriseCore#262). Licznik jest w bazie, żeby działał przy kilku serwerach
-- logowania. Klucz to skrót HMAC (konto, znane urządzenie, adres sieciowy albo sesja), więc tabela nie zawiera
-- adresów e-mail ani IP i nie ma powiązania z firmą ani kontem: tak samo liczy próby na nieistniejące konto.
-- Prawa core_app daje ALTER DEFAULT PRIVILEGES z migracji 20261123000001_rls.
CREATE TABLE "auth"."password_attempts" (
    "key" TEXT NOT NULL,
    "failures" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_attempts_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "password_attempts_failures_nonnegative" CHECK ("failures" >= 0)
);

CREATE INDEX "password_attempts_expiresAt_idx" ON "auth"."password_attempts"("expiresAt");
