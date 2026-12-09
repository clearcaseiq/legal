-- Firm-owned e-signature credentials (BYO Dropbox Sign).
-- ClearCaseIQ Sign remains the platform default; firms may store their own
-- Dropbox Sign API key so signature traffic bills to their Dropbox account.

CREATE TABLE IF NOT EXISTS "esign_connections" (
  "id" TEXT PRIMARY KEY,
  "lawFirmId" TEXT NOT NULL,
  "createdByUserId" TEXT,
  "provider" TEXT NOT NULL,
  "apiKeyEncrypted" TEXT,
  "externalAccountId" TEXT,
  "externalAccountEmail" TEXT,
  "status" TEXT NOT NULL DEFAULT 'disconnected',
  "lastError" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "esign_connections_lawFirmId_fkey"
    FOREIGN KEY ("lawFirmId") REFERENCES "law_firms"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "esign_connections_lawFirmId_provider_key"
  ON "esign_connections"("lawFirmId", "provider");
CREATE INDEX IF NOT EXISTS "esign_connections_lawFirmId_idx"
  ON "esign_connections"("lawFirmId");
CREATE INDEX IF NOT EXISTS "esign_connections_provider_status_idx"
  ON "esign_connections"("provider", "status");
