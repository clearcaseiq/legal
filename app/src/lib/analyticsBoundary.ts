/**
 * Keeps Google Analytics off the screens that carry health information, and
 * tells the tag manager when it is on one.
 *
 * The two tags are no longer held to the same rule. GA4 still renders only on
 * marketing and SEO landing pages, so entering directly on /assess loads no GA
 * snippet; this closes the gap that leaves for a visitor who navigates in from
 * a public page. The tag manager, by contrast, is now loaded on every route
 * from _document so the claimant funnel can be measured — see tagManager.ts —
 * which makes `analytics_blocked` below the only control the app has over it.
 *
 * The site is a single-page app behind a catch-all route. Someone who arrives
 * on a city landing page and then clicks through to the assessment keeps the
 * tag that page loaded, because no navigation happens at the document level.
 * No pageview is sent for that route - SiteAnalytics installs no route listener
 * - but GA4 enhanced measurement fires on its own, and every event it sends
 * carries page_location. On these routes that URL can hold an assessment id or
 * a claim token, which is precisely what must not reach an analytics vendor.
 *
 * Setting `ga-disable-<id>` is GA's own kill switch and stops all of it,
 * including anything enhanced measurement would have sent by itself. Like the
 * Meta Pixel and Clarity, it stays off for the life of the document once the
 * visitor leaves the landing page (see metaPixelGuard.ts): GA4 sends a
 * page_view with the full URL on every history change, and the landing page is
 * the only one marketing attribution needs.
 *
 * A deny list rather than an allow list, deliberately. Deciding "is this page
 * public?" on the client means shipping the landing page corpus - hundreds of
 * entries - to every visitor, and mobile is already carrying more JavaScript
 * than it should. The trade is that a new private route has to be added here;
 * the test alongside this file is what catches the common ones going missing.
 */
import { applyLandingOnlyTracking } from './metaPixelGuard'

/**
 * Route prefixes where no analytics may run.
 *
 * Everything a claimant, attorney or admin reaches after identifying
 * themselves, plus the intake flow, which collects injury and treatment detail
 * before any account exists.
 */
export const SENSITIVE_ROUTE_PREFIXES = [
  '/admin',
  '/assess',
  '/assessment',
  '/assessments',
  '/assistance',
  '/attorney-billing',
  '/attorney-dashboard',
  '/attorney-license-upload',
  '/attorney-onboarding',
  '/attorney-preferences',
  '/attorney-profile',
  '/auth/complete-consent',
  '/book',
  '/booking',
  '/case-tracker',
  '/claim',
  // Zoom's one-time authorization code arrives in the query string.
  '/connect',
  '/consent-management',
  '/dashboard',
  '/demand',
  '/documents',
  '/drafts',
  '/edit-assessment',
  '/evidence-dashboard',
  '/evidence-upload',
  '/firm-dashboard',
  '/firm-settings',
  '/hipaa-authorization',
  '/intake',
  '/intake2',
  '/messaging',
  '/oauth',
  // The routed-case short link; the code identifies a case.
  '/o',
  // Sign-in and account screens: claim tokens and reset tokens arrive in their
  // query strings.
  '/login',
  '/register',
  '/reset-password',
  '/set-password',
  '/verify-email',
  '/payment',
  '/profile',
  '/respond',
  '/results',
  '/rose',
  // Signing-session URLs contain a bearer token and document metadata.
  '/sign',
  '/smart-recommendations',
  '/staff-profile',
  '/video',
] as const

/** Locale-prefixed copies of the same screens, e.g. /es/assess. */
const LOCALE_PREFIXES = ['/es', '/zh']

function stripLocale(pathname: string): string {
  for (const locale of LOCALE_PREFIXES) {
    if (pathname === locale) return '/'
    if (pathname.startsWith(`${locale}/`)) return pathname.slice(locale.length)
  }
  return pathname
}

export function isSensitivePath(pathname: string): boolean {
  const path = stripLocale((pathname || '/').toLowerCase())
  return SENSITIVE_ROUTE_PREFIXES.some(
    // Prefix match on a segment boundary, so /assessments matches but a
    // hypothetical /bookstore does not get caught by /book.
    (prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`),
  )
}

/**
 * Flips the kill switches for the current route.
 *
 * Two of them, because the two tags read different things.
 *
 * `ga-disable-<id>` is gtag's own switch and stops everything the GA snippet
 * would send, enhanced measurement included. It is named for the measurement id
 * because that is the only form GA reads; a generically named flag is ignored.
 *
 * GTM has no equivalent. A container is a remote loader, and the vendor tags it
 * installs do not read gtag's switch, so the only lever available from here is
 * a dataLayer variable the container can be told to respect. `analytics_blocked`
 * is that variable, and it is inert until someone adds a blocking trigger on it
 * in the GTM console — an exception that fires on `analytics_blocked equals
 * true` and attached to the tags that must not run on claimant screens.
 *
 * There is no longer a second line of defence behind it. The container loads on
 * every route now, so until that exception exists every tag in it runs on the
 * intake wizard and the case dashboard. The value is published either way, so
 * the switch is available the moment someone wires it up.
 *
 * No-ops for whichever tag is not configured, which for both is every
 * non-production build.
 */
export function applyAnalyticsBoundary(
  pathname: string,
  measurementId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID,
  scope: Record<string, unknown> | undefined = typeof window === 'undefined'
    ? undefined
    : (window as unknown as Record<string, unknown>),
): void {
  if (!scope) return

  const blocked = isSensitivePath(pathname)

  applyLandingOnlyTracking(pathname, scope)
  if (measurementId) scope[`ga-disable-${measurementId}`] = blocked || scope.__cciqLeftLanding === true

  // Only when GTM is actually on the page: the array is created by its snippet,
  // so its absence means there is no container to signal.
  const dataLayer = scope.dataLayer
  if (Array.isArray(dataLayer)) {
    dataLayer.push({ event: 'analytics_boundary', analytics_blocked: blocked })
  }
}
