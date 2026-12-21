/**
 * Turning case data into a stored, versioned demand letter.
 *
 * `demand-letter.ts` owns the words; this owns the record — reading the
 * treatment ledger and saved analysis, asking for the draft, and writing a
 * version snapshot every time the text changes so a letter has a real history
 * of who wrote what.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { chargeBreakdown, claimedChargeAmount, medicalMeasureOf, type MedicalSpecialsMeasure } from './damages-ledger'
import { logger } from './logger'
import { AI_AUTHOR_NAME } from './ai-author'
import { listRecordConflicts } from './record-conflicts'
import { resolveDemandStyle, toneInstruction, type ResolvedDemandStyle } from './demand-style'
import { recordAiRun } from './ai-run'
import {
  EMPTY_TREATMENT_LEDGER,
  NARRATIVE_SECTIONS,
  buildDemandLetterSections,
  describeInjuries,
  narrateDemandLetter,
  renderDemandLetter,
  type DemandCaseRecord,
  type DemandExhibit,
  type DemandLetterSections,
  type DemandMode,
  type ExhibitSection,
  type TreatmentLedger,
  type TreatmentLedgerEntry,
} from './demand-letter'
import {
  SUPER_DEMAND_TEMPLATE,
  analyzeDemandIntelligence,
  renderSuperDemand,
  type DemandIntelligence,
  type SuperDemandContext,
} from './super-demand'
import { getLiabilityRecord } from './liability-record'
import { getMedicalTimeline } from './medical-record'
import { isHardIdentityMismatch, parseIdentityCheck } from './claimant-identity-check'
import { plaintiffNameOf } from './case-name'
import { approvedImpactStatement } from './impact-statement'
import { isCustomRequestKey, requestedDocLabel } from './document-request-status'
import { venueLabel } from './venue-consistency'
import {
  briefFingerprint,
  cachedEvidenceBrief,
  citableFacts,
  isClientJournal,
  loadOrBuildEvidenceBrief,
  storedSourcePages,
  type EvidenceBrief,
} from './demand-evidence-brief'
import { draftFromBrief, recordBriefDraftRun, type BriefDraft, type BriefDraftContext } from './demand-brief-draft'
import { groundingReport, proposeDemandEvidenceTasks, type GroundingReport } from './demand-grounding'
import { resolveLlmDemandCandidates } from './llm-client'

export type { TreatmentLedger, TreatmentLedgerEntry }

export function parseAssessmentFacts(rawFacts: unknown) {
  if (typeof rawFacts === 'string') {
    try {
      return JSON.parse(rawFacts)
    } catch {
      return {}
    }
  }
  return rawFacts && typeof rawFacts === 'object' ? rawFacts : {}
}

/** Pull the saved LLM analysis payload off an assessment, if present. */
export function extractAnalysisPayload(assessment: any): any | null {
  if (!assessment?.chatgptAnalysis) return null
  try {
    const parsed = JSON.parse(assessment.chatgptAnalysis)
    return parsed.analysis || parsed
  } catch {
    return null
  }
}

/**
 * Treatment, diagnoses, and bills logged against this assessment's referrals,
 * so the letter can show a real visit-by-visit timeline and an itemized total
 * instead of a single self-reported number.
 */
export async function loadTreatmentLedger(assessmentId: string): Promise<TreatmentLedger> {
  const leads = await prisma.leadSubmission.findMany({
    where: { assessmentId },
    select: { id: true },
  })
  const leadIds = leads.map((l) => l.id)
  if (leadIds.length === 0) return EMPTY_TREATMENT_LEDGER

  const records = await prisma.treatmentRecord.findMany({
    where: { leadId: { in: leadIds }, status: { notIn: ['cancelled', 'no_show'] } },
    orderBy: { visitDate: 'asc' },
  })
  if (records.length === 0) return EMPTY_TREATMENT_LEDGER

  const providerIds = [...new Set(records.map((r) => r.providerId))]
  const providers = await prisma.medicalProvider.findMany({
    where: { id: { in: providerIds } },
    select: { id: true, name: true, specialty: true },
  })
  const providerById = new Map(providers.map((p) => [p.id, p]))

  const entries: TreatmentLedgerEntry[] = records.map((r) => {
    const provider = providerById.get(r.providerId)
    return {
      visitDate: r.visitDate,
      providerName: provider ? `${provider.name}${provider.specialty ? ` (${provider.specialty})` : ''}` : 'Provider',
      visitType: r.visitType,
      diagnosis: r.diagnosis,
      diagnosisCode: r.diagnosisCode,
      billedAmount: r.billedAmount,
      status: r.status,
    }
  })

  const totalBilled = entries.reduce((sum, e) => sum + (e.billedAmount || 0), 0)
  const visitDates = entries.map((e) => e.visitDate)

  return {
    entries,
    totalBilled,
    firstVisit: visitDates[0] ?? null,
    lastVisit: visitDates[visitDates.length - 1] ?? null,
    providerCount: providerIds.length,
  }
}

