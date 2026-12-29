import { describe, expect, it } from 'vitest'
import { filterPlanForStage, suggestionFitsStage, type ReadinessAutomationPlan } from './readiness-automation'

const plan: ReadinessAutomationPlan = {
  tasks: [
    { title: 'Collect Medical bills', priority: 'high', notes: '', taskType: 'checkpoint', checkpointType: 'bills', escalationLevel: 'warning', dueInDays: 3, remindInDays: 1 },
    { title: 'Review negotiation posture', priority: 'medium', notes: '', taskType: 'negotiation_deadline', checkpointType: null, escalationLevel: 'warning', dueInDays: 2, remindInDays: 1 },
  ],
  reminders: [
    { category: 'missing_docs', message: 'docs', dueInDays: 0 },
    { category: 'negotiation', message: 'neg', dueInDays: 0 },
  ],
}

describe('readiness suggestions by stage', () => {
  it('collects evidence before the demand, not after', () => {
    expect(filterPlanForStage(plan, 'RECORD_COLLECTION').tasks.map((t) => t.title)).toEqual(['Collect Medical bills'])
    expect(filterPlanForStage(plan, 'NEGOTIATION').tasks.map((t) => t.title)).toEqual(['Review negotiation posture'])
  })

  it('suggests nothing once the case is settling or closed', () => {
    for (const stage of ['SETTLEMENT_PENDING', 'DISBURSEMENT', 'CLOSED']) {
      expect(filterPlanForStage(plan, stage)).toEqual({ tasks: [], reminders: [] })
    }
  })

  it('keeps everything when the stage is unknown', () => {
    expect(filterPlanForStage(plan, null)).toEqual(plan)
    expect(suggestionFitsStage('negotiation', 'something_else')).toBe(true)
  })
})
