/**
 * The case lifecycle stages and their labels, free of database imports so pure
 * modules (health rules, the command center header) can read them.
 */
export const CASE_STAGES = [
  'OPENING',
  'INVESTIGATION',
  'TREATMENT',
  'RECORD_COLLECTION',
  'DEMAND_PREPARATION',
  'DEMAND_SENT',
  'NEGOTIATION',
  'SETTLEMENT_PENDING',
  'DISBURSEMENT',
  'CLOSED',
] as const

export type CaseStage = (typeof CASE_STAGES)[number]

export const CASE_STAGE_LABELS: Record<CaseStage, string> = {
  OPENING: 'Case opening',
  INVESTIGATION: 'Investigation',
  TREATMENT: 'Medical treatment',
  RECORD_COLLECTION: 'Records & bills',
  DEMAND_PREPARATION: 'Demand preparation',
  DEMAND_SENT: 'Demand sent',
  NEGOTIATION: 'Negotiation',
  SETTLEMENT_PENDING: 'Settlement pending',
  DISBURSEMENT: 'Disbursement',
  CLOSED: 'Closed',
}

/**
 * Assessment statuses that mean the matter is over.
 *
 * `close` writes `'closed'`, but cases also reach the end by being won, settled
 * or otherwise resolved, and those are set elsewhere. Exported so callers that
 * need to *select* finished cases — the admin closed-cases list, for one — ask
 * the same question this module does rather than growing a fourth private copy
 * of the list (see also `workflow-signals` and `marketplace-performance`).
 */
export const CLOSED_STATUSES = new Set(['closed', 'won', 'resolved', 'settled'])
