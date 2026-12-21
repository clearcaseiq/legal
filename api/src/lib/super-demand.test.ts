import { describe, expect, it } from 'vitest'
import { buildDemandLetterSections, EMPTY_TREATMENT_LEDGER, type DemandCaseRecord } from './demand-letter'
import {
  SUPER_DEMAND_SECTION_HEADINGS,
  SUPER_DEMAND_TITLE,
  analyzeDemandIntelligence,
  renderSuperDemand,
  summarizeApprovalGate,
  updateApprovalGate,
  APPROVAL_GATE_ITEMS,
  treatmentGaps,
  conditionsIn,
  dischargeFromCare,
  type SuperDemandContext,
} from './super-demand'
import { normalizeStyleConfig, type ResolvedDemandStyle } from './demand-style'

const assessment = { venueState: 'CA', venueCounty: 'Los Angeles', claimType: 'auto' }
const facts = {
  incident: { date: '2026-03-03', narrative: 'Rear-ended at a red light on Vine.' },
  injuries: ['cervical strain'],
}

const caseRecord: DemandCaseRecord = {
  clientName: 'Maria Lopez',
  attorney: { name: 'Jane Counsel', firmName: 'Counsel LLP' },
  claim: { carrierName: 'Acme Mutual', claimNumber: 'CLM-1', adjusterName: 'Sam Adjuster' },
  liability: { faultTheory: 'The insured ran the red light.', defendantName: 'John Driver', policeReportStatus: 'received', comparativeNegPct: 0 },
  medical: {
    entries: [
      {
        provider: 'City ER',
        visitType: 'emergency',
        startDate: '2026-03-03',
        endDate: null,
        diagnosis: 'Cervical strain',
        diagnosisCodes: ['S13.4XXA'],
        sourceFileId: 'f-er',
        sourcePage: 1,
        sourceQuote: 'Assessment: cervical strain S13.4XXA',
      },
      { provider: 'Rehab PT', visitType: 'physical_therapy', startDate: '2026-06-20', endDate: null },
    ],
    status: { treatmentStatus: 'completed', mmi: true },
  },
  damageItems: [
    { category: 'medical', description: 'ER visit', amount: 4000, provider: 'City ER', incurredAt: '2026-03-03', sourceFileId: 'f-bill', sourcePage: 2 },
    { category: 'medical', description: 'ER visit', amount: 4000, provider: 'City ER', incurredAt: '2026-03-03', sourceFileId: 'f-bill', sourcePage: 3 },
    { category: 'lost_wages', description: 'Two weeks off', amount: 2000 },
  ],
  exhibits: [
    { number: 1, section: 'liability', label: 'Police / incident report (report.pdf)' },
    { number: 2, section: 'treatment', label: 'Medical records (er.pdf)', fileId: 'f-er', fileUrl: '/uploads/er.pdf' },
    { number: 3, section: 'bills', label: 'Medical bill (bill.pdf)', fileId: 'f-bill' },
  ],
}

function context(overrides: Partial<SuperDemandContext> = {}): SuperDemandContext {
  const sections = buildDemandLetterSections({
    assessment,
    facts,
    targetAmount: 50000,
    recipient: { name: 'Sam Adjuster', address: 'Acme Mutual' },
    caseRecord,
  })
  return {
    sections,
    caseRecord,
    facts,
    assessment,
    ledger: EMPTY_TREATMENT_LEDGER,
    valuation: { p25: 20000, expected: 35000, p75: 55000, source: 'model' },
    currentOffer: 15000,
    ...overrides,
  }
}

