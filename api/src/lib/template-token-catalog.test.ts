import { describe, expect, it, vi } from 'vitest'
import { supportedTemplateTokens, templateTokenCatalog, unknownTemplateTokens } from './template-token-catalog'
import { resolveTemplateTokens } from './esign/firm-template-doc'

vi.mock('./prisma', () => ({ prisma: { leadSubmission: { findUnique: vi.fn().mockResolvedValue(null) } } }))

describe('template token catalog', () => {
  it('lists every token the case renderer resolves, so none is flagged as unknown', async () => {
    const resolved = Object.keys(await resolveTemplateTokens('missing-lead'))
    const listed = supportedTemplateTokens({}).map((t) => t.key)
    expect(listed.sort()).toEqual(resolved.sort())
  })

  it('flags a misspelled token, once, in the order it appears', () => {
    const body = 'Dear {{clent_name}}, from {{firm_name}}. Again {{clent_name}} and {{ venue_zip }}.'
    expect(unknownTemplateTokens(body, {})).toEqual(['clent_name', 'venue_zip'])
  })

  it('accepts essential fields and their aliases only for that document type', () => {
    const body = 'Fee: {{fee_percentage}} ({{contingency_percent}})'
    expect(unknownTemplateTokens(body, { documentType: 'retainer' })).toEqual([])
    expect(unknownTemplateTokens(body, {})).toEqual(['fee_percentage', 'contingency_percent'])
  })

  it('accepts letter tokens only for their letter', () => {
    const body = 'Upload here: {{records_upload_link}} for {{provider_name}}'
    expect(unknownTemplateTokens(body, { letterUse: 'provider_lor' })).toEqual([])
    expect(unknownTemplateTokens(body, { letterUse: 'carrier_lor' })).toEqual(['records_upload_link', 'provider_name'])
  })

  it('matches tokens case-insensitively, as the renderer does', () => {
    expect(unknownTemplateTokens('{{Client_Name}}', {})).toEqual([])
  })

  it('gives every token a sample and covers every scope the editor can pick', () => {
    const catalog = templateTokenCatalog()
    expect(Object.keys(catalog)).toHaveLength(16)
    for (const scope of Object.values(catalog)) {
      for (const token of scope.tokens) expect(token.sample.trim()).not.toBe('')
    }
  })
})
