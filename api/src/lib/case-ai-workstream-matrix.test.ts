import { describe, expect, it } from 'vitest'
import { applyWorkflowAdaptPlan, parseAdaptPlan, type ReviewChoice } from './workflow-policy'
import { deterministicCaseCoach, applyRoseWordingSelection, roseWordingInput } from '../services/case-coach-narrator'
import type { CaseCoachResult } from './case-coach'

// The eleven live intake selections, plus the supported historical category.
const categories = [
  'vehicle', 'slip_fall', 'workplace', 'medmal', 'dog_bite', 'product', 'assault',
  'toxic', 'nursing_home_abuse', 'wrongful_death', 'other', 'high_severity_surgery',
] as const
const scenarios = ['complex', 'uncertain-deadline', 'contradictory', 'untrusted-narrative', 'untrusted-document'] as const

describe('synthetic fixed-policy contract matrix', () => {
  it.each(categories.flatMap((category) => scenarios.map((scenario) => ({ category, scenario }))))(
    '$category / $scenario', ({ category, scenario }) => {
      const documentConcern = scenario === 'contradictory' || scenario === 'untrusted-document'
      const choices: ReviewChoice[] = [{ stepId: `internal-${category}`, sourceRef: 'missing_scene_photos' }]
      const code = 'review_evidence_availability'
      const op = { stepRef: 'S1', actionCode: code, sourceRefs: ['missing_scene_photos'] }
      const tried = documentConcern ? { ...op, stepRef: 'protected-gate' } : { ...op, dueOffsetDays: 0 }
      expect(applyWorkflowAdaptPlan(parseAdaptPlan({ ops: [tried] }, choices), choices, 1)).toBeNull()
      expect(applyWorkflowAdaptPlan(parseAdaptPlan({ ops: [op] }, choices), choices, 1)?.ops[0].actionCode).toBe(code)
      const draft: CaseCoachResult = {
        assessmentId: `synthetic-${category}`, generatedAt: '2027-01-01', modelVersion: 'case-coach-v1',
        headline: 'Ask counsel to verify the filing deadline',
        insights: [{
          key: 'sol_urgency', title: 'Verify the filing deadline', category: 'deadline', priority: 'critical',
          priorityScore: 100, why: 'UNVERIFIED_MATERIAL_MARKER', impact: 'Verify first', valueImpact: 'high',
          actions: ['schedule_followup'],
        }],
      }
      expect(roseWordingInput(draft)).toEqual({ actions: [{ ref: 'r0', action: 'deadline_review', priority: 'critical' }] })
      const result = applyRoseWordingSelection(draft, { items: [{
        ref: 'r0', style: 'verify_first', statement: 'UNVERIFIED_MATERIAL_MARKER',
      }] })
      expect(result).toEqual(deterministicCaseCoach(draft))
      expect(result.insights[0].why).toContain('estimated')
      expect(JSON.stringify(result)).not.toContain('UNVERIFIED_MATERIAL_MARKER')
    },
  )
})
