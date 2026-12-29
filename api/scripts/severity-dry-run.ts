/**
 * Read-only dry run of the attorney minimum-severity fix.
 *
 *   DRY_RUN_DATABASE_URL=postgresql://readonly@host/db npx tsx scripts/severity-dry-run.ts [--days 90] [--limit 500] [--json out.json] [--md out.md]
 *
 * Three independent guards keep it read-only: one connection whose session is
 * set to READ ONLY by the database, a client that refuses every write
 * operation, and row counts of the side-effect tables checked before and after.
 * Prefer a read-only role or replica URL as well.
 */
import { writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'

const url = process.env.DRY_RUN_DATABASE_URL
if (!url) {
  console.error('Set DRY_RUN_DATABASE_URL (a read-only role or replica is preferred).')
  process.exit(1)
}
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'])
const single = url + (url.includes('?') ? '&' : '?') + 'connection_limit=1'
const base = new PrismaClient({ datasources: { db: { url: single } }, log: ['error'] })
const guarded = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (WRITES.has(operation)) throw new Error(`Dry run refused a write: ${model}.${operation}`)
        return query(args)
      },
    },
  },
})
;(globalThis as any).__prisma = guarded

const SIDE_EFFECT_TABLES = ['introduction', 'leadSubmission', 'notification', 'billingPayment', 'platformPayment', 'message', 'auditLog'] as const

async function counts() {
  const out: Record<string, number | 'n/a'> = {}
  for (const table of SIDE_EFFECT_TABLES) {
    const delegate = (base as any)[table]
    out[table] = delegate?.count ? await delegate.count() : 'n/a'
  }
  return out
}

async function main() {
  await base.$executeRawUnsafe('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
  const [{ transaction_read_only }] = await base.$queryRawUnsafe<Array<{ transaction_read_only: string }>>('SHOW transaction_read_only')
  if (transaction_read_only !== 'on') throw new Error('Session is not read-only; stopping.')

  const before = await counts()
  const { runSeverityDryRun } = await import('../src/lib/severity-dry-run')
  const days = Number(arg('days') ?? 0)
  const report = await runSeverityDryRun({
    since: days > 0 ? new Date(Date.now() - days * 86_400_000) : undefined,
    limit: Number(arg('limit') ?? 500),
  })
  const after = await counts()
  const unchanged = JSON.stringify(before) === JSON.stringify(after)

  const result = { readOnlySession: transaction_read_only, sideEffectCounts: { before, after, unchanged }, ...report }
  const jsonOut = arg('json')
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(result, null, 2))
  const mdOut = arg('md')
  if (mdOut) writeFileSync(mdOut, toMarkdown(result))
  console.log(JSON.stringify({ readOnlySession: transaction_read_only, unchanged, ...report.summary, attorneysWithMinimum: report.attorneys.withMinimum.length }, null, 2))
  if (!unchanged) process.exitCode = 2
}

function toMarkdown(r: any) {
  const s = r.summary
  const changed = r.cases.filter((c: any) => c.gained.length + c.lost.length > 0 || c.topBefore.join() !== c.topAfter.join())
  return [
    '# Minimum-severity dry run',
    '',
    `Read-only session: ${r.readOnlySession}. Side-effect table counts unchanged: ${r.sideEffectCounts.unchanged}.`,
    '',
    `Attorneys active and verified: ${r.attorneys.total}; with a minimum severity: ${r.attorneys.withMinimum.length} (${r.attorneys.withMinimum.map((a: any) => `${a.id}: ${a.minimum}`).join(', ') || 'none'}).`,
    '',
    `Cases: ${s.cases}. Candidate set changed: ${s.casesWithCandidateChange}. Top-3 order changed: ${s.casesWithTopChange}.`,
    `Candidate pairs before / after: ${s.candidatesBefore} / ${s.candidatesAfter}.`,
    `Severity source: ${JSON.stringify(s.bySource)}. Level: ${JSON.stringify(s.byLevel)}.`,
    '',
    '| Case | Claim | Venue | Severity (source) | Old value | Eligible ignoring severity | Before | After | Gained | Lost | Unknown passes | Top before | Top after |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...changed.map((c: any) =>
      `| ${c.assessmentId} | ${c.claimType} | ${c.venue} | ${c.severity.level ?? 'unknown'} (${c.severity.source}) | ${c.legacyLevel} | ${c.eligibleIgnoringSeverity} | ${c.candidatesBefore.length} | ${c.candidatesAfter.length} | ${c.gained.join(' ') || '–'} | ${c.lost.join(' ') || '–'} | ${c.unknownSeverityPasses.join(' ') || '–'} | ${c.topBefore.join(' ')} | ${c.topAfter.join(' ')} |`),
    '',
  ].join('\n')
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => base.$disconnect())
