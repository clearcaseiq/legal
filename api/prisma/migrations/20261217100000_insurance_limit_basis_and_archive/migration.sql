-- Which limit a recorded policy limit is (per person, per accident, combined
-- single limit), and soft-archiving policies that already carry history.
-- Additive.

ALTER TABLE "insurance_details" ADD COLUMN IF NOT EXISTS "policyLimitBasis" TEXT;
ALTER TABLE "insurance_details" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
