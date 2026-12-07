/**
 * Option lists and payload builders for the mobile Claim editors. The values,
 * labels and payload shapes match the web panels in app/src/features/casework
 * (LiabilityPanel, LiabilityLists, DamagesPanel, MedicalTimelinePanel,
 * InsurancePanel) so both clients write the same records.
 */
import type {
  DamageItem,
  InsurancePolicy,
  LiabilityDefendant,
  LiabilityEvidenceItem,
  LiabilityRecord,
  MedicalTimeline,
} from './api'

export type FormOption = { value: string; label: string }
export type FormValues = Record<string, string | boolean>

// ---- value helpers ------------------------------------------------------------

/** "" → null, otherwise a finite number ("$1,200" → 1200; junk → null). */
export function numOrNull(value: string | boolean | undefined): number | null {
  const text = String(value ?? '').replace(/[$,%\s]/g, '')
  if (!text) return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/** Trimmed text, or null when empty. */
export function textOrNull(value: string | boolean | undefined): string | null {
  const text = String(value ?? '').trim()
  return text ? text : null
}

function str(value: unknown): string {
  return value == null ? '' : String(value)
}

/** A date-only API value ("2026-03-01" or an ISO timestamp) as a YYYY-MM-DD key. */
export function toDateField(value?: string | null): string {
  if (!value) return ''
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value)
  return m ? m[1] : ''
}

function isPct(value: string | boolean | undefined): boolean {
  const n = numOrNull(value)
  return n == null || (n >= 0 && n <= 100)
}

function isAmount(value: string | boolean | undefined): boolean {
  const text = String(value ?? '').trim()
  if (!text) return true
  const n = numOrNull(text)
  return n != null && n >= 0
}

export function labelFor(options: FormOption[], value?: string | null): string {
  return options.find((o) => o.value === value)?.label ?? (value ? value.replace(/_/g, ' ') : '—')
}

// ---- liability ----------------------------------------------------------------

export const FAULT_POSTURES: FormOption[] = [
  { value: 'admitted', label: 'Fault admitted' },
  { value: 'clear', label: 'Clear' },
  { value: 'shared', label: 'Shared fault' },
  { value: 'disputed', label: 'Disputed' },
  { value: 'denied', label: 'Denied' },
]

export const CITATION_TARGETS: FormOption[] = [
  { value: 'none', label: 'None issued' },
  { value: 'defendant', label: 'Defendant' },
  { value: 'plaintiff', label: 'Plaintiff' },
  { value: 'both', label: 'Both' },
]

export function liabilityInitial(l: LiabilityRecord | null): FormValues {
  return {
    faultPosture: l?.faultPosture ?? 'disputed',
    defendantFaultPct: str(l?.defendantFaultPct ?? ''),
    comparativeNegPct: str(l?.comparativeNegPct ?? ''),
    citationIssuedTo: l?.citationIssuedTo ?? 'none',
    faultTheory: l?.faultTheory ?? '',
    notes: l?.notes ?? '',
    strengthOverride: str(l?.strengthOverride ?? ''),
  }
}

export function validateLiability(v: FormValues): string | null {
  if (!isPct(v.defendantFaultPct) || !isPct(v.comparativeNegPct)) return 'Fault percentages must be between 0 and 100.'
  if (!isPct(v.strengthOverride)) return 'Strength override must be between 0 and 100.'
  return null
}

export function liabilityPayload(v: FormValues) {
  return {
    faultPosture: String(v.faultPosture),
    defendantFaultPct: numOrNull(v.defendantFaultPct) ?? 0,
    comparativeNegPct: numOrNull(v.comparativeNegPct) ?? 0,
    citationIssuedTo: String(v.citationIssuedTo || 'none'),
    faultTheory: textOrNull(v.faultTheory),
    notes: textOrNull(v.notes),
    strengthOverride: numOrNull(v.strengthOverride),
  }
}

export const DEFENDANT_ROLES: FormOption[] = [
  { value: 'driver', label: 'Driver' },
  { value: 'vehicle_owner', label: 'Vehicle owner' },
  { value: 'employer', label: 'Employer' },
  { value: 'property_owner', label: 'Property owner' },
  { value: 'other', label: 'Other' },
]

