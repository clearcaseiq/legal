/**
 * Which {{merge_tokens}} a firm template body can use, and what each looks like.
 *
 * The renderers turn any token they cannot resolve into a "__________" blank, so
 * a typo such as {{clent_name}} reaches the client as an empty line rather than
 * an error. The editor uses this catalog to flag those before the template is
 * saved; it has to list exactly what the renderers resolve, which is why it is
 * built from the same field definitions they use.
 */
import { essentialFieldsFor, isEssentialDocType, normalizeFieldName } from './esign/essential-fields'
import { parseLetterUse } from './letter-templates'

export interface TemplateTokenDef {
  key: string
  label: string
  group: string
  /** Shown in the editor's preview in place of real case data. */
  sample: string
}

/** Resolved for every template sent against a case (resolveTemplateTokens). */
const CASE_TOKENS: TemplateTokenDef[] = [
  { key: 'client_name', label: 'Client full name', group: 'Client', sample: 'Jordan Rivera' },
  { key: 'client_first_name', label: 'Client first name', group: 'Client', sample: 'Jordan' },
  { key: 'client_last_name', label: 'Client last name', group: 'Client', sample: 'Rivera' },
  { key: 'client_email', label: 'Client email', group: 'Client', sample: 'jordan.rivera@example.com' },
  { key: 'client_phone', label: 'Client phone', group: 'Client', sample: '(310) 555-0142' },
  { key: 'firm_name', label: 'Firm name', group: 'Firm', sample: 'Rivera & Cole LLP' },
  { key: 'attorney_name', label: 'Attorney name', group: 'Firm', sample: 'Alex Cole' },
  { key: 'date', label: "Today's date", group: 'Case', sample: 'December 10, 2026' },
  { key: 'case_ref', label: 'Case reference', group: 'Case', sample: 'cm4x9k2a10001' },
  { key: 'claim_type', label: 'Claim type', group: 'Case', sample: 'auto' },
  { key: 'matter_description', label: 'Matter description', group: 'Case', sample: 'auto claim' },
  { key: 'venue', label: 'Venue (county, state)', group: 'Case', sample: 'Los Angeles, CA' },
  { key: 'venue_county', label: 'Venue county', group: 'Case', sample: 'Los Angeles' },
  { key: 'venue_state', label: 'Venue state', group: 'Case', sample: 'CA' },
]

/** Added for every letter of representation (letterTokens). */
const LETTER_COMMON: TemplateTokenDef[] = [
  { key: 'recipient_name', label: 'Recipient name', group: 'Letter', sample: 'Records Custodian' },
  { key: 'attorney_email', label: 'Attorney email', group: 'Firm', sample: 'alex@riveracole.com' },
  { key: 'attorney_phone', label: 'Attorney phone', group: 'Firm', sample: '(310) 555-0100' },
  { key: 'firm_phone', label: 'Firm phone', group: 'Firm', sample: '(310) 555-0199' },
  { key: 'firm_address', label: 'Firm address', group: 'Firm', sample: '100 Main St, Los Angeles, CA 90012' },
  { key: 'date_of_loss', label: 'Date of loss', group: 'Case', sample: 'October 12, 2026' },
  { key: 'case_type', label: 'Case type', group: 'Case', sample: 'Auto accident' },
]

const PROVIDER: TemplateTokenDef[] = [
  { key: 'provider_name', label: 'Provider name', group: 'Provider', sample: 'Harborview Medical Group' },
  { key: 'provider_fax', label: 'Provider fax', group: 'Provider', sample: '(310) 555-0177' },
  { key: 'provider_address', label: 'Provider address', group: 'Provider', sample: '200 Harbor Blvd, Long Beach, CA 90802' },
  { key: 'records_from', label: 'Records from', group: 'Records', sample: 'October 12, 2026' },
  { key: 'records_to', label: 'Records to', group: 'Records', sample: 'present' },
]

const LETTER_TOKENS: Record<string, TemplateTokenDef[]> = {
  provider_lor: [
    ...LETTER_COMMON,
    ...PROVIDER,
    { key: 'patient_dob', label: 'Patient date of birth', group: 'Records', sample: 'March 3, 1988' },
    { key: 'records_requested', label: 'Records requested', group: 'Records', sample: 'Complete medical records and itemized billing' },
    { key: 'hipaa_signed_date', label: 'HIPAA signed date', group: 'Records', sample: 'November 2, 2026' },
    { key: 'records_upload_link', label: 'Secure upload link', group: 'Records', sample: 'https://www.clearcaseiq.com/records/upload/…' },
  ],
  provider_lop: [...LETTER_COMMON, ...PROVIDER],
  carrier_lor: [
    ...LETTER_COMMON,
    { key: 'carrier_name', label: 'Carrier name', group: 'Insurance', sample: 'Pacific Mutual Insurance' },
    { key: 'adjuster_name', label: 'Adjuster name', group: 'Insurance', sample: 'Sam Lee' },
    { key: 'claim_number', label: 'Claim number', group: 'Insurance', sample: 'PM-2026-118842' },
    { key: 'policy_number', label: 'Policy number', group: 'Insurance', sample: 'AUTO-55120934' },
    { key: 'evidence_to_preserve', label: 'Evidence to preserve', group: 'Insurance', sample: 'dashcam footage, vehicle data, photos' },
  ],
}

