import type { LegalVerification } from './legalVerification'
import api from './http'
import { trackFeature } from './attorneyActivity'
import { clearStoredAuth } from './auth'
import { apiDebug } from './debug'
import { getCaseClaimToken, saveCaseClaimToken } from './pendingRegistration'

/**
 * The claim token this browser got when it created the case. Without it a read
 * by id alone comes back without the claimant's contact details.
 */
function caseClaimConfig(assessmentId: string) {
  const token = getCaseClaimToken(assessmentId)
  return token ? { headers: { 'x-case-claim': token } } : undefined
}
import type { AttorneyDashboardResponse } from '../../../shared/api-contracts'

/** An ownerless case is only writable by the browser holding its claim token. */
function caseClaimHeaders(assessmentId: string): Record<string, string> | undefined {
  const token = getCaseClaimToken(assessmentId)
  return token ? { 'X-Case-Claim': token } : undefined
}

function uploadClaimHeaders(formData: FormData): Record<string, string> {
  const assessmentId = formData.get('assessmentId')
  return (typeof assessmentId === 'string' && caseClaimHeaders(assessmentId)) || {}
}
import type { HeuristicsConfig } from './heuristics'
import type { FieldMappingsConfig } from './field-mappings'
import type { NotificationTimingConfig } from './notification-timing'

export type { HeuristicsConfig }

// Test authentication
export async function testAuth() {
  try {
    const { data } = await api.get('/v1/auth/me')
    apiDebug.log('Auth test successful:', data)
    return data
  } catch (error: any) {
    apiDebug.error('Auth test failed:', error.response?.data || error.message)
    throw error
  }
}

// Clear authentication data
export function clearAuth() {
  clearStoredAuth()
  apiDebug.log('Authentication data cleared')
}

// Check authentication status
export function getAuthStatus() {
  const token = localStorage.getItem('auth_token')
  const user = localStorage.getItem('user')
  
  apiDebug.log('Auth status check:', {
    hasToken: !!token,
    hasUser: !!user,
    hasValidTokenFormat: token ? token.split('.').length === 3 : false,
  })
  
  if (user) {
    try {
      const userData = JSON.parse(user)
      apiDebug.log('User data:', userData)
    } catch {
      apiDebug.log('User data invalid JSON')
    }
  }
  
  return { hasToken: !!token, hasUser: !!user }
}

// Consent Management API
export const getConsentTemplates = async (type: string) => {
  const response = await api.get(`/v1/consent/templates/${type}`)
  return response.data
}

export const createConsent = async (consentData: {
  consentType: string
  version: string
  documentId: string
  granted: boolean
  signatureData?: string
  signatureMethod?: 'drawn' | 'typed' | 'clicked'
  consentText: string
  expiresAt?: string
}) => {
  const response = await api.post('/v1/consent', consentData)
  return response.data
}

export const getUserConsents = async () => {
  const response = await api.get('/v1/consent/my-consents')
  return response.data
}

export const getConsentStatus = async (userId: string) => {
  const response = await api.get(`/v1/consent/status/${userId}`)
  return response.data
}

export type PublicConsentTemplate = {
  version: string
  documentId: string
  title: string
  effectiveDate: string
  plainLanguageSummary: string
  content: string
}

export async function fetchPublicConsentTemplate(type: string): Promise<PublicConsentTemplate> {
  const response = await api.get(`/v1/consent/templates/${type}`)
  const body = response.data as { success?: boolean; data?: PublicConsentTemplate }
  if (body?.data) return body.data
  throw new Error('Consent template not available')
}

export type PlaintiffConsentCompliance = {
  allRequiredConsentsGranted: boolean
  missingConsents?: string[]
  needsReconsent?: boolean
  missing?: string[]
  outdated?: string[]
}

export async function getPlaintiffConsentCompliance(userId: string): Promise<PlaintiffConsentCompliance> {
  // Cache-bust: stale 304 after POST /consent blocked complete-consent navigation.
  const response = await api.get(`/v1/consent/status/${userId}`, {
    params: { _: Date.now() },
    headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
  })
  const body = response.data as { success?: boolean; data?: PlaintiffConsentCompliance }
  const data = body.data
  if (!data) {
    throw new Error('Consent status unavailable')
  }
  return data
}

export function requestEmailVerification() {
  return api.post('/v1/auth/request-email-verification')
}

export async function verifyEmail(token: string) {
  const { data } = await api.post('/v1/auth/verify-email', { token })
  return data as { ok: boolean; message?: string; error?: string; role?: string | null }
}

export const updateConsent = async (consentId: string, updates: {
  granted?: boolean
  revokedAt?: string
  signatureData?: string
  signatureMethod?: 'drawn' | 'typed' | 'clicked'
}) => {
  const response = await api.patch(`/v1/consent/${consentId}`, updates)
  return response.data
}

// ChatGPT Analysis API
export const analyzeCaseWithChatGPT = async (assessmentId: string) => {
  apiDebug.log('Starting ChatGPT analysis for assessment:', assessmentId)
  const response = await api.post(`/v1/chatgpt/analyze/${assessmentId}`, undefined, caseClaimConfig(assessmentId))
  apiDebug.log('ChatGPT analysis completed:', response.data)
  return response.data
}

export const getChatGPTAnalysis = async (assessmentId: string) => {
  const response = await api.get(`/v1/chatgpt/analysis/${assessmentId}`, caseClaimConfig(assessmentId))
  return response.data
}

export const getChatGPTStatus = async () => {
  const response = await api.get('/v1/chatgpt/status')
  return response.data
}

// SOL rules API
export const getSolRules = async (state: string) => {
  const response = await api.get(`/v1/sol/rules/${state}`)
  return response.data
}

function extractAssessmentId(payload: any): string | undefined {
  const rawId =
    payload?.assessment_id ??
    payload?.assessmentId ??
    payload?.id ??
    payload?.data?.assessment_id ??
    payload?.data?.assessmentId ??
    payload?.data?.id

  if (rawId == null) return undefined
  const id = String(rawId).trim()
  return id && id !== 'undefined' && id !== 'null' ? id : undefined
}

// Assessment API
export async function createAssessment(payload: any) {
  apiDebug.log('createAssessment called with payload:', payload)
  try {
    const { data } = await api.post('/v1/assessments', payload)
    apiDebug.log('createAssessment success:', data)
    const assessmentId = extractAssessmentId(data)
    if (!assessmentId) {
      apiDebug.error('createAssessment returned unexpected response shape:', data)
      throw new Error('Assessment was created but the API response did not include a valid ID.')
    }
    if (typeof data?.claim_token === 'string') saveCaseClaimToken(assessmentId, data.claim_token)
    return assessmentId
  } catch (error: any) {
    apiDebug.error('createAssessment failed:', error)
    apiDebug.error('Error details:', error.response?.data)
    throw error
  }
}

export async function updateAssessment(id: string, patch: any) {
  apiDebug.log('updateAssessment called with:', { id, patch })
  try {
    const { data } = await api.patch(`/v1/assessments/${id}`, patch)
    apiDebug.log('updateAssessment success:', data)
    return data
  } catch (error: any) {
    apiDebug.error('updateAssessment error:', {
      message: error.message,
      response: error.response?.data,
      status: error.response?.status,
      statusText: error.response?.statusText
    })
    throw error
  }
}

export async function getAssessment(id: string) {
  const { data } = await api.get(`/v1/assessments/${id}`, caseClaimConfig(id))
  return data
}

export type PlaintiffDocumentRequest = {
  id: string
  leadId: string | null
  attorney?: {
    id: string
    name?: string | null
    email?: string | null
  } | null
  requestedDocs: string[]
  items: Array<{
    key: string
    label: string
    fulfilled: boolean
    uploadedCount?: number
    /** Category an upload answering this item should be filed under. */
    uploadCategory?: string
    /** Tag naming the item, for custom items that share the `other` category. */
    uploadSubcategory?: string | null
    /** The client's own note on this item, e.g. "I don't have any bills". */
    clientNote?: string | null
    clientNoteAt?: string | null
  }>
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
  requests: PlaintiffDocumentRequest[]
}> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/document-requests`)
  return data
}

/** Save (or, with an empty note, clear) the client's note on one requested item. */
export async function savePlaintiffRequestItemNote(
  assessmentId: string,
  requestId: string,
  itemKey: string,
  note: string,
): Promise<{ itemKey: string; note: string | null; updatedAt: string | null }> {
  const { data } = await api.put(`/v1/assessments/${assessmentId}/document-requests/${requestId}/notes`, {
    itemKey,
    note,
  })
  return data
}

export type EvidenceCategoryNote = { note: string; label: string; updatedAt: string }

/** The claimant's notes on evidence categories, keyed by category. */
export async function getEvidenceNotes(assessmentId: string): Promise<Record<string, EvidenceCategoryNote>> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/evidence-notes`)
  return data?.notes && typeof data.notes === 'object' ? data.notes : {}
}

export async function saveEvidenceNote(
  assessmentId: string,
  category: string,
  label: string,
  note: string,
): Promise<{ category: string; note: string | null; updatedAt: string | null }> {
  const { data } = await api.put(
    `/v1/assessments/${assessmentId}/evidence-notes`,
    { category, label, note },
    { headers: caseClaimHeaders(assessmentId) },
  )
  return data
}

export type PlaintiffSignedDocument = {
  id: string
  documentType: string
  title: string
  status: string
  signedAt?: string | null
  /** The client signed; the attorney's countersignature is still outstanding. */
  awaitingCountersign?: boolean
  downloadAvailable: boolean
  attorney?: { id: string; name?: string | null } | null
}

export type SuggestedDocument = {
  id: string
  label: string
  note: string | null
  suggestedBy: 'plaintiff' | 'attorney'
  suggestedByName: string | null
  createdAt: string
  /** Evidence subcategory uploads for this item are filed under. */
  subcategory: string
  fileCount: number
}

export const SUGGESTED_DOC_CATEGORY = 'other'

export async function getPlaintiffSuggestedDocuments(assessmentId: string): Promise<SuggestedDocument[]> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/suggested-documents`)
  return Array.isArray(data?.documents) ? data.documents : []
}

export async function addPlaintiffSuggestedDocument(assessmentId: string, payload: { label: string; note?: string }) {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/suggested-documents`, payload)
  return data?.document as SuggestedDocument
}

export async function removePlaintiffSuggestedDocument(assessmentId: string, docId: string) {
  await api.delete(`/v1/assessments/${assessmentId}/suggested-documents/${docId}`)
}

export async function getLeadSuggestedDocuments(leadId: string): Promise<SuggestedDocument[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/suggested-documents`)
  return Array.isArray(data?.documents) ? data.documents : []
}

export async function addLeadSuggestedDocument(leadId: string, payload: { label: string; note?: string }) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/suggested-documents`, payload)
  return data?.document as SuggestedDocument
}

export async function removeLeadSuggestedDocument(leadId: string, docId: string) {
  await api.delete(`/v1/attorney-dashboard/leads/${leadId}/suggested-documents/${docId}`)
}

export async function getPlaintiffSignedDocuments(assessmentId: string): Promise<{
  assessmentId: string
  leadId: string | null
  documents: PlaintiffSignedDocument[]
}> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/signed-documents`)
  return data
}

export type ContactTopic =
  | 'general'
  | 'plaintiff_support'
  | 'attorney_partnership'
  | 'media_press'
  | 'privacy'
  | 'other'

/** Submit a public "Contact us" inquiry (no auth required). */
export async function submitContactInquiry(input: {
  name: string
  email: string
  topic: ContactTopic
  message: string
  /** Honeypot — leave empty; only bots fill it. */
  company?: string
}): Promise<{ ok: boolean }> {
  const { data } = await api.post('/v1/contact', input)
  return data
}

export type SupportCategory =
  | 'technical_issue'
  | 'case_help'
  | 'attorney_matching'
  | 'account_access'
  | 'privacy'
  | 'other'

export type SupportPriority = 'low' | 'medium' | 'high'

/**
 * Submit a support request (no auth required). Creates a triage-able ticket the
 * team can pick up in the admin dashboard and emails the support inbox.
 */
export async function submitSupportRequest(input: {
  name: string
  email: string
  category: SupportCategory
  priority: SupportPriority
  subject: string
  description: string
  pageUrl?: string
  /** Honeypot — leave empty; only bots fill it. */
  company?: string
}): Promise<{ ok: boolean; ticketId?: string | null }> {
  const { data } = await api.post('/v1/contact/support-request', input)
  return data
}

export interface SupportChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/**
 * Send the conversation to the AI Help Assistant and get the next reply.
 * `escalate` hints the UI to surface the "contact support" affordance.
 */
export async function sendSupportChatMessage(
  messages: SupportChatMessage[],
  language: 'en' | 'es' | 'zh' = 'en'
): Promise<{ reply: string; escalate?: boolean; degraded?: boolean }> {
  const { data } = await api.post('/v1/support/chat', { messages, language })
  return data
}

export interface PlaintiffFeedNotification {
  id: string
  type: string
  title: string
  body: string
  link: string | null
  assessmentId: string | null
  read: boolean
  createdAt: string
}

export async function getPlaintiffNotifications(limit = 30): Promise<{
  notifications: PlaintiffFeedNotification[]
  unreadCount: number
}> {
  const { data } = await api.get('/v1/plaintiff/notifications', { params: { limit } })
  return data
}

export async function markAllPlaintiffNotificationsRead(): Promise<{ updated: number }> {
  const { data } = await api.post('/v1/plaintiff/notifications/read-all')
  return data
}

export async function markPlaintiffNotificationRead(id: string): Promise<{ updated: number }> {
  const { data } = await api.post(`/v1/plaintiff/notifications/${id}/read`)
  return data
}

/**
 * Where the six-character code in an offer text points.
 *
 * The text carries the code rather than the lead URL because the real one is
 * around eighty characters and would cost the message a segment on its own.
 */
export async function resolveOfferCode(code: string): Promise<{
  introId: string
  status: string
  path: string
}> {
  const { data } = await api.get(`/v1/intros/by-code/${encodeURIComponent(code)}`)
  return data
}

export type PlaintiffCaseTask = {
  id: string
  title: string
  notes?: string | null
  status: string
  priority: string
  dueDate?: string | null
  taskType?: string
  /** External link for the task's action (e.g. the e-signature page). */
  actionUrl?: string | null
  /** Signature tasks: who sent it and what is being signed. */
  attorneyName?: string | null
  documentTitle?: string | null
}

export async function getPlaintiffCaseTasks(assessmentId: string): Promise<{
  assessmentId: string
  tasks: PlaintiffCaseTask[]
}> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/tasks`)
  return data
}

// Case Insights - Medical Chronology, Case Preparation, Settlement Benchmarks
export async function getMedicalChronology(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/medical-chronology`)
  return data.chronology
}

export async function getCasePreparation(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/case-preparation`)
  return data
}

export async function getSettlementBenchmarks(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/settlement-benchmarks`)
  return data.benchmarks
}

export async function listAssessments() {
  const { data } = await api.get('/v1/assessments')
  return data
}

export async function associateAssessments(assessmentIds: string[]) {
  const { data } = await api.post('/v1/assessments/associate', { assessmentIds })
  return data
}

export async function submitCaseForReview(
  assessmentId: string,
  contactInfo?: {
    firstName: string
    email: string
    phone: string
    preferredContactMethod?: 'phone' | 'text' | 'email'
    hipaa?: boolean
    rankedAttorneyIds?: string[]
    dismissedAttorneyIds?: string[]
    attorneyShareAuthorized?: boolean
    otpCode?: string
  }
) {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/submit-for-review`, contactInfo || {}, {
    headers: caseClaimHeaders(assessmentId),
  })
  return data
}

/** Step 18: Plaintiff dashboard - routing status (attorneys reviewing, matched, etc.) */
export async function getRoutingStatus(assessmentId: string) {
  const { data } = await api.get(`/v1/case-routing/assessment/${assessmentId}/status`)
  return data
}

export interface PendingAttorneyBatch {
  batchNumber: number
  proposedAt: string
  attorneys: Array<{
    id: string
    name: string
    firmName: string | null
    city: string | null
    state: string | null
  }>
}

/**
 * Attorneys we would contact next, held until the plaintiff approves them. Nobody
 * beyond the plaintiff's own picks is contacted without this step.
 */
export async function getPendingAttorneyBatch(assessmentId: string): Promise<PendingAttorneyBatch | null> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/routing/pending-batch`, { headers: caseClaimHeaders(assessmentId) })
  return data?.pending ?? null
}

export async function approvePendingAttorneyBatch(assessmentId: string, approvedAttorneyIds: string[]) {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/routing/pending-batch/approve`, {
    approvedAttorneyIds,
  }, { headers: caseClaimHeaders(assessmentId) })
  return data
}

export async function declinePendingAttorneyBatch(assessmentId: string) {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/routing/pending-batch/decline`, {}, { headers: caseClaimHeaders(assessmentId) })
  return data
}

// Prediction API
export async function predict(assessmentId: string) {
  const { data } = await api.post('/v1/predict', { assessmentId })
  return data
}

export async function simulateScenario(base: any, toggles: any) {
  const { data } = await api.post('/v1/predict/simulate', { base, toggles })
  return data
}

export async function getPredictions(assessmentId: string) {
  const { data } = await api.get(`/v1/predict/${assessmentId}`)
  return data
}

// Attorney API
export async function searchAttorneys(params: { venue?: string; claim_type?: string; limit?: number }) {
  const { data } = await api.get('/v1/attorneys/search', { params })
  return data
}

export async function getAttorney(id: string) {
  const { data } = await api.get(`/v1/attorneys/${id}`)
  return data
}

// Introduction API
export async function requestIntroduction(assessmentId: string, attorneyId: string, message?: string) {
  const { data } = await api.post('/v1/intros/request', { assessmentId, attorneyId, message })
  return data
}

export async function getIntroduction(id: string) {
  const { data } = await api.get(`/v1/intros/${id}`)
  return data
}

export async function listIntroductions(assessmentId: string) {
  const { data } = await api.get(`/v1/intros/assessment/${assessmentId}`)
  return data
}

// Files API
export async function uploadFile(file: File, assessmentId?: string) {
  const formData = new FormData()
  formData.append('file', file)
  if (assessmentId) {
    formData.append('assessmentId', assessmentId)
  }
  
  const { data } = await api.post('/v1/files/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    }
  })
  return data
}

export async function getFile(fileId: string) {
  const { data } = await api.get(`/v1/files/${fileId}`)
  return data
}

export async function listFiles(assessmentId: string) {
  const { data } = await api.get(`/v1/files/assessment/${assessmentId}`)
  return data
}

// SOL API
export async function calculateSOL(
  incidentDate: string,
  venue: { state: string; county?: string },
  claimType: string,
  known: { defendantType?: 'private' | 'government'; facts?: Record<string, unknown> } = {},
) {
  const { data } = await api.post('/v1/sol/calculate', { incidentDate, venue, claimType, ...known })
  return data
}

// Incident narrative -> structured details (best-effort; extraction may be null).
// Every enum mirrors an option list in IntakeWizardQuick — see the note on the
// server-side type in api/src/lib/incident-extraction.ts.
export interface IncidentExtraction {
  crashType: 'rear_end' | 'side_impact' | 'head_on' | 'left_turn' | 'multi_vehicle' | 'pedestrian' | 'bicycle' | 'not_sure' | null
  atFault: 'other_driver' | 'shared' | 'not_sure' | null
  isVehicle: boolean
  policeReport: 'yes' | 'no' | 'unknown'
  witnesses: 'yes' | 'no' | 'unknown'
  photos: 'yes' | 'no' | 'unknown'
  incidentDate: string | null
  state: string | null
  county: string | null
  injurySeverity: 'minor' | 'moderate' | 'serious' | 'surgery' | 'unsure' | null
  firstCare: 'er' | 'urgent_care' | 'primary_care' | 'other' | 'none' | null
  careTiming: 'same_day' | 'next_day' | 'within_2_3_days' | 'within_week' | 'more_than_week' | 'not_sure' | null
  emsResponded: 'yes' | 'no' | 'unknown'
  bodyParts: Array<'neck' | 'lower_back' | 'shoulder' | 'knee' | 'head_concussion' | 'hand_wrist' | 'hip' | 'other'>
  summary: string
  confidence: number
}

export async function extractIncidentDetails(narrative: string, injuryType?: string): Promise<IncidentExtraction | null> {
  const { data } = await api.post('/v1/incident-extraction', { narrative, injuryType })
  return (data?.extraction ?? null) as IncidentExtraction | null
}

export async function getSOLRules(state: string) {
  const { data } = await api.get(`/v1/sol/rules/${state}`)
  return data
}

// Demand Letter API
export async function generateDemandLetter(
  assessmentId: string,
  targetAmount: number,
  recipient: any,
  message?: string,
  mode?: 'represented' | 'pro_se',
  sender?: { name?: string; contact?: string }
) {
  const { data } = await api.post(
    '/v1/demands/generate',
    { assessmentId, targetAmount, recipient, message, mode, sender },
    { headers: caseClaimHeaders(assessmentId) },
  )
  return data
}

export async function getDemandLetter(demandId: string) {
  const { data } = await api.get(`/v1/demands/${demandId}`, {
    params: { ts: Date.now() }
  })
  return data
}

export async function listDemandLetters(assessmentId: string) {
  const { data } = await api.get(`/v1/demands/assessment/${assessmentId}`, {
    params: { ts: Date.now() }
  })
  return data
}

export async function draftDemandLetter(assessmentId: string) {
  const { data } = await api.post(`/v1/demands/draft/${assessmentId}`)
  return data
}

export async function downloadDemandLetterDocx(demandId: string) {
  const { data } = await api.get(`/v1/demands/${demandId}/docx`, {
    responseType: 'blob',
    params: { ts: Date.now() }
  })
  return data
}

// Authentication API
export async function register(payload: any) {
  const { data } = await api.post('/v1/auth/register', payload)
  return data
}

export async function login(payload: any) {
  const { data } = await api.post('/v1/auth/login', payload)
  return data
}

// Attorney login
export async function loginAttorney(payload: any) {
  const { data } = await api.post('/v1/auth/attorney-login', payload)
  return data
}

export async function getCurrentUser() {
  const { data } = await api.get('/v1/auth/me')
  return data
}

export async function updateProfile(payload: any) {
  const { data } = await api.put('/v1/auth/me', payload)
  return data
}

export async function uploadPlaintiffAvatar(file: File) {
  const form = new FormData()
  form.append('photo', file)
  const { data } = await api.post('/v1/auth/me/avatar', form)
  return data
}

export async function deletePlaintiffAvatar() {
  const { data } = await api.delete('/v1/auth/me/avatar')
  return data
}

export async function changePassword(payload: any) {
  const { data } = await api.put('/v1/auth/change-password', payload)
  // The change signs out every session, this one included; the reply carries
  // its replacement.
  if (typeof data?.token === 'string') localStorage.setItem('auth_token', data.token)
  return data
}

// Favorites API
export async function getFavoriteAttorneys() {
  const { data } = await api.get('/v1/favorites')
  return data
}

export async function addFavoriteAttorney(attorneyId: string, notes?: string) {
  const { data } = await api.post('/v1/favorites', { attorneyId, notes })
  return data
}

export async function updateFavoriteAttorney(favoriteId: string, notes: string) {
  const { data } = await api.put(`/v1/favorites/${favoriteId}`, { notes })
  return data
}

export async function removeFavoriteAttorney(favoriteId: string) {
  const { data } = await api.delete(`/v1/favorites/${favoriteId}`)
  return data
}

// Appointments API
export async function createAppointment(appointmentData: any) {
  const { data } = await api.post('/v1/appointments', appointmentData)
  return data
}

export async function getAppointments() {
  const { data } = await api.get('/v1/appointments')
  return data
}

export async function getAppointment(appointmentId: string) {
  const { data } = await api.get(`/v1/appointments/${appointmentId}`)
  return data
}

export async function updateAppointment(appointmentId: string, updates: any) {
  const { data } = await api.put(`/v1/appointments/${appointmentId}`, updates)
  return data
}

export async function cancelAppointment(appointmentId: string, reason: string) {
  // Send the reason in BOTH the body and the query string: DELETE-with-body is
  // valid but some proxies/CDNs strip the body, which caused the server to reject
  // the cancel as "reason required" even when one was provided (CP: unable to
  // cancel scheduled meeting). The query param is the resilient fallback.
  const { data } = await api.delete(`/v1/appointments/${appointmentId}`, {
    data: { reason },
    params: { reason },
  })
  return data
}

export async function joinAppointmentWaitlist(payload: {
  attorneyId: string
  assessmentId?: string
  appointmentId?: string
  preferredDate?: string
}) {
  const { data } = await api.post('/v1/appointments/waitlist', payload)
  return data
}

export async function getAppointmentPreparation(appointmentId: string) {
  const { data } = await api.get(`/v1/appointments/${appointmentId}/prep`)
  return data
}

export async function updateAppointmentPreparation(appointmentId: string, payload: {
  preparationNotes?: string
  checkInStatus?: 'pending' | 'completed'
  items?: Array<{ id: string; status: 'pending' | 'uploaded' | 'completed' | 'skipped' }>
}) {
  const { data } = await api.put(`/v1/appointments/${appointmentId}/prep`, payload)
  return data
}

export async function getAttorneyAvailability(attorneyId: string, date: string, duration = 30) {
  const { data } = await api.get(`/v1/appointments/attorney/${attorneyId}/availability?date=${date}&duration=${duration}`)
  return data
}

// Attorney Profiles API
export async function getAttorneyProfile(attorneyId: string) {
  const { data } = await api.get(`/v1/attorney-profiles/${attorneyId}`)
  return data
}

export interface AttorneyTrustMetrics {
  attorneyId: string
  averageRating: number
  totalReviews: number
  averageResponseHours: number | null
  responseBadge: string
  introductionsCount: number
  respondedCount: number
  acceptanceRate: number
  casesHandled: number
  resolvedCount: number
  retainRate: number
  favorableRate: number
  outcomeBreakdown: { retained: number; settled: number; won: number; lost: number; consulted: number }
  averageSettlement: number
  totalSettlements: number
  settlementCount: number
  wentToTrialCount: number
  plaintiffSatisfaction: number | null
  attorneySatisfaction: number | null
}

export async function getAttorneyTrustMetrics(attorneyId: string): Promise<AttorneyTrustMetrics> {
  const { data } = await api.get(`/v1/attorney-profiles/${attorneyId}/trust-metrics`)
  return data
}

export interface FirmTrustMetrics {
  firmId: string
  attorneyCount: number
  averageRating: number
  totalReviews: number
  acceptanceRate: number
  retainRate: number
  favorableRate: number
  averageSettlement: number
  totalSettlements: number
  settlementCount: number
  casesHandled: number
  plaintiffSatisfaction: number | null
  averageResponseHours: number | null
}

export interface FirmProfile {
  id: string
  name: string
  slug: string
  tagline: string | null
  description: string | null
  logoUrl: string | null
  website: string | null
  phone: string | null
  city: string | null
  state: string | null
  zip: string | null
  foundedYear: number | null
  practiceAreas: string[]
  offices: { id: string; name: string; city: string | null; state: string | null; practiceAreas: string[] }[]
  attorneys: {
    id: string
    name: string
    specialties: string[]
    averageRating: number
    totalReviews: number
    isVerified: boolean
    responseTimeHours: number
  }[]
}

export async function getPublicFirms(params?: { state?: string; q?: string }) {
  const search = new URLSearchParams()
  if (params?.state) search.append('state', params.state)
  if (params?.q) search.append('q', params.q)
  const { data } = await api.get<{ firms: Array<{ id: string; name: string; slug: string; tagline: string | null; logoUrl: string | null; city: string | null; state: string | null; practiceAreas: string[]; attorneyCount: number }> }>(
    `/v1/firms?${search.toString()}`,
  )
  return data.firms
}

export async function getFirmProfile(slug: string): Promise<{ firm: FirmProfile; metrics: FirmTrustMetrics }> {
  const { data } = await api.get(`/v1/firms/${slug}`)
  return data
}

export async function createAttorneyReview(attorneyId: string, reviewData: any) {
  const { data } = await api.post(`/v1/attorney-profiles/${attorneyId}/reviews`, reviewData)
  return data
}

export async function getAttorneyAvailabilityProfile(attorneyId: string, date: string, duration = 30) {
  const { data } = await api.get(`/v1/attorney-profiles/${attorneyId}/availability?date=${date}&duration=${duration}`)
  return data
}

// Messaging API
export async function getOrCreateChatRoom(attorneyId: string, assessmentId?: string) {
  const { data } = await api.post('/v1/messaging/chat-room', { attorneyId, assessmentId })
  return data
}

export async function getChatRooms() {
  const { data } = await api.get('/v1/messaging/chat-rooms')
  return data
}

// Unread message summary for the plaintiff notification bell
export async function getPlaintiffMessageSummary() {
  const { data } = await api.get('/v1/messaging/unread-summary')
  return data
}

export async function sendMessage(messageData: any) {
  const { data } = await api.post('/v1/messaging/send', messageData)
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

export async function getChatRoomMessages(chatRoomId: string, limit = 50, offset = 0) {
  const { data } = await api.get(`/v1/messaging/chat-room/${chatRoomId}/messages?limit=${limit}&offset=${offset}`)
  return normalizeChatMessagesResponse(data)
}

// ---- Recorded calls (Amazon Connect + Contact Lens) ----
export interface CallTranscriptDto {
  status: string
  source: string
  summary?: string | null
  sentiment?: string | null
  actionItems: string[]
  keyFacts: string[]
  fullText?: string
  segments?: Array<{ speaker: string; startMs: number; endMs: number; text: string }>
}
export interface CallDto {
  id: string
  status: string
  direction: string
  failureReason?: string | null
  attorneyId?: string | null
  chatRoomId?: string | null
  assessmentId?: string | null
  plaintiffPhone?: string | null
  attorneyPhone?: string | null
  startedAt?: string | null
  answeredAt?: string | null
  endedAt?: string | null
  durationSec?: number | null
  createdAt: string
  hasRecording: boolean
  transcript: CallTranscriptDto | null
}

export async function getCallsEnabled(): Promise<{ enabled: boolean }> {
  const { data } = await api.get('/v1/calls/config/status')
  return data
}

export async function getCallRecordingConsent(): Promise<{
  granted: boolean
  version: string | null
  title: string | null
  summary: string | null
}> {
  const { data } = await api.get('/v1/calls/consent')
  return data
}

export async function grantCallRecordingConsent(granted = true) {
  const { data } = await api.post('/v1/calls/consent', { granted })
  return data
}

export async function startRecordedCall(payload: {
  chatRoomId?: string
  attorneyId?: string
  assessmentId?: string
  acknowledgeRecording?: boolean
}): Promise<{ call: CallDto }> {
  const { data } = await api.post('/v1/calls/start', payload)
  return data
}

export async function listCalls(chatRoomId?: string): Promise<{ calls: CallDto[] }> {
  const { data } = await api.get('/v1/calls', { params: chatRoomId ? { chatRoomId } : {} })
  return data
}

export async function getCall(id: string): Promise<{ call: CallDto }> {
  const { data } = await api.get(`/v1/calls/${id}`)
  return data
}

export async function cancelCall(id: string): Promise<{ call: CallDto }> {
  const { data } = await api.post(`/v1/calls/${id}/cancel`, {})
  return data
}

export async function markMessagesAsRead(chatRoomId: string) {
  const { data } = await api.put(`/v1/messaging/chat-room/${chatRoomId}/read`)
  return data
}

export async function askChatBot(message: string, sessionId?: string, context?: string) {
  const { data } = await api.post('/v1/messaging/chatbot', { message, sessionId, context })
  return data
}

export async function getChatBotSessions() {
  const { data } = await api.get('/v1/messaging/chatbot/sessions')
  return data
}

// Attorney Messaging API (attorney-dashboard routes)
export async function getAttorneyChatRooms() {
  const { data } = await api.get('/v1/attorney-dashboard/messaging/chat-rooms')
  return data
}

type PollConfig = { signal?: AbortSignal; retries?: number }

// Badges in the workspace nav and the header bell read the same counters at
// the same moments (page load, tab shown). One request answers both.
const SHARED_GET_TTL_MS = 5000
const sharedGets = new Map<string, { at: number; promise: Promise<any> }>()

function sharedGet<T>(url: string, config?: PollConfig): Promise<T> {
  const hit = sharedGets.get(url)
  if (hit && Date.now() - hit.at < SHARED_GET_TTL_MS) return hit.promise
  // No caller signal here: one caller unmounting must not cancel the other's answer.
  const promise = api.get<T>(url, { retries: config?.retries }).then((res) => res.data)
  sharedGets.set(url, { at: Date.now(), promise })
  promise.catch(() => {
    if (sharedGets.get(url)?.promise === promise) sharedGets.delete(url)
  })
  return promise
}

export async function getAttorneyUnreadCount(config?: PollConfig) {
  const { data } = await api.get('/v1/attorney-dashboard/messaging/unread-count', config)
  return data
}

// Consolidated attorney messaging summary: total unread + awaiting-reply counts
// plus a per-conversation breakdown, in a single call (see messaging route).
export async function getAttorneyUnreadSummary(config?: PollConfig) {
  const { data } = await api.get('/v1/messaging/attorney/unread-summary', config)
  return data
}

// Attorney notifications feed (new matches, expiring/expired, evidence, messages, consults).
export interface AttorneyNotification {
  id: string
  type: string
  title: string
  body: string
  link: string | null
  leadId: string | null
  /** The case this is about, for grouping; null for general notifications. */
  caseKey?: string | null
  caseLabel?: string | null
  caseId?: string | null
  read: boolean
  createdAt: string
}

export async function getAttorneyNotifications(limit = 30, config?: PollConfig): Promise<{ notifications: AttorneyNotification[]; unreadCount: number }> {
  const { data } = await api.get(`/v1/attorney-dashboard/notifications?limit=${limit}`, config)
  return data
}

export async function getAttorneyNotificationUnreadCount(config?: PollConfig): Promise<{ count: number }> {
  return sharedGet('/v1/attorney-dashboard/notifications/unread-count', config)
}

export async function markAttorneyNotificationRead(id: string): Promise<{ updated: number; unreadCount: number }> {
  sharedGets.delete('/v1/attorney-dashboard/notifications/unread-count')
  const { data } = await api.post(`/v1/attorney-dashboard/notifications/${id}/read`, {})
  return data
}

export async function markAllAttorneyNotificationsRead(): Promise<{ updated: number; unreadCount: number }> {
  sharedGets.delete('/v1/attorney-dashboard/notifications/unread-count')
  const { data } = await api.post('/v1/attorney-dashboard/notifications/read-all', {})
  return data
}

export async function getOrCreateAttorneyChatRoom(userId: string | null | undefined, assessmentId?: string) {
  const { data } = await api.post('/v1/attorney-dashboard/messaging/chat-room', { userId: userId || undefined, assessmentId })
  return data
}

export async function getAttorneyChatRoomMessages(chatRoomId: string, limit = 50, offset = 0) {
  const { data } = await api.get(`/v1/attorney-dashboard/messaging/chat-room/${chatRoomId}/messages?limit=${limit}&offset=${offset}`)
  return normalizeChatMessagesResponse(data)
}

export async function sendAttorneyMessage(
  chatRoomId: string,
  content: string,
  messageType = 'text',
  channel?: 'sms',
): Promise<{
  messageId: string
  /** Present when sent by text: the message is in the thread either way. */
  sms?: { ok: true; deliveredTo: string } | { ok: false; error: string }
}> {
  const { data } = await api.post('/v1/attorney-dashboard/messaging/send', {
    chatRoomId,
    content,
    messageType,
    ...(channel ? { channel } : {}),
  })
  return data
}

export async function markAttorneyMessagesRead(chatRoomId: string) {
  const { data } = await api.put(`/v1/attorney-dashboard/messaging/chat-room/${chatRoomId}/read`)
  // Nav unread badges poll on an interval; nudge them immediately so the
  // Messages count drops as soon as the attorney opens/reads a thread (CP-602).
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('attorney-unread-refresh'))
  }
  return data
}

export async function getAttorneyMessageTemplates(leadId?: string) {
  const { data } = await api.get('/v1/attorney-dashboard/messaging/templates', {
    params: leadId ? { leadId } : undefined,
  })
  return data
}

// Case Tracker API
export async function getCaseDashboard() {
  const { data } = await api.get('/v1/case-tracker/dashboard')
  return data
}

export async function getCaseDetails(caseId: string) {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}`)
  return data
}

