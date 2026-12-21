/**
 * Demand Quality Audit: the integrity checks added with evidence-grounded
 * drafting. Each reads the letter and the case files themselves. None takes
 * the evidence brief's word for what a document says; the brief is consulted
 * only to report what it is (which facts no attorney has reviewed, which
 * records it found in conflict).
 */
import { CONFIDENTIALITY_LEGENDS, pinpointCitations } from '../super-demand'
import { citableFacts } from '../demand-evidence-brief'
import type { AuditEvidence, DraftFinding } from './rules'
import type { AuditFile, DeterministicInput } from './deterministic'
import { US_STATES, norm, sentencesOf, snippet } from './text'

const SPEED_CLAIM = /\b(\d{1,3})\s*(?:mph|miles per hour|m\.p\.h\.)/gi
const SPEED_WORDS = /\b(?:speeding|excessive speed|high (?:rate of )?speed|unsafe speed|too fast)\b/i
const SPEED_UNKNOWN = /speed[^.\n]{0,40}\b(?:not determined|undetermined|unknown|not estimated|unable to determine)\b/i

const ILLUSTRATIVE = /\b(?:illustration|illustrative|diagram|rendering|reconstruction|not an? (?:actual )?photograph|synthetic|simulated)\b/i
const PHOTO = /\bphoto(?:graph)?s?\b/i

const FIRST_PERSON = /\b(?:I|I'm|I've|I'd|I'll|me|my|mine|myself)\b/
const CLIENT_NARRATIVE =
  /\b(?:car|vehicle|truck|drove|driving|stopped|light|intersection|hit|struck|rear-?ended|crash|collision|accident|hurt|pain|neck|back|shoulder|head|knee|hospital|ER|emergency|doctor|therapy|ambulance|injur\w*|sleep|work)\b/i
const CLOSING = /^(?:Very truly yours|Sincerely|Respectfully|Regards)\b/im

const STATUTORY =
  /\btime[- ]limited (?:demand|offer)\b|\bpolicy[- ]limits? demand\b|\b(?:Code Civ\. Proc\.|C\.C\.P\.|CCP|Code of Civil Procedure)\s*(?:\u00a7|section)?\s*999|\bFla\. Stat\.\s*\u00a7?\s*627\.4137|\bO\.C\.G\.A\.\s*\u00a7?\s*9-11-67\.1|\boffer (?:will|shall) (?:expire|be (?:deemed )?withdrawn|lapse)\b|\bautomatically (?:be )?withdrawn\b/i
const INADMISSIBLE = /\b(?:not admissible|inadmissible|may not be (?:used|admitted|offered) (?:as evidence|in evidence))\b/i
const APPROVAL_CLAIM =
  /\battorney[- ](?:reviewed|approved|certified)\b|\breviewed and approved\b|\b(?:approved|reviewed|certified) by (?:counsel|(?:the|our|an) attorney|the firm)\b|\bhas been (?:reviewed|approved) by\b/i

function stateCode(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim()
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase()
  const hit = Object.entries(US_STATES).find(([, name]) => name.toLowerCase() === s.toLowerCase())
  return hit?.[0] ?? null
}

/** The letter's body: after the title block, before the signature. */
function bodyOf(content: string): { text: string; offset: number } {
  const start = content.search(/^Dear\b/m)
  const end = content.search(CLOSING)
  const from = start >= 0 ? start : 0
  return { text: content.slice(from, end > from ? end : undefined), offset: from }
}

const outsideQuotes = (s: string) => s.replace(/\u201c[^\u201d]*\u201d/g, ' ').replace(/"[^"]*"/g, ' ')

function fileEvidence(input: DeterministicInput, f: AuditFile, index: number, role: AuditEvidence['role']): AuditEvidence {
  const exhibit = input.ctx.caseRecord.exhibits?.find((e) => e.fileId === f.id)?.number ?? null
  return { role, fileId: f.id, fileName: f.originalName, exhibit, page: null, quote: snippet(f.ocrText ?? '', index) }
}

