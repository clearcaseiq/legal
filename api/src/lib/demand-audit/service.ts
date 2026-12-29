/**
 * Demand Quality Audit runner and release gate.
 *
 * An audit reads one version of a letter and the case behind it, records the
 * fingerprints of both, and stores its findings. Release (finalize, send,
 * email to a carrier) is decided here and nowhere else: the latest audit must
 * be complete, current for the draft and the sources, and have every finding
 * resolved. Anything less blocks: the audit fails closed.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { prisma } from '../prisma'
import { logger } from '../logger'
import { getLlmChatClient, LLM_CHAT_MODEL } from '../llm-client'
import { estimateCostUsd } from '../llm-pricing'
import { recordAiRun } from '../ai-run'
import { ensureLocalCopy } from '../object-storage'
import { resolveEvidencePath, readDocumentPages } from '../evidence-processing'
import { loadDemandAuditContext, parseAssessmentFacts } from '../demand-drafting'
import { enclosuresIn, planDemandExhibits } from '../demand-docx'
import { deriveSOLStatusFromFacts } from '../deadline-engine'
import { MMI_CLAIM, runDeterministicRules, type AuditFile, type DeterministicInput } from './deterministic'
import { CLAIMS_PROMPT_VERSION, verifyDemandClaims, type ExhibitDigest, type SourcePage } from './claims'
import { attributeClaim, recordFactsOf } from './provenance'
import {
  DQA_RULES,
  DQA_RULE_VERSION,
  SEVERITY_ORDER,
  auditCategoryOf,
  findingKindOf,
  resolutionRefusal,
  severityOf,
  type AuditEvidence,
  type DqaRule,
  type DraftFinding,
  type Severity,
  type SupportStatus,
} from './rules'
import { dollarsIn, norm } from './text'
import { SUPER_DEMAND_TEMPLATE, summarizeApprovalGate } from '../super-demand'
import { findTestDocuments } from '../medical-overview'
import { withLlmSubject } from '../llm-deidentify'
import { loadLlmSubject } from '../llm-subject'

const RUNNING_TIMEOUT_MS = 15 * 60 * 1000
const AI_BUDGET_MS = Number(process.env.DEMAND_AUDIT_AI_BUDGET_MS) || 150_000
const MAX_SOURCE_FILES = 30
const MAX_SOURCE_PAGES = 400
const SOURCE_CATEGORIES = new Set(['police_report', 'witness_statements', 'medical_records', 'bills', 'wage_verification', 'photos', 'video', 'other'])

export function draftHashOf(content: string | null | undefined): string {
  return crypto.createHash('sha256').update(String(content || '').replace(/\r\n/g, '\n')).digest('hex')
}

type LetterRow = {
  id: string
  assessmentId: string
  content: string
  targetAmount: number
  currentVersion: number
  status: string
  demandStyleId: string | null
  approvedDemandAmount: number | null
  template: string | null
  approvalChecklist: string | null
  reviewStatus: string | null
  approvedDraftHash: string | null
  approvedSourceHash: string | null
}

const LETTER_SELECT = {
  id: true,
  assessmentId: true,
  content: true,
  targetAmount: true,
  currentVersion: true,
  status: true,
  demandStyleId: true,
  approvedDemandAmount: true,
  template: true,
  approvalChecklist: true,
  reviewStatus: true,
  approvedDraftHash: true,
  approvedSourceHash: true,
} as const

/** The parts of a case an attestation can be about, each fingerprinted on its own. */
export type DataDomain = 'facts' | 'medical' | 'damages' | 'exhibits' | 'demand'

const sha = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')

/**
 * Fingerprint of the code that prompts for, judges and attributes AI findings.
 * A reused verification must come from identical code, not merely the same
 * hand-maintained version constant. Null (source unreadable) disables reuse.
 */
const AI_PIPELINE_VERSION: string | null = (() => {
  try {
    const ext = path.extname(__filename)
    const source = ['claims', 'provenance', 'rules', 'text'].map((m) => fs.readFileSync(path.join(__dirname, `${m}${ext}`), 'utf8'))
    return `${CLAIMS_PROMPT_VERSION}+${sha(source).slice(0, 12)}`
  } catch {
    return null
  }
})()

async function loadLetter(letterId: string): Promise<LetterRow | null> {
  return (await prisma.demandLetter.findUnique({ where: { id: letterId }, select: LETTER_SELECT })) as LetterRow | null
}

interface Prepared {
  letter: LetterRow
  draftHash: string
  sourceHash: string
  domains: Record<DataDomain, string>
  evidenceCutoff: Date | null
  input: Omit<DeterministicInput, 'pageCounts'>
  assessment: any
}

