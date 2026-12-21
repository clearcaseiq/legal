-- Append-only statute-of-limitations history (sol-lifecycle.ts). A new table
-- only, so the entrypoint's `prisma db push` applies it without data loss.
CREATE TABLE IF NOT EXISTS "case_sol_events" (
  "id" TEXT NOT NULL,
  "assessmentId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "solDate" TIMESTAMP(3),
  "previousSolDate" TIMESTAMP(3),
  "basis" TEXT,
  "reason" TEXT,
  "actorId" TEXT,
  "actorName" TEXT,
  "actorRole" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "case_sol_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_sol_events_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "case_sol_events_assessmentId_createdAt_idx" ON "case_sol_events"("assessmentId", "createdAt");
