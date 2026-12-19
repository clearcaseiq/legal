-- Fingerprint of the case data a resolved finding was judged against. A
-- resolution carries to a later audit only while this is unchanged.
-- Additive and nullable: rows written before this column existed have no basis
-- and are never carried forward, which only asks the attorney to re-confirm.
-- Deployed environments receive this through the entrypoint's `prisma db push`;
-- the statement is idempotent so it can also be applied by hand beforehand.
ALTER TABLE "demand_audit_resolutions" ADD COLUMN IF NOT EXISTS "basis" TEXT;
