import { describe, expect, it } from 'vitest'
import { billingStatusMessage, formatMoney, paymentStatusLabel, paymentStatusTone } from './platformBilling'
import type { PlatformPaymentRecord } from './api'

const rec = (status: string, paid = false): PlatformPaymentRecord => ({
  id: '1',
  type: 'routing_fee',
  typeLabel: 'Routing fee',
  description: null,
  leadId: null,
  assessmentId: null,
  amount: 10,
  currency: 'usd',
  status,
  paid,
  createdAt: '2026-01-01',
})

describe('platform billing helpers', () => {
  it('formats money with cents', () => {
    expect(formatMoney(1234.5)).toBe('$1,234.50')
    expect(formatMoney(NaN)).toBe('$0.00')
  })

  it('labels payment states like the web', () => {
    expect(paymentStatusLabel(rec('succeeded', true))).toBe('Paid')
    expect(paymentStatusLabel(rec('skipped_subscription'))).toBe('No charge')
    expect(paymentStatusLabel(rec('expired'))).toBe('Not completed')
    expect(paymentStatusLabel(rec('processing'))).toBe('Pending')
    expect(paymentStatusTone(rec('expired'))).toBe('neutral')
    expect(paymentStatusTone(rec('payment_failed'))).toBe('danger')
  })

  it('maps Stripe return statuses to banners', () => {
    expect(billingStatusMessage('payment_method_saved')?.tone).toBe('success')
    expect(billingStatusMessage('subscription_cancelled')?.tone).toBe('warning')
    expect(billingStatusMessage(null)).toBeNull()
  })
})