/** Speeds the letter asserts that no case document records; a police report that left speed undetermined contradicts them. */
function speedRules(input: DeterministicInput, out: DraftFinding[]) {
  const { text } = bodyOf(input.content)
  for (const s of sentencesOf(text)) {
    const claim = outsideQuotes(s.text)
    const speeds = [...claim.matchAll(SPEED_CLAIM)].map((m) => m[1])
    const vague = !speeds.length && SPEED_WORDS.test(claim)
    if (!speeds.length && !vague) continue
    const backing = input.files.find((f) => {
      const t = f.ocrText ?? ''
      return speeds.length ? speeds.every((n) => new RegExp(`\\b${n}\\s*(?:mph|miles per hour)`, 'i').test(t)) : SPEED_WORDS.test(t)
    })
    if (backing) continue
    const unknown = input.files.map((f) => ({ f, m: SPEED_UNKNOWN.exec(f.ocrText ?? '') })).find((x) => x.m)
    out.push({
      ruleId: 'DQA-110',
      key: `speed:${norm(speeds.join(' ') || 'speeding')}`,
      source: 'deterministic',
      title: speeds.length ? `The letter states a speed of ${speeds.join(', ')} mph that no record supports` : 'The letter asserts speeding that no record supports',
      detail: unknown
        ? `${unknown.f.originalName} records the speed as not determined.`
        : 'No case document records the speed the letter states.',
      claim: s.text,
      support: unknown ? 'contradicted' : 'unsupported',
      evidence: unknown ? [fileEvidence(input, unknown.f, unknown.m!.index, 'conflict')] : [],
      recommendation: 'Remove the speed, or cite the record (a crash report, reconstruction or admission) that states it.',
    })
  }
}

/** An illustration, diagram or synthetic image the letter calls a photograph. */
function illustrationRules(input: DeterministicInput, out: DraftFinding[]) {
  const byId = new Map(input.files.map((f) => [f.id, f]))
  const exhibits = [
    ...(input.ctx.caseRecord.exhibits ?? []).map((e) => ({ number: String(e.number), label: e.label, fileId: e.fileId ?? null })),
    ...input.enclosures,
  ]
  const seen = new Set<string>()
  for (const e of exhibits) {
    const file = e.fileId ? byId.get(e.fileId) : undefined
    if (!file || seen.has(file.id)) continue
    const head = `${file.originalName} ${(file.ocrText ?? '').slice(0, 600)}`
    if (!ILLUSTRATIVE.test(head)) continue
    const mentions = sentencesOf(input.content).filter((s) => new RegExp(`\\bEx(?:hibit|\\.)\\s*${e.number}\\b`).test(s.text) && PHOTO.test(s.text))
    const labelled = PHOTO.test(e.label) && !ILLUSTRATIVE.test(e.label)
    if (!labelled && !mentions.length) continue
    seen.add(file.id)
    const marker = ILLUSTRATIVE.exec(head)
    out.push({
      ruleId: 'DQA-409',
      key: `illustration:${file.id}`,
      source: 'deterministic',
      title: `Exhibit ${e.number} is an illustration, not a photograph`,
      detail: `${file.originalName} identifies itself as "${marker?.[0]}", but the letter presents it as a photograph.`,
      claim: mentions[0]?.text ?? e.label,
      support: 'contradicted',
      evidence: [fileEvidence(input, file, Math.max(0, (file.ocrText ?? '').search(ILLUSTRATIVE)), 'conflict')],
      recommendation: 'Describe the exhibit as an illustration or diagram, or replace it with the actual photographs.',
    })
  }
}

/** The client's own first-person account carried into a letter the attorney signs. */
function voiceRules(input: DeterministicInput, out: DraftFinding[]) {
  const { text } = bodyOf(input.content)
  const hits = sentencesOf(text).filter((s) => {
    const claim = outsideQuotes(s.text)
    return FIRST_PERSON.test(claim) && CLIENT_NARRATIVE.test(claim)
  })
  if (!hits.length) return
  out.push({
    ruleId: 'DQA-410',
    key: 'first-person-narrative',
    source: 'deterministic',
    title: `${hits.length} sentence${hits.length === 1 ? '' : 's'} in the client's first person`,
    detail: 'An attorney letter describes the client in the third person and quotes the client only with attribution.',
    claim: hits[0].text,
    recommendation: 'Rewrite in the third person ("our client"), or quote the client with attribution.',
  })
}

