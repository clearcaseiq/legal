import { describe, expect, it, vi, beforeEach } from 'vitest'

const { createCompletion } = vi.hoisted(() => ({ createCompletion: vi.fn() }))

// LLM_ALLOW_PHI must be true to exercise the AI narration path; demand narration
// is clinical and is gated behind the BAA flag (see narrateDemandLetter).
vi.mock('../env', () => ({
  ENV: { OPENAI_API_KEY: 'test-openai-key', OPENAI_ANALYSIS_MODEL: 'gpt-4o-mini', OPENAI_PLANNING_MODEL: 'gpt-4o', LLM_ALLOW_PHI: true },
}))

vi.mock('openai', () => ({
  default: class OpenAI {
    chat = { completions: { create: createCompletion } }
  },
}))

import {
  acceptNarratedSection,
  acceptEvidenceNarration,
  buildDemandLetterSections,
  courseOf,
  generateDemandLetter,
  moneyMentions,
  narrateDemandLetter,
  renderDemandLetter,
  type DemandCaseRecord,
} from './demand-letter'

const assessment = { venueState: 'CA', venueCounty: 'Los Angeles', claimType: 'Motor Vehicle' }
const facts = {
  incident: { date: 'March 3, 2026', narrative: 'Rear-ended at a red light on Vine.' },
  injuries: ['cervical strain', 'lumbar strain'],
  damages: { med_charges: 12400, wage_loss: 3200 },
}
const baseInput = {
  assessment,
  facts,
  targetAmount: 60000,
  recipient: { name: 'Adjuster Smith', address: '1 Carrier Way' },
}

describe('buildDemandLetterSections', () => {
  it('puts every figure in the letter from case data', () => {
    const letter = generateDemandLetter(baseInput)
    expect(letter).toContain('$12,400')
    expect(letter).toContain('$3,200')
    expect(letter).toContain('$60,000')
    expect(letter).toContain('Re: Personal Injury Claim — Date of Incident March 3, 2026')
  })

  it('emits every section the record supports', () => {
    const letter = generateDemandLetter(baseInput)
    for (const heading of [
      'ACCIDENT SUMMARY',
      'LIABILITY',
      'TOTAL MEDICAL BILLS',
      'LOST WAGES',
      'PAIN AND SUFFERING',
      'SUMMARY OF DAMAGES',
      'DEMAND',
    ]) {
      expect(letter).toContain(heading)
    }
  })

  it('leaves an undocumented chronology out of the letter and flags it internally', () => {
    const sections = buildDemandLetterSections(baseInput)
    const letter = renderDemandLetter(sections)
    expect(letter).not.toContain('MEDICAL TREATMENT TIMELINE')
    expect(letter).not.toMatch(/remain to be|being compiled|to be documented|may be provided as available/i)
    expect(sections.gaps).toContainEqual(expect.objectContaining({ key: 'treatment_chronology_missing', tier: 'review' }))
  })

  it('writes a self-help letter in the first person', () => {
    const letter = generateDemandLetter({ ...baseInput, mode: 'pro_se' })
    expect(letter).toContain('SETTLEMENT DEMAND')
    expect(letter).toContain('I am writing on my own behalf')
    expect(letter).not.toContain('We represent')
  })

  it('says where the incident happened, never that it happened in the venue county', () => {
    const located = { ...facts, incident: { ...facts.incident, location: 'Telegraph Ave at 40th St, Oakland, CA' } }
    const sections = buildDemandLetterSections({ ...baseInput, assessment: { ...assessment, venueCounty: 'San Francisco' }, facts: located })
    expect(sections.intro).toContain('occurred on or about March 3, 2026, at Telegraph Ave at 40th St, Oakland, CA.')
    expect(sections.intro).not.toMatch(/County/)
    expect(buildDemandLetterSections(baseInput).intro).toContain('occurred on or about March 3, 2026. This letter')
  })

  it('totals economic damages and does not print the residual as general damages', () => {
    const sections = buildDemandLetterSections(baseInput)
    const summary = sections.damagesSummary.join('\n')
    expect(summary).toContain('- Total economic damages: $15,600')
    expect(summary).toContain('Non-economic damages')
    // 60000 - (12400 + 3200) = 44400 is a residual, kept for the attorney only.
    expect(summary).not.toContain('$44,400')
    expect(summary).not.toContain('$60,000')
    expect(sections.totals?.general).toBe(44400)
  })

  it('renders no case-tab blocks when there is no case record', () => {
    const letter = generateDemandLetter(baseInput)
    expect(letter).not.toContain('ENCLOSURES')
    expect(letter).not.toContain('See Exhibit')
    expect(letter).not.toContain('FUTURE MEDICAL CARE')
    expect(letter).not.toContain('OTHER ECONOMIC DAMAGES')
  })
})

