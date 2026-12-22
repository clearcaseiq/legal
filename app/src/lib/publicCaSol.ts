/**
 * Labels and general filing periods for the public deadline pages.
 *
 * Deadlines themselves come from the API (`/sol/calculate`); nothing here
 * calculates a date.
 */

export type CaSolClaimType =
  | 'auto'
  | 'slip_and_fall'
  | 'dog_bite'
  | 'product'
  | 'medmal'
  | 'wrongful_death'
  | 'workers'

export const CA_SOL_CLAIM_OPTIONS: {
  value: CaSolClaimType
  label: string
  years: number
  note?: string
}[] = [
  { value: 'auto', label: 'Car / auto accident', years: 2 },
  { value: 'slip_and_fall', label: 'Slip and fall / premises', years: 2 },
  { value: 'dog_bite', label: 'Dog bite', years: 2 },
  { value: 'product', label: 'Product liability', years: 2 },
  {
    value: 'medmal',
    label: 'Medical malpractice',
    years: 1,
    note: 'Often one year from discovery or three years from injury, whichever comes first — exceptions apply.',
  },
  {
    value: 'wrongful_death',
    label: 'Wrongful death',
    years: 2,
    note: 'Often measured from the date of death, not the injury date.',
  },
  {
    value: 'workers',
    label: 'Workers’ compensation (admin track)',
    years: 1,
    note: 'Comp claims have separate, often earlier employer-notice rules.',
  },
]

/** Educational default for CA public-entity claim presentation. */
export const CA_GOVERNMENT_CLAIM_MONTHS = 6

export type SolWindowStatus = 'ok' | 'warning' | 'critical' | 'expired'

/** Colour and wording band for a day count the API returned. */
export function windowStatus(daysRemaining: number): SolWindowStatus {
  if (daysRemaining < 0) return 'expired'
  if (daysRemaining <= 90) return 'critical'
  return daysRemaining <= 365 ? 'warning' : 'ok'
}

export function formatDisplayDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

export function statusLabel(status: SolWindowStatus): string {
  switch (status) {
    case 'expired':
      return 'May be past the general deadline'
    case 'critical':
      return 'Urgent — under 90 days'
    case 'warning':
      return 'Approaching — under one year'
    default:
      return 'Within a typical window'
  }
}
