-- Idempotency keys for assessment creation: the SHA-256 of the submitter scope
-- and the client's Idempotency-Key, one row per keyed case. Additive: a new,
-- empty table; no existing table's rows change. Deployed environments receive
-- this through the entrypoint's `prisma db push`; the statements are idempotent
-- so they can also be applied by hand beforehand.
CREATE TABLE IF NOT EXISTS "assessment_creation_keys" (
    "key" VARCHAR(64) NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assessment_creation_keys_pkey" PRIMARY KEY ("key")
);

CREATE UNIQUE INDEX IF NOT EXISTS "assessment_creation_keys_assessmentId_key" ON "assessment_creation_keys"("assessmentId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assessment_creation_keys_assessmentId_fkey') THEN
    ALTER TABLE "assessment_creation_keys" ADD CONSTRAINT "assessment_creation_keys_assessmentId_fkey"
      FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