describe('buildDemandLetterSections with the case tabs', () => {
  const caseRecord: DemandCaseRecord = {
    clientName: 'Jane Test',
    attorney: { name: 'Mike Pence', firmName: 'Pence Law', phone: '555-0100', email: 'mike@pence.law' },
    claim: { carrierName: 'State Farm', claimNumber: 'SF-123', policyNumber: 'POL-9', adjusterName: 'Ann Adjuster' },
    liability: {
      faultTheory: 'Defendant ran the red light and struck our client broadside.',
      faultPosture: 'admitted',
      comparativeNegPct: 0,
      defendantName: 'Bob Driver',
      policeReportStatus: 'received',
      policeReportNumber: 'LA-778',
      citationIssuedTo: 'defendant',
      witnessCount: 2,
      hasPhotos: true,
      hasVideo: false,
    },
    medical: {
      entries: [
        { provider: 'City ER', visitType: 'er', startDate: '2026-03-03T00:00:00Z', endDate: null, diagnosis: 'Neck strain', billedAmount: 2100 },
        { provider: 'Bay Ortho', specialty: 'Orthopedics', visitType: 'follow_up', startDate: '2026-03-20T00:00:00Z', endDate: '2026-05-01T00:00:00Z' },
        { provider: 'Spine Center', visitType: 'surgery', startDate: null, endDate: null, isFuture: true, billedAmount: 45000 },
      ],
      status: { treatmentStatus: 'mmi', mmi: true, mmiDate: '2026-06-01T00:00:00Z', symptoms: ['neck pain'], futureTreatment: 'Cervical fusion recommended.' },
    },
    damageItems: [
      { category: 'medical', description: 'ER visit', amount: 2100, provider: 'City ER', incurredAt: '2026-03-03T00:00:00Z' },
      { category: 'medical', description: 'Orthopedic care', amount: 5400, provider: 'Bay Ortho' },
      { category: 'lost_wages', description: 'Six weeks missed', amount: 4800, provider: 'Acme Co' },
      { category: 'future_medical', description: 'Cervical fusion', amount: 45000 },
      { category: 'property_damage', description: 'Vehicle repair', amount: 6200, provider: 'Joe Auto' },
    ],
    exhibits: [
      { number: 1, section: 'liability', label: 'Police / incident report (report.pdf)' },
      { number: 2, section: 'treatment', label: 'Medical records (er.pdf)' },
      { number: 3, section: 'bills', label: 'Medical bill (er-bill.pdf)' },
      { number: 4, section: 'bills', label: 'Medical bill (ortho-bill.pdf)' },
    ],
  }
  const letter = generateDemandLetter({ ...baseInput, targetAmount: 150000, caseRecord })

  it('dates a charge for a course of treatment with the whole course, and a single visit with its day', () => {
    expect(letter).toContain('- Bay Ortho \u2014 Orthopedic care (Mar 20, 2026 \u2013 May 1, 2026): $5,400')
    expect(letter).toContain('- City ER \u2014 ER visit (Mar 3, 2026): $2,100')
    const pt = { provider: 'Encino PT', visitType: 'therapy', startDate: '2026-04-20', endDate: '2026-07-10', billedAmount: 3840 }
    const bill = { category: 'medical', description: 'Physical therapy (16 visits)', amount: 3840, provider: 'Encino PT', incurredAt: '2026-07-10' }
    expect(courseOf(bill, [pt])).toEqual({ start: '2026-04-20', end: '2026-07-10' })
    expect(courseOf({ ...bill, provider: 'Other Clinic' }, [pt])).toBeNull()
    expect(courseOf({ ...bill, amount: 100, incurredAt: '2026-08-01' }, [pt])).toBeNull()
  })

  it('puts the client, insured, and claim details in the Re line', () => {
    expect(letter).toContain('Our Client: Jane Test')
    expect(letter).toContain('Your Insured: Bob Driver')
    expect(letter).toContain('Claim No.: SF-123')
    expect(letter).toContain('Policy No.: POL-9')
  })

  it('uses the Liability tab theory and its evidence', () => {
    expect(letter).toContain('Defendant ran the red light')
    expect(letter).toContain('Bob Driver admitted fault.')
    expect(letter).toContain('Report No. LA-778')
    expect(letter).toContain('2 witnesses to the collision have been identified.')
    expect(letter).not.toMatch(/potential witness|corroboration should be assessed|identified in the case record/i)
  })

  it('quotes approved witness excerpts, attributed by name', () => {
    const withQuotes = generateDemandLetter({
      ...baseInput,
      targetAmount: 150000,
      caseRecord: {
        ...caseRecord,
        liability: {
          ...caseRecord.liability!,
          witnessStatements: [
            { name: 'Jane Ruiz', excerpt: '"The truck had a red light and   never slowed down."' },
            { name: null, excerpt: 'Our client was stopped when she was hit.' },
            { name: 'Blank', excerpt: '   ' },
          ],
        },
      },
    })
    expect(withQuotes).toContain('- Witness Jane Ruiz stated: \u201cThe truck had a red light and never slowed down.\u201d')
    expect(withQuotes).toContain('- A witness stated: \u201cOur client was stopped when she was hit.\u201d')
    expect(withQuotes).not.toContain('Witness Blank')
    expect(letter).not.toContain('stated: \u201c')
  })

  it('ends the treatment span at the latest care, not the latest start', () => {
    const spanning = generateDemandLetter({
      ...baseInput,
      caseRecord: {
        ...caseRecord,
        medical: {
          ...caseRecord.medical!,
          entries: [
            { provider: 'Rehab PT', visitType: 'therapy', startDate: '2026-03-02T00:00:00Z', endDate: '2026-10-20T00:00:00Z', diagnosis: 'Knee rehab' },
            { provider: 'Neuro Eval', visitType: 'initial_eval', startDate: '2026-06-10T00:00:00Z', endDate: null, diagnosis: 'TBI deficits' },
          ],
        },
      },
    })
    expect(spanning).toContain('Treatment spanned March 2, 2026 through October 20, 2026')
  })

  it('names recorded injury types rather than the body part alone', async () => {
    const { describeInjuries } = await import('./demand-letter')
    expect(
      describeInjuries({ injuries: [{ type: 'Right tibial plateau fracture', bodyPart: 'right knee' }, { type: 'Cervical strain', bodyPart: 'cervical' }] }),
    ).toEqual(['Right tibial plateau fracture (right knee)', 'Cervical strain'])
    expect(describeInjuries({ injuries: [{ bodyPart: 'neck' }, 'lumbar strain'] })).toEqual(['neck', 'lumbar strain'])
  })

  it('formats an ISO incident date for the carrier', () => {
    const letter = generateDemandLetter({ ...baseInput, facts: { ...facts, incident: { ...facts.incident, date: '2026-01-18' } } })
    expect(letter).toContain('Date of Incident January 18, 2026')
    expect(letter).not.toContain('2026-01-18')
  })

  it('builds the timeline from the Medical tab with MMI and complaints', () => {
    expect(letter).toContain('City ER: Emergency Care — Dx: Neck strain — $2,100')
    expect(letter).toContain('Bay Ortho (Orthopedics)')
    expect(letter).toContain('reached maximum medical improvement on June 1, 2026')
    expect(letter).toContain('Ongoing complaints: neck pain.')
  })

  it('itemizes bills, wages, future care, and other damages from the Damages tab', () => {
    expect(letter).toContain('- City ER — ER visit (Mar 3, 2026): $2,100')
    expect(letter).toContain('Total medical charges to date: $7,500.')
    expect(letter).toContain('- Acme Co — Six weeks missed: $4,800')
    expect(letter).toContain('FUTURE MEDICAL CARE')
    expect(letter).toContain('Cervical fusion recommended.')
    expect(letter).toContain('OTHER ECONOMIC DAMAGES')
    expect(letter).toContain('- Joe Auto — Vehicle repair: $6,200')
    expect(letter).toContain('- Property damage: $6,200')
  })

  it('totals the itemized economic damages without a general-damages residual', () => {
    // 7500 + 45000 + 4800 + 6200 = 63500; the demand is 150000.
    expect(letter).toContain('- Total economic damages: $63,500')
    expect(letter).not.toContain('$86,500')
    expect(letter).not.toMatch(/Total damages: \$150,000/)
  })

  it('does not repeat a future visit estimate beside the itemized future cost', () => {
    const future = letter.slice(letter.indexOf('FUTURE MEDICAL CARE'), letter.indexOf('OTHER ECONOMIC DAMAGES'))
    expect(future.match(/\$45,000/g)?.length).toBe(2) // the itemized line and the projected total
    expect(future).toContain('- Spine Center: Surgery\n')
  })

  it('cites exhibits in their sections and lists them as enclosures', () => {
    const liabilityAt = letter.indexOf('LIABILITY')
    const billsAt = letter.indexOf('TOTAL MEDICAL BILLS')
    expect(letter.indexOf('See Exhibit 1.')).toBeGreaterThan(liabilityAt)
    expect(letter.indexOf('See Exhibits 3–4.')).toBeGreaterThan(billsAt)
    expect(letter).toContain('ENCLOSURES')
    expect(letter).toContain('Exhibit 4 — Medical bill (ortho-bill.pdf)')
  })

  it('signs with the assigned attorney', () => {
    expect(letter).toContain('Mike Pence\nPence Law')
    expect(letter).not.toContain('[Attorney Name]')
  })
})

