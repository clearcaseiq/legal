import type { PlatformPaymentRecord } from './api'

/** USD with cents, e.g. $1,234.50 — the web's Intl currency format. */
export function formatMoney(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${n < 0 ? '-' : ''}$${abs}`
}

export function formatPaymentDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

export function paymentStatusLabel(record: PlatformPaymentRecord): string {
  if (record.paid) return 'Paid'
  const s = record.status?.toLowerCase() || ''
  if (s.startsWith('skipped')) return 'No charge'
  if (s === 'expired') return 'Not completed'
  if (s === 'checkout_created' || s === 'requires_payment_method' || s === 'processing') return 'Pending'
  return record.status || 'Unknown'
}

/** An abandoned checkout is neutral, not a failure. */
export function paymentStatusTone(record: PlatformPaymentRecord): 'success' | 'neutral' | 'danger' | 'warning' {
  if (record.paid) return 'success'
  const s = record.status?.toLowerCase() || ''
  if (s.startsWith('skipped') || s === 'expired') return 'neutral'
  if (s.includes('fail') || s.includes('cancel')) return 'danger'
  return 'warning'
}

/** Banner for the `?status=` Stripe returns to. */
export function billingStatusMessage(status: string | null | undefined): { tone: 'success' | 'warning'; text: string } | null {
  if (status === 'payment_method_saved') return { tone: 'success', text: 'Payment method saved. Stripe will use this card for future ClearCaseIQ charges.' }
  if (status === 'subscription_started') return { tone: 'success', text: 'Subscription started. Your CaseIQ plan is now being processed by Stripe.' }
  if (status === 'lead_credits_added') return { tone: 'success', text: 'Lead credits checkout completed.' }
  if (status?.includes('cancelled')) return { tone: 'warning', text: 'Stripe checkout was cancelled. No billing changes were made.' }
  return null
}