export async function updateCaseStatus(caseId: string, updates: any) {
  const { data } = await api.put(`/v1/case-tracker/case/${caseId}`, updates)
  return data
}

export async function getCaseTimeline(caseId: string) {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}/timeline`)
  return data
}

export type CaseCommandCenter = {
  assessmentId: string
  leadId: string | null
  stage: {
    key: string
    title: string
    detail: string
    plaintiffTitle: string
    plaintiffDetail: string
    progressPercent: number
  }
  readiness: {
    score: number
    label: string
    detail: string
    factors: Array<{
      key: string
      label: string
      points: number
      max: number
      /** Whether the points came from an uploaded document or from what the client told us. */
      basis: 'documented' | 'self_reported' | 'missing'
      hint?: string
    }>
  }
  valueStory: {
    median: number
    low: number
    high: number
    detail: string
  }
  liabilityStory: {
    label: string
    detail: string
  }
  coverageStory: {
    label: string
    detail: string
    policyLimit: number | null
  }
  /** Attorney responses only: the header's carrier, claim, limits, adjuster and approved demand. */
  caseOverview?: {
    defendantCarrier: string | null
    claimNumber: string | null
    policyNumber: string | null
    policyLimit: number | null
    policyLimitConfirmed: boolean
    adjuster: { name: string | null; email: string | null; phone: string | null } | null
    insuranceSource: 'policy' | 'intake' | null
    approvedDemand: { amount: number; approvedByName: string | null; approvedAt: string | null; letterStatus: string } | null
  }
  negotiationSummary: {
    eventCount: number
    latestEventType: string | null
    latestStatus: string | null
    latestEventDate: string | null
    latestDemand: number | null
    latestOffer: number | null
    gapToDemand: number | null
    posture: string
    recommendedMove: string
  }
  treatmentMonitor: {
    chronologyCount: number
    providerCount: number
    providers: string[]
    latestTreatmentDate: string | null
    largestGapDays: number
    status: string
    recommendedAction: string
    posture?: 'complete' | 'active' | 'gap' | 'unknown'
    postureDetail?: string
  }
  /** Whether the file may move toward a demand, and what is holding it back. */
  demandGate?: {
    ready: boolean
    detail: string
    blockers: Array<{ key: string; title: string; detail: string }>
    /** Not blocking: `review` needs an attorney decision, `optional` is worth gathering. */
    advisories?: Array<{ key: string; tier: 'review' | 'optional'; title: string; detail: string }>
  }
  medicalCostBenchmark: {
    status: 'available' | 'limited' | 'unavailable'
    matchedEventCount: number
    totalChronologyEvents: number
    matchedCategories: Array<{
      categoryLabel: string
      specialtyBucket: string
      piCategory: string
      benchmarkCode: string
      benchmarkDescription: string
      providerMonthRows: number
      medianPaidPerPatient: number
      p90PaidPerPatient: number
      weightedPaidPerPatient: number
    }>
    unmatchedLabels: string[]
    benchmarkTypicalTotal: number | null
    benchmarkHighTotal: number | null
    medCharges: number | null
    detail: string
    caution: string
  }
  strengths: Array<{ title: string; detail: string; severity: 'high' | 'medium' | 'low' }>
  weaknesses: Array<{ title: string; detail: string; severity: 'high' | 'medium' | 'low' }>
  defenseRisks: Array<{ title: string; detail: string; severity: 'high' | 'medium' | 'low' }>
  missingItems: Array<{ key: string; label: string; priority: 'high' | 'medium' | 'low'; plaintiffReason: string }>
  nextBestAction: {
    actionType: 'request_documents' | 'schedule_consult' | 'client_follow_up' | 'prepare_demand' | 'review_negotiation'
    title: string
    detail: string
  }
  suggestedDocumentRequest: {
    requestedDocs: string[]
    customMessage: string
  } | null
  suggestedPlaintiffUpdate: string
  copilot: {
    suggestedPrompts: string[]
    evidenceContext: Array<{ label: string; detail: string }>
  }
  sources: Array<{ label: string; detail: string }>
}

export async function getCaseCommandCenter(caseId: string) {
  const { data } = await api.get<CaseCommandCenter>(`/v1/case-tracker/case/${caseId}/command-center`)
  return data
}

// Financing API
export async function getFundingPartners(amount?: number, caseType?: string) {
  const params = new URLSearchParams()
  if (amount) params.append('amount', amount.toString())
  if (caseType) params.append('caseType', caseType)
  
  const { data } = await api.get(`/v1/financing/partners?${params.toString()}`)
  return data
}

export async function calculateFundingCosts(calculationData: any) {
  const { data } = await api.post('/v1/financing/calculate', calculationData)
  return data
}

export async function submitFundingRequest(requestData: any) {
  const { data } = await api.post('/v1/financing/request', requestData)
  return data
}

export async function getFundingRequests() {
  const { data } = await api.get('/v1/financing/requests')
  return data
}

export async function getMedicalProviders(location?: string, specialty?: string) {
  const params = new URLSearchParams()
  if (location) params.append('location', location)
  if (specialty) params.append('specialty', specialty)
  
  const { data } = await api.get(`/v1/financing/medical-providers?${params.toString()}`)
  return data
}

// Smart Recommendations API
export async function getSmartAttorneyRecommendations(assessmentId: string, preferences?: any) {
  const { data } = await api.post('/v1/smart-recommendations/attorneys', { assessmentId, preferences })
  return data
}

export async function getCaseInsights(assessmentId: string) {
  const { data } = await api.get(`/v1/smart-recommendations/insights/${assessmentId}`)
  return data
}

export async function getSmartTreatmentRecommendations(assessmentId: string) {
  const { data } = await api.get(`/v1/smart-recommendations/treatment/${assessmentId}`)
  return data
}

export async function getSimilarCaseOutcomes(assessmentId: string) {
  const { data } = await api.get(`/v1/smart-recommendations/similar-cases/${assessmentId}`)
  return data
}

// Evidence Upload API
export async function uploadEvidenceFile(formData: FormData) {
  const { data } = await api.post('/v1/evidence/upload', formData, {
    headers: {
      ...uploadClaimHeaders(formData),
      'Content-Type': 'multipart/form-data'
    }
  })
  return data
}

export async function uploadMultipleEvidenceFiles(formData: FormData) {
  const { data } = await api.post('/v1/evidence/upload-multiple', formData, {
    headers: {
      ...uploadClaimHeaders(formData),
      'Content-Type': 'multipart/form-data'
    }
  })
  return data
}

/** Lightweight image relevance pre-check (no persistence). Returns { vision: {...} }. */
export async function precheckEvidenceImage(formData: FormData) {
  const { data } = await api.post('/v1/evidence/vision-precheck', formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    }
  })
  return data
}

export async function getEvidenceFiles(assessmentId?: string, category?: string, processingStatus?: string, query?: string) {
  const params = new URLSearchParams()
  if (assessmentId) params.append('assessmentId', assessmentId)
  if (category) params.append('category', category)
  if (processingStatus) params.append('processingStatus', processingStatus)
  if (query) params.append('query', query)
  
  const { data } = await api.get(`/v1/evidence?${params.toString()}`)
  return data
}

export async function getEvidenceFile(fileId: string) {
  const { data } = await api.get(`/v1/evidence/${fileId}`)
  return data
}

export async function processEvidenceFile(fileId: string, assessmentId?: string) {
  const headers = assessmentId ? caseClaimHeaders(assessmentId) : undefined
  const { data } = await api.post(`/v1/evidence/${fileId}/process`, undefined, { headers })
  return data
}

export async function updateEvidenceFile(fileId: string, updates: {
  category?: string
    subcategory?: string
  description?: string
  accessLevel?: 'private' | 'attorney' | 'shared'
  isVerified?: boolean
  tags?: string[] | string
  relevanceScore?: number
  provenanceSource?: string
  provenanceNotes?: string
  provenanceActor?: string
  provenanceDate?: string
}) {
  const { data } = await api.put(`/v1/evidence/${fileId}`, updates)
  return data
}

export async function getEvidenceInsights(assessmentId?: string) {
  const params = new URLSearchParams()
  if (assessmentId) params.append('assessmentId', assessmentId)
  const { data } = await api.get(`/v1/evidence/insights/summary?${params.toString()}`)
  return data
}

export async function getEvidenceAnnotations(fileId: string) {
  const { data } = await api.get(`/v1/evidence/${fileId}/annotations`)
  return data
}

export async function createEvidenceAnnotation(fileId: string, payload: {
  content: string
  anchor?: string
  pageNumber?: number
}) {
  const { data } = await api.post(`/v1/evidence/${fileId}/annotations`, payload)
  return data
}

export async function deleteEvidenceFile(fileId: string, assessmentId?: string) {
  const headers = assessmentId ? caseClaimHeaders(assessmentId) : undefined
  const { data } = await api.delete(`/v1/evidence/${fileId}`, { headers })
  return data
}

export async function getEvidenceProcessingJobs(fileId: string) {
  const { data } = await api.get(`/v1/evidence/${fileId}/jobs`)
  return data
}

// Attorney registration
export async function registerAttorney(data: any) {
  const { data: response } = await api.post('/v1/attorney-register/register', data)
  return response
}

// Update attorney profile preferences
export async function updateAttorneyProfile(data: any) {
  const { data: response } = await api.put('/v1/attorney-profile/profile', data)
  return response
}

// Upload attorney profile photo (avatar). Returns the updated profile record.
export async function uploadAttorneyProfilePhoto(file: File) {
  const form = new FormData()
  form.append('photo', file)
  const { data: response } = await api.post('/v1/attorney-profile/photo', form)
  return response
}

export async function getAttorneyProfilePerformance(params: {
  period?: string
  startDate?: string
  endDate?: string
} = {}) {
  const { data } = await api.get('/v1/attorney-profile/performance', {
    params: {
      ...params,
      t: Date.now(),
    },
    headers: {
      'Cache-Control': 'no-store',
    },
  })
  return data
}

export type VerifiedVerdictPayload = {
  caseType: string
  settlementAmount: number
  caseDescription?: string
  date?: string
  venue?: string
  resultType?: 'settlement' | 'verdict'
  caseNumber?: string | null
  documentUrl?: string | null
  documentName?: string | null
}

export async function addAttorneyVerifiedVerdict(payload: VerifiedVerdictPayload) {
  const { data } = await api.post('/v1/attorney-profile/verified-verdicts', payload)
  return data
}

export async function updateAttorneyVerifiedVerdict(verdictId: string, payload: Partial<VerifiedVerdictPayload>) {
  const { data } = await api.put(`/v1/attorney-profile/verified-verdicts/${verdictId}`, payload)
  return data
}

// Upload a supporting document for a case result; returns a { url, name } ref to
// attach to the verdict payload on submit.
export async function deleteAttorneyVerifiedVerdict(verdictId: string) {
  const { data } = await api.delete(`/v1/attorney-profile/verified-verdicts/${verdictId}`)
  return data
}

export async function uploadVerifiedVerdictDocument(file: File): Promise<{ url: string; name: string }> {
  const form = new FormData()
  form.append('document', file)
  const { data } = await api.post('/v1/attorney-profile/verified-verdict-document', form)
  return data
}

// Get current authenticated attorney's profile
export async function getMyAttorneyProfile() {
  try {
    const { data: response } = await api.get('/v1/attorney-profile/profile', {
      headers: {
        'Cache-Control': 'no-store'
      },
      params: {
        t: Date.now()
      }
    })
    return response
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return null
    }
    throw error
  }
}

// Get attorney dashboard data
export async function getAttorneyDashboard(config?: PollConfig): Promise<AttorneyDashboardResponse> {
  try {
    apiDebug.log('Calling getAttorneyDashboard API...')
    const { data: response } = await api.get('/v1/attorney-dashboard/dashboard', config)
    apiDebug.log('getAttorneyDashboard API success:', response)
    return response
  } catch (error: any) {
    apiDebug.error('getAttorneyDashboard API error:', error)
    apiDebug.error('Error response:', error.response?.data)
    throw error
  }
}

export type AttorneyCalendarConnection = {
  id: string
  provider: 'google' | 'microsoft'
  externalAccountEmail?: string | null
  calendarName?: string | null
  syncStatus: string
  lastSyncedAt?: string | null
  lastSyncError?: string | null
  autoSyncEnabled?: boolean
  webhookExpiresAt?: string | null
  lastWebhookAt?: string | null
  connected: boolean
  health?: {
    status: 'healthy' | 'warning' | 'error' | 'disconnected'
    issues: string[]
    recommendedAction: string
    autoSyncEnabled: boolean
    busyBlockCount: number
  }
}

export async function getAttorneyCalendarConnections() {
  const { data } = await api.get('/v1/attorney-calendar')
  return data as { connections: AttorneyCalendarConnection[] }
}

export async function getAttorneyCalendarHealth() {
  const { data } = await api.get('/v1/attorney-calendar/health')
  return data as {
    summary: {
      totalConnections: number
      connectedCount: number
      healthyCount: number
      warningCount: number
      errorCount: number
      disconnectedCount: number
    }
    connections: AttorneyCalendarConnection[]
  }
}

export async function getAttorneyCalendarConnectUrl(provider: 'google' | 'microsoft') {
  const { data } = await api.post(`/v1/attorney-calendar/${provider}/connect`)
  return data as { authorizeUrl: string }
}

export async function syncAttorneyCalendar(provider: 'google' | 'microsoft') {
  const { data } = await api.post(`/v1/attorney-calendar/${provider}/sync`)
  return data as { success: boolean; syncedBlocks: number; autoSyncEnabled?: boolean; webhookExpiresAt?: string | null }
}

export async function disconnectAttorneyCalendar(provider: 'google' | 'microsoft') {
  const { data } = await api.delete(`/v1/attorney-calendar/${provider}`)
  return data as { disconnected: boolean }
}

export interface AttorneyZoomStatus {
  configured: boolean
  connected: boolean
  email?: string | null
  displayName?: string | null
  syncStatus?: string
  updatedAt?: string
}

export async function getAttorneyZoomStatus() {
  const { data } = await api.get('/v1/attorney-zoom/status')
  return data as AttorneyZoomStatus
}

export async function getAttorneyZoomConnectUrl() {
  const { data } = await api.post('/v1/attorney-zoom/connect')
  return data as { authorizeUrl: string }
}

/** Finish a Zoom Marketplace install with the code Zoom sent back. */
export async function installAttorneyZoom(code: string) {
  const { data } = await api.post('/v1/attorney-zoom/install', { code })
  return data as AttorneyZoomStatus
}

export type CaseVideoCall = {
  videoMeetingId: string | null
  joinUrl: string
  startUrl: string
  embed: boolean
  clientNotified: boolean
}

export async function startCaseVideoCall(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${encodeURIComponent(leadId)}/video-call`)
  return data as CaseVideoCall
}

export type VideoRoomJoin = {
  sdkKey: string
  signature: string
  meetingNumber: string
  password: string | null
  userName: string
  userEmail: string | null
  role: 0 | 1
  zak: string | null
  obfToken: string | null
  fallbackUrl: string
}

/** Credentials to join a meeting inside the platform (Zoom Meeting SDK). */
export async function getVideoRoomJoin(kind: 'appointment' | 'meeting', id: string) {
  const { data } = await api.get(`/v1/video/${kind}/${encodeURIComponent(id)}/join`)
  return data as VideoRoomJoin
}

export async function disconnectAttorneyZoom() {
  const { data } = await api.delete('/v1/attorney-zoom')
  return data as { disconnected: boolean }
}

export async function getAttorneyRoiAnalytics(params?: { period?: string; startDate?: string; endDate?: string }) {
  const { data } = await api.get('/v1/attorney-dashboard/analytics/roi', { params })
  return data
}

export async function transferLeadToFirmAttorney(leadId: string, attorneyId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/transfer`, {
    attorneyId
  })
  return data
}

export async function reassignCaseToFirmAttorney(leadId: string, targetAttorneyId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/reassign`, {
    targetAttorneyId
  })
  return data
}

// Lead Quality & Transparency

export async function getAttorneyFilteredLeads(params?: Record<string, string | number | boolean>) {
  const { data } = await api.get('/v1/attorney-dashboard/leads/filtered', { params })
  return data as { leads: any[]; totalCount: number; page: number; limit: number }
}

export async function getLeadQualityConflictChecks(params?: Record<string, string | number | boolean>) {
  const { data } = await api.get('/v1/lead-quality/conflict-checks', { params })
  return data as { conflictChecks: any[]; totalCount: number }
}

export async function getLeadQualityReports(params?: Record<string, string | number | boolean>) {
  const { data } = await api.get('/v1/lead-quality/reports', { params })
  return data as {
    reports: LeadQualityDispute[]
    totalCount: number
    pilotEnabled: boolean
    reportWindowDays: number
  }
}

export type LeadQualityDispute = {
  id: string
  leadId: string
  disputeType: string | null
  requestedResolution: 'refund' | 'credit' | null
  resolvedResolution: 'refund' | 'credit' | 'deny' | null
  reportReason: string | null
  status: string
  resolution: string | null
  refundPaymentLink: string | null
  slaDueAt: string | null
  resolvedAt: string | null
  createdAt: string
}

export async function submitLeadQualityDispute(input: {
  leadId: string
  disputeType: 'spam' | 'duplicate' | 'unreachable' | 'wrong_jurisdiction' | 'misrepresented' | 'other'
  requestedResolution: 'refund' | 'credit'
  reportReason: string
  overallQuality?: 'poor' | 'spam'
}) {
  const { data } = await api.post('/v1/lead-quality/report', input)
  return data as { qualityReport: LeadQualityDispute }
}

export async function runLeadConflictCheck(
  leadId: string,
  opts?: { phase?: 'pre_acquire' | 'post_acquire' },
) {
  const { data } = await api.post('/v1/lead-quality/conflict-check', {
    leadId,
    phase: opts?.phase || 'pre_acquire',
  })
  return data
}

// Attorney License Management

// Upload attorney license file
export async function uploadAttorneyLicense(formData: FormData) {
  const { data: response } = await api.post('/v1/attorney-profile/license/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    }
  })
  return response
}

// State bar lookup
export async function lookupStateBarLicense(licenseNumber: string, state: string) {
  const { data: response } = await api.post('/v1/attorney-profile/license/state-bar-lookup', {
    licenseNumber,
    state
  })
  return response
}

export type AttorneyReadinessItemId = 'approval' | 'agreement' | 'states' | 'caseTypes' | 'responseTime' | 'active'

export interface AttorneyReadiness {
  ready: boolean
  items: Array<{ id: AttorneyReadinessItemId; done: boolean }>
  submittedAt: string | null
  licenseVerified: boolean
  responseTimeHours: number | null
}

/** What still stands between the attorney and their first routed case. */
export async function getAttorneyReadiness(): Promise<AttorneyReadiness> {
  const { data } = await api.get('/v1/attorney-profile/readiness', { headers: { 'Cache-Control': 'no-store' } })
  return data
}

// Get license status
export async function getAttorneyLicenseStatus() {
  const { data: response } = await api.get('/v1/attorney-profile/license/status', {
    headers: {
      'Cache-Control': 'no-store'
    },
    params: {
      t: Date.now()
    }
  })
  return response
}

export async function decideLead(
  leadId: string,
  decision: 'accept' | 'reject',
  notes?: string,
  declineReason?: string,
  opts?: { conflictAcknowledged?: boolean; onBehalfOfAttorneyId?: string }
): Promise<{ status?: string }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/decision`, {
    decision,
    notes,
    declineReason,
    conflictAcknowledged: opts?.conflictAcknowledged || undefined,
    onBehalfOfAttorneyId: opts?.onBehalfOfAttorneyId,
  })
  return data
}

export async function getLeadDecisionIntelligence(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/decision-intelligence`)
  return data
}

export async function saveLeadDecisionOverride(leadId: string, payload: { decision: 'accept' | 'reject'; rationale?: string }) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/decision-intelligence/override`, payload)
  return data
}

export async function updateLeadDecisionOutcome(
  leadId: string,
  payload: {
    outcomeStatus: string | null
    outcomeNotes?: string
    retained?: boolean
    settlementAmount?: number
    wentToTrial?: boolean
    attorneySatisfaction?: number
    attorneySatisfactionNotes?: string
  }
) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/decision-intelligence/outcome`, payload)
  return data
}

export interface PlaintiffSatisfaction {
  plaintiffSatisfaction: number | null
  plaintiffSatisfactionNotes: string | null
  plaintiffSatisfactionAt: string | null
}

export async function getPlaintiffSatisfaction(assessmentId: string): Promise<PlaintiffSatisfaction> {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/satisfaction`)
  return data
}

export async function submitPlaintiffSatisfaction(
  assessmentId: string,
  payload: { satisfaction: number; notes?: string }
) {
  const { data } = await api.post(`/v1/case-insights/assessments/${assessmentId}/satisfaction`, payload, {
    headers: caseClaimHeaders(assessmentId),
  })
  return data
}

export async function getAttorneyDecisionProfile() {
  const { data } = await api.get('/v1/attorney-dashboard/attorney/decision-profile')
  return data
}

export async function saveAttorneyDecisionProfile(payload: {
  negotiationStyle?: string
  riskTolerance?: string
  preferences?: Record<string, unknown>
}) {
  const { data } = await api.post('/v1/attorney-dashboard/attorney/decision-profile', payload)
  return data
}

export async function getAttorneyDecisionBenchmark() {
  const { data } = await api.get('/v1/attorney-dashboard/attorney/decision-benchmark')
  return data
}

export async function getAttorneyDecisionSummary() {
  const { data } = await api.get('/v1/attorney-dashboard/attorney/decision-summary')
  return data
}

export async function getAnalyticsIntelligence() {
  const { data } = await api.get('/v1/attorney-dashboard/analytics/intelligence')
  return data
}

export async function getLeadCommentThreads(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/comments/threads`)
  return data
}

export async function createLeadCommentThread(
  leadId: string,
  payload: { title: string; threadType?: string; allowedRoles?: string[] }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/comments/threads`, payload)
  return data
}

export async function getLeadCommentThread(leadId: string, threadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/comments/threads/${threadId}`)
  return data
}

export async function createLeadComment(
  leadId: string,
  threadId: string,
  payload: { message: string }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/comments/threads/${threadId}/comments`, payload)
  return data
}

export async function getLead(leadId: string, config?: PollConfig) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}`, config)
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

export async function getLeadIndicators(leadId: string): Promise<CaseIndicator[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/quality`)
  return Array.isArray(data?.qualityDetails?.indicators) ? data.qualityDetails.indicators : []
}

export async function updateLeadStatus(leadId: string, status: 'contacted' | 'consulted' | 'retained') {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/status`, { status })
  return data
}

export async function createLeadContact(
  leadId: string,
  payload: { contactType: string; contactMethod?: string; scheduledAt?: string; notes?: string }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/contact`, payload)
  return data
}

export async function getLeadContacts(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/contacts`)
  return data
}

export async function getCaseContacts(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/case-contacts`)
  return data
}

export async function getAllCaseContacts() {
  const { data } = await api.get(`/v1/attorney-dashboard/case-contacts`)
  return data
}

// Firm-wide contacts directory (all attorneys in the firm). Firm-admin scoped.
export async function getFirmCaseContacts() {
  const { data } = await api.get(`/v1/firm-dashboard/case-contacts`)
  return data
}

export type FirmNewLead = {
  assessmentId: string
  leadId: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  referenceCode: string | null
  caseName: string | null
  createdAt: string | null
  routedAt: string | null
  status: 'new' | 'expired'
  waveNumber: number
  attorneys: Array<{ id: string; name: string }>
}

// New marketplace leads routed to the firm (staff/intake "New Matches"), split
// into active offers and expired (lapsed/re-routed) offers.
export type FirmNewLeadPermissions = { canReview: boolean; canAccept: boolean; canDecline: boolean }

export async function getFirmNewLeads(): Promise<{
  active: FirmNewLead[]
  expired: FirmNewLead[]
  permissions?: FirmNewLeadPermissions
}> {
  const { data } = await api.get(`/v1/firm-dashboard/new-leads`)
  return data
}

export type FirmNewLeadDetail = {
  assessmentId: string
  referenceCode: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  caseName: string | null
  createdAt: string | null
  incident: { date: string | null; narrative: string | null }
  summary: {
    severity: { label: string; score: number }
    estimatedValue: { low: number; expected: number; high: number }
    liability: { grade: string; score: number }
    caseStrength: number
    sol: { daysRemaining: number | null; expiresAt: string | null; status: string }
    documentation: { score: number; grade: string }
  } | null
  known: Array<{ key: string; label: string; value: string; detail?: string }>
  gaps: Array<{ key: string; label: string; severity: number }>
  evidenceCounts: Record<string, number>
  prediction: { viability: any; bands: any } | null
  offers: Array<{
    id: string
    status: string
    attorney: { id: string; name: string } | null
    waveNumber: number
    routedAt: string | null
    respondedAt: string | null
    requestedInfoNotes: string | null
  }>
}

// De-identified detail of one routed lead, for intake staff review.
export async function getFirmNewLeadDetail(assessmentId: string): Promise<FirmNewLeadDetail> {
  const { data } = await api.get(`/v1/firm-dashboard/new-leads/${encodeURIComponent(assessmentId)}`)
  return data
}

export type FirmCaseDetail = {
  assessmentId: string
  leadId: string | null
  referenceCode: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  leadStatus: string
  updatedAt: string | null
  client: { name: string | null; email: string | null; phone: string | null }
  primaryAttorney: { id: string; name: string } | null
  assignments: Array<{ role: string; name: string | null }>
  incident: { date: string | null; narrative: string | null }
  summary: FirmNewLeadDetail['summary']
  gaps: Array<{ key: string; label: string; severity: number }>
  evidenceCounts: Record<string, number>
  openTasks: Array<{ id: string; title: string; priority: string | null; dueDate: string | null; assignedRole: string | null }>
}

// Read-only detail of one active case from the firm dashboard's Active Cases list.
export async function getFirmCaseDetail(assessmentId: string): Promise<FirmCaseDetail> {
  const { data } = await api.get(`/v1/firm-dashboard/cases/${encodeURIComponent(assessmentId)}`)
  return data
}

// Per-team caseload aggregation (+ office capacity utilization). Firm-admin scoped.
export async function getFirmTeamCaseload() {
  const { data } = await api.get(`/v1/firm-dashboard/teams/caseload`)
  return data
}

// Cross-case task queue for the signed-in attorney (overdue/today/upcoming/noDueDate).
export async function getAttorneyTaskSummary() {
  const { data } = await api.get(`/v1/attorney-dashboard/tasks/summary`)
  return data
}

// ---- AI Case Manager --------------------------------------------------------

export interface AiCaseManagerCase {
  leadId: string
  assessmentId: string
  client: string
  claimType?: string | null
  venue?: string | null
  pendingReview: number
  aiTasksOpen: number
  openTasks: number
  demandReady: boolean
  topAction?: { title: string; priority: string; type: string } | null
  lastActivity?: string | null
}

export interface AiCaseManagerOverview {
  gateEnabled: boolean
  enabled: boolean
  stats: { casesManaged: number; pendingReview: number; aiTasksOpen: number; demandReady: number }
  cases: AiCaseManagerCase[]
}

export async function getAiCaseManagerOverview() {
  const { data } = await api.get(`/v1/attorney-dashboard/ai-case-manager/overview`)
  return data as AiCaseManagerOverview
}

export async function runAiCaseManager() {
  const { data } = await api.post(`/v1/attorney-dashboard/ai-case-manager/run`)
  return data as { ok: boolean; queued: number }
}

export async function approveAllAiCaseManager() {
  const { data } = await api.post(`/v1/attorney-dashboard/ai-case-manager/approve-all`)
  return data as { ok: boolean; approved: number }
}

export interface CalendarConsultEvent {
  id: string
  leadId?: string | null
  assessmentId?: string | null
  scheduledAt: string
  type?: string | null
  duration?: number | null
  status?: string | null
  notes?: string | null
  /** What the client wrote in their consultation prep on their dashboard. */
  clientPrepNotes?: string | null
  meetingUrl?: string | null
  hostMeetingUrl?: string | null
  location?: string | null
  phoneNumber?: string | null
  plaintiffName?: string | null
  claimType?: string | null
  /** 'case' = tied to a lead/case; 'booking' = public Calendly-style booking. */
  source?: 'case' | 'booking'
  eventTypeName?: string | null
  bookerEmail?: string | null
  manageToken?: string | null
  attorneyId?: string | null
  attorneyName?: string | null
}

// Consults/appointments for the signed-in attorney within a date range (calendar).
// For a firm scheduler: every firm attorney's, with `attorneys` listing them.
export async function getAttorneyCalendarAppointments(
  from: string,
  to: string,
): Promise<{ from: string; to: string; events: CalendarConsultEvent[]; attorneys?: Array<{ id: string; name: string }> }> {
  const { data } = await api.get('/v1/attorney-dashboard/appointments', { params: { from, to } })
  return data
}

/**
 * Move an existing consult to a new slot.
 *
 * Distinct from `scheduleConsultation`, which always books: sending a new time
 * through that endpoint left the original appointment untouched, so the case
 * ended up holding both and the calendar drew the consult twice. `date`/`time`
 * are wall-clock and interpreted in the attorney's scheduling timezone.
 */
export async function rescheduleAttorneyAppointment(
  appointmentId: string,
  payload: { date: string; time: string; type?: string; notes?: string },
) {
  const { data } = await api.patch(`/v1/attorney-dashboard/appointments/${appointmentId}`, payload)
  return data
}

export async function cancelAttorneyAppointment(appointmentId: string, reason: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/appointments/${appointmentId}/cancel`, { reason })
  return data
}

/** Mint (or return) a video join link for an existing calendar appointment (CP-601). */
export async function ensureAttorneyAppointmentMeetingLink(appointmentId: string): Promise<{
  meetingUrl: string | null
  hostMeetingUrl: string | null
}> {
  const { data } = await api.post(`/v1/attorney-dashboard/appointments/${appointmentId}/ensure-meeting-link`)
  return data
}

/* ------------------------------------------------------------------ */
/* General calendar events (MyCase-style "Add event")                 */
/* ------------------------------------------------------------------ */

export type EventRepeatFreq = 'daily' | 'weekly' | 'monthly'

export type ReminderRecipient = 'attorneys' | 'contacts' | 'all'
export type ReminderChannel = 'email' | 'popup'

export interface EventReminder {
  offsetMinutes: number
  recipient: ReminderRecipient
  channel: ReminderChannel
}

export interface CalendarEventAttendeeDto {
  kind: 'staff' | 'client'
  firmMemberId?: string | null
  userId?: string | null
  email?: string | null
  name?: string | null
  role?: string | null
  attend?: boolean
  share?: boolean
}

export interface CalendarEventDto {
  id: string
  eventId: string
  title: string
  description?: string | null
  location?: string | null
  assessmentId?: string | null
  leadId?: string | null
  allDay: boolean
  isPrivate?: boolean
  repeatFreq?: EventRepeatFreq | null
  repeatUntil?: string | null
  recurring: boolean
  reminders: EventReminder[]
  startAt: string
  endAt: string
  attendees: CalendarEventAttendeeDto[]
}

export interface CalendarEventInput {
  title: string
  description?: string | null
  location?: string | null
  assessmentId?: string | null
  startAt: string
  endAt: string
  allDay?: boolean
  isPrivate?: boolean
  repeatFreq?: EventRepeatFreq | null
  repeatUntil?: string | null
  reminders?: EventReminder[]
  attendees?: CalendarEventAttendeeDto[]
}

export interface EventInviteeStaff {
  firmMemberId: string
  userId: string | null
  name: string
  email: string | null
  role: string
  roleLabel: string
}

export interface EventInvitees {
  staff: EventInviteeStaff[]
  client: { userId: string | null; name: string; email: string | null } | null
}

export async function getCalendarEvents(from: string, to: string): Promise<{ events: CalendarEventDto[] }> {
  const { data } = await api.get('/v1/calendar-events', { params: { from, to } })
  return data
}

export async function getEventInvitees(assessmentId?: string | null): Promise<EventInvitees> {
  const { data } = await api.get('/v1/calendar-events/invitees', {
    params: assessmentId ? { assessmentId } : {},
  })
  return data
}

export async function getCalendarLocations(): Promise<{ locations: string[] }> {
  const { data } = await api.get('/v1/calendar-events/locations')
  return data
}

export async function createCalendarEvent(payload: CalendarEventInput): Promise<{ id: string }> {
  const { data } = await api.post('/v1/calendar-events', payload)
  return data
}

export async function updateCalendarEvent(
  id: string,
  payload: Partial<CalendarEventInput>,
): Promise<{ id: string }> {
  const { data } = await api.patch(`/v1/calendar-events/${id}`, payload)
  return data
}

export async function deleteCalendarEvent(id: string): Promise<{ ok: boolean }> {
  const { data } = await api.delete(`/v1/calendar-events/${id}`)
  return data
}

export interface AttorneyDeadlineItem {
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

// Cross-case deadlines radar: live statute-of-limitations per case + dated
// deadline tasks across the whole caseload.
export async function getAttorneyDeadlines(): Promise<{ items: AttorneyDeadlineItem[]; caseCount: number }> {
  const { data } = await api.get(`/v1/attorney-dashboard/deadlines`)
  return data
}

export interface GlobalSearchHit {
  id: string
  leadId: string
  title: string
  subtitle: string
  href: string
}

export interface GlobalSearchResult {
  query: string
  cases: GlobalSearchHit[]
  contacts: GlobalSearchHit[]
  documents: GlobalSearchHit[]
  totals?: { cases: number; contacts: number; documents: number }
}

// Universal search across the attorney's cases, contacts, and documents.
export async function globalSearch(query: string, signal?: AbortSignal): Promise<GlobalSearchResult> {
  const { data } = await api.get(`/v1/attorney-dashboard/search`, { params: { q: query }, signal })
  return data
}

// Fees collected year-to-date, with a per-case breakdown.
export async function getAttorneyFeesYtd() {
  const { data } = await api.get(`/v1/attorney-dashboard/fees/ytd`)
  return data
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
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/case-contacts`, payload)
  return data
}

export async function updateCaseContact(
  leadId: string,
  contactId: string,
  payload: {
    firstName?: string
    lastName?: string
    email?: string
    phone?: string
    companyName?: string
    companyUrl?: string
    title?: string
    contactType?: string
    notes?: string
  }
) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/case-contacts/${contactId}`, payload)
  return data
}

export async function deleteCaseContact(leadId: string, contactId: string) {
  await api.delete(`/v1/attorney-dashboard/leads/${leadId}/case-contacts/${contactId}`)
}

