import { clearStoredAuth, getLoginRedirect } from './auth'
import { apiDebug } from './debug'
import { requestMfa } from './mfa-prompt'
import { caseClaimTokenForRequest } from './pendingRegistration'
import { getApiOrigin } from './runtimeEnv'

// Resolve per request (same-origin proxy on local/LAN). Keep a `baseURL`
// binding — Fast Refresh previously left in-flight modules evaluating the
// removed const and threw ReferenceError: baseURL is not defined.
function resolveBaseUrl() {
  return getApiOrigin()
}

let baseURL = resolveBaseUrl()

if (typeof window !== 'undefined') {
  apiDebug.log('API baseURL:', baseURL || '(same-origin /v1 proxy)')
  apiDebug.log('Web origin:', window.location.origin)
}

type ResponseType = 'json' | 'text' | 'blob'

type RequestConfig = {
  baseURL?: string
  data?: unknown
  headers?: Record<string, string>
  params?: Record<string, string | number | boolean | null | undefined>
  responseType?: ResponseType
  timeout?: number
  url?: string
  method?: string
  signal?: AbortSignal
  /**
   * Extra attempts after a transient failure. Background polls pass 0 so a
   * miss waits for the next tick instead of firing two more requests.
   */
  retries?: number
  /** When true, do not attach the stored Bearer token (guest/anonymous retry). */
  skipAuth?: boolean
}

type ResponseData<T = any> = {
  data: T
  status: number
  statusText: string
  headers: Record<string, string>
  config: RequestConfig
}

type ApiError = Error & {
  code?: string
  config?: RequestConfig
  request?: { url: string; method: string }
  response?: ResponseData
}

const DEFAULT_TIMEOUT = 90000

// Transient failures (a server restart, brief connectivity blip, gateway
// hiccup, or timeout) previously surfaced as a raw "Failed to fetch" error
// anywhere in the app (#45). We now transparently retry idempotent requests a
// couple of times with backoff before giving up, which absorbs the vast
// majority of these intermittent errors.
const RETRYABLE_METHODS = new Set(['get', 'head', 'options'])
const MAX_RETRIES = 2
const RETRY_BASE_DELAY_MS = 400

function delay(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function isTransientError(error: ApiError): boolean {
  if (error.code === 'ERR_CANCELED') return false
  const status = error.response?.status
  // The server asked us to slow down. That is handled separately, once.
  if (status === 429) return false
  // Bad gateway / unavailable / gateway timeout from a proxy or restarting API.
  if (status === 502 || status === 503 || status === 504) return true
  // A request timeout we triggered ourselves.
  if (error.code === 'ECONNABORTED') return true
  // No response at all (network drop, CORS blip, connection reset).
  if (!error.response) return true
  return false
}

/** How long a 429 told us to wait, capped so a page cannot sleep for the whole window. */
function retryAfterDelayMs(error: ApiError): number {
  const headers = error.response?.headers || {}
  const raw = headers['retry-after'] || headers['ratelimit-reset']
  const fallback = 2000
  if (!raw) return fallback
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15_000)
  const when = Date.parse(raw)
  if (Number.isFinite(when)) return Math.min(Math.max(0, when - Date.now()), 15_000)
  return fallback
}

function buildUrl(url: string, params?: RequestConfig['params'], requestBaseUrl?: string) {
  baseURL = resolveBaseUrl()
  const normalizedBaseUrl = requestBaseUrl ?? baseURL
  const target = url.startsWith('http')
    ? new URL(url)
    : new URL(url, normalizedBaseUrl || window.location.origin)

  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    target.searchParams.append(key, String(value))
  })

  if (!normalizedBaseUrl && !url.startsWith('http')) {
    return `${target.pathname}${target.search}`
  }

  return target.toString()
}

function isFormData(value: unknown): value is FormData {
  return typeof FormData !== 'undefined' && value instanceof FormData
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== 'undefined' && value instanceof Blob
}

