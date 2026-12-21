/**
 * Regression tests for the demand-quality work (P0 factual accuracy, P1
 * narrative and financial quality). Mocked throughout: no model is called.
 * Each guard is tested with a sentence it must refuse and a negative control
 * it must let through, so a check cannot pass by refusing everything.
 */
import { describe, expect, it } from 'vitest'
import { buildDemandLetterSections, EMPTY_TREATMENT_LEDGER, type DemandCaseRecord } from './demand-letter'
import { buildBriefPrompt, quoteIsOn, verifyProposals } from './demand-evidence-brief'
import { buildBriefDraftPrompt, checkBriefSection, type BriefDraftContext } from './demand-brief-draft'
import { SYNTHETIC_BANNER, renderSuperDemand, type SuperDemandContext } from './super-demand'
import { groundingReport } from './demand-grounding'
import { mergeEvidenceIntoFacts } from './case-recalculation'
import { page, straightforward, surgery } from './demand-scenarios.fixture'

const ctx: BriefDraftContext = {
  assessmentId: 'a1',
  clientName: 'Sam Claimant-Test',
  defendantName: 'Lee Defendant-Test',
  carrierName: 'Example Mutual',
  claimType: 'auto',
  incidentDate: '2026-04-02',
  caseFigures: [],
}
const failures = (key: Parameters<typeof checkBriefSection>[0], text: string, brief = straightforward.brief) =>
  checkBriefSection(key, text, brief, ctx).failures.map((f) => f.reason)
const pad = (s: string) => `${s} The record is set out in the enclosed exhibits and speaks for itself on each of these points.`

// ---------------------------------------------------------------------------
// Evidence brief: mechanical verification
// ---------------------------------------------------------------------------
describe('evidence brief verification', () => {
  const policePage = page('f-police', 'police_report', 'Driver 1 stated: "I looked down at my phone for a second." Witness: Vehicle 1 did not appear to brake.')
  const journal = page('f-journal', 'client_journal', 'Still off work. Missed my Sunday hike group for the second week. Turning my head still hurts, so I avoid the freeway.')
  const wages = page('f-wages', 'wage_verification', 'Total wages lost: 68 hours x $42.00 = $2,856.00')
  const propose = (facts: any[], pages = [policePage, journal, wages]) => verifyProposals({ facts }, pages, [])

  it('finds a quote whether the model used single or double quotation marks', () => {
    expect(quoteIsOn(`Driver 1 stated: 'I looked down at my phone for a second.'`, policePage.text)).toBe(true)
    expect(quoteIsOn(`Driver 1 stated: \u201CI looked down at my phone for a second.\u201D`, policePage.text)).toBe(true)
    expect(quoteIsOn(`Driver 1 stated: 'I was not on my phone.'`, policePage.text)).toBe(false)
  })

  it('keeps an admission quoted with different quotation marks', () => {
    const { facts, dropped } = propose([{ doc: 'D1', page: 1, kind: 'defendant_admission', text: 'Driver 1 told the officer that the driver looked down at a phone.', quote: `Driver 1 stated: 'I looked down at my phone for a second.'` }])
    expect(dropped).toEqual([])
    expect(facts[0]).toMatchObject({ kind: 'defendant_admission', standing: 'admission' })
  })

  it('refuses a statement that adds a cause the quote does not give', () => {
    const { facts, dropped } = propose([{ doc: 'D2', page: 1, kind: 'client_reported_impact', text: 'The client missed a hike group due to being off work.', quote: 'Still off work. Missed my Sunday hike group for the second week.' }])
    expect(facts).toEqual([])
    expect(dropped[0].reason).toMatch(/cause/)
  })

  it('keeps a causal statement the quote itself makes (negative control)', () => {
    const { facts } = propose([
      { doc: 'D2', page: 1, kind: 'client_reported_impact', text: 'The client reported avoiding the freeway because turning the head still hurts.', quote: 'Turning my head still hurts, so I avoid the freeway.' },
      { doc: 'D3', page: 1, kind: 'wage_calculation', text: 'The employer recorded 68 hours lost at $42.00, resulting in $2,856.00.', quote: 'Total wages lost: 68 hours x $42.00 = $2,856.00' },
    ])
    expect(facts.map((f) => f.kind)).toEqual(['client_reported_impact', 'wage_calculation'])
  })

  it('refuses a statement that drops the source\u2019s qualifier', () => {
    const { facts, dropped } = propose([{ doc: 'D1', page: 1, kind: 'witness_account', text: 'The witness stated that Vehicle 1 did not brake.', quote: 'Vehicle 1 did not appear to brake' }])
    expect(facts).toEqual([])
    expect(dropped[0].reason).toMatch(/qualifier/)
  })

  it('asks the extractor for every statement by the at-fault party and every kind of measure', () => {
    const prompt = buildBriefPrompt([policePage])
    expect(prompt).toMatch(/every statement attributed to the at-fault party/i)
    expect(prompt).toMatch(/each kind of measure/i)
    expect(prompt).toMatch(/quotation marks exactly as printed/i)
    expect(prompt).toMatch(/never add a cause/i)
  })
})

