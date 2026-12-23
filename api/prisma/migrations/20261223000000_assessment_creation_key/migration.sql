-- Idempotency for assessment creation: a hash of the submitter scope and the
-- client's Idempotency-Key. Additive: nullable column, existing rows stay null.
-- Deployed environments receive this through the entrypoint's `prisma db push`;
-- the statements are idempotent so they can also be applied by hand beforehand.
ALTER TABLE "assessments" ADD COLUMN IF NOT EXISTS "creationKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "assessments_creationKey_key" ON "assessments"("creationKey");
