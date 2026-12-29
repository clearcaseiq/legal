/**
 * Rehearse the task workspace schema change and slot sweep on a throwaway LOCAL
 * database that starts at main's schema. Refuses any non-local target.
 *
 *   REHEARSAL_DATABASE_URL=postgresql://postgres:postgres@localhost:55432/rehearsal \
 *   HARNESS_PRISMA_CLIENT=<client generated from this branch's schema> \
 *   npx tsx scripts/rehearse-task-workspace-migration.ts
 *
 * Steps: seed a representative dataset; snapshot history; production refusal
 * writes nothing; a blocked lock fails fast, rolls back, and writers keep
 * going; two concurrent applies under write load; definition checks catch a
 * wrong index; history unchanged; old code still works; the slot sweep folds
 * only true duplicates with audit rows; a second sweep is a no-op; rollback.
 */
import Module from 'node:module'
import { spawnSync, spawn } from 'node:child_process'
import path from 'node:path'
import pg from 'pg'

const clientOverride = process.env.HARNESS_PRISMA_CLIENT
if (clientOverride) {
  const original = (Module as any)._resolveFilename
  ;(Module as any)._resolveFilename = function (request: string, ...rest: any[]) {
    if (request === '@prisma/client') return original.call(this, clientOverride, ...rest)
    return original.call(this, request, ...rest)
  }
}

const URL_ = process.env.REHEARSAL_DATABASE_URL || ''
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(URL_)) throw new Error('REHEARSAL_DATABASE_URL must point at a local scratch database')
const CASES = Number(process.env.REHEARSAL_CASES || 2000)
const API_DIR = path.resolve(__dirname, '..')

const results: Array<{ step: string; ok: boolean; detail: string }> = []
const check = (step: string, ok: boolean, detail = '') => {
  results.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ` — ${detail}` : ''}`)
}

const db = () => new pg.Client({ connectionString: URL_ })

function applicator(env: Record<string, string>) {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, ['scripts/apply-task-work-slot-schema.mjs'], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: URL_, ...env },
    encoding: 'utf8',
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, ms: Date.now() - t0 }
}

function applicatorAsync(env: Record<string, string>) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const t0 = Date.now()
    const child = spawn(process.execPath, ['scripts/apply-task-work-slot-schema.mjs'], { cwd: API_DIR, env: { ...process.env, DATABASE_URL: URL_, ...env } })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - t0 }))
  })
}

/** Insert rows filling any NOT NULL column without a default, so the seed survives schema drift. */
async function inserter(c: pg.Client, table: string) {
  const cols = (
    await c.query(
      `SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1`,
      [table],
    )
  ).rows
  const enums = new Map<string, string>()
  for (const col of cols.filter((x) => x.data_type === 'USER-DEFINED')) {
    const e = await c.query(`SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY enumsortorder LIMIT 1`, [col.udt_name])
    if (e.rows[0]) enums.set(col.column_name, e.rows[0].enumlabel)
  }
  const filler = (col: any, row: any) => {
    switch (col.data_type) {
      case 'text':
      case 'character varying':
        return `${col.column_name}-${row.id}`
      case 'integer':
      case 'bigint':
      case 'double precision':
      case 'numeric':
      case 'real':
        return 0
      case 'boolean':
        return false
      case 'jsonb':
      case 'json':
        return '{}'
      case 'USER-DEFINED':
        return enums.get(col.column_name)
      default:
        return col.data_type.startsWith('timestamp') || col.data_type === 'date' ? new Date() : `${col.column_name}-${row.id}`
    }
  }
  const required = cols.filter((x) => x.is_nullable === 'NO' && !x.column_default)
  return async (rows: any[]) => {
    for (let i = 0; i < rows.length; i += 400) {
      const batch = rows.slice(i, i + 400).map((r) => {
        const full = { ...r }
        for (const col of required) if (full[col.column_name] === undefined) full[col.column_name] = filler(col, r)
        if ('updatedAt' in Object.fromEntries(cols.map((x) => [x.column_name, 1])) && full.updatedAt === undefined) full.updatedAt = new Date()
        return full
      })
      const names = [...new Set(batch.flatMap((r) => Object.keys(r)))]
      const values: unknown[] = []
      const tuples = batch.map(
        (r) => `(${names.map((n) => (r[n] === undefined ? 'DEFAULT' : (values.push(r[n]), `$${values.length}`))).join(',')})`,
      )
      await c.query(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(',')}) VALUES ${tuples.join(',')}`, values)
    }
  }
}

