/**
 * ClearCaseIQ API client for attorney mobile app.
 * Uses SecureStore for auth token (biometric-protected).
 */
import type { LegalVerification } from './legalVerification'
import type { AttorneyCalendarEvent } from './calendar'
import { normalizeScore } from './formatLead'
import axios, { isAxiosError, type AxiosError, type InternalAxiosRequestConfig } from 'axios'
import * as SecureStore from 'expo-secure-store'
import * as Device from 'expo-device'
import { Platform, Share } from 'react-native'
import type { AttorneyDashboardResponse } from '../../../../shared/api-contracts'

function resolveApiUrl() {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim()
  if (configured) return configured

  if (!__DEV__) {
    return 'https://api.clearcaseiq.com'
  }

  // Android emulators cannot reach the host machine via localhost.
  if (__DEV__ && Platform.OS === 'android' && !Device.isDevice) {
    return 'http://10.0.2.2:4000'
  }

  return 'http://localhost:4000'
}

export const API_URL = resolveApiUrl()

export type CorrectionImpact = {
  reviewStatus: 'pending' | 'approved' | 'dismissed'
  severity: 'low' | 'medium' | 'high' | 'critical'
  currentCalibrationVersion: string | null
  deployedAt: string | null
  note: string
}

export async function getCorrectionImpact(leadId: string): Promise<CorrectionImpact | null> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/prediction-review/impact`)
  return data.impact
}

export function toAbsoluteApiUrl(url: string) {
  if (!url) return API_URL
  if (/^https?:\/\//i.test(url)) return url
  return `${API_URL}${url.startsWith('/') ? url : `/${url}`}`
}

export function getApiTroubleshootingMessage() {
  if (Device.isDevice && /localhost|127\.0\.0\.1/i.test(API_URL)) {
    return (
      'This phone cannot reach localhost. Set EXPO_PUBLIC_API_URL to your computer LAN IP ' +
      '(for example http://192.168.1.50:4000), then restart Expo.'
    )
  }
  if (__DEV__ && Platform.OS === 'android' && /10\.0\.2\.2/i.test(API_URL)) {
    return 'Android emulator mode detected. API requests are using 10.0.2.2 to reach your computer.'
  }
  return `API base URL: ${API_URL}`
}

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

type MobileSessionRole = 'attorney' | 'plaintiff'
type RetryableRequestConfig = InternalAxiosRequestConfig & { _retriedAuth?: boolean }

if (__DEV__ && Device.isDevice && /localhost|127\.0\.0\.1/i.test(API_URL)) {
  // eslint-disable-next-line no-console
  console.warn(
    '[ClearCaseIQ] EXPO_PUBLIC_API_URL points to localhost on a physical device — the phone cannot reach your PC. ' +
      'Set apps/mobile/.env to http://<YOUR_PC_LAN_IP>:4000 (see ipconfig), then restart Expo.'
  )
}

/** Attorney dashboard runs heavy queries; 30s is often too short on device/Wi‑Fi. */
export const api = axios.create({
  baseURL: API_URL,
  timeout: 120_000,
  headers: { 'Content-Type': 'application/json' },
})

/** User-facing message for failed API calls (timeouts, DNS, wrong host, etc.). */
// Defined in ./networkErrors so they can be unit-tested without loading this
// module, which needs the React Native runtime. Re-exported so the many callers
// importing them from here keep working.
export { isOfflineError, isUnsentRequestError } from './networkErrors'

export function getApiErrorMessage(err: unknown): string {
  if (isAxiosError(err)) {
    const e = err as AxiosError<{ error?: string }>
    const server = e.response?.data && typeof e.response.data === 'object' ? e.response.data.error : undefined
    if (typeof server === 'string' && server.trim()) {
      // A rejected password is a plain validation failure — keep it short and
      // human instead of appending API/environment diagnostics (CP-407).
      if (e.response?.status === 401 && /invalid credentials/i.test(server)) {
        return 'Invalid credentials. Please check your email and password, then try again.'
      }
      return server
    }
    const msg = (e.message || '').toLowerCase()
    if (e.code === 'ECONNABORTED' || msg.includes('timeout')) {
      return (
        'Request timed out. Check your connection. On a physical phone, set EXPO_PUBLIC_API_URL to your PC LAN IP ' +
        '(not localhost) and ensure the API is running and reachable from Wi‑Fi.'
      )
    }
    if (e.code === 'ERR_NETWORK' || e.message === 'Network Error') {
      return (
        'Cannot reach the API. Confirm EXPO_PUBLIC_API_URL (LAN IP on a real device), VPN/firewall, and that the server is up.'
      )
    }
    if (e.message) return e.message
  }
  if (err instanceof Error && err.message) return err.message
  return 'Something went wrong. Try again.'
}

api.interceptors.request.use(async (config) => {
  const token = await SecureStore.getItemAsync('auth_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  // Drive chat translation from the account / device language preference.
  const preferredLanguage = await SecureStore.getItemAsync('preferred_language')
  if (preferredLanguage) {
    config.headers['X-Language'] = preferredLanguage
  }
  return config
})

function isAuthCredentialRequest(url: string) {
  return (
    url.includes('/v1/auth/login') ||
    url.includes('/v1/auth/attorney-login') ||
    url.includes('/v1/auth/register')
  )
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (error.response?.status === 401) {
      const config = error.config as RetryableRequestConfig | undefined
      const method = String(config?.method || '').toLowerCase()
      const url = String(config?.url || '')
      const isSessionProbe = url.includes('/v1/auth/me')

      // Do not clear stored session on failed sign-in attempts.
      if (isAuthCredentialRequest(url)) {
        return Promise.reject(error)
      }

      if (config && method === 'get' && !isSessionProbe && !config._retriedAuth) {
        config._retriedAuth = true
        return api.request(config)
      }

      await SecureStore.deleteItemAsync('auth_token')
      await SecureStore.deleteItemAsync('user')
      await SecureStore.deleteItemAsync('session_role')
      await SecureStore.deleteItemAsync('auth_token_issued_at')
      unauthorizedHandler?.()
    }
    return Promise.reject(error)
  }
)

/** Match web attorney login: trim + lowercase for consistent DB lookup. */
export function normalizeAuthEmail(email: string) {
  return email.trim().toLowerCase()
}

const TOKEN_ISSUED_AT_KEY = 'auth_token_issued_at'

/**
 * Store the token and note when it was issued, so the app can tell a session
 * that has merely been idle from one the server will already refuse.
 */
async function storeSession(token: string, user: unknown, role: MobileSessionRole) {
  await SecureStore.setItemAsync('auth_token', token)
  await SecureStore.setItemAsync('user', JSON.stringify(user))
  await SecureStore.setItemAsync('session_role', role)
  await SecureStore.setItemAsync(TOKEN_ISSUED_AT_KEY, String(Date.now()))
}

/** When the current token was issued, or null for one stored before we recorded it. */
export async function getSessionIssuedAt(): Promise<number | null> {
  const raw = await SecureStore.getItemAsync(TOKEN_ISSUED_AT_KEY)
  const parsed = raw ? Number(raw) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

// Auth — attorney app uses the same endpoint as web /login/attorney
export async function loginUser(email: string, password: string) {
  const normalizedEmail = normalizeAuthEmail(email)
  const response = await api.post('/v1/auth/attorney-login', {
    email: normalizedEmail,
    password,
  })
  const data = response.data

  await storeSession(data.token, data.user, 'attorney')
  return {
    ...data,
    role: 'attorney' as MobileSessionRole,
  }
}

// Plaintiff/claimant login — mirrors web /login. The endpoint rejects attorney
// and firm-staff accounts (403), so only genuine claimants can sign in here.
export async function loginPlaintiff(email: string, password: string) {
  const normalizedEmail = normalizeAuthEmail(email)
  const response = await api.post('/v1/auth/login', {
    email: normalizedEmail,
    password,
  })
  const data = response.data

  await storeSession(data.token, data.user, 'plaintiff')
  return {
    ...data,
    role: 'plaintiff' as MobileSessionRole,
  }
}

export async function getCurrentUser() {
  const { data } = await api.get('/v1/auth/me')
  return data
}

export async function updateProfile(payload: {
  preferredLanguage?: 'en' | 'es' | 'zh'
  firstName?: string
  lastName?: string
  phone?: string
}) {
  const { data } = await api.put('/v1/auth/me', payload)
  return data
}

export async function uploadPlaintiffAvatar(uri: string, fileName = 'avatar.jpg', mimeType = 'image/jpeg') {
  const form = new FormData()
  form.append('photo', {
    uri,
    name: fileName,
    type: mimeType,
  } as any)
  const { data } = await api.post('/v1/auth/me/avatar', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data
}

export async function deletePlaintiffAvatar() {
  const { data } = await api.delete('/v1/auth/me/avatar')
  return data
}

export async function logout() {
  await SecureStore.deleteItemAsync('auth_token')
  await SecureStore.deleteItemAsync('user')
  await SecureStore.deleteItemAsync('session_role')
  await SecureStore.deleteItemAsync(TOKEN_ISSUED_AT_KEY)
}

export async function isAuthenticated(): Promise<boolean> {
  const token = await SecureStore.getItemAsync('auth_token')
  return !!token
}

// Attorney Dashboard / Leads
export async function getAttorneyDashboard(): Promise<AttorneyDashboardResponse> {
  const { data } = await api.get('/v1/attorney-dashboard/dashboard')
  return data
}

export type FilteredLeadParams = {
  status?: string
  minScore?: number
  claimType?: string
  state?: string
  sortBy?: 'score' | 'newest' | 'deadline' | 'value'
  /** Restrict to cases the attorney has accepted, for case pickers (CP-426). */
  engagedOnly?: boolean
}

export async function getFilteredAttorneyLeads(params: FilteredLeadParams = {}) {
  const { data } = await api.get('/v1/attorney-dashboard/leads/filtered', { params })
  return data
}

export async function updateLeadReminder(leadId: string, reminderId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/reminders/${reminderId}`, payload)
  return data
}

export async function getPlaintiffCaseDashboard() {
  const { data } = await api.get('/v1/case-tracker/dashboard')
  return data
}

export async function getPlaintiffAssessment(assessmentId: string) {
  const { data } = await api.get(`/v1/assessments/${assessmentId}`)
  return data
}

export async function predictAssessment(assessmentId: string) {
  const { data } = await api.post('/v1/predict', { assessmentId })
  return data
}

export async function getPlaintiffCasePreparation(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/case-preparation`)
  return data
}

export async function getPlaintiffSettlementBenchmarks(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/settlement-benchmarks`)
  return data.benchmarks
}

export async function calculateCaseSOL(
  incidentDate: string,
  venue: { state: string; county?: string },
  claimType: string,
  facts?: Record<string, unknown>,
) {
  const { data } = await api.post('/v1/sol/calculate', { incidentDate, venue, claimType, facts })
  return data
}

export type PlaintiffDocumentRequestRow = {
  id: string
  leadId: string | null
  attorney?: { id: string; name?: string | null; email?: string | null } | null
  requestedDocs: string[]
  items: Array<{ key: string; label: string; fulfilled: boolean }>
  fulfilledDocs: string[]
  remainingDocs: string[]
  customMessage?: string | null
  uploadLink?: string | null
  status: string
  rawStatus: string
  completionPercent: number
  lastNudgeAt?: string | null
  createdAt: string
}

export async function getPlaintiffDocumentRequests(assessmentId: string): Promise<{
  assessmentId: string
  evidenceCount: number
  requests: PlaintiffDocumentRequestRow[]
}> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/document-requests`)
  return data
}

export type ChatParticipants = {
  plaintiff?: { avatar?: string | null; name?: string | null } | null
  attorney?: { photoUrl?: string | null; name?: string | null } | null
}

export function normalizeChatMessagesResponse(data: any): {
  messages: any[]
  participants: ChatParticipants | null
} {
  if (Array.isArray(data)) return { messages: data, participants: null }
  return {
    messages: Array.isArray(data?.messages) ? data.messages : [],
    participants: data?.participants || null,
  }
}

export type PlaintiffChatRoom = {
  id: string
  attorney?: {
    id?: string
    name?: string | null
    email?: string | null
    photoUrl?: string | null
    profile?: unknown
  } | null
  assessment?: {
    id?: string
    claimType?: string | null
    venueState?: string | null
  } | null
  messages?: Array<{
    id?: string
    content?: string
    senderType?: string
    createdAt?: string
    isRead?: boolean
  }>
  status?: string
  lastMessageAt?: string | null
  createdAt?: string
}

export type PlaintiffTimelineEvent = {
  id: string
  type: string
  title: string
  description: string
  date: string
  status: string
}

export async function getPlaintiffChatRooms(): Promise<PlaintiffChatRoom[]> {
  const { data } = await api.get('/v1/messaging/chat-rooms')
  return Array.isArray(data) ? data : []
}

export async function getPlaintiffChatMessages(chatRoomId: string, limit = 80, offset = 0) {
  const { data } = await api.get(`/v1/messaging/chat-room/${chatRoomId}/messages?limit=${limit}&offset=${offset}`)
  return normalizeChatMessagesResponse(data)
}

export async function sendPlaintiffMessage(chatRoomId: string, content: string) {
  const { data } = await api.post('/v1/messaging/send', { chatRoomId, content })
  return data
}

export async function markPlaintiffChatRead(chatRoomId: string) {
  const { data } = await api.put(`/v1/messaging/chat-room/${chatRoomId}/read`)
  return data
}

export async function getPlaintiffCaseTimeline(caseId: string): Promise<PlaintiffTimelineEvent[]> {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}/timeline`)
  return Array.isArray(data) ? data : []
}

