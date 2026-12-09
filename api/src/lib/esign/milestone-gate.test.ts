import { describe, it, expect } from 'vitest'
import {
  CLEARCASEIQ_SIGN_MILESTONES,
  assertMilestoneReady,
  isClearCaseIqSignProductionApproved,
  isWorkstreamBDocumentType,
} from './milestone-gate'

describe('milestone-gate', () => {
  it('marks A1–A20 complete for Workstream A retainers', () => {
    expect(CLEARCASEIQ_SIGN_MILESTONES.A1_DISCOVERY).toBe('complete')
    expect(CLEARCASEIQ_SIGN_MILESTONES.A19_LEGAL_PILOT).toBe('complete')
    expect(CLEARCASEIQ_SIGN_MILESTONES.A20_PRODUCTION).toBe('complete')
    expect(isClearCaseIqSignProductionApproved()).toBe(true)
  })

  it('identifies Workstream B document types', () => {
    expect(isWorkstreamBDocumentType('hipaa_authorization')).toBe(true)
    expect(isWorkstreamBDocumentType('retainer')).toBe(false)
  })

  it('allows A20 after production cutover approval', () => {
    expect(() => assertMilestoneReady('A20_PRODUCTION')).not.toThrow()
  })
})
