/**
 * What an attorney sees of a case before acquiring it.
 *
 * Nothing the claimant typed is shown before acquisition. Their story can name
 * anyone (themselves, a witness, their child, their employer) in any spelling,
 * and no redaction list can be complete, so free text is withheld rather than
 * scrubbed. The attorney instead gets a description assembled here from the
 * structured answers (enum codes, numbers, booleans), the valuation, and the
 * evidence categories. It is deterministic and makes no model calls.
 */

export interface PrePurchaseSummary {
  headline: string
  text: string
  incident: {
    claimType: string | null
    subtype: string | null
    circumstances: string[]
    state: string | null
    county: string | null
    incidentMonth: string | null
    monthsSinceIncident: number | null
  }
  liability: {
    faultBelief: string | null
    comparativeFault: string | null
    comparativeNegligencePct: number | null
    indicators: string[]
  }
  injuries: {
    overallSeverity: string | null
    bodyParts: Array<{ part: string; severity: string | null }>
    diagnoses: string[]
    flags: string[]
  }
  treatment: {
    types: string[]
    imaging: string[]
    procedures: string[]
    surgeryStatus: string | null
    futureTreatment: string[]
  }
  damages: {
    medicalCharges: string | null
    medicalSource: string | null
    billsComplete: boolean | null
    futureMedical: string | null
    wageLoss: string | null
    propertyDamage: string | null
    totalReported: string | null
  }
  insurance: {
    otherPartyInsured: string | null
    policyLimit: string | null
    coverages: string[]
  }
  evidence: { total: number; byCategory: Record<string, number> }
  valuation: {
    viability: number | null
    low: number | null
    median: number | null
    high: number | null
  }
  weaknesses: string[]
}

/** An answer intake recorded as a code (`rear_end`, `mostly_me`, `50000`), not something the claimant typed. */
export const CODE_RE = /^[a-z0-9][a-z0-9_\-.:/+]{0,63}$/
const STATE_RE = /^[A-Z]{2}$/
const ISO_DATE_RE = /^(\d{4})-(\d{2})(-\d{2})?/

function parse(raw: unknown): any {
  if (typeof raw !== 'string') return raw ?? null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function code(value: unknown): string | null {
  return typeof value === 'string' && CODE_RE.test(value.trim()) ? value.trim() : null
}

function codes(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value == null ? [] : [value]
  return [...new Set(list.map(code).filter((v): v is string => !!v && v !== 'none' && v !== 'unspecified'))]
}

function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN
  return Number.isFinite(n) ? n : null
}

export function humanize(value: string): string {
  return value.replace(/[_-]+/g, ' ').trim()
}

const RANGES: Array<[number, string]> = [
  [5_000, 'under $5k'],
  [10_000, '$5k–$10k'],
  [25_000, '$10k–$25k'],
  [50_000, '$25k–$50k'],
  [100_000, '$50k–$100k'],
  [250_000, '$100k–$250k'],
  [500_000, '$250k–$500k'],
  [1_000_000, '$500k–$1M'],
]

export function dollarRange(value: number | null): string | null {
  if (value == null || value <= 0) return null
  for (const [ceiling, label] of RANGES) if (value < ceiling) return label
  return '$1M+'
}

const SEVERITY_RANK: Record<string, number> = { mild: 1, minor: 1, moderate: 2, severe: 3, serious: 3, critical: 4, catastrophic: 4 }

const TRUTHY = new Set(['yes', 'true', 'y'])

/** Liability answers that help the claimant when present. Keys are intake branch codes. */
const LIABILITY_INDICATORS: Record<string, string> = {
  policeReport: 'police report filed',
  police_report: 'police report filed',
  citationIssued: 'other party cited',
  citation_issued: 'other party cited',
  otherDriverCited: 'other party cited',
  witnesses: 'witnesses identified',
  hasWitnesses: 'witnesses identified',
  dashcam: 'dashcam or video',
  videoFootage: 'dashcam or video',
  surveillance: 'surveillance footage',
  incidentReport: 'incident report filed',
  incident_report: 'incident report filed',
  photos: 'scene photos',
  admittedFault: 'other party admitted fault',
}

function months(from: string | null, now: Date): number | null {
  const m = from ? ISO_DATE_RE.exec(from) : null
  if (!m) return null
  const diff = (now.getUTCFullYear() - Number(m[1])) * 12 + (now.getUTCMonth() + 1 - Number(m[2]))
  return diff >= 0 ? diff : null
}

