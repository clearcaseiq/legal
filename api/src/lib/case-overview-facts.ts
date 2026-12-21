/**
 * The attorney Case Command Center's header facts, read from the records the
 * firm maintains: the persisted lifecycle stage, the date the matter was
 * actually opened, and the damages figures already on file. Pure functions so
 * the command center and its tests agree on every rule.
 */
import { CASE_STAGE_LABELS, CLOSED_STATUSES, type CaseStage } from './case-stage-labels'
import { formatCaseTypeWithSubtype } from './claim-types'
import type { ResolvedDefendant } from './case-defendants'

export type CaseLifecycle = {
  /** Persisted `Assessment.caseStage`; null until the case is opened. */
  stage: CaseStage | null
  label: string
  enteredAt: string | null
  /** Runs alongside the stage (a case can negotiate while in discovery). */
  litigationStatus: string | null
  litigationFiledAt: string | null
  closed: boolean
  closedAt: string | null
}

export type MatterOpened = {
  at: string | null
  /** What the date is: retainer executed, lead retained, or the case record created. */
  basis: 'retainer' | 'retained' | 'created' | null
}

export type DamagesOnFile = {
  medicalCharges: number | null
  /** Provenance recorded by case recalculation; `self_reported` is the client's intake figure. */
  medicalChargesSource: 'documented' | 'partially_documented' | 'self_reported' | null
  medicalPaid: number | null
  wageLoss: number | null
  economicTotal: number | null
}

const PRE_OPEN_LABEL: Record<string, string> = {
  submitted: 'Awaiting acceptance',
  contacted: 'Accepted',
  consulted: 'Consulted',
  retained: 'Retained',
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)

export function caseLifecycle(args: {
  caseStage?: string | null
  caseStageAt?: Date | string | null
  status?: string | null
  leadStatus?: string | null
  litigationStatus?: string | null
  litigationFiledAt?: Date | string | null
  closedAt?: Date | string | null
}): CaseLifecycle {
  const stage = args.caseStage && args.caseStage in CASE_STAGE_LABELS ? (args.caseStage as CaseStage) : null
  const closed = stage === 'CLOSED' || CLOSED_STATUSES.has(String(args.status || '').toLowerCase())
  const litigation = String(args.litigationStatus || '').toLowerCase()
  return {
    stage,
    label: closed
      ? CASE_STAGE_LABELS.CLOSED
      : stage
        ? CASE_STAGE_LABELS[stage]
        : PRE_OPEN_LABEL[String(args.leadStatus || '').toLowerCase()] ?? 'Intake review',
    enteredAt: iso(args.caseStageAt),
    litigationStatus: litigation && litigation !== 'none' ? litigation : null,
    litigationFiledAt: iso(args.litigationFiledAt),
    closed,
    closedAt: iso(args.closedAt),
  }
}

export function matterOpened(args: {
  retainerConfirmedAt?: Date | string | null
  convertedAt?: Date | string | null
  submittedAt?: Date | string | null
  createdAt?: Date | string | null
}): MatterOpened {
  if (args.retainerConfirmedAt) return { at: iso(args.retainerConfirmedAt), basis: 'retainer' }
  if (args.convertedAt) return { at: iso(args.convertedAt), basis: 'retained' }
  const created = args.submittedAt ?? args.createdAt
  return created ? { at: iso(created), basis: 'created' } : { at: null, basis: null }
}

const amount = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function damagesOnFile(damages: Record<string, any> | null | undefined): DamagesOnFile {
  const d = damages || {}
  const medicalCharges = amount(d.med_charges)
  const wageLoss = amount(d.wage_loss)
  const source = String(d.med_charges_source || '')
  return {
    medicalCharges,
    medicalChargesSource:
      medicalCharges == null
        ? null
        : source === 'documented' || source === 'partially_documented'
          ? source
          : 'self_reported',
    medicalPaid: amount(d.med_paid),
    wageLoss,
    economicTotal: medicalCharges != null || wageLoss != null ? (medicalCharges ?? 0) + (wageLoss ?? 0) : null,
  }
}

const formatDay = (value: unknown) => {
  const t = Date.parse(String(value ?? ''))
  return Number.isNaN(t)
    ? null
    : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** Two or three plain sentences built from recorded facts; never model output. */
export function factSummary(args: {
  claimType: string | null | undefined
  facts: Record<string, any>
  venue: string | null
  defendants: ResolvedDefendant[]
  providerCount: number
  latestTreatmentDate: string | null
  treatmentPosture: string | null
}): string[] {
  const lines: string[] = []
  const kind = formatCaseTypeWithSubtype(args.claimType, args.facts?.incident?.subtype ?? null)
  const when = formatDay(args.facts?.incident?.date)
  const against = args.defendants.map((d) => d.name).join(', ')
  lines.push(
    [kind, when ? `on ${when}` : null, args.venue ? `in ${args.venue}` : null].filter(Boolean).join(' ') +
      (against ? `, against ${against}.` : '.'),
  )
  if (args.providerCount > 0) {
    const last = formatDay(args.latestTreatmentDate)
    const posture =
      args.treatmentPosture === 'complete'
        ? 'treatment complete'
        : args.treatmentPosture === 'active'
          ? 'still treating'
          : args.treatmentPosture === 'gap'
            ? 'treatment gap'
            : null
    lines.push(
      [
        `${args.providerCount} provider${args.providerCount === 1 ? '' : 's'} on file`,
        last ? `last visit ${last}` : null,
        posture,
      ]
        .filter(Boolean)
        .join(' · ') + '.',
    )
  } else {
    lines.push('No treatment records on file yet.')
  }
  return lines
}
