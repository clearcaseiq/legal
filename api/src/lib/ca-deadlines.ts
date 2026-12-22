import { calculateSOL, deadlineState, type DeadlineInput } from './deadline-engine'

export type CaseDeadline = {
  key: string
  label: string
  dueAt: string
  basis: string
}

/**
 * Deadline calculation from the incident date. This is not a court docket
 * and it does not file anything. Government-claim timing is included only when
 * the case is marked as involving a public entity.
 */
export function buildCaseDeadlines(input: {
  incidentDate: string
  venueState: string
  claimType: string
  publicEntity?: boolean
  /** Discovery, death, birth and defendant facts, when the case records them. */
  facts?: DeadlineInput
}): CaseDeadline[] {
  const sol = calculateSOL(input.incidentDate, { state: input.venueState }, input.claimType, {
    ...input.facts,
    ...(input.publicEntity ? { defendantType: 'government' as const } : {}),
  })
  const deadlines: CaseDeadline[] = [
    {
      key: 'sol',
      label: 'Statute of limitations',
      dueAt: sol.expiresAt.toISOString(),
      basis: sol.rule.notes || `${sol.rule.years} year limitation for this state and claim type.`,
    },
  ]
  if (sol.governmentClaim) {
    const california = deadlineState(input.venueState) === 'CA'
    deadlines.push({
      key: california ? 'ca_government_claim' : 'government_claim',
      label: california ? 'California government claim' : 'Government claim notice',
      dueAt: sol.governmentClaim.dueAt.toISOString(),
      basis: `${sol.governmentClaim.basis} Confirm the defendant is a public entity and when the claim accrued.`,
    })
  }
  return deadlines
}
