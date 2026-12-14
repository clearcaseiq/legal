CREATE TABLE "trust_ledger_entries" (
  "id" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "entryType" TEXT NOT NULL,
  "bucket" TEXT NOT NULL,
  "amount" DECIMAL(19,2) NOT NULL,
  "description" TEXT NOT NULL,
  "effectiveAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "approvedById" TEXT,
  "approvedByName" TEXT,
  "approvedAt" TIMESTAMP(3),
  "reportedById" TEXT,
  "reportedByName" TEXT,
  "idempotencyKey" TEXT,
  "reversalOfId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "trust_ledger_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "settlement_statements" (
  "id" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshotJson" TEXT NOT NULL,
  "snapshotHash" TEXT NOT NULL,
  "grossAmount" DECIMAL(19,2) NOT NULL,
  "netToClient" DECIMAL(19,2) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "generatedById" TEXT,
  "generatedByName" TEXT,
  "submittedAt" TIMESTAMP(3),
  "approvedAt" TIMESTAMP(3),
  "rejectedAt" TIMESTAMP(3),
  "voidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "settlement_statements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "settlement_approvals" (
  "id" TEXT NOT NULL,
  "statementId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "actorId" TEXT,
  "actorName" TEXT,
  "note" TEXT,
  "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "settlement_approvals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "trust_reconciliation_runs" (
  "id" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "statementId" TEXT,
  "expectedJson" TEXT NOT NULL,
  "actualJson" TEXT NOT NULL,
  "differencesJson" TEXT NOT NULL,
  "expectedTotal" DECIMAL(19,2) NOT NULL,
  "actualTotal" DECIMAL(19,2) NOT NULL,
  "differenceTotal" DECIMAL(19,2) NOT NULL,
  "balanced" BOOLEAN NOT NULL,
  "runById" TEXT,
  "runByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "trust_reconciliation_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trust_ledger_entries_reversalOfId_key" ON "trust_ledger_entries"("reversalOfId");
CREATE UNIQUE INDEX "trust_ledger_entries_assessmentId_idempotencyKey_key" ON "trust_ledger_entries"("assessmentId", "idempotencyKey");
CREATE INDEX "trust_ledger_entries_assessmentId_effectiveAt_createdAt_idx" ON "trust_ledger_entries"("assessmentId", "effectiveAt", "createdAt");
CREATE UNIQUE INDEX "settlement_statements_assessmentId_version_key" ON "settlement_statements"("assessmentId", "version");
CREATE INDEX "settlement_statements_assessmentId_status_createdAt_idx" ON "settlement_statements"("assessmentId", "status", "createdAt");
CREATE UNIQUE INDEX "settlement_approvals_statementId_role_key" ON "settlement_approvals"("statementId", "role");
CREATE INDEX "settlement_approvals_statementId_decision_idx" ON "settlement_approvals"("statementId", "decision");
CREATE INDEX "trust_reconciliation_runs_assessmentId_createdAt_idx" ON "trust_reconciliation_runs"("assessmentId", "createdAt");
CREATE INDEX "trust_reconciliation_runs_assessmentId_balanced_idx" ON "trust_reconciliation_runs"("assessmentId", "balanced");

ALTER TABLE "trust_ledger_entries" ADD CONSTRAINT "trust_ledger_entries_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trust_ledger_entries" ADD CONSTRAINT "trust_ledger_entries_reversalOfId_fkey"
  FOREIGN KEY ("reversalOfId") REFERENCES "trust_ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_statements" ADD CONSTRAINT "settlement_statements_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_approvals" ADD CONSTRAINT "settlement_approvals_statementId_fkey"
  FOREIGN KEY ("statementId") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trust_reconciliation_runs" ADD CONSTRAINT "trust_reconciliation_runs_assessmentId_fkey"
  FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
