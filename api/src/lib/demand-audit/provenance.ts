/**
 * Where a letter's fact comes from when no case document states it.
 *
 * Claim verification reads documents only, so a fact the attorney entered on
 * the case (a witness statement on the Liability tab, an MMI date) or the
 * client reported (the impact statement) reads as "not supported by any case
 * document". That is true but says nothing useful. This module finds the
 * record entry the sentence restates so the finding can name it, and the
 * attorney can confirm it or enclose its source. It never clears a finding:
 * only a figure that equals a total computed from the ledger counts as
 * verified, because the deterministic rules check those sums.
 */
import { lastTreatmentDate, totalsOf, treatmentVisits, type SuperDemandContext } from '../super-demand'
import type { SourcePage, VerifiedClaim } from './claims'
import type { AuditEvidence } from './rules'
import { datesIn, dollarsIn, isoDay, longDay, norm } from './text'

export type Provenance = NonNullable<AuditEvidence['provenance']>

export interface RecordFact {
  provenance: 'attorney_record' | 'plaintiff_reported'
  /** Where on the case it is recorded, e.g. "Liability tab: witness statement". */
  where: string
  text: string
  /** Who the entry is about, named in `text`; not evidence that a sentence restates it. */
  subject?: string
}

const STOP = new Set(
  'the a an and or of to in on at for with by from was were is are be been as that this which who his her their our your its it he she they we you has had have not did does there these those'.split(' '),
)
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/**
 * Share of a sentence's words a record entry must contain to be what it
 * restates. A match only names where the fact came from; it never clears a finding.
 */
const MATCH_SHARE = 0.6
/** A sentence that quotes an entry: most of the entry, and still a real part of the sentence. */
const QUOTED_MIN_WORDS = 5
const QUOTED_SHARE = 0.6
const QUOTED_CLAIM_SHARE = 0.4

/** "cooking"/"cook", "drive"/"driving", "admitted"/"admitting" compare as one word. */
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(?:ing|ed|es|e|s)$/, '').replace(/(.)\1$/, '$1') : word
}

function words(text: string): string[] {
  return [
    ...new Set(
      norm(text)
        .split(' ')
        .map((t) => (/^\d+$/.test(t) && Number(t) < NUMBER_WORDS.length ? NUMBER_WORDS[Number(t)] : t))
        .filter((t) => t.length >= 3 && !STOP.has(t))
        .map(stem),
    ),
  ]
}

function day(value: string | null | undefined): string | null {
  const iso = isoDay(value)
  return iso ? longDay(iso) : null
}

