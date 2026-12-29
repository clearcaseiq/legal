import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { caseClaimTokenForRequest, guestContinuePath, saveCaseClaimToken } from './pendingRegistration'

describe('caseClaimTokenForRequest', () => {
  beforeEach(() => {
    localStorage.clear()
    saveCaseClaimToken('asm-1', 'tok-1')
    saveCaseClaimToken('asm-2', 'tok-2')
  })
  afterEach(() => localStorage.clear())

  it('finds the token for the case named in the path, query or params', () => {
    expect(caseClaimTokenForRequest('/v1/assessments/asm-1')).toBe('tok-1')
    expect(caseClaimTokenForRequest('/v1/evidence?assessmentId=asm-2')).toBe('tok-2')
    expect(caseClaimTokenForRequest('/v1/evidence', { assessmentId: 'asm-1' })).toBe('tok-1')
  })

  it('sends nothing for a case this browser did not create, or a partial match', () => {
    expect(caseClaimTokenForRequest('/v1/assessments/asm-3')).toBeNull()
    expect(caseClaimTokenForRequest('/v1/assessments/asm-10')).toBeNull()
    expect(caseClaimTokenForRequest('/v1/attorney-dashboard/dashboard')).toBeNull()
  })
})

describe('guestContinuePath', () => {
  it('opens the case report when a case already exists', () => {
    expect(guestContinuePath({ assessmentId: 'asm-9', draftJson: null })).toBe('/results/asm-9')
  })

  it('resumes an in-progress intake instead of restarting at page 1', () => {
    const draft = JSON.stringify({ currentStep: 'injury_severity', formData: { injuryType: 'auto' } })
    expect(guestContinuePath({ assessmentId: null, draftJson: draft })).toBe('/assess')
  })

  it('starts fresh only when there is no case and no progress', () => {
    expect(guestContinuePath({ assessmentId: '', draftJson: JSON.stringify({ currentStep: 'injury_type', formData: {} }) })).toBe(
      '/assess?fresh=1',
    )
    expect(guestContinuePath({ assessmentId: null, draftJson: null })).toBe('/assess?fresh=1')
  })
})
