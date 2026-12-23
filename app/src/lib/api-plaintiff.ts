import api from './http'
import { apiDebug } from './debug'
import { getAttribution } from './attribution'
import { currentIntakeVisitId } from './intakeVisit'
import { getCaseClaimToken, saveCaseClaimToken } from './pendingRegistration'

const freshParams = () => ({ _: Date.now() })

/** Lets a guest who just sent a case keep reading the report without signing in. */
function caseClaimHeaders(assessmentId: string): Record<string, string> | undefined {
  const token = getCaseClaimToken(assessmentId)
  return token ? { 'X-Case-Claim': token } : undefined
}

function uploadClaimHeaders(formData: FormData): Record<string, string> {
  const assessmentId = formData.get('assessmentId')
  return (typeof assessmentId === 'string' && caseClaimHeaders(assessmentId)) || {}
}

export type PlaintiffMedicalReviewStatus = 'pending' | 'confirmed' | 'skipped'

export interface PlaintiffMedicalReviewEdit {
  eventId: string
  correctedDate?: string
  correctedProvider?: string
  correctedLabel?: string
  correctedDetails?: string
  hideEvent?: boolean
  plaintiffNote?: string
}

export interface PlaintiffMedicalReviewEvent {
  id: string
  date: string | null
  label: string
  source: 'incident' | 'treatment' | 'evidence' | 'medical_record'
  details?: string
  provider?: string
  amount?: number
  sourceFileId?: string
  sourceFileName?: string
  extractionConfidence?: 'documented' | 'estimated' | 'needs_review'
  confidence: 'documented' | 'estimated' | 'needs_review'
  uncertaintyNote?: string
  plaintiffNote?: string
}

export interface PlaintiffMedicalReviewItem {
  key: string
  label: string
  priority: 'high' | 'medium' | 'low'
  guidance: string
}

export interface PlaintiffMedicalReviewPayload {
  chronology: PlaintiffMedicalReviewEvent[]
  missingItems: {
    important: PlaintiffMedicalReviewItem[]
    helpful: PlaintiffMedicalReviewItem[]
  }
  review: {
    status: PlaintiffMedicalReviewStatus
    confirmedAt?: string
    skippedAt?: string
    skipReason?: string
    edits: PlaintiffMedicalReviewEdit[]
  }
}

export const analyzeCaseWithChatGPT = async (assessmentId: string) => {
  apiDebug.log('Starting ChatGPT analysis for assessment:', assessmentId)
  const response = await api.post(`/v1/chatgpt/analyze/${assessmentId}`, undefined, { headers: caseClaimHeaders(assessmentId) })
  apiDebug.log('ChatGPT analysis completed:', response.data)
  return response.data
}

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

export interface IntakeLeadPayload {
  email?: string
  phone?: string
  injuryType?: string
  venueState?: string
  venueCounty?: string
  currentStep?: string
  formSnapshot?: Record<string, unknown>
  assessmentId?: string
  status?: 'in_progress' | 'completed'
  /** Which SMS disclosure version and language were shown beside the phone field. */
  smsConsent?: { version: string; locale: string }
}

/**
 * Attribution is attached here rather than by the caller, and only on create.
 *
 * The server ignores it on update, because first touch is the point: the
 * campaign that brought someone in is the one that earned the case. Doing it in
 * one place means a second call site cannot forget it.
 */
export async function createIntakeLead(payload: IntakeLeadPayload, captchaToken?: string): Promise<string> {
  const attribution = getAttribution()
  const visitId = currentIntakeVisitId()
  const { data } = await api.post('/v1/intake-leads', {
    ...payload,
    ...(attribution ? { attribution } : {}),
    ...(visitId ? { visitId } : {}),
    ...(captchaToken ? { captchaToken } : {}),
  })
  return data.id
}

/** Whether Turnstile is on, and the public site key to render it with. */
export async function getCaptchaConfig(): Promise<{ enabled: boolean; siteKey: string | null }> {
  const { data } = await api.get('/v1/intake-leads/captcha-config')
  return data
}

