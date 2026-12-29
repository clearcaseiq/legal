/**
 * Deterministic valuation sensitivity benchmark (no AI, no network, no DB).
 *
 * Feeds synthetic intake payloads through the create route's schema and fact
 * enrichment, then the same engines /predict uses: the heuristic model
 * (severity, viability) and the underwriting engine (the stored settlement
 * band), plus tier classification against the seeded tier ranges.
 *
 * Set VALUATION_BENCH_OUT to a file path to write the markdown report.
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

/** Absent on the pre-deduplication baseline, where this column reads "n/a". */
const episodes: Record<string, any> | null = await import('./lib/treatment-episodes').catch(() => null)

const BILL_RANGE: Record<string, number> = { under_2500: 2500, '2500_10000': 7500, '10000_50000': 30000, over_50000: 50000, not_sure: 0 }
const FUTURE_RANGE: Record<string, number> = { none: 0, under_5000: 2500, '5000_25000': 15000, over_25000: 25000, not_sure: 0 }

type Intake = {
  severity: 'minor' | 'moderate' | 'serious' | 'surgery'
  firstCare: string[]
  regions: Record<string, string[]>
  imaging?: string[]
  surgeryStatus?: string
  procedures?: string[]
  futureTreatment?: string[]
  billRange: keyof typeof BILL_RANGE
  futureRange?: keyof typeof FUTURE_RANGE
  diagnoses?: string[]
  /** Simulates the heuristic reading the future-medical figure the intake sends. */
  correctFutureKey?: boolean
  documented?: { medCharges: number; icd: string[]; cpt: string[] }
}

/** Mirrors IntakeWizardQuick.buildAssessmentPayload for the fields valuation reads. */
function payload(i: Intake) {
  const bills = i.documented ? i.documented.medCharges : BILL_RANGE[i.billRange]
  const future = FUTURE_RANGE[i.futureRange ?? 'none']
  return {
    claimType: 'auto',
    caseSubtype: 'rear_end',
    venue: { state: 'CA', county: 'Los Angeles' },
    incident: { date: '2026-09-01', location: 'Los Angeles, CA', narrative: 'I was stopped at a red light and was hit from behind.' },
    injuries: [{
      description: i.severity,
      bodyParts: Object.keys(i.regions).map((part) => ({ part, severity: 'unspecified' })),
      priorInjury: 'none',
      concussionSymptoms: [],
      lifestyleImpact: [],
      diagnoses: i.diagnoses ?? [],
      fracture: false,
      tbi: false,
    }],
    treatment: [
      ...i.firstCare.filter((t) => t !== 'none').map((t) => ({ type: t, notes: '' })),
      ...Object.entries(i.regions).flatMap(([region, codes]) => codes.map((code) => ({ type: code, region, notes: '' }))),
      ...(i.imaging ?? []).map((imaging) => ({ type: 'imaging', imaging })),
      ...(i.surgeryStatus ? [{ type: 'surgery_status', status: i.surgeryStatus }] : []),
      ...(i.procedures ?? []).map((procedure) => ({ type: 'procedure', procedure })),
      ...(i.futureTreatment ?? []).map((recommendation) => ({ type: 'future_treatment', recommendation })),
    ],
    liability: { crashType: 'rear_end', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 },
    damages: {
      med_charges: bills,
      intake_med_charges: i.documented ? 0 : bills,
      med_charges_source: i.documented ? 'documented' : 'self_reported',
      bills_complete: false,
      future_medical: future,
      estimated_out_of_pocket: 0,
      medical_bill_range: i.billRange,
      future_medical_range: i.futureRange ?? 'none',
      wage_loss: 0,
      estimated_property_damage: 0,
      ...(i.correctFutureKey ? { estimated_future_med_charges: future } : {}),
      ...(i.documented ? { extracted_med_charges: i.documented.medCharges } : {}),
    },
    insurance: {},
    consents: { tos: true, privacy: true, ml_use: true },
  }
}

