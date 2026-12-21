-- The evidence brief a demand is drafted from, cached per case against a
-- fingerprint of its source documents. Additive: no existing table changes.
-- Deployed environments receive this through the entrypoint's `prisma db push`;
-- the statements are idempotent so they can also be applied by hand beforehand.
CREATE TABLE IF NOT EXISTS "demand_evidence_briefs" (
    "id" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "model" TEXT,
    "brief" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "demand_evidence_briefs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "demand_evidence_briefs_assessmentId_fingerprint_key" ON "demand_evidence_briefs"("assessmentId", "fingerprint");
CREATE INDEX IF NOT EXISTS "demand_evidence_briefs_assessmentId_createdAt_idx" ON "demand_evidence_briefs"("assessmentId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "demand_evidence_briefs" ADD CONSTRAINT "demand_evidence_briefs_assessmentId_fkey"
        FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