export async function updateIntakeLead(id: string, payload: IntakeLeadPayload) {
  const { data } = await api.patch(`/v1/intake-leads/${id}`, payload)
  return data
}

export interface IntakeLeadResume {
  id: string
  status?: string | null
  email?: string | null
  phone?: string | null
  currentStep?: string | null
  injuryType?: string | null
  venueState?: string | null
  venueCounty?: string | null
  assessmentId?: string | null
  formSnapshot?: Record<string, unknown> | null
}

export async function getIntakeLead(id: string): Promise<IntakeLeadResume> {
  const { data } = await api.get(`/v1/intake-leads/${id}`)
  return data
}

export interface ZipCountyLookup {
  zip: string
  state: string
  /** Largest share of the ZIP's land area first. */
  counties: { state: string; county: string }[]
}

/** Resolves to null for an unknown ZIP. */
export async function lookupZipCounties(zip: string): Promise<ZipCountyLookup | null> {
  try {
    const { data } = await api.get(`/v1/geo/zip/${encodeURIComponent(zip)}`)
    return data
  } catch (error: any) {
    if (error?.response?.status === 404) return null
    throw error
  }
}

export interface AssessmentValuationPreview {
  settlement: { low: number; expected: number; high: number }
  trial: { low: number; expected: number; high: number }
  liabilityGrade: string
  documentationScore: number
  modelVersion: string
  preliminary: true
}

/**
 * What the case is worth, before it has been created.
 *
 * Takes the same payload as createAssessment on purpose. The final intake step
 * needs a figure and used to compute one itself, which disagreed with the band
 * the claimant saw on their snapshot moments later. Sending the submit payload
 * means both the preview and the stored valuation are the same engine reading
 * the same facts. Nothing is written server-side.
 */
export async function previewAssessmentValuation(payload: any): Promise<AssessmentValuationPreview> {
  const { data } = await api.post('/v1/assessments/preview', payload)
  return data
}

const SUBMIT_KEY_STORAGE = 'intake_submit_idempotency_key_v1'
const SUBMIT_FINGERPRINT_STORAGE = 'intake_submit_fingerprint_v1'

function randomSubmitKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** Detects edits between submit attempts; not a security control. */
export function payloadFingerprint(payload: unknown): string {
  const text = JSON.stringify(payload) ?? ''
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x5bd1e995)
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}:${text.length}`
}

/**
 * One key per intake draft, kept in storage so a retry after a timeout or a
 * reload resolves to the case the first submit created rather than a second one.
 */
export function getSubmitIdempotencyKey(): string {
  try {
    const existing = localStorage.getItem(SUBMIT_KEY_STORAGE)
    if (existing) return existing
    const key = randomSubmitKey()
    localStorage.setItem(SUBMIT_KEY_STORAGE, key)
    return key
  } catch {
    return randomSubmitKey()
  }
}

export function clearSubmitIdempotencyKey(): void {
  try {
    localStorage.removeItem(SUBMIT_KEY_STORAGE)
    localStorage.removeItem(SUBMIT_FINGERPRINT_STORAGE)
  } catch {
    /* ignore quota / private mode */
  }
}

/** The fingerprint of the first attempt made with the current key. */
function firstAttemptFingerprint(current: string): string {
  try {
    const recorded = localStorage.getItem(SUBMIT_FINGERPRINT_STORAGE)
    if (recorded) return recorded
    localStorage.setItem(SUBMIT_FINGERPRINT_STORAGE, current)
  } catch {
    /* ignore quota / private mode */
  }
  return current
}

export type AssessmentSubmitResult = {
  assessmentId: string
  referenceCode: string | null
  /** The server returned a case an earlier attempt with this draft's key had already created. */
  replayed: boolean
  /** Replayed, and the answers differ from the attempt that created the case. */
  answersChangedSinceCreated: boolean
}

export async function submitIntakeAssessment(payload: any): Promise<AssessmentSubmitResult> {
  const key = getSubmitIdempotencyKey()
  const fingerprint = payloadFingerprint(payload)
  const firstFingerprint = firstAttemptFingerprint(fingerprint)
  const { assessmentId, referenceCode, replayed } = await postAssessment(payload, key)
  return {
    assessmentId,
    referenceCode,
    replayed,
    answersChangedSinceCreated: replayed && firstFingerprint !== fingerprint,
  }
}

async function postAssessment(payload: any, idempotencyKey?: string) {
  apiDebug.log('createAssessment called with payload:', payload)
  try {
    const response = await api.post(
      '/v1/assessments',
      payload,
      idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined,
    )
    const data = response.data
    apiDebug.log('createAssessment success:', data)
    const assessmentId = extractAssessmentId(data)
    if (!assessmentId) {
      apiDebug.error('createAssessment returned unexpected response shape:', data)
      throw new Error('Assessment was created but the API response did not include a valid ID.')
    }
    if (typeof data?.claim_token === 'string') saveCaseClaimToken(assessmentId, data.claim_token)
    return {
      assessmentId,
      referenceCode: typeof data?.reference_code === 'string' ? data.reference_code : null,
      replayed: data?.replayed === true,
    }
  } catch (error: any) {
    apiDebug.error('createAssessment failed:', error?.message)
    apiDebug.error('Error details:', error.response?.data)
    throw error
  }
}

export async function createAssessment(payload: any, options: { idempotencyKey?: string } = {}) {
  return (await postAssessment(payload, options.idempotencyKey)).assessmentId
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

export async function saveDamageEstimates(id: string, payload: {
  medicalBillsEstimate?: number
  lostWagesEstimate?: number
  outOfPocketEstimate?: number
  propertyDamageEstimate?: number
  futureTreatmentEstimate?: number
  notes?: string
}) {
  const { data } = await api.post(`/v1/assessments/${id}/damage-estimates`, payload, { headers: caseClaimHeaders(id) })
  return data
}

/**
 * The claimant reports whether they are still receiving care.
 *
 * Answering no is what completes the Treatment milestone on their case status;
 * before this existed only the firm could record it, and on a case where nobody
 * did the milestone never completed.
 */
export async function saveTreatmentStatus(id: string, stillTreating: boolean) {
  const { data } = await api.post(`/v1/assessments/${id}/treatment-status`, { stillTreating }, { headers: caseClaimHeaders(id) })
  return data as { ok: boolean; stillTreating: boolean; caseStage: string | null }
}

export async function getAssessment(id: string, options?: { skipAuth?: boolean }) {
  const { data } = await api.get(`/v1/assessments/${id}`, {
    params: freshParams(),
    skipAuth: options?.skipAuth,
    headers: caseClaimHeaders(id),
  })
  return data
}

/** Email/phone from the results page for a claimant who skipped them at intake. Never replaces what is on file. */
export async function saveResultsContact(
  id: string,
  contact: { email?: string; phone?: string; smsConsent?: { version: string; locale?: string } },
) {
  const { data } = await api.post(`/v1/assessments/${id}/contact`, contact, { headers: caseClaimHeaders(id) })
  return data as { saved: string[]; alreadyOnFile: string[] }
}

export async function getAssessmentCommandCenter(id: string) {
  const { data } = await api.get(`/v1/assessments/${id}/command-center`, {
    params: freshParams(),
    headers: caseClaimHeaders(id),
  })
  return data
}

export async function getMedicalChronology(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/medical-chronology`, {
    params: freshParams(),
    headers: caseClaimHeaders(assessmentId),
  })
  return data.chronology
}

