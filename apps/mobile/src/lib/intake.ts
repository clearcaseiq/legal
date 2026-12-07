/**
 * Intake constants and helpers shared by the mobile manual-case and import
 * screens. Mirrors app/src/components/AttorneyDashboardIntakeTab.tsx so both
 * clients send the server the same claim types, mapping and options.
 */

/** Mirrors CLAIM_TYPES in api/src/lib/validators.ts, which the create endpoint validates against. */
export const CLAIM_TYPE_OPTIONS = [
  { value: 'auto', label: 'Auto accident' },
  { value: 'slip_and_fall', label: 'Slip and fall' },
  { value: 'premises_liability', label: 'Premises liability' },
  { value: 'workplace_injury', label: 'Workplace injury' },
  { value: 'intentional_tort', label: 'Intentional tort' },
  { value: 'toxic_exposure', label: 'Toxic exposure' },
  { value: 'dog_bite', label: 'Dog bite' },
  { value: 'medmal', label: 'Medical malpractice' },
  { value: 'product', label: 'Product liability' },
  { value: 'nursing_home_abuse', label: 'Nursing home abuse' },
  { value: 'wrongful_death', label: 'Wrongful death' },
  { value: 'high_severity_surgery', label: 'High-severity surgery' },
  { value: 'other_pi', label: 'Other personal injury' },
] as const

export const INTAKE_TEMPLATES = ['PI', 'MVA', 'Premises', 'MedMal'] as const

export const MAP_FIELDS: Array<{ key: string; label: string; synonyms: string[] }> = [
  { key: 'firstName', label: 'First name', synonyms: ['first name', 'client first name', 'plaintiff first name', 'firstname', 'first', 'given name'] },
  { key: 'lastName', label: 'Last name', synonyms: ['last name', 'client last name', 'plaintiff last name', 'lastname', 'last', 'surname', 'family name'] },
  { key: 'email', label: 'Email', synonyms: ['email', 'client email', 'plaintiff email', 'e-mail', 'email address'] },
  { key: 'phone', label: 'Phone', synonyms: ['phone', 'mobile', 'client phone', 'plaintiff phone', 'telephone', 'cell', 'phone number'] },
  { key: 'caseType', label: 'Case type', synonyms: ['case type', 'claim type', 'matter type', 'practice area', 'case_type'] },
  { key: 'incidentDate', label: 'Incident date', synonyms: ['incident date', 'date of loss', 'dol', 'doi', 'accident date', 'incident_date'] },
  { key: 'state', label: 'State', synonyms: ['state', 'venue state', 'jurisdiction state'] },
  { key: 'county', label: 'County', synonyms: ['county', 'venue county', 'jurisdiction county'] },
  { key: 'description', label: 'Description', synonyms: ['description', 'narrative', 'facts', 'summary', 'notes'] },
  { key: 'externalId', label: 'External ID', synonyms: ['external id', 'case id', 'matter id', 'file number', 'external_id'] },
]

export const IMPORT_SOURCES = [
  { value: 'clio', label: 'Clio' },
  { value: 'filevine', label: 'Filevine' },
  { value: 'needles', label: 'Needles' },
  { value: 'litify', label: 'Litify' },
  { value: 'spreadsheet', label: 'Spreadsheet / CSV' },
] as const

export const INCLUDE_OPTIONS = [
  { key: 'includeHistory', label: 'Negotiation history', desc: 'Prior offer and demand columns' },
  { key: 'includeTasks', label: 'Tasks & deadlines', desc: 'Next task and due date columns' },
  { key: 'includeMedical', label: 'Medical specials', desc: 'Billed, paid and future medical columns' },
] as const

/** File types the import endpoint reads: CSV, Excel and JSON. */
export const IMPORT_MIME_TYPES = [
  'text/csv',
  'text/comma-separated-values',
  'application/csv',
  'application/json',
  'text/plain',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The last segment of a dotted path: `case.incident_date` -> `incident_date`. */
const headerLeaf = (header: string) => header.slice(header.lastIndexOf('.') + 1)

/** Pre-fill the column mapping from header names, whole name first and then the leaf of a dotted one. */
export function guessMapping(headers: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const used = new Set<string>()
  for (const field of MAP_FIELDS) {
    const wanted = field.synonyms.map(norm)
    const match =
      headers.find((h) => !used.has(h) && wanted.includes(norm(h))) ??
      headers.find((h) => !used.has(h) && wanted.includes(norm(headerLeaf(h))))
    if (match) {
      out[field.key] = match
      used.add(match)
    }
  }
  return out
}

export type ImportInviteResult = { sent: number; noEmail: number; alreadyInvited: number; alreadyClaimed?: number; accountExists: number }

export type ImportCommitResult = {
  createdCount?: number
  assessmentIds?: string[]
  duplicateCount?: number
  skippedRows?: unknown[]
  secondMatterCount?: number
  invites?: ImportInviteResult | null
}

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many)

/** The one-paragraph confirmation the web shows after an import, worded the same. */
export function describeImportResult(data: ImportCommitResult, sourceLabel: string): string {
  const created = data.createdCount ?? data.assessmentIds?.length ?? 0
  const duplicates = data.duplicateCount ?? 0
  const skipped = data.skippedRows?.length ?? 0
  const second = data.secondMatterCount ?? 0
  const invites = data.invites ?? null
  return [
    created > 0 ? `Imported ${created} ${plural(created, 'case')} successfully from ${sourceLabel}.` : 'No new cases to import.',
    duplicates > 0 ? `${duplicates} already had an active case on file and ${duplicates === 1 ? 'was' : 'were'} not imported again.` : '',
    second > 0 ? `${second} ${second === 1 ? 'is' : 'are'} a returning client with a new date of loss, imported as separate matters.` : '',
    skipped > 0 ? `${skipped} skipped.` : '',
    invites ? `Invited ${invites.sent} ${plural(invites.sent, 'client')} to their portal.` : '',
    invites && invites.noEmail > 0 ? `${invites.noEmail} had no email address on file.` : '',
    invites && invites.alreadyInvited > 0 ? `${invites.alreadyInvited} already invited earlier.` : '',
    invites && invites.accountExists > 0
      ? `${invites.accountExists} ${plural(invites.accountExists, 'email')} already ${invites.accountExists === 1 ? 'exists' : 'exist'} on the platform; those clients can sign in instead.`
      : '',
  ]
    .filter(Boolean)
    .join(' ')
}
