/**
 * Strips claimant identity from a case the attorney has not yet accepted.
 *
 * The offer screen was already de-identified, but only in the browser: the
 * dashboard payload still carried the claimant's name, email and phone, so the
 * fee-gated contact details were one network-tab away. This runs on the server
 * so the unaccepted payload never contains them.
 *
 * The facts are rebuilt from an allowlist rather than scrubbed field by field:
 * a section added to the case later is withheld until someone decides it is
 * safe to show before acceptance.
 */

/** Statuses at which the attorney has accepted the case and may see who it is. */
export const CONTACT_REVEALED_STATUSES = new Set(['contacted', 'consulted', 'retained'])

/** The case sections an unaccepted offer may show. Everything else is withheld. */
const OFFER_FACT_SECTIONS = [
  'claimType',
  'venue',
  'incident',
  'injuries',
  'treatment',
  'damages',
  'liability',
  'insurance',
  'evidence',
  'caseTaxonomy',
  'caseSubtype',
  'incidentTags',
  'taxonomyPath',
  'caseTypeValidation',
  'medicalProfile',
  'medical_expenses',
  'medicalExpenses',
] as const

/** Claimant context that describes the claim, not the person. */
const OFFER_CONTEXT_KEYS = [
  'employmentType',
  'primaryIncomeSource',
  'dependents',
  'representationStage',
  'attorneyStatus',
  'litigationIntent',
  'settlementOffer',
  'acceptedSettlement',
  'painLifestyleImpact',
] as const

const OFFER_VENUE_KEYS = ['state', 'county'] as const

/** Identity keys withheld wherever they appear inside an allowed section. */
const IDENTITY_KEYS = new Set(
  [
    'firstName', 'lastName', 'fullName', 'middleName', 'name', 'email', 'phone', 'phoneNumber', 'mobile',
    'address', 'street', 'streetAddress', 'addressLine1', 'addressLine2', 'zip', 'zipCode', 'postalCode',
    'dob', 'dateOfBirth', 'birthDate', 'ssn', 'driverLicense', 'licensePlate', 'vin',
    'claimNumber', 'claim_number', 'policyNumber', 'policy_number', 'memberId', 'member_id',
    'insuredParty', 'insured_party', 'policyHolder', 'policyholder', 'witnesses', 'parties',
  ].map((key) => key.toLowerCase())
)

/**
 * What an unaccepted offer may show of each related row. Everything else on the
 * row is withheld: OCR text, summaries, storage paths and download URLs, EXIF
 * and location data, and the prediction's input snapshot, which is a copy of
 * the full facts.
 */
const OFFER_EVIDENCE_KEYS = [
  'id', 'assessmentId', 'category', 'subcategory', 'mimetype', 'size', 'dataType', 'processingStatus',
  'aiClassification', 'relevanceScore', 'isHIPAA', 'isVerified', 'uploadMethod', 'captureDate', 'createdAt', 'updatedAt',
] as const
const OFFER_FILE_KEYS = ['id', 'assessmentId', 'mimetype', 'size', 'status', 'createdAt', 'updatedAt'] as const
const OFFER_PREDICTION_KEYS = ['id', 'assessmentId', 'modelVersion', 'viability', 'bands', 'assessmentRevision', 'createdAt'] as const

function pick(row: Record<string, any>, keys: readonly string[]): Record<string, any> {
  return Object.fromEntries(keys.filter((key) => key in row).map((key) => [key, row[key]]))
}

/** Any other key naming a person or a way to reach one (`adjusterName`, `witnessPhone`, ...). */
const IDENTITY_SUFFIX_RE = /(name|email|phone|address)$/i

/** Sections where an organisation (provider, carrier, facility) may be named. */
const ORGANISATION_NAME_SECTIONS = new Set(['treatment', 'insurance', 'medicalProfile'])
const ORGANISATION_NAME_KEYS = new Set(['name', 'carriername', 'providername', 'facilityname', 'insurername'])