export async function getCasePreparation(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/case-preparation`, {
    params: freshParams(),
    headers: caseClaimHeaders(assessmentId),
  })
  return data
}

export async function getPlaintiffMedicalReview(assessmentId: string): Promise<PlaintiffMedicalReviewPayload> {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/plaintiff-medical-review`, {
    params: freshParams(),
    headers: caseClaimHeaders(assessmentId),
  })
  return data
}

export async function savePlaintiffMedicalReview(
  assessmentId: string,
  payload: {
    status?: PlaintiffMedicalReviewStatus
    skipReason?: string
    edits?: PlaintiffMedicalReviewEdit[]
  },
): Promise<PlaintiffMedicalReviewPayload> {
  const { data } = await api.post(`/v1/case-insights/assessments/${assessmentId}/plaintiff-medical-review`, payload, {
    headers: caseClaimHeaders(assessmentId),
  })
  return data
}

/**
 * A value a case specialist took down on a call, waiting for the claimant to
 * say whether it is right. Nothing is on the case until they answer.
 */
export interface FactConfirmation {
  id: string
  path: string | null
  label: string
  type: 'string' | 'number' | 'boolean'
  /** What the claimant already had. Null when they never answered this. */
  currentValue: string | null
  /** What the specialist heard. */
  proposedValue: string | null
  proposedBy: string | null
  proposedAt: string
}

