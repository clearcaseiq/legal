#!/bin/bash
# Rehearse the case_tasks open-work-slot migration on a throwaway copy of the QA
# database. Reads QA once (pg_dump); every write goes to the scratch container.
set -uo pipefail
W=/tmp/ccq-rehearsal
cd "$W"
PORT=55433
API=$(docker ps --format '{{.Names}}' | grep -E 'api' | grep -v -E 'worker|nginx' | head -1)
IMAGE=$(docker inspect "$API" --format '{{.Config.Image}}')
SRC=$(docker exec "$API" printenv DATABASE_URL | sed -E 's/\?.*$//')
DST="postgresql://postgres:rehearsal@127.0.0.1:$PORT/rehearsal"
echo "== api container=$API image=$IMAGE"

docker rm -f ccq-rehearsal >/dev/null 2>&1
docker run -d --name ccq-rehearsal --network host -e POSTGRES_PASSWORD=rehearsal -e POSTGRES_DB=rehearsal -e PGPORT=$PORT postgres:16-alpine >/dev/null
for i in $(seq 1 30); do docker exec ccq-rehearsal pg_isready -p $PORT -q && break; sleep 1; done
psql_r() { docker exec -i ccq-rehearsal psql -X -q -p $PORT -U postgres -d rehearsal -v ON_ERROR_STOP=1 "$@"; }

echo "== source server: $(docker exec ccq-rehearsal psql -X -tA "$SRC" -c 'show server_version')"
START=$(date +%s)
docker exec ccq-rehearsal sh -c "pg_dump --no-owner --no-acl '$SRC' | psql -X -q -p $PORT -U postgres -d rehearsal" >/tmp/ccq-rehearsal/restore.log 2>&1
echo "== restored copy in $(( $(date +%s) - START ))s (restore errors: $(grep -c ERROR restore.log))"; grep ERROR restore.log | sed -E "s/\"[^\"]+\"/X/g" | sort | uniq -c | head -8

echo "== 1. baseline"
psql_r <<'SQL'
\pset footer off
SELECT pg_size_pretty(pg_total_relation_size('case_tasks')) AS case_tasks_size, count(*) AS tasks,
       count(*) FILTER (WHERE status IN ('done','completed')) AS completed,
       count(*) FILTER (WHERE "createdById" IS NOT NULL) AS manual,
       count(*) FILTER (WHERE "mergedIntoId" IS NOT NULL) AS merged,
       count(DISTINCT "assessmentId") AS cases
  FROM case_tasks;
CREATE SCHEMA keep; CREATE TABLE keep.rehearsal_before AS SELECT * FROM case_tasks;
SQL

echo "== 2. would-be duplicates among open automated work (the index only constrains slotted rows)"
psql_r <<'SQL'
\pset footer off
WITH open_auto AS (
  SELECT * FROM case_tasks
   WHERE "createdById" IS NULL AND "mergedIntoId" IS NULL
     AND status NOT IN ('done','completed','deleted','cancelled','skipped'))
SELECT 'same source step' AS kind, count(*) AS groups, coalesce(sum(n - 1),0) AS extra_rows FROM (
  SELECT count(*) n FROM open_auto WHERE "sourceTemplateStepId" IS NOT NULL
   GROUP BY "assessmentId", "sourceTemplateStepId" HAVING count(*) > 1) g
UNION ALL
SELECT 'same title', count(*), coalesce(sum(n - 1),0) FROM (
  SELECT count(*) n FROM open_auto GROUP BY "assessmentId", lower(trim(title)) HAVING count(*) > 1) g;
SQL

