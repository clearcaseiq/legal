/**
 * ClearCaseIQ Sign client (Workstream A — template library + field editor).
 */
import api from './http'

export type SignTemplateCategory = { key: string; label: string }

export type SignTemplateDocument = {
  id: string
  versionId: string
  kind: string
  fileName: string
  fileMime: string
  fileSize: number
  pageCount: number | null
  sha256: string
  validationStatus: string
  validationNotes: string | null
  hasFile: boolean
  createdAt: string
}

export type SignTemplateVersion = {
  id: string
  templateId: string
  version: number
  status: string
  publishedAt: string | null
  publishedById: string | null
  sha256: string | null
  createdAt: string
  documents: SignTemplateDocument[]
  fields: SignTemplateField[]
}

export type SignTemplate = {
  id: string
  lawFirmId: string
  name: string
  category: string
  description: string | null
  documentType: string | null
  language: string
  status: string
  isDefault: boolean
  createdById: string | null
  createdAt: string
  updatedAt: string
  latestVersion: SignTemplateVersion | null
  publishedVersion: SignTemplateVersion | null
  versionCount: number
}

export type SignTemplateFieldType =
  | 'signature'
  | 'initials'
  | 'full_name'
  | 'first_name'
  | 'last_name'
  | 'email'
  | 'phone'
  | 'address'
  | 'date_signed'
  | 'date'
  | 'text'
  | 'number'
  | 'checkbox'
  | 'radio'
  | 'dropdown'
  | 'case_number'
  | 'attorney_name'
  | 'firm_name'
  | 'fee_percentage'

export type SignRecipientRole =
  | 'plaintiff'
  | 'attorney'
  | 'additional_client'
  | 'representative'
  | 'guardian'
  | 'additional_attorney'
  | 'cc'

export type SignTemplateField = {
  id: string
  fieldKey?: string
  fieldType: SignTemplateFieldType
  page: number
  x: number
  y: number
  width: number
  height: number
  recipientRole: SignRecipientRole
  required: boolean
  readOnly: boolean
  label?: string | null
  dataMappingKey?: string | null
  configJson?: string | null
  sortOrder?: number
}

export async function listSignTemplates(params?: {
  status?: string
  category?: string
  includeArchived?: boolean
}): Promise<{ canManage: boolean; categories: SignTemplateCategory[]; templates: SignTemplate[] }> {
  const { data } = await api.get('/v1/sign/templates', { params })
  return data
}

export async function createSignTemplate(payload: {
  name: string
  category?: string
  description?: string
  documentType?: string | null
  language?: string
  isDefault?: boolean
}): Promise<SignTemplate> {
  const { data } = await api.post('/v1/sign/templates', payload)
  return data
}

export async function getSignTemplate(id: string): Promise<SignTemplate> {
  const { data } = await api.get(`/v1/sign/templates/${id}`)
  return data
}

export async function updateSignTemplate(
  id: string,
  payload: Partial<{
    name: string
    category: string
    description: string | null
    documentType: string | null
    language: string
    isDefault: boolean
  }>,
): Promise<SignTemplate> {
  const { data } = await api.patch(`/v1/sign/templates/${id}`, payload)
  return data
}

export async function publishSignTemplate(id: string, versionId?: string): Promise<SignTemplate> {
  const { data } = await api.post(`/v1/sign/templates/${id}/publish`, { versionId })
  return data
}

export async function archiveSignTemplate(id: string): Promise<SignTemplate> {
  const { data } = await api.post(`/v1/sign/templates/${id}/archive`)
  return data
}

export async function createSignTemplateDraftVersion(id: string): Promise<SignTemplateVersion> {
  const { data } = await api.post(`/v1/sign/templates/${id}/versions`)
  return data
}

