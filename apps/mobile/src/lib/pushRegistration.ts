import type { MobileSessionRole } from './appVariant'

export function shouldRegisterPushDevice(
  hasAuthToken: boolean,
  role: MobileSessionRole | null | undefined
): boolean {
  return hasAuthToken && (role === 'attorney' || role === 'plaintiff')
}
