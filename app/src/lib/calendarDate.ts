/**
 * Format a legal calendar date (`2026-11-02`, or a timestamp whose date part
 * is the legal day) as that same day everywhere.
 *
 * `new Date('2026-11-02')` is midnight UTC, which is still November 1 anywhere
 * west of Greenwich, so formatting it in the viewer's zone moves an incident
 * date or a filing deadline back a day.
 */
export function formatCalendarDate(
  value: string | null | undefined,
  options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' },
  locale?: string,
): string | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
  if (!match) {
    const parsed = new Date(value)
    return isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString(locale, options)
  }
  const [, y, m, d] = match
  return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).toLocaleDateString(locale, { ...options, timeZone: 'UTC' })
}