/** Everything an audit reads, and the fingerprint of it. */
async function prepare(letter: LetterRow, now = new Date()): Promise<Prepared | null> {
  const loaded = await loadDemandAuditContext(letter)
  if (!loaded) return null
  const { ctx, assessment } = loaded
  const files: AuditFile[] = (assessment.evidenceFiles || []).map((f: any) => ({
    id: f.id,
    originalName: f.originalName,
    category: f.category,
    identityCheck: f.identityCheck ?? null,
    contentHash: f.contentHash ?? null,
    createdAt: f.createdAt,
    ocrText: f.ocrText ?? null,
  }))
  const content = letter.content || ''
  const enclosures = enclosuresIn(content).length
    ? (await planDemandExhibits(letter.assessmentId, content)).map((e) => ({ number: e.number, label: e.label, fileId: e.file?.id ?? null }))
    : []
  const facts = parseAssessmentFacts(assessment.facts) as Record<string, unknown>
  const sol = deriveSOLStatusFromFacts({
    facts,
    claimType: assessment.claimType,
    venueState: assessment.venueState,
    venueCounty: assessment.venueCounty,
  })
  const sourceHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        record: ctx.caseRecord,
        ledger: ctx.ledger.entries,
        incident: (facts as any)?.incident?.date ?? null,
        venue: [assessment.venueState, assessment.venueCounty, assessment.claimType],
        files: files.map((f) => [f.id, f.contentHash, f.category, f.identityCheck, f.ocrText ? sha(f.ocrText) : null]).sort(),
        approvedDemandAmount: letter.approvedDemandAmount,
        targetAmount: letter.targetAmount,
      }),
    )
    .digest('hex')
  const evidenceCutoff = files.reduce<Date | null>((latest, f) => (!latest || f.createdAt > latest ? f.createdAt : latest), null)
  const record = ctx.caseRecord as any
  const domains: Record<DataDomain, string> = {
    facts: sha({
      incident: (facts as any)?.incident ?? null,
      liability: record.liability ?? null,
      claim: record.claim ?? null,
      client: record.clientName ?? null,
      venue: [assessment.venueState, assessment.venueCounty, assessment.claimType],
    }),
    medical: sha(record.medical ?? null),
    damages: sha({ items: record.damageItems ?? null, ledger: ctx.ledger.entries, measure: record.medicalSpecialsMeasure ?? null }),
    exhibits: sha({
      exhibits: record.exhibits ?? null,
      files: files.map((f) => [f.id, f.contentHash, f.category, f.identityCheck]).sort(),
    }),
    demand: sha([letter.approvedDemandAmount, letter.targetAmount]),
  }
  return {
    letter,
    draftHash: draftHashOf(content),
    sourceHash,
    domains,
    evidenceCutoff,
    assessment,
    input: {
      content,
      targetAmount: letter.targetAmount,
      approvedDemandAmount: letter.approvedDemandAmount,
      ctx,
      files,
      enclosures,
      referenceCode: assessment.referenceCode ?? null,
      venueState: assessment.venueState ?? null,
      sol: { status: sol.status, expiresAt: sol.expiresAt ?? null },
      now,
    },
  }
}

/** Page text for the files the letter could draw on: the enclosed exhibits first. */
async function loadSourcePages(prepared: Prepared): Promise<{ pages: SourcePage[]; pageCounts: Map<string, number> }> {
  const exhibits = prepared.input.ctx.caseRecord.exhibits ?? []
  const exhibitOf = new Map(exhibits.filter((e) => e.fileId).map((e) => [e.fileId as string, e.number]))
  const rows = (prepared.assessment.evidenceFiles || []) as any[]
  const ordered = [
    ...rows.filter((f) => exhibitOf.has(f.id)),
    ...rows.filter((f) => !exhibitOf.has(f.id) && SOURCE_CATEGORIES.has(f.category)),
  ].slice(0, MAX_SOURCE_FILES)

  const pages: SourcePage[] = []
  const pageCounts = new Map<string, number>()
  for (const f of ordered) {
    if (pages.length >= MAX_SOURCE_PAGES) break
    let read: Array<{ page: number | null; text: string }> = []
    try {
      const resolved = resolveEvidencePath(f.filePath)
      if (await ensureLocalCopy(resolved).catch(() => false)) {
        read = await readDocumentPages(resolved, f.mimetype, { ocr: false })
      }
    } catch (error: any) {
      logger.warn('Demand audit could not read a source file', { fileId: f.id, error: error?.message })
    }
    if (read.some((p) => p.page != null)) pageCounts.set(f.id, Math.max(...read.map((p) => p.page ?? 0)))
    if (!read.length && f.ocrText?.trim()) {
      read = String(f.ocrText)
        .split('\f')
        .map((text: string, i: number, all: string[]) => ({ page: all.length > 1 ? i + 1 : null, text }))
        .filter((p: { text: string }) => p.text.trim())
    }
    for (const p of read) {
      pages.push({ fileId: f.id, fileName: f.originalName, exhibit: exhibitOf.get(f.id) ?? null, page: p.page, text: p.text, category: f.category ?? null })
    }
  }
  return { pages, pageCounts }
}

/** The case in one line: what kind of claim, when, where and whose. */
function matterOf(prepared: Prepared): string | undefined {
  const incident = (prepared.input.ctx.facts as any)?.incident
  const claimType = prepared.assessment.claimType ? `${String(prepared.assessment.claimType).replace(/_/g, ' ')} claim` : null
  const parts = [
    claimType,
    incident?.date ? `incident on ${String(incident.date).slice(0, 10)}` : null,
    incident?.location ? `at ${incident.location}` : null,
    prepared.input.ctx.caseRecord.clientName ? `client ${prepared.input.ctx.caseRecord.clientName}` : null,
  ].filter(Boolean)
  return parts.length ? parts.join('; ') : undefined
}

