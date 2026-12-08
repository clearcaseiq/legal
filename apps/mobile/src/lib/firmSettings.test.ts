import { describe, expect, it } from 'vitest'
import { EMPTY_FIRM_FORM, canEditFirm, firmFormError, firmFormPayload, packetCount, parseDefaultFee, sendableTemplates, withWebsiteProtocol } from './firmSettings'
import type { FirmTemplate } from './firmApi'

const tpl = (over: Partial<FirmTemplate>): FirmTemplate => ({
  id: 't',
  name: 'T',
  category: 'onboarding',
  description: null,
  body: null,
  hasFile: false,
  fileName: null,
  fileMime: null,
  fileSize: null,
  isPdf: false,
  isActive: true,
  sortOrder: 0,
  updatedAt: '',
  createdAt: '',
  ...over,
})

describe('firm settings helpers', () => {
  it('adds a protocol to bare websites and clears a lone scheme', () => {
    expect(withWebsiteProtocol('firm.com')).toBe('https://firm.com')
    expect(withWebsiteProtocol('http://firm.com')).toBe('http://firm.com')
    expect(withWebsiteProtocol('https://')).toBe('')
  })

  it('validates the firm form like the web', () => {
    expect(firmFormError(EMPTY_FIRM_FORM)).toBe('Firm name is required.')
    expect(firmFormError({ ...EMPTY_FIRM_FORM, name: 'A', primaryEmail: 'bad' })).toBe('Please enter a valid email address.')
    expect(firmFormError({ ...EMPTY_FIRM_FORM, name: 'A', phone: '123' })).not.toBeNull()
    expect(firmFormError({ ...EMPTY_FIRM_FORM, name: 'A' })).toBeNull()
    expect(firmFormPayload({ ...EMPTY_FIRM_FORM, name: ' A ', website: 'a.com' })).toMatchObject({ name: 'A', website: 'https://a.com', city: null })
  })

  it('lets firm admins or manage_users edit', () => {
    expect(canEditFirm('firm_admin', [])).toBe(true)
    expect(canEditFirm('paralegal', ['manage_users'])).toBe(true)
    expect(canEditFirm('paralegal', [])).toBe(false)
  })

  it('counts only sendable packet documents', () => {
    const sendable = sendableTemplates([tpl({ id: 'a', isPdf: true }), tpl({ id: 'b', body: ' ' }), tpl({ id: 'c', body: 'x', isActive: false })])
    expect(sendable.map((t) => t.id)).toEqual(['a'])
    expect(packetCount({ retainer: true, hipaa: false, templateIds: ['a', 'b'] }, sendable)).toBe(2)
  })

  it('parses the default fee', () => {
    expect(parseDefaultFee('')).toEqual({ ok: true, value: null })
    expect(parseDefaultFee('40')).toEqual({ ok: true, value: 40 })
    expect(parseDefaultFee('0').ok).toBe(false)
    expect(parseDefaultFee('101').ok).toBe(false)
  })
})
