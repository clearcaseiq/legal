/** Workflow and template editing rules, ported from app/src/features/firm. */
import type { DemandStyleConfig, FirmTemplate, FirmWorkflow, FirmWorkflowPhase, FirmWorkflowStage, FirmWorkflowStep, WorkflowStepType } from './firmApi'
import { US_STATES } from './usLocations'

export const PRACTICE_AREAS = [
  'Personal Injury (General)',
  'Auto / Vehicle Accident',
  'Slip & Fall / Premises Liability',
  'Workplace Injury',
  'Medical Malpractice',
  'Product Liability',
  'Dog Bite / Animal Attack',
  'Nursing Home Abuse',
  'Wrongful Death',
  'Assault / Negligent Security',
  'Toxic Exposure / Mass Tort',
  'Other',
]

/** Values the backend compares against (lowercased), per condition field. */
export const CONDITION_VALUE_SUGGESTIONS: Record<string, Array<{ value: string; label: string }>> = {
  claimType: [
    { value: 'auto', label: 'Auto / Vehicle' },
    { value: 'slip_and_fall', label: 'Slip & Fall / Premises' },
    { value: 'medmal', label: 'Medical Malpractice' },
    { value: 'dog_bite', label: 'Dog Bite' },
    { value: 'product', label: 'Product Liability' },
    { value: 'nursing_home_abuse', label: 'Nursing Home Abuse' },
    { value: 'wrongful_death', label: 'Wrongful Death' },
  ],
  state: US_STATES.map((s) => ({ value: s.code.toLowerCase(), label: s.name })),
  status: [
    { value: 'draft', label: 'Draft' },
    { value: 'submitted', label: 'Submitted' },
    { value: 'routing', label: 'Routing' },
    { value: 'matched', label: 'Matched' },
    { value: 'contacted', label: 'Contacted' },
    { value: 'consulted', label: 'Consulted' },
    { value: 'retained', label: 'Retained' },
    { value: 'closed', label: 'Closed' },
  ],
}

/** "is one of" / "is none of" take a comma-separated list. */
export const isMultiValueOp = (op: string | null | undefined) => op === 'in' || op === 'notin'

