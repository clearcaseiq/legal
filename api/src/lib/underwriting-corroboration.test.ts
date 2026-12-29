/**
 * A diagnosis the claimant reports is a claim, not a finding. These cover the
 * rule that prices every diagnosis needing support at soft tissue until a
 * diagnosis code backs it, and the narrative rule: prose never classifies.
 */
import { describe, it, expect } from 'vitest'
import { calculateSeverity, underwriteCase, type UnderwritingInput } from './underwriting-engine'

/** A case with real billed treatment, so the multiplier is what moves the number. */
function caseWith(overrides: {
  narrative?: string
  diagnoses?: string[]
  icdCodes?: string[]
  cptCodes?: string[]
  treatment?: unknown[]
  claimType?: string
  evidenceFiles?: UnderwritingInput['evidenceFiles']
}): UnderwritingInput {
  const claimType = overrides.claimType ?? 'auto'
  return {
    id: 'case-1',
    claimType,
    venueState: 'CA',
    venueCounty: 'orange',
    facts: {
      claimType,
      incident: {
        narrative: overrides.narrative ?? 'Rear-ended on the freeway. Neck and back have been sore since.',
        date: '2026-01-15',
        location: 'Orange County, CA',
      },
      injuries: [{ description: 'serious', bodyParts: [], diagnoses: overrides.diagnoses ?? [] }],
      damages: { med_charges: 50000 },
      treatment: overrides.treatment ?? [],
      clinical: {
        icdCodes: overrides.icdCodes ?? [],
        cptCodes: overrides.cptCodes ?? [],
      },
    },
    evidenceFiles: overrides.evidenceFiles ?? [],
  }
}

const HERNIATION = ['herniation']
const FRACTURE = ['fracture']

describe('self-reported diagnoses are kept but valued at soft tissue', () => {
  const cases: Array<[string, string[], string]> = [
    ['fracture', FRACTURE, 'BROKEN_BONE'],
    ['herniation', HERNIATION, 'DISC_HERNIATION'],
    ['radiculopathy', ['radiculopathy'], 'RADICULOPATHY'],
    ['concussion', ['concussion'], 'TBI_MILD'],
    ['brain injury', ['tbi'], 'TBI_MILD'],
  ]
  for (const [name, diagnoses, injury] of cases) {
    it(name, () => {
      const severity = calculateSeverity(caseWith({ diagnoses }))
      expect(severity.primaryInjury).toBe(injury)
      expect(severity.injurySource).toBe('claimant_reported')
      expect(severity.injuryCorroboration).toBe('none')
      expect(severity.valuationInjury).toBe('SOFT_TISSUE')
    })
  }

  it('says why in the factors, so the breakdown explains the number', () => {
    const severity = calculateSeverity(caseWith({ diagnoses: FRACTURE }))
    expect(severity.factors.join(' ')).toContain('broken bone reported but not confirmed by diagnosis codes')
  })

  it('prices a self-reported fracture the same as soft tissue', () => {
    const fracture = underwriteCase(caseWith({ diagnoses: FRACTURE }))
    const soft = underwriteCase(caseWith({}))
    expect(fracture.severity.valuationInjury).toBe(soft.severity.valuationInjury)
    expect(fracture.settlement.expected).toBeLessThan(underwriteCase(caseWith({ diagnoses: FRACTURE, icdCodes: ['S52.501A'] })).settlement.expected)
  })
})

describe('what does not confirm a diagnosis', () => {
  it('a claimant-reported X-ray', () => {
    const severity = calculateSeverity(caseWith({ diagnoses: FRACTURE, treatment: [{ type: 'imaging', imaging: 'xray' }] }))
    expect(severity.valuationInjury).toBe('SOFT_TISSUE')
  })

  it('an uploaded record nobody has read', () => {
    const severity = calculateSeverity(caseWith({
      diagnoses: FRACTURE,
      evidenceFiles: [{ category: 'medical_records', originalName: 'er-visit.pdf' }],
    }))
    expect(severity.valuationInjury).toBe('SOFT_TISSUE')
  })

  it('an imaging charge on the bills, which shows a scan happened, not what it found', () => {
    for (const [diagnoses, cpt] of [[FRACTURE, '73090'], [HERNIATION, '72148']] as const) {
      const severity = calculateSeverity(caseWith({ diagnoses: [...diagnoses], cptCodes: [cpt] }))
      expect(severity.valuationInjury).toBe('SOFT_TISSUE')
    }
    expect(calculateSeverity(caseWith({ diagnoses: HERNIATION, cptCodes: ['72148'] })).injuryCorroboration).toBe('imaging')
  })

  it('a coded diagnosis that ranks below the reported one', () => {
    // S13.4: cervical sprain. The reported fracture survives; its valuation does not.
    const severity = calculateSeverity(caseWith({ diagnoses: FRACTURE, icdCodes: ['S13.4'] }))
    expect(severity.primaryInjury).toBe('BROKEN_BONE')
    expect(severity.injuryCorroboration).toBe('none')
    expect(severity.valuationInjury).toBe('SOFT_TISSUE')
  })
})

