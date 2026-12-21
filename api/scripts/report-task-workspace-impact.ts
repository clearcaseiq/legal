/**
 * Read-only impact report for the task workspace release (PR #22 / #23).
 * Every query runs inside a READ ONLY transaction that is rolled back; nothing
 * is written, regenerated or sent. Works against the schema before or after
 * the work-slot migration.
 *
 *   DATABASE_URL=... npx tsx scripts/report-task-workspace-impact.ts [--json]
 *
 * Sections:
 *   1. Demands approved before fingerprints (finalized, unsent, no approval
 *      hash): the approval step will ask for a re-review. Original approval,
 *      date and approved amount are listed as they are and stay unchanged.
 *   2. Sent demands with no gate approval (imported / pre-gate): an attorney
 *      can attest to close the approval step.
 *   3. Open automated tasks the slot sweep would fold into another open task
 *      for the same work (closed with mergedIntoId and an audit row; never deleted).
 */
import pg from 'pg'
import { computeWorkIdentity } from '../src/lib/task-work-slot'

const CLOSED = ['done', 'completed', 'deleted', 'cancelled', 'skipped']

function config(url: string) {
  const u = new URL(url)
  const sslmode = (u.searchParams.get('sslmode') || '').toLowerCase()
  for (const key of [...u.searchParams.keys()]) u.searchParams.delete(key)
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)
  return { connectionString: u.toString(), ssl: sslmode === 'disable' || (local && !sslmode) ? false : { rejectUnauthorized: false } }
}

