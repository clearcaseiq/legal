CREATE TABLE "prediction_discrepancies" (
  "id" TEXT NOT NULL,
  "reviewId" TEXT NOT NULL,
  "predictionId" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "valuationDelta" JSONB,
  "liabilityDelta" JSONB,
  "evidenceDelta" JSONB,
  "acceptanceDelta" JSONB NOT NULL,
  "severity" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "reviewUpdatedAt" TIMESTAMP(3) NOT NULL,
  "materializedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  "decidedById" TEXT,
  "dismissalReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "prediction_discrepancies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prediction_discrepancies_reviewId_key" ON "prediction_discrepancies"("reviewId");
CREATE INDEX "prediction_discrepancies_status_severity_createdAt_idx" ON "prediction_discrepancies"("status", "severity", "createdAt");
CREATE INDEX "prediction_discrepancies_assessmentId_idx" ON "prediction_discrepancies"("assessmentId");
CREATE INDEX "prediction_discrepancies_predictionId_idx" ON "prediction_discrepancies"("predictionId");

CREATE TABLE "approved_correction_examples" (
  "id" TEXT NOT NULL,
  "discrepancyId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL DEFAULT 'valuation_calibration_v1',
  "snapshot" JSONB NOT NULL,
  "snapshotHash" VARCHAR(64) NOT NULL,
  "weight" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "holdout" BOOLEAN NOT NULL,
  "approvedById" TEXT NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approved_correction_examples_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "approved_correction_examples_discrepancyId_key" ON "approved_correction_examples"("discrepancyId");
CREATE INDEX "approved_correction_examples_purpose_holdout_idx" ON "approved_correction_examples"("purpose", "holdout");
CREATE INDEX "approved_correction_examples_snapshotHash_idx" ON "approved_correction_examples"("snapshotHash");

CREATE TABLE "calibration_runs" (
  "id" TEXT NOT NULL,
  "activeKey" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending_approval',
  "datasetHash" VARCHAR(64) NOT NULL,
  "datasetSize" INTEGER NOT NULL,
  "trainingSize" INTEGER NOT NULL,
  "holdoutSize" INTEGER NOT NULL,
  "candidateVersion" TEXT NOT NULL,
  "candidateCalibration" JSONB NOT NULL,
  "baselineCalibration" JSONB NOT NULL,
  "beforeMetrics" JSONB NOT NULL,
  "afterMetrics" JSONB NOT NULL,
  "holdoutBeforeMetrics" JSONB NOT NULL,
  "holdoutAfterMetrics" JSONB NOT NULL,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  "deployedAt" TIMESTAMP(3),
  "rejectedAt" TIMESTAMP(3),
  "rejectionReason" TEXT,
  "rolledBackAt" TIMESTAMP(3),
  "rolledBackById" TEXT,
  "rollbackReason" TEXT,
  CONSTRAINT "calibration_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "calibration_runs_status_createdAt_idx" ON "calibration_runs"("status", "createdAt");
CREATE INDEX "calibration_runs_datasetHash_idx" ON "calibration_runs"("datasetHash");
CREATE UNIQUE INDEX "calibration_runs_activeKey_key" ON "calibration_runs"("activeKey");

ALTER TABLE "prediction_discrepancies" ADD CONSTRAINT "prediction_discrepancies_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "attorney_case_reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prediction_discrepancies" ADD CONSTRAINT "prediction_discrepancies_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "predictions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "prediction_discrepancies" ADD CONSTRAINT "prediction_discrepancies_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "approved_correction_examples" ADD CONSTRAINT "approved_correction_examples_discrepancyId_fkey" FOREIGN KEY ("discrepancyId") REFERENCES "prediction_discrepancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
