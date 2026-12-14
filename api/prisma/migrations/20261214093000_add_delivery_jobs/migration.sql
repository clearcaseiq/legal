CREATE TABLE "delivery_jobs" (
    "id" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "leadId" TEXT,
    "documentRequestId" TEXT,
    "caseLetterId" TEXT,
    "demandLetterId" TEXT,
    "demandPackageId" TEXT,
    "providerId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "idempotencyKey" TEXT NOT NULL,
    "containsPhi" BOOLEAN NOT NULL DEFAULT false,
    "destination" JSONB,
    "payload" JSONB,
    "externalId" TEXT,
    "retrievalReference" TEXT,
    "attemptsCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "lastError" TEXT,
    "createdById" TEXT,
    "createdByEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "delivery_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "delivery_attempts" (
    "id" TEXT NOT NULL,
    "deliveryJobId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "providerStatus" TEXT,
    "externalId" TEXT,
    "error" TEXT,
    "response" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "delivery_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "delivery_status_history" (
    "id" TEXT NOT NULL,
    "deliveryJobId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'system',
    "detail" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_status_history_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "delivery_jobs_idempotencyKey_key" ON "delivery_jobs"("idempotencyKey");
CREATE INDEX "delivery_jobs_assessmentId_createdAt_idx" ON "delivery_jobs"("assessmentId", "createdAt");
CREATE INDEX "delivery_jobs_leadId_createdAt_idx" ON "delivery_jobs"("leadId", "createdAt");
CREATE INDEX "delivery_jobs_status_nextAttemptAt_idx" ON "delivery_jobs"("status", "nextAttemptAt");
CREATE INDEX "delivery_jobs_documentRequestId_idx" ON "delivery_jobs"("documentRequestId");
CREATE INDEX "delivery_jobs_caseLetterId_idx" ON "delivery_jobs"("caseLetterId");
CREATE INDEX "delivery_jobs_demandLetterId_idx" ON "delivery_jobs"("demandLetterId");
CREATE UNIQUE INDEX "delivery_attempts_deliveryJobId_attemptNumber_key" ON "delivery_attempts"("deliveryJobId", "attemptNumber");
CREATE INDEX "delivery_attempts_deliveryJobId_startedAt_idx" ON "delivery_attempts"("deliveryJobId", "startedAt");
CREATE INDEX "delivery_status_history_deliveryJobId_createdAt_idx" ON "delivery_status_history"("deliveryJobId", "createdAt");

ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "lead_submissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_documentRequestId_fkey" FOREIGN KEY ("documentRequestId") REFERENCES "document_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_caseLetterId_fkey" FOREIGN KEY ("caseLetterId") REFERENCES "case_letters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_demandLetterId_fkey" FOREIGN KEY ("demandLetterId") REFERENCES "demand_letters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_demandPackageId_fkey" FOREIGN KEY ("demandPackageId") REFERENCES "demand_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "delivery_attempts" ADD CONSTRAINT "delivery_attempts_deliveryJobId_fkey" FOREIGN KEY ("deliveryJobId") REFERENCES "delivery_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "delivery_status_history" ADD CONSTRAINT "delivery_status_history_deliveryJobId_fkey" FOREIGN KEY ("deliveryJobId") REFERENCES "delivery_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "feature_toggles" ("id", "key", "description", "enabled", "scope", "createdAt", "updatedAt")
SELECT 'delivery_master_' || substr(md5(random()::text), 1, 8), 'DELIVERY_JOBS_ENABLED', 'Master switch for provider-neutral delivery jobs.', false, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "feature_toggles" WHERE "key" = 'DELIVERY_JOBS_ENABLED' AND "scope" = 'global' AND "lawFirmId" IS NULL AND "userId" IS NULL);

INSERT INTO "feature_toggles" ("id", "key", "description", "enabled", "scope", "createdAt", "updatedAt")
SELECT 'delivery_manual_' || substr(md5(random()::text), 1, 8), 'DELIVERY_PROVIDER_MANUAL_ENABLED', 'Track manual download/send delivery handoffs.', false, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "feature_toggles" WHERE "key" = 'DELIVERY_PROVIDER_MANUAL_ENABLED' AND "scope" = 'global' AND "lawFirmId" IS NULL AND "userId" IS NULL);

INSERT INTO "feature_toggles" ("id", "key", "description", "enabled", "scope", "createdAt", "updatedAt")
SELECT 'delivery_mock_' || substr(md5(random()::text), 1, 8), 'DELIVERY_PROVIDER_DETERMINISTIC_MOCK_ENABLED', 'Enable the network-free delivery QA adapter.', false, 'global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "feature_toggles" WHERE "key" = 'DELIVERY_PROVIDER_DETERMINISTIC_MOCK_ENABLED' AND "scope" = 'global' AND "lawFirmId" IS NULL AND "userId" IS NULL);
