/**
 * Runs the injury-classification impact script against a real Postgres seeded
 * with cases whose stored predictions came from narrative keywords. Skipped
 * unless DATABASE_URL points at a throwaway database (scripts/with-test-db.mjs).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { beforeAll, describe, expect, it } from 'vitest'

const url = process.env.RUN_LINEAGE_POSTGRES_QA === 'true' ? process.env.DATABASE_URL : undefined
const db = url ? new PrismaClient({ datasources: { db: { url } } }) : null

const facts = (narrative: string, diagnoses: string[] = [], extra: Record<string, unknown> = {}) => ({
  claimType: 'auto',
  incident: { narrative, date: '2026-09-01', location: 'Los Angeles, CA' },
  venue: { state: 'CA', county: 'Los Angeles' },
  injuries: [{ description: 'moderate', bodyParts: [], diagnoses }],
  damages: { med_charges: 7500 },
  treatment: [],
  ...extra,
})

const CASES: Record<string, { facts: Record<string, unknown>; stored: { injury: string; expected: number } }> = {
  'impact-taillight': { facts: facts('I was rear-ended. Their car had a broken taillight.'), stored: { injury: 'BROKEN_BONE', expected: 42000 } },
  'impact-nearly-killed': { facts: facts('I was rear-ended. It nearly killed me, a fatal-looking crash.'), stored: { injury: 'WRONGFUL_DEATH', expected: 368000 } },
  'impact-self-fracture': { facts: facts('I was rear-ended.', ['fracture']), stored: { injury: 'BROKEN_BONE', expected: 48000 } },
  'impact-narrative-fracture': { facts: facts('I was rear-ended and fractured my wrist.'), stored: { injury: 'BROKEN_BONE', expected: 42000 } },
}

describe.skipIf(!db)('injury classification impact on Postgres', () => {
  let out: any

  beforeAll(async () => {
    for (const [id, c] of Object.entries(CASES)) {
      await db!.assessment.create({ data: { id, claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts: JSON.stringify(c.facts) } as any })
      await db!.prediction.create({
        data: {
          assessmentId: id,
          modelVersion: 'before',
          viability: '{}',
          bands: '{}',
          explain: JSON.stringify({ underwriting: { severity: { primaryInjury: c.stored.injury, valuationInjury: c.stored.injury, tier: 'Moderate' }, settlement: { expected: c.stored.expected } } }),
        },
      })
    }
    const json = path.join(mkdtempSync(path.join(os.tmpdir(), 'impact-')), 'out.json')
    const tsx = [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('../node_modules/tsx/dist/cli.mjs')].find(existsSync)!
    const run = spawnSync(process.execPath, [tsx, 'scripts/injury-classification-impact.ts', '--json', json], {
      env: { ...process.env, DRY_RUN_DATABASE_URL: url },
      encoding: 'utf8',
    })
    expect(run.status, run.stdout + run.stderr).toBe(0)
    out = JSON.parse(readFileSync(json, 'utf8'))
  }, 120_000)

  const row = (id: string) => out.rows.find((r: any) => r.assessmentId === id)

  it('runs read-only and leaves predictions and assessments untouched', async () => {
    expect(out.summary.readOnlySession).toBe('on')
    expect(out.summary.sideEffectCountsUnchanged).toBe(true)
    expect(await db!.prediction.count({ where: { assessmentId: { in: Object.keys(CASES) } } })).toBe(4)
  })

  it('attributes narrative-derived injuries to the narrative rule', () => {
    for (const id of ['impact-taillight', 'impact-nearly-killed']) {
      expect(row(id).after.injury).toBe('SOFT_TISSUE')
      expect(row(id).causes).toContain('injury no longer read from narrative')
    }
    expect(row('impact-nearly-killed').after.expected).toBeLessThan(368000)
  })

  it('attributes a self-reported fracture to the corroboration rule', () => {
    expect(row('impact-self-fracture').after).toMatchObject({ injury: 'BROKEN_BONE', pricedAs: 'SOFT_TISSUE', corroboration: 'none' })
    expect(row('impact-self-fracture').causes).toContain('broken_bone now needs a diagnosis code')
  })

  it('opens a clarification for an injury only the narrative mentions', () => {
    expect(row('impact-narrative-fracture').narrativeMentions).toEqual(['broken_bone (stated)'])
    expect(out.summary.narrativeClarificationsOpened).toBe(1)
  })
})