export async function createDocumentRequest(
  leadId: string,
  payload: { requestedDocs: string[]; customMessage?: string; sendUploadLinkOnly?: boolean }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-request`, payload)
  return data
}

/**
 * What the client was actually asked to do. `photo_reply` means they answer the
 * thread with photos; `upload_link` means the SMS provider cannot receive media,
 * so they got a one-tap upload link instead.
 */
export type DocumentRequestTextMode = 'photo_reply' | 'upload_link'

export interface DocumentRequestTextResult {
  outcome: 'sent' | 'send_failed'
  mode: DocumentRequestTextMode
  phoneLast4: string | null
  docs: string[]
  documentRequestId: string | null
  warning: string | null
}

// Ask the client for documents by text. They reply with photos to the same
// thread, which is the whole point: no login, no upload form.
export async function textDocumentRequest(
  leadId: string,
  payload: { requestedDocs: string[]; customMessage?: string }
): Promise<DocumentRequestTextResult> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-request-text`, payload)
  return data
}

export interface ClaimantContact {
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

/** The mailing address as one block, or null when nothing is on file. */
export function formatMailingAddress(contact: Partial<ClaimantContact> | null | undefined): string | null {
  if (!contact) return null
  const street = [contact.addressLine1, contact.addressLine2].filter(Boolean).join(', ')
  const region = [contact.city, [contact.state, contact.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ')
  const full = [street, region].filter(Boolean).join(', ')
  return full || null
}

export interface UpdateClaimantContactResult {
  contact: ClaimantContact
  /** The account's sign-in address was kept; only the case contact moved. */
  loginEmailUnchanged: boolean
}

// Same edit from the admin case view, which is keyed by assessment rather than lead.
export async function updateAdminClaimantContact(
  assessmentId: string,
  patch: Partial<ClaimantContact> & Record<string, string | null | undefined>
): Promise<UpdateClaimantContactResult> {
  const { data } = await api.patch(`/v1/admin/cases/${assessmentId}/client-contact`, patch)
  return data
}

export async function getClaimantContact(leadId: string): Promise<ClaimantContact> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/client-contact`)
  return data
}

// Correcting the client's details from the case file. This writes the copy the
// SMS layer reads as well as the account, so a new number takes effect for texts.
export async function updateClaimantContact(
  leadId: string,
  patch: Partial<Omit<ClaimantContact, never>> & Record<string, string | null | undefined>
): Promise<UpdateClaimantContactResult> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/client-contact`, patch)
  return data
}

export interface ClientPortalStatus {
  state: 'active' | 'invited' | 'not_invited'
  email: string | null
  hasAccount: boolean
  inviteCount: number
  lastInvitedAt: string | null
  nextInviteAt: string | null
  limitReached: boolean
  inviteLink: string | null
}

export async function getClientPortalStatus(leadId: string): Promise<ClientPortalStatus> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/client-invite`)
  return data
}

export async function inviteClientToPortal(leadId: string): Promise<ClientPortalStatus> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/client-invite`)
  return data
}

export interface DocumentInboxExtract {
  totalAmount: number | null
  confidence: number
  dates: string[]
  entities: string[]
  icdCodes: string[]
  cptCodes: string[]
}

/**
 * Whether the person named on a document is the claimant whose case it is on.
 * `unverified` when no name could be read off the document (or the case has no
 * claimant name); null when the document type is not checked at all.
 */
export interface DocumentIdentityCheck {
  verdict: 'match' | 'mismatch' | 'unverified'
  documentName: string
  claimantName: string
  reason?: 'no_document_name' | 'no_claimant_name' | 'claimant_not_named'
  checkedAt: string
}

export interface DocumentInboxItem {
  id: string
  originalName: string
  category: string
  categoryLabel: string
  mimetype: string
  fileUrl: string
  createdAt: string
  processingStatus: string
  aiSummary: string | null
  needsReview: boolean
  identityCheck: DocumentIdentityCheck | null
  extracted: DocumentInboxExtract | null
}

export interface DocumentInbox {
  received: number
  processed: number
  needsReview: number
  /** Documents naming someone other than the claimant. A subset of `needsReview`. */
  identityFlags: number
  /** False when the SMS provider cannot receive media, so nothing can ever land here. */
  mediaCapable: boolean
  channelOpen: boolean
  phoneLast4: string | null
  lastInboundAt: string | null
  categories: Array<{ category: string; label: string; count: number; totalAmount: number }>
  documents: DocumentInboxItem[]
}

export async function getDocumentInbox(leadId: string): Promise<DocumentInbox> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/document-inbox`)
  return data
}

export type OpposingDocRole = 'defendant' | 'opposing_counsel' | 'insurer'

// Attorney serves a document request on the defendant / opposing party / insurer.
export async function createOpposingDocumentRequest(
  leadId: string,
  payload: {
    requestedDocs: string[]
    customMessage?: string
    recipientName: string
    recipientEmail?: string
    recipientRole?: OpposingDocRole
    caseContactId?: string
    suggestionId?: string
  }
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/opposing-document-request`, payload)
  return data
}

export type OpposingDocUpload = {
  id: string
  originalName: string
  docType?: string | null
  mimeType?: string | null
  sizeBytes?: number | null
  uploadedByName?: string | null
  note?: string | null
  createdAt: string
}

export type AttorneyDocumentRequest = {
  id: string
  leadId: string
  status: string
  requestedDocs: string[]
  customMessage?: string | null
  uploadLink?: string | null
  targetType?: string | null
  recipientName?: string | null
  recipientRole?: OpposingDocRole | null
  origin?: string | null
  uploadedCount?: number
  /** Per requested item: Requested → Received → Reviewed. Plaintiff requests only. */
  items?: Array<{
    key: string
    label: string
    stage: 'requested' | 'received' | 'reviewed'
    fileIds: string[]
    clientNote?: string | null
    clientNoteAt?: string | null
  }>
  lastNudgeAt?: string | null
  createdAt: string
  claimType?: string | null
  clientName?: string | null
}

/** Mark a case file reviewed (or flag it for follow-up). */
export async function reviewLeadEvidence(
  leadId: string,
  fileId: string,
  status: 'reviewed' | 'needs_follow_up' = 'reviewed',
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/evidence/${fileId}/review`, { status })
  return data
}

/** Without `leadId`, the attorney's own requests; with it, every request on that case. */
export async function getAttorneyDocumentRequests(leadId?: string): Promise<AttorneyDocumentRequest[]> {
  const { data } = await api.get('/v1/attorney-dashboard/document-requests', {
    params: leadId ? { leadId } : undefined,
  })
  return data
}

export type AttorneyDocumentEnvelope = {
  id: string
  leadId: string
  documentType: string
  title: string
  status: string
  signerName: string
  signerEmail: string
  provider: string
  signingUrl?: string | null
  auditTrailUrl?: string | null
  hasSignedFile?: boolean
  sentAt?: string | null
  viewedAt?: string | null
  signedAt?: string | null
  declinedAt?: string | null
  clientSignedAt?: string | null
  declineReason?: string | null
  expiresAt?: string | null
  createdAt: string
  claimType?: string | null
  clientName?: string | null
  retainerAgreement?: {
    id: string
    retainerStatus: string
    engagementConfirmedAt: string | null
    signStatus?: string
  } | null
}

export async function getAttorneyDocumentEnvelopes(): Promise<AttorneyDocumentEnvelope[]> {
  const { data } = await api.get('/v1/attorney-dashboard/document-envelopes')
  return data
}

export async function nudgeDocumentRequest(
  requestId: string,
  channel: 'email' | 'text' = 'email',
): Promise<{ ok: boolean; deliveredTo?: string }> {
  const { data } = await api.post(`/v1/attorney-dashboard/document-requests/${requestId}/nudge`, { channel })
  return data
}

export async function getOpposingDocumentUploads(requestId: string): Promise<OpposingDocUpload[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/document-requests/${requestId}/uploads`)
  return data
}

export function getOpposingDocumentDownloadUrl(requestId: string, uploadId: string) {
  return `/v1/attorney-dashboard/document-requests/${requestId}/uploads/${uploadId}/download`
}

export async function downloadOpposingDocument(requestId: string, uploadId: string, fileName: string) {
  const { data } = await api.get<Blob>(
    `/v1/attorney-dashboard/document-requests/${requestId}/uploads/${uploadId}/download`,
    { responseType: 'blob' }
  )
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export type OpposingDocSuggestion = {
  id: string
  requestedDocs: string[]
  recipientName?: string | null
  recipientRole?: OpposingDocRole | null
  note?: string | null
  status: string
  documentRequestId?: string | null
  createdAt: string
}

export async function getLeadOpposingDocSuggestions(leadId: string): Promise<OpposingDocSuggestion[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/opposing-document-suggestions`)
  return data
}

// Plaintiff suggests documents their attorney should request from the defendant.
export async function createOpposingDocSuggestion(
  assessmentId: string,
  payload: { requestedDocs: string[]; recipientName?: string; recipientRole?: OpposingDocRole; note?: string }
): Promise<OpposingDocSuggestion> {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/opposing-document-suggestions`, payload)
  return data
}

export async function getOpposingDocSuggestions(assessmentId: string): Promise<OpposingDocSuggestion[]> {
  const { data } = await api.get(`/v1/assessments/${assessmentId}/opposing-document-suggestions`)
  return data
}

// Public tokenized portal used by an external recipient (defendant/insurer) — no auth.
export type DocumentPortalRequest = {
  /**
   * Who the link was sent to. `claimant` is the client's own no-login upload
   * page, reached from the text their attorney sent; `opposing` is the external
   * recipient portal. Absent on responses from an older API.
   */
  mode?: 'claimant' | 'opposing'
  recipientName?: string | null
  recipientRole?: OpposingDocRole | 'witness' | null
  /** Per-file ceiling for this link: 500 for witnesses, 50 otherwise. */
  maxUploadMb?: number
  attorneyName?: string | null
  firmName?: string | null
  customMessage?: string | null
  status: string
  /** `fulfilled` is resolved server-side; request keys and evidence categories differ. */
  requestedDocs: Array<{ key: string; label: string; fulfilled?: boolean }>
  uploads: Array<{ id: string; originalName: string; docType?: string | null; createdAt: string }>
  /** Documents to sign in this packet (claimant packets only). */
  sign?: Array<{
    id: string
    title: string
    documentType: string
    status: 'sent' | 'viewed' | 'signed' | 'declined' | 'expired'
    /** Null once signed, or when the provider emails the signing link instead. */
    signingUrl: string | null
    provider: string
  }>
}

export async function getDocumentPortalRequest(token: string): Promise<DocumentPortalRequest> {
  const { data } = await api.get(`/v1/public/document-requests/${token}`)
  return data
}

export async function uploadDocumentPortalFile(
  token: string,
  file: File,
  meta: { docType?: string; uploadedByName?: string; note?: string }
) {
  const form = new FormData()
  form.append('file', file)
  if (meta.docType) form.append('docType', meta.docType)
  if (meta.uploadedByName) form.append('uploadedByName', meta.uploadedByName)
  if (meta.note) form.append('note', meta.note)
  // Witnesses send phone video up to 500MB, which outlasts the default timeout.
  const { data } = await api.post(`/v1/public/document-requests/${token}/upload`, form, { timeout: 15 * 60 * 1000 })
  return data as {
    id: string | null
    originalName: string
    docType?: string | null
    /** Claimant mode only: the same file was already on the case, so nothing was added. */
    duplicate?: boolean
    status?: string
  }
}

export async function getLeadCommandCenter(leadId: string, config?: PollConfig) {
  const { data } = await api.get<CaseCommandCenter>(`/v1/attorney-dashboard/leads/${leadId}/command-center`, config)
  return data
}

/** Earlier questions and answers in this conversation, oldest first, so follow-ups resolve. */
export type CopilotTurn = { question: string; answer: string }

export async function askLeadCommandCenterCopilot(leadId: string, question: string, history: CopilotTurn[] = []) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/command-center/copilot`, {
    question,
    history: history.slice(-6),
  })
  trackFeature('copilot_ask', leadId)
  return data as {
    question: string
    answer: string
    sources: Array<{ label: string; detail: string }>
    source?: 'ai' | 'deterministic'
    // Present when the question asked the assistant to write the demand letter.
    demandLetter?: DemandLetter
  }
}

export interface DemandLetterVersion {
  id: string
  version: number
  source: 'ai' | 'deterministic' | 'human'
  authorName: string | null
  createdAt: string
  content: string
}

export interface DemandLetter {
  id: string
  assessmentId: string
  title: string | null
  targetAmount: number
  recipient: { name: string; address: string; email?: string }
  content: string
  status: 'DRAFT' | 'FINAL' | 'SENT'
  origin: 'attorney' | 'ai' | 'pro_se' | 'imported'
  contentSource: 'ai' | 'deterministic' | 'external' | null
  reviewStatus: 'pending' | 'approved' | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdByName: string | null
  updatedByName: string | null
  currentVersion: number
  finalizedAt: string | null
  finalizedByName: string | null
  // An imported letter keeps its original upload as the canonical download.
  hasOriginalFile?: boolean
  importedFileName?: string | null
  sentAt: string | null
  createdAt: string
  updatedAt: string
  /** 'super' for a ClearCaseIQ Super Demand™ package; null for the standard letter. */
  template?: 'super' | null
  /** The firm demand template the package was drafted with; null = platform default. */
  demandStyleId?: string | null
  approvalGate?: DemandApprovalGate | null
  versions?: DemandLetterVersion[]
  /** The demand figure an attorney approved; null until one does. */
  approvedDemandAmount?: number | null
  demandAmountApprovedByName?: string | null
  demandAmountApprovedAt?: string | null
  demandAmountRationale?: string | null
}

export type DemandTemplate = 'super' | 'standard'

export interface DemandApprovalGate {
  items: Array<{
    key: string
    label: string
    checked: boolean
    checkedByName: string | null
    checkedAt: string | null
    /** Signed, but the case data it attests to changed afterwards. */
    invalidated?: boolean
    /** Open audit findings this attestation depends on. */
    openFindings?: number
    signable?: boolean
    blockedReason?: string | null
  }>
  complete: boolean
  signedVersion: number | null
  /** The letter changed after the gate was signed. */
  stale: boolean
}

export type DemandConfidenceLevel = 'green' | 'yellow' | 'orange' | 'red'

export interface DemandSource {
  ref: string
  exhibit: number
  page: number | null
  fileId: string | null
  fileUrl: string | null
  label: string
  quote: string | null
  kind: 'visit' | 'charge' | 'exhibit'
}

export interface DemandIntelligence {
  /** Older API responses predate sources. */
  sources?: DemandSource[]
  readiness: {
    score: number
    band: 'ready' | 'nearly_ready' | 'needs_work' | 'not_ready'
    factors: Array<{ key: string; label: string; score: number; max: number; note: string }>
  }
  valuation: {
    p25: number | null
    expected: number | null
    p75: number | null
    source: 'model' | 'analysis' | null
    specials: number
    general: number
    demand: number
    currentOffer: number | null
    demandToExpected: number | null
    offerToDemand: number | null
    demandMultipleOfSpecials: number | null
    position: 'below_range' | 'in_range' | 'above_range' | 'unknown'
  }
  weaknesses: Array<{ key: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string; mitigation: string }>
  statementConfidence: Array<{ key: string; section: string; statement: string; level: DemandConfidenceLevel; basis: string }>
  qualityCheck: Array<{ key: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string; items?: string[] }>
  approvalGate: DemandApprovalGate
  /** Release authorization, separate from the preparation score. */
  release?: DemandRelease
}

const demandLettersPath = (leadId: string) => `/v1/attorney-dashboard/leads/${leadId}/demand-letters`

// ---- Firm demand templates --------------------------------------------------
export type DemandSectionKey =
  | 'intro' | 'claim_info' | 'executive_summary' | 'facts' | 'liability' | 'liability_evidence' | 'injuries'
  | 'chronology' | 'specials' | 'future_medical' | 'wages' | 'other_economic' | 'non_economic'
  | 'damages_summary' | 'settlement_demand' | 'reservation' | 'enclosures'

export interface DemandStyleConfig {
  letterhead: 'clearcaseiq' | 'firm'
  subtitle: string | null
  confidentiality: boolean
  tone: 'measured' | 'firm' | 'assertive'
  responseDays: number
  sections: Array<{ key: DemandSectionKey; heading: string; include: boolean }>
  openingText: string | null
  closingText: string | null
  houseStyle: string | null
}

export interface DemandStyle {
  id: string
  name: string
  isDefault: boolean
  config: DemandStyleConfig
  updatedByName: string | null
  updatedAt: string
}

export interface DemandStylesResponse {
  canManage: boolean
  styles: DemandStyle[]
  defaults: DemandStyleConfig
  sectionTitles: Record<DemandSectionKey, string>
  optionalSections: DemandSectionKey[]
  shownWhenClaimed: DemandSectionKey[]
  mergeTokens: string[]
  letterhead: { name: string | null; address: string | null; phone: string | null }
}

export async function getFirmDemandStyles() {
  const { data } = await api.get('/v1/firm-dashboard/demand-styles')
  return data as DemandStylesResponse
}

export async function createFirmDemandStyle(body: { name: string; config?: DemandStyleConfig; isDefault?: boolean }) {
  const { data } = await api.post('/v1/firm-dashboard/demand-styles', body)
  return data as DemandStyle
}

export async function updateFirmDemandStyle(id: string, body: { name?: string; config?: DemandStyleConfig; isDefault?: boolean }) {
  const { data } = await api.patch(`/v1/firm-dashboard/demand-styles/${id}`, body)
  return data as DemandStyle
}

export async function deleteFirmDemandStyle(id: string) {
  await api.delete(`/v1/firm-dashboard/demand-styles/${id}`)
}

// ---- PDF demand packages ----------------------------------------------------
export type DemandPackageStatus = 'queued' | 'building' | 'ready' | 'failed'

export interface DemandPackage {
  id: string
  status: DemandPackageStatus
  error: string | null
  pageCount: number | null
  exhibitCount: number | null
  fileSize: number | null
  bates: { prefix: string; start: number; end: number | null } | null
  draft: boolean
  stale: boolean
  sentTo: string | null
  sentAt: string | null
  downloadCount: number
  requestedByName: string | null
  createdAt: string
  completedAt: string | null
}

export interface DemandPackageExhibit {
  key: string
  number: string | null
  label: string
  group: 'Liability' | 'Medical Records' | 'Damages' | 'Additional Evidence'
  enclosed: boolean
  cited: boolean
  fileId: string | null
  fileName: string | null
  available: boolean
}

export interface DemandPackageConfig {
  exhibits: Array<{ key: string; include: boolean }> | null
  bates: { prefix: string; start: number; enabled?: boolean } | null
}

export interface DemandPackageOptions {
  exhibits: DemandPackageExhibit[]
  bates: { prefix: string; start: number; lastEnd: number | null }
  lastConfig: Partial<DemandPackageConfig> | null
  recipients: Array<{
    insuranceId: string
    email: string
    name: string | null
    carrier: string
    claimNumber: string | null
    defendantCarrier: boolean
  }>
  attachLimitBytes: number
  letter: { status: string; sent: boolean; currentVersion: number }
  packages: DemandPackage[]
}

export async function getDemandPackageOptions(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/package-options`)
  return data as DemandPackageOptions
}

export async function listDemandPackages(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/packages`)
  return (data as { packages: DemandPackage[] }).packages
}

export async function buildDemandPackage(leadId: string, demandId: string, config: DemandPackageConfig) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/packages`, config)
  trackFeature('demand_package_build', leadId)
  return data as DemandPackage
}

export async function downloadDemandPackage(leadId: string, demandId: string, packageId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/packages/${packageId}/file`, {
    responseType: 'blob',
    params: { ts: Date.now() },
  })
  return data as Blob
}

export async function emailDemandPackage(
  leadId: string,
  demandId: string,
  packageId: string,
  body: { to: string; subject?: string; message?: string; markSent?: boolean },
) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/packages/${packageId}/email`, body)
  trackFeature('demand_package_email', leadId)
  return data as { package: DemandPackage; letter: DemandLetter | null; delivery: 'attachment' | 'link' }
}

export async function getLeadDemandStyles(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/demand-styles`)
  return (data as { styles: Array<{ id: string; name: string; isDefault: boolean }> }).styles
}

export async function listLeadDemandLetters(leadId: string) {
  const { data } = await api.get(demandLettersPath(leadId))
  return (data as { letters: DemandLetter[] }).letters
}

export async function getLeadDemandLetter(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}`)
  return data as DemandLetter
}

/** A firm demand template id, or 'default' for the platform package. Omit for the firm's default. */
export type DemandStyleChoice = string | 'default'

export async function draftLeadDemandLetter(
  leadId: string,
  options: { guidance?: string | null; useAi?: boolean; title?: string; template?: DemandTemplate; demandStyleId?: DemandStyleChoice } = {},
) {
  const { data } = await api.post(demandLettersPath(leadId), options)
  trackFeature('demand_generate', leadId)
  return data as DemandLetter
}

export async function regenerateLeadDemandLetter(
  leadId: string,
  demandId: string,
  options: { guidance?: string | null; useAi?: boolean; template?: DemandTemplate; demandStyleId?: DemandStyleChoice } = {},
) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/regenerate`, options)
  return data as DemandLetter
}

export async function saveLeadDemandLetter(
  leadId: string,
  demandId: string,
  payload: { content?: string; title?: string },
) {
  const { data } = await api.patch(`${demandLettersPath(leadId)}/${demandId}`, payload)
  return data as DemandLetter
}

export async function approveLeadDemandLetter(leadId: string, demandId: string, overrideReason?: string) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/approve`, overrideReason ? { overrideReason } : {})
  return data as DemandLetter
}

export async function getLeadDemandIntelligence(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/intelligence`)
  return data as DemandIntelligence
}

export async function updateLeadDemandApprovalGate(leadId: string, demandId: string, items: Record<string, boolean>) {
  const { data } = await api.put(`${demandLettersPath(leadId)}/${demandId}/approval-gate`, { items })
  return data as DemandLetter
}

// ---- Demand Quality Audit ----------------------------------------------------
export type DemandAuditSeverity = 'critical' | 'high' | 'medium' | 'low'
export type DemandAuditSupport =
  | 'supported'
  | 'partially_supported'
  | 'contradicted'
  | 'unsupported'
  | 'unverifiable'
  | 'not_applicable'
export type DemandAuditDisposition = 'attorney_judgment' | 'verified_authority' | 'manual_verification' | 'not_applicable' | 'acknowledged'

export interface DemandAuditEvidence {
  role: 'support' | 'conflict'
  /** Absent means a case document. */
  provenance?: 'document' | 'attorney_record' | 'plaintiff_reported' | 'computed'
  fileId: string | null
  fileName: string | null
  exhibit: number | null
  page: number | null
  quote: string
  fileUrl: string | null
}

export type DemandAuditCategory = 'evidence' | 'medical' | 'financial' | 'liability' | 'release'

export interface DemandAuditFinding {
  id: string
  /** Stays the same across reruns while the finding is the same finding, e.g. "F-3F9A1C". */
  ref?: string
  /** Older API responses predate categories. */
  category?: DemandAuditCategory
  ruleId: string
  ruleTitle: string
  group: 'identity' | 'liability' | 'medical' | 'damages' | 'exhibits' | 'process'
  /** fix: correct and rerun; attorney / reviewer: close with reasoning; acknowledge: one click. */
  resolve: 'fix' | 'attorney' | 'reviewer' | 'acknowledge'
  severity: DemandAuditSeverity
  source: 'deterministic' | 'ai'
  title: string
  detail: string
  claim: string | null
  support: DemandAuditSupport | null
  /** What would close it. Older API responses predate kinds. */
  kind?: 'contradicted' | 'unsupported' | 'missing_evidence' | 'attorney_judgment'
  evidence: DemandAuditEvidence[]
  recommendation: string | null
  status: 'open' | 'resolved'
  resolution: {
    id: string
    disposition: DemandAuditDisposition
    reason: string
    actorName: string | null
    actorIsAttorney: boolean
    createdAt: string
  } | null
}

/**
 * The one release status for a letter, decided by the API. Every surface that
 * says whether a demand can be finalized or sent reads this.
 */
export interface DemandRelease {
  ok: boolean
  /** Older API responses predate state/blockers. */
  state?: 'blocked' | 'ready_to_finalize' | 'ready_to_send' | 'sent'
  action?: 'finalize' | 'send'
  letterStatus?: string | null
  blockers?: Array<{ code: string; message: string }>
  reasons: string[]
  auditId: string | null
  stale: { draft: boolean; sources: boolean; version: boolean }
  openBySeverity: Record<DemandAuditSeverity, number>
}

export interface DemandAuditView {
  audit: {
    id: string
    letterVersion: number
    status: 'running' | 'complete' | 'failed'
    aiStatus: 'ok' | 'skipped' | 'timeout' | 'error' | null
    aiError: string | null
    ruleVersion: string
    modelVersion: string | null
    evidenceCutoff: string | null
    requestedByName: string | null
    startedAt: string
    completedAt: string | null
    summary: {
      critical: number
      high: number
      medium: number
      low: number
      open: number
      resolved: number
      claims: number
      bySupport: Record<string, number>
      sourcePages: number
    } | null
  } | null
  findings: DemandAuditFinding[]
  release: DemandRelease
}

export async function startDemandAudit(leadId: string, demandId: string) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/audits`)
  return data as DemandAuditView
}

export async function getLatestDemandAudit(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/audits/latest`)
  return data as DemandAuditView
}

export async function resolveDemandAuditFinding(
  leadId: string,
  auditId: string,
  findingId: string,
  body: { disposition: DemandAuditDisposition; reason: string },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/demand-audits/${auditId}/findings/${findingId}/resolutions`, body)
  return data as DemandAuditView
}

export async function approveDemandAmount(leadId: string, demandId: string, body: { amount: number; rationale: string }) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/demand-amount-approval`, body)
  return data as {
    approvedDemandAmount: number
    demandAmountApprovedByName: string | null
    demandAmountApprovedAt: string
    demandAmountRationale: string
    changedFromLetter: boolean
  }
}

/** Re-approve a finalized letter against a fresh passing audit. */
export async function reapproveDemandLetter(leadId: string, demandId: string) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/approvals`)
  return data as { release: DemandRelease }
}

export async function downloadDemandAuditReport(leadId: string, auditId: string) {
  const res = await api.get(`/v1/attorney-dashboard/leads/${leadId}/demand-audits/${auditId}/report`, { responseType: 'blob' })
  return res.data as Blob
}

export async function finalizeLeadDemandLetter(leadId: string, demandId: string) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/finalize`)
  return data as DemandLetter
}

export async function markLeadDemandSent(leadId: string, demandId: string, sentAt?: string) {
  const { data } = await api.post(`${demandLettersPath(leadId)}/${demandId}/send`, sentAt ? { sentAt } : {})
  return data as DemandLetter
}

export interface ImportDemandLetterInput {
  /** Uploaded original (.pdf/.docx/.txt). Preserves formatting as the download. */
  file?: File | null
  /** Pasted plain text, used when no file is uploaded. */
  content?: string
  title?: string
  recipientName?: string
  recipientAddress?: string
  recipientEmail?: string
  targetAmount?: number
  /** Record the demand as already sent to the carrier (advances the case stage). */
  markSent?: boolean
  sentAt?: string
}

/** Import a demand letter authored outside the platform (or pasted as text). */
export async function importLeadDemandLetter(leadId: string, input: ImportDemandLetterInput) {
  const form = new FormData()
  if (input.file) form.append('file', input.file)
  if (input.content) form.append('content', input.content)
  if (input.title) form.append('title', input.title)
  if (input.recipientName) form.append('recipientName', input.recipientName)
  if (input.recipientAddress) form.append('recipientAddress', input.recipientAddress)
  if (input.recipientEmail) form.append('recipientEmail', input.recipientEmail)
  if (typeof input.targetAmount === 'number') form.append('targetAmount', String(input.targetAmount))
  if (input.markSent) form.append('markSent', 'true')
  if (input.sentAt) form.append('sentAt', input.sentAt)
  const { data } = await api.post(`${demandLettersPath(leadId)}/import`, form)
  return data as DemandLetter
}

/** Download the original uploaded file for an imported letter. */
export async function downloadLeadDemandOriginal(leadId: string, demandId: string) {
  const { data } = await api.get(`${demandLettersPath(leadId)}/${demandId}/original`, { responseType: 'blob' })
  return data as Blob
}

export async function syncLeadReadinessAutomation(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/readiness/sync`)
  return data as {
    createdTaskCount: number
    createdReminderCount: number
    tasks: any[]
    reminders: any[]
    readiness: { score: number; label: string; actionType: string }
  }
}

// ---- Case Intelligence (Phase 0/1) ----
export type CaseIntelligenceGapAction = 'request_from_client' | 'assign_paralegal' | 'generate_doc_request' | 'schedule_followup'

export interface CaseIntelligenceGap {
  key: string
  label: string
  category: 'liability' | 'medical' | 'damages' | 'insurance' | 'evidence' | 'case_strategy'
  severity: number
  valueImpact: 'high' | 'medium' | 'low'
  rationale: string
  actions: CaseIntelligenceGapAction[]
  requestedDoc?: string
  // Set when an answered Intelligent Question has addressed this gap.
  resolved?: boolean
  resolvedByName?: string | null
  /** Where the gap stands in Tasks / Documents and any attorney override. */
  tracking?: CaseGapTracking
}

export type CaseGapStatus =
  | 'open'
  | 'tasked'
  | 'requested'
  | 'received'
  | 'verified'
  | 'resolved'
  | 'dismissed'
  | 'deferred'
  | 'not_applicable'

export type CaseGapOverrideState = 'dismissed' | 'deferred' | 'not_applicable'

export interface CaseGapTracking {
  status: CaseGapStatus
  home: 'tasks' | 'insurance' | 'documents' | 'damages' | 'medical' | 'liability'
  task?: { id: string; title: string; assignedTo: string | null; assignedRole: string | null }
  documentRequestId?: string
  evidence?: { received: number; verified: number }
  override?: { state: CaseGapOverrideState; reason: string | null; until: string | null; byName: string | null; at: string }
}

export interface CaseReadiness {
  status: 'action_required' | 'in_progress' | 'ready'
  counts: { high: number; medium: number; low: number }
  outstanding: number
  awaitingVerification: number
  setAside: number
  completeness: number
  topPriorities: Array<{ key: string; label: string; valueImpact: 'high' | 'medium' | 'low'; severity: number; status: CaseGapStatus }>
}

export interface CaseIntelligenceKnownFact {
  key: string
  label: string
  value: string
  detail?: string
}

export interface CaseIntelligence {
  assessmentId: string
  claimType: string
  claimTypeKey: string
  generatedAt: string
  modelVersion: string
  summary: {
    severity: { label: string; score: number }
    estimatedValue: { low: number; expected: number; high: number }
    attorneyInterest: number
    liability: { grade: string; score: number }
    caseStrength: number
    sol: { daysRemaining: number | null; expiresAt: string | null; status: string; verification?: LegalVerification }
    medical: string
    evidence: string
    documentation?: { score: number; grade: string }
    economic?: { medicalBills: number; futureMedical: number; lostWages: number }
  }
  known: CaseIntelligenceKnownFact[]
  gaps: CaseIntelligenceGap[]
  readiness?: CaseReadiness
}

export type CoachPriority = 'critical' | 'high' | 'medium' | 'low'
export type CoachCategory = CaseIntelligenceGap['category'] | 'deadline' | 'strategy'

export interface CoachCitation {
  citation: string
  title?: string | null
  url?: string | null
  excerpt?: string | null
  source?: string | null
  lastVerified?: string | null
  attorneyReviewStatus?: 'pending' | 'approved' | 'rejected' | null
}

export interface CoachInsight {
  key: string
  title: string
  category: CoachCategory
  priority: CoachPriority
  priorityScore: number
  why: string
  impact: string
  valueImpact: 'high' | 'medium' | 'low'
  actions: CaseIntelligenceGapAction[]
  /** Primary-authority cites from the Legal Knowledge Engine (SOL insights). */
  citations?: CoachCitation[]
  /** SOL authority verification status, present even when nothing could be cited. */
  authority?: {
    status: 'attorney_approved' | 'source_checked' | 'not_verified'
    attorneyReviewStatus: 'pending' | 'approved' | 'rejected' | null
    requiresAttorneyDeadlineVerification: boolean
    reasons: string[]
    message: string | null
    deadlineNotice: string
    governmentClaimNotice?: string | null
    verification?: LegalVerification
  }
  autoTaskId?: string
  autoTaskCreated?: boolean
}

export interface CaseCoach {
  assessmentId: string
  generatedAt: string
  modelVersion: string
  headline: string
  insights: CoachInsight[]
  narrationSource: 'ai' | 'deterministic'
}

export interface IntelligentQuestion {
  id: string
  section: 'Liability' | 'Medical' | 'Damages' | 'Insurance' | 'Case Strategy'
  text: string
  whyAsked: string
  valueImpact: 'high' | 'medium' | 'low'
  confidence?: number
  source: 'baseline' | 'ai'
  // Gap registry keys this question addresses (answering resolves those gaps).
  gapKeys?: string[]
  // Stable key + any captured answer (populated by the questions endpoint).
  questionKey?: string
  answer?: string | null
  answeredByName?: string | null
  answeredAt?: string | null
}

export interface ArchivedQuestionAnswer {
  questionKey: string
  section: string | null
  text: string
  source: 'baseline' | 'ai'
  answer: string
  answeredByName: string | null
  answeredAt: string
}

export async function getCaseIntelligence(leadId: string): Promise<CaseIntelligence> {
  const { data } = await api.get<{ intelligence: CaseIntelligence }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence`,
    { params: { _: Date.now() }, headers: { 'Cache-Control': 'no-cache' } },
  )
  return data.intelligence
}

export async function getCaseIntelligenceQuestions(leadId: string) {
  const { data } = await api.get<{
    questions: IntelligentQuestion[]
    source: 'ai' | 'baseline'
    modelVersion: string
    answeredArchived?: ArchivedQuestionAnswer[]
  }>(`/v1/attorney-dashboard/leads/${leadId}/intelligence/questions`)
  return data
}

export interface QuestionTaskProposal {
  id: string
  title: string
  notes: string | null
  priority: string
  assignedRole: string | null
  questionKey: string | null
  reason: string | null
  reviewStatus: string | null
  createdAt: string
}

// Save (or clear, when `answer` is empty) an answer to an intelligent question.
export async function saveIntelligentQuestionAnswer(
  leadId: string,
  payload: {
    questionKey: string
    questionText: string
    answer: string
    section?: string | null
    source?: 'baseline' | 'ai'
  },
) {
  const { data } = await api.put<{
    answer: { questionKey: string; answer: string; answeredByName: string | null; answeredAt: string } | null
    proposals?: QuestionTaskProposal[]
    proposalsCreated?: number
  }>(`/v1/attorney-dashboard/leads/${leadId}/intelligence/questions/answer`, payload)
  return data
}

export async function getQuestionTaskProposals(leadId: string, refresh = false) {
  const { data } = await api.get<{ proposals: QuestionTaskProposal[]; created: number }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals`,
    { params: refresh ? { refresh: 1 } : undefined },
  )
  return data
}

export async function acceptQuestionTaskProposal(leadId: string, proposalId: string) {
  const { data } = await api.post<{ proposal: QuestionTaskProposal; proposals: QuestionTaskProposal[] }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals/${proposalId}/accept`,
  )
  trackFeature('ai_suggestion_accept', leadId)
  return data
}

export async function declineQuestionTaskProposal(leadId: string, proposalId: string) {
  const { data } = await api.post<{ proposal: QuestionTaskProposal; proposals: QuestionTaskProposal[] }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/question-proposals/${proposalId}/decline`,
  )
  trackFeature('ai_suggestion_dismiss', leadId)
  return data
}

// Spin up a follow-up task from an answered intelligent question.
export async function createTaskFromQuestionAnswer(
  leadId: string,
  payload: { questionText: string; answer?: string; section?: string | null },
) {
  const { data } = await api.post<{ task: any }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/questions/task`,
    payload,
  )
  return data.task
}

export async function runCaseIntelligenceGapAction(
  leadId: string,
  payload: { label: string; action: CaseIntelligenceGapAction; severity?: number; requestedDoc?: string; gapKey?: string },
) {
  const { data } = await api.post<{ task: any; documentRequest?: any; created?: boolean }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/gap-action`,
    payload,
  )
  return data
}