describe('moneyMentions', () => {
  it('finds and normalises dollar figures', () => {
    expect(moneyMentions('We demand $60,000 against $12,400 in bills')).toEqual([
      '$60000',
      '$12400',
      '$60000',
      '$12400',
    ])
  })

  it('catches a bare figure with no dollar sign', () => {
    expect(moneyMentions('bills exceeding 40,000 to date')).toContain('$40000')
    expect(moneyMentions('bills exceeding 40000 to date')).toContain('$40000')
  })

  it('catches an amount written as words', () => {
    expect(moneyMentions('a loss of roughly forty thousand dollars')).toEqual(['thousand', 'dollars'])
    expect(moneyMentions('a six-figure wage loss')).toEqual(['figure'])
  })

  it('ignores small numbers that are not amounts', () => {
    expect(moneyMentions('respond within thirty (30) days after 3 visits')).toEqual([])
  })

  it('returns nothing for prose with no figures', () => {
    expect(moneyMentions('Liability is clear.')).toEqual([])
  })
})

describe('acceptNarratedSection', () => {
  const allowed = new Set(['$60000', '$12400'])
  const original = 'Your insured rear-ended our client at a red light and liability is not in dispute here.'

  it('accepts a clean rewrite', () => {
    const rewrite = 'Your insured struck our client from behind at a controlled intersection. Liability is not seriously in dispute.'
    expect(acceptNarratedSection(original, rewrite, allowed)).toBe(rewrite)
  })

  it('rejects a rewrite that invents a dollar figure', () => {
    const rewrite =
      'Your insured rear-ended our client, who has incurred medical bills exceeding $85,000 to date and continues to treat.'
    expect(acceptNarratedSection(original, rewrite, allowed)).toBe(original)
  })

  it('accepts a rewrite that restates a figure already in the letter', () => {
    const rewrite =
      'Your insured rear-ended our client at a red light, causing $12,400 in documented medical charges and ongoing pain.'
    expect(acceptNarratedSection(original, rewrite, allowed)).toBe(rewrite)
  })

  it('rejects a figure smuggled in without a dollar sign', () => {
    const rewrite =
      'Your insured rear-ended our client, whose medical bills have now climbed past 85,000 and continue to accrue.'
    expect(acceptNarratedSection(original, rewrite, allowed)).toBe(original)
  })

  it('rejects an amount written out as words', () => {
    const rewrite =
      'Your insured rear-ended our client, causing a loss well into the tens of thousands of dollars and ongoing pain.'
    expect(acceptNarratedSection(original, rewrite, allowed)).toBe(original)
  })

  it('rejects an empty or truncated rewrite', () => {
    expect(acceptNarratedSection(original, '', allowed)).toBe(original)
    expect(acceptNarratedSection(original, 'Liability clear.', allowed)).toBe(original)
    expect(acceptNarratedSection(original, null, allowed)).toBe(original)
  })

  it('never lets a de-identification placeholder reach the letter', async () => {
    const { narrationRejection } = await import('./demand-letter')
    const facts = 'On January 18, 2026, our client was driving northbound on Interstate 5 near Templin Highway when a truck struck him.'
    const echoed = 'On January 18, 2026, our client was driving northbound on Interstate [REDACTED_ADDRESS] when a truck struck him.'
    expect(narrationRejection('accidentSummary', facts, echoed, facts)).toMatch(/redaction placeholder/)
  })
})

