/**
 * Which intake answers still apply.
 *
 * Screen 2 hides a question when an earlier answer rules it out, but the old
 * answer stays in form state. Everything built from the form (valuation,
 * liability, case taxonomy for matching, the narrative and the demand) reads
 * through `applicableIntakeAnswers`, so a hidden answer never counts. Each rule
 * mirrors a visibility condition in IntakeWizardQuick; change them together.
 */
import { REGION_LIBRARY, deriveLegacyInjuryFields, type RegionDetailMap } from '../data/injuryQuestionLibrary'
import { caseTypeModuleFor } from '../data/caseTypeIntake'

type Bag = Record<string, any>

export type IntakeAnswers = {
  injuryType: string
  injuredParty?: string
  medicalTreatment: string[]
  initialCareTiming?: string
  emsResponded?: string
  branch: Bag
  injuryDetails: Bag
  insuranceCoverage: Bag
  casePosture: Bag
}

const REAL_FUTURE_TREATMENT = (value: string) => value !== 'none' && value !== 'not_sure'

/** The injury fields the per-region cards own, derived from the cards that remain. */
export function regionDerivedFields(map: RegionDetailMap, previous: Bag): Bag {
  const derived = deriveLegacyInjuryFields(map)
  const regionTx = new Set<string>(
    Object.values(map || {}).flatMap((d: any) => (Array.isArray(d?.treatments) ? (d.treatments as string[]) : []))
  )
  const imaging: string[] = []
  if (regionTx.has('mri')) imaging.push('mri')
  if (regionTx.has('ct')) imaging.push('ct_scan')
  if (regionTx.has('xray')) imaging.push('xray')
  const hasRegionDetail = Object.keys(map || {}).length > 0
  return {
    regionDetail: map,
    imaging,
    diagnoses: derived.diagnoses,
    currentSymptoms: derived.currentSymptoms,
    concussionSymptoms: derived.concussionSymptoms,
    shoulderFindings: derived.shoulderFindings,
    backFindings: derived.backFindings,
    otherSymptomDescription: hasRegionDetail ? derived.otherSymptomDescription : previous.otherSymptomDescription,
  }
}

/** Region cards for regions still selected; none for a deceased claimant, whose cards are not shown. */
export function selectedRegionDetail(bodyParts: string[], map: RegionDetailMap | undefined, deceased: boolean): RegionDetailMap {
  if (deceased) return {}
  const selected = new Set(bodyParts)
  return Object.fromEntries(Object.entries(map || {}).filter(([region]) => selected.has(region) && !!REGION_LIBRARY[region]))
}

export function applicableIntakeAnswers<T extends IntakeAnswers>(answers: T): T {
  const deceased = answers.injuredParty === 'deceased'
  const receivedCare = answers.medicalTreatment.some((value) => value !== 'none')

  // Injuries
  let details: Bag = { ...answers.injuryDetails }
  const bodyParts: string[] = Array.isArray(details.bodyParts) ? details.bodyParts : []
  const regionMap = (details.regionDetail || {}) as RegionDetailMap
  const keptRegions = selectedRegionDetail(bodyParts, regionMap, deceased)
  const hasDynamicRegions = bodyParts.some((region) => !!REGION_LIBRARY[region])
  if (Object.keys(keptRegions).length !== Object.keys(regionMap).length || hasDynamicRegions) {
    // With body-map regions chosen, the cards replace the generic diagnosis and symptom lists.
    details = { ...details, ...regionDerivedFields(keptRegions, details) }
  }
  if (!bodyParts.includes('other')) details.bodyPartsOther = ''
  if (!hasDynamicRegions && !(details.currentSymptoms || []).includes('other_symptom')) details.otherSymptomDescription = ''
  if (deceased) {
    details = {
      ...details,
      currentSymptoms: [],
      otherSymptomDescription: '',
      recoveryStatus: '',
      treatmentStatus: '',
      lifestyleImpact: [],
      lifestyleOther: '',
      lifeImpactDetail: '',
      futureTreatment: [],
    }
  }
  const module = caseTypeModuleFor(answers.injuryType)
  const moduleFieldIds = new Set((module?.sections || []).flatMap((section) => section.fields.map((field) => field.id)))
  details.caseTypeDetail = Object.fromEntries(
    Object.entries(details.caseTypeDetail || {}).filter(([key]) => moduleFieldIds.has(key.split('__')[0]))
  )

  // Money
  const insuranceCoverage: Bag = { ...answers.insuranceCoverage }
  if (insuranceCoverage.medicalBillRange !== 'over_50000') insuranceCoverage.medicalBillExact = ''
  const futureTreatment: string[] = Array.isArray(details.futureTreatment) ? details.futureTreatment : []
  const futureCareAsked = futureTreatment.some(REAL_FUTURE_TREATMENT)
  if (!futureCareAsked) insuranceCoverage.futureMedicalRange = futureTreatment.includes('none') ? 'none' : ''

  const casePosture: Bag = { ...answers.casePosture }
  if (!casePosture.missedWork || casePosture.missedWork === 'no' || casePosture.missedWork === 'retired') {
    casePosture.lostWagesRange = ''
    casePosture.lostWagesEstimate = ''
  }
  if (casePosture.acceptedSettlement !== 'yes') casePosture.acceptedSettlementAmount = ''

  // Incident
  const branch: Bag = { ...answers.branch }
  if (answers.injuryType !== 'vehicle' || !branch.propertyDamage) {
    branch.propertyDamageCostRange = ''
    branch.rentalCostRange = ''
  }

  return {
    ...answers,
    initialCareTiming: receivedCare ? answers.initialCareTiming : '',
    emsResponded: deceased ? '' : answers.emsResponded,
    branch,
    injuryDetails: details,
    insuranceCoverage,
    casePosture,
  }
}
