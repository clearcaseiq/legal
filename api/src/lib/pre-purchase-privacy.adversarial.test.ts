import { describe, expect, it } from 'vitest'
import { deidentifyAssessmentForOffer, offerFileLabel } from './offer-deidentify'
import { buildPrePurchaseSummary } from './pre-purchase-summary'

// Every value here is synthetic. Each canary is something a claimant could type
// that no redaction list would know about.
const C = {
  unknownName: 'Thaddeus Quorrington',
  lowercaseClaimant: 'jordan synthetic',
  misspelledClaimant: 'Jordon Synthetik',
  witness: 'Wilhelmina Canarywit',
  defendant: 'Dorian Canarydef',
  email: 'jordan.s+canary@example.test',
  obfuscatedEmail: 'jordan [at] example [dot] test',
  phoneDots: '555.010.0123',
  phoneIntl: '+1 555 010 0125',
  phoneWords: 'five five five oh one oh oh one two six',
  street: '88 Canary Ridge Rd',
  unit: 'Apt 4B',
  instagram: '@jordan_canary_ig',
  socialUrl: 'instagram.com/jordancanary',
  facebook: 'facebook.com/jordan.canary.7',
  employer: 'Canaryworks Logistics',
  minorName: 'Mabel Canarychild',
  school: 'Canary Elementary',
  policyRef: 'pn-99887766',
  plate: '8CNY123',
}

function adversarialAssessment() {
  return {
    id: 'asm-adv',
    claimType: 'auto',
    venueState: 'CA',
    venueCounty: 'Los Angeles',
    caseName: `Synthetic v. ${C.defendant}`,
    user: { id: 'u-adv', firstName: 'Jordan', lastName: 'Synthetic', email: 'jordan@example.test' },
    createdIp: '203.0.113.9',
    createdCity: 'Pasadena',
    evidenceNotes: { note: `ask ${C.unknownName}` },
    sceneImagePrompt: `Rear-end crash on ${C.street}`,
    facts: JSON.stringify({
      claimType: 'auto',
      caseSubtype: 'rear_end_collision',
      incidentTags: ['vehicle', 'rear_end', `call ${C.unknownName} ${C.phoneDots}`],
      venue: { state: 'CA', county: 'Los Angeles', zip: '91101' },
      incident: {
        date: '2026-11-02',
        time: '17:45',
        location: `${C.street}, ${C.unit}, Pasadena`,
        narrative: [
          `${C.lowercaseClaimant} here (people misspell it ${C.misspelledClaimant}).`,
          `${C.unknownName} saw everything, so did ${C.witness}. The driver was ${C.defendant}, plate ${C.plate}.`,
          `Email ${C.email} or ${C.obfuscatedEmail}, call ${C.phoneDots}, ${C.phoneIntl}, ${C.phoneWords}.`,
          `I live at ${C.street} ${C.unit}. Find me at ${C.instagram}, ${C.socialUrl}, ${C.facebook}.`,
          `I work at ${C.employer}. My daughter ${C.minorName}, age 7, goes to ${C.school}; she was in the back seat.`,
        ].join(' '),
        parties: [C.witness, C.defendant],
        timeline: [{ label: `Called ${C.unknownName}`, order: 1 }],
      },
      injuries: [
        {
          description: 'moderate',
          bodyParts: [{ part: 'neck', severity: 'moderate' }, { part: 'lower_back', severity: 'severe' }],
          otherDescription: `bruise from ${C.defendant}'s bumper`,
          diagnoses: ['whiplash', 'herniated_disc'],
          priorInjury: 'no',
          minor: { name: C.minorName, age: 7, school: C.school, injury: 'bruising' },
        },
      ],
      treatment: [
        { type: 'emergency_room', notes: '' },
        { type: 'physical_therapy', provider: `${C.unknownName} PT`, notes: `therapist ${C.unknownName}` },
        { type: 'imaging', imaging: 'mri' },
        { type: 'other_tx', region: 'neck', notes: `acupuncture with ${C.unknownName}` },
      ],
      liability: {
        faultBelief: 'other_driver',
        comparativeFault: 'no',
        comparativeNegligence: 0,
        policeReport: 'yes',
        citationIssued: 'yes',
        defendantName: C.defendant,
        witnesses: [{ name: C.witness, handle: C.instagram }],
        deep: { nested: { contact: C.email, ref: C.policyRef, who: C.unknownName, plate: C.plate.toLowerCase() } },
      },
      insurance: {
        other_party_insured: 'yes',
        policy_limit: 100000,
        defendant_coverage_limits: '100000',
        has_um_uim_coverage: true,
        plaintiff_auto_carrier: `${C.employer} fleet policy`,
        carrierName: 'Acme Mutual',
        claim_number: 'CLM-55512',
        policy_ref: C.policyRef,
      },
      damages: { med_charges: 18500, wage_loss: 4200, med_charges_source: 'self_reported', bills_complete: false, phone_as_number: 5550100127 },
      plaintiffContext: { firstName: 'Jordan', employmentType: 'w2', primaryIncomeSource: `${C.employer}`, dependents: 'yes' },
      caseAcceleration: { wageLoss: { employerName: C.employer, supervisorContact: C.phoneDots } },
      intakeData: { narrative: C.unknownName },
    }),
    evidenceFiles: [
      { id: 'ev-1', category: 'medical_records', originalName: `${C.minorName} ER discharge.pdf`, ocrText: C.unknownName, aiSummary: C.witness },
      { id: 'ev-2', category: 'photos', originalName: `${C.plate}.jpg` },
    ],
    predictions: [
      {
        id: 'p-1',
        viability: JSON.stringify({ overall: 0.71 }),
        bands: JSON.stringify({ p25: 30000, median: 52000, p75: 88000 }),
        explain: JSON.stringify({ explainability: { top: ['rear_end'], note: `${C.unknownName} statement` }, score: 0.7 }),
        inputSnapshot: JSON.stringify({ narrative: C.unknownName }),
      },
    ],
    chatgptAnalysis: JSON.stringify({
      analysis: {
        caseStrength: { overall: 72, liability: 80, causation: 70, damages: 65, evidence: 60 },
        estimatedValue: { low: 25000, medium: 50000, high: 90000 },
        strengths: [`${C.witness} is a strong witness`],
        weaknesses: [`${C.defendant} disputes the stop`],
        demandPackage: { demandDraft: `Dear adjuster, ${C.unknownName} ...` },
        medicalChronology: { summary: `Seen by ${C.unknownName}` },
      },
    }),
  }
}

