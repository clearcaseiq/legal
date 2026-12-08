import { describe, expect, it } from 'vitest'
import { guestContinuePath } from './pendingRegistration'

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
