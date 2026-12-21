/**
 * The Demand Quality Audit rule catalog (spec v1.0, section 4).
 *
 * `resolve` is what a reviewer may do about an open finding:
 *  - 'fix': nothing. The letter or the record has to change and the audit rerun.
 *    Critical factual contradictions are never dismissible.
 *  - 'attorney': an attorney may close it with documented reasoning.
 *  - 'reviewer': any case-team member may close it with documented reasoning.
 *  - 'acknowledge': any case-team member may acknowledge it.
 */
export const DQA_RULE_VERSION = 'dqa-1.4.0'

export type Severity = 'critical' | 'high' | 'medium' | 'low'
export type ResolvePolicy = 'fix' | 'attorney' | 'reviewer' | 'acknowledge'
export type SupportStatus =
  | 'supported'
  | 'partially_supported'
  | 'contradicted'
  | 'unsupported'
  | 'unverifiable'
  | 'not_applicable'

export interface DqaRule {
  id: string
  title: string
  severity: Severity
  group: 'identity' | 'liability' | 'medical' | 'damages' | 'exhibits' | 'process'
  resolve: ResolvePolicy
}

const rule = (id: string, title: string, severity: Severity, group: DqaRule['group'], resolve?: ResolvePolicy): DqaRule => ({
  id,
  title,
  severity,
  group,
  resolve: resolve ?? (severity === 'critical' ? 'fix' : severity === 'high' ? 'attorney' : severity === 'medium' ? 'reviewer' : 'acknowledge'),
})

export const DQA_RULES: Record<string, DqaRule> = Object.fromEntries(
  [
    rule('DQA-001', 'Claimant mismatch', 'critical', 'identity'),
    rule('DQA-002', 'Document from another case', 'critical', 'identity'),
    // The record may be the thing that is wrong; an attorney can say which date governs and why.
    rule('DQA-003', 'Unresolved accident-date conflict', 'critical', 'identity', 'attorney'),
    // "Without explanation": a documented explanation (prior treatment, a typo in the record) resolves it.
    rule('DQA-004', 'Treatment predates the accident', 'critical', 'identity', 'attorney'),
    rule('DQA-005', 'Future encounter represented as completed', 'critical', 'identity'),
    rule('DQA-006', 'Incorrect driver, passenger or defendant role', 'critical', 'identity'),
    rule('DQA-007', 'Unverified policy or claim number', 'high', 'identity'),
    rule('DQA-008', 'Unverified jurisdiction', 'high', 'identity'),
    rule('DQA-009', 'Unverified limitations deadline', 'high', 'identity'),
    rule('DQA-010', 'Duplicate encounter or bill', 'critical', 'identity'),
    rule('DQA-011', 'Correspondence date not in the records', 'high', 'identity'),

    rule('DQA-101', 'Unsupported police citation', 'critical', 'liability'),
    rule('DQA-102', 'Unsupported witness corroboration', 'critical', 'liability'),
    rule('DQA-103', 'Unsupported collision mechanism', 'critical', 'liability'),
    rule('DQA-104', 'Categorical liability without analysis', 'high', 'liability'),
    rule('DQA-105', 'Material comparative fault omitted', 'high', 'liability'),
    rule('DQA-106', 'Mischaracterized incident severity', 'critical', 'liability'),
    rule('DQA-107', 'Material claim without provenance', 'high', 'liability'),
    rule('DQA-108', 'Unresolved contradictory evidence', 'critical', 'liability'),
    // The letter states the claim without a fault argument rather than inventing one.
    rule('DQA-109', 'Liability theory not recorded', 'high', 'liability'),
    rule('DQA-110', 'Unsupported speed', 'critical', 'liability'),
    // Which record governs is the attorney's call; the letter must not assert the other.
    rule('DQA-415', 'Conflicting evidence in the records', 'high', 'liability'),

    rule('DQA-201', 'Diagnosis inconsistent with records', 'critical', 'medical'),
    rule('DQA-202', 'Material encounters missing', 'high', 'medical'),
    rule('DQA-203', 'Wrong treatment provider', 'high', 'medical'),
    rule('DQA-204', 'Invented imaging finding', 'critical', 'medical'),
    rule('DQA-205', 'Unsupported permanence or future care', 'critical', 'medical'),
    rule('DQA-206', 'Unsubstantiated medical causation', 'high', 'medical'),
    rule('DQA-207', 'Scheduled versus completed confusion', 'critical', 'medical'),
    rule('DQA-209', 'Material treatment gap omitted', 'medium', 'medical'),
    rule('DQA-210', 'Material symptoms or diagnoses omitted', 'high', 'medical'),
    rule('DQA-211', 'Injuries not documented', 'critical', 'medical'),
    rule('DQA-212', 'No treatment chronology', 'high', 'medical'),
    // Optional: the non-economic section is drafted from injuries and treatment alone.
    rule('DQA-213', 'Non-economic impact undocumented', 'low', 'medical'),
    // Which record governs MMI is a medical-legal judgment: an attorney must state it in writing.
    rule('DQA-214', 'MMI conflicts with the medical record', 'critical', 'medical', 'attorney'),
    rule('DQA-215', 'Date of service not in the records', 'high', 'medical'),
    // Whether care continued past a documented discharge is for an attorney to state in writing.
    rule('DQA-216', 'Treatment status conflicts with the records', 'critical', 'medical', 'attorney'),
    // A condition the records attribute elsewhere, or a disputed causation opinion: the letter leaves it out; an attorney decides how to address it.
    rule('DQA-217', 'Causation the records qualify', 'high', 'medical'),

    rule('DQA-301', 'Incorrect line-item sums', 'critical', 'damages'),
    rule('DQA-302', 'Material medical charges omitted', 'high', 'damages'),
    rule('DQA-303', 'Billed, paid and recoverable amounts conflated', 'critical', 'damages'),
    rule('DQA-304', 'Unsupported wage loss', 'critical', 'damages'),
    rule('DQA-305', 'Damages categories do not reconcile', 'critical', 'damages'),
    rule('DQA-306', 'Demand amount not approved', 'critical', 'damages'),
    rule('DQA-307', 'Unsupported future loss', 'critical', 'damages'),
    rule('DQA-308', 'Duplicate charges', 'critical', 'damages'),
    rule('DQA-309', 'Untraceable monetary amount', 'high', 'damages'),
    rule('DQA-310', 'No documented medical expenses', 'critical', 'damages'),
    // Blocks release until the ledger line is sourced, or an attorney approves the exact figure in writing.
    rule('DQA-311', 'Unsupported lost earning capacity', 'critical', 'damages', 'attorney'),
    rule('DQA-312', 'Lost-wage figures do not match the wage records', 'critical', 'damages'),
    rule('DQA-313', 'Policy limit not in the records', 'high', 'damages'),
    rule('DQA-314', 'Ledger figure with no source document', 'high', 'damages'),

    rule('DQA-401', 'Irrelevant exhibit', 'high', 'exhibits'),
    rule('DQA-402', 'Missing cited exhibit', 'high', 'exhibits'),
    rule('DQA-403', 'Incorrect document or page citation', 'critical', 'exhibits'),
    rule('DQA-404', 'Exhibit index mismatch', 'medium', 'exhibits'),
    // A citation an attorney has checked against the reporter or code is not invented.
    rule('DQA-405', 'Invented or misstated legal authority', 'critical', 'exhibits', 'attorney'),
    rule('DQA-406', 'Unresolved settlement terms', 'high', 'exhibits'),
    rule('DQA-407', 'Placeholder or corrupt text', 'high', 'exhibits'),
    rule('DQA-408', 'Missing or stale attorney approval', 'critical', 'process'),
    rule('DQA-409', 'Illustration presented as a photograph', 'critical', 'exhibits'),
    rule('DQA-410', 'Client first-person narrative in an attorney letter', 'high', 'exhibits', 'fix'),
    rule('DQA-411', 'Time-limited demand without an approved template', 'critical', 'process'),
    rule('DQA-412', 'Blanket inadmissibility statement', 'medium', 'exhibits'),
    rule('DQA-413', 'Letter asserts attorney approval', 'critical', 'process'),
    rule('DQA-414', 'Cited facts not reviewed by an attorney', 'high', 'process'),

    // Fail closed: claim verification that did not finish never counts as a pass.
    rule('DQA-900', 'Claim verification incomplete', 'high', 'process', 'attorney'),
  ].map((r) => [r.id, r]),
)

