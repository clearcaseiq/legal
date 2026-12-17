/**
 * ClearCaseIQ Sign envelopes, sessions, consent, completion (Milestones A7–A11, A15).
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { prisma } from '../prisma'
import { ensureLocalCopy, persistUpload } from '../object-storage'
import { webUrl } from '../app-url'
import { logger } from '../logger'
import { appendSignatureEvent } from './signature-events'
import { allocateClearCaseIqSignEnvelopeId, assertClearCaseIqSignDocumentAllowed } from './clearcaseiq-sign'
import { isClearCaseIqSignHipaaEnabled, isClearCaseIqSignRetainersEnabled } from './clearcaseiq-sign-flags'
import { isWorkstreamBDocumentType } from './milestone-gate'
import { requiresCountersign } from './signature-fields'
import { resolveSignDataMappings, isApprovedSignMappingKey } from './sign-data-mapping'
import { upsertBridgeDocumentEnvelope, linkSignatureEnvelopeBridge } from './document-envelope-bridge'
import { notifyPlaintiffSignatureRequested } from './signature-request-notify'

export class SignEnvelopeError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'SignEnvelopeError'
    this.status = status
  }
}

const CONSENT_VERSION = 'cciq-esign-consent-v1'
const CONSENT_TEXT = [
  'By checking this box and continuing, you agree to conduct this transaction electronically,',
  'including receiving and signing documents electronically. You may request a paper copy,',
  'and you may withdraw electronic consent by contacting your attorney before signing.',
  'You need a device with a modern web browser and internet access to view and retain these records.',
].join(' ')

/** Workstream B (HIPAA / police) consent — separate version so guests re-prompt after bump. */
const HIPAA_CONSENT_VERSION = 'cciq-esign-consent-hipaa-v1'
const HIPAA_CONSENT_TEXT = [
  'By checking this box and continuing, you agree to conduct this medical authorization transaction electronically,',
  'including receiving and signing HIPAA or police-report authorization documents electronically.',
  'These documents may authorize disclosure of protected health information (PHI) or related records to your attorney.',
  'You may request a paper copy, and you may withdraw electronic consent by contacting your attorney before signing.',
  'You may decline this authorization without declining other documents in your case.',
  'You need a device with a modern web browser and internet access to view and retain these records.',
].join(' ')

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function hashToken(raw: string): string {
  return sha256(raw)
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

function uploadsDir(envelopeId: string): string {
  return path.join(process.cwd(), 'uploads', 'sign-envelopes', envelopeId)
}

const FINALIZATION_MAX_ATTEMPTS = 5

/** Hydrate from object storage when the local disk copy was lost (instance rotate). */
async function ensureReadablePath(filePath: string): Promise<boolean> {
  if (fs.existsSync(filePath)) return true
  return ensureLocalCopy(filePath)
}

async function requirePublishedTemplate(templateId: string, lawFirmId: string) {
  const template = await prisma.signatureTemplate.findFirst({
    where: { id: templateId, lawFirmId, status: { in: ['published', 'draft'] } },
    include: {
      versions: {
        where: { status: 'published' },
        orderBy: { version: 'desc' },
        take: 1,
        include: { documents: true, fields: { orderBy: { sortOrder: 'asc' } } },
      },
    },
  })
  if (!template) throw new SignEnvelopeError('Template not found', 404)
  const version = template.versions[0]
  if (!version) throw new SignEnvelopeError('Publish the template before sending for signature', 400)
  const pdf =
    version.documents.find((d) => d.kind === 'published') ||
    version.documents.find((d) => d.validationStatus === 'validated')
  if (!pdf?.filePath || !(await ensureReadablePath(pdf.filePath))) {
    throw new SignEnvelopeError('Published template PDF is missing', 400)
  }
  return { template, version, pdf }
}

export async function createAndSendSignEnvelope(params: {
  lawFirmId: string
  leadId: string
  attorneyId: string
  createdById?: string | null
  templateId: string
  title?: string
  signingOrder?: 'sequential' | 'parallel'
  expiresInDays?: number
  /** Attorney-approved overrides for mapped fields (do not write back to profile). */
  fieldOverrides?: Record<string, string>
}) {
  const lead = await prisma.leadSubmission.findUnique({
    where: { id: params.leadId },
    select: { id: true, assessmentId: true, assignedAttorneyId: true },
  })
  if (!lead?.assessmentId) throw new SignEnvelopeError('Lead not found', 404)

  const { template, version, pdf } = await requirePublishedTemplate(params.templateId, params.lawFirmId)
  const documentType = template.documentType || 'other'
  assertClearCaseIqSignDocumentAllowed(documentType)
  const workstreamB = isWorkstreamBDocumentType(documentType)
  const countersign = requiresCountersign(documentType)

  const { SUPPORTED_SEND_ROLES, UNSUPPORTED_SEND_ROLE_MESSAGE } = await import('./sign-template-fields')
  if (
    version.fields.some(
      (f) => !(SUPPORTED_SEND_ROLES as readonly string[]).includes(String(f.recipientRole || '')),
    )
  ) {
    throw new SignEnvelopeError(UNSUPPORTED_SEND_ROLE_MESSAGE, 400)
  }

  if (workstreamB) {
    if (!(await isClearCaseIqSignHipaaEnabled(params.lawFirmId))) {
      throw new SignEnvelopeError('ClearCaseIQ Sign HIPAA is not enabled', 403)
    }
  } else if (!(await isClearCaseIqSignRetainersEnabled(params.lawFirmId))) {
    throw new SignEnvelopeError('ClearCaseIQ Sign retainers are not enabled', 403)
  }

  const mappingKeys = version.fields.map((f) => f.dataMappingKey).filter(Boolean) as string[]
  const resolved = await resolveSignDataMappings({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    keys: mappingKeys.filter(isApprovedSignMappingKey),
  })
  const override = params.fieldOverrides || {}
  const frozenByKey = new Map<string, { value: string; source: string }>()
  for (const row of resolved.values) {
    const value = override[row.key] != null ? String(override[row.key]) : row.value
    frozenByKey.set(row.key, {
      value,
      source: override[row.key] != null ? 'attorney_override' : row.source,
    })
  }

  const contactEmail =
    frozenByKey.get('plaintiff.email')?.value ||
    (await resolveSignDataMappings({ leadId: params.leadId, attorneyId: params.attorneyId, keys: ['plaintiff.email'] }))
      .values[0]?.value
  const contactName =
    frozenByKey.get('plaintiff.fullName')?.value ||
    (await resolveSignDataMappings({ leadId: params.leadId, attorneyId: params.attorneyId, keys: ['plaintiff.fullName'] }))
      .values[0]?.value
  if (!contactEmail) throw new SignEnvelopeError('Plaintiff email is required to send for signature', 400)

  const attorney = await prisma.attorney.findUnique({
    where: { id: params.attorneyId },
    select: { name: true, email: true },
  })
  if (countersign && !attorney?.email) {
    throw new SignEnvelopeError('Attorney email is required for countersignature', 400)
  }

  const externalId = allocateClearCaseIqSignEnvelopeId()
  const expiresAt = new Date(Date.now() + (params.expiresInDays ?? 30) * 86400000)
  const title = params.title?.trim() || template.name
  const sourceBytes = fs.readFileSync(pdf.filePath)
  const sourceSha = sha256(sourceBytes)

  const dir = uploadsDir(externalId)
  fs.mkdirSync(dir, { recursive: true })
  const frozenPath = path.join(dir, 'frozen.pdf')
  fs.copyFileSync(pdf.filePath, frozenPath)
  await persistUpload(frozenPath, { optional: true })

  const envelope = await prisma.signatureEnvelope.create({
    data: {
      lawFirmId: params.lawFirmId,
      leadId: params.leadId,
      assessmentId: lead.assessmentId,
      attorneyId: params.attorneyId,
      templateId: template.id,
      templateVersionId: version.id,
      provider: 'clearcaseiq_sign',
      title,
      status: 'DRAFT',
      signingOrder: params.signingOrder || 'sequential',
      expiresAt,
      createdById: params.createdById || null,
    },
  })

  await prisma.signatureDocument.create({
    data: {
      envelopeId: envelope.id,
      kind: 'frozen',
      fileName: pdf.fileName || 'agreement.pdf',
      filePath: frozenPath,
      fileMime: 'application/pdf',
      fileSize: sourceBytes.length,
      sha256: sourceSha,
      pageCount: pdf.pageCount,
    },
  })

  const plaintiff = await prisma.signatureRecipient.create({
    data: {
      envelopeId: envelope.id,
      role: 'plaintiff',
      name: contactName || contactEmail.split('@')[0],
      email: contactEmail,
      routingOrder: 1,
      status: 'PENDING',
    },
  })
  let attorneyRecipient: { id: string; name: string; email: string } | null = null
  if (countersign && attorney?.email) {
    attorneyRecipient = await prisma.signatureRecipient.create({
      data: {
        envelopeId: envelope.id,
        role: 'attorney',
        name: attorney.name || 'Attorney',
        email: attorney.email,
        routingOrder: 2,
        status: 'PENDING',
      },
    })
  }

  for (const [index, f] of version.fields.entries()) {
    const role =
      f.recipientRole === 'plaintiff'
        ? plaintiff.id
        : f.recipientRole === 'attorney'
          ? attorneyRecipient?.id || null
          : null
    const mapped = f.dataMappingKey ? frozenByKey.get(f.dataMappingKey) : undefined
    await prisma.signatureField.create({
      data: {
        envelopeId: envelope.id,
        recipientId: role,
        fieldKey: f.fieldKey,
        fieldType: f.fieldType,
        page: f.page,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        required: f.required,
        readOnly: f.readOnly || Boolean(mapped?.value),
        label: f.label,
        configJson: f.configJson,
        dataMappingKey: f.dataMappingKey,
        frozenValue: mapped?.value || null,
        frozenSource: mapped?.source || null,
        sortOrder: f.sortOrder ?? index,
      },
    })
  }

  const plaintiffToken = newToken()
  const sessionTtl = new Date(Date.now() + 14 * 86400000)
  const plaintiffSession = await prisma.signatureSession.create({
    data: {
      envelopeId: envelope.id,
      recipientId: plaintiff.id,
      tokenHash: hashToken(plaintiffToken),
      status: 'active',
      expiresAt: sessionTtl,
    },
  })
  let attorneySigningUrl: string | null = null
  if (attorneyRecipient) {
    const attorneyToken = newToken()
    await prisma.signatureSession.create({
      data: {
        envelopeId: envelope.id,
        recipientId: attorneyRecipient.id,
        tokenHash: hashToken(attorneyToken),
        status: 'active',
        expiresAt: sessionTtl,
      },
    })
    attorneySigningUrl = webUrl(`/sign/session/${attorneyToken}`)
  }

  const plaintiffSigningUrl = webUrl(`/sign/session/${plaintiffToken}`)

  const bridge = await upsertBridgeDocumentEnvelope({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    documentType,
    title,
    signerName: plaintiff.name,
    signerEmail: plaintiff.email,
    externalEnvelopeId: externalId,
    signingUrl: plaintiffSigningUrl,
    status: 'SENT',
    templateId: template.id,
    sourceFilePath: frozenPath,
    sourceSha256: sourceSha,
    countersignerName: attorneyRecipient?.name || null,
    countersignerEmail: attorneyRecipient?.email || null,
    fieldValues: Object.fromEntries([...frozenByKey.entries()].map(([k, v]) => [k, v.value])),
    expiresAt,
  })
  if (attorneySigningUrl) {
    await prisma.documentEnvelope.update({
      where: { id: bridge.documentEnvelopeId },
      data: { countersignUrl: attorneySigningUrl },
    })
  }
  await linkSignatureEnvelopeBridge(envelope.id, bridge.documentEnvelopeId)

  await prisma.signatureEnvelope.update({
    where: { id: envelope.id },
    data: { status: 'SENT', sentAt: new Date(), documentEnvelopeId: bridge.documentEnvelopeId },
  })
  await prisma.signatureRecipient.update({
    where: { id: plaintiff.id },
    data: { status: 'NOTIFIED', notifiedAt: new Date() },
  })

  if (!workstreamB && (documentType === 'retainer' || documentType === 'fee_agreement')) {
    await prisma.retainerAgreement.create({
      data: {
        lawFirmId: params.lawFirmId,
        envelopeId: envelope.id,
        leadId: params.leadId,
        assessmentId: lead.assessmentId,
        attorneyId: params.attorneyId,
        retainerStatus: 'AWAITING_CLIENT',
        contingencyFeePercent: Number(String(frozenByKey.get('retainer.contingencyFee')?.value || '').replace('%', '')) || null,
        scopeOfRepresentation: frozenByKey.get('retainer.scopeOfRepresentation')?.value || null,
      },
    })
  }

  await appendSignatureEvent({
    eventType: 'ENVELOPE_SENT',
    lawFirmId: params.lawFirmId,
    envelopeId: envelope.id,
    actorType: 'user',
    actorId: params.createdById || null,
    documentHash: sourceSha,
    metadata: { externalId, templateId: template.id, versionId: version.id, documentType },
  }).catch(() => undefined)

  await notifyPlaintiffSignatureRequested([bridge.documentEnvelopeId]).catch((err) =>
    logger.warn('ClearCaseIQ Sign notify failed', { error: err instanceof Error ? err.message : String(err) }),
  )

  return {
    envelopeId: envelope.id,
    documentEnvelopeId: bridge.documentEnvelopeId,
    status: 'SENT',
    plaintiffSigningUrl,
    attorneySigningUrl,
    sessionId: plaintiffSession.id,
    missingMappings: resolved.missingRequired,
  }
}

export async function resolveSignEnvelopeDocumentType(envelope: {
  templateId?: string | null
  documentEnvelopeId?: string | null
  template?: { documentType: string | null } | null
}): Promise<string | null> {
  if (envelope.template?.documentType) return envelope.template.documentType
  if (envelope.templateId) {
    const template = await prisma.signatureTemplate.findUnique({
      where: { id: envelope.templateId },
      select: { documentType: true },
    })
    if (template?.documentType) return template.documentType
  }
  if (envelope.documentEnvelopeId) {
    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: envelope.documentEnvelopeId },
      select: { documentType: true },
    })
    if (bridge?.documentType) return bridge.documentType
  }
  return null
}