export async function uploadEvidenceFile(formData: FormData) {
  const { data } = await api.post('/v1/evidence/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  })
  return data
}

export async function deleteEvidenceFile(fileId: string) {
  const { data } = await api.delete(`/v1/evidence/${fileId}`)
  return data
}

export async function decideLead(
  leadId: string,
  decision: 'accept' | 'reject',
  notes?: string,
  declineReason?: string,
  opts?: { conflictAcknowledged?: boolean }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/decision`, {
    decision,
    notes,
    declineReason,
    ...(opts?.conflictAcknowledged ? { conflictAcknowledged: true } : {}),
  })
  return data
}

/** Bearer header for requests made outside axios, such as an authenticated image. */
export async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await SecureStore.getItemAsync('auth_token')
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** Kicks off a new scene diagram; the image appears on a later lead fetch. */
export async function regenerateLeadSceneImage(leadId: string): Promise<{ status: string }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/scene/regenerate`)
  return data
}

/** The server's refusal code on an API error, e.g. ROUTING_FEE_REQUIRED. */
export function getApiErrorCode(err: unknown): string | null {
  const code = (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code
  return typeof code === 'string' ? code : null
}

export type AttorneyAgreement = {
  version: string
  title: string
  effectiveDate: string
  sections: Array<{ heading: string; body: string }>
}

export async function fetchAttorneyAgreement(): Promise<AttorneyAgreement> {
  const { data } = await api.get('/v1/attorney-agreement')
  return data
}

export async function fetchAttorneyAgreementStatus(): Promise<{ version: string; accepted: boolean }> {
  const { data } = await api.get('/v1/attorney-agreement/status')
  return data
}

export async function acceptAttorneyAgreement(version: string): Promise<void> {
  await api.post('/v1/attorney-agreement/accept', { version })
}

export async function createRoutingFeePaymentSession(payload: { leadId: string; successUrl?: string; cancelUrl?: string }) {
  const { data } = await api.post('/v1/payments/platform/routing-fee-session', payload)
  return data as { status: string; amount?: number; checkoutUrl?: string; sessionId?: string }
}

export async function getLeadDetails(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}`)
  return data
}

/** A fact about the case and where it came from (see `api/src/lib/case-indicators.ts`). */
export type CaseIndicator = {
  key: string
  label: string
  value: string
  source: 'verified' | 'uploaded_unverified' | 'self_reported' | 'missing' | 'withheld'
  sourceLabel: string
  attention?: boolean
}

export type LeadQualityDetails = {
  qualityScore?: number
  readinessScore?: number
  indicators?: CaseIndicator[]
  viabilityBreakdown?: {
    overall?: number
    liability?: number
    causation?: number
    damages?: number
  }
  demandReadiness?: {
    score?: number
    label?: string
    nextAction?: { title?: string; detail?: string; actionType?: string }
  }
  strengths?: string[]
  risks?: string[]
  missingItems?: Array<{ label?: string; detail?: string; actionType?: string }>
  recommendation?: {
    decision?: string
    confidence?: number
    rationale?: string
  }
  evidenceChecklist?: {
    required?: Array<{ name?: string; label?: string; uploaded?: boolean; critical?: boolean; category?: string }>
  }
  conflicts?: Array<{ id?: string; conflictType?: string; riskLevel?: string; isResolved?: boolean; details?: string }>
  sol?: { isUrgent?: boolean; daysUntilExpiration?: number; daysRemaining?: number; deadline?: string; expiresAt?: string; verification?: LegalVerification }
}

/**
 * Admin-configurable lead-signal thresholds (subset of /v1/heuristics).
 * Defaults mirror the backend so the UI keeps working before/without a fetch.
 */
export type LeadSignalHeuristics = {
  liabilityStrongMin: number
  liabilityWeakMax: number
  damagesStrongMin: number
  damagesWeakMax: number
  reviewDecisionMin: number
}

const DEFAULT_LEAD_SIGNALS: LeadSignalHeuristics = {
  liabilityStrongMin: 0.65,
  liabilityWeakMax: 0.45,
  damagesStrongMin: 0.65,
  damagesWeakMax: 0.45,
  reviewDecisionMin: 0.6,
}

const DEFAULT_RESPONSE_SLA_HOURS = 24

let cachedLeadSignals: LeadSignalHeuristics | null = null
let cachedResponseSlaHours: number | null = null
let leadSignalsFetchedAt = 0
const LEAD_SIGNALS_TTL_MS = 5 * 60 * 1000

/** Fetch the admin-configured lead-signal thresholds (+ SLA window), cached for 5 minutes. */
export async function getLeadSignalHeuristics(): Promise<LeadSignalHeuristics> {
  if (cachedLeadSignals && Date.now() - leadSignalsFetchedAt < LEAD_SIGNALS_TTL_MS) {
    return cachedLeadSignals
  }
  try {
    const { data } = await api.get('/v1/heuristics')
    const signals = data?.leadSignals || {}
    cachedLeadSignals = {
      liabilityStrongMin: Number(signals.liabilityStrongMin ?? DEFAULT_LEAD_SIGNALS.liabilityStrongMin),
      liabilityWeakMax: Number(signals.liabilityWeakMax ?? DEFAULT_LEAD_SIGNALS.liabilityWeakMax),
      damagesStrongMin: Number(signals.damagesStrongMin ?? DEFAULT_LEAD_SIGNALS.damagesStrongMin),
      damagesWeakMax: Number(signals.damagesWeakMax ?? DEFAULT_LEAD_SIGNALS.damagesWeakMax),
      reviewDecisionMin: Number(signals.reviewDecisionMin ?? DEFAULT_LEAD_SIGNALS.reviewDecisionMin),
    }
    const sla = Number(data?.responseSlaHours)
    cachedResponseSlaHours = Number.isFinite(sla) && sla > 0 ? sla : DEFAULT_RESPONSE_SLA_HOURS
    leadSignalsFetchedAt = Date.now()
    return cachedLeadSignals
  } catch {
    return cachedLeadSignals || DEFAULT_LEAD_SIGNALS
  }
}

/** The admin-configured lead response SLA window in hours (cached; defaults to 24h). */
export async function getResponseSlaHours(): Promise<number> {
  if (cachedResponseSlaHours != null && Date.now() - leadSignalsFetchedAt < LEAD_SIGNALS_TTL_MS) {
    return cachedResponseSlaHours
  }
  await getLeadSignalHeuristics()
  return cachedResponseSlaHours ?? DEFAULT_RESPONSE_SLA_HOURS
}

export async function getLeadQuality(leadId: string): Promise<LeadQualityDetails | null> {
  const [{ data }, signals] = await Promise.all([
    api.get(`/v1/attorney-dashboard/leads/${leadId}/quality`),
    getLeadSignalHeuristics(),
  ])
  const qualityDetails = data?.qualityDetails || data
  const viability = qualityDetails?.viabilityBreakdown || {}
  const required = Array.isArray(qualityDetails?.evidenceChecklist?.required)
    ? qualityDetails.evidenceChecklist.required
    : []
  const missingItems = required
    .filter((item: any) => !item?.uploaded)
    .map((item: any) => ({
      label: item?.name || item?.label || 'Missing document',
      detail: item?.critical ? 'Critical supporting document for mobile case review.' : 'Useful supporting document.',
      actionType: 'request_documents',
    }))
  const liability = Number(viability.liability || 0)
  const damages = Number(viability.damages || 0)
  const overall = Number(viability.overall ?? 0)
  const indicators: CaseIndicator[] = Array.isArray(qualityDetails?.indicators) ? qualityDetails.indicators : []
  // Older servers send no indicators; fall back to the damages score there only.
  const damagesFallback = indicators.length === 0
  const strengths = [
    liability >= signals.liabilityStrongMin ? 'Liability signal is above routing threshold.' : null,
    damagesFallback && damages >= signals.damagesStrongMin ? 'Damages signal is strong enough for early review.' : null,
    qualityDetails?.hotness?.level === 'hot' ? 'Recently submitted and should be reviewed quickly.' : null,
  ].filter(Boolean) as string[]
  const risks = [
    liability < signals.liabilityWeakMax ? 'Liability is not yet clearly established.' : null,
    damagesFallback && damages < signals.damagesWeakMax ? 'Damages support may be thin.' : null,
    ...indicators.filter((item) => item.attention).map((item) => `${item.label}: ${item.value}.`),
    qualityDetails?.sol?.isUrgent ? 'Statute of limitations timing needs attention.' : null,
    missingItems.length > 0 ? `${missingItems.length} requested document${missingItems.length === 1 ? '' : 's'} still missing.` : null,
  ].filter(Boolean) as string[]

  return {
    qualityScore: normalizeScore(Number(qualityDetails?.qualityReports?.[0]?.qualityScore ?? overall)),
    readinessScore: normalizeScore(overall),
    indicators,
    viabilityBreakdown: {
      overall,
      liability,
      causation: Number(viability.causation ?? 0),
      damages,
    },
    strengths,
    risks,
    missingItems,
    demandReadiness: {
      score: overall,
      label: qualityDetails?.hotness?.level
        ? `${String(qualityDetails.hotness.level).toUpperCase()} lead · ${qualityDetails.hotness.hoursSinceSubmission ?? 0}h since submission`
        : undefined,
      nextAction: missingItems[0]
        ? {
            title: `Request ${missingItems[0].label}`,
            detail: missingItems[0].detail,
            actionType: 'request_documents',
          }
        : undefined,
    },
    recommendation: {
      decision: overall >= signals.reviewDecisionMin ? 'review' : 'watch',
      confidence: overall,
      rationale: risks.length > 0
        ? `Review with caution: ${risks[0]}`
        : strengths[0] || 'Case quality signals are available for mobile triage.',
    },
    evidenceChecklist: qualityDetails?.evidenceChecklist,
    conflicts: Array.isArray(qualityDetails?.conflicts) ? qualityDetails.conflicts : [],
    sol: qualityDetails?.sol,
  }
}

export type ConflictCheckResult = {
  conflictCheck?: { id?: string; conflictType?: string; riskLevel?: string; isResolved?: boolean }
  details?: { conflictType?: string; riskLevel?: string; details?: any }
}

export async function runConflictCheck(
  leadId: string,
  phase?: 'pre_acquire' | 'post_acquire'
): Promise<ConflictCheckResult> {
  const { data } = await api.post('/v1/lead-quality/conflict-check', phase ? { leadId, phase } : { leadId })
  return data
}

export async function updateLeadStatus(leadId: string, status: 'contacted' | 'consulted' | 'retained') {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/status`, { status })
  return data
}

export async function updatePlaintiffCaseStatus(
  leadId: string,
  payload: { status: 'INTAKE' | 'UNDER_REVIEW' | 'FILED' | 'NEGOTIATION' | 'SETTLED' | 'TRIAL' | 'CLOSED'; message?: string }
): Promise<{ status: string; message: string | null; clientNotified?: boolean }> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/plaintiff-status`, payload)
  return data
}

export type LeadEvidenceFile = {
  id: string
  originalName: string
  filename: string
  mimetype?: string | null
  size?: number | null
  fileUrl: string
  category?: string | null
  isVerified?: boolean
  verifiedAt?: string | null
  description?: string | null
  createdAt?: string
}

export async function getLeadEvidenceFiles(leadId: string): Promise<LeadEvidenceFile[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/evidence`)
  return Array.isArray(data) ? data : []
}

export async function uploadLeadEvidenceFile(leadId: string, formData: FormData): Promise<LeadEvidenceFile> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/evidence`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  })
  return data
}

export async function reviewLeadEvidenceFile(
  leadId: string,
  fileId: string,
  payload: { content?: string; status?: 'reviewed' | 'needs_follow_up' }
): Promise<LeadEvidenceFile> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/evidence/${fileId}/review`, payload)
  return data
}

export type AttorneyAppointmentsResponse = {
  from: string
  to: string
  /**
   * IANA zone the attorney's schedule is kept in. Render consult times in this
   * zone, not the device's, so mobile agrees with the web calendar (CP-425).
   */
  timezone?: string
  events: AttorneyCalendarEvent[]
}

/** Consultations / meetings for the signed-in attorney (case-linked appointments). */
export async function getAttorneyAppointments(from?: Date | string, to?: Date | string) {
  const params = new URLSearchParams()
  if (from != null) params.set('from', typeof from === 'string' ? from : from.toISOString())
  if (to != null) params.set('to', typeof to === 'string' ? to : to.toISOString())
  const q = params.toString()
  const { data } = await api.get<AttorneyAppointmentsResponse>(
    `/v1/attorney-dashboard/appointments${q ? `?${q}` : ''}`
  )
  return data
}

export async function scheduleConsultation(
  leadId: string,
  payload: { date: string; time: string; meetingType: string; notes?: string }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/schedule-consult`, payload)
  return data
}

export async function updateAttorneyAppointment(
  appointmentId: string,
  /**
   * Send `date` + `time` (the wall-clock values the attorney picked) so the server
   * interprets them in the attorney's scheduling zone, the same way the create
   * endpoint does. Sending a device-built `scheduledAt` instant shifts the consult
   * by the device's offset (CP-413); it remains only for older callers.
   */
  payload: {
    date?: string
    time?: string
    scheduledAt?: string
    type?: string
    duration?: number
    notes?: string
    status?: string
  }
) {
  const { data } = await api.patch(`/v1/attorney-dashboard/appointments/${appointmentId}`, payload)
  return data
}

export async function cancelAttorneyAppointment(appointmentId: string, reason?: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/appointments/${appointmentId}/cancel`, { reason })
  return data
}

