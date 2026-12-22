/**
 * Read-only report of cases whose filing deadline may be wrong.
 *
 *   IMPACT_DATABASE_URL=postgresql://impact_reader:...@127.0.0.1:15432/clearcaseiq?sslmode=require \
 *     npx tsx scripts/deadline-impact-assessment.ts > impact.json
 *
 * Reads only the restricted views in deploy/impact-access/grant.sql, one small
 * page at a time, each in its own read-only transaction. It refuses to run for
 * a role that can write anything or can read the underlying case table.
 *
 * It makes no network call other than to that database. The output holds case
 * IDs, dates and statuses, and is still confidential case data.
 */
import { PrismaClient, type Prisma } from '@prisma/client'
import { deadlineInputFromFacts, deadlineState, resolveDeadline, addPeriod } from '../src/lib/deadline-engine'
import { SOL_RULES, normalizeClaimTypeForSOL } from '../src/lib/solRules'
import { parseLegalDate } from '../src/lib/legal-date'

const PAGE_SIZE = 200
const PAUSE_MS = 250

const source = process.env.IMPACT_DATABASE_URL
if (!source) throw new Error('Set IMPACT_DATABASE_URL to the restricted role. DATABASE_URL is deliberately ignored.')
const url = new URL(source)
url.searchParams.set('connection_limit', '1')
const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } })

const day = (d?: Date | null) => d?.toISOString().slice(0, 10) ?? null
const today = new Date().toISOString().slice(0, 10)
const daysUntil = (d: string) => Math.round((Date.parse(d) - Date.parse(today)) / 86_400_000)

type CaseRow = {
  id: string
  claimType: string | null
  venueState: string | null
  status: string
  manualReviewStatus: string | null
  manualReviewReason: string | null
  factsReadable: boolean
  facts: Record<string, any>
}
type TaskRow = { assessmentId: string; dueDate: Date }
type LeadRow = { assessmentId: string; status: string; lifecycleState: string }

function readOnly<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`
      await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`
      return run(tx)
    },
    { maxWait: 10_000, timeout: 30_000 },
  )
}

async function assertRestricted() {
  const [row] = await prisma.$queryRaw<
    Array<{ read_only: string; can_write: boolean; reads_cases: boolean; privileged: boolean }>
  >`
    SELECT current_setting('default_transaction_read_only') AS read_only,
           (SELECT coalesce(bool_or(has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')), false)
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('r', 'p', 'v', 'm')
               AND n.nspname NOT IN ('pg_catalog', 'information_schema')
               AND n.nspname NOT LIKE 'pg_toast%') AS can_write,
           (SELECT coalesce(bool_or(has_table_privilege(c.oid, 'SELECT')), false)
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'assessments') AS reads_cases,
           EXISTS (SELECT 1 FROM pg_roles r
                    WHERE (r.rolname = current_user AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb))
                       OR (r.rolname = 'rds_superuser' AND pg_has_role(current_user, r.oid, 'MEMBER'))) AS privileged`
  if (row.read_only !== 'on' || row.can_write || row.reads_cases || row.privileged) {
    throw new Error('Refusing to run: this role has more access than the assessment needs. Use impact_reader.')
  }
}

const readPage = (after: string) =>
  readOnly(async (tx) => {
    const cases = await tx.$queryRaw<CaseRow[]>`
      SELECT id, "claimType", "venueState", status, "manualReviewStatus", "manualReviewReason", "factsReadable", facts
        FROM impact_ro.cases WHERE id > ${after} ORDER BY id LIMIT ${PAGE_SIZE}`
    const ids = cases.map((c) => c.id)
    const tasks = await tx.$queryRaw<TaskRow[]>`
      SELECT "assessmentId", "dueDate" FROM impact_ro.deadline_tasks WHERE "assessmentId" = ANY(${ids})`
    const leads = await tx.$queryRaw<LeadRow[]>`
      SELECT "assessmentId", status, "lifecycleState" FROM impact_ro.leads WHERE "assessmentId" = ANY(${ids})`
    return { cases, tasks, leads }
  })

const URGENCY = ['POSSIBLY LATE', 'critical', 'high', 'review', 'medium', 'low', 'every reading has passed'] as const
type Urgency = (typeof URGENCY)[number]

