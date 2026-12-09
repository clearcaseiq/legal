/**
 * ClearCaseIQ Sign controlled data-mapping registry (Milestone A6 / FR-006).
 * Only approved keys may be used — no arbitrary expressions.
 */
import { prisma } from '../prisma'
import { readClaimantContact } from '../claimant-contact'
import { resolveDefaultContingency } from './essential-fields'

export const SIGN_DATA_MAPPING_KEYS = [
  'plaintiff.fullName',
  'plaintiff.firstName',
  'plaintiff.lastName',
  'plaintiff.email',
  'plaintiff.phone',
  'plaintiff.address',
  'case.id',
  'case.incidentDate',
  'case.incidentType',
  'case.incidentLocation',
  'attorney.fullName',
  'attorney.email',
  'attorney.barNumber',
  'firm.name',
  'firm.address',
  'firm.phone',
  'retainer.contingencyFee',
  'retainer.litigationFee',
  'retainer.scopeOfRepresentation',
] as const

export type SignDataMappingKey = (typeof SIGN_DATA_MAPPING_KEYS)[number]

const KEY_SET = new Set<string>(SIGN_DATA_MAPPING_KEYS)

export function isApprovedSignMappingKey(key: string | null | undefined): key is SignDataMappingKey {
  return Boolean(key && KEY_SET.has(key))
}

export type ResolvedMapping = {
  key: SignDataMappingKey
  value: string
  source: string
  missing: boolean
}

function joinAddress(parts: Array<string | null | undefined>): string {
  return parts.map((p) => String(p || '').trim()).filter(Boolean).join(', ')
}

function fullName(first?: string | null, last?: string | null): string {
  return [first, last].map((p) => String(p || '').trim()).filter(Boolean).join(' ')
}

function formatDateish(raw: unknown): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  const ms = Date.parse(s)
  if (!Number.isFinite(ms)) return s
  return new Date(ms).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

/** Resolve approved mapping keys for a lead/case. Does not write plaintiff profile. */
export async function resolveSignDataMappings(params: {
  leadId: string
  attorneyId: string
  keys: string[]
}): Promise<{ values: ResolvedMapping[]; missingRequired: string[] }> {
  const keys = [...new Set(params.keys.filter(isApprovedSignMappingKey))]
  const lead = await prisma.leadSubmission.findUnique({
    where: { id: params.leadId },
    select: {
      id: true,
      assessmentId: true,
      assignedAttorneyId: true,
      assessment: { select: { id: true, claimType: true, venueState: true, venueCounty: true, facts: true } },
    },
  })
  if (!lead?.assessmentId) {
    return {
      values: keys.map((key) => ({ key, value: '', source: 'missing_lead', missing: true })),
      missingRequired: keys,
    }
  }

  const attorneyId = lead.assignedAttorneyId || params.attorneyId
  const attorney = await prisma.attorney.findUnique({
    where: { id: attorneyId },
    select: {
      name: true,
      email: true,
      barNumber: true,
      barState: true,
      phone: true,
      lawFirm: {
        select: { id: true, name: true, address: true, city: true, state: true, zip: true, phone: true },
      },
    },
  })
  const contact = await readClaimantContact(lead.assessmentId).catch(() => null)
  let facts: any = {}
  try {
    facts = lead.assessment?.facts ? JSON.parse(String(lead.assessment.facts)) : {}
  } catch {
    facts = {}
  }
  const firm = attorney?.lawFirm
  const contingency = firm?.id != null ? await resolveDefaultContingency(firm.id) : 33

  const registry: Record<SignDataMappingKey, { value: string; source: string }> = {
    'plaintiff.fullName': { value: fullName(contact?.firstName, contact?.lastName), source: 'claimant_contact' },
    'plaintiff.firstName': { value: String(contact?.firstName || ''), source: 'claimant_contact' },
    'plaintiff.lastName': { value: String(contact?.lastName || ''), source: 'claimant_contact' },
    'plaintiff.email': { value: String(contact?.email || ''), source: 'claimant_contact' },
    'plaintiff.phone': { value: String(contact?.phone || ''), source: 'claimant_contact' },
    'plaintiff.address': {
      value: joinAddress([
        contact?.addressLine1,
        contact?.addressLine2,
        contact?.city,
        [contact?.state, contact?.postalCode].filter(Boolean).join(' '),
      ]),
      source: 'claimant_contact',
    },
    'case.id': { value: lead.assessmentId, source: 'assessment' },
    'case.incidentDate': { value: formatDateish(facts?.incident?.date), source: 'assessment.facts' },
    'case.incidentType': { value: String(lead.assessment?.claimType || '').replace(/_/g, ' '), source: 'assessment' },
    'case.incidentLocation': {
      value: joinAddress([lead.assessment?.venueCounty, lead.assessment?.venueState]),
      source: 'assessment',
    },
    'attorney.fullName': { value: String(attorney?.name || ''), source: 'attorney' },
    'attorney.email': { value: String(attorney?.email || ''), source: 'attorney' },
    'attorney.barNumber': {
      value: [attorney?.barState, attorney?.barNumber].filter(Boolean).join(' '),
      source: 'attorney',
    },
    'firm.name': { value: String(firm?.name || ''), source: 'law_firm' },
    'firm.address': {
      value: joinAddress([firm?.address, firm?.city, [firm?.state, firm?.zip].filter(Boolean).join(' ')]),
      source: 'law_firm',
    },
    'firm.phone': { value: String(firm?.phone || attorney?.phone || ''), source: 'law_firm' },
    'retainer.contingencyFee': { value: `${contingency}%`, source: 'firm_setting' },
    'retainer.litigationFee': { value: '', source: 'manual' },
    'retainer.scopeOfRepresentation': {
      value: String(facts?.incident?.narrative || '').slice(0, 600),
      source: 'assessment.facts',
    },
  }

  const values: ResolvedMapping[] = keys.map((key) => {
    const hit = registry[key]
    const value = hit?.value || ''
    return { key, value, source: hit?.source || 'unknown', missing: !value }
  })
  return { values, missingRequired: values.filter((v) => v.missing).map((v) => v.key) }
}

/** List registry keys for the field editor UI. */
export function listSignDataMappingRegistry(): Array<{ key: SignDataMappingKey; label: string }> {
  return SIGN_DATA_MAPPING_KEYS.map((key) => ({
    key,
    label: key,
  }))
}