const SESSION_INCLUDE = {
  envelope: {
    include: {
      documents: true,
      fields: {
        orderBy: { sortOrder: 'asc' as const },
        include: { values: { orderBy: { submittedAt: 'desc' as const }, take: 1 } },
      },
      recipients: { orderBy: { routingOrder: 'asc' as const } },
      consents: true,
      template: { select: { documentType: true } },
    },
  },
  recipient: true,
} as const

export type SessionFieldPayload = {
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
  configJson: string | null
  /** Prior signer finished this field — show as ink on the page, not editable. */
  completed: boolean
  submittedValueText: string | null
  /** Token-scoped image path for signature/initials PNGs already on file. */
  imageUrl: string | null
  completedByRole: string | null
}

/**
 * Fields visible on a live signing session: the current recipient's targets,
 * read-only prefilled fields, and every field already completed by an earlier
 * signer (so countersigners see the plaintiff's signature on the page).
 */
export function buildSessionFieldPayload(params: {
  rawToken: string
  recipientId: string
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
    configJson: string | null
    values: Array<{ valueType: string; valueText: string | null; valuePath: string | null }>
  }>
  recipients: Array<{ id: string; role: string; status: string }>
}): SessionFieldPayload[] {
  const signedById = new Map(
    params.recipients.filter((r) => r.status === 'SIGNED').map((r) => [r.id, r] as const),
  )
  const tokenPath = encodeURIComponent(params.rawToken)
  return params.fields
    .filter((f) => {
      if (f.recipientId === params.recipientId) return true
      if (f.readOnly) return true
      return Boolean(f.recipientId && signedById.has(f.recipientId))
    })
    .map((f) => {
      const prior = f.recipientId ? signedById.get(f.recipientId) : undefined
      const value = f.values[0] || null
      const completed = Boolean(prior && value)
      const isImage =
        completed &&
        value &&
        (f.fieldType === 'signature' || f.fieldType === 'initials') &&
        Boolean(value.valuePath)
      return {
        id: f.id,
        fieldType: f.fieldType,
        page: f.page,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        required: f.required,
        readOnly: completed ? true : f.readOnly,
        label: f.label,
        frozenValue: f.frozenValue,
        recipientId: f.recipientId,
        configJson: f.configJson || null,
        completed,
        submittedValueText: completed
          ? value?.valueText || f.frozenValue || null
          : null,
        imageUrl: isImage
          ? `/v1/sign/sessions/${tokenPath}/fields/${encodeURIComponent(f.id)}/image`
          : null,
        completedByRole: prior?.role || null,
      }
    })
}

/** Stream a prior signer's signature/initials PNG for a valid session token. */
export async function getSessionFieldImage(params: {
  rawToken: string
  fieldId: string
}): Promise<{ filePath: string; mime: string }> {
  const session = await getSessionByRawToken(params.rawToken)
  const field = session.envelope.fields.find((f) => f.id === params.fieldId)
  if (!field) throw new SignEnvelopeError('Field not found', 404)
  const signedIds = new Set(
    session.envelope.recipients.filter((r) => r.status === 'SIGNED').map((r) => r.id),
  )
  if (!field.recipientId || !signedIds.has(field.recipientId)) {
    throw new SignEnvelopeError('Signature image is not available yet', 404)
  }
  const value = field.values?.[0]
  if (!value?.valuePath) throw new SignEnvelopeError('Signature image is not available', 404)
  if (!fs.existsSync(value.valuePath)) {
    if (!(await ensureLocalCopy(value.valuePath))) {
      throw new SignEnvelopeError('Signature image is not available', 404)
    }
  }
  return { filePath: value.valuePath, mime: 'image/png' }
}

export type SessionTerminalKind = 'signed' | 'declined' | 'voided' | 'expired' | 'revoked'

export type SessionTerminalState = {
  kind: SessionTerminalKind
  message: string
  /** Guest may poll/download sealed PDF + CoC (signer finished; seal may still be pending). */
  canDownloadArtifacts: boolean
  /** Every required party has signed (or envelope already sealed / seal failed). */
  allSigned: boolean
}

async function loadSessionRowByRawToken(rawToken: string) {
  const tokenHash = hashToken(rawToken)
  const session = await prisma.signatureSession.findUnique({
    where: { tokenHash },
    include: SESSION_INCLUDE,
  })
  if (!session) throw new SignEnvelopeError('Signing link is invalid', 404)
  return session
}

function classifySessionTerminal(session: {
  status: string
  expiresAt: Date
  recipient: { status: string }
  envelope: { status: string; recipients: Array<{ status: string }> }
}): SessionTerminalState | null {
  if (session.status === 'revoked') {
    return {
      kind: 'revoked',
      message: 'This signing link was revoked and is no longer valid.',
      canDownloadArtifacts: false,
      allSigned: false,
    }
  }
  if (session.status === 'expired' || session.expiresAt.getTime() < Date.now()) {
    return {
      kind: 'expired',
      message: 'This signing link has expired.',
      canDownloadArtifacts: false,
      allSigned: false,
    }
  }
  if (session.envelope.status === 'VOIDED') {
    return {
      kind: 'voided',
      message: 'This agreement was voided and can no longer be signed.',
      canDownloadArtifacts: false,
      allSigned: false,
    }
  }
  if (session.envelope.status === 'EXPIRED') {
    return {
      kind: 'expired',
      message: 'This agreement has expired.',
      canDownloadArtifacts: false,
      allSigned: false,
    }
  }
  if (session.recipient.status === 'DECLINED' || session.envelope.status === 'DECLINED') {
    return {
      kind: 'declined',
      message: 'This signing request was declined.',
      canDownloadArtifacts: false,
      allSigned: false,
    }
  }
  const recipientFinished = session.recipient.status === 'SIGNED' || session.status === 'completed'
  if (recipientFinished || session.envelope.status === 'COMPLETED') {
    const everyoneSigned =
      session.envelope.status === 'COMPLETED' ||
      session.envelope.status === 'FINALIZATION_FAILED' ||
      session.envelope.status === 'FINALIZING' ||
      (session.envelope.recipients.length > 0 &&
        session.envelope.recipients.every((r) => r.status === 'SIGNED' || r.status === 'DECLINED'))
    return {
      kind: 'signed',
      message: recipientFinished
        ? 'Your signature was already submitted.'
        : 'This agreement is complete.',
      canDownloadArtifacts: recipientFinished,
      allSigned:
        everyoneSigned ||
        session.envelope.status === 'COMPLETED' ||
        session.envelope.status === 'FINALIZATION_FAILED',
    }
  }
  return null
}

export async function getSessionByRawToken(rawToken: string) {
  const session = await loadSessionRowByRawToken(rawToken)
  if (session.status === 'revoked' || session.status === 'expired' || session.status === 'completed') {
    throw new SignEnvelopeError('Signing link is no longer valid', 410)
  }
  if (session.expiresAt.getTime() < Date.now()) {
    await prisma.signatureSession.update({ where: { id: session.id }, data: { status: 'expired' } })
    throw new SignEnvelopeError('Signing link has expired', 410)
  }
  if (['VOIDED', 'EXPIRED', 'DECLINED', 'COMPLETED'].includes(session.envelope.status)) {
    throw new SignEnvelopeError(`This agreement is ${session.envelope.status.toLowerCase()}`, 409)
  }
  if (session.recipient.status === 'SIGNED' || session.recipient.status === 'DECLINED') {
    throw new SignEnvelopeError('This signer has already finished', 409)
  }
  return session
}

/**
 * Guest GET /sessions/:token — active signing payload or soft terminal reopen
 * (downloads after finish; clear chrome for voided/expired/declined).
 */
export async function getSessionViewByRawToken(rawToken: string) {
  const session = await loadSessionRowByRawToken(rawToken)
  let status = session.status
  if (status !== 'expired' && status !== 'revoked' && session.expiresAt.getTime() < Date.now()) {
    await prisma.signatureSession.update({ where: { id: session.id }, data: { status: 'expired' } })
    status = 'expired'
  }
  const terminal = classifySessionTerminal({ ...session, status })
  return { session: { ...session, status }, terminal }
}

export function getConsentPayload(documentType?: string | null) {
  if (documentType && isWorkstreamBDocumentType(documentType)) {
    return {
      version: HIPAA_CONSENT_VERSION,
      text: HIPAA_CONSENT_TEXT,
      textHash: sha256(HIPAA_CONSENT_TEXT),
    }
  }
  return {
    version: CONSENT_VERSION,
    text: CONSENT_TEXT,
    textHash: sha256(CONSENT_TEXT),
  }
}

/** True when the recipient accepted the *current* ESIGN consent copy (version + hash). */
export function recipientHasCurrentConsent(
  consents: Array<{ recipientId: string | null; consentVersion: string; consentTextHash: string }>,
  recipientId: string,
  current: { version: string; textHash: string } = getConsentPayload(),
): boolean {
  return consents.some(
    (c) =>
      c.recipientId === recipientId &&
      c.consentVersion === current.version &&
      c.consentTextHash === current.textHash,
  )
}

