import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  createAttorneyPaymentMethodSetupSession,
  createLeadCreditCheckoutSession,
  createPlatformSubscriptionCheckoutSession,
  createStripePortalSession,
  getMyAttorneyProfile,
  getPlatformPaymentHistory,
  getLeadQualityReports,
  submitLeadQualityDispute,
  type LeadQualityDispute,
  type PlatformPaymentRecord,
} from '../lib/api'
import EmbeddedCardSetup from '../components/EmbeddedCardSetup'

const currencyFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const formatMoney = (amount: number) => currencyFormatter.format(Number.isFinite(amount) ? amount : 0)
const formatDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}
const statusBadgeClass = (record: PlatformPaymentRecord) => {
  if (record.paid) return 'bg-emerald-100 text-emerald-700'
  const s = record.status?.toLowerCase() || ''
  if (s.startsWith('skipped')) return 'bg-slate-100 text-slate-600'
  // An abandoned checkout is not a failure, just a purchase that never happened —
  // keep it neutral rather than alarming the attorney with red.
  if (s === 'expired') return 'bg-slate-100 text-slate-600'
  if (s.includes('fail') || s.includes('cancel')) return 'bg-red-100 text-red-700'
  return 'bg-amber-100 text-amber-700'
}
const statusLabel = (record: PlatformPaymentRecord) => {
  if (record.paid) return 'Paid'
  const s = record.status?.toLowerCase() || ''
  if (s.startsWith('skipped')) return 'No charge'
  if (s === 'expired') return 'Not completed'
  if (s === 'checkout_created' || s === 'requires_payment_method' || s === 'processing') return 'Pending'
  return record.status || 'Unknown'
}

const billingCards = [
  {
    title: 'Payment Method',
    description: 'Add or update the credit card used for routing fees, subscriptions, and lead credits.',
  },
  {
    title: 'Subscription',
    description: 'Choose a CaseIQ plan with included accepted cases each month.',
  },
  {
    title: 'Invoices & Receipts',
    description: 'Stripe receipts are emailed automatically after successful payments.',
  },
]