export const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low']

/** How the attorney reads the audit: five questions, each answered by a set of rules. */
export type AuditCategory = 'evidence' | 'medical' | 'financial' | 'liability' | 'release'

export const AUDIT_CATEGORIES: Array<{ key: AuditCategory; label: string }> = [
  { key: 'evidence', label: 'Evidence integrity' },
  { key: 'medical', label: 'Medical accuracy' },
  { key: 'financial', label: 'Financial accuracy' },
  { key: 'liability', label: 'Liability and legal assertions' },
  { key: 'release', label: 'Release readiness' },
]

const LEGAL_ASSERTIONS = new Set(['DQA-006', 'DQA-008', 'DQA-009', 'DQA-405', 'DQA-406', 'DQA-411', 'DQA-412'])
const RELEASE_RULES = new Set(['DQA-306', 'DQA-408', 'DQA-413', 'DQA-900'])

export function auditCategoryOf(ruleId: string): AuditCategory {
  if (RELEASE_RULES.has(ruleId)) return 'release'
  if (LEGAL_ASSERTIONS.has(ruleId)) return 'liability'
  // A statement resting on the record rather than a document is a provenance question.
  if (ruleId === 'DQA-107') return 'evidence'
  switch (DQA_RULES[ruleId]?.group) {
    case 'liability':
      return 'liability'
    case 'medical':
      return 'medical'
    case 'damages':
      return 'financial'
    case 'process':
      return 'release'
    default:
      return 'evidence'
  }
}

/**
 * What kind of problem a finding is, so a reviewer knows what would close it:
 *  - contradicted: a document or the case's own figures say otherwise; correct the letter or the record.
 *  - unsupported: no case document states it; cite the record that does, or remove it.
 *  - missing_evidence: the letter or case relies on something not on file; obtain and upload it.
 *  - attorney_judgment: the documents cannot settle it; an attorney must decide and say why.
 */