export type AttorneyCalendarConnection = {
  provider: 'google' | 'microsoft'
  connected: boolean
  externalAccountEmail?: string | null
  calendarName?: string | null
  lastSyncedAt?: string | null
  autoSyncEnabled?: boolean
  webhookExpiresAt?: string | null
  lastSyncError?: string | null
  health?: {
    status: 'healthy' | 'warning' | 'error' | 'disconnected'
    busyBlockCount: number
    recommendedAction: string
    issues: string[]
  }
}

export async function getAttorneyCalendarHealth(): Promise<{
  connections: AttorneyCalendarConnection[]
  summary?: {
    totalConnections: number
    connectedCount: number
    healthyCount: number
    warningCount: number
    errorCount: number
    disconnectedCount: number
  }
}> {
  const { data } = await api.get('/v1/attorney-calendar/health')
  return {
    connections: Array.isArray(data?.connections) ? data.connections : [],
    summary: data?.summary,
  }
}

export async function getAttorneyCalendarConnectUrl(provider: 'google' | 'microsoft') {
  const { data } = await api.post(`/v1/attorney-calendar/${provider}/connect`)
  return data as { authorizeUrl: string }
}

export async function syncAttorneyCalendar(provider: 'google' | 'microsoft') {
  const { data } = await api.post(`/v1/attorney-calendar/${provider}/sync`)
  return data as { syncedBlocks: number; autoSyncEnabled?: boolean }
}

export async function disconnectAttorneyCalendar(provider: 'google' | 'microsoft') {
  const { data } = await api.delete(`/v1/attorney-calendar/${provider}`)
  return data
}

// Push (Expo token registration for server-side alerts)
export async function registerAttorneyPushToken(expoPushToken: string, platform?: string) {
  await api.post('/v1/attorney-dashboard/push/register', { expoPushToken, platform })
}

export async function unregisterAttorneyPushToken(expoPushToken: string) {
  await api.request({
    method: 'DELETE',
    url: '/v1/attorney-dashboard/push/register',
    data: { expoPushToken },
  })
}

// The server route predates the claimant app, but it binds devices to the
// authenticated User row and is safe for either mobile role.
export const registerPushToken = registerAttorneyPushToken
export const unregisterPushToken = unregisterAttorneyPushToken

export type PlaintiffNegotiationProof = {
  id: string
  originalName: string
  fileUrl: string | null
  mimeType?: string | null
}

export type PlaintiffNegotiationEntry = {
  id: string
  eventType: string
  amount: number | null
  eventDate: string
  counterpartyType: string | null
  insurerName: string | null
  terms: string | null
  sharedWithClientAt: string | null
  clientDecision: 'pending' | 'accepted' | 'declined' | null
  clientDecisionNote: string | null
  clientDecidedAt: string | null
  expiresAt?: string | null
  proofFiles: PlaintiffNegotiationProof[]
}

export async function getPlaintiffNegotiations(caseId: string): Promise<PlaintiffNegotiationEntry[]> {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}/negotiations`)
  return Array.isArray(data?.entries) ? data.entries : []
}

export async function submitPlaintiffNegotiationDecision(
  caseId: string,
  eventId: string,
  decision: 'accepted' | 'declined',
  note?: string
): Promise<PlaintiffNegotiationEntry> {
  const { data } = await api.post(
    `/v1/case-tracker/case/${caseId}/negotiations/${eventId}/decision`,
    { decision, note: note?.trim() || undefined }
  )
  return data.entry
}

// Messaging
export type AttorneyChatRoom = {
  id: string
  leadId?: string | null
  plaintiff?: { name?: string; email?: string; avatar?: string | null } | null
  assessment?: { claimType?: string; venueState?: string } | null
  lastMessage?: { content?: string; senderType?: string; createdAt?: string } | null
  lastMessageAt?: string | null
  unreadCount?: number
}

export async function getAttorneyChatRooms(): Promise<AttorneyChatRoom[]> {
  const { data } = await api.get('/v1/attorney-dashboard/messaging/chat-rooms')
  return data
}

export async function getMessagingUnreadCount(): Promise<{ unreadCount: number }> {
  const { data } = await api.get('/v1/attorney-dashboard/messaging/unread-count')
  return data
}

export async function getChatMessages(chatRoomId: string, limit = 80, offset = 0) {
  const { data } = await api.get(
    `/v1/attorney-dashboard/messaging/chat-room/${chatRoomId}/messages?limit=${limit}&offset=${offset}`
  )
  return normalizeChatMessagesResponse(data)
}

export async function getOrCreateAttorneyChatRoom(payload: { userId: string; assessmentId?: string | null }) {
  const { data } = await api.post('/v1/attorney-dashboard/messaging/chat-room', payload)
  return data as { chatRoomId: string }
}

export async function sendAttorneyMessage(chatRoomId: string, content: string) {
  const { data } = await api.post('/v1/attorney-dashboard/messaging/send', { chatRoomId, content })
  return data
}

export async function markChatRead(chatRoomId: string) {
  const { data } = await api.put(`/v1/attorney-dashboard/messaging/chat-room/${chatRoomId}/read`)
  return data
}

export async function createDocumentRequest(
  leadId: string,
  payload: { requestedDocs?: string[]; customMessage?: string; sendUploadLinkOnly?: boolean }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-request`, payload)
  return data
}

export async function createOpposingDocumentRequest(
  leadId: string,
  payload: {
    requestedDocs?: string[]
    customMessage?: string
    recipientName: string
    recipientEmail?: string
    recipientRole?: 'defendant' | 'opposing_counsel' | 'insurer'
  }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/opposing-document-request`, payload)
  return data
}

export async function getLeadCommandCenter(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/command-center`)
  return data
}

export type CopilotTurn = { question: string; answer: string }

export async function askCaseCopilot(leadId: string, question: string, history: CopilotTurn[] = []) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/command-center/copilot`, {
    question,
    history: history.slice(-6),
  })
  return data as { answer: string; sources?: Array<{ label: string; detail: string }> }
}

export type CoachInsight = {
  key: string
  title: string
  priority: 'critical' | 'high' | 'medium' | 'low'
  why: string
  impact: string
  /** SOL insights only. */
  authority?: { requiresAttorneyDeadlineVerification: boolean; verification?: LegalVerification }
}

export type CaseCoach = {
  headline: string
  insights: CoachInsight[]
  generatedAt: string
}

/** Runs Rose on the case: refreshes the coach feed and raises next tasks. */
export async function getCaseCoach(leadId: string): Promise<CaseCoach> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/coach`)
  return data.coach
}

export async function approveAllLeadTasks(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/approve-all`)
  return data as { ok: boolean; approved: number }
}

export async function createLeadContact(
  leadId: string,
  payload: { contactType: 'call' | 'sms' | 'email' | 'chat' | 'consult' | 'document_request'; contactMethod?: string; scheduledAt?: string; notes?: string }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/contact`, payload)
  return data
}

export async function getAttorneyProfilePreferences(): Promise<{
  attorneyId: string
  defaultVenueState: string
  venueStates: string[]
}> {
  const { data } = await api.get('/v1/attorney-dashboard/profile/preferences')
  return {
    attorneyId: data?.attorneyId,
    defaultVenueState: data?.defaultVenueState || '',
    venueStates: Array.isArray(data?.venueStates) && data.venueStates.length > 0 ? data.venueStates : ['CA'],
  }
}

export type ManualIntakeResult = {
  assessmentId: string
  referenceCode?: string | null
  claimType: string
  venueState: string
  plaintiffEmail: string | null
  inviteSent: boolean
  inviteSkipped?: string | null
}

export async function createManualIntake(payload: {
  template?: string
  /** One of CLAIM_TYPES in api/src/lib/validators.ts. */
  claimType: string
  venueState: string
  venueCounty?: string
  /** Required: the SOL clock runs from here and must not be guessed. */
  incidentDate: string
  narrative?: string
  notes?: string
  plaintiffFirstName?: string
  plaintiffLastName?: string
  plaintiffEmail?: string
  plaintiffPhone?: string
  sendInvite?: boolean
}): Promise<ManualIntakeResult> {
  const { data } = await api.post('/v1/attorney-dashboard/intake/manual', payload)
  return data
}

/** A case pre-filled from a template (PI, MVA, Premises, MedMal), which picks the claim type. */
export async function cloneCaseTemplate(payload: { template: string; venueState: string; venueCounty?: string; incidentDate: string }): Promise<{ assessmentId: string }> {
  const { data } = await api.post('/v1/attorney-dashboard/intake/clone-template', payload)
  return data
}

export type ImportFileAsset = { uri: string; name: string; mimeType?: string | null }

export type ImportFilePreview = { fileName: string; headers: string[]; rows: Record<string, string>[]; unsupported?: string; isMatterPackage: boolean }

function appendImportFiles(form: FormData, files: ImportFileAsset[]) {
  files.forEach((f) => form.append('files', { uri: f.uri, name: f.name, type: f.mimeType || 'application/octet-stream' } as any))
}

/** Server-side read of the first file, so the mapping matches what the import will see. */
export async function parseImportPreview(files: ImportFileAsset[]): Promise<ImportFilePreview> {
  const form = new FormData()
  appendImportFiles(form, files)
  const { data } = await api.post('/v1/attorney-dashboard/intake/parse-preview', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  const parsed = Array.isArray(data?.files) ? data.files[0] : null
  return {
    fileName: parsed?.fileName ?? files[0]?.name ?? '',
    headers: parsed?.headers ?? [],
    rows: parsed?.rows ?? [],
    unsupported: parsed?.unsupportedReason ?? undefined,
    isMatterPackage: Boolean(data?.matterPackage ?? parsed?.matterPackage),
  }
}

export type ImportPreview = {
  importId: string
  dryRun: true
  willCreateCount: number
  duplicateCount: number
  skippedCount: number
  noEmailCount: number
  secondMatterCount: number
  ambiguousDateCount: number
  ambiguousDateRows: Array<{ fileName: string; externalId: string | null; incidentDate: string }>
  preview: Array<{ fileName: string; externalId: string | null; claimType: string; venueState: string; incidentDate: string; plaintiffName: string; mappedFields: string[] }>
  duplicateRows: Array<{ fileName: string; externalId: string | null; assessmentId: string; reason: string }>
  skippedRows: Array<{ fileName: string; externalId: string | null; reason: string }>
  unsupportedFiles: Array<{ name: string; reason?: string }>
}

export type ImportOptions = {
  source: string
  includeHistory: boolean
  includeTasks: boolean
  includeMedical: boolean
  notes?: string
  mapping?: Record<string, string>
  sendInvites?: boolean
}

function importForm(files: ImportFileAsset[], options: ImportOptions, dryRun: boolean) {
  const form = new FormData()
  form.append('source', options.source)
  form.append('includeHistory', String(options.includeHistory))
  form.append('includeTasks', String(options.includeTasks))
  form.append('includeMedical', String(options.includeMedical))
  if (options.notes) form.append('notes', options.notes)
  if (options.mapping && Object.keys(options.mapping).length) form.append('mapping', JSON.stringify(options.mapping))
  if (dryRun) form.append('dryRun', 'true')
  if (options.sendInvites) form.append('sendInvites', 'true')
  appendImportFiles(form, files)
  return form
}

/** Step one: what the import would do, without writing anything. */
export async function previewCaseImport(files: ImportFileAsset[], options: ImportOptions): Promise<ImportPreview> {
  const { data } = await api.post('/v1/attorney-dashboard/intake/import', importForm(files, options, true), {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data
}

/** Step two: commit the plan the attorney confirmed. */
export async function commitCaseImport(files: ImportFileAsset[], options: ImportOptions) {
  const { data } = await api.post('/v1/attorney-dashboard/intake/import', importForm(files, options, false), {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120_000,
  })
  return data as import('./intake').ImportCommitResult
}

// Tasks (aggregate)
/** A checklist item on a task, e.g. one question on the grouped question task. */
export type TaskSubtask = {
  id: string
  title: string
  done: boolean
  /** Present on plaintiff-questions tasks: the recorded client answer. */
  answer?: string | null
  answeredByName?: string | null
  answeredAt?: string | null
  section?: string | null
  source?: string | null
}

export type TaskSummaryItem = {
  id: string
  title: string
  dueDate: string | null
  status: string
  priority: string
  taskType: string
  assessmentId: string
  leadId: string
  claimType?: string | null
  subtasks?: TaskSubtask[]
}

export type TasksSummaryResponse = {
  overdue: TaskSummaryItem[]
  today: TaskSummaryItem[]
  upcoming: TaskSummaryItem[]
  noDueDate: TaskSummaryItem[]
}

export async function getTasksSummary(): Promise<TasksSummaryResponse> {
  const { data } = await api.get('/v1/attorney-dashboard/tasks/summary')
  return data
}

// Tasks (single case)
export type CaseTaskRow = {
  id: string
  assessmentId: string
  title: string
  taskType: string
  dueDate: string | null
  status: string
  priority: string
  notes?: string | null
  reviewStatus?: string | null
  completedAt?: string | null
  subtasks?: TaskSubtask[]
  assignedRole?: string | null
  assignedTo?: string | null
  createdByName?: string | null
  workflowPhase?: string | null
  workflowPhaseOrder?: number | null
  workflowStage?: string | null
  workflowStageOrder?: number | null
  /** Position of the linked workflow step within its stage. */
  workflowStepOrder?: number | null
  assignedUserId?: string | null
  createdAt?: string | null
  /** Canonical objective the task works toward; tasks sharing one are the same work. */
  objectiveKey?: string | null
  /** Parent workflow that groups related objectives (retainer, defendant insurance, …). */
  objectiveGroup?: { key: string; label: string } | null
}

/**
 * Tasks for one case. The cross-case summary is capped at 300 rows server-side,
 * so a case-scoped view has to read the per-case route to be certain it shows
 * that case's tasks and nothing else (CP-428).
 */
export async function getLeadTasks(leadId: string): Promise<CaseTaskRow[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks`)
  return Array.isArray(data) ? data : []
}

/**
 * `assignedRole` decides who the task is for. Omitting it stores the task with
 * no role, which the server reads as firm-internal: it never reaches the
 * plaintiff's next steps, their notification bell, or their email. Mobile used
 * to leave it out entirely, so a task created here could not be given to the
 * client at all (CP-430).
 */
export async function createCaseTask(
  leadId: string,
  payload: {
    title: string
    dueDate?: string
    priority?: 'low' | 'medium' | 'high' | 'urgent'
    notes?: string
    taskType?: string
    assignedRole?: 'client' | 'attorney'
  }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks`, payload)
  return data
}

export async function createSolTask(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/sol`, {})
  return data
}

/** Auto-create tasks from the case's readiness blockers (web "Auto-generate"). */
export async function createCaseTasksFromReadiness(leadId: string): Promise<{ createdCount: number; summary?: string }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/from-readiness`)
  return data
}

/**
 * Completing the last task in a workflow stage can open the next stage, which
 * writes a fresh batch of tasks. The server reports that on the update response
 * so the caller can say so rather than leaving the attorney to wonder why the
 * list grew after they ticked something off.
 */
export type TaskStageUnlock = {
  newTasks: number
  stageOrder: number
}

export type UpdatedCaseTask = CaseTaskRow & { stageUnlock?: TaskStageUnlock }

/**
 * Update one task. Sending `status` is what completes or reopens it: the server
 * stamps `completedAt`, mirrors the change onto any workflow step the task
 * belongs to, and re-runs the case coach.
 *
 * `dueDate` and `notes` accept null to clear them, so they are only sent when
 * the caller passes them — `undefined` means "leave alone" all the way through
 * to the Prisma update.
 */
export async function updateCaseTask(
  leadId: string,
  taskId: string,
  payload: {
    title?: string
    dueDate?: string | null
    priority?: string
    status?: string
    notes?: string | null
    subtasks?: TaskSubtask[]
    assignedUserId?: string | null
    assignedTo?: string | null
    assignedRole?: string | null
    estimateMinutes?: number | null
    reminderAt?: string | null
  }
): Promise<UpdatedCaseTask> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`, payload)
  return data
}

// Task detail (mirrors the web TaskDetailModal)
export type TaskAssigneeOption = { userId: string; name: string; role: string; roleLabel: string }

export type TaskDetail = {
  id: string
  assessmentId: string
  leadId: string
  title: string
  taskType?: string | null
  deadlineType?: string | null
  workflowPhase?: string | null
  workflowStage?: string | null
  dueDate?: string | null
  reminderAt?: string | null
  status?: string | null
  reviewStatus?: string | null
  reviewedByName?: string | null
  reviewedAt?: string | null
  priority?: string | null
  notes?: string | null
  subtasks: TaskSubtask[]
  estimateMinutes?: number | null
  loggedMinutes?: number
  assignedUserId?: string | null
  assignedTo?: string | null
  assignedRole?: string | null
  assigneeName?: string | null
  assigneeRole?: string | null
  assigneeRoleLabel?: string | null
  createdByName?: string | null
  completedAt?: string | null
  createdAt?: string | null
  members: TaskAssigneeOption[]
}

export type TaskComment = {
  id: string
  authorName?: string | null
  authorEmail?: string | null
  message: string
  createdAt: string
}

export type TaskHistoryEntry = {
  id: string
  action: string
  actor: string
  metadata?: Record<string, any> | null
  createdAt: string
}

export type QuestionTaskProposal = {
  id: string
  title: string
  notes: string | null
  priority: string
  assignedRole: string | null
  reason: string | null
}

export async function getTaskDetail(leadId: string, taskId: string): Promise<TaskDetail> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`)
  return { ...data, subtasks: Array.isArray(data?.subtasks) ? data.subtasks : [], members: Array.isArray(data?.members) ? data.members : [] }
}

