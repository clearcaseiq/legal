import Constants from 'expo-constants'

export type AppVariant = 'attorney' | 'plaintiff'
export type MobileSessionRole = 'attorney' | 'plaintiff'

export function resolveAppVariant(value: unknown): AppVariant {
  return value === 'plaintiff' ? 'plaintiff' : 'attorney'
}

export function isRoleAllowedForVariant(
  variant: AppVariant,
  role: MobileSessionRole | null | undefined
): boolean {
  return role === variant
}

/**
 * Which branded build is running. Set at build time by APP_VARIANT in
 * app.config.js and surfaced through expo-constants `extra.appVariant`.
 * Defaults to 'attorney' so existing attorney builds are unaffected.
 */
export const APP_VARIANT: AppVariant =
  resolveAppVariant(Constants.expoConfig?.extra?.appVariant)

export const IS_PLAINTIFF_APP = APP_VARIANT === 'plaintiff'
export const IS_ATTORNEY_APP = APP_VARIANT === 'attorney'