export async function setCaseIntelligenceGapState(
  leadId: string,
  gapKey: string,
  payload: { state: CaseGapOverrideState | 'open'; reason?: string; until?: string },
) {
  const { data } = await api.post<{ ok: boolean; gapKey: string; state: string; until: string | null }>(
    `/v1/attorney-dashboard/leads/${leadId}/intelligence/gaps/${encodeURIComponent(gapKey)}/state`,
    payload,
  )
  return data
}

export async function getCaseCoach(leadId: string): Promise<CaseCoach> {
  const { data } = await api.get<{ coach: CaseCoach }>(`/v1/attorney-dashboard/leads/${leadId}/coach`)
  return data.coach
}

export async function runCaseCoach(leadId: string): Promise<CaseCoach> {
  const { data } = await api.post<{ coach: CaseCoach }>(`/v1/attorney-dashboard/leads/${leadId}/coach/run`)
  return data.coach
}

export async function runCaseCoachAction(
  leadId: string,
  payload: { title: string; action: CaseIntelligenceGapAction; priority?: CoachPriority; requestedDoc?: string },
) {
  const { data } = await api.post<{ task: any; documentRequest?: any; created?: boolean }>(
    `/v1/attorney-dashboard/leads/${leadId}/coach/action`,
    payload,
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

export interface MedicalSharingStatus {
  canShareMedicalData: boolean
  hasPlaintiffAccount: boolean
  hasHipaaConsent: boolean
  /** Medical files on the case, counted before they are withheld. */
  medicalFileCount: number
  status: 'authorized' | 'pending_authorization'
  message: string | null
}

export interface LeadEvidenceFiles {
  files: any[]
  medicalSharing: MedicalSharingStatus | null
}

export async function getLeadEvidenceFiles(leadId: string): Promise<LeadEvidenceFiles> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/evidence`)
  // This route returned a bare array until the sharing status was added to it.
  // Accepting both shapes keeps a browser that is still on the old bundle, or
  // one pointed at a host mid-rollout, from rendering an empty evidence tab.
  if (Array.isArray(data)) return { files: data, medicalSharing: null }
  return {
    files: Array.isArray(data?.files) ? data.files : [],
    medicalSharing: data?.medicalSharing ?? null,
  }
}

// Fetch an evidence/case document by its stored fileUrl as a blob and return a
// same-origin object URL. Used for inline preview (image/PDF) so the file can be
// embedded without hitting the API's cross-origin frame restrictions. Callers
// must URL.revokeObjectURL() the returned value when done.
export async function getEvidenceObjectUrl(fileUrl: string): Promise<string> {
  const { data } = await api.get<Blob>(fileUrl, { responseType: 'blob' })
  return URL.createObjectURL(data)
}

// Regenerate the AI incident-scene schematic for a lead. Returns { status: 'pending' };
// the new image URL becomes available on the next lead fetch once generation finishes.
export async function regenerateLeadSceneImage(leadId: string): Promise<{ status: string }> {
  const { data } = await api.post<{ status: string }>(`/v1/attorney-dashboard/leads/${leadId}/scene/regenerate`)
  return data
}

// Download several evidence files as a single zip so the browser performs ONE
// direct download instead of prompting per file (CP: attorney multi-download).
export async function bulkDownloadEvidenceZip(leadId: string, fileIds: string[]) {
  const { data } = await api.post<Blob>(
    `/v1/attorney-dashboard/leads/${leadId}/evidence/bulk-download`,
    { fileIds },
    { responseType: 'blob' },
  )
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = `evidence-${leadId}.zip`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

// Download an evidence/case document by its stored fileUrl (e.g. /uploads/evidence/..)
// as a blob so the browser saves it with the original filename in every environment
// (same-origin in prod, via the API instance cross-origin in dev).
export async function downloadEvidenceByUrl(fileUrl: string, fileName: string) {
  const { data } = await api.get<Blob>(fileUrl, { responseType: 'blob' })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName || 'document'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

// Attorney uploads a document on behalf of the client. The file attaches to the
// plaintiff's assessment (provenance = attorney) and re-runs the live estimate.
export async function uploadLeadEvidenceOnBehalf(
  leadId: string,
  file: File,
  meta?: { category?: string; description?: string }
) {
  const formData = new FormData()
  formData.append('file', file)
  if (meta?.category) formData.append('category', meta.category)
  if (meta?.description) formData.append('description', meta.description)
  const { data } = await api.post(
    `/v1/attorney-dashboard/leads/${leadId}/evidence`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  )
  return data
}

// Attorney deletes a document from an assigned case (authorized by case
// assignment, unlike the plaintiff-owned /v1/evidence/:id route).
export async function deleteLeadEvidence(leadId: string, fileId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/evidence/${fileId}`)
  return data
}

export async function getLeadMedicalChronology(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/medical-chronology`)
  return data.chronology
}

export interface MedicalChronologySummary {
  providers: string[]
  visitCount: number
  diagnoses: { code: string; label: string }[]
  icd10Codes: string[]
  procedures: { code: string; label: string }[]
  cptCodes: string[]
  medications: string[]
  imaging: string[]
  surgeries: string[]
  billedTotal: number
  treatmentGaps: { startDate: string; endDate: string; gapDays: number }[]
  firstTreatmentDate: string | null
  lastTreatmentDate: string | null
  eventCount: number
  timeline: any[]
}

export type MedicalReadinessState = 'ready' | 'needs_review' | 'missing'
export type MedicalOverviewTab = 'overview' | 'treatment' | 'bills' | 'evidence' | 'impact'
export interface MedicalOverview {
  visits: { found: number; pending: number; confirmed: number }
  charges: { found: number; pendingCount: number; confirmed: number }
  providers: { found: string[]; confirmed: string[]; unconfirmed: string[] }
  firstVisit: string | null
  lastVisit: string | null
  largestGapDays: number | null
  gaps: { key: string; label: string; severity: 'high' | 'medium' | 'low'; tab: MedicalOverviewTab }[]
  testDocuments: { fileId: string; fileName: string; category: string; markers: string[] }[]
  readiness: {
    evidenceExtracted: MedicalReadinessState
    treatmentReconciled: MedicalReadinessState
    providersVerified: MedicalReadinessState
    demandReady: MedicalReadinessState
  }
  /** Records are being read for findings in the background; reload shortly. */
  scanning: boolean
}

export async function getLeadMedicalOverview(leadId: string): Promise<MedicalOverview> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/medical-overview`)
  return data as MedicalOverview
}

export async function getLeadMedicalChronologySummary(leadId: string): Promise<MedicalChronologySummary | null> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/medical-chronology`)
  return data.summary ?? null
}

export async function getLeadCasePreparation(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/case-preparation`)
  return data
}

export async function getLeadSettlementBenchmarks(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/settlement-benchmarks`)
  return data.benchmarks
}

export async function getLeadInsurance(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/insurance`)
  return data
}

export async function createLeadInsurance(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/insurance`, payload)
  return data
}

export async function updateLeadInsurance(leadId: string, insuranceId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}`, payload)
  return data
}

export async function requestLeadDecPage(leadId: string, insuranceId: string, payload: any = {}) {
  const { data } = await api.post(
    `/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}/request-dec-page`,
    payload,
  )
  return data
}

export type CaseLetter = {
  id: string
  kind: 'carrier_lor' | 'provider_lor' | 'provider_lop' | 'limits_demand'
  insuranceDetailId: string | null
  caseContactId: string | null
  providerName: string | null
  recipientName: string
  recipientEmail: string | null
  deliveredVia: 'email' | 'download'
  includesLop: boolean
  subject?: string
  createdAt: string
  recordsStatus: string | null
  requestType?: RecordsRequestType | null
  recordTypes?: string[]
  recordsFrom?: string | null
  recordsTo?: string | null
  representationBasis?: 'signed_retainer' | 'attested' | 'omitted' | null
  approvedByEmail?: string | null
  approvedByRole?: 'attorney' | 'staff' | null
  acknowledgedWarnings?: boolean
  signedByName?: string | null
  followUpCount?: number
  lastFollowUpAt?: string | null
  tracking?: { uploads: number; lastUploadAt: string | null; filed: number; processed: number } | null
}

export type DeliveryCapability = 'fax' | 'certified_mail' | 'tracked_email' | 'records_retrieval'
export type DeliveryJob = {
  id: string
  providerId: string
  capability: DeliveryCapability
  status: string
  caseLetterId?: string | null
  documentRequestId?: string | null
  demandLetterId?: string | null
  attemptsCount: number
  maxAttempts: number
  lastError?: string | null
  nextAttemptAt?: string | null
  createdAt: string
}
export type DeliveryProvider = {
  id: 'manual' | 'deterministic_mock'
  label: string
  capabilities: DeliveryCapability[]
  hipaaCapable: boolean
  configured: boolean
  automated: boolean
  enabled: boolean
  notes?: string
}

const deliveryPath = (leadId: string) => `/v1/attorney-dashboard/leads/${leadId}/deliveries`

export async function listDeliveryProviders(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/delivery/providers`)
  return data as { providers: DeliveryProvider[]; manualFallback: boolean }
}

export async function listDeliveryJobs(leadId: string) {
  const { data } = await api.get(deliveryPath(leadId))
  return (data as { jobs: DeliveryJob[] }).jobs
}

export async function enqueueDeliveryJob(
  leadId: string,
  body: {
    providerId: DeliveryProvider['id']
    capability: DeliveryCapability
    caseLetterId?: string
    demandLetterId?: string
    documentRequestId?: string
    containsPhi?: boolean
    idempotencyKey?: string
  },
) {
  const { data } = await api.post(deliveryPath(leadId), body)
  return data as { job: DeliveryJob; created: boolean }
}

export async function retryDeliveryJob(leadId: string, jobId: string) {
  const { data } = await api.post(`${deliveryPath(leadId)}/${jobId}/retry`)
  return (data as { job: DeliveryJob }).job
}

export async function cancelDeliveryJob(leadId: string, jobId: string) {
  const { data } = await api.post(`${deliveryPath(leadId)}/${jobId}/cancel`)
  return (data as { job: DeliveryJob }).job
}

export type LetterCheck = { key: string; label: string; status: 'ok' | 'warn' | 'block'; detail: string }

export type RepresentationStatus = {
  verified: boolean
  basis: 'signed_retainer' | 'attested' | null
  signedAt: string | null
  attestation: { id: string; attorneyName: string; engagementDate: string; attestedByEmail: string | null; createdAt: string } | null
}

export type LetterPreview = {
  body: string
  blanks: number
  recipientName?: string
  recipientEmail?: string | null
  checks?: LetterCheck[]
  representation?: RepresentationStatus
  isTest?: boolean
  /** File names that made the case a test case. */
  testDocuments?: string[]
  /** Carrier letters: where each fact the letter uses stands. */
  facts?: LetterFact[]
  /** Carrier letters: how Rose adapted the letter to what is missing. */
  recommendation?: string | null
}

export type LetterFact = { key: string; label: string; value: string | null; status: 'verified' | 'entered' | 'missing' }

export type LetterDelivery = {
  body: string
  delivery: 'email' | 'download'
  recipientEmail?: string
  acknowledgeWarnings?: boolean
  /** Carrier letters only: the cover email as edited, sent with the letter attached. */
  emailSubject?: string
  emailBody?: string
}

/** The cover email the carrier letter is sent with. */
export type CoverEmailDraft = { subject: string; body: string; uploadToken: string; followUp: boolean }

export type HipaaCoverageStatus = 'ok' | 'missing' | 'expired' | 'other_provider'

export type CaseProviderRow = {
  key: string
  name: string
  specialty: string | null
  contactId: string | null
  email: string | null
  fax: string | null
  address: string | null
  sources: Array<'timeline' | 'intake' | 'contact'>
  hipaaStatus: HipaaCoverageStatus
  letters: CaseLetter[]
  lops: CaseLetter[]
}

export type RecordsRequestType = 'records_and_billing' | 'records' | 'billing'

export type RecordsRequestScope = {
  requestType: RecordsRequestType
  recordTypes: string[]
  from: string | null
  to: string | null
}

export type RecordsRequestPreview = {
  body: string
  blanks: number
  subject: string
  scope: RecordsRequestScope
  recordTypeOptions: Record<string, string>
  checks: LetterCheck[]
  representation: RepresentationStatus
  hipaa: { status: HipaaCoverageStatus; signedAt: string | null; expiresAt: string | null; custodian: string | null }
  patient: { name: string; dob: string | null; dobSource: 'case' | 'authorization' | null; dateOfInjury: string }
  caseType?: { label: string; family: string }
  provider: { name: string; email: string | null; fax: string | null; address: string | null; specialty: string | null }
  isTest: boolean
  testDocuments: string[]
  recipientEmail: string | null
}

export type LopPreview = {
  body: string
  from: string | null
  to: string | null
  checks: LetterCheck[]
  representation: RepresentationStatus
  canSign: boolean
  signerName: string
  alreadyIssued: number
  provider: { name: string; email: string | null; fax: string | null; address: string | null }
  isTest: boolean
  recipientEmail: string | null
}

export type DecPageReview = {
  file: { id: string; name: string; mimetype: string | null; fileUrl: string | null } | null
  read: { carrierName: string | null; policyNumber: string | null; insuredName: string | null; policyLimit: number | null; perAccidentLimit: number | null }
}

export async function getDecPageReview(leadId: string, insuranceId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}/dec-page-review`)
  return data as DecPageReview
}

export async function verifyDecPage(
  leadId: string,
  insuranceId: string,
  payload: {
    policyNumber?: string | null
    insuredName?: string | null
    policyLimit?: number | null
    policyLimitBasis?: string | null
    coverageStartDate?: string | null
    coverageEndDate?: string | null
  },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}/verify-dec-page`, payload)
  return data
}

/** Confirm a document flagged as naming someone else belongs to this client; it is then read again. */
export async function confirmDocumentIdentity(leadId: string, fileId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/documents/${fileId}/identity/confirm`)
  return data as { identityCheck: { verdict: string; documentName: string; claimantName: string; confirmedBy?: string; confirmedAt?: string } }
}

export async function getLeadLetters(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/letters`)
  return data as { letters: CaseLetter[] }
}

export async function downloadLeadLetterPdf(leadId: string, letterId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/letters/${letterId}/pdf`, {
    responseType: 'blob',
  })
  return data as Blob
}

/** Which case letter a firm template is offered for. */
export type LetterUse = 'provider_lor' | 'carrier_lor' | 'provider_lop'

export type LetterTemplateOption = { id: string; name: string; description: string | null; isDefault: boolean }

export async function getLetterTemplates(leadId: string, use: LetterUse) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/letter-templates`, { params: { use } })
  return (data?.templates || []) as LetterTemplateOption[]
}

export async function getCarrierLetterPreview(leadId: string, insuranceId: string, templateId?: string | null) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}/lor-preview`, {
    params: templateId ? { templateId } : undefined,
  })
  return data as LetterPreview & { email?: CoverEmailDraft }
}

export async function sendCarrierLetter(leadId: string, insuranceId: string, payload: LetterDelivery) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}/lor`, payload)
  return data as { letter: CaseLetter; emailed: boolean; tasksCompleted: number }
}

export type MilestoneStatus = 'done' | 'overdue' | 'due_soon' | 'pending' | 'not_applicable'

export type ClaimMilestone = {
  key: string
  label: string
  at: string | null
  dueAt: string | null
  status: MilestoneStatus
  detail?: string
}

export type InsuranceThreadItem = {
  id: string
  kind: 'entry' | 'letter' | 'request'
  direction: 'outbound' | 'inbound'
  channel: string
  subject: string | null
  body: string | null
  contactName: string | null
  occurredAt: string
  emailed: boolean
  createdByName: string | null
  letterId?: string
  status?: string
  evidenceFileIds: string[]
}

export type PolicyDocument = {
  id: string
  docType: string
  label: string
  originalName: string
  source: 'adjuster' | 'case'
  uploadedByName: string | null
  evidenceFileId: string | null
  processing: boolean
  createdAt: string
}

export type AdjusterProfile = {
  key: string
  name: string | null
  email: string | null
  phone: string | null
  carriers: string[]
  caseCount: number
  avgResponseDays: number | null
  responsesMeasured: number
  unansweredOutreach: number
  liabilityAccepted: number
  liabilityDenied: number
  limitsAccepted: number
  limitsRejected: number
  lastContactAt: string | null
  cases?: { policyId: string; carrierName: string; leadId: string | null; clientName: string }[]
}

export type PolicyRequestState = {
  status: 'sent' | 'received' | 'reviewed' | null
  sentAt: string | null
  dueAt: string | null
  letterId: string | null
  receivedAt: string | null
  reviewedAt: string | null
  reviewedByName: string | null
  coverageStartDate: string | null
  coverageEndDate: string | null
  policyExclusions: string | null
  coverageApplies: 'yes' | 'partial' | 'no' | null
  policyLimit: number | null
  policyLimitBasis: string | null
  rule: { days: number; citation: string | null; state: string | null }
}

export type PolicyReviewPayload = {
  policyLimit: number | null
  policyLimitBasis: string | null
  coverageStartDate: string | null
  coverageEndDate: string | null
  policyExclusions: string | null
  coverageApplies: 'yes' | 'partial' | 'no'
}

export type PolicyWorkbench = {
  policyRequest: PolicyRequestState
  milestones: ClaimMilestone[]
  thread: InsuranceThreadItem[]
  documents: PolicyDocument[]
  slots: { key: string; label: string }[]
  requestableDocs: { key: string; label: string }[]
  autofill: {
    policyNumber?: string
    claimNumber?: string
    policyLimit?: number
    adjusterEmail?: string
    adjusterPhone?: string
    coverageHints?: string[]
    sourceName?: string
  } | null
  adjuster: AdjusterProfile | null
}

export type CoverageStack = {
  liability: number
  umUim: number
  medpay: number
  other: number
  total: number
  specials: number
  future: number
  damagesTotal: number
  gap: number
  damagesSource: 'ledger' | 'intake' | 'none'
  flags: { tone: 'warn' | 'info' | 'ok'; text: string }[]
  insuranceCards: { id: string; originalName: string; createdAt: string }[]
}

const insuranceBase = (leadId: string, insuranceId?: string) =>
  `/v1/attorney-dashboard/leads/${leadId}/insurance${insuranceId ? `/${insuranceId}` : ''}`

export async function getInsuranceOverview(leadId: string) {
  const { data } = await api.get(`${insuranceBase(leadId)}/overview`)
  return data as { coverage: CoverageStack; slots: { key: string; label: string }[] }
}

export async function getAdjusterDirectory(leadId: string, q?: string) {
  const { data } = await api.get(`${insuranceBase(leadId)}/adjusters`, { params: q ? { q } : {} })
  return (data?.adjusters || []) as AdjusterProfile[]
}

export async function updateAdjuster(
  leadId: string,
  payload: { key: string; name?: string; email?: string; phone?: string },
) {
  const { data } = await api.patch(`${insuranceBase(leadId)}/adjusters`, payload)
  return data as { updated: number }
}

export async function getPolicyWorkbench(leadId: string, insuranceId: string) {
  const { data } = await api.get(`${insuranceBase(leadId, insuranceId)}/workbench`)
  return data as PolicyWorkbench
}

export async function updatePolicyMilestones(
  leadId: string,
  insuranceId: string,
  payload: { lorAcknowledged?: boolean; liabilityDecision?: 'accepted' | 'denied' | 'partial' | null },
) {
  const { data } = await api.patch(`${insuranceBase(leadId, insuranceId)}/milestones`, payload)
  return data
}

export async function logInsuranceCorrespondence(
  leadId: string,
  insuranceId: string,
  payload: {
    direction: 'outbound' | 'inbound'
    channel: string
    subject?: string
    body?: string
    contactName?: string
    occurredAt?: string
    evidenceFileIds?: string[]
    sendEmail?: boolean
    recipientEmail?: string
  },
) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/correspondence`, payload)
  return data as { entry: any; emailed: boolean }
}

export async function deleteInsuranceCorrespondence(leadId: string, insuranceId: string, entryId: string) {
  await api.delete(`${insuranceBase(leadId, insuranceId)}/correspondence/${entryId}`)
}

export async function attachPolicyDocument(leadId: string, insuranceId: string, docType: string, evidenceFileId: string) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/documents`, { docType, evidenceFileId })
  return data
}

export async function removePolicyDocument(leadId: string, insuranceId: string, docId: string) {
  await api.delete(`${insuranceBase(leadId, insuranceId)}/documents/${docId}`)
}

export async function downloadPolicyDocument(leadId: string, insuranceId: string, docId: string) {
  const { data } = await api.get(`${insuranceBase(leadId, insuranceId)}/documents/${docId}/download`, { responseType: 'blob' })
  return data as Blob
}

export async function requestCarrierDocuments(
  leadId: string,
  insuranceId: string,
  payload: { docs: string[]; message?: string; recipientEmail?: string },
) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/request-documents`, payload)
  return data
}

export async function getLimitsDemandPreview(leadId: string, insuranceId: string, days: number) {
  const { data } = await api.get(`${insuranceBase(leadId, insuranceId)}/limits-demand/preview`, { params: { days } })
  return data as LetterPreview & { deadline: string }
}

export async function sendLimitsDemand(leadId: string, insuranceId: string, payload: LetterDelivery & { deadlineDays: number }) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/limits-demand`, payload)
  return data as { letterId: string; emailed: boolean }
}

export async function setLimitsDemandStatus(leadId: string, insuranceId: string, status: 'accepted' | 'rejected' | 'sent') {
  const { data } = await api.patch(`${insuranceBase(leadId, insuranceId)}/limits-demand`, { status })
  return data
}

export async function getPolicyRequestPreview(leadId: string, insuranceId: string) {
  const { data } = await api.get(`${insuranceBase(leadId, insuranceId)}/policy-request/preview`)
  return data as LetterPreview & { due: string }
}

export async function sendPolicyRequest(leadId: string, insuranceId: string, payload: { body: string; recipientEmail: string }) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/policy-request`, payload)
  return data as { letterId: string; emailed: boolean }
}

export async function markPolicyRequestReceived(leadId: string, insuranceId: string) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/policy-request/received`)
  return data
}

export async function recordPolicyReview(leadId: string, insuranceId: string, payload: PolicyReviewPayload) {
  const { data } = await api.post(`${insuranceBase(leadId, insuranceId)}/policy-review`, payload)
  return data
}

export async function getPlaintiffInsuranceCardStatus(caseId: string) {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}/insurance-card`)
  return data as { show: boolean; uploaded: { id: string; originalName: string; createdAt: string }[]; hasClientPolicy: boolean }
}

export async function getLeadProviders(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/providers`)
  return data as {
    hipaa: {
      signed: boolean
      signedAt: string | null
      /** The client signed, but the envelope still awaits countersignature or sealing. */
      clientSignedAwaitingCompletion?: boolean
      clientSignedAt?: string | null
    }
    representation: RepresentationStatus
    isTest: boolean
    testDocuments: string[]
    canSignLop: boolean
    providers: CaseProviderRow[]
  }
}

export async function saveLeadProviderContact(
  leadId: string,
  payload: { name: string; email?: string; fax?: string; address?: string; specialty?: string },
) {
  const { data } = await api.put(`/v1/attorney-dashboard/leads/${leadId}/providers/contact`, payload)
  return data as { contactId: string; email: string | null; fax: string | null; address: string | null }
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

export async function getRecordsRequestPreview(leadId: string, scope: ScopeInput) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/providers/request-preview`, scopePayload(scope))
  return data as RecordsRequestPreview
}

export async function checkRecordsRequest(
  leadId: string,
  scope: ScopeInput & { body: string; delivery: 'email' | 'download'; recipientEmail?: string },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/providers/request-checks`, {
    ...scopePayload(scope),
    body: scope.body,
    delivery: scope.delivery,
    recipientEmail: scope.recipientEmail || '',
  })
  return (data?.checks || []) as LetterCheck[]
}

export async function sendRecordsRequest(leadId: string, payload: LetterDelivery & ScopeInput) {
  const { templateId: _t, ...rest } = payload
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/providers/lor`, { ...rest, ...scopePayload(payload) })
  return data as { letter: CaseLetter; emailed: boolean; tasksCompleted: number }
}

export async function downloadDraftLetterPdf(leadId: string, kind: 'provider_lor' | 'provider_lop' | 'carrier_lor', body: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/letters/draft-pdf`, { kind, body }, { responseType: 'blob' })
  return data as Blob
}

export async function getLopPreview(
  leadId: string,
  payload: { name: string; from?: string | null; to?: string | null; reductionTerms?: string; templateId?: string | null },
) {
  const { templateId, ...rest } = payload
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/providers/lop-preview`, {
    ...rest,
    ...(templateId ? { templateId } : {}),
  })
  return data as LopPreview
}

export async function issueProviderLetterOfProtection(
  leadId: string,
  payload: LetterDelivery & {
    name: string
    from?: string | null
    to?: string | null
    confirmTermsReviewed: boolean
    confirmClientAuthorized: boolean
    signatureName: string
  },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/providers/lop`, payload)
  return data as { letter: CaseLetter; emailed: boolean; tasksCompleted: number }
}

export async function sendRecordsFollowUp(leadId: string, letterId: string, recipientEmail?: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/letters/${letterId}/follow-up`, {
    ...(recipientEmail ? { recipientEmail } : {}),
  })
  return data as { followUpCount: number; lastFollowUpAt: string; recipientEmail: string }
}

export async function getRepresentationStatus(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/representation`)
  return data as RepresentationStatus
}

export async function attestRepresentation(leadId: string, payload: { engagementDate: string; note?: string }) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/representation/attest`, { ...payload, confirm: true })
  return data as RepresentationStatus
}

export async function withdrawRepresentationAttestation(leadId: string, id: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/representation/attest/${id}`)
  return data as RepresentationStatus
}

export async function getLeadInsuranceSuggestion(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/insurance/suggestion`)
  return data
}

export async function deleteLeadInsurance(leadId: string, insuranceId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/insurance/${insuranceId}`)
  return data
}

export async function getLeadLiens(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/liens`)
  return data
}

export async function createLeadLien(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/liens`, payload)
  return data
}

export async function updateLeadLien(leadId: string, lienId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/liens/${lienId}`, payload)
  return data
}

export async function deleteLeadLien(leadId: string, lienId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/liens/${lienId}`)
  return data
}

// Settlement / net-to-client engine
export async function getLeadSettlement(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/settlement`)
  return data
}

export async function updateLeadSettlement(leadId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/settlement`, payload)
  return data
}

export async function setLeadSettlementStatus(
  leadId: string,
  status: 'draft' | 'finalized' | 'disbursed',
  opts: { clientApprovalNote?: string } = {},
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/settlement/status`, { status, ...opts })
  return data
}

export async function getCaseTrustLedger(caseRef: string) {
  const { data } = await api.get(`/v1/cases/${caseRef}/trust-ledger`)
  return data
}

export async function appendCaseTrustEntry(caseRef: string, payload: {
  entryType: 'credit' | 'debit'
  bucket: 'client' | 'attorney_fee' | 'case_cost' | 'lien' | 'other'
  amount: string
  description: string
  idempotencyKey?: string
}) {
  const { data } = await api.post(`/v1/cases/${caseRef}/trust-ledger`, payload)
  return data
}

export async function approveCaseTrustEntry(caseRef: string, entryId: string) {
  const { data } = await api.post(`/v1/cases/${caseRef}/trust-ledger/${entryId}/approve`)
  return data
}

export async function reverseCaseTrustEntry(caseRef: string, entryId: string) {
  const { data } = await api.post(`/v1/cases/${caseRef}/trust-ledger/${entryId}/reverse`)
  return data
}

export async function getCaseSettlementStatements(caseRef: string) {
  const { data } = await api.get(`/v1/cases/${caseRef}/settlement-statements`)
  return data
}

export async function generateCaseSettlementStatement(caseRef: string) {
  const { data } = await api.post(`/v1/cases/${caseRef}/settlement-statements/generate`)
  return data
}

export async function submitCaseSettlementStatement(caseRef: string, statementId: string) {
  const { data } = await api.post(`/v1/cases/${caseRef}/settlement-statements/${statementId}/submit`)
  return data
}

export async function decideCaseSettlementStatement(caseRef: string, statementId: string, decision: 'approved' | 'rejected') {
  const { data } = await api.post(`/v1/cases/${caseRef}/settlement-statements/${statementId}/decision`, { decision })
  return data
}

export async function runCaseTrustReconciliation(caseRef: string) {
  const { data } = await api.post(`/v1/cases/${caseRef}/trust-reconciliations`)
  return data
}

// Case lifecycle: close / reopen / litigation sub-track
export type LitigationStatus = 'none' | 'pre_suit' | 'filed' | 'discovery' | 'mediation' | 'trial' | 'resolved'

export type CaseCloseReason = 'settled' | 'verdict' | 'dropped' | 'client_withdrew' | 'referred_out' | 'other'

export type FinalCaseOutcomeInput = {
  grossAmount?: number | null
  netToClient?: number | null
  resolvedAt?: string | null
  notes?: string | null
  evidenceMetadata?: unknown
}

export async function closeLeadCase(
  leadId: string,
  reason?: CaseCloseReason,
  finalOutcome?: FinalCaseOutcomeInput,
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/close`, {
    ...(reason ? { reason } : {}),
    ...(finalOutcome ? { finalOutcome } : {}),
  })
  return data as { ok: boolean; caseStage: string | null }
}

export async function reopenLeadCase(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/reopen`)
  return data as { ok: boolean; caseStage: string | null }
}

export async function setLeadLitigationStatus(leadId: string, status: LitigationStatus) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/litigation`, { status })
  return data as { status: LitigationStatus; filedAt: string | null; tasksCreated: number; label: string }
}

export async function getLeadExpenses(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/expenses`)
  return data
}

export async function createLeadExpense(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/expenses`, payload)
  return data
}

export async function updateLeadExpense(leadId: string, expenseId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/expenses/${expenseId}`, payload)
  return data
}

export async function deleteLeadExpense(leadId: string, expenseId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/expenses/${expenseId}`)
  return data
}

// ---- Structured damages ledger ---------------------------------------------
export async function getLeadDamages(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/damages`)
  return data as { items: any[]; summary: any }
}

export async function createLeadDamage(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/damages`, payload)
  return data as { item: any; summary: any }
}

export async function updateLeadDamage(leadId: string, damageId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/damages/${damageId}`, payload)
  return data as { item: any; summary: any }
}

export async function deleteLeadDamage(leadId: string, damageId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/damages/${damageId}`)
  return data as { ok: boolean; summary: any }
}

export type MedicalSpecialsMeasure = 'billed' | 'paid_or_owed'

export async function setLeadMedicalSpecialsMeasure(leadId: string, measure: MedicalSpecialsMeasure) {
  const { data } = await api.put(`/v1/attorney-dashboard/leads/${leadId}/damages/measure`, { measure })
  return data as { summary: any }
}

export interface DamageItemChange {
  id: string
  field: string
  fromValue: string | null
  toValue: string | null
  reason: string | null
  actorName: string | null
  createdAt: string
}

export async function getLeadDamageHistory(leadId: string, damageId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/damages/${damageId}/history`)
  return data as { changes: DamageItemChange[] }
}

// ---- Living liability record -----------------------------------------------
export interface LiabilityDefendant {
  id: string
  name: string
  role: string
  faultPct: number | null
  insurerName: string | null
  insuranceDetailId: string | null
  linkedCarrierName: string | null
  address: string | null
  phone: string | null
  email: string | null
  counselName: string | null
  counselFirm: string | null
  counselPhone: string | null
  counselEmail: string | null
}

export interface LiabilityEvidenceItem {
  id: string
  type: string
  status: string
  referenceNumber: string | null
  /** YYYY-MM-DD */
  date: string | null
  description: string | null
  evidenceFileId: string | null
  evidenceFileName: string | null
  witnessName?: string | null
  witnessPhone?: string | null
  witnessEmail?: string | null
  witnessAddress?: string | null
  summary?: string | null
  /** Quoted in the demand letter once the statement is received. */
  demandExcerpt?: string | null
  /** The latest upload link sent to a witness for this item. */
  uploadRequest?: {
    recipientName: string | null
    recipientEmail: string | null
    recipientPhone: string | null
    status: string
    uploadCount: number
    sentAt: string
  } | null
}

export type LiabilityParties = { liability: any; defendants: LiabilityDefendant[]; evidence: LiabilityEvidenceItem[] }

export type LiabilityResponse = LiabilityParties & {
  policies: Array<{ id: string; carrierName: string; policyNumber: string | null; insuredParty: string | null }>
  documents: Array<{ id: string; originalName: string; category: string | null }>
}

export async function getLeadLiability(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/liability`)
  return data as LiabilityResponse
}

type LiabilityList = 'defendants' | 'evidence'

export async function createLiabilityItem(leadId: string, list: LiabilityList, payload: Record<string, unknown>) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/liability/${list}`, payload)
  return data as LiabilityParties
}

export async function updateLiabilityItem(leadId: string, list: LiabilityList, id: string, payload: Record<string, unknown>) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/liability/${list}/${id}`, payload)
  return data as LiabilityParties
}

export type ImpactStatement = {
  statement: string
  interviewNotes: string | null
  status: 'draft' | 'approved'
  approvedAt: string | null
  approvedByName: string | null
  updatedByName: string | null
  updatedAt: string
} | null

export async function getImpactStatement(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/impact-statement`)
  return data.statement as ImpactStatement
}

export async function draftImpactStatement(leadId: string, interviewNotes: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/impact-statement/draft`, { interviewNotes })
  return data.draft as string
}

export async function saveImpactStatement(
  leadId: string,
  payload: { statement: string; interviewNotes: string; approved: boolean },
) {
  const { data } = await api.put(`/v1/attorney-dashboard/leads/${leadId}/impact-statement`, payload)
  return data as { statement: ImpactStatement; tasksCompleted: number }
}

export async function requestWitnessUpload(
  leadId: string,
  itemId: string,
  payload: { recipientName?: string; email?: string; phone?: string; message?: string },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/liability/evidence/${itemId}/request-upload`, payload)
  return data as LiabilityParties & { emailed: boolean; texted: boolean }
}

export async function deleteLiabilityItem(leadId: string, list: LiabilityList, id: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/liability/${list}/${id}`)
  return data as LiabilityParties
}

export async function updateLeadLiability(leadId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/liability`, payload)
  return data as { liability: any }
}

export type AttorneyPredictionReviewResponse = {
  prediction: {
    id: string
    modelVersion: string
    assessmentRevision?: number | null
    viability: string
    bands: string
    explain: string
    createdAt: string
  }
  review: {
    id: string
    predictionId: string
    acceptCase: boolean
    liabilityDisagrees: boolean
    liabilityScore?: number | null
    liabilityNotes?: string | null
    evidenceDisagrees: boolean
    evidenceRecommendations: { additions: string[]; removals: string[] }
    evidenceNotes?: string | null
    valuationDisagrees: boolean
    settlementLow?: number | null
    settlementExpected?: number | null
    settlementHigh?: number | null
    trialLow?: number | null
    trialHigh?: number | null
    valuationNotes?: string | null
    confidence?: number | null
    notes?: string | null
  } | null
}