async function run(i: Intake) {
  const parsed = AssessmentWrite.parse(payload(i)) as Record<string, any>
  const facts: Record<string, any> = {
    ...parsed,
    caseTypeValidation: validateCaseTypeFromFacts(parsed.claimType, parsed),
    medicalProfile: buildMedicalProfile(parsed),
  }
  // The validator strips damages keys it does not know; re-apply the ones a
  // simulated correction or document recalculation would write.
  if (i.correctFutureKey) facts.damages.estimated_future_med_charges = FUTURE_RANGE[i.futureRange ?? 'none']
  if (i.documented) {
    facts.damages.extracted_med_charges = i.documented.medCharges
    facts.clinical = { icdCodes: i.documented.icd, cptCodes: i.documented.cpt }
    facts.evidence = ['medical_records', 'medical_bills']
  }
  const evidenceFiles = i.documented
    ? [{ category: 'medical_records', originalName: 'records.pdf' }, { category: 'bills', originalName: 'bills.pdf' }]
    : []

  const features = computeFeatures({ id: 'bench', claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts } as any)
  const heuristic = predictViabilityHeuristic(features, IDENTITY_CALIBRATION)
  const uw = underwriteCase({ claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts, evidenceFiles }, IDENTITY_CALIBRATION)
  const bands = reconcileValueBandsWithUnderwriting(heuristic.value_bands, uw.settlement, uw.liability)
  const viability = reconcileViabilityWithUnderwriting(heuristic.viability, uw)
  const tier = await classifyCase('auto', facts, { bands: { median: bands.median } }, 'CA')
  const s = uw.settlement
  const generalDamages = Math.round(s.uncappedExpected / (s.venueModifier * s.liabilityModifier * s.treatmentModifier) / 1000) * 1000 - s.economicDamages.total

  const monthsUsed = Number(/^(\d+) month treatment profile$/.exec(uw.treatment.positives.find((p) => / month treatment profile$/.test(p)) ?? '')?.[1] ?? 0)

  return {
    regions: Object.keys(i.regions).length,
    entries: facts.treatment.length,
    courses: episodes ? episodes.treatmentCourses(facts).length : 'n/a',
    durationMonths: episodes
      ? (({ months, basis }) => (months === null ? `unknown (${basis})` : `${months} (${basis})`))(episodes.treatmentDuration(facts))
      : `${monthsUsed} (entry count)`,
    heuristicSeverity: `${features.severityScore.label} (${features.severityScore.score.toFixed(2)})`,
    uwSeverity: `${uw.severity.tier} ${uw.severity.score}`,
    valuationInjury: uw.severity.valuationInjury,
    treatmentScore: uw.treatment.score,
    documentationScore: uw.documentation.score,
    medInputs: `${s.economicDamages.medicalBills}${heuristic.value_bands.economics.medicalSpecialsImputed ? ' (heuristic imputed)' : ''}`,
    futureAdj: s.economicDamages.futureMedicalAdjusted,
    heuristicFuture: features.futureMedCharges,
    generalDamages,
    heuristicInjurySupported: heuristic.value_bands.economics.injurySupportedValue,
    liabilityModifier: s.liabilityModifier,
    treatmentModifier: Number(s.treatmentModifier.toFixed(3)),
    settlement: [s.low, s.expected, s.high] as const,
    trial: [bands.trial.p25, bands.trial.p75] as const,
    tier: tier.tierNumber,
    caseStrength: uw.scores.caseStrength,
    heuristicLevel: features.severityScore.level,
    viabilityCausation: Number(viability.causation.toFixed(2)),
    viabilityDamages: Number(viability.damages.toFixed(2)),
    attorneyAcceptance: uw.attorneyAcceptance.probability,
  }
}

const REGIONS = ['neck', 'lower_back', 'shoulder', 'knee', 'upper_back', 'hand_wrist']
const pick = (n: number, codes: string[]) => Object.fromEntries(REGIONS.slice(0, n).map((r) => [r, codes]))
const FOUR = ['neck', 'upper_back', 'lower_back', 'shoulder']
const four = (byRegion: Record<string, string[]>) => Object.fromEntries(FOUR.map((r) => [r, byRegion[r] ?? []]))

const base: Intake = { severity: 'moderate', firstCare: ['urgent_care'], regions: {}, billRange: '2500_10000' }

const CORE: [string, string, Intake][] = [
  ['1', '1 region, PT on it', { ...base, regions: pick(1, ['pt']) }],
  ['2', '2 regions, PT on each', { ...base, regions: pick(2, ['pt']) }],
  ['3', '3 regions, PT on each', { ...base, regions: pick(3, ['pt']) }],
  ['4', '4 regions, PT on each', { ...base, regions: pick(4, ['pt']) }],
  ['5', '5 regions, PT on each', { ...base, regions: pick(5, ['pt']) }],
  ['6', '6 regions, PT on each', { ...base, regions: pick(6, ['pt']) }],
  ['6c', 'Control: 6 regions, no region treatment', { ...base, regions: pick(6, []) }],
  ['7', 'Multiple minor injuries (5 regions, PT + chiro each, minor, <$2.5k, nothing documented)', { ...base, severity: 'minor', billRange: 'under_2500', regions: pick(5, ['pt', 'chiropractic']) }],
  ['8', 'Single document-supported serious injury (lower back, coded herniation + MRI, $30k documented bills)', {
    ...base, severity: 'serious', billRange: '10000_50000', regions: { lower_back: ['pt', 'mri'] }, imaging: ['mri'],
    documented: { medCharges: 30000, icd: ['M51.26'], cpt: ['72148'] },
  }],
  ['9', 'Duplicate entries: one PT course + one MRI entered on 4 regions', { ...base, regions: four({ neck: ['pt', 'mri'], upper_back: ['pt', 'mri'], lower_back: ['pt', 'mri'], shoulder: ['pt', 'mri'] }), imaging: ['mri'] }],
  ['10', 'Unknown treatment (no first-care or treatment answers)', { ...base, firstCare: [], regions: four({}) }],
  ['11', 'Future medical $5k-$25k as sent today', { ...base, regions: pick(2, ['pt']), futureRange: '5000_25000' }],
  ['11c', 'Same, heuristic reading the corrected future-medical key', { ...base, regions: pick(2, ['pt']), futureRange: '5000_25000', correctFutureKey: true }],
  ['12', 'Future medical $5k-$25k with surgery recommended', { ...base, regions: pick(2, ['pt', 'surgery']), surgeryStatus: 'recommended', futureRange: '5000_25000' }],
]