export async function recordSessionConsent(params: {
  rawToken: string
  ipAddress?: string | null
  userAgent?: string | null
}) {
  const session = await getSessionByRawToken(params.rawToken)
  const documentType = await resolveSignEnvelopeDocumentType(session.envelope)
  const consent = getConsentPayload(documentType)
  if (recipientHasCurrentConsent(session.envelope.consents, session.recipientId, consent)) {
    return { ok: true, consentVersion: consent.version, alreadyAccepted: true }
  }
  await prisma.signatureConsent.create({
    data: {
      envelopeId: session.envelopeId,
      recipientId: session.recipientId,
      consentVersion: consent.version,
      consentTextHash: consent.textHash,
      authMethod: 'email_link',
      ipAddress: params.ipAddress || null,
      userAgent: params.userAgent || null,
      sessionEvidence: JSON.stringify({ sessionId: session.id }),
    },
  })
  await prisma.signatureRecipient.update({
    where: { id: session.recipientId },
    data: { status: 'CONSENTED', consentedAt: new Date(), viewedAt: new Date() },
  })
  await appendSignatureEvent({
    eventType: 'CONSENT_ACCEPTED',
    lawFirmId: session.envelope.lawFirmId,
    envelopeId: session.envelopeId,
    recipientId: session.recipientId,
    actorType: 'recipient',
    actorId: session.recipientId,
    metadata: { consentVersion: consent.version, consentTextHash: consent.textHash },
  }).catch(() => undefined)
  return { ok: true, consentVersion: consent.version, alreadyAccepted: false }
}

/** Signature-date fields are stamped by the server at submission, never typed. */
export function isAutoDateField(fieldType: string): boolean {
  return fieldType === 'date_signed' || fieldType === 'date'
}

export function formatSigningDate(at: Date, timeZone?: string | null): string {
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' }
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-US', { ...opts, timeZone }).format(at)
    } catch {
      /* unknown zone — fall through to UTC */
    }
  }
  return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(at)
}

export type SignSessionKeyTerm = {
  key: string
  label: string
  value: string
  /** Phrases the signing page searches for to link the term to its clause. */
  findText: string[]
}

export type SignSessionFirmBranding = {
  name: string
  logoUrl: string | null
  phone: string | null
  email: string | null
  website: string | null
  attorneyName: string | null
  attorneyEmail: string | null
  attorneyPhone: string | null
}

function formatPercent(raw: string | number | null | undefined): string | null {
  if (raw == null || raw === '') return null
  const n = Number(String(raw).replace('%', '').trim())
  if (!Number.isFinite(n) || n <= 0) return null
  return `${Number(n.toFixed(2))}%`
}

/** Firm header and agreement key terms shown alongside the guest signing page. */
export async function getSignSessionContext(envelope: {
  id: string
  lawFirmId: string
  attorneyId: string | null
  fields: Array<{ dataMappingKey?: string | null; frozenValue?: string | null }>
}): Promise<{ firm: SignSessionFirmBranding | null; keyTerms: SignSessionKeyTerm[] }> {
  const [firm, attorney, retainer] = await Promise.all([
    prisma.lawFirm.findUnique({
      where: { id: envelope.lawFirmId },
      select: { name: true, logoUrl: true, phone: true, primaryEmail: true, website: true },
    }),
    envelope.attorneyId
      ? prisma.attorney.findUnique({
          where: { id: envelope.attorneyId },
          select: { name: true, email: true, phone: true },
        })
      : Promise.resolve(null),
    prisma.retainerAgreement.findUnique({
      where: { envelopeId: envelope.id },
      select: { contingencyFeePercent: true, litigationFeePercent: true, scopeOfRepresentation: true },
    }),
  ])

  const frozen = new Map<string, string>()
  for (const f of envelope.fields) {
    if (f.dataMappingKey && f.frozenValue) frozen.set(f.dataMappingKey, f.frozenValue)
  }

  const keyTerms: SignSessionKeyTerm[] = []
  const contingency = formatPercent(retainer?.contingencyFeePercent ?? frozen.get('retainer.contingencyFee'))
  if (contingency) {
    keyTerms.push({
      key: 'contingency_fee',
      label: 'Attorney fee',
      value: `${contingency} contingency fee — see the fee section for how it is calculated.`,
      findText: ["attorney's fee", 'attorney fee', 'contingen'],
    })
  }
  const litigation = formatPercent(retainer?.litigationFeePercent ?? frozen.get('retainer.litigationFee'))
  if (litigation) {
    keyTerms.push({
      key: 'litigation_fee',
      label: 'Fee if a lawsuit is filed',
      value: `${litigation} contingency fee`,
      findText: ['litigation', 'lawsuit is filed', 'suit is filed'],
    })
  }
  const scope = (retainer?.scopeOfRepresentation || frozen.get('retainer.scopeOfRepresentation') || '').trim()
  if (scope) {
    keyTerms.push({
      key: 'scope',
      label: 'What the firm handles',
      value: scope.length > 280 ? `${scope.slice(0, 277)}…` : scope,
      findText: ['scope of representation', 'scope'],
    })
  }

  return {
    firm: firm
      ? {
          name: firm.name,
          logoUrl: firm.logoUrl || null,
          phone: firm.phone || attorney?.phone || null,
          email: firm.primaryEmail || null,
          website: firm.website || null,
          attorneyName: attorney?.name || null,
          attorneyEmail: attorney?.email || null,
          attorneyPhone: attorney?.phone || null,
        }
      : null,
    keyTerms,
  }
}

export async function completeRecipientSigning(params: {
  rawToken: string
  fieldValues: Array<{ fieldId: string; valueText?: string; valueType?: string }>
  signatureDataUrl?: string | null
  /** Optional distinct initials pad; falls back to signature image when omitted. */
  initialsDataUrl?: string | null
  ipAddress?: string | null
  userAgent?: string | null
  /** Signer's IANA time zone, used only to format the auto-filled signing date. */
  timeZone?: string | null
}) {
  const session = await getSessionByRawToken(params.rawToken)
  const signedDateText = formatSigningDate(new Date(), params.timeZone)
  const consent = getConsentPayload(await resolveSignEnvelopeDocumentType(session.envelope))
  if (!recipientHasCurrentConsent(session.envelope.consents, session.recipientId, consent)) {
    throw new SignEnvelopeError(
      'Electronic consent is required before signing (consent copy was updated — please accept again)',
      400,
    )
  }

  // Sequential: attorney may not sign until plaintiff completed.
  if (session.envelope.signingOrder === 'sequential' && session.recipient.routingOrder > 1) {
    const prior = session.envelope.recipients.filter((r) => r.routingOrder < session.recipient.routingOrder)
    if (prior.some((r) => r.status !== 'SIGNED')) {
      throw new SignEnvelopeError('Waiting for earlier signers to finish', 409)
    }
  }

  const myFields = session.envelope.fields.filter((f) => f.recipientId === session.recipientId)
  const needsSignature = myFields.some((f) => f.fieldType === 'signature' && f.required && !f.frozenValue)
  const needsInitials = myFields.some((f) => f.fieldType === 'initials' && f.required && !f.frozenValue)
  for (const field of myFields) {
    if (!field.required) continue
    if (field.frozenValue) continue
    if (isAutoDateField(field.fieldType)) continue
    if (field.fieldType === 'signature') {
      if (!params.signatureDataUrl) throw new SignEnvelopeError(`Signature required for ${field.label || field.fieldType}`, 400)
      continue
    }
    if (field.fieldType === 'initials') {
      if (!params.initialsDataUrl && !params.signatureDataUrl) {
        throw new SignEnvelopeError(`Initials required for ${field.label || field.fieldType}`, 400)
      }
      continue
    }
    if (field.fieldType === 'checkbox') {
      const submitted = params.fieldValues.find((v) => v.fieldId === field.id)
      if (submitted?.valueText !== 'true' && submitted?.valueText !== 'yes' && submitted?.valueText !== '1') {
        throw new SignEnvelopeError(`Required checkbox missing: ${field.label || field.fieldKey}`, 400)
      }
      continue
    }
    const submitted = params.fieldValues.find((v) => v.fieldId === field.id)
    if (!submitted?.valueText && !field.frozenValue) {
      throw new SignEnvelopeError(`Required field missing: ${field.label || field.fieldKey}`, 400)
    }
    if (
      (field.fieldType === 'radio' || field.fieldType === 'dropdown') &&
      field.configJson &&
      submitted?.valueText
    ) {
      try {
        const cfg = JSON.parse(field.configJson)
        const options = Array.isArray(cfg?.options) ? cfg.options.map((o: unknown) => String(o)) : []
        if (options.length > 0 && !options.includes(submitted.valueText)) {
          throw new SignEnvelopeError(
            `Invalid choice for ${field.label || field.fieldKey}`,
            400,
          )
        }
      } catch (err) {
        if (err instanceof SignEnvelopeError) throw err
        throw new SignEnvelopeError(`Invalid options for ${field.label || field.fieldKey}`, 400)
      }
    }
  }
  if (needsSignature && !params.signatureDataUrl) {
    throw new SignEnvelopeError('Signature required', 400)
  }
  if (needsInitials && !params.initialsDataUrl && !params.signatureDataUrl) {
    throw new SignEnvelopeError('Initials required', 400)
  }

  const sigDir = uploadsDir(session.envelopeId)
  fs.mkdirSync(sigDir, { recursive: true })
  let signaturePath: string | null = null
  let initialsPath: string | null = null
  if (params.signatureDataUrl?.startsWith('data:image')) {
    const b64 = params.signatureDataUrl.split(',')[1] || ''
    const buf = Buffer.from(b64, 'base64')
    signaturePath = path.join(sigDir, `sig-${session.recipientId}.png`)
    fs.writeFileSync(signaturePath, buf)
    await persistUpload(signaturePath, { optional: true })
  }
  if (params.initialsDataUrl?.startsWith('data:image')) {
    const b64 = params.initialsDataUrl.split(',')[1] || ''
    const buf = Buffer.from(b64, 'base64')
    initialsPath = path.join(sigDir, `initials-${session.recipientId}.png`)
    fs.writeFileSync(initialsPath, buf)
    await persistUpload(initialsPath, { optional: true })
  } else if (needsInitials) {
    initialsPath = signaturePath
  }

  for (const field of myFields) {
    const submitted = params.fieldValues.find((v) => v.fieldId === field.id)
    const valueText =
      field.frozenValue ||
      (isAutoDateField(field.fieldType) ? signedDateText : submitted?.valueText) ||
      null
    const isSignature = field.fieldType === 'signature'
    const isInitials = field.fieldType === 'initials'
    await prisma.signatureFieldValue.create({
      data: {
        fieldId: field.id,
        recipientId: session.recipientId,
        valueType: isSignature || isInitials ? 'signature_png_path' : submitted?.valueType || 'text',
        valueText: isSignature || isInitials ? null : valueText,
        valuePath: isSignature ? signaturePath : isInitials ? initialsPath : null,
      },
    })
  }

  await prisma.signatureRecipient.update({
    where: { id: session.recipientId },
    data: { status: 'SIGNED', signedAt: new Date() },
  })
  await prisma.signatureSession.update({
    where: { id: session.id },
    data: { status: 'completed', completedAt: new Date() },
  })
  await prisma.signatureEnvelope.update({
    where: { id: session.envelopeId },
    data: { status: 'IN_PROGRESS' },
  })
  if (session.recipient.role === 'plaintiff') {
    await prisma.retainerAgreement.updateMany({
      where: { envelopeId: session.envelopeId },
      data: { retainerStatus: 'AWAITING_ATTORNEY' },
    })
    if (session.envelope.documentEnvelopeId) {
      const attorneyRecipient = await prisma.signatureRecipient.findFirst({
        where: {
          envelopeId: session.envelopeId,
          role: 'attorney',
          status: { notIn: ['SIGNED', 'DECLINED'] },
        },
        select: { id: true },
      })
      let countersignUrl: string | null = null
      if (attorneyRecipient) {
        const { mintFreshSignSession } = await import('./clearcaseiq-sign')
        countersignUrl = await mintFreshSignSession(session.envelopeId, attorneyRecipient.id)
        await prisma.signatureRecipient.update({
          where: { id: attorneyRecipient.id },
          data: { status: 'NOTIFIED', notifiedAt: new Date() },
        })
      }
      await prisma.documentEnvelope.update({
        where: { id: session.envelope.documentEnvelopeId },
        data: {
          clientSignedAt: new Date(),
          status: 'sent',
          ...(countersignUrl ? { countersignUrl } : {}),
        },
      })
      const { notifyCountersignerClientSignedSafe } = await import('./countersign')
      notifyCountersignerClientSignedSafe(session.envelope.documentEnvelopeId)
    }
  }

  await appendSignatureEvent({
    eventType: 'SIGNATURE_SUBMITTED',
    lawFirmId: session.envelope.lawFirmId,
    envelopeId: session.envelopeId,
    recipientId: session.recipientId,
    actorType: 'recipient',
    actorId: session.recipientId,
  }).catch(() => undefined)

  const recipients = await prisma.signatureRecipient.findMany({ where: { envelopeId: session.envelopeId } })
  const allSigned = recipients.every((r) => r.status === 'SIGNED')
  if (allSigned) {
    await enqueueFinalization(session.envelopeId)
  }

  return { ok: true, envelopeStatus: allSigned ? 'FINALIZING' : 'IN_PROGRESS', allSigned }
}

