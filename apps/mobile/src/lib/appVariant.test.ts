import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-constants', () => ({
  default: { expoConfig: { extra: { appVariant: 'attorney' } } },
}))

import { isRoleAllowedForVariant, resolveAppVariant } from './appVariant'

describe('mobile app variants', () => {
  it('keeps attorney as the backwards-compatible default', () => {
    expect(resolveAppVariant(undefined)).toBe('attorney')
    expect(resolveAppVariant('unexpected')).toBe('attorney')
  })

  it('selects the plaintiff build only explicitly', () => {
    expect(resolveAppVariant('plaintiff')).toBe('plaintiff')
  })

  it('rejects sessions from the other branded app', () => {
    expect(isRoleAllowedForVariant('plaintiff', 'plaintiff')).toBe(true)
    expect(isRoleAllowedForVariant('plaintiff', 'attorney')).toBe(false)
    expect(isRoleAllowedForVariant('attorney', 'plaintiff')).toBe(false)
  })
})
