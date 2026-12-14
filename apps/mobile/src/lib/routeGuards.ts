import type { MobileSessionRole } from './appVariant'

const PLAINTIFF_APP_ROUTES = [
  '/(app)/(tabs)',
  '/(app)/chat/',
  '/(app)/intake',
  '/(app)/offers',
  '/(app)/offer/',
  '/(app)/sign-session',
] as const

export function routeFromSegments(segments: readonly string[]): string {
  return `/${segments.join('/')}`.replace(/\/+$/, '') || '/'
}

export function canRoleOpenRoute(role: MobileSessionRole, route: string): boolean {
  if (!route.startsWith('/(app)')) return true
  if (role === 'attorney') return true
  return PLAINTIFF_APP_ROUTES.some((allowed) =>
    allowed.endsWith('/') ? route.startsWith(allowed) : route === allowed || route.startsWith(`${allowed}/`)
  )
}

export function safeHomeForRole(role: MobileSessionRole): string {
  return role === 'plaintiff' ? '/(app)/(tabs)' : '/(app)/(tabs)'
}
