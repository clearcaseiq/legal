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