echo "== 3. apply with the real applicator, twice concurrently, while a writer hammers case_tasks"
mkdir -p "$W/app/scripts" "$W/app/prisma/migrations/20261221090000_task_open_work_slot"
cp "$W/apply-task-work-slot-schema.mjs" "$W/app/scripts/"
cp "$W/migration.sql" "$W/app/prisma/migrations/20261221090000_task_open_work_slot/"
apply() {
  docker run --rm --network host --entrypoint node -w /app \
    -e DATABASE_URL="$DST" -e DEPLOY_ENV="$1" ${2:+-e ALLOW_PRODUCTION_SCHEMA_CHANGE=$2} \
    -v "$W/app/scripts/apply-task-work-slot-schema.mjs:/app/scripts/apply-task-work-slot-schema.mjs:ro" \
    -v "$W/app/prisma/migrations/20261221090000_task_open_work_slot:/app/prisma/migrations/20261221090000_task_open_work_slot:ro" \
    "$IMAGE" scripts/apply-task-work-slot-schema.mjs
}
echo "-- production without the flag must refuse:"; apply production 2>&1 | grep -m1 -E "Error|refused"
( for i in $(seq 1 40); do
    docker exec ccq-rehearsal psql -X -tA -p $PORT -U postgres -d rehearsal -c \
      "SET lock_timeout='5s'; UPDATE case_tasks SET \"updatedAt\"=\"updatedAt\" WHERE id=(SELECT id FROM case_tasks ORDER BY id LIMIT 1) RETURNING 'w'" >/dev/null 2>>"$W/writer.err" || echo x >>"$W/writer.fail"
    sleep 0.05
  done ) &
WRITER=$!
T0=$(date +%s%N)
apply qa > "$W/apply1.log" 2>&1 & A1=$!
apply qa > "$W/apply2.log" 2>&1 & A2=$!
wait $A1; R1=$?; wait $A2; R2=$?
echo "-- concurrent applies finished in $(( ($(date +%s%N) - T0) / 1000000 ))ms: exit $R1/$R2"
cat "$W/apply1.log" "$W/apply2.log" | grep task-work-slot
wait $WRITER
echo "-- concurrent writer: $(( 40 - $(cat $W/writer.fail 2>/dev/null | wc -l) ))/40 updates succeeded"
echo "-- third run (idempotent):"; apply qa 2>&1 | tail -1
psql_r -c "SELECT id, checksum, \"appliedBy\" FROM clearcaseiq_schema_changes"

echo "== 4. history preserved (every pre-existing column of every row unchanged)"
psql_r <<'SQL'
\pset footer off
DO $$
DECLARE cols text; changed bigint; missing bigint;
BEGIN
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns WHERE table_name = 'rehearsal_before' AND table_schema = 'keep';
  EXECUTE format('SELECT count(*) FROM (SELECT %s FROM keep.rehearsal_before EXCEPT SELECT %s FROM case_tasks) d', cols, cols) INTO changed;
  SELECT count(*) INTO missing FROM keep.rehearsal_before b WHERE NOT EXISTS (SELECT 1 FROM case_tasks t WHERE t.id = b.id);
  RAISE NOTICE 'rows changed: %, rows missing: %', changed, missing;
END $$;
SELECT count(*) FILTER (WHERE "openWorkSlot" IS NOT NULL) AS slotted_after_apply FROM case_tasks;
SQL

echo "== 5. claim slots the way the sweep does (oldest open automated task per step)"
psql_r <<'SQL'
\pset footer off
BEGIN;
WITH ranked AS (
  SELECT id, 'src:' || "sourceTemplateStepId" AS slot,
         row_number() OVER (PARTITION BY "assessmentId", "sourceTemplateStepId" ORDER BY "createdAt", id) AS rn
    FROM case_tasks
   WHERE "createdById" IS NULL AND "mergedIntoId" IS NULL AND "sourceTemplateStepId" IS NOT NULL
     AND status NOT IN ('done','completed','deleted','cancelled','skipped'))
UPDATE case_tasks t SET "openWorkSlot" = r.slot FROM ranked r WHERE t.id = r.id AND r.rn = 1;
SELECT count(*) AS claimed,
       count(*) FILTER (WHERE status IN ('done','completed')) AS claimed_completed,
       count(*) FILTER (WHERE "createdById" IS NOT NULL) AS claimed_manual
  FROM case_tasks WHERE "openWorkSlot" IS NOT NULL;
