/**
 * One place to ask both sides for insurance: the client (their own policy and
 * whatever they have on the other party's) through the Requested Documents
 * list, and the at-fault party, their insurer, or opposing counsel through a
 * secure upload link. Reuses the existing document-request endpoints.
 */
import { useState } from 'react'
import { Send, X } from 'lucide-react'
import ModalPortal from '../../components/ModalPortal'
import { createDocumentRequest, createOpposingDocumentRequest, type OpposingDocRole } from '../../lib/api'

const CLIENT_DOCS = [
  'insurance',
  'dec_page',
  "custom:Other party's insurance information (photo of their insurance card or the exchange-of-information slip)",
]

const CLIENT_MESSAGE =
  'Please upload your own auto and health insurance cards and your auto policy declarations page. ' +
  "If you have anything on the other party's insurance (their insurance card, the information you exchanged at the scene, or a letter from their insurer), upload that too."

const DEFENDANT_MESSAGE =
  'We represent the claimant in this matter. Please provide the liability insurance carrier, policy number, claim number, ' +
  'and the declarations page showing coverage limits for any policy that may cover this incident.'

export default function RequestInsuranceModal({
  leadId,
  onClose,
  onSent,
}: {
  leadId: string
  onClose: () => void
  onSent: (summary: string) => void
}) {
  const [askClient, setAskClient] = useState(true)
  const [clientMessage, setClientMessage] = useState(CLIENT_MESSAGE)
  const [askDefendant, setAskDefendant] = useState(true)
  const [recipientRole, setRecipientRole] = useState<OpposingDocRole>('insurer')
  const [recipientName, setRecipientName] = useState('')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [defendantMessage, setDefendantMessage] = useState(DEFENDANT_MESSAGE)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const defendantReady = !askDefendant || (recipientName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim()))
  const canSend = (askClient || askDefendant) && defendantReady && !sending

  const send = async () => {
    setSending(true)
    setError(null)
    const sent: string[] = []
    try {
      if (askClient) {
        await createDocumentRequest(leadId, { requestedDocs: CLIENT_DOCS, customMessage: clientMessage.trim() || undefined })
        sent.push('your client')
      }
      if (askDefendant) {
        await createOpposingDocumentRequest(leadId, {
          requestedDocs: ['insurance_policy'],
          customMessage: defendantMessage.trim() || undefined,
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          recipientRole,
        })
        sent.push(recipientName.trim())
      }
      onSent(`Insurance details requested from ${sent.join(' and ')}. Track them under Documents → Requests.`)
    } catch (err: any) {
      const reason = err?.response?.data?.error || 'Could not send the request.'
      setError(sent.length ? `Sent to ${sent.join(' and ')}, but the other request failed: ${reason}` : reason)
    } finally {
      setSending(false)
    }
  }

  const fieldCls =
    'w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100'

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="request-insurance-title">
        <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white shadow-xl">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 id="request-insurance-title" className="text-base font-semibold text-slate-900">Request insurance details</h2>
              <p className="mt-0.5 text-sm text-slate-500">Ask both sides for the policies that cover this claim.</p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="space-y-5 px-5 py-4">
            <section className="space-y-2">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={askClient} onChange={(e) => setAskClient(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
                <span>
                  <span className="block text-sm font-semibold text-slate-900">Client</span>
                  <span className="block text-xs text-slate-500">
                    Their insurance cards and declarations page, plus anything they have on the other party's insurer. Appears on their Requested Documents list.
                  </span>
                </span>
              </label>
              {askClient ? (
                <textarea value={clientMessage} onChange={(e) => setClientMessage(e.target.value)} rows={3} maxLength={4000} className={fieldCls} aria-label="Message to client" />
              ) : null}
            </section>

            <section className="space-y-2">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={askDefendant} onChange={(e) => setAskDefendant(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
                <span>
                  <span className="block text-sm font-semibold text-slate-900">Defendant side</span>
                  <span className="block text-xs text-slate-500">
                    Carrier, policy and claim numbers, and the declarations page. They get a secure link to upload; no account needed.
                  </span>
                </span>
              </label>
              {askDefendant ? (
                <div className="space-y-2">
                  <div className="grid gap-2 sm:grid-cols-3">
                    <select
                      value={recipientRole}
                      onChange={(e) => setRecipientRole(e.target.value as OpposingDocRole)}
                      className={fieldCls}
                      aria-label="Recipient type"
                    >
                      <option value="insurer">Insurer / adjuster</option>
                      <option value="defendant">Defendant</option>
                      <option value="opposing_counsel">Opposing counsel</option>
                    </select>
                    <input value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="Name" maxLength={200} className={fieldCls} aria-label="Recipient name" />
                    <input
                      type="email"
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="Email"
                      className={fieldCls}
                      aria-label="Recipient email"
                    />
                  </div>
                  <textarea value={defendantMessage} onChange={(e) => setDefendantMessage(e.target.value)} rows={3} maxLength={4000} className={fieldCls} aria-label="Message to defendant side" />
                </div>
              ) : null}
            </section>

            {error ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void send()}
              disabled={!canSend}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" /> {sending ? 'Sending…' : 'Send requests'}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  )
}