export const DEFAULT_DEMAND_RECIPIENT = {
  name: 'Insurance Adjuster',
  address: 'To Whom It May Concern',
  email: '',
}

const EXHIBIT_CATEGORY_LABELS: Record<string, string> = {
  police_report: 'Police / incident report',
  witness_statements: 'Witness statement',
  video: 'Video',
  photos: 'Photograph',
  medical_records: 'Medical records',
  bills: 'Medical bill',
  wage_verification: 'Wage-loss documentation',
}

/** A repair or property estimate filed with the bills is not a medical bill. */
const PROPERTY_DAMAGE_DOC = /\b(repair|estimate|property|vehicle|auto ?body|collision center)\b|repair[_-]|[_-]repair/i

/** An image that says it is a drawing, not a camera's record of the scene. */
const ILLUSTRATION = /\b(?:illustration|illustrative|not a photograph|rendering|drawing|sketch|schematic|animation|recreation|reconstruction|diagram|computer[- ]generated|ai[- ]generated)\b/i
const DIAGRAM = /\b(?:diagram|schematic|scene drawing|sketch)\b/i

type ExhibitSourceFile = {
  category?: string | null
  subcategory?: string | null
  originalName?: string | null
  description?: string | null
  ocrText?: string | null
  aiSummary?: string | null
}

/**
 * How an image exhibit is described to the adjuster. A photograph is only
 * called one when nothing on or about the file says it is an illustration;
 * a diagram or drawing is labelled as what it is.
 */
export function imageExhibitKind(file: ExhibitSourceFile): 'Photograph' | 'Diagram, illustrative exhibit' | 'Illustration, not a photograph' {
  // No parentheses: the enclosure index reads the file name from the last pair.
  const said = [file.subcategory, file.description, file.ocrText, file.aiSummary].filter(Boolean).join(' \n ')
  if (!ILLUSTRATION.test(said)) return 'Photograph'
  return DIAGRAM.test(said) ? 'Diagram, illustrative exhibit' : 'Illustration, not a photograph'
}

/**
 * Which letter section cites a file, or null when the file is not something
 * that goes to an adjuster (insurance correspondence, the Dec page, anything
 * uncategorised). Only files uploaded against an attorney's custom request are
 * taken from `other`, because that bucket also holds whatever nobody sorted.
 */
export function exhibitSectionForFile(file: ExhibitSourceFile): ExhibitSection | null {
  const category = String(file.category || '').trim()
  const sub = String(file.subcategory || '').toLowerCase()
  // The client's own record of the injury's effects is evidence of damages, wherever it was filed.
  if (isClientJournal(file)) return 'injuries'
  switch (category) {
    case 'police_report':
    case 'witness_statements':
    case 'video':
      return 'liability'
    case 'photos':
      if (/injur/.test(sub)) return 'injuries'
      if (/property|vehicle|damage/.test(sub)) return 'damages'
      return 'liability'
    case 'medical_records':
      return 'treatment'
    case 'bills':
      return 'bills'
    case 'wage_verification':
      return 'wages'
    case 'other':
      return isCustomRequestKey(sub) ? 'other' : null
    default:
      return null
  }
}

const SECTION_ORDER: ExhibitSection[] = ['liability', 'treatment', 'bills', 'wages', 'damages', 'injuries', 'other']

