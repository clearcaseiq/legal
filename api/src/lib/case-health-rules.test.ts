import { describe, expect, it } from 'vitest'
import { healthChecksForStage } from './case-health-rules'

describe('healthChecksForStage', () => {
  it('does not check negotiation before the demand is sent', () => {
    for (const caseStage of [null, 'OPENING', 'TREATMENT', 'RECORD_COLLECTION', 'DEMAND_PREPARATION']) {
      expect(healthChecksForStage({ caseStage }).negotiation).toBe(false)
    }
  })

  it('checks negotiation once the demand is out and until settlement', () => {
    expect(healthChecksForStage({ caseStage: 'DEMAND_SENT' }).negotiation).toBe(true)
    expect(healthChecksForStage({ caseStage: 'NEGOTIATION' }).negotiation).toBe(true)
    expect(healthChecksForStage({ caseStage: 'SETTLEMENT_PENDING' }).negotiation).toBe(false)
  })

  it('stops chasing evidence once settled and contact once closed', () => {
    expect(healthChecksForStage({ caseStage: 'DISBURSEMENT' })).toEqual({ negotiation: false, contact: true, evidence: false })
    expect(healthChecksForStage({ caseStage: 'NEGOTIATION', status: 'settled' })).toEqual({ negotiation: false, contact: false, evidence: false })
  })
})
