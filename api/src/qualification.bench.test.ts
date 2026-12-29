/**
 * Qualification and self-reported-diagnosis benchmark (analysis only; no AI, network or DB).
 *
 * Runs synthetic intakes through the same engines as the valuation benchmark and
 * reports, per scenario, what production decides today from the stored scores
 * next to what the proposed separated qualification would decide. Nothing here
 * changes a threshold: the proposed rules live only in this file.
 *
 * Set QUALIFICATION_BENCH_OUT to a file path to write the markdown report.
 */
import { writeFileSync } from 'fs'
import { describe, expect, it, vi } from 'vitest'

const SEEDED_TIERS = [
  { id: 'tier-1', tierNumber: 1, name: 'Tier 1', minSettlementRange: 0, maxSettlementRange: 25000, promotionRules: null, isActive: true },
  { id: 'tier-2', tierNumber: 2, name: 'Tier 2', minSettlementRange: 25000, maxSettlementRange: 100000, promotionRules: null, isActive: true },
  { id: 'tier-3', tierNumber: 3, name: 'Tier 3', minSettlementRange: 100000, maxSettlementRange: 500000, promotionRules: null, isActive: true },
  { id: 'tier-4', tierNumber: 4, name: 'Tier 4', minSettlementRange: 500000, maxSettlementRange: null, promotionRules: null, isActive: true },
]

vi.mock('./lib/prisma', () => ({
  prisma: { caseTier: { findMany: vi.fn(async () => SEEDED_TIERS) } },
}))

import { AssessmentWrite } from './lib/validators'
import { validateCaseTypeFromFacts } from './lib/case-type-validation'
import { buildMedicalProfile } from './lib/medical-profile'
import { computeFeatures, predictViabilityHeuristic } from './lib/prediction'
import { underwriteCase, reconcileValueBandsWithUnderwriting, reconcileViabilityWithUnderwriting } from './lib/underwriting-engine'
import { IDENTITY_CALIBRATION } from './lib/valuation-config'
import { classifyCase } from './lib/case-tier-classifier'
import { careReceived } from './lib/treatment-episodes'

const BILLS: Record<string, number> = { none: 0, under_2500: 2500, '2500_10000': 7500, '10000_50000': 30000, over_50000: 50000 }

type Scenario = {
  severity?: 'minor' | 'moderate' | 'serious' | 'surgery'
  firstCare?: string[]
  regions?: Record<string, string[]>
  imaging?: string[]
  surgeryStatus?: string
  billRange?: keyof typeof BILLS
  diagnoses?: string[]
  narrative?: string
  liability?: Record<string, unknown>
  /** Claimant said "yes, I missed work" with no amount: what question-facts-sync stores today. */
  missedWorkPlaceholder?: boolean
  /** Records uploaded but not yet read. */
  recordsUnread?: boolean
  documented?: { medCharges: number; icd: string[]; cpt: string[] }
}

const NARRATIVE = 'I was stopped at a red light and was hit from behind.'
const AT_FAULT = { crashType: 'rear_end', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 }

function payload(s: Scenario) {
  const bills = s.documented ? s.documented.medCharges : BILLS[s.billRange ?? '2500_10000']
  return {
    claimType: 'auto',
    caseSubtype: 'rear_end',
    venue: { state: 'CA', county: 'Los Angeles' },
    incident: { date: '2026-09-01', location: 'Los Angeles, CA', narrative: s.narrative ?? NARRATIVE },
    injuries: [{
      description: s.severity ?? 'moderate',
      bodyParts: Object.keys(s.regions ?? {}).map((part) => ({ part, severity: 'unspecified' })),
      priorInjury: 'none',
      concussionSymptoms: [],
      lifestyleImpact: [],
      diagnoses: s.diagnoses ?? [],
      fracture: false,
      tbi: false,
    }],
    treatment: [
      ...(s.firstCare ?? ['urgent_care']).filter((t) => t !== 'none').map((t) => ({ type: t, notes: '' })),
      ...Object.entries(s.regions ?? {}).flatMap(([region, codes]) => codes.map((code) => ({ type: code, region, notes: '' }))),
      ...(s.imaging ?? []).map((imaging) => ({ type: 'imaging', imaging })),
      ...(s.surgeryStatus ? [{ type: 'surgery_status', status: s.surgeryStatus }] : []),
    ],
    liability: s.liability ?? AT_FAULT,
    damages: {
      med_charges: bills,
      intake_med_charges: s.documented ? 0 : bills,
      med_charges_source: s.documented ? 'documented' : 'self_reported',
      bills_complete: false,
      medical_bill_range: s.billRange ?? '2500_10000',
      wage_loss: 0,
      estimated_out_of_pocket: 0,
      estimated_property_damage: 0,
    },
    insurance: {},
    consents: { tos: true, privacy: true, ml_use: true },
    ...(s.firstCare?.includes('none') ? { intakeData: { initialCare: { facility: 'none' } } } : {}),
  }
}