/** Number the case's files in the order their sections appear in the letter. */
export function buildDemandExhibits(
  files: Array<
    ExhibitSourceFile & {
      id?: string
      originalName: string
      fileUrl?: string | null
      createdAt?: Date | string | null
      identityCheck?: string | null
    }
  >,
): DemandExhibit[] {
  const eligible = files
    .map((file) => ({ file, section: exhibitSectionForFile(file) }))
    // A document naming someone other than the client must not go to an adjuster.
    .filter((row): row is { file: (typeof files)[number]; section: ExhibitSection } =>
      row.section !== null && !isHardIdentityMismatch(row.file.category, parseIdentityCheck(row.file.identityCheck ?? null)),
    )
    .sort((a, b) => {
      const bySection = SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section)
      if (bySection !== 0) return bySection
      return new Date(a.file.createdAt || 0).getTime() - new Date(b.file.createdAt || 0).getTime()
    })
  return eligible.map(({ file, section }, index) => {
    const kind = isCustomRequestKey(String(file.subcategory || ''))
      ? requestedDocLabel(String(file.subcategory))
      : file.category === 'bills' && PROPERTY_DAMAGE_DOC.test(`${file.subcategory || ''} ${file.originalName}`)
        ? 'Property damage estimate'
        : file.category === 'photos'
          ? imageExhibitKind(file)
          : isClientJournal(file)
            ? 'Client pain journal'
            : EXHIBIT_CATEGORY_LABELS[String(file.category)] || 'Document'
    return {
      number: index + 1,
      section,
      label: `${kind} (${file.originalName})`,
      ...(file.id ? { fileId: file.id } : {}),
      ...(file.fileUrl ? { fileUrl: file.fileUrl } : {}),
    }
  })
}

/** The at-fault carrier's claim, which is who a demand is addressed to. */
function pickDemandClaim(policies: any[]): any | null {
  if (!policies.length) return null
  return (
    policies.find((p) => p.insuredParty === 'defendant' && (p.coverageType || 'liability') === 'liability') ||
    policies.find((p) => p.insuredParty === 'defendant') ||
    policies.find((p) => p.coverageType === 'liability' && p.insuredParty !== 'client') ||
    policies.find((p) => p.insuredParty !== 'client') ||
    null
  )
}

/** A medical charge's claimed figure under the case's measure, with the billed charge kept beside it. */
function medicalChargeAmounts(item: any, measure: MedicalSpecialsMeasure) {
  const b = chargeBreakdown(item)
  const amount = claimedChargeAmount(item, measure)
  const recorded = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null)
  return {
    amount,
    billed: amount !== b.billed ? b.billed : null,
    paidOrOwed: b.paidOrOwed,
    paidAmount: recorded(item.paidAmount),
    adjustedAmount: recorded(item.adjustedAmount),
  }
}

/**
 * Everything the attorney entered on the case tabs, gathered for the letter:
 * client and attorney, the carrier claim, liability, the medical timeline, the
 * itemized damages, and the case files numbered as exhibits.
 */
