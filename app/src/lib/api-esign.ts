import api from './http'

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

export interface EsignProviderMeta {
  id: string
  label: string
  configured: boolean
  hipaaCapable: boolean
  notes?: string
  docsUrl?: string
}

export interface DocumentEnvelope {
  id: string
  documentType: string
  title: string
  signerName: string
  signerEmail: string
  status: EnvelopeStatus
  provider: string
  signingUrl?: string | null
  signedFilePath?: string | null
  auditTrailUrl?: string | null
  sentAt?: string | null
  viewedAt?: string | null
  signedAt?: string | null
  declinedAt?: string | null
  /** Guest-provided decline reason (ClearCaseIQ Sign). */
  declineReason?: string | null
  expiresAt?: string | null
  createdAt: string
  updatedAt?: string
  /** Firm template this was sent from, and its version number at send time. */
  templateId?: string | null
  templateVersion?: number | null
  /** Attorney who countersigns after the client (retainers). */
  countersignerName?: string | null
  countersignerEmail?: string | null
  countersignUrl?: string | null
  /** The client has signed; a countersignature may still be pending. */
  clientSignedAt?: string | null
  /** ClearCaseIQ Sign retainer row (FR-021 confirm-engagement). */
  retainerAgreement?: {
    id: string
    retainerStatus: string
    engagementConfirmedAt: string | null
    signStatus?: string
  } | null
}

export type Countersigner = { name: string; email: string }

export interface SigningDefaults {
  firmName?: string
  attorneyName?: string
  attorneyEmail?: string
  contingencyPercent?: number
}

export interface CreateHipaaAuthorizationPayload {
  signerName: string
  signerEmail: string
  clientDob?: string
  recordsCustodian?: string
  recordsDateRange?: string
  provider?: string
}

/** Only the e-signature tools configured on this server (drives the picker). */
export const getEsignProviders = async (): Promise<EsignProviderMeta[]> => {
  const res = await api.get('/v1/documents/providers')
  return res.data.providers
}

export const listEnvelopes = async (leadId: string): Promise<DocumentEnvelope[]> => {
  const res = await api.get(`/v1/documents/leads/${leadId}/envelopes`)
  return res.data.envelopes
}

export const createHipaaAuthorization = async (
  leadId: string,
  payload: CreateHipaaAuthorizationPayload
): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/hipaa-authorization`, payload)
  return res.data.envelope
}

export interface CreatePoliceReportAuthorizationPayload {
  signerName: string
  signerEmail: string
  clientDob?: string
  firmName?: string
  attorneyName?: string
  agencyName?: string
  reportNumber?: string
  incidentDate?: string
  incidentVenue?: string
  provider?: string
}

/** Send a CA police/incident report authorization for the client to sign. */
export const createPoliceReportAuthorization = async (
  leadId: string,
  payload: CreatePoliceReportAuthorizationPayload,
): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/police-report-authorization`, payload)
  return res.data.envelope
}

/** Check Collect Police/incident report: report on file and/or client auth status. */
export const checkPoliceReportCollect = async (
  leadId: string,
): Promise<{
  reportOnFile: boolean
  authSigned: boolean
  authSent: boolean
  completedTasks: number
  evidenceFileId: string | null
  authEnvelopeId: string | null
  authTitle: string | null
}> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/check-police-report`)
  return res.data
}

/** Collect medical records / bills: complete tasks when matching evidence is on file. */
export const checkEvidenceCollect = async (
  leadId: string,
  kind: 'medical_records' | 'bills',
): Promise<{
  onFile: boolean
  completedTasks: number
  evidenceFileId: string | null
  label: string
}> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/check-evidence-collect`, { kind })
  return res.data
}

export interface CreateRetainerAgreementPayload {
  signerName: string
  signerEmail: string
  firmName?: string
  attorneyName?: string
  contingencyPercent?: number
  costsResponsibility?: string
  scope?: string
  provider?: string
  countersigner?: Countersigner
}

