/**
 * Firm analytics derived the same way as the web Analytics tab
 * (app/src/components/AttorneyDashboardAnalyticsTab.tsx), from the dashboard
 * payload, the analytics intelligence endpoint and the decision summary.
 * Thresholds are the web's default heuristics (app/src/lib/heuristics.ts).
 */

const DEMAND_READY_MIN = 85
const ACCEPTANCE = { excellentMin: 75, strongMin: 50 }
const RESPONSE_SPEED = { excellentMin: 0.85, strongMin: 0.65 }
const MARKETPLACE_RANK = { top5Min: 90, top10Min: 80, top25Min: 70 }

type AnyRecord = Record<string, any>

export type RoiRow = { key: string; value: number }

export type FirmAnalytics = {
  acceptanceRate: number
  consultRate: number
  retainRate: number
  profileScore: number
  labels: { responseSpeed: string; acceptance: string; satisfaction: string; overall: string }
  pulse: { avgReadiness: number; demandReady: number; docBlocked: number; overdueTasks: number; staleContact: number }
  funnel: { received: number; accepted: number; consulted: number; retained: number }
  pipeline: { openCaseFees: number; inNegotiation: number; demandReady: number; projectedRetained: number }
  caseLevel: { netOutcome: number; avgDurationDays: number | null; settlementEfficiency: number | null }
  projection: { newMatches: number; retainedCases: number; feePipeline: number; confidence: string }
  profitByCaseType: RoiRow[]
  attorneyPerformance: Array<{ key: string; name: string; retainedPct: number | null }>
  roiByInsurer: RoiRow[]
  roiByVenue: RoiRow[]
  roiByAdjuster: RoiRow[]
  decisions: { total: number; overrideRate: number; avgConfidence: number; outcomes: number; topRationales: string[] } | null
}

const n = (v: unknown) => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

function rateLabel(score: number, bands: { excellentMin: number; strongMin: number }) {
  if (score >= bands.excellentMin) return 'Excellent'
  if (score >= bands.strongMin) return 'Strong'
  if (score > 0) return 'Improving'
  return 'No data yet'
}

function rankLabel(score: number) {
  if (score >= MARKETPLACE_RANK.top5Min) return 'Excellent'
  if (score >= MARKETPLACE_RANK.top10Min) return 'Strong'
  if (score >= MARKETPLACE_RANK.top25Min) return 'Good'
  if (score > 0) return 'Building'
  return 'Not scored yet'
}

