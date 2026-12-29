/**
 * Strict calendar dates for legal deadlines.
 *
 * `new Date('2023-02-30')` silently becomes March 2, and `new Date('03/04/2023')`
 * guesses a day/month order. Either can put a claim on the wrong side of a
 * statutory amendment, so nothing here guesses: a date is valid, missing,
 * ambiguous or invalid.
 */
export type LegalDate =
  | {
      status: 'valid'
      /** Calendar day as written (YYYY-MM-DD). */
      day: string
      /**
       * Earliest calendar day it could be locally. A UTC timestamp can be the
       * evening before in every U.S. time zone; otherwise the same as `day`.
       */
      earliestDay: string
    }
  | { status: 'missing' | 'ambiguous' | 'invalid' }

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function calendarDay(year: number, month: number, day: number): string | null {
  if (year < 1900 || month < 1 || month > 12 || day < 1) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function parseLegalDate(value: string | Date | null | undefined): LegalDate {
  if (value == null) return { status: 'missing' }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? { status: 'invalid' } : parseLegalDate(value.toISOString())
  }
  if (typeof value !== 'string') return { status: 'invalid' }
  const raw = value.trim()
  if (!raw) return { status: 'missing' }

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](.+))?$/.exec(raw)
  if (iso) {
    const day = calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    if (!day) return { status: 'invalid' }
    const time = iso[4]
    if (!time) return { status: 'valid', day, earliestDay: day }
    if (Number.isNaN(new Date(raw).getTime())) return { status: 'invalid' }
    // Midnight and noon UTC are how a bare calendar date is stored, not a real time.
    const isUtc = /(?:Z|[+-]00:?00)$/i.test(time)
    const dateOnly = /^(?:00|12):00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)$/i.test(time)
    return { status: 'valid', day, earliestDay: isUtc && !dateOnly ? addDays(day, -1) : day }
  }

  // Year or year-month: real, but not a day.
  if (/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(raw)) return { status: 'ambiguous' }

  const slash = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(raw)
  if (slash) {
    const [first, second, year] = [Number(slash[1]), Number(slash[2]), Number(slash[3])]
    const monthFirst = calendarDay(year, first, second)
    const dayFirst = calendarDay(year, second, first)
    if (monthFirst && dayFirst && monthFirst !== dayFirst) return { status: 'ambiguous' }
    const day = monthFirst ?? dayFirst
    return day ? { status: 'valid', day, earliestDay: day } : { status: 'invalid' }
  }
  return { status: 'invalid' }
}
