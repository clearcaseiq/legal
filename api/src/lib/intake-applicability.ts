/**
 * Server-side twin of the web intake's `applicableIntakeAnswers`.
 *
 * The wizard drops answers to questions it hid, but a direct API request can
 * send anything. Every path that writes intake facts runs them through here, so
 * a hidden or inapplicable answer cannot reach valuation, liability, attorney
 * matching or the demand. Rules mirror the wizard's visibility conditions
 * (app/src/lib/intakeApplicability.ts); change them together.
 *
 * Each rule is keyed on the intake answer that governs it and is skipped when
 * that answer is absent, so mobile and legacy payloads without `intakeData`
 * pass through unchanged, as do post-assessment figures (documented bills,
 * damage-estimate results) that no intake question governs.
 */

type Bag = Record<string, any>

/** Incident type -> stored claim type, as the wizard maps it (intakeQuickHelpers.INJURY_TO_CLAIM). */
export const INJURY_TYPE_TO_CLAIM_TYPE: Record<string, string> = {
  vehicle: 'auto',
  slip_fall: 'slip_and_fall',
  workplace: 'workplace_injury',
  medmal: 'medmal',
  dog_bite: 'dog_bite',
  product: 'product',
  assault: 'intentional_tort',
  toxic: 'toxic_exposure',
  nursing_home_abuse: 'nursing_home_abuse',
  wrongful_death: 'wrongful_death',
  high_severity_surgery: 'high_severity_surgery',
  other: 'other_pi',
}

/** Field ids of each case-type module (app/src/data/caseTypeIntake.ts), keyed by incident type. */
export const CASE_TYPE_MODULE_FIELDS: Record<string, string[]> = {
  toxic: ['respiratory', 'neurological', 'skin', 'gi', 'other_effects', 'substance', 'duration', 'doctor_linked', 'testing_done'],
  medmal: ['harm_types', 'affected_systems', 'what_happened'],
  wrongful_death: ['decedent_name', 'date_of_death', 'relationship', 'cause_of_death', 'treated_before_death', 'dependents'],
  dog_bite: ['bite_location', 'skin_broken', 'puncture_wounds', 'stitches', 'infection', 'nerve_damage', 'scarring', 'plastic_surgery_rec', 'psychological'],
}

/** The wizard's bill-range estimates (MEDICAL_BILL_RANGE_OPTION_DEFS). */
const BILL_RANGE_ESTIMATE: Record<string, number> = {
  under_2500: 2500,
  '2500_10000': 7500,
  '10000_50000': 30000,
  over_50000: 50000,
  not_sure: 0,
}

const REAL_FUTURE_TREATMENT = (value: unknown) => typeof value === 'string' && value !== '' && value !== 'none' && value !== 'not_sure'

/** Mirrors normalizeIncidentType in the injury library, which picks the case-type module. */
function moduleKey(injuryType: string): string {
  const t = injuryType.toLowerCase()
  if (t.includes('vehicle') || t.includes('auto') || t.includes('car')) return 'auto'
  if (t.includes('slip') || t.includes('fall') || t.includes('premises') || t.includes('trip')) return 'slip_fall'
  if (t.includes('assault')) return 'assault'
  if (t.includes('dog') || t.includes('bite')) return 'dog_bite'
  if (t.includes('toxic')) return 'toxic'
  if (t.includes('medmal') || t.includes('malpractice')) return 'medmal'
  if (t.includes('wrongful') || t.includes('death')) return 'wrongful_death'
  return t || 'other'
}

const isObject = (value: unknown): value is Bag => !!value && typeof value === 'object' && !Array.isArray(value)
const partName = (part: unknown) => (isObject(part) ? String(part.part ?? '') : String(part ?? ''))

/** Blanks the answers that were sent, without adding keys a payload never had. */
function clearPresent(target: Bag, keys: string[]) {
  for (const key of keys) if (key in target) target[key] = ''
}

export class IntakeConsistencyError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