function shouldSerializeJson(value: unknown) {
  return value !== undefined &&
    value !== null &&
    !isFormData(value) &&
    !isBlob(value) &&
    !(value instanceof URLSearchParams) &&
    typeof value !== 'string'
}

async function parseResponse(response: Response, responseType: ResponseType) {
  if (responseType === 'blob') return response.blob()
  if (responseType === 'text') return response.text()
  if (response.status === 204) return null

  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    return response.json()
  }

  const text = await response.text()
  if (!text) return null

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function normalizeHeaders(headers: Headers) {
  return Object.fromEntries(headers.entries())
}

function createApiError(message: string, config: RequestConfig, request: { url: string; method: string }, extras?: Partial<ApiError>): ApiError {
  const error = new Error(message) as ApiError
  error.name = 'ApiError'
  error.config = config
  error.request = request
  Object.assign(error, extras)
  return error
}

async function request<T = any>(method: string, url: string, data?: unknown, config: RequestConfig = {}): Promise<ResponseData<T>> {
  const token = localStorage.getItem('auth_token')
  const lang = (localStorage.getItem('i18nextLng') || 'en').toLowerCase().slice(0, 2)
  const headers = new Headers(config.headers || {})

  // Always send so messaging translation uses the active UI language (CP-572).
  if (lang === 'es' || lang === 'zh' || lang === 'en') {
    headers.set('X-Language', lang)
  }

  apiDebug.log('API request:', {
    method: method.toUpperCase(),
    url,
    hasToken: !!token,
  })

  // A guest case sent for review is no longer readable by id alone; the browser
  // that created it proves itself with the claim token on every call about it.
  if (!headers.has('X-Case-Claim')) {
    const claim = caseClaimTokenForRequest(url, config.params as Record<string, unknown> | undefined)
    if (claim) headers.set('X-Case-Claim', claim)
  }

  if (token && !config.skipAuth) {
    try {
      const parts = token.split('.')
      if (parts.length === 3) {
        headers.set('Authorization', `Bearer ${token}`)
        apiDebug.log('Token added to request')
      } else {
        apiDebug.log('Invalid token format, not adding to request')
      }
    } catch (error) {
      apiDebug.error('Error processing token:', error)
    }
  } else {
    apiDebug.log(config.skipAuth ? 'skipAuth set, proceeding without auth' : 'No token found, proceeding without auth')
  }

  const requestConfig: RequestConfig = {
    ...config,
    data,
    method,
    url,
    timeout: config.timeout ?? DEFAULT_TIMEOUT,
  }

  // An empty baseURL means same-origin `/v1`, which is now the intended
  // configuration everywhere rather than a misconfiguration.
  //
  // This used to throw "NEXT_PUBLIC_API_URL is not configured … set it in
  // Amplify" whenever the origin resolved empty on a non-local host. That was
  // correct when the web app was built per-environment with the API hostname
  // baked in. The web image is now environment-agnostic: `NEXT_PUBLIC_API_URL`
  // is deliberately unset, `getApiOrigin()` returns '' by design, and nginx
  // proxies `/v1` and `/uploads` to the API on whichever host is serving. The
  // guard therefore fired on exactly the setup it was meant to protect, and
  // blocked every request in production — including sign-in.
  baseURL = resolveBaseUrl()

  let body: BodyInit | undefined
  if (isFormData(data)) {
    body = data
    headers.delete('Content-Type')
  } else if (data instanceof URLSearchParams) {
    body = data
  } else if (shouldSerializeJson(data)) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(data)
  } else if (typeof data === 'string') {
    body = data
  } else if (isBlob(data)) {
    body = data
  }

  const requestUrl = buildUrl(url, config.params, config.baseURL)
  const requestMeta = { url: requestUrl, method: method.toUpperCase() }

  apiDebug.log('Request headers:', Object.fromEntries(headers.entries()))
  apiDebug.log('Request data:', data)

  // A single network attempt. Each attempt gets its own AbortController so the
  // per-request timeout applies independently to each retry.
  const attempt = async (): Promise<ResponseData<T>> => {
    const controller = new AbortController()
    const timeoutId = window.setTimeout(() => controller.abort(), requestConfig.timeout)
    // Forward a caller-supplied signal (e.g. debounced search cancellation) so it
    // aborts the underlying fetch alongside the per-attempt timeout.
    const externalSignal = config.signal
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', () => controller.abort(), { once: true })
    }
    try {
      const response = await fetch(requestUrl, {
        method: method.toUpperCase(),
        headers,
        body,
        signal: controller.signal,
      })

      const parsed = await parseResponse(response, config.responseType || 'json')
      const normalizedResponse: ResponseData<T> = {
        data: parsed as T,
        status: response.status,
        statusText: response.statusText,
        headers: normalizeHeaders(response.headers),
        config: requestConfig,
      }

      if (!response.ok) {
        throw createApiError(`Request failed with status ${response.status}`, requestConfig, requestMeta, {
          response: normalizedResponse,
        })
      }

      apiDebug.log(`API response: ${method.toUpperCase()} ${url} - ${response.status}`)
      return normalizedResponse
    } finally {
      window.clearTimeout(timeoutId)
    }
  }

  const maxRetries = config.retries ?? MAX_RETRIES
  const canRetry = RETRYABLE_METHODS.has(method.toLowerCase())
  let attemptNumber = 0

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const startedAt = Date.now()
    try {
      return await attempt()
    } catch (rawError: any) {
      const callerAborted = config.signal?.aborted === true
      const error = rawError?.name === 'ApiError'
        ? rawError as ApiError
        : createApiError(
            callerAborted
              ? 'Request cancelled'
              : rawError?.name === 'AbortError'
              ? 'Request timeout'
              : rawError?.name === 'TypeError'
                ? 'Unable to reach the server. Please check your connection and try again.'
                : rawError?.message || 'Network request failed',
            requestConfig,
            requestMeta,
            {
              code: callerAborted
                ? 'ERR_CANCELED'
                : rawError?.name === 'AbortError'
                ? 'ECONNABORTED'
                : rawError?.name === 'TypeError'
                  ? 'ERR_NETWORK'
                  : rawError?.code,
            }
          )

      // The browser rejected this locally (ERR_INSUFFICIENT_RESOURCES shows up
      // as a fetch TypeError in a few milliseconds). Retrying only makes it worse.
      const rejectedLocally = error.code === 'ERR_NETWORK' && Date.now() - startedAt < 50

      // One wait when the server sends 429. Background polls pass retries: 0
      // and sit out until their next tick instead of spending the same budget.
      if (
        canRetry &&
        !callerAborted &&
        !rejectedLocally &&
        error.response?.status === 429 &&
        attemptNumber < 1 &&
        maxRetries > 0
      ) {
        const wait = retryAfterDelayMs(error)
        apiDebug.log(`Waiting ${wait}ms after 429 on ${method.toUpperCase()} ${url}`)
        attemptNumber += 1
        await delay(wait)
        continue
      }

      // A closed tab or an effect cleanup must not start another attempt.
      if (
        canRetry &&
        !callerAborted &&
        !rejectedLocally &&
        error.code !== 'ERR_CANCELED' &&
        error.response?.status !== 429 &&
        attemptNumber < maxRetries &&
        isTransientError(error)
      ) {
        const backoff = RETRY_BASE_DELAY_MS * 2 ** attemptNumber + Math.floor(Math.random() * 200)
        apiDebug.log(`Retrying ${method.toUpperCase()} ${url} after transient error (attempt ${attemptNumber + 1}/${MAX_RETRIES}) in ${backoff}ms`)
        attemptNumber += 1
        await delay(backoff)
        continue
      }

      const errBody = error.response?.data as { code?: string; mfaEnrolled?: boolean } | undefined
      if (
        error.response?.status === 401 &&
        errBody?.code === 'MFA_REQUIRED' &&
        !url.includes('/v1/auth/mfa/') &&
        typeof window !== 'undefined'
      ) {
        if (await requestMfa({ enrolled: Boolean(errBody.mfaEnrolled) })) {
          return request<T>(method, url, data, config)
        }
      }

      return handleRequestError(error, { method, url })
    }
  }
}

