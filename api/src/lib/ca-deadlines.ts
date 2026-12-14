import { calculateSOL } from './solRules'

export type CaseDeadline = {
  key: string
  label: string
  dueAt: string
  basis: string
}

/**
 * Deadline calculation from the incident date. This is not a court docket
 * and it does not file anything. California government-claim timing is included
 * only when the case is marked as involving a public entity.
 */
export function buildCaseDeadlines(input: {
  incidentDate: string
  venueState: string
  claimType: string
  publicEntity?: boolean
  now?: Date
}): CaseDeadline[] {
  const sol = calculateSOL(input.incidentDate, { state: input.venueState }, input.claimType)
  const deadlines: CaseDeadline[] = [
    {
      key: 'sol',
      label: 'Statute of limitations',
      dueAt: sol.expiresAt.toISOString(),
      basis: sol.rule.notes || `${sol.rule.years} year limitation for this state and claim type.`,
    },
  ]
  if (String(input.venueState || '').toUpperCase() === 'CA' && input.publicEntity) {
    const due = new Date(input.incidentDate)
    if (Number.isNaN(due.getTime())) throw new Error('Incident date is not a valid date.')
    due.setUTCMonth(due.getUTCMonth() + 6)
    deadlines.push({
      key: 'ca_government_claim',
      label: 'California government claim',
      dueAt: due.toISOString(),
      basis: 'Cal. Gov. Code § 911.2 generally requires a written claim within six months of accrual. Confirm the defendant is a public entity and whether a later discovery rule applies.',
    })
  }
  return deadlines
}