describe('what confirms a diagnosis', () => {
  it('a diagnosis code off the records', () => {
    expect(calculateSeverity(caseWith({ diagnoses: FRACTURE, icdCodes: ['S52.501A'] }))).toMatchObject({
      injuryCorroboration: 'coded', valuationInjury: 'BROKEN_BONE',
    })
    expect(calculateSeverity(caseWith({ diagnoses: HERNIATION, icdCodes: ['M51.26'] }))).toMatchObject({
      injuryCorroboration: 'coded', valuationInjury: 'DISC_HERNIATION',
    })
    expect(calculateSeverity(caseWith({ diagnoses: ['concussion'], icdCodes: ['S06.0X0A'] }))).toMatchObject({
      injuryCorroboration: 'coded', valuationInjury: 'TBI_MILD',
    })
  })

  it('records with a code and no claimant answer at all', () => {
    expect(calculateSeverity(caseWith({ icdCodes: ['S82.101A'] }))).toMatchObject({
      primaryInjury: 'BROKEN_BONE', injurySource: 'clinical_codes', valuationInjury: 'BROKEN_BONE',
    })
  })

  it('is worth real money on a case with real bills', () => {
    const corroborated = underwriteCase(caseWith({ diagnoses: HERNIATION, icdCodes: ['M51.26'] }))
    const bare = underwriteCase(caseWith({ diagnoses: HERNIATION }))
    expect(corroborated.settlement.expected).toBeGreaterThan(bare.settlement.expected * 1.25)
  })
})

describe('narrative text never classifies the injury', () => {
  const narrativeOnly = (narrative: string) => calculateSeverity(caseWith({ narrative }))
  const cases: Array<[string, string]> = [
    ['broken taillight', 'Rear-ended at a light. Their car had a broken taillight.'],
    ['broken windshield', 'A rock came through and broke my windshield; glass everywhere.'],
    ['broken vehicle parts', 'The bumper was broken, the mirror broke off and the axle is fractured.'],
    ['negated diagnosis', 'The ER said there was no fracture and no concussion.'],
    ['another person', 'My passenger broke her arm and my son had a concussion.'],
    ['prior injury', 'I broke my wrist years ago and had a herniated disc before the accident.'],
    ['suspected diagnosis', 'I think I might have a fracture in my wrist.'],
    ['stated diagnosis', 'I fractured my wrist and the doctor says I have a concussion.'],
    ['death expression, no fatality', 'I thought I would die. It could have killed me. I was scared to death.'],
    ['paralysis fear', 'For a moment I was afraid I was paralyzed.'],
  ]
  for (const [name, narrative] of cases) {
    it(name, () => {
      const severity = narrativeOnly(narrative)
      expect(severity.primaryInjury).toBe('SOFT_TISSUE')
      expect(severity.valuationInjury).toBe('SOFT_TISSUE')
    })
  }

  it('prices each of those the same as the same crash described without them', () => {
    const opening = 'Rear-ended on the freeway.'
    const plain = underwriteCase(caseWith({ narrative: opening }))
    for (const [, narrative] of cases) {
      const described = underwriteCase(caseWith({ narrative: `${opening} ${narrative}` }))
      expect(described.severity.score).toBe(plain.severity.score)
      expect(described.settlement.expected).toBe(plain.settlement.expected)
    }
  })

  it('reads surgery status from the answer, not from prose', () => {
    const narrated = caseWith({ narrative: 'I had surgery in March.', diagnoses: HERNIATION, icdCodes: ['M51.26'] })
    expect(calculateSeverity(narrated).proceduresPerformed.surgery).toBe(false)
    expect(calculateSeverity(narrated).score).toBe(calculateSeverity(caseWith({ diagnoses: HERNIATION, icdCodes: ['M51.26'] })).score)
  })

  it('leaves wrongful death to the claim type', () => {
    expect(calculateSeverity(caseWith({ claimType: 'wrongful_death' })).primaryInjury).toBe('WRONGFUL_DEATH')
    expect(calculateSeverity(caseWith({ narrative: 'The other driver was killed in the crash.' })).primaryInjury).toBe('SOFT_TISSUE')
  })
})