describe('evidence-grounded demand drafting', () => {
  it('does not turn model speculation into a liability finding or impact statement', () => {
    const sections = buildDemandLetterSections({
      ...baseInput,
      analysis: { liabilityOutline: 'Liability is clear.', demandPackage: { damageSummary: 'Unable to work for six months.' } },
    })
    expect(sections.liability).not.toContain('Liability is clear')
    expect(sections.painAndSuffering).not.toContain('Unable to work')
  })

  it('reports recorded symptoms without inventing functional limitations', () => {
    const sections = buildDemandLetterSections({
      ...baseInput,
      caseRecord: { medical: { entries: [], status: { symptoms: ['neck stiffness'] } } },
    })
    expect(sections.painAndSuffering).toContain('neck stiffness')
    expect(sections.painAndSuffering).not.toContain('missed work')
  })

  it('adds a chronological medical narrative only for source-linked diagnoses', () => {
    const sections = buildDemandLetterSections({
      ...baseInput,
      caseRecord: {
        medical: { entries: [
          { provider: 'City ER', visitType: 'er', startDate: '2026-03-03', endDate: null, diagnosis: 'Neck strain', sourceFileId: 'one', sourcePage: 2 },
          { provider: 'Bay Ortho', visitType: 'follow_up', startDate: '2026-03-20', endDate: null, diagnosis: 'Cervical strain', sourceFileId: 'two', sourcePage: 4 },
        ] },
        exhibits: [
          { number: 1, section: 'treatment', label: 'ER record', fileId: 'one' },
          { number: 2, section: 'treatment', label: 'Ortho record', fileId: 'two' },
        ],
      },
    })
    expect(sections.treatmentTimeline).toContain('record from City ER lists Neck strain (Ex. 1, p. 2).')
    expect(sections.treatmentTimeline).toContain('record from Bay Ortho lists Cervical strain (Ex. 2, p. 4).')
  })

  it('rejects new numeric facts, amounts, and invented pinpoint citations', () => {
    const original = 'The case record identifies a collision at an intersection.'
    const evidence = 'A police report (Ex. 3, p. 2) identifies the intersection.'
    expect(acceptEvidenceNarration(original, 'The report describes a collision involving 4 vehicles.', evidence)).toBe(original)
    expect(acceptEvidenceNarration(original, 'The collision is described in Ex. 3, p. 9.', evidence)).toBe(original)
    expect(acceptEvidenceNarration(original, 'The claimant incurred $3 in charges at the intersection.', evidence)).toBe(original)
    expect(acceptEvidenceNarration(original, 'The police report (Ex. 3, p. 2) identifies the intersection.', evidence)).toContain('Ex. 3, p. 2')
  })
})

