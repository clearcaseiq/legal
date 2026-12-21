/**
 * What an evidence-grounded draft could and could not support, for the firm.
 *
 * A section the brief has no evidence for is a gap in the file: the team can
 * fill it, so Rose proposes the task. A section the evidence supports but the
 * model could not draft within the checks is our failure, not the case's: it
 * is reported, never turned into work for the team. Either way the letter
 * keeps the record-built text there and never the unchecked narration.
 * Anything left uncertain (struck assertions, material facts the narrative
 * does not argue, documents that disagree) needs an attorney's eye before the
 * letter goes out, and Rose proposes that review too.
 */
import { prisma } from './prisma'
import { logger } from './logger'
import { AI_AUTHOR_NAME } from './ai-author'
import { normalizeTaskTitle, taskWorkAlreadyCovered } from './task-identity'
import { PROPOSED_TASK_TYPE, QUESTION_PROPOSAL_PREFIX } from './question-task-proposals'
import type { BriefDraft, BriefSection, BriefSectionStatus } from './demand-brief-draft'
import type { BriefSourcePage, EvidenceBrief } from './demand-evidence-brief'
import type { DemandCaseRecord } from './demand-letter'
import { describeOmissions, materialCoverage, type MaterialCoverage } from './demand-material-evidence'

export interface GroundingGap {
  key: string
  kind: 'missing_evidence' | 'model_failure' | 'uncertainty'
  section?: BriefSection
  detail: string
}

export interface EvidenceTaskProposal {
  key: string
  title: string
  notes: string
  priority: 'high' | 'medium' | 'low'
  assignedRole: 'paralegal' | 'attorney'
}