describe('renderSuperDemand', () => {
  it('renders the package with all 17 sections in order', () => {
    const letter = renderSuperDemand(context())
    // The case's own firm is the letterhead; the product title is only the fallback.
    expect(letter.split('\n')[0]).toBe('COUNSEL LLP')
    expect(renderSuperDemand(context({ caseRecord: { ...caseRecord, attorney: null } })).startsWith(SUPER_DEMAND_TITLE)).toBe(true)
    expect(letter).toContain('CONFIDENTIAL SETTLEMENT COMMUNICATION')
    let at = -1
    for (const heading of SUPER_DEMAND_SECTION_HEADINGS) {
      const next = letter.indexOf(`\n${heading}\n`)
      expect(next, heading).toBeGreaterThan(at)
      at = next
    }
  })

  it('keeps the settlement demand apart from the damages it claims', () => {
    const letter = renderSuperDemand(context())
    const summary = letter.slice(letter.indexOf('XIV. SUMMARY OF DAMAGES'), letter.indexOf('XV. SETTLEMENT DEMAND'))
    expect(summary).toContain('| Total economic damages | $10,000 |')
    expect(summary).not.toContain('$50,000')
    expect(summary).not.toMatch(/Total damages|general damages\)?:\s*\$/i)
    expect(letter.slice(letter.indexOf('XV. SETTLEMENT DEMAND'))).toContain('$50,000')
  })

  it('states fault in the summary only as strongly as the record does', () => {
    const disputed = { ...caseRecord, liability: { ...caseRecord.liability!, faultTheory: null, comparativeNegPct: 25, faultPosture: 'disputed' } }
    const sections = buildDemandLetterSections({ assessment, facts, targetAmount: 50000, recipient: { name: 'Sam Adjuster', address: 'Acme Mutual' }, caseRecord: disputed })
    const letter = renderSuperDemand(context({ sections, caseRecord: disputed }))
    const summary = letter.slice(letter.indexOf('EXECUTIVE SUMMARY'), letter.indexOf('STATEMENT OF FACTS'))
    expect(summary).not.toMatch(/Liability:/)
    expect(letter).not.toMatch(/primarily at fault|disputed and modest|negligence caused this loss|comparative/i)

    const cited = { ...caseRecord, liability: { ...caseRecord.liability!, citationIssuedTo: 'defendant' } }
    expect(renderSuperDemand(context({ caseRecord: cited }))).toContain('- Liability: John Driver was cited by the investigating officer.')
  })

  it('points a contested liability summary at the evidence on file instead of asserting fault', () => {
    const contested = {
      ...caseRecord,
      liability: { ...caseRecord.liability!, faultPosture: 'disputed', comparativeNegPct: 30, hasPhotos: true, witnessStatements: [{ name: 'Henry Park', excerpt: 'The truck turned in front of it.' }] },
    }
    const letter = renderSuperDemand(context({ caseRecord: contested }))
    expect(letter).toContain('- Liability: The police report, witness statement and photographs establishing John Driver\u2019s fault are set out below.')
    expect(letter).not.toContain('is responsible for this collision')
    expect(renderSuperDemand(context())).toContain('- Liability: John Driver is responsible for this collision, as set out below.')
  })

  it('names the claim type and file number in professional terms', () => {
    const letter = renderSuperDemand(context({ assessment: { ...assessment, referenceCode: 'CCIQ-AB12CD' } as any }))
    expect(letter).toContain('Nature of Claim: Motor vehicle collision')
    expect(letter).toContain('Our File No.: CCIQ-AB12CD')
    expect(letter).not.toMatch(/Claim Type:|ClearCaseIQ Case ID/)
  })

  it('gives the incident location and the venue separately, never one as the other', () => {
    const located = { ...facts, incident: { ...(facts as any).incident, location: 'Telegraph Ave at 40th St, Oakland, CA' } }
    const letter = renderSuperDemand(context({ facts: located, assessment: { ...assessment, venueState: 'CA', venueCounty: 'San Francisco' } }))
    const summary = letter.slice(letter.indexOf('EXECUTIVE SUMMARY'), letter.indexOf('STATEMENT OF FACTS'))
    expect(summary).toContain('- Location: Telegraph Ave at 40th St, Oakland, CA.')
    expect(summary).not.toContain('San Francisco')
    expect(letter).toContain('Venue: San Francisco County, CA')
  })

  it('groups the enclosure index by category and keeps exhibit numbering', () => {
    const letter = renderSuperDemand(context())
    const index = letter.slice(letter.indexOf('XVII. ENCLOSURE INDEX'))
    expect(index).toMatch(/Liability\nExhibit 1 \u2014 Police/)
    expect(index).toMatch(/Medical Records\nExhibit 2 \u2014 Medical records/)
    expect(index).toMatch(/Damages\nExhibit 3 \u2014 Medical bill/)
  })

  it('never leaks Demand Intelligence into the carrier letter', () => {
    const letter = renderSuperDemand(context())
    expect(letter).not.toMatch(/readiness|weakness|confidence|valuation|\$15,000/i)
  })

  it('summarizes treatment through the end of the longest course, and keeps future care out of the diagnoses', () => {
    const record: DemandCaseRecord = {
      ...caseRecord,
      medical: {
        entries: [
          { provider: 'Rehab PT', visitType: 'therapy', startDate: '2026-03-04', endDate: '2026-10-20', diagnosis: 'Knee rehabilitation' },
          { provider: 'Neuro Eval', visitType: 'initial_eval', startDate: '2026-06-10', endDate: null, diagnosis: 'TBI deficits' },
          { provider: 'Ortho', visitType: 'surgery', startDate: '2027-06-01', endDate: null, isFuture: true, diagnosis: 'Hardware removal (recommended)' },
        ],
        status: { treatmentStatus: 'treating' },
      },
    }
    const sections = buildDemandLetterSections({ assessment, facts, targetAmount: 50000, recipient: { name: 'Sam Adjuster', address: 'Acme Mutual' }, caseRecord: record })
    const letter = renderSuperDemand(context({ sections, caseRecord: record }))
    expect(letter).toContain('- Treatment: 2 documented encounters with 2 providers from March 4, 2026 through October 20, 2026 (see Appendix A).')
    const start = letter.indexOf('Diagnoses documented by the treating providers')
    const diagnoses = letter.slice(start, letter.indexOf('\n\n', start))
    expect(diagnoses).toContain('TBI deficits')
    expect(diagnoses).not.toContain('Hardware removal')
  })
})

