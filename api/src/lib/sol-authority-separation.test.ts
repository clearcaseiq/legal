import { readFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { calculateSOL } from './solRules'

function importsOf(file: string): string[] {
  const source = readFileSync(path.resolve(__dirname, file), 'utf8')
  return [...source.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1])
}

describe('deadline engine and citation engine separation', () => {
  it('the citation engine imports neither the deadline engine nor the database', () => {
    const imports = importsOf('legal-grounding.ts')
    expect(imports.some((i) => /solRules|ca-deadlines|prisma/.test(i))).toBe(false)
  })

  it.each(['solRules.ts', 'ca-deadlines.ts', 'case-opening.ts', 'sol-expiry-sweep.ts'])(
    '%s, which computes or stores deadlines, does not depend on citations',
    (file) => {
      expect(importsOf(file).some((i) => /legal-grounding/.test(i))).toBe(false)
    },
  )

  it('calculates the same deadline whether or not authority is verified for the venue', () => {
    // MO has no curated authority; the engine still returns its deadline.
    const mo = calculateSOL('2025-06-01', { state: 'MO' }, 'auto')
    expect(mo.expiresAt).toBeInstanceOf(Date)
    expect(mo.daysRemaining).toEqual(expect.any(Number))
  })
})
