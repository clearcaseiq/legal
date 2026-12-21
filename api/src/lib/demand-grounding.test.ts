import { describe, expect, it } from 'vitest'
import { groundingReport } from './demand-grounding'
import { EMPTY_BRIEF, type BriefFact, type EvidenceBrief } from './demand-evidence-brief'
import type { BriefDraft } from './demand-brief-draft'

const fact = (id: string, over: Partial<BriefFact>): BriefFact => ({
  id,
  kind: 'diagnosis',
  assertionType: 'professional_opinion',
  standing: 'treating_provider',
  attribution: 'Urgent care',
  date: '2026-07-03',
  text: 'Cervical strain diagnosed.',
  quote: 'Assessment: cervical strain',
  fileId: 'f1',
  fileName: 'urgent-care.pdf',
  category: 'medical_records',
  page: 1,
  exhibit: 1,
  verification: { quoteOnPage: true, numbersConsistent: true, polarityConsistent: true, semantic: 'supported' },
  status: 'verified',
  review: 'not_attorney_reviewed',
  conflicts: [],
  ...over,
})

const brief: EvidenceBrief = { ...EMPTY_BRIEF, semanticCheck: 'ok', facts: [fact('F1', {}), fact('F2', { kind: 'work_restriction', text: 'Off work one week.' })] }
const draft = (over: Partial<BriefDraft>): BriefDraft => ({ sections: {}, rejected: [], cited: ['F1'], uncited: 0, struck: [], omittedMaterial: [], ...over })
const record = {
  medical: {
    entries: [
      { provider: 'Valley Urgent Care', visitType: 'urgent_care', startDate: '2026-07-03', endDate: null, billedAmount: 410 },
      { provider: 'Riverbend Chiropractic', visitType: 'chiropractic', startDate: '2026-07-10', endDate: null },
    ],
  },
  damageItems: [{ category: 'medical', description: 'Urgent care visit', provider: 'Valley Urgent Care', amount: 410 }],
}

