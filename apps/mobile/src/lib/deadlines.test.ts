import { describe, expect, it } from 'vitest'
import { deadlineCountdown, deadlineCounts, filterDeadlines } from './deadlines'

const items = [
  { id: '1', kind: 'sol' as const, severity: 'critical' as const },
  { id: '2', kind: 'task' as const, severity: 'expired' as const },
  { id: '3', kind: 'litigation' as const, severity: 'safe' as const },
]

describe('deadlines', () => {
  it('counts and filters by severity and kind', () => {
    expect(deadlineCounts(items)).toEqual({ expired: 1, critical: 1, warning: 0, sol: 1, litigation: 1, task: 1 })
    expect(filterDeadlines(items, 'expired').map((i) => i.id)).toEqual(['2'])
    expect(filterDeadlines(items, 'sol').map((i) => i.id)).toEqual(['1'])
    expect(filterDeadlines(items, 'all')).toHaveLength(3)
  })

  it('formats the countdown like the web', () => {
    expect(deadlineCountdown(-3).text).toBe('3d overdue')
    expect(deadlineCountdown(0).text).toBe('Due today')
    expect(deadlineCountdown(45)).toEqual({ text: '45d left', tone: 'warning' })
    expect(deadlineCountdown(730).text).toBe('2.0y left')
  })
})
