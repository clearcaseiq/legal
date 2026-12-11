/**
 * E-signature service — the one place routes call to create signature
 * envelopes and apply provider webhook updates. Keeps provider selection,
 * DocumentEnvelope persistence, and status mapping in a single unit so the
 * "Documents & E-sign" surface can just read DocumentEnvelope.status.
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { prisma } from '../prisma'
import { recordHipaaConsent } from '../hipaa-consent'
import { logger } from '../logger'
import { webUrl } from '../app-url'
import { ensureReferenceCode } from '../case-reference'
import {
  getESignatureProvider,
  isProviderHipaaCapableForFirm,
  resolvePreferredProviderIdForFirm,
} from './index'
import {
  listDropboxSignApiKeysForWebhookVerification,
  resolveDropboxApiKeyForFirm,
} from './connections'
import { withDropboxApiKey, withDropboxApiKeyCandidates } from './dropbox-sign'
import { renderHipaaAuthorizationPdf } from './hipaa-authorization'
import { renderPoliceReportAuthorizationPdf } from './police-report-authorization'
import { renderRetainerAgreementPdf } from './retainer-agreement'
import { ESignNotConfiguredError, type EnvelopeStatus, type SignableDocumentType } from './types'
import { requiresCountersign, type AbsoluteField } from './signature-fields'
import { ensureLocalCopy, persistUpload } from '../object-storage'
import { notifyPlaintiffSignatureRequestedSafe } from './signature-request-notify'
import { emitCaseUpdatedForLead } from '../realtime'
import { AGREEMENT_CATEGORY } from '../evidence-supporting'
import { isWorkstreamBDocumentType } from './milestone-gate'
import { currentTemplateVersion } from '../firm-template-versions'

const SIGNED_DIR = path.join(process.cwd(), 'uploads', 'signed-documents')

/** Resolve the sending attorney's firm for BYO Dropbox credential lookup. */
async function lawFirmIdForAttorney(attorneyId: string | null | undefined): Promise<string | null> {
  if (!attorneyId) return null
  const row = await prisma.attorney.findUnique({
    where: { id: attorneyId },
    select: { lawFirmId: true },
  })
  return row?.lawFirmId || null
}

/**
 * Run provider work under firm Dropbox credentials when applicable.
 * ClearCaseIQ Sign / Documenso ignore this and call through unchanged.
 */
async function withResolvedProviderCredentials<T>(
  providerId: string,
  lawFirmId: string | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (providerId !== 'dropbox_sign') return fn()
  const key = await resolveDropboxApiKeyForFirm(lawFirmId)
  if (!key) throw new ESignNotConfiguredError('dropbox_sign')
  return withDropboxApiKey(key, fn)
}

/** The Case ID printed on signable documents: the case's reference code, the same one every screen shows. */
async function caseIdForLead(leadId: string, fallback?: string): Promise<string | undefined> {
  try {
    const lead = await prisma.leadSubmission.findUnique({
      where: { id: leadId },
      select: { assessment: { select: { id: true, referenceCode: true } } },
    })
    if (lead?.assessment) {
      const code = await ensureReferenceCode(lead.assessment.id, lead.assessment.referenceCode)
      if (code) return code
    }
  } catch (err) {
    logger.warn('Case ID lookup for e-sign document failed', { leadId, error: (err as Error).message })
  }
  return fallback
}

export interface CreateEnvelopeParams {
  leadId: string
  attorneyId: string
  documentType: SignableDocumentType
  title: string
  signerName: string
  signerEmail: string
  /** Absolute path to the source PDF to be signed. */
  filePath: string
  /** Override the active provider (defaults to ESIGN_PROVIDER). */
  providerId?: string
  /** Snapshot of what was sent, kept with the envelope once it is signed. */
  templateId?: string | null
  fieldValues?: Record<string, string> | null
  /** The attorney signs after the client; the envelope completes only then. */
  countersigner?: { name: string; email: string } | null
  /**
   * Sent inside a client packet. The packet link is the client's notice, so the
   * per-envelope "please sign" message is skipped.
   */
  packetRequestId?: string | null
  /** Where the signers' fields are; see `CreateEnvelopeInput.fieldMode`. */
  fieldMode?: 'text_tags' | 'placed' | null
  placedFields?: AbsoluteField[]
  allowDecline?: boolean
  /** False when the caller tells the client once about several envelopes. */
  notify?: boolean
}

export class CountersignError extends Error {
  status = 400
}

/**
 * The attorney who signs a retainer or fee agreement after the client.
 *
 * Required, not optional: California B&P §6147 makes a contingency fee
 * agreement voidable unless both parties sign. When the caller names nobody it
 * defaults to the sending attorney. Whoever it is must be an attorney at the
 * sending attorney's firm, which rules out the client, firm staff and
 * ClearCaseIQ administrators signing in an attorney's place.
 */
export async function resolveCountersigner(params: {
  documentType: SignableDocumentType
  attorneyId: string
  signerEmail: string
  countersigner?: { name: string; email: string } | null
}): Promise<{ name: string; email: string } | null> {
  if (!requiresCountersign(params.documentType)) return null

  const sender = await prisma.attorney.findUnique({
    where: { id: params.attorneyId },
    select: { name: true, email: true, lawFirmId: true },
  })
  const requested = params.countersigner?.email?.trim() ? params.countersigner : null
  const email = (requested?.email || sender?.email || '').trim().toLowerCase()
  if (!email) {
    throw new CountersignError('Add an email to your attorney profile so you can countersign this agreement.')
  }
  if (email === params.signerEmail.trim().toLowerCase()) {
    throw new CountersignError('The client cannot countersign their own agreement. Name the responsible attorney.')
  }

  const signer = await prisma.attorney.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, name: true, lawFirmId: true },
  })
  const sameFirm =
    signer &&
    (signer.id === params.attorneyId || (sender?.lawFirmId && signer.lawFirmId === sender.lawFirmId))
  if (!sameFirm) {
    throw new CountersignError(
      `${email} is not an attorney at your firm. The countersignature must come from the responsible attorney.`,
    )
  }
  return { name: requested?.name?.trim() || signer.name, email }
}

