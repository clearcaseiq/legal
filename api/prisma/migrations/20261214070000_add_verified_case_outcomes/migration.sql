ALTER TABLE "case_outcomes"
  ADD COLUMN "sourceReference" TEXT,
  ADD COLUMN "verificationStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN "verificationProvenance" TEXT,
  ADD COLUMN "evidenceMetadata" TEXT,
  ADD COLUMN "verificationNote" TEXT,
  ADD COLUMN "verifiedById" TEXT,
  ADD COLUMN "verifiedAt" TIMESTAMP(3);

CREATE INDEX "case_outcomes_verificationStatus_createdAt_idx"
  ON "case_outcomes"("verificationStatus", "createdAt");

CREATE INDEX "case_outcomes_source_sourceReference_idx"
  ON "case_outcomes"("source", "sourceReference");