const FOUR_PT_NECK = four({ neck: ['pt'] })
const TREATMENT: [string, string, Intake][] = [
  ['A', 'PT for one region', { ...base, regions: FOUR_PT_NECK }],
  ['B', 'Same PT course entered on 4 regions', { ...base, regions: four({ neck: ['pt'], upper_back: ['pt'], lower_back: ['pt'], shoulder: ['pt'] }) }],
  ['C', 'Genuinely distinct episodes (PT, chiro, specialist, injection)', { ...base, regions: four({ neck: ['pt'], upper_back: ['chiropractic'], lower_back: ['specialist'], shoulder: ['injection'] }) }],
  ['D', 'MRI only, no treatment duration', { ...base, firstCare: [], regions: four({ lower_back: ['mri'] }) }],
  ['E', 'Surgery recommended, not performed', { ...base, regions: four({ lower_back: ['pt', 'surgery'] }), surgeryStatus: 'recommended' }],
  ['E2', 'Surgery tile selected, status question unanswered', { ...base, regions: four({ lower_back: ['pt', 'surgery'] }) }],
  ['F', 'Surgery performed', { ...base, regions: four({ lower_back: ['pt', 'surgery'] }), surgeryStatus: 'completed' }],
  ['G', 'No treatment yet', { ...base, firstCare: ['none'], regions: four({}) }],
  ['H', 'Treatment status unknown', { ...base, firstCare: [], regions: four({}) }],
]

const usd = (n: number) => `$${Math.round(n / 1000)}k`

function table(rows: [string, string, Awaited<ReturnType<typeof run>>][]) {
  const head = '| # | Scenario | Regions | Tx entries | Care courses | Duration used (months) | Heuristic severity | UW severity | Priced as | Tx score | Doc score | Medical $ | Future (UW adj / heuristic) | Injury-supported (UW general dmg / heuristic) | Liability mod | Tx mod | Settlement low / exp / high | Trial | Tier | Case strength | Atty accept % | Lead causation / damages | Severity level returned |'
  const sep = '|' + '---|'.repeat(23)
  const body = rows.map(([id, label, r]) =>
    `| ${id} | ${label} | ${r.regions} | ${r.entries} | ${r.courses} | ${r.durationMonths} | ${r.heuristicSeverity} | ${r.uwSeverity} | ${r.valuationInjury} | ${r.treatmentScore} | ${r.documentationScore} | ${r.medInputs} | ${usd(r.futureAdj)} / ${usd(r.heuristicFuture)} | ${usd(r.generalDamages)} / ${usd(r.heuristicInjurySupported)} | ${r.liabilityModifier} | ${r.treatmentModifier} | ${usd(r.settlement[0])} / ${usd(r.settlement[1])} / ${usd(r.settlement[2])} | ${usd(r.trial[0])}-${usd(r.trial[1])} | ${r.tier} | ${r.caseStrength} | ${r.attorneyAcceptance} | ${r.viabilityCausation} / ${r.viabilityDamages} | ${r.heuristicLevel} |`)
  return [head, sep, ...body].join('\n')
}

describe('valuation sensitivity benchmark', () => {
  it('is deterministic and writes the report on request', async () => {
    const core = await Promise.all(CORE.map(async ([id, label, i]) => [id, label, await run(i)] as [string, string, Awaited<ReturnType<typeof run>>]))
    const treatment = await Promise.all(TREATMENT.map(async ([id, label, i]) => [id, label, await run(i)] as [string, string, Awaited<ReturnType<typeof run>>]))

    const again = await Promise.all(CORE.map(([, , i]) => run(i)))
    expect(again).toEqual(core.map(([, , r]) => r))

    const json = process.env.VALUATION_BENCH_JSON
    if (json) writeFileSync(json, JSON.stringify({ core, treatment }, null, 2))

    const out = process.env.VALUATION_BENCH_OUT
    if (out) {
      writeFileSync(out, [
        '## Core scenarios (auto rear-end, Los Angeles CA, other party at fault, urgent care, $2.5k-$10k bills unless stated)',
        '', table(core), '',
        '## Treatment duplication scenarios (same 4 regions selected in every row; only treatments differ)',
        '', table(treatment), '',
      ].join('\n'))
    }
  })
})
