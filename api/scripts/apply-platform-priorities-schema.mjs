/**
 * Unblock prisma db push for platform-priorities schema changes that Prisma
 * treats as destructive (quality_reports unique-index swap).
 *
 * QA Deploy #464/#465 failed because the API entrypoint runs
 * `prisma db push` without --accept-data-loss, which refuses:
 *   DROP INDEX "quality_reports_leadId_key"
 * This script applies that checked-in migration first so push is additive-only.
 *
 *   DEPLOY_ENV=qa DATABASE_URL=... node scripts/apply-platform-priorities-schema.mjs
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import pg from 'pg'

const CHANGE_ID = '20261214050000_add_lead_quality_disputes'
const sqlPath = path.resolve(process.cwd(), 'prisma', 'migrations', CHANGE_ID, 'migration.sql')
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

async function indexExists(client, name) {
  const result = await client.query(
    `SELECT 1 FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = $1`,
    [name],
  )
  return result.rowCount === 1
}

async function columnExists(client, table, column) {
  const result = await client.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = $1
        AND column_name = $2`,
    [table, column],
  )
  return result.rowCount === 1
}

async function verify(client) {
  if (await indexExists(client, 'quality_reports_leadId_key')) {
    throw new Error('quality_reports_leadId_key still exists; unique-on-leadId was not dropped')
  }
  if (!(await indexExists(client, 'quality_reports_leadId_reportedBy_key'))) {
    throw new Error('quality_reports_leadId_reportedBy_key is missing')
  }
  for (const column of [
    'disputeType',
    'requestedResolution',
    'resolvedResolution',
    'refundPaymentLink',
    'resolvedById',
    'resolvedAt',
    'slaDueAt',
    'slaBreachedAt',
  ]) {
    if (!(await columnExists(client, 'quality_reports', column))) {
      throw new Error(`quality_reports.${column} is missing`)
    }
  }
}

const sql = await fs.readFile(sqlPath, 'utf8')
const checksum = crypto.createHash('sha256').update(sql).digest('hex')
const client = new pg.Client(pgConfigFromPrismaUrl(databaseUrl))

try {
  await client.connect()
  const identity = await client.query(
    `SELECT current_database() AS database, current_user AS username, version() AS version`,
  )
  if (!String(identity.rows[0]?.version || '').includes('PostgreSQL')) {
    throw new Error('The target is not PostgreSQL')
  }
  console.log(
    `[platform-priorities-schema] target=${identity.rows[0].database} user=${identity.rows[0].username} env=${deployEnv}`,
  )

  await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [CHANGE_ID])
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS "clearcaseiq_schema_changes" (
        "id" TEXT PRIMARY KEY,
        "checksum" VARCHAR(64) NOT NULL,
        "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "appliedBy" TEXT NOT NULL
      )
    `)

    const recorded = await client.query(
      `SELECT "checksum" FROM "clearcaseiq_schema_changes" WHERE "id" = $1`,
      [CHANGE_ID],
    )

    if (recorded.rowCount) {
      if (recorded.rows[0].checksum !== checksum) {
        throw new Error('The recorded migration checksum differs from the checked-in SQL')
      }
      await verify(client)
      console.log('[platform-priorities-schema] already applied and verified')
      process.exitCode = 0
    } else if (
      !(await indexExists(client, 'quality_reports_leadId_key')) &&
      (await indexExists(client, 'quality_reports_leadId_reportedBy_key'))
    ) {
      // Schema already matches (e.g. applied out of band); ledger and continue.
      await verify(client)
      await client.query(
        `INSERT INTO "clearcaseiq_schema_changes" ("id", "checksum", "appliedBy")
         VALUES ($1, $2, $3)
         ON CONFLICT ("id") DO NOTHING`,
        [CHANGE_ID, checksum, process.env.GIT_COMMIT || process.env.USER || 'operator'],
      )
      console.log('[platform-priorities-schema] adopted already-applied schema')
    } else {
      if (production && !productionMutationAllowed) {
        throw new Error(
          'Production schema change refused. Confirm a recoverable backup, then set ALLOW_PRODUCTION_SCHEMA_CHANGE=true for this one command.',
        )
      }
      if (!(await columnExists(client, 'quality_reports', 'leadId'))) {
        throw new Error('quality_reports table is missing; refuse to apply disputes migration')
      }

      await client.query('BEGIN')
      try {
        await client.query(sql)
        await verify(client)
        await client.query(
          `INSERT INTO "clearcaseiq_schema_changes" ("id", "checksum", "appliedBy")
           VALUES ($1, $2, $3)`,
          [CHANGE_ID, checksum, process.env.GIT_COMMIT || process.env.USER || 'operator'],
        )
        await client.query('COMMIT')
        console.log('[platform-priorities-schema] applied and verified')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [CHANGE_ID]).catch(() => undefined)
  }
} finally {
  await client.end().catch(() => undefined)
}
