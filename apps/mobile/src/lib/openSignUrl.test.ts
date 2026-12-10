import { describe, expect, it } from 'vitest'
import { isClearCaseIqSignUrl, signSessionTokenFromUrl } from './signSessionUrl'

describe('signSessionUrl helpers', () => {
  it('extracts ClearCaseIQ Sign session tokens', () => {
    expect(signSessionTokenFromUrl('https://www.clearcaseiq.com/sign/session/abc123')).toBe('abc123')
    expect(signSessionTokenFromUrl('https://qa.clearcaseiq.com/sign/session/tok%2Fwith?x=1')).toBe('tok/with')
    expect(signSessionTokenFromUrl('/sign/session/local-token#done')).toBe('local-token')
  })

  it('rejects third-party signing URLs', () => {
    expect(signSessionTokenFromUrl('https://app.hellosign.com/sign/abc')).toBeNull()
    expect(signSessionTokenFromUrl('https://documenso.example/sign/xyz')).toBeNull()
    expect(isClearCaseIqSignUrl(null)).toBe(false)
    expect(isClearCaseIqSignUrl('https://www.clearcaseiq.com/sign/session/z')).toBe(true)
  })
})
