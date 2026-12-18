import { prisma } from './prisma'

/** Expand a stored event into occurrences overlapping [from, to). */
export function expandOccurrences(
  ev: { startAt: Date; endAt: Date; repeatFreq: string | null; repeatUntil: Date | null },
  from: Date,
  to: Date,
): Array<{ start: Date; end: Date; idx: number }> {
  const durationMs = Math.max(ev.endAt.getTime() - ev.startAt.getTime(), 0)
  const out: Array<{ start: Date; end: Date; idx: number }> = []
  if (!ev.repeatFreq) {
    if (ev.startAt.getTime() < to.getTime() && ev.endAt.getTime() > from.getTime()) {
      out.push({ start: ev.startAt, end: ev.endAt, idx: 0 })
    }
    return out
  }
  const until = ev.repeatUntil ? new Date(Math.min(ev.repeatUntil.getTime(), to.getTime())) : to
  const base = new Date(ev.startAt)
  const baseDay = base.getDate()
  const dayMs = 1000 * 60 * 60 * 24

  // Occurrence n counted from the base start. Monthly is anchored to the base
  // month + n and the day is clamped to that month's length, so a 31st-of-the-
  // month event lands on the last day of shorter months instead of drifting
  // (setMonth(+1) on Jan 31 rolled forward to Mar 3 and stayed wrong after).
  const occurrenceStart = (n: number): Date => {
    if (ev.repeatFreq === 'weekly') {
      const d = new Date(base)
      d.setDate(base.getDate() + n * 7)
      return d
    }
    if (ev.repeatFreq === 'monthly') {
      const d = new Date(base)
      d.setDate(1)
      d.setMonth(base.getMonth() + n)
      const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
      d.setDate(Math.min(baseDay, daysInMonth))
      return d
    }
    // daily (and any unexpected value falls back to daily-safe stepping)
    const d = new Date(base)
    d.setDate(base.getDate() + n)
    return d
  }

  // Skip ahead to just before the window so a long-running daily/weekly event
  // (whose base start may be years before `from`) is not truncated by the loop
  // guard before its in-window occurrences are ever reached.
  let startN = 0
  if (ev.repeatFreq === 'weekly') {
    startN = Math.max(0, Math.floor((from.getTime() - base.getTime()) / (dayMs * 7)) - 1)
  } else if (ev.repeatFreq === 'monthly') {
    startN = Math.max(
      0,
      (from.getFullYear() - base.getFullYear()) * 12 + (from.getMonth() - base.getMonth()) - 1,
    )
  } else {
    startN = Math.max(0, Math.floor((from.getTime() - base.getTime()) / dayMs) - 1)
  }

  let idx = startN
  let guard = 0
  while (guard < 5000) {
    const start = occurrenceStart(idx)
    if (start.getTime() > until.getTime()) break
    const end = new Date(start.getTime() + durationMs)
    if (start.getTime() < to.getTime() && end.getTime() > from.getTime()) {
      out.push({ start, end, idx })
    }
    idx += 1
    guard += 1
  }
  return out
}

/**
 * Time the attorney blocked on the in-app calendar (events they own or are
 * attending), as busy entries for slot and conflict checks. Synced Google /
 * Outlook time lives in AttorneyCalendarBusyBlock and is counted separately.
 */
export async function calendarEventBusy(
  attorneyId: string,
  from: Date,
  to: Date,
): Promise<Array<{ scheduledAt: Date; duration: number }>> {
  const attorney = await prisma.attorney.findUnique({ where: { id: attorneyId }, select: { email: true } })
  const user = attorney?.email
    ? await prisma.user.findFirst({ where: { email: attorney.email }, select: { id: true } })
    : null
  const events = await prisma.calendarEvent.findMany({
    where: {
      AND: [
        {
          OR: [
            { attorneyId },
            ...(user ? [{ attendees: { some: { userId: user.id, attend: true } } }] : []),
          ],
        },
        { startAt: { lt: to } },
        { OR: [{ endAt: { gt: from } }, { repeatFreq: { not: null } }] },
      ],
    },
    select: { startAt: true, endAt: true, repeatFreq: true, repeatUntil: true },
  })
  return events.flatMap((ev) =>
    expandOccurrences(ev, from, to).map((occ) => ({
      scheduledAt: occ.start,
      duration: Math.max(1, Math.round((occ.end.getTime() - occ.start.getTime()) / 60000)),
    })),
  )
}