async function run(s: Scenario) {
  const parsed = AssessmentWrite.parse(payload(s)) as Record<string, any>
  const facts: Record<string, any> = {
    ...parsed,
    caseTypeValidation: validateCaseTypeFromFacts(parsed.claimType, parsed),
    medicalProfile: buildMedicalProfile(parsed),
  }
  if (s.missedWorkPlaceholder) facts.damages.estimated_wage_loss = 5000
  if (s.documented) {
    facts.damages.extracted_med_charges = s.documented.medCharges
    facts.clinical = { icdCodes: s.documented.icd, cptCodes: s.documented.cpt }
    facts.evidence = ['medical_records', 'medical_bills']
  }
  const evidenceFiles = s.documented
    ? [{ category: 'medical_records', originalName: 'records.pdf', aiClassification: 'medical_record' }, { category: 'bills', originalName: 'bills.pdf', aiClassification: 'medical_bill' }]
    : s.recordsUnread
      ? [{ category: 'medical_records', originalName: 'records.pdf' }]
      : []

  const input = { claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts, evidenceFiles }
  const features = computeFeatures({ id: 'bench', ...input } as any)
  const heuristic = predictViabilityHeuristic(features, IDENTITY_CALIBRATION)
  const uw = underwriteCase(input, IDENTITY_CALIBRATION)
  const bands = reconcileValueBandsWithUnderwriting(heuristic.value_bands, uw.settlement, uw.liability)
  const viability = reconcileViabilityWithUnderwriting(heuristic.viability, uw)
  const tier = await classifyCase('auto', facts, { bands: { median: bands.median } }, 'CA')

  // Production today (api/src/lib/pre-routing-gate.ts with matching-rules defaults).
  const caseScore = (viability.liability + viability.damages) / 2
  const d = facts.damages
  const evidenceScore = Math.min(1, 0.25 + 0.15 + Math.min(0.4, evidenceFiles.length * 0.1) + (d.med_charges || d.med_paid || d.wage_loss ? 0.2 : 0))
  const currentPass = caseScore >= 0.25 && evidenceScore >= 0.1
  // routing.ts reads facts.severity || injuries[0].severity for attorney minimum-severity filters.
  const matcherSeverity = Number(facts.severity || facts.injuries?.[0]?.severity || 0) || 0

  const proposed = qualify({ facts, uw, care: careReceived(facts) })
  return {
    injury: uw.severity.primaryInjury,
    pricedAs: uw.severity.valuationInjury,
    corroboration: uw.severity.injuryCorroboration,
    diagnosisSource: uw.documentation.provenance.diagnoses,
    uwSeverity: `${uw.severity.tier} ${uw.severity.score}`,
    heuristicLevel: features.severityScore.level,
    settlement: uw.settlement.expected,
    tier: tier.tierNumber,
    liabilityGrade: uw.liability.grade,
    viability: [viability.overall, viability.liability, viability.causation, viability.damages].map((n) => Number(n.toFixed(2))),
    caseScore: Number(caseScore.toFixed(2)),
    currentPass,
    hot: viability.overall >= 0.75,
    matcherSeverity,
    wageProofForRouting: Boolean(d.wage_loss || facts.caseAcceleration?.wageLoss),
    care: careReceived(facts),
    proposed,
  }
}

type Outcome = 'route' | 'route_flagged' | 'needs_info' | 'hold'

/**
 * Proposed separated qualification. Each dimension is stated on its own and only
 * legal eligibility can stop a case outright; the rest route, flag or ask.
 */
function qualify({ facts, uw, care }: { facts: Record<string, any>; uw: any; care: string }) {
  const p = uw.documentation.provenance
  const documentedBills = Number(facts.damages?.extracted_med_charges) || 0
  const reportedBills = Number(facts.damages?.intake_med_charges) || 0
  const dims = {
    legal: 'eligible',
    liability: uw.liability.grade as string,
    causation: care === 'treated' ? 'care received' : care === 'not_treated' ? 'no care' : 'care unknown',
    injury: uw.severity.injuryCorroboration === 'none' ? `${uw.severity.primaryInjury} (self-reported)` : `${uw.severity.primaryInjury} (corroborated)`,
    damages: documentedBills > 0 ? 'documented' : reportedBills > 0 ? 'reported only' : 'none',
    evidence: p.medicalRecords,
  }
  const flags: string[] = []
  if (dims.liability === 'Weak') flags.push('liability weak')
  if (uw.severity.injuryCorroboration === 'none' && uw.severity.primaryInjury !== 'SOFT_TISSUE') flags.push('serious injury uncorroborated')
  if (dims.damages === 'reported only') flags.push('bills not documented')

  let outcome: Outcome
  if (dims.legal !== 'eligible') outcome = 'hold'
  else if (care === 'unknown') outcome = 'needs_info'
  else if (care === 'not_treated' && dims.damages === 'none') outcome = 'needs_info'
  else outcome = flags.length > 0 ? 'route_flagged' : 'route'
  return { outcome, flags, dims }
}