function list(items: string[], max = 6): string {
  const shown = items.slice(0, max).map(humanize)
  if (shown.length <= 1) return shown.join('')
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

export function buildPrePurchaseSummary(assessment: Record<string, any>, now: Date = new Date()): PrePurchaseSummary {
  const facts = parse(assessment.facts) || {}
  const incident = facts.incident || {}
  const liability = facts.liability && typeof facts.liability === 'object' ? facts.liability : {}
  const injuries: any[] = Array.isArray(facts.injuries) ? facts.injuries : []
  const treatment: any[] = Array.isArray(facts.treatment) ? facts.treatment : []
  const damages = facts.damages || {}
  const insurance = facts.insurance || {}

  const claimType = code(assessment.claimType) || code(facts.claimType)
  const subtype = code(facts.caseSubtype) || code(incident.caseSubtype) || code(facts.caseTaxonomy?.caseSubtype)
  const circumstances = codes([...(facts.incidentTags || []), ...(incident.incidentTags || []), ...(facts.caseTaxonomy?.incidentTags || [])])
    .filter((t) => t !== claimType && t !== subtype)
  const state = [assessment.venueState, facts.venue?.state].find((s) => typeof s === 'string' && STATE_RE.test(s.trim()))?.trim() ?? null
  const countyRaw = [assessment.venueCounty, facts.venue?.county].find((c) => typeof c === 'string' && /^[A-Za-z .'-]{2,40}$/.test(c.trim()))
  const county = countyRaw ? countyRaw.trim().replace(/\s+county$/i, '') : null
  const dateMatch = typeof incident.date === 'string' ? ISO_DATE_RE.exec(incident.date) : null
  const incidentMonth = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}` : null
  const monthsSinceIncident = months(incidentMonth, now)

  const faultBelief = code(liability.faultBelief) || code(liability.fault)
  const comparativeFault = code(liability.comparativeFault)
  const cn = num(liability.comparativeNegligence)
  const comparativeNegligencePct = cn == null ? null : Math.round((cn <= 1 ? cn * 100 : cn))
  const indicators = [
    ...new Set(
      Object.entries(LIABILITY_INDICATORS)
        .filter(([key]) => liability[key] === true || (typeof liability[key] === 'string' && TRUTHY.has(liability[key].toLowerCase())))
        .map(([, label]) => label)
    ),
  ]
  if (faultBelief === 'other_driver' || faultBelief === 'other_party' || faultBelief === 'mostly_them') indicators.unshift('claimant reports the other party at fault')

  const bodyParts = injuries.flatMap((i) => (Array.isArray(i?.bodyParts) ? i.bodyParts : []))
    .map((b: any) => ({ part: code(typeof b === 'string' ? b : b?.part), severity: code(b?.severity) }))
    .filter((b): b is { part: string; severity: string | null } => !!b.part)
    .map((b) => ({ part: b.part, severity: b.severity === 'unspecified' ? null : b.severity }))
  const severities = [...injuries.map((i) => code(i?.description) || code(i?.severity)), ...bodyParts.map((b) => b.severity)]
    .filter((s): s is string => !!s && s in SEVERITY_RANK)
  const overallSeverity = severities.sort((a, b) => SEVERITY_RANK[b] - SEVERITY_RANK[a])[0] ?? null
  const diagnoses = codes(injuries.flatMap((i) => i?.diagnoses || []))
  const flags = [
    injuries.some((i) => i?.fracture === true) && 'fracture',
    injuries.some((i) => i?.tbi === true) && 'traumatic brain injury',
    injuries.some((i) => i?.concussionSymptoms === true || code(i?.concussionSymptoms) === 'yes') && 'concussion symptoms',
  ].filter((f): f is string => !!f)
  const priorInjury = injuries.some((i) => i?.priorInjury === true || code(i?.priorInjury) === 'yes')

  const byType = (t: string) => treatment.filter((x) => code(x?.type) === t)
  const types = codes(treatment.map((t) => t?.type)).filter(
    (t) => !['imaging', 'procedure', 'future_treatment', 'surgery_status', 'shoulder_finding', 'back_finding', 'other_tx'].includes(t)
  )
  const imaging = codes(byType('imaging').map((t) => t?.imaging))
  const procedures = codes(byType('procedure').map((t) => t?.procedure))
  const futureTreatment = codes(byType('future_treatment').map((t) => t?.recommendation))
  const surgeryStatus = code(byType('surgery_status')[0]?.status)

  const med = num(damages.med_charges)
  const wage = num(damages.wage_loss) ?? num(damages.estimated_wage_loss)
  const future = num(damages.future_medical)
  const property = num(damages.estimated_property_damage)
  const total = [med, wage, future, property].reduce<number>((sum, v) => sum + (v ?? 0), 0)

  const policyLimitNum = num(insurance.policy_limit)
  const policyLimit = code(insurance.defendant_coverage_limits) === 'state_minimum' ? 'state minimum' : policyLimitNum ? `$${policyLimitNum.toLocaleString('en-US')}` : null
  const coverages = [
    (insurance.has_um_uim_coverage === true || code(insurance.um_uim) === 'yes') && 'UM/UIM',
    (insurance.has_pip_coverage === true || code(insurance.pip_coverage) === 'yes') && 'PIP',
    (insurance.has_med_pay_coverage === true || code(insurance.med_pay_coverage) === 'yes') && 'MedPay',
    code(insurance.health_coverage) === 'yes' && 'health insurance',
  ].filter((c): c is string => !!c)

  const evidenceLoaded = Array.isArray(assessment.evidenceFiles)
  const evidenceRows: any[] = evidenceLoaded ? assessment.evidenceFiles : []
  const byCategory: Record<string, number> = {}
  for (const row of evidenceRows) {
    const cat = code(row?.category) || 'other'
    byCategory[cat] = (byCategory[cat] || 0) + 1
  }

  const prediction = Array.isArray(assessment.predictions) ? assessment.predictions[0] : null
  const viability = parse(prediction?.viability)
  const bands = parse(prediction?.bands)
  const valuation = {
    viability: num(viability?.overall),
    low: num(bands?.p25),
    median: num(bands?.median),
    high: num(bands?.p75),
  }

  const weaknesses = [
    comparativeNegligencePct && comparativeNegligencePct > 0 ? `possible comparative fault (~${comparativeNegligencePct}%)` : null,
    faultBelief === 'mostly_me' ? 'claimant believes they were mostly at fault' : null,
    faultBelief === 'not_sure' || faultBelief === 'shared_fault' ? 'fault unclear or shared' : null,
    priorInjury ? 'prior injury to an affected area' : null,
    types.length === 0 && imaging.length === 0 && procedures.length === 0 ? 'no medical treatment reported' : null,
    code(damages.med_charges_source) === 'self_reported' ? 'medical charges are self-reported, not yet documented' : null,
    damages.bills_complete === false ? 'medical bills incomplete' : null,
    code(insurance.other_party_insured) === 'no' ? 'other party reported uninsured' : null,
    code(insurance.other_party_insured) === 'not_sure' || code(insurance.other_party_insured) === 'unsure' ? 'other party insurance unknown' : null,
    policyLimit === 'state minimum' ? 'state-minimum policy limits' : null,
    monthsSinceIncident != null && monthsSinceIncident >= 18 ? `incident was ${monthsSinceIncident} months ago; check the limitation period` : null,
    evidenceLoaded && evidenceRows.length === 0 ? 'no documents uploaded yet' : null,
  ].filter((w): w is string => !!w)

  const place = [county ? `${county} County` : null, state].filter(Boolean).join(', ')
  const kind = humanize(subtype || claimType || 'personal injury')
  const headline = [kind.charAt(0).toUpperCase() + kind.slice(1), place].filter(Boolean).join(' · ')

  const sentences = [
    `${kind.charAt(0).toUpperCase() + kind.slice(1)} case${place ? ` in ${place}` : ''}${incidentMonth ? `, incident ${incidentMonth}` : ''}.`,
    circumstances.length ? `Circumstances: ${list(circumstances)}.` : null,
    indicators.length ? `Liability: ${indicators.join('; ')}.` : faultBelief ? `Liability: claimant's view of fault is "${humanize(faultBelief)}".` : null,
    overallSeverity || bodyParts.length || diagnoses.length || flags.length
      ? `Injuries: ${[overallSeverity, bodyParts.length ? list(bodyParts.map((b) => b.part)) : null, diagnoses.length ? `diagnoses ${list(diagnoses)}` : null, ...flags].filter(Boolean).join('; ')}.`
      : null,
    types.length || imaging.length || procedures.length || surgeryStatus
      ? `Treatment: ${[types.length ? list(types) : null, imaging.length ? `imaging (${list(imaging)})` : null, procedures.length ? `procedures (${list(procedures)})` : null, surgeryStatus ? `surgery ${humanize(surgeryStatus)}` : null].filter(Boolean).join('; ')}.`
      : null,
    dollarRange(total) ? `Reported damages ${dollarRange(total)}${dollarRange(med) ? ` (medical ${dollarRange(med)})` : ''}.` : null,
    evidenceRows.length ? `${evidenceRows.length} document${evidenceRows.length === 1 ? '' : 's'} on file.` : null,
  ].filter(Boolean)

  return {
    headline,
    text: sentences.join(' '),
    incident: { claimType, subtype, circumstances, state, county, incidentMonth, monthsSinceIncident },
    liability: { faultBelief, comparativeFault, comparativeNegligencePct, indicators },
    injuries: { overallSeverity, bodyParts, diagnoses, flags },
    treatment: { types, imaging, procedures, surgeryStatus, futureTreatment },
    damages: {
      medicalCharges: dollarRange(med),
      medicalSource: code(damages.med_charges_source),
      billsComplete: typeof damages.bills_complete === 'boolean' ? damages.bills_complete : null,
      futureMedical: dollarRange(future),
      wageLoss: dollarRange(wage),
      propertyDamage: dollarRange(property),
      totalReported: dollarRange(total),
    },
    insurance: { otherPartyInsured: code(insurance.other_party_insured), policyLimit, coverages },
    evidence: { total: evidenceRows.length, byCategory },
    valuation,
    weaknesses,
  }
}