// ---------------------------------------------------------------------------
// Drafted sections: sentence-level guard
// ---------------------------------------------------------------------------
describe('sentence guard', () => {
  it('refuses a witness observation stripped of its qualifier', () => {
    expect(failures('liability', pad('Pat Onlooker saw that Unit 2 did not slow down before the stop sign [F4].'))).toContainEqual(expect.stringMatching(/qualifier "appear"/))
    expect(failures('liability', pad('Pat Onlooker stated that Unit 2 did not appear to slow down before the stop sign [F4].'))).toEqual([])
  })

  it('refuses a witness account stated as established fact', () => {
    expect(failures('liability', pad('Unit 2 did not appear to slow down before the stop sign [F4].'))).toContainEqual(expect.stringMatching(/witness account stated as established fact/))
  })

  it('refuses a citation presented as proof of what it charges', () => {
    expect(failures('liability', pad('The citation issued to Unit 2 establishes that Unit 2 failed to stop at the stop sign [F2].'))).toContainEqual(expect.stringMatching(/citation/))
    expect(failures('liability', pad('The officer cited Unit 2 for failing to stop at a stop sign [F2].'))).toEqual([])
  })

  it('refuses a provider discharge called a discharge from care', () => {
    expect(failures('medical', pad('The client was discharged from care on May 29, 2026 [F13].'))).toContainEqual(expect.stringMatching(/provider discharge/))
    expect(failures('medical', pad('The chiropractor discharged the client to a home program on May 29, 2026 [F13].'))).toEqual([])
    expect(failures('medical', pad('The orthopedist discharged the client from care on June 16, 2026, with no further treatment anticipated [F15].'))).toEqual([])
  })

  it('refuses a sentence that puts events from different dates under one date', () => {
    expect(failures('medical', pad('By June 1, 2026, the numbness had resolved and the orthopedist discharged the client from care [F14][F15].'))).toContainEqual(expect.stringMatching(/different dates/))
    expect(failures('medical', pad('The numbness had resolved by June 1, 2026 [F14]. The orthopedist discharged the client from care on June 16, 2026 [F15].'))).toEqual([])
  })

  it('refuses a causal link the client\u2019s record does not draw', () => {
    expect(failures('impact', pad('The client recorded being unable to pick up a toddler because of the back injury [F17].'))).toContainEqual(expect.stringMatching(/causal link/))
    expect(failures('impact', pad('The client recorded being unable to pick up a toddler [F17].'))).toEqual([])
  })

  it('reads an admission in single quotation marks as a quotation, and still checks its words', () => {
    expect(failures('liability', pad('Unit 2 told the officer, \u2018I never saw the stop sign, the tree was in the way\u2019 [F3].'))).toEqual([])
    expect(failures('liability', pad(`Unit 2 told the officer, 'I never saw the stop sign, the tree was in the way' [F3].`))).toEqual([])
    expect(failures('liability', pad(`Unit 2 told the officer, 'I saw the sign but didn't stop' [F3].`))).toContainEqual('quotation not in a cited fact')
  })

  it('keeps each fact in the section that owns it', () => {
    expect(failures('facts', pad('The orthopedist later ordered a lumbar MRI [F11].'))).toContainEqual(expect.stringMatching(/medical treatment section/))
    expect(failures('facts', pad('Urgent care diagnosed a lumbar strain the same day [F6].'))).toEqual([])
    // Hours missed belong to the impact; the dollar figures are kept out by the dollar-amount rule.
    expect(failures('impact', pad('The employer recorded 40 hours lost [F18].'))).toEqual([])
    expect(failures('impact', pad('The employer recorded 40 hours lost at $30.00 per hour [F18].'))).toContainEqual('dollar amount')
  })

  it('gives the drafter the clinical timeline and a narrative plan', () => {
    const prompt = buildBriefDraftPrompt(straightforward.brief, { ...ctx, clinicalTimeline: undefined }, [], ['facts', 'medical'])
    expect(prompt).toMatch(/NARRATIVE PLAN/)
    expect(prompt).toMatch(/collision mechanism/i)
    const withTimeline = buildBriefDraftPrompt(straightforward.brief, { ...ctx, visits: straightforward.visits }, [], ['medical'])
    expect(withTimeline).toMatch(/CLINICAL TIMELINE/)
    expect(withTimeline).toMatch(/F13 .*provider discharge/i)
    expect(withTimeline).toMatch(/F15 .*final discharge from care/i)
  })
})