export type FindingKind = 'contradicted' | 'unsupported' | 'missing_evidence' | 'attorney_judgment'

const MISSING_EVIDENCE_RULES = new Set(['DQA-202', 'DQA-211', 'DQA-212', 'DQA-213', 'DQA-302', 'DQA-304', 'DQA-307', 'DQA-310', 'DQA-314', 'DQA-402'])
const JUDGMENT_RULES = new Set(['DQA-104', 'DQA-105', 'DQA-109', 'DQA-206', 'DQA-209', 'DQA-217', 'DQA-306', 'DQA-311', 'DQA-405', 'DQA-406', 'DQA-408', 'DQA-411', 'DQA-414', 'DQA-415', 'DQA-900'])
const CONTRADICTION_RULES = new Set(['DQA-001', 'DQA-002', 'DQA-003', 'DQA-004', 'DQA-005', 'DQA-010', 'DQA-214', 'DQA-216', 'DQA-301', 'DQA-305', 'DQA-308', 'DQA-312', 'DQA-403', 'DQA-409'])

export function findingKindOf(ruleId: string, support?: SupportStatus | null): FindingKind {
  if (support === 'contradicted') return 'contradicted'
  if (JUDGMENT_RULES.has(ruleId)) return 'attorney_judgment'
  if (MISSING_EVIDENCE_RULES.has(ruleId)) return 'missing_evidence'
  if (CONTRADICTION_RULES.has(ruleId) && support !== 'unsupported') return 'contradicted'
  if (support === 'unverifiable') return 'missing_evidence'
  return 'unsupported'
}

export const FINDING_KIND_LABELS: Record<FindingKind, string> = {
  contradicted: 'Contradicted by the records',
  unsupported: 'Not supported by a case document',
  missing_evidence: 'Evidence missing from the case',
  attorney_judgment: 'Requires attorney judgment',
}

export const DISPOSITIONS = ['attorney_judgment', 'verified_authority', 'manual_verification', 'not_applicable', 'acknowledged'] as const
export type Disposition = (typeof DISPOSITIONS)[number]

/** Shortest reasoning accepted where the rule asks for documented reasoning. */
export const MIN_REASON_CHARS = 20

export interface AuditEvidence {
  role: 'support' | 'conflict'
  /**
   * Where the support comes from. Absent means a case document. A record entry
   * (`attorney_record`, `plaintiff_reported`) or a `computed` total is not a document.
   */
  provenance?: 'document' | 'attorney_record' | 'plaintiff_reported' | 'computed'
  fileId: string | null
  fileName: string | null
  exhibit: number | null
  page: number | null
  quote: string
}

export interface DraftFinding {
  ruleId: string
  title: string
  detail: string
  claim?: string | null
  support?: SupportStatus | null
  evidence?: AuditEvidence[]
  recommendation?: string | null
  /** What makes this finding the same finding on the next run. */
  key: string
  source: 'deterministic' | 'ai'
  /** Set when the finding is carried from an earlier audit's stored row. */
  fingerprint?: string
}

export function severityOf(ruleId: string): Severity {
  return DQA_RULES[ruleId]?.severity ?? 'high'
}

/**
 * Whether `actor` may close a finding of `ruleId` with `disposition`. Returns
 * the reason it may not, or null.
 */
export function resolutionRefusal(
  ruleId: string,
  disposition: string,
  reason: string,
  actor: { isAttorney: boolean },
): string | null {
  const r = DQA_RULES[ruleId]
  if (!r) return 'Unknown rule.'
  if (!(DISPOSITIONS as readonly string[]).includes(disposition)) return 'Choose how this finding was resolved.'
  if (r.resolve === 'fix') {
    return r.id === 'DQA-306'
      ? 'Approve the demand amount instead. It cannot be dismissed.'
      : 'This finding cannot be dismissed. Correct the letter or the record, then rerun the audit.'
  }
  if (r.resolve === 'attorney' && !actor.isAttorney) return 'Only an attorney can resolve this finding.'
  if (r.id === 'DQA-311' && disposition !== 'attorney_judgment') {
    return 'Link the supporting record to the ledger line, or approve the figure as attorney judgment with your reasoning.'
  }
  if (r.id === 'DQA-214' && disposition !== 'attorney_judgment') {
    return 'Correct the MMI status, or confirm it as attorney judgment, naming the record that establishes MMI.'
  }
  if (r.resolve === 'acknowledge') return null
  if (disposition === 'acknowledged') return 'This finding needs documented reasoning, not just an acknowledgement.'
  if (disposition === 'verified_authority' && r.id !== 'DQA-405') return 'That disposition only applies to legal authority.'
  if (disposition === 'manual_verification' && r.id !== 'DQA-900') return 'That disposition only applies to incomplete claim verification.'
  if (reason.trim().length < MIN_REASON_CHARS) return `Explain the resolution in at least ${MIN_REASON_CHARS} characters.`
  return null
}
