export type VenueOutcomeRow = {
  venueState: string | null
  venueCounty: string | null
  grossAmount: number | null
  openedAt: Date | null
  resolvedAt: Date | null
}

export type VenueIntelligenceRow = {
  venueState: string
  venueCounty: string
  verifiedOutcomes: number
  medianGross: number | null
  medianDaysToResolve: number | null
}

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Venue totals from verified outcomes only. Judge-level patterns are not estimated. */
export function summarizeVenues(rows: VenueOutcomeRow[]): VenueIntelligenceRow[] {
  const groups = new Map<string, VenueOutcomeRow[]>()
  for (const row of rows) {
    const state = String(row.venueState || '').trim().toUpperCase()
    const county = String(row.venueCounty || '').trim()
    if (!state) continue
    const key = `${state}|${county}`
    const list = groups.get(key) || []
    list.push(row)
    groups.set(key, list)
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const [venueState, venueCounty] = key.split('|')
      const days = group
        .map((row) => {
          if (!row.openedAt || !row.resolvedAt) return null
          const span = row.resolvedAt.getTime() - row.openedAt.getTime()
          return span >= 0 ? Math.round(span / (24 * 60 * 60 * 1000)) : null
        })
        .filter((value): value is number => value != null)
      const amounts = group.map((row) => row.grossAmount).filter((value): value is number => value != null && value >= 0)
      return {
        venueState,
        venueCounty: venueCounty || 'Unknown county',
        verifiedOutcomes: group.length,
        medianGross: median(amounts),
        medianDaysToResolve: median(days),
      }
    })
    .sort((a, b) => b.verifiedOutcomes - a.verifiedOutcomes || a.venueState.localeCompare(b.venueState))
}
