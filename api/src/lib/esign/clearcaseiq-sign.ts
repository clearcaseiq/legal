/**
 * ClearCaseIQ Sign provider — first-party e-signature engine.
 *
 * Workstream A: retainers / fee agreements.
 * Workstream B: HIPAA + police-report authorizations when
 * CLEARCASEIQ_SIGN_HIPAA_CAPABLE + FeatureToggle CLEARCASEIQ_SIGN_HIPAA_ENABLED.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { PDFDocument } from 'pdf-lib'
import { prisma } from '../prisma'
import { ensureLocalCopy, persistUpload } from '../object-storage'
import { webUrl } from '../app-url'
import {
  ESignNotConfiguredError,
  type CreateEnvelopeInput,
  type CreateEnvelopeResult,
  type EnvelopeStatusResult,
  type ESignProviderMeta,
  type ESignWebhookEvent,
  type ESignatureProvider,
} from './types'
import {
  isClearCaseIqSignHipaaCapableEnv,
  isClearCaseIqSignHipaaEnabled,
  isClearCaseIqSignRetainersEnabled,
} from './clearcaseiq-sign-flags'
import { isWorkstreamBDocumentType } from './milestone-gate'
import { resolveBridgedViewStatus } from './document-envelope-bridge'
import { appendSignatureEvent } from './signature-events'

const WORKSTREAM_A_DOC_TYPES = new Set(['retainer', 'fee_agreement', 'other'])

async function configuredForInput(
  input?: CreateEnvelopeInput,
  lawFirmId?: string | null,
): Promise<boolean> {
  // Firm-scoped pilots must win over disabled globals (QA / single-firm enablement).
  if (input && isWorkstreamBDocumentType(input.documentType)) {
    return isClearCaseIqSignHipaaEnabled(lawFirmId)
  }
  return isClearCaseIqSignRetainersEnabled(lawFirmId)
}

export function assertClearCaseIqSignDocumentAllowed(documentType: string): void {
  if (isWorkstreamBDocumentType(documentType)) {
    if (!isClearCaseIqSignHipaaCapableEnv()) {
      throw new Error(
        'ClearCaseIQ Sign HIPAA is not enabled. Set CLEARCASEIQ_SIGN_CONFIGURED=true and CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true, ' +
          'enable FeatureToggle CLEARCASEIQ_SIGN_HIPAA_ENABLED, or keep HIPAA on Dropbox Sign / Documenso.',
      )
    }
    return
  }
  if (!WORKSTREAM_A_DOC_TYPES.has(documentType)) {
    throw new Error(`ClearCaseIQ Sign does not support document type "${documentType}".`)
  }
}

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** Allocate a stable external id for bridge rows. */
export function allocateClearCaseIqSignEnvelopeId(): string {
  return `cciq_sign_${randomUUID().replace(/-/g, '')}`
}

async function findEnvelopeByExternalId(externalEnvelopeId: string) {
  const bridge = await prisma.documentEnvelope.findFirst({
    where: { externalEnvelopeId, provider: 'clearcaseiq_sign' },
    select: {
      id: true,
      status: true,
      signedAt: true,
      clientSignedAt: true,
      signingUrl: true,
      signerEmail: true,
      signerName: true,
    },
  })
  if (!bridge) return null
  const sign = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId: bridge.id },
    include: {
      recipients: true,
      documents: { where: { kind: { in: ['completed', 'frozen', 'certificate'] } } },
      sessions: { where: { status: 'active' }, orderBy: { createdAt: 'desc' } },
    },
  })
  return { bridge, sign }
}