export function defendantInitial(d?: LiabilityDefendant): FormValues {
  return {
    name: d?.name ?? '',
    role: d?.role ?? 'driver',
    faultPct: d?.faultPct == null ? '' : String(d.faultPct),
    insurerName: d?.insurerName ?? '',
    address: d?.address ?? '',
    phone: d?.phone ?? '',
    email: d?.email ?? '',
    counselName: d?.counselName ?? '',
    counselFirm: d?.counselFirm ?? '',
    counselPhone: d?.counselPhone ?? '',
    counselEmail: d?.counselEmail ?? '',
  }
}

export function validateDefendant(v: FormValues): string | null {
  if (!String(v.name ?? '').trim()) return 'Enter the defendant’s name.'
  if (!isPct(v.faultPct)) return 'Fault must be between 0 and 100.'
  return null
}

/**
 * A defendant linked to a policy on the web keeps that link; the typed insurer
 * name is only sent when there is no linked policy, as the web form does.
 */
export function defendantPayload(v: FormValues, existing?: LiabilityDefendant) {
  const linked = Boolean(existing?.insuranceDetailId)
  return {
    name: String(v.name).trim(),
    role: String(v.role),
    faultPct: numOrNull(v.faultPct),
    ...(linked ? {} : { insurerName: String(v.insurerName ?? '').trim() }),
    address: String(v.address ?? '').trim(),
    phone: String(v.phone ?? '').trim(),
    email: String(v.email ?? '').trim(),
    counselName: String(v.counselName ?? '').trim(),
    counselFirm: String(v.counselFirm ?? '').trim(),
    counselPhone: String(v.counselPhone ?? '').trim(),
    counselEmail: String(v.counselEmail ?? '').trim(),
  }
}

export const EVIDENCE_TYPES: FormOption[] = [
  { value: 'police_report', label: 'Police report' },
  { value: 'photos', label: 'Scene / damage photos' },
  { value: 'video', label: 'Video (dashcam / surveillance)' },
  { value: 'witness_statement', label: 'Witness statement' },
  { value: 'expert_report', label: 'Expert / reconstruction report' },
  { value: 'other', label: 'Other' },
]

export const EVIDENCE_STATUSES: FormOption[] = [
  { value: 'needed', label: 'Needed' },
  { value: 'requested', label: 'Requested' },
  { value: 'received', label: 'Received' },
]

export const MAX_DEMAND_EXCERPT = 600

export function evidenceInitial(e?: LiabilityEvidenceItem): FormValues {
  return {
    type: e?.type ?? 'police_report',
    status: e?.status ?? 'needed',
    referenceNumber: e?.referenceNumber ?? '',
    date: toDateField(e?.date),
    description: e?.description ?? '',
    witnessName: e?.witnessName ?? '',
    summary: e?.summary ?? '',
    demandExcerpt: e?.demandExcerpt ?? '',
  }
}

export function validateEvidence(v: FormValues): string | null {
  if (String(v.demandExcerpt ?? '').length > MAX_DEMAND_EXCERPT) return `Keep the demand excerpt under ${MAX_DEMAND_EXCERPT} characters.`
  return null
}

export function evidencePayload(v: FormValues) {
  const witness = v.type === 'witness_statement'
  return {
    type: String(v.type),
    status: String(v.status),
    referenceNumber: String(v.referenceNumber ?? '').trim(),
    date: String(v.date ?? ''),
    description: String(v.description ?? '').trim(),
    witnessName: witness ? String(v.witnessName ?? '').trim() : '',
    summary: witness ? String(v.summary ?? '').trim() : '',
    demandExcerpt: witness ? String(v.demandExcerpt ?? '').trim() : '',
  }
}

// ---- damages ------------------------------------------------------------------

