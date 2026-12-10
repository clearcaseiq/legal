import { describe, expect, it } from 'vitest'
import { buildSessionFieldPayload } from './sign-envelope-service'

function field(partial: Partial<Parameters<typeof buildSessionFieldPayload>[0]['fields'][number]> & { id: string }) {
  return {
    fieldType: 'signature',
    page: 0,
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.05,
    required: true,
    readOnly: false,
    label: 'Signature',
    frozenValue: null,
    recipientId: null,
    configJson: null,
    values: [],
    ...partial,
  }
}

describe('buildSessionFieldPayload', () => {
  const plaintiff = { id: 'pl', role: 'plaintiff', status: 'SIGNED' }
  const attorney = { id: 'at', role: 'attorney', status: 'VIEWED' }

  it('shows prior plaintiff signature to the attorney with an image URL', () => {
    const rows = buildSessionFieldPayload({
      rawToken: 'tok/with spaces',
      recipientId: attorney.id,
      recipients: [plaintiff, attorney],
      fields: [
        field({
          id: 'pl-sig',
          recipientId: plaintiff.id,
          values: [{ valueType: 'signature_png_path', valueText: null, valuePath: '/tmp/sig.png' }],
        }),
        field({
          id: 'at-sig',
          recipientId: attorney.id,
          label: 'Attorney signature',
        }),
      ],
    })

    expect(rows.map((r) => r.id)).toEqual(['pl-sig', 'at-sig'])
    const prior = rows.find((r) => r.id === 'pl-sig')!
    expect(prior.completed).toBe(true)
    expect(prior.readOnly).toBe(true)
    expect(prior.completedByRole).toBe('plaintiff')
    expect(prior.imageUrl).toBe(
      `/v1/sign/sessions/${encodeURIComponent('tok/with spaces')}/fields/${encodeURIComponent('pl-sig')}/image`,
    )
    const mine = rows.find((r) => r.id === 'at-sig')!
    expect(mine.completed).toBe(false)
    expect(mine.imageUrl).toBeNull()
  })

  it('hides unsigned other-party fields from the current signer', () => {
    const rows = buildSessionFieldPayload({
      rawToken: 'tok',
      recipientId: 'pl',
      recipients: [
        { id: 'pl', role: 'plaintiff', status: 'VIEWED' },
        { id: 'at', role: 'attorney', status: 'PENDING' },
      ],
      fields: [
        field({ id: 'pl-sig', recipientId: 'pl' }),
        field({ id: 'at-sig', recipientId: 'at' }),
      ],
    })
    expect(rows.map((r) => r.id)).toEqual(['pl-sig'])
  })

  it('includes completed text fields with submittedValueText', () => {
    const rows = buildSessionFieldPayload({
      rawToken: 'tok',
      recipientId: 'at',
      recipients: [
        { id: 'pl', role: 'plaintiff', status: 'SIGNED' },
        { id: 'at', role: 'attorney', status: 'VIEWED' },
      ],
      fields: [
        field({
          id: 'pl-date',
          fieldType: 'date',
          recipientId: 'pl',
          values: [{ valueType: 'date', valueText: '2026-12-10', valuePath: null }],
        }),
      ],
    })
    expect(rows[0].completed).toBe(true)
    expect(rows[0].submittedValueText).toBe('2026-12-10')
    expect(rows[0].imageUrl).toBeNull()
  })
})