describe('narrative mentions become a question, not a value', () => {
  const mentions = (narrative: string, diagnoses: string[] = []) =>
    calculateSeverity(caseWith({ narrative, diagnoses })).narrativeMentions.map((m) => `${m.injury}:${m.certainty}`)

  it('raises a stated injury the answers do not include', () => {
    expect(mentions('I fractured my wrist and the doctor says I have a concussion.')).toEqual(['BROKEN_BONE:stated', 'TBI_MILD:stated'])
  })

  it('marks a suspected injury as suspected', () => {
    expect(mentions('I think I might have a fracture in my wrist.')).toEqual(['BROKEN_BONE:suspected'])
  })

  it('ignores vehicles, negations, other people, prior injuries and figures of speech', () => {
    for (const narrative of [
      'Their car had a broken taillight and a broken windshield.',
      'The ER said there was no fracture.',
      'My passenger broke her arm.',
      'I broke my wrist years ago.',
      'I thought I would die. I was scared to death.',
    ]) {
      expect(mentions(narrative)).toEqual([])
    }
  })

  it('still asks when someone died', () => {
    expect(mentions('My husband died at the scene.')).toEqual(['DEATH:stated'])
  })

  it('does not ask about what the answers already say', () => {
    expect(mentions('I fractured my wrist.', FRACTURE)).toEqual([])
  })

  it('ignores the structured answers the intake writes into the narrative', () => {
    expect(mentions('Rear-ended. Diagnoses: Fracture, Concussion. Prior injuries: Broken arm in 2019.')).toEqual([])
  })
})

describe('the procedure premium', () => {
  const surgery = (status: string) => [{ type: 'surgery_status', status }]
  const coded = (extra: Parameters<typeof caseWith>[0] = {}) => caseWith({ diagnoses: HERNIATION, icdCodes: ['M51.26'], ...extra })

  it('pays for a surgery the claimant says they had or has scheduled', () => {
    expect(calculateSeverity(coded({ treatment: surgery('completed') })).proceduresPerformed.surgery).toBe(true)
    expect(calculateSeverity(coded({ treatment: surgery('scheduled') })).proceduresPerformed.surgery).toBe(true)
  })

  it('does not pay for a surgery that was only recommended', () => {
    const recommended = coded({ treatment: surgery('recommended') })
    const completed = coded({ treatment: surgery('completed') })
    expect(calculateSeverity(recommended).proceduresPerformed.surgery).toBe(false)
    expect(calculateSeverity(recommended).score).toBeGreaterThan(calculateSeverity(coded()).score)
    expect(underwriteCase(recommended).settlement.expected).toBeLessThan(underwriteCase(completed).settlement.expected)
  })

  it('pays when the bills carry a surgical procedure code', () => {
    expect(calculateSeverity(coded({ cptCodes: ['22558'] })).proceduresPerformed.surgery).toBe(true)
  })

  it('counts injections from the treatment record, not from prose', () => {
    const scared = coded({ narrative: 'I am scared of getting an injection and my doctor keeps pushing an injection.' })
    const recorded = coded({ treatment: [{ type: 'injection', notes: 'epidural steroid injection' }] })
    expect(calculateSeverity(scared).proceduresPerformed.injections).toBe(0)
    expect(calculateSeverity(scared).factors.join(' ')).not.toContain('injection')
    expect(calculateSeverity(recorded).proceduresPerformed.injections).toBe(1)
    expect(underwriteCase(scared).settlement.expected).toBeLessThan(underwriteCase(recorded).settlement.expected)
  })
})

describe('cases the rule leaves alone', () => {
  it('a soft-tissue case', () => {
    const severity = calculateSeverity(caseWith({ diagnoses: ['whiplash'] }))
    expect(severity.valuationInjury).toBe('SOFT_TISSUE')
    expect(severity.factors.join(' ')).not.toContain('not confirmed')
  })
})