describe('conditionsIn', () => {
  it('keeps a body site with its condition and leaves the procedure out of the diagnosis', () => {
    expect(conditionsIn('Displaced trimalleolar fracture, left ankle (ORIF)')).toEqual(['Displaced trimalleolar fracture, left ankle'])
    expect(conditionsIn('Cervical strain; thoracic strain')).toEqual(['Cervical strain', 'Thoracic strain'])
    expect(conditionsIn('Rotator cuff tear, right shoulder, cervical strain')).toEqual(['Rotator cuff tear, right shoulder', 'Cervical strain'])
    expect(conditionsIn('Lumbar strain, left lumbar radiculopathy')).toEqual(['Lumbar strain', 'Left lumbar radiculopathy'])
  })
})

describe('renderSuperDemand keeps conditions the records attribute elsewhere out of the claim', () => {
  const source = { sourceFileId: 'f-er', sourceDocument: 'er.pdf', page: 1 }
  const attributed = {
    ...facts,
    injuries: [],
    clinical: {
      unrelatedIcdCodes: ['M50.20'],
      attribution: {
        excludedConditions: [
          { condition: 'C5-C6 disc bulge', reason: 'physician_unrelated', quote: 'The C5-C6 disc bulge is age-indeterminate; I do not attribute it to the collision.', ...source },
        ],
        relatedOpinions: [
          { stance: 'related', condition: 'cervical strain', quote: 'Causation: Within reasonable medical probability, the cervical strain was caused by the collision.', ...source },
          { stance: 'related', condition: 'thoracic strain', quote: 'The thoracic strain was caused by the collision.', sourceFileId: 'f-not-enclosed', sourceDocument: 'other.pdf', page: 2 },
        ],
        disputedOpinions: [],
        ageIndeterminate: [],
        discharge: [{ quote: 'Discharged from care with home exercise program; no further treatment anticipated.', ...source }],
        futureCare: [],
      },
    },
  }
  const record: DemandCaseRecord = {
    ...caseRecord,
    medical: {
      entries: [
        { ...caseRecord.medical!.entries[0], diagnosis: 'Cervical strain; mild C5-C6 disc bulge, age-indeterminate', diagnosisCodes: ['S13.4XXA', 'M50.20'] },
      ],
      status: { treatmentStatus: 'treating' },
    },
  }
  const build = () => {
    const sections = buildDemandLetterSections({ assessment, facts: attributed, targetAmount: 50000, recipient: { name: 'Sam Adjuster', address: 'Acme Mutual' }, caseRecord: record })
    return { sections, letter: renderSuperDemand(context({ sections, caseRecord: record, facts: attributed })) }
  }

  it('claims the related diagnosis only, everywhere the letter lists diagnoses', () => {
    const { letter } = build()
    expect(letter).toContain('- Injuries: Cervical strain (S13.4XXA).')
    expect(letter).toMatch(/- Cervical strain \(S13\.4XXA\) \(Ex\. 2, p\. 1\)/)
    expect(letter).not.toMatch(/disc bulge|M50\.20/)
  })

  it('quotes the treating physician on causation, only from an enclosed record', () => {
    const { letter } = build()
    expect(letter).toContain('\u201CWithin reasonable medical probability, the cervical strain was caused by the collision.\u201D (Ex. 2, p. 1)')
    expect(letter).not.toContain('thoracic strain was caused')
  })

  it('does not say the client is still treating when the records document a discharge, and asks the attorney', () => {
    const { letter, sections } = build()
    expect(letter).not.toContain('continues to treat')
    expect(sections.gaps.map((g) => g.key)).toEqual(
      expect.arrayContaining(['conditions_not_attributed', 'treatment_status_conflicts_with_records']),
    )
    expect(sections.gaps.find((g) => g.key === 'conditions_not_attributed')?.detail).toContain('(er.pdf, p. 1)')
  })
})