const CANARY_PATTERNS: Array<[string, RegExp]> = [
  ...Object.entries(C).map(([label, value]): [string, RegExp] => [label, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')]),
  ['unknown surname alone', /quorrington/i],
  ['claimant surname, any case', /synthetic(?!_)/i],
  ['misspelled surname', /synthetik/i],
  ['witness surname', /canarywit/i],
  ['defendant surname', /canarydef/i],
  ['minor surname', /canarychild/i],
  ['employer word', /canaryworks/i],
  ['any email', /[\w.+-]+@[\w-]+\.\w+/],
  ['any phone', /\d{3}[\s.-]\d{3}[\s.-]\d{4}/],
  ['phone as number', /5550100127/],
  ['claim number', /CLM-55512/],
  ['ip', /203\.0\.113\.9/],
  ['city', /pasadena/i],
  ['zip', /91101/],
  ['incident time', /17:45/],
  ['exact incident day', /2026-11-02/],
]

function leaks(value: unknown): string[] {
  const text = JSON.stringify(value)
  return CANARY_PATTERNS.filter(([, re]) => re.test(text)).map(([label]) => label)
}

describe('pre-purchase payload against adversarial claimant text', () => {
  const out: any = deidentifyAssessmentForOffer(adversarialAssessment())

  it('carries none of the planted identifiers anywhere in the payload', () => {
    expect(leaks(out)).toEqual([])
  })

  it('withholds the narrative, notes, labels and other typed text outright rather than redacting them', () => {
    const facts = JSON.parse(out.facts)
    expect(facts.incident.narrative).toBeUndefined()
    expect(facts.incident.location).toBeUndefined()
    expect(facts.incident.timeline).toEqual([{ order: 1 }])
    expect(facts.injuries[0].otherDescription).toBeUndefined()
    expect(facts.treatment.every((t: any) => t.notes === undefined && t.provider === undefined)).toBe(true)
    expect(facts.insurance.plaintiff_auto_carrier).toBeUndefined()
    expect(facts.plaintiffContext).toEqual({ employmentType: 'w2', dependents: 'yes' })
  })

  it('drops identifiers nested at any depth, including code-shaped ones', () => {
    const facts = JSON.parse(out.facts)
    expect(facts.liability.deep.nested).toEqual({})
    expect(facts.insurance.policy_ref).toBeUndefined()
    expect(facts.damages.phone_as_number).toBeUndefined()
    expect(facts.injuries[0].minor).toEqual({ age: 7, injury: 'bruising' })
  })

  it('drops one-word lowercase names under keys that hold a person or organisation, and anything nested past the intake shape', () => {
    const shallow: any = deidentifyAssessmentForOffer({
      ...adversarialAssessment(),
      facts: JSON.stringify({
        liability: { who: 'quorrington', driver: 'velmaroo', faultBelief: 'other_driver', a: { b: { c: { d: 'zanthique' } } } },
        treatment: [{ provider: 'brindlecare', hospital: 'osterwyck', type: 'physical_therapy' }],
        plaintiffContext: { employmentType: 'w2' },
      }),
    })
    const text = JSON.stringify(shallow)
    for (const canary of ['quorrington', 'velmaroo', 'zanthique', 'brindlecare', 'osterwyck']) expect(text).not.toContain(canary)
    const facts = JSON.parse(shallow.facts)
    expect(facts.liability.faultBelief).toBe('other_driver')
    expect(facts.treatment[0].type).toBe('physical_therapy')
  })

  it('keeps coded answers, so the case is still describable', () => {
    const facts = JSON.parse(out.facts)
    expect(facts.incident.date).toBe('2026-11')
    expect(facts.incidentTags).toEqual(['vehicle', 'rear_end'])
    expect(facts.injuries[0].bodyParts).toEqual([{ part: 'neck', severity: 'moderate' }, { part: 'lower_back', severity: 'severe' }])
    expect(facts.liability).toMatchObject({ faultBelief: 'other_driver', policeReport: 'yes', citationIssued: 'yes' })
    expect(facts.insurance).toMatchObject({ other_party_insured: 'yes', policy_limit: 100000, has_um_uim_coverage: true })
    expect(facts.damages).toMatchObject({ med_charges: 18500, wage_loss: 4200 })
  })

  it('withholds columns that identify the claimant or restate their story', () => {
    expect(out.createdIp).toBeNull()
    expect(out.createdCity).toBeNull()
    expect(out.evidenceNotes).toBeNull()
    expect(out.sceneImagePrompt).toBeNull()
    expect(out.caseName).toBe('Rear end collision · Los Angeles County, CA')
  })

  it('names files by category, never by what the claimant called them', () => {
    expect(out.evidenceFiles.map((f: any) => f.originalName)).toEqual(['medical_records.pdf', 'photos.jpg'])
    expect(out.evidenceFiles[0].ocrText).toBeUndefined()
    expect(offerFileLabel({ originalName: 'no-extension', category: 'Not A Code' })).toBe('document')
  })

  it('keeps only the numbers of the stored AI analysis and the model explanation', () => {
    const analysis = JSON.parse(out.chatgptAnalysis).analysis
    expect(analysis.caseStrength.overall).toBe(72)
    expect(analysis.estimatedValue).toEqual({ low: 25000, medium: 50000, high: 90000 })
    expect(analysis.strengths).toBeUndefined()
    expect(analysis.demandPackage).toBeUndefined()
    expect(JSON.parse(out.predictions[0].explain)).toEqual({ explainability: { top: ['rear_end'] }, score: 0.7 })
    expect(out.predictions[0].inputSnapshot).toBeUndefined()
  })
})

describe('buildPrePurchaseSummary', () => {
  const now = new Date('2026-12-22T00:00:00Z')
  const summary = buildPrePurchaseSummary(adversarialAssessment(), now)

  it('describes the case from structured answers only', () => {
    expect(leaks(summary)).toEqual([])
    expect(summary.text).toBe(
      'Rear end collision case in Los Angeles County, CA, incident 2026-11. ' +
        'Circumstances: vehicle and rear end. ' +
        'Liability: claimant reports the other party at fault; police report filed; other party cited. ' +
        'Injuries: severe; neck and lower back; diagnoses whiplash and herniated disc. ' +
        'Treatment: emergency room and physical therapy; imaging (mri). ' +
        'Reported damages $10k–$25k (medical $10k–$25k). ' +
        '2 documents on file.',
    )
  })

  it('carries what an attorney prices a lead on', () => {
    expect(summary.valuation).toEqual({ viability: 0.71, low: 30000, median: 52000, high: 88000 })
    expect(summary.insurance).toEqual({ otherPartyInsured: 'yes', policyLimit: '$100,000', coverages: ['UM/UIM'] })
    expect(summary.evidence).toEqual({ total: 2, byCategory: { medical_records: 1, photos: 1 } })
    expect(summary.weaknesses).toEqual(['medical charges are self-reported, not yet documented', 'medical bills incomplete'])
    expect(summary.incident.monthsSinceIncident).toBe(1)
  })

  it('flags weaknesses from the answers', () => {
    const weak = buildPrePurchaseSummary(
      {
        claimType: 'slip_and_fall',
        venueState: 'TX',
        facts: {
          incident: { date: '2024-12-01' },
          liability: { faultBelief: 'mostly_me', comparativeNegligence: 0.35 },
          injuries: [{ description: 'mild', priorInjury: 'yes' }],
          treatment: [],
          insurance: { other_party_insured: 'no', defendant_coverage_limits: 'state_minimum' },
        },
        evidenceFiles: [],
      },
      now,
    )
    expect(weak.weaknesses).toEqual([
      'possible comparative fault (~35%)',
      'claimant believes they were mostly at fault',
      'prior injury to an affected area',
      'no medical treatment reported',
      'other party reported uninsured',
      'state-minimum policy limits',
      'incident was 24 months ago; check the limitation period',
      'no documents uploaded yet',
    ])
  })

  it('does not claim missing documents when the route did not load them', () => {
    expect(buildPrePurchaseSummary({ claimType: 'auto', facts: {} }, now).weaknesses).not.toContain('no documents uploaded yet')
  })
})
