/**
 * Read-only report of cases whose filing deadline may be wrong.
 * Run it by following deploy/impact-access/RUNBOOK.md.
 *
 *   npx tsx scripts/deadline-impact-assessment.ts --out <file outside the repository>
 *
 * It connects only as impact_reader, only through the local tunnel, and only if
 * the server proves it is the named database. It runs verify.sql first and stops
 * if the login can do anything beyond reading the five restricted views.
 *
 * The console shows counts, never case IDs. The report is confidential.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import {
  assessCase,
  assessIntake,
  buildReport,
  type CaseResult,
  type CaseRow,
  type IntakeResult,
  type IntakeRow,
  type LeadRow,
  type TaskRow,
} from './deadline-impact-rules'

const PAGE_SIZE = 200
const PAUSE_MS = 250
const repository = path.resolve(__dirname, '../..')

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set. Follow deploy/impact-access/RUNBOOK.md.`)
  return value
}

function reportPath(): string {
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  if (!values.out || !path.isAbsolute(values.out)) throw new Error('Give a full path: --out C:\\...\\impact.json')
  const inside = path.relative(repository, path.resolve(values.out))
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) throw new Error('Save the report outside the repository.')
  return values.out
}

async function page<T>(client: Client, read: () => Promise<T>): Promise<T> {
  await client.query('BEGIN READ ONLY')
  const result = await read()
  await client.query('COMMIT')
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
  return result
}

async function main() {
  const out = reportPath()
  const client = new Client({
    host: '127.0.0.1',
    port: Number(process.env.IMPACT_DB_PORT || 15432),
    database: required('IMPACT_DB_NAME'),
    user: 'impact_reader',
    password: required('IMPACT_DB_PASSWORD'),
    application_name: 'deadline-impact-assessment',
    connectionTimeoutMillis: 15_000,
    // The tunnel ends at 127.0.0.1, so the certificate is checked against the
    // database's real name instead. There is no option to turn this off.
    ssl: {
      ca: readFileSync(required('IMPACT_DB_CA_FILE'), 'utf8'),
      servername: required('IMPACT_DB_HOST'),
      rejectUnauthorized: true,
    },
  })
  client.on('notice', (n) => console.error(n.message))
  client.on('error', (e) => console.error(`Connection lost: ${e.message}`))
  await client.connect()
  try {
    await client.query(readFileSync(path.join(repository, 'deploy/impact-access/verify.sql'), 'utf8'))

    const cases: CaseResult[] = []
    const scanned = { cases: 0, intakes: 0 }
    for (let after = ''; ; ) {
      const { rows, tasks, leads, rejected } = await page(client, async () => {
        const { rows } = await client.query<CaseRow>('SELECT * FROM impact_ro.cases WHERE id > $1 ORDER BY id LIMIT $2', [after, PAGE_SIZE])
        const ids = [rows.map((c) => c.id)]
        const { rows: tasks } = await client.query<TaskRow>('SELECT * FROM impact_ro.deadline_tasks WHERE "assessmentId" = ANY($1)', ids)
        const { rows: leads } = await client.query<LeadRow>('SELECT * FROM impact_ro.leads WHERE "assessmentId" = ANY($1)', ids)
        const { rows: rejected } = await client.query<{ assessmentId: string }>(
          'SELECT * FROM impact_ro.deadline_rejections WHERE "assessmentId" = ANY($1)', ids)
        return { rows, tasks, leads, rejected }
      })
      if (!rows.length) break
      after = rows[rows.length - 1].id
      scanned.cases += rows.length
      const mine = (id: string) => (r: { assessmentId: string }) => r.assessmentId === id
      cases.push(...rows.map((c) => assessCase(c, tasks.filter(mine(c.id)), leads.filter(mine(c.id)), rejected.some(mine(c.id)))))
    }

    const intakes: IntakeResult[] = []
    for (let after = ''; ; ) {
      const { rows } = await page(client, () =>
        client.query<IntakeRow>('SELECT * FROM impact_ro.unfinished_intakes WHERE id > $1 ORDER BY id LIMIT $2', [after, PAGE_SIZE]))
      if (!rows.length) break
      after = rows[rows.length - 1].id
      scanned.intakes += rows.length
      intakes.push(...rows.map((r) => assessIntake(r)).filter((r): r is IntakeResult => r !== null))
    }

    const report = buildReport(cases, intakes, scanned)
    // 'wx' refuses to overwrite an earlier report.
    writeFileSync(out, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    const { summary } = report
    console.error(`ASSESSMENT COMPLETE: ${scanned.cases} cases and ${scanned.intakes} unfinished intakes scanned.`)
    console.error(`  For an attorney today: ${summary.attorneyToday}`)
    for (const [name, n] of Object.entries(summary.byPriority)) console.error(`    ${name}: ${n}`)
    console.error(`  Unfinished intakes possibly turned away: ${summary.unfinishedIntakesPossiblyTurnedAway}`)
    console.error(`  Report: ${out}`)
  } finally {
    await client.end()
  }
}

main().catch((error) => {
  console.error(`STOPPED: ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
})
