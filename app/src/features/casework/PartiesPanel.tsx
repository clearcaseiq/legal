/**
 * Parties tab: every defendant and witness on the case, each added with its own
 * + button. Defendants are the same records the Liability tab allocates fault
 * to; witnesses are the case's witness-statement evidence items.
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2, Users, UserRound } from 'lucide-react'
import { getLeadLiability, type LiabilityParties, type LiabilityResponse } from '../../lib/api'
import { useCaseChanged } from '../../lib/realtime'
import { DefendantList, WitnessList } from './LiabilityLists'

export default function PartiesPanel({ leadId, onChanged }: { leadId: string; onChanged?: () => void }) {
  const [data, setData] = useState<LiabilityResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await getLeadLiability(leadId))
      setError(null)
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not load the parties on this case.')
    }
  }, [leadId])

  useEffect(() => {
    void load()
  }, [load])

  useCaseChanged(leadId, load, { kinds: ['LiabilityDefendant', 'LiabilityEvidenceItem', 'InsuranceDetail'] })

  const applyParties = (parties: LiabilityParties) => {
    setData((prev) => (prev ? { ...prev, ...parties } : prev))
    onChanged?.()
  }

  if (error) return <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>
  if (!data) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading parties…
      </div>
    )
  }

  const witnessCount = data.evidence.filter((e) => e.type === 'witness_statement').length

  return (
    <div className="max-w-3xl space-y-6">
      <section>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Users className="h-4 w-4 text-slate-400" /> Defendants{data.defendants.length ? ` (${data.defendants.length})` : ''}
        </h3>
        <p className="mt-0.5 text-xs text-slate-500">Each person or company being held responsible. Fault shares and linked policies also show on the Liability tab.</p>
        <div className="mt-3">
          <DefendantList leadId={leadId} items={data.defendants} policies={data.policies} onChanged={applyParties} />
        </div>
      </section>

      <section className="border-t border-slate-100 pt-5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <UserRound className="h-4 w-4 text-slate-400" /> Witnesses{witnessCount ? ` (${witnessCount})` : ''}
        </h3>
        <p className="mt-0.5 text-xs text-slate-500">People who saw the incident. Send each one a secure link to upload a statement, photos or video.</p>
        <div className="mt-3">
          <WitnessList leadId={leadId} items={data.evidence} onChanged={applyParties} />
        </div>
      </section>
    </div>
  )
}
