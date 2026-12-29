import { describe, expect, it } from 'vitest'
import { applicableIntakeAnswers, type IntakeAnswers } from './intakeApplicability'

function answers(overrides: Partial<IntakeAnswers> & Record<string, any> = {}): IntakeAnswers {
  const base: IntakeAnswers = {
    injuryType: 'vehicle',
    injuredParty: 'self',
    medicalTreatment: ['urgent_care'],
    initialCareTiming: 'same_day',
    emsResponded: 'no',
    branch: {},
    injuryDetails: {
      bodyParts: [],
      bodyPartsOther: '',
      regionDetail: {},
      diagnoses: [],
      currentSymptoms: [],
      otherSymptomDescription: '',
      recoveryStatus: '',
      futureTreatment: [],
      lifestyleImpact: [],
      caseTypeDetail: {},
    },
    insuranceCoverage: { medicalBillRange: '2500_10000', medicalBillExact: '', futureMedicalRange: '' },
    casePosture: { missedWork: '', lostWagesRange: '', lostWagesEstimate: '', acceptedSettlement: '', acceptedSettlementAmount: '' },
  }
  return {
    ...base,
    ...overrides,
    branch: { ...base.branch, ...(overrides.branch || {}) },
    injuryDetails: { ...base.injuryDetails, ...(overrides.injuryDetails || {}) },
    insuranceCoverage: { ...base.insuranceCoverage, ...(overrides.insuranceCoverage || {}) },
    casePosture: { ...base.casePosture, ...(overrides.casePosture || {}) },
  }
}

const knee = (findings: string[], treatments: string[] = []) => ({ symptoms: ['swelling'], findings, treatments })

describe('money questions', () => {
  it('drops an exact bill amount once the range is no longer "over $50,000"', () => {
    const out = applicableIntakeAnswers(answers({ insuranceCoverage: { medicalBillRange: 'under_2500', medicalBillExact: '120,000' } }))
    expect(out.insuranceCoverage.medicalBillExact).toBe('')
  })

  it('keeps the exact bill amount while "over $50,000" is selected', () => {
    const out = applicableIntakeAnswers(answers({ insuranceCoverage: { medicalBillRange: 'over_50000', medicalBillExact: '120,000' } }))
    expect(out.insuranceCoverage.medicalBillExact).toBe('120,000')
  })

  it('drops the future-care cost once no future treatment is selected', () => {
    const out = applicableIntakeAnswers(answers({ insuranceCoverage: { futureMedicalRange: '25000_plus' }, injuryDetails: { futureTreatment: [] } }))
    expect(out.insuranceCoverage.futureMedicalRange).toBe('')
  })

  it('keeps the future-care cost with a real future treatment, and "none" with no future treatment', () => {
    expect(applicableIntakeAnswers(answers({ insuranceCoverage: { futureMedicalRange: '5000_15000' }, injuryDetails: { futureTreatment: ['physical_therapy'] } })).insuranceCoverage.futureMedicalRange).toBe('5000_15000')
    expect(applicableIntakeAnswers(answers({ insuranceCoverage: { futureMedicalRange: 'none' }, injuryDetails: { futureTreatment: ['none'] } })).insuranceCoverage.futureMedicalRange).toBe('none')
  })

  it('drops lost wages once missed work is cleared, "no" or "retired"', () => {
    for (const missedWork of ['', 'no', 'retired']) {
      const out = applicableIntakeAnswers(answers({ casePosture: { missedWork, lostWagesRange: 'over_10000', lostWagesEstimate: '15000' } }))
      expect(out.casePosture).toMatchObject({ lostWagesRange: '', lostWagesEstimate: '' })
    }
    const kept = applicableIntakeAnswers(answers({ casePosture: { missedWork: '1_4_weeks', lostWagesRange: '2500_10000', lostWagesEstimate: '6000' } }))
    expect(kept.casePosture).toMatchObject({ lostWagesRange: '2500_10000', lostWagesEstimate: '6000' })
  })

  it('drops a settlement amount unless a settlement was accepted', () => {
    expect(applicableIntakeAnswers(answers({ casePosture: { acceptedSettlement: 'no', acceptedSettlementAmount: '5000' } })).casePosture.acceptedSettlementAmount).toBe('')
    expect(applicableIntakeAnswers(answers({ casePosture: { acceptedSettlement: 'yes', acceptedSettlementAmount: '5000' } })).casePosture.acceptedSettlementAmount).toBe('5000')
  })
})

describe('vehicle questions', () => {
  it('drops repair and rental costs once vehicle damage is cleared', () => {
    const out = applicableIntakeAnswers(answers({ branch: { propertyDamage: '', propertyDamageCostRange: '5000_15000', rentalCostRange: '500_1500' } }))
    expect(out.branch).toMatchObject({ propertyDamageCostRange: '', rentalCostRange: '' })
  })

  it('keeps repair and rental costs while vehicle damage is answered, pedestrian included', () => {
    const out = applicableIntakeAnswers(answers({ incidentSubtype: 'pedestrian_accident', branch: { crashType: 'pedestrian', propertyDamage: 'minor', propertyDamageCostRange: '1000_5000' } } as any))
    expect(out.branch.propertyDamageCostRange).toBe('1000_5000')
  })

  it('never carries repair costs on a non-vehicle case', () => {
    const out = applicableIntakeAnswers(answers({ injuryType: 'dog_bite', branch: { propertyDamage: 'minor', propertyDamageCostRange: '1000_5000' } }))
    expect(out.branch.propertyDamageCostRange).toBe('')
  })
})