/** The intelligence endpoint returns keyed objects; older payloads may send arrays. */
function entries(value: unknown): Array<[string, AnyRecord]> {
  if (Array.isArray(value)) return value.map((row, i) => [String(row?.claimType ?? row?.key ?? row?.name ?? i), row ?? {}])
  if (value && typeof value === 'object') return Object.entries(value as Record<string, AnyRecord>)
  return []
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

export function computeFirmAnalytics(dashboardData: AnyRecord | null | undefined, intel: AnyRecord | null | undefined, decisionSummary?: AnyRecord | null, now = Date.now()): FirmAnalytics {
  const d = dashboardData || {}
  const leads: AnyRecord[] = Array.isArray(d.recentLeads) ? d.recentLeads : []
  const readiness = (lead: AnyRecord) => n(lead?.demandReadiness?.score)
  const blockers = (lead: AnyRecord): AnyRecord[] => (Array.isArray(lead?.demandReadiness?.blockers) ? lead.demandReadiness.blockers : [])

  const avgReadiness = leads.length ? Math.round(leads.reduce((s, l) => s + readiness(l), 0) / leads.length) : 0
  const demandReady = leads.filter((l) => readiness(l) >= DEMAND_READY_MIN).length
  const docBlocked = leads.filter((l) =>
    blockers(l).some((b) => {
      const key = String(b.key || b.type || '')
      return key === 'missing_documents' || key.includes('document') || key.includes('records') || key.includes('report')
    }),
  ).length
  const overdueTasks = leads.reduce((s, l) => s + n(l?.demandReadiness?.overdueTaskCount), 0)
  const staleContact = leads.filter((l) => blockers(l).some((b) => (b.key || b.type) === 'stale_contact')).length

  const funnel = d.funnel || {}
  const active = d.activeCases || {}
  const lifetimeReceived = n(d.dashboard?.totalLeadsReceived)
  const lifetimeAccepted = n(d.dashboard?.totalLeadsAccepted)
  const received = lifetimeReceived > 0 ? lifetimeReceived : n(funnel.matched ?? leads.length)
  const accepted = lifetimeReceived > 0 ? lifetimeAccepted : n(funnel.accepted)
  const consulted = n(funnel.consultScheduled ?? funnel.consulted ?? active.consultScheduled)
  const retained = n(funnel.retained ?? active.retained)
  const acceptanceRate = received > 0 ? Math.min(100, Math.round((accepted / received) * 100)) : 0
  const consultRate = accepted > 0 ? Math.min(100, Math.round((consulted / accepted) * 100)) : 0
  const retainRate = consulted > 0 ? Math.min(100, Math.round((retained / consulted) * 100)) : 0

  const openCaseFees = Math.round(n(d.pipelineValue))
  const inNegotiation = leads.filter((l) => ['consulted', 'retained'].includes(l?.status || '')).length
  const liveConversion = n(d.analytics?.conversionRate) / 100
  const forecastRate = liveConversion || (received > 0 ? retained / received : 0)
  const projectedRetained = Math.round(Math.max(accepted, consulted) * forecastRate)

  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000
  const last30 = leads.filter((l) => (l?.submittedAt ? new Date(l.submittedAt).getTime() : 0) >= thirtyDaysAgo).length
  const newMatches = Math.round(last30 || (Array.isArray(d.newCaseMatches) ? d.newCaseMatches.length : 0))
  const retainedCases = Math.round(newMatches * forecastRate)
  const avgFee = n(d.analytics?.averageFee) || (accepted > 0 ? openCaseFees / accepted : 0)
  const confidence = received === 0 ? 'No data yet' : received >= 20 ? 'High' : received >= 5 ? 'Medium' : 'Low'

  const attorney = d.dashboard?.attorney || {}
  const profile = attorney.attorneyProfile || attorney.profile || {}
  const rating = n(d.qualityMetrics?.rating ?? d.roiAnalytics?.attorneyRating ?? profile.averageRating ?? attorney.averageRating)
  const responseHours = n(attorney.responseTimeHours)
  const derivedSpeed = responseHours > 0 ? clamp01(1 - Math.min(responseHours, 48) / 48) : 0
  const responseSpeed = n(profile.responseSpeedScore ?? derivedSpeed)
  const profileAcceptance = n(profile.historicalAcceptanceRate ?? acceptanceRate / 100)
  const conversionScore = n(profile.recentConversionScore ?? liveConversion)
  const profileScore = Math.round(
    Math.min(100, Math.max(0, clamp01(rating / 5) * 35 + clamp01(responseSpeed) * 20 + clamp01(profileAcceptance) * 25 + clamp01(conversionScore) * 20)),
  )

  const caseLevel: AnyRecord[] = Array.isArray(intel?.caseLevel) ? intel!.caseLevel : []
  const firm = intel?.firmLevel || {}
  const roi = (value: unknown): RoiRow[] => entries(value).map(([key, m]) => ({ key, value: n(m.roi) }))

  const ds = decisionSummary?.attorney
  return {
    acceptanceRate,
    consultRate,
    retainRate,
    profileScore,
    labels: {
      responseSpeed: rateLabel(responseSpeed, RESPONSE_SPEED),
      acceptance: rateLabel(acceptanceRate, ACCEPTANCE),
      satisfaction: rating >= 4.5 ? 'Excellent' : rating >= 4 ? 'Strong' : rating > 0 ? 'Improving' : 'No data yet',
      overall: rankLabel(profileScore),
    },
    pulse: { avgReadiness, demandReady, docBlocked, overdueTasks, staleContact },
    funnel: { received, accepted, consulted, retained },
    pipeline: { openCaseFees, inNegotiation, demandReady, projectedRetained },
    caseLevel: {
      netOutcome: caseLevel.reduce((s, c) => s + n(c.outcome) - n(c.cost), 0),
      avgDurationDays: caseLevel.length ? Math.round(caseLevel.reduce((s, c) => s + n(c.durationDays), 0) / caseLevel.length) : null,
      settlementEfficiency: caseLevel.length ? Math.round(caseLevel.reduce((s, c) => s + n(c.settlementEfficiency), 0) / caseLevel.length) : null,
    },
    projection: { newMatches, retainedCases, feePipeline: Math.round(retainedCases * avgFee), confidence },
    profitByCaseType: entries(firm.profitabilityByCaseType).map(([key, m]) => ({ key, value: n(m.profit ?? m.netProfit ?? m.fees) })),
    attorneyPerformance: entries(firm.attorneyPerformance).map(([key, m]) => ({
      key,
      name: String(m.name || 'Unassigned'),
      retainedPct: n(m.total) > 0 ? Math.round((n(m.retained) / n(m.total)) * 100) : null,
    })),
    roiByInsurer: roi(firm.roiByInsurer),
    roiByVenue: roi(firm.roiByVenue),
    roiByAdjuster: roi(firm.roiByAdjuster),
    decisions: ds
      ? {
          total: n(ds.totalDecisions),
          overrideRate: n(ds.overrideRate),
          avgConfidence: n(ds.avgConfidence),
          outcomes: ds.outcomeCounts ? Object.values(ds.outcomeCounts as Record<string, unknown>).reduce<number>((s, v) => s + n(v), 0) : 0,
          topRationales: Array.isArray(ds.topRationales) ? ds.topRationales.map(String) : [],
        }
      : null,
  }
}