export async function deleteCaseTask(leadId: string, taskId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`)
  return data
}

export async function approveCaseTask(leadId: string, taskId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/approve`)
  return data
}

/** Sends an approved AI task back to review; it is un-assigned until approved again. */
export async function unapproveCaseTask(leadId: string, taskId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/unapprove`)
  return data
}

export async function getTaskComments(leadId: string, taskId: string): Promise<TaskComment[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/comments`)
  return Array.isArray(data) ? data : []
}

export async function addTaskComment(leadId: string, taskId: string, message: string): Promise<TaskComment> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/comments`, { message })
  return data
}

export async function getTaskHistory(leadId: string, taskId: string): Promise<TaskHistoryEntry[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/history`)
  return Array.isArray(data) ? data : []
}

/** Save (or clear, when `answer` is empty) the plaintiff's answer to one question. */
export async function saveQuestionAnswer(
  leadId: string,
  payload: { questionKey: string; questionText: string; answer: string; section?: string | null; source?: 'baseline' | 'ai' }
): Promise<{ proposals?: QuestionTaskProposal[]; proposalsCreated?: number }> {
  const { data } = await api.put(`/v1/attorney-dashboard/leads/${leadId}/intelligence/questions/answer`, payload)
  return data ?? {}
}

export async function getQuestionProposals(leadId: string, refresh = false): Promise<QuestionTaskProposal[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals`, {
    params: refresh ? { refresh: 1 } : undefined,
  })
  return Array.isArray(data?.proposals) ? data.proposals : []
}

export async function acceptQuestionProposal(leadId: string, proposalId: string): Promise<QuestionTaskProposal[]> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals/${proposalId}/accept`)
  return Array.isArray(data?.proposals) ? data.proposals : []
}

export async function declineQuestionProposal(leadId: string, proposalId: string): Promise<QuestionTaskProposal[]> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals/${proposalId}/decline`)
  return Array.isArray(data?.proposals) ? data.proposals : []
}

/** Completes "Confirm signed retainer" tasks when a signed envelope is on file. */
export async function confirmRetainerSigned(leadId: string): Promise<{ signed: boolean; alreadyDone: boolean }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/confirm-retainer-signed`)
  return data
}

export async function sendWelcomePacket(leadId: string): Promise<{ signerEmail?: string }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/welcome-packet`, {})
  return data
}

export async function checkPoliceReportCollect(leadId: string): Promise<{ reportOnFile: boolean; completedTasks: number }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/check-police-report`)
  return data
}

export async function checkEvidenceCollect(
  leadId: string,
  kind: 'medical_records' | 'bills'
): Promise<{ onFile: boolean; completedTasks: number }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/check-evidence-collect`, { kind })
  return data
}

export type NegotiationEvent = {
  id: string
  assessmentId?: string
  eventType: string
  amount?: number | null
  eventDate?: string | null
  status?: string | null
  notes?: string | null
  counterpartyType?: string | null
  insurerName?: string | null
  adjusterName?: string | null
  createdAt?: string
  updatedAt?: string
}

export async function getLeadNegotiations(leadId: string): Promise<NegotiationEvent[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/negotiations`)
  return Array.isArray(data) ? data : []
}

export async function createNegotiationEvent(
  leadId: string,
  payload: {
    eventType: 'demand' | 'offer' | 'counter' | 'call' | 'email' | 'note'
    amount?: number
    eventDate?: string
    status?: string
    notes?: string
    insurerName?: string
    adjusterName?: string
  }
): Promise<NegotiationEvent> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/negotiations`, payload)
  return data
}

// Case contacts
export type AttorneyCaseContact = {
  id: string
  leadId: string
  attorneyId: string
  firstName?: string | null
  lastName?: string | null
  email?: string | null
  phone?: string | null
  companyName?: string | null
  companyUrl?: string | null
  title?: string | null
  contactType?: string | null
  notes?: string | null
  createdAt?: string
  updatedAt?: string
  lead?: {
    id?: string
    assessment?: {
      claimType?: string | null
      venueCounty?: string | null
      venueState?: string | null
    } | null
  } | null
}

export async function getCaseContacts(): Promise<AttorneyCaseContact[]> {
  const { data } = await api.get('/v1/attorney-dashboard/case-contacts')
  return Array.isArray(data) ? data : []
}

export async function getLeadCaseContacts(leadId: string): Promise<AttorneyCaseContact[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/case-contacts`)
  return Array.isArray(data) ? data : []
}

export async function createCaseContact(
  leadId: string,
  payload: {
    firstName: string
    lastName: string
    email?: string
    phone?: string
    companyName?: string
    companyUrl?: string
    title?: string
    contactType?: string
    notes?: string
  }
): Promise<AttorneyCaseContact> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/case-contacts`, payload)
  return data
}

// Document requests
export type DocumentRequestRow = {
  id: string
  leadId: string
  status: string
  requestedDocs: string[]
  customMessage?: string | null
  uploadLink: string
  attorneyViewedAt?: string | null
  lastNudgeAt?: string | null
  createdAt: string
  claimType?: string | null
}

export async function getDocumentRequests(): Promise<DocumentRequestRow[]> {
  const { data } = await api.get('/v1/attorney-dashboard/document-requests')
  return data
}

export async function markDocumentRequestViewed(id: string) {
  const { data } = await api.patch(`/v1/attorney-dashboard/document-requests/${id}/viewed`)
  return data
}

export async function nudgeDocumentRequest(id: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/document-requests/${id}/nudge`)
  return data
}

// Case notes
export type CaseNote = {
  id: string
  assessmentId: string
  authorId?: string | null
  authorName?: string | null
  authorEmail?: string | null
  noteType?: string | null
  message: string
  createdAt: string
  updatedAt: string
}

export async function getLeadNotes(leadId: string): Promise<CaseNote[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/notes`)
  return Array.isArray(data) ? data : []
}

export async function createLeadNote(leadId: string, payload: { message: string; noteType?: string }) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/notes`, payload)
  return data
}

// Billing
export type BillingInvoice = {
  id: string
  assessmentId: string
  invoiceNumber?: string | null
  amount: number
  status: string
  dueDate?: string | null
  paidAt?: string | null
  notes?: string | null
  createdAt: string
  updatedAt: string
}

export type BillingPayment = {
  id: string
  assessmentId: string
  amount: number
  method?: string | null
  receivedAt: string
  reference?: string | null
  notes?: string | null
  createdAt: string
  updatedAt: string
}

export async function getLeadInvoices(leadId: string): Promise<BillingInvoice[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/invoices`)
  return Array.isArray(data) ? data : []
}

export async function getLeadPayments(leadId: string): Promise<BillingPayment[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/payments`)
  return Array.isArray(data) ? data : []
}

export async function createLeadInvoice(
  leadId: string,
  payload: { invoiceNumber?: string; amount: number; dueDate?: string; notes?: string }
): Promise<BillingInvoice> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/invoices`, { ...payload, status: 'open' })
  return data
}

export type CaseTimeEntry = {
  id: string
  workDate: string
  hours: number
  activityType: string
  description: string | null
  billable: boolean
  amount: number | null
  workerName: string | null
  createdAt: string
}

export type CaseTimeResponse = {
  entries: CaseTimeEntry[]
  canLog: boolean
  activityTypes: Array<{ value: string; label: string }>
  totals: { totalHours: number; billableAmount: number; entryCount: number }
}

export async function getCaseTime(leadId: string): Promise<CaseTimeResponse> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/time`)
  return data
}

export async function createCaseTime(
  leadId: string,
  payload: { hours: number; activityType?: string; description?: string; billable?: boolean; workDate?: string }
): Promise<CaseTimeEntry> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/time`, payload)
  return data
}

export type CaseExpense = {
  id: string
  category: string
  description: string
  amount: number
  incurredAt: string | null
  createdAt: string
}

export async function getLeadExpenses(leadId: string): Promise<CaseExpense[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/expenses`)
  return Array.isArray(data) ? data : []
}

export async function createLeadExpense(
  leadId: string,
  payload: { category: string; description: string; amount: number; incurredAt?: string }
): Promise<CaseExpense> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/expenses`, payload)
  return data
}

const leadPath = (leadId: string, rest = '') => `/v1/attorney-dashboard/leads/${leadId}${rest}`

// ---- Resolution: settlement waterfall + demand letters ----------------------

export type SettlementLien = { id: string; name: string; type: string | null; status: string; asserted: number; final: number; negotiated: boolean; savings: number }

export type SettlementCost = { id: string; category: string; description: string; amount: number; incurredAt: string | null }

export type SettlementStatus = 'draft' | 'finalized' | 'disbursed'

export type CaseSettlement = {
  assessmentId: string
  gross: number
  grossIsEstimate: boolean
  predictedMedian?: number
  contingencyPct: number
  feeBasis?: 'gross' | 'net_of_costs'
  attorneyFee: number
  costs: number
  staffTime?: { hours: number; amount: number; included: boolean }
  costItems?: SettlementCost[]
  liens: SettlementLien[]
  liensAsserted: number
  liensFinal: number
  lienSavings: number
  netToClient: number
  netPct: number
  warnings: Array<{ level: 'danger' | 'warning' | 'info'; message: string }>
  status: SettlementStatus
  finalizedAt: string | null
  finalizedByName?: string | null
  disbursedAt: string | null
  disbursedByName?: string | null
}

export async function getCaseSettlement(leadId: string): Promise<CaseSettlement> {
  const { data } = await api.get(leadPath(leadId, '/settlement'))
  return data
}

/** Scenario inputs: grossAmount (null = use the estimate), contingencyPct, feeBasis, includeStaffTime. */
export async function updateCaseSettlement(
  leadId: string,
  patch: Partial<{ grossAmount: number | null; contingencyPct: number; feeBasis: 'gross' | 'net_of_costs'; includeStaffTime: boolean }>,
): Promise<CaseSettlement> {
  const { data } = await api.patch(leadPath(leadId, '/settlement'), patch)
  return data
}

/** Throws with code CLIENT_ACCEPTANCE_REQUIRED when finalizing needs a note on how the client approved. */
export async function setCaseSettlementStatus(leadId: string, status: SettlementStatus, clientApprovalNote?: string): Promise<CaseSettlement> {
  const { data } = await api.post(leadPath(leadId, '/settlement/status'), { status, ...(clientApprovalNote ? { clientApprovalNote } : {}) })
  return data
}

export async function createCaseLien(leadId: string, payload: { name: string; type: string; amount: number | null; status: string }): Promise<void> {
  await api.post(leadPath(leadId, '/liens'), payload)
}

export async function updateCaseLien(leadId: string, id: string, patch: Partial<{ finalAmount: number | null; status: string }>): Promise<void> {
  await api.patch(leadPath(leadId, `/liens/${id}`), patch)
}

export async function deleteCaseLien(leadId: string, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/liens/${id}`))
}