export async function loadDemandCaseRecord(assessment: any): Promise<DemandCaseRecord> {
  const assessmentId = String(assessment.id)
  const [liability, witnessItems, medical, damageItems, policies, lead, recordConflicts, impactStatement] = await Promise.all([
    getLiabilityRecord(assessmentId).catch(() => null),
    (prisma as any).liabilityEvidenceItem
      .findMany({
        where: { assessmentId, type: 'witness_statement', status: 'received', demandExcerpt: { not: null } },
        orderBy: [{ createdAt: 'asc' }],
        select: { witnessName: true, demandExcerpt: true },
      })
      .catch(() => [] as any[]),
    getMedicalTimeline(assessmentId).catch(() => null),
    (prisma as any).damageItem
      .findMany({ where: { assessmentId }, orderBy: [{ incurredAt: 'asc' }, { createdAt: 'asc' }] })
      .catch(() => [] as any[]),
    prisma.insuranceDetail.findMany({ where: { assessmentId, archivedAt: null }, orderBy: { createdAt: 'asc' } }).catch(() => [] as any[]),
    prisma.leadSubmission
      .findUnique({
        where: { assessmentId },
        select: {
          assignedAttorney: {
            select: {
              name: true,
              email: true,
              phone: true,
              lawFirm: { select: { name: true, address: true, city: true, state: true, zip: true, phone: true } },
            },
          },
        },
      })
      .catch(() => null),
    listRecordConflicts(assessmentId).catch(() => [] as string[]),
    approvedImpactStatement(assessmentId).catch(() => null),
  ])

  const claim = pickDemandClaim(policies as any[])
  const measure = medicalMeasureOf(parseAssessmentFacts(assessment.facts))
  const attorney = lead?.assignedAttorney
  const firm = attorney?.lawFirm
  const firmAddress = firm
    ? [firm.address, [firm.city, [firm.state, firm.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')]
        .filter(Boolean)
        .join(', ') || null
    : null

  return {
    clientName: plaintiffNameOf({ user: assessment.user }),
    impactStatement,
    attorney: attorney
      ? {
          name: attorney.name,
          firmName: firm?.name ?? null,
          phone: attorney.phone || firm?.phone || null,
          email: attorney.email ?? null,
          address: firmAddress,
        }
      : null,
    claim: claim
      ? {
          carrierName: claim.carrierName,
          claimNumber: claim.claimNumber,
          policyNumber: claim.policyNumber,
          adjusterName: claim.adjusterName,
          adjusterEmail: claim.adjusterEmail,
        }
      : null,
    liability: liability?.id
      ? {
          ...liability,
          witnessStatements: (witnessItems as any[]).map((w) => ({
            name: w.witnessName ?? null,
            excerpt: String(w.demandExcerpt),
          })),
        }
      : null,
    medical: medical && (medical.entries.length > 0 || medical.status.id) ? medical : null,
    medicalSpecialsMeasure: measure,
    damageItems: (damageItems as any[]).map((i) => ({
      category: i.category,
      description: i.description,
      ...(i.category === 'medical' ? medicalChargeAmounts(i, measure) : { amount: Number(i.amount) || 0 }),
      provider: i.provider,
      incurredAt: i.incurredAt,
      billingStatus: i.billingStatus,
      sourceFileId: i.sourceFileId ?? null,
      sourcePage: i.sourcePage ?? null,
      sourceQuote: i.sourceQuote ?? null,
    })),
    exhibits: buildDemandExhibits(assessment.evidenceFiles || []),
    recordConflicts,
  }
}

/** Address a letter to the claim's adjuster unless the caller chose someone. */
export function demandRecipientFor(
  requested: { name: string; address: string; email?: string } | undefined,
  claim: { carrierName: string; adjusterName?: string | null; adjusterEmail?: string | null } | null | undefined,
): { name: string; address: string; email?: string } {
  const isDefault =
    !requested ||
    (requested.name === DEFAULT_DEMAND_RECIPIENT.name && requested.address === DEFAULT_DEMAND_RECIPIENT.address)
  if (!isDefault || !claim?.carrierName) return requested ?? DEFAULT_DEMAND_RECIPIENT
  return {
    name: claim.adjusterName?.trim() || `${claim.carrierName} Claims Department`,
    address: claim.carrierName,
    email: claim.adjusterEmail || requested?.email || '',
  }
}

export type DemandTemplate = 'super' | 'standard'

export interface DraftedDemand {
  content: string
  targetAmount: number
  recipient: { name: string; address: string; email?: string }
  source: 'ai' | 'deterministic'
  /** Null for the standard letter. */
  template: typeof SUPER_DEMAND_TEMPLATE | null
  /** The firm demand template used; null for the platform default or the standard letter. */
  demandStyleId: string | null
  /** Super Demand drafted with AI: what the evidence did and did not support. Internal; never in the letter. */
  grounding?: GroundingReport
}

function parseJson(raw: unknown): any {
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** The latest model valuation, falling back to the saved LLM analysis range. */
async function loadDemandValuation(assessmentId: string, analysis: any) {
  const prediction = await prisma.prediction
    .findFirst({ where: { assessmentId }, orderBy: { createdAt: 'desc' }, select: { bands: true, viability: true } })
    .catch(() => null)
  const bands = parseJson(prediction?.bands)
  const viability = parseJson(prediction?.viability)
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null)
  if (bands && num(bands.median ?? bands.p50)) {
    return {
      valuation: { p25: num(bands.p25), expected: num(bands.median ?? bands.p50), p75: num(bands.p75), source: 'model' as const },
      viability,
    }
  }
  const range = analysis?.expectedSettlementRange
  if (range && num(range.mid)) {
    return { valuation: { p25: num(range.low), expected: num(range.mid), p75: num(range.high), source: 'analysis' as const }, viability }
  }
  return { valuation: null, viability }
}

/** The carrier's most recent offer on the negotiation log. */
async function loadCurrentOffer(assessmentId: string): Promise<number | null> {
  const offer = await prisma.negotiationEvent
    .findFirst({
      where: { assessmentId, eventType: { in: ['offer', 'counter'] }, counterpartyType: { not: 'claimant' }, amount: { gt: 0 } },
      orderBy: { eventDate: 'desc' },
      select: { amount: true },
    })
    .catch(() => null)
  return offer?.amount ?? null
}

/**
 * Everything the letter and the Demand Intelligence read from the case.
 * Shared so the analysis judges the same record the letter was built from.
 */
async function loadDemandInputs(assessmentId: string) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { evidenceFiles: true, user: { select: { firstName: true, lastName: true } } },
  })
  if (!assessment) return null
  const analysis = extractAnalysisPayload(assessment)
  const facts = parseAssessmentFacts(assessment.facts)
  const [treatmentLedger, caseRecord, valued, currentOffer] = await Promise.all([
    loadTreatmentLedger(assessmentId),
    loadDemandCaseRecord(assessment),
    loadDemandValuation(assessmentId, analysis),
    loadCurrentOffer(assessmentId),
  ])
  return { assessment, analysis, facts, treatmentLedger, caseRecord, ...valued, currentOffer }
}