export const DAMAGE_CATEGORIES: FormOption[] = [
  { value: 'medical', label: 'Medical bill' },
  { value: 'future_medical', label: 'Future medical' },
  { value: 'lost_wages', label: 'Lost wages' },
  { value: 'lost_earning_capacity', label: 'Lost earning capacity' },
  { value: 'property_damage', label: 'Property damage' },
  { value: 'out_of_pocket', label: 'Out-of-pocket' },
  { value: 'future_cost', label: 'Future cost' },
  { value: 'other', label: 'Other' },
]

export const BILLING_STATUSES: FormOption[] = [
  { value: '', label: '—' },
  { value: 'billed', label: 'Billed' },
  { value: 'paid', label: 'Paid' },
  { value: 'outstanding', label: 'Outstanding' },
  { value: 'reduced', label: 'Reduced' },
  { value: 'written_off', label: 'Written off' },
]

export const PAYERS: FormOption[] = [
  { value: '', label: '—' },
  { value: 'health_insurance', label: 'Health insurance' },
  { value: 'medpay', label: 'MedPay' },
  { value: 'medicare', label: 'Medicare' },
  { value: 'medicaid', label: 'Medicaid / Medi-Cal' },
  { value: 'patient', label: 'Client (self-pay)' },
  { value: 'lien', label: 'Treated on lien' },
  { value: 'other', label: 'Other' },
]

export const isMedicalCategory = (category: unknown) => category === 'medical'

export function damageInitial(item?: DamageItem): FormValues {
  return {
    category: item?.category ?? 'medical',
    description: item?.description ?? '',
    provider: item?.provider ?? '',
    amount: str(item?.amount ?? ''),
    billingStatus: item?.billingStatus ?? '',
    paidAmount: str(item?.paidAmount ?? ''),
    adjustedAmount: str(item?.adjustedAmount ?? ''),
    payer: item?.payer ?? '',
    reason: '',
  }
}

export function validateDamage(v: FormValues): string | null {
  const amount = numOrNull(v.amount)
  if (amount == null || amount < 0) return 'Enter the amount.'
  if (!isAmount(v.paidAmount) || !isAmount(v.adjustedAmount)) return 'Paid and adjusted amounts must be positive numbers.'
  if (isMedicalCategory(v.category)) {
    const paid = numOrNull(v.paidAmount) ?? 0
    const adjusted = numOrNull(v.adjustedAmount) ?? 0
    if (paid + adjusted > amount + 0.005) return 'Paid plus adjusted can’t be more than the billed amount.'
  }
  return null
}

export function damagePayload(v: FormValues, editing: boolean) {
  const medical = isMedicalCategory(v.category)
  const reason = String(v.reason ?? '').trim()
  return {
    category: String(v.category),
    description: String(v.description ?? '').trim(),
    amount: numOrNull(v.amount) ?? 0,
    billingStatus: medical ? textOrNull(v.billingStatus) : null,
    provider: textOrNull(v.provider),
    ...(medical
      ? { paidAmount: numOrNull(v.paidAmount), adjustedAmount: numOrNull(v.adjustedAmount), payer: textOrNull(v.payer) }
      : {}),
    ...(editing && reason ? { reason } : {}),
  }
}

// ---- medical timeline ---------------------------------------------------------

export const VISIT_TYPES: FormOption[] = [
  { value: 'initial_eval', label: 'Initial eval' },
  { value: 'follow_up', label: 'Follow-up' },
  { value: 'procedure', label: 'Procedure' },
  { value: 'surgery', label: 'Surgery' },
  { value: 'imaging', label: 'Imaging' },
  { value: 'therapy', label: 'Therapy (PT/chiro)' },
  { value: 'er', label: 'ER / urgent care' },
  { value: 'other', label: 'Other' },
]

export const ENTRY_STATUSES: FormOption[] = [
  { value: 'ongoing', label: 'Ongoing' },
  { value: 'completed', label: 'Completed' },
  { value: 'discharged', label: 'Discharged' },
  { value: 'referred_out', label: 'Referred out' },
  { value: 'no_show', label: 'No-show' },
]

