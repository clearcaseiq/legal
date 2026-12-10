import { describe, expect, it } from 'vitest'
import { caseTabForSection, groupNotificationsByCase, mobileTargetForNotification, mobileTargetForWebPath } from './webRoutes'

const lead = (id: string, tab: string, sub?: string) => ({
  pathname: '/(app)/lead/[id]',
  params: { id, tab, ...(sub ? { sub } : {}) },
})

describe('mobileTargetForWebPath', () => {
  it('opens case sections on the matching case tab', () => {
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/documents?view=signatures')).toEqual(lead('L1', 'documents'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/insurance')).toEqual(lead('L1', 'claim'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/insurance?letter=1')).toEqual({
      pathname: '/(app)/letter',
      params: { leadId: 'L1', kind: 'carrier' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/medical?letter=1')).toEqual({
      pathname: '/(app)/letter',
      params: { leadId: 'L1', kind: 'provider' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/negotiation')).toEqual(lead('L1', 'resolution'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/workflow')).toEqual(lead('L1', 'tasks', 'workflow'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/copilot')).toEqual(lead('L1', 'tasks', 'copilot'))
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/rose')).toEqual(lead('L1', 'tasks', 'rose'))
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/referrals')).toEqual(lead('L1', 'billing'))
    expect(mobileTargetForWebPath('/attorney-dashboard/leadgen/matches/L1/overview')).toEqual(lead('L1', 'overview'))
  })

  it('opens the send-for-signature form for ?doc= deep links', () => {
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/L1/documents?view=signatures&doc=retainer')).toEqual({
      pathname: '/(app)/send-signature',
      params: { leadId: 'L1', doc: 'retainer' },
    })
  })

  it('accepts absolute URLs and unknown sections fall back to Overview', () => {
    expect(mobileTargetForWebPath('https://www.clearcaseiq.com/attorney-dashboard/cases/L1/tasks')).toEqual(lead('L1', 'tasks', 'queue'))
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/L1/whatever')).toEqual(lead('L1', 'overview'))
  })

  it('opens ClearCaseIQ Sign sessions in-app', () => {
    expect(mobileTargetForWebPath('/sign/session/tokABC')).toEqual({
      pathname: '/(app)/sign-session',
      params: { token: 'tokABC' },
    })
    expect(mobileTargetForWebPath('https://www.clearcaseiq.com/sign/session/tokXYZ')).toEqual({
      pathname: '/(app)/sign-session',
      params: { token: 'tokXYZ' },
    })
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
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/tasks?tab=deadlines')).toEqual({ pathname: '/(app)/deadlines' })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/deadlines')).toEqual({ pathname: '/(app)/deadlines' })
    expect(mobileTargetForWebPath('/attorney-dashboard/leadgen/matches?caseType=auto_accident')).toEqual({
      pathname: '/(app)/new-matches',
      params: { caseType: 'auto_accident' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/active?stage=retained&caseType=slip_and_fall')).toEqual({
      pathname: '/(app)/(tabs)/inbox',
      params: { filter: 'all', stage: 'retained', caseType: 'slip_and_fall' },
    })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/calendar')).toEqual({ pathname: '/(app)/(tabs)/calendar' })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/calendar?tab=booking')).toEqual({ pathname: '/(app)/scheduling' })
  })

  it('opens the attorney profile on the same tab', () => {
    expect(mobileTargetForWebPath('/attorney-profile?tab=practice')).toEqual({ pathname: '/(app)/attorney-profile', params: { tab: 'practice' } })
    expect(mobileTargetForWebPath('/attorney-profile')).toEqual({ pathname: '/(app)/attorney-profile' })
    expect(mobileTargetForWebPath('/attorney-preferences')).toEqual({ pathname: '/(app)/attorney-profile', params: { tab: 'preferences' } })
    expect(mobileTargetForWebPath('/attorney-dashboard/settings/profile')).toEqual({ pathname: '/(app)/attorney-profile' })
  })

  it('opens firm settings', () => {
    expect(mobileTargetForWebPath('/firm-settings')).toEqual({ pathname: '/(app)/firm-settings' })
  })

  it('opens the firm dashboard on the requested tab', () => {
    expect(mobileTargetForWebPath('/firm-dashboard')).toEqual({ pathname: '/(app)/firm-dashboard' })
    expect(mobileTargetForWebPath('/firm-dashboard?tab=team')).toEqual({ pathname: '/(app)/firm-dashboard', params: { tab: 'team' } })
    expect(mobileTargetForWebPath('/attorney-dashboard/cases/firm')).toEqual({ pathname: '/(app)/firm-dashboard' })
    expect(mobileTargetForWebPath('/attorney-dashboard/overview')).toEqual({ pathname: '/(app)/firm' })
  })

  it('opens plan & payments, keeping a Stripe return status', () => {
    expect(mobileTargetForWebPath('/attorney-billing')).toEqual({ pathname: '/(app)/attorney-billing' })
    expect(mobileTargetForWebPath('/attorney-billing?status=payment_method_saved')).toEqual({
      pathname: '/(app)/attorney-billing',
      params: { status: 'payment_method_saved' },
    })
  })

  it('returns null for pages the app does not have', () => {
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
    expect(
      mobileTargetForNotification({
        type: 'attorney.countersign_needed',
        leadId: 'L1',
        link: 'https://www.clearcaseiq.com/sign/session/tokCS',
      })
    ).toEqual({ pathname: '/(app)/sign-session', params: { token: 'tokCS' } })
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
