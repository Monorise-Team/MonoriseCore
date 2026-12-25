-- Logowanie telefonu kodem QR (ADR-0126, MonoriseCore#280). Jeden wiersz na konto: nowy kod zastępuje poprzedni.
-- Kod i klucz telefonu są tylko jako skróty SHA-256 losowych 32 bajtów. Usunięcie sesji komputera (wylogowanie,
-- nowe hasło, wyłączenie konta) usuwa też kod. Tabela logowania, jak reszta schematu "auth", nie ma danych firmy.
-- Prawa core_app daje ALTER DEFAULT PRIVILEGES z migracji 20261123000001_rls.
CREATE TABLE "auth"."qr_sign_ins" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "mfa" BOOLEAN NOT NULL,
    "amr" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "phoneKeyHash" TEXT,
    "clientId" TEXT,
    "device" TEXT,
    "number" SMALLINT,
    "approvedAt" TIMESTAMPTZ(3),

    CONSTRAINT "qr_sign_ins_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "qr_sign_ins_phone_complete" CHECK (
      num_nonnulls("phoneKeyHash", "clientId", "device", "number") IN (0, 4)
    ),
    CONSTRAINT "qr_sign_ins_number_two_digits" CHECK ("number" BETWEEN 10 AND 99),
    CONSTRAINT "qr_sign_ins_approved_after_scan" CHECK ("approvedAt" IS NULL OR "phoneKeyHash" IS NOT NULL)
);

CREATE UNIQUE INDEX "qr_sign_ins_codeHash_key" ON "auth"."qr_sign_ins"("codeHash");
CREATE UNIQUE INDEX "qr_sign_ins_userId_key" ON "auth"."qr_sign_ins"("userId");
CREATE UNIQUE INDEX "qr_sign_ins_phoneKeyHash_key" ON "auth"."qr_sign_ins"("phoneKeyHash");
CREATE INDEX "qr_sign_ins_sessionId_idx" ON "auth"."qr_sign_ins"("sessionId");
CREATE INDEX "qr_sign_ins_expiresAt_idx" ON "auth"."qr_sign_ins"("expiresAt");

ALTER TABLE "auth"."qr_sign_ins" ADD CONSTRAINT "qr_sign_ins_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "auth"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "auth"."qr_sign_ins" ADD CONSTRAINT "qr_sign_ins_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "auth"."sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