describe('renderSuperDemand with a firm demand template', () => {
  const styled = (config: Record<string, unknown>, letterhead: ResolvedDemandStyle['letterhead'] = null): ResolvedDemandStyle => ({
    id: 'ds1',
    name: 'House style',
    config: normalizeStyleConfig(config),
    letterhead,
  })

  it('renders the default package unchanged when the template changes nothing', () => {
    expect(renderSuperDemand(context({ style: styled({}) }))).toBe(renderSuperDemand(context()))
  })

  it('puts the firm letterhead at the top instead of the ClearCaseIQ title', () => {
    const letter = renderSuperDemand(
      context({
        style: styled(
          { letterhead: 'firm', subtitle: 'Policy Limits Demand', confidentiality: false },
          { name: 'Counsel LLP', address: '1 Main St, Los Angeles, CA 90012', phone: '(213) 555-0100' },
        ),
      }),
    )
    expect(letter.split('\n').slice(0, 5)).toEqual(['COUNSEL LLP', '1 Main St, Los Angeles, CA 90012', '(213) 555-0100', 'Policy Limits Demand', ''])
    expect(letter).not.toContain(SUPER_DEMAND_TITLE)
    expect(letter).not.toContain('CONFIDENTIAL SETTLEMENT COMMUNICATION')
  })

  it('drops, reorders and renames sections, renumbering the headings', () => {
    const sections = normalizeStyleConfig({}).sections.map((s) =>
      s.key === 'executive_summary' ? { ...s, include: false } : s.key === 'facts' ? { ...s, heading: 'The Collision' } : s,
    )
    const facts = sections.find((s) => s.key === 'facts')!
    const reordered = [facts, ...sections.filter((s) => s.key !== 'facts')]
    const letter = renderSuperDemand(context({ style: styled({ sections: reordered }) }))
    expect(letter).toContain('\nI. THE COLLISION\n')
    expect(letter).toContain('\nII. INTRODUCTION\n')
    expect(letter).not.toContain('EXECUTIVE SUMMARY')
    // Future medical is left out when nothing is claimed; lost wages are claimed, so they stay.
    expect(letter).toMatch(/\n[IVX]+\. LOST WAGES AND EARNING CAPACITY\n/)
    expect(letter).toMatch(/\n[IVX]+\. ENCLOSURE INDEX\n/)
    expect(letter.trim().indexOf('ENCLOSURE INDEX')).toBeGreaterThan(letter.indexOf('RESERVATION OF RIGHTS'))
  })

  it('keeps a hidden damages section when the case claims those damages', () => {
    const hidden = normalizeStyleConfig({}).sections.map((s) =>
      s.key === 'wages' || s.key === 'future_medical' ? { ...s, include: false } : s,
    )
    const letter = renderSuperDemand(context({ style: styled({ sections: hidden }) }))
    expect(letter).toContain('LOST WAGES AND EARNING CAPACITY')
    expect(letter).not.toContain('FUTURE MEDICAL CARE')
  })

  it('adds the firm opening and closing with merge fields, and its response window', () => {
    const letter = renderSuperDemand(
      context({
        style: styled({
          openingText: 'We write on behalf of {{client_name}} regarding claim {{claim_number}} with {{carrier}}.',
          closingText: 'Please direct all communication to {{attorney_name}} at {{firm_name}} within {{response_days}} days. {{unknown}}',
          responseDays: 45,
        }),
      }),
    )
    expect(letter).toContain('We write on behalf of Maria Lopez regarding claim CLM-1 with Acme Mutual.')
    expect(letter).toContain('Please direct all communication to Jane Counsel at Counsel LLP within 45 days. {{unknown}}')
    expect(letter).toContain('45 days')
    expect(letter).not.toContain('thirty (30) days')
  })

  it('checks completeness against the template\u2019s own sections', () => {
    const sections = normalizeStyleConfig({}).sections.map((s) => (s.key === 'executive_summary' ? { ...s, include: false } : s))
    const ctx = context({ style: styled({ sections }) })
    const letter = renderSuperDemand(ctx)
    const intel = analyzeDemandIntelligence(ctx, { content: letter, currentVersion: 1 })
    const completeness = intel.qualityCheck.find((c) => c.key === 'completeness')!
    expect(completeness.items).toEqual([])
    expect(completeness.detail).toContain('All 16 sections')
    expect(intel.statementConfidence.find((s) => s.key === 'facts')!.section).toBe('III. Statement of Facts')
  })
})

