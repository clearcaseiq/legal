import { describe, expect, it } from 'vitest'
import { generateDemandLetter } from './demand-letter'

const input = {
  assessment: { id: 'cmxyz7ilp001hqup1lj1pzf7h', claimType: 'auto', venueState: 'CA' },
  facts: { incident: { date: '2026-11-02' }, intakeData: { narrative: 'I was stopped at a red light and was hit from behind.' } },
  targetAmount: 15000,
  recipient: { name: 'Adjuster', address: '1 Carrier Way' },
}

describe('who signs a self-help letter', () => {
  it('signs with the name and contact typed on the demand page, and names the claimant in the Re: line', () => {
    const letter = generateDemandLetter({ ...input, mode: 'pro_se', sender: { name: '  Sri Reddy ', contact: 'sri@example.com' } })
    expect(letter).toContain('Sincerely,\n\nSri Reddy\nsri@example.com')
    expect(letter).toContain('Claimant: Sri Reddy')
    expect(letter).not.toContain('[Your Name]')
    expect(letter).not.toContain('[Your Contact Information]')
  })

  it('keeps the placeholders when nothing was typed, so the gap is visible', () => {
    const letter = generateDemandLetter({ ...input, mode: 'pro_se', sender: { name: ' ', contact: '' } })
    expect(letter).toContain('[Your Name]\n[Your Contact Information]')
  })

  it('ignores a sender on an attorney letter', () => {
    const letter = generateDemandLetter({ ...input, mode: 'represented', sender: { name: 'Sri Reddy', contact: 'sri@example.com' } })
    expect(letter).not.toContain('Sri Reddy')
    expect(letter).not.toContain('sri@example.com')
  })
})
