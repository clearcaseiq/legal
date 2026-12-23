import { describe, expect, it } from 'vitest'
import {
  CASE_TYPE_MODULE_FIELDS,
  enforceIntakeApplicability,
  INJURY_TYPE_TO_CLAIM_TYPE,
  IntakeConsistencyError,
} from './intake-applicability'
import { CASE_TYPE_MODULES } from '../../../app/src/data/caseTypeIntake'
import { INJURY_TO_CLAIM } from '../../../app/src/lib/intakeQuickHelpers'
import { computeFeatures } from './prediction'
import { underwriteCase } from './underwriting-engine'

/** A web-intake payload shaped like buildAssessmentPayload's output, with every rule's governing answer visible. */
function webPayload(): Record<string, any> {
  return {
    claimType: 'auto',
    venue: { state: 'CA', county: 'Los Angeles' },
    incident: { date: '2026-06-01', narrative: 'Rear-ended at a light on the freeway off-ramp.' },
    injuries: [
      {
        description: 'moderate',
        bodyParts: [{ part: 'neck', severity: 'moderate' }, { part: 'lower_back', severity: 'moderate' }],
        diagnoses: ['sprain_strain'],
        lifestyleImpact: ['sleep'],
        fracture: false,
        tbi: false,
      },
    ],
    treatment: [
      { type: 'er', notes: '' },
      { type: 'pt', region: 'neck', notes: '' },
      { type: 'pt', region: 'lower_back', notes: '' },
      { type: 'future_treatment', recommendation: 'injections' },
    ],
    liability: { defendantType: 'driver', propertyDamage: true, propertyDamageCostRange: '2500_10000', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 },
    damages: {
      med_charges: 7500,
      intake_med_charges: 7500,
      med_charges_source: 'self_reported',
      medical_bill_range: '2500_10000',
      future_medical: 15000,
      future_medical_range: '10000_25000',
      wage_loss: 4000,
      estimated_property_damage: 6000,
    },
    insurance: { future_medical_range: '10000_25000' },
    caseAcceleration: { wageLoss: { missedWork: '1_2_weeks', estimatedAmount: '4000' } },
    intakeData: {
      injuredParty: 'self',
      injuryType: 'vehicle',
      initialCare: { facility: 'er', emsResponded: 'yes', timing: 'same_day' },
      branch: { defendantType: 'driver', propertyDamage: true, propertyDamageCostRange: '2500_10000' },
      injuryDetails: {
        bodyParts: ['neck', 'lower_back'],
        regionDetail: { neck: { treatments: ['pt'] }, lower_back: { treatments: ['pt'] } },
        futureTreatment: ['injections'],
        currentSymptoms: ['pain'],
        caseTypeDetail: {},
      },
      insuranceCoverage: { medicalBillRange: '2500_10000', futureMedicalRange: '10000_25000' },
      casePosture: { missedWork: '1_2_weeks', lostWagesRange: '2500_5000', lostWagesEstimate: '4000', faultBelief: 'other_party', acceptedSettlement: 'no' },
    },
  }
}

/** Applies `edit` to a fresh payload. */
function edited(edit: (p: Record<string, any>) => void) {
  const payload = webPayload()
  edit(payload)
  return payload
}

/**
 * The guarantee: a payload carrying a stale hidden answer comes out identical
 * to the same payload without it, so nothing downstream can tell them apart.
 */
function expectIndistinguishable(withHidden: Record<string, any>, withoutHidden: Record<string, any>) {
  const a = enforceIntakeApplicability(withHidden)
  const b = enforceIntakeApplicability(withoutHidden)
  expect(a).toEqual(b)
  expect(underwriteCase(a as any)).toEqual(underwriteCase(b as any))
  expect(computeFeatures(a as any)).toEqual(computeFeatures(b as any))
}

