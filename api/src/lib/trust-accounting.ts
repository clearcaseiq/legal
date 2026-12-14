import { createHash } from 'node:crypto'

export const TRUST_BUCKETS = ['client', 'attorney_fee', 'case_cost', 'lien', 'other'] as const
export type TrustBucket = (typeof TRUST_BUCKETS)[number]

export type MoneyInput = string | number | bigint | { toString(): string }

export function toCents(value: MoneyInput): bigint {
  const raw = value.toString().trim()
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error('Money must have at most two decimal places')
  const negative = raw.startsWith('-')
  const [whole, fraction = ''] = raw.replace('-', '').split('.')
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return negative ? -cents : cents
}

export function fromCents(cents: bigint): string {
  const negative = cents < 0n
  const absolute = negative ? -cents : cents
  return `${negative ? '-' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`
}

export interface LedgerLine {
  id?: string
  entryType: 'credit' | 'debit' | 'reversal'
  bucket: TrustBucket
  amount: MoneyInput
}

export function signedEntryCents(entry: LedgerLine): bigint {
  const amount = toCents(entry.amount)
  if (amount <= 0n) throw new Error('Ledger amount must be positive')
  return entry.entryType === 'credit' ? amount : -amount
}

export function runningBalances(entries: LedgerLine[]) {
  let balance = 0n
  return entries.map((entry) => {
    balance += signedEntryCents(entry)
    return { ...entry, signedAmount: fromCents(signedEntryCents(entry)), balance: fromCents(balance) }
  })
}

export function wouldCreateNegativeBalance(currentBalance: MoneyInput, entry: LedgerLine): boolean {
  return toCents(currentBalance) + signedEntryCents(entry) < 0n
}

export function wouldReversalCreateNegativeBalance(
  currentBalance: MoneyInput,
  original: LedgerLine,
): boolean {
  return toCents(currentBalance) + signedEntryCents(reverseEntry(original)) < 0n
}

export function reverseEntry(entry: LedgerLine): Pick<LedgerLine, 'entryType' | 'bucket' | 'amount'> {
  return {
    entryType: entry.entryType === 'credit' ? 'reversal' : 'credit',
    bucket: entry.bucket,
    amount: fromCents(toCents(entry.amount)),
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableValue(child)]),
    )
  }
  return value
}

export function stableSnapshot(snapshot: unknown): { json: string; hash: string } {
  const json = JSON.stringify(stableValue(snapshot))
  return { json, hash: createHash('sha256').update(json).digest('hex') }
}

export function nextStatementVersion(existingVersions: number[]): number {
  return existingVersions.length ? Math.max(...existingVersions) + 1 : 1
}

export type ApprovalRole = 'client' | 'attorney'
export type ApprovalDecision = 'approved' | 'rejected'

export function statementApprovalState(
  approvals: Array<{ role: ApprovalRole; decision: ApprovalDecision }>,
): 'submitted' | 'approved' | 'rejected' {
  if (approvals.some((approval) => approval.decision === 'rejected')) return 'rejected'
  const approved = new Set(approvals.filter((approval) => approval.decision === 'approved').map((approval) => approval.role))
  return approved.has('client') && approved.has('attorney') ? 'approved' : 'submitted'
}

export type BucketAmounts = Partial<Record<TrustBucket, MoneyInput>>

export function canMutateTrust(input: {
  membershipStatus?: string | null
  permissions?: string[]
  assignedAttorney?: boolean
  memberlessFirm?: boolean
}): boolean {
  if (input.membershipStatus === 'active') {
    return Boolean(
      input.permissions?.some((permission) =>
        ['manage_billing', 'manage_assigned_cases'].includes(permission),
      ),
    )
  }
  return Boolean(input.assignedAttorney && input.memberlessFirm)
}

export function reconcileBuckets(expected: BucketAmounts, entries: LedgerLine[]) {
  const actualCents = Object.fromEntries(TRUST_BUCKETS.map((bucket) => [bucket, 0n])) as Record<TrustBucket, bigint>
  for (const entry of entries) actualCents[entry.bucket] += signedEntryCents(entry)

  const differences: Record<TrustBucket, string> = {} as Record<TrustBucket, string>
  const expectedOut: Record<TrustBucket, string> = {} as Record<TrustBucket, string>
  const actualOut: Record<TrustBucket, string> = {} as Record<TrustBucket, string>
  let expectedTotal = 0n
  let actualTotal = 0n
  for (const bucket of TRUST_BUCKETS) {
    const expectedCents = toCents(expected[bucket] ?? '0')
    expectedOut[bucket] = fromCents(expectedCents)
    actualOut[bucket] = fromCents(actualCents[bucket])
    differences[bucket] = fromCents(actualCents[bucket] - expectedCents)
    expectedTotal += expectedCents
    actualTotal += actualCents[bucket]
  }
  return {
    expected: expectedOut,
    actual: actualOut,
    differences,
    expectedTotal: fromCents(expectedTotal),
    actualTotal: fromCents(actualTotal),
    differenceTotal: fromCents(actualTotal - expectedTotal),
    balanced: actualTotal === expectedTotal && Object.values(differences).every((value) => value === '0.00'),
  }
}

export function canDisburseWithStatement(input: {
  legacyBypass?: boolean
  statement?: { status: string; version: number } | null
  latestVersion?: number | null
  approvals?: Array<{ role: string; decision: string }>
}): boolean {
  if (input.legacyBypass === true) return true
  if (!input.statement || input.statement.status !== 'approved' || input.statement.version !== input.latestVersion) return false
  const approved = new Set(
    (input.approvals ?? []).filter((item) => item.decision === 'approved').map((item) => item.role),
  )
  return approved.has('client') && approved.has('attorney')
}