function superDemandContext(
  inputs: NonNullable<Awaited<ReturnType<typeof loadDemandInputs>>>,
  sections: DemandLetterSections,
  style?: ResolvedDemandStyle,
  grounded?: { brief?: EvidenceBrief | null; briefDraft?: BriefDraft | null },
): SuperDemandContext {
  return {
    sections,
    caseRecord: inputs.caseRecord,
    facts: inputs.facts,
    assessment: inputs.assessment,
    ledger: inputs.treatmentLedger,
    valuation: inputs.valuation,
    viability: inputs.viability,
    currentOffer: inputs.currentOffer,
    style,
    brief: grounded?.brief ?? null,
    briefDraft: grounded?.briefDraft ?? null,
    sourceFiles: inputs.assessment.evidenceFiles,
  }
}

const briefInputs = (inputs: NonNullable<Awaited<ReturnType<typeof loadDemandInputs>>>) => ({
  assessmentId: inputs.assessment.id,
  files: inputs.assessment.evidenceFiles,
  exhibits: inputs.caseRecord.exhibits,
  caseRecord: inputs.caseRecord,
  intakeNarrative: typeof inputs.facts?.incident?.narrative === 'string' ? inputs.facts.incident.narrative : null,
})

/** The stored brief for the case's documents as they are now; null once any of them has changed. */
async function currentEvidenceBrief(inputs: NonNullable<Awaited<ReturnType<typeof loadDemandInputs>>>): Promise<EvidenceBrief | null> {
  const input = briefInputs(inputs)
  return cachedEvidenceBrief(input.assessmentId, briefFingerprint({ ...input, model: resolveLlmDemandCandidates()[0]?.model ?? null }))
}

function sectionsFor(
  inputs: NonNullable<Awaited<ReturnType<typeof loadDemandInputs>>>,
  options: { targetAmount?: number; recipient?: { name: string; address: string; email?: string }; mode?: DemandMode },
) {
  const { assessment, analysis, facts, treatmentLedger, caseRecord } = inputs
  const targetAmount =
    options.targetAmount ?? analysis?.expectedSettlementRange?.mid ?? analysis?.estimatedValue?.medium ?? 0
  const recipient = demandRecipientFor(options.recipient, caseRecord.claim)
  // No `message`: the analysis's liability outline is a model's reading of the
  // case, not a fact the attorney recorded, so it does not go to the carrier.
  const sections = buildDemandLetterSections({
    assessment,
    facts,
    targetAmount,
    recipient,
    mode: options.mode ?? 'represented',
    treatmentLedger,
    analysis,
    caseRecord,
  })
  return { sections, targetAmount, recipient }
}

