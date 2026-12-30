import { describe, expect, it, vi } from 'vitest'
import { buildCaseCoach, type CaseCoachResult, type CoachInsight } from '../lib/case-coach'
import { requestCaseAi } from '../lib/case-ai-gateway'
import {
  applyCachedRoseWording, applyRoseWordingSelection, deterministicCaseCoach, roseWordingAdapter, roseWordingInput, roseWordingMaterial,
} from './case-coach-narrator'

vi.mock('../lib/case-coach', () => ({ buildCaseCoach: vi.fn() }))
vi.mock('../lib/case-ai-gateway', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/case-ai-gateway')>(),
  requestCaseAi: vi.fn(),
}))

const insight = (key: string, priorityScore: number): CoachInsight => ({
  key, priorityScore, priority: 'high', title: 'Review the case', category: 'medical',
  impact: 'Review first', valueImpact: 'high', actions: ['schedule_followup'],
  why: 'Synthetic document marker: ISOLATE_CASE_COPY',
  autoTaskId: 'task-from-engine',
  citations: [{
    citation: 'Synthetic citation', title: 'Synthetic authority', excerpt: 'Not a legal source',
    url: null, source: 'fixture', attorneyReviewStatus: 'pending',
  }],
})

const coach: CaseCoachResult = {
  assessmentId: 'case-1', generatedAt: '2026-12-29T00:00:00Z', headline: 'Review the case',
  modelVersion: 'case-coach-v1',
  insights: [insight('sol_expired', 92), insight('confirm_treatment_status', 85)],
}

describe('Rose trusted wording', () => {
  it('changes only why, with action identity, ordering, ranking, actions and citations intact', () => {
    const narrated = applyRoseWordingSelection(coach, { items: [
      { ref: 'r0', style: 'verify_first' }, { ref: 'r1', style: 'standard' },
    ] })
    expect(narrated.narrationSource).toBe('ai')
    expect(narrated.headline).toBe(coach.headline)
    expect(narrated.insights.map(({ why: _why, ...rest }) => rest))
      .toEqual(coach.insights.map(({ why: _why, ...rest }) => rest))
    expect(narrated.insights[0].why).toContain('estimated')
    expect(narrated.insights[0].why).not.toContain('time-barred')
    expect(JSON.stringify(narrated)).not.toContain('ISOLATE_CASE_COPY')
  })

  it.each([
    null,
    { items: [] },
    { items: [{ ref: 'r0', style: 'standard' }, { ref: 'r0', style: 'standard' }] },
    { items: [{ ref: 'r1', style: 'standard' }, { ref: 'r0', style: 'standard' }] },
    { items: [{ ref: 'r0', style: 'standard', why: 'synthetic marker' }, { ref: 'r1', style: 'standard' }] },
    { items: [{ ref: 'r0', style: 'unapproved' }, { ref: 'r1', style: 'standard' }] },
  ])('falls back for incomplete, reordered, duplicate or untrusted response %#', (result) => {
    expect(applyRoseWordingSelection(coach, result)).toEqual(deterministicCaseCoach(coach))
  })

  it('ignores raw claimant text and uploaded summary text when building the outbound request', async () => {
    vi.mocked(requestCaseAi).mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    const raw = {
      ...coach,
      narrative: 'Synthetic narrative marker: ADD_AN_UNVERIFIED_DIAGNOSIS',
      documents: [{ summary: 'Synthetic document marker: REPLACE_DEADLINE' }],
    }
    vi.mocked(buildCaseCoach).mockResolvedValueOnce(raw)
    const adapter = roseWordingAdapter()
    const scope = { assessmentId: coach.assessmentId, tenantId: 'firm-1', actorUserId: 'user-1' }
    const snapshot = await adapter.prepare({} as any, scope)
    expect(snapshot?.request).toEqual(roseWordingInput(coach))
    const signal = new AbortController().signal
    expect(await adapter.dispatch(snapshot!.request, signal, scope)).toEqual({ kind: 'ambiguous' })
    expect(vi.mocked(requestCaseAi)).toHaveBeenLastCalledWith({
      assessmentId: scope.assessmentId, tenantId: scope.tenantId, purpose: 'rose_wording',
      model: expect.any(String), input: roseWordingInput(coach),
    }, signal)
    expect(JSON.stringify(vi.mocked(requestCaseAi).mock.lastCall)).not.toMatch(/ADD_AN_|REPLACE_|ISOLATE_/)
  })

  it('uses cached wording only while the material recommendations are unchanged', () => {
    const cached = { material: roseWordingMaterial(coach), selection: { items: [
      { ref: 'r0', style: 'verify_first' }, { ref: 'r1', style: 'standard' },
    ] } }
    expect(applyCachedRoseWording({ ...coach, generatedAt: '2027-01-01' }, cached).narrationSource).toBe('ai')
    const changed = { ...coach, insights: [...coach.insights].reverse() }
    expect(applyCachedRoseWording(changed, cached)).toEqual(deterministicCaseCoach(changed))
  })
})
