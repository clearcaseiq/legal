import { describe, expect, it } from 'vitest'
import {
  clampResponseDays,
  conditionFieldPatch,
  demandStyleSummary,
  emptyPhase,
  emptyStep,
  formatBytes,
  importKind,
  mapStep,
  moveItem,
  stepTypePatch,
  templateBlockedReason,
  toggleConditionValue,
  withDemandSections,
  workflowTally,
} from './firmWorkflows'
import type { DemandStyleConfig, FirmWorkflow } from './firmApi'

describe('workflow tree', () => {
  it('moves within bounds only', () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
    expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
  })

  it('patches one step without touching the rest', () => {
    const phases = [emptyPhase(), emptyPhase()]
    phases[1].stages[0].steps = [emptyStep(), emptyStep()]
    const next = mapStep(phases, 1, 0, 1, (s) => ({ ...s, title: 'Call client' }))
    expect(next[1].stages[0].steps.map((s) => s.title)).toEqual(['', 'Call client'])
    expect(next[0]).toBe(phases[0])
  })

  it('counts phases, stages and steps', () => {
    const w = { phases: [emptyPhase(), { ...emptyPhase(), stages: [{ name: 's', description: null, steps: [emptyStep()] }] }] } as FirmWorkflow
    expect(workflowTally(w)).toEqual({ phases: 2, stages: 2, steps: 1 })
  })

  it('clears fields that do not apply to the step type or condition', () => {
    expect(stepTypePatch('ai_milestone')).toEqual({ stepType: 'ai_milestone', assigneeRole: null, dueOffsetDays: null, required: false })
    expect(stepTypePatch('task')).toEqual({ stepType: 'task', aiSignal: null })
    expect(conditionFieldPatch(null, 'eq', 'eq')).toEqual({ conditionField: null, conditionOp: null, conditionValue: null })
    expect(conditionFieldPatch('state', null, 'eq')).toEqual({ conditionField: 'state', conditionOp: 'eq' })
  })

  it('toggles comma-separated condition values', () => {
    expect(toggleConditionValue('ca, NV', 'tx')).toBe('ca,nv,tx')
    expect(toggleConditionValue('ca', 'ca')).toBeNull()
  })
})

describe('templates', () => {
  it('explains why a template cannot be sent', () => {
    expect(templateBlockedReason({ isPdf: false, body: '', hasFile: true }, true, true)).toMatch(/Only PDF/)
    expect(templateBlockedReason({ isPdf: false, body: ' ', hasFile: false }, true, true)).toMatch(/Add body text/)
    expect(templateBlockedReason({ isPdf: true, body: null, hasFile: true }, false, true)).toMatch(/E-signature/)
    expect(templateBlockedReason({ isPdf: false, body: 'Hi', hasFile: false }, null, false)).toMatch(/No accepted cases/)
    expect(templateBlockedReason({ isPdf: true, body: null, hasFile: true }, null, true)).toBeNull()
  })

  it('classifies imported files', () => {
    expect(importKind('Retainer.v2.md')).toEqual({ baseName: 'Retainer.v2', isText: true })
    expect(importKind('HIPAA.pdf', 'application/pdf')).toEqual({ baseName: 'HIPAA', isText: false })
    expect(importKind(' ')).toEqual({ baseName: 'Imported template', isText: false })
  })

  it('formats file sizes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})

describe('demand styles', () => {
  const config: DemandStyleConfig = {
    letterhead: 'firm',
    subtitle: null,
    confidentiality: true,
    tone: 'firm',
    responseDays: 30,
    sections: [
      { key: 'facts', heading: 'Facts', include: true },
      { key: 'enclosures', heading: 'Enclosures', include: true },
      { key: 'damages', heading: 'Damages', include: false },
    ],
    openingText: null,
    closingText: null,
    houseStyle: null,
  }

  it('keeps enclosures last when sections are reordered', () => {
    const next = withDemandSections(config, [config.sections[2], config.sections[0]])
    expect(next.sections.map((s) => s.key)).toEqual(['damages', 'facts', 'enclosures'])
  })

  it('summarizes and clamps', () => {
    expect(demandStyleSummary(config, 'Ann')).toBe('Firm letterhead · Firm tone · 30-day response · 2 sections · Updated by Ann')
    expect(clampResponseDays('5')).toBe(10)
    expect(clampResponseDays('x')).toBe(30)
  })
})