describe('care questions', () => {
  it('drops care timing when no care was received', () => {
    expect(applicableIntakeAnswers(answers({ medicalTreatment: ['none'], initialCareTiming: 'same_day' })).initialCareTiming).toBe('')
    expect(applicableIntakeAnswers(answers({ medicalTreatment: ['er'], initialCareTiming: 'same_day' })).initialCareTiming).toBe('same_day')
  })
})

describe('injury questions', () => {
  it('drops a deselected body region and everything its card contributed', () => {
    const out = applicableIntakeAnswers(answers({
      injuryDetails: { bodyParts: ['neck'], regionDetail: { neck: knee([], []), knee: knee(['meniscus_tear'], ['surgery', 'mri']) }, imaging: ['mri'] },
    }))
    expect(Object.keys(out.injuryDetails.regionDetail)).toEqual(['neck'])
    expect(out.injuryDetails.imaging).toEqual([])
  })

  it('uses the region cards, not the hidden generic lists, once body-map regions are chosen', () => {
    const out = applicableIntakeAnswers(answers({
      injuryDetails: { bodyParts: ['lower_back'], regionDetail: {}, diagnoses: ['fracture', 'tbi'], currentSymptoms: ['pain'] },
    }))
    expect(out.injuryDetails.diagnoses).toEqual([])
    expect(out.injuryDetails.currentSymptoms).toEqual([])
  })

  it('keeps generic diagnoses and symptoms when no body-map region is chosen', () => {
    const out = applicableIntakeAnswers(answers({ injuryDetails: { bodyParts: [], diagnoses: ['fracture'], currentSymptoms: ['pain'] } }))
    expect(out.injuryDetails.diagnoses).toEqual(['fracture'])
    expect(out.injuryDetails.currentSymptoms).toEqual(['pain'])
  })

  it('drops living-person answers for a deceased claimant', () => {
    const out = applicableIntakeAnswers(answers({
      injuredParty: 'deceased',
      emsResponded: 'yes',
      insuranceCoverage: { futureMedicalRange: '25000_plus' },
      injuryDetails: { recoveryStatus: 'fully_recovered', futureTreatment: ['surgery'], currentSymptoms: ['pain'], lifestyleImpact: ['sleep'], regionDetail: { knee: knee(['meniscus_tear'], ['surgery']) }, bodyParts: ['knee'] },
    }))
    expect(out.emsResponded).toBe('')
    expect(out.insuranceCoverage.futureMedicalRange).toBe('')
    expect(out.injuryDetails).toMatchObject({ recoveryStatus: '', futureTreatment: [], currentSymptoms: [], lifestyleImpact: [], regionDetail: {} })
  })

  it('drops "other" free text once "other" is deselected', () => {
    const out = applicableIntakeAnswers(answers({ injuryDetails: { bodyParts: [], bodyPartsOther: 'left pinky', currentSymptoms: [], otherSymptomDescription: 'ringing' } }))
    expect(out.injuryDetails).toMatchObject({ bodyPartsOther: '', otherSymptomDescription: '' })
  })
})

describe('case-type module answers', () => {
  const toxicDetail = { substance: 'mold', respiratory: ['cough'], respiratory__other: 'wheezing', doctor_linked: true }
  const dogDetail = { skin_broken: true, stitches: true }

  it("keeps only the current type's module answers", () => {
    expect(applicableIntakeAnswers(answers({ injuryType: 'toxic', injuryDetails: { caseTypeDetail: { ...toxicDetail, ...dogDetail } } })).injuryDetails.caseTypeDetail).toEqual(toxicDetail)
    expect(applicableIntakeAnswers(answers({ injuryType: 'dog_bite', injuryDetails: { caseTypeDetail: { ...toxicDetail, ...dogDetail } } })).injuryDetails.caseTypeDetail).toEqual(dogDetail)
  })

  it('drops module answers for a type that has no module', () => {
    for (const injuryType of ['vehicle', 'slip_fall', 'workplace', 'product', 'assault', 'nursing_home_abuse', 'other']) {
      expect(applicableIntakeAnswers(answers({ injuryType, injuryDetails: { caseTypeDetail: toxicDetail } })).injuryDetails.caseTypeDetail).toEqual({})
    }
  })
})

describe('a fully applicable case is unchanged', () => {
  it('QA case 4 shape passes through intact', () => {
    const input = answers({
      branch: { crashType: 'rear_end', propertyDamage: 'moderate', propertyDamageCostRange: '1000_5000', defendantType: 'private' },
      casePosture: { missedWork: '1_4_weeks', lostWagesRange: '2500_10000', lostWagesEstimate: '6000' },
      injuryDetails: { futureTreatment: ['physical_therapy'], recoveryStatus: 'improving' },
      insuranceCoverage: { futureMedicalRange: '5000_15000' },
    })
    const out = applicableIntakeAnswers(input)
    expect(out.branch).toEqual(input.branch)
    expect(out.casePosture).toEqual(input.casePosture)
    expect(out.insuranceCoverage).toEqual(input.insuranceCoverage)
    expect(out.initialCareTiming).toBe('same_day')
  })
})