// ---------------------------------------------------------------------------
// The letter
// ---------------------------------------------------------------------------
const assessment = { venueState: 'CA', venueCounty: 'Los Angeles', claimType: 'auto' }
const facts = { incident: { date: '2026-04-02' }, injuries: ['back pain'] }
const exhibits = [
  { number: 1, section: 'liability' as const, label: 'Police / incident report (police.pdf)', fileId: 'f-police' },
  { number: 3, section: 'treatment' as const, label: 'Medical records (uc.pdf)', fileId: 'f-uc' },
  { number: 4, section: 'treatment' as const, label: 'Medical records (chiro.pdf)', fileId: 'f-chiro' },
  { number: 5, section: 'treatment' as const, label: 'Medical records (ortho.pdf)', fileId: 'f-ortho' },
  { number: 6, section: 'bills' as const, label: 'Medical bill (bills.pdf)', fileId: 'f-bills' },
  { number: 8, section: 'wages' as const, label: 'Wage-loss documentation (wages.pdf)', fileId: 'f-wages' },
]
const SHIFTS = 'Rate of pay: $30.00 per hour. Full shifts missed (8 hours each): 04/03/2026, 04/06/2026, 04/07/2026. Hours: 24. Partial absences for therapy (2 hours each): 04/09/2026, 04/13/2026, 04/16/2026, 04/20/2026, 04/23/2026, 04/27/2026, 04/30/2026, 05/04/2026. Hours: 16. Total hours lost: 40 Total wages lost: 40 hours x $30.00 = $1,200.00'

function record(over: Partial<DemandCaseRecord> = {}): DemandCaseRecord {
  return {
    clientName: 'Sam Claimant-Test',
    attorney: { name: 'Example Counsel', firmName: 'Example Law (fictional)' },
    claim: { carrierName: 'Example Mutual', claimNumber: 'CLM-T1', adjusterName: 'Alex Adjuster' },
    liability: { defendantName: 'Lee Defendant-Test', policeReportStatus: 'received', citationIssuedTo: 'defendant', comparativeNegPct: 0 },
    medical: { entries: straightforward.visits.map((v) => ({ provider: v.provider, visitType: v.visitType, startDate: v.date, endDate: null, sourceFileId: v.sourceFileId, sourcePage: 1 })) },
    damageItems: [
      { category: 'medical', description: 'Urgent care', amount: 900, billed: 900, provider: 'Lakeside Urgent Care', incurredAt: '2026-04-02', sourceFileId: 'f-bills', sourcePage: 1, paidAmount: 600, adjustedAmount: 250 },
      { category: 'medical', description: 'Chiropractic', amount: 1600, billed: 1600, provider: 'Northgate Chiropractic', incurredAt: '2026-04-06', sourceFileId: 'f-bills', sourcePage: 1 },
      { category: 'lost_wages', description: '40 hours', amount: 1200, sourceFileId: 'f-wages', sourcePage: 1 },
    ],
    exhibits,
    ...over,
  }
}

function letter(over: Partial<SuperDemandContext> = {}, rec: DemandCaseRecord = record()) {
  const sections = buildDemandLetterSections({ assessment, facts, targetAmount: 40000, recipient: { name: 'Alex Adjuster', address: 'Example Mutual' }, caseRecord: rec })
  return renderSuperDemand({
    sections,
    caseRecord: rec,
    facts,
    assessment,
    ledger: EMPTY_TREATMENT_LEDGER,
    brief: straightforward.brief,
    sourceFiles: [{ id: 'f-wages', category: 'wage_verification', ocrText: SHIFTS }],
    letterDate: new Date('2026-07-01T12:00:00Z'),
    ...over,
  })
}
const section = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from) + 1))

