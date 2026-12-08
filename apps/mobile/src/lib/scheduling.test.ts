import { describe, expect, it } from 'vitest'
import { availabilityError, availabilityPayload, bumpHour, copyDayTo, normalizeDays, normalizeSlug, slugError } from './scheduling'

const days = normalizeDays([
  { dayOfWeek: 1, label: 'Monday', isAvailable: true, slots: [{ startTime: '09:00', endTime: '12:00' }] },
  { dayOfWeek: 2, label: 'Tuesday', isAvailable: false, slots: [] },
])

describe('scheduling', () => {
  it('normalizes and validates the booking slug like the web', () => {
    expect(normalizeSlug('Jane Doe!!Law')).toBe('jane-doe-law')
    expect(slugError('ab')).toMatch(/at least 3/)
    expect(slugError('jane-doe')).toBeNull()
  })

  it('seeds empty days with 9 to 5 and clamps bumped hours', () => {
    expect(days[1].slots).toEqual([{ startTime: '09:00', endTime: '17:00' }])
    expect(bumpHour('23:30', 1)).toBe('23:59')
  })

  it('rejects malformed, reversed and overlapping windows', () => {
    expect(availabilityError(days)).toBeNull()
    const bad = (slots: { startTime: string; endTime: string }[]) => [{ ...days[0], slots }]
    expect(availabilityError(bad([{ startTime: '9am', endTime: '12:00' }]))).toMatch(/24-hour/)
    expect(availabilityError(bad([{ startTime: '12:00', endTime: '09:00' }]))).toMatch(/end after/)
    expect(availabilityError(bad([{ startTime: '09:00', endTime: '12:00' }, { startTime: '11:00', endTime: '13:00' }]))).toMatch(/overlap/)
  })

  it('copies a day and builds the save payload', () => {
    const copied = copyDayTo(days, 1, [2])
    expect(copied[1].isAvailable).toBe(true)
    expect(copied[1].slots).toEqual([{ startTime: '09:00', endTime: '12:00' }])
    expect(availabilityPayload(days)[1]).toEqual({ dayOfWeek: 2, isAvailable: false, slots: [] })
  })
})
