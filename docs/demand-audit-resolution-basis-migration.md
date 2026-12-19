# Demand audit resolution basis migration

## Scope

Adds one nullable column, `demand_audit_resolutions.basis` (`TEXT`). It stores a
fingerprint of the case data an attorney's resolution of an audit finding was
judged against. A resolution carries to a later audit only while that
fingerprint is unchanged. This is the only schema difference between `main` and
`fix/pr10-stabilization`.

## Why `prisma migrate deploy` is not used

`prisma/migrations/migration_lock.toml` says `mysql` because the early history
(`20250213000000_init_mysql` through roughly `20260910180000`) is MySQL SQL
(backticks, `DATETIME(3)`, `utf8mb4`) from before the PostgreSQL cutover. Later
folders are PostgreSQL SQL kept as a record of each change. No PostgreSQL
environment has a `_prisma_migrations` table; they are synchronized by the API
entrypoint's non-destructive `prisma db push` (see `api/POSTGRES_CUTOVER.md` and
`api/docker-entrypoint.sh`). The discrepancy is therefore not limited to the lock
file: replaying the history against PostgreSQL would fail on the MySQL SQL.

Do not change `migration_lock.toml`, do not run `prisma migrate deploy` or
`migrate reset`, and do not delete the history.

The checked-in SQL
(`api/prisma/migrations/20261218120000_demand_audit_resolution_basis/migration.sql`)
uses `ADD COLUMN IF NOT EXISTS`, so applying it by hand before or after the
entrypoint push is a no-op the second time.

## Rehearsal (2026-12-18)

On `caseiq_migration_rehearsal`, a clone of the QA database (227 tables, 4,060
rows) with the column removed so that `prisma migrate diff` against
`origin/main`'s schema was empty:

| Check | Result |
|---|---|
| Entrypoint `prisma db push` (no `--accept-data-loss`) with the branch schema | In sync, exit 0, 0.7 s |
| Row counts, all tables | Identical (4,060 → 4,060) |
| Indexes / constraints | 697 / 501, none added or removed |
| Columns | One added: `basis text NULL`, no default |
| `migrate diff` against the branch schema afterwards | Empty |
| Checked-in SQL applied twice by hand | No error |
| Previous release's Prisma client: read, create, update resolutions; count audits and findings | Works; its rows get `basis = NULL` |
| Previous release's entrypoint push after `basis` holds data | Refuses (would drop the column) and exits 1 |

`ALTER TABLE ... ADD COLUMN` with no default is a catalog-only change in
PostgreSQL 11+; it does not rewrite the table.

## Backup

Before the production deploy, take an RDS snapshot (or the environment's
standard backup), confirm it reaches `available`, and record
`SELECT count(*) FROM demand_audit_resolutions`.

## Deployment

QA, then production, through the normal release path:

```bash
./deploy/deploy.sh <qa|prod> <reviewed-release-commit-sha>
```

The entrypoint push adds the column. No separate applicator or
`ALLOW_PRODUCTION_SCHEMA_CHANGE` step is needed, because the change is additive
and `db push` applies it without `--accept-data-loss`.

Verify afterwards:

```sql
SELECT column_name, data_type, is_nullable FROM information_schema.columns
WHERE table_name = 'demand_audit_resolutions' AND column_name = 'basis';
SELECT count(*) FROM demand_audit_resolutions;  -- unchanged
```

## Existing rows

Resolutions recorded before the deploy have `basis = NULL`. They remain on the
audits they were recorded on, but do not carry to a rerun, so a rerun asks the
attorney to re-confirm. That is deliberate: there is no record of what data
those resolutions were judged against.

## Rollback

- **Automatic (failed rollout).** `deploy.sh` restarts the previous image with
  `ALLOW_SCHEMA_DRIFT=true`, so its entrypoint push's refusal does not stop it.
  The rehearsal showed that release reads and writes the migrated table
  correctly.
- **Deliberate rollback after a successful deploy.** "Deploy a specific tag"
  runs strictly, so the previous image refuses to boot once `basis` holds data,
  and `deploy.sh` returns to the running release. To roll back the application,
  start the previous image with `ALLOW_SCHEMA_DRIFT=true` (the same break-glass
  the automatic path uses). Leave the column in place.
- **Database.** Do not drop the column as part of an application rollback.
  Dropping it is the only destructive step, loses resolution history, and is
  never required for the previous release to run. If it must be removed, export
  `id, basis` first, then `ALTER TABLE "demand_audit_resolutions" DROP COLUMN "basis";`.
- **Recovery from a bad deploy.** Restore the pre-deploy snapshot only if data
  was damaged; this change cannot damage existing rows.