/** Statutory time-limited or policy-limits demand language without an approved template for the venue. */
function statutoryRules(input: DeterministicInput, out: DraftFinding[]) {
  const m = STATUTORY.exec(input.content)
  if (!m) return
  const approval = input.ctx.style?.config.statutoryDemand ?? null
  const venue = stateCode(input.venueState)
  if (approval && venue && approval.jurisdiction === venue) return
  out.push({
    ruleId: 'DQA-411',
    key: `statutory:${norm(m[0])}`,
    source: 'deterministic',
    title: 'Time-limited demand language without an approved template',
    detail: approval
      ? `The firm's statutory demand template is approved for ${approval.jurisdiction}, not ${venue ?? 'this venue'}.`
      : 'Time-limited and policy-limits demands carry statutory requirements; this letter was not drafted from an attorney-approved template for the venue.',
    claim: snippet(input.content, m.index, 200),
    recommendation: 'Remove the time-limited language, or draft from a jurisdiction-specific template an attorney has approved.',
  })
}

/** A blanket statement that the letter is inadmissible. The confidentiality legend says what it needs to. */
function inadmissibilityRules(input: DeterministicInput, out: DraftFinding[]) {
  for (const line of input.content.split('\n')) {
    if (CONFIDENTIALITY_LEGENDS.includes(line.trim())) continue
    const m = INADMISSIBLE.exec(line)
    if (!m) continue
    out.push({
      ruleId: 'DQA-412',
      key: 'inadmissibility',
      source: 'deterministic',
      title: 'Blanket statement that the letter is inadmissible',
      detail: 'Admissibility of settlement communications depends on the jurisdiction and the use; a blanket statement can be wrong.',
      claim: line.trim(),
      recommendation: 'Rely on the confidentiality legend, or state the rule that applies in the venue.',
    })
    return
  }
}

/** Letter text saying it has been reviewed or approved by an attorney. Approval is recorded by the approval gate, not asserted in the text. */
function approvalClaimRules(input: DeterministicInput, out: DraftFinding[]) {
  const m = APPROVAL_CLAIM.exec(input.content)
  if (!m) return
  out.push({
    ruleId: 'DQA-413',
    key: `approval-claim:${norm(m[0])}`,
    source: 'deterministic',
    title: 'The letter says it was attorney reviewed or approved',
    detail: 'Whether a letter is approved is recorded by the approval gate when an attorney signs off. The text must not assert it.',
    claim: snippet(input.content, m.index, 160),
    recommendation: `Remove "${m[0]}".`,
  })
}

/**
 * Statements resting on facts the evidence brief read from the documents but
 * no attorney has reviewed. Verified mechanically and semantically is not
 * attorney-verified.
 */
function briefReviewRules(input: DeterministicInput, out: DraftFinding[]) {
  const brief = input.ctx.brief
  if (!brief) return
  const pinned = new Set(pinpointCitations(input.content).map((c) => `${c.exhibit}|${c.page ?? ''}`))
  const relied = citableFacts(brief).filter((f) => f.exhibit != null && pinned.has(`${f.exhibit}|${f.page ?? ''}`))
  const unreviewed = relied.filter((f) => f.review !== 'consistent_with_attorney_record')
  if (unreviewed.length) {
    out.push({
      ruleId: 'DQA-414',
      key: 'brief-unreviewed',
      source: 'deterministic',
      title: `${unreviewed.length} cited fact${unreviewed.length === 1 ? '' : 's'} read from the documents by AI, not reviewed by an attorney`,
      detail:
        'Each was checked word for word against its page and independently judged to support the statement, but no attorney has accepted it onto the case record.',
      evidence: unreviewed.slice(0, 12).map((f) => ({
        role: 'support',
        fileId: f.fileId,
        fileName: f.fileName,
        exhibit: f.exhibit,
        page: f.page,
        quote: f.quote,
      })),
      recommendation: 'Read each cited page and confirm the statement, then resolve with your reasoning.',
    })
  }
  for (const c of brief.conflicts) {
    const facts = brief.facts.filter((f) => c.factIds.includes(f.id))
    out.push({
      ruleId: 'DQA-415',
      key: `conflict:${norm(c.description).slice(0, 80)}`,
      source: 'deterministic',
      title: 'The records disagree',
      detail: c.description,
      support: 'contradicted',
      evidence: facts.map((f) => ({ role: 'conflict', fileId: f.fileId, fileName: f.fileName, exhibit: f.exhibit, page: f.page, quote: f.quote })),
      recommendation: 'Decide which record governs and make sure the letter does not assert the other.',
    })
  }
}

export function integrityRules(input: DeterministicInput, out: DraftFinding[]) {
  speedRules(input, out)
  illustrationRules(input, out)
  voiceRules(input, out)
  statutoryRules(input, out)
  inadmissibilityRules(input, out)
  approvalClaimRules(input, out)
  briefReviewRules(input, out)
}