/** The wizard's comparative-fault derivation, applied server-side so a request cannot assert its own percentage. */
export function comparativeNegligenceFor(faultBelief: unknown, comparativeFault: unknown): number {
  if (faultBelief === 'mostly_me' || comparativeFault === 'yes') return 0.35
  if (
    faultBelief === 'shared_fault' ||
    faultBelief === 'not_sure' ||
    comparativeFault === 'possibly' ||
    comparativeFault === 'not_sure'
  ) {
    return 0.15
  }
  return 0
}

/**
 * Returns a copy of `facts` with inapplicable answers removed and derived
 * fields recomputed. Idempotent. Throws IntakeConsistencyError when the
 * request contradicts itself in a way that cannot be resolved by dropping an
 * answer (the stored claim type disagreeing with the incident type answered).
 */
export function enforceIntakeApplicability<T extends Bag>(input: T): T {
  const facts: Bag = structuredClone(input)
  const intake: Bag | null = isObject(facts.intakeData) ? facts.intakeData : null

  if (intake && typeof intake.injuryType === 'string' && intake.injuryType && typeof facts.claimType === 'string') {
    const expected = INJURY_TYPE_TO_CLAIM_TYPE[intake.injuryType] ?? 'other_pi'
    if (expected !== facts.claimType) {
      throw new IntakeConsistencyError(
        'inconsistent_incident_type',
        `claimType "${facts.claimType}" does not match the incident type answered ("${intake.injuryType}").`,
      )
    }
  }

  const injury: Bag | null = Array.isArray(facts.injuries) && isObject(facts.injuries[0]) ? facts.injuries[0] : null
  const details: Bag | null = intake && isObject(intake.injuryDetails) ? intake.injuryDetails : null
  const damages: Bag = isObject(facts.damages) ? facts.damages : {}
  const deceased = intake?.injuredParty === 'deceased'

  const regionsAnswered = Array.isArray(injury?.bodyParts) || Array.isArray(details?.bodyParts)
  const bodyParts = new Set<string>([
    ...(Array.isArray(injury?.bodyParts) ? injury!.bodyParts.map(partName) : []),
    ...(Array.isArray(details?.bodyParts) ? details!.bodyParts.map(partName) : []),
  ].filter(Boolean))

  // Region cards: a treatment recorded against a region that is no longer
  // selected, or any region card for a deceased claimant, is not shown. A
  // payload that never answered which regions were hurt keeps its entries.
  if (Array.isArray(facts.treatment) && (regionsAnswered || deceased)) {
    facts.treatment = facts.treatment.filter((entry: unknown) => {
      if (!isObject(entry) || typeof entry.region !== 'string' || !entry.region) return true
      return !deceased && bodyParts.has(entry.region)
    })
  }
  if (details && isObject(details.regionDetail)) {
    details.regionDetail = deceased
      ? {}
      : Object.fromEntries(Object.entries(details.regionDetail).filter(([region]) => bodyParts.has(region)))
  }

  if (regionsAnswered && !bodyParts.has('other')) {
    if (injury && 'otherDescription' in injury) delete injury.otherDescription
    if (details && 'bodyPartsOther' in details) details.bodyPartsOther = ''
  }

  // A deceased claimant is not asked about current symptoms, recovery, life
  // impact, future care or an ambulance.
  if (deceased) {
    if (injury) injury.lifestyleImpact = []
    if (Array.isArray(facts.treatment)) {
      facts.treatment = facts.treatment.filter((entry: unknown) => !(isObject(entry) && entry.type === 'future_treatment'))
    }
    if (details) {
      Object.assign(details, {
        currentSymptoms: [],
        otherSymptomDescription: '',
        recoveryStatus: '',
        treatmentStatus: '',
        lifestyleImpact: [],
        lifestyleOther: '',
        lifeImpactDetail: '',
        futureTreatment: [],
      })
    }
    if (isObject(intake?.initialCare)) intake!.initialCare.emsResponded = null
  }

  // Diagnosis flags follow the intake's coded diagnoses.
  if (intake && injury && Array.isArray(injury.diagnoses)) {
    injury.fracture = injury.diagnoses.includes('fracture')
    injury.tbi = injury.diagnoses.includes('tbi')
  }

  // Case-type module answers belong to the incident type they were asked for.
  if (details && isObject(details.caseTypeDetail) && intake) {
    const allowed = new Set(CASE_TYPE_MODULE_FIELDS[moduleKey(String(intake.injuryType || facts.claimType || ''))] || [])
    details.caseTypeDetail = Object.fromEntries(
      Object.entries(details.caseTypeDetail).filter(([key]) => allowed.has(key.split('__')[0])),
    )
  }

  // Care timing is only asked when care was received.
  if (isObject(intake?.initialCare)) {
    const facility = intake!.initialCare.facility
    if (!facility || facility === 'none') intake!.initialCare.timing = null
  }

  // Future-care cost is only asked once a real future treatment is chosen.
  if (details && Array.isArray(details.futureTreatment)) {
    const futureTreatment: unknown[] = details.futureTreatment
    if (!futureTreatment.some(REAL_FUTURE_TREATMENT)) {
      const range = futureTreatment.includes('none') ? 'none' : ''
      damages.future_medical = 0
      damages.future_medical_range = range
      if (isObject(facts.insurance)) facts.insurance.future_medical_range = range
      if (isObject(intake?.insuranceCoverage)) intake!.insuranceCoverage.futureMedicalRange = range
    }
  }

  // The exact bill amount is only asked in the open-ended "over $50,000" range.
  const billRange = typeof damages.medical_bill_range === 'string' ? damages.medical_bill_range : ''
  if (billRange in BILL_RANGE_ESTIMATE && billRange !== 'over_50000') {
    const estimate = BILL_RANGE_ESTIMATE[billRange]
    damages.intake_med_charges = estimate
    const source = damages.med_charges_source ?? 'self_reported'
    if (source === 'self_reported') damages.med_charges = estimate
    if (isObject(intake?.insuranceCoverage)) clearPresent(intake!.insuranceCoverage, ['medicalBillExact'])
  }

  // Lost income is only asked when the claimant missed work.
  const posture: Bag | null = intake && isObject(intake.casePosture) ? intake.casePosture : null
  if (posture) {
    const missedWork = posture.missedWork
    if (!missedWork || missedWork === 'no' || missedWork === 'retired') {
      damages.wage_loss = 0
      clearPresent(posture, ['lostWagesRange', 'lostWagesEstimate'])
      const wageLoss = facts.caseAcceleration?.wageLoss
      if (isObject(wageLoss)) {
        delete wageLoss.estimatedAmount
        delete wageLoss.estimatedRange
        delete wageLoss.documentedAmount
      }
    }
    if (posture.acceptedSettlement !== 'yes') clearPresent(posture, ['acceptedSettlementAmount'])
  }

  // Repair and rental cost are only asked for a vehicle case with vehicle damage.
  const branch: Bag | null = intake && isObject(intake.branch) ? intake.branch : null
  if (branch) {
    const vehicleDamage = intake!.injuryType === 'vehicle' && !!branch.propertyDamage
    if (!vehicleDamage) {
      damages.estimated_property_damage = 0
      for (const target of [branch, isObject(facts.liability) ? facts.liability : null]) {
        if (target) clearPresent(target, ['propertyDamageCostRange', 'rentalCostRange'])
      }
    }
  }

  // Comparative fault is derived from the fault answer, never asserted.
  if (isObject(facts.liability) && typeof facts.liability.faultBelief === 'string' && facts.liability.faultBelief) {
    facts.liability.comparativeNegligence = comparativeNegligenceFor(
      facts.liability.faultBelief,
      posture?.comparativeFault ?? facts.liability.comparativeFault,
    )
  }

  if (isObject(facts.damages)) facts.damages = damages
  return facts as T
}