export async function declineSigning(params: { rawToken: string; reason?: string }) {
  const session = await getSessionByRawToken(params.rawToken)
  await prisma.signatureRecipient.update({
    where: { id: session.recipientId },
    data: { status: 'DECLINED', declinedAt: new Date(), declineReason: params.reason || null },
  })
  await prisma.signatureEnvelope.update({
    where: { id: session.envelopeId },
    data: { status: 'DECLINED', declinedAt: new Date() },
  })
  await prisma.retainerAgreement.updateMany({
    where: { envelopeId: session.envelopeId },
    data: { retainerStatus: 'DECLINED' },
  })
  if (session.envelope.documentEnvelopeId) {
    await prisma.documentEnvelope.update({
      where: { id: session.envelope.documentEnvelopeId },
      data: { status: 'declined', declinedAt: new Date() },
    })
  }
  await appendSignatureEvent({
    eventType: 'ENVELOPE_DECLINED',
    lawFirmId: session.envelope.lawFirmId,
    envelopeId: session.envelopeId,
    recipientId: session.recipientId,
    metadata: { reason: params.reason || null },
  }).catch(() => undefined)
  await notifyAttorneyAuthorizationOutcome({
    envelopeId: session.envelopeId,
    outcome: 'declined',
    reason: params.reason || null,
  }).catch(() => undefined)
  return { ok: true }
}

/**
 * First PDF open: bump SignatureEnvelope SENT→IN_PROGRESS and project
 * DocumentEnvelope to viewed/viewedAt so case Documents match Dropbox Sent→Viewed.
 */
export async function markSignEnvelopeViewedOnOpen(params: {
  envelopeId: string
  documentEnvelopeId?: string | null
}) {
  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: params.envelopeId },
    select: { id: true, status: true, documentEnvelopeId: true },
  })
  if (!envelope) return

  if (envelope.status === 'SENT') {
    await prisma.signatureEnvelope.update({
      where: { id: envelope.id },
      data: { status: 'IN_PROGRESS' },
    })
  }

  const bridgeId = params.documentEnvelopeId || envelope.documentEnvelopeId
  if (!bridgeId) return

  const bridge = await prisma.documentEnvelope.findUnique({
    where: { id: bridgeId },
    select: { id: true, status: true, viewedAt: true },
  })
  if (!bridge) return

  if (!['draft', 'sent', 'viewed'].includes(bridge.status)) return

  await prisma.documentEnvelope.update({
    where: { id: bridge.id },
    data: {
      status: 'viewed',
      viewedAt: bridge.viewedAt || new Date(),
    },
  })
}

/** In-app ping when the guest first opens the PDF (RECIPIENT_VIEWED). */
export async function notifyAttorneyRecipientViewed(params: {
  envelopeId: string
  recipientId: string
  recipientName?: string | null
  recipientRole?: string | null
}) {
  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: params.envelopeId },
    select: {
      id: true,
      title: true,
      leadId: true,
      attorneyId: true,
      documentEnvelopeId: true,
      lawFirmId: true,
    },
  })
  if (!envelope) return

  let attorneyId = envelope.attorneyId
  if (!attorneyId && envelope.documentEnvelopeId) {
    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: envelope.documentEnvelopeId },
      select: { attorneyId: true },
    })
    attorneyId = bridge?.attorneyId || null
  }
  if (!attorneyId) return

  const who = params.recipientName?.trim() || params.recipientRole || 'A signer'
  const subject = `Document opened: ${envelope.title}`
  const body = `${who} opened “${envelope.title}” for review.`

  const { notifyAttorneyInApp } = await import('../case-notifications')
  await notifyAttorneyInApp({
    attorneyId,
    eventType: 'signature_recipient_viewed',
    subject,
    body,
    leadId: envelope.leadId || undefined,
    payload: {
      envelopeId: envelope.id,
      recipientId: params.recipientId,
      recipientRole: params.recipientRole || null,
    },
  }).catch(() => undefined)

  const { recordSignatureNotification } = await import('./signature-notification-outbox')
  await recordSignatureNotification({
    envelopeId: envelope.id,
    channel: 'in_app',
    kind: 'viewed',
    recipientId: params.recipientId,
    status: 'sent',
    dedupeKey: `viewed:${envelope.id}:${params.recipientId}`,
  }).catch(() => undefined)
}

/** Notify the assigned attorney when an authorization is completed or declined. */
async function notifyAttorneyAuthorizationOutcome(params: {
  envelopeId: string
  outcome: 'completed' | 'declined'
  reason?: string | null
}) {
  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: params.envelopeId },
    include: {
      template: { select: { documentType: true } },
      recipients: { where: { role: 'attorney' }, take: 1 },
    },
  })
  if (!envelope) return

  const documentType = await resolveSignEnvelopeDocumentType(envelope)
  const workstreamB = documentType ? isWorkstreamBDocumentType(documentType) : false
  // Retainers already notify via countersign flow on client sign; only alert on
  // Workstream B completion, and on any decline.
  if (params.outcome === 'completed' && !workstreamB) return

  let attorneyId = envelope.attorneyId
  if (!attorneyId && envelope.documentEnvelopeId) {
    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: envelope.documentEnvelopeId },
      select: { attorneyId: true },
    })
    attorneyId = bridge?.attorneyId || null
  }

  let attorneyEmail = envelope.recipients[0]?.email || null
  if (!attorneyEmail && attorneyId) {
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { email: true },
    })
    attorneyEmail = attorney?.email || null
  }
  if (!attorneyEmail) return

  const { deliverDirectNotification } = await import('../platform-notifications')
  const { notifyAttorneyInApp } = await import('../case-notifications')
  const verb = params.outcome === 'completed' ? 'signed' : 'declined'
  const subject =
    params.outcome === 'completed'
      ? `Client signed: ${envelope.title}`
      : `Client declined: ${envelope.title}`
  const reasonLine =
    params.outcome === 'declined' && params.reason ? `\n\nReason: ${params.reason}` : ''
  const message = workstreamB
    ? `The client ${verb} the authorization "${envelope.title}".${reasonLine}\n\nOpen the case Documents & E-sign panel for the sealed copy or status.`
    : `The client ${verb} "${envelope.title}".${reasonLine}`

  if (attorneyId) {
    await notifyAttorneyInApp({
      attorneyId,
      eventType: params.outcome === 'completed' ? 'signature_authorization_completed' : 'signature_authorization_declined',
      subject,
      body: message,
      leadId: envelope.leadId || undefined,
      payload: { envelopeId: envelope.id, documentType, outcome: params.outcome },
    }).catch(() => undefined)
  }

  const { recordSignatureNotification } = await import('./signature-notification-outbox')
  const kind = params.outcome === 'completed' ? 'completed' : 'declined'
  const dedupeKey = `${kind}:${envelope.id}:attorney:email`
  try {
    await deliverDirectNotification({
      type: 'email',
      recipient: attorneyEmail,
      subject,
      message,
      role: 'attorney',
      attorneyId: attorneyId || undefined,
      metadata: { eventType: `signature_authorization_${params.outcome}`, envelopeId: envelope.id, documentType },
    })
    await recordSignatureNotification({
      envelopeId: envelope.id,
      channel: 'email',
      kind,
      status: 'sent',
      dedupeKey,
    })
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await recordSignatureNotification({
      envelopeId: envelope.id,
      channel: 'email',
      kind,
      status: 'queued',
      error,
      dedupeKey,
    }).catch(() => undefined)
  }
}

/** Outbox redelivery for completed/declined attorney authorization emails. */
export async function redeliverAuthorizationOutcomeChannel(params: {
  envelopeId: string
  kind: 'completed' | 'declined'
}): Promise<void> {
  await notifyAttorneyAuthorizationOutcome({
    envelopeId: params.envelopeId,
    outcome: params.kind,
  })
}