function assess(a: CaseRow, tasks: TaskRow[], lead: LeadRow | undefined) {
  const input = deadlineInputFromFacts({ facts: a.facts, claimType: a.claimType, venueState: a.venueState })
  const sol = resolveDeadline(input)
  const state = deadlineState(input.state)
  const claim = normalizeClaimTypeForSOL(input.claimType || '')
  const incident = parseLegalDate(input.incidentDate)
  const incidentDay = incident.status === 'valid' ? incident.day : null
  const docketed = tasks.map((t) => day(t.dueDate) as string).sort()

  // What the software showed before this change.
  const oldYears = state ? SOL_RULES[state][claim]?.years : undefined
  const previousEngine =
    incidentDay && oldYears && Number.isInteger(oldYears) ? addPeriod(incidentDay, { years: oldYears }) : null
  const workstream = incidentDay ? addPeriod(incidentDay, { days: 730 }) : null
  const corrected = day(sol.expiresAt)
  const earliest = day(sol.earliestAt)
  const latest = day(sol.latestAt)

  const reasons: string[] = []
  if (!a.factsReadable) reasons.push('facts_unreadable')
  if (!state) reasons.push('jurisdiction_missing_or_unknown')
  if (state === 'LA' && incidentDay && incidentDay <= '2024-07-01' && claim !== 'medmal') reasons.push('louisiana_historical_prescription')
  if (state === 'FL' && incidentDay && incidentDay <= '2023-03-24' && claim !== 'medmal') reasons.push('florida_pre_2023_negligence')
  if (claim === 'medmal') reasons.push('medmal_discovery_minor_or_repose')
  if (claim === 'wrongful_death') reasons.push('wrongful_death_accrual')
  if (input.defendantType === 'government') reasons.push('government_defendant')
  if (corrected && workstream && corrected !== workstream) reasons.push('attorney_workstream_differs')
  if (corrected && previousEngine && corrected !== previousEngine) reasons.push('previous_calculation_differs')
  if (corrected && docketed.some((d) => d !== corrected && d !== earliest)) reasons.push('docketed_date_differs')
  const docketedLate = Boolean(earliest && docketed.some((d) => d > earliest))
  if (docketedLate) reasons.push('docketed_later_than_earliest_possible')
  // An assessment can be turned away before a lead exists, so "no lead" counts.
  const held =
    !lead || lead.status === 'rejected' || lead.lifecycleState === 'not_routable_yet' || a.manualReviewStatus === 'rejected'
  if (held && previousEngine && previousEngine < today && sol.status !== 'expired') {
    reasons.push('possibly_wrongly_treated_as_expired')
  }
  if (!reasons.length) return null

  const next = [earliest, day(sol.governmentClaim?.dueAt)].filter((d): d is string => Boolean(d)).sort()[0]
  const daysLeft = next ? daysUntil(next) : null
  let urgency: Urgency
  if (daysLeft === null) urgency = 'review'
  // Nothing suggests these can still be filed, unless the docket says otherwise.
  else if (sol.status === 'expired' && !docketedLate) urgency = 'every reading has passed'
  else if (daysLeft < 0) urgency = 'POSSIBLY LATE'
  else if (daysLeft <= 30) urgency = 'critical'
  else if (daysLeft <= 90) urgency = 'high'
  else urgency = daysLeft <= 365 ? 'medium' : 'low'

  return {
    caseId: a.id,
    urgency,
    daysLeft,
    state: input.state || null,
    claimType: input.claimType || null,
    incidentDate: incidentDay,
    assessmentStatus: a.status,
    manualReview: a.manualReviewStatus,
    leadStatus: lead?.status ?? 'no lead (unrouted)',
    lifecycleState: lead?.lifecycleState ?? null,
    existing: { docketed, previousEngine, workstream },
    provisional: {
      earliest,
      corrected,
      latest,
      governmentClaim: day(sol.governmentClaim?.dueAt),
      status: sol.status,
      rule: sol.ruleId ?? null,
    },
    reasons,
    attorneyReview: sol.review.reasons.map((r) => r.code),
  }
}

async function main() {
  await assertRestricted()
  const rows: NonNullable<ReturnType<typeof assess>>[] = []
  let scanned = 0
  let after = ''
  for (;;) {
    const page = await readPage(after)
    if (!page.cases.length) break
    after = page.cases[page.cases.length - 1].id
    scanned += page.cases.length
    for (const a of page.cases) {
      const row = assess(
        a,
        page.tasks.filter((t) => t.assessmentId === a.id),
        page.leads.find((l) => l.assessmentId === a.id),
      )
      if (row) rows.push(row)
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
  }

  rows.sort((x, y) => URGENCY.indexOf(x.urgency) - URGENCY.indexOf(y.urgency) || (x.daysLeft ?? 0) - (y.daysLeft ?? 0))
  const count = (values: string[]) =>
    values.reduce<Record<string, number>>((all, k) => ({ ...all, [k]: (all[k] ?? 0) + 1 }), {})
  const late = rows.filter((r) => r.urgency === 'POSSIBLY LATE' || r.urgency === 'critical')
  console.log(
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        note: 'Provisional. No date here is attorney-verified.',
        scanned,
        affected: rows.length,
        byUrgency: count(rows.map((r) => r.urgency)),
        byReason: count(rows.flatMap((r) => r.reasons)),
        cases: rows,
      },
      null,
      2,
    ),
  )
  // Printed apart from the report so it is seen even when stdout goes to a file.
  console.error(`Scanned ${scanned}, affected ${rows.length}. Send to an attorney now: ${late.length}`)
  for (const r of late) console.error(`  ${r.urgency}  ${r.caseId}  earliest ${r.provisional.earliest}  docketed ${r.existing.docketed.join(', ') || 'none'}`)
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