export async function getAttorneyPredictionReview(
  leadId: string,
  predictionId?: string,
): Promise<AttorneyPredictionReviewResponse> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/prediction-review`, {
    params: predictionId ? { predictionId } : undefined,
  })
  return data
}

export async function saveAttorneyPredictionReview(
  leadId: string,
  payload: Record<string, unknown>,
): Promise<{ predictionId: string; review: AttorneyPredictionReviewResponse['review'] }> {
  const { data } = await api.put(`/v1/attorney-dashboard/leads/${leadId}/prediction-review`, payload)
  return data
}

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

export async function getCorrectionLearningQueue(status = 'pending') {
  const { data } = await api.get('/v1/admin/correction-learning/discrepancies', { params: { status } })
  return data as { discrepancies: any[] }
}

export async function approveCorrectionExample(id: string, weight: number) {
  const { data } = await api.post(`/v1/admin/correction-learning/discrepancies/${id}/approve`, { weight })
  return data
}

export async function dismissCorrectionDiscrepancy(id: string, reason: string) {
  const { data } = await api.post(`/v1/admin/correction-learning/discrepancies/${id}/dismiss`, { reason })
  return data
}

export async function getCalibrationRuns() {
  const { data } = await api.get('/v1/admin/correction-learning/runs')
  return data as { runs: any[] }
}

export async function getCalibrationRun(id: string) {
  const { data } = await api.get(`/v1/admin/correction-learning/runs/${id}`)
  return data as { run: any }
}

export async function createCalibrationRun() {
  const { data } = await api.post('/v1/admin/correction-learning/runs')
  return data as { run: any }
}

export async function deployCalibrationRun(id: string) {
  const { data } = await api.post(`/v1/admin/correction-learning/runs/${id}/deploy`)
  return data as { run: any }
}

export async function rollbackCalibrationRun(id: string, reason: string) {
  const { data } = await api.post(`/v1/admin/correction-learning/runs/${id}/rollback`, { reason })
  return data as { run: any }
}

// ---- Document findings ------------------------------------------------------
export type DocumentFindingKind = 'treatment_visit' | 'medical_charge' | 'wage_loss' | 'incident_report' | 'insurance_policy'

export interface DocumentFindingData {
  time?: string | null
  location?: string | null
  reportNumber?: string | null
  agency?: string | null
  officer?: string | null
  citationIssuedTo?: string | null
  defendantName?: string | null
  defendantInsurer?: string | null
  defendantPolicyNumber?: string | null
  witnessCount?: number | null
  carrierName?: string | null
  policyNumber?: string | null
  claimNumber?: string | null
  insuredName?: string | null
  insuredParty?: string | null
  coverageType?: string | null
  policyLimit?: number | null
  perAccidentLimit?: number | null
  adjusterName?: string | null
  adjusterEmail?: string | null
  adjusterPhone?: string | null
  date?: string | null
  endDate?: string | null
  provider?: string | null
  specialty?: string | null
  visitType?: string | null
  diagnosis?: string | null
  icdCodes?: string[]
  cptCodes?: string[]
  amount?: number | null
  billingStatus?: string | null
  description?: string | null
  checks?: { date: boolean; amount: boolean }
  possibleDuplicateOf?: string | null
}

export interface DocumentFinding {
  id: string
  kind: DocumentFindingKind
  status: 'proposed' | 'accepted' | 'rejected'
  data: DocumentFindingData
  pageNumber: number | null
  sourceQuote: string
  confidence: number
  extractor: 'ai' | 'rules'
  evidenceFileId: string
  fileName: string
  fileUrl: string
  acceptedEntityType: string | null
  acceptedEntityId: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  createdAt: string
  /** Where this record disagrees with what the case already says. */
  conflicts?: string[]
}

export interface DocumentFindingsResponse {
  findings: DocumentFinding[]
  mode: 'ai' | 'rules'
  medicalSharing: { canShareMedicalData: boolean; message: string | null }
}

export async function getDocumentFindings(leadId: string, kinds: DocumentFindingKind[]) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/document-findings`, {
    params: { kinds: kinds.join(',') },
  })
  return data as DocumentFindingsResponse
}

export async function scanDocumentFindings(leadId: string, opts: { kinds?: DocumentFindingKind[]; fileId?: string } = {}) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-findings/scan`, opts)
  return data as { queued: number; mode: 'ai' | 'rules' }
}

export async function acceptDocumentFinding(leadId: string, findingId: string, overrides: Partial<DocumentFindingData> = {}) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-findings/${findingId}/accept`, overrides)
  return data as {
    finding: DocumentFinding
    entityType: 'medical_entry' | 'damage_item' | 'liability_evidence' | 'insurance_detail'
    entityId: string
  }
}

export async function rejectDocumentFinding(leadId: string, findingId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/document-findings/${findingId}/reject`)
  return data as { finding: DocumentFinding }
}

// ---- Case-level medical timeline -------------------------------------------
export async function getLeadMedicalTimeline(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/medical-timeline`)
  return data as { timeline: any }
}

export async function createLeadMedicalEntry(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/medical-timeline/entries`, payload)
  return data as { timeline: any }
}

export async function updateLeadMedicalEntry(leadId: string, entryId: string, payload: any) {
  const { data } = await api.patch(
    `/v1/attorney-dashboard/leads/${leadId}/medical-timeline/entries/${entryId}`,
    payload,
  )
  return data as { timeline: any }
}

export async function deleteLeadMedicalEntry(leadId: string, entryId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/medical-timeline/entries/${entryId}`)
  return data as { timeline: any }
}

export async function updateLeadMedicalStatus(leadId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/medical-timeline/status`, payload)
  return data as { timeline: any }
}

export async function getLeadTasks(leadId: string, config?: PollConfig) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks`, config)
  return data
}

export async function createLeadTask(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks`, payload)
  return data
}

export async function createLeadTasksFromReadiness(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/from-readiness`)
  return data as { createdCount: number; tasks: any[]; summary: string }
}

export async function updateLeadTask(leadId: string, taskId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`, payload)
  return data
}

export type TaskDismissReason = 'not_relevant' | 'already_done' | 'wrong_timing' | 'wrong_assignee' | 'duplicate' | 'other'

/** Soft delete; `reason` records why a Rose suggestion was dismissed. */
export async function deleteLeadTask(leadId: string, taskId: string, reason?: TaskDismissReason) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`, reason ? { data: { reason } } : undefined)
  return data
}

export type DeletedLeadTask = {
  id: string
  title: string
  priority?: string | null
  dueDate?: string | null
  assignedTo?: string | null
  deletedAt?: string | null
  deletedByName?: string | null
}

/** Soft-deleted tasks for a case, newest first. */
export async function getDeletedLeadTasks(leadId: string): Promise<DeletedLeadTask[]> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/deleted`)
  return Array.isArray(data?.tasks) ? data.tasks : []
}

/** Put a deleted task back in the Tasks list with its previous status. */
export async function restoreLeadTask(leadId: string, taskId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/restore`)
  return data
}

/**
 * Fold several overlapping tasks into one.
 *
 * The absorbed tasks are closed and hidden rather than deleted, and the
 * survivor keeps its own title — both are required to stop the AI loops
 * recreating what was just merged away.
 */
export async function mergeLeadTasks(leadId: string, survivorId: string, mergedIds: string[]) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/merge`, { survivorId, mergedIds })
  return data as { id: string; title: string; mergedCount: number }
}

/**
 * Rename a case. Attorneys caption a matter "Plaintiff v. Defendant", which is
 * free text because no defendant name is stored anywhere. Passing an empty
 * string clears the caption and the case reverts to the client's name.
 */
export async function updateCaseName(leadId: string, caseName: string) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/case-name`, { caseName })
  return data as { leadId: string; assessmentId: string; caseName: string | null; caseDisplayName: string }
}

export async function createLeadSolTask(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/sol`)
  return data
}

type SolStamp = { at: string; by: string | null; role: string; reason?: string | null }

export type SolLifecycle = {
  stage: 'uncalculated' | 'calculated' | 'verified' | 'calendared' | 'filed' | 'resolved'
  calculatedDate: string | null
  effectiveDate: string | null
  dateSource: 'calculated' | 'verified' | 'corrected' | null
  verified: (SolStamp & { date: string }) | null
  needsReverification: boolean
  calendared: (SolStamp & { date: string }) | null
  calendarStale: boolean
  /** Attorney-confirmed; only these retire the deadline. */
  filed: SolStamp | null
  resolved: SolStamp | null
  /** Reported by staff, or by closing the case; awaits an attorney's confirmation. */
  reportedOutcome: (SolStamp & { kind: 'filed' | 'resolved' }) | null
  outcomeNeedsAttorney: boolean
}

export type SolEventRow = {
  id: string
  kind: string
  solDate: string | null
  previousSolDate: string | null
  reason: string | null
  actorName: string | null
  actorRole: string
  createdAt: string
}

export type DemandApprovalState =
  | 'approved'
  | 'sent'
  | 'stale'
  | 'unverifiable'
  | 'legacy'
  | 'imported'
  | 'sent_ungated'
  | 'unapproved'
  | 'none'

export interface DemandApprovalView {
  state: DemandApprovalState
  letterId: string | null
  /** `demand:<letterId>@v<version>` — what an approval or attestation covers. */
  ref: string | null
  version: number | null
  status: string | null
  origin: string | null
  sentAt: string | null
  finalizedAt: string | null
  finalizedByName: string | null
  approvedDemandAmount: number | null
  explanation: string
  attestable: boolean
  reReviewRequired: boolean
  canAttest: boolean
  attestationStatement: string | null
  attestationReasonMin: number
  attestation: { reason?: string | null; attorneyName?: string | null; attestedAt?: string | null } | null
}

export async function getLeadDemandApproval(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/demand-approval`)
  return data as DemandApprovalView
}

export interface DemandAttestationPayload {
  statementAccepted: boolean
  reason: string
  demandRef: string
}

export async function getLeadSol(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/sol`)
  return data as { lifecycle: SolLifecycle; events: SolEventRow[] }
}

export async function postLeadSolAction(
  leadId: string,
  action: 'verify' | 'correct' | 'resolve',
  body: { solDate?: string; reason?: string; outcome?: 'filed' | 'resolved' },
) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/sol/${action}`, body)
  return data as { lifecycle: SolLifecycle; events: SolEventRow[] }
}

// Approve an AI-generated task that is pending case-manager review (assigns it
// and flips it live).
export async function approveLeadTask(leadId: string, taskId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/approve`)
  trackFeature('ai_suggestion_accept', leadId)
  return data
}

export async function approveAllLeadTasks(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/approve-all`)
  return data as { ok: boolean; approved: number }
}

// Take back an approval: the task returns to pending review and is un-assigned.
export async function unapproveLeadTask(leadId: string, taskId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/unapprove`)
  return data
}

// ---- Task detail view (MyCase-style modal) ----------------------------------

export interface TaskSubtask {
  id: string
  title: string
  done: boolean
  /** Present on plaintiff-questions tasks — the recorded client answer. */
  answer?: string | null
  answeredByName?: string | null
  answeredAt?: string | null
  section?: string | null
  source?: 'baseline' | 'ai' | string | null
}

export interface TaskAssigneeOption {
  userId: string
  name: string
  role: string
  roleLabel: string
}

export interface TaskDetail {
  id: string
  assessmentId: string
  title: string
  taskType?: string | null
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
  createdById?: string | null
  createdByName?: string | null
  completedAt?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  members: TaskAssigneeOption[]
  leadId: string
}

export interface TaskComment {
  id: string
  threadId: string
  authorId?: string | null
  authorName?: string | null
  authorEmail?: string | null
  message: string
  mentions?: string | null
  createdAt: string
  updatedAt?: string
}

export interface TaskHistoryEntry {
  id: string
  action: string
  actor: string
  metadata?: Record<string, any> | null
  createdAt: string
}

export async function getTaskDetail(leadId: string, taskId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}`)
  return data as TaskDetail
}

export async function getTaskComments(leadId: string, taskId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/comments`)
  return data as TaskComment[]
}

export async function addTaskComment(leadId: string, taskId: string, message: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/comments`, { message })
  return data as TaskComment
}

export async function getTaskHistory(leadId: string, taskId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/tasks/${taskId}/history`)
  return data as TaskHistoryEntry[]
}

export async function getLeadNegotiations(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/negotiations`)
  return data
}

export async function createLeadNegotiation(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/negotiations`, payload)
  return data
}

export async function updateLeadNegotiation(leadId: string, negotiationId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/negotiations/${negotiationId}`, payload)
  return data
}

export async function deleteLeadNegotiation(leadId: string, negotiationId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/negotiations/${negotiationId}`)
  return data
}

export type NegotiationProofFile = {
  id: string
  originalName: string
  fileUrl: string | null
  mimetype: string | null
}

export type NegotiationClientDecision = 'pending' | 'accepted' | 'declined'

export interface NegotiationEntry {
  id: string
  eventType: string
  amount: number | null
  eventDate: string
  status?: string
  notes?: string | null
  counterpartyType: string | null
  insurerName: string | null
  adjusterName?: string | null
  terms: string | null
  proofFileIds: string[]
  proofFiles: NegotiationProofFile[]
  sharedWithClientAt: string | null
  clientDecision: NegotiationClientDecision | null
  clientDecisionNote: string | null
  clientDecidedAt: string | null
  expiresAt?: string | null
  createdByName?: string | null
}

export async function getPlaintiffNegotiations(caseId: string): Promise<NegotiationEntry[]> {
  const { data } = await api.get(`/v1/case-tracker/case/${caseId}/negotiations`)
  return Array.isArray(data?.entries) ? data.entries : []
}

export async function submitPlaintiffNegotiationDecision(
  caseId: string,
  eventId: string,
  decision: 'accepted' | 'declined',
  note?: string,
): Promise<NegotiationEntry> {
  const { data } = await api.post(`/v1/case-tracker/case/${caseId}/negotiations/${eventId}/decision`, {
    decision,
    note: note || undefined,
  })
  return data.entry
}

export async function getLeadNotes(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/notes`)
  return data
}

export async function createLeadNote(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/notes`, payload)
  return data
}

export async function deleteLeadNote(leadId: string, noteId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/notes/${noteId}`)
  return data
}

export async function getLeadInvoices(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/invoices`)
  return data
}

export async function createLeadInvoice(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/invoices`, payload)
  return data
}

export async function createInvoiceCheckoutSession(invoiceId: string, payload?: { successUrl?: string; cancelUrl?: string }) {
  const { data } = await api.post(`/v1/payments/invoices/${invoiceId}/checkout-session`, payload || {})
  return data as { checkoutUrl: string; sessionId: string }
}

export async function createPlatformSubscriptionCheckoutSession(payload?: {
  priceId?: string
  tierId?: string
  successUrl?: string
  cancelUrl?: string
}) {
  const { data } = await api.post('/v1/payments/platform/subscription-checkout-session', payload || {})
  return data as { checkoutUrl: string; sessionId: string }
}

export async function createLeadCreditCheckoutSession(payload: {
  priceId?: string
  amount?: number
  quantity?: number
  successUrl?: string
  cancelUrl?: string
}) {
  const { data } = await api.post('/v1/payments/platform/lead-credit-checkout-session', payload)
  return data as { checkoutUrl: string; sessionId: string }
}

export async function createAttorneyPaymentMethodSetupSession(payload?: { successUrl?: string; cancelUrl?: string }) {
  const { data } = await api.post('/v1/payments/payment-methods/setup-session', payload || {})
  return data as { checkoutUrl: string; sessionId: string }
}

export async function createRoutingFeePaymentSession(payload: {
  leadId: string
  successUrl?: string
  cancelUrl?: string
  /** Firm staff accepting for the routed attorney. */
  onBehalfOfAttorneyId?: string
}) {
  const { data } = await api.post('/v1/payments/platform/routing-fee-session', payload)
  return data as {
    status: string
    amount?: number
    checkoutUrl?: string
    sessionId?: string
    paymentIntentId?: string
    chargedAutomatically?: boolean
  }
}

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

export async function getPlatformPaymentHistory() {
  const { data } = await api.get('/v1/payments/platform/history')
  return data as {
    payments: PlatformPaymentRecord[]
    summary: {
      currency: string
      totalPaid: number
      paidThisMonth: number
      paidCount: number
      byType: Record<string, { label: string; amount: number }>
    }
  }
}

export async function getStripeConfig() {
  const { data } = await api.get('/v1/payments/config')
  return data as { publishableKey: string | null; enabled: boolean }
}

export type PlatformPricing = {
  caseFee: { priceCents: number; label: string; description: string } | null
}

// Public: no auth required. Used by the attorney network page.
export async function getPlatformPricing() {
  const { data } = await api.get('/v1/payments/pricing')
  return data as PlatformPricing
}

// Creates a SetupIntent for in-app card entry via the Stripe Payment Element.
export async function createStripeSetupIntent() {
  const { data } = await api.post('/v1/payments/payment-methods/setup-intent', {})
  return data as { clientSecret: string; customerId: string }
}

// Whether the attorney has a saved default card on file (drives the onboarding gate).
export async function getPaymentMethodStatus() {
  const { data } = await api.get('/v1/payments/payment-methods/status')
  return data as {
    stripeEnabled: boolean
    hasDefaultPaymentMethod: boolean
    brand?: string | null
    last4?: string | null
  }
}

// Promotes the newest saved card to the customer default immediately after
// in-app card entry (avoids waiting on the setup_intent.succeeded webhook).
export async function syncDefaultPaymentMethod() {
  const { data } = await api.post('/v1/payments/payment-methods/sync-default', {})
  return data as { hasDefaultPaymentMethod: boolean; brand?: string | null; last4?: string | null }
}

// Stripe Customer Portal — manage/cancel subscription, update card, view invoices.
export async function createStripePortalSession(payload?: { returnUrl?: string }) {
  const { data } = await api.post('/v1/payments/portal-session', payload || {})
  return data as { url: string }
}

export async function updateLeadInvoice(leadId: string, invoiceId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/invoices/${invoiceId}`, payload)
  return data
}

export async function deleteLeadInvoice(leadId: string, invoiceId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/invoices/${invoiceId}`)
  return data
}

export async function downloadLeadInvoiceDocx(leadId: string, invoiceId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/invoices/${invoiceId}/docx`, {
    responseType: 'blob'
  })
  return data
}

export async function downloadLeadInvoicePdf(leadId: string, invoiceId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/invoices/${invoiceId}/pdf`, {
    responseType: 'blob'
  })
  return data
}

export async function getLeadPayments(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/payments`)
  return data
}

export async function createLeadPayment(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/payments`, payload)
  return data
}

export async function deleteLeadPayment(leadId: string, paymentId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/payments/${paymentId}`)
  return data
}

export async function downloadLeadPaymentReceiptPdf(leadId: string, paymentId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/payments/${paymentId}/receipt/pdf`, {
    responseType: 'blob'
  })
  return data
}

export async function downloadLeadCaseFile(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/case-file`, {
    responseType: 'blob'
  })
  return data
}

export async function getLeadFinanceSummary(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/finance/summary`)
  return data
}

export async function downloadLeadFinanceDataroom(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/finance/dataroom`, {
    responseType: 'blob'
  })
  return data
}

export async function downloadLeadFinanceUnderwritingPdf(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/finance/underwriting/pdf`, {
    responseType: 'blob'
  })
  return data
}

export async function getLeadCaseShares(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/case-shares`)
  return data
}

export async function createLeadCaseShare(leadId: string, payload: {
  sharedWithAttorneyId?: string
  sharedWithFirmName?: string
  sharedWithEmail?: string
  accessLevel?: 'view' | 'edit'
  message?: string
}) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/case-shares`, payload)
  return data
}

export async function getLeadReferrals(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/referrals`)
  return data
}

export async function createLeadReferral(leadId: string, payload: {
  receivingAttorneyId?: string
  receivingFirmName?: string
  receivingEmail?: string
  feeSplitPercent?: number
  projectedRecovery?: number
  status?: string
  notes?: string
}) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/referrals`, payload)
  return data
}

export async function updateLeadReferral(leadId: string, referralId: string, payload: {
  receivingAttorneyId?: string
  receivingFirmName?: string
  receivingEmail?: string
  feeSplitPercent?: number
  projectedRecovery?: number
  status?: string
  notes?: string
}) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/referrals/${referralId}`, payload)
  return data
}

export async function getLeadCoCounselWorkflows(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/co-counsel`)
  return data
}

export async function createLeadCoCounselWorkflow(leadId: string, payload: {
  coCounselAttorneyId?: string
  coCounselFirmName?: string
  coCounselEmail?: string
  feeSplitPercent?: number
  projectedRecovery?: number
  workflowStatus?: string
  nextStep?: string
  notes?: string
}) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/co-counsel`, payload)
  return data
}

export async function updateLeadCoCounselWorkflow(leadId: string, workflowId: string, payload: {
  coCounselAttorneyId?: string
  coCounselFirmName?: string
  coCounselEmail?: string
  feeSplitPercent?: number
  projectedRecovery?: number
  workflowStatus?: string
  nextStep?: string
  notes?: string
}) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/co-counsel/${workflowId}`, payload)
  return data
}

export async function acceptCaseShare(shareId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/case-shares/${shareId}/accept`)
  return data
}

export async function declineCaseShare(shareId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/case-shares/${shareId}/decline`)
  return data
}

export async function acceptLeadReferral(referralId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/referrals/${referralId}/accept`)
  return data
}

export async function declineLeadReferral(referralId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/referrals/${referralId}/decline`)
  return data
}

// Medical provider directory (lien-based providers attorneys refer clients to)
export async function getMedicalProviderDirectory(params?: {
  specialty?: string
  city?: string
  state?: string
  acceptsLien?: boolean
  isVerified?: boolean
  page?: number
  limit?: number
}) {
  const qs = new URLSearchParams()
  if (params?.specialty) qs.append('specialty', params.specialty)
  if (params?.city) qs.append('city', params.city)
  if (params?.state) qs.append('state', params.state)
  if (params?.acceptsLien !== undefined) qs.append('acceptsLien', String(params.acceptsLien))
  if (params?.isVerified !== undefined) qs.append('isVerified', String(params.isVerified))
  if (params?.page) qs.append('page', String(params.page))
  if (params?.limit) qs.append('limit', String(params.limit))
  const query = qs.toString()
  const { data } = await api.get(`/v1/medical-providers/providers${query ? `?${query}` : ''}`)
  return data
}

/**
 * Whether attorney-to-provider referrals are turned on. Off by default while
 * referral-service certification requirements under B&P § 6155(f) are reviewed,
 * so the page explains that rather than showing an empty directory or a 403.
 */
export async function getProviderReferralConfig() {
  const { data } = await api.get('/v1/medical-providers/config')
  return data as { referralsEnabled: boolean; disabledReason: string | null }
}

export async function createProviderReferral(payload: {
  leadId: string
  providerId: string
  referralType?: string
  notes?: string
}) {
  const { data } = await api.post(`/v1/medical-providers/referrals`, payload)
  return data
}

export async function updateProviderReferral(
  referralId: string,
  payload: { status?: string; notes?: string; treatmentStartDate?: string }
) {
  const { data } = await api.put(`/v1/medical-providers/referrals/${referralId}`, payload)
  return data
}

// Treatment / diagnoses / bills ledger for a referral (treatment-on-lien workflow)
export interface TreatmentRecordInput {
  visitDate: string
  visitType?: 'initial_eval' | 'follow_up' | 'procedure' | 'imaging' | 'therapy' | 'other'
  diagnosis?: string | null
  diagnosisCode?: string | null
  billedAmount?: number | null
  status?: 'scheduled' | 'completed' | 'no_show' | 'cancelled'
  notes?: string | null
}

export async function getLeadTreatmentSummary(leadId: string) {
  const { data } = await api.get(`/v1/medical-providers/leads/${leadId}/treatment-summary`)
  return data as {
    summary: {
      totalRecords: number
      completedVisits: number
      totalBilled: number
      firstVisitDate: string | null
      lastVisitDate: string | null
    }
  }
}

export async function getReferralTreatmentRecords(referralId: string) {
  const { data } = await api.get(`/v1/medical-providers/referrals/${referralId}/treatment-records`)
  return data
}

export async function createReferralTreatmentRecord(referralId: string, payload: TreatmentRecordInput) {
  const { data } = await api.post(
    `/v1/medical-providers/referrals/${referralId}/treatment-records`,
    payload
  )
  return data
}

export async function updateTreatmentRecord(recordId: string, payload: Partial<TreatmentRecordInput>) {
  const { data } = await api.put(`/v1/medical-providers/treatment-records/${recordId}`, payload)
  return data
}

export async function deleteTreatmentRecord(recordId: string) {
  const { data } = await api.delete(`/v1/medical-providers/treatment-records/${recordId}`)
  return data
}

// Medical provider referrals + Letters of Protection (treatment-on-lien workflow)
export async function getProviderReferrals(params?: { status?: string; page?: number; limit?: number }) {
  const qs = new URLSearchParams()
  if (params?.status) qs.append('status', params.status)
  if (params?.page) qs.append('page', String(params.page))
  if (params?.limit) qs.append('limit', String(params.limit))
  const query = qs.toString()
  const { data } = await api.get(`/v1/medical-providers/referrals${query ? `?${query}` : ''}`)
  return data
}

export async function getReferralLetterOfProtection(referralId: string) {
  const { data } = await api.get(`/v1/medical-providers/referrals/${referralId}/letter-of-protection`)
  return data
}

export async function generateReferralLetterOfProtection(referralId: string, content?: string) {
  const { data } = await api.post(
    `/v1/medical-providers/referrals/${referralId}/letter-of-protection`,
    content ? { content } : {}
  )
  return data
}

export async function sendLetterOfProtection(lopId: string, recipientEmail?: string) {
  const { data } = await api.post(
    `/v1/medical-providers/letters-of-protection/${lopId}/send`,
    recipientEmail ? { recipientEmail } : {}
  )
  return data
}

export async function acceptCoCounselWorkflow(workflowId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/co-counsel/${workflowId}/accept`)
  return data
}

export async function declineCoCounselWorkflow(workflowId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/co-counsel/${workflowId}/decline`)
  return data
}

export async function getComplianceSettings() {
  const { data } = await api.get('/v1/compliance/settings')
  return data
}

export async function updateComplianceSettings(payload: {
  hipaaAligned?: boolean
  soc2Ready?: boolean
  secureApis?: boolean
  notes?: string
}) {
  const { data } = await api.post('/v1/compliance/settings', payload)
  return data
}

export async function listRetentionPolicies() {
  const { data } = await api.get('/v1/compliance/retention-policies')
  return data
}

export async function createRetentionPolicy(payload: {
  entityType: string
  retentionDays: number
  action?: 'archive' | 'delete'
  enabled?: boolean
}) {
  const { data } = await api.post('/v1/compliance/retention-policies', payload)
  return data
}

export async function listEthicalWalls(assessmentId?: string) {
  const { data } = await api.get('/v1/compliance/ethical-walls', {
    params: assessmentId ? { assessmentId } : undefined
  })
  return data
}

export async function createEthicalWall(payload: {
  assessmentId: string
  blockedAttorneyId: string
  reason?: string
}) {
  const { data } = await api.post('/v1/compliance/ethical-walls', payload)
  return data
}

export interface AuditLogEntry {
  id: string
  action: string
  entityType: string | null
  entityId: string | null
  statusCode: number | null
  ipAddress: string | null
  userAgent: string | null
  metadata: string | null
  createdAt: string
  user: { id: string; email: string; firstName: string | null; lastName: string | null } | null
  attorney: { id: string; name: string; email: string | null } | null
}

export interface AuditLogPage {
  logs: AuditLogEntry[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export async function listAuditLogs(params?: {
  limit?: number
  offset?: number
  action?: string
  entityType?: string
  search?: string
  actorId?: string
  /** ISO-8601 timestamps, inclusive. */
  from?: string
  to?: string
}) {
  const { data } = await api.get<AuditLogPage>('/v1/compliance/audit-logs', { params })
  return data
}

export interface AttorneyActivityMetrics {
  attorney: {
    attorneyId: string
    name: string
    email: string | null
    lawFirmId: string | null
    lawFirmName: string | null
    userIds: string[]
  }
  engagement: {
    lastLoginAt: string | null
    lastSeenAt: string | null
    activeDays7: number
    activeDays30: number
    activeMinutes: number
    leadsReceived: number
    leadsPending: number
    medianLeadResponseHours: number | null
    openCases: number
    staleCases: number
    overdueTasks: number
  }
  value: {
    demandsGenerated: number
    demandsSent: number
    packagesBuilt: number
    packagesEmailed: number
    tasksCompleted: number
    aiSuggestionsAccepted: number
    hoursSaved: number
  }
}

export type AttorneyTimelineKind = 'activity' | 'case_change' | 'document_access' | 'audit'

export interface AttorneyTimelineEntry {
  id: string
  at: string
  kind: AttorneyTimelineKind
  action: string
  detail: string | null
  assessmentId: string | null
}

export interface AttorneyActivityDetail extends AttorneyActivityMetrics {
  range: { from: string; to: string }
  usage: {
    screens: Array<{ key: string; count: number }>
    features: Array<{ key: string; count: number }>
    activeMinutesByDay: Array<{ day: string; minutes: number }>
  }
  timeline: { entries: AttorneyTimelineEntry[]; nextBefore: string | null }
}

export async function listAttorneyActivity(params: { from?: string; to?: string; firm?: string } = {}) {
  const { data } = await api.get<{
    range: { from: string; to: string }
    firms: Array<{ id: string; name: string }>
    attorneys: AttorneyActivityMetrics[]
  }>('/v1/admin/attorney-activity', { params })
  return data
}

export async function getAttorneyActivity(
  attorneyId: string,
  params: { from?: string; to?: string; before?: string; limit?: number; kinds?: string } = {},
) {
  const { data } = await api.get<AttorneyActivityDetail>(`/v1/admin/attorney-activity/${attorneyId}`, { params })
  return data
}

export async function downloadAttorneyActivityCsv(attorneyId: string, params: { from?: string; to?: string; kinds?: string } = {}) {
  const { data } = await api.get(`/v1/admin/attorney-activity/${attorneyId}/export.csv`, { params, responseType: 'blob' })
  return data as Blob
}

export async function getAuditLogFacets() {
  const { data } = await api.get<{
    actions: Array<{ value: string; count: number }>
    entityTypes: Array<{ value: string; count: number }>
  }>('/v1/compliance/audit-logs/facets')
  return data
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
}) {
  const { data } = await api.post('/v1/attorney-dashboard/intake/manual', payload)
  return data
}

export async function createCaseFromLead(payload: { leadId: string }) {
  const { data } = await api.post('/v1/attorney-dashboard/intake/from-lead', payload)
  return data
}

export async function cloneCaseTemplate(payload: {
  template: string
  venueState: string
  venueCounty?: string
  /** Required: the SOL clock runs from here and must not be guessed. */
  incidentDate: string
}) {
  const { data } = await api.post('/v1/attorney-dashboard/intake/clone-template', payload)
  return data
}

/** One planned case, as the dry run describes it before anything is written. */
export interface ImportPreviewRow {
  fileName: string
  externalId: string | null
  claimType: string
  venueState: string
  incidentDate: string
  plaintiffName: string
  mappedFields: string[]
}

/** What became of the claim-link invites an import was asked to send. */
export interface ImportInviteResult {
  sent: number
  noEmail: number
  alreadyInvited: number
  alreadyClaimed: number
  /** Addresses that already have a login, so there is no password to set. */
  accountExists: number
}

export interface ImportPreview {
  importId: string
  dryRun: true
  willCreateCount: number
  duplicateCount: number
  skippedCount: number
  /**
   * Rows carrying no email address. Those cases can never be claimed by the
   * client they belong to, invites aside, because the address is the only thing
   * that links a case to its owner.
   */
  noEmailCount: number
  /**
   * Rows for a client the firm already has, but a different date of loss.
   * Imported as separate matters — a returning client is not a duplicate — and
   * listed so the attorney can say otherwise before committing.
   */
  secondMatterCount: number
  secondMatterRows: ImportSecondMatterRow[]
  /**
   * Rows whose date could have been read either way round, e.g. `03/04/2026`.
   * Read as month-first. Worth checking before the commit, because afterwards
   * every SOL deadline on those cases is measured from the guess.
   */
  ambiguousDateCount: number
  ambiguousDateRows: ImportAmbiguousDateRow[]
  preview: ImportPreviewRow[]
  duplicateRows: ImportDuplicateRow[]
  skippedRows: Array<{ fileName: string; externalId: string | null; reason: string }>
  unsupportedFiles: Array<{ name: string; reason?: string }>
}

/** A row the firm already has, with why we think so. */
export interface ImportDuplicateRow {
  fileName: string
  externalId: string | null
  assessmentId: string
  reason: string
}

export interface ImportSecondMatterRow {
  fileName: string
  externalId: string | null
  assessmentId: string
  notice: string
}

export interface ImportAmbiguousDateRow {
  fileName: string
  externalId: string | null
  incidentDate: string
}

/** What the commit did. Previously untyped, so the UI guessed at these names. */
export interface ImportResult {
  importId: string
  assessmentId?: string
  assessmentIds: string[]
  createdCount: number
  /** Null when invites were not requested, as against requested and none sent. */
  invites: ImportInviteResult | null
  duplicateCount: number
  duplicateRows: ImportDuplicateRow[]
  secondMatterCount: number
  secondMatterRows: ImportSecondMatterRow[]
  ambiguousDateCount: number
  ambiguousDateRows: ImportAmbiguousDateRow[]
  skippedRows: Array<{ fileName: string; externalId: string | null; reason: string }>
  unsupportedFiles: Array<{ name: string; reason?: string }>
}

/** Columns and a few rows, as the server reads the file. */
export interface ImportFilePreview {
  fileName: string
  headers: string[]
  rows: Record<string, string>[]
  rowCount: number
  /** Why the file could not be read, in words worth showing as-is. */
  unsupportedReason: string | null
  /** Set when the file is a relational matter package rather than one row per case. */
  matterPackage: MatterPackageSummary | null
}

export type MatterRecordCounts = {
  contacts: number
  medicalVisits: number
  medicalBills: number
  billingInvoices: number
  timeEntries: number
  insurance: number
  liens: number
  expenses: number
  negotiations: number
  tasks: number
  notes: number
  timeline: number
  documents: number
}

export type MatterPackageIssue = {
  severity: 'error' | 'warning'
  table: string
  recordId: string | null
  message: string
}

export interface MatterPackageSummary {
  matterCount: number
  tablesFound: Array<{ kind: string; label: string; rows: number }>
  unrecognizedTables: string[]
  matters: Array<{ externalId: string; label: string; counts: MatterRecordCounts }>
}

export interface MatterPackagePreviewMatter {
  externalId: string
  label: string
  claimType: string
  incidentDate: string | null
  incidentDateAmbiguous: boolean
  venueState: string | null
  venueCounty: string | null
  clientName: string | null
  clientEmail: string | null
  counts: MatterRecordCounts
  issues: MatterPackageIssue[]
  importable: boolean
  existingAssessmentId: string | null
  action: 'create' | 'merge' | 'skip' | 'blocked'
}

export interface MatterImportReportRow {
  externalId: string
  label: string
  outcome: 'created' | 'merged' | 'unchanged' | 'skipped' | 'failed'
  assessmentId: string | null
  leadId?: string | null
  imported: MatterRecordCounts
  alreadyImported: number
  reconciliation?: {
    created: number
    unchanged: number
    changed: number
    missing: number
    items: Array<{
      key: string
      kind: string
      status: 'created' | 'unchanged' | 'changed' | 'missing'
      changedFields?: string[]
      relationshipChanged?: boolean
    }>
  }
  reason?: string
}

export interface MatterPackageImportResponse {
  dryRun: boolean
  source: string
  duplicateMode: 'skip' | 'merge'
  tablesFound: Array<{ kind: string; label: string; rows: number }>
  unrecognizedTables: string[]
  unreadableFiles: string[]
  issues: MatterPackageIssue[]
  matters: MatterPackagePreviewMatter[]
  skippedRecordCount: number
  importId?: string
  importStatus?: 'processing' | 'completed' | 'partial' | 'failed' | 'rolled_back'
  sourceChecksum?: string
  reconciliation?: { created: number; unchanged: number; changed: number; missing: number }
  report?: MatterImportReportRow[]
}

/** Complete matter migration: preview with `dryRun`, then commit. */
export async function importMatterPackage(payload: {
  source: string
  files: File[]
  dryRun?: boolean
  duplicateMode?: 'skip' | 'merge'
}): Promise<MatterPackageImportResponse> {
  const formData = new FormData()
  formData.append('source', payload.source)
  if (payload.dryRun) formData.append('dryRun', 'true')
  if (payload.duplicateMode) formData.append('duplicateMode', payload.duplicateMode)
  payload.files.forEach((file) => formData.append('files', file))
  const { data } = await api.post('/v1/attorney-dashboard/intake/import-matter', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data
}

export async function rollbackMatterPackageImport(importId: string): Promise<{
  importId: string
  status: 'rolled_back'
  rolledBackAt: string
}> {
  const { data } = await api.post(
    `/v1/attorney-dashboard/intake/import-matter/${encodeURIComponent(importId)}/rollback`,
  )
  return data
}

/**
 * Ask the API to read an upload so the mapping screen has columns to offer.
 *
 * The browser used to parse the file itself. That second parser refused Excel,
 * decided the format from the file extension and choked on a byte order mark,
 * so the mapping screen could reject a file the import would have accepted —
 * or map it differently. One parser, on the server, asked the same question.
 */
export async function parseImportFilePreview(files: File | File[]) {
  const selected = Array.isArray(files) ? files : [files]
  const formData = new FormData()
  selected.forEach((file) => formData.append('files', file))
  const { data } = await api.post('/v1/attorney-dashboard/intake/parse-preview', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  const parsed = (data.files as ImportFilePreview[])[0]
  return {
    fileName: parsed?.fileName ?? selected[0]?.name ?? '',
    headers: parsed?.headers ?? [],
    rows: parsed?.rows ?? [],
    unsupported: parsed?.unsupportedReason ?? undefined,
    // A group of separate Clio CSVs is relational only when considered
    // together; the server returns that collection-level detection here.
    matterPackage: (data.matterPackage as MatterPackageSummary | null) ?? parsed?.matterPackage ?? null,
  }
}

export async function importCase(payload: {
  source: string
  includeHistory?: boolean
  includeTasks?: boolean
  includeMedical?: boolean
  notes?: string
  mapping?: Record<string, string>
  files?: File[] | { name: string; size?: number }[]
  /** Report what would happen without writing. See ImportPreview. */
  dryRun?: boolean
  /** Email each imported client a link that activates their case portal. */
  sendInvites?: boolean
}) {
  const hasMapping = payload.mapping && Object.keys(payload.mapping).length > 0
  const hasBrowserFiles =
    typeof File !== 'undefined' &&
    Array.isArray(payload.files) &&
    payload.files.some((file) => file instanceof File)
  if (hasBrowserFiles) {
    const formData = new FormData()
    formData.append('source', payload.source)
    formData.append('includeHistory', String(payload.includeHistory ?? true))
    formData.append('includeTasks', String(payload.includeTasks ?? true))
    formData.append('includeMedical', String(payload.includeMedical ?? true))
    if (payload.notes) formData.append('notes', payload.notes)
    if (hasMapping) formData.append('mapping', JSON.stringify(payload.mapping))
    if (payload.dryRun) formData.append('dryRun', 'true')
    if (payload.sendInvites) formData.append('sendInvites', 'true')
    ;(payload.files as File[]).forEach((file) => formData.append('files', file))
    const { data } = await api.post('/v1/attorney-dashboard/intake/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return data
  }

  const { data } = await api.post('/v1/attorney-dashboard/intake/import', payload)
  return data
}

export async function saveSmartIntakeConfig(payload: {
  dynamicQuestionnaires: boolean
  conditionalLogic: boolean
  missingInfoDetection: boolean
  autoFollowUps: boolean
}) {
  const { data } = await api.post('/v1/attorney-dashboard/intake/smart-config', payload)
  return data
}

export async function getLeadHealth(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/health`)
  return data
}

export async function saveLeadHealth(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/health`)
  return data
}

export async function getReminderTemplates() {
  const { data } = await api.get('/v1/attorney-dashboard/templates/reminders')
  return data
}

export async function createReminderTemplate(payload: any) {
  const { data } = await api.post('/v1/attorney-dashboard/templates/reminders', payload)
  return data
}

export async function deleteReminderTemplate(templateId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/templates/reminders/${templateId}`)
  return data
}

export async function getLeadReminders(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/reminders`)
  return data
}

export async function createLeadReminder(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/reminders`, payload)
  return data
}

export async function updateLeadReminder(leadId: string, reminderId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/reminders/${reminderId}`, payload)
  return data
}

export async function deleteLeadReminder(leadId: string, reminderId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/reminders/${reminderId}`)
  return data
}

export async function processLeadReminders(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/reminders/process`)
  return data
}

