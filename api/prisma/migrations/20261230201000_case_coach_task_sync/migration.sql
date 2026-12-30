CREATE TABLE "case_coach_task_sync" (
    "assessmentId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failedAt" TIMESTAMP(3),
    CONSTRAINT "case_coach_task_sync_pkey" PRIMARY KEY ("assessmentId"),
    CONSTRAINT "case_coach_task_sync_assessmentId_fkey"
        FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "case_coach_task_sync_failedAt_availableAt_idx"
    ON "case_coach_task_sync"("failedAt", "availableAt");