/** What the case records outside its documents, by who put it there. */
export function recordFactsOf(ctx: SuperDemandContext): RecordFact[] {
  const r = ctx.caseRecord
  const client = (r.clientName || 'the client').trim()
  const out: RecordFact[] = []
  const attorney = (where: string, text: string | null | undefined) => {
    if (text && text.trim()) out.push({ provenance: 'attorney_record', where, text: text.trim() })
  }
  const plaintiff = (where: string, text: string | null | undefined) => {
    if (text && text.trim()) out.push({ provenance: 'plaintiff_reported', where, text: `${client}: ${text.trim()}`, subject: client })
  }

  const l = r.liability
  const defendant = l?.defendantName || 'the defendant'
  if (l?.defendantName) attorney('Liability tab: defendant', `${l.defendantName}, the defendant and the carrier\u2019s insured`)
  const claim = r.claim
  if (claim?.carrierName) attorney('Claim details: carrier', `Insurance carrier: ${claim.carrierName}`)
  if (claim?.claimNumber) attorney('Claim details: claim number', `Claim number: ${claim.claimNumber}`)
  if (claim?.policyNumber) attorney('Claim details: policy number', `Policy number: ${claim.policyNumber}`)
  if (claim?.adjusterName) attorney('Claim details: adjuster', `Adjuster: ${claim.adjusterName}`)
  if (l?.faultPosture === 'admitted') attorney('Liability tab: fault posture', `${defendant} has admitted fault for the incident`)
  if (l?.faultTheory) attorney('Liability tab: fault theory', l.faultTheory)
  if (l?.policeReportStatus === 'received') {
    attorney('Liability tab: police report', `A police report${l.policeReportNumber ? ` ${l.policeReportNumber}` : ''} documents the incident`)
  }
  const cited = { defendant, plaintiff: client, both: `${defendant} and ${client}` }[String(l?.citationIssuedTo || '')]
  if (cited) attorney('Liability tab: citation', `${cited} ${l?.citationIssuedTo === 'both' ? 'were' : 'was'} cited by the investigating officer`)
  const count = l?.witnessCount ?? l?.witnessStatements?.length ?? 0
  if (count > 0) {
    const n = NUMBER_WORDS[count] ?? String(count)
    attorney('Liability tab: witnesses', `${n} ${count === 1 ? 'witness' : 'witnesses'} to the incident ${count === 1 ? 'has' : 'have'} been identified`)
  }
  for (const w of l?.witnessStatements ?? []) {
    attorney(`Liability tab: witness statement${w.name ? ` (${w.name})` : ''}`, `${w.name ? `Witness ${w.name}` : 'A witness'} stated that ${w.excerpt}`)
  }

  const status = r.medical?.status
  if (status?.mmi) {
    const when = day(status.mmiDate)
    attorney('Medical tab: treatment status', `${client} reached maximum medical improvement${when ? ` on ${when}` : ''}`)
  } else if (status?.treatmentStatus === 'treating') {
    attorney('Medical tab: treatment status', `${client} continues to treat and is still receiving treatment for these injuries`)
  }
  if (status?.futureTreatment) attorney('Medical tab: future treatment', status.futureTreatment)
  for (const e of r.medical?.entries ?? []) {
    if (e.sourceFileId) continue
    attorney(`Medical tab: ${e.provider}`, [e.provider, day(e.startDate), e.diagnosis].filter(Boolean).join(', '))
  }
  for (const i of r.damageItems ?? []) {
    attorney(`Damages tab: ${i.description}`, [i.description, i.provider, `$${Number(i.amount).toLocaleString('en-US')}`, day(i.incurredAt as any)].filter(Boolean).join(', '))
  }

  // What the client reported about themselves; the attorney enters it but does not vouch for it.
  const symptoms = (status?.symptoms ?? []).filter(Boolean)
  if (symptoms.length) plaintiff('Medical tab: ongoing complaints', `has ongoing complaints of ${symptoms.join(', ')}`)
  plaintiff('Impact statement', r.impactStatement)
  const facts = ctx.facts as any
  plaintiff('Intake: household impact', facts?.damages?.household_impact)
  for (const j of Array.isArray(facts?.painJournal) ? facts.painJournal : []) {
    const when = day(j?.date)
    plaintiff(`Pain journal, ${when ?? 'undated'}`, j?.note && when ? `${when}: ${j.note}` : j?.note)
  }
  for (const i of Array.isArray(facts?.injuries) ? facts.injuries : []) {
    plaintiff('Intake: injuries', [i?.type, i?.bodyPart].filter(Boolean).join(', '))
  }
  return out
}

/** Figures the letter computes from the ledger and treatment record, and what each is. */
export function computedFiguresOf(ctx: SuperDemandContext): Map<number, string> {
  const t = totalsOf(ctx)
  const out = new Map<number, string>()
  const add = (value: number, label: string) => {
    if (value > 0 && !out.has(value)) out.set(value, label)
  }
  add(t.specials, 'total economic damages')
  add(t.medical, 'total medical specials')
  add(t.lostWages, 'total lost wages')
  add(t.futureMedical, 'total future medical')
  add(t.earningCapacity, 'total lost earning capacity')
  add(t.otherEconomic, 'total other economic damages')
  add(t.demand, 'demand amount')
  return out
}

/**
 * The record entry a sentence restates: one that carries most of the
 * sentence's words, or one the sentence carries nearly whole (a journal entry
 * quoted inside the letter's own framing). The floor keeps a short entry, such
 * as a name, from claiming a long sentence that merely mentions it.
 */
export function recordFactFor(claim: string, facts: RecordFact[]): RecordFact | null {
  const want = words(claim)
  if (want.length < 2) return null
  const wanted = new Set(want)
  let best: { fact: RecordFact; score: number } | null = null
  for (const fact of facts) {
    const have = new Set(words(fact.text))
    const matched = want.filter((w) => have.has(w)).length
    const share = matched / want.length
    const subject = new Set(fact.subject ? words(fact.subject) : [])
    const body = [...have].filter((w) => !subject.has(w))
    const covered = body.length ? body.filter((w) => wanted.has(w)).length / body.length : 0
    const restates = share >= MATCH_SHARE || (matched >= QUOTED_MIN_WORDS && covered >= QUOTED_SHARE && share >= QUOTED_CLAIM_SHARE)
    if (restates && (!best || share + covered > best.score)) best = { fact, score: share + covered }
  }
  return best?.fact ?? null
}