async function seed(c: pg.Client) {
  const users: any[] = []
  const assessments: any[] = []
  const leads: any[] = []
  const tasks: any[] = []
  const letters: any[] = []
  let n = 0
  users.push({ id: 'staff-pat', email: 'pat@example.test' }, { id: 'staff-kim', email: 'kim@example.test' })
  const task = (a: string, over: Record<string, unknown>) =>
    tasks.push({ id: `t${++n}`, assessmentId: a, status: 'open', priority: 'medium', createdAt: new Date(Date.UTC(2026, 0, 1) + n * 1000), ...over })
  for (let i = 0; i < CASES; i++) {
    const a = `asm${i}`
    users.push({ id: `u${i}`, email: `rehearsal${i}@example.test` })
    assessments.push({ id: a, userId: `u${i}`, referenceCode: `CCIQ-R${String(i).padStart(5, '0')}`, status: 'SUBMITTED', facts: '{}' })
    leads.push({ id: `lead${i}`, assessmentId: a, status: i % 10 === 0 ? 'closed' : 'retained' })
    // History: completed workflow and staff work.
    for (let k = 0; k < 10; k++) task(a, { title: `Completed step ${k}`, status: 'done', completedAt: new Date(), sourceTemplateStepId: `wfitem:${a}-h${k}` })
    // Once-per-case work raised by the workflow, and sometimes again by Rose or readiness.
    task(a, { title: 'Send retainer to client', sourceTemplateStepId: `wfitem:${a}-ret`, assignedTo: 'Pat Paralegal', assignedUserId: 'staff-pat' })
    if (i % 3 === 0) task(a, { title: 'Get the retainer signed', notes: 'coachKey=send_retainer', taskType: 'coach' })
    if (i % 5 === 0) task(a, { title: 'Retainer', checkpointType: 'send_retainer', assignedTo: 'Kim Case Manager', assignedUserId: 'staff-kim' })
    task(a, { title: 'Draft demand letter', sourceTemplateStepId: `wfitem:${a}-draft` })
    if (i % 4 === 0) task(a, { title: 'Draft the demand', notes: 'coachKey=demand_draft', taskType: 'coach' })
    task(a, { title: 'Attorney review & approve demand', sourceTemplateStepId: `wfitem:${a}-approve`, assignedRole: 'attorney' })
    // Distinct work that must never fold.
    task(a, { title: 'Request medical records', sourceTemplateStepId: `wfitem:${a}-mr1` })
    task(a, { title: 'Request medical records', sourceTemplateStepId: `wfitem:${a}-mr2` })
    for (const p of ['Dr. Lee', 'City Imaging', 'Valley PT']) task(a, { title: `Request records from ${p}` })
    task(a, { title: 'Monitor ongoing treatment' })
    task(a, { title: 'Monitor ongoing treatment' })
    task(a, { title: 'Follow up on policy limits', sourceTemplateStepId: `insurance-followup:ins-${a}-1:limits_deadline:l1` })
    task(a, { title: 'Follow up on policy limits', sourceTemplateStepId: `insurance-followup:ins-${a}-2:limits_deadline:l2` })
    // Hand-made, including a deliberate copy of automated work.
    task(a, { title: 'Call client about appointment', createdById: `u${i}` })
    task(a, { title: 'Send retainer to client', createdById: `u${i}` })
    // A merged task from earlier dedupe.
    task(a, { title: 'Old duplicate', status: 'done', mergedIntoId: `t${n}` })
    // Demands.
    const letter = { assessmentId: a, status: 'DRAFT', currentVersion: 1, createdAt: new Date(), content: 'x', origin: 'attorney' } as any
    if (i % 20 === 0) Object.assign(letter, { status: 'FINAL', approvedById: 'att-1', finalizedAt: new Date(Date.UTC(2026, 5, 1)), finalizedByName: 'A. Attorney', approvedDemandAmount: 125000 })
    else if (i % 33 === 0) Object.assign(letter, { status: 'SENT', origin: 'imported', importedFilePath: 'imports/x.docx', sentAt: new Date() })
    else if (i % 50 === 1) Object.assign(letter, { status: 'SENT', sentAt: new Date() })
    else if (i % 7 === 0) Object.assign(letter, { status: 'FINAL', approvedById: 'att-1', approvedDraftHash: 'h', approvedSourceHash: 's' })
    if (i % 2 === 0) letters.push({ id: `dl${i}`, ...letter })
  }
  await (await inserter(c, 'users'))(users)
  await (await inserter(c, 'assessments'))(assessments)
  await (await inserter(c, 'lead_submissions'))(leads)
  await (await inserter(c, 'case_tasks'))(tasks)
  await (await inserter(c, 'demand_letters'))(letters)
  return { tasks: tasks.length, letters: letters.length }
}

