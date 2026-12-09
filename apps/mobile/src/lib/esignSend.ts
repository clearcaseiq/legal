/**
 * Rules for sending one case document for e-signature, kept in line with the web
 * SignatureRequestPanel (app/src/components/SignatureRequestPanel.tsx).
 */

export type SendDocType = 'hipaa_authorization' | 'retainer' | 'police_report_authorization' | 'fee_agreement' | 'firm_template'

export const SEND_DOC_TYPES: { id: SendDocType; label: string }[] = [
  { id: 'hipaa_authorization', label: 'HIPAA authorization' },
  { id: 'retainer', label: 'Retainer agreement' },
  { id: 'police_report_authorization', label: 'Police report authorization (CA)' },
  { id: 'fee_agreement', label: 'Fee agreement (upload PDF)' },
  { id: 'firm_template', label: 'Firm template' },
]

export type RetainerSource = 'platform' | 'firm'

const OPEN_STATUSES = new Set(['draft', 'sent', 'viewed'])

/** The web `?doc=` deep-link value mapped to the form's starting document type. */
export function initialSendDocType(doc?: string | null): SendDocType {
  const key = String(doc || '').toLowerCase()
  if (key === 'police' || key === 'police_report_authorization') return 'police_report_authorization'
  if (key === 'retainer') return 'retainer'
  if (key === 'fee_agreement') return 'fee_agreement'
  if (key === 'firm_template') return 'firm_template'
  if (key === 'hipaa' || key === 'hipaa_authorization') return 'hipaa_authorization'
  return 'hipaa_authorization'
}

type ProviderLike = { id: string; configured: boolean; hipaaCapable: boolean }

/** Configured providers, limited to HIPAA-capable ones for HIPAA authorizations. */
export function availableProviders<T extends ProviderLike>(providers: T[], docType: SendDocType): T[] {
  const needsHipaaCapable =
    docType === 'hipaa_authorization' || docType === 'police_report_authorization'
  const filtered = providers.filter((p) => p.configured && (!needsHipaaCapable || p.hipaaCapable))
  // Prefer ClearCaseIQ Sign for retainers and HIPAA when available.
  const cciq = filtered.find((p) => p.id === 'clearcaseiq_sign')
  if (!cciq) return filtered
  return [cciq, ...filtered.filter((p) => p.id !== 'clearcaseiq_sign')]
}

type TemplateLike = { id: string; name: string; suggestedDocumentType: string }

/** Firm templates offered for the chosen document type and source. */
export function selectableTemplates<T extends TemplateLike>(templates: T[], docType: SendDocType, source: RetainerSource): T[] {
  if (docType === 'retainer' && source === 'firm') {
    return templates.filter((t) => t.suggestedDocumentType === 'retainer' || /retainer|contingency|representation/i.test(t.name))
  }
  if (docType === 'hipaa_authorization' && source === 'firm') {
    return templates.filter((t) => t.suggestedDocumentType === 'hipaa_authorization' || /hipaa/i.test(t.name))
  }
  if (docType === 'police_report_authorization' && source === 'firm') {
    return templates.filter(
      (t) =>
        t.suggestedDocumentType === 'police_report_authorization' ||
        /police|incident.?report|traffic.?collision/i.test(t.name),
    )
  }
  return templates
}

export function usesFirmTemplate(docType: SendDocType, source: RetainerSource): boolean {
  return (
    docType === 'firm_template' ||
    ((docType === 'retainer' ||
      docType === 'hipaa_authorization' ||
      docType === 'police_report_authorization') &&
      source === 'firm')
  )
}

/** The document type the envelope is created as. */
export function sendsAsType(docType: SendDocType, source: RetainerSource, template?: TemplateLike | null): string {
  if (!usesFirmTemplate(docType, source)) return docType
  if (
    docType === 'retainer' ||
    docType === 'hipaa_authorization' ||
    docType === 'police_report_authorization'
  ) {
    return docType
  }
  return template?.suggestedDocumentType || 'other'
}

/** Retainers and fee agreements need the attorney's countersignature. */
export function needsCountersign(asType: string): boolean {
  return asType === 'retainer' || asType === 'fee_agreement'
}

type EnvelopeLike = { documentType: string; title: string; status: string; createdAt?: string }

/** An open envelope of the same kind, so a second send would duplicate the request. */
export function findOutstanding<T extends EnvelopeLike>(
  envelopes: T[],
  docType: SendDocType,
  source: RetainerSource,
  template?: TemplateLike | null
): T | undefined {
  if (usesFirmTemplate(docType, source) && template) {
    return envelopes.find(
      (e) => OPEN_STATUSES.has(e.status) && (e.title === template.name || e.documentType === template.suggestedDocumentType)
    )
  }
  const typeKey = docType === 'firm_template' ? 'other' : docType
  return envelopes.find((e) => e.documentType === typeKey && OPEN_STATUSES.has(e.status))
}

const EMAIL = /^\S+@\S+\.\S+$/

export function validateSend(input: {
  docType: SendDocType
  source: RetainerSource
  signerName: string
  signerEmail: string
  templateId?: string | null
  hasTemplates: boolean
  hasFile: boolean
  countersigner?: { name: string; email: string } | null
}): string | null {
  if (!input.signerName.trim() || !input.signerEmail.trim()) return 'Client name and email are required.'
  if (!EMAIL.test(input.signerEmail.trim())) return 'Enter a valid client email.'
  if (usesFirmTemplate(input.docType, input.source) && !input.templateId) {
    return input.hasTemplates
      ? 'Choose a firm template to send.'
      : 'No firm templates are available. Add one under Firm Dashboard → Templates.'
  }
  if (input.docType === 'fee_agreement' && !input.hasFile) return 'Attach the fee-agreement PDF to send.'
  if (input.countersigner && (!input.countersigner.name.trim() || !EMAIL.test(input.countersigner.email.trim()))) {
    return 'Enter the countersigning attorney’s name and email. Retainers and fee agreements need the attorney’s signature.'
  }
  return null
}

export function parseContingency(value: string): number | undefined {
  const pct = parseFloat(value)
  return Number.isFinite(pct) && pct > 0 ? pct : undefined
}