export async function createCaseExpense(leadId: string, payload: { category: string; description: string; amount: number }): Promise<void> {
  await api.post(leadPath(leadId, '/expenses'), payload)
}

export async function deleteCaseExpense(leadId: string, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/expenses/${id}`))
}

export type MobileSettlementStatement = {
  id: string
  version: number
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'void'
  grossAmount: string
  netToClient: string
  approvals: Array<{ role: string; decision: string }>
}

export async function getCaseSettlementStatements(caseRef: string): Promise<MobileSettlementStatement[]> {
  const { data } = await api.get(`/v1/cases/${caseRef}/settlement-statements`)
  return data.statements
}

export async function approveCaseSettlementStatement(caseRef: string, statementId: string): Promise<void> {
  await api.post(`/v1/cases/${caseRef}/settlement-statements/${statementId}/decision`, { decision: 'approved' })
}

export type DemandLetterSummary = {
  id: string
  title: string | null
  targetAmount: number
  status: 'DRAFT' | 'FINAL' | 'SENT'
  recipient: { name: string; address?: string; email?: string } | null
  reviewStatus: 'pending' | 'approved' | null
  finalizedAt: string | null
  sentAt: string | null
  createdAt: string
  updatedAt: string
}

export type DemandApprovalGate = {
  items: Array<{ key: string; label: string; checked: boolean; checkedByName: string | null; checkedAt: string | null }>
  complete: boolean
  signedVersion: number | null
  stale: boolean
}

export type DemandLetter = DemandLetterSummary & {
  content: string
  origin?: 'attorney' | 'ai' | 'pro_se' | 'imported'
  contentSource?: 'ai' | 'deterministic' | 'external' | null
  reviewedByName?: string | null
  createdByName?: string | null
  updatedByName?: string | null
  currentVersion?: number
  finalizedByName?: string | null
  template?: 'super' | null
  demandStyleId?: string | null
  approvalGate?: DemandApprovalGate | null
  approvedDemandAmount?: number | null
  demandAmountApprovedByName?: string | null
  demandAmountApprovedAt?: string | null
  demandAmountRationale?: string | null
}

export type DemandAuditSeverity = 'critical' | 'high' | 'medium' | 'low'
export type DemandAuditDisposition = 'attorney_judgment' | 'verified_authority' | 'manual_verification' | 'not_applicable' | 'acknowledged'

export type DemandAuditFinding = {
  id: string
  ruleId: string
  ruleTitle: string
  resolve: 'fix' | 'attorney' | 'reviewer' | 'acknowledge'
  severity: DemandAuditSeverity
  title: string
  detail: string
  claim: string | null
  recommendation: string | null
  status: 'open' | 'resolved'
  resolution: { disposition: DemandAuditDisposition; reason: string; actorName: string | null; createdAt: string } | null
}

export type DemandAuditView = {
  audit: {
    id: string
    letterVersion: number
    status: 'running' | 'complete' | 'failed'
    completedAt: string | null
    summary: { critical: number; high: number; medium: number; low: number; open: number; resolved: number } | null
  } | null
  findings: DemandAuditFinding[]
  release: { ok: boolean; reasons: string[]; auditId: string | null; openBySeverity: Record<DemandAuditSeverity, number> }
}

const demandPath = (leadId: string, demandId?: string, suffix = '') =>
  leadPath(leadId, `/demand-letters${demandId ? `/${demandId}` : ''}${suffix}`)

export async function getDemandLetters(leadId: string): Promise<DemandLetterSummary[]> {
  const { data } = await api.get(demandPath(leadId))
  return Array.isArray(data?.letters) ? data.letters : []
}

export type MobileDeliveryJob = {
  id: string
  providerId: string
  capability: 'fax' | 'certified_mail' | 'tracked_email' | 'records_retrieval'
  status: string
  attemptsCount: number
  maxAttempts: number
  lastError?: string | null
  nextAttemptAt?: string | null
  createdAt: string
}

export async function getDeliveryJobs(leadId: string): Promise<MobileDeliveryJob[]> {
  const { data } = await api.get(leadPath(leadId, '/deliveries'))
  return Array.isArray(data?.jobs) ? data.jobs : []
}

export async function retryDeliveryJob(leadId: string, jobId: string): Promise<MobileDeliveryJob> {
  const { data } = await api.post(leadPath(leadId, `/deliveries/${jobId}/retry`))
  return data.job
}

export async function cancelDeliveryJob(leadId: string, jobId: string): Promise<MobileDeliveryJob> {
  const { data } = await api.post(leadPath(leadId, `/deliveries/${jobId}/cancel`))
  return data.job
}

export async function getDemandLetter(leadId: string, demandId: string): Promise<DemandLetter> {
  const { data } = await api.get(demandPath(leadId, demandId))
  return data
}

export async function getDemandStyles(leadId: string): Promise<Array<{ id: string; name: string; isDefault: boolean }>> {
  const { data } = await api.get(leadPath(leadId, '/demand-styles'))
  return Array.isArray(data?.styles) ? data.styles : []
}

/** demandStyleId: a firm template id, 'default' for the platform letter, or omitted for the firm default. */
export async function draftDemandLetter(leadId: string, options: { guidance?: string | null; demandStyleId?: string } = {}): Promise<DemandLetter> {
  const { data } = await api.post(demandPath(leadId), options)
  return data
}

export async function regenerateDemandLetter(
  leadId: string,
  demandId: string,
  options: { guidance?: string | null; template?: 'super'; demandStyleId?: string } = {},
): Promise<DemandLetter> {
  const { data } = await api.post(demandPath(leadId, demandId, '/regenerate'), options)
  return data
}

export async function saveDemandLetter(leadId: string, demandId: string, payload: { content?: string; title?: string }): Promise<DemandLetter> {
  const { data } = await api.patch(demandPath(leadId, demandId), payload)
  return data
}

/** Throws with code medical_unconfirmed (and warnings[]) when unconfirmed medical facts need an override reason. */
export async function approveDemandLetter(leadId: string, demandId: string, overrideReason?: string): Promise<DemandLetter> {
  const { data } = await api.post(demandPath(leadId, demandId, '/approve'), overrideReason ? { overrideReason } : {})
  return data
}

export async function updateDemandApprovalGate(leadId: string, demandId: string, items: Record<string, boolean>): Promise<DemandLetter> {
  const { data } = await api.put(demandPath(leadId, demandId, '/approval-gate'), { items })
  return data
}

export async function approveDemandAmount(leadId: string, demandId: string, body: { amount: number; rationale: string }): Promise<void> {
  await api.post(demandPath(leadId, demandId, '/demand-amount-approval'), body)
}

export async function startDemandAudit(leadId: string, demandId: string): Promise<DemandAuditView> {
  const { data } = await api.post(demandPath(leadId, demandId, '/audits'))
  return data
}

export async function getLatestDemandAudit(leadId: string, demandId: string): Promise<DemandAuditView> {
  const { data } = await api.get(demandPath(leadId, demandId, '/audits/latest'))
  return data
}

export async function resolveDemandAuditFinding(
  leadId: string,
  auditId: string,
  findingId: string,
  body: { disposition: DemandAuditDisposition; reason: string },
): Promise<DemandAuditView> {
  const { data } = await api.post(leadPath(leadId, `/demand-audits/${auditId}/findings/${findingId}/resolutions`), body)
  return data
}

export async function finalizeDemandLetter(leadId: string, demandId: string): Promise<DemandLetter> {
  const { data } = await api.post(demandPath(leadId, demandId, '/finalize'))
  return data
}

export async function markDemandLetterSent(leadId: string, demandId: string): Promise<void> {
  await api.post(demandPath(leadId, demandId, '/send'), {})
}

// ---- Claim: liability, damages, medical timeline, insurance ---------------

export type LiabilityRecord = {
  faultTheory: string | null
  faultPosture: string
  defendantFaultPct: number
  comparativeNegPct: number
  policeReportStatus: string
  policeReportNumber: string | null
  citationIssuedTo: string | null
  witnessCount: number
  hasPhotos: boolean
  hasVideo: boolean
  strength: number
  strengthBasis: string[]
  strengthOverride?: number | null
  notes: string | null
}

export type LiabilityDefendant = {
  id: string
  name: string
  role: string
  faultPct: number | null
  insurerName: string | null
  insuranceDetailId?: string | null
  linkedCarrierName?: string | null
  address?: string | null
  phone?: string | null
  email?: string | null
  counselName: string | null
  counselFirm: string | null
  counselPhone?: string | null
  counselEmail?: string | null
}

export type LiabilityEvidenceItem = {
  id: string
  type: string
  status: string
  referenceNumber?: string | null
  date: string | null
  description: string | null
  evidenceFileId?: string | null
  evidenceFileName?: string | null
  witnessName?: string | null
  summary?: string | null
  demandExcerpt?: string | null
  uploadRequest?: { recipientName: string | null; recipientEmail: string | null; status: string; uploadCount: number; sentAt: string } | null
}

export type CaseLiability = {
  liability: LiabilityRecord | null
  defendants: LiabilityDefendant[]
  evidence: LiabilityEvidenceItem[]
}

export async function updateCaseLiability(leadId: string, payload: Record<string, unknown>): Promise<void> {
  await api.patch(leadPath(leadId, '/liability'), payload)
}

export type LiabilityList = 'defendants' | 'evidence'

export async function createLiabilityItem(leadId: string, list: LiabilityList, payload: Record<string, unknown>): Promise<void> {
  await api.post(leadPath(leadId, `/liability/${list}`), payload)
}

export async function updateLiabilityItem(leadId: string, list: LiabilityList, id: string, payload: Record<string, unknown>): Promise<void> {
  await api.patch(leadPath(leadId, `/liability/${list}/${id}`), payload)
}

export async function deleteLiabilityItem(leadId: string, list: LiabilityList, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/liability/${list}/${id}`))
}

/** Text/email a witness a secure link to upload their statement for an evidence item. */
export async function requestEvidenceUpload(
  leadId: string,
  evidenceId: string,
  payload: { recipientName?: string; email?: string; phone?: string; message?: string },
): Promise<void> {
  await api.post(leadPath(leadId, `/liability/evidence/${evidenceId}/request-upload`), payload)
}

export async function getCaseLiability(leadId: string): Promise<CaseLiability> {
  const { data } = await api.get(leadPath(leadId, '/liability'))
  return {
    liability: data?.liability ?? null,
    defendants: Array.isArray(data?.defendants) ? data.defendants : [],
    evidence: Array.isArray(data?.evidence) ? data.evidence : [],
  }
}

export type DamagesSummary = {
  medical: { billed: number; paid: number; outstanding: number; claimed: number }
  measure: 'billed' | 'paid_or_owed'
  futureMedical: number
  lostWages: number
  lostEarningCapacity: number
  propertyDamage: number
  outOfPocket: number
  other: number
  totals: { specials: number; future: number; grand: number }
  itemCount: number
}

export type DamageItem = {
  id: string
  category: string
  description: string | null
  amount: number
  billingStatus: string | null
  provider: string | null
  paidAmount: number | null
  adjustedAmount: number | null
  payer: string | null
}

export async function getCaseDamages(leadId: string): Promise<{ summary: DamagesSummary | null; items: DamageItem[]; itemCount: number }> {
  const { data } = await api.get(leadPath(leadId, '/damages'))
  const items: DamageItem[] = Array.isArray(data?.items) ? data.items : []
  return { summary: data?.summary ?? null, items, itemCount: items.length }
}

export async function createCaseDamage(leadId: string, payload: Record<string, unknown>): Promise<void> {
  await api.post(leadPath(leadId, '/damages'), payload)
}

export async function updateCaseDamage(leadId: string, id: string, payload: Record<string, unknown>): Promise<void> {
  await api.patch(leadPath(leadId, `/damages/${id}`), payload)
}

export async function deleteCaseDamage(leadId: string, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/damages/${id}`))
}

/** Which medical figure counts toward specials: the full bills, or what was paid plus still owed. */
export async function setDamagesMeasure(leadId: string, measure: DamagesSummary['measure']): Promise<void> {
  await api.put(leadPath(leadId, '/damages/measure'), { measure })
}

export type MedicalTimeline = {
  entries: Array<{ id: string; provider: string; specialty: string | null; visitType: string; startDate: string | null; endDate: string | null; status: string; diagnosis: string | null; billedAmount: number | null; isFuture: boolean }>
  status: { treatmentStatus: string; mmi: boolean; mmiDate: string | null; stillTreating: boolean; futureTreatment: string | null }
  providerCount: number
  visitCount: number
  firstTreatmentDate: string | null
  lastTreatmentDate: string | null
  gaps: Array<{ afterDate: string; beforeDate: string; gapDays: number }>
  billedTotal: number
}

export async function getCaseMedicalTimeline(leadId: string): Promise<MedicalTimeline | null> {
  const { data } = await api.get(leadPath(leadId, '/medical-timeline'))
  return data?.timeline ?? null
}

export async function createMedicalEntry(leadId: string, payload: Record<string, unknown>): Promise<void> {
  await api.post(leadPath(leadId, '/medical-timeline/entries'), payload)
}

export async function updateMedicalEntry(leadId: string, id: string, payload: Record<string, unknown>): Promise<void> {
  await api.patch(leadPath(leadId, `/medical-timeline/entries/${id}`), payload)
}

export async function deleteMedicalEntry(leadId: string, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/medical-timeline/entries/${id}`))
}