/**
 * The ledger total a damages sentence states, when every figure in it is one.
 * Only a sentence about a total qualifies: a line item that happens to equal a
 * total still has to be traced to its own record.
 */
export function computedFigureFor(claim: string, ctx: SuperDemandContext, figures = computedFiguresOf(ctx)): string | null {
  if (!/\b(total\w*|amounts? to|to date|economic damages|specials|we demand|settlement demand)\b/i.test(claim)) return null
  const amounts = dollarsIn(claim)
  if (!amounts.length) return null
  const labels = amounts.map((a) => figures.get(a.value))
  if (labels.some((l) => !l)) return null
  return [...new Set(labels)].join(' and ')
}

const COUNT = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)'
const countOf = (word: string) => (/^\d+$/.test(word) ? Number(word) : NUMBER_WORDS.indexOf(word.toLowerCase()))

/** The medical record's first and last dates of care. */
function careSpan(ctx: SuperDemandContext): { first: string; last: string } | null {
  const visits = treatmentVisits(ctx)
  const first = visits.length ? isoDay(visits[0].date) : null
  const last = isoDay(lastTreatmentDate(visits))
  return first && last ? { first, last } : null
}

/**
 * A treatment-chronology sentence ("3 documented encounters from June 12 to
 * August 5", "spanned June 12 through August 5 across 2 providers") whose
 * counts and first and last dates are the medical record's.
 */
export function computedChronologyFor(claim: string, ctx: SuperDemandContext): string | null {
  const visits = treatmentVisits(ctx)
  const span = careSpan(ctx)
  if (!span) return null
  const encounters = new RegExp(`\\b${COUNT}\\s+(?:documented\\s+)?(?:treatment\\s+|medical\\s+)?(?:encounters?|visits?)\\b`, 'i').exec(claim)
  const providers = new RegExp(`\\bacross\\s+${COUNT}\\s+providers?\\b`, 'i').exec(claim)
  if (!encounters && !providers) return null
  if (encounters && countOf(encounters[1]) !== visits.length) return null
  if (providers && countOf(providers[1]) !== new Set(visits.map((v) => v.provider.toLowerCase())).size) return null
  if (datesIn(claim).some((d) => d.iso !== span.first && d.iso !== span.last)) return null
  return 'treatment chronology'
}

/**
 * A chronology that matches the record, "contradicted" only by passages dated
 * inside its own span: the model read one visit as the whole course of care.
 */
function visitsWithinSpan(c: VerifiedClaim, ctx: SuperDemandContext): boolean {
  const span = careSpan(ctx)
  if (!span || !computedChronologyFor(c.claim, ctx)) return false
  return c.evidence
    .filter((e) => e.role === 'conflict')
    .every((e) => datesIn(e.quote).every((d) => d.iso >= span.first && d.iso <= span.last))
}

export function recordEvidence(fact: RecordFact): AuditEvidence {
  return { role: 'support', provenance: fact.provenance, fileId: null, fileName: fact.where, exhibit: null, page: null, quote: fact.text.slice(0, 400) }
}

function settledAsComputed(c: VerifiedClaim, figure: string, why = ''): VerifiedClaim {
  return {
    ...c,
    status: 'supported',
    evidence: [{ role: 'support', provenance: 'computed', fileId: null, fileName: `Computed from the case record: ${figure}`, exhibit: null, page: null, quote: c.claim.slice(0, 400) }],
    explanation: [`Matches the ${figure} computed from the case record; the underlying lines are checked against their sources separately.`, why].filter(Boolean).join(' '),
  }
}

/**
 * A ledger total "contradicted" only by passages that are lines of that same
 * ledger: the model summed the lines it was shown, not all of them.
 */
function sumOfSomeLines(c: VerifiedClaim, ctx: SuperDemandContext): boolean {
  if (!computedFigureFor(c.claim, ctx)) return false
  const lines = new Set((ctx.caseRecord.damageItems ?? []).map((i) => Number(i.amount)))
  const conflicts = c.evidence.filter((e) => e.role === 'conflict')
  return conflicts.length > 0 && conflicts.every((e) => {
    const amounts = dollarsIn(e.quote).map((a) => a.value)
    return amounts.length > 0 && amounts.every((a) => lines.has(a))
  })
}

