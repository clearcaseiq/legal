import { formatClaimType } from './formatLead'

/**
 * Mirrors app/src/features/attorney/attorneyProfileModel.ts. Both clients write
 * `PUT /v1/attorney-profile/profile`, and the API treats an absent field as
 * "leave unchanged", so the payload must stay field-for-field identical or a
 * save from one client quietly keeps the other's stale arrays.
 */

export type Jurisdiction = { state: string; counties: string[]; cities: string[] }
export type FirmLocation = { address?: string; city?: string; state?: string; zip?: string; phone?: string }
/** `dayOfWeek` matches Date#getDay (0 = Sunday), which routing compares against. */
export type IntakeWindow = { dayOfWeek: number; startTime: number; endTime: number }
/** `'24/7'` means unrestricted; an empty array means no open window at all. */
export type IntakeHours = '24/7' | IntakeWindow[]

export type AttorneyProfileModel = {
  id: string
  bio: string
  photoUrl: string | null
  specialties: string[]
  languages: string[]
  languageProficiency: Record<string, string>
  jurisdictions: Jurisdiction[]
  firmName: string | null
  firmLocations: FirmLocation[]
  intakeHours: IntakeHours
  minInjurySeverity: number | null
  excludedCaseTypes: string[]
  minDamagesRange: number | null
  maxDamagesRange: number | null
  maxCasesPerWeek: number | null
  maxCasesPerMonth: number | null
  pricingModel: string | null
  paymentModel: string | null
  subscriptionTier: string | null
  responseTimeHours: number
  licenseState: string | null
  licenseVerified: boolean
  emailVerified: boolean
  yearsExperience: number
  yearsPiExperience: number
  totalCases: number
  totalSettlements: number
  averageSettlement: number
  successRate: number
  verifiedVerdicts: any[]
  totalReviews: number
  averageRating: number
  lawFirmId: string | null
  attorney?: { name?: string | null; email?: string | null; [key: string]: unknown }
}

export const ATTORNEY_CASE_TYPES = [
  'vehicle',
  'slip_fall',
  'workplace',
  'medmal',
  'dog_bite',
  'product',
  'assault',
  'toxic',
  'nursing_home_abuse',
  'wrongful_death',
  'high_severity_surgery',
  'other',
].map((value) => ({ value, label: formatClaimType(value) }))

/** Legacy claim-type slugs (`auto`, `slip_and_fall`) mapped onto the intake slug they mean. */
export function toAttorneyCaseType(value: string): string {
  const label = formatClaimType(value)
  return ATTORNEY_CASE_TYPES.find((t) => t.label === label)?.value ?? value
}

/** Must match PROFICIENCY_LEVELS in api/src/routes/attorney-profile.ts; the API drops anything else. */
export const PROFICIENCY_OPTIONS = [
  { value: 'native', label: 'Native' },
  { value: 'professional', label: 'Professional' },
  { value: 'conversational', label: 'Conversational' },
  { value: 'basic', label: 'Basic' },
]

export const NEGOTIATION_STYLES = [
  { value: 'assertive', label: 'Assertive' },
  { value: 'collaborative', label: 'Collaborative' },
  { value: 'data-driven', label: 'Data-driven' },
  { value: 'relationship-led', label: 'Relationship-led' },
  { value: 'aggressive', label: 'Aggressive' },
]

export const RISK_TOLERANCES = [
  { value: 'low', label: 'Low (protect downside)' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'high', label: 'High (maximize upside)' },
]

