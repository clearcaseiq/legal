import { describe, expect, it } from 'vitest'
import { describeImportResult, guessMapping } from './intake'

describe('guessMapping', () => {
  it('matches whole headers, then the leaf of a dotted JSON path', () => {
    expect(guessMapping(['Client First Name', 'client.last_name', 'DOL', 'case.incident_date', 'Email Address'])).toEqual({
      firstName: 'Client First Name',
      lastName: 'client.last_name',
      email: 'Email Address',
      incidentDate: 'DOL',
    })
  })

  it('never maps one column to two fields', () => {
    const m = guessMapping(['notes'])
    expect(Object.values(m)).toEqual(['notes'])
  })
})

describe('describeImportResult', () => {
  it('reports cases and invites separately, as the web does', () => {
    expect(
      describeImportResult(
        { createdCount: 3, duplicateCount: 1, skippedRows: [{}], invites: { sent: 2, noEmail: 1, alreadyInvited: 0, accountExists: 1 } },
        'Clio',
      ),
    ).toBe(
      'Imported 3 cases successfully from Clio. 1 already had an active case on file and was not imported again. 1 skipped. Invited 2 clients to their portal. 1 had no email address on file. 1 email already exists on the platform; those clients can sign in instead.',
    )
    expect(describeImportResult({ createdCount: 0 }, 'Clio')).toBe('No new cases to import.')
  })
})