const ESSENTIAL_SAMPLES: Record<string, string> = {
  firm_email: 'intake@riveracole.com',
  attorney_bar_number: '312456',
  client_address: '45 Ocean Ave, Santa Monica, CA 90401',
  incident_date: 'October 12, 2026',
  case_description: 'Personal injury claim arising from an auto collision',
  fee_percentage: '33.33%',
  fee_amount: '$0',
  costs_terms: 'Costs are advanced by the firm and repaid from any recovery.',
  payment_terms: 'Fees are paid only from a recovery.',
  agreement_date: 'December 10, 2026',
  patient_name: 'Jordan Rivera',
  patient_dob: 'March 3, 1988',
  records_requested: 'Complete medical records and itemized billing',
  records_date_range: 'October 12, 2026 to present',
  purpose: 'At the request of the patient, for a legal claim',
  expiration: 'One year from the date signed',
  revocation_contact: 'Rivera & Cole LLP, 100 Main St, Los Angeles, CA 90012',
  signature_date: 'December 10, 2026',
  client_dob: 'March 3, 1988',
  agency_name: 'California Highway Patrol',
  report_number: 'CHP-2026-0042',
  incident_venue: 'Los Angeles, CA',
}

export interface TemplateTokenScope {
  documentType?: string | null
  letterUse?: string | null
}

/** Every token a body with this document type and letter use can resolve, listed once. */
export function supportedTemplateTokens(scope: TemplateTokenScope): TemplateTokenDef[] {
  const byKey = new Map<string, TemplateTokenDef>()
  for (const token of CASE_TOKENS) byKey.set(token.key, token)
  if (isEssentialDocType(scope.documentType)) {
    for (const field of essentialFieldsFor(scope.documentType)) {
      if (byKey.has(field.key)) continue
      byKey.set(field.key, {
        key: field.key,
        label: field.label,
        group: field.group,
        sample: ESSENTIAL_SAMPLES[field.key] ?? field.label,
      })
    }
  }
  const letterUse = parseLetterUse(scope.letterUse)
  if (letterUse) {
    for (const token of LETTER_TOKENS[letterUse] || []) if (!byKey.has(token.key)) byKey.set(token.key, token)
  }
  return Array.from(byKey.values())
}

/** Names the renderers also accept for a token (e.g. {{date_of_loss}} for incident_date). */
function acceptedNames(scope: TemplateTokenScope): Set<string> {
  const names = new Set(supportedTemplateTokens(scope).map((t) => t.key))
  if (isEssentialDocType(scope.documentType)) {
    for (const field of essentialFieldsFor(scope.documentType)) {
      for (const alias of field.aliases || []) names.add(normalizeFieldName(alias))
    }
  }
  return names
}

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.\- ]+?)\s*\}\}/g

/** Tokens in the body that would be sent as a blank, in order of first appearance. */
export function unknownTemplateTokens(body: string | null | undefined, scope: TemplateTokenScope): string[] {
  if (!body) return []
  const accepted = acceptedNames(scope)
  const unknown: string[] = []
  for (const match of body.matchAll(TOKEN_RE)) {
    const raw = match[1]
    if (accepted.has(normalizeFieldName(raw)) || unknown.includes(raw)) continue
    unknown.push(raw)
  }
  return unknown
}

/** The whole catalog keyed by scope, for the editor to switch as the form changes. */
export function templateTokenCatalog() {
  const documentTypes = [null, 'retainer', 'hipaa_authorization', 'police_report_authorization'] as const
  const letterUses = [null, 'provider_lor', 'carrier_lor', 'provider_lop'] as const
  const scopes: Record<string, { tokens: TemplateTokenDef[]; aliases: string[] }> = {}
  for (const documentType of documentTypes) {
    for (const letterUse of letterUses) {
      const tokens = supportedTemplateTokens({ documentType, letterUse })
      const keys = new Set(tokens.map((t) => t.key))
      const aliases = Array.from(acceptedNames({ documentType, letterUse })).filter((name) => !keys.has(name))
      scopes[`${documentType ?? ''}|${letterUse ?? ''}`] = { tokens, aliases }
    }
  }
  return scopes
}