const REGIONS = ['neck', 'lower_back', 'shoulder', 'knee', 'upper_back']
const pick = (n: number, codes: string[]) => Object.fromEntries(REGIONS.slice(0, n).map((r) => [r, codes]))

const QUALIFICATION: [string, string, Scenario][] = [
  ['Q1', 'Rear-end, PT on 1 region, $2.5k-$10k reported', { regions: pick(1, ['pt']) }],
  ['Q2', 'Same, PT on 5 regions', { regions: pick(5, ['pt']) }],
  ['Q3', 'Minor, under $2.5k, nothing documented', { severity: 'minor', billRange: 'under_2500', regions: pick(1, ['pt']) }],
  ['Q4', 'Coded herniation + MRI, $30k documented', { severity: 'serious', regions: { lower_back: ['pt', 'mri'] }, imaging: ['mri'], documented: { medCharges: 30000, icd: ['M51.26'], cpt: ['72148'] } }],
  ['Q5', 'No treatment, no bills', { firstCare: ['none'], billRange: 'none' }],
  ['Q6', 'Treatment status unknown', { firstCare: [], billRange: 'none' }],
  ['Q7', 'Claimant believes they were at fault', { regions: pick(1, ['pt']), liability: { crashType: 'rear_end', faultBelief: 'self', comparativeFault: 'yes', comparativeNegligence: 80 } }],
  ['Q8', 'Fault unsure, 50% comparative', { regions: pick(1, ['pt']), liability: { crashType: 'other', faultBelief: 'unsure', comparativeFault: 'yes', comparativeNegligence: 50 } }],
  ['Q9', 'Missed work, no amount (placeholder $5k)', { regions: pick(1, ['pt']), missedWorkPlaceholder: true }],
  ['Q10', 'Surgery recommended, over $50k reported', { severity: 'surgery', billRange: 'over_50000', regions: { lower_back: ['pt', 'surgery'] }, surgeryStatus: 'recommended' }],
]