export const TREATMENT_STATUSES: FormOption[] = [
  { value: 'treating', label: 'Actively treating' },
  { value: 'completed', label: 'Treatment complete' },
  { value: 'mmi', label: 'At MMI' },
  { value: 'discharged', label: 'Discharged' },
  { value: 'unknown', label: 'Unknown' },
]

type MedicalEntry = MedicalTimeline['entries'][number]

export function medicalEntryInitial(e?: MedicalEntry): FormValues {
  return {
    provider: e?.provider ?? '',
    specialty: e?.specialty ?? '',
    visitType: e?.visitType ?? 'follow_up',
    startDate: toDateField(e?.startDate),
    endDate: toDateField(e?.endDate),
    status: e?.status ?? 'completed',
    diagnosis: e?.diagnosis ?? '',
    billedAmount: str(e?.billedAmount ?? ''),
    isFuture: e?.isFuture ?? false,
  }
}

export function validateMedicalEntry(v: FormValues): string | null {
  if (!String(v.provider ?? '').trim()) return 'Enter the provider.'
  if (!isAmount(v.billedAmount)) return 'Billed amount must be a positive number.'
  if (v.startDate && v.endDate && String(v.endDate) < String(v.startDate)) return 'The end date is before the start date.'
  return null
}

export function medicalEntryPayload(v: FormValues) {
  return {
    provider: String(v.provider).trim(),
    specialty: String(v.specialty ?? '').trim(),
    visitType: String(v.visitType),
    startDate: String(v.startDate ?? ''),
    endDate: String(v.endDate ?? ''),
    status: String(v.status),
    diagnosis: String(v.diagnosis ?? '').trim(),
    billedAmount: numOrNull(v.billedAmount),
    isFuture: Boolean(v.isFuture),
  }
}

export function medicalStatusInitial(s?: MedicalTimeline['status'] & { futureCostEstimate?: number | null }): FormValues {
  return {
    treatmentStatus: s?.treatmentStatus ?? 'unknown',
    mmi: s?.mmi ?? false,
    mmiDate: toDateField(s?.mmiDate),
    futureTreatment: s?.futureTreatment ?? '',
    futureCostEstimate: str(s?.futureCostEstimate ?? ''),
  }
}

export function validateMedicalStatus(v: FormValues): string | null {
  return isAmount(v.futureCostEstimate) ? null : 'Future cost must be a positive number.'
}

/** Picking "At MMI" also ticks MMI, and "Actively treating" drives stillTreating, as on the web. */
export function medicalStatusPayload(v: FormValues) {
  const status = String(v.treatmentStatus)
  return {
    treatmentStatus: status,
    mmi: status === 'mmi' ? true : Boolean(v.mmi),
    stillTreating: status === 'treating',
    mmiDate: textOrNull(v.mmiDate),
    futureTreatment: textOrNull(v.futureTreatment),
    futureCostEstimate: numOrNull(v.futureCostEstimate),
  }
}

// ---- settlement ---------------------------------------------------------------

export const FEE_BASES: FormOption[] = [
  { value: 'gross', label: 'Gross recovery' },
  { value: 'net_of_costs', label: 'Net of case costs' },
]

export const LIEN_TYPES: FormOption[] = [
  { value: 'medical_provider', label: 'Medical provider' },
  { value: 'health_insurer', label: 'Health insurer (subrogation)' },
  { value: 'medicare', label: 'Medicare' },
  { value: 'medicaid', label: 'Medicaid' },
  { value: 'medpay', label: 'MedPay' },
  { value: 'erisa', label: 'ERISA plan' },
  { value: 'workers_comp', label: "Workers' comp" },
  { value: 'govt', label: 'Government' },
  { value: 'other', label: 'Other' },
]

export const LIEN_STATUSES: FormOption[] = [
  { value: 'open', label: 'Open' },
  { value: 'negotiating', label: 'Negotiating' },
  { value: 'reduced', label: 'Reduced' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'waived', label: 'Waived' },
]

export const EXPENSE_CATEGORIES: FormOption[] = [
  { value: 'filing', label: 'Filing fees' },
  { value: 'expert', label: 'Expert fees' },
  { value: 'records', label: 'Records retrieval' },
  { value: 'investigation', label: 'Investigation' },
  { value: 'deposition', label: 'Deposition' },
  { value: 'service', label: 'Service of process' },
  { value: 'other', label: 'Other' },
]

