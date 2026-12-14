import { describe, expect, it } from 'vitest'
import {
  canDisburseWithStatement,
  canMutateTrust,
  nextStatementVersion,
  reconcileBuckets,
  reverseEntry,
  runningBalances,
  stableSnapshot,
  statementApprovalState,
  wouldCreateNegativeBalance,
  wouldReversalCreateNegativeBalance,
} from './trust-accounting'

describe('trust accounting', () => {
  it('calculates running balances and exact reversals', () => {
    const credit = { id: 'one', entryType: 'credit' as const, bucket: 'client' as const, amount: '100.10' }
    const reversal = { ...reverseEntry(credit), id: 'two' }
    expect(runningBalances([credit, reversal]).map((line) => line.balance)).toEqual(['100.10', '0.00'])
  })

  it('produces stable statement snapshots and monotonic versions', () => {
    expect(stableSnapshot({ b: 2, a: { d: 4, c: 3 } })).toEqual(
      stableSnapshot({ a: { c: 3, d: 4 }, b: 2 }),
    )
    expect(nextStatementVersion([1, 3, 2])).toBe(4)
  })

  it('requires both approval roles and treats rejection as final', () => {
    expect(statementApprovalState([{ role: 'client', decision: 'approved' }])).toBe('submitted')
    expect(
      statementApprovalState([
        { role: 'client', decision: 'approved' },
        { role: 'attorney', decision: 'approved' },
      ]),
    ).toBe('approved')
    expect(statementApprovalState([{ role: 'client', decision: 'rejected' }])).toBe('rejected')
  })

  it('reconciles waterfall buckets exactly', () => {
    const result = reconcileBuckets(
      { client: '60.00', attorney_fee: '30.00', case_cost: '10.00' },
      [
        { entryType: 'credit', bucket: 'client', amount: '60.00' },
        { entryType: 'credit', bucket: 'attorney_fee', amount: '30.00' },
        { entryType: 'credit', bucket: 'case_cost', amount: '10.00' },
      ],
    )
    expect(result.balanced).toBe(true)
    expect(result.differenceTotal).toBe('0.00')
  })

  it('rejects a second concurrent-style debit against the consumed balance', () => {
    const debit = { entryType: 'debit' as const, bucket: 'client' as const, amount: '75.00' }
    expect(wouldCreateNegativeBalance('100.00', debit)).toBe(false)
    expect(wouldCreateNegativeBalance('25.00', debit)).toBe(true)
  })

  it('applies the same non-negative guard to credit reversals', () => {
    const credit = { entryType: 'credit' as const, bucket: 'client' as const, amount: '100.00' }
    expect(wouldReversalCreateNegativeBalance('100.00', credit)).toBe(false)
    expect(wouldReversalCreateNegativeBalance('25.00', credit)).toBe(true)
  })

  it('requires active membership and a financial or case-management capability', () => {
    expect(canMutateTrust({ membershipStatus: 'invited', permissions: ['manage_billing'] })).toBe(false)
    expect(canMutateTrust({ membershipStatus: 'active', permissions: ['view_all_cases'] })).toBe(false)
    expect(canMutateTrust({ membershipStatus: 'active', permissions: ['manage_billing'] })).toBe(true)
    expect(canMutateTrust({ assignedAttorney: true, memberlessFirm: true })).toBe(true)
    expect(canMutateTrust({ assignedAttorney: true, memberlessFirm: false })).toBe(false)
  })

  it('enforces current dual-approved statement only when enabled', () => {
    expect(canDisburseWithStatement({ legacyBypass: true })).toBe(true)
    expect(canDisburseWithStatement({})).toBe(false)
    expect(
      canDisburseWithStatement({
        statement: { status: 'approved', version: 2 },
        latestVersion: 2,
        approvals: [
          { role: 'client', decision: 'approved' },
          { role: 'attorney', decision: 'approved' },
        ],
      }),
    ).toBe(true)
    expect(
      canDisburseWithStatement({
        statement: { status: 'approved', version: 1 },
        latestVersion: 2,
        approvals: [],
      }),
    ).toBe(false)
  })
})
