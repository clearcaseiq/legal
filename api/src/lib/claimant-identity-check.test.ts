import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import {
  checkDocumentIdentity,
  claimantNameForAssessment,
  carryConfirmation,
  claimantNamedInText,
  compareToClaimant,
  confirmIdentity,
  nameTokens,
  parseIdentityCheck,
} from './claimant-identity-check'

/** An assessment shaped the way `claimantNameForAssessment` selects it. */
const assessment = (overrides: {
  firstName?: string
  lastName?: string
  facts?: string | null
  userFirstName?: string | null
  userLastName?: string | null
}) => ({
  facts:
    overrides.facts !== undefined
      ? overrides.facts
      : JSON.stringify({
          plaintiffContext: {
            firstName: overrides.firstName ?? 'Dana',
            lastName: overrides.lastName ?? 'Reyes',
          },
        }),
  user: {
    firstName: overrides.userFirstName ?? null,
    lastName: overrides.userLastName ?? null,
  },
})

const onCase = (row: ReturnType<typeof assessment> | null) => {
  vi.mocked(prisma.assessment.findUnique).mockResolvedValue(row as any)
}

beforeEach(() => {
  resetUniversalPrismaMock()
  vi.clearAllMocks()
})

describe('breaking a name into comparable parts', () => {
  it('drops credentials and suffixes that unrelated people share', () => {
    expect(nameTokens('Dana Reyes, MD')).toEqual(['dana', 'reyes'])
    expect(nameTokens('Mr. Peter Okafor Jr')).toEqual(['peter', 'okafor'])
  })

  it('drops single letters so a middle initial is never the only thing in common', () => {
    expect(nameTokens('John A Doe')).toEqual(['john', 'doe'])
    expect(compareToClaimant('John A Doe', 'Mary A Smith')).toBe('mismatch')
  })

  it('has nothing to compare when a name is punctuation or empty', () => {
    expect(nameTokens('   ')).toEqual([])
    expect(nameTokens(null)).toEqual([])
  })
})

describe('comparing a document name to the claimant', () => {
  it('flags a document belonging to an entirely different person', () => {
    expect(compareToClaimant('Peter Okafor', 'Dana Reyes')).toBe('mismatch')
  })

  it('accepts a maiden or married surname, the common legitimate difference', () => {
    expect(compareToClaimant('Jane Doe', 'Jane Smith')).toBe('match')
  })

  it('accepts a nickname against the recorded first name', () => {
    expect(compareToClaimant('Bob Jones', 'Robert Jones')).toBe('match')
  })

  it('ignores case, punctuation and "Last, First" ordering', () => {
    expect(compareToClaimant('REYES, DANA', 'Dana Reyes')).toBe('match')
  })

  /**
   * The documented miss. Two people in one household share a surname, so this
   * check cannot separate them — accepted so that maiden-name warnings do not
   * train attorneys to dismiss the flag unread.
   */
  it('does not separate two people who share a surname', () => {
    expect(compareToClaimant('Mary Smith', 'John Smith')).toBe('match')
  })

  it('reaches no verdict when either side is unreadable', () => {
    expect(compareToClaimant(null, 'Dana Reyes')).toBeNull()
    expect(compareToClaimant('Dana Reyes', '')).toBeNull()
  })
})

describe('finding the claimant in a report that names several people', () => {
  const report =
    'POLICE INCIDENT REPORT WITNESSES Robert Lee Saw Party #2 run the red light. Maria Gonzalez Confirms collision in intersection. Officer David Johnson'

  it('does not count a witness who shares only the first name', () => {
    expect(claimantNamedInText(report, 'Maria Marteen')).toBe('mismatch')
  })

  it('matches on the surname, or on two of the claimant names', () => {
    expect(claimantNamedInText(`${report} DRIVER 1 MARTEEN, M`, 'Maria Marteen')).toBe('match')
    expect(claimantNamedInText('Party 1: Maria Elena Ortiz, driver of vehicle one, traveling north', 'Maria Elena Marteen')).toBe('match')
  })

  it('counts a repeated name once', () => {
    expect(claimantNamedInText(report, 'Maria Marteen Marteen')).toBe('mismatch')
  })
})

describe('an attorney confirming a flagged document', () => {
  const flagged = { verdict: 'mismatch' as const, documentName: 'John Michael Doe', claimantName: 'Maria Marteen', checkedAt: '2026-12-18T00:00:00Z' }

  it('turns the flag into a match and records who confirmed it', () => {
    const confirmed = confirmIdentity(flagged, 'Sridhar Reddy', new Date('2026-12-18T06:00:00Z'))
    expect(confirmed).toMatchObject({ verdict: 'match', documentName: 'John Michael Doe', confirmedBy: 'Sridhar Reddy', confirmedAt: '2026-12-18T06:00:00.000Z' })
  })

  it('survives a re-read while the document prints the same name, but not a different one', () => {
    const confirmed = confirmIdentity(flagged, 'Sridhar Reddy')
    expect(carryConfirmation(confirmed, { ...flagged, documentName: 'JOHN MICHAEL DOE' })?.verdict).toBe('match')
    expect(carryConfirmation(confirmed, { ...flagged, documentName: 'Jane Roe' })?.verdict).toBe('mismatch')
    expect(carryConfirmation(null, flagged)?.verdict).toBe('mismatch')
  })
})