/** After ClearCaseIQ Sign seals a doc, mirror provider completion side effects on the bridge. */
async function applyBridgedCompletionSideEffects(documentEnvelopeId: string, completedPath: string, certPath: string) {
  const bridge = await prisma.documentEnvelope.update({
    where: { id: documentEnvelopeId },
    data: {
      status: 'signed',
      signedAt: new Date(),
      clientSignedAt: new Date(),
      signedFilePath: completedPath,
      auditTrailUrl: certPath,
    },
  })

  try {
    const { fileSignedAgreementIntoCase, fileSignCertificateIntoCase } = await import('./esign-service')
    await fileSignedAgreementIntoCase(bridge.id)
    await fileSignCertificateIntoCase(bridge.id, certPath)
  } catch (err) {
    logger.warn('Failed to file ClearCaseIQ Sign agreement into case documents', {
      envelopeId: bridge.id,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  if (bridge.documentType === 'hipaa_authorization') {
    try {
      const lead = await prisma.leadSubmission.findUnique({
        where: { id: bridge.leadId },
        select: { assessmentId: true },
      })
      if (lead?.assessmentId) {
        const { completeHipaaOpeningTaskIfSatisfied } = await import('../case-opening')
        await completeHipaaOpeningTaskIfSatisfied(lead.assessmentId)
        const { recordHipaaConsent } = await import('../hipaa-consent')
        await recordHipaaConsent(lead.assessmentId, bridge.id)
      }
    } catch (err) {
      logger.warn('ClearCaseIQ Sign HIPAA completion side effects failed', {
        envelopeId: bridge.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

async function enqueueFinalization(envelopeId: string) {
  const jobKey = `finalize:${envelopeId}`
  const envelope = await prisma.signatureEnvelope.update({
    where: { id: envelopeId },
    data: { status: 'FINALIZING' },
    select: { id: true, documentEnvelopeId: true },
  })
  if (envelope.documentEnvelopeId) {
    await prisma.documentEnvelope
      .update({
        where: { id: envelope.documentEnvelopeId },
        data: { status: 'sealing' },
      })
      .catch(() => undefined)
  }
  await prisma.signatureFinalizationJob.upsert({
    where: { jobKey },
    create: {
      envelopeId,
      jobKey,
      status: 'queued',
      payloadJson: JSON.stringify({ envelopeId }),
    },
    update: { status: 'queued', availableAt: new Date(), attemptCount: 0, lastError: null },
  })
  await appendSignatureEvent({
    eventType: 'ENVELOPE_FINALIZING',
    envelopeId,
  }).catch(() => undefined)
}

/** Flatten field values + signatures onto the frozen PDF and emit CoC. */
export async function runSignFinalizationJob(jobId: string): Promise<'succeeded' | 'failed' | 'dead'> {
  const job = await prisma.signatureFinalizationJob.findUnique({ where: { id: jobId } })
  if (!job || job.status === 'succeeded') return 'succeeded'
  if (job.status === 'dead') return 'dead'
  const running = await prisma.signatureFinalizationJob.update({
    where: { id: job.id },
    data: { status: 'running', startedAt: new Date(), attemptCount: { increment: 1 } },
  })
  try {
    const envelope = await prisma.signatureEnvelope.findUniqueOrThrow({
      where: { id: job.envelopeId },
      include: {
        documents: true,
        fields: true,
        recipients: true,
        consents: true,
      },
    })
    const frozen = envelope.documents.find((d) => d.kind === 'frozen')
    if (!frozen?.filePath || !(await ensureReadablePath(frozen.filePath))) {
      throw new Error('Frozen PDF missing')
    }

    const pdfBytes = fs.readFileSync(frozen.filePath)
    const pdf = await PDFDocument.load(pdfBytes)
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    const pages = pdf.getPages()
    const values = await prisma.signatureFieldValue.findMany({
      where: { field: { envelopeId: envelope.id } },
      include: { field: true },
    })

    for (const value of values) {
      const field = value.field
      const page = pages[field.page]
      if (!page) continue
      const { width, height } = page.getSize()
      const x = field.x * width
      const yTop = field.y * height
      const w = field.width * width
      const h = field.height * height
      const y = height - yTop - h
      if (
        (field.fieldType === 'signature' || field.fieldType === 'initials') &&
        value.valuePath &&
        (await ensureReadablePath(value.valuePath))
      ) {
        const png = await pdf.embedPng(fs.readFileSync(value.valuePath))
        page.drawImage(png, { x, y, width: w, height: h })
      } else {
        let text = value.valueText || field.frozenValue || ''
        if (field.fieldType === 'checkbox') {
          const checked = /^(true|yes|1|on|checked|x)$/i.test(String(text).trim())
          text = checked ? 'X' : ''
        }
        if (text) {
          page.drawText(text.slice(0, 120), {
            x: x + 2,
            y: y + h / 3,
            size: Math.min(field.fieldType === 'checkbox' ? 14 : 11, h * 0.7),
            font,
            color: rgb(0.1, 0.1, 0.1),
          })
        }
      }
    }

    const completedBytes = Buffer.from(await pdf.save())
    const completedSha = sha256(completedBytes)
    const dir = uploadsDir(envelope.id)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const completedPath = path.join(dir, 'completed.pdf')
    fs.writeFileSync(completedPath, completedBytes)
    await persistUpload(completedPath, { optional: true })

    const cert = await buildCertificatePdf(envelope, frozen.sha256, completedSha)
    const certPath = path.join(dir, 'certificate.pdf')
    fs.writeFileSync(certPath, cert.bytes)
    await persistUpload(certPath, { optional: true })

    // Retries must replace prior artifacts, not create duplicates.
    await prisma.signatureDocument.deleteMany({
      where: { envelopeId: envelope.id, kind: { in: ['completed', 'certificate'] } },
    })
    await prisma.signatureCertificate.deleteMany({ where: { envelopeId: envelope.id } })

    await prisma.signatureDocument.create({
      data: {
        envelopeId: envelope.id,
        kind: 'completed',
        fileName: 'completed.pdf',
        filePath: completedPath,
        fileMime: 'application/pdf',
        fileSize: completedBytes.length,
        sha256: completedSha,
      },
    })
    await prisma.signatureDocument.create({
      data: {
        envelopeId: envelope.id,
        kind: 'certificate',
        fileName: 'certificate.pdf',
        filePath: certPath,
        fileMime: 'application/pdf',
        fileSize: cert.bytes.length,
        sha256: cert.sha256,
      },
    })
    await prisma.signatureCertificate.create({
      data: {
        envelopeId: envelope.id,
        filePath: certPath,
        sha256: cert.sha256,
        sealJson: JSON.stringify({
          alg: 'sha256-platform-manifest',
          frozenSha256: frozen.sha256,
          completedSha256: completedSha,
          sealedAt: new Date().toISOString(),
        }),
      },
    })

    await prisma.signatureEnvelope.update({
      where: { id: envelope.id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    })
    await prisma.retainerAgreement.updateMany({
      where: { envelopeId: envelope.id },
      data: { retainerStatus: 'EXECUTED' },
    })
    if (envelope.documentEnvelopeId) {
      await applyBridgedCompletionSideEffects(envelope.documentEnvelopeId, completedPath, certPath)
    }

    await prisma.signatureFinalizationJob.update({
      where: { id: job.id },
      data: { status: 'succeeded', completedAt: new Date(), lastError: null },
    })
    await appendSignatureEvent({
      eventType: 'ENVELOPE_COMPLETED',
      lawFirmId: envelope.lawFirmId,
      envelopeId: envelope.id,
      documentHash: completedSha,
    }).catch(() => undefined)
    await notifyAttorneyAuthorizationOutcome({
      envelopeId: envelope.id,
      outcome: 'completed',
    }).catch(() => undefined)
    const { notifyPlaintiffSignedCopyReady } = await import('./signature-request-notify')
    await notifyPlaintiffSignedCopyReady(envelope.id).catch(async (err) => {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('Plaintiff signed-copy-ready notify failed', { envelopeId: envelope.id, error: message })
      const { recordSignatureNotification } = await import('./signature-notification-outbox')
      await recordSignatureNotification({
        envelopeId: envelope.id,
        channel: 'email',
        kind: 'signed_copy_ready',
        status: 'queued',
        error: message,
        dedupeKey: `signed_copy_ready:${envelope.id}:email:queued`,
      }).catch(() => undefined)
    })
    return 'succeeded'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const attempts = running.attemptCount
    const dead = attempts >= FINALIZATION_MAX_ATTEMPTS
    const backoffMs = Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 6 * 60 * 60 * 1000)
    await prisma.signatureFinalizationJob.update({
      where: { id: job.id },
      data: {
        status: dead ? 'dead' : 'failed',
        lastError: message,
        availableAt: dead ? new Date() : new Date(Date.now() + backoffMs),
      },
    })
    await prisma.signatureEnvelope.update({
      where: { id: job.envelopeId },
      data: { status: 'FINALIZATION_FAILED' },
    })
    const failedEnvelope = await prisma.signatureEnvelope.findUnique({
      where: { id: job.envelopeId },
      select: { documentEnvelopeId: true },
    })
    if (failedEnvelope?.documentEnvelopeId) {
      await prisma.documentEnvelope
        .update({
          where: { id: failedEnvelope.documentEnvelopeId },
          data: { status: 'failed' },
        })
        .catch(() => undefined)
    }
    await appendSignatureEvent({
      eventType: 'FINALIZATION_FAILED',
      envelopeId: job.envelopeId,
      metadata: { error: message, attemptCount: attempts, dead },
    }).catch(() => undefined)
    await notifySignEnvelopeLifecycle({
      envelopeId: job.envelopeId,
      kind: 'finalization_failed',
      reason: message,
      meta: { dead, attemptCount: attempts, error: message },
    }).catch(() => undefined)
    logger.error('ClearCaseIQ Sign finalization failed', { jobId, error: message, attempts, dead })
    return dead ? 'dead' : 'failed'
  }
}

/** Re-queue a failed/dead finalization job and run it immediately (firm retry). */
export async function retrySignFinalization(params: {
  envelopeId: string
  lawFirmId: string
}): Promise<{ ok: true; result: 'succeeded' | 'failed' | 'dead' }> {
  const envelope = await prisma.signatureEnvelope.findFirst({
    where: { id: params.envelopeId, lawFirmId: params.lawFirmId },
    select: { id: true, status: true },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  if (!['FINALIZATION_FAILED', 'FINALIZING'].includes(envelope.status)) {
    throw new SignEnvelopeError(`Cannot retry finalization for status "${envelope.status}"`, 409)
  }
  const job = await prisma.signatureFinalizationJob.findFirst({
    where: { envelopeId: envelope.id },
    orderBy: { createdAt: 'desc' },
  })
  if (!job) throw new SignEnvelopeError('No finalization job found for this envelope', 404)
  if (job.status === 'succeeded') {
    throw new SignEnvelopeError('Finalization already succeeded', 409)
  }
  await prisma.signatureFinalizationJob.update({
    where: { id: job.id },
    data: {
      status: 'queued',
      availableAt: new Date(),
      lastError: null,
      // Firm-initiated retry gets a fresh attempt budget.
      attemptCount: 0,
    },
  })
  await prisma.signatureEnvelope.update({
    where: { id: envelope.id },
    data: { status: 'FINALIZING' },
  })
  const result = await runSignFinalizationJob(job.id)
  return { ok: true, result }
}

/** Platform-admin retry from Sign ops health (no firm scope). */
export async function adminRetrySignFinalizationJob(jobId: string): Promise<{
  ok: true
  result: 'succeeded' | 'failed' | 'dead'
  envelopeId: string
}> {
  const job = await prisma.signatureFinalizationJob.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      status: true,
      envelopeId: true,
      envelope: { select: { id: true, status: true } },
    },
  })
  if (!job) throw new SignEnvelopeError('Finalization job not found', 404)
  if (job.status === 'succeeded') {
    throw new SignEnvelopeError('Finalization already succeeded', 409)
  }
  if (job.status === 'running') {
    throw new SignEnvelopeError('Finalization job is already running', 409)
  }
  await prisma.signatureFinalizationJob.update({
    where: { id: job.id },
    data: {
      status: 'queued',
      availableAt: new Date(),
      lastError: null,
      attemptCount: 0,
    },
  })
  await prisma.signatureEnvelope.update({
    where: { id: job.envelopeId },
    data: { status: 'FINALIZING' },
  })
  const result = await runSignFinalizationJob(job.id)
  return { ok: true, result, envelopeId: job.envelopeId }
}

async function buildCertificatePdf(
  envelope: { id: string; title: string; recipients: Array<{ name: string; email: string; role: string; signedAt: Date | null }>; consents: Array<{ consentVersion: string }> },
  frozenSha: string,
  completedSha: string,
): Promise<{ bytes: Buffer; sha256: string }> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  let y = 740
  const line = (text: string, size = 11, useBold = false) => {
    page.drawText(text, { x: 50, y, size, font: useBold ? bold : font })
    y -= size + 8
  }
  line('Certificate of Completion', 18, true)
  line('ClearCaseIQ Sign', 12)
  y -= 8
  line(`Envelope: ${envelope.id}`)
  line(`Document: ${envelope.title}`)
  line(`Completed: ${new Date().toISOString()}`)
  line(`Frozen SHA-256: ${frozenSha}`, 9)
  line(`Completed SHA-256: ${completedSha}`, 9)
  y -= 8
  line('Recipients', 13, true)
  for (const r of envelope.recipients) {
    line(`${r.role}: ${r.name} <${r.email}> signed=${r.signedAt?.toISOString() || 'n/a'}`, 10)
  }
  if (envelope.consents[0]) line(`Consent version: ${envelope.consents[0].consentVersion}`, 10)
  line('Platform seal: SHA-256 manifest (not a personal digital certificate)', 9)
  const bytes = Buffer.from(await pdf.save())
  return { bytes, sha256: sha256(bytes) }
}

export async function processQueuedFinalizations(limit = 20): Promise<{
  scanned: number
  succeeded: number
  failed: number
  dead: number
}> {
  const jobs = await prisma.signatureFinalizationJob.findMany({
    where: {
      status: { in: ['queued', 'failed'] },
      availableAt: { lte: new Date() },
      attemptCount: { lt: FINALIZATION_MAX_ATTEMPTS },
    },
    orderBy: { availableAt: 'asc' },
    take: limit,
  })
  let succeeded = 0
  let failed = 0
  let dead = 0
  for (const job of jobs) {
    const result = await runSignFinalizationJob(job.id)
    if (result === 'succeeded') succeeded += 1
    else if (result === 'dead') dead += 1
    else failed += 1
  }
  return { scanned: jobs.length, succeeded, failed, dead }
}

/** Background sweep alias used by `index.ts` scheduler. */
export async function runSignFinalizationSweep(limit = 20): Promise<{
  scanned: number
  finalized: number
  failed: number
  dead: number
}> {
  const result = await processQueuedFinalizations(limit)
  return {
    scanned: result.scanned,
    finalized: result.succeeded,
    failed: result.failed,
    dead: result.dead,
  }
}

export async function confirmRetainerEngagement(params: {
  retainerId: string
  lawFirmId: string
  confirmedById: string
}) {
  const retainer = await prisma.retainerAgreement.findFirst({
    where: { id: params.retainerId, lawFirmId: params.lawFirmId },
    include: { envelope: true },
  })
  if (!retainer) throw new SignEnvelopeError('Retainer agreement not found', 404)
  if (retainer.retainerStatus !== 'EXECUTED' && retainer.envelope.status !== 'COMPLETED') {
    throw new SignEnvelopeError('Agreement must be fully executed before confirming engagement', 409)
  }
  await prisma.retainerAgreement.update({
    where: { id: retainer.id },
    data: {
      engagementConfirmedAt: new Date(),
      engagementConfirmedById: params.confirmedById,
    },
  })
  await appendSignatureEvent({
    eventType: 'ENGAGEMENT_CONFIRMED',
    lawFirmId: params.lawFirmId,
    envelopeId: retainer.envelopeId,
    actorType: 'attorney',
    actorId: params.confirmedById,
    metadata: { retainerId: retainer.id, leadId: retainer.leadId },
  }).catch(() => undefined)
  if (retainer.leadId) {
    const { onRetainerSigned } = await import('../intake-acquire')
    await onRetainerSigned({
      leadId: retainer.leadId,
      envelopeId: retainer.envelope.documentEnvelopeId || retainer.envelopeId,
      documentType: 'retainer',
    })
  }
  return { ok: true, retained: Boolean(retainer.leadId) }
}

/** Open for void / email fix — includes seal-in-flight. */
const OPEN_SIGN_STATUSES = new Set(['DRAFT', 'SENT', 'IN_PROGRESS', 'FINALIZING'])
/** Remind / share / countersign — not while PDF seal is running. */
const REMINDABLE_SIGN_STATUSES = new Set(['DRAFT', 'SENT', 'IN_PROGRESS'])

export async function voidSignEnvelope(params: {
  envelopeId: string
  lawFirmId: string
  reason?: string | null
}) {
  const envelope = await prisma.signatureEnvelope.findFirst({
    where: { id: params.envelopeId, lawFirmId: params.lawFirmId },
    select: { id: true, status: true, documentEnvelopeId: true },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  if (!OPEN_SIGN_STATUSES.has(envelope.status) && envelope.status !== 'FINALIZATION_FAILED') {
    throw new SignEnvelopeError(`Cannot void an envelope that is "${envelope.status}"`, 409)
  }
  await prisma.signatureEnvelope.update({
    where: { id: envelope.id },
    data: {
      status: 'VOIDED',
      voidedAt: new Date(),
      voidReason: params.reason || 'voided_by_firm',
    },
  })
  await prisma.signatureSession.updateMany({
    where: { envelopeId: envelope.id, status: 'active' },
    data: { status: 'revoked' },
  })
  await prisma.retainerAgreement.updateMany({
    where: { envelopeId: envelope.id },
    data: { retainerStatus: 'VOIDED' },
  })
  if (envelope.documentEnvelopeId) {
    await prisma.documentEnvelope.update({
      where: { id: envelope.documentEnvelopeId },
      data: { status: 'voided' },
    })
  }
  await appendSignatureEvent({
    eventType: 'ENVELOPE_VOIDED',
    lawFirmId: params.lawFirmId,
    envelopeId: envelope.id,
    metadata: { reason: params.reason || null },
  }).catch(() => undefined)
  await notifySignEnvelopeLifecycle({ envelopeId: envelope.id, kind: 'voided', reason: params.reason }).catch(
    () => undefined,
  )
  return { ok: true }
}

/** In-app (and best-effort) alerts for Sign envelope lifecycle events. */
export async function notifySignEnvelopeLifecycle(params: {
  envelopeId: string
  kind: 'voided' | 'expired' | 'finalization_failed'
  reason?: string | null
  meta?: { dead?: boolean; attemptCount?: number; error?: string | null }
}) {
  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: params.envelopeId },
    select: {
      id: true,
      title: true,
      leadId: true,
      attorneyId: true,
      assessmentId: true,
      documentEnvelopeId: true,
    },
  })
  if (!envelope) return

  let attorneyId = envelope.attorneyId
  if (!attorneyId && envelope.documentEnvelopeId) {
    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: envelope.documentEnvelopeId },
      select: { attorneyId: true },
    })
    attorneyId = bridge?.attorneyId || null
  }

  let subject: string
  let body: string
  let eventType: string
  if (params.kind === 'finalization_failed') {
    const dead = Boolean(params.meta?.dead)
    const attempts = params.meta?.attemptCount
    subject = dead
      ? `Seal permanently failed: ${envelope.title}`
      : `Seal failed: ${envelope.title}`
    body = dead
      ? `ClearCaseIQ Sign could not seal "${envelope.title}" after repeated attempts. Open the case Documents & E-sign panel and use Retry seal, or void and re-send.`
      : `ClearCaseIQ Sign failed to seal "${envelope.title}"${
          attempts != null ? ` (attempt ${attempts})` : ''
        }. Open the case and use Retry seal.${
          params.meta?.error ? `\n\nDetail: ${String(params.meta.error).slice(0, 240)}` : ''
        }`
    eventType = 'signature_finalization_failed'
  } else if (params.kind === 'voided') {
    subject = `Signature request voided: ${envelope.title}`
    const reasonLine = params.reason ? `\n\nReason: ${params.reason}` : ''
    body = `The signature request "${envelope.title}" was voided. The signing link no longer works.${reasonLine}`
    eventType = 'signature_voided'
  } else {
    subject = `Signature request expired: ${envelope.title}`
    body = `The signature request "${envelope.title}" expired before it was completed.`
    eventType = 'signature_expired'
  }

  let attorneyName: string | null = null
  let attorneyEmail: string | null = null
  if (attorneyId) {
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { name: true, email: true },
    })
    attorneyName = attorney?.name || null
    attorneyEmail = attorney?.email || null
  }

  const { recordSignatureNotification } = await import('./signature-notification-outbox')
  const envelopeId = envelope.id

  async function deliverLifecycleChannel(opts: {
    channel: 'email' | 'sms'
    dedupeKey: string
    send: () => Promise<void>
  }) {
    try {
      await opts.send()
      await recordSignatureNotification({
        envelopeId,
        channel: opts.channel,
        kind: params.kind,
        status: 'sent',
        dedupeKey: opts.dedupeKey,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await recordSignatureNotification({
        envelopeId,
        channel: opts.channel,
        kind: params.kind,
        status: 'queued',
        error: message,
        dedupeKey: opts.dedupeKey,
      }).catch(() => undefined)
    }
  }

  if (attorneyId) {
    const { notifyAttorneyInApp } = await import('../case-notifications')
    await notifyAttorneyInApp({
      attorneyId,
      eventType,
      subject,
      body,
      leadId: envelope.leadId || undefined,
      payload: {
        envelopeId: envelope.id,
        kind: params.kind,
        ...(params.meta || {}),
      },
    }).catch(() => undefined)

    // Attorney email for void/expire/seal-fail (plaintiffs already get email+SMS on void/expire).
    if (attorneyEmail) {
      const attorneyDedupe =
        params.kind === 'finalization_failed'
          ? `finalization_failed:${envelope.id}:attorney:${params.meta?.dead ? 'dead' : 'failed'}:${params.meta?.attemptCount ?? 0}`
          : `${params.kind}:${envelope.id}:attorney:email`
      await deliverLifecycleChannel({
        channel: 'email',
        dedupeKey: attorneyDedupe,
        send: async () => {
          const { deliverDirectNotification } = await import('../platform-notifications')
          await deliverDirectNotification({
            type: 'email',
            recipient: attorneyEmail!,
            subject,
            message: body,
            role: 'attorney',
            attorneyId,
            metadata: { eventType, envelopeId: envelope.id, kind: params.kind },
          })
        },
      })
    }
  }

  // Void/expire also notify the client (in-app + email + SMS); seal failures stay attorney-facing.
  if (params.kind !== 'finalization_failed' && envelope.assessmentId) {
    const assessment = await prisma.assessment.findUnique({
      where: { id: envelope.assessmentId },
      select: {
        userId: true,
        user: { select: { email: true, firstName: true } },
      },
    })
    const plaintiff = await prisma.signatureRecipient.findFirst({
      where: { envelopeId: envelope.id, role: 'plaintiff' },
      select: { email: true, name: true },
    })
    const tasksLink = '/dashboard?tab=tasks'
    const { webUrl } = await import('../app-url')

    if (assessment?.userId) {
      const { notifyPlaintiffInApp } = await import('../case-notifications')
      await notifyPlaintiffInApp({
        userId: assessment.userId,
        recipientEmail: plaintiff?.email || assessment.user?.email || null,
        attorneyId: attorneyId || undefined,
        assessmentId: envelope.assessmentId,
        eventType,
        subject,
        body,
        link: tasksLink,
        payload: { envelopeId: envelope.id, kind: params.kind, leadId: envelope.leadId },
      }).catch(() => undefined)
    }

    const recipient = plaintiff?.email || assessment?.user?.email || null
    if (recipient) {
      const firstName =
        assessment?.user?.firstName || plaintiff?.name?.split(/\s+/)[0] || 'there'
      const fromName = attorneyName || 'Your attorney'
      await deliverLifecycleChannel({
        channel: 'email',
        dedupeKey: `${params.kind}:${envelope.id}:plaintiff:email`,
        send: async () => {
          const { deliverDirectNotification } = await import('../platform-notifications')
          await deliverDirectNotification({
            type: 'email',
            recipient,
            subject,
            message: `Hi ${firstName},\n\n${body}\n\nYou can review status under Tasks on your ClearCaseIQ dashboard.\n\nBest regards,\n${fromName}`,
            cta: { label: 'View your tasks', url: webUrl(tasksLink) },
            userId: assessment?.userId || null,
            assessmentId: envelope.assessmentId,
            attorneyId: attorneyId || null,
            role: 'plaintiff',
            replyTo: attorneyEmail || null,
            fromName,
            metadata: { eventType, envelopeId: envelope.id, kind: params.kind },
          })
        },
      })
    }

    try {
      const { claimantPhoneForAssessment } = await import('../case-phone-binding')
      const phone = await claimantPhoneForAssessment(envelope.assessmentId)
      if (phone) {
        await deliverLifecycleChannel({
          channel: 'sms',
          dedupeKey: `${params.kind}:${envelope.id}:plaintiff:sms`,
          send: async () => {
            const { sendSms } = await import('../sms')
            const short =
              params.kind === 'voided'
                ? `Signature request voided: "${envelope.title}". The signing link no longer works.`
                : `Signature request expired: "${envelope.title}" was not completed in time.`
            await sendSms(phone, `${short} ${webUrl(tasksLink)} Reply STOP to opt out.`)
          },
        })
      }
    } catch {
      /* phone lookup is best-effort; SMS delivery failures queue above */
    }
  }
}

/**
 * Outbox redelivery for voided / expired / finalization_failed channel rows.
 * Audience is inferred from dedupeKey (`…:attorney:email`, `…:plaintiff:email|sms`).
 */
export async function redeliverSignLifecycleChannel(params: {
  envelopeId: string
  kind: string
  channel: 'email' | 'sms' | 'in_app'
  dedupeKey?: string | null
}): Promise<void> {
  if (!['voided', 'expired', 'finalization_failed'].includes(params.kind)) {
    throw new Error(`No lifecycle redelivery for kind "${params.kind}"`)
  }
  if (params.channel === 'in_app') {
    throw new Error('In-app lifecycle rows are not requeued')
  }

  const audience = String(params.dedupeKey || '').includes(':attorney:')
    ? 'attorney'
    : String(params.dedupeKey || '').includes(':plaintiff:')
      ? 'plaintiff'
      : params.kind === 'finalization_failed'
        ? 'attorney'
        : 'plaintiff'

  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: params.envelopeId },
    select: {
      id: true,
      title: true,
      leadId: true,
      attorneyId: true,
      assessmentId: true,
      documentEnvelopeId: true,
    },
  })
  if (!envelope) throw new Error('Envelope not found')

  let attorneyId = envelope.attorneyId
  if (!attorneyId && envelope.documentEnvelopeId) {
    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: envelope.documentEnvelopeId },
      select: { attorneyId: true },
    })
    attorneyId = bridge?.attorneyId || null
  }

  let subject: string
  let body: string
  let eventType: string
  if (params.kind === 'finalization_failed') {
    subject = `Seal failed: ${envelope.title}`
    body = `ClearCaseIQ Sign could not seal "${envelope.title}". Open the case Documents & E-sign panel and use Retry seal, or void and re-send.`
    eventType = 'signature_finalization_failed'
  } else if (params.kind === 'voided') {
    subject = `Signature request voided: ${envelope.title}`
    body = `The signature request "${envelope.title}" was voided. The signing link no longer works.`
    eventType = 'signature_voided'
  } else {
    subject = `Signature request expired: ${envelope.title}`
    body = `The signature request "${envelope.title}" expired before it was completed.`
    eventType = 'signature_expired'
  }

  if (audience === 'attorney') {
    if (params.channel !== 'email') throw new Error('Attorney lifecycle redelivery is email-only')
    if (!attorneyId) throw new Error('No attorney on envelope')
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { email: true },
    })
    if (!attorney?.email) throw new Error('Attorney has no email')
    const { deliverDirectNotification } = await import('../platform-notifications')
    await deliverDirectNotification({
      type: 'email',
      recipient: attorney.email,
      subject,
      message: body,
      role: 'attorney',
      attorneyId,
      metadata: { eventType, envelopeId: envelope.id, kind: params.kind, redelivery: true },
    })
    return
  }

  if (params.kind === 'finalization_failed') {
    throw new Error('Plaintiff is not notified on finalization_failed')
  }
  if (!envelope.assessmentId) throw new Error('No assessment on envelope')

  const tasksLink = '/dashboard?tab=tasks'
  const { webUrl } = await import('../app-url')
  const assessment = await prisma.assessment.findUnique({
    where: { id: envelope.assessmentId },
    select: { userId: true, user: { select: { email: true, firstName: true } } },
  })
  const plaintiff = await prisma.signatureRecipient.findFirst({
    where: { envelopeId: envelope.id, role: 'plaintiff' },
    select: { email: true, name: true },
  })

  if (params.channel === 'sms') {
    const { claimantPhoneForAssessment } = await import('../case-phone-binding')
    const { sendSms } = await import('../sms')
    const phone = await claimantPhoneForAssessment(envelope.assessmentId)
    if (!phone) throw new Error('No claimant phone on file')
    const short =
      params.kind === 'voided'
        ? `Signature request voided: "${envelope.title}". The signing link no longer works.`
        : `Signature request expired: "${envelope.title}" was not completed in time.`
    await sendSms(phone, `${short} ${webUrl(tasksLink)} Reply STOP to opt out.`)
    return
  }

  const recipient = plaintiff?.email || assessment?.user?.email || null
  if (!recipient) throw new Error('No plaintiff email on file')
  let attorneyName: string | null = null
  let attorneyEmail: string | null = null
  if (attorneyId) {
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { name: true, email: true },
    })
    attorneyName = attorney?.name || null
    attorneyEmail = attorney?.email || null
  }
  const firstName = assessment?.user?.firstName || plaintiff?.name?.split(/\s+/)[0] || 'there'
  const fromName = attorneyName || 'Your attorney'
  const { deliverDirectNotification } = await import('../platform-notifications')
  await deliverDirectNotification({
    type: 'email',
    recipient,
    subject,
    message: `Hi ${firstName},\n\n${body}\n\nYou can review status under Tasks on your ClearCaseIQ dashboard.\n\nBest regards,\n${fromName}`,
    cta: { label: 'View your tasks', url: webUrl(tasksLink) },
    userId: assessment?.userId || null,
    assessmentId: envelope.assessmentId,
    attorneyId: attorneyId || null,
    role: 'plaintiff',
    replyTo: attorneyEmail || null,
    fromName,
    metadata: { eventType, envelopeId: envelope.id, kind: params.kind, redelivery: true },
  })
}

