# Platform priorities schema (quality_reports disputes)

## Why deploys gate on this

`quality_reports` moves from unique-on-`leadId` to unique-on-`(leadId, reportedBy)`
plus dispute columns. `prisma db push` refuses the `DROP INDEX` without
`--accept-data-loss`, so `deploy/deploy.sh` runs
`api/scripts/apply-platform-priorities-schema.mjs` first.

- **QA:** applicator mutates freely.
- **Production:** applicator **verifies only** unless an operator sets
  `ALLOW_PRODUCTION_SCHEMA_CHANGE=true` for one command (same pattern as
  prediction-lineage).

Pipeline #466: Deploy to QA succeeded; Deploy to production failed because the
production schema had not been applied yet.

## Production apply (one-time)

1. Confirm a recoverable RDS backup / snapshot.
2. On a production EC2 host (or via SSM), with the release tag checked out:

```bash
export TAG=<reviewed-release-commit-sha>   # e.g. 7e3694b9…
export API_IMAGE="${REGISTRY:-302524629649.dkr.ecr.us-east-1.amazonaws.com}/clearcaseiq-api:${TAG}"
docker compose -f docker-compose.deploy.yml --env-file .env.prod pull api
docker compose -f docker-compose.deploy.yml --env-file .env.prod \
  run --rm --no-deps -T \
  -e ALLOW_PRODUCTION_SCHEMA_CHANGE=true \
  --entrypoint node api scripts/apply-platform-priorities-schema.mjs
```

3. Require `applied and verified` (or `already applied and verified` / `adopted`).
4. Re-run `./deploy/deploy.sh prod <tag>` (or re-run the Pipeline production job).
   The entrypoint `prisma db push` should then be additive-only.