type SettlementInputs = {
  gross: number
  grossIsEstimate: boolean
  contingencyPct: number
  feeBasis?: 'gross' | 'net_of_costs'
  staffTime?: { included: boolean }
}

export function settlementScenarioInitial(s: SettlementInputs): FormValues {
  return {
    grossAmount: s.grossIsEstimate || !s.gross ? '' : String(Math.round(s.gross)),
    contingencyPct: str(s.contingencyPct ?? ''),
    feeBasis: s.feeBasis ?? 'gross',
    includeStaffTime: Boolean(s.staffTime?.included),
  }
}

export function validateSettlementScenario(v: FormValues): string | null {
  if (!isAmount(v.grossAmount)) return 'Gross must be a positive number.'
  const pct = numOrNull(v.contingencyPct)
  if (pct == null || pct < 0 || pct > 100) return 'Enter the contingency fee as 0–100%.'
  return null
}

/** A blank gross goes back to the modeled estimate, as clearing the web field does. */
export function settlementScenarioPayload(v: FormValues) {
  return {
    grossAmount: numOrNull(v.grossAmount),
    contingencyPct: numOrNull(v.contingencyPct) ?? 0,
    feeBasis: (v.feeBasis === 'net_of_costs' ? 'net_of_costs' : 'gross') as 'gross' | 'net_of_costs',
    includeStaffTime: Boolean(v.includeStaffTime),
  }
}

// ---- insurance ----------------------------------------------------------------

export const COVERAGE_TYPES: FormOption[] = [
  { value: 'liability', label: 'Liability' },
  { value: 'um', label: 'UM' },
  { value: 'uim', label: 'UIM' },
  { value: 'medpay', label: 'MedPay' },
  { value: 'other', label: 'Other' },
]

export const INSURED_PARTIES: FormOption[] = [
  { value: 'defendant', label: "Defendant's insurer" },
  { value: 'client', label: "Client's policy" },
]

export const CLAIM_STATUSES: FormOption[] = [
  { value: 'not_opened', label: 'Not opened' },
  { value: 'open', label: 'Open' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'denied', label: 'Denied' },
  { value: 'closed', label: 'Closed' },
]

export function insuranceInitial(p?: InsurancePolicy): FormValues {
  return {
    carrierName: p?.carrierName ?? '',
    coverageType: p?.coverageType ?? 'liability',
    insuredParty: p?.insuredParty ?? 'defendant',
    policyNumber: p?.policyNumber ?? '',
    policyLimit: str(p?.policyLimit ?? ''),
    coverageConfirmed: p?.coverageConfirmed ?? false,
    claimNumber: p?.claimNumber ?? '',
    claimStatus: p?.claimStatus ?? 'not_opened',
    adjusterName: p?.adjusterName ?? '',
    adjusterEmail: p?.adjusterEmail ?? '',
    adjusterPhone: p?.adjusterPhone ?? '',
    notes: p?.notes ?? '',
  }
}

export function validateInsurance(v: FormValues): string | null {
  if (!String(v.carrierName ?? '').trim()) return 'Enter the insurance carrier.'
  if (!isAmount(v.policyLimit)) return 'Policy limit must be a positive number.'
  return null
}

export function insurancePayload(v: FormValues) {
  return {
    carrierName: String(v.carrierName).trim(),
    policyNumber: textOrNull(v.policyNumber),
    policyLimit: numOrNull(v.policyLimit),
    coverageType: String(v.coverageType),
    insuredParty: String(v.insuredParty),
    claimNumber: textOrNull(v.claimNumber),
    claimStatus: String(v.claimStatus),
    adjusterName: textOrNull(v.adjusterName),
    adjusterEmail: textOrNull(v.adjusterEmail),
    adjusterPhone: textOrNull(v.adjusterPhone),
    notes: textOrNull(v.notes),
    coverageConfirmed: Boolean(v.coverageConfirmed),
  }
}