export async function getFactConfirmations(assessmentId: string): Promise<FactConfirmation[]> {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/fact-confirmations`, {
    params: freshParams(),
  })
  return data.confirmations ?? []
}

export async function respondToFactConfirmation(
  assessmentId: string,
  proposalId: string,
  payload: { decision: 'confirm' | 'decline'; note?: string },
): Promise<FactConfirmation[]> {
  const { data } = await api.post(
    `/v1/case-insights/assessments/${assessmentId}/fact-confirmations/${proposalId}`,
    payload,
  )
  return data.confirmations ?? []
}

export async function getSettlementBenchmarks(assessmentId: string) {
  const { data } = await api.get(`/v1/case-insights/assessments/${assessmentId}/settlement-benchmarks`, {
    params: freshParams(),
    headers: caseClaimHeaders(assessmentId),
  })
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

/**
 * Claim a case from an emailed "claim your case" link. The signed token names
 * the exact assessment; the server transfers it to the now-authenticated user
 * under the same rules as associate. Returns the claimed assessment id.
 */
/**
 * Who an emailed claim link was addressed to, for prefilling the sign-up form.
 *
 * Unauthenticated, because the person it exists for has no account yet. Returns
 * `alreadyClaimed` when a real account already holds the case, which is the one
 * outcome where offering to register would be a dead end.
 */
export async function lookupClaimInvite(token: string) {
  const { data } = await api.post('/v1/assessments/claim/lookup', { token })
  return data as { alreadyClaimed: boolean; email: string | null; firstName: string | null }
}

export async function claimAssessmentByToken(token: string) {
  const { data } = await api.post('/v1/assessments/claim', { token })
  return data as { claimed: boolean; assessmentId: string; reference_code?: string | null }
}

/** Ask for a code at the case's original address when signing up under a different email. */
export async function requestClaimVerification(assessmentId: string, email: string) {
  const { data } = await api.post(`/v1/assessments/${encodeURIComponent(assessmentId)}/claim-verification`, { email })
  return data as { required: boolean; channel?: 'email' | 'sms'; destination?: string; resendAfterSeconds?: number; devCode?: string }
}

export async function confirmClaimVerification(assessmentId: string, code: string) {
  const { data } = await api.post(`/v1/assessments/${encodeURIComponent(assessmentId)}/claim-verification/verify`, { code })
  return data as { claim_token: string }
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
    /** Sent after a CASE_ALREADY_SUBMITTED answer, when the claimant says this is a different incident. */
    confirmSeparateCase?: boolean
  }
) {
  const { data } = await api.post(`/v1/assessments/${assessmentId}/submit-for-review`, contactInfo || {}, {
    headers: caseClaimHeaders(assessmentId),
  })
  return data as { ok: boolean; submitted: boolean; reference_code?: string | null; claim_token?: string; awaitingAttorneyApproval?: boolean }
}

export interface CaseSubmitOtpChallenge {
  required: boolean
  channel?: 'sms' | 'email'
  destination?: string
  expiresAt?: string
  resendAfterSeconds?: number
  /** Only from non-production servers with no email/SMS provider. */
  devCode?: string
}

/** Send the one-time code the claimant enters before the case goes to attorneys. */
export async function requestCaseSubmitOtp(
  assessmentId: string,
  contact: { email?: string; phone?: string; preferredContactMethod?: 'phone' | 'text' | 'email' },
  captchaToken?: string,
): Promise<CaseSubmitOtpChallenge> {
  const { data } = await api.post(
    `/v1/assessments/${assessmentId}/submit-otp`,
    captchaToken ? { ...contact, captchaToken } : contact,
  )
  return data
}

export interface ContactDuplicateCheck {
  email: { exists: boolean; registered: boolean } | null
  phone: { exists: boolean; sameAccountAsEmail: boolean } | null
}

/** Whether an email / phone is already on a claimant account (no case details are revealed). */
export async function checkContactDuplicates(contact: { email?: string; phone?: string }): Promise<ContactDuplicateCheck> {
  const { data } = await api.post('/v1/intake-leads/contact-check', contact)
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

export async function predict(assessmentId: string) {
  const { data } = await api.post('/v1/predict', { assessmentId })
  return data
}

export async function searchAttorneys(params: { venue?: string; claim_type?: string; limit?: number }) {
  const { data } = await api.get('/v1/attorneys/search', {
    params: { ...params, _: Date.now() },
    headers: { 'Cache-Control': 'no-cache' },
  })
  return data
}

// Admin-configured wave sizing (how many attorney choices the plaintiff sees on
// the Case Snapshot popup). Public + non-sensitive; defaults keep the popup
// working if the request fails (#219).
export async function getWaveConfig(): Promise<{ maxAttorneysWave1: number; maxAttorneysWave2: number; maxAttorneysWave3: number }> {
  try {
    const { data } = await api.get('/v1/attorneys/wave-config')
    return {
      maxAttorneysWave1: Number(data?.maxAttorneysWave1) || 3,
      maxAttorneysWave2: Number(data?.maxAttorneysWave2) || 5,
      maxAttorneysWave3: Number(data?.maxAttorneysWave3) || 10,
    }
  } catch {
    return { maxAttorneysWave1: 3, maxAttorneysWave2: 5, maxAttorneysWave3: 10 }
  }
}

export async function calculateSOL(
  incidentDate: string,
  venue: { state: string; county?: string },
  claimType: string,
  known: { defendantType?: 'private' | 'government'; facts?: Record<string, unknown> } = {},
) {
  const { data } = await api.post('/v1/sol/calculate', { incidentDate, venue, claimType, ...known })
  return data
}

export async function getSimilarCaseOutcomes(assessmentId: string) {
  const { data } = await api.get(`/v1/smart-recommendations/similar-cases/${assessmentId}`)
  return data
}

export async function uploadEvidenceFile(formData: FormData) {
  const { data } = await api.post('/v1/evidence/upload', formData, {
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

/** Ephemeral document extraction (no persistence). Returns { extraction: { status, dollarAmounts, totalAmount, wage? } }. */
export async function extractEvidenceData(formData: FormData) {
  const { data } = await api.post('/v1/evidence/extract-precheck', formData, {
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
  params.append('_', String(Date.now()))

  const { data } = await api.get(`/v1/evidence?${params.toString()}`)
  return data
}

export async function processEvidenceFile(fileId: string, assessmentId?: string) {
  const headers = assessmentId ? caseClaimHeaders(assessmentId) : undefined
  const { data } = await api.post(`/v1/evidence/${fileId}/process`, undefined, { headers })
  return data
}
