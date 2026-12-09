/**
 * Send the firm's welcome packet (Firm Settings → Intake automation) to the
 * client for signature. Used by the "Send client welcome packet" task and,
 * when the firm allows it, automatically when a case is purchased.
 *
 * The client is told once for the whole packet — email, text and dashboard —
 * by the batched notifier in `signature-request-notify.ts`.
 *
 * Providers are chosen per document: ClearCaseIQ Sign is preferred for
 * retainers (and non-HIPAA templates) when firm-enabled; HIPAA docs require a
 * HIPAA-capable provider so Dropbox can cover HIPAA until CCIQ HIPAA is on.
 */
import { prisma } from '../prisma'
import { readClaimantContact } from '../claimant-contact'
import {
  completeWelcomePacketForLead,
  getWelcomePacketContents,
  markSendRetainerTaskDone,
} from '../intake-acquire'
import { listESignatureProvidersForFirm, preferClearCaseIqSignProviders } from './index'
import {
  createHipaaAuthorizationEnvelope,
  createOnboardingPacket,
  createRetainerAgreementEnvelope,
} from './esign-service'
import { sendFirmTemplateForLead, serializeFirmTemplateForSend } from './send-firm-template'
import { fullName } from './firm-template-doc'
import { isWorkstreamBDocumentType } from './milestone-gate'

export type WelcomePacketErrorCode =
  | 'missing_client_contact'
  | 'empty_packet'
  | 'no_hipaa_provider'
  | 'no_provider'
  | 'packet_already_sent'
  | 'packet_send_failed'

export class WelcomePacketError extends Error {
  constructor(
    public code: WelcomePacketErrorCode,
    public status: number,
    message: string,
    public failed: { templateId: string; error: string }[] = [],
  ) {
    super(message)
  }
}

function preferredProviderId(
  providers: Awaited<ReturnType<typeof listESignatureProvidersForFirm>>,
  opts?: { requireHipaaCapable?: boolean },
): string | null {
  return preferClearCaseIqSignProviders(providers, opts)[0]?.id || null
}