export async function updateMedicalStatus(
  leadId: string,
  payload: Partial<{ treatmentStatus: string; mmi: boolean; mmiDate: string | null; stillTreating: boolean; futureTreatment: string | null; futureCostEstimate: number | null }>,
): Promise<void> {
  await api.patch(leadPath(leadId, '/medical-timeline/status'), payload)
}

export type InsurancePolicy = {
  id: string
  carrierName: string
  policyNumber: string | null
  policyLimit: number | null
  adjusterName: string | null
  adjusterEmail: string | null
  adjusterPhone: string | null
  insuredParty: string | null
  coverageType: string | null
  claimNumber: string | null
  claimStatus: string
  coverageConfirmed: boolean
  liabilityDecision: string | null
  notes?: string | null
}

export async function getCaseInsurancePolicies(leadId: string): Promise<InsurancePolicy[]> {
  const { data } = await api.get(leadPath(leadId, '/insurance'))
  return Array.isArray(data) ? data : []
}

export async function createInsurancePolicy(leadId: string, payload: Record<string, unknown>): Promise<void> {
  await api.post(leadPath(leadId, '/insurance'), payload)
}

export async function updateInsurancePolicy(leadId: string, id: string, payload: Record<string, unknown>): Promise<void> {
  await api.patch(leadPath(leadId, `/insurance/${id}`), payload)
}

export async function deleteInsurancePolicy(leadId: string, id: string): Promise<void> {
  await api.delete(leadPath(leadId, `/insurance/${id}`))
}

/** Email the adjuster a request for the policy's declarations page. */
export async function requestDecPage(leadId: string, id: string): Promise<void> {
  await api.post(leadPath(leadId, `/insurance/${id}/request-dec-page`), {})
}

// ---- Letters of representation (carrier) and records requests (provider) ----

export type CaseLetter = {
  id: string
  kind: 'carrier_lor' | 'provider_lor' | 'provider_lop' | 'limits_demand'
  insuranceDetailId: string | null
  providerName: string | null
  recipientName: string
  recipientEmail: string | null
  deliveredVia: 'email' | 'download'
  createdAt: string
}

export type LetterCheck = { key: string; label: string; status: 'ok' | 'warn' | 'block'; detail: string }

export type RepresentationStatus = {
  verified: boolean
  basis: 'signed_retainer' | 'attested' | null
  signedAt: string | null
  attestation: { id: string; attorneyName: string; engagementDate: string; createdAt: string } | null
}

export type LetterPreview = {
  body: string
  blanks: number
  recipientEmail?: string | null
  checks?: LetterCheck[]
  representation?: RepresentationStatus
  isTest?: boolean
}

export type LetterDelivery = { body: string; delivery: 'email' | 'download'; recipientEmail?: string; acknowledgeWarnings?: boolean }
export type LetterSendResult = { letter: CaseLetter; emailed: boolean; tasksCompleted: number }
export type LetterTemplateOption = { id: string; name: string; isDefault: boolean }
export type HipaaCoverageStatus = 'ok' | 'missing' | 'expired' | 'other_provider'
export type RecordsRequestType = 'records_and_billing' | 'records' | 'billing'
export type RecordsRequestScope = { requestType: RecordsRequestType; recordTypes: string[]; from: string | null; to: string | null }

export type CaseProviderRow = {
  key: string
  name: string
  specialty: string | null
  email: string | null
  hipaaStatus: HipaaCoverageStatus
  letters: CaseLetter[]
}

export type RecordsRequestPreview = {
  body: string
  subject: string
  scope: RecordsRequestScope
  recordTypeOptions: Record<string, string>
  checks: LetterCheck[]
  representation: RepresentationStatus
  hipaa: { status: HipaaCoverageStatus; signedAt: string | null; expiresAt: string | null }
  patient: { name: string; dob: string | null; dateOfInjury: string }
  provider: { name: string; email: string | null; fax: string | null; specialty: string | null }
  isTest: boolean
  recipientEmail: string | null
}

export async function getLeadLetters(leadId: string): Promise<CaseLetter[]> {
  const { data } = await api.get(leadPath(leadId, '/letters'))
  return Array.isArray(data?.letters) ? data.letters : []
}

export async function getLetterTemplates(leadId: string, use: 'provider_lor' | 'carrier_lor'): Promise<LetterTemplateOption[]> {
  const { data } = await api.get(leadPath(leadId, '/letter-templates'), { params: { use } })
  return Array.isArray(data?.templates) ? data.templates : []
}

export async function getCarrierLetterPreview(leadId: string, insuranceId: string, templateId?: string | null): Promise<LetterPreview> {
  const { data } = await api.get(leadPath(leadId, `/insurance/${insuranceId}/lor-preview`), {
    params: templateId ? { templateId } : undefined,
  })
  return data
}

export async function sendCarrierLetter(leadId: string, insuranceId: string, payload: LetterDelivery): Promise<LetterSendResult> {
  const { data } = await api.post(leadPath(leadId, `/insurance/${insuranceId}/lor`), payload)
  return data
}

export async function getLeadProviders(leadId: string): Promise<{ providers: CaseProviderRow[]; canSignLop: boolean; representation: RepresentationStatus | null }> {
  const { data } = await api.get(leadPath(leadId, '/providers'))
  return {
    providers: Array.isArray(data?.providers) ? data.providers : [],
    canSignLop: Boolean(data?.canSignLop),
    representation: data?.representation ?? null,
  }
}

type ScopeInput = { name: string; templateId?: string | null } & Partial<RecordsRequestScope>

function scopePayload(s: ScopeInput) {
  return {
    name: s.name,
    ...(s.requestType ? { requestType: s.requestType } : {}),
    ...(s.recordTypes ? { recordTypes: s.recordTypes } : {}),
    ...(s.from !== undefined ? { from: s.from } : {}),
    ...(s.to !== undefined ? { to: s.to } : {}),
    ...(s.templateId ? { templateId: s.templateId } : {}),
  }
}

export async function getRecordsRequestPreview(leadId: string, scope: ScopeInput): Promise<RecordsRequestPreview> {
  const { data } = await api.post(leadPath(leadId, '/providers/request-preview'), scopePayload(scope))
  return data
}

export async function checkRecordsRequest(
  leadId: string,
  scope: ScopeInput & { body: string; delivery: 'email' | 'download'; recipientEmail?: string }
): Promise<LetterCheck[]> {
  const { data } = await api.post(leadPath(leadId, '/providers/request-checks'), {
    ...scopePayload(scope),
    body: scope.body,
    delivery: scope.delivery,
    recipientEmail: scope.recipientEmail || '',
  })
  return Array.isArray(data?.checks) ? data.checks : []
}

export async function sendRecordsRequest(leadId: string, payload: LetterDelivery & ScopeInput): Promise<LetterSendResult> {
  const { templateId: _t, ...rest } = payload
  const { data } = await api.post(leadPath(leadId, '/providers/lor'), { ...rest, ...scopePayload(payload) })
  return data
}

export async function attestRepresentation(leadId: string, payload: { engagementDate: string; note?: string }): Promise<RepresentationStatus> {
  const { data } = await api.post(leadPath(leadId, '/representation/attest'), { ...payload, confirm: true })
  return data
}

// ---- Overview: client info, case name, lifecycle, portal invite, contact log

export type ClientContact = {
  firstName: string | null
  lastName: string | null
  email: string | null
  phone: string | null
  addressLine1: string | null
  addressLine2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
}

export async function getClientContact(leadId: string): Promise<ClientContact> {
  const { data } = await api.get(leadPath(leadId, '/client-contact'))
  return data
}

export async function updateClientContact(leadId: string, payload: Partial<ClientContact>): Promise<ClientContact> {
  const { data } = await api.patch(leadPath(leadId, '/client-contact'), payload)
  return data?.contact ?? data
}

export async function updateCaseName(leadId: string, caseName: string | null): Promise<void> {
  await api.patch(leadPath(leadId, '/case-name'), { caseName })
}

export const CLOSE_REASONS = [
  { value: 'settled', label: 'Settled' },
  { value: 'verdict', label: 'Verdict' },
  { value: 'dropped', label: 'Dropped' },
  { value: 'client_withdrew', label: 'Client withdrew' },
  { value: 'referred_out', label: 'Referred out' },
  { value: 'other', label: 'Other' },
] as const

export async function closeCase(leadId: string, reason: string): Promise<{ caseStage: string }> {
  const { data } = await api.post(leadPath(leadId, '/close'), { reason })
  return data
}

export async function reopenCase(leadId: string): Promise<{ caseStage: string }> {
  const { data } = await api.post(leadPath(leadId, '/reopen'), {})
  return data
}

export type ClientInviteState = {
  state: 'active' | 'invited' | 'not_invited'
  email: string | null
  hasAccount: boolean
  inviteCount: number
  lastInvitedAt: string | null
  nextInviteAt: string | null
  limitReached: boolean
}

export async function getClientInvite(leadId: string): Promise<ClientInviteState> {
  const { data } = await api.get(leadPath(leadId, '/client-invite'))
  return data
}

export async function sendClientInvite(leadId: string): Promise<ClientInviteState> {
  const { data } = await api.post(leadPath(leadId, '/client-invite'), {})
  return data
}

export type ContactLogEntry = {
  id: string
  contactType: string
  contactMethod: string | null
  status: string | null
  scheduledAt: string | null
  completedAt: string | null
  notes: string | null
  createdAt: string
}

export async function getContactLog(leadId: string): Promise<ContactLogEntry[]> {
  const { data } = await api.get(leadPath(leadId, '/contacts'))
  return Array.isArray(data) ? data : []
}

// ---- Video call (Zoom) -------------------------------------------------------

export async function getZoomStatus(): Promise<{ configured: boolean; connected: boolean }> {
  const { data } = await api.get('/v1/attorney-zoom/status')
  return { configured: Boolean(data?.configured), connected: Boolean(data?.connected) }
}

export async function connectZoom(): Promise<string | null> {
  const { data } = await api.post('/v1/attorney-zoom/connect', {})
  return data?.authorizeUrl ?? null
}

export async function getZoomAccount(): Promise<{ configured: boolean; connected: boolean; email?: string | null; displayName?: string | null }> {
  const { data } = await api.get('/v1/attorney-zoom/status')
  return { ...data, configured: Boolean(data?.configured), connected: Boolean(data?.connected) }
}

export async function disconnectZoom(): Promise<void> {
  await api.delete('/v1/attorney-zoom')
}

// ---- Scheduling (public booking link) -------------------------------------------

export type SchedulingTimeSlot = { startTime: string; endTime: string }
export type SchedulingAvailabilityDay = { dayOfWeek: number; label: string; isAvailable: boolean; slots: SchedulingTimeSlot[] }
export type BookingLocationType = 'video' | 'phone' | 'in_person'

export type SchedulingEventType = {
  id: string
  name: string
  description?: string | null
  durationMinutes: number
  locationType: BookingLocationType
  location?: string | null
  bufferBeforeMinutes: number
  bufferAfterMinutes: number
  minNoticeMinutes: number
  isActive: boolean
}

export type SchedulingSettings = {
  attorney: { id: string; name: string; bookingSlug: string; timezone: string; publicUrl: string }
  availability: SchedulingAvailabilityDay[]
  eventTypes: SchedulingEventType[]
  manageableAttorneys?: Array<{ id: string; name: string }>
}

/** Staff schedulers manage a firm attorney's link; the server defaults to the signed-in attorney. */
const schedulingParams = (attorneyId?: string | null) => (attorneyId ? { attorneyId } : undefined)

export async function getSchedulingSettings(attorneyId?: string | null): Promise<SchedulingSettings> {
  const { data } = await api.get('/v1/scheduling/settings', { params: schedulingParams(attorneyId) })
  return data
}

export async function updateSchedulingSettings(payload: { timezone?: string; bookingSlug?: string }, attorneyId?: string | null) {
  const { data } = await api.patch('/v1/scheduling/settings', payload, { params: schedulingParams(attorneyId) })
  return data as { bookingSlug: string; timezone: string; publicUrl: string }
}

export async function updateSchedulingAvailability(
  days: Array<{ dayOfWeek: number; isAvailable: boolean; slots: SchedulingTimeSlot[] }>,
  attorneyId?: string | null
): Promise<void> {
  await api.put('/v1/scheduling/availability', { days }, { params: schedulingParams(attorneyId) })
}

export async function createEventType(payload: Partial<SchedulingEventType>, attorneyId?: string | null): Promise<void> {
  await api.post('/v1/scheduling/event-types', payload, { params: schedulingParams(attorneyId) })
}

export async function updateEventType(id: string, payload: Partial<SchedulingEventType>, attorneyId?: string | null): Promise<void> {
  await api.patch(`/v1/scheduling/event-types/${id}`, payload, { params: schedulingParams(attorneyId) })
}

export async function deleteEventType(id: string, attorneyId?: string | null): Promise<void> {
  await api.delete(`/v1/scheduling/event-types/${id}`, { params: schedulingParams(attorneyId) })
}