/** Mint a fresh signing session URL for any recipient (plaintiff or attorney). */
export async function mintFreshSignSession(signEnvelopeId: string, recipientId: string): Promise<string> {
  await prisma.signatureSession.updateMany({
    where: { envelopeId: signEnvelopeId, recipientId, status: 'active' },
    data: { status: 'revoked' },
  })
  const token = newToken()
  const expiresAt = new Date(Date.now() + 14 * 86400000)
  await prisma.signatureSession.create({
    data: {
      envelopeId: signEnvelopeId,
      recipientId,
      tokenHash: sha256(token),
      status: 'active',
      expiresAt,
    },
  })
  return webUrl(`/sign/session/${token}`)
}

/**
 * Provider-facing create used by createEnvelopeForLead. Builds SignatureEnvelope
 * sessions from a rendered PDF (no SignatureTemplate required).
 */
async function createFromProviderInput(input: CreateEnvelopeInput): Promise<CreateEnvelopeResult> {
  const leadId = input.metadata?.leadId
  const attorneyId = input.metadata?.attorneyId
  const documentEnvelopeId = input.metadata?.envelopeId || input.reference || null
  if (!leadId || !attorneyId) {
    throw new Error('ClearCaseIQ Sign createEnvelope requires metadata.leadId and metadata.attorneyId')
  }
  if (!input.filePath) {
    throw new Error('ClearCaseIQ Sign createEnvelope requires a readable filePath')
  }
  if (!fs.existsSync(input.filePath)) {
    const hydrated = await ensureLocalCopy(input.filePath)
    if (!hydrated) throw new Error('ClearCaseIQ Sign createEnvelope requires a readable filePath')
  }

  const attorney = await prisma.attorney.findUnique({
    where: { id: attorneyId },
    select: { id: true, name: true, email: true, lawFirmId: true },
  })
  if (!attorney?.lawFirmId) throw new Error('Attorney firm not found for ClearCaseIQ Sign send')
  const workstreamB = isWorkstreamBDocumentType(input.documentType)
  if (workstreamB) {
    if (!(await isClearCaseIqSignHipaaEnabled(attorney.lawFirmId))) {
      throw new ESignNotConfiguredError('clearcaseiq_sign')
    }
  } else if (!(await isClearCaseIqSignRetainersEnabled(attorney.lawFirmId))) {
    throw new ESignNotConfiguredError('clearcaseiq_sign')
  }

  const lead = await prisma.leadSubmission.findUnique({
    where: { id: leadId },
    select: { assessmentId: true },
  })
  const externalId = allocateClearCaseIqSignEnvelopeId()
  const sourceBytes = fs.readFileSync(input.filePath)
  const sourceSha = sha256(sourceBytes)
  const dir = path.join(process.cwd(), 'uploads', 'sign-envelopes', externalId)
  fs.mkdirSync(dir, { recursive: true })
  const frozenPath = path.join(dir, 'frozen.pdf')
  fs.copyFileSync(input.filePath, frozenPath)
  await persistUpload(frozenPath, { optional: true })

  let pageSizes: Array<{ width: number; height: number }> = []
  try {
    const pdf = await PDFDocument.load(sourceBytes)
    pageSizes = pdf.getPages().map((p) => p.getSize())
  } catch {
    pageSizes = []
  }

  const envelope = await prisma.signatureEnvelope.create({
    data: {
      lawFirmId: attorney.lawFirmId,
      leadId,
      assessmentId: lead?.assessmentId || null,
      attorneyId,
      provider: 'clearcaseiq_sign',
      title: input.title,
      status: 'SENT',
      signingOrder: 'sequential',
      sentAt: new Date(),
      documentEnvelopeId: documentEnvelopeId || null,
      expiresAt: new Date(Date.now() + 30 * 86400000),
    },
  })

  await prisma.signatureDocument.create({
    data: {
      envelopeId: envelope.id,
      kind: 'frozen',
      fileName: path.basename(input.filePath) || 'agreement.pdf',
      filePath: frozenPath,
      fileMime: 'application/pdf',
      fileSize: sourceBytes.length,
      sha256: sourceSha,
      pageCount: pageSizes.length || null,
    },
  })

  const plaintiff = await prisma.signatureRecipient.create({
    data: {
      envelopeId: envelope.id,
      role: 'plaintiff',
      name: input.signerName,
      email: input.signerEmail,
      routingOrder: 1,
      status: 'NOTIFIED',
      notifiedAt: new Date(),
    },
  })

  let attorneyRecipientId: string | null = null
  if (input.countersigner?.email) {
    const ar = await prisma.signatureRecipient.create({
      data: {
        envelopeId: envelope.id,
        role: 'attorney',
        name: input.countersigner.name || attorney.name || 'Attorney',
        email: input.countersigner.email,
        routingOrder: 2,
        status: 'PENDING',
      },
    })
    attorneyRecipientId = ar.id
  }

  const placed = input.placedFields || []
  for (const [index, f] of placed.entries()) {
    // AbsoluteField uses 1-based pages (Dropbox); SignatureField / finalization use 0-based.
    const pageIndex =
      Number(f.page) >= 1 && Number(f.page) <= pageSizes.length ? Number(f.page) - 1 : Number(f.page) || 0
    const size = pageSizes[pageIndex] || { width: 612, height: 792 }
    const looksFractional = f.x <= 1 && f.y <= 1 && f.width <= 1 && f.height <= 1
    const x = looksFractional ? f.x : f.x / size.width
    const y = looksFractional ? f.y : f.y / size.height
    const width = looksFractional ? f.width : f.width / size.width
    const height = looksFractional ? f.height : f.height / size.height
    const recipientId = f.signer === 1 ? attorneyRecipientId : plaintiff.id
    await prisma.signatureField.create({
      data: {
        envelopeId: envelope.id,
        recipientId,
        fieldKey: f.id || `field_${index}`,
        fieldType: f.type,
        page: pageIndex,
        x,
        y,
        width,
        height,
        required: f.required,
        readOnly: false,
        label: f.label || null,
        sortOrder: index,
      },
    })
  }

  // Platform PDFs use Dropbox text_tags. Prefer tag inference; fall back to the
  // calibrated last-page signature block that mirrors drawSignatureBlock.
  if (placed.length === 0) {
    const { inferFieldsFromTextTags } = await import('./signature-fields')
    const inferred = inferFieldsFromTextTags(sourceBytes, {
      pageCount: pageSizes.length || 1,
      hasCountersigner: Boolean(attorneyRecipientId),
    })
    let sort = 0
    if (inferred.length > 0) {
      for (const f of inferred) {
        await prisma.signatureField.create({
          data: {
            envelopeId: envelope.id,
            recipientId: f.signer === 1 ? attorneyRecipientId : plaintiff.id,
            fieldKey: f.fieldKey,
            fieldType: f.fieldType,
            page: f.page,
            x: f.x,
            y: f.y,
            width: f.width,
            height: f.height,
            required: f.required,
            readOnly: false,
            label: f.label,
            sortOrder: sort++,
          },
        })
      }
    } else {
      const lastPage = Math.max((pageSizes.length || 1) - 1, 0)
      const needsDate = workstreamB || input.fieldMode === 'text_tags'
      await prisma.signatureField.create({
        data: {
          envelopeId: envelope.id,
          recipientId: plaintiff.id,
          fieldKey: 'plaintiff_signature',
          fieldType: 'signature',
          page: lastPage,
          x: 0.12,
          y: 0.78,
          width: 0.32,
          height: 0.055,
          required: true,
          readOnly: false,
          label: 'Signature',
          sortOrder: sort++,
        },
      })
      if (needsDate) {
        await prisma.signatureField.create({
          data: {
            envelopeId: envelope.id,
            recipientId: plaintiff.id,
            fieldKey: 'plaintiff_date_signed',
            fieldType: 'date_signed',
            page: lastPage,
            x: 0.52,
            y: 0.79,
            width: 0.22,
            height: 0.04,
            required: true,
            readOnly: false,
            label: 'Date',
            sortOrder: sort++,
          },
        })
      }
      if (attorneyRecipientId) {
        await prisma.signatureField.create({
          data: {
            envelopeId: envelope.id,
            recipientId: attorneyRecipientId,
            fieldKey: 'attorney_signature',
            fieldType: 'signature',
            page: lastPage,
            x: 0.12,
            y: 0.88,
            width: 0.32,
            height: 0.055,
            required: true,
            readOnly: false,
            label: 'Attorney signature',
            sortOrder: sort++,
          },
        })
        if (needsDate) {
          await prisma.signatureField.create({
            data: {
              envelopeId: envelope.id,
              recipientId: attorneyRecipientId,
              fieldKey: 'attorney_date_signed',
              fieldType: 'date_signed',
              page: lastPage,
              x: 0.52,
              y: 0.89,
              width: 0.22,
              height: 0.04,
              required: true,
              readOnly: false,
              label: 'Date',
              sortOrder: sort++,
            },
          })
        }
      }
    }
  }

  const plaintiffToken = newToken()
  const sessionTtl = new Date(Date.now() + 14 * 86400000)
  await prisma.signatureSession.create({
    data: {
      envelopeId: envelope.id,
      recipientId: plaintiff.id,
      tokenHash: sha256(plaintiffToken),
      status: 'active',
      expiresAt: sessionTtl,
    },
  })
  let attorneySigningUrl: string | null = null
  if (attorneyRecipientId) {
    const attorneyToken = newToken()
    await prisma.signatureSession.create({
      data: {
        envelopeId: envelope.id,
        recipientId: attorneyRecipientId,
        tokenHash: sha256(attorneyToken),
        status: 'active',
        expiresAt: sessionTtl,
      },
    })
    attorneySigningUrl = webUrl(`/sign/session/${attorneyToken}`)
  }

  const plaintiffSigningUrl = webUrl(`/sign/session/${plaintiffToken}`)

  if (documentEnvelopeId) {
    await prisma.documentEnvelope.update({
      where: { id: documentEnvelopeId },
      data: {
        externalEnvelopeId: externalId,
        signingUrl: plaintiffSigningUrl,
        countersignUrl: attorneySigningUrl,
        provider: 'clearcaseiq_sign',
        sourceFilePath: frozenPath,
        sourceSha256: sourceSha,
        expiresAt: envelope.expiresAt || new Date(Date.now() + 30 * 86400000),
      },
    })
  }

  if (input.documentType === 'retainer' || input.documentType === 'fee_agreement') {
    await prisma.retainerAgreement.create({
      data: {
        lawFirmId: attorney.lawFirmId,
        envelopeId: envelope.id,
        leadId,
        assessmentId: lead?.assessmentId || null,
        attorneyId,
        retainerStatus: 'AWAITING_CLIENT',
      },
    })
  }

  await appendSignatureEvent({
    eventType: 'ENVELOPE_SENT',
    lawFirmId: attorney.lawFirmId,
    envelopeId: envelope.id,
    actorType: 'system',
    documentHash: sourceSha,
    metadata: { externalId, via: 'provider_createEnvelope' },
  }).catch(() => undefined)

  return {
    externalEnvelopeId: externalId,
    signingUrl: plaintiffSigningUrl,
    countersignUrl: attorneySigningUrl,
    status: 'sent',
  }
}

