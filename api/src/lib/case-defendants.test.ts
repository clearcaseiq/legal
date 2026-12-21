import { describe, expect, it } from 'vitest'
import { resolveDefendants } from './case-defendants'

describe('resolveDefendants', () => {
  const intake = { incident: { otherDriverName: 'Intake Guess' } }

  it('prefers every Parties-tab defendant over any other source', () => {
    expect(
      resolveDefendants({
        facts: intake,
        recorded: [{ name: 'Dale Fictitious-Driver' }, { name: 'Acme Fleet LLC' }],
        liabilityDefendantName: 'Liability Name',
        policies: [{ insuredParty: 'defendant', insuredName: 'Policy Name' }],
      }),
    ).toEqual([
      { name: 'Dale Fictitious-Driver', source: 'parties' },
      { name: 'Acme Fleet LLC', source: 'parties' },
    ])
  })

  it('falls back through the Liability record, the defendant policy, then intake', () => {
    expect(resolveDefendants({ facts: intake, liabilityDefendantName: 'Liability Name' })[0]).toEqual({ name: 'Liability Name', source: 'liability' })
    expect(resolveDefendants({ facts: intake, policies: [{ insuredParty: 'client', insuredName: 'Client' }, { insuredParty: 'defendant', insuredName: 'Policy Name' }] })[0]).toEqual({ name: 'Policy Name', source: 'policy' })
    expect(resolveDefendants({ facts: intake })[0]).toEqual({ name: 'Intake Guess', source: 'intake' })
  })

  it('ignores blank rows and returns nothing when no source names anyone', () => {
    expect(resolveDefendants({ facts: {}, recorded: [{ name: '  ' }, { name: null }] })).toEqual([])
  })
})
