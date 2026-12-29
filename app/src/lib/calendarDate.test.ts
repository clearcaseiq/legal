import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCalendarDate } from './calendarDate'

describe('formatCalendarDate', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['America/Los_Angeles', 'Pacific/Honolulu', 'America/New_York', 'UTC', 'Pacific/Auckland'])(
    'keeps the QA case 4 incident on November 2, 2026 in %s',
    (tz) => {
      vi.stubEnv('TZ', tz)
      expect(formatCalendarDate('2026-11-02', undefined, 'en-US')).toBe('November 2, 2026')
    },
  )

  it('reads a filing-deadline timestamp as its legal day', () => {
    expect(formatCalendarDate('2028-11-02T12:00:00.000Z', { month: 'short', day: 'numeric', year: 'numeric' }, 'en-US')).toBe('Nov 2, 2028')
  })

  it('returns null for nothing or nonsense', () => {
    expect(formatCalendarDate(null)).toBeNull()
    expect(formatCalendarDate('not a date')).toBeNull()
  })

  it('shows the bug it replaces: the old formatting moved the date back a day in California', () => {
    const old = new Date('2026-11-02').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })
    expect(old).toBe('November 1, 2026')
  })
})