COMMIT;
SQL
echo "-- a second open automated task for a held slot is rejected:"
psql_r <<'SQL' 2>&1 | grep -E 'ERROR|INSERT' | head -2
INSERT INTO case_tasks (id, "assessmentId", title, status, "createdAt", "updatedAt", "openWorkSlot")
SELECT 'rehearsal-dup', "assessmentId", title, 'open', now(), now(), "openWorkSlot"
  FROM case_tasks WHERE "openWorkSlot" IS NOT NULL LIMIT 1;
SQL
echo "-- the same task without a slot (manual / closed) is allowed:"
psql_r <<'SQL' 2>&1 | grep -E 'ERROR|INSERT' | head -2
INSERT INTO case_tasks (id, "assessmentId", title, status, "createdAt", "updatedAt")
SELECT 'rehearsal-manual', "assessmentId", title, 'open', now(), now()
  FROM case_tasks WHERE "openWorkSlot" IS NOT NULL LIMIT 1;
DELETE FROM case_tasks WHERE id = 'rehearsal-manual';
SQL

echo "== 6. rollback compatibility: the currently deployed (pre-change) image against the migrated schema"
OLD_CLIENT='const {PrismaClient}=require("@prisma/client");const p=new PrismaClient();(async()=>{const t=await p.caseTask.findFirst({where:{status:"done"}});const n=await p.caseTask.count();const c=await p.caseTask.create({data:{assessmentId:t.assessmentId,title:"rehearsal old-code task",status:"open"}});await p.caseTask.update({where:{id:c.id},data:{status:"done",completedAt:new Date()}});await p.caseTask.delete({where:{id:c.id}});console.log("old client ok: read",n,"tasks, created/updated/deleted one");await p.$disconnect()})().catch(e=>{console.error("old client FAILED",e.message);process.exit(1)})'
docker run --rm --network host --entrypoint node -w /app -e DATABASE_URL="$DST" "$IMAGE" -e "$OLD_CLIENT" 2>&1 | tail -1
echo "-- old image's boot-time db push (no --accept-data-loss) against migrated schema:"
docker run --rm --network host --entrypoint sh -w /app -e DATABASE_URL="$DST" "$IMAGE" -c \
  'P=$(ls ../node_modules/prisma/build/index.js ./node_modules/prisma/build/index.js 2>/dev/null | head -1); node $P db push --schema=prisma/schema.prisma --skip-generate 2>&1 | grep -vE "^\s*$" | tail -8'

echo "== 7. full rollback (drop index + columns), history still intact, old client still fine, re-apply works"
psql_r <<'SQL'
\pset footer off
BEGIN;
DROP INDEX IF EXISTS "case_tasks_assessmentId_openWorkSlot_key";
ALTER TABLE case_tasks DROP COLUMN IF EXISTS "openWorkSlot", DROP COLUMN IF EXISTS "workRef", DROP COLUMN IF EXISTS "workKey";
DELETE FROM clearcaseiq_schema_changes WHERE id = '20261221090000_task_open_work_slot';
COMMIT;
DO $$
DECLARE cols text; changed bigint;
BEGIN
  SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns WHERE table_name = 'rehearsal_before' AND table_schema = 'keep';
  EXECUTE format('SELECT count(*) FROM (SELECT %s FROM keep.rehearsal_before EXCEPT SELECT %s FROM case_tasks) d', cols, cols) INTO changed;
  RAISE NOTICE 'after rollback rows changed: %', changed;
END $$;
SQL
docker run --rm --network host --entrypoint node -w /app -e DATABASE_URL="$DST" "$IMAGE" -e "$OLD_CLIENT" 2>&1 | tail -1
echo "-- re-apply:"; apply qa 2>&1 | tail -1

echo "== cleanup"
docker rm -f ccq-rehearsal >/dev/null && echo "scratch container removed"
rm -rf "$W"
