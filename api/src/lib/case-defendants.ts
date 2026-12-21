/**
 * Who the case is against. Defendants live in three places: the Parties tab
 * rows (`LiabilityDefendant`), the Liability tab record, and the defendant's
 * insurance policy; the intake answers are only a starting guess. Every surface
 * that names the defendant or asks whether one is known reads this resolver,
 * so the header can no longer say "Not yet identified" beside a Parties tab
 * that lists one.
 */

export type DefendantSource = 'parties' | 'liability' | 'policy' | 'intake'

export type ResolvedDefendant = { name: string; source: DefendantSource }

type Recorded = { name?: string | null }
type Policy = { insuredParty?: string | null; insuredName?: string | null }

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  return v.length >= 2 ? v : null
}

const INTAKE_PATHS: Array<(facts: Record<string, any>) => unknown> = [
  (f) => f?.defendant?.name,
  (f) => f?.defendant?.fullName,
  (f) => f?.liability?.defendantName,
  (f) => f?.liability?.atFaultParty,
  (f) => f?.incident?.defendantName,
  (f) => f?.incident?.otherDriverName,
  (f) => f?.product?.manufacturer,
  (f) => f?.product?.brand,
]

export function resolveDefendants(args: {
  facts: Record<string, any>
  recorded?: Recorded[]
  liabilityDefendantName?: string | null
  policies?: Policy[]
}): ResolvedDefendant[] {
  const parties = (args.recorded ?? [])
    .map((r) => clean(r.name))
    .filter((n): n is string => Boolean(n))
  if (parties.length) return parties.map((name) => ({ name, source: 'parties' }))

  const fromLiability = clean(args.liabilityDefendantName)
  if (fromLiability) return [{ name: fromLiability, source: 'liability' }]

  const fromPolicy = clean(
    (args.policies ?? []).find((p) => String(p?.insuredParty || '').toLowerCase() === 'defendant')?.insuredName,
  )
  if (fromPolicy) return [{ name: fromPolicy, source: 'policy' }]

  for (const read of INTAKE_PATHS) {
    const name = clean(read(args.facts))
    if (name) return [{ name, source: 'intake' }]
  }
  return []
}
