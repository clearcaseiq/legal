import { describe, expect, it } from 'vitest'
import { lineDiff, previewBlocks, replaceToken, suggestToken, tokenScope, unknownTokens, usedTokens } from './templateBody'
import { copyToEveryPage } from './TemplateFieldEditor'
import type { TemplateSignatureField, TemplateTokenCatalog } from '../../lib/api'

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

describe('template body', () => {
  const scope = tokenScope(catalog, null, null)

  it('flags tokens the scope cannot fill, and nothing while the catalog is missing', () => {
    expect(unknownTokens('{{client_name}} {{clent_name}} {{ Firm_Name }}', scope)).toEqual(['clent_name'])
    expect(unknownTokens('{{anything}}', null)).toEqual([])
  })

  it('accepts aliases for the chosen document type', () => {
    expect(unknownTokens('{{contingency_percent}}', tokenScope(catalog, 'retainer', null))).toEqual([])
  })

  it('suggests the close match for a typo, and nothing for an unrelated name', () => {
    expect(suggestToken('clent_name', scope!.tokens)).toBe('client_name')
    expect(suggestToken('Client Name', scope!.tokens)).toBe('client_name')
    expect(suggestToken('policy_limits', scope!.tokens)).toBeNull()
  })

  it('replaces every spelling of one token and leaves the rest', () => {
    expect(replaceToken('{{clent_name}} and {{ clent_name }} for {{firm_name}}', 'clent_name', 'client_name')).toBe(
      '{{client_name}} and {{client_name}} for {{firm_name}}',
    )
  })

  it('lays the preview out as the PDF renderer does, with samples and blanks', () => {
    const blocks = previewBlocks('# Agreement\n\nBetween {{client_name}} and {{nope}}\n- Fee', scope)
    expect(blocks.map((b) => b.kind)).toEqual(['h1', 'space', 'para', 'bullet'])
    expect(blocks[2]).toEqual({
      kind: 'para',
      parts: [
        { kind: 'text', text: 'Between ' },
        { kind: 'token', text: 'Jordan Rivera' },
        { kind: 'text', text: ' and ' },
        { kind: 'blank' },
      ],
    })
  })

  it('previews with a case: its values, the supported fields it lacks, and blanks for unknown ones', () => {
    const blocks = previewBlocks('{{client_name}} / {{firm_name}} / {{nope}}', scope, { client_name: 'Dana Smith' })
    expect(blocks[0]).toEqual({
      kind: 'para',
      parts: [
        { kind: 'token', text: 'Dana Smith' },
        { kind: 'text', text: ' / ' },
        { kind: 'missing', text: 'Firm name' },
        { kind: 'text', text: ' / ' },
        { kind: 'blank' },
      ],
    })
  })

  it('lists the tokens used, once each', () => {
    expect(usedTokens('{{Client Name}} {{client_name}} {{fee_percentage}}')).toEqual(['client_name', 'fee_percentage'])
  })

  it('diffs by line', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
    ])
  })
})

describe('copyToEveryPage', () => {
  const initials: TemplateSignatureField = {
    id: 'a', page: 0, x: 0.8, y: 0.9, width: 0.09, height: 0.04, type: 'initials', signer: 'client', required: true,
  }

  it('copies to each other page and skips one that already has it there', () => {
    let n = 0
    const existing = { ...initials, id: 'b', page: 2, x: 0.805 }
    const copies = copyToEveryPage([initials, existing], initials, 4, () => `c${n++}`)
    expect(copies.map((c) => c.page)).toEqual([1, 3])
    expect(copies.every((c) => c.x === 0.8 && c.y === 0.9 && c.type === 'initials')).toBe(true)
  })
})