const DIAGNOSES: [string, string, Scenario][] = [
  ['F0', 'Fracture: symptoms only (serious, no diagnosis named)', { severity: 'serious', regions: { hand_wrist: ['urgent_care'] } }],
  ['F1', 'Fracture: claimant names "fracture"', { severity: 'serious', diagnoses: ['fracture'] }],
  ['F2', 'Fracture: named + X-ray reported', { severity: 'serious', diagnoses: ['fracture'], imaging: ['xray'] }],
  ['F3', 'Fracture: named + records uploaded, not read', { severity: 'serious', diagnoses: ['fracture'], recordsUnread: true }],
  ['F4', 'Fracture: coded in records (S52.501A, X-ray 73090), $12k documented', { severity: 'serious', diagnoses: ['fracture'], documented: { medCharges: 12000, icd: ['S52.501A'], cpt: ['73090'] } }],
  ['H1', 'Herniation: claimant names it', { severity: 'serious', diagnoses: ['herniated disc'] }],
  ['H2', 'Herniation: named + MRI reported', { severity: 'serious', diagnoses: ['herniated disc'], imaging: ['mri'] }],
  ['H3', 'Herniation: coded (M51.26, MRI 72148), $30k documented', { severity: 'serious', diagnoses: ['herniated disc'], documented: { medCharges: 30000, icd: ['M51.26'], cpt: ['72148'] } }],
  ['T1', 'Concussion: claimant names it', { severity: 'serious', diagnoses: ['concussion'] }],
  ['T2', 'Concussion: coded (S06.0X0A), $8k documented', { severity: 'serious', diagnoses: ['concussion'], documented: { medCharges: 8000, icd: ['S06.0X0A'], cpt: [] } }],
  ['N1', 'Soft tissue, narrative mentions a "broken taillight"', { regions: pick(1, ['pt']), narrative: 'I was stopped at a light and was rear-ended. Their car had a broken taillight.' }],
  ['N2', 'Soft tissue, narrative says "I thought I would die"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended on the freeway and thought I would die.' }],
  ['F5', 'Fracture: named + X-ray charge on documented bills, no diagnosis code', { severity: 'serious', diagnoses: ['fracture'], documented: { medCharges: 7500, icd: [], cpt: ['73090'] } }],
  ['H4', 'Herniation: named + MRI charge on documented bills, no diagnosis code', { severity: 'serious', diagnoses: ['herniated disc'], documented: { medCharges: 7500, icd: [], cpt: ['72148'] } }],
  ['R1', 'Radiculopathy: claimant names it', { severity: 'serious', diagnoses: ['radiculopathy'] }],
  ['R2', 'Radiculopathy: coded (M54.16), $15k documented', { severity: 'serious', diagnoses: ['radiculopathy'], documented: { medCharges: 15000, icd: ['M54.16'], cpt: [] } }],
  ['N3', 'Narrative: "broke my windshield"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended and a rock broke my windshield.' }],
  ['N4', 'Narrative: "no fracture" (negated)', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. The ER said there was no fracture.' }],
  ['N5', 'Narrative: passenger broke her arm', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. My passenger broke her arm.' }],
  ['N6', 'Narrative: prior fracture years ago', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. I broke my wrist years ago.' }],
  ['N7', 'Narrative: suspected fracture', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. I think I might have a fracture in my wrist.' }],
  ['N8', 'Narrative only: "I fractured my wrist", not in answers', { regions: pick(1, ['pt']), narrative: 'I was rear-ended and fractured my wrist.' }],
  ['N9', 'Narrative: "it nearly killed me"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended on the freeway. It nearly killed me, it was a fatal-looking crash.' }],
]

type Row = [string, string, Awaited<ReturnType<typeof run>>]
const k = (n: number) => `$${Math.round(n / 1000)}k`

function qualificationTable(rows: Row[]) {
  const head = '| # | Scenario | Liability grade | Care | Injury (source) | Stored overall / liab / caus / dmg | Gate case score | Passes gate today | Hot case | Proposed outcome | Proposed flags | Changes? |'
  const body = rows.map(([id, label, r]) => {
    const today = r.currentPass ? 'route' : 'hold'
    const changes = today === 'route' && r.proposed.outcome === 'route' ? '' : today === 'hold' && r.proposed.outcome === 'hold' ? '' : `**${today} → ${r.proposed.outcome}**`
    return `| ${id} | ${label} | ${r.liabilityGrade} | ${r.care} | ${r.proposed.dims.injury} | ${r.viability.join(' / ')} | ${r.caseScore} | ${r.currentPass ? 'yes' : 'no'} | ${r.hot ? 'yes' : 'no'} | ${r.proposed.outcome} | ${r.proposed.flags.join('; ') || '–'} | ${changes} |`
  })
  return [head, '|' + '---|'.repeat(12), ...body].join('\n')
}

function diagnosisTable(rows: Row[]) {
  const head = '| # | Evidence level | Classified as | Priced as | Corroboration | Diagnosis source | UW severity | Heuristic level | Settlement exp. | Tier | Stored dmg | Hot case | Matcher severity |'
  const body = rows.map(([id, label, r]) =>
    `| ${id} | ${label} | ${r.injury} | ${r.pricedAs} | ${r.corroboration} | ${r.diagnosisSource} | ${r.uwSeverity} | ${r.heuristicLevel} | ${k(r.settlement)} | ${r.tier} | ${r.viability[3]} | ${r.hot ? 'yes' : 'no'} | ${r.matcherSeverity} |`)
  return [head, '|' + '---|'.repeat(13), ...body].join('\n')
}

describe('qualification and diagnosis benchmark', () => {
  it('is deterministic and writes the report on request', async () => {
    const runAll = (list: [string, string, Scenario][]) => Promise.all(list.map(async ([id, label, s]) => [id, label, await run(s)] as Row))
    const qualification = await runAll(QUALIFICATION)
    const diagnoses = await runAll(DIAGNOSES)
    expect(await runAll(QUALIFICATION)).toEqual(qualification)

    const out = process.env.QUALIFICATION_BENCH_OUT
    if (out) {
      writeFileSync(out, [
        '## Qualification: production gate today vs proposed separated qualification',
        '', qualificationTable(qualification), '',
        '## Self-reported diagnoses across evidence levels',
        '', diagnosisTable(diagnoses), '',
        `Wage proof counted for routing (\`wage_loss_present\`) in Q9: ${qualification.find(([id]) => id === 'Q9')![2].wageProofForRouting}`,
        '',
      ].join('\n'))
    }
    if (process.env.QUALIFICATION_BENCH_JSON) writeFileSync(process.env.QUALIFICATION_BENCH_JSON, JSON.stringify({ qualification, diagnoses }, null, 2))
  })
})
