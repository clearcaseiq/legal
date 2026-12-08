import { describe, expect, it } from 'vitest'
import { carrierLetterBlocked, countBlanks, firstPolicyNeedingLetter, firstProviderNeedingLetter, recordsRequestBlocked } from './letters'

describe('letters', () => {
  it('counts blanks', () => {
    expect(countBlanks('Claim no. __________ for ____ and ___')).toBe(2)
  })

  it('blocks the carrier letter on case blocks, blanks, unacknowledged warnings and test cases', () => {
    const ok = { isTest: false, checks: [], body: 'Dear adjuster', acknowledged: false }
    expect(carrierLetterBlocked(ok)).toBe(false)
    expect(carrierLetterBlocked({ ...ok, body: 'Claim __________' })).toBe(true)
    expect(carrierLetterBlocked({ ...ok, checks: [{ key: 'representation', status: 'block' }] })).toBe(true)
    expect(carrierLetterBlocked({ ...ok, checks: [{ key: 'blanks', status: 'block' }] })).toBe(false)
    expect(carrierLetterBlocked({ ...ok, checks: [{ key: 'dob', status: 'warn' }] })).toBe(true)
    expect(carrierLetterBlocked({ ...ok, checks: [{ key: 'dob', status: 'warn' }], acknowledged: true })).toBe(false)
    expect(carrierLetterBlocked({ ...ok, isTest: true })).toBe(true)
  })

  it('blocks the records request on any blocking check', () => {
    expect(recordsRequestBlocked({ isTest: false, checks: [{ key: 'blanks', status: 'block' }], acknowledged: true })).toBe(true)
    expect(recordsRequestBlocked({ isTest: false, checks: [{ key: 'x', status: 'warn' }], acknowledged: true })).toBe(false)
  })

  it('picks the policy and provider the web auto-opens', () => {
    const policies = [
      { id: 'own', insuredParty: 'client' },
      { id: 'adverse', insuredParty: 'defendant' },
    ]
    expect(firstPolicyNeedingLetter(policies, [])?.id).toBe('adverse')
    expect(firstPolicyNeedingLetter(policies, [{ kind: 'carrier_lor', insuranceDetailId: 'adverse' }])?.id).toBe('own')
    expect(firstProviderNeedingLetter([{ name: 'A', letters: [{}] }, { name: 'B', letters: [] }])?.name).toBe('B')
  })
})
