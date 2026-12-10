/**
 * Open ClearCaseIQ Sign sessions inside the app. Other providers (Dropbox Sign,
 * Documenso, etc.) still leave to the system browser.
 */
import { Linking } from 'react-native'
import { router } from 'expo-router'
import { signSessionTokenFromUrl } from './signSessionUrl'

export { isClearCaseIqSignUrl, signSessionTokenFromUrl, signSessionWebUrl } from './signSessionUrl'

/**
 * Prefer the in-app Sign screen for ClearCaseIQ Sign links; fall back to the
 * system browser for third-party signing URLs.
 */
export function openSignUrl(url: string | null | undefined, opts?: { title?: string | null }): void {
  const raw = (url || '').trim()
  if (!raw) return
  const token = signSessionTokenFromUrl(raw)
  if (token) {
    router.push({
      pathname: '/(app)/sign-session',
      params: {
        token,
        ...(opts?.title ? { title: opts.title } : {}),
        // Keep the original URL when the host differs from WEB_URL (QA, etc.).
        url: raw,
      },
    })
    return
  }
  void Linking.openURL(raw).catch(() => undefined)
}
