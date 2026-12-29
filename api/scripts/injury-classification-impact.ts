/**
 * Read-only impact of the injury-classification and corroboration rules on
 * existing cases. For each case it compares the underwriting stored with the
 * latest prediction (what production computed) with a recalculation under the
 * current code. Nothing is written, recalculated in place, routed or notified.
 *
 *   DRY_RUN_DATABASE_URL=postgresql://readonly@host/db npx tsx scripts/injury-classification-impact.ts [--days 365] [--limit 2000] [--json out.json] [--md out.md]
 *
 * Guards: one connection whose session is READ ONLY, a client that refuses
 * every write, and side-effect table counts compared before and after.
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
const base = new PrismaClient({ datasources: { db: { url: url + (url.includes('?') ? '&' : '?') + 'connection_limit=1' } }, log: ['error'] })
;(globalThis as any).__prisma = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (WRITES.has(operation)) throw new Error(`Dry run refused a write: ${model}.${operation}`)
        return query(args)
      },
    },
  },
})

const SIDE_EFFECT_TABLES = ['prediction', 'assessment', 'introduction', 'leadSubmission', 'notification', 'auditLog'] as const
async function counts() {
  const out: Record<string, number> = {}
  for (const table of SIDE_EFFECT_TABLES) out[table] = await (base as any)[table].count()
  return out
}

type Row = {
  assessmentId: string
  claimType: string
  storedAt: string | null
  before: { injury?: string; pricedAs?: string; expected?: number; tier?: string } | null
  after: { injury: string; pricedAs: string; corroboration: string; expected: number; tier: string; source: string }
  narrativeMentions: string[]
  causes: string[]
}

async function main() {
  await base.$executeRawUnsafe('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
  const [{ transaction_read_only }] = await base.$queryRawUnsafe<Array<{ transaction_read_only: string }>>('SHOW transaction_read_only')
  if (transaction_read_only !== 'on') throw new Error('Session is not read-only; stopping.')
  const before = await counts()

  const { loadUnderwritingInput } = await import('../src/lib/underwriting-input')
  const { underwriteCase } = await import('../src/lib/underwriting-engine')
  const { reportedInjury } = await import('../src/lib/injury-classification')

  const days = Number(arg('days') ?? 0)
  const assessments = await base.assessment.findMany({
    where: days > 0 ? { createdAt: { gte: new Date(Date.now() - days * 86_400_000) } } : {},
    orderBy: { createdAt: 'desc' },
    take: Number(arg('limit') ?? 2000),
    select: { id: true, claimType: true, predictions: { orderBy: { createdAt: 'desc' }, take: 1, select: { explain: true, createdAt: true } } },
  })

  const rows: Row[] = []
  const errors: Array<{ assessmentId: string; error: string }> = []
  for (const a of assessments) {
    try {
      const input = await loadUnderwritingInput(a.id)
      if (!input) continue
      const uw = underwriteCase(input)
      let stored: any = null
      try {
        stored = a.predictions[0]?.explain ? JSON.parse(a.predictions[0].explain as any)?.underwriting ?? null : null
      } catch {
        stored = null
      }
      const prior = stored
        ? { injury: stored.severity?.primaryInjury, pricedAs: stored.severity?.valuationInjury ?? stored.severity?.primaryInjury, expected: stored.settlement?.expected, tier: stored.severity?.tier }
        : null
      const causes: string[] = []
      const claimant = reportedInjury(input.facts)
      if (prior?.injury && prior.injury !== uw.severity.primaryInjury && uw.severity.injurySource === 'claimant_reported' && claimant === uw.severity.primaryInjury) {
        causes.push('injury no longer read from narrative')
      }
      if (uw.severity.valuationInjury !== uw.severity.primaryInjury && prior?.pricedAs && prior.pricedAs !== 'SOFT_TISSUE') {
        causes.push(`${uw.severity.primaryInjury.toLowerCase()} now needs a diagnosis code`)
      }
      if (prior?.expected != null && prior.expected !== uw.settlement.expected && causes.length === 0) {
        causes.push('other valuation change in this stack, or a stale stored prediction')
      }
      rows.push({
        assessmentId: a.id,
        claimType: a.claimType,
        storedAt: a.predictions[0]?.createdAt?.toISOString() ?? null,
        before: prior,
        after: {
          injury: uw.severity.primaryInjury,
          pricedAs: uw.severity.valuationInjury,
          corroboration: uw.severity.injuryCorroboration,
          expected: uw.settlement.expected,
          tier: uw.severity.tier,
          source: uw.severity.injurySource,
        },
        narrativeMentions: uw.severity.narrativeMentions.map((m) => `${m.injury.toLowerCase()} (${m.certainty})`),
        causes,
      })
    } catch (error) {
      errors.push({ assessmentId: a.id, error: error instanceof Error ? error.message : String(error) })
    }
  }

  const after = await counts()
  const unchanged = JSON.stringify(before) === JSON.stringify(after)
  const changed = rows.filter((r) => r.before && (r.before.injury !== r.after.injury || r.before.pricedAs !== r.after.pricedAs || r.before.expected !== r.after.expected))
  const tally = (values: string[]) => values.reduce<Record<string, number>>((acc, v) => ((acc[v] = (acc[v] ?? 0) + 1), acc), {})
  const summary = {
    readOnlySession: transaction_read_only,
    sideEffectCountsUnchanged: unchanged,
    cases: rows.length,
    withStoredUnderwriting: rows.filter((r) => r.before).length,
    changed: changed.length,
    byCause: tally(changed.flatMap((r) => r.causes)),
    injuryNoLongerFromNarrative: rows.filter((r) => r.causes.includes('injury no longer read from narrative')).length,
    awaitingDiagnosisCode: tally(rows.filter((r) => r.after.pricedAs !== r.after.injury).map((r) => r.after.injury)),
    narrativeClarificationsOpened: rows.filter((r) => r.narrativeMentions.length > 0).length,
    expectedTotalBefore: changed.reduce((n, r) => n + (r.before?.expected ?? 0), 0),
    expectedTotalAfter: changed.reduce((n, r) => n + r.after.expected, 0),
    errors: errors.length,
  }

  const jsonOut = arg('json')
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ summary, rows, errors }, null, 2))
  const mdOut = arg('md')
  if (mdOut) {
    const usd = (n?: number) => (n == null ? '–' : `$${Math.round(n / 1000)}k`)
    writeFileSync(mdOut, [
      '# Injury classification impact (read-only)',
      '',
      '```json',
      JSON.stringify(summary, null, 2),
      '```',
      '',
      '| Case | Claim | Injury before → after | Priced as before → after | Expected before → after | Corroboration | Narrative mentions | Cause |',
      '|---|---|---|---|---|---|---|---|',
      ...changed.map((r) =>
        `| ${r.assessmentId} | ${r.claimType} | ${r.before?.injury ?? '–'} → ${r.after.injury} | ${r.before?.pricedAs ?? '–'} → ${r.after.pricedAs} | ${usd(r.before?.expected)} → ${usd(r.after.expected)} | ${r.after.corroboration} | ${r.narrativeMentions.join(', ') || '–'} | ${r.causes.join('; ')} |`),
      '',
    ].join('\n'))
  }
  console.log(JSON.stringify(summary, null, 2))
  if (!unchanged) process.exitCode = 2
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => base.$disconnect())
