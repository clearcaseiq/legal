import { describe, it, expect } from 'vitest'
import {
  SIGN_DATA_MAPPING_KEYS,
  isApprovedSignMappingKey,
  listSignDataMappingRegistry,
} from './sign-data-mapping'

describe('sign data mapping registry (A6)', () => {
  it('exposes only the controlled key list', () => {
    expect(SIGN_DATA_MAPPING_KEYS).toContain('plaintiff.fullName')
    expect(SIGN_DATA_MAPPING_KEYS).toContain('retainer.contingencyFee')
    expect(SIGN_DATA_MAPPING_KEYS).not.toContain('arbitrary.expression')
  })

  it('rejects unapproved mapping keys', () => {
    expect(isApprovedSignMappingKey('plaintiff.email')).toBe(true)
    expect(isApprovedSignMappingKey('__proto__.polluted')).toBe(false)
    expect(isApprovedSignMappingKey("'; DROP TABLE users; --")).toBe(false)
    expect(isApprovedSignMappingKey(null)).toBe(false)
  })

  it('lists registry keys for the editor UI', () => {
    const rows = listSignDataMappingRegistry()
    expect(rows.length).toBe(SIGN_DATA_MAPPING_KEYS.length)
    expect(rows.every((r) => typeof r.key === 'string' && typeof r.label === 'string')).toBe(true)
  })
})