describe('analyzeDemandIntelligence', () => {
  const letterFor = (ctx: SuperDemandContext) => ({ content: renderSuperDemand(ctx), currentVersion: 1, approvalChecklist: null })

  it('flags the treatment gap and the duplicate charge', () => {
    const ctx = context()
    const intel = analyzeDemandIntelligence(ctx, letterFor(ctx))
    expect(intel.weaknesses.some((w) => w.title.includes('gap in treatment'))).toBe(true)
    expect(intel.qualityCheck.find((c) => c.key === 'gaps')?.status).toBe('warn')
    expect(intel.qualityCheck.find((c) => c.key === 'duplicates')?.status).toBe('warn')
    expect(intel.qualityCheck.find((c) => c.key === 'completeness')?.status).not.toBe('fail')
  })

  it('reports valuation against the model range and the current offer', () => {
    const ctx = context()
    const intel = analyzeDemandIntelligence(ctx, letterFor(ctx))
    expect(intel.valuation.expected).toBe(35000)
    expect(intel.valuation.demand).toBe(50000)
    expect(intel.valuation.offerToDemand).toBe(0.3)
    expect(intel.valuation.position).toBe('in_range')
  })

  it('grades documented statements green and catches amounts not in the record', () => {
    const ctx = context()
    const intel = analyzeDemandIntelligence(ctx, {
      ...letterFor(ctx),
      content: `${letterFor(ctx).content}\nThe client also lost $99,999 in business income.`,
    })
    expect(intel.statementConfidence.find((s) => s.key === 'specials')?.level).toBe('green')
    const unsupported = intel.qualityCheck.find((c) => c.key === 'unsupported_assertions')
    expect(unsupported?.status).toBe('warn')
    expect(unsupported?.items?.join(' ')).toContain('$99999')
  })

  it('grades entered charges yellow until each cites a record page', () => {
    const unsourced: DemandCaseRecord = {
      ...caseRecord,
      damageItems: [
        caseRecord.damageItems![0],
        { category: 'medical', description: 'PT', amount: 900, provider: 'Rehab PT', incurredAt: '2026-06-20' },
      ],
    }
    const ctx = context({ caseRecord: unsourced })
    const specials = analyzeDemandIntelligence(ctx, letterFor(ctx)).statementConfidence.find((s) => s.key === 'specials')
    expect(specials?.level).toBe('yellow')
    expect(specials?.basis).toContain('1 of 2 charges cite a record page')
  })

  it('cites the exhibit and page on charges read from a document', () => {
    expect(renderSuperDemand(context())).toMatch(/\| City ER \| [^|]+ \| 2 \| \$8,000 \| Ex\. 3, p\. 2; Ex\. 3, p\. 3 \|/)
  })

  it('cites the record page behind each diagnosis', () => {
    expect(renderSuperDemand(context())).toContain('- Cervical strain (S13.4XXA) (Ex. 2, p. 1)')
  })

  it('lists each page-cited line with its passage as a source', () => {
    const ctx = context()
    const sources = analyzeDemandIntelligence(ctx, letterFor(ctx)).sources
    expect(sources.find((s) => s.ref === 'Ex. 2, p. 1')).toMatchObject({
      kind: 'visit',
      fileUrl: '/uploads/er.pdf',
      quote: 'Assessment: cervical strain S13.4XXA',
    })
    expect(sources.filter((s) => s.kind === 'exhibit').map((s) => s.ref)).toEqual(['Exhibit 1', 'Exhibit 2', 'Exhibit 3'])
  })

  it('flags page citations no reviewed record line backs', () => {
    const ctx = context()
    const pass = analyzeDemandIntelligence(ctx, letterFor(ctx)).qualityCheck.find((c) => c.key === 'pinpoint_citations')
    expect(pass?.status).toBe('pass')
    const typed = analyzeDemandIntelligence(ctx, {
      ...letterFor(ctx),
      content: `${letterFor(ctx).content}\nThe MRI confirmed a herniation (Ex. 2, p. 9). See also (Ex. 7, p. 1).`,
    }).qualityCheck.find((c) => c.key === 'pinpoint_citations')
    expect(typed?.status).toBe('fail')
    expect(typed?.items).toEqual([
      'Ex. 7, p. 1 cites an exhibit that is not enclosed',
      'Ex. 2, p. 9 is not the page any reviewed record line was read from',
    ])
  })

  it('warns a California demand claiming billed charges above what was paid or owed', () => {
    const billedRecord: DemandCaseRecord = {
      ...caseRecord,
      damageItems: [{ category: 'medical', description: 'ER visit', amount: 4000, provider: 'City ER', paidOrOwed: 2500 }],
    }
    const ctx = context({ caseRecord: billedRecord })
    const weakness = analyzeDemandIntelligence(ctx, letterFor(ctx)).weaknesses.find((w) => w.key === 'billed_vs_paid')
    expect(weakness?.title).toContain('$2,500 was paid or is owed')
    const switched = context({ caseRecord: { ...billedRecord, medicalSpecialsMeasure: 'paid_or_owed' } })
    expect(analyzeDemandIntelligence(switched, letterFor(switched)).weaknesses.some((w) => w.key === 'billed_vs_paid')).toBe(false)
  })

  it('states paid-or-owed specials with the billed figure beside each charge', () => {
    const record: DemandCaseRecord = {
      ...caseRecord,
      medicalSpecialsMeasure: 'paid_or_owed',
      damageItems: [{ category: 'medical', description: 'ER visit', amount: 2500, billed: 4000, paidOrOwed: 2500, provider: 'City ER' }],
    }
    const sections = buildDemandLetterSections({
      assessment,
      facts,
      targetAmount: 50000,
      recipient: { name: 'Sam Adjuster', address: 'Acme Mutual' },
      caseRecord: record,
    })
    const ctx = context({ sections, caseRecord: record })
    const letter = renderSuperDemand(ctx)
    expect(letter).toContain('| Provider | Dates of service | Charges | Billed | Paid or owed |')
    expect(letter).toMatch(/\| City ER \| [^|]* \| 1 \| \$4,000 \| \$2,500 \|/)
    expect(letter).toMatch(/\| Total \| +\| 1 \| \$4,000 \| \$2,500 \|/)
    const intel = analyzeDemandIntelligence(ctx, { ...letterFor(ctx), content: letter })
    expect(intel.qualityCheck.find((c) => c.key === 'unsupported_assertions')?.status).toBe('pass')
    expect(intel.qualityCheck.find((c) => c.key === 'reconciliation')?.status).toBe('pass')
  })

  it('scores a thin record as not ready', () => {
    const thin: DemandCaseRecord = { exhibits: [] }
    const sections = buildDemandLetterSections({ assessment, facts: {}, targetAmount: 10000, recipient: { name: 'A', address: 'B' }, caseRecord: thin })
    const ctx = context({ sections, caseRecord: thin, facts: {}, valuation: null, currentOffer: null })
    const intel = analyzeDemandIntelligence(ctx, letterFor(ctx))
    expect(intel.readiness.band).toBe('not_ready')
    expect(intel.statementConfidence.find((s) => s.key === 'liability')?.level).toBe('red')
  })
})