export async function startCaseVideoCall(leadId: string): Promise<{ startUrl: string | null; joinUrl: string | null; clientNotified: boolean }> {
  const { data } = await api.post(leadPath(leadId, '/video-call'), {})
  return { startUrl: data?.startUrl ?? null, joinUrl: data?.joinUrl ?? null, clientNotified: Boolean(data?.clientNotified) }
}

// ---- E-sign -------------------------------------------------------------------

export type EnvelopeStatus =
  | 'draft'
  | 'sent'
  | 'viewed'
  | 'sealing'
  | 'signed'
  | 'declined'
  | 'voided'
  | 'expired'
  | 'failed'

export type DocumentEnvelope = {
  id: string
  documentType: string
  title: string
  signerName: string
  signerEmail: string
  status: EnvelopeStatus
  provider?: string
  signingUrl?: string | null
  sentAt?: string | null
  viewedAt?: string | null
  signedAt?: string | null
  expiresAt?: string | null
  createdAt: string
  /** Version of the firm template this was sent from, at send time. */
  templateVersion?: number | null
  countersignerName?: string | null
  countersignerEmail?: string | null
  countersignUrl?: string | null
  clientSignedAt?: string | null
  declinedAt?: string | null
  declineReason?: string | null
  retainerAgreement?: {
    id: string
    retainerStatus: string
    engagementConfirmedAt: string | null
    signStatus?: string
  } | null
}

export async function getCaseEnvelopes(leadId: string): Promise<DocumentEnvelope[]> {
  const { data } = await api.get(`/v1/documents/leads/${leadId}/envelopes`)
  return Array.isArray(data?.envelopes) ? data.envelopes : []
}

export async function remindEnvelope(leadId: string, envelopeId: string): Promise<void> {
  await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/remind`)
}

/** Retry ClearCaseIQ Sign PDF seal after a failed finalization. */
export async function retryEnvelopeFinalization(
  leadId: string,
  envelopeId: string,
): Promise<{ ok: true; result: 'succeeded' | 'failed' | 'dead' }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/retry-finalization`)
  return data
}

/** Correct the signer's email on an in-flight envelope and re-send. */
export async function correctSignerEmail(
  leadId: string,
  envelopeId: string,
  signerEmail: string,
  signerName?: string,
): Promise<DocumentEnvelope> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/correct-email`, {
    signerEmail,
    signerName,
  })
  return data?.envelope
}

export type DocumentEnvelopeSignEvent = {
  id: string
  eventType: string
  actorType: string | null
  actorId: string | null
  recipientId: string | null
  documentHash: string | null
  previousEventHash: string | null
  eventHash: string
  metadata: unknown
  createdAt: string
}

/** ClearCaseIQ Sign audit trail for a bridged DocumentEnvelope. */
export async function listEnvelopeSignEvents(
  leadId: string,
  envelopeId: string,
): Promise<{ events: DocumentEnvelopeSignEvent[] }> {
  const { data } = await api.get(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/events`)
  return data
}

/** Explicit confirm-engagement for ClearCaseIQ Sign retainers (FR-021). */
export async function confirmEnvelopeEngagement(
  leadId: string,
  envelopeId: string,
): Promise<{ ok: true; retained: boolean; envelope: DocumentEnvelope }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/confirm-engagement`)
  return data
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return globalThis.btoa(binary)
}

/** Download signed PDF or CoC and open the OS share sheet. */
export async function shareEnvelopePdf(
  envelopeId: string,
  kind: 'signed' | 'certificate',
  title: string,
): Promise<void> {
  const path =
    kind === 'certificate'
      ? `/v1/documents/envelopes/${envelopeId}/certificate`
      : `/v1/documents/envelopes/${envelopeId}/signed`
  const { data } = await api.get<ArrayBuffer>(path, { responseType: 'arraybuffer' })
  const base64 = arrayBufferToBase64(data)
  const fileName = `${title || kind}${kind === 'certificate' ? '-coc' : ''}.pdf`
  const url = `data:application/pdf;base64,${base64}`
  const result = await Share.share(
    Platform.OS === 'ios'
      ? { url, title: fileName }
      : { message: `Signed document: ${fileName}`, title: fileName, url },
  )
  if (result.action === Share.dismissedAction) return
}

export type CountersignItem = {
  id: string
  leadId: string
  title: string
  documentType: string
  clientName: string
  clientSignedAt: string
  countersignUrl: string | null
}

export async function getCountersignQueue(): Promise<CountersignItem[]> {
  const { data } = await api.get('/v1/documents/countersign-queue')
  return Array.isArray(data?.items) ? data.items : []
}

export async function resendCountersignEmail(envelopeId: string): Promise<void> {
  await api.post(`/v1/documents/envelopes/${envelopeId}/resend-countersign`)
}

export type AttorneyDeadlineItem = {
  id: string
  kind: 'sol' | 'task' | 'litigation'
  leadId: string
  clientName: string
  claimType: string | null
  title: string
  dueDate: string
  daysRemaining: number
  severity: 'expired' | 'critical' | 'warning' | 'safe'
  note?: string | null
  /** SOL rows only. */
  verification?: LegalVerification
}

/** Cross-case deadlines: live statute clocks per case plus dated deadline tasks. */
export async function getAttorneyDeadlines(): Promise<{ items: AttorneyDeadlineItem[]; caseCount: number }> {
  const { data } = await api.get('/v1/attorney-dashboard/deadlines')
  return { items: Array.isArray(data?.items) ? data.items : [], caseCount: Number(data?.caseCount) || 0 }
}

export type EsignProviderMeta = { id: string; label: string; configured: boolean; hipaaCapable: boolean }

export async function getEsignProviders(): Promise<EsignProviderMeta[]> {
  const { data } = await api.get('/v1/documents/providers')
  return Array.isArray(data?.providers) ? data.providers : []
}

export type SigningDefaults = { firmName?: string; attorneyName?: string; attorneyEmail?: string; contingencyPercent?: number }

export async function getSigningDefaults(leadId: string): Promise<SigningDefaults | null> {
  const { data } = await api.get(`/v1/documents/leads/${leadId}/defaults`)
  return data?.defaults ?? null
}

export type EsignDocType = 'retainer' | 'hipaa_authorization' | 'police_report_authorization' | 'fee_agreement' | 'other'

export type CaseFirmTemplate = {
  id: string
  name: string
  category: string
  description: string | null
  isPdf: boolean
  signatureFieldCount?: number
  suggestedDocumentType: EsignDocType
}

export async function listCaseFirmTemplates(leadId: string): Promise<CaseFirmTemplate[]> {
  const { data } = await api.get(`/v1/documents/leads/${leadId}/firm-templates`)
  return Array.isArray(data?.templates) ? data.templates : []
}

export type Countersigner = { name: string; email: string }

type SignerPayload = { signerName: string; signerEmail: string; provider?: string }

export async function createHipaaAuthorization(
  leadId: string,
  payload: SignerPayload & { clientDob?: string; recordsCustodian?: string; recordsDateRange?: string }
): Promise<DocumentEnvelope> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/hipaa-authorization`, payload)
  return data.envelope
}

export async function createRetainerAgreement(
  leadId: string,
  payload: SignerPayload & {
    firmName?: string
    attorneyName?: string
    contingencyPercent?: number
    costsResponsibility?: string
    scope?: string
    countersigner?: Countersigner
  }
): Promise<DocumentEnvelope> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/retainer`, payload)
  return data.envelope
}

export async function createPoliceReportAuthorization(
  leadId: string,
  payload: SignerPayload & {
    clientDob?: string
    firmName?: string
    attorneyName?: string
    agencyName?: string
    reportNumber?: string
    incidentDate?: string
    incidentVenue?: string
  }
): Promise<DocumentEnvelope> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/police-report-authorization`, payload)
  return data.envelope
}

export async function sendCaseFirmTemplate(
  leadId: string,
  templateId: string,
  payload: SignerPayload & { title?: string; documentType?: EsignDocType; countersigner?: Countersigner }
): Promise<DocumentEnvelope> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/firm-templates/${templateId}/send`, payload)
  return data.envelope
}

export async function uploadFeeAgreement(
  leadId: string,
  file: { uri: string; name: string; mimeType?: string | null },
  opts: SignerPayload & { title?: string; countersigner?: Countersigner }
): Promise<DocumentEnvelope> {
  const form = new FormData()
  form.append('file', { uri: file.uri, name: file.name, type: file.mimeType || 'application/pdf' } as any)
  form.append('signerName', opts.signerName)
  form.append('signerEmail', opts.signerEmail)
  form.append('documentType', 'fee_agreement')
  if (opts.title) form.append('title', opts.title)
  if (opts.provider) form.append('provider', opts.provider)
  if (opts.countersigner) {
    form.append('countersignerName', opts.countersigner.name)
    form.append('countersignerEmail', opts.countersigner.email)
  }
  const { data } = await api.post(`/v1/documents/leads/${leadId}/fee-agreement`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data.envelope
}

/** Text the client a no-login signing link (a first send or, with `reminder`, a nudge). */
export async function textEnvelope(leadId: string, envelopeId: string, opts: { reminder?: boolean } = {}): Promise<{ deliveredTo: string }> {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/text`, opts)
  return data
}