function parseArray(value: unknown): any[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseRecord(value: unknown): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, string>
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function parseStrings(value: unknown): string[] {
  return parseArray(value)
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function parseIntakeHours(value: unknown): IntakeHours {
  if (!value || value === '24/7') return '24/7'
  return parseArray(value)
    .filter((w) => w && typeof w === 'object' && Number.isFinite(Number(w.dayOfWeek)))
    .map((w) => ({ dayOfWeek: Number(w.dayOfWeek), startTime: Number(w.startTime ?? 9), endTime: Number(w.endTime ?? 17) }))
}

export function normalizeAttorneyProfile(raw: any): AttorneyProfileModel {
  // The profile's own `specialties` defaults to "[]"; registration choices live on the attorney.
  const profileSpecialties = parseStrings(raw?.specialties)
  const specialties = profileSpecialties.length ? profileSpecialties : parseStrings(raw?.attorney?.specialties)
  const languages = parseStrings(raw?.languages)
  const totalCases = Number(raw?.totalCases || 0)
  const totalSettlements = Number(raw?.totalSettlements || 0)
  return {
    id: raw?.id || raw?.attorneyId || 'profile',
    bio: raw?.bio || raw?.attorney?.profile || '',
    photoUrl: raw?.photoUrl || null,
    specialties: specialties.length ? specialties : ['Personal Injury'],
    languages: languages.length ? languages : ['English'],
    languageProficiency: parseRecord(raw?.languageProficiency),
    jurisdictions: parseArray(raw?.jurisdictions)
      .filter((e) => e && typeof e === 'object' && e.state)
      .map((e) => ({ state: String(e.state), counties: parseStrings(e.counties), cities: parseStrings(e.cities) })),
    firmName: raw?.firmName || null,
    firmLocations: parseArray(raw?.firmLocations).filter((l) => l && typeof l === 'object'),
    intakeHours: parseIntakeHours(raw?.intakeHours),
    minInjurySeverity: parseNullableNumber(raw?.minInjurySeverity),
    excludedCaseTypes: parseStrings(raw?.excludedCaseTypes),
    minDamagesRange: parseNullableNumber(raw?.minDamagesRange),
    maxDamagesRange: parseNullableNumber(raw?.maxDamagesRange),
    maxCasesPerWeek: parseNullableNumber(raw?.maxCasesPerWeek),
    maxCasesPerMonth: parseNullableNumber(raw?.maxCasesPerMonth),
    pricingModel: raw?.pricingModel || null,
    paymentModel: raw?.paymentModel || null,
    subscriptionTier: raw?.subscriptionTier || null,
    responseTimeHours: Number(raw?.responseTimeHours ?? raw?.attorney?.responseTimeHours ?? 24),
    licenseState: raw?.licenseState || raw?.attorney?.barState || null,
    licenseVerified: Boolean(raw?.licenseVerified),
    emailVerified: Boolean(raw?.emailVerified),
    yearsExperience: Number(raw?.yearsExperience || 0),
    yearsPiExperience: Number(raw?.yearsPiExperience || 0),
    totalCases,
    totalSettlements,
    averageSettlement: Number(raw?.averageSettlement || (totalCases > 0 ? totalSettlements / totalCases : 0)),
    successRate: Number(raw?.successRate || 0),
    verifiedVerdicts: parseArray(raw?.verifiedVerdicts),
    totalReviews: Number(raw?.totalReviews || raw?.attorney?.totalReviews || 0),
    averageRating: Number(raw?.averageRating || raw?.attorney?.averageRating || 0),
    lawFirmId: raw?.lawFirmId || raw?.lawFirm?.id || raw?.attorney?.lawFirmId || raw?.attorney?.lawFirm?.id || null,
    attorney: raw?.attorney,
  }
}

export function toProfileUpdatePayload(model: AttorneyProfileModel): Record<string, unknown> {
  return {
    name: model.attorney?.name || undefined,
    bio: model.bio || null,
    photoUrl: model.photoUrl,
    specialties: model.specialties,
    languages: model.languages.map((l) => l.trim()).filter(Boolean),
    languageProficiency: model.languageProficiency,
    jurisdictions: model.jurisdictions,
    firmName: model.firmName,
    firmLocations: model.firmLocations,
    intakeHours: model.intakeHours,
    minInjurySeverity: model.minInjurySeverity,
    excludedCaseTypes: model.excludedCaseTypes,
    minDamagesRange: model.minDamagesRange,
    maxDamagesRange: model.maxDamagesRange,
    maxCasesPerWeek: model.maxCasesPerWeek,
    maxCasesPerMonth: model.maxCasesPerMonth,
    pricingModel: model.pricingModel,
    paymentModel: model.paymentModel,
    subscriptionTier: model.subscriptionTier,
    responseTimeHours: Number(model.responseTimeHours) || 24,
    yearsExperience: model.yearsExperience,
    yearsPiExperience: model.yearsPiExperience,
    totalCases: model.totalCases,
    totalSettlements: model.totalSettlements,
    averageSettlement: model.averageSettlement,
    successRate: model.successRate,
  }
}

type Performance = {
  leadMetrics?: { totalLeads?: number; conversionRate?: number }
  financialMetrics?: { feesCollectedFromPayments?: number; averageFee?: number }
  reviews?: { totalReviews?: number; averageRating?: number }
} | null

/** Performance overrides cached profile counters, which can lag. */
export function applyPerformance(model: AttorneyProfileModel, perf: Performance): AttorneyProfileModel {
  if (!perf) return model
  const next = { ...model }
  if (perf.reviews) {
    next.totalReviews = Number(perf.reviews.totalReviews ?? next.totalReviews)
    next.averageRating = Number(perf.reviews.averageRating ?? next.averageRating)
  }
  if (perf.leadMetrics) {
    next.totalCases = Number(perf.leadMetrics.totalLeads ?? next.totalCases)
    next.successRate = Number(perf.leadMetrics.conversionRate ?? next.successRate)
  }
  if (perf.financialMetrics) {
    next.totalSettlements = Number(perf.financialMetrics.feesCollectedFromPayments ?? next.totalSettlements)
    next.averageSettlement = Number(perf.financialMetrics.averageFee ?? next.averageSettlement)
  }
  return next
}

/** Same four items as app/src/lib/profileStrength.ts so both clients show one percentage. */
export function computeProfileStrength(input: { photoUrl?: string | null; bio?: string | null; languages?: string[]; totalSettlements?: number }) {
  const items = [
    { label: 'Headshot', done: Boolean(input.photoUrl) },
    { label: 'Practice Description', done: Boolean(String(input.bio || '').trim()) },
    { label: 'Spanish Language', done: (input.languages || []).some((l) => String(l || '').toLowerCase().includes('spanish')) },
    { label: 'Settlement History', done: Number(input.totalSettlements || 0) > 0 },
  ]
  const done = items.filter((i) => i.done).length
  return { items, percent: Math.round((done / items.length) * 100), missing: items.filter((i) => !i.done) }
}

/** The ticked set is what the attorney accepts; routing filters on the complement. */
export function acceptedCaseTypes(specialties: string[], excluded: string[]): string[] {
  return specialties.filter((v) => !excluded.includes(v))
}

export function toggleAcceptedCaseType(accepted: string[], caseType: string): { specialties: string[]; excludedCaseTypes: string[] } {
  const next = accepted.includes(caseType) ? accepted.filter((v) => v !== caseType) : [...accepted, caseType]
  return {
    specialties: next,
    excludedCaseTypes: ATTORNEY_CASE_TYPES.map((t) => t.value).filter((v) => !next.includes(v)),
  }
}

/** Switching off 24/7 seeds Mon–Fri 9–5: an empty list reads to routing as never open. */
export function defaultIntakeWindows(): IntakeWindow[] {
  return [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startTime: 9, endTime: 17 }))
}

