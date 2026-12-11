import { describe, expect, it } from 'vitest'
import { fillTemplate, insertToken, replaceToken, suggestToken, tokenGroups, tokenScope, unknownTokens, usedTokens } from './templateTokens'
import type { TemplateTokenCatalog } from './firmApi'

const catalog: TemplateTokenCatalog = {
  '|': {
    tokens: [
      { key: 'client_name', label: 'Client full name', group: 'Client', sample: 'Jordan Rivera' },
      { key: 'firm_name', label: 'Firm name', group: 'Firm', sample: 'Rivera & Cole LLP' },
    ],
    aliases: [],
  },
  'retainer|': {
    tokens: [{ key: 'fee_percentage', label: 'Fee percentage', group: 'Fees', sample: '33.33%' }],
    aliases: ['contingency_percent'],
  },
}
const scope = tokenScope(catalog, null, null)

describe('template tokens', () => {
  it('flags fields the scope cannot fill, accepting aliases and any spelling', () => {
    expect(unknownTokens('{{client_name}} {{clent_name}} {{ Firm_Name }}', scope)).toEqual(['clent_name'])
    expect(unknownTokens('{{contingency_percent}}', tokenScope(catalog, 'retainer', null))).toEqual([])
    expect(unknownTokens('{{anything}}', null)).toEqual([])
  })

  it('suggests and applies the fix for a typo', () => {
    expect(suggestToken('clent_name', scope!.tokens)).toBe('client_name')
    expect(suggestToken('policy_limits', scope!.tokens)).toBeNull()
    expect(replaceToken('{{clent_name}} / {{ clent_name }}', 'clent_name', 'client_name')).toBe('{{client_name}} / {{client_name}}')
  })

  it('inserts at the cursor, replacing a selection, or at the end', () => {
    expect(insertToken('Dear , thanks', 'client_name', { start: 5, end: 5 })).toEqual({ text: 'Dear {{client_name}}, thanks', cursor: 20 })
    expect(insertToken('Dear X', 'client_name', { start: 5, end: 6 }).text).toBe('Dear {{client_name}}')
    expect(insertToken('Hi ', 'firm_name', null).text).toBe('Hi {{firm_name}}')
  })

  it('fills with samples, or with a case and marks what it lacks', () => {
    expect(fillTemplate('{{client_name}} of {{nope}}', scope).map((p) => p.text).join('')).toBe('Jordan Rivera of __________')
    expect(fillTemplate('{{client_name}} / {{firm_name}} / {{nope}}', scope, { client_name: 'Dana Smith' })).toEqual([
      { kind: 'value', text: 'Dana Smith' },
      { kind: 'text', text: ' / ' },
      { kind: 'missing', text: '[Firm name]' },
      { kind: 'text', text: ' / ' },
      { kind: 'blank', text: '__________' },
    ])
  })

  it('lists used fields and groups the palette', () => {
    expect(usedTokens('{{Client Name}} {{client_name}} {{fee_percentage}}')).toEqual(['client_name', 'fee_percentage'])
    expect(tokenGroups(scope).map((g) => g.group)).toEqual(['Client', 'Firm'])
  })
})
