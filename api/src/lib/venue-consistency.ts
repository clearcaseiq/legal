/**
 * Where the incident happened and where the case is venued are separate facts.
 * Venue can lawfully sit elsewhere (the defendant's residence, a contract
 * forum), so a mismatch is never corrected automatically: it is surfaced for
 * an attorney to confirm, and the letter must not state the venue as the place
 * of the incident.
 */
import { normalizeCaCounty, resolveCaCounty } from './ca-counties'

const STATE_CODES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT',
  nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT',
  vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
}
const CODES = new Set(Object.values(STATE_CODES))

function stateCode(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim().replace(/\s+\d{5}(-\d{4})?$/, '').trim()
  if (!v) return null
  if (CODES.has(v.toUpperCase()) && v.length === 2) return v.toUpperCase()
  return STATE_CODES[v.toLowerCase()] ?? null
}

export interface IncidentPlace {
  city: string | null
  /** Canonical county, from the location text or a California city lookup. */
  county: string | null
  state: string | null
  /** How the county was reached; `ambiguous` and `none` leave it null. */
  countyVia: 'stated' | 'city' | 'ambiguous' | 'none'
}

/**
 * Read city, county and state from a free-text incident location such as
 * "Telegraph Ave at 40th St, Oakland, CA" or "I-5 near Templin Hwy, Los Angeles County, CA".
 */
export function incidentPlace(location: string | null | undefined): IncidentPlace {
  const parts = String(location ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  let state: string | null = null
  let stateAt = parts.length
  for (let i = parts.length - 1; i >= 0; i--) {
    const code = stateCode(parts[i])
    if (code) {
      state = code
      stateAt = i
      break
    }
  }
  const before = parts.slice(0, stateAt)
  const statedCounty = before.map((p) => /^(.+?)\s+County$/i.exec(p)?.[1]).find(Boolean) ?? null
  const city = !statedCounty && state && before.length > 1 ? before[before.length - 1] : null
  if (statedCounty) {
    const canonical = state === 'CA' ? normalizeCaCounty(statedCounty) : statedCounty
    return { city: null, county: canonical ?? statedCounty, state, countyVia: 'stated' }
  }
  if (state === 'CA' && city) {
    const r = resolveCaCounty({ city })
    if (r.county) return { city, county: r.county, state, countyVia: 'city' }
    return { city, county: null, state, countyVia: r.via === 'ambiguous' ? 'ambiguous' : 'none' }
  }
  return { city, county: null, state, countyVia: 'none' }
}

function countyKey(state: string | null, county: string | null | undefined): string | null {
  if (!county) return null
  const c = state === 'CA' ? normalizeCaCounty(county) ?? county : county
  return c.replace(/\s+county$/i, '').trim().toLowerCase() || null
}

export interface VenueConflict {
  key: string
  title: string
  detail: string
}

/**
 * Disagreements between the incident location and the case venue. Each one is
 * a question for the attorney, not an error: the venue may be right.
 */
export function venueConflicts(input: {
  incidentLocation: string | null | undefined
  venueState: string | null | undefined
  venueCounty: string | null | undefined
}): VenueConflict[] {
  const place = incidentPlace(input.incidentLocation)
  const venueState = stateCode(input.venueState)
  const out: VenueConflict[] = []
  const where = String(input.incidentLocation ?? '').trim()
  if (place.state && venueState && place.state !== venueState) {
    out.push({
      key: `venue-state:${place.state}-${venueState}`,
      title: `The incident was in ${place.state} but the case is venued in ${venueState}`,
      detail: `The incident location is "${where}". Confirm the venue and governing law before the letter is sent.`,
    })
    return out
  }
  const venueCounty = countyKey(venueState ?? place.state, input.venueCounty)
  const incidentCounty = countyKey(place.state, place.county)
  if (venueCounty && incidentCounty && venueCounty !== incidentCounty) {
    const via = place.countyVia === 'city' ? ` (${place.city} is in ${place.county} County)` : ''
    out.push({
      key: `venue-county:${incidentCounty}-${venueCounty}`,
      title: `The incident was in ${place.county} County but the case is venued in ${input.venueCounty!.replace(/\s+county$/i, '')} County`,
      detail: `The incident location is "${where}"${via}. Venue can lawfully lie elsewhere, so confirm it and record why.`,
    })
  }
  return out
}

/** "Alameda County, CA" from the case venue fields, or null. */
export function venueLabel(venueCounty: string | null | undefined, venueState: string | null | undefined): string | null {
  const county = String(venueCounty ?? '').trim().replace(/\s+county$/i, '')
  return [county ? `${county} County` : null, venueState || null].filter(Boolean).join(', ') || null
}
