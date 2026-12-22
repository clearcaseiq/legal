/**
 * The incident description to show the claimant.
 *
 * `incident.narrative` is a summary built for the valuation model and ends in
 * intake codes ("crashType: rear_end. faultParty: other_driver"). Show the
 * words the claimant typed, or the summary without its coded parts.
 */
export function customerNarrative(facts: any): string | null {
  const own = typeof facts?.intakeData?.narrative === 'string' ? facts.intakeData.narrative.trim() : ''
  if (own) return own
  const summary = typeof facts?.incident?.narrative === 'string' ? facts.incident.narrative : ''
  const kept = summary
    .split(/\.\s+/)
    .map((part: string) => part.trim().replace(/\.+$/, ''))
    .filter((part: string) => part && !/^[A-Za-z]+:\s*\S+$/.test(part) && !/^[a-z]+(?:_[a-z0-9]+)+$/.test(part))
  return kept.length ? `${kept.join('. ')}.` : null
}