export const clearcaseiqSignProvider: ESignatureProvider = {
  id: 'clearcaseiq_sign',
  label: 'ClearCaseIQ Sign',

  meta(): ESignProviderMeta {
    const envConfigured =
      process.env.ESIGN_PROVIDER === 'clearcaseiq_sign' ||
      /^(1|true|yes|on)$/i.test(String(process.env.CLEARCASEIQ_SIGN_CONFIGURED || '').trim())
    const hipaaCapable = isClearCaseIqSignHipaaCapableEnv()
    return {
      id: 'clearcaseiq_sign',
      label: 'ClearCaseIQ Sign',
      configured: envConfigured,
      hipaaCapable,
      // One PDF per SignatureEnvelope by design; welcome packet / packets send multiple envelopes.
      multiDocument: false,
      notes: hipaaCapable
        ? 'ClearCaseIQ Sign (retainers + HIPAA). One PDF per envelope (packets = multiple envelopes). PHI is processed on-platform.'
        : 'ClearCaseIQ Sign retainers enabled; one PDF per envelope. Set CLEARCASEIQ_SIGN_HIPAA_* for Workstream B HIPAA.',
      docsUrl: undefined,
    }
  },

  async createEnvelope(input: CreateEnvelopeInput): Promise<CreateEnvelopeResult> {
    assertClearCaseIqSignDocumentAllowed(input.documentType)
    let lawFirmId: string | null = null
    const attorneyId = input.metadata?.attorneyId
    if (attorneyId) {
      const attorney = await prisma.attorney.findUnique({
        where: { id: attorneyId },
        select: { lawFirmId: true },
      })
      lawFirmId = attorney?.lawFirmId || null
    }
    if (!(await configuredForInput(input, lawFirmId))) {
      throw new ESignNotConfiguredError('clearcaseiq_sign')
    }
    return createFromProviderInput(input)
  },

  async getStatus(externalEnvelopeId: string): Promise<EnvelopeStatusResult> {
    const found = await findEnvelopeByExternalId(externalEnvelopeId)
    if (!found?.sign) {
      return { status: 'draft' }
    }
    const status = resolveBridgedViewStatus(found.sign.status, found.sign.recipients)
    const clientSigned = found.sign.recipients.some((r) => r.role === 'plaintiff' && r.status === 'SIGNED')
    return {
      status,
      signedAt: found.bridge.signedAt?.toISOString() || found.sign.completedAt?.toISOString() || null,
      clientSigned,
    }
  },

  async downloadSigned(externalEnvelopeId: string): Promise<Buffer> {
    const found = await findEnvelopeByExternalId(externalEnvelopeId)
    const completed =
      found?.sign?.documents.find((d) => d.kind === 'completed') ||
      found?.sign?.documents.find((d) => d.kind === 'frozen')
    if (!completed?.filePath) throw new Error('Signed document not available')
    if (!fs.existsSync(completed.filePath)) {
      const hydrated = await ensureLocalCopy(completed.filePath)
      if (!hydrated) throw new Error('Signed document not available')
    }
    return fs.readFileSync(completed.filePath)
  },

  async voidEnvelope(externalEnvelopeId: string): Promise<void> {
    const found = await findEnvelopeByExternalId(externalEnvelopeId)
    if (!found?.sign) return
    await prisma.signatureEnvelope.update({
      where: { id: found.sign.id },
      data: { status: 'VOIDED', voidedAt: new Date(), voidReason: 'voided_via_provider' },
    })
    await prisma.signatureSession.updateMany({
      where: { envelopeId: found.sign.id, status: 'active' },
      data: { status: 'revoked' },
    })
    await prisma.retainerAgreement.updateMany({
      where: { envelopeId: found.sign.id },
      data: { retainerStatus: 'VOIDED' },
    })
    await appendSignatureEvent({
      eventType: 'ENVELOPE_VOIDED',
      lawFirmId: found.sign.lawFirmId,
      envelopeId: found.sign.id,
      metadata: { via: 'provider_voidEnvelope' },
    }).catch(() => undefined)
    // Documents hub void goes through this provider path (Sign hub voids separately).
    const { notifySignEnvelopeLifecycle } = await import('./sign-envelope-service')
    await notifySignEnvelopeLifecycle({
      envelopeId: found.sign.id,
      kind: 'voided',
      reason: 'voided_via_provider',
    }).catch(() => undefined)
  },

  async sendReminder(externalEnvelopeId: string): Promise<void> {
    const found = await findEnvelopeByExternalId(externalEnvelopeId)
    if (!found?.sign) throw new Error('ClearCaseIQ Sign envelope not found')
    if (['COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED'].includes(found.sign.status)) {
      throw new Error(`Cannot remind on an envelope that is "${found.sign.status}"`)
    }

    const pending = (role: string) =>
      found.sign!.recipients.find(
        (r) => r.role === role && r.status !== 'SIGNED' && r.status !== 'DECLINED',
      )

    // Prefer plaintiff; once they have signed, remint the attorney countersign session.
    const plaintiff = pending('plaintiff')
    const attorney = !plaintiff ? pending('attorney') : null
    const target = plaintiff || attorney
    if (!target) throw new Error('No pending signer to remind')

    const sessionUrl = await mintFreshSignSession(found.sign.id, target.id)
    if (target.role === 'attorney') {
      await prisma.documentEnvelope.update({
        where: { id: found.bridge.id },
        data: { countersignUrl: sessionUrl },
      })
      await prisma.signatureRecipient.update({
        where: { id: target.id },
        data: { status: 'NOTIFIED', notifiedAt: new Date() },
      })
      const { notifyCountersignerClientSigned } = await import('./countersign')
      await notifyCountersignerClientSigned(found.bridge.id)
    } else {
      await prisma.documentEnvelope.update({
        where: { id: found.bridge.id },
        data: { signingUrl: sessionUrl },
      })
      await prisma.signatureRecipient.update({
        where: { id: target.id },
        data: { status: 'NOTIFIED', notifiedAt: new Date() },
      })
      const { notifyPlaintiffSignatureRequested } = await import('./signature-request-notify')
      await notifyPlaintiffSignatureRequested([found.bridge.id])
    }
    await appendSignatureEvent({
      eventType: 'REMINDER_SENT',
      lawFirmId: found.sign.lawFirmId,
      envelopeId: found.sign.id,
      recipientId: target.id,
      metadata: { via: 'sendReminder', role: target.role },
    }).catch(() => undefined)
  },

  async updateSignerEmail(externalEnvelopeId: string, email: string, name?: string): Promise<void> {
    const found = await findEnvelopeByExternalId(externalEnvelopeId)
    if (!found?.sign) throw new Error('ClearCaseIQ Sign envelope not found')
    if (['COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED'].includes(found.sign.status)) {
      throw new Error(`Cannot change recipient on an envelope that is "${found.sign.status}"`)
    }
    const normalized = String(email || '').trim().toLowerCase()
    if (!normalized || !normalized.includes('@')) throw new Error('Valid signer email is required')

    const plaintiff = found.sign.recipients.find((r) => r.role === 'plaintiff')
    if (!plaintiff) throw new Error('Plaintiff recipient not found')

    await prisma.signatureRecipient.update({
      where: { id: plaintiff.id },
      data: {
        email: normalized,
        ...(name ? { name } : {}),
        status: plaintiff.status === 'SIGNED' ? plaintiff.status : 'NOTIFIED',
        notifiedAt: new Date(),
      },
    })
    const signingUrl = await mintFreshSignSession(found.sign.id, plaintiff.id)
    await prisma.documentEnvelope.update({
      where: { id: found.bridge.id },
      data: {
        signerEmail: normalized,
        ...(name ? { signerName: name } : {}),
        signingUrl,
      },
    })
    const { notifyPlaintiffSignatureRequested } = await import('./signature-request-notify')
    await notifyPlaintiffSignatureRequested([found.bridge.id])
    await appendSignatureEvent({
      eventType: 'SIGNER_EMAIL_UPDATED',
      lawFirmId: found.sign.lawFirmId,
      envelopeId: found.sign.id,
      recipientId: plaintiff.id,
      metadata: { email: normalized },
    }).catch(() => undefined)
  },

  parseWebhook(_rawBody: string, _headers: Record<string, string>): ESignWebhookEvent | null {
    return null
  },
}
