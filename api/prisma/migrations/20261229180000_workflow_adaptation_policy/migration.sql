-- Leave historical and firm-authored steps unclassified.
ALTER TABLE "firm_workflow_steps"
    ADD COLUMN "controlClass" TEXT NOT NULL DEFAULT 'unclassified',
    ADD COLUMN "prerequisiteStepIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "case_workflow_items"
    ADD COLUMN "sourceWorkflowStepId" TEXT,
    ADD COLUMN "controlClass" TEXT NOT NULL DEFAULT 'unclassified',
    ADD COLUMN "prerequisiteStepIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "case_workflows" ADD COLUMN "aiAdaptRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "workflow_review_suggestions" (
    "id" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "stepRevision" TIMESTAMP(3) NOT NULL,
    "actionCode" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workflow_review_suggestions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workflow_review_suggestions_stepId_fkey" FOREIGN KEY ("stepId")
        REFERENCES "case_workflow_items"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "workflow_review_suggestions_stepId_actionCode_sourceRef_key"
    ON "workflow_review_suggestions"("stepId", "actionCode", "sourceRef");
