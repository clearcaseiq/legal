-- Canonical task identity and a database-level guard against duplicate open work.
--
-- workKey/workRef: the canonical objective (task-identity.ts) and the case-specific
-- reference it applies to. openWorkSlot is set only while an automatically created
-- task is open and unmerged; it is NULL otherwise, and Postgres treats NULLs as
-- distinct, so the unique index only ever constrains open automated work.
--
-- Additive: no existing row changes here. Slots are claimed by the application.
ALTER TABLE "case_tasks" ADD COLUMN IF NOT EXISTS "workKey" TEXT;
ALTER TABLE "case_tasks" ADD COLUMN IF NOT EXISTS "workRef" TEXT;
ALTER TABLE "case_tasks" ADD COLUMN IF NOT EXISTS "openWorkSlot" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "case_tasks_assessmentId_openWorkSlot_key"
  ON "case_tasks" ("assessmentId", "openWorkSlot");
