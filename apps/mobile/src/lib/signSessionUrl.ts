/**
 * Detect ClearCaseIQ Sign session links (`/sign/session/:token`).
 * Third-party providers (Dropbox Sign, Documenso) use other hosts/paths.
 */
import { WEB_URL } from './legalLinks'

const SIGN_SESSION_RE = /\/sign\/session\/([^/?#]+)/i

export function signSessionTokenFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const match = String(url).match(SIGN_SESSION_RE)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

export function isClearCaseIqSignUrl(url: string | null | undefined): boolean {
  return Boolean(signSessionTokenFromUrl(url))
}

/** Absolute web URL for a session token (used by the in-app WebView). */
export function signSessionWebUrl(token: string): string {
  return `${WEB_URL}/sign/session/${encodeURIComponent(token)}`
}