export interface GroundingReport {
  /** Whether the brief itself was built: `model_failure` means no section could be grounded for a reason of ours. */
  brief: 'ok' | 'no_documents' | 'model_failure'
  sections: Partial<Record<BriefSection, BriefSectionStatus>>
  struck: NonNullable<BriefDraft['struck']>
  omittedMaterial: NonNullable<BriefDraft['omittedMaterial']>
  gaps: GroundingGap[]
  tasks: EvidenceTaskProposal[]
  attorneyReview: { required: boolean; reasons: string[] }
  /** Material evidence and whether the rendered letter carries it; absent when no letter was checked. */
  materialCoverage?: MaterialCoverage
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

/**
 * Whether the case's medical paid figure is an estimate rather than a payment
 * a document shows. Older facts carry no basis; there the figure is an
 * estimate when it is exactly 80% of the charges read from bills.
 */
export function medPaidIsEstimate(damages: Record<string, any> | null | undefined): boolean {
  const paid = Number(damages?.med_paid) || 0
  if (paid <= 0) return false
  if (damages?.med_paid_basis) return damages.med_paid_basis === 'estimated_from_charges'
  const extractedPaid = Number(damages?.extracted_med_paid) || 0
  const extractedCharges = Number(damages?.extracted_med_charges) || 0
  return extractedPaid > 0 && Math.abs(paid - extractedPaid) < 1 && Math.abs(extractedPaid - extractedCharges * 0.8) < 1
}

/** Internal flags on the money: an estimated paid figure, specials with no reconciled ledger. */
function financialFlags(record: DemandCaseRecord, facts: any): string[] {
  const out: string[] = []
  const damages = facts?.damages ?? {}
  if (medPaidIsEstimate(damages)) {
    out.push(
      `The medical paid figure on the case (${usd(Number(damages.med_paid))}) is an estimate (80% of the billed charges), not a documented payment. It is not used in this letter; replace it with the amounts the EOBs or provider ledgers show before relying on it.`,
    )
  }
  const charges = Number(damages.med_charges) || 0
  const ledger = (record.damageItems ?? []).filter((i) => i.category === 'medical' && Number(i.amount) > 0)
  const ledgerTotal = ledger.reduce((s, i) => s + (Number(i.billed ?? i.amount) || 0), 0)
  if (charges > 0 && !ledger.length) {
    out.push(
      `The medical specials (${usd(charges)}) come from the bill totals and are not reconciled to an itemized ledger: no medical charge is accepted on the damages ledger, so the letter cannot break them down by provider.`,
    )
  } else if (charges > 0 && Math.abs(ledgerTotal - charges) >= 1) {
    out.push(`The itemized ledger totals ${usd(ledgerTotal)} but the case's medical specials are ${usd(charges)}; the two are not reconciled.`)
  }
  return out
}

const SECTION_LABELS: Record<BriefSection, string> = {
  facts: 'statement of facts',
  liability: 'liability analysis',
  medical: 'medical narrative',
  impact: 'human impact',
  valuation: 'case for the demand',
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

type CaseFile = { category?: string | null; subcategory?: string | null; ocrText?: string | null }

const isBillDocument = (f: CaseFile) => f.category === 'bills' || f.subcategory === 'medical_bill'

/**
 * Treating providers with visits on the case and no bill on file. A combined
 * billing summary is often extracted only as a case total, so a provider the
 * bill document names is billed even when the ledger has no row for it.
 */
function unbilledProviders(record: DemandCaseRecord, files: CaseFile[]): string[] {
  const billed = (record.damageItems ?? [])
    .filter((i) => i.category === 'medical' && Number(i.amount) > 0)
    .map((i) => norm(`${i.provider ?? ''} ${i.description ?? ''}`))
  const billText = ` ${files.filter(isBillDocument).map((f) => norm(f.ocrText ?? '')).join(' ')} `
  const providers = new Map<string, string>()
  for (const e of record.medical?.entries ?? []) {
    if (e.isFuture || !e.provider?.trim() || Number(e.billedAmount) > 0) continue
    providers.set(norm(e.provider), e.provider.trim())
  }
  return [...providers.entries()]
    .filter(([key]) => !billed.some((b) => b.includes(key) || key.includes(b.split(' ').slice(0, 2).join(' '))))
    .filter(([key]) => !billText.includes(` ${key} `))
    .map(([, name]) => name)
}

export function groundingReport(input: {
  brief: EvidenceBrief | null
  briefDraft: BriefDraft | null
  /** The brief could not be built: extraction or its verification failed. */
  briefFailed: boolean
  files: CaseFile[]
  caseRecord: DemandCaseRecord
  /** The rendered letter, to check material evidence against. */
  letter?: string
  /** The source pages the brief was read from, scanned for material evidence the brief missed. */
  pages?: BriefSourcePage[]
  /** The case facts, for the provenance of the money figures. */
  facts?: any
}): GroundingReport {
  const { brief, briefDraft, caseRecord } = input
  const sections = { ...(briefDraft?.status ?? {}) }
  const gaps: GroundingGap[] = []
  const tasks: EvidenceTaskProposal[] = []
  const reasons: string[] = []
  const has = (category: string) => input.files.some((f) => f.category === category)
  const briefState: GroundingReport['brief'] = input.briefFailed || brief?.semanticCheck === 'failed' ? 'model_failure' : brief?.facts.length ? 'ok' : 'no_documents'

  if (briefState === 'model_failure') {
    gaps.push({ key: 'brief_failed', kind: 'model_failure', detail: 'The evidence brief could not be built or verified, so no section was drafted from the documents.' })
    reasons.push('No section was drafted from the evidence: the evidence brief could not be built. The letter uses the record-built text throughout.')
  }

  for (const [section, status] of Object.entries(sections) as Array<[BriefSection, BriefSectionStatus]>) {
    const label = SECTION_LABELS[section]
    if (status === 'insufficient_evidence') {
      gaps.push({ key: `no_evidence:${section}`, kind: 'missing_evidence', section, detail: `No verified document supports the ${label}; the letter keeps the record-built text there.` })
      if (section === 'liability' || section === 'medical') reasons.push(`No verified document supports the ${label}.`)
    } else if (status === 'model_failure') {
      const why = (briefDraft?.rejected ?? []).filter((r) => r.section === section).map((r) => r.reason)
      gaps.push({ key: `model_failure:${section}`, kind: 'model_failure', section, detail: `The ${label} could not be drafted within the evidence checks (${[...new Set(why)].slice(0, 3).join('; ') || 'no usable draft'}); the letter keeps the record-built text there.` })
      reasons.push(`The ${label} uses the record-built text: the drafted version did not pass the evidence checks.`)
    }
  }

  const missing = (section: BriefSection) => sections[section] === 'insufficient_evidence'
  if (missing('liability') || missing('facts')) {
    if (!has('police_report')) {
      tasks.push({
        key: 'police_report',
        title: 'Request the police collision report',
        notes: 'The demand cannot argue liability from the documents: no police report is on the case. Request the report (and any supplemental narrative or diagram) from the investigating agency.',
        priority: 'high',
        assignedRole: 'paralegal',
      })
    } else {
      tasks.push({
        key: 'liability_evidence',
        title: 'Gather liability evidence: witness statements, photographs or the other driver\u2019s statement',
        notes: 'The police report on the case does not establish fault on its own. Witness statements, scene or vehicle photographs, or the carrier\u2019s liability position would let the demand argue liability from the record.',
        priority: 'high',
        assignedRole: 'paralegal',
      })
    }
  }
  if (missing('medical')) {
    tasks.push({
      key: 'medical_records',
      title: 'Request the treating medical records',
      notes: 'No verified medical record supports the medical narrative. Request complete records from each treating provider.',
      priority: 'high',
      assignedRole: 'paralegal',
    })
  }
  if (missing('impact') && !caseRecord.impactStatement?.trim()) {
    tasks.push({
      key: 'impact_evidence',
      title: 'Collect the client\u2019s impact statement or pain journal',
      notes: 'Nothing on the case documents how the injuries affected the client\u2019s daily life, sleep or work, so the demand states only the injuries and treatment. A signed impact statement, a pain journal, or an employer or family declaration would support the non-economic claim.',
      priority: 'medium',
      assignedRole: 'paralegal',
    })
  }
  const kinds = new Set((brief?.facts ?? []).filter((f) => f.status === 'verified').map((f) => f.kind))
  if (kinds.has('work_restriction') && !kinds.has('wage_calculation') && !has('wage_verification')) {
    tasks.push({
      key: 'wage_verification',
      title: 'Obtain wage verification from the client\u2019s employer',
      notes: 'The records restrict the client from work, but no employer wage verification is on the case, so the lost-wage claim rests on the client\u2019s own figures.',
      priority: 'medium',
      assignedRole: 'paralegal',
    })
  }
  for (const provider of unbilledProviders(caseRecord, input.files)) {
    tasks.push({
      key: `bills:${norm(provider).replace(/ /g, '_').slice(0, 60)}`,
      title: `Request itemized bills from ${provider}`,
      notes: `${provider} treated the client, but no bill from ${provider} is on the damages ledger, so those charges are not in the medical specials.`,
      priority: 'medium',
      assignedRole: 'paralegal',
    })
  }
  for (const t of tasks) gaps.push({ key: `task:${t.key}`, kind: 'missing_evidence', detail: t.notes })

  const struck = briefDraft?.struck ?? []
  if (struck.length) {
    reasons.push(`${struck.length} drafted sentence${struck.length === 1 ? ' was' : 's were'} removed as unsupported: ${struck.slice(0, 3).map((s) => `"${s.sentence.slice(0, 90)}" (${s.reason})`).join('; ')}${struck.length > 3 ? '; \u2026' : ''}.`)
    gaps.push({ key: 'struck', kind: 'uncertainty', detail: `${struck.length} sentence(s) struck from drafted sections.` })
  }
  const omitted = briefDraft?.omittedMaterial ?? []
  if (omitted.length) {
    reasons.push(`${omitted.length} verified material fact${omitted.length === 1 ? ' is' : 's are'} not argued in the narrative: ${omitted.slice(0, 4).map((f) => f.text).join('; ')}${omitted.length > 4 ? '; \u2026' : ''}.`)
    gaps.push({ key: 'omitted_material', kind: 'uncertainty', detail: omitted.map((f) => `${f.id} ${f.kind}: ${f.text}`).join(' | ') })
  }
  for (const c of brief?.conflicts ?? []) {
    reasons.push(`The documents disagree: ${c.description}`)
    gaps.push({ key: `conflict:${c.id}`, kind: 'uncertainty', detail: c.description })
  }
  if (brief?.facts.some((f) => f.status === 'verified' && f.favors === 'defendant')) {
    reasons.push('A verified document favors the insured on liability; confirm the letter meets it.')
  }
  if (brief?.unverifiedIntake.length) {
    gaps.push({ key: 'unverified_intake', kind: 'uncertainty', detail: `Intake details no document supports: ${brief.unverifiedIntake.join('; ')}` })
  }
  let coverage: MaterialCoverage | undefined
  if (typeof input.letter === 'string') {
    coverage = materialCoverage({ brief, letter: input.letter, pages: input.pages })
    if (coverage.omitted.length) {
      reasons.push(`Material evidence not in the letter: ${describeOmissions(coverage.omitted).join('; ')}${coverage.omitted.length > 6 ? '; \u2026' : ''}.`)
      gaps.push({ key: 'material_coverage', kind: 'uncertainty', detail: describeOmissions(coverage.omitted, 20).join(' | ') })
    }
  }
  for (const flag of financialFlags(caseRecord, input.facts)) {
    reasons.push(flag)
    gaps.push({ key: `financial:${flag.slice(0, 40)}`, kind: 'uncertainty', detail: flag })
  }

  const required = reasons.length > 0
  if (required) {
    tasks.unshift({
      key: 'attorney_review',
      title: 'Attorney review: resolve the evidence questions in the demand draft',
      notes: `Before the demand goes out:\n- ${reasons.join('\n- ')}`,
      priority: 'high',
      assignedRole: 'attorney',
    })
  }
  return { brief: briefState, sections, struck, omittedMaterial: omitted, gaps, tasks, attorneyReview: { required, reasons }, ...(coverage ? { materialCoverage: coverage } : {}) }
}

export const DEMAND_EVIDENCE_RULE = 'demand_evidence'
const MAX_PENDING_PROPOSALS = 6

/**
 * Rose's proposals for the gaps a draft found, through the same review gate
 * as every other task she raises: pending until a person accepts them, never
 * raised twice, never raised again once declined.
 */
export async function proposeDemandEvidenceTasks(assessmentId: string, proposals: EvidenceTaskProposal[]): Promise<number> {
  if (!proposals.length) return 0
  const key = (p: EvidenceTaskProposal) => `${QUESTION_PROPOSAL_PREFIX}${DEMAND_EVIDENCE_RULE}:${p.key}`
  try {
    const [existing, peers, pending] = await Promise.all([
      prisma.caseTask.findMany({
        where: { assessmentId, taskType: PROPOSED_TASK_TYPE, sourceTemplateStepId: { in: proposals.map(key) } },
        select: { sourceTemplateStepId: true, reviewStatus: true, status: true },
      }),
      prisma.caseTask.findMany({
        where: { assessmentId, status: { in: ['open', 'in_progress', 'done'] }, NOT: { taskType: PROPOSED_TASK_TYPE, reviewStatus: 'declined' } },
        select: { title: true, notes: true, status: true, sourceTemplateStepId: true },
      }),
      prisma.caseTask.count({ where: { assessmentId, taskType: PROPOSED_TASK_TYPE, reviewStatus: 'pending', status: 'open' } }),
    ])
    const seen = new Set(existing.map((t) => t.sourceTemplateStepId))
    let slots = Math.max(0, MAX_PENDING_PROPOSALS - pending)
    let created = 0
    for (const p of proposals) {
      // The attorney review is refreshed with each draft rather than raised again beside the last one.
      if (p.key === 'attorney_review' && seen.has(key(p))) {
        await prisma.caseTask.updateMany({
          where: { assessmentId, sourceTemplateStepId: key(p), reviewStatus: 'pending', status: 'open' },
          data: { notes: p.notes },
        })
        continue
      }
      if (slots <= 0 || seen.has(key(p))) continue
      if (taskWorkAlreadyCovered(peers, { title: p.title, notes: p.notes })) continue
      if (peers.some((t) => normalizeTaskTitle(t.title) === normalizeTaskTitle(p.title))) continue
      await prisma.caseTask.create({
        data: {
          assessmentId,
          title: p.title,
          taskType: PROPOSED_TASK_TYPE,
          priority: p.priority,
          status: 'open',
          reviewStatus: 'pending',
          assignedRole: p.assignedRole,
          assignedTo: null,
          assignedUserId: null,
          notes: p.notes,
          sourceTemplateStepId: key(p),
          createdById: null,
          createdByName: AI_AUTHOR_NAME,
          escalationLevel: 'none',
        },
      })
      seen.add(key(p))
      created++
      slots--
    }
    if (created) logger.info('Proposed demand evidence tasks', { assessmentId, created })
    return created
  } catch (error: any) {
    logger.warn('Could not propose demand evidence tasks', { assessmentId, error: error?.message })
    return 0
  }
}