describe('external advocacy versus internal gaps', () => {
  const disputed: DemandCaseRecord = {
    liability: { faultTheory: null, faultPosture: 'disputed', comparativeNegPct: 20, defendantName: 'Dale Prentice', witnessCount: 2 },
    damageItems: [
      { category: 'medical', description: 'ER visit', amount: 2100 },
      { category: 'lost_earning_capacity', description: 'Reduced overtime', amount: 6000 },
      { category: 'property_damage', description: 'Bumper', amount: 4180 },
    ],
  }
  const sections = buildDemandLetterSections({ ...baseInput, caseRecord: disputed })
  const letter = renderDemandLetter(sections)

  it('does not concede comparative fault or hedge liability in the letter', () => {
    expect(letter).not.toMatch(/comparative|apportion|allocation of fault|subject to the evidence|request that the carrier evaluate/i)
    expect(sections.liability).toContain('we look to your insured to compensate our client')
  })

  it('routes the liability decisions to the attorney instead', () => {
    expect(sections.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'liability_theory_missing', tier: 'review' }),
        expect.objectContaining({ key: 'comparative_fault_recorded', tier: 'review' }),
      ]),
    )
  })

  it('prints an attorney-written theory as written, including how it treats fault', () => {
    const theory = 'Mr. Prentice was cited for following too closely; any claim that our client braked suddenly is contradicted by the report.'
    const s = buildDemandLetterSections({ ...baseInput, caseRecord: { ...disputed, liability: { ...disputed.liability!, faultTheory: theory } } })
    expect(s.liability).toBe(theory)
    expect(s.gaps?.some((g) => g.key === 'liability_theory_missing')).toBe(false)
  })

  it('omits injury prose with no injuries on file and blocks release instead', () => {
    const s = buildDemandLetterSections({ ...baseInput, facts: { incident: facts.incident, damages: {} } })
    expect(s.painAndSuffering).toBe('')
    expect(renderDemandLetter(s)).not.toMatch(/remain to be documented|nature and extent of the reported injuries/i)
    expect(s.gaps).toContainEqual(expect.objectContaining({ key: 'injuries_undocumented', tier: 'critical' }))
    expect(s.gaps).toContainEqual(expect.objectContaining({ key: 'medical_specials_missing', tier: 'critical' }))
  })

  it('marks missing impact evidence as optional, not blocking', () => {
    expect(sections.gaps).toContainEqual(expect.objectContaining({ key: 'impact_evidence_missing', tier: 'optional' }))
  })

  it('keeps earning capacity apart from other economic damages and reconciles the total', () => {
    const t = sections.totals!
    expect(t.earningCapacity).toBe(6000)
    expect(t.otherEconomic).toBe(4180)
    expect(t.specials).toBe(t.medical + t.futureMedical + t.lostWages + t.earningCapacity + t.otherEconomic)
    const lines = sections.damagesSummary
    const amounts = lines.filter((l) => !/Total/.test(l)).flatMap((l) => (l.match(/\$[\d,]+/g) || []).map((m) => Number(m.slice(1).replace(/,/g, ''))))
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(t.specials)
    expect(lines).toContain('- Total economic damages: $12,280')
  })

  it('never prints a lost-wages placeholder when none are claimed', () => {
    expect(letter).not.toMatch(/Lost wages: To be documented|No past wage-loss/i)
  })
})

