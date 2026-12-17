/**
 * What the case actually knows about a policy, and whether it adds up.
 *
 * Insurance data drives valuation and negotiation, so the Insurance tab and the
 * letter composer show where each fact stands (verified against a document,
 * entered by the firm, or missing) and flag records whose classification is
 * contradictory, instead of presenting every saved value as settled.
 */

export type FactStatus = 'verified' | 'entered' | 'missing'

export interface LetterFact {
  key: string
  label: string
  value: string | null
  status: FactStatus
}

export interface PolicyForReview {
  carrierName: string
  insuredParty?: string | null
  coverageType?: string | null
  policyNumber?: string | null
  policyLimit?: number | null
  policyLimitBasis?: string | null
  claimNumber?: string | null
  adjusterName?: string | null
  adjusterEmail?: string | null
  coverageConfirmed?: boolean | null
}

export const LIMIT_BASIS_LABELS: Record<string, string> = {
  per_person: 'per person',
  per_accident: 'per accident',
  combined_single: 'combined single limit',
  aggregate: 'aggregate',
}

const FIRST_PARTY_COVERAGE = new Set(['um', 'uim', 'medpay', 'pip'])

function present(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim()
  return s ? s : null
}

/**
 * The facts a carrier letter is built from. A policy number counts as verified
 * once a declarations page is filed on the policy; everything else the firm
 * typed is "entered" until a document backs it.
 */
export function carrierLetterFacts(
  ctx: { clientName: string; dateOfLoss: string; firmName: string },
  policy: PolicyForReview,
  opts: { decPageOnFile: boolean },
): { facts: LetterFact[]; recommendation: string | null } {
  const entered = (key: string, label: string, value: string | null | undefined, verified = false): LetterFact => {
    const v = present(value)
    return { key, label, value: v, status: !v ? 'missing' : verified ? 'verified' : 'entered' }
  }
  const facts = [
    entered('client', 'Client', ctx.clientName),
    entered('carrier', 'Insurance carrier', policy.carrierName, opts.decPageOnFile),
    entered('adjuster', 'Assigned adjuster', policy.adjusterName),
    entered('policy', 'Policy number', policy.policyNumber, opts.decPageOnFile),
    entered('claim', 'Claim number', policy.claimNumber),
    entered('date_of_loss', 'Date of loss', ctx.dateOfLoss),
    entered('firm', 'Representing firm', ctx.firmName),
  ]
  const missing = (key: string) => facts.find((f) => f.key === key)?.status === 'missing'
  const asked: string[] = []
  if (missing('claim')) asked.push('the claim number')
  if (missing('adjuster')) asked.push("the adjuster's contact details")
  if (missing('policy')) asked.push('the applicable policy number')
  const firmGaps = facts.filter((f) => ['client', 'date_of_loss', 'firm'].includes(f.key) && f.status === 'missing')
  let recommendation: string | null = null
  if (asked.length) {
    recommendation = `${capitalize(joinList(asked))} ${asked.length === 1 ? 'is' : 'are'} not on file yet. Rose adapted the letter to ask the carrier for ${asked.length === 1 ? 'it' : 'them'} instead of leaving ${asked.length === 1 ? 'a blank' : 'blanks'}, so it can go out now.`
  }
  if (firmGaps.length) {
    const gap = `${joinList(firmGaps.map((f) => f.label.toLowerCase()))} ${firmGaps.length === 1 ? 'is' : 'are'} missing from the case and must be filled in before sending.`
    recommendation = recommendation ? `${recommendation} The ${gap}` : `The ${gap}`
  }
  return { facts, recommendation }
}

export interface PolicyIssue {
  key: string
  tone: 'warn' | 'info'
  text: string
}

/**
 * Contradictions and unverified claims on a policy record. These are shown on
 * the card; they never block saving.
 */
export function policyIssues(policy: PolicyForReview, opts: { decPageOnFile: boolean }): PolicyIssue[] {
  const issues: PolicyIssue[] = []
  const coverage = String(policy.coverageType || '').toLowerCase()
  if (policy.insuredParty === 'defendant' && FIRST_PARTY_COVERAGE.has(coverage)) {
    issues.push({
      key: 'first_party_on_defendant',
      tone: 'warn',
      text: `${coverage === 'medpay' ? 'MedPay' : coverage === 'pip' ? 'PIP' : coverage.toUpperCase()} is coverage on your client's own policy, but this record says it is the defendant's insurer. Change the insured party to your client, or the coverage type to liability.`,
    })
  }
  if (policy.policyLimit != null && !policy.policyLimitBasis) {
    issues.push({
      key: 'limit_basis_unknown',
      tone: 'info',
      text: 'Record whether the limit is per person, per accident or a combined single limit. It changes what one claimant can recover.',
    })
  }
  if (policy.policyLimit != null && !opts.decPageOnFile) {
    issues.push({
      key: 'limit_unverified',
      tone: 'info',
      text: 'The policy limit is as entered. No declarations page is filed yet to verify it.',
    })
  }
  if (policy.coverageConfirmed && !opts.decPageOnFile) {
    issues.push({
      key: 'confirmed_without_document',
      tone: 'info',
      text: 'Coverage is marked confirmed, but no declarations page or written confirmation is filed on this policy.',
    })
  }
  return issues
}

/** Where the recorded limit stands: backed by a declarations page, typed in, or not known. */
export function limitVerification(policy: PolicyForReview, opts: { decPageOnFile: boolean }): 'verified' | 'entered' | 'unknown' {
  if (policy.policyLimit == null) return 'unknown'
  return opts.decPageOnFile ? 'verified' : 'entered'
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s
}