async function main() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required')
  const json = process.argv.includes('--json')
  const client = new pg.Client(config(url))
  await client.connect()
  await client.query(`SET statement_timeout = '60s'`)
  await client.query('BEGIN TRANSACTION READ ONLY')
  try {
    const newest = `
      SELECT DISTINCT ON (d."assessmentId") d.*
        FROM demand_letters d
       ORDER BY d."assessmentId", d."createdAt" DESC`
    const caseCols = `a."referenceCode" AS "caseRef", l.id AS "leadId", l.status AS "leadStatus"`
    const caseJoin = `JOIN assessments a ON a.id = n."assessmentId" LEFT JOIN lead_submissions l ON l."assessmentId" = n."assessmentId"`

    const legacy = await client.query(
      `SELECT ${caseCols}, n.id AS "demandId", n."currentVersion" AS version, n.status, n."finalizedAt", n."finalizedByName",
              n."approvedDemandAmount", n."approvedById"
         FROM (${newest}) n ${caseJoin}
        WHERE upper(n.status) = 'FINAL' AND n."approvedById" IS NOT NULL AND n."approvedDraftHash" IS NULL
        ORDER BY n."finalizedAt" NULLS LAST`,
    )
    const attestable = await client.query(
      `SELECT ${caseCols}, n.id AS "demandId", n."currentVersion" AS version, n.origin, n."sentAt",
              (n.origin = 'imported' OR n."importedFilePath" IS NOT NULL) AS imported
         FROM (${newest}) n ${caseJoin}
        WHERE upper(n.status) = 'SENT' AND n."approvedById" IS NULL
        ORDER BY n."sentAt" NULLS LAST`,
    )
    // Older approved letters with no fingerprint that are not the newest letter do not drive the gate.
    const legacyNotNewest = await client.query(
      `SELECT count(*)::int AS n FROM demand_letters d
        WHERE upper(d.status) = 'FINAL' AND d."approvedById" IS NOT NULL AND d."approvedDraftHash" IS NULL`,
    )

    const hasSlot = (
      await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'case_tasks' AND column_name = 'openWorkSlot'`,
      )
    ).rowCount
    const tasks = await client.query(
      `SELECT id, "assessmentId", title, notes, "checkpointType", "sourceTemplateStepId", status, "createdById", "mergedIntoId",
              "assignedUserId", "assignedTo", "createdAt"${hasSlot ? `, "workRef", "openWorkSlot"` : ''}
         FROM case_tasks
        WHERE "mergedIntoId" IS NULL AND "createdById" IS NULL AND status <> ALL($1)`,
      [CLOSED],
    )
    const groups = new Map<string, any[]>()
    let reslotted = 0
    for (const t of tasks.rows) {
      const { slot } = computeWorkIdentity(t)
      if (hasSlot && t.openWorkSlot && t.openWorkSlot !== slot) reslotted += 1
      if (!slot) continue
      const key = `${t.assessmentId}|${slot}`
      groups.set(key, [...(groups.get(key) || []), t])
    }
    const folds = [...groups.entries()]
      .filter(([, rows]) => rows.length > 1)
      .map(([key, rows]) => {
        const [assessmentId, slot] = key.split('|')
        return {
          assessmentId,
          slot,
          open: rows.length,
          wouldFold: rows.length - 1,
          assignees: [...new Set(rows.map((r) => r.assignedTo || r.assignedUserId).filter(Boolean))],
          titles: rows.map((r) => r.title),
        }
      })
    const byWork = new Map<string, number>()
    for (const f of folds) {
      const work = f.slot.replace(/^key:/, '').split(':')[0]
      byWork.set(work, (byWork.get(work) || 0) + f.wouldFold)
    }

    const report = {
      generatedAt: new Date().toISOString(),
      readOnly: true,
      legacyApprovals: { cases: legacy.rowCount, rows: legacy.rows, allUnfingerprintedFinal: legacyNotNewest.rows[0].n },
      attestable: { cases: attestable.rowCount, rows: attestable.rows },
      taskSlots: {
        openAutomatedTasks: tasks.rowCount,
        slotColumnsPresent: Boolean(hasSlot),
        wouldReslot: reslotted,
        duplicateGroups: folds.length,
        wouldFold: folds.reduce((s, f) => s + f.wouldFold, 0),
        casesAffected: new Set(folds.map((f) => f.assessmentId)).size,
        groupsWithConflictingAssignees: folds.filter((f) => f.assignees.length > 1).length,
        byWork: Object.fromEntries([...byWork.entries()].sort((a, b) => b[1] - a[1])),
        sample: folds.slice(0, 15),
      },
    }

    if (json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`Task workspace impact report (read-only) — ${report.generatedAt}\n`)
      console.log(`1. Approved before fingerprints, unsent (newest letter): ${legacy.rowCount} case(s); ${report.legacyApprovals.allUnfingerprintedFinal} such letter(s) in total`)
      for (const r of legacy.rows) {
        console.log(
          `   ${r.caseRef || r.leadId || '?'}  demand ${r.demandId} v${r.version}  finalized ${r.finalizedAt ? new Date(r.finalizedAt).toISOString().slice(0, 10) : '?'} by ${r.finalizedByName || '?'}  approved amount ${r.approvedDemandAmount ?? '—'}  (lead ${r.leadStatus || '?'})`,
        )
      }
      console.log(`\n2. Sent without a gate approval (attestable): ${attestable.rowCount} case(s)`)
      for (const r of attestable.rows) {
        console.log(`   ${r.caseRef || r.leadId || '?'}  demand ${r.demandId} v${r.version}  ${r.imported ? 'imported' : 'sent before the gate'}  sent ${r.sentAt ? new Date(r.sentAt).toISOString().slice(0, 10) : '?'}`)
      }
      const s = report.taskSlots
      console.log(`\n3. Open automated tasks: ${s.openAutomatedTasks}${s.slotColumnsPresent ? '' : ' (slot columns not yet migrated)'}`)
      console.log(`   would re-slot: ${s.wouldReslot}; duplicate groups: ${s.duplicateGroups}; tasks the sweep would fold: ${s.wouldFold} across ${s.casesAffected} case(s)`)
      console.log(`   groups whose tasks have different assignees (noted on the keeper): ${s.groupsWithConflictingAssignees}`)
      for (const [work, n] of Object.entries(s.byWork)) console.log(`   ${work}: ${n}`)
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined)
    await client.end().catch(() => undefined)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
