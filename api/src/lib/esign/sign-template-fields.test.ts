import { describe, it, expect } from 'vitest'
import { requirePublishReadyFields, validateSignTemplateFields } from './sign-template-fields'

function field(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f_client_sig',
    fieldType: 'signature',
    page: 0,
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.05,
    recipientRole: 'plaintiff',
    required: true,
    readOnly: false,
    ...overrides,
  }
}

describe('validateSignTemplateFields', () => {
  it('accepts a minimal retainer layout with plaintiff and attorney signatures', () => {
    const result = validateSignTemplateFields(
      [
        field(),
        field({ id: 'f_atty_sig', recipientRole: 'attorney', y: 0.3 }),
      ],
      { pageCount: 2, documentType: 'retainer' },
    )
    expect('fields' in result).toBe(true)
    if ('fields' in result) expect(result.fields).toHaveLength(2)
  })

  it('requires an attorney signature on retainers', () => {
    const result = validateSignTemplateFields([field()], { pageCount: 1, documentType: 'retainer' })
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/attorney signature/)
  })

  it('rejects fields outside the page', () => {
    const result = validateSignTemplateFields(
      [field({ x: 0.9, width: 0.2 }), field({ id: 'f_atty_sig', recipientRole: 'attorney', y: 0.4 })],
      { pageCount: 1, documentType: 'retainer' },
    )
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/edge/)
  })

  it('rejects carbon-copy signing fields', () => {
    const result = validateSignTemplateFields(
      [
        field(),
        field({ id: 'f_atty_sig', recipientRole: 'attorney', y: 0.3 }),
        field({ id: 'f_cc', recipientRole: 'cc', fieldType: 'text', y: 0.5 }),
      ],
      { pageCount: 1, documentType: 'retainer' },
    )
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/Carbon-copy/)
  })

  it('rejects unsupported multi-party roles until send supports them', () => {
    const result = validateSignTemplateFields(
      [
        field(),
        field({ id: 'f_atty_sig', recipientRole: 'attorney', y: 0.3 }),
        field({ id: 'f_guard', recipientRole: 'guardian', fieldType: 'signature', y: 0.5 }),
      ],
      { pageCount: 1, documentType: 'retainer' },
    )
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/Only plaintiff and attorney/)
  })

  it('allows empty field lists (draft save before placement)', () => {
    const result = validateSignTemplateFields([], { pageCount: 1, documentType: 'retainer' })
    expect(result).toEqual({ fields: [] })
  })

  it('requires a plaintiff date field on HIPAA before publish-ready validation', () => {
    const result = validateSignTemplateFields([field()], {
      pageCount: 1,
      documentType: 'hipaa_authorization',
    })
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/date/i)
  })

  it('accepts HIPAA layouts with plaintiff signature + date', () => {
    const result = validateSignTemplateFields(
      [field(), field({ id: 'f_date', fieldType: 'date_signed', y: 0.4 })],
      { pageCount: 1, documentType: 'hipaa_authorization' },
    )
    expect('fields' in result).toBe(true)
  })
})

describe('requirePublishReadyFields', () => {
  it('rejects empty layouts even though draft validate allows them', () => {
    const result = requirePublishReadyFields([], { pageCount: 1, documentType: 'retainer' })
    expect('error' in result).toBe(true)
    if ('error' in result) expect(result.error).toMatch(/signature fields/)
  })

  it('accepts a complete retainer layout', () => {
    const result = requirePublishReadyFields(
      [field(), field({ id: 'f_atty_sig', recipientRole: 'attorney', y: 0.3 })],
      { pageCount: 1, documentType: 'retainer' },
    )
    expect('fields' in result).toBe(true)
  })
})