export const createRetainerAgreement = async (
  leadId: string,
  payload: CreateRetainerAgreementPayload
): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/retainer`, payload)
  return res.data.envelope
}

// Download the executed (signed) PDF for an envelope as a blob so the browser
// saves it with a sensible filename in every environment (the route is
// attorney-authenticated, so the Bearer token must ride along).
export const downloadSignedEnvelope = async (envelopeId: string, fileName: string): Promise<void> => {
  const { data } = await api.get<Blob>(`/v1/documents/envelopes/${envelopeId}/signed`, {
    responseType: 'blob',
  })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName || 'signed-document.pdf'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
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
export const listEnvelopeSignEvents = async (
  leadId: string,
  envelopeId: string,
): Promise<{ events: DocumentEnvelopeSignEvent[] }> => {
  const { data } = await api.get(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/events`)
  return data
}

/** ClearCaseIQ Sign Certificate of Completion (bridged DocumentEnvelope id). */
export const downloadEnvelopeCertificate = async (envelopeId: string, fileName: string): Promise<void> => {
  const { data } = await api.get<Blob>(`/v1/documents/envelopes/${envelopeId}/certificate`, {
    responseType: 'blob',
  })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName || 'certificate-coc.pdf'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export type PacketSignType = 'retainer' | 'hipaa_authorization'

export interface SendClientPacketPayload {
  uploads: string[]
  sign: Array<{ type: PacketSignType; templateId?: string | null }>
  delivery: 'email' | 'text'
  customMessage?: string
  countersigner?: Countersigner
}

export interface SendClientPacketResult {
  ok: true
  documentRequestId: string
  link: string
  uploads: string[]
  alreadyRequested: string[]
  envelopes: Array<{ id: string; type: PacketSignType; title: string }>
  failed: Array<{ type: PacketSignType; error: string }>
  delivered: boolean
  deliveredTo: string
}

/** One client packet: documents to sign + files to upload, behind one link. */
export const sendClientPacket = async (
  leadId: string,
  payload: SendClientPacketPayload,
): Promise<SendClientPacketResult> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/client-packet`, payload)
  return res.data
}

/** Signing defaults (firm/attorney/contingency) to prefill the send form. */
export const getSigningDefaults = async (leadId: string): Promise<SigningDefaults> => {
  const res = await api.get(`/v1/documents/leads/${leadId}/defaults`)
  return res.data.defaults
}

/** Poll open envelopes against the provider and return the refreshed list. */
export const refreshEnvelopes = async (leadId: string): Promise<DocumentEnvelope[]> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/envelopes/refresh`)
  return res.data.envelopes
}

/** Check whether a retainer is signed; completes Confirm-signed tasks when yes. */
export const confirmRetainerSigned = async (
  leadId: string,
): Promise<{
  signed: boolean
  completedTasks: number
  alreadyDone: boolean
  envelopeId: string | null
  title: string | null
  signedAt: string | null
  signerEmail: string | null
}> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/confirm-retainer-signed`)
  return res.data
}

export interface CountersignQueueItem {
  id: string
  leadId: string
  title: string
  documentType: string
  clientName: string
  clientSignedAt: string
  countersignUrl: string | null
  caseLink: string
}

/** Agreements across your cases that the client signed and that wait on your countersignature. */
export const getCountersignQueue = async (): Promise<CountersignQueueItem[]> => {
  const { data } = await api.get('/v1/documents/countersign-queue')
  return data?.items ?? []
}

/** Have the e-signature provider re-send the countersigner's signing email. */
export const resendCountersignEmail = async (envelopeId: string): Promise<void> => {
  await api.post(`/v1/documents/envelopes/${envelopeId}/resend-countersign`)
}

/** Nudge the current signer (re-send the signing email). */
export const remindEnvelope = async (leadId: string, envelopeId: string): Promise<void> => {
  await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/remind`)
}

/** Text the client a no-login link to sign (a first send or, with `reminder`, a nudge). */
export const textEnvelope = async (
  leadId: string,
  envelopeId: string,
  opts: { reminder?: boolean } = {},
): Promise<{ deliveredTo: string }> => {
  const { data } = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/text`, opts)
  return data
}

/** Cancel/void an outstanding envelope. */
export const voidEnvelope = async (leadId: string, envelopeId: string): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/void`)
  return res.data.envelope
}

/** Delete a signature request (the server cancels it first if still open). */
export const deleteEnvelope = async (leadId: string, envelopeId: string): Promise<void> => {
  await api.delete(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}`)
}

/** Correct the signer's email on an in-flight envelope and re-send. */
export const correctSignerEmail = async (
  leadId: string,
  envelopeId: string,
  signerEmail: string,
  signerName?: string
): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/correct-email`, {
    signerEmail,
    signerName,
  })
  return res.data.envelope
}

