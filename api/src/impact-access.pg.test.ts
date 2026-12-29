/**
 * Runs the production access scripts and the assessment against the throwaway
 * TLS server from scripts/with-test-db.mjs, so what is approved is what was tested.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const adminUrl = process.env.IMPACT_TEST_ADMIN_URL || ''
const psql = process.env.IMPACT_TEST_PSQL || ''
const ca = (process.env.IMPACT_TEST_CA || '').replace(/\\/g, '/')
const tlsName = process.env.IMPACT_TEST_TLS_NAME || ''
const enabled = /@127\.0\.0\.1:/.test(adminUrl) && Boolean(psql && ca && tlsName)
const access = path.resolve(__dirname, '../../deploy/impact-access')
const PRIVATE = 'PRIVATE-TEXT-MUST-NOT-LEAK'

describe.skipIf(!enabled)('production impact assessment access', () => {
  const { port, pathname } = new URL(adminUrl || 'postgresql://x@127.0.0.1:1/x')
  const database = pathname.slice(1)
  const ids = { la: 'impact-1-la', rejected: 'impact-2-rejected', junk: 'impact-3-junk', bad: 'impact-4-bad' }
  let admin: PrismaClient
  let folder: string

  const asOwner = (...args: string[]) => execFileSync(psql, ['-d', adminUrl, '-v', 'ON_ERROR_STOP=1', ...args], { stdio: 'pipe', encoding: 'utf8' })
  const asReader = (args: string[], host = tlsName) =>
    spawnSync(psql, [
      '-d', `host=${host} hostaddr=127.0.0.1 port=${port} dbname=${database} user=impact_reader sslmode=verify-full sslrootcert='${ca}'`,
      '-v', 'ON_ERROR_STOP=1', ...args,
    ], { encoding: 'utf8' })
  const verify = () => asReader(['-f', path.join(access, 'verify.sql')])
  const assess = (out: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [require.resolve('tsx/cli'), 'scripts/deadline-impact-assessment.ts', '--out', out], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        IMPACT_DB_HOST: tlsName, IMPACT_DB_PORT: port, IMPACT_DB_NAME: database, IMPACT_DB_PASSWORD: 'unused', IMPACT_DB_CA_FILE: ca,
        ...env,
      },
      encoding: 'utf8',
    })

  beforeAll(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'impact-report-'))
    admin = new PrismaClient({ datasources: { db: { url: adminUrl } } })
    const recent = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
    await admin.assessment.createMany({
      data: [
        { id: ids.la, claimType: 'auto', venueState: 'LA', manualReviewReason: PRIVATE, facts: JSON.stringify({ incident: { date: '2024-03-01', narrative: PRIVATE, publicEntity: PRIVATE } }) },
        { id: ids.rejected, claimType: 'auto', venueState: 'CA', facts: JSON.stringify({ incident: { date: recent } }) },
        {
          id: ids.junk, claimType: PRIVATE, venueState: PRIVATE, status: PRIVATE,
          facts: JSON.stringify({
            claimType: { text: PRIVATE },
            venue: { state: PRIVATE },
            incident: { date: [PRIVATE], discoveryDate: PRIVATE, dateOfDeath: `2024-01-01 ${PRIVATE}` },
            plaintiffContext: { dateOfBirth: PRIVATE },
            intakeData: { injuredParty: PRIVATE, branch: { defendantType: PRIVATE } },
          }),
        },
        { id: ids.bad, claimType: 'auto', venueState: 'CA', facts: 'not json' },
      ],
    })
    const task = { assessmentId: ids.la, title: PRIVATE, taskType: 'statute', deadlineType: 'sol' }
    await admin.caseTask.createMany({
      data: [
        { ...task, dueDate: new Date('2026-03-01T12:00:00Z') },
        { ...task, dueDate: new Date('2025-03-01T12:00:00Z'), status: 'done', mergedIntoId: 'another-task' },
        { ...task, title: `Notice of claim ${PRIVATE}`, taskType: 'general', deadlineType: null, dueDate: new Date('2024-09-01T12:00:00Z'), status: 'done' },
      ],
    })
    await admin.routingAnalytics.create({
      data: { assessmentId: ids.rejected, eventType: 'not_routable_yet', eventData: JSON.stringify({ reason: 'Statute of limitations has expired', note: PRIVATE }) },
    })
    await admin.intakeLead.create({
      data: { id: 'impact-intake', email: `${PRIVATE}@example.test`, venueState: 'TX', formSnapshot: JSON.stringify({ claimType: 'medmal', incidentDatePreset: 'custom', customDate: '2020-01-01', notes: PRIVATE }) },
    })
    asOwner('-v', `valid_until=${new Date(Date.now() + 3_600_000).toISOString()}`, '-f', path.join(access, 'grant.sql'))
  }, 60_000)

  afterAll(async () => {
    if (folder) rmSync(folder, { recursive: true, force: true })
    const all = { in: Object.values(ids) }
    await admin?.caseTask.deleteMany({ where: { assessmentId: all } })
    await admin?.routingAnalytics.deleteMany({ where: { assessmentId: all } })
    await admin?.intakeLead.deleteMany({ where: { id: 'impact-intake' } })
    await admin?.assessment.deleteMany({ where: { id: all } })
    await admin?.$disconnect()
  })

  it('passes its own access check and cannot read or change case tables', () => {
    const check = verify()
    expect(check.stderr).toContain('ACCESS CHECK PASSED')
    expect(check.status).toBe(0)
    expect(asReader(['-c', 'SELECT facts FROM public.assessments LIMIT 1']).stderr).toMatch(/permission denied for table assessments/)
    // Privileges, not just the read-only default, must stop a write.
    expect(asReader(['-c', 'SET default_transaction_read_only = off', '-c', `UPDATE impact_ro.leads SET "assessmentId" = 'x'`]).stderr).toMatch(/permission denied for view leads/)
  })

  it.each([
    ['a PUBLIC grant on one column', 'GRANT SELECT (email) ON public.users TO PUBLIC', 'REVOKE SELECT (email) ON public.users FROM PUBLIC', /can read public\.users/],
    ['a PUBLIC write grant', 'GRANT INSERT ON public.case_tasks TO PUBLIC', 'REVOKE INSERT ON public.case_tasks FROM PUBLIC', /can change public\.case_tasks/],
    ['membership of another role', 'CREATE ROLE impact_other; GRANT impact_other TO impact_reader', 'DROP ROLE impact_other', /member of role impact_other/],
    ['a login that lasts too long', `ALTER ROLE impact_reader VALID UNTIL 'infinity'`, `ALTER ROLE impact_reader VALID UNTIL '${new Date(Date.now() + 3_600_000).toISOString()}'`, /does not expire within 24 hours/],
  ])('refuses to run with %s', (_label, grant, undo, message) => {
    asOwner('-c', grant)
    try {
      const out = path.join(folder, 'refused.json')
      const run = assess(out)
      expect(run.stderr).toMatch(message)
      expect(run.status).toBe(1)
      expect(existsSync(out)).toBe(false)
    } finally {
      asOwner('-c', undo)
    }
  }, 60_000)

  it('refuses a server whose certificate is for another name', () => {
    expect(assess(path.join(folder, 'tls.json'), { IMPACT_DB_HOST: 'other.impact.test' }).stderr).toMatch(/STOPPED: .*(altnames|does not match)/i)
    expect(asReader(['-c', 'SELECT 1'], 'other.impact.test').stderr).toMatch(/does not match host name/)
  }, 60_000)

  it('refuses to save the report inside the repository', () => {
    expect(assess(path.resolve(__dirname, 'impact.json')).stderr).toContain('outside the repository')
  }, 60_000)

  it('withholds anything that is not a date, a yes/no or a known word', () => {
    for (const view of ['cases', 'deadline_tasks', 'leads', 'deadline_rejections', 'unfinished_intakes']) {
      const { stdout, stderr } = asReader(['-c', `SELECT * FROM impact_ro.${view}`])
      expect(stderr).toBe('')
      expect(stdout).not.toContain(PRIVATE)
    }
  })

  it('writes the report without private text or case IDs on the console', () => {
    const out = path.join(folder, 'impact.json')
    const run = assess(out)
    expect(run.stderr).toContain('ASSESSMENT COMPLETE')
    expect(run.stdout + run.stderr).not.toContain('impact-1-la')
    const text = readFileSync(out, 'utf8')
    expect(text).not.toContain(PRIVATE)
    const report = JSON.parse(text)
    const row = (id: string) => report.cases.find((c: any) => c.caseId === id)
    expect(row(ids.la)).toMatchObject({
      priority: 'possibly_missed',
      docket: { active: ['2026-03-01'], superseded: ['2025-03-01'] },
      governmentNotice: { docket: { completed: ['2024-09-01'] } },
      provisional: { earliest: '2025-03-01' },
    })
    expect(row(ids.rejected).reasons).toEqual(expect.arrayContaining(['rejected_for_expired_deadline', 'possible_incorrect_rejection']))
    expect(row(ids.junk).unusableFields).toEqual(
      expect.arrayContaining(['incident', 'discovery', 'death', 'birth', 'state', 'claim', 'party', 'defendant', 'claimType column', 'venueState column']),
    )
    expect(row(ids.bad).reasons).toContain('facts_unreadable')
    expect(report.unfinishedIntakes).toEqual([expect.objectContaining({ intakeId: 'impact-intake', shownAsExpired: '2022-01-01' })])
    // A second run must not replace the first report.
    expect(assess(out).stderr).toMatch(/STOPPED: EEXIST/)
  }, 60_000)

  it('is removed completely by revoke.sql, which can be run twice', () => {
    const revoke = () => asOwner('-A', '-t', '-f', path.join(access, 'revoke.sql'))
    expect(revoke()).toContain('0|0|0')
    expect(revoke()).toContain('0|0|0')
    expect(verify().status).not.toBe(0)
  })
})