const SNAPSHOT_COLS = `id, "assessmentId", title, status, notes, "sourceTemplateStepId", "createdById", "mergedIntoId", "assignedUserId", "assignedTo", "dueDate", "completedAt", "createdAt"`

async function main() {
  const c = db()
  await c.connect()
  const t0 = Date.now()
  const seeded = await seed(c)
  console.log(`seeded ${CASES} cases, ${seeded.tasks} tasks, ${seeded.letters} demand letters in ${Date.now() - t0}ms`)
  await c.query(`DROP SCHEMA IF EXISTS keep CASCADE; CREATE SCHEMA keep`)
  await c.query(`CREATE TABLE keep.tasks AS SELECT ${SNAPSHOT_COLS} FROM case_tasks`)
  await c.query(`CREATE TABLE keep.letters AS SELECT * FROM demand_letters`)
  const size = (await c.query(`SELECT pg_size_pretty(pg_total_relation_size('case_tasks')) s`)).rows[0].s
  console.log(`case_tasks size ${size}`)

  const exists = async (sql: string) => Boolean((await c.query(sql)).rows[0]?.ok)
  const slotCols = () => exists(`SELECT count(*) = 3 AS ok FROM information_schema.columns WHERE table_name = 'case_tasks' AND column_name IN ('workKey','workRef','openWorkSlot')`)

  // 1. Production without authorization writes nothing.
  const refused = applicator({ DEPLOY_ENV: 'production' })
  check(
    'production without ALLOW_PRODUCTION_SCHEMA_CHANGE refuses',
    refused.code !== 0 && /refused; nothing was written/.test(refused.out),
    `${refused.ms}ms`,
  )
  const ledgerRows = async () =>
    (await exists(`SELECT to_regclass('clearcaseiq_schema_changes') IS NOT NULL AS ok`))
      ? Number((await c.query(`SELECT count(*) n FROM clearcaseiq_schema_changes WHERE id LIKE '202612210%' OR id LIKE '202612211%'`)).rows[0].n)
      : 0
  check(
    'refusal wrote nothing (no ledger rows, no columns, no SOL table)',
    (await ledgerRows()) === 0 &&
      !(await slotCols()) &&
      !(await exists(`SELECT to_regclass('case_sol_events') IS NOT NULL AS ok`)),
  )

  // 2. A long reader holds case_tasks: the applicator gives up within lock_timeout and rolls back; writers keep going.
  const holder = db()
  await holder.connect()
  await holder.query(`BEGIN; SELECT id FROM case_tasks LIMIT 1`)
  const writer = db()
  await writer.connect()
  const writerLatency: number[] = []
  let writing = true
  const writes = (async () => {
    while (writing) {
      const s = Date.now()
      await writer.query(`UPDATE case_tasks SET "updatedAt" = "updatedAt" WHERE id = 't1'`)
      writerLatency.push(Date.now() - s)
      await new Promise((r) => setTimeout(r, 50))
    }
  })()
  const blocked = await applicatorAsync({ DEPLOY_ENV: 'qa' })
  check('blocked by a long reader: fails within the lock timeout', blocked.code !== 0 && /lock timeout/i.test(blocked.out), `${blocked.ms}ms`)
  check('blocked apply rolled back completely', !(await slotCols()) && !(await exists(`SELECT to_regclass('case_sol_events') IS NOT NULL AS ok`)))
  await holder.query('ROLLBACK')
  await holder.end()

  // 3. Two applicators at once under write load.
  writerLatency.length = 0
  const [a1, a2] = await Promise.all([applicatorAsync({ DEPLOY_ENV: 'qa' }), applicatorAsync({ DEPLOY_ENV: 'qa' })])
  writing = false
  await writes
  await writer.end()
  check('concurrent applies both succeed', a1.code === 0 && a2.code === 0, `${a1.ms}ms / ${a2.ms}ms`)
  const maxWrite = Math.max(0, ...writerLatency)
  check('writers kept working during the apply', writerLatency.length > 0 && maxWrite < 5000, `${writerLatency.length} writes, max ${maxWrite}ms`)
  const again = applicator({ DEPLOY_ENV: 'qa' })
  check('third run is a no-op', again.code === 0 && /nothing to apply/.test(again.out))
  const prodVerify = applicator({ DEPLOY_ENV: 'production' })
  check('production after authorized apply: verifies, writes nothing', prodVerify.code === 0 && /nothing to apply/.test(prodVerify.out))
  const ledger = (await c.query(`SELECT id FROM clearcaseiq_schema_changes WHERE id IN ('20261221090000_task_open_work_slot', '20261221100000_case_sol_events') ORDER BY id`)).rows.map((r) => r.id)
  check('ledger records both changes once', ledger.length === 2, ledger.join(', '))

  // 4. Index verified by definition.
  const def = (
    await c.query(`SELECT ix.indisunique u, ix.indisvalid v, ix.indisready r, ix.indpred IS NULL np,
      array(SELECT a.attname FROM unnest(ix.indkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.n ORDER BY k.o)::text[] cols
      FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid WHERE i.relname = 'case_tasks_assessmentId_openWorkSlot_key'`)
  ).rows[0]
  check('index is unique, valid, ready, unconditional on (assessmentId, openWorkSlot)', def?.u && def?.v && def?.r && def?.np && def?.cols.join(',') === 'assessmentId,openWorkSlot', JSON.stringify(def))
  await c.query(`DROP INDEX "case_tasks_assessmentId_openWorkSlot_key"; CREATE INDEX "case_tasks_assessmentId_openWorkSlot_key" ON case_tasks ("openWorkSlot", "assessmentId")`)
  const wrong = applicator({ DEPLOY_ENV: 'qa' })
  check('a same-named index with wrong columns/uniqueness is rejected', wrong.code !== 0 && /not unique/.test(wrong.out) && /columns/.test(wrong.out))
  await c.query(`DROP INDEX "case_tasks_assessmentId_openWorkSlot_key"; CREATE UNIQUE INDEX "case_tasks_assessmentId_openWorkSlot_key" ON case_tasks ("assessmentId", "openWorkSlot")`)
  check('restored index verifies', applicator({ DEPLOY_ENV: 'qa' }).code === 0)

  // 5. History untouched by the schema change.
  const changed = async () =>
    Number((await c.query(`SELECT count(*) n FROM (SELECT ${SNAPSHOT_COLS} FROM keep.tasks EXCEPT SELECT ${SNAPSHOT_COLS} FROM case_tasks) d`)).rows[0].n)
  check('schema change altered no existing task row', (await changed()) === 0)

  // 6. Old code (main) against the migrated schema: its writes omit the new columns.
  await c.query(`INSERT INTO case_tasks (id, "assessmentId", title, status, priority, "createdAt", "updatedAt") VALUES ('old-code', 'asm1', 'old code task', 'open', 'medium', now(), now())`)
  await c.query(`UPDATE case_tasks SET status = 'done' WHERE id = 'old-code'`)
  await c.query(`DELETE FROM case_tasks WHERE id = 'old-code'`)
  check('previous release can create/update/delete tasks on the migrated schema', true)

  // 7. Impact report (read-only) before the sweep.
  const tsxCli = [path.join(API_DIR, 'node_modules/tsx/dist/cli.mjs'), path.join(API_DIR, '../node_modules/tsx/dist/cli.mjs')].find((p) =>
    require('node:fs').existsSync(p),
  )!
  const report = spawnSync(process.execPath, [tsxCli, 'scripts/report-task-workspace-impact.ts', '--json'], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: URL_ },
    encoding: 'utf8',
  })
  const before = JSON.parse(report.stdout)
  console.log(
    `impact: legacy approvals ${before.legacyApprovals.cases}, attestable ${before.attestable.cases}, would fold ${before.taskSlots.wouldFold} in ${before.taskSlots.casesAffected} cases`,
  )
  console.log(`        by work: ${JSON.stringify(before.taskSlots.byWork)}`)

  // 8. The sweep, with the branch's middleware, over every case.
  const { PrismaClient } = require('@prisma/client')
  const prisma = new PrismaClient({ datasources: { db: { url: URL_ } } })
  const { caseTaskSlotMiddleware, reconcileOpenWorkSlots, computeWorkIdentity } = require('../src/lib/task-work-slot')
  prisma.$use(caseTaskSlotMiddleware(prisma))
  const s0 = Date.now()
  let totals = { claimed: 0, released: 0, folded: 0 }
  const ids = (await c.query(`SELECT id FROM assessments ORDER BY id`)).rows.map((r) => r.id)
  // Two sweepers race over the same cases, the way overlapping triggers would.
  const sweep = async (list: string[]) => {
    for (const id of list) {
      const r = await reconcileOpenWorkSlots(prisma, id)
      totals = { claimed: totals.claimed + r.claimed, released: totals.released + r.released, folded: totals.folded + r.folded }
    }
  }
  await Promise.all([sweep(ids), sweep([...ids].reverse())])
  const sweepMs = Date.now() - s0
  check('sweep folded exactly the reported duplicates', totals.folded === before.taskSlots.wouldFold, `${JSON.stringify(totals)} in ${sweepMs}ms (${(sweepMs / ids.length).toFixed(1)}ms/case, 2 racing sweepers)`)
  const rows = (await c.query(`SELECT COUNT(*) n FROM case_tasks`)).rows[0].n
  check('no task deleted', Number(rows) === seeded.tasks, `${rows} rows`)
  const audits = Number((await c.query(`SELECT count(*) n FROM audit_logs WHERE action = 'task_merged_away' AND metadata LIKE '%slot_reconcile%'`)).rows[0].n)
  check('every fold has an audit row', audits === totals.folded, `${audits} audit rows`)
  const untouched = Number(
    (
      await c.query(`SELECT count(*) n FROM keep.tasks k JOIN case_tasks t USING (id)
       WHERE (k."createdById" IS NOT NULL OR k.title LIKE 'Request records from%' OR k.title = 'Monitor ongoing treatment'
              OR k.title = 'Request medical records' OR k."sourceTemplateStepId" LIKE 'insurance-followup:%' OR k.status = 'done')
         AND (t.status <> k.status OR t."mergedIntoId" IS DISTINCT FROM k."mergedIntoId")`)
    ).rows[0].n,
  )
  check('manual, per-provider, recurring, per-policy and closed tasks untouched', untouched === 0, `${untouched} changed`)
  const keepers = (await c.query(`SELECT "assignedUserId" FROM case_tasks WHERE "openWorkSlot" = 'key:send_retainer'`)).rows
  check('retainer keeper kept its assignee', keepers.length === CASES && keepers.every((r) => r.assignedUserId === 'staff-pat'), `${keepers.length} keepers`)
  const open = (await c.query(`SELECT * FROM case_tasks WHERE "mergedIntoId" IS NULL AND "createdById" IS NULL AND status NOT IN ('done','completed','deleted','cancelled','skipped')`)).rows
  const slotless = open.filter((t) => computeWorkIdentity(t).slot && t.openWorkSlot !== computeWorkIdentity(t).slot).length
  check('no open automated work left without its slot', slotless === 0, `${slotless} without`)
  const resweep = { claimed: 0, released: 0, folded: 0 }
  for (const id of ids.slice(0, 200)) {
    const r = await reconcileOpenWorkSlots(prisma, id)
    resweep.claimed += r.claimed
    resweep.released += r.released
    resweep.folded += r.folded
  }
  check('second sweep is a no-op', resweep.claimed + resweep.released + resweep.folded === 0, JSON.stringify(resweep))
  check('letters untouched by the sweep', Number((await c.query(`SELECT count(*) n FROM (SELECT * FROM keep.letters EXCEPT SELECT * FROM demand_letters) d`)).rows[0].n) === 0)

  // 9. Workspace query cost before/after (per-case task list).
  const timing = async () => {
    const start = process.hrtime.bigint()
    for (let i = 0; i < 200; i++) await c.query(`SELECT * FROM case_tasks WHERE "assessmentId" = $1 AND "mergedIntoId" IS NULL ORDER BY "createdAt"`, [`asm${i * 7}`])
    return Number(process.hrtime.bigint() - start) / 1e6 / 200
  }
  console.log(`per-case task list query: ${(await timing()).toFixed(2)}ms avg over 200 cases`)
  await prisma.$disconnect()

  // 10. Rollback: drop the release's schema; history is still intact.
  await c.query(`BEGIN;
    DROP INDEX IF EXISTS "case_tasks_assessmentId_openWorkSlot_key";
    ALTER TABLE case_tasks DROP COLUMN IF EXISTS "openWorkSlot", DROP COLUMN IF EXISTS "workRef", DROP COLUMN IF EXISTS "workKey";
    DROP TABLE IF EXISTS case_sol_events;
    DELETE FROM clearcaseiq_schema_changes WHERE id IN ('20261221090000_task_open_work_slot', '20261221100000_case_sol_events');
    COMMIT;`)
  const lost = Number((await c.query(`SELECT count(*) n FROM keep.tasks k WHERE NOT EXISTS (SELECT 1 FROM case_tasks t WHERE t.id = k.id)`)).rows[0].n)
  check('schema rollback loses no task rows', lost === 0)
  check('re-apply after rollback succeeds', applicator({ DEPLOY_ENV: 'qa' }).code === 0)

  await c.end()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} rehearsal checks passed`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
