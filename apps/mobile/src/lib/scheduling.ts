/** Booking-link settings rules, matching the web SchedulingSettingsPage. */

export type EditableSlot = { startTime: string; endTime: string }
export type EditableDay = { dayOfWeek: number; label: string; isAvailable: boolean; slots: EditableSlot[] }

export const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
]

/** What the web slug input allows while typing: lowercase letters, digits and single dashes. */
export function normalizeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-')
}

export function slugError(slug: string): string | null {
  const next = slug.trim()
  return next.length < 3 || !/^[a-z0-9-]+$/.test(next) ? 'Use at least 3 lowercase letters, numbers or dashes.' : null
}

export function normalizeDays(availability: { dayOfWeek: number; label: string; isAvailable: boolean; slots?: EditableSlot[] }[]): EditableDay[] {
  return availability.map((d) => ({
    dayOfWeek: d.dayOfWeek,
    label: d.label,
    isAvailable: d.isAvailable,
    slots: d.slots && d.slots.length ? d.slots.map((s) => ({ startTime: s.startTime, endTime: s.endTime })) : [{ startTime: '09:00', endTime: '17:00' }],
  }))
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10))
  return h * 60 + m
}

/** Add hours to "HH:MM", clamped to 23:59. */
export function bumpHour(hhmm: string, hours: number): string {
  const total = Math.min(toMin(hhmm) + hours * 60, 23 * 60 + 59)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export function nextSlot(day: EditableDay): EditableSlot {
  const last = day.slots[day.slots.length - 1]
  return last && TIME_RE.test(last.endTime) ? { startTime: last.endTime, endTime: bumpHour(last.endTime, 1) } : { startTime: '13:00', endTime: '17:00' }
}

/** First problem with the weekly hours, checked before saving (the time inputs on a phone are free text). */
export function availabilityError(days: EditableDay[]): string | null {
  for (const d of days) {
    if (!d.isAvailable) continue
    const sorted = [...d.slots].sort((a, b) => a.startTime.localeCompare(b.startTime))
    for (const s of sorted) {
      if (!TIME_RE.test(s.startTime) || !TIME_RE.test(s.endTime)) return `${d.label}: use 24-hour times like 09:00 and 17:30.`
      if (toMin(s.endTime) <= toMin(s.startTime)) return `${d.label}: each window must end after it starts.`
    }
    for (let i = 1; i < sorted.length; i++) {
      if (toMin(sorted[i].startTime) < toMin(sorted[i - 1].endTime)) return `${d.label}: time windows overlap.`
    }
  }
  return null
}

export function availabilityPayload(days: EditableDay[]) {
  return days.map((d) => ({
    dayOfWeek: d.dayOfWeek,
    isAvailable: d.isAvailable && d.slots.length > 0,
    slots: d.isAvailable ? d.slots.map((s) => ({ startTime: s.startTime, endTime: s.endTime })) : [],
  }))
}

export function copyDayTo(days: EditableDay[], fromDow: number, targets: number[]): EditableDay[] {
  const source = days.find((d) => d.dayOfWeek === fromDow)
  if (!source) return days
  return days.map((d) =>
    targets.includes(d.dayOfWeek) ? { ...d, isAvailable: source.isAvailable, slots: source.slots.map((s) => ({ ...s })) } : d
  )
}

export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h}h ${m}m` : `${h} hr`
}
