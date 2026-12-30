CREATE TABLE "case_ai_job_lanes" (
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "latestJobId" TEXT,
    "nextDispatchAt" TIMESTAMP(3),
    CONSTRAINT "case_ai_job_lanes_pkey" PRIMARY KEY ("tenantId", "assessmentId", "operation"),
    CONSTRAINT "case_ai_job_lanes_assessmentId_fkey" FOREIGN KEY ("assessmentId")
        REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "case_ai_jobs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseVersion" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "holdUntil" TIMESTAMP(3),
    "availableAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "failureCode" TEXT,
    "cachedResult" JSONB,
    "cacheUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "case_ai_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "case_ai_jobs_tenantId_assessmentId_operation_fkey" FOREIGN KEY ("tenantId", "assessmentId", "operation")
        REFERENCES "case_ai_job_lanes"("tenantId", "assessmentId", "operation") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "case_ai_jobs_status_check" CHECK ("status" IN ('queued', 'leased', 'dispatching', 'succeeded', 'terminal', 'stale', 'ambiguous')),
    CONSTRAINT "case_ai_jobs_counters_check" CHECK ("attempts" >= 0 AND "leaseVersion" >= 0)
);

CREATE TABLE "case_ai_token_debits" (
    "id" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "tokens" INTEGER NOT NULL CHECK ("tokens" > 0),
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "case_ai_token_debits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "case_ai_job_lanes_assessmentId_idx" ON "case_ai_job_lanes"("assessmentId");
CREATE UNIQUE INDEX "case_ai_jobs_material_key" ON "case_ai_jobs"("tenantId", "assessmentId", "operation", "fingerprint", "promptVersion", "policyVersion");
CREATE INDEX "case_ai_jobs_status_availableAt_idx" ON "case_ai_jobs"("status", "availableAt");
CREATE INDEX "case_ai_jobs_status_leaseUntil_idx" ON "case_ai_jobs"("status", "leaseUntil");
CREATE INDEX "case_ai_jobs_assessmentId_status_idx" ON "case_ai_jobs"("assessmentId", "status");
CREATE INDEX "case_ai_jobs_tenantId_status_idx" ON "case_ai_jobs"("tenantId", "status");
CREATE INDEX "case_ai_jobs_provider_status_idx" ON "case_ai_jobs"("provider", "status");
CREATE INDEX "case_ai_token_debits_provider_reservedAt_idx" ON "case_ai_token_debits"("provider", "reservedAt");
CREATE INDEX "case_ai_token_debits_tenantId_reservedAt_idx" ON "case_ai_token_debits"("tenantId", "reservedAt");
CREATE INDEX "case_ai_token_debits_assessmentId_reservedAt_idx" ON "case_ai_token_debits"("assessmentId", "reservedAt");