function exhibitDigests(prepared: Prepared, pages: SourcePage[]): ExhibitDigest[] {
  const rows = (prepared.assessment.evidenceFiles || []) as any[]
  return (prepared.input.ctx.caseRecord.exhibits ?? []).map((e) => {
    const file = rows.find((f) => f.id === e.fileId)
    const text =
      pages.filter((p) => p.fileId === e.fileId).map((p) => p.text).join('\n').slice(0, 700) ||
      [file?.aiSummary, file?.ocrText].filter(Boolean).join('\n').slice(0, 700)
    return { number: e.number, label: e.label, category: file?.category ?? e.section, text }
  })
}

/**
 * A finding's identity across runs. Claim-verification findings are keyed by
 * the letter sentence alone: the model may file the same problem under a
 * neighbouring rule on a rerun, and that must not make it a new finding.
 */
export function fingerprintOf(f: DraftFinding): string {
  if (f.fingerprint) return f.fingerprint
  return crypto.createHash('sha1').update(f.source === 'ai' ? `ai|${f.key}` : `${f.ruleId}|${f.key}`).digest('hex')
}

/** Short reference for a finding that stays the same across reruns, e.g. "F-3F9A1C". */
export function findingRef(fingerprint: string): string {
  return `F-${fingerprint.slice(0, 6).toUpperCase()}`
}

const BASIS_DOMAINS: Record<DqaRule['group'], DataDomain[]> = {
  identity: ['facts'],
  liability: ['facts'],
  medical: ['medical'],
  damages: ['damages'],
  exhibits: ['exhibits'],
  process: ['facts', 'medical', 'damages', 'exhibits'],
}

/**
 * The case data a finding is judged against: its rule group's domains, plus
 * the documents for a claim-verification finding. A resolution recorded
 * against one basis does not carry to an audit of different facts.
 */
export function resolutionBasis(ruleId: string, source: string, domains: Record<DataDomain, string> | null | undefined): string | null {
  if (!domains) return null
  const wanted = new Set(BASIS_DOMAINS[DQA_RULES[ruleId]?.group ?? 'process'])
  if (source === 'ai') wanted.add('exhibits')
  return sha([...wanted].sort().map((d) => [d, domains[d]]))
}

/**
 * Drop claim-verification findings a deterministic rule already raises: the
 * MMI conflict, an unsourced earning-capacity figure, or the same rule on the
 * same sentence. One problem, one finding, one resolution.
 */
export function consolidateFindings(findings: DraftFinding[]): DraftFinding[] {
  const fixed = findings.filter((f) => f.source !== 'ai')
  const mmi = fixed.some((f) => f.ruleId === 'DQA-214')
  const capacity = new Set(
    fixed.filter((f) => f.ruleId === 'DQA-311').flatMap((f) => dollarsIn(`${f.title} ${f.claim ?? ''}`).map((a) => Math.round(a.value))),
  )
  const covered = new Set(fixed.filter((f) => f.claim).map((f) => `${f.ruleId}|${norm(f.claim as string)}`))
  return findings.filter((f) => {
    if (f.source !== 'ai') return true
    const text = `${f.claim ?? ''} ${f.title}`
    if (mmi && MMI_CLAIM.test(text)) return false
    if (capacity.size && /earning capacity/i.test(text) && dollarsIn(text).some((a) => capacity.has(Math.round(a.value)))) return false
    return !(f.claim && covered.has(`${f.ruleId}|${norm(f.claim)}`))
  })
}

export interface AuditSummary {
  critical: number
  high: number
  medium: number
  low: number
  open: number
  resolved: number
  claims: number
  bySupport: Record<string, number>
  sourcePages: number
  /** Fingerprints of the case data the audit read, per domain. */
  domains?: Record<DataDomain, string>
  /** Claim verification taken from this earlier audit of the identical letter and sources. */
  aiReusedFrom?: string | null
}

async function persistFindings(auditId: string, letterId: string, findings: DraftFinding[], domains: Record<DataDomain, string>) {
  const unique = new Map<string, DraftFinding>()
  for (const f of findings) unique.set(fingerprintOf(f), f)
  const prints = [...unique.keys()]
  const resolutions = prints.length
    ? await prisma.demandAuditResolution.findMany({
        where: { demandLetterId: letterId, fingerprint: { in: prints } },
        orderBy: { createdAt: 'desc' },
      })
    : []
  const latest = new Map<string, (typeof resolutions)[number]>()
  for (const r of resolutions) if (!latest.has(r.fingerprint)) latest.set(r.fingerprint, r)

  const rows = [...unique].map(([fingerprint, f]) => {
    const r = latest.get(fingerprint)
    // A resolution carries only while the facts it was judged against are
    // unchanged, and the rule still allows it for whoever made it.
    const carries =
      r &&
      r.basis != null &&
      r.basis === resolutionBasis(f.ruleId, f.source, domains) &&
      !resolutionRefusal(f.ruleId, r.disposition, r.reason, { isAttorney: r.actorIsAttorney })
    return {
      auditId,
      ruleId: f.ruleId,
      severity: severityOf(f.ruleId),
      source: f.source,
      title: f.title.slice(0, 500),
      detail: f.detail,
      claim: f.claim ?? null,
      support: f.support ?? null,
      evidence: f.evidence?.length ? JSON.stringify(f.evidence.slice(0, 8)) : null,
      recommendation: f.recommendation ?? null,
      fingerprint,
      status: carries ? 'resolved' : 'open',
      resolutionId: carries ? r!.id : null,
    }
  })
  if (rows.length) await prisma.demandAuditFinding.createMany({ data: rows })
  return rows
}