export function conditionValues(value: string | null | undefined): string[] {
  return (value || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
}

export function toggleConditionValue(value: string | null | undefined, option: string): string | null {
  const selected = conditionValues(value)
  const next = selected.includes(option) ? selected.filter((v) => v !== option) : [...selected, option]
  return next.length ? next.join(',') : null
}

export const emptyStep = (): FirmWorkflowStep => ({
  title: '',
  description: null,
  stepType: 'task',
  aiSignal: null,
  assigneeRole: null,
  assigneeFirmMemberId: null,
  dueOffsetDays: null,
  required: false,
  templateId: null,
  conditionField: null,
  conditionOp: null,
  conditionValue: null,
})

export const emptyStage = (): FirmWorkflowStage => ({ name: 'New stage', description: null, steps: [] })
export const emptyPhase = (): FirmWorkflowPhase => ({ name: 'New phase', key: null, description: null, stages: [emptyStage()] })

export const cloneWorkflow = (w: FirmWorkflow): FirmWorkflow => JSON.parse(JSON.stringify(w))

export function moveItem<T>(arr: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir
  if (j < 0 || j >= arr.length) return arr
  const next = [...arr]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

export function mapPhase(phases: FirmWorkflowPhase[], pi: number, fn: (p: FirmWorkflowPhase) => FirmWorkflowPhase): FirmWorkflowPhase[] {
  return phases.map((p, i) => (i === pi ? fn(p) : p))
}

export function mapStage(phases: FirmWorkflowPhase[], pi: number, si: number, fn: (s: FirmWorkflowStage) => FirmWorkflowStage): FirmWorkflowPhase[] {
  return mapPhase(phases, pi, (p) => ({ ...p, stages: p.stages.map((s, i) => (i === si ? fn(s) : s)) }))
}

export function mapStep(
  phases: FirmWorkflowPhase[],
  pi: number,
  si: number,
  ti: number,
  fn: (s: FirmWorkflowStep) => FirmWorkflowStep
): FirmWorkflowPhase[] {
  return mapStage(phases, pi, si, (s) => ({ ...s, steps: s.steps.map((sp, j) => (j === ti ? fn(sp) : sp)) }))
}

/** Switching to or from an AI milestone clears fields that don't apply. */
export function stepTypePatch(stepType: WorkflowStepType): Partial<FirmWorkflowStep> {
  return stepType === 'ai_milestone'
    ? { stepType, assigneeRole: null, dueOffsetDays: null, required: false }
    : { stepType, aiSignal: null }
}

export function conditionFieldPatch(field: string | null, currentOp: string | null, defaultOp: string): Partial<FirmWorkflowStep> {
  return field ? { conditionField: field, conditionOp: currentOp || defaultOp } : { conditionField: null, conditionOp: null, conditionValue: null }
}

export function workflowTally(w: FirmWorkflow | null) {
  if (!w) return { phases: 0, stages: 0, steps: 0 }
  return {
    phases: w.phases.length,
    stages: w.phases.reduce((n, p) => n + p.stages.length, 0),
    steps: w.phases.reduce((n, p) => n + p.stages.reduce((m, s) => m + s.steps.length, 0), 0),
  }
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

// ---- Templates ----------------------------------------------------------------------

export function formatBytes(n: number | null | undefined): string {
  if (!n) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** Why a template can't be sent for signature yet, or null when it can. */
export function templateBlockedReason(template: Pick<FirmTemplate, 'isPdf' | 'body' | 'hasFile'>, esignConfigured: boolean | null, hasRecipients: boolean): string | null {
  const signable = template.isPdf || Boolean(template.body && template.body.trim())
  if (!signable) {
    return template.hasFile
      ? 'Only PDF attachments can be sent for signature. Re-upload this template as a PDF or add body text.'
      : 'Add body text or attach a PDF before this template can be sent for signature.'
  }
  if (esignConfigured === false) {
    return 'E-signature isn’t connected yet. A firm admin can connect Dropbox Sign or Documenso under Firm Settings → Integrations.'
  }
  if (!hasRecipients) return 'No accepted cases to send to yet. Accept a case first.'
  return null
}

/** Text files become the template body; PDF/Word files are attached as the source document. */
export function importKind(name: string, mimeType?: string | null): { baseName: string; isText: boolean } {
  const dot = name.lastIndexOf('.')
  const baseName = (dot > 0 ? name.slice(0, dot) : name).trim() || 'Imported template'
  const ext = (dot >= 0 ? name.slice(dot + 1) : '').toLowerCase()
  return { baseName, isText: ext === 'txt' || ext === 'md' || Boolean(mimeType?.startsWith('text/')) }
}

export const LETTER_USE_OPTIONS = [
  { value: '', label: 'Not a case letter' },
  { value: 'provider_lor', label: 'Medical records and billing request (to a provider)' },
  { value: 'carrier_lor', label: 'Letter of representation (to an insurance carrier)' },
  { value: 'provider_lop', label: 'Letter of protection (to a provider)' },
]

export const DOCUMENT_TYPE_OPTIONS = [
  { value: '', label: 'General document' },
  { value: 'retainer', label: 'Retainer agreement' },
  { value: 'hipaa_authorization', label: 'HIPAA authorization' },
  { value: 'police_report_authorization', label: 'Police report authorization' },
  { value: 'fee_agreement', label: 'Fee agreement' },
]

export const BASE_TEMPLATE_TOKENS =
  '{{client_name}} {{client_email}} {{client_phone}} {{firm_name}} {{attorney_name}} {{date}} {{case_ref}} {{claim_type}} {{matter_description}} {{venue}}'

export function letterTokens(letterUse: string): string {
  if (letterUse === 'provider_lor') {
    return '{{provider_name}} {{provider_fax}} {{provider_address}} {{patient_dob}} {{date_of_loss}} {{case_type}} {{records_from}} {{records_to}} {{records_requested}} {{hipaa_signed_date}} {{attorney_email}} {{attorney_phone}} {{firm_phone}} {{firm_address}} {{records_upload_link}}'
  }
  if (letterUse === 'provider_lop') {
    return '{{provider_name}} {{provider_fax}} {{provider_address}} {{date_of_loss}} {{records_from}} {{records_to}} {{attorney_email}} {{firm_phone}} {{firm_address}}'
  }
  return '{{carrier_name}} {{adjuster_name}} {{claim_number}} {{policy_number}} {{date_of_loss}} {{case_type}} {{evidence_to_preserve}} {{attorney_email}} {{attorney_phone}} {{firm_phone}} {{firm_address}}'
}

export function letterTokenNote(letterUse: string): string {
  if (letterUse === 'provider_lor') {
    return 'Keep {{records_upload_link}}: it becomes the secure link to the signed HIPAA authorization and the records upload page. Statements that the firm represents the client are blocked until representation is verified on the case.'
  }
  if (letterUse === 'provider_lop') return 'The attorney’s signature is added when the letter is signed. Only attorneys can issue it.'
  return ''
}

// ---- Demand letter templates ----------------------------------------------------------

export const DEMAND_TONES: Array<{ value: DemandStyleConfig['tone']; label: string; hint: string }> = [
  { value: 'measured', label: 'Measured', hint: 'Understated and professional; the facts carry the letter.' },
  { value: 'firm', label: 'Firm', hint: 'Confident and direct, without overstatement.' },
  { value: 'assertive', label: 'Assertive', hint: 'Pointed advocacy that presses liability and exposure.' },
]

export const clampResponseDays = (raw: string) => Math.max(10, Math.min(90, Number(raw) || 30))

/** Enclosures always close the letter, so only the other sections reorder. */
export function splitDemandSections(sections: DemandStyleConfig['sections']) {
  return { movable: sections.filter((s) => s.key !== 'enclosures'), enclosures: sections.find((s) => s.key === 'enclosures') }
}

export function withDemandSections(config: DemandStyleConfig, movable: DemandStyleConfig['sections']): DemandStyleConfig {
  const { enclosures } = splitDemandSections(config.sections)
  return { ...config, sections: enclosures ? [...movable, enclosures] : movable }
}

export function demandStyleSummary(config: DemandStyleConfig, updatedByName: string | null): string {
  const tone = DEMAND_TONES.find((t) => t.value === config.tone)?.label ?? config.tone
  return [
    config.letterhead === 'firm' ? 'Firm letterhead' : 'ClearCaseIQ heading',
    `${tone} tone`,
    `${config.responseDays}-day response`,
    `${config.sections.filter((x) => x.include).length} sections`,
    updatedByName ? `Updated by ${updatedByName}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