function handleRequestError(
  error: ApiError,
  ctx: { method: string; url: string },
): never {
  const { method, url } = ctx
  {
    const status = error.response?.status || 'NO_RESPONSE'
    apiDebug.error(`API error: ${method.toUpperCase()} ${url} - ${status}`)
    apiDebug.error('Error details:', {
      message: error.message,
      response: error.response?.data,
      status: error.response?.status,
      statusText: error.response?.statusText,
      headers: error.response?.headers,
      request: error.request ? 'Request made but no response' : 'No request made',
      code: error.code,
      name: error.name
    })

    if (!error.response) {
      apiDebug.error('Network error or server not reachable')
    }

    if (typeof window !== 'undefined' && (error.response?.status === 401 || error.response?.status === 403)) {
      const status = error.response?.status
      const pathname = window.location.pathname || '/'
      const search = window.location.search || ''
      const onLoginPage =
        pathname.startsWith('/login') ||
        pathname === '/attorney-login' ||
        pathname === '/admin-login'
      const fullPath = `${pathname}${search}`
      const errBody = error.response?.data as { code?: string } | undefined
      const errCode = errBody?.code

      // Logged-in users missing legal consents: go fix consents, do not strip auth or send to generic login
      if (status === 403 && errCode === 'REQUIRED_CONSENTS_INCOMPLETE') {
        if (!pathname.startsWith('/auth/complete-consent')) {
          // After complete-consent succeeds it sets this stamp. Suppress an immediate
          // bounce-back while the next page's in-flight calls race the just-saved rows.
          let recentlyCompleted = false
          try {
            const stamp = Number(sessionStorage.getItem('cciq_consents_just_completed') || 0)
            recentlyCompleted = Boolean(stamp && Date.now() - stamp < 15_000)
          } catch {
            /* ignore */
          }
          if (!recentlyCompleted) {
            window.location.assign(`/auth/complete-consent?redirect=${encodeURIComponent(fullPath)}`)
          }
        }
        throw error
      }

      if (status === 403 && errCode === 'EMAIL_VERIFICATION_REQUIRED') {
        if (!pathname.startsWith('/profile')) {
          window.location.assign(`/profile?verify=required&from=${encodeURIComponent(fullPath)}`)
        }
        throw error
      }

      const hadToken = !!localStorage.getItem('auth_token')
      // Guest case report: never redirect unauthenticated users off /results (session APIs 401 without token)
      const guestOnResults = pathname.startsWith('/results/') && !hadToken
      // Guest evidence flows: same as results — avoid login/register redirect on 401 from optional-auth APIs
      const guestOnEvidence =
        !hadToken &&
        (pathname.startsWith('/evidence-upload/') || pathname.startsWith('/evidence-dashboard'))
      // Guest intake: the final "Generate report" step fires optional background calls
      // (e.g. evidence processing) that can 401 for guests. Those are caught and
      // non-fatal, so never bounce an un-authenticated user out of the intake flow.
      const guestOnIntake =
        !hadToken &&
        (pathname === '/assess' || pathname === '/intake' || pathname === '/intake2')
      // Claimant-facing screens fire optional/background calls that can 401 even for
      // a *signed-in* plaintiff — the results session probe (loadPlaintiffSessionSummary),
      // evidence read/insights/jobs (authMiddleware routes), prediction, etc. A 401 from
      // one of these must never wipe a valid session or force a redirect: doing so kicked
      // a signed-in plaintiff off the "Supporting Documents" screen (/intake2 evidence
      // mode) so that clicking "Done" bounced them to the "Continue your injury case"
      // login page instead of back to their owned case report. The pages themselves still
      // enforce auth (Results redirects when there is genuinely no token), so the case
      // read is never actually served to an unauthenticated caller — this only stops an
      // optional probe from destroying an otherwise-valid session. Unlike the guest*
      // guards above, this applies whether or not a token is present.
      const sessionSafeScreen =
        pathname.startsWith('/results/') ||
        pathname.startsWith('/evidence-upload/') ||
        pathname.startsWith('/evidence-dashboard') ||
        pathname === '/assess' ||
        pathname === '/intake' ||
        pathname === '/intake2'
      // Post-registration consent save: show error on /register instead of clearing session + sending to login
      const registerConsentSave =
        pathname.startsWith('/register') &&
        method.toLowerCase() === 'post' &&
        (url === '/v1/consent' || url.endsWith('/v1/consent'))

      // Post-login bootstrap: consent status GET must not clear a token we just stored (401/403 would otherwise wipe session before redirect)
      const consentStatusBootstrap =
        method.toLowerCase() === 'get' &&
        typeof url === 'string' &&
        url.includes('/v1/consent/status/') &&
        (onLoginPage || pathname.startsWith('/auth/callback'))

      // Admin login page: failed admin-access check is handled in AdminLogin (do not strip token before UI shows message)
      const adminAccessCheck =
        method.toLowerCase() === 'get' &&
        typeof url === 'string' &&
        (url === '/v1/auth/admin-access' || url.endsWith('/v1/auth/admin-access')) &&
        (pathname.startsWith('/login/admin') || pathname === '/admin-login')

      // Evidence upload/precheck/read APIs (/v1/evidence*) are always optional and
      // handled by the caller: InlineEvidenceUpload degrades to local storage for
      // guests and prechecks are non-blocking. A 401/403 from one of these must
      // never wipe a session or bounce the user to login. Previously, a guest who
      // hit an upload error was thrown to the "Continue your injury case" login
      // screen because the interceptor redirected before the component's own catch
      // ran. Scoped to the plaintiff/guest evidence path (not attorney evidence).
      const isEvidenceApiCall =
        typeof url === 'string' &&
        (url === '/v1/evidence' || url.startsWith('/v1/evidence/') || url.startsWith('/v1/evidence?'))

      if (hadToken && status === 401 && !sessionSafeScreen && !isEvidenceApiCall) {
        if (!registerConsentSave && !consentStatusBootstrap && !adminAccessCheck) {
          clearStoredAuth()
        }
      }

      if (status === 403) {
        throw error
      }

      if (!onLoginPage && !guestOnResults && !guestOnEvidence && !guestOnIntake && !sessionSafeScreen && !isEvidenceApiCall) {
        if (
          !(registerConsentSave && (status === 401 || status === 403)) &&
          !(consentStatusBootstrap && (status === 401 || status === 403)) &&
          !(adminAccessCheck && (status === 401 || status === 403))
        ) {
          window.location.assign(getLoginRedirect(pathname))
        }
      }
    }
  }

  throw error
}

const api = {
  get<T = any>(url: string, config?: RequestConfig) {
    return request<T>('get', url, undefined, config)
  },
  delete<T = any>(url: string, config?: RequestConfig) {
    return request<T>('delete', url, undefined, config)
  },
  post<T = any>(url: string, data?: unknown, config?: RequestConfig) {
    return request<T>('post', url, data, config)
  },
  put<T = any>(url: string, data?: unknown, config?: RequestConfig) {
    return request<T>('put', url, data, config)
  },
  patch<T = any>(url: string, data?: unknown, config?: RequestConfig) {
    return request<T>('patch', url, data, config)
  },
}

export default api
