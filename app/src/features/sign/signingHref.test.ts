import { describe, expect, it } from 'vitest'
import { signingHref } from './signingHref'

describe('signingHref', () => {
  it('keeps the attorney in the app and remembers the page they left', () => {
    expect(signingHref('https://www.clearcaseiq.com/sign/session/tok-1?as=attorney', '/attorney-dashboard/cases/active')).toBe(
      '/sign/session/tok-1?as=attorney&return=%2Fattorney-dashboard%2Fcases%2Factive',
    )
  })

  it('handles links on this origin', () => {
    expect(signingHref(`${window.location.origin}/sign/session/tok-2`, '/attorney-dashboard/lead/l1/documents')).toBe(
      '/sign/session/tok-2?return=%2Fattorney-dashboard%2Flead%2Fl1%2Fdocuments',
    )
  })

  it('leaves other hosts and non-signing links alone', () => {
    expect(signingHref('https://evil.test/sign/session/tok', '/x')).toBe('https://evil.test/sign/session/tok')
    expect(signingHref('https://www.clearcaseiq.com/dashboard', '/x')).toBe('https://www.clearcaseiq.com/dashboard')
  })
})