describe('narrateDemandLetter', () => {
  beforeEach(() => {
    createCompletion.mockReset()
  })

  const context = { assessmentId: 'a1', claimType: 'Motor Vehicle', venue: 'Los Angeles, CA', injuries: ['neck'] }

  it('applies rewritten prose and reports an AI source', async () => {
    createCompletion.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              intro: 'We represent the claimant in this matter and write to demand settlement of the claim in full.',
              accidentSummary: 'Your insured struck our client from behind while she was stopped at a red light.',
              liability:
                'The account of the rear-end collision should be evaluated alongside the evidence when assessing responsibility.',
              painAndSuffering:
                'Our client endured months of pain that disrupted her work, her sleep, and her time with her family.',
            }),
          },
        },
      ],
    })

    const sections = buildDemandLetterSections(baseInput)
    const result = await narrateDemandLetter(sections, context)

    expect(result.source).toBe('ai')
    expect(createCompletion.mock.calls[0]?.[0]?.model).toBe('gpt-4o')
    expect(result.sections.liability).toContain('assessing responsibility')
    expect(result.sections.painAndSuffering).toBe(sections.painAndSuffering)
    // Numeric sections are never sent for rewriting, so they must be untouched.
    expect(result.sections.medicalBills).toBe(sections.medicalBills)
    expect(result.sections.damagesSummary).toEqual(sections.damagesSummary)
    expect(result.sections.demandParagraph).toBe(sections.demandParagraph)
  })

  it('discards a section that invents a figure but keeps the clean ones', async () => {
    createCompletion.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              intro: 'We represent the claimant in this matter and write to demand settlement of the claim in full.',
              liability: 'Our client has incurred $250,000 in damages and your insured is plainly at fault for all of it.',
              painAndSuffering:
                'Our client endured months of pain that disrupted her work, her sleep, and her time with her family.',
            }),
          },
        },
      ],
    })

    const sections = buildDemandLetterSections(baseInput)
    const result = await narrateDemandLetter(sections, context)

    expect(result.sections.liability).toBe(sections.liability)
    expect(result.sections.painAndSuffering).toBe(sections.painAndSuffering)
    expect(renderDemandLetter(result.sections)).not.toContain('$250,000')
  })

  it('uses the approved impact statement word for word, even through narration', async () => {
    const statement = 'Jane can no longer pick up her daughter or sleep through the night.'
    const sections = buildDemandLetterSections({ ...baseInput, caseRecord: { impactStatement: statement } })
    expect(sections.lockedImpactStatement).toBe(statement)
    expect(renderDemandLetter(sections)).toContain(statement)

    createCompletion.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              liability: 'Your insured ran the light and struck our client, and liability is not in question here.',
              painAndSuffering: 'A rewritten account of her suffering that the attorney never approved.',
            }),
          },
        },
      ],
    })
    const result = await narrateDemandLetter(sections, context)
    const prompt = createCompletion.mock.calls[0]?.[0]?.messages?.[1]?.content as string
    expect(prompt).not.toContain(statement)
    expect(result.sections.lockedImpactStatement).toBe(statement)
    expect(renderDemandLetter(result.sections)).toContain(statement)
    expect(renderDemandLetter(result.sections)).not.toContain('never approved')
  })

  it('uses the analysis model if the stronger demand model fails', async () => {
    createCompletion.mockRejectedValueOnce(new Error('upstream down')).mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ intro: 'We represent the claimant in this matter and write to demand settlement of the claim in full.' }) } }],
    })
    const result = await narrateDemandLetter(buildDemandLetterSections(baseInput), context)
    expect(result.source).toBe('ai')
    expect(createCompletion.mock.calls.map(([body]) => body.model)).toEqual(['gpt-4o', 'gpt-4o-mini'])
  })

  it('does not invent pain or wage loss when missing from the record', () => {
    const sections = buildDemandLetterSections({ ...baseInput, facts: { ...facts, damages: {} } })
    expect(sections.painAndSuffering).not.toContain('emotional distress')
    expect(sections.lostWages).not.toContain('experienced lost time from work')
  })

  it('falls back to the deterministic letter when the model fails', async () => {
    createCompletion.mockRejectedValue(new Error('upstream down'))

    const sections = buildDemandLetterSections(baseInput)
    const result = await narrateDemandLetter(sections, context)

    expect(result.source).toBe('deterministic')
    expect(result.sections).toEqual(sections)
  })

  it('falls back when the response is not valid JSON', async () => {
    createCompletion.mockResolvedValue({ choices: [{ message: { content: 'not-json' } }] })

    const sections = buildDemandLetterSections(baseInput)
    const result = await narrateDemandLetter(sections, context)

    expect(result.source).toBe('deterministic')
  })

  const impactRecord: DemandCaseRecord = {
    medical: { entries: [], status: { symptoms: ['neck stiffness', 'headaches'] } },
    damageItems: [{ category: 'medical', description: 'ER visit', amount: 2100 }],
  }
  const impactFacts = {
    ...facts,
    painJournal: [{ date: '2026-03-10', level: 7, note: 'Could not turn my head to check traffic.', days: 2 }],
    damages: { ...facts.damages, household_impact: 'Could not lift her toddler' },
  }

  it('narrates pain and suffering from documented impact and reports usage and cost', async () => {
    createCompletion.mockResolvedValue({
      usage: { prompt_tokens: 2000, completion_tokens: 500 },
      choices: [
        {
          message: {
            content: JSON.stringify({
              painAndSuffering:
                'Since the collision our client has lived with neck stiffness and headaches. In her own words, she "could not turn my head to check traffic," and she could not lift her toddler.',
            }),
          },
        },
      ],
    })
    const sections = buildDemandLetterSections({ ...baseInput, facts: impactFacts, caseRecord: impactRecord })
    expect(sections.impactEvidence?.length).toBeGreaterThan(0)
    const result = await narrateDemandLetter(sections, context)

    expect(result.source).toBe('ai')
    expect(result.sections.painAndSuffering).toContain('could not lift her toddler')
    const prompt = createCompletion.mock.calls[0]?.[0]?.messages?.[1]?.content as string
    expect(prompt).toContain('[impact evidence')
    expect(prompt).toContain('Could not turn my head to check traffic.')
    expect(result.metrics).toMatchObject({
      status: 'ok',
      model: 'gpt-4o',
      fallbackUsed: false,
      promptTokens: 2000,
      completionTokens: 500,
      accepted: ['painAndSuffering'],
    })
    // gpt-4o list price: 2000 * $2.50/M + 500 * $10/M
    expect(result.metrics.costUsd).toBeCloseTo(0.01, 6)
    expect(createCompletion.mock.calls[0]?.[1]).toMatchObject({ maxRetries: 1, timeout: 60_000 })
  })

  it('discards a pain and suffering rewrite that adds harm the record does not document', async () => {
    createCompletion.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              painAndSuffering:
                'Our client now suffers severe emotional distress and a permanent disability from neck stiffness and headaches.',
            }),
          },
        },
      ],
    })
    const sections = buildDemandLetterSections({ ...baseInput, facts: impactFacts, caseRecord: impactRecord })
    const result = await narrateDemandLetter(sections, context)
    expect(result.sections.painAndSuffering).toBe(sections.painAndSuffering)
    const rejected = result.metrics.rejected.find((r) => r.section === 'painAndSuffering')
    expect(rejected?.reason).toMatch(/emotional distress/)
    expect(rejected?.reason).toMatch(/disability or permanence/)
  })

  it('does not send pain and suffering for narration when no impact is documented', async () => {
    createCompletion.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ intro: 'We represent the claimant in this matter and write to demand settlement of the claim in full.' }) } }],
    })
    const sections = buildDemandLetterSections(baseInput)
    await narrateDemandLetter(sections, context)
    const prompt = createCompletion.mock.calls[0]?.[0]?.messages?.[1]?.content as string
    expect(prompt).not.toContain('[painAndSuffering]')
    expect(prompt).not.toContain('"painAndSuffering"')
  })

  it('does not count a section returned unchanged as rejected', async () => {
    const sections = buildDemandLetterSections(baseInput)
    createCompletion.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ intro: 'We represent the claimant in this matter and write to demand settlement of the claim in full.', accidentSummary: sections.accidentSummary }) } }],
    })
    const result = await narrateDemandLetter(sections, context)
    expect(result.metrics.rejected.map((r) => r.section)).not.toContain('accidentSummary')
    expect(result.metrics.accepted).toEqual(['intro'])
  })

  it('records the fallback and does not retry beyond one call per model', async () => {
    createCompletion.mockRejectedValue(new Error('upstream down'))
    const result = await narrateDemandLetter(buildDemandLetterSections(baseInput), context)
    expect(createCompletion).toHaveBeenCalledTimes(2)
    expect(result.metrics).toMatchObject({ status: 'error', fallbackUsed: true, error: 'upstream down' })
  })

  it('falls back when every rewritten section is rejected', async () => {
    createCompletion.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ liability: 'Pay $999,999 now.' }) } }],
    })

    const sections = buildDemandLetterSections(baseInput)
    const result = await narrateDemandLetter(sections, context)

    expect(result.source).toBe('deterministic')
    expect(result.sections).toEqual(sections)
  })
})