export async function getHealthRules() {
  const { data } = await api.get('/v1/attorney-dashboard/health-rules')
  return data
}

export async function createHealthRule(payload: any) {
  const { data } = await api.post('/v1/attorney-dashboard/health-rules', payload)
  return data
}

export async function deleteHealthRule(ruleId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/health-rules/${ruleId}`)
  return data
}

export async function getWorkflowTemplates() {
  const { data } = await api.get('/v1/attorney-dashboard/templates/workflows')
  return data
}

export async function createWorkflowTemplate(payload: any) {
  const { data } = await api.post('/v1/attorney-dashboard/templates/workflows', payload)
  return data
}

export async function deleteWorkflowTemplate(templateId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/templates/workflows/${templateId}`)
  return data
}

export async function applyWorkflowTemplate(leadId: string, templateId: string, payload?: { baseDate?: string }) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/workflows/${templateId}/apply`, payload || {})
  return data
}

export async function getNegotiationCadenceTemplates() {
  const { data } = await api.get('/v1/attorney-dashboard/templates/negotiation-cadence')
  return data
}

export async function createNegotiationCadenceTemplate(payload: any) {
  const { data } = await api.post('/v1/attorney-dashboard/templates/negotiation-cadence', payload)
  return data
}

export async function deleteNegotiationCadenceTemplate(templateId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/templates/negotiation-cadence/${templateId}`)
  return data
}

export async function getTaskSlaTemplates() {
  const { data } = await api.get('/v1/attorney-dashboard/templates/task-sla')
  return data
}

export async function createTaskSlaTemplate(payload: any) {
  const { data } = await api.post('/v1/attorney-dashboard/templates/task-sla', payload)
  return data
}

export async function deleteTaskSlaTemplate(templateId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/templates/task-sla/${templateId}`)
  return data
}

export async function getRecurringInvoices(leadId: string) {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/recurring-invoices`)
  return data
}

export async function createRecurringInvoice(leadId: string, payload: any) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/recurring-invoices`, payload)
  return data
}

export async function updateRecurringInvoice(leadId: string, recurringId: string, payload: any) {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/recurring-invoices/${recurringId}`, payload)
  return data
}

export async function deleteRecurringInvoice(leadId: string, recurringId: string) {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/recurring-invoices/${recurringId}`)
  return data
}

export async function processRecurringInvoices(leadId: string) {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/recurring-invoices/process`)
  return data
}

export async function regenerateLeadAnalysis(assessmentId: string) {
  const { data } = await api.post(`/v1/chatgpt/analyze/${assessmentId}`)
  return data
}

// Admin API functions
export async function getAdminStats() {
  const { data } = await api.get('/v1/admin/stats')
  return data
}

export interface AdminSmsStatus {
  configured: boolean
  provider: string
  region: string
  originationNumber: string | null
}

export async function getAdminSmsStatus(): Promise<AdminSmsStatus> {
  const { data } = await api.get<AdminSmsStatus>('/v1/admin/sms/status')
  return data
}

export async function sendAdminTestSms(phone: string, message?: string): Promise<{ ok: boolean }> {
  const { data } = await api.post('/v1/admin/sms/test', { phone, message })
  return data
}

export type SystemStatusLevel = 'ok' | 'degraded' | 'down'

export interface AdminSystemStatus {
  status: SystemStatusLevel
  issues: string[]
  checkedAt: string
  readiness: {
    ok: boolean
    failed: string[]
    probes: { name: string; ok: boolean; durationMs: number; error?: string }[]
  }
  schema: {
    ok: boolean
    checkedTables: number
    missingTables: string[]
    missingColumns: { table: string; column: string }[]
    unexpectedTables: string[]
    error?: string
  }
  sweeps: {
    name: string
    label: string
    enabled: boolean
    intervalMs: number | null
    status: 'ok' | 'failed' | 'running' | 'never' | 'disabled'
    stale: boolean
    lastStartedAt: string | null
    lastFinishedAt: string | null
    lastDurationMs: number | null
    lastError: string | null
    runs: number
    failures: number
  }[]
  /**
   * Which instance runs the sweeps. The jobs run on one host only, so this is
   * usually not the host that served this request.
   */
  scheduler: {
    /** The instance that served this request. */
    instance: string
    /** The instance actually running the jobs; null if nobody is. */
    leaseHolder: string | null
    isLeader: boolean
    everAcquired: boolean
    consecutiveFailures: number
    lastError: string | null
    lastCheckedAt: string | null
    leaseTtlSeconds: number
  }
  activity: {
    lastEventAt: string | null
    eventsLastHour: number
    eventsLast24h: number
    activeUsersLast24h: number
    daily: { date: string; events: number; users: number }[]
    canary: { enabled: boolean; windowHours: number; silent: boolean }
    error?: string
  }
  runtime: {
    environment: string
    version: string | null
    commit: string | null
    buildTime: string | null
    nodeVersion: string
    startedAt: string
    uptimeSeconds: number
    database: string | null
  }
  integrations: { key: string; label: string; configured: boolean; detail: string | null }[]
  publicSite: {
    origin: string | null
    checkedAt: string
    certificate: {
      state: PublicSiteCheckState
      expiresAt: string | null
      daysRemaining: number | null
      issuer: string | null
      detail: string
    }
    robots: {
      state: PublicSiteCheckState
      crawlable: boolean | null
      expectedCrawlable: boolean
      detail: string
    }
  }
}

/** `skipped` covers local and preview stacks with no public origin to probe. */
export type PublicSiteCheckState = 'ok' | 'warn' | 'fail' | 'skipped'

export async function getAdminSystemStatus(): Promise<AdminSystemStatus> {
  const { data } = await api.get<AdminSystemStatus>('/v1/admin/system-status')
  return data
}

export interface AdminIntakeLead {
  id: string
  email: string | null
  phone: string | null
  injuryType: string | null
  venueState: string | null
  venueCounty: string | null
  currentStep: string | null
  status: 'in_progress' | 'completed'
  assessmentId: string | null
  userId: string | null
  abandonmentEmailedAt: string | null
  createdAt: string
  updatedAt: string
}

export async function getAdminIntakeLeads(params?: { status?: 'in_progress' | 'completed' | 'abandoned'; limit?: number }): Promise<AdminIntakeLead[]> {
  const { data } = await api.get('/v1/admin/intake-leads', { params })
  return Array.isArray(data?.data) ? data.data : []
}

/**
 * Suspicious intake leads as a CSV for the Google Ads agency (no contact
 * details). Fetched as a blob because the download needs the auth header.
 */
export async function downloadSuspiciousIntakeLeadsCsv(params?: { from?: string; to?: string }): Promise<{ blob: Blob; filename: string }> {
  const response = await api.get('/v1/admin/intake-leads/suspicious.csv', { params, responseType: 'blob' })
  const disposition = String(response.headers?.['content-disposition'] || '')
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || 'suspicious-leads.csv'
  return { blob: response.data as Blob, filename }
}

export async function getAdminAnalytics(days?: number) {
  const params = days ? { days } : {}
  const { data } = await api.get('/v1/admin/analytics', { params })
  return data
}

export interface AdminTrafficBreakdown {
  label: string
  sessions: number
  newUsers?: number
}

/**
 * GA4 traffic. `configured: false` is a normal state — every environment
 * without a GA4 property, which is all of them except production.
 */
export type AdminTraffic =
  // `reason` distinguishes "nobody set this up" from the two ways of setting it
  // up wrongly, so the panel can name the mistake instead of reporting a
  // generic upstream failure.
  | { configured: false; reason?: 'unset' | 'property_id_not_numeric' | 'credentials_unparseable' }
  | {
      configured: true
      periodDays: number
      /** Echoed back only when an explicit range was requested. */
      startDate?: string
      endDate?: string
      totals: {
        sessions: number
        totalUsers: number
        newUsers: number
        pageViews: number
        engagementRate: number
        averageSessionDuration: number
        bounceRate: number
      }
      byDay: { date: string; sessions: number; newUsers: number }[]
      byChannel: AdminTrafficBreakdown[]
      bySourceMedium: AdminTrafficBreakdown[]
      byCampaign: AdminTrafficBreakdown[]
      byLandingPage: AdminTrafficBreakdown[]
      byDevice: AdminTrafficBreakdown[]
      byRegion: AdminTrafficBreakdown[]
      byPage: {
        path: string
        pageViews: number
        activeUsers: number
        /**
         * GA4's average engagement time per active user. Foreground tab only,
         * so it measures attention, not elapsed time on the page.
         */
        averageEngagementSeconds: number
      }[]
      /**
       * Google Ads spend, keyed the way our own attribution names a channel
       * ("google / cpc") so the two join without a translation table. Empty
       * unless Google Ads is linked to the GA4 property — an ordinary state,
       * not an error, and one that leaves the channel table simply unpriced.
       */
      adCostBySourceMedium: AdminAdCost[]
    }

export interface AdminAdCost {
  label: string
  /** Null for spend GA4 could not attribute to a named campaign. */
  campaign: string | null
  cost: number
  sessions: number
}

/** Inclusive calendar range, `YYYY-MM-DD` on both ends. */
export type AdminTrafficRange = { startDate: string; endDate: string }

/** A trailing window of `days`, or an explicit range (up to two years). */
export async function getAdminTraffic(window: number | AdminTrafficRange = 30): Promise<AdminTraffic> {
  const params = typeof window === 'number' ? { days: window } : window
  const { data } = await api.get<AdminTraffic>('/v1/admin/traffic', { params })
  return data
}

/**
 * Intake funnel, from our own `IntakeLead.stepHistory` rather than from GA4.
 *
 * No `configured` flag, unlike traffic: this needs no third-party credentials
 * because the wizard has been recording its own steps all along.
 */
export interface AdminIntakeFunnelStep {
  step: string
  reached: number
  droppedHere: number
  dropRate: number | null
  /** Null when too few credible samples to report a timing. */
  medianSeconds: number | null
  p90Seconds: number | null
  timedSamples: number
}

export interface AdminIntakeFunnelDevice {
  device: string
  leads: number
  completedLeads: number
  /** Null when too few leads on this device to report a rate. */
  completionRate: number | null
  /** Where this device abandons most, or null when none did. */
  worstStep: { step: string; droppedHere: number } | null
}

export interface AdminIntakeFunnel {
  periodDays: number
  totalLeads: number
  completedLeads: number
  completionRate: number | null
  steps: AdminIntakeFunnelStep[]
  worstDropOff: Array<{ step: string; droppedHere: number; dropRate: number }>
  /**
   * Completion by device. Empty for windows predating the `deviceType` column,
   * which cannot be backfilled — the header it derives from is not kept.
   */
  byDevice: AdminIntakeFunnelDevice[]
  stages: AdminIntakeStageFunnel
}

export interface AdminIntakeFunnelStage {
  key: 'started' | 'injuries' | 'review' | 'submitted' | 'qualified'
  label: string
  count: number
  /** Share of the previous stage that reached this one; null for the first. */
  fromPrevious: number | null
  abandoned: number
}

export interface AdminIntakeStageBreakdown {
  group: string
  started: number
  stages: AdminIntakeFunnelStage[]
}

export interface AdminIntakeStageFunnel {
  stages: AdminIntakeFunnelStage[]
  byEntry: AdminIntakeStageBreakdown[]
  byDevice: AdminIntakeStageBreakdown[]
  /** Leads with no recorded visit (resumed drafts, or from before visits were recorded). */
  unlinkedLeads: number
}

export async function getAdminIntakeFunnel(days = 30): Promise<AdminIntakeFunnel> {
  const { data } = await api.get<AdminIntakeFunnel>('/v1/admin/intake-funnel', { params: { days } })
  return data
}

export interface AdminAdsConversionRow {
  assessmentId: string
  claimType: string | null
  venueState: string | null
  gclid: string
  value: number | null
  currencyCode: string
  convertedAt: string
  uploadedAt: string | null
  /** 'uploaded' | 'pending' | 'skipped' | 'failed' | 'exhausted' */
  status: string
  attempts: number
  lastError: string | null
}

export interface AdminAdsConversionKind {
  /** 'submitted' is the Primary conversion; 'qualified' and 'retained' are quality signals. */
  kind: 'submitted' | 'qualified' | 'retained'
  /** Credentials plus this action's own id are set, so it uploads. */
  configured: boolean
  counts: AdminAdsConversions['counts']
}

export interface AdminAdsConversions {
  configured: boolean
  byKind: AdminAdsConversionKind[]
  periodDays: number
  clickWindowDays: number
  maxAttempts: number
  counts: {
    uploaded: number
    pending: number
    skipped: number
    failed: number
    /** Pending rows that are out of retries and will not be picked up again. */
    exhausted: number
  }
  uploadedValue: number
  recent: AdminAdsConversionRow[]
}

export async function getAdminAdsConversions(days = 30): Promise<AdminAdsConversions> {
  const { data } = await api.get<AdminAdsConversions>('/v1/admin/ads-conversions', { params: { days } })
  return data
}

export interface AdminRoutingFeedbackSummary {
  periodDays: number
  totals: {
    decisionMemories: number
    outcomesRecorded: number
    overrides: number
    overrideRate: number
    averageRecommendedConfidence: number
  }
  recommendations: Record<string, number>
  attorneyDecisions: Record<string, number>
  outcomes: Record<string, number>
  analyticsByEvent: Record<string, number>
}

export interface AdminRoutingFeedbackCandidate {
  id: string
  leadId: string
  assessmentId: string
  attorney?: { id: string; name?: string; email?: string }
  assessment?: { id: string; claimType?: string; venueState?: string; venueCounty?: string | null }
  lead?: { id: string; status?: string; lifecycleState?: string; score?: number | null }
  recommendation: {
    decision?: string
    confidence?: number
    rationale?: string | null
    data?: Record<string, unknown> | null
  }
  actualDecision?: string | null
  attorneyRationale?: string | null
  override?: boolean
  outcomeStatus?: string | null
  outcomeNotes?: string | null
  decisionAt?: string | null
  outcomeAt?: string | null
  createdAt?: string
}

export interface AdminRoutingFeedbackExport {
  count: number
  exportedAt: string
  records: Array<Record<string, unknown>>
}

export async function getAdminRoutingFeedbackSummary(days = 30) {
  const { data } = await api.get<AdminRoutingFeedbackSummary>('/v1/admin/routing-feedback/summary', {
    params: { days },
  })
  return data
}

export async function getAdminRoutingFeedbackCandidates(params?: {
  limit?: number
  overrideOnly?: boolean
  outcomeStatus?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit) search.append('limit', String(params.limit))
  if (params?.overrideOnly) search.append('overrideOnly', 'true')
  if (params?.outcomeStatus) search.append('outcomeStatus', params.outcomeStatus)
  const { data } = await api.get<{ candidates: AdminRoutingFeedbackCandidate[] }>(
    `/v1/admin/routing-feedback/candidates?${search.toString()}`
  )
  return data
}

export async function getAdminRoutingFeedbackExport(params?: {
  limit?: number
  withOutcomeOnly?: boolean
}) {
  const search = new URLSearchParams()
  if (params?.limit) search.append('limit', String(params.limit))
  if (params?.withOutcomeOnly === false) search.append('withOutcomeOnly', 'false')
  const { data } = await api.get<AdminRoutingFeedbackExport>(
    `/v1/admin/routing-feedback/export?${search.toString()}`
  )
  return data
}

export async function createAdminRoutingRetrainingRequest(payload: {
  notes: string
  filters?: Record<string, unknown>
  sampleSize?: number
}) {
  const { data } = await api.post('/v1/admin/routing-feedback/retraining-request', payload)
  return data
}

export interface MatchingRulesConfig {
  routingEnabled: boolean
  maxAttorneysWave1: number
  maxAttorneysWave2: number
  maxAttorneysWave3: number
  defaultAttorneyResponseDeadlineMinutes: number
  defaultAttorneyResponseDeadlineHours?: number
  /** @deprecated Wave 1 escalates on the attorney response deadline. */
  wave1WaitHours?: number
  wave2WaitHours: number
  wave3WaitHours: number
  preRoutingGateMode: 'conservative' | 'balanced' | 'growth' | 'custom'
  gateFailureAction: 'manual_review' | 'needs_more_info' | 'not_routable_yet'
  minCaseScore: number
  minEvidenceScore: number
  supportedJurisdictions: string[]
  supportedClaimTypes: string[]
  claimTypeGateOverrides: Array<{
    claimType: string
    minCaseScore?: number
    minEvidenceScore?: number
    action?: 'manual_review' | 'needs_more_info' | 'not_routable_yet'
  }>
  stateGateOverrides: Array<{
    state: string
    minCaseScore?: number
    minEvidenceScore?: number
    action?: 'manual_review' | 'needs_more_info' | 'not_routable_yet'
  }>
  jurisdictionGateOverrides: Array<{
    state: string
    jurisdiction: string
    minCaseScore?: number
    minEvidenceScore?: number
    action?: 'manual_review' | 'needs_more_info' | 'not_routable_yet'
  }>
  minValueThreshold: number
  geographicExpansionRadiusMiles: number
  routingFeePaymentsEnabled: boolean
  // One flat fee for every accepted case. Deliberately a single number rather
  // than a per-claim-type schedule so the fee cannot vary with case value.
  caseRoutingFeeCents: number
  jurisdiction_fit: number
  case_type_fit: number
  economic_fit: number
  response_score: number
  conversion_score: number
  capacity_score: number
  plaintiff_fit: number
  strategic_priority: number
  qualityGateMaxResponseHours: number
  qualityGateHotCaseMaxResponseHours: number
  qualityGateHotCaseViabilityThreshold: number
  qualityGateMinContactRate: number
  qualityGateMaxComplaintRate: number
  qualityGateMaxCherryPickingScore: number
}

export async function getAdminMatchingRules() {
  const { data } = await api.get<MatchingRulesConfig>('/v1/admin/matching-rules')
  return data
}

export async function saveAdminMatchingRules(config: Partial<MatchingRulesConfig>) {
  const { data } = await api.put<MatchingRulesConfig>('/v1/admin/matching-rules', config)
  return data
}

export async function getAdminHeuristics() {
  const { data } = await api.get<HeuristicsConfig>('/v1/admin/heuristics')
  return data
}

export async function saveAdminHeuristics(config: Partial<HeuristicsConfig>) {
  const { data } = await api.put<HeuristicsConfig>('/v1/admin/heuristics', config)
  return data
}

export async function getHeuristics() {
  const { data } = await api.get<HeuristicsConfig>('/v1/heuristics')
  return data
}

export async function getAdminNotificationTiming() {
  const { data } = await api.get<NotificationTimingConfig>('/v1/admin/notification-timing')
  return data
}

export async function saveAdminNotificationTiming(config: Partial<NotificationTimingConfig>) {
  const { data } = await api.put<NotificationTimingConfig>('/v1/admin/notification-timing', config)
  return data
}

export async function getAdminFieldMappings() {
  const { data } = await api.get<FieldMappingsConfig>('/v1/admin/field-mappings')
  return data
}

export async function saveAdminFieldMappings(config: FieldMappingsConfig) {
  const { data } = await api.put<FieldMappingsConfig>('/v1/admin/field-mappings', config)
  return data
}

export async function getAdminManualReviewQueue() {
  const { data } = await api.get('/v1/admin/manual-review')
  return data
}

/**
 * `override` releases a case while routing is paused platform-wide. Without it
 * a release that cannot route answers 409 and leaves the case in the queue,
 * so the button stays usable rather than spending the case's one pending state.
 */
export async function manualReviewAction(
  caseId: string,
  action: 'release' | 'reject' | 'request_info' | 'compliance',
  note?: string,
  options: { override?: boolean } = {},
) {
  const { data } = await api.post(`/v1/admin/manual-review/${caseId}/action`, {
    action,
    note,
    override: options.override === true,
  })
  return data
}

/** Offer the case to the next attorney the plaintiff chose that has not had it. */
export async function routeCaseToPlaintiffChoice(caseId: string, options: { override?: boolean } = {}) {
  const { data } = await api.post(`/v1/admin/cases/${caseId}/route-plaintiff-choice`, {
    override: options.override === true,
  })
  return data as { ok: true; mode: string; attorneyId: string | null }
}

export async function holdCaseForManualReview(caseId: string, reason: string, note?: string) {
  const { data } = await api.post(`/v1/admin/manual-review/${caseId}/hold`, { reason, note })
  return data
}

export async function getAdminRoutingQueue() {
  const { data } = await api.get('/v1/admin/routing-queue')
  return data
}

export type AdminCaseFlowStage = {
  key: string
  label: string
  count: number
  stuckCount: number
}

export type AdminCaseFlowCase = {
  id: string
  referenceCode: string | null
  plaintiffName: string | null
  claimType: string | null
  venueState: string | null
  valueEstimate: number | null
  stage: string
  stageLabel: string
  enteredStageAt: string | null
  ageHours: number | null
  ageLabel: string
  stuck: boolean
  stuckReason: string | null
  waveNumber: number | null
  assignedAttorneyName: string | null
  latestIntro: { name: string; status: string; waveNumber: number | null } | null
  manualReviewReason: string | null
}

export type AdminCaseFlowSort = 'age' | 'value' | 'plaintiff' | 'stage'

export type AdminCaseFlowParams = {
  stage?: string | null
  stuckOnly?: boolean
  /** Matches plaintiff name, reference code, claim type, venue or attorney. */
  search?: string
  sort?: AdminCaseFlowSort
  direction?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

export async function getAdminCaseFlow(params: AdminCaseFlowParams = {}) {
  const search = new URLSearchParams()
  if (params.stage) search.append('stage', params.stage)
  if (params.stuckOnly) search.append('stuckOnly', 'true')
  if (params.search) search.append('search', params.search)
  if (params.sort) search.append('sort', params.sort)
  if (params.direction) search.append('direction', params.direction)
  if (params.limit != null) search.append('limit', String(params.limit))
  if (params.offset != null) search.append('offset', String(params.offset))
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/case-flow${qs ? `?${qs}` : ''}`)
  return data as {
    stages: AdminCaseFlowStage[]
    cases: AdminCaseFlowCase[]
    meta: {
      totalCases: number
      stuckCases: number
      /** Rows matching the active filters — the number the pager counts against. */
      filteredCases: number
      limit: number
      offset: number
      /** True when the pipeline exceeded the server's scan ceiling. */
      truncated: boolean
      responseDeadlineMinutes: number
      generatedAt: string
    }
  }
}

export async function getAdminCaseDetail(caseId: string) {
  const { data } = await api.get(`/v1/admin/cases/${caseId}`)
  return data
}

export async function getAdminAttorneyDetail(attorneyId: string) {
  const { data } = await api.get(`/v1/admin/attorneys/${attorneyId}`)
  return data
}

export async function getAllAdminCases(
  paramsOrStatus?: {
    status?: string
    claimType?: string
    state?: string
    county?: string
    routingStatus?: string
    /** ISO-8601 day or use `createdToday` for server-local midnight filter */
    createdToday?: boolean
    /** Matches case ID, claim type, venue, or plaintiff name/email. */
    search?: string
    limit?: number
    offset?: number
  } | string
) {
  let search = new URLSearchParams()
  if (typeof paramsOrStatus === 'string') {
    if (paramsOrStatus) search.append('status', paramsOrStatus)
  } else if (paramsOrStatus) {
    search = adminCaseFilterParams(paramsOrStatus)
    if (paramsOrStatus.limit != null) search.append('limit', paramsOrStatus.limit.toString())
    // `!= null`, not truthiness: offset 0 is the first page and must be sent.
    if (paramsOrStatus.offset != null) search.append('offset', paramsOrStatus.offset.toString())
  }

  const { data } = await api.get(`/v1/admin/cases/all?${search.toString()}`)
  return data
}

type AdminCaseFilters = {
  status?: string
  claimType?: string
  state?: string
  county?: string
  routingStatus?: string
  createdToday?: boolean
  search?: string
}

function adminCaseFilterParams(filters: AdminCaseFilters) {
  const search = new URLSearchParams()
  if (filters.status) search.append('status', filters.status)
  if (filters.claimType) search.append('claimType', filters.claimType)
  if (filters.state) search.append('state', filters.state)
  if (filters.county) search.append('county', filters.county)
  if (filters.routingStatus) search.append('routingStatus', filters.routingStatus)
  if (filters.search) search.append('search', filters.search)
  if (filters.createdToday) {
    search.append('createdToday', '1')
    // Also send the caller's local start-of-day so "today" matches the admin's
    // calendar day rather than the server's timezone (which is typically UTC) — CP-324.
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    search.append('createdAfter', dayStart.toISOString())
  }
  return search
}

/** Every case matching the filters (not just the loaded page) as an .xlsx download. */
export async function downloadAdminCasesExcel(filters: AdminCaseFilters, fileName: string) {
  try {
    const { data } = await api.get<Blob>(`/v1/admin/cases/export?${adminCaseFilterParams(filters).toString()}`, {
      responseType: 'blob',
    })
    const url = URL.createObjectURL(data)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  } catch (err: any) {
    // Errors arrive as a Blob because of responseType; surface the JSON message.
    const blob = err?.response?.data
    if (blob instanceof Blob) {
      try {
        const parsed = JSON.parse(await blob.text())
        if (parsed?.error) err.response.data = parsed
      } catch {
        // leave as-is
      }
    }
    throw err
  }
}

// Bulk route cases to attorney (pass attorneyId or attorneyEmail)
export async function bulkRouteCases(
  caseIds: string[],
  attorneyIdOrEmail?: string,
  message?: string,
  options?: { skipEligibilityCheck?: boolean; autoRoute?: boolean; inviteIfMissing?: boolean }
) {
  const isEmail = attorneyIdOrEmail?.includes('@')
  const payload: Record<string, unknown> = {
    caseIds,
    message,
    skipEligibilityCheck: options?.skipEligibilityCheck,
    autoRoute: options?.autoRoute,
    inviteIfMissing: options?.inviteIfMissing,
  }
  if (isEmail) {
    payload.attorneyEmail = attorneyIdOrEmail
  } else if (attorneyIdOrEmail) {
    payload.attorneyId = attorneyIdOrEmail
  }
  const { data } = await api.post('/v1/admin/cases/route', payload)
  return data
}

/**
 * Get attorneys for routing or for the admin list.
 *
 * Passing `limit` switches the endpoint into paginated mode and adds
 * `total`/`hasMore` to the response. Callers that populate a routing dropdown
 * should omit it so they still receive every candidate.
 */
export async function getAdminAttorneys(params?: {
  limit?: number
  offset?: number
  search?: string
  /** 'active' (default) | 'inactive' | 'all' | 'verified' | 'unverified' */
  status?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.search) search.append('search', params.search)
  if (params?.status) search.append('status', params.status)
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/attorneys${qs ? `?${qs}` : ''}`)
  return data
}

export type AdminCaseResult = {
  id: string
  attorneyId: string
  attorneyName: string | null
  attorneyEmail: string | null
  firmName: string | null
  caseType: string
  resultType: 'settlement' | 'verdict'
  settlementAmount: number
  caseDescription: string | null
  date: string | null
  venue: string | null
  caseNumber: string | null
  documentUrl: string | null
  documentName: string | null
  status: 'pending' | 'verified' | 'rejected'
  reviewNote: string | null
  reviewedAt: string | null
  reviewedBy: string | null
  submittedAt: string
}

export async function getAdminCaseResults(params?: {
  limit?: number
  offset?: number
  search?: string
  /** 'pending' (default) | 'verified' | 'rejected' | 'all' */
  status?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.search) search.append('search', params.search)
  if (params?.status) search.append('status', params.status)
  const qs = search.toString()
  const { data } = await api.get<{
    success: boolean
    data: AdminCaseResult[]
    pendingCount: number
    total: number
    limit: number
    offset: number
    hasMore: boolean
  }>(`/v1/admin/case-results${qs ? `?${qs}` : ''}`)
  return data
}

/** A rejection requires a note; the API rejects the request without one. */
export async function reviewAdminCaseResult(
  id: string,
  action: 'verify' | 'reject',
  note?: string,
) {
  const { data } = await api.patch<{ success: boolean; caseResult: AdminCaseResult }>(
    `/v1/admin/case-results/${id}/review`,
    { action, note },
  )
  return data
}

export type AdminCaseOutcome = {
  id: string
  assessmentId: string
  caseName: string | null
  claimType: string | null
  outcomeType: 'settlement' | 'verdict' | 'dismissed' | 'withdrawn'
  grossAmount: number | null
  netToClient: number | null
  resolvedAt: string | null
  source: 'manual' | 'attorney_reported' | 'docket_import' | 'cms_import'
  sourceReference: string | null
  verificationStatus: 'pending' | 'verified' | 'rejected'
  verificationProvenance: Record<string, unknown> | null
  evidenceMetadata: unknown
  verificationNote: string | null
  verifiedAt: string | null
  notes: string | null
  submittedAt: string
}

export async function getAdminCaseOutcomes(params?: {
  limit?: number
  offset?: number
  status?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.status) search.append('status', params.status)
  const { data } = await api.get<{
    data: AdminCaseOutcome[]
    pendingCount: number
    total: number
  }>(`/v1/admin/case-outcomes?${search.toString()}`)
  return data
}

export async function reviewAdminCaseOutcome(
  id: string,
  action: 'verify' | 'reject',
  note?: string,
) {
  const { data } = await api.patch(`/v1/admin/case-outcomes/${id}/review`, { action, note })
  return data as { success: boolean; outcome: AdminCaseOutcome }
}

export async function updateAdminAttorneyStatus(
  attorneyId: string,
  isActive: boolean,
  reason?: string
) {
  const { data } = await api.patch(`/v1/admin/attorneys/${attorneyId}/status`, { isActive, reason })
  return data
}

export async function updateAdminAttorneyVerification(
  attorneyId: string,
  isVerified: boolean,
  reason?: string
) {
  const { data } = await api.patch(`/v1/admin/attorneys/${attorneyId}/verification`, {
    isVerified,
    reason,
  })
  return data
}

export async function getAdminAttorneyRecommendations(caseId: string, limit = 5) {
  const { data } = await api.get(`/v1/admin/cases/${caseId}/recommendations?limit=${limit}`)
  return data
}

export async function runAdminRouteEngine(caseId: string, payload?: {
  maxAttorneysPerWave?: number
  skipPreRoutingGate?: boolean
  dryRun?: boolean
}) {
  const { data } = await api.post(`/v1/admin/cases/${caseId}/route-engine`, payload || {})
  return data
}

// Diagnostic: verify routing state for a case (admin debugging)
export async function getAdminCaseRoutingState(caseId: string, attorneyEmail?: string) {
  const params = attorneyEmail ? `?attorneyEmail=${encodeURIComponent(attorneyEmail)}` : ''
  const { data } = await api.get(`/v1/admin/cases/${caseId}/routing-state${params}`)
  return data
}