/** Retry ClearCaseIQ Sign PDF seal after FINALIZATION_FAILED → DocumentEnvelope failed. */
export const retryEnvelopeFinalization = async (
  leadId: string,
  envelopeId: string,
): Promise<{ ok: true; result: 'succeeded' | 'failed' | 'dead'; envelope: DocumentEnvelope }> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/retry-finalization`)
  return res.data
}

/** Explicit confirm-engagement for ClearCaseIQ Sign retainers (FR-021). */
export const confirmEnvelopeEngagement = async (
  leadId: string,
  envelopeId: string,
): Promise<{ ok: true; retained: boolean; envelope: DocumentEnvelope }> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/envelopes/${envelopeId}/confirm-engagement`)
  return res.data
}

export interface PreviewDocumentPayload {
  documentType: 'retainer' | 'hipaa_authorization' | 'police_report_authorization'
  signerName: string
  firmName?: string
  attorneyName?: string
  contingencyPercent?: number
  costsResponsibility?: string
  scope?: string
  clientDob?: string
  recordsCustodian?: string
  recordsDateRange?: string
  agencyName?: string
  reportNumber?: string
  incidentDate?: string
  incidentVenue?: string
}

/**
 * Render the retainer/HIPAA PDF (without sending) and return a same-origin
 * blob: URL for inline preview. Caller must URL.revokeObjectURL when done.
 */
export const previewDocument = async (leadId: string, payload: PreviewDocumentPayload): Promise<string> => {
  const { data } = await api.post<Blob>(`/v1/documents/leads/${leadId}/preview`, payload, {
    responseType: 'blob',
  })
  return URL.createObjectURL(data)
}

export interface OnboardingPacketPayload {
  signerName: string
  signerEmail: string
  provider?: string
  firmName?: string
  attorneyName?: string
  contingencyPercent?: number
  costsResponsibility?: string
  scope?: string
  clientDob?: string
  recordsCustodian?: string
  recordsDateRange?: string
}

/** Send the onboarding packet (retainer + HIPAA) in one action. */
export const sendOnboardingPacket = async (
  leadId: string,
  payload: OnboardingPacketPayload
): Promise<{ retainer: DocumentEnvelope; hipaa: DocumentEnvelope }> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/onboarding-packet`, payload)
  return res.data
}

/**
 * Email the client the welcome packet the firm configured in Intake automation
 * for signature, using the case's client contact and the firm's signing defaults.
 */
export const sendWelcomePacket = async (
  leadId: string,
  opts: { force?: boolean } = {},
): Promise<{
  retainer?: DocumentEnvelope
  hipaa?: DocumentEnvelope
  templates: DocumentEnvelope[]
  failed: { templateId: string; error: string }[]
  signerEmail: string
}> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/welcome-packet`, opts)
  return res.data
}

export interface CaseFirmTemplate {
  id: string
  name: string
  category: string
  description: string | null
  hasFile: boolean
  fileName: string | null
  fileMime: string | null
  isPdf: boolean
  isDocx?: boolean
  hasBody: boolean
  isActive: boolean
  documentType?: string | null
  /** Fields placed on the PDF in the template's field editor. */
  signatureFieldCount?: number
  suggestedDocumentType:
    | 'retainer'
    | 'hipaa_authorization'
    | 'police_report_authorization'
    | 'fee_agreement'
    | 'other'
}

/** Active firm library templates available to pull into Signatures for this case. */
export const listCaseFirmTemplates = async (
  leadId: string,
): Promise<{ templates: CaseFirmTemplate[]; lawFirmId: string | null }> => {
  const res = await api.get(`/v1/documents/leads/${leadId}/firm-templates`)
  return res.data
}

/** Send a firm library template for signature on this case. */
export const sendCaseFirmTemplate = async (
  leadId: string,
  templateId: string,
  payload: {
    signerName: string
    signerEmail: string
    title?: string
    provider?: string
    documentType?:
      | 'retainer'
      | 'hipaa_authorization'
      | 'police_report_authorization'
      | 'fee_agreement'
      | 'other'
    fieldValues?: EssentialValues
    countersigner?: Countersigner
  },
): Promise<DocumentEnvelope> => {
  const res = await api.post(
    `/v1/documents/leads/${leadId}/firm-templates/${templateId}/send`,
    payload,
  )
  return res.data.envelope
}

