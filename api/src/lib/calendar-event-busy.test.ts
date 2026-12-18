import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({
  prisma: {
    attorney: { findUnique: vi.fn() },
    user: { findFirst: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
  },
}))

import { prisma } from './prisma'
import { calendarEventBusy, expandOccurrences } from './calendar-event-busy'

const from = new Date('2026-12-18T08:00:00Z')
const to = new Date('2026-12-19T08:00:00Z')

describe('calendarEventBusy', () => {
  beforeEach(() => {
    vi.mocked(prisma.attorney.findUnique).mockResolvedValue({ email: 'att@firm.com' } as any)
    vi.mocked(prisma.user.findFirst).mockResolvedValue({ id: 'user-att' } as any)
  })

  it('turns a blocked event into busy time for that day', async () => {
    vi.mocked(prisma.calendarEvent.findMany).mockResolvedValue([
      { startAt: new Date('2026-12-18T21:00:00Z'), endAt: new Date('2026-12-18T23:00:00Z'), repeatFreq: null, repeatUntil: null },
    ] as any)
    await expect(calendarEventBusy('att-1', from, to)).resolves.toEqual([
      { scheduledAt: new Date('2026-12-18T21:00:00Z'), duration: 120 },
    ])
  })

  it('includes events the attorney owns or is attending', async () => {
    vi.mocked(prisma.calendarEvent.findMany).mockResolvedValue([])
    await calendarEventBusy('att-1', from, to)
    const where = vi.mocked(prisma.calendarEvent.findMany).mock.calls.at(-1)?.[0]?.where as any
    expect(where.AND[0].OR).toEqual([
      { attorneyId: 'att-1' },
      { attendees: { some: { userId: 'user-att', attend: true } } },
    ])
  })

  it('expands a weekly block into the requested day', async () => {
    vi.mocked(prisma.calendarEvent.findMany).mockResolvedValue([
      { startAt: new Date('2026-12-04T21:00:00Z'), endAt: new Date('2026-12-04T22:00:00Z'), repeatFreq: 'weekly', repeatUntil: null },
    ] as any)
    await expect(calendarEventBusy('att-1', from, to)).resolves.toEqual([
      { scheduledAt: new Date('2026-12-18T21:00:00Z'), duration: 60 },
    ])
  })
})

describe('expandOccurrences', () => {
  it('skips a one-off event outside the window', () => {
    expect(
      expandOccurrences(
        { startAt: new Date('2026-12-17T21:00:00Z'), endAt: new Date('2026-12-17T22:00:00Z'), repeatFreq: null, repeatUntil: null },
        from,
        to,
      ),
    ).toEqual([])
  })
})