/** Debug why routed cases don't show on attorney dashboard. Call with attorney email, e.g. aaron.gomez31@lawfirm.com */
export async function getAdminAttorneyDebug(email: string) {
  const { data } = await api.get(`/v1/admin/attorney-debug?email=${encodeURIComponent(email)}`)
  return data
}

export async function getAdminUsers(params?: {
  limit?: number
  offset?: number
  search?: string
  role?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.search) search.append('search', params.search)
  if (params?.role) search.append('role', params.role)
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/users${qs ? `?${qs}` : ''}`)
  return data
}

export async function updateAdminUserRole(userId: string, role: string, capabilities?: string[]) {
  const { data } = await api.patch(`/v1/admin/users/${userId}/role`, {
    role,
    ...(capabilities ? { capabilities } : {}),
  })
  return data
}

export async function updateAdminUserCapabilities(userId: string, capabilities: string[]) {
  const { data } = await api.patch(`/v1/admin/users/${userId}/capabilities`, { capabilities })
  return data
}

/**
 * Create an internal account. No password is sent: the API emails the new user
 * a link to set their own. `inviteSent` reports whether that email actually
 * went out — the account exists either way.
 */
export async function createAdminUser(input: {
  email: string
  firstName: string
  lastName: string
  role: 'staff' | 'admin' | 'specialist'
  capabilities?: string[]
}) {
  const { data } = await api.post('/v1/admin/users', input)
  return data
}

export async function updateAdminUserStatus(userId: string, isActive: boolean) {
  const { data } = await api.patch(`/v1/admin/users/${userId}/status`, { isActive })
  return data
}

/* -------------------------------------------------------------------------- */
/* Case Assistance — the specialist queue and workspace                        */
/* -------------------------------------------------------------------------- */

export type AssistanceStatus =
  | 'new_submission'
  | 'in_progress'
  | 'document_requested'
  | 'document_submitted'
  | 'ready_for_attorney_review'
  | 'denied'
  | 'call_not_accepted'

/** Where the case sits overall. Only `assistance` is a specialist-owned phase. */
export type AssistancePhase = 'assistance' | 'routing' | 'engaged' | 'closed'

export interface AssistanceQueueRow {
  id: string
  assessmentId: string
  caseName: string
  plaintiffName: string | null
  referenceCode: string | null
  claimType: string
  city: string | null
  venueCounty: string | null
  email: string | null
  phone: string | null
  preferredLanguage: string | null
  status: AssistanceStatus
  priority: 'low' | 'normal' | 'high'
  nextAction: string | null
  assignedSpecialist: { id: string; name: string } | null
  assignedAt: string | null
  reviewDueAt: string | null
  isOverdue: boolean
  lastContactAt: string | null
  firstContactAt: string | null
  createdAt: string
  manualReviewStatus: string | null
  manualReviewReason: string | null
  phase: AssistancePhase
}

export interface AssistanceReadinessFactor {
  key: string
  label: string
  points: number
  max: number
  /** Whether the points came from an uploaded document or from what the client told us. */
  basis: 'documented' | 'self_reported' | 'missing'
  hint?: string
}

export interface AssistanceInteraction {
  id: string
  channel: string
  direction: string
  outcome: string | null
  notes: string | null
  specialistName: string | null
  occurredAt: string
}

/**
 * One item the file is missing. `category` is the domain it belongs to
 * (liability | medical | damages | insurance | evidence | case_strategy) and is
 * what the completeness bars group on.
 *
 * Resolved gaps stay in the list rather than disappearing, so the set doubles as
 * a checklist: `resolved` marks the ones already crossed off.
 */
export interface AssistanceGap {
  key: string
  label: string
  category: string
  severity: number
  valueImpact: string
  rationale: string
  requestedDoc?: string
  resolved?: boolean
  /** How the gap can be closed, e.g. request_from_client, generate_doc_request. */
  actions?: string[]
  /** Who recorded the answer that closed it. */
  resolvedByName?: string | null
  /**
   * Fact paths a recorded answer can write to close this gap, resolved by the
   * server. Empty means asking cannot close it — the remedy is a document or a
   * change to a structured record — so do not offer to record an answer.
   */
  factPaths?: string[]
}

export interface AssistanceQuestion {
  id: string
  section: string
  text: string
  whyAsked: string
  valueImpact: string
  source: string
  /** Imperative form for someone reading this on a call. Falls back to `text`. */
  askInstruction?: string
  /** Gap keys this question closes when answered. */
  gapKeys?: string[]
  confidence?: number
}

/**
 * Whose cases, and opened when. Shared by the queue and the counts strip so the
 * numbers above the table always describe the rows in it.
 */
// A type alias rather than an interface on purpose: only anonymous object types
// get the implicit index signature that the client's `params` record requires.
export type AssistanceScope = {
  /** A specialist or admin id, `'unassigned'`, or omitted for everyone. */
  assignee?: string
  /** `YYYY-MM-DD`; inclusive of the whole `to` day. */
  from?: string
  to?: string
}

export async function getAssistanceQueue(
  params: AssistanceScope & {
    tab?: 'mine' | 'unassigned' | 'all'
    status?: string
    priority?: string
    search?: string
    sort?: string
    limit?: number
    offset?: number
  },
) {
  const { data } = await api.get('/v1/case-assistance/queue', { params })
  return data as {
    data: AssistanceQueueRow[]
    total: number
    limit: number
    offset: number
    hasMore: boolean
  }
}

export async function getAssistanceNewArrivals(since?: string | null) {
  const { data } = await api.get('/v1/case-assistance/new-arrivals', { params: since ? { since } : {} })
  return data as {
    serverTime: string
    total: number
    data: Array<AssistanceQueueRow & { assignedToMe: boolean }>
  }
}

export async function getAssistanceCounts(params: AssistanceScope = {}) {
  const { data } = await api.get('/v1/case-assistance/counts', { params })
  return data as {
    counts: {
      mine: number
      /** Every workflow status, including the ones nobody is currently in. */
      byStatus: Record<AssistanceStatus, number>
    }
    isManager: boolean
  }
}

export async function getAssistanceManagerOverview() {
  const { data } = await api.get('/v1/case-assistance/manager/overview')
  return data as {
    byStatus: Record<string, number>
    unassigned: number
    specialists: {
      id: string
      name: string
      active: number
      needsContact: number
      overdue: number
      isAdmin?: boolean
    }[]
  }
}

/** Everyone a case can be assigned to — specialists first, then admins. */
export async function getAssistanceSpecialists() {
  const { data } = await api.get('/v1/case-assistance/specialists')
  return data as { data: { id: string; name: string; email: string; role?: string }[] }
}

/** A file on the case, as the specialist workbench lists it. */
export interface AssistanceDocument {
  id: string
  name: string
  category: string | null
  /** Curated name for the category, matching what was requested. */
  categoryLabel: string | null
  mimetype: string | null
  size: number | null
  /** Stored path, e.g. `/uploads/evidence/…`; fetched as an authenticated blob. */
  fileUrl: string
  uploadedAt: string
  /** `claimant` unless someone added it on their behalf. */
  source: string
}

export async function getAssistanceCase(id: string) {
  const { data } = await api.get(`/v1/case-assistance/${id}`)
  return data as {
    assistance: AssistanceQueueRow
    contact: { email: string | null; phone: string | null; city: string | null; preferredLanguage: string | null }
    readiness: {
      score: number
      factors: AssistanceReadinessFactor[]
      strengths: string[]
      weaknesses: string[]
      missingDocs: { key: string; label: string; priority: string }[]
      treatmentGaps: { startDate: string; endDate: string; gapDays: number }[]
    } | null
    summary: Record<string, any>
    interactions: AssistanceInteraction[]
    /** Every document ask sent from the workspace, one row per document. */
    documentRequest: AssistanceDocumentRequest | null
    documents: AssistanceDocument[]
  }
}

export interface AssistanceDocumentRequest {
  requestedBy: string | null
  lastAskedAt: string
  status: 'pending' | 'partial' | 'completed'
  items: {
    key: string
    label: string
    received: boolean
    uploadedCount: number
    askCount: number
    lastAskedAt: string
  }[]
}

/** A ranked next action. `priority` is critical | high | medium | low. */
export interface AssistanceCoachInsight {
  key: string
  title: string
  priority: string
  why: string
  impact: string
  /** GapCategory, plus 'deadline' and 'strategy'. */
  category?: string
  priorityScore?: number
  valueImpact?: string
  actions?: string[]
}

export async function getAssistanceAi(id: string) {
  const { data } = await api.get(`/v1/case-assistance/${id}/ai`)
  return data as {
    generatedAt: string
    summary: Record<string, any>
    known: { key: string; label: string; value: string; detail?: string }[]
    gaps: { highPriority: AssistanceGap[]; recommended: AssistanceGap[]; resolved: AssistanceGap[] }
    questions: AssistanceQuestion[]
    questionSource: string
    coach: {
      headline: string
      insights: AssistanceCoachInsight[]
    } | null
  }
}

export async function updateAssistanceCase(
  id: string,
  input: {
    status?: AssistanceStatus
    priority?: 'low' | 'normal' | 'high'
    nextAction?: string | null
    assignedSpecialistId?: string | null
  },
) {
  const { data } = await api.patch(`/v1/case-assistance/${id}`, input)
  return data as { assistance: AssistanceQueueRow | null }
}

/**
 * Why a released case did or did not reach an attorney.
 *
 * Five outcomes rather than a boolean because the remedy differs: the
 * kill-switch needs an admin, a gate hold needs the case looked at, and no
 * match may simply be a venue no firm covers yet.
 */
export type ReleaseForRoutingOutcome =
  | 'routed'
  | 'already_engaged'
  | 'routing_disabled'
  | 'held_for_review'
  | 'no_match'
  | 'awaiting_plaintiff_approval'

export interface ReleaseForRoutingResult {
  outcome: ReleaseForRoutingOutcome
  routedCount: number
  reason: string | null
  /**
   * Whether this caller may retry past the platform-wide routing pause.
   * Decided by the API, which knows their role; the workbench does not.
   */
  canOverride?: boolean
}

/**
 * Hand one case to the routing engine now and wait for the verdict.
 *
 * Marking a case Ready for Attorney already starts this, but does so
 * fire-and-forget so the status save cannot be held up or failed by routing —
 * which also makes it silent. This is the same handover, reported.
 *
 * `override` releases this one case even while routing is paused platform-wide.
 * Admins only, enforced by the API. It lifts the pause and nothing else — the
 * plaintiff's disclosure authorization and chosen attorney order still decide
 * where the case may go.
 */
export async function releaseCaseForRouting(id: string, options: { override?: boolean } = {}) {
  const { data } = await api.post(`/v1/case-assistance/${id}/release-for-routing`, {
    override: options.override === true,
  })
  return data as ReleaseForRoutingResult
}

export async function logAssistanceInteraction(
  id: string,
  input: {
    channel: 'call' | 'sms' | 'email' | 'in_app' | 'other'
    direction?: 'outbound' | 'inbound'
    outcome?: string
    notes?: string
    occurredAt?: string
    status?: AssistanceStatus
    nextAction?: string
  },
) {
  const { data } = await api.post(`/v1/case-assistance/${id}/interactions`, input)
  return data as { interaction: AssistanceInteraction }
}

export async function getAssistanceTimeline(id: string) {
  const { data } = await api.get(`/v1/case-assistance/${id}/timeline`)
  return data as {
    data: Array<
      | ({ kind: 'interaction'; at: string } & AssistanceInteraction)
      | { kind: 'notification'; at: string; id: string; channel: string; eventType: string; subject: string | null; status: string }
    >
  }
}

export async function sendAssistanceDocumentRequest(id: string, input: { docs: string[]; message?: string }) {
  const { data } = await api.post(`/v1/case-assistance/${id}/document-request`, input)
  return data as { docs: string[]; uploadLink: string }
}

/**
 * A phrase the UPL guard refused to send, with what to say instead.
 *
 * Returned on a 422 with `code: 'UPL_BOUNDARY'`. Specialists are not lawyers,
 * so the server blocks claimant-facing prose that reads as legal advice; the
 * matched phrases come back so the draft can be corrected rather than guessed
 * at.
 */
export interface UplViolation {
  category: string
  matched: string
  guidance: string
}

export async function sendAssistanceEmail(id: string, input: { subject: string; body: string }) {
  const { data } = await api.post(`/v1/case-assistance/${id}/email`, input)
  return data as { interaction: AssistanceInteraction }
}

export interface AssistanceProposableField {
  path: string
  label: string
  type: 'string' | 'number' | 'boolean'
  /** What the claimant has on file now. Null when they never answered. */
  currentValue: string | null
}

export interface AssistancePendingProposal {
  id: string
  path: string | null
  label: string
  currentValue: string | null
  proposedValue: string | null
  createdAt: string
}

export async function getAssistanceProposals(id: string) {
  const { data } = await api.get(`/v1/case-assistance/${id}/proposals`)
  return data as { fields: AssistanceProposableField[]; pending: AssistancePendingProposal[] }
}

/**
 * Record an answer taken on a call. This does not change the case: the claimant
 * confirms it first.
 */
export async function proposeAssistanceValue(id: string, input: { path: string; value: string | null }) {
  const { data } = await api.post(`/v1/case-assistance/${id}/proposals`, input)
  return data as { proposal: { id: string; field: string; currentValue: string | null; proposedValue: string | null } }
}

export type AdminPaymentOutcome =
  | 'collected'
  | 'pending'
  | 'abandoned'
  | 'subscription'
  | 'waived'
  | 'other'

export interface AdminPayment {
  id: string
  type: string
  amount: number | null
  currency: string
  status: string
  outcome: AdminPaymentOutcome
  stripeCheckoutSessionId: string | null
  stripePaymentIntentId: string | null
  createdAt: string
  attorney: { id: string; name: string | null; email: string | null; firmName: string | null } | null
}

export async function getAdminPayments(params?: {
  limit?: number
  offset?: number
  search?: string
  type?: string
  status?: string
  outcome?: string
  from?: string
  to?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.search) search.append('search', params.search)
  if (params?.type) search.append('type', params.type)
  if (params?.status) search.append('status', params.status)
  if (params?.outcome) search.append('outcome', params.outcome)
  if (params?.from) search.append('from', params.from)
  if (params?.to) search.append('to', params.to)
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/payments${qs ? `?${qs}` : ''}`)
  return data
}

/** Ask Stripe about rows still reading as unsettled and correct any drift. */
export async function reconcileAdminPayments() {
  const { data } = await api.post('/v1/admin/payments/reconcile')
  return data
}

export type AdminQualityDispute = LeadQualityDispute & {
  reporter: { id: string; name: string | null; email: string | null; lawFirm?: { name: string } | null } | null
  sla: { terminal: boolean; breached: boolean; overdue: boolean }
}

export async function getAdminQualityDisputes(status?: string) {
  const { data } = await api.get('/v1/admin/quality-disputes', { params: status ? { status } : undefined })
  return data as { success: true; data: AdminQualityDispute[] }
}

export async function resolveAdminQualityDispute(
  reportId: string,
  input: { resolution: 'refund' | 'credit' | 'deny'; notes: string },
) {
  const { data } = await api.post(`/v1/admin/quality-disputes/${reportId}/resolve`, input)
  return data as { success: true; data: AdminQualityDispute; idempotent: boolean }
}

export type PilotRevenueReport = {
  gross: number
  refunds: number
  net: number
  skipped: number
  paidCount: number
  repeatAttorneys: number
  repeatRate: number
  cohorts: Array<{
    cohort: string
    gross: number
    refunds: number
    net: number
    skipped: number
    attorneys: number
    repeatAttorneys: number
  }>
}

export async function getPilotRevenueReport() {
  const { data } = await api.get('/v1/admin/revenue/pilot')
  return data as { success: true; data: PilotRevenueReport }
}

export type AcquisitionFunnelStage = {
  key: 'qualified' | 'routed' | 'accepted' | 'paid' | 'retained' | 'repeatPurchased'
  label: string
  count: number
  stepConversion: number | null
  conversionFrom: 'qualified' | 'routed' | 'accepted' | 'paid' | null
  note: string
}

export type AcquisitionFunnel = {
  windowDays: number
  stages: AcquisitionFunnelStage[]
  retainedUnpaid: number
  subscriptionCovered: number
  waived: number
  collected: number
  refunds: number
  net: number
  estimatedProcessorFees: number
  contribution: number
  margin: number | null
  processorFeeNote: string
  pilot?: {
    enabled: boolean
    lawFirmId: string | null
    lawFirmName: string | null
    feeCents: number
    globalPaymentsEnabled: boolean
  }
  cohorts: Array<{
    cohort: string
    qualified: number
    routed: number
    accepted: number
    paid: number
    retained: number
    repeatPurchased: number
    collected: number
    refunds: number
    net: number
    contribution: number
  }>
}

export async function getPredictionShadow() {
  const { data } = await api.get('/v1/admin/prediction-shadow')
  return data as { success: true; data: { comparisonCount: number; leakedCount: number; gate: { decision: string; reasons: string[]; liveModeUnchanged: boolean } } }
}

export async function reviewPredictionShadow() {
  const { data } = await api.post('/v1/admin/prediction-shadow/review')
  return data as { success: true; data: { gate: { decision: string; reasons: string[] }; liveModeUnchanged: boolean } }
}

export async function postLienNegotiation(
  assessmentId: string,
  lienId: string,
  body: { kind: 'reduction_request' | 'counter' | 'approval' | 'payoff' | 'document'; amount?: number | null; note?: string; documentName?: string },
) {
  const { data } = await api.post(`/v1/cases/${assessmentId}/liens/${lienId}/negotiations`, body)
  return data
}

export async function getAcquisitionFunnel(days = 90) {
  const { data } = await api.get('/v1/admin/revenue/funnel', { params: { days } })
  return data as { success: true; data: AcquisitionFunnel }
}

export type AdminInvitationOutcome =
  | 'queued'
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'cancelled'
  | 'failed'

export interface AdminInvitation {
  id: string
  outcome: AdminInvitationOutcome
  status: string
  email: string | null
  sentAt: string | null
  queuedAt: string
  expiresAt: string | null
  respondedAt: string | null
  batchId: string | null
  sendError: string | null
  unsubscribed: boolean
  attorney: {
    id: string
    name: string | null
    email: string | null
    claimStatus: string | null
    isVerified: boolean
  } | null
}

export async function getAdminInvitations(params?: {
  limit?: number
  offset?: number
  search?: string
  outcome?: string
}) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.search) search.append('search', params.search)
  if (params?.outcome) search.append('outcome', params.outcome)
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/attorney-invitations${qs ? `?${qs}` : ''}`)
  return data
}

/** Kill an outstanding invite link without recording it as a refusal. */
export async function revokeAdminInvitation(id: string) {
  const { data } = await api.post(`/v1/admin/attorney-invitations/${id}/revoke`)
  return data
}

/** Send (or re-send) a profile claim invitation to an attorney. */
export async function inviteAttorneyToClaim(attorneyId: string, force = false) {
  const { data } = await api.post('/v1/attorney-claim/invite', { attorneyId, force })
  return data
}

export interface InviteFilters {
  county?: string
  city?: string
  firm?: string
  includeRoleInboxes?: boolean
  includeUnmatchedEmails?: boolean
}

export interface InviteCandidate {
  id: string
  name: string
  email: string
  firmName: string | null
  city: string | null
  county: string | null
  roleInbox: boolean
  nameMismatch: boolean
}

export interface InviteSendingStatus {
  dailyCap: number
  paused: boolean
  sentLast24h: number
  queued: number
  postalAddressConfigured: boolean
  postalAddress: string | null
  fromEmail: string | null
  replyTo: string | null
}

export interface InviteSettingsUpdate {
  dailyCap?: number
  paused?: boolean
  postalAddress?: string | null
  fromEmail?: string | null
  replyTo?: string | null
}

export async function saveInviteSettings(update: InviteSettingsUpdate): Promise<{ sending: InviteSendingStatus }> {
  const { data } = await api.put('/v1/admin/attorney-invitations/settings', update)
  return data
}

export interface InviteBatch {
  batchId: string
  createdAt: string
  filters: InviteFilters | null
  counts: Record<string, number>
  total: number
}

/** Attorneys a bulk invite pass would reach, plus the sender's current limits. */
export async function getInviteCandidates(filters: InviteFilters): Promise<{
  total: number
  sample: InviteCandidate[]
  byCounty: Record<string, number>
  maxBatchSize: number
  sending: InviteSendingStatus
}> {
  const search = new URLSearchParams()
  if (filters.county) search.append('county', filters.county)
  if (filters.city) search.append('city', filters.city)
  if (filters.firm) search.append('firm', filters.firm)
  if (filters.includeRoleInboxes) search.append('includeRoleInboxes', 'true')
  if (filters.includeUnmatchedEmails) search.append('includeUnmatchedEmails', 'true')
  const qs = search.toString()
  const { data } = await api.get(`/v1/admin/attorney-invitations/eligible${qs ? `?${qs}` : ''}`)
  return data
}

/** Queue invites for up to `limit` matching attorneys; a background sweep sends them. */
export async function queueInviteBatch(filters: InviteFilters, limit: number) {
  const { data } = await api.post('/v1/admin/attorney-invitations/batches', { ...filters, limit })
  return data as { batchId: string; queued: number }
}

export async function getInviteBatches(): Promise<{ data: InviteBatch[]; sending: InviteSendingStatus }> {
  const { data } = await api.get('/v1/admin/attorney-invitations/batches')
  return data
}

export async function cancelInviteBatch(batchId: string) {
  const { data } = await api.post(`/v1/admin/attorney-invitations/batches/${encodeURIComponent(batchId)}/cancel`)
  return data as { cancelled: number }
}

/** Public: opt an invited attorney out of all further invitation email. */
export async function unsubscribeFromClaimInvites(token: string) {
  const { data } = await api.post('/v1/attorney-claim/unsubscribe', { token })
  return data
}

export type AdminOpsInboxItem = {
  id: string
  kind: 'routing' | 'manual_review' | 'failed_notification'
  priority: 'high' | 'medium' | 'low'
  title: string
  detail: string
  href: string
  ageMinutes: number
  createdAt: string
  caseId?: string | null
}

export async function getAdminOpsInbox(): Promise<{
  items: AdminOpsInboxItem[]
  counts: {
    routing: number
    manualReview: number
    failedNotifications: number
    total: number
  }
}> {
  const { data } = await api.get('/v1/admin/ops-inbox')
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    counts: data?.counts || { routing: 0, manualReview: 0, failedNotifications: 0, total: 0 },
  }
}

export async function getAdminFeatureToggles() {
  const { data } = await api.get('/v1/admin/feature-toggles')
  return data
}

export async function createAdminFeatureToggle(payload: {
  key: string
  description?: string
  enabled?: boolean
  scope?: 'global' | 'firm' | 'user'
  lawFirmId?: string
  userId?: string
}) {
  const { data } = await api.post('/v1/admin/feature-toggles', payload)
  return data
}

export async function updateAdminFeatureToggle(id: string, payload: {
  key?: string
  description?: string
  enabled?: boolean
  scope?: 'global' | 'firm' | 'user'
  lawFirmId?: string
  userId?: string
}) {
  const { data } = await api.patch(`/v1/admin/feature-toggles/${id}`, payload)
  return data
}

export type SignPilotReadinessReport = {
  readyForInternalPilot: boolean
  productionBlocked: boolean
  consent: { version: string; text: string; textHash: string }
  checks: Array<{ id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'manual'; detail: string }>
  flagKeys: string[]
}

export async function getAdminSignPilotReadiness(lawFirmId?: string): Promise<SignPilotReadinessReport> {
  const { data } = await api.get('/v1/admin/sign/pilot-readiness', {
    params: lawFirmId ? { lawFirmId } : undefined,
  })
  return data
}

export async function enableAdminSignPilotFirm(
  lawFirmId: string,
  opts?: { includeHipaa?: boolean },
): Promise<{
  lawFirmId: string
  upserted: string[]
  includeHipaa: boolean
  readiness: SignPilotReadinessReport
}> {
  const { data } = await api.post('/v1/admin/sign/enable-pilot-firm', {
    lawFirmId,
    includeHipaa: Boolean(opts?.includeHipaa),
  })
  return data
}

export type SignProductionReadinessReport = {
  productionApproved: boolean
  canEnableProduction: boolean
  blockers: string[]
  checks: Array<{ id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'manual'; detail: string }>
  rollback: string[]
  flagKeys: string[]
  consentVersion: string
  hostAllowFlag?: boolean
  envHints?: string[]
}

export async function getAdminSignProductionReadiness(lawFirmId?: string): Promise<SignProductionReadinessReport> {
  const { data } = await api.get('/v1/admin/sign/production-readiness', {
    params: lawFirmId ? { lawFirmId } : undefined,
  })
  return data
}

export async function enableAdminSignProduction(): Promise<{
  upserted: string[]
  readiness: SignProductionReadinessReport
}> {
  const { data } = await api.post('/v1/admin/sign/enable-production', {
    confirm: 'ENABLE_CLEARCASEIQ_SIGN_PRODUCTION',
  })
  return data
}

export type SignHipaaReadinessReport = {
  legalCleared: boolean
  engineeringReady: boolean
  canTreatAsProductionCleared: boolean
  b5Status: string
  blockers: string[]
  checks: Array<{ id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'manual'; detail: string }>
  counselChecklist: string[]
  rollback: string[]
  flagKeys: string[]
  envHints: string[]
  hipaaCapableEnv: boolean
  hipaaToggleEnabled: boolean
}

export async function getAdminSignHipaaReadiness(lawFirmId?: string): Promise<SignHipaaReadinessReport> {
  const { data } = await api.get('/v1/admin/sign/hipaa-readiness', {
    params: lawFirmId ? { lawFirmId } : undefined,
  })
  return data
}

export async function enableAdminSignHipaa(): Promise<{
  upserted: string[]
  readiness: SignProductionReadinessReport
  hipaaReadiness?: SignHipaaReadinessReport
}> {
  const { data } = await api.post('/v1/admin/sign/enable-hipaa', {
    confirm: 'ENABLE_CLEARCASEIQ_SIGN_HIPAA_PRODUCTION',
  })
  return data
}

export async function disableAdminSignHipaa(): Promise<{
  disabled: number
  key: string
  readiness: SignProductionReadinessReport
  hipaaReadiness?: SignHipaaReadinessReport
}> {
  const { data } = await api.post('/v1/admin/sign/disable-hipaa', {
    confirm: 'DISABLE_CLEARCASEIQ_SIGN_HIPAA_PRODUCTION',
  })
  return data
}

export type SignOpsHealthReport = {
  generatedAt: string
  summary: {
    finalization: Record<string, number>
    notifications: Record<string, number>
    deadJobs: number
    failedJobs: number
    failedNotifications: number
    queuedNotifications: number
  }
  deadJobs: Array<{
    id: string
    envelopeId: string
    title: string | null
    leadId: string | null
    envelopeStatus: string | null
    attemptCount: number
    lastError: string | null
    updatedAt: string
  }>
  failedJobs: Array<{
    id: string
    envelopeId: string
    title: string | null
    leadId: string | null
    envelopeStatus: string | null
    attemptCount: number
    lastError: string | null
    availableAt: string
    updatedAt: string
  }>
  failedNotifications: Array<{
    id: string
    envelopeId: string
    title: string | null
    kind: string
    channel: string
    attemptCount: number
    error: string | null
    updatedAt: string
  }>
}

export async function getAdminSignOpsHealth(limit = 25): Promise<SignOpsHealthReport> {
  const { data } = await api.get('/v1/admin/sign/ops-health', { params: { limit } })
  return data
}

export async function retryAdminSignFinalizationJob(jobId: string): Promise<{
  ok: true
  result: 'succeeded' | 'failed' | 'dead'
  envelopeId: string
  health?: SignOpsHealthReport
}> {
  const { data } = await api.post('/v1/admin/sign/ops-health/retry-finalization', { jobId })
  return data
}

export async function requeueAdminSignNotification(notificationId: string): Promise<{
  ok: true
  id: string
  kind: string
  health?: SignOpsHealthReport
}> {
  const { data } = await api.post('/v1/admin/sign/ops-health/requeue-notification', { notificationId })
  return data
}

export async function getAdminFirmSettings(lawFirmId: string) {
  const { data } = await api.get(`/v1/admin/firm-settings/${lawFirmId}`)
  return data
}

export async function upsertAdminFirmSetting(lawFirmId: string, payload: { key: string; value: any }) {
  const { data } = await api.put(`/v1/admin/firm-settings/${lawFirmId}`, payload)
  return data
}

export async function getAdminFirms() {
  const { data } = await api.get('/v1/admin/firms')
  return data
}

export type AdminAlert = {
  id: string
  subject: string
  message: string
  eventType: string | null
  assessmentId: string | null
  readAt: string | null
  createdAt: string
}

export async function getAdminAlerts(limit = 20): Promise<{ alerts: AdminAlert[]; unreadCount: number }> {
  const { data } = await api.get('/v1/admin/alerts', { params: { limit } })
  return { alerts: data?.alerts ?? [], unreadCount: data?.unreadCount ?? 0 }
}

export async function markAdminAlertsRead(id?: string) {
  const { data } = await api.post('/v1/admin/alerts/read', id ? { id } : {})
  return data
}

// Phase 2: Admin Communications
export async function getAdminNotifications(params?: {
  role?: string
  status?: string
  channel?: string
  failed24h?: boolean
  limit?: number
}) {
  const search = new URLSearchParams()
  if (params?.role) search.append('role', params.role)
  if (params?.status) search.append('status', params.status)
  if (params?.channel) search.append('channel', params.channel)
  if (params?.failed24h) search.append('failed24h', 'true')
  if (params?.limit) search.append('limit', params.limit.toString())
  const { data } = await api.get(`/v1/admin/communications/notifications?${search.toString()}`)
  return data
}

export async function getAdminFailedNotifications(params?: {
  channel?: string
  eventType?: string
  retryExhausted?: boolean
}) {
  const search = new URLSearchParams()
  if (params?.channel) search.append('channel', params.channel)
  if (params?.eventType) search.append('eventType', params.eventType)
  if (params?.retryExhausted) search.append('retryExhausted', 'true')
  const { data } = await api.get(`/v1/admin/communications/notifications/failed?${search.toString()}`)
  return data
}

export async function resendAdminNotification(id: string, switchChannel?: string) {
  const { data } = await api.post(`/v1/admin/communications/notifications/${id}/resend`, {
    switchChannel,
  })
  return data
}

export async function markNotificationResolved(id: string) {
  const { data } = await api.post(`/v1/admin/communications/notifications/${id}/mark-resolved`)
  return data
}

export async function getAdminSupportTickets(params?: {
  status?: string
  priority?: string
  category?: string
}) {
  const search = new URLSearchParams()
  if (params?.status) search.append('status', params.status)
  if (params?.priority) search.append('priority', params.priority)
  if (params?.category) search.append('category', params.category)
  const { data } = await api.get(`/v1/admin/communications/support-tickets?${search.toString()}`)
  return data
}

export async function getAdminSupportTicket(id: string) {
  const { data } = await api.get(`/v1/admin/communications/support-tickets/${id}`)
  return data
}

export async function createAdminSupportTicket(payload: {
  caseId?: string
  userId?: string
  attorneyId?: string
  role: string
  category: string
  subject: string
  description: string
  priority?: string
}) {
  const { data } = await api.post('/v1/admin/communications/support-tickets', payload)
  return data
}

export async function updateAdminSupportTicket(
  id: string,
  payload: { status?: string; assignedAdminId?: string; priority?: string; resolutionNotes?: string }
) {
  const { data } = await api.patch(`/v1/admin/communications/support-tickets/${id}`, payload)
  return data
}

export async function replyAdminSupportTicket(id: string, body: string) {
  const { data } = await api.post(`/v1/admin/communications/support-tickets/${id}/messages`, {
    body,
  })
  return data
}

export async function getAdminRoutingAlerts() {
  const { data } = await api.get('/v1/admin/communications/routing-alerts')
  return data
}

export type AdminDocumentPipelineStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'needs_review' | 'ready' | 'approved' | 'not_ready' | 'not_applicable'

export interface AdminDocumentItem {
  id: string
  originalName: string
  mimetype: string
  size: number
  fileUrl: string
  category: string
  subcategory?: string | null
  dataType: string
  description?: string | null
  processingStatus: string
  ocrStatus: AdminDocumentPipelineStatus
  extractionStatus: AdminDocumentPipelineStatus
  chronologyStatus: AdminDocumentPipelineStatus
  billExtractionStatus: AdminDocumentPipelineStatus
  aiSummary?: string | null
  aiClassification?: string | null
  aiHighlights: string[]
  ocrPreview: string
  extractedData?: {
    id: string
    icdCodes: string[]
    cptCodes: string[]
    dollarAmounts: string[]
    totalAmount?: number | null
    currency: string
    dates: string[]
    keywords: string[]
    confidence: number
    isManualReview: boolean
    updatedAt: string
  } | null
  latestJob?: {
    id: string
    jobType: string
    status: string
    errorMessage?: string | null
    createdAt: string
    completedAt?: string | null
  } | null
  case?: {
    id: string
    claimType: string
    venueState: string
    venueCounty?: string | null
    status: string
  } | null
  plaintiff?: {
    id: string
    email: string
    name: string
  } | null
  createdAt: string
  updatedAt: string
}

export async function getAdminDocuments(params?: {
  status?: string
  category?: string
  assessmentId?: string
  query?: string
  limit?: number
  offset?: number
}) {
  const search = new URLSearchParams()
  if (params?.status) search.append('status', params.status)
  if (params?.category) search.append('category', params.category)
  if (params?.assessmentId) search.append('assessmentId', params.assessmentId)
  if (params?.query) search.append('query', params.query)
  if (params?.limit != null) search.append('limit', String(params.limit))
  // `!= null`, not truthiness: offset 0 is the first page and must be sent.
  if (params?.offset != null) search.append('offset', String(params.offset))
  const { data } = await api.get<{
    documents: AdminDocumentItem[]
    summary: Record<string, any>
    total: number
    limit: number
    offset: number
  }>(`/v1/admin/documents?${search.toString()}`)
  return data
}

export async function reprocessAdminDocument(fileId: string) {
  const { data } = await api.post<{ ok: boolean; document: AdminDocumentItem }>(`/v1/admin/documents/${fileId}/reprocess`)
  return data
}

export async function correctAdminDocumentExtraction(fileId: string, payload: {
  category?: string
  subcategory?: string | null
  aiSummary?: string | null
  extractedData?: {
    icdCodes?: string[]
    cptCodes?: string[]
    dollarAmounts?: string[]
    totalAmount?: number | null
    dates?: string[]
    keywords?: string[]
    confidence?: number
  }
}) {
  const { data } = await api.patch<{ ok: boolean; document: AdminDocumentItem }>(
    `/v1/admin/documents/${fileId}/extracted-data`,
    payload,
  )
  return data
}

export async function approveAdminDocumentChronology(fileId: string) {
  const { data } = await api.post<{ ok: boolean; document: AdminDocumentItem }>(
    `/v1/admin/documents/${fileId}/approve-chronology`,
  )
  return data
}

// User-facing support tickets (plaintiff/attorney)
export async function createSupportTicket(payload: {
  caseId?: string
  category: string
  subject: string
  description: string
  priority?: string
}) {
  const { data } = await api.post('/v1/support-tickets', payload)
  return data
}

export async function getMySupportTickets() {
  const { data } = await api.get('/v1/support-tickets')
  return data
}

export async function getSupportTicket(id: string) {
  const { data } = await api.get(`/v1/support-tickets/${id}`)
  return data
}

export async function replySupportTicket(id: string, body: string) {
  const { data } = await api.post(`/v1/support-tickets/${id}/messages`, { body })
  return data
}

// Get firm dashboard for current attorney's firm
export async function getFirmDashboard() {
  const { data } = await api.get('/v1/firm-dashboard')
  return data
}

// Update the current user's firm profile/settings (firm-admin only)
export type WelcomePacketContents = { retainer: boolean; hipaa: boolean; templateIds: string[] }

export type FirmIntakeSettings = {
  autoSendRetainerOnAcquire: boolean
  autoSendWelcomePacketOnAcquire: boolean
  /** Send retainer/HIPAA to imported cases that don't already have them. Off by default. */
  autoSendOnboardingOnImport: boolean
  welcomePacket: WelcomePacketContents
  /** Firm default fee prefilled on retainers; null = platform default (33.33%). */
  defaultContingencyPercent?: number | null
}

export async function getFirmIntakeSettings() {
  const { data } = await api.get('/v1/firm-dashboard/intake-settings')
  return data as FirmIntakeSettings
}

export async function updateFirmIntakeSettings(payload: {
  autoSendRetainerOnAcquire?: boolean
  autoSendWelcomePacketOnAcquire?: boolean
  autoSendOnboardingOnImport?: boolean
  welcomePacket?: WelcomePacketContents
  defaultContingencyPercent?: number | null
}) {
  const { data } = await api.put('/v1/firm-dashboard/intake-settings', payload)
  return data as FirmIntakeSettings
}

export async function updateFirm(payload: {
  name?: string
  primaryEmail?: string | null
  phone?: string | null
  website?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
}) {
  const { data } = await api.put('/v1/firm-dashboard', payload)
  return data
}

export async function uploadFirmLogo(file: File) {
  const formData = new FormData()
  formData.append('logo', file)
  const { data } = await api.post('/v1/firm-dashboard/logo', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data as { logoUrl: string }
}

export async function removeFirmLogo() {
  const { data } = await api.delete('/v1/firm-dashboard/logo')
  return data as { logoUrl: null }
}

export async function addFirmAttorney(payload: {
  email: string
  name?: string
  firstName?: string
  middleName?: string
  lastName?: string
  specialties?: string[]
  venues?: string[]
  jurisdictions?: Array<{ state: string; counties?: string[] }>
  officeId?: string
}) {
  const { data } = await api.post('/v1/firm-dashboard/attorneys', payload)
  return data
}

export async function updateFirmMember(
  memberId: string,
  payload: {
    officeId?: string | null
    role?: string
    title?: string | null
    /** Adjustments to the member's role; null resets them to the role's defaults. */
    permissions?: { grant: string[]; revoke: string[] } | null
    status?: string
    firstName?: string
    lastName?: string
    phone?: string | null
  }
) {
  const { data } = await api.patch(`/v1/firm-dashboard/members/${memberId}`, payload)
  return data
}

export async function removeFirmMember(memberId: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/members/${memberId}`)
  return data
}

