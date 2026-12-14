import { describe, expect, it } from 'vitest'
import { canRoleOpenRoute, routeFromSegments } from './routeGuards'

describe('mobile role route guards', () => {
  it('lets the attorney app keep its existing app routes', () => {
    expect(canRoleOpenRoute('attorney', '/(app)/firm-dashboard')).toBe(true)
    expect(canRoleOpenRoute('attorney', '/(app)/lead/lead-1')).toBe(true)
  })

  it('allows only claimant-safe app routes for plaintiffs', () => {
    expect(canRoleOpenRoute('plaintiff', '/(app)/(tabs)/messages')).toBe(true)
    expect(canRoleOpenRoute('plaintiff', '/(app)/offer/event-1')).toBe(true)
    expect(canRoleOpenRoute('plaintiff', '/(app)/sign-session')).toBe(true)
    expect(canRoleOpenRoute('plaintiff', '/(app)/firm-dashboard')).toBe(false)
    expect(canRoleOpenRoute('plaintiff', '/(app)/lead/lead-1')).toBe(false)
    expect(canRoleOpenRoute('plaintiff', '/(app)/attorney-billing')).toBe(false)
  })

  it('normalizes Expo Router segments', () => {
    expect(routeFromSegments(['(app)', 'offer', 'event-1'])).toBe('/(app)/offer/event-1')
  })
})