/**
 * Demand Intelligence for a stored letter: readiness, valuation, weaknesses,
 * statement confidence, the quality check against the saved text, and the
 * approval gate. Attorney-facing only; none of it is written into the letter.
 */
export async function analyzeDemandLetter(letter: {
  assessmentId: string
  content: string
  targetAmount: number
  currentVersion: number
  approvalChecklist?: string | null
  /** The firm template the letter was drafted with; null = platform default. */
  demandStyleId?: string | null
}): Promise<DemandIntelligence | null> {
  const [inputs, style] = await Promise.all([
    loadDemandInputs(letter.assessmentId),
    resolveDemandStyle(letter.assessmentId, letter.demandStyleId ?? null),
  ])
  if (!inputs) return null
  const { sections } = sectionsFor(inputs, { targetAmount: letter.targetAmount })
  const brief = await currentEvidenceBrief(inputs)
  return analyzeDemandIntelligence(superDemandContext(inputs, sections, style, { brief }), letter)
}

/** The case as the letter was drafted from it, for the Demand Quality Audit. */
export async function loadDemandAuditContext(letter: {
  assessmentId: string
  targetAmount: number
  demandStyleId?: string | null
}) {
  const [inputs, style] = await Promise.all([
    loadDemandInputs(letter.assessmentId),
    resolveDemandStyle(letter.assessmentId, letter.demandStyleId ?? null),
  ])
  if (!inputs) return null
  const { sections } = sectionsFor(inputs, { targetAmount: letter.targetAmount })
  const brief = await currentEvidenceBrief(inputs)
  return { ctx: superDemandContext(inputs, sections, style, { brief }), assessment: inputs.assessment }
}

/**
 * Compose a demand letter for a case.
 *
 * `useAi` is what separates this from the legacy template path: when false (or
 * when no provider is configured) the caller gets exactly the deterministic
 * letter the platform has always produced.
 */
