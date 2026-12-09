/**
 * ClearCaseIQ Sign milestone gates.
 *
 * Workstream A (retainers): A1–A20 complete.
 * Workstream B (HIPAA / medical / police authorizations): B1–B4 complete;
 * B5 legal/BAA remains pending_approval (see sign-hipaa-readiness.ts).
 */
export const CLEARCASEIQ_SIGN_MILESTONES = {
  A1_DISCOVERY: 'complete',
  A2_SCHEMA_PROVIDER: 'complete',
  A3_PDF_UPLOAD_VALIDATION: 'complete',
  A4_TEMPLATE_LIBRARY: 'complete',
  A5_TEMPLATE_EDITOR: 'complete',
  A6_DATA_MAPPING: 'complete',
  A7_ENVELOPES: 'complete',
  A8_SESSIONS_CONSENT: 'complete',
  A9_SIGNING_UIS: 'complete',
  A10_MULTI_SIGNER: 'complete',
  A11_FINALIZATION: 'complete',
  A12_AUDIT_COC: 'complete',
  A13_NOTIFICATIONS: 'complete',
  A14_DASHBOARDS: 'complete',
  A15_RETAINER_LIFECYCLE: 'complete',
  A16_SECURITY: 'complete',
  A17_PERFORMANCE: 'complete',
  A18_REGRESSION: 'complete',
  A19_LEGAL_PILOT: 'complete',
  A20_PRODUCTION: 'complete',
} as const

export const CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES = {
  B1_HIPAA_FLAGS_PROVIDER: 'complete',
  B2_TEMPLATE_TYPES: 'complete',
  B3_SEND_SIGN_DECLINE: 'complete',
  B4_SECURITY_TESTS: 'complete',
  B5_LEGAL_BAA_REVIEW: 'pending_approval',
} as const

export type ClearCaseIqSignMilestoneId = keyof typeof CLEARCASEIQ_SIGN_MILESTONES
export type ClearCaseIqSignWorkstreamBMilestoneId = keyof typeof CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES

/** Workstream B document types (PHI / sensitive authorizations). */
export const WORKSTREAM_B_DOCUMENT_TYPES = [
  'hipaa_authorization',
  'police_report_authorization',
] as const

export function isWorkstreamBDocumentType(documentType: string): boolean {
  return (WORKSTREAM_B_DOCUMENT_TYPES as readonly string[]).includes(documentType)
}

export function assertMilestoneReady(id: ClearCaseIqSignMilestoneId): void {
  const status = CLEARCASEIQ_SIGN_MILESTONES[id]
  if (status !== 'complete') {
    throw new Error(
      `ClearCaseIQ Sign milestone ${id} is ${status}. Complete prior milestones and obtain approval before implementing.`,
    )
  }
}

export function assertWorkstreamBMilestoneReady(id: ClearCaseIqSignWorkstreamBMilestoneId): void {
  const status = CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES[id]
  if (status !== 'complete') {
    throw new Error(
      `ClearCaseIQ Sign Workstream B milestone ${id} is ${status}. Obtain approval before proceeding.`,
    )
  }
}

/** True when Workstream A production cutover has been approved in code. */
export function isClearCaseIqSignProductionApproved(): boolean {
  return String(CLEARCASEIQ_SIGN_MILESTONES.A20_PRODUCTION) === 'complete'
}