/** The parts of a stored summary that the findings rows cannot recompute. */
function auditMetadata(stored: AuditSummary | null | undefined): Partial<AuditSummary> {
  if (!stored) return {}
  return {
    claims: stored.claims,
    bySupport: stored.bySupport,
    sourcePages: stored.sourcePages,
    ...(stored.domains ? { domains: stored.domains } : {}),
    ...(stored.aiReusedFrom ? { aiReusedFrom: stored.aiReusedFrom } : {}),
  }
}

function summarize(rows: Array<{ severity: string; status: string; support?: string | null }>, extra: Partial<AuditSummary> = {}): AuditSummary {
  const s: AuditSummary = { critical: 0, high: 0, medium: 0, low: 0, open: 0, resolved: 0, claims: 0, bySupport: {}, sourcePages: 0, ...extra }
  for (const r of rows) {
    if (r.status === 'open') {
      s.open += 1
      if ((SEVERITY_ORDER as string[]).includes(r.severity)) s[r.severity as Severity] += 1
    } else s.resolved += 1
  }
  return s
}

/**
 * Claim verification of this exact letter against these exact sources, from an
 * earlier complete audit under the same rules, prompt and model. Rerunning the
 * model on unchanged input only adds sampling noise to a settled answer.
 */
export async function reusableVerification(auditId: string, prepared: Pick<Prepared, 'letter' | 'draftHash' | 'sourceHash'>) {
  if (!AI_PIPELINE_VERSION) return null
  const prior = await prisma.demandAudit.findFirst({
    where: {
      demandLetterId: prepared.letter.id,
      assessmentId: prepared.letter.assessmentId,
      id: { not: auditId },
      status: 'complete',
      aiStatus: 'ok',
      draftHash: prepared.draftHash,
      sourceHash: prepared.sourceHash,
      ruleVersion: DQA_RULE_VERSION,
      promptVersion: AI_PIPELINE_VERSION,
      modelVersion: LLM_CHAT_MODEL,
    },
    orderBy: { startedAt: 'desc' },
  })
  if (!prior) return null
  const rows = await prisma.demandAuditFinding.findMany({ where: { auditId: prior.id, source: 'ai' } })
  const findings: DraftFinding[] = rows.map((r) => ({
    ruleId: r.ruleId,
    key: r.fingerprint,
    fingerprint: r.fingerprint,
    source: 'ai',
    title: r.title,
    detail: r.detail,
    claim: r.claim,
    support: (r.support as SupportStatus | null) ?? null,
    evidence: evidenceOf(r) as AuditEvidence[],
    recommendation: r.recommendation,
  }))
  return { auditId: prior.id, findings, summary: parseSummary(prior.summary) }
}

async function executeAudit(auditId: string, prepared: Prepared, options: { fresh?: boolean } = {}) {
  const started = Date.now()
  try {
    const { pages, pageCounts } = await loadSourcePages(prepared)
    const findings = runDeterministicRules({ ...prepared.input, pageCounts })

    const client = getLlmChatClient()
    let aiStatus: 'ok' | 'skipped' | 'timeout' | 'error' = 'skipped'
    let aiError: string | null = null
    let bySupport: Record<string, number> = {}
    let claimCount = 0
    const reused = client && !options.fresh ? await reusableVerification(auditId, prepared) : null
    if (reused) {
      aiStatus = 'ok'
      findings.push(...reused.findings)
      claimCount = reused.summary?.claims ?? 0
      bySupport = reused.summary?.bySupport ?? {}
      logger.info('Demand audit reused claim verification', { auditId, from: reused.auditId })
    } else if (client) {
      const usage = { promptTokens: 0, completionTokens: 0 }
      const subject = await loadLlmSubject(prepared.letter.assessmentId)
      const recordFacts = recordFactsOf(prepared.input.ctx)
      const run = await verifyDemandClaims({
        letter: prepared.input.content,
        pages,
        exhibits: exhibitDigests(prepared, pages),
        today: prepared.input.now.toISOString().slice(0, 10),
        budgetMs: AI_BUDGET_MS,
        attribute: (c) => attributeClaim(c, prepared.input.ctx, recordFacts, pages),
        matter: matterOf(prepared),
        complete: async (system, user) => {
          const completion = await client.chat.completions.create(withLlmSubject({
            model: LLM_CHAT_MODEL,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            temperature: 0,
            // A long demand yields 40+ claims; a cap that truncates the JSON fails the whole verification.
            max_tokens: 12000,
            response_format: { type: 'json_object' },
          }, subject))
          usage.promptTokens += completion.usage?.prompt_tokens || 0
          usage.completionTokens += completion.usage?.completion_tokens || 0
          return completion.choices[0]?.message?.content ?? null
        },
      })
      aiStatus = run.status
      aiError = run.error ?? null
      findings.push(...run.findings)
      claimCount = run.claims.length
      for (const c of run.claims) bySupport[c.status] = (bySupport[c.status] || 0) + 1
      void recordAiRun({
        kind: 'demand_quality_audit',
        assessmentId: prepared.letter.assessmentId,
        provider: 'openai',
        model: LLM_CHAT_MODEL,
        status: run.status === 'ok' ? 'ok' : 'error',
        error: run.error,
        inputSummary: { auditId, sourcePages: pages.length, letterChars: prepared.input.content.length },
        outputSummary: {
          claims: run.claims.length,
          findings: run.findings.length,
          bySupport,
          costUsd: estimateCostUsd(LLM_CHAT_MODEL, usage.promptTokens, usage.completionTokens),
        },
        latencyMs: Date.now() - started,
        tokenUsage: { ...usage, totalTokens: usage.promptTokens + usage.completionTokens },
      })
    } else {
      aiError = client ? 'Sending case documents to the model is turned off for this deployment.' : 'No model is configured.'
    }

    if (aiStatus !== 'ok') {
      findings.push({
        ruleId: 'DQA-900',
        key: `ai-incomplete:${prepared.draftHash.slice(0, 16)}`,
        source: 'deterministic',
        title:
          aiStatus === 'timeout'
            ? 'Claim verification timed out'
            : aiStatus === 'skipped'
              ? 'Claim verification did not run'
              : 'Claim verification failed',
        detail: `${aiError || 'The letter\u2019s factual claims were not checked against the records.'} Unverified claims never count as passing.`,
        recommendation: 'Rerun the audit. If it cannot complete, an attorney must check every factual claim against the records and record that here.',
      })
    }

    const rows = await persistFindings(auditId, prepared.letter.id, consolidateFindings(findings), prepared.domains)
    const summary = summarize(rows, {
      claims: claimCount,
      bySupport,
      sourcePages: pages.length,
      domains: prepared.domains,
      aiReusedFrom: reused?.auditId ?? null,
    })
    await prisma.demandAudit.update({
      where: { id: auditId },
      data: {
        status: 'complete',
        aiStatus,
        aiError,
        modelVersion: aiStatus === 'skipped' ? null : LLM_CHAT_MODEL,
        summary: JSON.stringify(summary),
        completedAt: new Date(),
      },
    })
    logger.info('Demand quality audit complete', { auditId, letterId: prepared.letter.id, aiStatus, open: summary.open })
  } catch (error: any) {
    logger.error('Demand quality audit failed', { auditId, error: error?.message })
    await prisma.demandAudit
      .update({ where: { id: auditId }, data: { status: 'failed', aiError: error?.message || String(error), completedAt: new Date() } })
      .catch(() => null)
  }
}

