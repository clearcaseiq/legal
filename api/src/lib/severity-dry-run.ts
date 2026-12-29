/**
 * Read-only comparison of the attorney minimum-severity check before and after
 * the case-severity-level fix. It loads attorneys the way routing does, runs the
 * same eligibility filter with severity left out, then applies the old and new
 * severity rules to the result. Nothing is routed, offered, notified or written.
 */
import { prisma } from './prisma'
import {
  calculateMatchScore,
  filterEligibleAttorneys,
  type AttorneyForRouting,
  type CaseForRouting,
} from './routing'
import { caseSeverityLevel, meetsMinimumSeverity, type CaseSeverityLevel } from './case-severity-level'

/** The removed rule: `facts.severity || injuries[0].severity || 0`. */
export function legacySeverity(facts: any): number {
  return Number(facts?.severity || facts?.injuries?.[0]?.severity || 0) || 0
}

function legacySeverityFit(level: number, minimum: number | null): number {
  if (minimum === null) return 1
  return level >= minimum ? 1 : Math.max(0, (level / minimum) * 0.7)
}

function newSeverityFit(severity: CaseSeverityLevel, minimum: number | null): number {
  if (minimum === null || minimum <= 0) return 1
  if (severity.level === null) return 0.5
  return severity.level >= minimum ? 1 : Math.max(0, (severity.level / minimum) * 0.7)
}

/** Severity fit reaches the overall score only as fit 0.35 x tier appetite 0.2 x severity 0.15. */
const SEVERITY_FIT_WEIGHT = 0.35 * 0.2 * 0.15

export interface DryRunCase {
  assessmentId: string
  claimType: string
  venue: string
  severity: CaseSeverityLevel
  legacyLevel: number
  eligibleIgnoringSeverity: number
  candidatesBefore: string[]
  candidatesAfter: string[]
  gained: string[]
  lost: string[]
  unknownSeverityPasses: string[]
  topBefore: string[]
  topAfter: string[]
}

export interface DryRunReport {
  attorneys: { total: number; withMinimum: Array<{ id: string; minimum: number }> }
  cases: DryRunCase[]
  summary: {
    cases: number
    casesWithCandidateChange: number
    casesWithTopChange: number
    bySource: Record<string, number>
    byLevel: Record<string, number>
    candidatesBefore: number
    candidatesAfter: number
    attorneysGainingCases: Record<string, number>
    attorneysLosingCases: Record<string, number>
  }
}

const rank = (rows: Array<{ id: string; score: number }>) =>
  [...rows].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).map((r) => r.id)

