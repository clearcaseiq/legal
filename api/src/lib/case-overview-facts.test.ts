import { describe, expect, it } from 'vitest'
import { caseLifecycle, damagesOnFile, factSummary, matterOpened } from './case-overview-facts'

describe('caseLifecycle', () => {
  it('reports the persisted stage with when it was entered and any litigation track', () => {
    const at = new Date('2026-12-17T10:00:00Z')
    expect(
      caseLifecycle({ caseStage: 'NEGOTIATION', caseStageAt: at, litigationStatus: 'discovery', leadStatus: 'retained' }),
    ).toMatchObject({ stage: 'NEGOTIATION', label: 'Negotiation', enteredAt: at.toISOString(), litigationStatus: 'discovery', closed: false })
  })

  it('treats a closed status as closed whatever the stage says, and drops "none" litigation', () => {
    expect(caseLifecycle({ caseStage: 'NEGOTIATION', status: 'settled', litigationStatus: 'none' })).toMatchObject({
      label: 'Closed',
      closed: true,
      litigationStatus: null,
    })
  })

  it('names the intake position before a case has a stage', () => {
    expect(caseLifecycle({ leadStatus: 'submitted' }).label).toBe('Awaiting acceptance')
    expect(caseLifecycle({ caseStage: 'bogus' }).stage).toBeNull()
  })
})

describe('matterOpened', () => {
  it('uses the executed retainer, then the retained date, then the record creation', () => {
    expect(matterOpened({ retainerConfirmedAt: '2026-11-02T00:00:00Z', convertedAt: '2026-11-05T00:00:00Z' })).toEqual({ at: '2026-11-02T00:00:00.000Z', basis: 'retainer' })
    expect(matterOpened({ convertedAt: '2026-11-05T00:00:00Z', submittedAt: '2026-10-01T00:00:00Z' }).basis).toBe('retained')
    expect(matterOpened({ submittedAt: '2026-10-01T00:00:00Z' })).toEqual({ at: '2026-10-01T00:00:00.000Z', basis: 'created' })
    expect(matterOpened({})).toEqual({ at: null, basis: null })
  })
})

describe('damagesOnFile', () => {
  it('reports medical charges with their provenance and sums the economic loss on file', () => {
    expect(damagesOnFile({ med_charges: 9804, med_paid: 0, wage_loss: 2856, med_charges_source: 'documented' })).toEqual({
      medicalCharges: 9804,
      medicalChargesSource: 'documented',
      medicalPaid: null,
      wageLoss: 2856,
      economicTotal: 12660,
    })
  })

  it('labels an unknown source as self-reported and leaves totals empty with nothing on file', () => {
    expect(damagesOnFile({ med_charges: 5000 }).medicalChargesSource).toBe('self_reported')
    expect(damagesOnFile(undefined).economicTotal).toBeNull()
  })
})

describe('factSummary', () => {
  it('states the incident, the parties and the treatment on file', () => {
    const lines = factSummary({
      claimType: 'auto',
      facts: { incident: { date: '2026-08-14' } },
      venue: 'Los Angeles, CA',
      defendants: [{ name: 'Dale Fictitious-Driver', source: 'parties' }],
      providerCount: 3,
      latestTreatmentDate: '2026-11-20',
      treatmentPosture: 'complete',
    })
    expect(lines[0]).toMatch(/on Aug 14, 2026 in Los Angeles, CA, against Dale Fictitious-Driver\.$/)
    expect(lines[1]).toBe('3 providers on file · last visit Nov 20, 2026 · treatment complete.')
  })

  it('says when no treatment is on file', () => {
    const lines = factSummary({ claimType: 'auto', facts: {}, venue: null, defendants: [], providerCount: 0, latestTreatmentDate: null, treatmentPosture: null })
    expect(lines).toEqual([expect.stringMatching(/\.$/), 'No treatment records on file yet.'])
  })
})
