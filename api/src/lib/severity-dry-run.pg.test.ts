/**
 * Runs the minimum-severity dry run against a real Postgres seeded with
 * attorneys at minimums 0-4 and intake-shaped cases. Skipped unless
 * DATABASE_URL points at a throwaway database (scripts/with-test-db.mjs).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const url = process.env.RUN_LINEAGE_POSTGRES_QA === 'true' ? process.env.DATABASE_URL : undefined
const db = url ? new PrismaClient({ datasources: { db: { url } } }) : null

const injury = (extra: Record<string, unknown>) => ({ claimType: 'auto', injuries: [{ bodyParts: [], diagnoses: [], ...extra }] })
const CASES: Record<string, Record<string, unknown>> = {
  'sev-missing': { claimType: 'auto', injuries: [] },
  'sev-minor': injury({ description: 'minor' }),
  'sev-moderate': injury({ description: 'moderate' }),
  'sev-serious': injury({ description: 'serious' }),
  'sev-fracture-reported': injury({ description: 'moderate', diagnoses: ['fracture'] }),
  'sev-fracture-coded': { ...injury({ description: 'minor' }), clinical: { icdCodes: ['S52.501A'], cptCodes: ['73090'] } },
  'sev-narrative-only': { ...injury({}), incident: { narrative: 'I broke my leg, it was nearly fatal' } },
}

describe.skipIf(!db)('minimum-severity dry run on Postgres', () => {
  let out: any
  let stdout = ''

  beforeAll(async () => {
    for (const min of [null, 0, 1, 2, 3, 4]) {
      const id = `sev-att-${min ?? 'none'}`
      await db!.attorney.create({
        data: {
          id,
          name: `Attorney min ${min ?? 'none'}`,
          email: `${id}@dryrun.test`,
          specialties: JSON.stringify(['auto']),
          venues: JSON.stringify(['CA']),
          isActive: true,
          isVerified: true,
          attorneyProfile: { create: { jurisdictions: JSON.stringify([{ state: 'CA', counties: [] }]), minInjurySeverity: min } },
        } as any,
      })
    }
    for (const [id, facts] of Object.entries(CASES)) {
      await db!.assessment.create({ data: { id, claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts: JSON.stringify(facts) } as any })
    }

    const dir = mkdtempSync(path.join(os.tmpdir(), 'sev-dry-run-'))
    const json = path.join(dir, 'out.json')
    const tsx = [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('../node_modules/tsx/dist/cli.mjs')].find((p) => {
      try { readFileSync(p); return true } catch { return false }
    })!
    const run = spawnSync(process.execPath, [tsx, 'scripts/severity-dry-run.ts', '--json', json], {
      env: { ...process.env, DRY_RUN_DATABASE_URL: url },
      encoding: 'utf8',
    })
    stdout = run.stdout + run.stderr
    expect(run.status, stdout).toBe(0)
    out = JSON.parse(readFileSync(json, 'utf8'))
  }, 120_000)

  afterAll(async () => {
    await db!.assessment.deleteMany({ where: { id: { in: Object.keys(CASES) } } })
    await db!.attorneyProfile.deleteMany({ where: { attorneyId: { startsWith: 'sev-att-' } } })
    await db!.attorney.deleteMany({ where: { id: { startsWith: 'sev-att-' } } })
    await db!.$disconnect()
  })

  const caseRow = (id: string) => out.cases.find((c: any) => c.assessmentId === id)

  it('runs in a read-only session and changes no side-effect table', () => {
    expect(out.readOnlySession).toBe('on')
    expect(out.sideEffectCounts.unchanged).toBe(true)
  })

  it('reproduces the defect before: any minimum of 1 or more excluded every intake case', () => {
    for (const id of Object.keys(CASES)) {
      expect(caseRow(id).legacyLevel).toBe(0)
      expect(caseRow(id).candidatesBefore.sort()).toEqual(['sev-att-0', 'sev-att-none'])
    }
  })

  it('applies each minimum to the source-aware level after', () => {
    const after = (id: string) => caseRow(id).candidatesAfter.sort()
    expect(after('sev-minor')).toEqual(['sev-att-0', 'sev-att-1', 'sev-att-none'])
    expect(after('sev-moderate')).toEqual(['sev-att-0', 'sev-att-1', 'sev-att-2', 'sev-att-none'])
    expect(after('sev-serious')).toEqual(['sev-att-0', 'sev-att-1', 'sev-att-2', 'sev-att-3', 'sev-att-none'])
    expect(after('sev-fracture-reported')).toEqual(['sev-att-0', 'sev-att-1', 'sev-att-2', 'sev-att-3', 'sev-att-none'])
    expect(caseRow('sev-fracture-coded').severity).toMatchObject({ level: 3, source: 'documented' })
    expect(after('sev-fracture-coded')).toEqual(['sev-att-0', 'sev-att-1', 'sev-att-2', 'sev-att-3', 'sev-att-none'])
  })

  it('keeps unknown severity unknown: no attorney excluded, each minimum reported as not evaluated', () => {
    for (const id of ['sev-missing', 'sev-narrative-only']) {
      expect(caseRow(id).severity).toEqual({ level: null, source: 'unknown', basis: [] })
      expect(caseRow(id).candidatesAfter).toHaveLength(6)
      expect(caseRow(id).unknownSeverityPasses.sort()).toEqual(['sev-att-1', 'sev-att-2', 'sev-att-3', 'sev-att-4'])
    }
  })

  it('lists the affected attorneys', () => {
    expect(out.attorneys.withMinimum.map((a: any) => a.minimum).sort()).toEqual([1, 2, 3, 4])
    expect(out.summary.attorneysLosingCases).toEqual({})
    expect(out.summary.attorneysGainingCases['sev-att-4']).toBe(2)
  })

  it('refuses writes inside the read-only session', async () => {
    const ro = new PrismaClient({ datasources: { db: { url: `${url}${url!.includes('?') ? '&' : '?'}connection_limit=1` } } })
    try {
      await ro.$executeRawUnsafe('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
      await expect(ro.assessment.update({ where: { id: 'sev-minor' }, data: { venueCounty: 'Changed' } })).rejects.toThrow(/read-only/i)
    } finally {
      await ro.$disconnect()
    }
  })
})