export function toggleIntakeDay(windows: IntakeWindow[], dayOfWeek: number): IntakeWindow[] {
  return windows.some((w) => w.dayOfWeek === dayOfWeek)
    ? windows.filter((w) => w.dayOfWeek !== dayOfWeek)
    : [...windows, { dayOfWeek, startTime: 9, endTime: 17 }].sort((a, b) => a.dayOfWeek - b.dayOfWeek)
}

export function responseBadge(hours: number): string {
  if (hours <= 2) return 'Fast responder'
  if (hours <= 8) return 'Same-day replies'
  if (hours <= 24) return 'Replies within 24h'
  return 'Replies within a few days'
}

export function responseRoutingNote(hours: number): { level: 'danger' | 'warning'; text: string } | null {
  if (hours > 48) return { level: 'danger', text: 'At more than 48 hours, no new cases will be routed to you.' }
  if (hours > 24) return { level: 'warning', text: 'At more than 24 hours, you will not receive high-priority cases.' }
  return null
}

/** Parse a bounded numeric field; blank means "no limit". */
export function boundedNumber(text: string, min: number, max: number, integer = true): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const n = integer ? parseInt(trimmed, 10) : parseFloat(trimmed)
  if (!Number.isFinite(n)) return null
  return Math.min(max, Math.max(min, n))
}

/** Whole-dollar USD, e.g. $12,500. */
export function formatCurrency(amount: number): string {
  const n = Math.round(Number(amount) || 0)
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US')}`
}

export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** Whole numbers without ".0", one decimal otherwise — matches the web's Performance tab. */
export function formatPercentage(value: number): string {
  const rounded = Math.round((Number(value) || 0) * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`
}

type DocumentCheck = { licenseNumber: string; state: string; verified: boolean; status: string | null; recordName: string | null; nameMatch: string }

/**
 * The four upload outcomes need different actions (type the number vs correct
 * it), so they are worded separately — same copy as LicenseUploadResult on web.
 */
export function licenseUploadOutcome(check: DocumentCheck | null | undefined): { tone: 'info' | 'success' | 'warning'; title: string; body: string } {
  if (!check) {
    return {
      tone: 'info',
      title: 'Document saved',
      body: 'We could not read a bar number from it, so your license is not verified yet. Enter your bar number and licensing state above and we will check it against the State Bar straight away.',
    }
  }
  if (check.verified) {
    return {
      tone: 'success',
      title: 'License verified',
      body: `We read bar number ${check.licenseNumber} from your document and the ${check.state} State Bar shows an active license${check.recordName ? ` for ${check.recordName}` : ''}.`,
    }
  }
  if (check.nameMatch === 'mismatch') {
    return {
      tone: 'warning',
      title: 'This license is under a different name',
      body: `Bar number ${check.licenseNumber} is listed to ${check.recordName}, which does not match the name on your account. Your document is saved, but we cannot verify your license from it. Correct the bar number above if it is wrong.`,
    }
  }
  return {
    tone: 'warning',
    title: 'We could not verify that license',
    body: `${
      check.status
        ? `The ${check.state} State Bar lists bar number ${check.licenseNumber} as ${check.status}, so it does not qualify for a verified badge.`
        : `The ${check.state} State Bar has no active record for bar number ${check.licenseNumber}, which we read from your document.`
    } Your document is saved. Check the number above and try again if it is wrong.`,
  }
}

/** Same rules as app/src/lib/phone.ts (and the API): NANP 10/11 digits, or +E.164. Blank passes. */
export function phoneError(phone: string | undefined): string | null {
  const raw = String(phone ?? '').trim()
  if (!raw) return null
  const digits = raw.replace(/\D/g, '')
  const nanp = /^[2-9]\d{9}$/
  if (digits.length === 10 && nanp.test(digits)) return null
  if (digits.length === 11 && digits.startsWith('1') && nanp.test(digits.slice(1))) return null
  if (raw.startsWith('+') && digits.length >= 8 && digits.length <= 15) return null
  return 'Enter a valid phone number (e.g. (555) 555-0100).'
}