export default function AttorneyBilling() {
  const [searchParams] = useSearchParams()
  const [profile, setProfile] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showCardForm, setShowCardForm] = useState(false)
  const [history, setHistory] = useState<Awaited<ReturnType<typeof getPlatformPaymentHistory>> | null>(null)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [disputes, setDisputes] = useState<LeadQualityDispute[]>([])
  const [pilotEnabled, setPilotEnabled] = useState(false)
  const [disputeLeadId, setDisputeLeadId] = useState('')
  const [disputeType, setDisputeType] = useState<'spam' | 'duplicate' | 'unreachable' | 'wrong_jurisdiction' | 'misrepresented' | 'other'>('unreachable')
  const [requestedResolution, setRequestedResolution] = useState<'refund' | 'credit'>('refund')
  const [disputeReason, setDisputeReason] = useState('')
  const status = searchParams.get('status')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    getMyAttorneyProfile()
      .then((data) => {
        if (!cancelled) setProfile(data?.profile || data)
      })
      .catch((err) => {
        if (!cancelled) setError(err?.response?.data?.error || 'Unable to load billing profile.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    getPlatformPaymentHistory()
      .then((data) => {
        if (!cancelled) setHistory(data)
      })

    getLeadQualityReports()
      .then((data) => {
        if (!cancelled) {
          setDisputes(data.reports || [])
          setPilotEnabled(Boolean(data.pilotEnabled))
        }
      })
      .catch(() => {})
      .catch(() => {
        if (!cancelled) setHistory(null)
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  const redirectToStripe = async (action: string, fn: () => Promise<{ checkoutUrl?: string }>) => {
    try {
      setActionLoading(action)
      setError(null)
      const result = await fn()
      if (!result.checkoutUrl) throw new Error('Stripe did not return a checkout URL.')
      window.location.assign(result.checkoutUrl)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Unable to start Stripe billing flow.')
      setActionLoading(null)
    }
  }

  const startPaymentMethodSetup = () => {
    const origin = window.location.origin
    return redirectToStripe('payment-method', () => createAttorneyPaymentMethodSetupSession({
      successUrl: `${origin}/attorney-billing?status=payment_method_saved&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/attorney-billing?status=payment_method_cancelled`,
    }))
  }

  const startSubscription = (tierId = 'starter') => {
    const origin = window.location.origin
    return redirectToStripe('subscription', () => createPlatformSubscriptionCheckoutSession({
      tierId,
      successUrl: `${origin}/attorney-billing?status=subscription_started&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/attorney-billing?status=subscription_cancelled`,
    }))
  }

  const openCustomerPortal = async () => {
    try {
      setActionLoading('portal')
      setError(null)
      const origin = window.location.origin
      const result = await createStripePortalSession({ returnUrl: `${origin}/attorney-billing` })
      if (!result.url) throw new Error('Stripe did not return a portal URL.')
      window.location.assign(result.url)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Unable to open the billing portal.')
      setActionLoading(null)
    }
  }

  const buyLeadCredits = () => {
    const origin = window.location.origin
    return redirectToStripe('lead-credits', () => createLeadCreditCheckoutSession({
      amount: 500,
      successUrl: `${origin}/attorney-billing?status=lead_credits_added&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${origin}/attorney-billing?status=lead_credits_cancelled`,
    }))
  }

  const submitDispute = async () => {
    try {
      setActionLoading('dispute')
      setError(null)
      const result = await submitLeadQualityDispute({
        leadId: disputeLeadId,
        disputeType,
        requestedResolution,
        reportReason: disputeReason,
        overallQuality: disputeType === 'spam' ? 'spam' : 'poor',
      })
      setDisputes((current) => [result.qualityReport, ...current])
      setDisputeLeadId('')
      setDisputeReason('')
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Unable to submit the dispute.')
    } finally {
      setActionLoading(null)
    }
  }

  const statusMessage = status === 'payment_method_saved'
    ? 'Payment method saved. Stripe will use this card for future ClearCaseIQ charges.'
    : status === 'subscription_started'
      ? 'Subscription started. Your CaseIQ plan is now being processed by Stripe.'
      : status === 'lead_credits_added'
        ? 'Lead credits checkout completed.'
        : status?.includes('cancelled')
          ? 'Stripe checkout was cancelled. No billing changes were made.'
          : null

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-brand-600">Attorney Billing</p>
            <h1 className="mt-1 text-3xl font-bold text-gray-900">Set up Stripe billing</h1>
            <p className="mt-2 max-w-2xl text-sm text-gray-600">
              Manage the credit card used for subscriptions, routing fees, and lead credits.
            </p>
          </div>
          <Link
            to="/attorney-dashboard"
            className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            Back to Dashboard
          </Link>
        </div>

        {statusMessage && (
          <div className={`mb-5 rounded-xl border px-4 py-3 text-sm ${
            status?.includes('cancelled')
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}>
            {statusMessage}
          </div>
        )}

        {error && (
          <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
          <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-xl font-semibold text-gray-900">Credit Card Setup</h2>
                <p className="mt-2 text-sm text-gray-600">
                  Securely add or update your card in Stripe. CaseIQ does not store card numbers.
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                {loading ? 'Loading...' : profile?.stripeCustomerId ? 'Stripe customer ready' : 'No card setup yet'}
              </span>
            </div>

            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              {billingCards.map((card) => (
                <div key={card.title} className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                  <p className="text-sm font-semibold text-gray-900">{card.title}</p>
                  <p className="mt-2 text-xs text-gray-600">{card.description}</p>
                </div>
              ))}
            </div>

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setShowCardForm((v) => !v)}
                disabled={actionLoading !== null}
                className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-60"
              >
                {showCardForm ? 'Hide Card Form' : 'Enter Card Here'}
              </button>
              <button
                type="button"
                onClick={startPaymentMethodSetup}
                disabled={actionLoading !== null}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              >
                {actionLoading === 'payment-method' ? 'Opening Stripe...' : 'Use Hosted Checkout'}
              </button>
              <button
                type="button"
                onClick={() => startSubscription(profile?.subscriptionTier || 'starter')}
                disabled={actionLoading !== null}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              >
                {actionLoading === 'subscription' ? 'Opening Stripe...' : 'Start Subscription'}
              </button>
              <button
                type="button"
                onClick={buyLeadCredits}
                disabled={actionLoading !== null}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              >
                {actionLoading === 'lead-credits' ? 'Opening Stripe...' : 'Buy $500 Lead Credits'}
              </button>
              {profile?.stripeCustomerId && (
                <button
                  type="button"
                  onClick={openCustomerPortal}
                  disabled={actionLoading !== null}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                >
                  {actionLoading === 'portal' ? 'Opening Stripe...' : 'Manage Subscription & Cards'}
                </button>
              )}
            </div>

            {showCardForm && (
              <div className="mt-5">
                <EmbeddedCardSetup
                  onSuccess={() => {
                    setShowCardForm(false)
                    getMyAttorneyProfile()
                      .then((data) => setProfile(data?.profile || data))
                      .catch(() => {})
                  }}
                  onCancel={() => setShowCardForm(false)}
                />
              </div>
            )}
          </section>

          <aside className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900">Billing Status</h2>
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="text-gray-500">Current plan</dt>
                <dd className="mt-1 font-semibold text-gray-900">
                  {profile?.subscriptionActive ? profile?.subscriptionTier || 'Active' : 'No active subscription'}
                </dd>
              </div>
              <div>
                <dt className="text-gray-500">Included cases remaining</dt>
                <dd className="mt-1 font-semibold text-gray-900">
                  {profile?.subscriptionRemainingCases == null ? 'None' : profile.subscriptionRemainingCases}
                </dd>
              </div>
              <div>
                <dt className="text-gray-500">Stripe customer</dt>
                <dd className="mt-1 break-all font-semibold text-gray-900">
                  {profile?.stripeCustomerId || 'Created when you add a card'}
                </dd>
              </div>
            </dl>
            <p className="mt-5 rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-600">
              After a card is saved, future routing fees can use Stripe off-session payment instead of asking for a new checkout each time.
            </p>
          </aside>
        </div>

        <section className="mt-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-gray-900">Fees &amp; Payments</h2>
              <p className="mt-2 max-w-2xl text-sm text-gray-600">
                Everything you&rsquo;ve paid ClearCaseIQ &mdash; routing fees, subscriptions, lead credits, and featured placement. Stripe also emails a receipt after each charge.
              </p>
            </div>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Total paid</p>
              <p className="mt-1 text-2xl font-bold text-gray-900">
                {historyLoading ? '—' : formatMoney(history?.summary.totalPaid ?? 0)}
              </p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Paid this month</p>
              <p className="mt-1 text-2xl font-bold text-gray-900">
                {historyLoading ? '—' : formatMoney(history?.summary.paidThisMonth ?? 0)}
              </p>
            </div>
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Payments</p>
              <p className="mt-1 text-2xl font-bold text-gray-900">
                {historyLoading ? '—' : history?.summary.paidCount ?? 0}
              </p>
            </div>
          </div>

          {history && Object.keys(history.summary.byType).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {Object.entries(history.summary.byType).map(([type, info]) => (
                <span key={type} className="rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700">
                  {info.label}: {formatMoney(info.amount)}
                </span>
              ))}
            </div>
          )}

          <div className="mt-6 overflow-x-auto">
            {historyLoading ? (
              <p className="py-6 text-center text-sm text-gray-500">Loading payment history…</p>
            ) : !history || history.payments.length === 0 ? (
              <p className="rounded-xl border border-dashed border-gray-200 py-8 text-center text-sm text-gray-500">
                No payments yet. Charges appear here after you accept a case or purchase an add-on.
              </p>
            ) : (
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Details</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {history.payments.map((p) => (
                    <tr key={p.id} className="text-gray-800">
                      <td className="whitespace-nowrap px-3 py-2 text-gray-600">{formatDate(p.createdAt)}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium">{p.typeLabel}</td>
                      <td className="px-3 py-2 text-gray-600">{p.description || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold">{formatMoney(p.amount)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(p)}`}>
                          {statusLabel(p)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {pilotEnabled && (
          <section className="mt-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-semibold text-gray-900">Lead-quality disputes</h2>
            <p className="mt-2 text-sm text-gray-600">
              Request review of a paid, accepted case within 30 days. CaseIQ will respond within 72 hours.
            </p>
            <div className="mt-4 grid gap-3 md:grid-cols-4">
              <select className="rounded-lg border border-gray-300 px-3 py-2 text-sm" value={disputeLeadId} onChange={(e) => setDisputeLeadId(e.target.value)}>
                <option value="">Choose paid case</option>
                {(history?.payments || []).filter((payment) => payment.paid && payment.leadId).map((payment) => (
                  <option key={payment.id} value={payment.leadId || ''}>{payment.description || payment.leadId}</option>
                ))}
              </select>
              <select className="rounded-lg border border-gray-300 px-3 py-2 text-sm" value={disputeType} onChange={(e) => setDisputeType(e.target.value as typeof disputeType)}>
                <option value="unreachable">Claimant unreachable</option>
                <option value="spam">Spam</option>
                <option value="duplicate">Duplicate</option>
                <option value="wrong_jurisdiction">Wrong jurisdiction</option>
                <option value="misrepresented">Misrepresented</option>
                <option value="other">Other</option>
              </select>
              <select className="rounded-lg border border-gray-300 px-3 py-2 text-sm" value={requestedResolution} onChange={(e) => setRequestedResolution(e.target.value as 'refund' | 'credit')}>
                <option value="refund">Request refund</option>
                <option value="credit">Request case credit</option>
              </select>
              <button type="button" className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!disputeLeadId || disputeReason.trim().length < 10 || actionLoading !== null} onClick={submitDispute}>
                {actionLoading === 'dispute' ? 'Submitting…' : 'Submit dispute'}
              </button>
            </div>
            <textarea className="mt-3 min-h-24 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" placeholder="Describe the quality issue (at least 10 characters)" value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} />
            {disputes.length > 0 && (
              <div className="mt-5 space-y-2">
                {disputes.map((dispute) => (
                  <div key={dispute.id} className="rounded-lg bg-gray-50 px-4 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>Case {dispute.leadId} · {dispute.disputeType?.replace(/_/g, ' ')}</span>
                      <span className="font-semibold capitalize">{dispute.status}{dispute.resolvedResolution ? ` · ${dispute.resolvedResolution}` : ''}</span>
                    </div>
                    {dispute.resolution && <p className="mt-1 text-gray-600">{dispute.resolution}</p>}
                    {dispute.refundPaymentLink && (
                      <a className="mt-1 inline-block font-medium text-brand-700 hover:underline" href={dispute.refundPaymentLink} target="_blank" rel="noreferrer">
                        View refund payment
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
