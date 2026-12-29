/**
 * Injury severity on the attorney preference scale (0-4), from structured
 * answers and record codes only. Narrative text, bill amounts, body-region
 * counts and model scores are deliberately not inputs.
 *
 *   0 none          (no intake answer means "no injury", so this is never assigned)
 *   1 mild          minor injuries, sprains and strains
 *   2 moderate      significant injury with ongoing care, disc bulge
 *   3 severe        fracture, herniation, radiculopathy, tear, concussion or
 *                   brain injury, surgery scheduled or performed
 *   4 catastrophic  moderate or severe brain injury, spinal cord, death
 *
 * Record codes, when they identify an injury, take precedence over what the
 * claimant reported. With neither, the level is unknown (null), never 0.
 */
import { analyzeClinicalCodes } from './clinical-codes'
import type { InjuryType } from './underwriting-engine'

export type SeverityLevelSource = 'documented' | 'self_reported' | 'unknown'

export interface CaseSeverityLevel {
  level: 0 | 1 | 2 | 3 | 4 | null
  source: SeverityLevelSource
  basis: string[]
}

const ANSWER_LEVEL: Record<string, 1 | 2 | 3> = { minor: 1, moderate: 2, serious: 3, surgery: 3 }

const DIAGNOSIS_LEVEL: Record<string, 1 | 3> = {
  muscle_strain: 1,
  whiplash: 1,
  herniation: 3,
  radiculopathy: 3,
  tear: 3,
  fracture: 3,
  concussion: 3,
  tbi: 3,
}

const FINDING_LEVEL: Record<string, 3> = { herniation: 3, radiculopathy: 3, tear_diagnosed: 3 }

const INJURY_TYPE_LEVEL: Record<InjuryType, 1 | 2 | 3 | 4> = {
  SOFT_TISSUE: 1,
  DISC_BULGE: 2,
  DISC_HERNIATION: 3,
  RADICULOPATHY: 3,
  BROKEN_BONE: 3,
  TBI_MILD: 3,
  TBI_MODERATE: 4,
  TBI_SEVERE: 4,
  SPINAL_CORD: 4,
  WRONGFUL_DEATH: 4,
}

type Level = 0 | 1 | 2 | 3 | 4

function highest(found: Array<[Level, string]>): CaseSeverityLevel | null {
  if (found.length === 0) return null
  const level = Math.max(...found.map(([l]) => l)) as Level
  return { level, source: 'self_reported', basis: found.filter(([l]) => l === level).map(([, why]) => why) }
}

export function caseSeverityLevel(facts: Record<string, any> | null | undefined): CaseSeverityLevel {
  const f = facts || {}
  const codes = analyzeClinicalCodes(f.clinical?.icdCodes, f.clinical?.cptCodes)
  if (codes.primaryInjuryType || codes.hasSurgery) {
    const fromType: Level = codes.primaryInjuryType ? INJURY_TYPE_LEVEL[codes.primaryInjuryType] : 0
    const level = Math.max(fromType, codes.hasSurgery ? 3 : 0) as Level
    const basis = [
      ...(codes.primaryInjuryType ? [`record code: ${codes.primaryInjuryType}`] : []),
      ...(codes.hasSurgery ? ['record code: surgery'] : []),
    ]
    return { level, source: 'documented', basis }
  }

  if (f.claimType === 'wrongful_death') return { level: 4, source: 'self_reported', basis: ['claim type: wrongful death'] }

  const injuries: any[] = Array.isArray(f.injuries) ? f.injuries : []
  const treatment: any[] = Array.isArray(f.treatment) ? f.treatment : []
  const found: Array<[Level, string]> = []
  for (const injury of injuries) {
    const answer = ANSWER_LEVEL[String(injury?.description || '')]
    if (answer) found.push([answer, `severity answer: ${injury.description}`])
    for (const d of Array.isArray(injury?.diagnoses) ? injury.diagnoses : []) {
      if (DIAGNOSIS_LEVEL[d]) found.push([DIAGNOSIS_LEVEL[d], `reported diagnosis: ${d}`])
    }
    for (const finding of [...(injury?.backFindings || []), ...(injury?.shoulderFindings || [])]) {
      if (FINDING_LEVEL[finding]) found.push([FINDING_LEVEL[finding], `reported finding: ${finding}`])
    }
  }
  for (const entry of treatment) {
    if (entry?.type === 'surgery_status' && (entry.status === 'completed' || entry.status === 'scheduled')) {
      found.push([3, `surgery ${entry.status}`])
    }
  }
  return highest(found) ?? { level: null, source: 'unknown', basis: [] }
}

/**
 * The attorney minimum is met when the known level reaches it. An unknown level
 * neither meets nor fails it: the case stays eligible and is marked for review.
 */
export function meetsMinimumSeverity(
  severity: CaseSeverityLevel,
  minimum: number | null | undefined,
): { eligible: boolean; reason?: string; unknown: boolean } {
  if (minimum === null || minimum === undefined || minimum <= 0) return { eligible: true, unknown: severity.level === null }
  if (severity.level === null) return { eligible: true, unknown: true, reason: `Injury severity unknown; attorney minimum ${minimum} not evaluated` }
  if (severity.level < minimum) {
    return { eligible: false, unknown: false, reason: `Case severity ${severity.level} (${severity.source.replace('_', ' ')}) below minimum ${minimum}` }
  }
  return { eligible: true, unknown: false }
}
