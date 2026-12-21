/**
 * Which case-health checks apply at a case's lifecycle stage. A case still
 * treating has no negotiation to go stale, and a settled one no longer needs
 * evidence chased, so those checks neither alert nor cost the score there.
 */
import { CASE_STAGES, CLOSED_STATUSES, type CaseStage } from './case-stage-labels'

export type HealthChecks = {
  negotiation: boolean
  contact: boolean
  evidence: boolean
}

const at = (stage: CaseStage) => CASE_STAGES.indexOf(stage)

export function healthChecksForStage(args: { caseStage?: string | null; status?: string | null }): HealthChecks {
  const order = CASE_STAGES.indexOf(args.caseStage as CaseStage)
  const closed = order === at('CLOSED') || CLOSED_STATUSES.has(String(args.status || '').toLowerCase())
  const resolved = closed || order >= at('SETTLEMENT_PENDING')
  return {
    negotiation: !resolved && order >= at('DEMAND_SENT'),
    contact: !closed,
    evidence: !resolved,
  }
}