export type EssentialDocType = 'retainer' | 'hipaa_authorization' | 'police_report_authorization'
export type EssentialValues = Record<string, string>
export interface EssentialField {
  key: string
  label: string
  group: string
  multiline?: boolean
}

/** Retainer / HIPAA essential fields, prefilled from intake for this case. */
export const getEssentialFields = async (
  leadId: string,
  documentType: EssentialDocType,
): Promise<{ fields: EssentialField[]; values: EssentialValues }> => {
  const res = await api.get(`/v1/documents/leads/${leadId}/essential-fields`, { params: { documentType } })
  return res.data
}

/** Preview a firm template filled with these field values; returns a blob: URL. */
export const previewCaseFirmTemplate = async (
  leadId: string,
  templateId: string,
  payload: { documentType: EssentialDocType; title?: string; fieldValues: EssentialValues },
): Promise<string> => {
  const { data } = await api.post<Blob>(
    `/v1/documents/leads/${leadId}/firm-templates/${templateId}/preview`,
    payload,
    { responseType: 'blob' },
  )
  return URL.createObjectURL(data)
}

function customDocumentForm(
  file: File,
  opts: {
    documentType: EssentialDocType
    fieldValues: EssentialValues
    signerName?: string
    signerEmail?: string
    title?: string
    provider?: string
    countersigner?: Countersigner
  },
  preview: boolean,
) {
  const form = new FormData()
  form.append('file', file)
  form.append('documentType', opts.documentType)
  form.append('fieldValues', JSON.stringify(opts.fieldValues))
  if (opts.signerName) form.append('signerName', opts.signerName)
  if (opts.signerEmail) form.append('signerEmail', opts.signerEmail)
  if (opts.title) form.append('title', opts.title)
  if (opts.provider) form.append('provider', opts.provider)
  if (opts.countersigner) {
    form.append('countersignerName', opts.countersigner.name)
    form.append('countersignerEmail', opts.countersigner.email)
  }
  if (preview) form.append('preview', '1')
  return form
}

/** Preview the attorney's own uploaded retainer / HIPAA template with the fields filled in. */
export const previewCustomDocument = async (
  leadId: string,
  file: File,
  opts: { documentType: EssentialDocType; fieldValues: EssentialValues; signerName?: string; title?: string },
): Promise<string> => {
  const { data } = await api.post<Blob>(
    `/v1/documents/leads/${leadId}/custom-document`,
    customDocumentForm(file, opts, true),
    { responseType: 'blob' },
  )
  return URL.createObjectURL(data)
}

/** Fill and send the attorney's own uploaded retainer / HIPAA template for signature. */
export const sendCustomDocument = async (
  leadId: string,
  file: File,
  opts: {
    documentType: EssentialDocType
    fieldValues: EssentialValues
    signerName: string
    signerEmail: string
    title?: string
    provider?: string
    countersigner?: Countersigner
  },
): Promise<DocumentEnvelope> => {
  const res = await api.post(`/v1/documents/leads/${leadId}/custom-document`, customDocumentForm(file, opts, false))
  return res.data.envelope
}

/** Upload a firm-authored PDF (custom retainer or fee agreement) and send it for signature. */
export const uploadFeeAgreement = async (
  leadId: string,
  file: File,
  opts: {
    signerName: string
    signerEmail: string
    title?: string
    provider?: string
    documentType?: 'retainer' | 'fee_agreement'
    countersigner?: Countersigner
  }
): Promise<DocumentEnvelope> => {
  const form = new FormData()
  form.append('file', file)
  form.append('signerName', opts.signerName)
  form.append('signerEmail', opts.signerEmail)
  form.append('documentType', opts.documentType || 'fee_agreement')
  if (opts.title) form.append('title', opts.title)
  if (opts.provider) form.append('provider', opts.provider)
  if (opts.countersigner) {
    form.append('countersignerName', opts.countersigner.name)
    form.append('countersignerEmail', opts.countersigner.email)
  }
  const res = await api.post(`/v1/documents/leads/${leadId}/fee-agreement`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return res.data.envelope
}
