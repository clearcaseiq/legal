-- Shadow comparisons, promotion reviews, and lien negotiation records.
-- Additive. Promotion does not change the live prediction mode.

CREATE TABLE IF NOT EXISTS "prediction_shadow_comparisons" (
  "id" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "predictionId" TEXT,
  "heuristicModelVersion" TEXT NOT NULL,
  "shadowModelVersion" TEXT NOT NULL,
  "heuristicOverall" DOUBLE PRECISION,
  "shadowOverall" DOUBLE PRECISION,
  "absoluteGap" DOUBLE PRECISION,
  "leakageFlags" TEXT,
  "leaked" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prediction_shadow_comparisons_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "prediction_shadow_comparisons_assessmentId_createdAt_idx"
  ON "prediction_shadow_comparisons"("assessmentId", "createdAt");
CREATE INDEX IF NOT EXISTS "prediction_shadow_comparisons_leaked_createdAt_idx"
  ON "prediction_shadow_comparisons"("leaked", "createdAt");

CREATE TABLE IF NOT EXISTS "prediction_promotion_decisions" (
  "id" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "comparisonCount" INTEGER NOT NULL,
  "leakedCount" INTEGER NOT NULL,
  "medianAbsoluteGap" DOUBLE PRECISION,
  "decidedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "prediction_promotion_decisions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "prediction_promotion_decisions_createdAt_idx"
  ON "prediction_promotion_decisions"("createdAt");

CREATE TABLE IF NOT EXISTS "lien_negotiations" (
  "id" TEXT NOT NULL,
  "lienHolderId" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "amount" DOUBLE PRECISION,
  "note" TEXT,
  "documentName" TEXT,
  "actorId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lien_negotiations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "lien_negotiations_lienHolderId_createdAt_idx"
  ON "lien_negotiations"("lienHolderId", "createdAt");
CREATE INDEX IF NOT EXISTS "lien_negotiations_assessmentId_createdAt_idx"
  ON "lien_negotiations"("assessmentId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "lien_negotiations"
    ADD CONSTRAINT "lien_negotiations_lienHolderId_fkey"
    FOREIGN KEY ("lienHolderId") REFERENCES "lien_holders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