const EMAIL_RE = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g
const PHONE_RE = /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g
const STREET_RE =
  /\b\d{1,6}\s+(?:[A-Z][\w'-]*\s+){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place|Hwy|Highway|Pkwy|Parkway|Cir|Circle|Ter|Terrace)\b\.?/g

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function parseFacts(raw: unknown): Record<string, any> {
  if (typeof raw !== 'string') return { ...((raw as Record<string, any>) || {}) }
  try {
    return JSON.parse(raw) || {}
  } catch {
    return {}
  }
}

function claimantNames(assessment: Record<string, any>, facts: Record<string, any>): string[] {
  const context = facts.plaintiffContext || {}
  const contact = facts.intakeData?.contact || {}
  return [
    assessment.user?.firstName,
    assessment.user?.lastName,
    context.firstName,
    context.lastName,
    contact.firstName,
    contact.lastName,
  ]
    .map((n) => String(n || '').trim())
    .filter((n) => n.length >= 2)
}

/**
 * Other people recorded on the case (parties, witnesses, adjusters). Their fields
 * are withheld, but the narrative often names them too, so the names and each
 * word of them are redacted from free text as well.
 */
const PERSON_LIST_KEYS = new Set(['parties', 'witnesses', 'passengers', 'defendants'])
const PERSON_NAME_KEY_RE =
  /^(witness|adjuster|driver|insured|passenger|owner|defendant|plaintiff|claimant|contact|person|party|other|policyholder|employer|supervisor)\w*name$/i

function otherPersonNames(facts: Record<string, any>): string[] {
  const found: string[] = []
  const walk = (value: unknown, key: string, inPersonList: boolean) => {
    if (typeof value === 'string') {
      const lower = key.toLowerCase()
      const nameKey = lower === 'name' || lower === 'fullname' || lower === 'firstname' || lower === 'lastname'
      if ((inPersonList && (nameKey || PERSON_LIST_KEYS.has(lower))) || PERSON_NAME_KEY_RE.test(key)) found.push(value)
      return
    }
    if (Array.isArray(value)) return value.forEach((item) => walk(item, key, inPersonList || PERSON_LIST_KEYS.has(key.toLowerCase())))
    if (!value || typeof value !== 'object') return
    for (const [inner, v] of Object.entries(value)) walk(v, inner, inPersonList)
  }
  for (const section of OFFER_FACT_SECTIONS) walk(facts[section], section, false)
  return found.map((n) => n.trim()).filter((n) => n.length >= 2)
}

function scrubberFor(names: string[], others: string[] = []) {
  const byLength = (a: string, b: string) => b.length - a.length
  const pattern = (value: string, flags: string) => new RegExp(`(?<![A-Za-z])${escapeRegExp(value)}(?![A-Za-z])`, flags)
  // Another person's name ("Will Park") is only redacted where capitalised, whole or word by
  // word, so ordinary words in the story ("I will park") survive.
  const capitalise = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)
  const words = others
    .flatMap((name) => name.split(/[\s,]+/))
    .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''))
    .filter((w) => w.length >= 3)
  const otherForms = [...new Set([...others, ...words].map((n) => n.split(' ').map(capitalise).join(' ')))]
  const replacements: Array<[RegExp, string]> = [
    ...[...names].sort(byLength).map((n): [RegExp, string] => [pattern(n, 'gi'), '[Client]']),
    ...otherForms.sort(byLength).map((n): [RegExp, string] => [pattern(n, 'g'), '[Name]']),
  ]
  return <V>(text: V): V => {
    if (typeof text !== 'string' || !text) return text
    let out: string = text.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]').replace(STREET_RE, '[address]')
    for (const [re, label] of replacements) out = out.replace(re, label)
    return out as V
  }
}

/** Scrubs the claimant's name, email and phone from text shown with an unaccepted offer (file names, labels). */
export function offerTextScrubber(assessment: Record<string, any>) {
  const facts = parseFacts(assessment.facts)
  return scrubberFor(claimantNames(assessment, facts), otherPersonNames(facts))
}

export function deidentifyAssessmentForOffer<T extends Record<string, any>>(assessment: T): T {
  const factsIsString = typeof assessment.facts === 'string'
  const source = parseFacts(assessment.facts)
  const scrub = scrubberFor(claimantNames(assessment, source), otherPersonNames(source))

  const clean = (value: unknown, section: string): unknown => {
    if (typeof value === 'string') return scrub(value)
    if (Array.isArray(value)) return value.map((item) => clean(item, section))
    if (!value || typeof value !== 'object') return value
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      const lower = key.toLowerCase()
      const organisation = ORGANISATION_NAME_SECTIONS.has(section) && ORGANISATION_NAME_KEYS.has(lower)
      if (!organisation && (IDENTITY_KEYS.has(lower) || IDENTITY_SUFFIX_RE.test(key))) continue
      out[key] = clean(inner, section)
    }
    return out
  }

  const facts: Record<string, any> = {}
  for (const section of OFFER_FACT_SECTIONS) {
    if (source[section] !== undefined) facts[section] = clean(source[section], section)
  }
  if (source.venue && typeof source.venue === 'object') {
    facts.venue = Object.fromEntries(OFFER_VENUE_KEYS.filter((key) => key in source.venue).map((key) => [key, source.venue[key]]))
  }
  if (source.plaintiffContext && typeof source.plaintiffContext === 'object') {
    facts.plaintiffContext = Object.fromEntries(
      OFFER_CONTEXT_KEYS.filter((key) => key in source.plaintiffContext).map((key) => [key, clean(source.plaintiffContext[key], 'plaintiffContext')])
    )
  }

  const rows = (value: unknown, keys: readonly string[], named: boolean) =>
    Array.isArray(value)
      ? value.map((row) => {
          if (!row || typeof row !== 'object') return row
          const kept = pick(row, keys)
          return named && typeof row.originalName === 'string' ? { ...kept, originalName: scrub(row.originalName) } : kept
        })
      : value

  return {
    ...assessment,
    ...(assessment.caseName !== undefined ? { caseName: scrub(assessment.caseName) } : {}),
    ...(assessment.user !== undefined ? { user: assessment.user ? { id: assessment.user.id } : assessment.user } : {}),
    ...(assessment.facts !== undefined ? { facts: factsIsString ? JSON.stringify(facts) : facts } : {}),
    ...(assessment.evidenceFiles !== undefined ? { evidenceFiles: rows(assessment.evidenceFiles, OFFER_EVIDENCE_KEYS, true) } : {}),
    ...(assessment.files !== undefined ? { files: rows(assessment.files, OFFER_FILE_KEYS, true) } : {}),
    ...(assessment.predictions !== undefined
      ? {
          predictions: Array.isArray(assessment.predictions)
            ? assessment.predictions.map((p: any) =>
                p && typeof p === 'object' ? { ...pick(p, OFFER_PREDICTION_KEYS), ...('explain' in p ? { explain: scrub(p.explain) } : {}) } : p,
              )
            : assessment.predictions,
        }
      : {}),
    ...(typeof assessment.chatgptAnalysis === 'string' ? { chatgptAnalysis: scrub(assessment.chatgptAnalysis) } : {}),
  }
}