export class DemandAuditBusyError extends Error {
  readonly status = 409
  constructor(readonly auditId: string) {
    super('An audit of this letter is already running.')
    this.name = 'DemandAuditBusyError'
  }
}

export async function startDemandAudit(
  letterId: string,
  actor: { id?: string | null; name?: string | null },
  options: { wait?: boolean; fresh?: boolean } = {},
) {
  const letter = await loadLetter(letterId)
  if (!letter) return null
  const prepared = await prepare(letter)
  if (!prepared) return null
  // The running check and the insert share a per-letter transaction lock, so two
  // clicks (or two tabs, or two instances) cannot both start an audit.
  const audit = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`demand-audit:${letter.id}`}))`
    const running = await tx.demandAudit.findFirst({
      where: { demandLetterId: letter.id, status: 'running', startedAt: { gt: new Date(Date.now() - RUNNING_TIMEOUT_MS) } },
      select: { id: true },
    })
    if (running) throw new DemandAuditBusyError(running.id)
    return tx.demandAudit.create({
      data: {
        demandLetterId: letter.id,
        assessmentId: letter.assessmentId,
        letterVersion: letter.currentVersion,
        draftHash: prepared.draftHash,
        sourceHash: prepared.sourceHash,
        evidenceCutoff: prepared.evidenceCutoff,
        ruleVersion: DQA_RULE_VERSION,
        promptVersion: AI_PIPELINE_VERSION ?? CLAIMS_PROMPT_VERSION,
        requestedById: actor.id ?? null,
        requestedByName: actor.name ?? null,
      },
    })
  })
  const run = executeAudit(audit.id, prepared, { fresh: options.fresh })
  if (options.wait) await run
  else void run
  return audit
}

/** The newest audit of a letter, with a run that died mid-way marked failed. */
export async function latestAudit(letterId: string) {
  const audit = await prisma.demandAudit.findFirst({ where: { demandLetterId: letterId }, orderBy: { startedAt: 'desc' } })
  if (audit?.status === 'running' && Date.now() - audit.startedAt.getTime() > RUNNING_TIMEOUT_MS) {
    return prisma.demandAudit.update({
      where: { id: audit.id },
      data: { status: 'failed', aiError: 'The audit did not finish. Run it again.', completedAt: new Date() },
    })
  }
  return audit
}

export async function runningAudit(letterId: string) {
  const audit = await latestAudit(letterId)
  return audit?.status === 'running' ? audit : null
}

export type ReleaseState = 'blocked' | 'ready_to_finalize' | 'ready_to_send' | 'sent'

export type ReleaseBlockerCode =
  | 'letter_missing'
  | 'already_sent'
  | 'ai_draft_unreviewed'
  | 'audit_missing'
  | 'audit_running'
  | 'audit_failed'
  | 'audit_stale'
  | 'open_findings'
  | 'approval_gate'
  | 'not_finalized'
  | 'not_approved'
  | 'approval_stale'
  | 'test_documents'

export interface ReleaseBlocker {
  code: ReleaseBlockerCode
  message: string
}

/**
 * The one release status for a letter. The readiness panel, the audit panel,
 * the approval gate, finalize, send and email-to-carrier all read this; none
 * of them decides release on its own.
 */
export interface ReleaseDecision {
  ok: boolean
  state: ReleaseState
  /** What `ok` was decided for: finalizing a draft, or sending a finalized letter. */
  action: 'finalize' | 'send'
  letterStatus: string | null
  reasons: string[]
  blockers: ReleaseBlocker[]
  auditId: string | null
  stale: { draft: boolean; sources: boolean; version: boolean }
  draftHash: string
  sourceHash: string | null
  openBySeverity: Record<Severity, number>
}

/**
 * What each approval-gate attestation is about: the case data it vouches for,
 * and the audit findings that must be closed before it can be signed. An open
 * finding in scope means the attorney would be attesting to something the
 * audit says is not true yet.
 */
export const GATE_DEPENDENCIES: Record<string, { domains: DataDomain[]; covers: (f: { ruleId: string; source: string }) => boolean; scope: string }> = {
  facts_reviewed: {
    domains: ['facts'],
    covers: (f) => ['identity', 'liability'].includes(DQA_RULES[f.ruleId]?.group ?? ''),
    scope: 'identity, venue and liability',
  },
  medical_reviewed: { domains: ['medical'], covers: (f) => DQA_RULES[f.ruleId]?.group === 'medical', scope: 'medical' },
  damages_reconciled: {
    domains: ['damages'],
    covers: (f) => DQA_RULES[f.ruleId]?.group === 'damages' && f.ruleId !== 'DQA-306',
    scope: 'damages',
  },
  exhibits_verified: { domains: ['exhibits'], covers: (f) => DQA_RULES[f.ruleId]?.group === 'exhibits', scope: 'exhibit and citation' },
  confidence_reviewed: {
    domains: ['facts', 'medical', 'damages', 'exhibits'],
    covers: (f) => f.source === 'ai' || f.ruleId === 'DQA-900',
    scope: 'claim-verification',
  },
  demand_authorized: { domains: ['demand'], covers: (f) => f.ruleId === 'DQA-306', scope: 'demand-amount' },
}

/** Per gate item: the current fingerprint of the letter text and the data it attests to. */
export function gateFingerprints(draftHash: string, domains: Record<DataDomain, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(GATE_DEPENDENCIES).map(([key, dep]) => [key, sha([draftHash, ...dep.domains.map((d) => domains[d])])]),
  )
}

/** Current fingerprints of a letter and its case. */
export async function currentHashes(letterId: string) {
  const letter = await loadLetter(letterId)
  if (!letter) return null
  const prepared = await prepare(letter)
  const draftHash = draftHashOf(letter.content)
  return {
    letter,
    draftHash,
    sourceHash: prepared?.sourceHash ?? null,
    gateFingerprints: prepared ? gateFingerprints(draftHash, prepared.domains) : null,
  }
}

function auditIsCurrent(
  audit: { status: string; letterVersion: number; draftHash: string; sourceHash: string },
  current: { letter: LetterRow; draftHash: string; sourceHash: string | null },
) {
  return (
    audit.status === 'complete' &&
    audit.letterVersion === current.letter.currentVersion &&
    audit.draftHash === current.draftHash &&
    Boolean(current.sourceHash) &&
    audit.sourceHash === current.sourceHash
  )
}

/** The gate as the attorney sees it now: signatures on changed data no longer count. */
export async function approvalGateView(letterId: string) {
  const current = await currentHashes(letterId)
  if (!current || current.letter.template !== SUPER_DEMAND_TEMPLATE) return null
  const gate = summarizeApprovalGate(current.letter.approvalChecklist, current.letter.currentVersion, current.gateFingerprints)
  const audit = await latestAudit(letterId)
  const open =
    audit && auditIsCurrent(audit, current)
      ? await prisma.demandAuditFinding.findMany({ where: { auditId: audit.id, status: 'open' }, select: { ruleId: true, source: true } })
      : null
  return {
    ...gate,
    items: gate.items.map((item) => {
      const dep = GATE_DEPENDENCIES[item.key]
      const blocking = open && dep ? open.filter(dep.covers).length : 0
      return {
        ...item,
        openFindings: blocking,
        signable: Boolean(open) && blocking === 0,
        blockedReason: !open
          ? 'Run the Demand Quality Audit on the current letter first.'
          : blocking
            ? `Resolve the ${blocking} open ${dep.scope} finding${blocking === 1 ? '' : 's'} first.`
            : null,
      }
    }),
  }
}

/**
 * Why `keys` cannot be signed now, or null. Signing needs a complete audit of
 * the current letter and case, with no open finding in the item's scope.
 */
export async function attestationRefusal(
  letterId: string,
  keys: string[],
): Promise<{ status: number; error: string; items?: Array<{ key: string; openFindings: number }> } | null> {
  if (!keys.length) return null
  const current = await currentHashes(letterId)
  if (!current) return { status: 404, error: 'Demand letter not found' }
  const audit = await latestAudit(letterId)
  if (!audit || !auditIsCurrent(audit, current)) {
    return {
      status: 409,
      error:
        audit?.status === 'running'
          ? 'The Demand Quality Audit is still running. Sign after it completes.'
          : 'Run the Demand Quality Audit on the current letter before signing the approval gate.',
    }
  }
  const open = await prisma.demandAuditFinding.findMany({ where: { auditId: audit.id, status: 'open' }, select: { ruleId: true, source: true } })
  const blocked = keys
    .map((key) => ({ key, dep: GATE_DEPENDENCIES[key] }))
    .filter(({ dep }) => dep)
    .map(({ key, dep }) => ({ key, scope: dep.scope, openFindings: open.filter(dep.covers).length }))
    .filter((b) => b.openFindings > 0)
  if (!blocked.length) return null
  const first = blocked[0]
  return {
    status: 409,
    error: `This attestation depends on ${first.openFindings} open ${first.scope} finding${first.openFindings === 1 ? '' : 's'}. Resolve ${first.openFindings === 1 ? 'it' : 'them'} in the Demand Quality Audit first.`,
    items: blocked.map(({ key, openFindings }) => ({ key, openFindings })),
  }
}

export async function releaseDecision(letterId: string, requested: 'finalize' | 'send' | 'view' = 'view'): Promise<ReleaseDecision> {
  const current = await currentHashes(letterId)
  const audit = await latestAudit(letterId)
  const open: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 }
  const status = current?.letter.status ?? null
  const action: 'finalize' | 'send' = requested === 'view' ? (status && status !== 'DRAFT' ? 'send' : 'finalize') : requested
  const decision: ReleaseDecision = {
    ok: false,
    state: 'blocked',
    action,
    letterStatus: status,
    reasons: [],
    blockers: [],
    auditId: audit?.id ?? null,
    stale: { draft: false, sources: false, version: false },
    draftHash: current?.draftHash ?? '',
    sourceHash: current?.sourceHash ?? null,
    openBySeverity: open,
  }
  const block = (code: ReleaseBlockerCode, message: string) => {
    decision.blockers.push({ code, message })
    decision.reasons.push(message)
  }
  const done = () => {
    decision.ok = decision.blockers.length === 0
    decision.state = status === 'SENT' ? 'sent' : !decision.ok ? 'blocked' : action === 'send' ? 'ready_to_send' : 'ready_to_finalize'
    return decision
  }

  if (!current) {
    block('letter_missing', 'The letter or its case could not be loaded.')
    return done()
  }
  const { letter } = current
  if (letter.status === 'SENT') {
    block('already_sent', 'This demand has already been sent.')
    return done()
  }
  if (letter.reviewStatus === 'pending') block('ai_draft_unreviewed', 'Approve the AI draft before it can be released.')

  if (!audit) block('audit_missing', 'Run the Demand Quality Audit on this letter first.')
  else if (audit.status === 'running') block('audit_running', 'The Demand Quality Audit is still running.')
  else if (audit.status !== 'complete') block('audit_failed', 'The last Demand Quality Audit did not finish. Run it again.')
  else {
    decision.stale = {
      version: audit.letterVersion !== letter.currentVersion,
      draft: audit.draftHash !== current.draftHash,
      sources: !current.sourceHash || audit.sourceHash !== current.sourceHash,
    }
    if (decision.stale.version || decision.stale.draft) block('audit_stale', 'The letter changed after the last audit. Run the audit again.')
    else if (decision.stale.sources) block('audit_stale', 'Case evidence or figures changed after the last audit. Run the audit again.')

    const findings = await prisma.demandAuditFinding.findMany({ where: { auditId: audit.id, status: 'open' }, select: { severity: true } })
    for (const f of findings) if (f.severity in open) open[f.severity as Severity] += 1
    const blocking = SEVERITY_ORDER.filter((s) => open[s] > 0).map((s) => `${open[s]} ${s}`)
    if (blocking.length) block('open_findings', `Resolve the open audit findings first (${blocking.join(', ')}).`)
  }

  if (letter.template === SUPER_DEMAND_TEMPLATE) {
    const gate = summarizeApprovalGate(letter.approvalChecklist, letter.currentVersion, current.gateFingerprints)
    if (!gate.complete) {
      const invalidated = gate.items.filter((i) => i.invalidated).length
      block(
        'approval_gate',
        gate.stale
          ? 'The letter changed after the attorney approval gate was signed. Sign it again.'
          : invalidated
            ? `The case changed after ${invalidated} approval-gate item${invalidated === 1 ? ' was' : 's were'} signed. Review and sign ${invalidated === 1 ? 'it' : 'them'} again.`
            : `Complete the attorney approval gate (${gate.items.filter((i) => i.checked).length} of ${gate.items.length} signed).`,
      )
    }
  }

  if (action === 'send') {
    if (letter.status === 'DRAFT') block('not_finalized', 'Approve and finalize the letter before sending it.')
    else if (!letter.approvedDraftHash) block('not_approved', 'An attorney has not approved this letter against a passing audit.')
    else if (letter.approvedDraftHash !== current.draftHash || letter.approvedSourceHash !== current.sourceHash) {
      block('approval_stale', 'The case changed after the attorney approved this letter. Rerun the audit and approve it again.')
    }
    const testDocuments = await findTestDocuments(letter.assessmentId)
    if (testDocuments.length) {
      block('test_documents', 'This case contains documents labelled synthetic or test material and cannot be sent as a real demand.')
    }
  }
  return done()
}

export function parseSummary(raw: string | null | undefined): AuditSummary | null {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function evidenceOf(f: { evidence: string | null }): Array<Record<string, any>> {
  try {
    return f.evidence ? JSON.parse(f.evidence) : []
  } catch {
    return []
  }
}

/** Where each cited file can be opened, so the source viewer can jump to the page. */
export async function fileUrlsFor(findings: Array<{ evidence: string | null }>): Promise<Map<string, string>> {
  const ids = [...new Set(findings.flatMap((f) => evidenceOf(f).map((e) => e.fileId)).filter((id): id is string => Boolean(id)))]
  if (!ids.length) return new Map()
  const rows = await prisma.evidenceFile.findMany({ where: { id: { in: ids } }, select: { id: true, fileUrl: true } })
  return new Map(rows.map((r) => [r.id, r.fileUrl]))
}

export function serializeFinding(f: any, resolution?: any, fileUrls?: Map<string, string>) {
  const evidence = evidenceOf(f).map((e) => ({ ...e, fileUrl: (e.fileId && fileUrls?.get(e.fileId)) || null }))
  const rule = DQA_RULES[f.ruleId]
  return {
    id: f.id,
    ref: f.fingerprint ? findingRef(f.fingerprint) : f.ruleId,
    category: auditCategoryOf(f.ruleId),
    ruleId: f.ruleId,
    ruleTitle: rule?.title ?? f.ruleId,
    group: rule?.group ?? 'process',
    resolve: rule?.resolve ?? 'fix',
    severity: f.severity,
    source: f.source,
    title: f.title,
    detail: f.detail,
    claim: f.claim,
    support: f.support,
    kind: findingKindOf(f.ruleId, f.support),
    evidence,
    recommendation: f.recommendation,
    status: f.status,
    resolution: resolution
      ? {
          id: resolution.id,
          disposition: resolution.disposition,
          reason: resolution.reason,
          actorName: resolution.actorName,
          actorIsAttorney: resolution.actorIsAttorney,
          createdAt: resolution.createdAt,
        }
      : null,
  }
}

export async function auditView(audit: any, filters: { severity?: string; status?: string; ruleId?: string } = {}) {
  const findings = await prisma.demandAuditFinding.findMany({ where: { auditId: audit.id } })
  const resIds = findings.map((f) => f.resolutionId).filter((id): id is string => Boolean(id))
  const resolutions = resIds.length ? await prisma.demandAuditResolution.findMany({ where: { id: { in: resIds } } }) : []
  const resById = new Map(resolutions.map((r) => [r.id, r]))
  const rank = (s: string) => SEVERITY_ORDER.indexOf(s as Severity)
  const shown = findings
    .filter((f) => (!filters.severity || f.severity === filters.severity) && (!filters.status || f.status === filters.status) && (!filters.ruleId || f.ruleId === filters.ruleId))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1) || rank(a.severity) - rank(b.severity) || a.ruleId.localeCompare(b.ruleId))
  const release = await releaseDecision(audit.demandLetterId)
  const fileUrls = await fileUrlsFor(shown)
  return {
    audit: {
      id: audit.id,
      demandLetterId: audit.demandLetterId,
      letterVersion: audit.letterVersion,
      status: audit.status,
      aiStatus: audit.aiStatus,
      aiError: audit.aiError,
      ruleVersion: audit.ruleVersion,
      modelVersion: audit.modelVersion,
      promptVersion: audit.promptVersion,
      draftHash: audit.draftHash,
      sourceHash: audit.sourceHash,
      evidenceCutoff: audit.evidenceCutoff,
      requestedByName: audit.requestedByName,
      startedAt: audit.startedAt,
      completedAt: audit.completedAt,
      summary: audit.status === 'complete' ? summarize(findings, auditMetadata(parseSummary(audit.summary))) : parseSummary(audit.summary),
    },
    findings: shown.map((f) => serializeFinding(f, f.resolutionId ? resById.get(f.resolutionId) : undefined, fileUrls)),
    release,
  }
}

/** Record a reviewer's disposition of one finding on the letter's latest audit. */
export async function resolveFinding(args: {
  auditId: string
  findingId: string
  disposition: string
  reason: string
  actor: { id?: string | null; name?: string | null; isAttorney: boolean }
}): Promise<{ error: string; status: number } | { ok: true; resolutionId: string }> {
  const finding = await prisma.demandAuditFinding.findFirst({
    where: { id: args.findingId, auditId: args.auditId },
    include: { audit: { select: { id: true, demandLetterId: true, letterVersion: true, summary: true } } },
  })
  if (!finding) return { error: 'Finding not found', status: 404 }
  const latest = await latestAudit(finding.audit.demandLetterId)
  if (latest?.id !== finding.auditId) return { error: 'A newer audit has run. Resolve the finding on the latest audit.', status: 409 }
  if (finding.status === 'resolved') return { error: 'This finding is already resolved.', status: 409 }
  const refusal = resolutionRefusal(finding.ruleId, args.disposition, args.reason, { isAttorney: args.actor.isAttorney })
  if (refusal) return { error: refusal, status: 400 }

  const resolution = await prisma.demandAuditResolution.create({
    data: {
      demandLetterId: finding.audit.demandLetterId,
      fingerprint: finding.fingerprint,
      ruleId: finding.ruleId,
      disposition: args.disposition,
      reason: args.reason.trim().slice(0, 4000) || 'Acknowledged.',
      actorId: args.actor.id ?? null,
      actorName: args.actor.name ?? null,
      actorIsAttorney: args.actor.isAttorney,
      letterVersion: finding.audit.letterVersion,
      auditId: finding.auditId,
      basis: resolutionBasis(finding.ruleId, finding.source, parseSummary(finding.audit.summary)?.domains),
    },
  })
  await prisma.demandAuditFinding.update({ where: { id: finding.id }, data: { status: 'resolved', resolutionId: resolution.id } })
  return { ok: true, resolutionId: resolution.id }
}