describe('grounding report', () => {
  it('turns a section with no evidence into Rose tasks and an attorney review, and names the unbilled provider', () => {
    const r = groundingReport({
      brief,
      briefDraft: draft({ status: { facts: 'drafted', liability: 'insufficient_evidence', medical: 'drafted', impact: 'insufficient_evidence', valuation: 'drafted' } }),
      briefFailed: false,
      files: [{ category: 'medical_records' }],
      caseRecord: record,
    })
    expect(r.brief).toBe('ok')
    expect(r.gaps.filter((g) => g.kind === 'missing_evidence' && g.section).map((g) => g.section)).toEqual(['liability', 'impact'])
    expect(r.tasks.map((t) => t.key)).toEqual(['attorney_review', 'police_report', 'impact_evidence', 'wage_verification', 'bills:riverbend_chiropractic'])
    expect(r.attorneyReview.required).toBe(true)
    expect(r.attorneyReview.reasons).toContain('No verified document supports the liability analysis.')
  })

  it('reports a section the model could not draft as our failure, not as work for the team', () => {
    const r = groundingReport({
      brief,
      briefDraft: draft({ status: { medical: 'model_failure' }, rejected: [{ section: 'medical', reason: 'overstated severity: x', sentence: 'y' }] }),
      briefFailed: false,
      files: [{ category: 'medical_records' }, { category: 'police_report' }, { category: 'wage_verification' }],
      caseRecord: { ...record, medical: { entries: [record.medical.entries[0]] } },
    })
    expect(r.gaps.map((g) => g.kind)).toEqual(['model_failure'])
    expect(r.gaps[0].detail).toContain('overstated severity')
    expect(r.tasks.map((t) => t.key)).toEqual(['attorney_review'])
  })

  describe('bill requests', () => {
    const providers = ['Westside Community Hospital Emergency Department', 'Harbor Family Medicine', 'Sunset Physical Therapy', 'Pacific Imaging Center']
    const unledgered = { medical: { entries: providers.map((provider) => ({ provider, visitType: 'follow_up', startDate: '2026-10-01', endDate: null, billedAmount: null })) }, damageItems: [] }
    const combinedBill =
      'Itemized Medical Billing Summary. Charges as billed by each provider. Westside Community Hospital Emergency Department (fictional) Emergency department visit $2,140.00. ' +
      'Harbor Family Medicine (fictional) New patient office visit (CPT 99203) $285.00. Sunset Physical Therapy (fictional) PT evaluation $210.00. Pacific Imaging Center (fictional) MRI, cervical spine $1,650.00.'
    const billKeys = (files: Array<{ category?: string; subcategory?: string; ocrText?: string | null }>, caseRecord: any = unledgered) =>
      groundingReport({ brief, briefDraft: draft({ status: { medical: 'drafted' } }), briefFailed: false, files: [{ category: 'police_report' }, { category: 'wage_verification' }, ...files], caseRecord })
        .tasks.map((t) => t.key)
        .filter((k) => k.startsWith('bills:'))

    it('does not request bills from providers an itemized bill on file already names, with no ledger rows (CCIQ-ZYXR84)', () => {
      expect(billKeys([{ category: 'bills', ocrText: combinedBill }])).toEqual([])
    })

    it('reads a medical bill filed under another category', () => {
      expect(billKeys([{ category: 'correspondence', subcategory: 'medical_bill', ocrText: combinedBill }])).toEqual([])
    })

    it('still requests bills from a provider the bills on file do not name', () => {
      const partial = combinedBill.replace(/Pacific Imaging Center \(fictional\) MRI, cervical spine \$1,650\.00\./, '')
      expect(billKeys([{ category: 'bills', ocrText: partial }])).toEqual(['bills:pacific_imaging_center'])
    })

    it('still requests every bill when the bill on file could not be read', () => {
      expect(billKeys([{ category: 'bills', ocrText: null }])).toHaveLength(4)
    })

    it('does not count a provider named only in medical records, or only as part of another name', () => {
      expect(billKeys([{ category: 'medical_records', ocrText: combinedBill }])).toHaveLength(4)
      const record = { medical: { entries: [{ provider: 'Harbor Family', visitType: 'follow_up', startDate: '2026-10-01', endDate: null }] }, damageItems: [] }
      expect(billKeys([{ category: 'bills', ocrText: 'Harbor Family Medicine Group statement $285.00' }], record)).toEqual([])
      expect(billKeys([{ category: 'bills', ocrText: 'Harborview Family Medicine statement $285.00' }], record)).toEqual(['bills:harbor_family'])
    })
  })

  it('raises no evidence task when the brief itself failed', () => {
    const r = groundingReport({ brief: { ...EMPTY_BRIEF, semanticCheck: 'failed' }, briefDraft: null, briefFailed: true, files: [], caseRecord: {} })
    expect(r.brief).toBe('model_failure')
    expect(r.gaps.map((g) => g.kind)).toEqual(['model_failure'])
    expect(r.tasks.map((t) => t.key)).toEqual(['attorney_review'])
  })

  it('requires review when sentences were struck or material facts go unargued, and not otherwise', () => {
    const files = [{ category: 'medical_records' }, { category: 'police_report' }, { category: 'wage_verification' }]
    const caseRecord = { ...record, medical: { entries: [record.medical.entries[0]] } }
    const clean = groundingReport({ brief, briefDraft: draft({ status: { medical: 'drafted' } }), briefFailed: false, files, caseRecord })
    expect(clean.attorneyReview).toEqual({ required: false, reasons: [] })
    expect(clean.tasks).toEqual([])
    const struck = groundingReport({
      brief,
      briefDraft: draft({
        status: { medical: 'partial' },
        struck: [{ section: 'medical', sentence: 'Surgery was performed.', reason: 'future as completed: only recommended', by: 'verifier' }],
        omittedMaterial: [{ id: 'F9', kind: 'causation_opinion', text: 'Injuries consistent with the collision.' }],
      }),
      briefFailed: false,
      files,
      caseRecord,
    })
    expect(struck.attorneyReview.required).toBe(true)
    expect(struck.attorneyReview.reasons.join(' ')).toContain('future as completed')
    expect(struck.attorneyReview.reasons.join(' ')).toContain('Injuries consistent with the collision.')
  })
})