/** Which timestamp column a given status transition should stamp. */
function timestampsFor(status: EnvelopeStatus, at?: string | null): Record<string, Date> {
  const when = at ? new Date(at) : new Date()
  switch (status) {
    case 'sent':
      return { sentAt: when }
    case 'viewed':
      return { viewedAt: when }
    case 'signed':
      return { signedAt: when }
    case 'declined':
      return { declinedAt: when }
    default:
      return {}
  }
}

/**
 * Return a readable local path to an envelope's executed (signed) PDF, fetching
 * it from the provider on demand when the local copy is missing. The signed file
 * is stored on the container's disk, so a redeploy (ephemeral storage) — or a
 * signing webhook that failed its best-effort download — can leave a "signed"
 * envelope with no downloadable file. This re-pulls from the provider and
 * persists the path so downloads self-heal. Returns null when no executed
 * document can be produced.
 */
export async function ensureSignedFile(envelopeId: string): Promise<string | null> {
  const envelope = await prisma.documentEnvelope.findUnique({ where: { id: envelopeId } })
  if (!envelope || envelope.status !== 'signed') return null

  // Checks object storage as well as disk, so a replaced instance serves the
  // executed document from the durable copy instead of re-pulling it from the
  // provider (which stops working once the envelope ages out on their side).
  if (envelope.signedFilePath && (await ensureLocalCopy(envelope.signedFilePath))) {
    return envelope.signedFilePath
  }
  if (!envelope.externalEnvelopeId) return null

  try {
    const provider = getESignatureProvider(envelope.provider)
    const lawFirmId = await lawFirmIdForAttorney(envelope.attorneyId)
    const buf = await withResolvedProviderCredentials(provider.id, lawFirmId, () =>
      provider.downloadSigned(envelope.externalEnvelopeId as string),
    )
    if (!fs.existsSync(SIGNED_DIR)) fs.mkdirSync(SIGNED_DIR, { recursive: true })
    const dest = path.join(SIGNED_DIR, `${envelope.id}.pdf`)
    fs.writeFileSync(dest, buf)
    await persistUpload(dest)
    await prisma.documentEnvelope.update({
      where: { id: envelope.id },
      data: { signedFilePath: dest },
    })
    return dest
  } catch (err) {
    logger.warn('On-demand signed-document fetch failed', {
      envelopeId,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * Create + send a signature envelope for a lead. Persists a draft
 * DocumentEnvelope first (so an in-flight envelope is never lost if the
 * provider call fails), then hands off to the provider and records the
 * returned envelope id + signing URL.
 */
export async function createEnvelopeForLead(params: CreateEnvelopeParams) {
  const sender = await prisma.attorney.findUnique({
    where: { id: params.attorneyId },
    select: { lawFirmId: true },
  })
  const requireHipaa = isWorkstreamBDocumentType(params.documentType)
  const resolvedProviderId =
    params.providerId ||
    (await resolvePreferredProviderIdForFirm(sender?.lawFirmId || null, {
      requireHipaaCapable: requireHipaa,
    })) ||
    undefined
  const provider = getESignatureProvider(resolvedProviderId)

  // Workstream B authorizations (HIPAA + police) are sensitive and may include PHI.
  // Firm-scoped ClearCaseIQ Sign HIPAA must be on; Dropbox/Documenso stay env/BAA gated via meta.
  if (requireHipaa) {
    const hipaaOk = await isProviderHipaaCapableForFirm(provider.id, sender?.lawFirmId || null)
    if (!hipaaOk) {
      throw new Error(
        `Provider "${provider.id}" is not HIPAA-capable for this firm; enable ClearCaseIQ Sign HIPAA or use a BAA-backed provider for ${params.documentType}`,
      )
    }
  }

  const countersigner = await resolveCountersigner(params)

  const sourceSha256 = fs.existsSync(params.filePath)
    ? crypto.createHash('sha256').update(fs.readFileSync(params.filePath)).digest('hex')
    : null
  const templateVersion = params.templateId
    ? await currentTemplateVersion(params.templateId).catch((err) => {
        logger.warn('Could not record the template version for an envelope', {
          templateId: params.templateId,
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })
    : null
  const envelope = await prisma.documentEnvelope.create({
    data: {
      leadId: params.leadId,
      attorneyId: params.attorneyId,
      documentType: params.documentType,
      title: params.title,
      signerName: params.signerName,
      signerEmail: params.signerEmail,
      provider: provider.id,
      status: 'draft',
      templateId: params.templateId || null,
      templateVersion,
      fieldValues: params.fieldValues ? JSON.stringify(params.fieldValues) : null,
      sourceFilePath: params.filePath,
      sourceSha256,
      countersignerName: countersigner?.name || null,
      countersignerEmail: countersigner?.email || null,
      packetRequestId: params.packetRequestId || null,
    },
  })

  try {
    const result = await withResolvedProviderCredentials(provider.id, sender?.lawFirmId || null, () =>
      provider.createEnvelope({
        documentType: params.documentType,
        title: params.title,
        signerName: params.signerName,
        signerEmail: params.signerEmail,
        countersigner,
        filePath: params.filePath,
        fieldMode: params.fieldMode ?? null,
        placedFields: params.placedFields,
        allowDecline:
          params.allowDecline ??
          (params.documentType === 'hipaa_authorization' ||
            params.documentType === 'police_report_authorization'),
        reference: envelope.id,
        metadata: {
          leadId: params.leadId,
          attorneyId: params.attorneyId,
          envelopeId: envelope.id,
        },
      }),
    )

    const nextStatus: EnvelopeStatus = result.status === 'draft' ? 'sent' : result.status
    const sent = await prisma.documentEnvelope.update({
      where: { id: envelope.id },
      data: {
        externalEnvelopeId: result.externalEnvelopeId,
        signingUrl: result.signingUrl,
        countersignUrl: result.countersignUrl ?? null,
        status: nextStatus,
        ...timestampsFor(nextStatus),
      },
    })
    if (!params.packetRequestId && params.notify !== false) notifyPlaintiffSignatureRequestedSafe([envelope.id])
    return sent
  } catch (err) {
    // Leave the row as a draft so it can be retried or cleaned up; surface the
    // error to the caller (an unconfigured/stubbed provider lands here).
    logger.error('Failed to create e-signature envelope; leaving as draft', {
      envelopeId: envelope.id,
      provider: provider.id,
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export interface CreateHipaaAuthorizationParams {
  leadId: string
  attorneyId: string
  /** The client/plaintiff who signs the authorization. */
  signerName: string
  signerEmail: string
  clientDob?: string
  recordsCustodian?: string
  recordsDateRange?: string
  caseRef?: string
  providerId?: string
  packetRequestId?: string | null
  notify?: boolean
}

/**
 * End-to-end HIPAA authorization: render the filled PDF from the canonical
 * template, then create + send a HIPAA envelope through a HIPAA-capable
 * provider. The signer is the client, who may decline it without declining
 * anything else.
 */
export async function createHipaaAuthorizationEnvelope(params: CreateHipaaAuthorizationParams) {
  const { filePath, title, fieldMode, placedFields } = await renderHipaaAuthorizationPdf({
    leadId: params.leadId,
    clientName: params.signerName,
    clientDob: params.clientDob,
    recordsCustodian: params.recordsCustodian,
    recordsDateRange: params.recordsDateRange,
    caseRef: await caseIdForLead(params.leadId, params.caseRef),
  })

  return createEnvelopeForLead({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    documentType: 'hipaa_authorization',
    title,
    signerName: params.signerName,
    signerEmail: params.signerEmail,
    filePath,
    fieldMode,
    placedFields,
    allowDecline: true,
    providerId: params.providerId,
    packetRequestId: params.packetRequestId,
    notify: params.notify,
  })
}

export interface CreatePoliceReportAuthorizationParams {
  leadId: string
  attorneyId: string
  signerName: string
  signerEmail: string
  clientDob?: string
  firmName?: string
  attorneyName?: string
  agencyName?: string
  reportNumber?: string
  incidentDate?: string
  incidentVenue?: string
  caseRef?: string
  providerId?: string
}

/** End-to-end CA police/incident report authorization for client e-signature. */
export async function createPoliceReportAuthorizationEnvelope(
  params: CreatePoliceReportAuthorizationParams,
) {
  const { filePath, title, fieldMode, placedFields } = await renderPoliceReportAuthorizationPdf({
    leadId: params.leadId,
    clientName: params.signerName,
    clientDob: params.clientDob,
    firmName: params.firmName,
    attorneyName: params.attorneyName,
    agencyName: params.agencyName,
    reportNumber: params.reportNumber,
    incidentDate: params.incidentDate,
    incidentVenue: params.incidentVenue,
    caseRef: await caseIdForLead(params.leadId, params.caseRef),
  })

  return createEnvelopeForLead({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    documentType: 'police_report_authorization',
    title,
    signerName: params.signerName,
    signerEmail: params.signerEmail,
    filePath,
    fieldMode,
    placedFields,
    allowDecline: true,
    providerId: params.providerId,
  })
}

export interface CreateRetainerAgreementParams {
  leadId: string
  attorneyId: string
  /** The client/plaintiff who signs the agreement. */
  signerName: string
  signerEmail: string
  firmName?: string
  attorneyName?: string
  contingencyPercent?: number
  costsResponsibility?: string
  scope?: string
  caseRef?: string
  providerId?: string
  countersigner?: { name: string; email: string } | null
  packetRequestId?: string | null
  notify?: boolean
}

/**
 * End-to-end retainer agreement: render the filled contingency-fee agreement
 * PDF, then create + send an envelope of documentType 'retainer'. Unlike HIPAA,
 * there is no BAA/HIPAA-capable provider requirement (retainers aren't PHI).
 * The client signs first, then the attorney.
 */
export async function createRetainerAgreementEnvelope(params: CreateRetainerAgreementParams) {
  const { filePath, title, fieldMode, placedFields } = await renderRetainerAgreementPdf({
    leadId: params.leadId,
    clientName: params.signerName,
    firmName: params.firmName,
    attorneyName: params.attorneyName,
    contingencyPercent: params.contingencyPercent,
    costsResponsibility: params.costsResponsibility,
    scope: params.scope,
    caseRef: await caseIdForLead(params.leadId, params.caseRef),
  })

  return createEnvelopeForLead({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    documentType: 'retainer',
    title,
    signerName: params.signerName,
    signerEmail: params.signerEmail,
    filePath,
    fieldMode,
    placedFields,
    providerId: params.providerId,
    countersigner: params.countersigner || null,
    packetRequestId: params.packetRequestId,
    notify: params.notify,
  })
}

export async function listEnvelopesForLead(leadId: string) {
  const envelopes = await prisma.documentEnvelope.findMany({
    where: { leadId },
    orderBy: { createdAt: 'desc' },
  })
  const cciqIds = envelopes.filter((e) => e.provider === 'clearcaseiq_sign').map((e) => e.id)
  if (cciqIds.length === 0) return envelopes

  const signs = await prisma.signatureEnvelope.findMany({
    where: { documentEnvelopeId: { in: cciqIds } },
    select: {
      documentEnvelopeId: true,
      status: true,
      retainerAgreement: {
        select: {
          id: true,
          retainerStatus: true,
          engagementConfirmedAt: true,
        },
      },
      recipients: {
        where: { status: 'DECLINED' },
        orderBy: { declinedAt: 'desc' },
        take: 1,
        select: { declineReason: true },
      },
    },
  })
  const byDoc = new Map(
    signs
      .filter((s) => s.documentEnvelopeId)
      .map((s) => [s.documentEnvelopeId as string, s]),
  )
  return envelopes.map((env) => {
    const sign = byDoc.get(env.id)
    if (!sign) return env
    const declineReason = sign.recipients[0]?.declineReason || null
    return {
      ...env,
      ...(declineReason ? { declineReason } : {}),
      ...(sign.retainerAgreement
        ? {
            retainerAgreement: {
              id: sign.retainerAgreement.id,
              retainerStatus: sign.retainerAgreement.retainerStatus,
              engagementConfirmedAt: sign.retainerAgreement.engagementConfirmedAt,
              signStatus: sign.status,
            },
          }
        : {}),
    }
  })
}

/**
 * Apply an inbound provider webhook: verify + normalize via the provider, then
 * move the matching DocumentEnvelope to the new status. Returns the updated
 * row, or null when the event is unrecognized / the envelope is unknown.
 */
export async function applyEsignWebhook(
  providerId: string,
  rawBody: string,
  headers: Record<string, string>
) {
  const provider = getESignatureProvider(providerId)
  const event =
    providerId === 'dropbox_sign'
      ? await withDropboxApiKeyCandidates(
          await listDropboxSignApiKeysForWebhookVerification(),
          () => provider.parseWebhook(rawBody, headers),
        )
      : provider.parseWebhook(rawBody, headers)
  if (!event) return null

  const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex')
  const idempotencyKey =
    event.idempotencyKey ||
    `${provider.id}:${event.externalEnvelopeId}:${event.rawType || event.status}:${event.signedAt || ''}:${payloadHash.slice(0, 24)}`

  // An onboarding packet is one provider envelope backing two rows (retainer +
  // HIPAA), so every row on that envelope moves together.
  const envelopes = await prisma.documentEnvelope.findMany({
    where: { provider: provider.id, externalEnvelopeId: event.externalEnvelopeId },
  })
  if (envelopes.length === 0) {
    logger.warn('E-sign webhook for unknown envelope', {
      provider: provider.id,
      externalEnvelopeId: event.externalEnvelopeId,
    })
    await prisma.signatureWebhookDelivery
      .create({
        data: {
          provider: provider.id,
          eventType: event.rawType || event.status,
          idempotencyKey,
          payloadHash,
          status: 'ignored_unknown_envelope',
          processedAt: new Date(),
        },
      })
      .catch(() => undefined)
    return null
  }

  const signBridge = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: { in: envelopes.map((e) => e.id) } },
    select: { id: true },
  })

  try {
    await prisma.signatureWebhookDelivery.create({
      data: {
        envelopeId: signBridge?.id || null,
        provider: provider.id,
        eventType: event.rawType || event.status,
        idempotencyKey,
        payloadHash,
        status: 'received',
      },
    })
  } catch (err: any) {
    if (err?.code === 'P2002') {
      logger.info('E-sign webhook duplicate ignored', {
        provider: provider.id,
        idempotencyKey,
        externalEnvelopeId: event.externalEnvelopeId,
      })
      return envelopes[0] || null
    }
    throw err
  }

  let first: EnvelopeRow | null = null
  let processError: string | null = null
  try {
    for (const envelope of envelopes) {
      const updated = await finalizeStatusTransition(envelope, event.status, event.signedAt, event.clientSigned)
      first = first ?? updated
    }
  } catch (err) {
    processError = err instanceof Error ? err.message : String(err)
    await prisma.signatureWebhookDelivery
      .update({
        where: { idempotencyKey },
        data: { status: 'failed', error: processError, processedAt: new Date() },
      })
      .catch(() => undefined)
    throw err
  }

  await prisma.signatureWebhookDelivery
    .update({
      where: { idempotencyKey },
      data: { status: 'processed', processedAt: new Date() },
    })
    .catch(() => undefined)

  return first
}

type EnvelopeRow = Awaited<ReturnType<typeof prisma.documentEnvelope.findFirstOrThrow>>

/**
 * Move an envelope to a new status: on completion pull the executed PDF (best
 * effort), stamp lifecycle timestamps, and file the signed agreement into the
 * case's Documents list. Shared by the webhook path and the polling refresh so
 * both apply identical side effects. Returns the updated row, or the unchanged
 * row when the status hasn't actually moved.
 */
async function finalizeStatusTransition(
  envelope: EnvelopeRow,
  status: EnvelopeStatus,
  signedAt?: string | null,
  clientSigned?: boolean
) {
  const provider = getESignatureProvider(envelope.provider)
  // The client's part is done once they sign, even while the attorney's countersignature is pending.
  const clientSignedAt =
    envelope.clientSignedAt ?? (clientSigned || status === 'signed' ? new Date() : null)

  // On completion, pull the fully-executed PDF (with audit trail) and store it
  // so downstream consumers (e.g. the custodian portal) can serve it. Best
  // effort: a download failure must not block the status transition.
  let signedFilePath = envelope.signedFilePath
  if (status === 'signed' && !signedFilePath && envelope.externalEnvelopeId) {
    try {
      const lawFirmId = await lawFirmIdForAttorney(envelope.attorneyId)
      const buf = await withResolvedProviderCredentials(provider.id, lawFirmId, () =>
        provider.downloadSigned(envelope.externalEnvelopeId as string),
      )
      if (!fs.existsSync(SIGNED_DIR)) fs.mkdirSync(SIGNED_DIR, { recursive: true })
      const dest = path.join(SIGNED_DIR, `${envelope.id}.pdf`)
      fs.writeFileSync(dest, buf)
      await persistUpload(dest)
      signedFilePath = dest
    } catch (err) {
      logger.warn('Failed to download executed document; status still updated', {
        envelopeId: envelope.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const updated = await prisma.documentEnvelope.update({
    where: { id: envelope.id },
    data: {
      status,
      signedFilePath,
      clientSignedAt,
      ...timestampsFor(status, signedAt),
    },
  })

  // Once signed, file the executed agreement into the case's Documents list.
  if (status === 'signed') {
    try {
      await fileSignedAgreementIntoCase(updated.id)
    } catch (err) {
      logger.warn('Failed to file signed agreement into case documents', {
        envelopeId: updated.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // ClearCaseIQ Sign retainers require explicit confirm-engagement (FR-021).
    // Dropbox/Documenso keep the existing auto-retain path until separately gated.
    if (
      (updated.documentType === 'retainer' || updated.documentType === 'fee_agreement') &&
      updated.provider !== 'clearcaseiq_sign'
    ) {
      try {
        const { onRetainerSigned } = await import('../intake-acquire')
        await onRetainerSigned({
          leadId: updated.leadId,
          envelopeId: updated.id,
          documentType: updated.documentType,
        })
      } catch (err) {
        logger.warn('Retainer-signed intake completion failed', {
          envelopeId: updated.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    if (updated.documentType === 'hipaa_authorization') {
      try {
        const lead = await prisma.leadSubmission.findUnique({
          where: { id: updated.leadId },
          select: { assessmentId: true },
        })
        if (lead?.assessmentId) {
          const { completeHipaaOpeningTaskIfSatisfied } = await import('../case-opening')
          await completeHipaaOpeningTaskIfSatisfied(lead.assessmentId)
        }
      } catch (err) {
        logger.warn('HIPAA-signed opening-task completion failed', {
          envelopeId: updated.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  // The client's signature is the authorization; a pending countersignature
  // must not keep medical records hidden.
  if (updated.documentType === 'hipaa_authorization' && updated.clientSignedAt && !envelope.clientSignedAt) {
    try {
      const lead = await prisma.leadSubmission.findUnique({ where: { id: updated.leadId }, select: { assessmentId: true } })
      if (lead?.assessmentId) await recordHipaaConsent(lead.assessmentId, updated.id)
    } catch (err) {
      logger.warn('Failed to record HIPAA consent from signed authorization', {
        envelopeId: updated.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (updated.clientSignedAt && !envelope.clientSignedAt && status !== 'signed' && updated.countersignerEmail) {
    void import('./countersign')
      .then(({ notifyCountersignerClientSignedSafe }) => notifyCountersignerClientSignedSafe(updated.id))
      .catch((err) =>
        logger.warn('Countersign notification failed to load', {
          envelopeId: updated.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      )
  }

  void emitCaseUpdatedForLead(updated.leadId, `signature_${status}`)
  return updated
}

/** Statuses that are still "open" (worth polling / can be reminded or voided). */
const OPEN_STATUSES = new Set<EnvelopeStatus>(['draft', 'sent', 'viewed'])

/** Exposed so the background sweep selects exactly what this module considers open. */
export const OPEN_ENVELOPE_STATUSES: readonly EnvelopeStatus[] = Array.from(OPEN_STATUSES)

/**
 * Poll one open envelope and apply any status change, running the full set of
 * completion side effects through finalizeStatusTransition. Returns true when
 * the status actually moved. Never throws — a provider that is down must not
 * take the caller with it.
 */
export async function syncEnvelopeStatus(env: EnvelopeRow): Promise<boolean> {
  try {
    const provider = getESignatureProvider(env.provider)
    const lawFirmId = await lawFirmIdForAttorney(env.attorneyId)
    const result = await withResolvedProviderCredentials(provider.id, lawFirmId, () =>
      provider.getStatus(env.externalEnvelopeId as string),
    )
    const newlyClientSigned = Boolean(result.clientSigned && !env.clientSignedAt)
    if (result.status === (env.status as EnvelopeStatus) && !newlyClientSigned) return false
    await finalizeStatusTransition(env, result.status, result.signedAt, result.clientSigned)
    return true
  } catch (err) {
    logger.warn('Envelope status poll failed', {
      envelopeId: env.id,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

/**
 * Poll the provider for every open envelope on a lead and apply any status
 * changes. This is the webhook-less fallback that keeps the panel live in local
 * dev / behind-NAT deployments. Best-effort per envelope: one failure doesn't
 * block the rest. Returns the freshly-listed envelopes.
 */
export async function refreshLeadEnvelopes(leadId: string) {
  const open = await prisma.documentEnvelope.findMany({
    where: { leadId, status: { in: Array.from(OPEN_STATUSES) }, externalEnvelopeId: { not: null } },
  })

  for (const env of open) {
    await syncEnvelopeStatus(env)
  }

  return listEnvelopesForLead(leadId)
}

/** Load an envelope and assert it belongs to the given lead + attorney. */
async function ownedEnvelope(envelopeId: string, leadId: string, attorneyId: string) {
  const env = await prisma.documentEnvelope.findUnique({ where: { id: envelopeId } })
  if (!env || env.leadId !== leadId) throw new Error('Envelope not found for this case')
  if (env.attorneyId !== attorneyId) throw new Error('Envelope belongs to another attorney')
  return env
}

/** Void/cancel an outstanding envelope so it can no longer be signed. */
export async function voidEnvelope(envelopeId: string, leadId: string, attorneyId: string) {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  const voidable = OPEN_STATUSES.has(env.status as EnvelopeStatus) || env.status === 'failed'
  if (!voidable) {
    throw new Error(`Cannot void an envelope that is already "${env.status}"`)
  }
  const provider = getESignatureProvider(env.provider)
  if (!provider.voidEnvelope) throw new Error(`Provider "${provider.id}" does not support voiding envelopes`)
  if (env.externalEnvelopeId) {
    const lawFirmId = await lawFirmIdForAttorney(env.attorneyId)
    await withResolvedProviderCredentials(provider.id, lawFirmId, () =>
      provider.voidEnvelope!(env.externalEnvelopeId as string),
    )
  }
  const updated = await prisma.documentEnvelope.update({ where: { id: env.id }, data: { status: 'voided' } })
  void emitCaseUpdatedForLead(leadId, 'signature_voided')
  return updated
}

/**
 * Remove a signature request from the case. Signed envelopes are the executed
 * record (retainer / HIPAA gates read them), so they can't be deleted. An open
 * request is cancelled at the provider first so the signing link stops working;
 * rows from the same combined packet share that provider request, so they are
 * marked voided alongside it.
 */
export async function deleteEnvelope(envelopeId: string, leadId: string, attorneyId: string) {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (env.status === 'signed') {
    throw new Error('Signed documents are part of the case record and cannot be deleted')
  }
  if (OPEN_STATUSES.has(env.status as EnvelopeStatus) && env.externalEnvelopeId) {
    const provider = getESignatureProvider(env.provider)
    if (!provider.voidEnvelope) {
      throw new Error(`Provider "${provider.id}" does not support cancelling requests, so this one can't be deleted yet`)
    }
    const lawFirmId = await lawFirmIdForAttorney(env.attorneyId)
    await withResolvedProviderCredentials(provider.id, lawFirmId, () =>
      provider.voidEnvelope!(env.externalEnvelopeId as string),
    )
    await prisma.documentEnvelope.updateMany({
      where: {
        provider: env.provider,
        externalEnvelopeId: env.externalEnvelopeId,
        id: { not: env.id },
        status: { in: [...OPEN_ENVELOPE_STATUSES] },
      },
      data: { status: 'voided' },
    })
  }
  await prisma.documentEnvelope.delete({ where: { id: env.id } })
  void emitCaseUpdatedForLead(leadId, 'signature_deleted')
  logger.info('Signature request deleted', { envelopeId: env.id, leadId, attorneyId, status: env.status })
}

/** Re-send the signing email to nudge a signer who hasn't completed. */
export async function remindEnvelope(envelopeId: string, leadId: string, attorneyId: string) {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (!OPEN_STATUSES.has(env.status as EnvelopeStatus)) {
    throw new Error(`Cannot remind on an envelope that is "${env.status}"`)
  }
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: env.id },
    select: { id: true, status: true },
  })
  if (sign && ['FINALIZATION_FAILED', 'FINALIZING', 'COMPLETED', 'VOIDED', 'DECLINED', 'EXPIRED'].includes(sign.status)) {
    throw new Error(`Cannot remind on an envelope that is "${sign.status}"`)
  }
  const provider = getESignatureProvider(env.provider)
  if (!provider.sendReminder) throw new Error(`Provider "${provider.id}" does not support reminders`)
  if (!env.externalEnvelopeId) throw new Error('Envelope has not been sent yet')
  const remindFirmId = await lawFirmIdForAttorney(env.attorneyId)
  await withResolvedProviderCredentials(provider.id, remindFirmId, () =>
    provider.sendReminder!(env.externalEnvelopeId as string),
  )
  if (sign) {
    const { recordSignatureNotification } = await import('./signature-notification-outbox')
    await recordSignatureNotification({
      envelopeId: sign.id,
      channel: 'email',
      kind: 'reminder',
      status: 'sent',
      dedupeKey: `reminder:${sign.id}:email:documents:${new Date().toISOString().slice(0, 13)}`,
    })
  }
  return env
}

/** Correct the signer's email on an in-flight envelope and re-send. */
export async function correctSignerEmail(
  envelopeId: string,
  leadId: string,
  attorneyId: string,
  email: string,
  name?: string
) {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (!OPEN_STATUSES.has(env.status as EnvelopeStatus)) {
    throw new Error(`Cannot change the recipient on an envelope that is "${env.status}"`)
  }
  const provider = getESignatureProvider(env.provider)
  if (!provider.updateSignerEmail) {
    throw new Error(`Provider "${provider.id}" does not support correcting the recipient email`)
  }
  if (!env.externalEnvelopeId) throw new Error('Envelope has not been sent yet')
  const correctFirmId = await lawFirmIdForAttorney(env.attorneyId)
  await withResolvedProviderCredentials(provider.id, correctFirmId, () =>
    provider.updateSignerEmail!(env.externalEnvelopeId as string, email, name),
  )
  return prisma.documentEnvelope.update({
    where: { id: env.id },
    data: { signerEmail: email, ...(name ? { signerName: name } : {}) },
  })
}

/**
 * ClearCaseIQ Sign audit trail for a bridged DocumentEnvelope (case Documents UI).
 */
export async function listDocumentEnvelopeSignEvents(
  envelopeId: string,
  leadId: string,
  attorneyId: string,
  limit?: number,
): Promise<{ events: Array<Record<string, unknown>> }> {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (env.provider !== 'clearcaseiq_sign') {
    return { events: [] }
  }
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: env.id },
    select: { id: true, lawFirmId: true },
  })
  if (!sign) return { events: [] }
  const { listSignEnvelopeEvents } = await import('./sign-envelope-service')
  return listSignEnvelopeEvents({
    envelopeId: sign.id,
    lawFirmId: sign.lawFirmId,
    limit,
  })
}

/**
 * Explicit FR-021 confirm-engagement for a ClearCaseIQ Sign retainer/fee
 * DocumentEnvelope (signing alone does not auto-retain).
 */
export async function confirmDocumentEnvelopeEngagement(
  envelopeId: string,
  leadId: string,
  attorneyId: string,
  confirmedById: string,
): Promise<{ ok: true; retained: boolean; envelope: Awaited<ReturnType<typeof listEnvelopesForLead>>[number] }> {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (env.provider !== 'clearcaseiq_sign') {
    throw new Error('Confirm engagement is only required for ClearCaseIQ Sign retainers')
  }
  if (env.documentType !== 'retainer' && env.documentType !== 'fee_agreement') {
    throw new Error('Confirm engagement applies to retainers and fee agreements only')
  }
  if (env.status !== 'signed') {
    throw new Error('Agreement must be fully signed before confirming engagement')
  }
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: env.id },
    select: {
      id: true,
      lawFirmId: true,
      status: true,
      retainerAgreement: { select: { id: true, engagementConfirmedAt: true, retainerStatus: true } },
    },
  })
  if (!sign?.retainerAgreement) {
    throw new Error('No retainer agreement linked to this signature request')
  }
  if (sign.retainerAgreement.engagementConfirmedAt) {
    throw new Error('Engagement is already confirmed')
  }
  const { confirmRetainerEngagement } = await import('./sign-envelope-service')
  const result = await confirmRetainerEngagement({
    retainerId: sign.retainerAgreement.id,
    lawFirmId: sign.lawFirmId,
    confirmedById,
  })
  const listed = await listEnvelopesForLead(leadId)
  const refreshed = listed.find((row) => row.id === env.id) || env
  return { ok: true, retained: result.retained, envelope: refreshed }
}

/**
 * Retry ClearCaseIQ Sign PDF seal/finalization for a bridged DocumentEnvelope
 * that landed in `failed` after FINALIZATION_FAILED.
 */
export async function retryEnvelopeFinalization(
  envelopeId: string,
  leadId: string,
  attorneyId: string,
): Promise<{ ok: true; result: 'succeeded' | 'failed' | 'dead'; envelope: Awaited<ReturnType<typeof listEnvelopesForLead>>[number] }> {
  const env = await ownedEnvelope(envelopeId, leadId, attorneyId)
  if (env.status !== 'failed') {
    throw new Error(`Cannot retry finalization for an envelope that is "${env.status}"`)
  }
  if (env.provider !== 'clearcaseiq_sign') {
    throw new Error('Retry seal is only available for ClearCaseIQ Sign envelopes')
  }
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: env.id },
    select: { id: true, lawFirmId: true, status: true },
  })
  if (!sign) throw new Error('No ClearCaseIQ Sign envelope linked to this request')
  const { retrySignFinalization } = await import('./sign-envelope-service')
  const result = await retrySignFinalization({ envelopeId: sign.id, lawFirmId: sign.lawFirmId })
  const refreshed = await prisma.documentEnvelope.findUniqueOrThrow({ where: { id: env.id } })
  return { ok: true, result: result.result, envelope: refreshed }
}

export interface OnboardingPacketParams {
  leadId: string
  attorneyId: string
  signerName: string
  signerEmail: string
  /**
   * Explicit provider for both docs (Signatures UI picker). When omitted,
   * retainer and HIPAA each resolve independently so ClearCaseIQ Sign can own
   * the retainer while HIPAA falls back to Dropbox until firm HIPAA is on.
   */
  providerId?: string
  /** Override provider for the retainer only. */
  retainerProviderId?: string
  /** Override provider for the HIPAA authorization only. */
  hipaaProviderId?: string
  caseRef?: string
  // Retainer terms
  firmName?: string
  attorneyName?: string
  contingencyPercent?: number
  costsResponsibility?: string
  scope?: string
  // HIPAA terms
  clientDob?: string
  recordsCustodian?: string
  recordsDateRange?: string
  /** Defaults to the sending attorney. */
  countersigner?: { name: string; email: string } | null
}

/**
 * Send the full onboarding packet in one action: the retainer agreement plus a
 * HIPAA authorization, to the same client.
 *
 * Two signature requests, not one. In a single request the client could only
 * decline both documents together, and the HIPAA authorization would stay
 * incomplete until the attorney countersigned the retainer. Kept apart, the
 * retainer runs client-then-attorney and the HIPAA authorization completes the
 * moment the client signs it, or is declined on its own. The client still hears
 * from us once, about both.
 *
 * Providers are chosen per document unless the caller passes an explicit
 * `providerId` (UI pick). That way acquire/welcome can put retainers on
 * ClearCaseIQ Sign while HIPAA still uses a BAA-backed provider when CCIQ
 * HIPAA is not enabled for the firm.
 */
export async function createOnboardingPacket(params: OnboardingPacketParams) {
  const sender = await prisma.attorney.findUnique({
    where: { id: params.attorneyId },
    select: { lawFirmId: true },
  })
  const lawFirmId = sender?.lawFirmId || null

  let retainerProviderId = params.retainerProviderId
  let hipaaProviderId = params.hipaaProviderId
  if (params.providerId && !retainerProviderId && !hipaaProviderId) {
    // Explicit picker choice applies to both envelopes.
    retainerProviderId = params.providerId
    hipaaProviderId = params.providerId
  } else {
    retainerProviderId =
      retainerProviderId ||
      (await resolvePreferredProviderIdForFirm(lawFirmId, { requireHipaaCapable: false })) ||
      undefined
    hipaaProviderId =
      hipaaProviderId ||
      (await resolvePreferredProviderIdForFirm(lawFirmId, { requireHipaaCapable: true })) ||
      undefined
  }

  if (!hipaaProviderId) {
    throw new Error(
      'HIPAA authorizations need a HIPAA-capable e-signature provider for this firm; enable ClearCaseIQ Sign HIPAA or use a BAA-backed provider',
    )
  }
  // Checked before anything is sent, so a non-HIPAA provider cannot leave a
  // retainer out with the client and the authorization missing.
  const hipaaOk = await isProviderHipaaCapableForFirm(hipaaProviderId, lawFirmId)
  if (!hipaaOk) {
    throw new Error(
      `Provider "${hipaaProviderId}" is not HIPAA-capable for this firm; enable ClearCaseIQ Sign HIPAA or use a BAA-backed provider for HIPAA authorizations`,
    )
  }
  // Ensure the retainer provider id is real before we create either envelope.
  getESignatureProvider(retainerProviderId)
  getESignatureProvider(hipaaProviderId)

  const retainer = await createRetainerAgreementEnvelope({
    leadId: params.leadId,
    attorneyId: params.attorneyId,
    signerName: params.signerName,
    signerEmail: params.signerEmail,
    firmName: params.firmName,
    attorneyName: params.attorneyName,
    contingencyPercent: params.contingencyPercent,
    costsResponsibility: params.costsResponsibility,
    scope: params.scope,
    caseRef: params.caseRef,
    providerId: retainerProviderId,
    countersigner: params.countersigner || null,
    notify: false,
  })

  try {
    const hipaa = await createHipaaAuthorizationEnvelope({
      leadId: params.leadId,
      attorneyId: params.attorneyId,
      signerName: params.signerName,
      signerEmail: params.signerEmail,
      clientDob: params.clientDob,
      recordsCustodian: params.recordsCustodian,
      recordsDateRange: params.recordsDateRange,
      caseRef: params.caseRef,
      providerId: hipaaProviderId,
      notify: false,
    })
    notifyPlaintiffSignatureRequestedSafe([retainer.id, hipaa.id])
    return { retainer, hipaa }
  } catch (err) {
    notifyPlaintiffSignatureRequestedSafe([retainer.id])
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`The retainer was sent, but the HIPAA authorization could not be: ${reason}`)
  }
}

/** Document types that should be filed into the case's Documents list when signed. */
const CASE_FILED_DOC_TYPES = new Set<SignableDocumentType>([
  'retainer',
  'fee_agreement',
  'police_report_authorization',
  'hipaa_authorization',
  'other',
])

const FILED_DOC_DESCRIPTIONS: Partial<Record<SignableDocumentType, string>> = {
  retainer: 'retainer',
  fee_agreement: 'fee agreement',
  police_report_authorization: 'police / incident report authorization',
  hipaa_authorization: 'HIPAA authorization',
  other: 'document',
}

/**
 * File the executed PDF of a signed document into the case's Documents list
 * (EvidenceFile) under Agreements, so the signed record lives with the rest of
 * the case file. The row's filename is `<envelopeId>.pdf`, which is what links
 * it back to its signature request. Idempotent + best-effort: safe to call from
 * the webhook or a backfill.
 */
export async function fileSignedAgreementIntoCase(envelopeId: string) {
  const env = await prisma.documentEnvelope.findUnique({
    where: { id: envelopeId },
    select: {
      id: true,
      leadId: true,
      documentType: true,
      title: true,
      status: true,
      signedFilePath: true,
      signerName: true,
      signerEmail: true,
    },
  })
  if (!env || env.status !== 'signed' || !env.signedFilePath) return
  if (!CASE_FILED_DOC_TYPES.has(env.documentType as SignableDocumentType)) return
  if (!fs.existsSync(env.signedFilePath)) return

  const fileUrl = `/uploads/signed-documents/${env.id}.pdf`
  const existing = await prisma.evidenceFile.findFirst({ where: { fileUrl }, select: { id: true } })
  if (existing) return // already filed

  const lead = await prisma.leadSubmission.findUnique({
    where: { id: env.leadId },
    select: { assessmentId: true },
  })
  if (!lead?.assessmentId) return
  const assessment = await prisma.assessment.findUnique({
    where: { id: lead.assessmentId },
    select: { userId: true },
  })
  if (!assessment?.userId) return

  const size = fs.statSync(env.signedFilePath).size
  await prisma.evidenceFile.create({
    data: {
      userId: assessment.userId,
      assessmentId: lead.assessmentId,
      originalName: `${env.title}.pdf`,
      filename: `${env.id}.pdf`,
      mimetype: 'application/pdf',
      size,
      filePath: env.signedFilePath,
      fileUrl,
      category: AGREEMENT_CATEGORY,
      subcategory:
        env.documentType === 'police_report_authorization' || env.documentType === 'hipaa_authorization'
          ? 'signed_authorization'
          : 'signed_agreement',
      description: `Executed ${
        FILED_DOC_DESCRIPTIONS[env.documentType as SignableDocumentType] || 'document'
      } — signed by ${env.signerName}`,
      dataType: 'unstructured',
      tags: JSON.stringify(['esign', env.documentType, 'signed']),
      uploadMethod: 'esign',
      processingStatus: 'completed',
      isVerified: true,
      accessLevel: 'private',
      provenanceSource: 'esign',
      provenanceActor: env.signerEmail,
      provenanceDate: new Date(),
    },
  })
  logger.info('Filed signed agreement into case documents', { envelopeId: env.id, assessmentId: lead.assessmentId })
}

/**
 * File the ClearCaseIQ Sign Certificate of Completion into case Documents.
 * Idempotent via stable fileUrl keyed by envelope id + `-coc.pdf`.
 */
export async function fileSignCertificateIntoCase(envelopeId: string, certPath?: string | null) {
  const env = await prisma.documentEnvelope.findUnique({
    where: { id: envelopeId },
    select: {
      id: true,
      leadId: true,
      documentType: true,
      title: true,
      status: true,
      auditTrailUrl: true,
      signerEmail: true,
    },
  })
  if (!env || env.status !== 'signed') return
  if (!CASE_FILED_DOC_TYPES.has(env.documentType as SignableDocumentType)) return

  let pathOnDisk = certPath || env.auditTrailUrl || null
  if (!pathOnDisk) {
    const { getSignCertificateByDocumentEnvelopeId } = await import('./sign-envelope-service')
    const cert = await getSignCertificateByDocumentEnvelopeId(env.id)
    pathOnDisk = cert?.filePath || null
  }
  if (!pathOnDisk) return
  if (!fs.existsSync(pathOnDisk)) {
    const hydrated = await ensureLocalCopy(pathOnDisk)
    if (!hydrated) return
  }

  const fileUrl = `/uploads/signed-documents/${env.id}-coc.pdf`
  const existing = await prisma.evidenceFile.findFirst({ where: { fileUrl }, select: { id: true } })
  if (existing) return

  const lead = await prisma.leadSubmission.findUnique({
    where: { id: env.leadId },
    select: { assessmentId: true },
  })
  if (!lead?.assessmentId) return
  const assessment = await prisma.assessment.findUnique({
    where: { id: lead.assessmentId },
    select: { userId: true },
  })
  if (!assessment?.userId) return

  const size = fs.statSync(pathOnDisk).size
  await prisma.evidenceFile.create({
    data: {
      userId: assessment.userId,
      assessmentId: lead.assessmentId,
      originalName: `${env.title} — Certificate of Completion.pdf`,
      filename: `${env.id}-coc.pdf`,
      mimetype: 'application/pdf',
      size,
      filePath: pathOnDisk,
      fileUrl,
      category: AGREEMENT_CATEGORY,
      subcategory: 'certificate_of_completion',
      description: `Certificate of Completion for ${env.title}`,
      dataType: 'unstructured',
      tags: JSON.stringify(['esign', env.documentType, 'certificate']),
      uploadMethod: 'esign',
      processingStatus: 'completed',
      isVerified: true,
      accessLevel: 'private',
      provenanceSource: 'esign',
      provenanceActor: env.signerEmail,
      provenanceDate: new Date(),
    },
  })
  logger.info('Filed Sign certificate into case documents', { envelopeId: env.id, assessmentId: lead.assessmentId })
}

export interface CreateMedicalRecordsRequestParams {
  leadId: string
  attorneyId: string
  /** The signed HIPAA authorization that permits this disclosure. */
  documentEnvelopeId: string
  /** The records custodian (hospital/clinic/provider records dept). */
  recipientName: string
  recipientEmail?: string
  customMessage?: string
  recordsDateRange?: string
}

/** Thrown when a records request is attempted without a signed authorization. */
export class HipaaAuthorizationRequiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HipaaAuthorizationRequiredError'
  }
}

/**
 * Create a provider-directed medical-records request, gated on a signed HIPAA
 * authorization. Reuses the existing opposing-party external upload portal for
 * delivery + status tracking; the custodian can view the executed authorization
 * through that portal.
 */
export async function createMedicalRecordsRequest(params: CreateMedicalRecordsRequestParams) {
  const envelope = await prisma.documentEnvelope.findUnique({
    where: { id: params.documentEnvelopeId },
  })
  if (!envelope || envelope.leadId !== params.leadId) {
    throw new HipaaAuthorizationRequiredError('HIPAA authorization not found for this case')
  }
  if (envelope.documentType !== 'hipaa_authorization') {
    throw new HipaaAuthorizationRequiredError('Linked document is not a HIPAA authorization')
  }
  if (envelope.status !== 'signed') {
    throw new HipaaAuthorizationRequiredError(
      'The HIPAA authorization must be signed by the client before records can be requested from the provider'
    )
  }

  const secureToken = crypto.randomUUID()
  const uploadLink = webUrl(`/respond/documents/${secureToken}`)
  const message =
    params.customMessage ||
    `Please provide the patient's medical records${
      params.recordsDateRange ? ` for ${params.recordsDateRange}` : ''
    }. A signed HIPAA authorization is on file and viewable through the secure link.`

  return prisma.documentRequest.create({
    data: {
      leadId: params.leadId,
      attorneyId: params.attorneyId,
      requestedDocs: JSON.stringify(['medical_records']),
      customMessage: message,
      secureToken,
      uploadLink,
      status: 'pending',
      targetType: 'opposing_party',
      recipientName: params.recipientName,
      recipientEmail: params.recipientEmail || null,
      recipientRole: 'provider',
      origin: 'attorney',
      documentEnvelopeId: envelope.id,
    },
  })
}
