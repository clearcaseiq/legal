-- Expand quality reports into an attorney dispute/refund workflow.
DROP INDEX IF EXISTS "quality_reports_leadId_key";

ALTER TABLE "quality_reports"
  ADD COLUMN "disputeType" TEXT,
  ADD COLUMN "requestedResolution" TEXT,
  ADD COLUMN "resolvedResolution" TEXT,
  ADD COLUMN "refundPaymentLink" TEXT,
  ADD COLUMN "resolvedById" TEXT,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "slaDueAt" TIMESTAMP(3),
  ADD COLUMN "slaBreachedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "quality_reports_leadId_reportedBy_key"
  ON "quality_reports"("leadId", "reportedBy");
CREATE INDEX "quality_reports_status_slaDueAt_idx"
  ON "quality_reports"("status", "slaDueAt");
CREATE INDEX "quality_reports_reportedBy_createdAt_idx"
  ON "quality_reports"("reportedBy", "createdAt");

ALTER TABLE "quality_reports"
  ADD CONSTRAINT "quality_reports_resolvedById_fkey"
  FOREIGN KEY ("resolvedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
