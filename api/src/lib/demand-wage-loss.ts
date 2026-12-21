/**
 * Lost wages as the employer documents them: rate, the shifts or days missed,
 * hours, and the total, read from the wage verification and checked by
 * arithmetic. Nothing is computed that the document does not print; the
 * letter shows the breakdown only when every figure agrees with the others
 * and with the amount claimed.
 */
export interface WageSegment {
  label: string
  dates: string[]
  /** Hours (or days) per date, when the document states one figure for the group. */
  unitsEach: number | null
  units: number
}

export interface WageBreakdown {
  rate: number
  rateUnit: 'hour' | 'day' | 'week'
  segments: WageSegment[]
  totalUnits: number
  total: number
  reconciles: boolean
  problems: string[]
}

const n = (s: string) => Number(s.replace(/,/g, ''))
const usd = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const UNIT: Record<string, WageBreakdown['rateUnit']> = { hour: 'hour', hr: 'hour', hourly: 'hour', day: 'day', daily: 'day', week: 'week', weekly: 'week' }
const isoOf = (d: string) => {
  const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null
}

const RATE = /\$\s?([\d,]+(?:\.\d{1,2})?)\s*(?:per|an?|\/)\s*(hour|hr|day|week)\b/i
const SEGMENT = /([A-Z][A-Za-z ,'()-]{3,80}?)\s*\((\d+(?:\.\d+)?)\s*(hours?|days?) each\)\s*:\s*((?:\d{1,2}\/\d{1,2}\/\d{4}[,;\s]*(?:and\s+)?)+)\.?\s*(?:Hours|Days|Total)\s*:\s*(\d+(?:\.\d+)?)/g
const TOTAL_UNITS = /\btotal (?:hours|days)(?: (?:lost|missed))?\s*:?\s*(\d+(?:\.\d+)?)/i
const TOTAL_AMOUNT = /\btotal (?:wages?|pay|earnings|income)(?: (?:lost|loss))?\s*:?\s*((?:[^$]{0,60}?\$[\d,]+(?:\.\d{2})?)(?:\s*=\s*\$[\d,]+(?:\.\d{2})?)?)/i

/** The employer's breakdown on one page, or null when the page does not state a rate and a total. */
export function parseWageVerification(text: string): WageBreakdown | null {
  const flat = String(text || '').replace(/\s+/g, ' ')
  const rate = flat.match(RATE)
  const totalLine = flat.match(TOTAL_AMOUNT)
  if (!rate || !totalLine) return null
  // "36 hours x $38.50 = $1,386.00": the total is the amount after "=", else the only amount.
  const amounts = totalLine[1].match(/\$[\d,]+(?:\.\d{2})?/g) ?? []
  const total = n(amounts[amounts.length - 1].slice(1))
  const segments: WageSegment[] = [...flat.matchAll(SEGMENT)].map((m) => ({
    label: m[1].trim(),
    dates: (m[4].match(/\d{1,2}\/\d{1,2}\/\d{4}/g) ?? []).map(isoOf).filter((d): d is string => !!d),
    unitsEach: Number(m[2]),
    units: Number(m[5]),
  }))
  const statedUnits = flat.match(TOTAL_UNITS)
  const totalUnits = statedUnits ? Number(statedUnits[1]) : segments.reduce((s, g) => s + g.units, 0)
  const rateUnit = UNIT[rate[2].toLowerCase()]
  const rateValue = n(rate[1])
  const unitWord = rateUnit === 'day' ? 'days' : 'hours'
  const problems: string[] = []
  for (const g of segments) {
    if (g.unitsEach != null && Math.abs(g.dates.length * g.unitsEach - g.units) > 0.01) {
      problems.push(`${g.label}: ${g.dates.length} dates x ${g.unitsEach} is ${g.dates.length * g.unitsEach}, not ${g.units}`)
    }
  }
  if (segments.length && Math.abs(segments.reduce((s, g) => s + g.units, 0) - totalUnits) > 0.01) {
    problems.push(`the groups add to ${segments.reduce((s, g) => s + g.units, 0)} ${unitWord}, not ${totalUnits}`)
  }
  if (!totalUnits) problems.push(`no ${unitWord} total`)
  else if (rateUnit !== 'week' && Math.abs(totalUnits * rateValue - total) > 0.5) {
    problems.push(`${totalUnits} ${unitWord} x ${usd(rateValue)} is ${usd(totalUnits * rateValue)}, not ${usd(total)}`)
  }
  if (rateUnit === 'week') problems.push('a weekly rate cannot be checked against the days missed')
  return { rate: rateValue, rateUnit, segments, totalUnits, total, reconciles: problems.length === 0, problems }
}

/** The breakdown from the case's employer wage verification, with the file and page to cite. */
export function wageBreakdownFromFiles(
  files: Array<{ id: string; category?: string | null; ocrText?: string | null }>,
): (WageBreakdown & { fileId: string; page: number | null }) | null {
  for (const f of files) {
    if (f.category !== 'wage_verification' || !f.ocrText) continue
    const pages = String(f.ocrText).split('\f')
    for (let i = 0; i < pages.length; i += 1) {
      const parsed = parseWageVerification(pages[i])
      if (parsed) return { ...parsed, fileId: f.id, page: pages.length > 1 ? i + 1 : null }
    }
  }
  return null
}

export const formatUsd = usd