/**
 * A charge the letter states that is a ledger line, read off the page the line
 * cites: every amount (and date, if the sentence has one) must be printed on
 * that page. The model is shown a handful of pages and can miss the one bill.
 */
function ledgerLineOnPage(c: VerifiedClaim, ctx: SuperDemandContext, pages: SourcePage[]): AuditEvidence[] | null {
  const amounts = dollarsIn(c.claim).map((a) => a.value)
  if (!amounts.length) return null
  const dates = datesIn(c.claim).map((d) => d.iso)
  const out: AuditEvidence[] = []
  for (const amount of amounts) {
    const line = (ctx.caseRecord.damageItems ?? []).find(
      (i) => Math.round(Number(i.amount)) === Math.round(amount) && i.sourceFileId && (!dates.length || dates.includes(isoDay(i.incurredAt as any) ?? '')),
    )
    const page = line && pages.find((p) => p.fileId === line.sourceFileId && (line.sourcePage == null || p.page === line.sourcePage))
    if (!page) return null
    const printed = page.text.split('\n').find((row) => dollarsIn(row).some((d) => Math.round(d.value) === Math.round(amount)))
    if (!printed || dates.some((d) => !datesIn(page.text).some((x) => x.iso === d))) return null
    out.push({ role: 'support', provenance: 'document', fileId: page.fileId, fileName: page.fileName, exhibit: page.exhibit, page: page.page, quote: printed.trim().slice(0, 400) })
  }
  return out
}

/** "The police report documents the incident.": that a report exists, nothing about what it says. */
const REPORT_EXISTS =
  /^(?:the|a|an)\s+(?:police|traffic collision|collision|incident|accident|chp|store incident)\s+report\s+(?:(?:documents|records|describes|reflects|covers)\s+(?:the\s+)?(?:incident|collision|accident|crash|loss|fall)|(?:was|has been)\s+(?:prepared|filed|obtained|made))\.?$/i

/**
 * Settle what claim verification could not, from the record itself:
 * - a report's existence, from how the case's documents are classified;
 * - a total or chronology the letter computed from the ledger (the sums are checked by DQA-301/305);
 * - otherwise, name the record entry the sentence restates, leaving the finding open.
 */
export function attributeClaim(c: VerifiedClaim, ctx: SuperDemandContext, facts: RecordFact[], pages: SourcePage[]): VerifiedClaim {
  if (c.status === 'contradicted' && sumOfSomeLines(c, ctx)) {
    return settledAsComputed(c, computedFigureFor(c.claim, ctx) as string, 'The passages cited against it list only some of the ledger lines it totals.')
  }
  if (c.status === 'contradicted' && visitsWithinSpan(c, ctx)) {
    return settledAsComputed(c, 'treatment chronology', 'The passages cited against it are visits within the same span of care.')
  }
  if (c.status === 'supported' || c.status === 'contradicted' || c.status === 'not_applicable') return c
  if (REPORT_EXISTS.test(c.claim.trim())) {
    const report = pages.find((p) => p.category === 'police_report')
    const title = report?.text.split('\n').map((s) => s.trim()).find((s) => s.length >= 8)
    if (report && title) {
      return {
        ...c,
        status: 'supported',
        evidence: [{ role: 'support', provenance: 'document', fileId: report.fileId, fileName: report.fileName, exhibit: report.exhibit, page: report.page, quote: title.slice(0, 400) }],
        explanation: `${report.fileName} is classified as a police or incident report.`,
      }
    }
  }
  const figure = computedFigureFor(c.claim, ctx) ?? computedChronologyFor(c.claim, ctx)
  if (figure) return settledAsComputed(c, figure)
  const billed = ledgerLineOnPage(c, ctx, pages)
  if (billed) {
    return { ...c, status: 'supported', evidence: [...c.evidence, ...billed], explanation: 'The charge is printed on the page its ledger line cites.' }
  }
  const fact = recordFactFor(c.claim, facts)
  return fact ? { ...c, provenance: fact.provenance, evidence: [...c.evidence, recordEvidence(fact)] } : c
}
