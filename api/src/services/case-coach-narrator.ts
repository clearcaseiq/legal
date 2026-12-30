import { z } from 'zod'
import { ENV } from '../env'
import { buildCaseCoach, type CaseCoachResult } from '../lib/case-coach'
import { CASE_AI_GAP_CODES, CASE_AI_POLICY_VERSION, isCaseAiProcessingAllowed, requestCaseAi, type RoseActionCode, type RoseCaseAiInput } from '../lib/case-ai-gateway'
import type { CaseAiAdapter } from '../lib/case-ai-jobs'
import { buildAiTelemetry } from '../lib/ai-telemetry'
import { logger } from '../lib/logger'

export interface NarratedCoachResult extends CaseCoachResult {
  narrationSource: 'ai' | 'deterministic'
}

const ACTION_BY_KEY: ReadonlyMap<string, RoseActionCode> = new Map([
  ['sol_expired', 'deadline_review'], ['sol_urgency', 'deadline_review'],
  ['gap_medical_records', 'records'], ['gap_medical_bills', 'records'],
  ['first_party_coverage', 'coverage'], ['gap_coverage_unconfirmed', 'coverage'],
  ['gap_defendant_carrier', 'coverage'],
  ['confirm_treatment_status', 'treatment'], ['treatment_gap', 'treatment'],
  ['lien_investigation', 'liens'], ['future_care', 'future_care'], ['demand_ready', 'demand_review'],
])
const GAP_KEYS = new Set(CASE_AI_GAP_CODES.map((code) => `gap_${code}`))
export const ROSE_COPY_VERSION = 'rose-copy-v1'

export function roseActionCode(key: string): RoseActionCode {
  return ACTION_BY_KEY.get(key) ?? (GAP_KEYS.has(key) ? 'evidence_review' : 'other')
}

const style = z.enum(['standard', 'verify_first'])
type RoseStyle = z.infer<typeof style>
const selection = z.object({
  items: z.array(z.object({ ref: z.string(), style }).strict()).max(6),
}).strict()

// Draft templates for legal review. Model output may choose style only; no
// model-provided string is ever rendered or persisted as recommendation copy.
const COPY: Record<RoseActionCode, Record<RoseStyle, string>> = {
  deadline_review: {
    standard: 'Have counsel verify the applicable filing deadline and filing status. Do not rely on an estimated date or treat the claim as late without review.',
    verify_first: 'Verify the governing rule, filing status, and any exceptions with counsel before acting on the estimated filing date.',
  },
  records: {
    standard: 'Check the file for the relevant records or bills and request missing documents through the authorized process.',
    verify_first: 'Confirm which records or bills are already on file before requesting additional documents.',
  },
  coverage: {
    standard: 'Review the policy and verify coverage and notice requirements before relying on them.',
    verify_first: 'Verify the policy details and applicable notice requirements with a reliable source.',
  },
  treatment: {
    standard: 'Confirm the current treatment status with the client or verified records. Missing documentation does not establish a treatment gap.',
    verify_first: 'Check the available records and ask for clarification before drawing conclusions about treatment.',
  },
  liens: {
    standard: 'Check for applicable lien or reimbursement obligations before settlement or disbursement.',
    verify_first: 'Verify the payer and legal basis before treating a potential lien or reimbursement claim as established.',
  },
  future_care: {
    standard: 'Review the records with counsel and request support for any potential future care that is relevant to the case.',
    verify_first: 'Do not assume future care is needed. Verify any proposed treatment with appropriate clinical documentation.',
  },
  demand_review: {
    standard: 'Have counsel review treatment, damages documentation, and liability before preparing or sending a demand.',
    verify_first: 'Verify the supporting facts and have counsel confirm readiness before proceeding with a demand.',
  },
  evidence_review: {
    standard: 'Review the supporting evidence and document any confirmed information or unresolved gaps.',
    verify_first: 'Check source documents and resolve inconsistencies before relying on the information.',
  },
  other: {
    standard: 'Review this recommendation against the case file before taking action.',
    verify_first: 'Confirm the relevant facts from the case file before taking action.',
  },
}