export async function draftDemandForAssessment(options: {
  assessmentId: string
  useAi?: boolean
  targetAmount?: number
  recipient?: { name: string; address: string; email?: string }
  mode?: DemandMode
  /** Free-text steer, e.g. "emphasise the delayed MRI and the missed work". */
  guidance?: string | null
  /** Represented letters default to the Super Demand; a pro se letter is always standard. */
  template?: DemandTemplate
  /** A firm demand template id; undefined = the firm's default; null = the platform default. */
  demandStyleId?: string | null
}): Promise<DraftedDemand | null> {
  const inputs = await loadDemandInputs(options.assessmentId)
  if (!inputs) return null
  const { assessment, facts } = inputs
  const mode = options.mode ?? 'represented'
  const useSuper = mode === 'represented' && (options.template ?? 'super') === 'super'
  const style = useSuper ? await resolveDemandStyle(options.assessmentId, options.demandStyleId) : undefined

  const { sections, targetAmount, recipient } = sectionsFor(inputs, { ...options, mode })
  const render = (s: DemandLetterSections) =>
    useSuper ? renderSuperDemand(superDemandContext(inputs, s, style)) : renderDemandLetter(s)
  const template = useSuper ? SUPER_DEMAND_TEMPLATE : null
  const demandStyleId = style?.id ?? null

  if (!options.useAi) {
    return { content: render(sections), targetAmount, recipient, source: 'deterministic', template, demandStyleId }
  }

  // The Super Demand's argued sections are drafted from the evidence brief
  // only. A section the brief cannot support keeps the record-built text,
  // which states what the case record holds and nothing more; the unchecked
  // narration is never the fallback.
  if (useSuper) {
    const grounded = await groundedDraft(inputs, style, options.guidance ?? null)
    const content = renderSuperDemand(superDemandContext(inputs, sections, style, grounded ?? undefined))
    const grounding = groundingReport({
      brief: grounded?.brief ?? null,
      briefDraft: grounded?.briefDraft ?? null,
      briefFailed: !grounded || grounded.briefFailed,
      files: assessment.evidenceFiles,
      caseRecord: inputs.caseRecord,
      letter: content,
      pages: storedSourcePages(assessment.evidenceFiles),
      facts: inputs.facts,
    })
    void recordAiRun({
      kind: 'demand_grounding',
      assessmentId: options.assessmentId,
      provider: 'internal',
      model: null,
      status: grounding.brief === 'model_failure' ? 'error' : 'ok',
      latencyMs: 0,
      outputSummary: { ...grounding, gaps: grounding.gaps, sectionGaps: (sections.gaps ?? []).map((g) => `${g.tier}:${g.key}`) },
      error: null,
    })
    await proposeDemandEvidenceTasks(options.assessmentId, grounding.tasks)
    const draftedAny = Object.keys(grounded?.briefDraft?.sections ?? {}).length > 0
    return {
      content,
      targetAmount,
      recipient,
      source: draftedAny ? 'ai' : 'deterministic',
      template,
      demandStyleId,
      grounding,
    }
  }

  const narrated = await narrateDemandLetter(sections, {
      assessmentId: options.assessmentId,
      claimType: assessment.claimType,
      venue: venueLabel(assessment.venueCounty, assessment.venueState),
      injuries: describeInjuries(facts),
      extraGuidance: options.guidance ?? null,
      tone: style ? toneInstruction(style.config.tone) : null,
      houseStyle: style?.config.houseStyle ?? null,
  })
  const m = narrated.metrics
  void recordAiRun({
    kind: 'demand_draft',
    assessmentId: options.assessmentId,
    provider: 'openai',
    model: m.model,
    status: m.status,
    latencyMs: m.latencyMs,
    tokenUsage: { promptTokens: m.promptTokens, completionTokens: m.completionTokens, totalTokens: m.promptTokens + m.completionTokens },
    inputSummary: { template: template ?? 'standard', mode, sections: NARRATIVE_SECTIONS.length, impactEvidence: sections.impactEvidence?.length ?? 0 },
    outputSummary: {
      source: narrated.source,
      costUsd: m.costUsd,
      fallbackUsed: m.fallbackUsed,
      attempts: m.attempts,
      accepted: m.accepted,
      rejected: m.rejected,
      gaps: (sections.gaps ?? []).map((g) => `${g.tier}:${g.key}`),
    },
    error: m.error ?? null,
  })

  return {
    content: render(narrated.sections),
    targetAmount,
    recipient,
    source: narrated.source,
    template,
    demandStyleId,
  }
}

/** What the brief drafter is told about the case beyond the facts: names, dates and counts from the record. */
export function briefDraftContextFor(
  inputs: { assessment: { id: string; claimType?: string | null }; facts: any; caseRecord: DemandCaseRecord },
  style: ResolvedDemandStyle | undefined,
  guidance: string | null,
): BriefDraftContext {
  const record = inputs.caseRecord
  const entries = (record.medical?.entries ?? []).filter((e) => !e.isFuture && e.startDate)
  const providers = new Set(entries.map((e) => e.provider.toLowerCase())).size
  const dates = entries.map((e) => String(e.startDate).slice(0, 10)).sort()
  return {
    assessmentId: inputs.assessment.id,
    clientName: record.clientName ?? null,
    defendantName: record.liability?.defendantName ?? null,
    carrierName: record.claim?.carrierName ?? null,
    claimType: inputs.assessment.claimType ?? null,
    incidentDate: typeof inputs.facts?.incident?.date === 'string' ? inputs.facts.incident.date : null,
    caseFigures: [
      ...(entries.length ? [{ label: 'Documented treatment encounters', value: String(entries.length) }] : []),
      ...(providers ? [{ label: 'Treating providers', value: String(providers) }] : []),
      ...(dates.length ? [{ label: 'Treatment dates', value: `${dates[0]} to ${dates[dates.length - 1]}` }] : []),
    ],
    tone: style ? toneInstruction(style.config.tone) : null,
    houseStyle: style?.config.houseStyle ?? null,
    extraGuidance: guidance,
    attorneyLiabilityTheory: record.liability?.faultTheory ?? null,
    visits: entries.map((e) => ({ provider: e.provider, date: String(e.startDate).slice(0, 10), visitType: e.visitType, sourceFileId: e.sourceFileId ?? null })),
  }
}

