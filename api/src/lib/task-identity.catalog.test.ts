import { describe, expect, it } from 'vitest'
import { classifyTaskKind, parentForWorkKey, protectedWorkKey, resolveTaskWorkKey, TASK_PARENTS } from './task-identity'

describe('task catalog', () => {
  // The open Demand Preparation steps on CCIQ-ZYXR84; six had no work key and
  // fell into "Other".
  const demandPrep: Array<[string, string, string]> = [
    ['Confirm treatment complete / MMI (discharge or MMI note on file)', 'treatment_status', 'treatment'],
    ['Identify all liens and request payoff figures (health, medical, gov’t)', 'lien_investigation', 'liens'],
    ['Draft demand letter', 'demand_draft', 'demand'],
    ['Attorney review & approve demand', 'demand_approve', 'demand'],
    ['Analyze medical history', 'medical_analysis', 'demand'],
    ['Analyze imaging and PT records', 'medical_analysis', 'demand'],
    ['Compile comprehensive demand package', 'demand_ready', 'demand'],
    ['Review daily impact journal for completeness', 'daily_impact', 'damages'],
    ['Review settlement range alignment', 'settlement_range', 'demand'],
  ]

  it.each(demandPrep)('%s → %s under %s', (title, key, parent) => {
    expect(resolveTaskWorkKey({ title })).toBe(key)
    expect(parentForWorkKey(key)?.key).toBe(parent)
  })

  it('keeps existing keys stable', () => {
    expect(resolveTaskWorkKey({ title: 'Request police / incident report' })).toBe('police_report')
    expect(resolveTaskWorkKey({ title: 'Collect medical records' })).toBe('medical_records')
    expect(resolveTaskWorkKey({ title: 'Follow-up on treatment gaps' })).toBe('treatment_gap')
    expect(resolveTaskWorkKey({ title: 'Monitor ongoing treatment' })).toBe('monitor_treatment')
    expect(resolveTaskWorkKey({ title: 'Investigate lien' })).toBe('lien_investigation')
  })

  it('maps every objective to exactly one parent', () => {
    const seen = new Map<string, string>()
    for (const parent of TASK_PARENTS) {
      for (const objective of parent.objectives) {
        expect(seen.get(objective), objective).toBeUndefined()
        seen.set(objective, parent.key)
      }
    }
  })

  it('classifies task kinds', () => {
    expect(classifyTaskKind({ title: 'Attorney review & approve demand' })).toBe('protected')
    expect(classifyTaskKind({ title: 'Statute of limitations deadline' })).toBe('protected')
    expect(classifyTaskKind({ title: 'Collect wage proof', reviewStatus: 'pending' })).toBe('proposal')
    expect(classifyTaskKind({ title: 'Draft demand letter' })).toBe('event_tracked')
    expect(classifyTaskKind({ title: 'Review settlement range alignment' })).toBe('staff')
  })

  it('identifies protected milestones', () => {
    expect(protectedWorkKey({ title: 'Approve demand package' })).toBe('demand_approve')
    expect(protectedWorkKey({ title: 'Draft demand letter' })).toBeNull()
  })
})