export async function voidEnvelope(leadId: string, envelopeId: string): Promise<void> {
  await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/void`)
}

export type FirmEnvelope = DocumentEnvelope & { leadId: string; clientName: string | null; claimType: string | null }

export async function getAllEnvelopes(): Promise<FirmEnvelope[]> {
  const { data } = await api.get('/v1/attorney-dashboard/document-envelopes')
  return Array.isArray(data) ? data : []
}

// ---- Team chat + mentions ------------------------------------------------------

export type FirmColleague = {
  userId: string
  name: string
  email: string
  role: string | null
  title: string | null
  isAttorney: boolean
  lastMessage: { body: string; at: string; fromMe: boolean } | null
  lastMessageAt: string | null
  unreadCount: number
}

export async function getFirmColleagues(
  opts: { includeSelf?: boolean } = {}
): Promise<{ colleagues: FirmColleague[]; unreadTotal: number }> {
  const { data } = await api.get('/v1/firm-dashboard/colleagues', {
    params: opts.includeSelf ? { includeSelf: 1 } : undefined,
  })
  return { colleagues: Array.isArray(data?.colleagues) ? data.colleagues : [], unreadTotal: Number(data?.unreadTotal) || 0 }
}

export type DirectMessage = { id: string; body: string; at: string; fromMe: boolean; pending?: boolean }

export async function getDirectMessages(userId: string): Promise<{ colleague: { userId: string; name: string } | null; messages: DirectMessage[] }> {
  const { data } = await api.get(`/v1/firm-dashboard/direct-messages/${userId}`)
  return { colleague: data?.colleague ?? null, messages: Array.isArray(data?.messages) ? data.messages : [] }
}

export async function sendDirectMessage(userId: string, body: string): Promise<DirectMessage> {
  const { data } = await api.post(`/v1/firm-dashboard/direct-messages/${userId}`, { body })
  return data?.message
}

export type ActivityItem = { id: string; author: string; snippet: string; threadTitle: string | null; caseName: string | null; claimType: string | null; leadId: string; at: string }

export async function getFirmActivity(): Promise<{ mentions: ActivityItem[]; discussion: ActivityItem[] }> {
  const { data } = await api.get('/v1/attorney-dashboard/activity')
  return {
    mentions: Array.isArray(data?.mentions) ? data.mentions : [],
    discussion: Array.isArray(data?.discussion) ? data.discussion : [],
  }
}

// ---- Workflow + referrals --------------------------------------------------------

export type WorkflowStep = {
  id: string
  title: string
  status: 'pending' | 'done' | 'skipped'
  assignedName: string | null
  dueDate: string | null
  required: boolean
  readOnly?: boolean
  reviewSuggestions?: Array<{ id: string; title: string; description: string; reviewOnly: true }>
}

export type CaseWorkflow = {
  id: string
  name: string
  totalSteps: number
  completedSteps: number
  currentPhaseOrder: number | null
  phases: Array<{ name: string; order: number; totalSteps: number; completedSteps: number; stages: Array<{ name: string; order: number; steps: WorkflowStep[] }> }>
}

export async function getCaseWorkflow(leadId: string): Promise<CaseWorkflow | null> {
  const { data } = await api.get(leadPath(leadId, '/workflow'))
  return data?.workflow ?? null
}

export async function updateWorkflowStep(leadId: string, itemId: string, status: WorkflowStep['status']): Promise<void> {
  await api.patch(leadPath(leadId, `/workflow/items/${itemId}`), { status })
}

export type CaseCollaboration = {
  referrals: any[]
  shares: any[]
  coCounsel: any[]
}

export async function getCaseCollaboration(leadId: string): Promise<CaseCollaboration> {
  const [referrals, shares, coCounsel] = await Promise.allSettled([
    api.get(leadPath(leadId, '/referrals')),
    api.get(leadPath(leadId, '/case-shares')),
    api.get(leadPath(leadId, '/co-counsel')),
  ])
  const list = (r: PromiseSettledResult<{ data: unknown }>) =>
    r.status === 'fulfilled' && Array.isArray(r.value.data) ? (r.value.data as any[]) : []
  return { referrals: list(referrals), shares: list(shares), coCounsel: list(coCounsel) }
}

// ---- Firm analytics ----------------------------------------------------------------

type RoiBucket = { revenue: number; cost: number; roi: number }

export type FirmIntelligence = {
  caseLevel: Array<{
    leadId: string
    claimType: string | null
    venueState: string | null
    cost: number
    outcome: number | null
    durationDays: number | null
    settlementEfficiency?: number | null
  }>
  /** Keyed by claim type, attorney id, carrier, venue state and adjuster name respectively. */
  firmLevel: {
    profitabilityByCaseType?: Record<string, { revenue: number; cost: number; profit: number; count: number }>
    attorneyPerformance?: Record<string, { name: string; total: number; retained: number }>
    roiByInsurer?: Record<string, RoiBucket>
    roiByVenue?: Record<string, RoiBucket>
    roiByAdjuster?: Record<string, RoiBucket>
    forecast?: { nextQuarterFees: number; nextQuarterSpend: number; projectedRoi: number }
  } | null
}

export async function getFirmIntelligence(): Promise<FirmIntelligence> {
  const { data } = await api.get('/v1/attorney-dashboard/analytics/intelligence')
  return { caseLevel: Array.isArray(data?.caseLevel) ? data.caseLevel : [], firmLevel: data?.firmLevel ?? null }
}

export type DecisionSummary = {
  attorney?: { totalDecisions?: number; overrideRate?: number; avgConfidence?: number; outcomeCounts?: Record<string, number>; topRationales?: string[] }
}

/** Accept/decline decisions the attorney logged, with how often they overrode the recommendation. */
export async function getDecisionSummary(): Promise<DecisionSummary> {
  const { data } = await api.get('/v1/attorney-dashboard/attorney/decision-summary')
  return data ?? {}
}

// --- Integrations & exports (web /integrations) ----------------------------

export type CmsProviderMeta = {
  id: string
  label: string
  authType: 'oauth' | 'pat' | 'partner' | 'webhook'
  configured: boolean
  notes?: string
  docsUrl?: string
}

export type CmsConnectionView = {
  id: string
  provider: string
  authType: string
  status: string
  externalAccountEmail?: string | null
  lastSyncedAt?: string | null
  lastError?: string | null
  createdAt: string
}

export type CmsSyncLogView = {
  id: string
  operation: string
  status: string
  message?: string | null
  createdAt: string
}

export type IntegrationAccess = { lawFirmId: string | null; canManageIntegrations: boolean }

export type DataExportView = {
  id: string
  kind: 'snapshot' | 'incremental'
  status: 'queued' | 'building' | 'ready' | 'failed' | 'expired'
  cutoff_cursor?: number | null
  error?: string | null
  file_size?: number | null
  expires_at?: string | null
  created_at: string
}

export type SyncApiScope = 'cases:read' | 'changes:read' | 'proposals:write' | 'export:read'

export type SyncApiKeyView = {
  id: string
  name: string
  prefix: string
  scopes: SyncApiScope[]
  expiresAt?: string | null
  expired?: boolean
  lastUsedAt?: string | null
  revokedAt?: string | null
  createdAt: string
}

export type ReconciliationProposal = {
  id: string
  assessmentId: string
  field: string
  currentValue?: string | null
  proposedValue?: string | null
  provider?: string | null
  source: string
  createdAt: string
}

export type CmsConnectPayload = { apiBaseUrl?: string; apiKey?: string; pat?: string; webhookUrl?: string }

export async function getIntegrationAccess(): Promise<IntegrationAccess> {
  const { data } = await api.get('/v1/integrations/access')
  return data
}

export async function getCmsProviders(): Promise<CmsProviderMeta[]> {
  const { data } = await api.get('/v1/integrations/providers')
  return data?.providers ?? []
}

export async function getCmsConnections(): Promise<CmsConnectionView[]> {
  const { data } = await api.get('/v1/integrations/connections')
  return data?.connections ?? []
}

export async function connectCmsProvider(
  provider: string,
  payload: CmsConnectPayload = {}
): Promise<{ mode: 'oauth' | 'connected'; authorizeUrl?: string; connectionId?: string }> {
  const { data } = await api.post(`/v1/integrations/connect/${provider}`, payload)
  return data
}

export async function disconnectCmsConnection(id: string): Promise<void> {
  await api.delete(`/v1/integrations/connections/${id}`)
}

export async function getCmsConnectionLogs(id: string): Promise<CmsSyncLogView[]> {
  const { data } = await api.get(`/v1/integrations/connections/${id}/logs`)
  return data?.logs ?? []
}

export async function listDataExports(): Promise<DataExportView[]> {
  const { data } = await api.get('/v1/integrations/data-exports')
  return data?.exports ?? []
}

export async function createDataExport(type: 'snapshot' | 'incremental', sinceCursor?: number): Promise<DataExportView> {
  const { data } = await api.post('/v1/integrations/data-exports', {
    type,
    ...(type === 'incremental' ? { sinceCursor } : {}),
  })
  return data?.export
}

export async function listSyncKeys(): Promise<SyncApiKeyView[]> {
  const { data } = await api.get('/v1/integrations/sync-keys')
  return data?.keys ?? []
}

export async function createSyncKey(
  name: string,
  scopes: SyncApiScope[],
  expiresInDays: number
): Promise<{ key: SyncApiKeyView; token: string }> {
  const { data } = await api.post('/v1/integrations/sync-keys', { name, scopes, expiresInDays })
  return data
}

export async function revokeSyncKey(id: string): Promise<void> {
  await api.delete(`/v1/integrations/sync-keys/${id}`)
}

export async function listReconciliationProposals(): Promise<ReconciliationProposal[]> {
  const { data } = await api.get('/v1/cases/proposals')
  return data?.proposals ?? []
}

export async function approveReconciliationProposal(id: string): Promise<void> {
  await api.post(`/v1/cases/proposals/${id}/approve`, {})
}

export async function rejectReconciliationProposal(id: string): Promise<void> {
  await api.post(`/v1/cases/proposals/${id}/reject`, {})
}

// --- Global search (web features/shared/GlobalSearch.tsx) --------------------

export type GlobalSearchHit = { id: string; leadId: string; title: string; subtitle: string; href: string }

export type GlobalSearchResult = {
  query: string
  cases: GlobalSearchHit[]
  contacts: GlobalSearchHit[]
  documents: GlobalSearchHit[]
  totals?: { cases: number; contacts: number; documents: number }
}

export async function globalSearch(query: string, signal?: AbortSignal): Promise<GlobalSearchResult> {
  const { data } = await api.get('/v1/attorney-dashboard/search', { params: { q: query }, signal })
  return data
}

// --- Attorney notifications feed (web /attorney-dashboard/notifications) ------

export type AttorneyNotification = {
  id: string
  type: string
  title: string
  body: string
  link: string | null
  leadId: string | null
  caseKey?: string | null
  caseLabel?: string | null
  caseId?: string | null
  read: boolean
  createdAt: string
}

export async function getAttorneyNotifications(
  limit = 30
): Promise<{ notifications: AttorneyNotification[]; unreadCount: number }> {
  const { data } = await api.get(`/v1/attorney-dashboard/notifications?limit=${limit}`)
  return {
    notifications: Array.isArray(data?.notifications) ? data.notifications : [],
    unreadCount: Number(data?.unreadCount ?? 0),
  }
}

export async function getAttorneyNotificationUnreadCount(): Promise<number> {
  const { data } = await api.get('/v1/attorney-dashboard/notifications/unread-count')
  return Number(data?.count ?? 0)
}

export async function markAttorneyNotificationRead(id: string): Promise<void> {
  await api.post(`/v1/attorney-dashboard/notifications/${id}/read`, {})
}

export async function markAllAttorneyNotificationsRead(): Promise<void> {
  await api.post('/v1/attorney-dashboard/notifications/read-all', {})
}

export type TourStatus = 'started' | 'completed' | 'dismissed'
export type TourProgressRow = { tourId: string; status: TourStatus; lastStep: number; updatedAt?: string }

export async function getTourProgress(): Promise<TourProgressRow[]> {
  const { data } = await api.get('/v1/tours')
  return Array.isArray(data?.tours) ? data.tours : []
}

export async function saveTourProgress(tourId: string, status: TourStatus, lastStep: number): Promise<void> {
  await api.put(`/v1/tours/${tourId}`, { status, lastStep })
}

// ---- Attorney profile (/attorney-profile) ----------------------------------------

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } }

/** Raw profile record; normalize with `normalizeAttorneyProfile` before use. */
export async function getMyAttorneyProfile(): Promise<any> {
  const { data } = await api.get('/v1/attorney-profile/profile', { ...NO_STORE, params: { t: Date.now() } })
  return data
}

/** Send the whole payload from `toProfileUpdatePayload`; omitted fields are left as the other screen wrote them. */
export async function updateAttorneyProfile(payload: Record<string, unknown>): Promise<any> {
  const { data } = await api.put('/v1/attorney-profile/profile', payload)
  return data
}

export async function uploadAttorneyProfilePhoto(file: { uri: string; name: string; mimeType?: string | null }): Promise<{ photoUrl?: string | null }> {
  const form = new FormData()
  form.append('photo', { uri: file.uri, name: file.name, type: file.mimeType || 'image/jpeg' } as any)
  const { data } = await api.post('/v1/attorney-profile/photo', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  return data
}

export type AttorneyPerformance = {
  leadMetrics?: { totalLeads?: number; acceptanceRate?: number; conversionRate?: number }
  financialMetrics?: { feesCollectedFromPayments?: number; averageFee?: number }
  reviews?: { totalReviews?: number; averageRating?: number }
}

export async function getAttorneyProfilePerformance(period = 'monthly'): Promise<AttorneyPerformance | null> {
  const { data } = await api.get('/v1/attorney-profile/performance', { ...NO_STORE, params: { period, t: Date.now() } })
  return data ?? null
}

export type AttorneyLicenseStatus = {
  hasLicense?: boolean
  licenseVerified?: boolean
  networkVerified?: boolean
  licenseNumber?: string | null
  licenseState?: string | null
  licenseStatus?: string | null
  licenseRecordName?: string | null
  licenseNameMatch?: 'match' | 'mismatch' | 'unknown' | null
  licenseVerificationMethod?: string | null
  licenseVerifiedAt?: string | null
  licenseFileUrl?: string | null
  licenseFileName?: string | null
}

/** `null` from the upload means no bar number could be read off the document. */
export type LicenseDocumentCheck = {
  licenseNumber: string
  state: string
  verified: boolean
  status: string | null
  recordName: string | null
  nameMatch: 'match' | 'mismatch' | 'unknown'
}

export async function getAttorneyLicenseStatus(): Promise<AttorneyLicenseStatus | null> {
  const { data } = await api.get('/v1/attorney-profile/license/status', { ...NO_STORE, params: { t: Date.now() } })
  return data ?? null
}

export async function lookupStateBarLicense(licenseNumber: string, state: string): Promise<{ profile?: AttorneyLicenseStatus }> {
  const { data } = await api.post('/v1/attorney-profile/license/state-bar-lookup', { licenseNumber, state })
  return data
}

export async function uploadAttorneyLicense(
  file: { uri: string; name: string; mimeType?: string | null },
  opts: { licenseNumber?: string; licenseState?: string }
): Promise<{ profile?: AttorneyLicenseStatus; documentCheck?: LicenseDocumentCheck | null }> {
  const form = new FormData()
  form.append('licenseFile', { uri: file.uri, name: file.name, type: file.mimeType || 'application/pdf' } as any)
  if (opts.licenseNumber) form.append('licenseNumber', opts.licenseNumber)
  if (opts.licenseState) form.append('licenseState', opts.licenseState)
  form.append('verificationMethod', 'manual_upload')
  const { data } = await api.post('/v1/attorney-profile/license/upload', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  return data
}

export type DecisionProfile = { negotiationStyle?: string | null; riskTolerance?: string | null }

export async function getAttorneyDecisionProfile(): Promise<DecisionProfile | null> {
  const { data } = await api.get('/v1/attorney-dashboard/attorney/decision-profile')
  return data ?? null
}

export async function saveAttorneyDecisionProfile(payload: { negotiationStyle?: string; riskTolerance?: string }): Promise<void> {
  await api.post('/v1/attorney-dashboard/attorney/decision-profile', payload)
}

// ---- ClearCaseIQ plan & payments (/attorney-billing) --------------------------------

export type PlatformPaymentRecord = {
  id: string
  type: string
  typeLabel: string
  description: string | null
  leadId: string | null
  assessmentId: string | null
  amount: number
  currency: string
  status: string
  paid: boolean
  createdAt: string
}

export type PlatformPaymentHistory = {
  payments: PlatformPaymentRecord[]
  summary: { currency: string; totalPaid: number; paidThisMonth: number; paidCount: number; byType: Record<string, { label: string; amount: number }> }
}

export async function getPlatformPaymentHistory(): Promise<PlatformPaymentHistory> {
  const { data } = await api.get('/v1/payments/platform/history')
  return data
}

type CheckoutUrls = { successUrl?: string; cancelUrl?: string }

export async function createAttorneyPaymentMethodSetupSession(payload: CheckoutUrls): Promise<{ checkoutUrl?: string }> {
  const { data } = await api.post('/v1/payments/payment-methods/setup-session', payload)
  return data
}

export async function createPlatformSubscriptionCheckoutSession(payload: CheckoutUrls & { tierId?: string }): Promise<{ checkoutUrl?: string }> {
  const { data } = await api.post('/v1/payments/platform/subscription-checkout-session', payload)
  return data
}

export async function createLeadCreditCheckoutSession(payload: CheckoutUrls & { amount?: number }): Promise<{ checkoutUrl?: string }> {
  const { data } = await api.post('/v1/payments/platform/lead-credit-checkout-session', payload)
  return data
}

export async function createStripePortalSession(payload: { returnUrl?: string }): Promise<{ url?: string }> {
  const { data } = await api.post('/v1/payments/portal-session', payload)
  return data
}

export async function requestEmailVerification(): Promise<string | null> {
  const { data } = await api.post('/v1/auth/request-email-verification')
  return data?.message ?? null
}
