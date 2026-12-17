/**
 * Open a signing link inside the app, carrying the page to come back to.
 *
 * Signing links are absolute (they are also emailed). Opened in the same tab
 * with `?return=`, the signing page's Back can land on the page the attorney
 * left; a link on another host is returned unchanged.
 */
export function signingHref(url: string, returnTo: string): string {
  let parsed: URL
  try {
    parsed = new URL(url, window.location.origin)
  } catch {
    return url
  }
  if (!parsed.pathname.startsWith('/sign/')) return url
  const sameApp = parsed.origin === window.location.origin || /(^|\.)clearcaseiq\.com$/i.test(parsed.hostname)
  if (!sameApp) return url
  parsed.searchParams.set('return', returnTo)
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function currentAppPath(): string {
  return `${window.location.pathname}${window.location.search}`
}