describe('Super Demand letter', () => {
  it('names the provider and date of the final discharge in the summary', () => {
    const summary = section(letter(), 'EXECUTIVE SUMMARY', 'STATEMENT OF FACTS')
    expect(summary).toContain('Discharged from care by Bayview Orthopedics on June 16, 2026 (Ex. 5, p. 1).')
  })

  it('claims no discharge from care when the records document none (surgery: hospital discharge only)', () => {
    const rec = record({ medical: { entries: surgery.visits.map((v) => ({ provider: v.provider, visitType: v.visitType, startDate: v.date, endDate: null, sourceFileId: v.sourceFileId, sourcePage: 1 })) } })
    const out = letter({ brief: surgery.brief }, rec)
    expect(section(out, 'EXECUTIVE SUMMARY', 'STATEMENT OF FACTS')).not.toMatch(/Discharged from care/)
    expect(out).toMatch(/Maximum medical improvement/)
  })

  it('sets out the course of care with provider and final discharges told apart', () => {
    const medical = section(letter(), 'MEDICAL TREATMENT', 'MEDICAL SPECIALS')
    expect(medical).toContain('Course of care:')
    expect(medical).toMatch(/\| May 29, 2026 \| Discharged by provider \| Northgate Chiropractic \|/)
    expect(medical).toMatch(/\| Jun 1, 2026 \| Symptom resolved \(by this date\) \| Bayview Orthopedics \|/)
    expect(medical).toMatch(/\| Jun 16, 2026 \| Final discharge from care \| Bayview Orthopedics \|/)
  })

  it('does not present one provider\u2019s discharge as the prognosis', () => {
    const future = section(letter(), 'FUTURE MEDICAL CARE', 'LOST WAGES')
    expect(future).not.toMatch(/chiropractor discharged/)
    expect(future).toMatch(/orthopedist discharged the client from care/)
  })

  it('adds dated measures the records print but the brief missed, verbatim, and never dates one by guesswork', () => {
    const chiro = { id: 'f-chiro', category: 'medical_records', originalName: 'chiro.pdf', ocrText: 'Re-evaluation 05/01/2026: Oswestry Disability Index 30%. Oswestry Disability Index 42%. Lumbar flexion 58 degrees.' }
    const medical = section(letter({ sourceFiles: [{ id: 'f-wages', category: 'wage_verification', ocrText: SHIFTS }, chiro] }), 'MEDICAL TREATMENT', 'MEDICAL SPECIALS')
    expect(medical).toContain('| Disability index | May 1, 2026 | \u201CRe-evaluation 05/01/2026: Oswestry Disability Index 30%\u201D | Ex. 4, p. 1 |')
    expect(medical).not.toMatch(/Disability Index 42%/)
  })

  it('shows objective measures as a progression by kind of measure', () => {
    const medical = section(letter(), 'MEDICAL TREATMENT', 'MEDICAL SPECIALS')
    expect(medical).toMatch(/\| Measure \| Date \| Documented finding \| Source \|/)
    expect(medical).toMatch(/\| Range of motion \| Apr 6, 2026 \| Lumbar flexion measured 40 degrees/)
    expect(medical).toMatch(/\| Range of motion \| May 29, 2026 \| Lumbar flexion measured 58 degrees/)
  })

  it('separates billed, paid, adjusted and outstanding where the ledger documents them', () => {
    const specials = section(letter(), 'MEDICAL SPECIALS', 'LOST WAGES')
    expect(specials).toMatch(/\| Provider \| Dates of service \| Charges \| Billed \| Paid \| Adjusted \| Outstanding \| Source \|/)
    expect(specials).toMatch(/\| Lakeside Urgent Care \| Apr 2, 2026 \| 1 \| \$900 \| \$600 \| \$250 \| \$50 \| Ex\. 6, p\. 1 \|/)
    expect(specials).toMatch(/\| Northgate Chiropractic \| Apr 6, 2026 \| 1 \| \$1,600 \| not documented \| not documented \| not documented \|/)
  })

  it('adds no payment columns when the ledger documents no payments (negative control)', () => {
    const rec = record({ damageItems: record().damageItems!.map(({ paidAmount: _p, adjustedAmount: _a, ...i }: any) => i) })
    const specials = section(letter({}, rec), 'MEDICAL SPECIALS', 'LOST WAGES')
    expect(specials).not.toMatch(/\| Paid \|/)
  })

  it('invents no provider rows when the ledger has no medical lines', () => {
    const rec = record({ damageItems: [{ category: 'lost_wages', description: '40 hours', amount: 1200 }] })
    const specials = section(letter({}, rec), 'MEDICAL SPECIALS', 'LOST WAGES')
    expect(specials).not.toMatch(/\| Provider \|/)
    expect(specials).not.toMatch(/Northgate|Lakeside/)
  })

  it('shows the wage loss from the employer\u2019s rate, shifts and hours when they reconcile', () => {
    const wages = section(letter(), 'LOST WAGES', 'OTHER ECONOMIC')
    expect(wages).toMatch(/\| Full shifts missed \| 3 \| 8 \| 24 \|/)
    expect(wages).toMatch(/\| Partial absences for therapy \| 8 \| 2 \| 16 \|/)
    expect(wages).toContain('40 hours \u00d7 $30.00 per hour = $1,200.00 (Ex. 8, p. 1).')
  })

  it('shows no wage arithmetic that does not reach the amount claimed (negative control)', () => {
    const rec = record({ damageItems: [...record().damageItems!.filter((i) => i.category !== 'lost_wages'), { category: 'lost_wages', description: 'claimed', amount: 2000 }] })
    expect(section(letter({}, rec), 'LOST WAGES', 'OTHER ECONOMIC')).not.toMatch(/per hour =/)
  })

  it('marks a synthetic case at the top and bottom of the letter', () => {
    const out = letter({ sourceFiles: [{ id: 'f-x', category: 'police_report', ocrText: 'SYNTHETIC TEST DATA - fictional person, events and records.' }] })
    expect(out.split('\n')[0]).toBe(SYNTHETIC_BANNER)
    expect(out.trim().split('\n').pop()).toBe(SYNTHETIC_BANNER)
    expect(letter()).not.toContain(SYNTHETIC_BANNER)
  })
})

