/**
 * Runs the production access scripts and the assessment against the throwaway
 * server from scripts/with-test-db.mjs, so what is approved is what was tested.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const adminUrl = process.env.IMPACT_TEST_ADMIN_URL || ''
const psql = process.env.IMPACT_TEST_PSQL || ''
const enabled = /@127\.0\.0\.1:/.test(adminUrl) && Boolean(psql)
const access = path.resolve(__dirname, '../../deploy/impact-access')
const NARRATIVE = 'PRIVATE-NARRATIVE-MUST-NOT-LEAK'

const runSql = (...args: string[]) => execFileSync(psql, ['-d', adminUrl, '-v', 'ON_ERROR_STOP=1', ...args], { stdio: 'pipe' })

describe.skipIf(!enabled)('production impact assessment access', () => {
  let admin: PrismaClient
  let reader: PrismaClient
  const readerUrl = enabled ? adminUrl.replace('://test@', '://impact_reader@') : ''
  const ids = ['impact-la', 'impact-fl', 'impact-none', 'impact-bad']

  const asReader = (...sql: string[]) =>
    spawnSync(psql, ['-d', readerUrl, '-v', 'ON_ERROR_STOP=1', ...sql.flatMap((s) => ['-c', s])], { encoding: 'utf8' })

  const assess = (url: string) =>
    spawnSync(process.execPath, [require.resolve('tsx/cli'), 'scripts/deadline-impact-assessment.ts'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, IMPACT_DATABASE_URL: url },
      encoding: 'utf8',
    })

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: adminUrl } } })
    const facts = (date: string) => JSON.stringify({ incident: { date, narrative: NARRATIVE } })
    await admin.assessment.createMany({
      data: [
        { id: ids[0], claimType: 'auto', venueState: 'LA', facts: facts('2024-03-01') },
        { id: ids[1], claimType: 'auto', venueState: 'FL', facts: facts('2023-03-01') },
        { id: ids[2], claimType: 'auto', venueState: '', facts: facts('2026-01-01') },
        { id: ids[3], claimType: 'auto', venueState: 'CA', facts: 'not json' },
      ],
    })
    await admin.caseTask.create({
      data: { assessmentId: ids[0], title: 'SOL', taskType: 'statute', deadlineType: 'sol', dueDate: new Date('2026-03-01T12:00:00Z') },
    })
    runSql('-v', `valid_until=${new Date(Date.now() + 3_600_000).toISOString()}`, '-f', path.join(access, 'grant.sql'))
    reader = new PrismaClient({ datasources: { db: { url: readerUrl } } })
  }, 60_000)

  afterAll(async () => {
    await reader?.$disconnect()
    await admin?.caseTask.deleteMany({ where: { assessmentId: { in: ids } } })
    await admin?.assessment.deleteMany({ where: { id: { in: ids } } })
    await admin?.$disconnect()
  })

  it('cannot read case tables or change anything', () => {
    expect(asReader('SELECT facts FROM public.assessments LIMIT 1').stderr).toMatch(/permission denied for table assessments/)
    expect(asReader('SELECT * FROM public.users LIMIT 1').stderr).toMatch(/permission denied for table users/)
    // Privileges, not just the read-only default, must stop a write.
    expect(asReader('SET default_transaction_read_only = off', `UPDATE impact_ro.leads SET status = 'x'`).stderr).toMatch(
      /permission denied for view leads/,
    )
  })

  it('does not expose the narrative', () => {
    const { stdout, stderr } = asReader('SELECT * FROM impact_ro.cases')
    expect(stderr).toBe('')
    expect(stdout).toContain('2024-03-01')
    expect(stdout).not.toContain(NARRATIVE)
  })
  it('reports the affected cases and flags the late one', () => {
    const run = assess(readerUrl)
    expect(run.stderr).toContain('Scanned')
    const report = JSON.parse(run.stdout)
    const row = (id: string) => report.cases.find((c: any) => c.caseId === id)
    expect(row(ids[0])).toMatchObject({
      urgency: 'POSSIBLY LATE',
      existing: { docketed: ['2026-03-01'] },
      provisional: { corrected: '2025-03-01' },
    })
    expect(row(ids[0]).reasons).toContain('louisiana_historical_prescription')
    expect(row(ids[1])).toMatchObject({ provisional: { corrected: '2027-03-01' } })
    expect(row(ids[1]).reasons).toContain('possibly_wrongly_treated_as_expired')
    expect(row(ids[2]).reasons).toContain('jurisdiction_missing_or_unknown')
    expect(row(ids[3]).reasons).toContain('facts_unreadable')
    expect(run.stdout).not.toContain(NARRATIVE)
  }, 60_000)

  it('refuses to run with a role that can write', () => {
    const run = assess(adminUrl)
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain('Refusing to run')
    expect(run.stdout).toBe('')
  }, 60_000)

  it('is removed completely by revoke.sql', async () => {
    runSql('-f', path.join(access, 'revoke.sql'))
    const [left] = await admin.$queryRaw<Array<{ n: bigint }>>`
      SELECT (SELECT count(*) FROM pg_roles WHERE rolname = 'impact_reader')
           + (SELECT count(*) FROM pg_namespace WHERE nspname = 'impact_ro') AS n`
    expect(Number(left.n)).toBe(0)
  })
})