describe('enforceIntakeApplicability', () => {
  it('leaves a fully visible web payload unchanged', () => {
    const payload = webPayload()
    expect(enforceIntakeApplicability(payload)).toEqual(payload)
  })

  it('is idempotent', () => {
    const once = enforceIntakeApplicability(edited((p) => (p.intakeData.injuredParty = 'deceased')))
    expect(enforceIntakeApplicability(once)).toEqual(once)
  })

  it('does not mutate its input', () => {
    const payload = edited((p) => (p.intakeData.casePosture.missedWork = 'no'))
    const before = structuredClone(payload)
    enforceIntakeApplicability(payload)
    expect(payload).toEqual(before)
  })

  it('passes mobile and legacy payloads without intakeData through unchanged', () => {
    const legacy = {
      claimType: 'auto',
      injuries: [{ description: 'neck pain', otherDescription: 'jaw', diagnoses: ['Fractured left wrist'], fracture: true }],
      treatment: [{ type: 'pt' }, { type: 'mri', region: 'neck' }],
      liability: { comparativeNegligence: 0.2 },
      damages: { med_charges: 12000, future_medical: 8000, wage_loss: 3000, estimated_property_damage: 4000 },
    }
    expect(enforceIntakeApplicability(legacy)).toEqual(legacy)
  })

  describe('a hidden answer cannot change valuation', () => {
    it('drops treatment from a body region that was un-selected', () => {
      const hidden = edited((p) => {
        p.injuries[0].bodyParts = [{ part: 'neck', severity: 'moderate' }]
        p.intakeData.injuryDetails.bodyParts = ['neck']
        p.treatment.push({ type: 'surgery', region: 'lower_back', notes: '' })
      })
      const clean = edited((p) => {
        p.injuries[0].bodyParts = [{ part: 'neck', severity: 'moderate' }]
        p.intakeData.injuryDetails.bodyParts = ['neck']
        p.treatment = p.treatment.filter((t: any) => t.region !== 'lower_back')
        p.intakeData.injuryDetails.regionDetail = { neck: { treatments: ['pt'] } }
      })
      expectIndistinguishable(hidden, clean)
      expect(enforceIntakeApplicability(hidden).treatment.some((t: any) => t.type === 'surgery')).toBe(false)
    })

    it('drops a future-care cost once no real future treatment is chosen', () => {
      const hidden = edited((p) => {
        p.intakeData.injuryDetails.futureTreatment = ['not_sure']
        p.treatment = p.treatment.filter((t: any) => t.type !== 'future_treatment')
      })
      const clean = edited((p) => {
        p.intakeData.injuryDetails.futureTreatment = ['not_sure']
        p.treatment = p.treatment.filter((t: any) => t.type !== 'future_treatment')
        p.damages.future_medical = 0
        p.damages.future_medical_range = ''
        p.insurance.future_medical_range = ''
        p.intakeData.insuranceCoverage.futureMedicalRange = ''
      })
      expectIndistinguishable(hidden, clean)
      expect(enforceIntakeApplicability(hidden).damages.future_medical).toBe(0)
    })

    it('records "none" as the future-care range when the claimant said no future care', () => {
      const out = enforceIntakeApplicability(edited((p) => (p.intakeData.injuryDetails.futureTreatment = ['none'])))
      expect(out.damages.future_medical_range).toBe('none')
      expect(out.damages.future_medical).toBe(0)
    })

    it('ignores an exact bill amount outside the "over $50,000" range', () => {
      const hidden = edited((p) => {
        p.damages.med_charges = 180000
        p.damages.intake_med_charges = 180000
        p.intakeData.insuranceCoverage.medicalBillExact = '180000'
      })
      expectIndistinguishable(hidden, edited((p) => (p.intakeData.insuranceCoverage.medicalBillExact = '')))
      expect(enforceIntakeApplicability(hidden).damages.med_charges).toBe(7500)
    })

    it('keeps an exact bill amount in the "over $50,000" range', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.damages.medical_bill_range = 'over_50000'
        p.damages.med_charges = 180000
        p.damages.intake_med_charges = 180000
      }))
      expect(out.damages.med_charges).toBe(180000)
    })

    it('keeps an OCR-documented bill total above the range', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.damages.med_charges = 22000
        p.damages.med_charges_source = 'partially_documented'
      }))
      expect(out.damages.med_charges).toBe(22000)
      expect(out.damages.intake_med_charges).toBe(7500)
    })

    it('drops lost income when the claimant did not miss work', () => {
      for (const missedWork of ['no', 'retired', '']) {
        const hidden = edited((p) => (p.intakeData.casePosture.missedWork = missedWork))
        const out = enforceIntakeApplicability(hidden)
        expect(out.damages.wage_loss).toBe(0)
        expect(out.intakeData.casePosture.lostWagesEstimate).toBe('')
        expect(out.caseAcceleration.wageLoss.estimatedAmount).toBeUndefined()
      }
    })

    it('drops repair and rental cost when vehicle damage is un-selected', () => {
      const hidden = edited((p) => {
        p.intakeData.branch.propertyDamage = false
        p.liability.propertyDamage = false
      })
      const out = enforceIntakeApplicability(hidden)
      expect(out.damages.estimated_property_damage).toBe(0)
      expect(out.liability.propertyDamageCostRange).toBe('')
      expect(out.intakeData.branch.propertyDamageCostRange).toBe('')
    })

    it('drops symptoms, life impact, future care and region cards for a deceased claimant', () => {
      const out = enforceIntakeApplicability(edited((p) => (p.intakeData.injuredParty = 'deceased')))
      expect(out.treatment.map((t: any) => t.type)).toEqual(['er'])
      expect(out.injuries[0].lifestyleImpact).toEqual([])
      expect(out.intakeData.injuryDetails.currentSymptoms).toEqual([])
      expect(out.intakeData.injuryDetails.regionDetail).toEqual({})
      expect(out.intakeData.initialCare.emsResponded).toBeNull()
      expect(out.damages.future_medical).toBe(0)
    })
  })

  describe('a hidden answer cannot change matching or the demand', () => {
    it('drops case-type module answers from a different incident type', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.intakeData.injuryDetails.caseTypeDetail = { substance: 'asbestos', bite_location: 'arm' }
      }))
      expect(out.intakeData.injuryDetails.caseTypeDetail).toEqual({})
    })

    it('keeps module answers for the current incident type, including indexed keys', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.claimType = 'dog_bite'
        p.intakeData.injuryType = 'dog_bite'
        p.intakeData.injuryDetails.caseTypeDetail = { bite_location: 'arm', stitches__0: 'yes', substance: 'asbestos' }
      }))
      expect(out.intakeData.injuryDetails.caseTypeDetail).toEqual({ bite_location: 'arm', stitches__0: 'yes' })
    })

    it('clears "other" body-part text and care timing when they no longer apply', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.injuries[0].otherDescription = 'left ear'
        p.intakeData.injuryDetails.bodyPartsOther = 'left ear'
        p.intakeData.initialCare.facility = 'none'
      }))
      expect(out.injuries[0].otherDescription).toBeUndefined()
      expect(out.intakeData.injuryDetails.bodyPartsOther).toBe('')
      expect(out.intakeData.initialCare.timing).toBeNull()
    })

    it('clears an accepted-settlement amount unless a settlement was accepted', () => {
      const out = enforceIntakeApplicability(edited((p) => (p.intakeData.casePosture.acceptedSettlementAmount = '25000')))
      expect(out.intakeData.casePosture.acceptedSettlementAmount).toBe('')
    })
  })

  describe('consistency', () => {
    it('derives comparative negligence from the fault answer instead of trusting the request', () => {
      const out = enforceIntakeApplicability(edited((p) => {
        p.liability.faultBelief = 'mostly_me'
        p.intakeData.casePosture.faultBelief = 'mostly_me'
        p.liability.comparativeNegligence = 0
      }))
      expect(out.liability.comparativeNegligence).toBe(0.35)
    })

    it('derives fracture and TBI flags from the diagnoses', () => {
      const out = enforceIntakeApplicability(edited((p) => (p.injuries[0].fracture = true)))
      expect(out.injuries[0].fracture).toBe(false)
    })

    it('rejects a claim type that contradicts the incident type answered', () => {
      expect(() => enforceIntakeApplicability(edited((p) => (p.claimType = 'medmal')))).toThrow(IntakeConsistencyError)
    })
  })

  describe('stays in step with the web intake', () => {
    it('maps incident types to claim types as the wizard does', () => {
      expect(INJURY_TYPE_TO_CLAIM_TYPE).toEqual(INJURY_TO_CLAIM)
    })

    it('knows every case-type module field the wizard asks', () => {
      const wizardFields = Object.fromEntries(
        Object.entries(CASE_TYPE_MODULES).map(([type, module]) => [
          type,
          module.sections.flatMap((section) => section.fields.map((field) => field.id)).sort(),
        ]),
      )
      const serverFields = Object.fromEntries(
        Object.entries(CASE_TYPE_MODULE_FIELDS).map(([type, ids]) => [type, [...ids].sort()]),
      )
      expect(serverFields).toEqual(wizardFields)
    })
  })
})