export async function uploadSignTemplatePdf(id: string, file: File): Promise<{
  validation: { status: string; notes: string[]; pageCount: number | null }
  document: SignTemplateDocument
  template: SignTemplate
}> {
  const form = new FormData()
  form.append('file', file)
  const { data } = await api.post(`/v1/sign/templates/${id}/upload`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return data
}

export async function getSignTemplateFields(
  id: string,
  versionId?: string,
): Promise<{
  versionId: string | null
  fields: SignTemplateField[]
  fieldTypes: SignTemplateFieldType[]
  recipientRoles: SignRecipientRole[]
}> {
  const { data } = await api.get(`/v1/sign/templates/${id}/fields`, {
    params: versionId ? { versionId } : undefined,
  })
  return data
}

export async function saveSignTemplateFields(
  id: string,
  fields: SignTemplateField[],
  versionId?: string | null,
): Promise<{ versionId: string; fields: SignTemplateField[] }> {
  const { data } = await api.put(`/v1/sign/templates/${id}/fields`, { fields, versionId })
  return data
}

/** Object URL for the latest validated PDF on a Sign template (revoke when done). */
export async function getSignTemplatePdfObjectUrl(templateId: string, documentId: string): Promise<string> {
  const { data } = await api.get(`/v1/sign/templates/${templateId}/documents/${documentId}`, {
    responseType: 'blob',
  })
  return URL.createObjectURL(data)
}

export function pickValidatedPdfDocument(template: SignTemplate): SignTemplateDocument | null {
  const version = template.latestVersion || template.publishedVersion
  if (!version) return null
  return (
    version.documents.find((d) => d.kind === 'original' && d.validationStatus === 'validated') ||
    version.documents.find((d) => d.validationStatus === 'validated') ||
    null
  )
}

export type SignEnvelopeListItem = {
  id: string
  title: string
  status: string
  documentType?: string | null
  signingUrl?: string | null
  countersignUrl?: string | null
  leadId: string | null
  attorneyId: string | null
  sentAt: string | null
  completedAt: string | null
  expiresAt?: string | null
  recipients: Array<{
    id: string
    role: string
    name: string
    email: string
    status: string
    routingOrder: number
    declineReason?: string | null
  }>
  retainerAgreement: {
    id: string
    retainerStatus: string
    engagementConfirmedAt: string | null
  } | null
}

export type SignEnvelopeEvent = {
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

export async function listSignEnvelopeEvents(envelopeId: string): Promise<{ events: SignEnvelopeEvent[] }> {
  const { data } = await api.get(`/v1/sign/envelopes/${envelopeId}/events`)
  return data
}

export async function listSignEnvelopes(): Promise<{ envelopes: SignEnvelopeListItem[] }> {
  const { data } = await api.get('/v1/sign/envelopes')
  return data
}

export async function createSignEnvelope(payload: {
  leadId: string
  templateId: string
  attorneyId?: string
  title?: string
  signingOrder?: 'sequential' | 'parallel'
  fieldOverrides?: Record<string, string>
}): Promise<{
  envelopeId: string
  documentEnvelopeId: string
  plaintiffSigningUrl: string
  attorneySigningUrl: string
  missingMappings: string[]
}> {
  const { data } = await api.post('/v1/sign/envelopes', payload)
  return data
}

export async function confirmSignRetainerEngagement(retainerId: string): Promise<{ ok: boolean; retained: boolean }> {
  const { data } = await api.post(`/v1/sign/retainers/${retainerId}/confirm-engagement`)
  return data
}

export async function voidSignEnvelope(envelopeId: string, reason?: string): Promise<{ ok: boolean }> {
  const { data } = await api.post(`/v1/sign/envelopes/${envelopeId}/void`, { reason })
  return data
}

export async function remindSignEnvelope(
  envelopeId: string,
  opts?: { channel?: 'email' | 'text' },
): Promise<{ ok: boolean; channel?: string; deliveredTo?: string }> {
  const { data } = await api.post(`/v1/sign/envelopes/${envelopeId}/remind`, {
    channel: opts?.channel || 'email',
  })
  return data
}

export async function correctSignSignerEmail(
  envelopeId: string,
  email: string,
  name?: string,
): Promise<{ ok: boolean; signerEmail: string; signerName?: string | null; signingUrl?: string | null }> {
  const { data } = await api.post(`/v1/sign/envelopes/${envelopeId}/correct-email`, {
    email,
    name,
  })
  return data
}

export async function retrySignFinalization(
  envelopeId: string,
): Promise<{ ok: boolean; result: 'succeeded' | 'failed' | 'dead' }> {
  const { data } = await api.post(`/v1/sign/envelopes/${envelopeId}/retry-finalization`)
  return data
}

export async function downloadSignEnvelopeFile(
  envelopeId: string,
  kind: 'completed' | 'certificate' = 'completed',
  opts?: { assessmentId?: string; fileName?: string },
): Promise<void> {
  const { data } = await api.get(`/v1/sign/envelopes/${envelopeId}/download`, {
    params: { kind, assessmentId: opts?.assessmentId },
    responseType: 'blob',
  })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = opts?.fileName || `${kind}.pdf`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export async function listMySignEnvelopes(assessmentId: string): Promise<{ envelopes: SignEnvelopeListItem[] }> {
  const { data } = await api.get('/v1/sign/envelopes/mine', { params: { assessmentId } })
  return data
}

export type SignSessionTerminal = {
  kind: 'signed' | 'declined' | 'voided' | 'expired' | 'revoked'
  message: string
  canDownloadArtifacts: boolean
  allSigned: boolean
}

export type SignSessionFirm = {
  name: string
  logoUrl: string | null
  phone: string | null
  email: string | null
  website: string | null
  attorneyName: string | null
  attorneyEmail: string | null
  attorneyPhone: string | null
}

export type SignSessionKeyTerm = {
  key: string
  label: string
  value: string
  /** Phrases searched in the PDF text to link the term to its clause. */
  findText: string[]
}

export type SignSessionPayload = {
  envelopeId: string
  title: string
  status: string
  documentType?: string | null
  /** Guest signing-link TTL (session token). */
  sessionExpiresAt?: string | null
  /** Envelope-level deadline (may be later than the session link). */
  envelopeExpiresAt?: string | null
  recipient: { id: string; name: string; email: string; role: string; status: string }
  consent: { version: string; text: string; textHash?: string; accepted: boolean; requiresRenewal?: boolean }
  fields: Array<{
    id: string
    fieldType: string
    page: number
    x: number
    y: number
    width: number
    height: number
    required: boolean
    readOnly: boolean
    label: string | null
    frozenValue: string | null
    recipientId: string | null
    configJson?: string | null
    /** Prior signer completed this field (shown as ink on the page). */
    completed?: boolean
    submittedValueText?: string | null
    /** Token-scoped PNG path for signature/initials already on file. */
    imageUrl?: string | null
    completedByRole?: string | null
  }>
  document: { id?: string; pageCount?: number | null; available: boolean }
  firm?: SignSessionFirm | null
  keyTerms?: SignSessionKeyTerm[]
  /** Soft reopen after the guest already finished or the link was closed out. */
  terminal?: SignSessionTerminal | null
}

/** Absolute or same-origin URL for a completed signature/initials image. */
export function signSessionFieldImageSrc(imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null
  if (/^https?:\/\//i.test(imageUrl)) return imageUrl
  const origin = (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_API_URL
    ? process.env.NEXT_PUBLIC_API_URL
    : ''
  )
    .trim()
    .replace(/\/+$/, '')
  if (origin) return `${origin}${imageUrl.startsWith('/') ? imageUrl : `/${imageUrl}`}`
  return imageUrl.startsWith('/') ? imageUrl : `/${imageUrl}`
}

/** Public session APIs — token is the credential (no auth header). */
export async function getSignSession(token: string): Promise<SignSessionPayload> {
  const { data } = await api.get(`/v1/sign/sessions/${encodeURIComponent(token)}`)
  return data
}

export async function getSignSessionPdfObjectUrl(token: string): Promise<string> {
  const { data } = await api.get(`/v1/sign/sessions/${encodeURIComponent(token)}/document`, {
    responseType: 'blob',
  })
  return URL.createObjectURL(data)
}

export async function acceptSignSessionConsent(token: string): Promise<{ ok: boolean }> {
  const { data } = await api.post(`/v1/sign/sessions/${encodeURIComponent(token)}/consent`)
  return data
}

export async function completeSignSession(
  token: string,
  payload: {
    fieldValues: Array<{ fieldId: string; valueText?: string; valueType?: string }>
    signatureDataUrl?: string | null
    initialsDataUrl?: string | null
    /** Signer's IANA time zone; the server uses it to stamp signature-date fields. */
    timeZone?: string | null
  },
): Promise<{ ok: boolean; envelopeStatus: string; allSigned: boolean }> {
  const { data } = await api.post(`/v1/sign/sessions/${encodeURIComponent(token)}/complete`, payload)
  return data
}

export async function declineSignSession(token: string, reason?: string): Promise<{ ok: boolean }> {
  const { data } = await api.post(`/v1/sign/sessions/${encodeURIComponent(token)}/decline`, { reason })
  return data
}

export async function getSignSessionArtifactStatus(
  token: string,
): Promise<{ envelopeStatus: string; completed: boolean; certificate: boolean; failed?: boolean }> {
  const { data } = await api.get(`/v1/sign/sessions/${encodeURIComponent(token)}/artifacts`)
  return data
}

export async function downloadSignSessionArtifact(
  token: string,
  kind: 'completed' | 'certificate' = 'completed',
  opts?: { fileName?: string },
): Promise<void> {
  const { data } = await api.get(`/v1/sign/sessions/${encodeURIComponent(token)}/download`, {
    params: { kind },
    responseType: 'blob',
  })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = opts?.fileName || `${kind}.pdf`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