export async function runSeverityDryRun(options: { since?: Date; limit?: number; topN?: number } = {}): Promise<DryRunReport> {
  const topN = options.topN ?? 3
  const attorneys = await prisma.attorney.findMany({
    where: { isActive: true, isVerified: true },
    include: { attorneyProfile: true },
  })
  const forRouting: AttorneyForRouting[] = attorneys.map((a: any) => ({
    id: a.id,
    isActive: a.isActive,
    isVerified: a.isVerified,
    specialties: a.specialties,
    responseTimeHours: a.responseTimeHours,
    averageRating: a.averageRating,
    totalReviews: a.totalReviews,
    subscriptionTier: null,
    pricingModel: null,
    paymentModel: null,
    attorneyProfile: a.attorneyProfile
      ? {
          jurisdictions: a.attorneyProfile.jurisdictions,
          excludedCaseTypes: a.attorneyProfile.excludedCaseTypes,
          languages: a.attorneyProfile.languages,
          minInjurySeverity: a.attorneyProfile.minInjurySeverity,
          minDamagesRange: a.attorneyProfile.minDamagesRange,
          maxDamagesRange: a.attorneyProfile.maxDamagesRange,
          // Capacity changes daily and is not what this run measures.
          maxCasesPerWeek: null,
          maxCasesPerMonth: null,
          intakeHours: a.attorneyProfile.intakeHours,
          successRate: a.attorneyProfile.successRate,
          averageSettlement: a.attorneyProfile.averageSettlement,
          totalCases: a.attorneyProfile.totalCases,
          yearsExperience: a.attorneyProfile.yearsExperience,
        }
      : null,
    currentCasesWeek: 0,
    currentCasesMonth: 0,
  }))
  const minimumOf = new Map(forRouting.map((a) => [a.id, a.attorneyProfile?.minInjurySeverity ?? null]))
  const ignoringSeverity = forRouting.map((a) =>
    a.attorneyProfile ? { ...a, attorneyProfile: { ...a.attorneyProfile, minInjurySeverity: null } } : a)
  const original = new Map(forRouting.map((a) => [a.id, a]))

  const assessments = await prisma.assessment.findMany({
    where: options.since ? { createdAt: { gte: options.since } } : {},
    orderBy: { createdAt: 'desc' },
    take: options.limit ?? 500,
    select: {
      id: true,
      claimType: true,
      venueState: true,
      venueCounty: true,
      facts: true,
      predictions: { orderBy: { createdAt: 'desc' }, take: 1, select: { viability: true, bands: true } },
    },
  })

  const cases: DryRunCase[] = []
  for (const a of assessments as any[]) {
    let facts: any
    try {
      facts = a.facts ? JSON.parse(a.facts) : undefined
    } catch {
      facts = undefined
    }
    const caseData: CaseForRouting = {
      id: a.id,
      claimType: a.claimType,
      venueState: a.venueState,
      venueCounty: a.venueCounty ?? undefined,
      facts,
      prediction: a.predictions[0]
        ? { viability: safeJson(a.predictions[0].viability), bands: safeJson(a.predictions[0].bands) }
        : undefined,
    }
    const severity = caseSeverityLevel(facts)
    const legacyLevel = legacySeverity(facts)
    const { eligible } = await filterEligibleAttorneys(ignoringSeverity, caseData)

    const before: Array<{ id: string; score: number }> = []
    const after: Array<{ id: string; score: number }> = []
    const unknownSeverityPasses: string[] = []
    for (const candidate of eligible) {
      const minimum = minimumOf.get(candidate.id) ?? null
      const attorney = original.get(candidate.id)!
      const scored = calculateMatchScore(attorney, caseData).overall
      const fitAfter = newSeverityFit(severity, minimum)
      const fitBefore = legacySeverityFit(legacyLevel, minimum)
      if (minimum === null || legacyLevel >= minimum) {
        before.push({ id: candidate.id, score: scored - SEVERITY_FIT_WEIGHT * (fitAfter - fitBefore) })
      }
      const check = meetsMinimumSeverity(severity, minimum)
      if (check.eligible) {
        after.push({ id: candidate.id, score: scored })
        if (check.unknown && minimum !== null && minimum > 0) unknownSeverityPasses.push(candidate.id)
      }
    }
    const candidatesBefore = rank(before)
    const candidatesAfter = rank(after)
    cases.push({
      assessmentId: a.id,
      claimType: a.claimType,
      venue: [a.venueCounty, a.venueState].filter(Boolean).join(', '),
      severity,
      legacyLevel,
      eligibleIgnoringSeverity: eligible.length,
      candidatesBefore,
      candidatesAfter,
      gained: candidatesAfter.filter((id) => !candidatesBefore.includes(id)),
      lost: candidatesBefore.filter((id) => !candidatesAfter.includes(id)),
      unknownSeverityPasses,
      topBefore: candidatesBefore.slice(0, topN),
      topAfter: candidatesAfter.slice(0, topN),
    })
  }

  const count = (values: string[]) => values.reduce<Record<string, number>>((acc, v) => ((acc[v] = (acc[v] ?? 0) + 1), acc), {})
  return {
    attorneys: {
      total: forRouting.length,
      withMinimum: forRouting
        .filter((a) => (a.attorneyProfile?.minInjurySeverity ?? 0) > 0)
        .map((a) => ({ id: a.id, minimum: a.attorneyProfile!.minInjurySeverity! })),
    },
    cases,
    summary: {
      cases: cases.length,
      casesWithCandidateChange: cases.filter((c) => c.gained.length + c.lost.length > 0).length,
      casesWithTopChange: cases.filter((c) => c.topBefore.join() !== c.topAfter.join()).length,
      bySource: count(cases.map((c) => c.severity.source)),
      byLevel: count(cases.map((c) => String(c.severity.level ?? 'unknown'))),
      candidatesBefore: cases.reduce((n, c) => n + c.candidatesBefore.length, 0),
      candidatesAfter: cases.reduce((n, c) => n + c.candidatesAfter.length, 0),
      attorneysGainingCases: count(cases.flatMap((c) => c.gained)),
      attorneysLosingCases: count(cases.flatMap((c) => c.lost)),
    },
  }
}

function safeJson(raw: unknown) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return undefined
  }
}
