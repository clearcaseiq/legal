import { describe, expect, it } from 'vitest'
import { signLayoutProblems } from './SignTemplateFieldEditor'
import type { SignTemplateField } from '../../lib/api-sign'

function field(partial: Partial<SignTemplateField> & Pick<SignTemplateField, 'id' | 'recipientRole' | 'fieldType'>): SignTemplateField {
  return {
    page: 0,
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.04,
    required: true,
    readOnly: false,
    ...partial,
  }
}

describe('signLayoutProblems', () => {
  it('requires plaintiff and attorney signatures on retainers', () => {
    expect(signLayoutProblems([field({ id: '1', recipientRole: 'plaintiff', fieldType: 'signature' })], 'retainer')).toEqual([
      'Retainers and fee agreements need an attorney signature field.',
    ])
    expect(
      signLayoutProblems(
        [
          field({ id: '1', recipientRole: 'plaintiff', fieldType: 'signature' }),
          field({ id: '2', recipientRole: 'attorney', fieldType: 'signature', y: 0.3 }),
        ],
        'retainer',
      ),
    ).toEqual([])
  })

  it('rejects unsupported multi-party roles', () => {
    expect(
      signLayoutProblems(
        [
          field({ id: '1', recipientRole: 'plaintiff', fieldType: 'signature' }),
          field({ id: '2', recipientRole: 'guardian', fieldType: 'signature', y: 0.3 }),
        ],
        'hipaa_authorization',
      ),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/Only plaintiff and attorney/)]),
    )
  })
})