/** Correct plaintiff email on an open ClearCaseIQ Sign envelope and re-notify. */
export async function correctSignSignerEmail(params: {
  envelopeId: string
  lawFirmId: string
  email: string
  name?: string
}) {
  const envelope = await prisma.signatureEnvelope.findFirst({
    where: { id: params.envelopeId, lawFirmId: params.lawFirmId },
    select: { id: true, status: true, documentEnvelopeId: true },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  if (!OPEN_SIGN_STATUSES.has(envelope.status)) {
    throw new SignEnvelopeError(`Cannot change recipient on an envelope that is "${envelope.status}"`, 409)
  }
  if (!envelope.documentEnvelopeId) {
    throw new SignEnvelopeError('Envelope bridge missing; cannot update recipient', 409)
  }
  const bridge = await prisma.documentEnvelope.findUnique({
    where: { id: envelope.documentEnvelopeId },
    select: { externalEnvelopeId: true, provider: true, signerEmail: true, signerName: true },
  })
  if (!bridge?.externalEnvelopeId) {
    throw new SignEnvelopeError('Envelope has not been sent yet', 409)
  }
  const { clearcaseiqSignProvider } = await import('./clearcaseiq-sign')
  if (!clearcaseiqSignProvider.updateSignerEmail) {
    throw new SignEnvelopeError('Provider does not support updating signer email', 501)
  }
  await clearcaseiqSignProvider.updateSignerEmail(bridge.externalEnvelopeId, params.email, params.name)
  const refreshed = await prisma.documentEnvelope.findUnique({
    where: { id: envelope.documentEnvelopeId },
    select: { signerEmail: true, signerName: true, signingUrl: true },
  })
  return {
    ok: true as const,
    signerEmail: refreshed?.signerEmail || params.email,
    signerName: refreshed?.signerName || params.name || null,
    signingUrl: refreshed?.signingUrl || null,
  }
}

export async function remindSignEnvelope(params: {
  envelopeId: string
  lawFirmId: string
  channel?: 'email' | 'text'
  attorney?: { id: string; name?: string | null; email?: string | null }
}) {
  const envelope = await prisma.signatureEnvelope.findFirst({
    where: { id: params.envelopeId, lawFirmId: params.lawFirmId },
    select: { id: true, status: true, documentEnvelopeId: true, leadId: true, assessmentId: true },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  if (!REMINDABLE_SIGN_STATUSES.has(envelope.status)) {
    throw new SignEnvelopeError(`Cannot remind on an envelope that is "${envelope.status}"`, 409)
  }
  if (!envelope.documentEnvelopeId) {
    throw new SignEnvelopeError('Envelope bridge missing; cannot send reminder', 409)
  }
  const bridge = await prisma.documentEnvelope.findUnique({
    where: { id: envelope.documentEnvelopeId },
    select: { externalEnvelopeId: true, provider: true, leadId: true },
  })
  if (!bridge?.externalEnvelopeId) {
    throw new SignEnvelopeError('Envelope has not been sent yet', 409)
  }

  const channel = params.channel === 'text' ? 'text' : 'email'
  const { recordSignatureNotification } = await import('./signature-notification-outbox')
  if (channel === 'text') {
    const leadId = envelope.leadId || bridge.leadId
    const assessmentId =
      envelope.assessmentId ||
      (
        await prisma.leadSubmission.findUnique({
          where: { id: leadId || '__none__' },
          select: { assessmentId: true },
        })
      )?.assessmentId
    if (!leadId || !assessmentId) {
      throw new SignEnvelopeError('Cannot text-remind without a linked case', 400)
    }
    const { textEnvelopeToClient } = await import('../client-packet')
    const firm = await prisma.lawFirm.findUnique({
      where: { id: params.lawFirmId },
      select: { name: true },
    })
    const result = await textEnvelopeToClient({
      leadId,
      assessmentId,
      envelopeId: envelope.documentEnvelopeId,
      attorney: {
        id: params.attorney?.id || '',
        name: params.attorney?.name || null,
        email: params.attorney?.email || null,
      },
      firmName: firm?.name || null,
      reminder: true,
    })
    if (!result.ok) {
      await recordSignatureNotification({
        envelopeId: envelope.id,
        channel: 'sms',
        kind: 'reminder',
        status: 'queued',
        error: result.error || 'Text reminder failed',
      })
      throw new SignEnvelopeError(result.error || 'Text reminder failed', result.status || 400)
    }
    await recordSignatureNotification({
      envelopeId: envelope.id,
      channel: 'sms',
      kind: 'reminder',
      status: 'sent',
      providerRef: result.deliveredTo || null,
    })
    return { ok: true, channel: 'text' as const, deliveredTo: result.deliveredTo }
  }

  const { getESignatureProvider } = await import('./index')
  const provider = getESignatureProvider(bridge.provider || 'clearcaseiq_sign')
  if (!provider.sendReminder) {
    throw new SignEnvelopeError('Reminders are not supported for this provider', 400)
  }
  try {
    await provider.sendReminder(bridge.externalEnvelopeId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await recordSignatureNotification({
      envelopeId: envelope.id,
      channel: 'email',
      kind: 'reminder',
      status: 'queued',
      error: message,
    })
    throw err
  }
  await recordSignatureNotification({
    envelopeId: envelope.id,
    channel: 'email',
    kind: 'reminder',
    status: 'sent',
  })
  return { ok: true, channel: 'email' as const }
}

async function requireFinishedSessionForArtifacts(rawToken: string) {
  const tokenHash = hashToken(rawToken)
  const session = await prisma.signatureSession.findUnique({
    where: { tokenHash },
    include: {
      envelope: {
        select: {
          id: true,
          status: true,
          documents: { where: { kind: { in: ['completed', 'certificate'] } }, select: { kind: true, filePath: true } },
        },
      },
      recipient: { select: { status: true } },
    },
  })
  if (!session) throw new SignEnvelopeError('Signing link is invalid', 404)
  if (session.status === 'revoked' || session.status === 'expired') {
    throw new SignEnvelopeError('Signing link is no longer valid', 410)
  }
  if (session.recipient.status !== 'SIGNED' && session.status !== 'completed') {
    throw new SignEnvelopeError('Finish signing before downloading', 409)
  }
  return session
}

/** Lightweight guest status for sealed PDF / CoC availability after signing. */
export async function getSessionArtifactStatus(rawToken: string): Promise<{
  envelopeStatus: string
  completed: boolean
  certificate: boolean
  /** Seal/finalization failed; guest should stop waiting on downloads. */
  failed: boolean
}> {
  const session = await requireFinishedSessionForArtifacts(rawToken)
  const kinds = new Set(session.envelope.documents.map((d) => d.kind))
  const failed = session.envelope.status === 'FINALIZATION_FAILED'
  return {
    envelopeStatus: session.envelope.status,
    completed: session.envelope.status === 'COMPLETED' && kinds.has('completed'),
    certificate: session.envelope.status === 'COMPLETED' && kinds.has('certificate'),
    failed,
  }
}

/**
 * Guest download of sealed PDF / CoC after the signer finished.
 * Allows completed sessions (normal getSessionByRawToken rejects them).
 */
export async function getSessionArtifactDownload(params: {
  rawToken: string
  kind: 'completed' | 'certificate'
}): Promise<{ filePath: string; fileName: string; mime: string; envelopeStatus: string }> {
  const session = await requireFinishedSessionForArtifacts(params.rawToken)
  if (session.envelope.status !== 'COMPLETED') {
    throw new SignEnvelopeError('Completed document is not available yet', 409)
  }
  const file = await getSignEnvelopeDownload({
    envelopeId: session.envelope.id,
    kind: params.kind,
  })
  return { ...file, envelopeStatus: session.envelope.status }
}

export async function getSignEnvelopeDownload(params: {
  envelopeId: string
  kind: 'completed' | 'certificate'
  lawFirmId?: string | null
  assessmentId?: string | null
}): Promise<{ filePath: string; fileName: string; mime: string }> {
  const where: any = { id: params.envelopeId }
  if (params.lawFirmId) where.lawFirmId = params.lawFirmId
  if (params.assessmentId) where.assessmentId = params.assessmentId
  const envelope = await prisma.signatureEnvelope.findFirst({
    where,
    include: {
      documents: { where: { kind: params.kind } },
    },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  if (envelope.status !== 'COMPLETED') {
    throw new SignEnvelopeError('Completed document is not available yet', 409)
  }
  const doc = envelope.documents[0]
  if (!doc?.filePath || !(await ensureReadablePath(doc.filePath))) {
    throw new SignEnvelopeError(`${params.kind} document not available`, 404)
  }
  return {
    filePath: doc.filePath,
    fileName: doc.fileName || `${params.kind}.pdf`,
    mime: doc.fileMime || 'application/pdf',
  }
}

export async function listSignEnvelopeEvents(params: {
  envelopeId: string
  lawFirmId: string
  limit?: number
}) {
  const envelope = await prisma.signatureEnvelope.findFirst({
    where: { id: params.envelopeId, lawFirmId: params.lawFirmId },
    select: { id: true },
  })
  if (!envelope) throw new SignEnvelopeError('Envelope not found', 404)
  const events = await prisma.signatureEvent.findMany({
    where: { envelopeId: envelope.id },
    orderBy: { createdAt: 'asc' },
    take: Math.min(Math.max(params.limit || 100, 1), 500),
    select: {
      id: true,
      eventType: true,
      actorType: true,
      actorId: true,
      recipientId: true,
      documentHash: true,
      previousEventHash: true,
      eventHash: true,
      metadataJson: true,
      createdAt: true,
    },
  })
  return {
    events: events.map(({ metadataJson, ...e }) => ({
      ...e,
      metadata: metadataJson ? safeJson(metadataJson) : null,
    })),
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** Expire past-due open ClearCaseIQ Sign envelopes and sync bridged DocumentEnvelope rows. */
export async function expireOpenSignEnvelopes(limit = 50): Promise<{ scanned: number; expired: number }> {
  const due = await prisma.signatureEnvelope.findMany({
    where: {
      status: { in: ['SENT', 'IN_PROGRESS', 'DRAFT', 'FINALIZATION_FAILED'] },
      expiresAt: { lte: new Date() },
    },
    orderBy: { expiresAt: 'asc' },
    take: limit,
    select: { id: true, lawFirmId: true, documentEnvelopeId: true },
  })
  let expired = 0
  for (const row of due) {
    await prisma.signatureEnvelope.update({
      where: { id: row.id },
      data: { status: 'EXPIRED' },
    })
    await prisma.signatureSession.updateMany({
      where: { envelopeId: row.id, status: 'active' },
      data: { status: 'expired' },
    })
    await prisma.signatureRecipient.updateMany({
      where: { envelopeId: row.id, status: { notIn: ['SIGNED', 'DECLINED'] } },
      data: { status: 'EXPIRED' },
    }).catch(() => undefined)
    await prisma.retainerAgreement.updateMany({
      where: { envelopeId: row.id, retainerStatus: { in: ['AWAITING_CLIENT', 'AWAITING_ATTORNEY'] } },
      data: { retainerStatus: 'EXPIRED' },
    })
    if (row.documentEnvelopeId) {
      await prisma.documentEnvelope.update({
        where: { id: row.documentEnvelopeId },
        data: { status: 'expired' },
      }).catch(() => undefined)
    }
    await appendSignatureEvent({
      eventType: 'ENVELOPE_EXPIRED',
      lawFirmId: row.lawFirmId,
      envelopeId: row.id,
    }).catch(() => undefined)
    await notifySignEnvelopeLifecycle({ envelopeId: row.id, kind: 'expired' }).catch(() => undefined)
    expired += 1
  }
  return { scanned: due.length, expired }
}

export async function runSignExpirySweep(limit = 50): Promise<{ scanned: number; expired: number }> {
  return expireOpenSignEnvelopes(limit)
}

/** First auto email reminder after send (unsigned plaintiff still open). */
const AUTO_REMINDER_AFTER_MS = 3 * 24 * 60 * 60 * 1000

/**
 * Email-only auto reminders for open ClearCaseIQ Sign envelopes with an unsigned
 * plaintiff. One auto reminder per envelope (`dedupeKey=auto-reminder:{id}`).
 */
export async function remindOpenSignEnvelopes(limit = 25): Promise<{
  scanned: number
  reminded: number
  skipped: number
}> {
  const cutoff = new Date(Date.now() - AUTO_REMINDER_AFTER_MS)
  const due = await prisma.signatureEnvelope.findMany({
    where: {
      status: { in: ['SENT', 'IN_PROGRESS'] },
      sentAt: { lte: cutoff, not: null },
      documentEnvelopeId: { not: null },
      recipients: {
        some: {
          role: 'plaintiff',
          status: { in: ['PENDING', 'NOTIFIED', 'VIEWED', 'CONSENTED'] },
        },
      },
    },
    orderBy: { sentAt: 'asc' },
    take: limit,
    select: {
      id: true,
      lawFirmId: true,
      documentEnvelopeId: true,
    },
  })

  const { recordSignatureNotification } = await import('./signature-notification-outbox')
  let reminded = 0
  let skipped = 0

  for (const row of due) {
    const dedupeKey = `auto-reminder:${row.id}`
    const prior = await prisma.signatureNotification.findFirst({
      where: { dedupeKey },
      select: { id: true },
    })
    if (prior) {
      skipped += 1
      continue
    }

    const bridge = await prisma.documentEnvelope.findUnique({
      where: { id: row.documentEnvelopeId! },
      select: { externalEnvelopeId: true, provider: true },
    })
    if (!bridge?.externalEnvelopeId) {
      skipped += 1
      continue
    }

    try {
      const { getESignatureProvider } = await import('./index')
      const provider = getESignatureProvider(bridge.provider || 'clearcaseiq_sign')
      if (!provider.sendReminder) {
        skipped += 1
        continue
      }
      await provider.sendReminder(bridge.externalEnvelopeId)
      await recordSignatureNotification({
        envelopeId: row.id,
        channel: 'email',
        kind: 'reminder',
        status: 'sent',
        dedupeKey,
      })
      await appendSignatureEvent({
        eventType: 'REMINDER_SENT',
        lawFirmId: row.lawFirmId,
        envelopeId: row.id,
        metadata: { channel: 'email', source: 'auto' },
      }).catch(() => undefined)

      // Best-effort SMS companion when a claimant phone is on file (separate dedupe).
      const smsDedupe = `auto-reminder-sms:${row.id}`
      const priorSms = await prisma.signatureNotification.findFirst({
        where: { dedupeKey: smsDedupe },
        select: { id: true },
      })
      if (!priorSms) {
        try {
          const env = await prisma.signatureEnvelope.findUnique({
            where: { id: row.id },
            select: { assessmentId: true, leadId: true, documentEnvelopeId: true },
          })
          const leadId =
            env?.leadId ||
            (
              await prisma.documentEnvelope.findUnique({
                where: { id: env?.documentEnvelopeId || '__none__' },
                select: { leadId: true },
              })
            )?.leadId
          const assessmentId =
            env?.assessmentId ||
            (
              await prisma.leadSubmission.findUnique({
                where: { id: leadId || '__none__' },
                select: { assessmentId: true },
              })
            )?.assessmentId
          if (leadId && assessmentId) {
            const firm = await prisma.lawFirm.findUnique({
              where: { id: row.lawFirmId },
              select: { name: true },
            })
            const { textEnvelopeToClient } = await import('../client-packet')
            const sms = await textEnvelopeToClient({
              leadId,
              assessmentId,
              envelopeId: row.documentEnvelopeId!,
              attorney: { id: '', name: null, email: null },
              firmName: firm?.name || null,
              reminder: true,
            })
            await recordSignatureNotification({
              envelopeId: row.id,
              channel: 'sms',
              kind: 'reminder',
              status: sms.ok ? 'sent' : 'queued',
              error: sms.ok ? null : sms.error || 'Text reminder failed',
              dedupeKey: smsDedupe,
              providerRef: sms.ok ? sms.deliveredTo || null : null,
            }).catch(() => undefined)
          }
        } catch (smsErr) {
          await recordSignatureNotification({
            envelopeId: row.id,
            channel: 'sms',
            kind: 'reminder',
            status: 'queued',
            error: smsErr instanceof Error ? smsErr.message : String(smsErr),
            dedupeKey: smsDedupe,
          }).catch(() => undefined)
        }
      }

      reminded += 1
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await recordSignatureNotification({
        envelopeId: row.id,
        channel: 'email',
        kind: 'reminder',
        status: 'queued',
        error: message,
        dedupeKey,
      }).catch(() => undefined)
      logger.warn('Auto sign reminder failed; queued for outbox', {
        envelopeId: row.id,
        error: message,
      })
      skipped += 1
    }
  }

  return { scanned: due.length, reminded, skipped }
}

export async function runSignAutoReminderSweep(limit = 25) {
  return remindOpenSignEnvelopes(limit)
}

export async function getSignCertificateByDocumentEnvelopeId(documentEnvelopeId: string): Promise<{
  filePath: string
  fileName: string
  mime: string
} | null> {
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId },
    include: { documents: { where: { kind: 'certificate' }, take: 1 } },
  })
  if (!sign || sign.status !== 'COMPLETED') return null
  const doc = sign.documents[0]
  if (!doc?.filePath || !(await ensureReadablePath(doc.filePath))) return null
  return {
    filePath: doc.filePath,
    fileName: doc.fileName || 'certificate.pdf',
    mime: doc.fileMime || 'application/pdf',
  }
}

export async function listFirmSignEnvelopes(lawFirmId: string) {
  const rows = await prisma.signatureEnvelope.findMany({
    where: { lawFirmId },
    orderBy: { updatedAt: 'desc' },
    take: 100,
    include: {
      recipients: { orderBy: { routingOrder: 'asc' } },
      retainerAgreement: true,
      template: { select: { documentType: true } },
    },
  })
  const bridgeIds = rows.map((r) => r.documentEnvelopeId).filter(Boolean) as string[]
  const bridges =
    bridgeIds.length > 0
      ? await prisma.documentEnvelope.findMany({
          where: { id: { in: bridgeIds } },
          select: { id: true, documentType: true, signingUrl: true, countersignUrl: true, expiresAt: true },
        })
      : []
  const bridgeById = new Map(bridges.map((b) => [b.id, b]))
  return rows.map((row) => {
    const bridge = row.documentEnvelopeId ? bridgeById.get(row.documentEnvelopeId) : null
    return {
      ...row,
      documentType: row.template?.documentType || bridge?.documentType || null,
      signingUrl: bridge?.signingUrl || null,
      countersignUrl: bridge?.countersignUrl || null,
      expiresAt: row.expiresAt || bridge?.expiresAt || null,
    }
  })
}

export async function listPlaintiffSignEnvelopes(assessmentId: string) {
  const rows = await prisma.signatureEnvelope.findMany({
    where: { assessmentId },
    orderBy: { updatedAt: 'desc' },
    take: 50,
    include: {
      recipients: { orderBy: { routingOrder: 'asc' } },
      documents: { where: { kind: { in: ['completed', 'certificate'] } } },
      template: { select: { documentType: true } },
    },
  })
  const bridgeIds = rows.map((r) => r.documentEnvelopeId).filter(Boolean) as string[]
  const bridges =
    bridgeIds.length > 0
      ? await prisma.documentEnvelope.findMany({
          where: { id: { in: bridgeIds } },
          select: { id: true, documentType: true, signingUrl: true, expiresAt: true },
        })
      : []
  const bridgeById = new Map(bridges.map((b) => [b.id, b]))
  return rows.map((row) => {
    const bridge = row.documentEnvelopeId ? bridgeById.get(row.documentEnvelopeId) : null
    return {
      ...row,
      documentType: row.template?.documentType || bridge?.documentType || null,
      signingUrl: bridge?.signingUrl || null,
      expiresAt: row.expiresAt || bridge?.expiresAt || null,
    }
  })
}