// ---------------------------------------------------------------------------
// Internal flags for the attorney (never in the letter)
// ---------------------------------------------------------------------------
describe('grounding report', () => {
  const base = { brief: straightforward.brief, briefDraft: { sections: {}, rejected: [], cited: [], uncited: 0 }, briefFailed: false, files: [], caseRecord: record() }

  it('asks for attorney review of material evidence the letter leaves out', () => {
    const report = groundingReport({ ...base, letter: 'The officer cited Unit 2 (Ex. 1, p. 1).', pages: straightforward.pages })
    expect(report.attorneyReview.required).toBe(true)
    expect(report.attorneyReview.reasons.join('\n')).toMatch(/Material evidence not in the letter: .*admission/i)
    expect(report.materialCoverage?.omitted.some((o) => o.factId === 'F3')).toBe(true)
  })

  it('flags a paid amount that is an estimate, not a document', () => {
    const report = groundingReport({ ...base, facts: { damages: { med_charges: 2500, med_paid: 2000, med_paid_basis: 'estimated_from_charges' } } })
    expect(report.attorneyReview.reasons.join('\n')).toMatch(/\$2,000\b.*estimate.*not a documented payment/i)
  })

  it('flags medical specials with no reconciled ledger behind them', () => {
    const report = groundingReport({ ...base, caseRecord: record({ damageItems: [] }), facts: { damages: { med_charges: 12255 } } })
    expect(report.attorneyReview.reasons.join('\n')).toMatch(/\$12,255.*not reconciled/i)
  })
})

describe('medical paid provenance', () => {
  const bill = { id: 'b1', originalName: 'bill.pdf', category: 'bills', ocrText: 'Total billed: $1,000.00', extractedData: [{ totalAmount: 1000 }] }

  it('labels a paid figure derived from charges as an estimate and keeps the stored value', () => {
    const damages = mergeEvidenceIntoFacts({ damages: {} }, [bill]).damages as any
    expect(damages.med_paid).toBe(800)
    expect(damages.med_paid_basis).toBe('estimated_from_charges')
  })

  it('labels the client\u2019s own figure as self-reported', () => {
    const damages = mergeEvidenceIntoFacts({ damages: { med_paid: 500, intake_med_paid: 500 } }, []).damages as any
    expect(damages.med_paid_basis).toBe('self_reported')
  })

  it('labels no basis when there is no paid figure', () => {
    expect((mergeEvidenceIntoFacts({ damages: {} }, []).damages as any).med_paid_basis).toBe('none')
  })
})