describe('approval gate', () => {
  it('is complete only when every item is signed on the current version', () => {
    const all = Object.fromEntries(APPROVAL_GATE_ITEMS.map((i) => [i.key, true]))
    const signed = JSON.stringify(updateApprovalGate(null, 3, all, 'Jane Counsel'))
    expect(summarizeApprovalGate(signed, 3).complete).toBe(true)
    expect(summarizeApprovalGate(signed, 3).items[0].checkedByName).toBe('Jane Counsel')

    const afterEdit = summarizeApprovalGate(signed, 4)
    expect(afterEdit.stale).toBe(true)
    expect(afterEdit.complete).toBe(false)
  })

  it('keeps earlier ticks on the same version', () => {
    const one = updateApprovalGate(null, 1, { facts_reviewed: true }, 'A')
    const two = updateApprovalGate(JSON.stringify(one), 1, { medical_reviewed: true }, 'B')
    const gate = summarizeApprovalGate(JSON.stringify(two), 1)
    expect(gate.items.filter((i) => i.checked).map((i) => i.key)).toEqual(['facts_reviewed', 'medical_reviewed'])
  })
})

describe('treatment gaps', () => {
  const d = (iso: string) => new Date(`${iso}T00:00:00Z`)

  it('measures a gap from the end of a course of care, not the day it started', () => {
    const visits = [
      { date: d('2026-05-06'), end: d('2026-05-06'), provider: 'Surgery Center' },
      { date: d('2026-05-20'), end: d('2026-08-26'), provider: 'Physical Therapy' },
      { date: d('2026-09-02'), end: d('2026-09-02'), provider: 'Orthopedics' },
    ]
    expect(treatmentGaps(visits)).toEqual([])
  })

  it('still reports a real stretch without care after the course ends', () => {
    const visits = [
      { date: d('2026-04-20'), end: d('2026-07-10'), provider: 'Physical Therapy' },
      { date: d('2026-06-18'), end: d('2026-06-18'), provider: 'Pain Management' },
      { date: d('2026-09-15'), end: d('2026-09-15'), provider: 'Pain Management' },
    ]
    expect(treatmentGaps(visits)).toEqual([{ from: d('2026-07-10'), to: d('2026-09-15'), days: 67 }])
  })
})

describe('dischargeFromCare', () => {
  const d = (id: string, date: string, text: string) => ({ id, kind: 'discharge', date, text, quote: text }) as any
  const end = new Date('2026-07-18T00:00:00Z')
  it('ignores a hospital discharge in the middle of treatment', () => {
    expect(dischargeFromCare([d('F8', '2026-02-16', 'The client was discharged from the hospital non-weight-bearing in a splint.')], end)).toBeNull()
  })
  it('ignores a discharge from an earlier episode of care, and keeps the one that ended this course', () => {
    const prior = d('F2', '2024-04-30', 'Discharged with low back pain resolved.')
    const final = d('F9', '2026-06-26', 'Discharged to home program; goals met.')
    expect(dischargeFromCare([prior], end)).toBeNull()
    expect(dischargeFromCare([prior, final], end)?.id).toBe('F9')
  })
})