describe('finding the claimant a case belongs to', () => {
  it('prefers the name recorded in facts', async () => {
    onCase(assessment({ firstName: 'Dana', lastName: 'Reyes', userFirstName: 'Guest' }))
    await expect(claimantNameForAssessment('asm-1')).resolves.toBe('Dana Reyes')
  })

  it('falls back to the owning user when facts carry no name', async () => {
    onCase(assessment({ facts: null, userFirstName: 'Dana', userLastName: 'Reyes' }))
    await expect(claimantNameForAssessment('asm-1')).resolves.toBe('Dana Reyes')
  })

  it('does not repeat a last name already stored in the first-name field', async () => {
    onCase(assessment({ firstName: 'Maria Marteen', lastName: 'Marteen' }))
    await expect(claimantNameForAssessment('asm-1')).resolves.toBe('Maria Marteen')
  })

  it('returns nothing rather than throwing when facts will not parse', async () => {
    onCase(assessment({ facts: '{not json' }))
    await expect(claimantNameForAssessment('asm-1')).resolves.toBeNull()
  })

  it('returns nothing for a case that no longer exists', async () => {
    onCase(null)
    await expect(claimantNameForAssessment('gone')).resolves.toBeNull()
  })
})

describe('the verdict stored against a processed document', () => {
  it('records a mismatch with both names, so the attorney can see the conflict', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'medical_records',
      documentName: 'Peter Okafor',
    })
    expect(result).toMatchObject({
      verdict: 'mismatch',
      documentName: 'Peter Okafor',
      claimantName: 'Dana Reyes',
    })
  })

  it('records the match too, so a checked document is distinguishable from an unchecked one', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'bills',
      documentName: 'Dana Reyes',
    })
    expect(result?.verdict).toBe('match')
  })

  it('skips correspondence, which names whoever wrote or received it', async () => {
    onCase(assessment({}))
    await expect(
      checkDocumentIdentity({
        assessmentId: 'asm-1',
        category: 'correspondence',
        documentName: 'Peter Okafor',
      }),
    ).resolves.toBeNull()
    expect(prisma.assessment.findUnique).not.toHaveBeenCalled()
  })

  it('falls back to the whole text when no name could be extracted', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'bills',
      documentName: null,
      documentText: 'CITYVIEW MEDICAL CENTER INVOICE. Visit type emergency. Amount due 50,000.00. Attending physician on file.',
    })
    expect(result).toMatchObject({ verdict: 'mismatch', reason: 'claimant_not_named', claimantName: 'Dana Reyes' })
  })

  it('overrules a misread name when the claimant is named elsewhere on the page', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'medical_records',
      documentName: 'Visit Type',
      documentText: 'Patient Name\n: Dana Reyes\nVisit Type\n: Emergency\nAttending physician: Dr. Robert Anderson',
    })
    expect(result?.verdict).toBe('match')
  })

  const report = (names: string) =>
    `TRAFFIC COLLISION REPORT. Investigating officer: Peter Okafor. Driver 1: ${names}. Narrative: vehicle 1 failed to yield.`

  it('passes a police report that names the claimant anywhere, among other people', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'police_report',
      documentName: 'Peter Okafor',
      documentText: report('REYES, DANA M'),
    })
    expect(result?.verdict).toBe('match')
  })

  it('flags a police report that never mentions the claimant', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'witness_statements',
      documentName: 'John Michael Doe',
      documentText: report('John Michael Doe'),
    })
    expect(result).toMatchObject({ verdict: 'mismatch', reason: 'claimant_not_named', claimantName: 'Dana Reyes' })
  })

  it('leaves a report OCR barely read as unverified', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'police_report',
      documentName: null,
      documentText: 'REPORT 12',
    })
    expect(result).toMatchObject({ verdict: 'unverified', reason: 'no_document_name' })
  })

  it('records a document with no readable name as unverified, not as a pass', async () => {
    onCase(assessment({}))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'insurance_letters',
      documentName: null,
    })
    expect(result).toMatchObject({ verdict: 'unverified', reason: 'no_document_name', claimantName: 'Dana Reyes' })
  })

  it('skips an upload that is not attached to a case', async () => {
    await expect(
      checkDocumentIdentity({
        assessmentId: null,
        category: 'medical_records',
        documentName: 'Peter Okafor',
      }),
    ).resolves.toBeNull()
  })

  it('records unverified when the case has no claimant name to compare against', async () => {
    onCase(assessment({ facts: null }))
    const result = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'medical_records',
      documentName: 'Peter Okafor',
    })
    expect(result).toMatchObject({ verdict: 'unverified', reason: 'no_claimant_name', documentName: 'Peter Okafor' })
  })
})

describe('reading the stored column back', () => {
  it('round-trips a verdict', async () => {
    onCase(assessment({}))
    const written = await checkDocumentIdentity({
      assessmentId: 'asm-1',
      category: 'medical_records',
      documentName: 'Peter Okafor',
    })
    expect(parseIdentityCheck(JSON.stringify(written))?.verdict).toBe('mismatch')
  })

  it('tolerates null and unparseable values', () => {
    expect(parseIdentityCheck(null)).toBeNull()
    expect(parseIdentityCheck('{not json')).toBeNull()
    expect(parseIdentityCheck(JSON.stringify({ verdict: 'maybe' }))).toBeNull()
  })
})