/**
 * The evidence brief and the sections drafted from it. Never throws: a failed
 * or empty brief yields no drafted sections, and the letter is built from the
 * record as before. Liability is left to the attorney's own theory when the
 * Liability tab has one.
 */
async function groundedDraft(
  inputs: NonNullable<Awaited<ReturnType<typeof loadDemandInputs>>>,
  style: ResolvedDemandStyle | undefined,
  guidance: string | null,
): Promise<{ brief: EvidenceBrief; briefDraft: BriefDraft | null; briefFailed: boolean } | null> {
  try {
    const { brief, metrics: briefMetrics } = await loadOrBuildEvidenceBrief(briefInputs(inputs))
    const briefFailed = briefMetrics.status === 'error' || brief.semanticCheck === 'failed'
    if (!citableFacts(brief).length) return { brief, briefDraft: null, briefFailed }
    const { draft, metrics } = await draftFromBrief(brief, briefDraftContextFor(inputs, style, guidance))
    recordBriefDraftRun(inputs.assessment.id, draft, metrics)
    return { brief, briefDraft: draft, briefFailed }
  } catch (error: any) {
    logger.warn('Evidence-grounded drafting failed; using the record-built letter', { assessmentId: inputs.assessment.id, error: error?.message })
    return null
  }
}

export interface DemandAuthor {
  id?: string | null
  name?: string | null
}

/** The author to record: Rose for AI drafts, otherwise the person who acted. */
export function demandAuthorName(source: 'ai' | 'deterministic' | 'human', actor?: DemandAuthor): string | null {
  if (source === 'human') return actor?.name || null
  return AI_AUTHOR_NAME
}

const VERSION_CLAIM_ATTEMPTS = 5

/**
 * Save new text onto a letter as the next version.
 *
 * Creating the version row comes first and acts as the claim on the version
 * number: the unique index on (letter, version) means two concurrent saves —
 * two editors, or a save racing a redraft — cannot take the same number, and
 * the loser retries against the new count instead of having its snapshot
 * silently dropped. Losing a snapshot would be the worst outcome here, since
 * the history is the entire point of the feature.
 *
 * Inside a caller's transaction (`db`) a failed insert aborts the transaction,
 * so there is one attempt and a taken number surfaces as an error.
 */
export async function saveDemandVersion(options: {
  demandLetterId: string
  content: string
  source: 'ai' | 'deterministic' | 'human'
  actor?: DemandAuthor
  db?: Prisma.TransactionClient
}): Promise<number> {
  const authorName = demandAuthorName(options.source, options.actor)
  const db = options.db ?? prisma
  const attempts = options.db ? 1 : VERSION_CLAIM_ATTEMPTS

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const letter = await db.demandLetter.findUnique({
      where: { id: options.demandLetterId },
      select: { currentVersion: true },
    })
    const nextVersion = (letter?.currentVersion ?? 0) + 1

    try {
      await db.demandLetterVersion.create({
        data: {
          demandLetterId: options.demandLetterId,
          version: nextVersion,
          content: options.content,
          source: options.source,
          authorId: options.source === 'human' ? options.actor?.id || null : null,
          authorName,
        },
      })
    } catch (error: any) {
      if (error?.code === 'P2002' && !options.db) {
        logger.info('Demand version number taken; retrying', {
          demandLetterId: options.demandLetterId,
          version: nextVersion,
        })
        continue
      }
      throw error
    }

    await db.demandLetter.update({
      where: { id: options.demandLetterId },
      data: {
        content: options.content,
        currentVersion: nextVersion,
        contentSource: options.source === 'human' ? null : options.source,
        updatedById: options.source === 'human' ? options.actor?.id || null : null,
        updatedByName: authorName,
      },
    })

    return nextVersion
  }

  throw new Error('Could not claim a demand letter version number')
}
