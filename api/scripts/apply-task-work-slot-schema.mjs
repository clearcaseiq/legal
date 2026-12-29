/**
 * Apply this release's schema changes before the API entrypoint's `prisma db
 * push`: the case_tasks open-work-slot columns and unique index (which push
 * would refuse without --accept-data-loss and so keep the API from starting),
 * and the case_sol_events table (so a production push never creates it
 * unannounced). Both are additive.
 *
 *   DEPLOY_ENV=qa DATABASE_URL=... node scripts/apply-task-work-slot-schema.mjs
 *
 * Order of operations, so nothing is written that was not authorized:
 *   1. read-only: identify the target and verify each change by definition
 *   2. if everything is already in place, stop (production writes nothing)
 *   3. production without ALLOW_PRODUCTION_SCHEMA_CHANGE=true: refuse, still
 *      having written nothing (not even the ledger table)
 *   4. apply each missing change in one transaction with bounded lock and
 *      statement timeouts; any failure rolls the whole change back
 *
 * A failure exits non-zero before `compose up`, so deploy.sh leaves the running
 * containers on the previous release.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import pg from 'pg'

const LOCK_TIMEOUT = process.env.SCHEMA_LOCK_TIMEOUT || '5s'
const STATEMENT_TIMEOUT = process.env.SCHEMA_STATEMENT_TIMEOUT || '120s'
const APPLY_LOCK_WAIT_MS = Number(process.env.SCHEMA_APPLY_LOCK_WAIT_MS || 30_000)
const APPLY_LOCK = 'clearcaseiq_task_workspace_schema'

const databaseUrl = process.env.DATABASE_URL
const deployEnv = String(process.env.DEPLOY_ENV || '').trim().toLowerCase()
if (!databaseUrl) throw new Error('DATABASE_URL is required')
if (!deployEnv) throw new Error('DEPLOY_ENV is required so the target environment is explicit')
const production = ['prod', 'production'].includes(deployEnv)
const productionMutationAllowed = process.env.ALLOW_PRODUCTION_SCHEMA_CHANGE === 'true'

function pgConfigFromPrismaUrl(value) {
  const url = new URL(value)
  const sslmode = (url.searchParams.get('sslmode') || '').toLowerCase()
  const schema = url.searchParams.get('schema')
  for (const key of [
    'schema',
    'connection_limit',
    'pool_timeout',
    'pgbouncer',
    'statement_cache_size',
    'socket_timeout',
    'connect_timeout',
    'sslmode',
    'sslaccept',
    'sslcert',
    'sslidentity',
    'sslpassword',
  ]) {
    url.searchParams.delete(key)
  }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
  const ssl =
    sslmode === 'disable' || (local && !sslmode)
      ? false
      : sslmode === 'verify-full'
        ? true
        : { rejectUnauthorized: false }
  return {
    connectionString: url.toString(),
    ssl,
    ...(schema && schema !== 'public' ? { options: `-c search_path=${schema}` } : {}),
  }
}

async function columns(client, table) {
  const result = await client.query(
    `SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1`,
    [table],
  )
  return new Map(result.rows.map((r) => [r.column_name, r]))
}

/** An index by definition: table, column order, uniqueness, validity, no predicate or expression. */
async function indexDefinition(client, name) {
  const result = await client.query(
    `SELECT t.relname AS "table", ix.indisunique AS "unique", ix.indisvalid AS "valid", ix.indisready AS "ready",
            ix.indpred IS NOT NULL AS "partial", ix.indexprs IS NOT NULL AS "expression",
            am.amname AS "method",
            array(SELECT a.attname FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                   ORDER BY k.ord)::text[] AS "columns"
       FROM pg_index ix
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace n ON n.oid = i.relnamespace
       JOIN pg_am am ON am.oid = i.relam
      WHERE n.nspname = current_schema() AND i.relname = $1`,
    [name],
  )
  return result.rows[0] || null
}