export async function resendFirmMemberInvite(memberId: string) {
  const { data } = await api.post(`/v1/firm-dashboard/members/${memberId}/resend-invite`, {})
  return data as { ok: boolean; emailSent: boolean }
}

export async function addFirmMember(payload: {
  email: string
  firstName?: string
  lastName?: string
  role: string
  title?: string
  officeId?: string
  specialties?: string[]
  venues?: string[]
  jurisdictions?: Array<{ state: string; counties?: string[] }>
}) {
  const { data } = await api.post('/v1/firm-dashboard/members', payload)
  return data
}

interface FirmOfficePayload {
  name: string
  city?: string
  state?: string
  address?: string
  phone?: string
  countiesServed?: string[]
  languages?: string[]
  practiceAreas?: string[]
  capacity?: number
}

export async function addFirmOffice(payload: FirmOfficePayload) {
  const { data } = await api.post('/v1/firm-dashboard/offices', payload)
  return data
}

export async function updateFirmOffice(officeId: string, payload: Partial<FirmOfficePayload>) {
  const { data } = await api.patch(`/v1/firm-dashboard/offices/${officeId}`, payload)
  return data
}

export async function removeFirmOffice(officeId: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/offices/${officeId}`)
  return data
}

interface FirmTeamPayload {
  name: string
  teamType?: string
  description?: string
  officeId?: string | null
}

export async function addFirmTeam(payload: FirmTeamPayload) {
  const { data } = await api.post('/v1/firm-dashboard/teams', payload)
  return data
}

export async function updateFirmTeam(teamId: string, payload: Partial<FirmTeamPayload>) {
  const { data } = await api.patch(`/v1/firm-dashboard/teams/${teamId}`, payload)
  return data
}

export async function removeFirmTeam(teamId: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/teams/${teamId}`)
  return data
}

export async function addFirmTeamMember(teamId: string, payload: { firmMemberId: string; role?: 'lead' | 'member' }) {
  const { data } = await api.post(`/v1/firm-dashboard/teams/${teamId}/members`, payload)
  return data
}

export async function removeFirmTeamMember(teamId: string, firmMemberId: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/teams/${teamId}/members/${firmMemberId}`)
  return data
}

export async function updateFirmRolePermissions(
  role: string,
  permissions: string[]
): Promise<{ role: string; permissions: string[]; roleCapabilities: Record<string, string[]> }> {
  const { data } = await api.patch(`/v1/firm-dashboard/roles/${role}/permissions`, { permissions })
  return data
}

// --- Firm direct messages (attorney↔colleague DMs, not case-scoped) ---
export interface FirmColleague {
  userId: string
  name: string
  email: string | null
  role: string
  title: string | null
  isAttorney: boolean
  lastMessage: { body: string; at: string; fromMe: boolean } | null
  lastMessageAt: string | null
  unreadCount: number
}

export interface FirmDirectMessage {
  id: string
  body: string
  at: string
  fromMe: boolean
}

export async function getFirmColleagues(
  opts: { includeSelf?: boolean } = {},
): Promise<{ colleagues: FirmColleague[]; unreadTotal: number }> {
  const { data } = await api.get('/v1/firm-dashboard/colleagues', {
    params: opts.includeSelf ? { includeSelf: 1 } : undefined,
  })
  return data
}

export async function getFirmDirectMessageUnread(config?: PollConfig): Promise<{ count: number }> {
  const { data } = await api.get('/v1/firm-dashboard/direct-messages/unread-count', config)
  return data
}

export async function getFirmDirectMessages(userId: string): Promise<{ colleague: { userId: string; name: string; email: string | null; role: string }; messages: FirmDirectMessage[] }> {
  const { data } = await api.get(`/v1/firm-dashboard/direct-messages/${userId}`)
  return data
}

export async function sendFirmDirectMessage(userId: string, body: string): Promise<{ message: FirmDirectMessage }> {
  const { data } = await api.post(`/v1/firm-dashboard/direct-messages/${userId}`, { body })
  return data
}

// --- Firm activity inbox (@mentions + recent case discussion) ---
export interface ActivityItem {
  id: string
  author: string
  snippet: string
  threadTitle: string
  caseName: string
  claimType: string | null
  leadId: string | null
  link: string | null
  at: string
}

export async function getFirmActivity(): Promise<{ mentions: ActivityItem[]; discussion: ActivityItem[] }> {
  const { data } = await api.get('/v1/attorney-dashboard/activity')
  return data
}

export async function assignFirmCase(assessmentId: string, payload: {
  role: string
  assignedUserId?: string
  assignedAttorneyId?: string
  notes?: string
  dueDate?: string
}) {
  const { data } = await api.post(`/v1/firm-dashboard/cases/${assessmentId}/assignments`, payload)
  return data
}

export async function removeFirmCaseAssignment(assessmentId: string, assignmentId: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/cases/${assessmentId}/assignments/${assignmentId}`)
  return data
}

// Move a case to a different office (or unassign with officeId: null).
export async function setCaseOffice(assessmentId: string, officeId: string | null) {
  const { data } = await api.patch(`/v1/firm-dashboard/cases/${assessmentId}/office`, { officeId })
  return data
}

export async function updateFirmAttorney(attorneyId: string, payload: {
  firstName?: string
  middleName?: string
  lastName?: string
  specialties?: string[]
  venues?: string[]
  jurisdictions?: Array<{ state: string; counties?: string[] }>
}) {
  const { data } = await api.put(`/v1/firm-dashboard/attorneys/${attorneyId}`, payload)
  return data
}

// ===== Scheduling ("Calendly-style" booking) =====

export type BookingLocationType = 'video' | 'phone' | 'in_person'

export interface SchedulingTimeSlot {
  startTime: string
  endTime: string
}

export interface SchedulingAvailabilityDay {
  dayOfWeek: number
  label: string
  isAvailable: boolean
  // A day can have multiple windows (e.g. 09:00–12:00 and 13:00–17:00).
  slots: SchedulingTimeSlot[]
}

export interface SchedulingEventType {
  id: string
  slug: string
  name: string
  description?: string | null
  durationMinutes: number
  locationType: BookingLocationType
  location?: string | null
  color?: string | null
  bufferBeforeMinutes: number
  bufferAfterMinutes: number
  minNoticeMinutes: number
  isActive: boolean
  sortOrder: number
}

export interface SchedulingSettings {
  attorney: { id: string; name: string; bookingSlug: string; timezone: string; publicUrl: string }
  availability: SchedulingAvailabilityDay[]
  eventTypes: SchedulingEventType[]
  /** Firm attorneys a staff scheduler can switch between; empty for attorneys. */
  manageableAttorneys?: Array<{ id: string; name: string }>
}

// Which firm attorney's booking page a staff scheduler is editing. Attorneys
// leave it unset and the server always uses their own.
let schedulingAttorneyId: string | null = null
export function setSchedulingAttorney(attorneyId: string | null) {
  schedulingAttorneyId = attorneyId
}
const schedulingParams = () => (schedulingAttorneyId ? { attorneyId: schedulingAttorneyId } : undefined)

export async function getSchedulingSettings(): Promise<SchedulingSettings> {
  const { data } = await api.get('/v1/scheduling/settings', { params: schedulingParams() })
  return data
}

export async function updateSchedulingSettings(payload: { timezone?: string; bookingSlug?: string }) {
  const { data } = await api.patch('/v1/scheduling/settings', payload, { params: schedulingParams() })
  return data as { bookingSlug: string; timezone: string; publicUrl: string }
}

export async function updateSchedulingAvailability(
  days: Array<{ dayOfWeek: number; isAvailable: boolean; slots: SchedulingTimeSlot[] }>,
) {
  const { data } = await api.put('/v1/scheduling/availability', { days }, { params: schedulingParams() })
  return data
}

export async function createEventType(payload: Partial<SchedulingEventType>): Promise<SchedulingEventType> {
  const { data } = await api.post('/v1/scheduling/event-types', payload, { params: schedulingParams() })
  return data
}

export async function updateEventType(
  id: string,
  payload: Partial<SchedulingEventType>,
): Promise<SchedulingEventType> {
  const { data } = await api.patch(`/v1/scheduling/event-types/${id}`, payload, { params: schedulingParams() })
  return data
}

export async function deleteEventType(id: string) {
  const { data } = await api.delete(`/v1/scheduling/event-types/${id}`, { params: schedulingParams() })
  return data
}

// --- Public (unauthenticated) booking ---

export interface PublicBookingEventType {
  id: string
  slug: string
  name: string
  description: string | null
  durationMinutes: number
  locationType: BookingLocationType
  color: string | null
}

export interface PublicBookingPage {
  attorney: { name: string; firmName: string | null; timezone: string }
  eventTypes: PublicBookingEventType[]
}

export async function getPublicBookingPage(slug: string): Promise<PublicBookingPage> {
  const { data } = await api.get(`/v1/public/booking/${encodeURIComponent(slug)}`)
  return data
}

export async function getPublicBookingSlots(
  slug: string,
  eventSlug: string,
  from: string,
  to: string,
): Promise<{ timezone: string; durationMinutes: number; slots: string[] }> {
  const { data } = await api.get(
    `/v1/public/booking/${encodeURIComponent(slug)}/${encodeURIComponent(eventSlug)}/slots`,
    { params: { from, to } },
  )
  return data
}

export async function createPublicBooking(
  slug: string,
  eventSlug: string,
  payload: { start: string; name: string; email: string; phone?: string; notes?: string },
): Promise<{
  ok: boolean
  appointmentId: string
  scheduledAt: string
  durationMinutes: number
  locationType: BookingLocationType
  meetingUrl: string | null
  timezone: string
  manageToken: string
  manageUrl: string
}> {
  const { data } = await api.post(
    `/v1/public/booking/${encodeURIComponent(slug)}/${encodeURIComponent(eventSlug)}`,
    payload,
  )
  return data
}

export interface ManagedBooking {
  status: string
  scheduledAt: string
  durationMinutes: number
  locationType: BookingLocationType
  location: string | null
  meetingUrl: string | null
  timezone: string
  attorney: { name: string; firmName: string | null }
  eventName: string
  bookingSlug: string | null
  eventSlug: string | null
}

export async function getManagedBooking(token: string): Promise<ManagedBooking> {
  const { data } = await api.get(`/v1/public/booking/manage/${encodeURIComponent(token)}`)
  return data
}

export async function cancelManagedBooking(token: string): Promise<{ ok: boolean; status: string }> {
  const { data } = await api.post(`/v1/public/booking/manage/${encodeURIComponent(token)}/cancel`)
  return data
}

export async function rescheduleManagedBooking(
  token: string,
  start: string,
): Promise<{ ok: boolean; status: string; scheduledAt: string }> {
  const { data } = await api.post(`/v1/public/booking/manage/${encodeURIComponent(token)}/reschedule`, { start })
  return data
}

// --- Firm templates (document library) ---

export interface FirmTemplate {
  id: string
  name: string
  category: string
  description: string | null
  body: string | null
  hasFile: boolean
  fileName: string | null
  fileMime: string | null
  fileSize: number | null
  isPdf: boolean
  documentType?: string | null
  letterUse?: LetterUse | null
  letterDefault?: boolean
  /** Fields placed on the attached PDF; empty until someone places them. */
  signatureFields?: TemplateSignatureField[]
  isActive: boolean
  sortOrder: number
  updatedAt: string
  createdAt: string
}

export type TemplateFieldType = 'signature' | 'date_signed' | 'initials' | 'text' | 'checkbox'
export type TemplateFieldSigner = 'client' | 'attorney'

/** Page index from 0; position and size as fractions of the page. */
export interface TemplateSignatureField {
  id: string
  page: number
  x: number
  y: number
  width: number
  height: number
  type: TemplateFieldType
  signer: TemplateFieldSigner
  required: boolean
  label?: string
}

export async function saveFirmTemplateSignatureFields(
  id: string,
  fields: TemplateSignatureField[],
  documentType?: string | null,
): Promise<FirmTemplate> {
  const { data } = await api.put(`/v1/firm-dashboard/templates/${id}/signature-fields`, { fields, documentType })
  return data
}

export interface FirmTemplateRecipient {
  leadId: string
  name: string
  email: string
  claimType: string | null
  attorneyId: string | null
}

export interface FirmTemplatesResponse {
  canManage: boolean
  categories: Array<{ key: string; label: string }>
  providers: Array<{ id: string; label: string; configured: boolean; hipaaCapable: boolean; notes?: string }>
  recipients: FirmTemplateRecipient[]
  templates: FirmTemplate[]
}

export interface TemplateTokenDef {
  key: string
  label: string
  group: string
  sample: string
}

/** Merge tokens by scope key `${documentType}|${letterUse}`, empty string for none. */
export type TemplateTokenCatalog = Record<string, { tokens: TemplateTokenDef[]; aliases: string[] }>

let tokenCatalogRequest: Promise<TemplateTokenCatalog> | null = null

export function getTemplateTokenCatalog(): Promise<TemplateTokenCatalog> {
  tokenCatalogRequest ??= api
    .get('/v1/firm-dashboard/templates/token-catalog')
    .then(({ data }) => data.scopes as TemplateTokenCatalog)
    .catch((error) => {
      tokenCatalogRequest = null
      throw error
    })
  return tokenCatalogRequest
}

export interface TemplatePreviewCase {
  leadId: string
  name: string
  claimType: string | null
}

/** The firm's most recent cases, or those whose client name or email matches `q`. */
export async function getTemplatePreviewCases(q?: string): Promise<TemplatePreviewCase[]> {
  const { data } = await api.get('/v1/firm-dashboard/templates/preview-cases', { params: q ? { q } : undefined })
  return data.cases
}

/** What each merge field would be filled with on a case, keyed by normalized field name. */
export async function getTemplateCaseValues(params: {
  leadId: string
  documentType?: string | null
  letterUse?: string | null
}): Promise<Record<string, string>> {
  const { data } = await api.get('/v1/firm-dashboard/templates/case-values', {
    params: {
      leadId: params.leadId,
      documentType: params.documentType || undefined,
      letterUse: params.letterUse || undefined,
    },
  })
  return data.values
}

export interface FirmTemplateInput {
  name: string
  category: string
  description?: string | null
  body?: string | null
  isActive?: boolean
  documentType?: string | null
  letterUse?: LetterUse | null
  letterDefault?: boolean
  /** Save even though the body has merge tokens that would be sent as blanks. */
  allowUnknownTokens?: boolean
}

export interface FirmTemplateVersion {
  id: string
  version: number
  /** Signature requests sent while this was the current version. */
  sentCount: number
  summary: string
  createdByName: string | null
  createdAt: string
  name: string
  category: string
  description: string | null
  body: string | null
  documentType: string | null
  letterUse: LetterUse | null
  fileName: string | null
  signatureFieldCount: number
}

export async function getFirmTemplateVersions(id: string): Promise<FirmTemplateVersion[]> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/versions`)
  return data.versions
}

export async function restoreFirmTemplateVersion(id: string, versionId: string): Promise<FirmTemplate> {
  const { data } = await api.post(`/v1/firm-dashboard/templates/${id}/versions/${versionId}/restore`)
  return data
}

export async function getFirmTemplates(opts?: { lite?: boolean }): Promise<FirmTemplatesResponse> {
  const { data } = await api.get('/v1/firm-dashboard/templates', {
    params: opts?.lite ? { lite: 1 } : undefined,
  })
  return data
}

export async function createFirmTemplate(payload: FirmTemplateInput): Promise<FirmTemplate> {
  const { data } = await api.post('/v1/firm-dashboard/templates', payload)
  return data
}

export async function updateFirmTemplate(id: string, payload: FirmTemplateInput): Promise<FirmTemplate> {
  const { data } = await api.patch(`/v1/firm-dashboard/templates/${id}`, payload)
  return data
}

export async function deleteFirmTemplate(id: string) {
  const { data } = await api.delete(`/v1/firm-dashboard/templates/${id}`)
  return data
}

export type FirmRoutingLearningAttorney = {
  attorneyId: string
  name: string
  claimTypes: Array<{ claimType: string; weight: number; blocked: boolean }>
  counties: Array<{ state: string; county: string; weight: number; blocked: boolean }>
  minValue: number | null
  pausedUntil: string | null
  weakLiability: number
  resetAt: string | null
  declinesConsidered: number
}

export type FirmRoutingLearningResponse = {
  windowDays: number
  attorneys: FirmRoutingLearningAttorney[]
}

export async function getFirmRoutingLearning(): Promise<FirmRoutingLearningResponse> {
  const { data } = await api.get('/v1/firm-dashboard/routing-learning')
  return data
}

export async function resetFirmRoutingLearning(attorneyId: string): Promise<{ attorneyId: string; resetAt: string }> {
  const { data } = await api.post(`/v1/firm-dashboard/routing-learning/${encodeURIComponent(attorneyId)}/reset`)
  return data
}

export async function seedRecommendedFirmTemplates(): Promise<{ added: number; templates: FirmTemplate[] }> {
  const { data } = await api.post('/v1/firm-dashboard/templates/seed-recommended')
  return data
}

export async function uploadFirmTemplateFile(id: string, file: File): Promise<FirmTemplate> {
  const formData = new FormData()
  formData.append('file', file)
  const { data } = await api.post(`/v1/firm-dashboard/templates/${id}/file`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data
}

export async function removeFirmTemplateFile(id: string): Promise<FirmTemplate> {
  const { data } = await api.delete(`/v1/firm-dashboard/templates/${id}/file`)
  return data
}

/** Fetch a template's attached file (auth-gated) as an object URL for viewing. */
export async function getFirmTemplateFileObjectUrl(id: string): Promise<string> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/file`, { responseType: 'blob' })
  return URL.createObjectURL(data)
}

export async function sendFirmTemplateForSignature(
  id: string,
  payload: { leadId: string; signerName: string; signerEmail: string; title?: string; provider?: string }
) {
  const { data } = await api.post(`/v1/firm-dashboard/templates/${id}/send`, payload)
  return data
}

/** An attached Word file's text as it is read when sent, merge fields unfilled. */
export async function getFirmTemplateWordText(id: string): Promise<string> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/word-text`)
  return data.text
}

/** Template body with merge tokens filled from a case (for a pre-send preview). */
export async function previewFirmTemplate(id: string, leadId: string): Promise<{ body: string }> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/preview`, { params: { leadId } })
  return data
}

// ---- Firm workflows (customizable case-lifecycle pipelines) ----------------

export type WorkflowStepType = 'task' | 'milestone' | 'checkpoint' | 'deadline' | 'document' | 'ai_milestone'
export type WorkflowConditionOp = 'eq' | 'neq' | 'in' | 'notin'

export interface FirmMemberOption {
  firmMemberId: string
  name: string
  role: string
}

export interface FirmWorkflowStep {
  id?: string
  title: string
  description: string | null
  stepType: WorkflowStepType
  aiSignal: string | null
  assigneeRole: string | null
  assigneeFirmMemberId: string | null
  assigneeName?: string | null
  dueOffsetDays: number | null
  required: boolean
  templateId: string | null
  templateName?: string | null
  conditionField: string | null
  conditionOp: string | null
  conditionValue: string | null
}

export interface FirmWorkflowStage {
  id?: string
  name: string
  description: string | null
  steps: FirmWorkflowStep[]
}

export interface FirmWorkflowPhase {
  id?: string
  name: string
  key: string | null
  description: string | null
  stages: FirmWorkflowStage[]
}

export interface FirmWorkflow {
  id: string
  name: string
  description: string | null
  practiceArea: string | null
  isDefault: boolean
  isActive: boolean
  sortOrder: number
  phaseCount: number
  stageCount: number
  stepCount: number
  phases: FirmWorkflowPhase[]
  updatedAt: string
  createdAt: string
}

export interface FirmWorkflowRole {
  value: string
  label: string
}

export interface WorkflowOption {
  value: string
  label: string
  description?: string
}

export interface FirmWorkflowsResponse {
  canManage: boolean
  roles: FirmWorkflowRole[]
  stepTypes: WorkflowOption[]
  aiSignals: WorkflowOption[]
  conditionFields: WorkflowOption[]
  conditionOps: WorkflowOption[]
  templates: Array<{ id: string; name: string; category: string }>
  members: FirmMemberOption[]
  workflows: FirmWorkflow[]
}

export async function getFirmWorkflows(): Promise<FirmWorkflowsResponse> {
  const { data } = await api.get('/v1/firm-dashboard/workflows')
  return data
}

export async function createFirmWorkflow(payload: {
  name: string
  description?: string | null
  practiceArea?: string | null
}): Promise<FirmWorkflow> {
  const { data } = await api.post('/v1/firm-dashboard/workflows', payload)
  return data
}

export async function seedDefaultFirmWorkflow(): Promise<FirmWorkflow> {
  const { data } = await api.post('/v1/firm-dashboard/workflows/seed-default', {})
  return data
}

export async function updateFirmWorkflow(
  id: string,
  payload: Partial<{ name: string; description: string | null; practiceArea: string | null; isActive: boolean; isDefault: boolean }>
): Promise<FirmWorkflow> {
  const { data } = await api.patch(`/v1/firm-dashboard/workflows/${id}`, payload)
  return data
}

export async function saveFirmWorkflowStructure(
  id: string,
  phases: FirmWorkflowPhase[]
): Promise<FirmWorkflow> {
  const { data } = await api.put(`/v1/firm-dashboard/workflows/${id}/structure`, { phases })
  return data
}

export async function deleteFirmWorkflow(id: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/workflows/${id}`)
}

// ---- Case workflow (firm workflow applied to a specific case) --------------

export interface CaseWorkflowStep {
  id: string
  title: string
  description: string | null
  stepType: WorkflowStepType
  aiSignal: string | null
  readOnly: boolean
  assigneeRole: string | null
  assignedFirmMemberId: string | null
  assignedName: string | null
  dueOffsetDays: number | null
  dueDate: string | null
  required: boolean
  /** False for a case-long deadline (the SOL) that does not hold its stage open. */
  blocksStage?: boolean
  templateId: string | null
  custom: boolean
  status: 'pending' | 'done' | 'skipped'
  completedAt: string | null
  /** CaseTask linked via wfitem:<stepId> — day-to-day work lives on Tasks. */
  linkedTaskId: string | null
  reviewSuggestions?: Array<{ id: string; title: string; description: string; reviewOnly: true }>
}

export interface CaseWorkflowStage {
  name: string
  order: number
  steps: CaseWorkflowStep[]
}

export interface CaseWorkflowPhase {
  name: string
  order: number
  totalSteps: number
  completedSteps: number
  stages: CaseWorkflowStage[]
}

export interface CaseWorkflow {
  id: string
  name: string
  description: string | null
  sourceWorkflowId: string | null
  startDate: string
  appliedAt: string
  status: string
  totalSteps: number
  completedSteps: number
  currentPhaseOrder: number | null
  phases: CaseWorkflowPhase[]
}

export interface CaseWorkflowResponse {
  workflow: CaseWorkflow | null
  canApply: boolean
  appliedWorkflow: { id: string; name: string } | null
  members: FirmMemberOption[]
  canAssign: boolean
}

export interface MyWorkflowTask {
  id: string
  title: string
  stepType: WorkflowStepType
  phaseName: string | null
  stageName: string | null
  dueDate: string | null
  required: boolean
  workflowName: string | null
  claimType: string | null
  assessmentId: string | null
  leadId: string
}

export async function getCaseWorkflow(leadId: string, config?: PollConfig): Promise<CaseWorkflowResponse> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/workflow`, { retries: 0, ...config })
  return data
}

export async function applyCaseWorkflow(leadId: string, workflowId?: string): Promise<{ workflow: CaseWorkflow | null }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/workflow/apply`, workflowId ? { workflowId } : {})
  return data
}

export async function updateCaseWorkflowStep(
  leadId: string,
  itemId: string,
  status: 'pending' | 'done' | 'skipped'
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/workflow/items/${itemId}`, { status })
  return data
}

export async function editCaseWorkflowStep(
  leadId: string,
  itemId: string,
  fields: { title?: string; description?: string | null; dueDate?: string | null }
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/workflow/items/${itemId}`, fields)
  return data
}

export async function removeCaseWorkflow(leadId: string): Promise<void> {
  await api.delete(`/v1/attorney-dashboard/leads/${leadId}/workflow`)
}

export async function assignCaseWorkflowStep(
  leadId: string,
  itemId: string,
  firmMemberId: string | null
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.patch(
    `/v1/attorney-dashboard/leads/${leadId}/workflow/items/${itemId}/assignee`,
    { firmMemberId }
  )
  return data
}

export async function getMyWorkflowTasks(): Promise<{ tasks: MyWorkflowTask[] }> {
  const { data } = await api.get('/v1/attorney-dashboard/my-workflow-tasks')
  return data
}

export async function addCaseWorkflowStep(
  leadId: string,
  payload: {
    title: string
    description?: string | null
    phaseName?: string | null
    phaseOrder?: number
    stageName?: string | null
    stageOrder?: number
    firmMemberId?: string | null
    dueDate?: string | null
    required?: boolean
  }
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/workflow/items`, payload)
  return data
}

/** Save the full step order of one stage; steps from other stages move into it. */
export async function reorderCaseWorkflowSteps(
  leadId: string,
  payload: { phaseName: string | null; phaseOrder: number | null; stageName: string; stageOrder: number; itemIds: string[] }
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/workflow/reorder`, payload)
  return data
}

export async function deleteCaseWorkflowStep(
  leadId: string,
  itemId: string
): Promise<{ workflow: CaseWorkflow }> {
  const { data } = await api.delete(`/v1/attorney-dashboard/leads/${leadId}/workflow/items/${itemId}`)
  return data
}

// ---- Team time tracking & billing rates ------------------------------------

export type TimeEntryStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'invoiced'

export interface TimeEntry {
  id: string
  assessmentId: string | null
  caseLabel: string | null
  userId: string | null
  firmMemberId: string | null
  attorneyId: string | null
  role: string | null
  workerName: string | null
  workDate: string
  minutes: number
  hours: number
  activityType: string
  description: string | null
  billable: boolean
  hourlyRate: number | null
  amount: number | null
  status: TimeEntryStatus
  approvedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface TimeActivityType {
  value: string
  label: string
}

export interface CaseTimeResponse {
  entries: TimeEntry[]
  canLog: boolean
  isAdmin: boolean
  activityTypes: TimeActivityType[]
  members: Array<{ firmMemberId: string; name: string; role: string }>
  totals: { totalHours: number; billableAmount: number; entryCount: number }
}

export interface TimeEntryInput {
  hours: number
  activityType?: string
  description?: string | null
  billable?: boolean
  workDate?: string
  status?: 'draft' | 'submitted'
  firmMemberId?: string
}

export async function getCaseTime(leadId: string): Promise<CaseTimeResponse> {
  const { data } = await api.get(`/v1/attorney-dashboard/leads/${leadId}/time`)
  return data
}

export async function createCaseTime(leadId: string, payload: TimeEntryInput): Promise<TimeEntry> {
  const { data } = await api.post(`/v1/attorney-dashboard/leads/${leadId}/time`, payload)
  return data
}

export async function updateCaseTime(leadId: string, id: string, payload: Partial<TimeEntryInput>): Promise<TimeEntry> {
  const { data } = await api.patch(`/v1/attorney-dashboard/leads/${leadId}/time/${id}`, payload)
  return data
}

export async function deleteCaseTime(leadId: string, id: string): Promise<void> {
  await api.delete(`/v1/attorney-dashboard/leads/${leadId}/time/${id}`)
}

export interface FirmBillingRatesResponse {
  canManage: boolean
  roles: Array<{ value: string; label: string }>
  activityTypes: TimeActivityType[]
  members: Array<{ firmMemberId: string; userId: string; name: string; role: string; email: string | null }>
  roleRates: Record<string, number>
  memberRates: Record<string, number>
}

export async function getFirmBillingRates(): Promise<FirmBillingRatesResponse> {
  const { data } = await api.get('/v1/firm-dashboard/billing-rates')
  return data
}

export async function saveFirmBillingRates(payload: {
  roleRates: Array<{ role: string; hourlyRate: number | null }>
  memberRates: Array<{ firmMemberId: string; hourlyRate: number | null }>
}): Promise<void> {
  await api.put('/v1/firm-dashboard/billing-rates', payload)
}

export interface FirmTimeFilters {
  from?: string
  to?: string
  firmMemberId?: string
  status?: TimeEntryStatus
  assessmentId?: string
}

export interface FirmTimeResponse {
  canManage: boolean
  members: Array<{ firmMemberId: string; userId: string; name: string; role: string; email: string | null }>
  entries: TimeEntry[]
  totals: {
    totalHours: number
    billableHours: number
    billableAmount: number
    unbilledAmount: number
    pendingApproval: number
    entryCount: number
  }
}

export async function getFirmTimeEntries(filters: FirmTimeFilters = {}): Promise<FirmTimeResponse> {
  const { data } = await api.get('/v1/firm-dashboard/time-entries', {
    params: filters as Record<string, string | undefined>,
  })
  return data
}

export async function updateFirmTimeEntry(id: string, status: TimeEntryStatus): Promise<TimeEntry> {
  const { data } = await api.patch(`/v1/firm-dashboard/time-entries/${id}`, { status })
  return data
}

export async function exportFirmTimeCsv(filters: FirmTimeFilters = {}): Promise<string> {
  const { data } = await api.get('/v1/firm-dashboard/time-entries/export.csv', {
    params: filters as Record<string, string | undefined>,
    responseType: 'blob',
  })
  return URL.createObjectURL(data as Blob)
}

export type BlogPost = {
  id: string
  slug: string
  title: string
  excerpt: string
  body?: string
  published: boolean
  publishedAt: string | null
  createdAt: string
  updatedAt: string
  authorName: string
}

export async function listPublishedBlogPosts(params?: { limit?: number; offset?: number }) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  const qs = search.toString()
  const { data } = await api.get<{ success: boolean; data: BlogPost[]; total: number }>(
    `/v1/blog${qs ? `?${qs}` : ''}`,
  )
  return data
}

export async function getPublishedBlogPost(slug: string) {
  const { data } = await api.get<{ success: boolean; data: BlogPost }>(`/v1/blog/${encodeURIComponent(slug)}`)
  return data.data
}

export async function listAdminBlogPosts(params?: { limit?: number; offset?: number; status?: string }) {
  const search = new URLSearchParams()
  if (params?.limit != null) search.append('limit', String(params.limit))
  if (params?.offset != null) search.append('offset', String(params.offset))
  if (params?.status) search.append('status', params.status)
  const qs = search.toString()
  const { data } = await api.get<{ success: boolean; data: BlogPost[]; total: number }>(
    `/v1/admin/blog${qs ? `?${qs}` : ''}`,
  )
  return data
}

export async function getAdminBlogPost(id: string) {
  const { data } = await api.get<{ success: boolean; data: BlogPost }>(`/v1/admin/blog/${id}`)
  return data.data
}

export async function createAdminBlogPost(payload: {
  title: string
  slug?: string
  excerpt?: string
  body: string
  published?: boolean
}) {
  const { data } = await api.post<{ success: boolean; data: BlogPost }>('/v1/admin/blog', payload)
  return data.data
}

export async function updateAdminBlogPost(
  id: string,
  payload: Partial<{ title: string; slug: string; excerpt: string; body: string; published: boolean }>,
) {
  const { data } = await api.patch<{ success: boolean; data: BlogPost }>(`/v1/admin/blog/${id}`, payload)
  return data.data
}

export async function deleteAdminBlogPost(id: string) {
  await api.delete(`/v1/admin/blog/${id}`)
}

export type AdminPageLink = {
  id: string
  path: string
  url: string
  anchor: string
  kind: 'internal' | 'outbound'
  rel: 'follow' | 'nofollow' | 'sponsored'
  position: number
  active: boolean
  createdAt: string
  updatedAt: string
  createdBy?: { id: string; firstName: string; lastName: string; email: string } | null
}

export async function listAdminPageLinks(path?: string) {
  const { data } = await api.get<{ success: boolean; data: AdminPageLink[] }>('/v1/admin/page-links', {
    params: path ? { path } : undefined,
  })
  return data.data
}

export async function createAdminPageLink(payload: {
  path: string
  url: string
  anchor: string
  kind: AdminPageLink['kind']
  rel?: AdminPageLink['rel']
  active?: boolean
}) {
  const { data } = await api.post<{ success: boolean; data: AdminPageLink }>('/v1/admin/page-links', payload)
  return data.data
}

export async function updateAdminPageLink(
  id: string,
  payload: Partial<Pick<AdminPageLink, 'url' | 'anchor' | 'kind' | 'rel' | 'active' | 'position'>>,
) {
  const { data } = await api.patch<{ success: boolean; data: AdminPageLink }>(`/v1/admin/page-links/${id}`, payload)
  return data.data
}

export async function deleteAdminPageLink(id: string) {
  await api.delete(`/v1/admin/page-links/${id}`)
}

/** Public pages that render a "Further reading" block, served by the web app itself. */
export async function listEditablePages(): Promise<Array<{ path: string; title: string }>> {
  const res = await fetch('/api/editable-pages', { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error('Failed to load page list')
  const body = await res.json()
  return Array.isArray(body?.pages) ? body.pages : []
}