export async function sendWelcomePacketForLead(params: {
  leadId: string
  attorney: { id: string; name?: string | null; lawFirmId?: string | null }
  force?: boolean
  /** Narrow the firm's packet, e.g. to leave out a document the client already signed. */
  limitTo?: { retainer: boolean; hipaa: boolean; templates: boolean }
}) {
  const { leadId, attorney, limitTo } = params
  const lead = await prisma.leadSubmission.findUnique({ where: { id: leadId }, select: { assessmentId: true } })
  const contact = lead?.assessmentId ? await readClaimantContact(lead.assessmentId) : null
  const signerName = fullName(contact?.firstName, contact?.lastName)
  const signerEmail = contact?.email?.trim() || ''
  if (!signerName || !signerEmail) {
    throw new WelcomePacketError(
      'missing_client_contact',
      422,
      'The client needs a name and email on file before the welcome packet can be sent. Add them under Client Info.',
    )
  }

  const firmContents = await getWelcomePacketContents(attorney.lawFirmId)
  const contents = limitTo
    ? {
        retainer: firmContents.retainer && limitTo.retainer,
        hipaa: firmContents.hipaa && limitTo.hipaa,
        templateIds: limitTo.templates ? firmContents.templateIds : [],
      }
    : firmContents
  if (!contents.retainer && !contents.hipaa && contents.templateIds.length === 0) {
    throw new WelcomePacketError(
      'empty_packet',
      422,
      'The welcome packet has no documents. Choose them in Firm Settings → Intake automation.',
    )
  }

  const providers = await listESignatureProvidersForFirm(attorney.lawFirmId)
  const retainerProviderId = preferredProviderId(providers, { requireHipaaCapable: false })
  const hipaaProviderId = preferredProviderId(providers, { requireHipaaCapable: true })

  if (contents.retainer && !retainerProviderId) {
    throw new WelcomePacketError('no_provider', 422, 'Connect a signature tool before sending the welcome packet.')
  }
  if (contents.hipaa && !hipaaProviderId) {
    throw new WelcomePacketError(
      'no_hipaa_provider',
      422,
      'The welcome packet includes a HIPAA authorization. Enable ClearCaseIQ Sign HIPAA for this firm, or connect Dropbox Sign / Documenso first.',
    )
  }
  if (!contents.retainer && !contents.hipaa && !retainerProviderId && !hipaaProviderId) {
    throw new WelcomePacketError('no_provider', 422, 'Connect a signature tool before sending the welcome packet.')
  }

  const open = await prisma.documentEnvelope.findMany({
    where: {
      leadId,
      documentType: { in: ['retainer', 'hipaa_authorization'] },
      status: { in: ['sent', 'viewed'] },
    },
    select: { documentType: true },
  })
  const openTypes = new Set(open.map((e) => e.documentType))
  const builtInsAlreadyOut =
    (!contents.retainer || openTypes.has('retainer')) && (!contents.hipaa || openTypes.has('hipaa_authorization'))
  if ((contents.retainer || contents.hipaa) && builtInsAlreadyOut && contents.templateIds.length === 0 && !params.force) {
    throw new WelcomePacketError(
      'packet_already_sent',
      409,
      'The welcome packet documents are already out for signature with this client.',
    )
  }

  const withFirm = await prisma.attorney.findUnique({
    where: { id: attorney.id },
    select: { name: true, lawFirm: { select: { name: true } } },
  })
  const envPct = Number(process.env.DEFAULT_CONTINGENCY_PERCENT)
  const retainerTerms = {
    attorneyName: withFirm?.name || attorney.name || undefined,
    firmName: withFirm?.lawFirm?.name || withFirm?.name || undefined,
    contingencyPercent: Number.isFinite(envPct) && envPct > 0 ? envPct : 33.33,
  }
  const base = { leadId, attorneyId: attorney.id, caseRef: leadId, signerName, signerEmail }

  const result: { retainer?: unknown; hipaa?: unknown } = {}
  if (contents.retainer && contents.hipaa) {
    // No shared providerId — createOnboardingPacket resolves per document.
    Object.assign(
      result,
      await createOnboardingPacket({
        ...base,
        ...retainerTerms,
        retainerProviderId: retainerProviderId || undefined,
        hipaaProviderId: hipaaProviderId || undefined,
      }),
    )
  } else if (contents.retainer) {
    result.retainer = await createRetainerAgreementEnvelope({
      ...base,
      ...retainerTerms,
      providerId: retainerProviderId || undefined,
    })
  } else if (contents.hipaa) {
    result.hipaa = await createHipaaAuthorizationEnvelope({
      ...base,
      providerId: hipaaProviderId || undefined,
    })
  }

  const templates: unknown[] = []
  const failed: { templateId: string; error: string }[] = []
  if (contents.templateIds.length && attorney.lawFirmId) {
    const rows = await (prisma as any).firmTemplate.findMany({
      where: { id: { in: contents.templateIds }, lawFirmId: attorney.lawFirmId },
    })
    const byId = new Map(rows.map((row: any) => [row.id, serializeFirmTemplateForSend(row)]))
    for (const templateId of contents.templateIds) {
      try {
        const meta = byId.get(templateId) as ReturnType<typeof serializeFirmTemplateForSend> | undefined
        const docType = meta?.suggestedDocumentType || 'other'
        const requireHipaa = isWorkstreamBDocumentType(docType)
        const providerId = preferredProviderId(providers, { requireHipaaCapable: requireHipaa })
        if (requireHipaa && !providerId) {
          throw new Error(
            'HIPAA authorizations need a HIPAA-capable e-signature provider for this firm, and none is enabled.',
          )
        }
        if (!providerId) {
          throw new Error('No e-signature provider is configured for this firm.')
        }
        templates.push(
          await sendFirmTemplateForLead({
            templateId,
            lawFirmId: attorney.lawFirmId,
            leadId,
            attorneyId: attorney.id,
            signerName,
            signerEmail,
            providerId,
          }),
        )
      } catch (err) {
        failed.push({ templateId, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  if (!result.retainer && !result.hipaa && templates.length === 0) {
    throw new WelcomePacketError(
      'packet_send_failed',
      422,
      failed[0]?.error || 'None of the welcome packet documents could be sent.',
      failed,
    )
  }

  if (result.retainer && lead?.assessmentId) {
    await markSendRetainerTaskDone(lead.assessmentId, 'Sent via welcome packet.').catch(() => undefined)
  }
  await completeWelcomePacketForLead(leadId, `Welcome packet sent to ${signerEmail}.`).catch(() => undefined)
  return { ...result, templates, failed, signerEmail }
}