function indexProblems(def, expected) {
  if (!def) return ['missing']
  const problems = []
  if (def.table !== expected.table) problems.push(`on ${def.table}, expected ${expected.table}`)
  if (JSON.stringify(def.columns) !== JSON.stringify(expected.columns)) {
    problems.push(`columns (${def.columns.join(', ')}), expected (${expected.columns.join(', ')})`)
  }
  if (def.unique !== expected.unique) problems.push(expected.unique ? 'not unique' : 'unexpectedly unique')
  if (!def.valid) problems.push('INVALID (a failed concurrent build?)')
  if (!def.ready) problems.push('not ready')
  if (def.partial) problems.push('has a WHERE predicate')
  if (def.expression) problems.push('is an expression index')
  if (def.method !== 'btree') problems.push(`uses ${def.method}`)
  return problems
}

async function foreignKeyTo(client, table, constraint, refTable) {
  const result = await client.query(
    `SELECT confrelid::regclass::text AS "ref", confdeltype AS "onDelete"
       FROM pg_constraint
      WHERE conname = $1 AND conrelid = to_regclass(quote_ident(current_schema()) || '.' || quote_ident($2))`,
    [constraint, table],
  )
  const row = result.rows[0]
  if (!row) return 'missing'
  if (row.ref.replace(/"/g, '') !== refTable) return `references ${row.ref}`
  if (row.onDelete !== 'c') return 'is not ON DELETE CASCADE'
  return null
}

const CHANGES = [
  {
    id: '20261221090000_task_open_work_slot',
    async precondition(client) {
      return (await columns(client, 'case_tasks')).has('assessmentId') ? null : 'case_tasks table is missing'
    },
    async problems(client) {
      const cols = await columns(client, 'case_tasks')
      const out = []
      for (const name of ['workKey', 'workRef', 'openWorkSlot']) {
        const col = cols.get(name)
        if (!col) out.push(`case_tasks.${name} missing`)
        else if (col.data_type !== 'text' || col.is_nullable !== 'YES') out.push(`case_tasks.${name} is ${col.data_type} ${col.is_nullable === 'YES' ? 'NULL' : 'NOT NULL'}, expected nullable text`)
      }
      const index = await indexDefinition(client, 'case_tasks_assessmentId_openWorkSlot_key')
      for (const p of indexProblems(index, { table: 'case_tasks', columns: ['assessmentId', 'openWorkSlot'], unique: true })) {
        out.push(`case_tasks_assessmentId_openWorkSlot_key ${p}`)
      }
      return out
    },
  },
  {
    id: '20261221100000_case_sol_events',
    async precondition(client) {
      return (await columns(client, 'assessments')).has('id') ? null : 'assessments table is missing'
    },
    async problems(client) {
      const cols = await columns(client, 'case_sol_events')
      if (!cols.size) return ['case_sol_events missing']
      const out = []
      for (const name of ['id', 'assessmentId', 'kind', 'solDate', 'previousSolDate', 'basis', 'reason', 'actorId', 'actorName', 'actorRole', 'createdAt']) {
        if (!cols.has(name)) out.push(`case_sol_events.${name} missing`)
      }
      const fk = await foreignKeyTo(client, 'case_sol_events', 'case_sol_events_assessmentId_fkey', 'assessments')
      if (fk) out.push(`case_sol_events_assessmentId_fkey ${fk}`)
      const index = await indexDefinition(client, 'case_sol_events_assessmentId_createdAt_idx')
      for (const p of indexProblems(index, { table: 'case_sol_events', columns: ['assessmentId', 'createdAt'], unique: false })) {
        out.push(`case_sol_events_assessmentId_createdAt_idx ${p}`)
      }
      return out
    },
  },
]

async function ledgerChecksum(client, id) {
  const exists = await client.query(`SELECT to_regclass('clearcaseiq_schema_changes') IS NOT NULL AS ok`)
  if (!exists.rows[0].ok) return undefined
  const row = await client.query(`SELECT "checksum" FROM "clearcaseiq_schema_changes" WHERE "id" = $1`, [id])
  return row.rows[0]?.checksum
}

async function withApplyLock(client, fn) {
  const deadline = Date.now() + APPLY_LOCK_WAIT_MS
  for (;;) {
    const got = await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS ok`, [APPLY_LOCK])
    if (got.rows[0].ok) break
    if (Date.now() > deadline) throw new Error(`Another schema applicator held the lock for over ${APPLY_LOCK_WAIT_MS}ms`)
    await new Promise((r) => setTimeout(r, 500))
  }
  try {
    return await fn()
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [APPLY_LOCK]).catch(() => undefined)
  }
}

const client = new pg.Client(pgConfigFromPrismaUrl(databaseUrl))
const appliedBy = process.env.GIT_COMMIT || process.env.USER || 'operator'

try {
  await client.connect()
  // Bounded for every statement this session runs, reads included.
  await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`)
  await client.query(`SET statement_timeout = '${STATEMENT_TIMEOUT}'`)
  await client.query(`SET idle_in_transaction_session_timeout = '60s'`)
  const identity = await client.query(`SELECT current_database() AS database, current_user AS username, version() AS version`)
  if (!String(identity.rows[0]?.version || '').includes('PostgreSQL')) throw new Error('The target is not PostgreSQL')
  console.log(
    `[task-workspace-schema] target=${identity.rows[0].database} user=${identity.rows[0].username} env=${deployEnv} lock_timeout=${LOCK_TIMEOUT} statement_timeout=${STATEMENT_TIMEOUT}`,
  )

  const plan = []
  for (const change of CHANGES) {
    const sql = await fs.readFile(path.resolve(process.cwd(), 'prisma', 'migrations', change.id, 'migration.sql'), 'utf8')
    const checksum = crypto.createHash('sha256').update(sql).digest('hex')
    const recorded = await ledgerChecksum(client, change.id)
    if (recorded && recorded !== checksum) throw new Error(`${change.id}: the recorded checksum differs from the checked-in SQL`)
    const problems = await change.problems(client)
    if (recorded && problems.length) throw new Error(`${change.id} is recorded as applied but does not verify: ${problems.join('; ')}`)
    plan.push({ ...change, sql, checksum, recorded: Boolean(recorded), found: problems })
  }

  const missing = plan.filter((c) => c.found.length)
  for (const c of plan.filter((c) => !c.found.length)) console.log(`[task-workspace-schema] ${c.id}: verified${c.recorded ? '' : ' (not in ledger)'}`)
  if (!missing.length && (production || plan.every((c) => c.recorded))) {
    console.log('[task-workspace-schema] schema verified; nothing to apply')
  } else {
    for (const c of missing) console.log(`[task-workspace-schema] ${c.id}: needs applying — ${c.found.join('; ')}`)
    if (production && !productionMutationAllowed) {
      throw new Error(
        'Production schema change refused; nothing was written. Confirm a recoverable backup, then set ALLOW_PRODUCTION_SCHEMA_CHANGE=true for this one command.',
      )
    }
    for (const c of missing) {
      const why = await c.precondition(client)
      if (why) throw new Error(`${c.id}: ${why}; refusing to apply`)
    }

    await withApplyLock(client, async () => {
      await client.query(`
        CREATE TABLE IF NOT EXISTS "clearcaseiq_schema_changes" (
          "id" TEXT PRIMARY KEY,
          "checksum" VARCHAR(64) NOT NULL,
          "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
          "appliedBy" TEXT NOT NULL
        )
      `)
      for (const c of plan) {
        await client.query('BEGIN')
        try {
          // Another applicator may have finished it while this one waited for the lock.
          const problems = await c.problems(client)
          if (problems.length) {
            await client.query(c.sql)
            const after = await c.problems(client)
            if (after.length) throw new Error(`${c.id} did not verify after applying: ${after.join('; ')}`)
          }
          await client.query(
            `INSERT INTO "clearcaseiq_schema_changes" ("id", "checksum", "appliedBy") VALUES ($1, $2, $3)
             ON CONFLICT ("id") DO NOTHING`,
            [c.id, c.checksum, appliedBy],
          )
          await client.query('COMMIT')
          console.log(`[task-workspace-schema] ${c.id}: ${problems.length ? 'applied and verified' : 'verified and recorded'}`)
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined)
          throw new Error(`${c.id} rolled back: ${error.message}`)
        }
      }
    })
  }
} finally {
  await client.end().catch(() => undefined)
}
