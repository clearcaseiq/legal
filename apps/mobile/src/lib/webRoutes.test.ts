import { describe, expect, it } from 'vitest'
import { caseTabForSection, groupNotificationsByCase, mobileTargetForNotification, mobileTargetForWebPath } from './webRoutes'

const lead = (id: string, tab: string) => ({ pathname: '/(app)/lead/[id]', params: { id, tab } })

describe('mobileTargetForWebPath', () => {
  it('opens case sections on the matching case tab', () => {
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/documents?view=signatures')).toEqual(lead('L1', 'documents'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/insurance?letter=1')).toEqual(lead('L1', 'claim'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/negotiation')).toEqual(lead('L1', 'resolution'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/workflow')).toEqual(lead('L1', 'tasks'))
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/referrals')).toEqual(lead('L1', 'billing'))
    expect(mobileTargetForWebPath('/attorney-dashboard/leadgen/matches/L1/overview')).toEqual(lead('L1', 'overview'))
  })

  it('accepts absolute URLs and unknown sections fall back to Overview', () => {
    expect(mobileTargetForWebPath('https://www.clearcaseiq.com/attorney-dashboard/cases/L1/tasks')).toEqual(lead('L1', 'tasks'))
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/whatever')).toEqual(lead('L1', 'overview'))
  })

  it('maps single-case action pages and hubs', () => {
    expect(mobileTargetForWebPath('/attorney-dashboard/request-docs/L1')).toEqual({
      pathname: '/(app)/request-docs',
      params: { leadId: 'L1' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/draft-message/L1?returnTo=%2Fx')).toEqual({
      pathname: '/(app)/lead/[id]',
      params: { id: 'L1', action: 'message' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/messages?tab=team&dm=U9')).toEqual({
      pathname: '/(app)/team/[userId]',
      params: { userId: 'U9' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/tasks')).toEqual({ pathname: '/(app)/tasks' })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/calendar?tab=booking')).toEqual({ pathname: '/(app)/(tabs)/calendar' })
  })

  it('returns null for pages the app does not have', () => {
    expect(mobileTargetForWebPath('/firm-settings')).toBeNull()
    expect(mobileTargetForWebPath('/attorney-profile?tab=practice')).toBeNull()
    expect(mobileTargetForWebPath('mailto:a@b.c')).toBeNull()
  })
})

describe('mobileTargetForNotification', () => {
  it('follows the web priority', () => {
    expect(mobileTargetForNotification({ type: 'attorney.case_routed', leadId: 'L1', link: '/x' })).toEqual(lead('L1', 'overview'))
    expect(mobileTargetForNotification({ type: 'attorney.new_message', leadId: 'L1' })).toEqual({
      pathname: '/(app)/lead/[id]',
      params: { id: 'L1', action: 'message' },
    })
    expect(
      mobileTargetForNotification({ type: 'attorney.other', leadId: 'L1', link: '/attorney-dashboard/cases/L1/liability' })
    ).toEqual(lead('L1', 'claim'))
    expect(mobileTargetForNotification({ type: 'attorney.demand_package_ready', leadId: 'L1' })).toEqual(lead('L1', 'resolution'))
    expect(mobileTargetForNotification({ type: 'x', link: '/attorney-dashboard/cases/calendar' })).toEqual({
      pathname: '/(app)/(tabs)/calendar',
    })
  })
})

describe('helpers', () => {
  it('maps section aliases', () => {
    expect(caseTabForSection('esign')).toBe('documents')
    expect(caseTabForSection('coverage')).toBe('claim')
    expect(caseTabForSection('expenses')).toBe('resolution')
  })

  it('groups notifications by case, newest first', () => {
    const groups = groupNotificationsByCase([
      { caseKey: 'A', caseLabel: 'Case A', read: true, createdAt: '2026-01-01T00:00:00Z' },
      { caseKey: null, read: false, createdAt: '2026-01-03T00:00:00Z' },
      { caseKey: 'A', caseLabel: 'Case A', read: false, createdAt: '2026-01-02T00:00:00Z' },
    ])
    expect(groups.map((g) => [g.key, g.items.length, g.unread])).toEqual([
      ['__general__', 1, 1],
      ['A', 2, 1],
    ])
  })
})