export function roseWordingInput(coach: CaseCoachResult) {
  return { actions: coach.insights.map((item, index) => ({
    ref: `r${index}`, action: roseActionCode(item.key), priority: item.priority,
  })) }
}

export function roseWordingMaterial(coach: CaseCoachResult) {
  // Only stable engine identities, ranking and allowed action codes. Dates,
  // generatedAt, narrative, documents and provider-authored text are excluded.
  return JSON.stringify(coach.insights.map((i) => [
    ACTION_BY_KEY.has(i.key) || GAP_KEYS.has(i.key) ? i.key : 'other', i.priorityScore, i.priority, roseActionCode(i.key),
  ]))
}

function render(coach: CaseCoachResult, styles?: readonly RoseStyle[]): NarratedCoachResult {
  return {
    ...coach,
    insights: coach.insights.map((insight, i) => ({
      ...insight, why: COPY[roseActionCode(insight.key)][styles?.[i] ?? 'standard'],
    })),
    narrationSource: styles ? 'ai' : 'deterministic',
  }
}

export function deterministicCaseCoach(coach: CaseCoachResult): NarratedCoachResult {
  return render(coach)
}

export function applyRoseWordingSelection(coach: CaseCoachResult, output: unknown): NarratedCoachResult {
  const parsed = selection.safeParse(output)
  if (!parsed.success || parsed.data.items.length !== coach.insights.length ||
      parsed.data.items.some((item, index) => item.ref !== `r${index}`)) return deterministicCaseCoach(coach)
  return render(coach, parsed.data.items.map((item) => item.style))
}

export function applyCachedRoseWording(coach: CaseCoachResult, cache: unknown) {
  const cached = z.object({ material: z.string().max(4096), selection }).strict().safeParse(cache)
  return cached.success && cached.data.material === roseWordingMaterial(coach)
    ? applyRoseWordingSelection(coach, cached.data.selection)
    : deterministicCaseCoach(coach)
}

export function roseWordingAdapter(): CaseAiAdapter {
  const model = ENV.OPENAI_WRITING_MODEL || ENV.OPENAI_ANALYSIS_MODEL
  const purpose = 'rose_wording' as const
  return {
    operation: 'coach_narrate', provider: 'openai', model, promptVersion: 'rose_wording_v1',
    policyVersion: `${CASE_AI_POLICY_VERSION}:${ROSE_COPY_VERSION}`, cooldownMs: ENV.WORKFLOW_AI_ADAPT_GAP_COOLDOWN_MS,
    isAllowed: (tx, scope) => isCaseAiProcessingAllowed(tx, { ...scope, model, purpose }),
    async prepare(tx, scope) {
      const coach = await buildCaseCoach(scope.assessmentId, { readOnly: true, db: tx })
      if (!coach?.insights.length) return null
      return { material: roseWordingMaterial(coach), request: roseWordingInput(coach), reservedTokens: 2500 }
    },
    async dispatch(input, signal, scope) {
      const { assessmentId, tenantId } = scope
      const result = await requestCaseAi({ assessmentId, tenantId, purpose, model, input: input as RoseCaseAiInput }, signal)
      if (result.ok) return { kind: 'ok', value: result.output }
      if (result.reason === 'rate_limited') return { kind: 'rejected_before_processing' }
      return { kind: result.reason === 'unavailable' ? 'ambiguous' : 'invalid' }
    },
    validate(value, snapshot) {
      const parsed = selection.safeParse(value)
      const input = snapshot.request as RoseCaseAiInput
      const valid = parsed.success && typeof snapshot.material === 'string' &&
        parsed.data.items.length === input.actions.length &&
        parsed.data.items.every((item, index) => item.ref === input.actions[index].ref)
      logger.info('Case AI Rose validation', buildAiTelemetry({
        purpose: 'coach_narrate', status: valid ? 'ok' : 'deterministic',
        policyVersion: 1, promptVersion: 1, schemaVersion: 1,
        validationCode: valid ? 'passed' : 'invalid_schema',
        fallbackCode: valid ? 'none' : 'validation_failed',
      }))
      return valid ? { material: snapshot.material, selection: parsed.data } : null
    },
  }
}
