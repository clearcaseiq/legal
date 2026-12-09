import { describe, it, expect } from 'vitest'
import {
  normalizeSignCategory,
  normalizeSignDocumentType,
  normalizeSignLanguage,
  SIGN_TEMPLATE_CATEGORIES,
} from './signature-template-categories'

describe('signature-template-categories', () => {
  it('includes the FR-002 category set', () => {
    const keys = SIGN_TEMPLATE_CATEGORIES.map((c) => c.key)
    expect(keys).toContain('automobile')
    expect(keys).toContain('wrongful_death')
    expect(keys).toContain('other')
  })

  it('normalizes unknown categories to other', () => {
    expect(normalizeSignCategory('automobile')).toBe('automobile')
    expect(normalizeSignCategory('nope')).toBe('other')
  })

  it('accepts Workstream A and B document types', () => {
    expect(normalizeSignDocumentType('retainer')).toBe('retainer')
    expect(normalizeSignDocumentType('hipaa_authorization')).toBe('hipaa_authorization')
    expect(normalizeSignDocumentType('police_report_authorization')).toBe('police_report_authorization')
    expect(normalizeSignDocumentType(null)).toBeNull()
  })

  it('normalizes language codes', () => {
    expect(normalizeSignLanguage('ES')).toBe('es')
    expect(normalizeSignLanguage('!!!')).toBe('en')
  })
})
