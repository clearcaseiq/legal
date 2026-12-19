/**
 * Demand Quality Audit: structured facts checked by computation, not by a model.
 *
 * Dates of service, correspondence dates, wage arithmetic, missed shifts, hourly
 * rates, policy limits, medical totals and treatment status are facts a document
 * states exactly. Each is read from the letter and from the case documents and
 * compared, so a model's misreading can neither raise nor clear them.
 */
import { caseAttribution } from '../clinical-attribution'
import { careDates } from '../medical-text-hygiene'
import { totalsOf, type SuperDemandContext } from '../super-demand'
import type { AuditEvidence, DraftFinding } from './rules'
import { datesIn, dollarsIn, isoDay, longDay, money, sentencesOf, snippet } from './text'
import type { AuditFile, DeterministicInput } from './deterministic'

export const INCIDENT_WORDS = /\b(accident|collision|crash|incident|wreck|date of loss|DOL|rear-?ended|struck)\b/i

/** Verbs and nouns that make a date about correspondence, a payment or care, not the accident. */
const NOT_THE_ACCIDENT =
  /\b(accept\w*|acknowledg\w*|den(?:y|ied|ial)|respond\w*|response|wrote|written|letter|correspondence|e-?mail\w*|sent|receiv\w*|notif\w*|reported to|filed|opened|submitted|tender\w*|offer\w*|paid|payment|retain\w*|signed|issued|dated|returned|resumed|discharg\w*|treat\w*|visit\w*|seen|examin\w*|imaging|mri|therapy)\b/i
/** Where one clause of a sentence ends and the next begins. */
const CLAUSE_BREAK = /;|,\s+(?:and|but|which|who|while|after|before)\s|\s(?:and|but)\s+(?=(?:your|the|our|his|her|their|its|a|an|this|that|we|they|it)\b)/gi

const CORRESPONDENCE =
  /\b(accept\w*|acknowledg\w*|den(?:y|ied|ial)|respond\w*|response|letter|correspondence|e-?mail\w*|notif\w*|tender\w*|offer\w*|claim (?:was )?(?:opened|submitted|reported|filed))\b/i
const CARRIER_WORDS = /\b(carrier|insurer|insurance|adjuster|your office|you|claim|liability|policy|underwriter)\b/i

/** The clause of `sentence` that governs the date at `index`: from the last clause break (or earlier date) up to it. */
function clauseBefore(sentence: string, index: number, floor: number): string {
  let start = floor
  CLAUSE_BREAK.lastIndex = 0
  for (const m of sentence.slice(floor, index).matchAll(CLAUSE_BREAK)) start = floor + (m.index ?? 0) + m[0].length
  return sentence.slice(start, index)
}

function clauseAfter(sentence: string, end: number): string {
  const rest = sentence.slice(end)
  CLAUSE_BREAK.lastIndex = 0
  const m = CLAUSE_BREAK.exec(rest)
  return m ? rest.slice(0, m.index) : rest
}

/**
 * The dates a letter sentence gives as the date of the accident. A date counts
 * only when its own clause is about the accident ("collision on X", "Date of
 * loss: X", "On X, your insured rear-ended..."). In "your insured rear-ended our
 * client, and your office accepted liability on October 5", October 5 belongs
 * to the acceptance, not the collision.
 */
export function accidentDatesIn(sentence: string): Array<{ iso: string; index: number }> {
  const out: Array<{ iso: string; index: number }> = []
  let floor = 0
  for (const d of datesIn(sentence)) {
    const back = clauseBefore(sentence, d.index, floor)
    const end = d.index + d.raw.length
    floor = end
    if (NOT_THE_ACCIDENT.test(back)) continue
    const leads = /^[\s\-–—:•]*(?:on|as of)?\s*$/i.test(back.replace(/^.*?:\s*/, ''))
    if (INCIDENT_WORDS.test(back) || (leads && INCIDENT_WORDS.test(clauseAfter(sentence, end)) && !NOT_THE_ACCIDENT.test(clauseAfter(sentence, end).slice(0, 40)))) {
      out.push({ iso: d.iso, index: d.index })
    }
  }
  return out
}

// ---- helpers -------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
}
const NUM = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})`
const toNumber = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw.toLowerCase()] ?? NaN)

function exhibitOf(ctx: SuperDemandContext, fileId: string): number | null {
  return (ctx.caseRecord.exhibits ?? []).find((e) => e.fileId === fileId)?.number ?? null
}

function fromFile(ctx: SuperDemandContext, f: AuditFile, role: AuditEvidence['role'], quote: string): AuditEvidence {
  return { role, fileId: f.id, fileName: f.originalName, exhibit: exhibitOf(ctx, f.id), page: null, quote: quote.slice(0, 400) }
}

/** Every date printed anywhere in the case documents. */
function documentDates(files: AuditFile[]): Set<string> {
  const out = new Set<string>()
  for (const f of files) for (const d of datesIn(f.ocrText || '')) out.add(d.iso)
  return out
}

// ---- dates of service ----------------------------------------------------------------

const CARE_SENTENCE = /\b(treat\w*|visit\w*|seen|presented|underwent|therapy|appointment|exam\w*|evaluat\w*|admitted|discharg\w*|follow-?up|imaging|mri|x-?ray|ct scan|office visit)\b/i
const NOT_CARE_SENTENCE = /\b(work|duty|shift|wage|earn\w*|paid|payment|liabilit\w*|claim|letter|policy|schedul\w*|future|recommend\w*|will\b)/i

/** A visit date in the letter that no record, ledger line or timeline entry gives as a date of care. */
function serviceDateRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, ctx, files } = input
  const known = new Set<string>()
  for (const e of ctx.caseRecord.medical?.entries ?? []) {
    for (const d of [isoDay(e.startDate), isoDay(e.endDate)]) if (d) known.add(d)
  }
  for (const e of ctx.ledger.entries) if (isoDay(e.visitDate)) known.add(isoDay(e.visitDate) as string)
  for (const i of ctx.caseRecord.damageItems ?? []) if (isoDay(i.incurredAt as any)) known.add(isoDay(i.incurredAt as any) as string)
  for (const f of files) {
    if (f.category === 'medical_records' || f.category === 'bills') for (const d of careDates(f.ocrText)) known.add(d)
  }
  if (!known.size) return
  const incident = isoDay(ctx.facts?.incident?.date)
  const seen = new Set<string>()
  for (const s of sentencesOf(content)) {
    if (!CARE_SENTENCE.test(s.text) || NOT_CARE_SENTENCE.test(s.text)) continue
    for (const d of datesIn(s.text)) {
      if (d.iso === incident || known.has(d.iso) || seen.has(d.iso)) continue
      seen.add(d.iso)
      out.push({
        ruleId: 'DQA-215',
        key: `service-date:${d.iso}`,
        source: 'deterministic',
        title: `No record gives ${longDay(d.iso)} as a date of care`,
        detail: 'The letter dates treatment on a day that no medical record, bill, ledger line or timeline entry lists as a date of service.',
        claim: s.text,
        support: 'unsupported',
        recommendation: 'Correct the date to the record\u2019s date of service, or add the record that documents the visit.',
      })
    }
  }
}

// ---- insurance correspondence dates ------------------------------------------------------

/** A date the letter gives for carrier correspondence (an acceptance, denial, letter, offer) that no case document prints. */
function correspondenceDateRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, files } = input
  const printed = documentDates(files)
  const seen = new Set<string>()
  for (const s of sentencesOf(content)) {
    if (!CARRIER_WORDS.test(s.text)) continue
    let floor = 0
    for (const d of datesIn(s.text)) {
      const back = clauseBefore(s.text, d.index, floor)
      floor = d.index + d.raw.length
      if (!CORRESPONDENCE.test(back) || printed.has(d.iso) || seen.has(d.iso)) continue
      seen.add(d.iso)
      out.push({
        ruleId: 'DQA-011',
        key: `correspondence-date:${d.iso}`,
        source: 'deterministic',
        title: `No case document is dated ${longDay(d.iso)} for this correspondence`,
        detail: `The letter says: \u201c${back.trim()} ${d.raw}\u201d. No uploaded letter, email or claim record prints that date.`,
        claim: s.text,
        support: 'unsupported',
        recommendation: 'Upload the correspondence, or correct the date to the one it bears.',
      })
    }
  }
}

// ---- lost wages ----------------------------------------------------------------------------

export type WageFacts = {
  shifts: number | null
  hoursPerShift: number | null
  totalHours: number | null
  hourlyRate: number | null
  total: number | null
  quotes: { shifts?: string; hoursPerShift?: string; hourlyRate?: string; total?: string }
}

const WAGE_WORDS = /\b(wages?|shifts?|hourly|per hour|earnings?|missed work|time off|off work|lost income|payroll)\b/i

/** Wage facts as a document or the letter states them. Each value is null when the text does not state it. */
export function wageFactsIn(text: string): WageFacts {
  const t = String(text || '').replace(/\s+/g, ' ')
  const facts: WageFacts = { shifts: null, hoursPerShift: null, totalHours: null, hourlyRate: null, total: null, quotes: {} }
  const grab = (re: RegExp) => re.exec(t)

  const rate = grab(/\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:per hour|\/\s?(?:hr|hour)\b|an hour|hourly)/i) ?? grab(/hourly (?:rate|wage|pay)[^$\d]{0,20}\$?\s?(\d{1,3}(?:\.\d{1,2})?)/i)
  if (rate) { facts.hourlyRate = Number(rate[1]); facts.quotes.hourlyRate = snippet(t, rate.index, 140) }

  const perShift =
    grab(/\b(\d{1,2})[- ]hours?\s+(?:each|per shift|shifts?)\b/i) ?? grab(/\((\d{1,2}) hours? each\)/i) ?? grab(/shifts? of (\d{1,2}) hours/i) ?? grab(/\b(\d{1,2})[- ]hour\b/i)
  if (perShift) { facts.hoursPerShift = Number(perShift[1]); facts.quotes.hoursPerShift = snippet(t, perShift.index, 140) }

  const count =
    grab(new RegExp(`\\b(?:missed|missing|lost|absent for)\\s+${NUM}\\s+(?:scheduled\\s+|full\\s+|consecutive\\s+)?(?:\\d{1,2}-hour\\s+)?(?:work\\s+)?shifts?\\b`, 'i')) ??
    grab(new RegExp(`\\b${NUM}\\s+(?:scheduled\\s+|full\\s+|consecutive\\s+)?(?:\\d{1,2}-hour\\s+)?(?:work\\s+)?shifts?\\s+(?:were\\s+)?missed\\b`, 'i'))
  if (count && Number.isFinite(toNumber(count[1]))) {
    facts.shifts = toNumber(count[1])
    facts.quotes.shifts = snippet(t, count.index, 180)
  } else {
    // A list of the shifts missed: "Scheduled shifts missed in full (8 hours each): 09/15/2026, 09/16/2026, ..."
    const list = grab(/shifts? missed[^.:]{0,60}:\s*((?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})(?:\s*,\s*(?:and\s+)?(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}))*)/i)
    if (list) {
      facts.shifts = new Set(datesIn(list[1]).map((d) => d.iso)).size
      facts.quotes.shifts = snippet(t, list.index, 220)
    }
  }

  const hours =
    grab(/\btotal hours (?:lost|missed)\s*:?\s*(\d{1,3})\b/i) ??
    grab(/\((\d{1,3}) hours\)/i) ??
    grab(/\btotal(?:ing)? (?:of )?(\d{1,3}) hours\b/i) ??
    grab(/\b(\d{1,3}) (?:total )?hours (?:missed|lost|of work)\b/i)
  if (hours) facts.totalHours = Number(hours[1])

  // "Total wages lost: 68 hours x $42.00 = $2,856.00": the total is the last figure in the phrase, not the rate.
  const total = grab(/total (?:gross )?(?:lost wages|wage loss|lost earnings|lost income|wages lost)\b/i) ?? grab(/\b(?:lost wages|wage loss|lost earnings)\b/i)
  if (total) {
    const phrase = phraseAfter(t, total.index + total[0].length)
    const figures = dollarsIn(phrase).filter((d) => !/^\s*(?:per hour|\/\s?h|an hour|hourly)/i.test(phrase.slice(d.index + d.raw.length)))
    const last = figures[figures.length - 1]
    if (last) { facts.total = last.value; facts.quotes.total = snippet(t, total.index, 160) }
  }
  return facts
}

/** The rest of the sentence after `from`: up to a full stop or semicolon that is not a decimal point, at most ~160 characters, never ending inside a number. */
function phraseAfter(text: string, from: number): string {
  const rest = text.slice(from)
  const stop = /(?<!\d)[.;](?!\d)|[.;](?=\s)/.exec(rest)
  let end = Math.min(stop ? stop.index : rest.length, 160)
  while (end < rest.length && /[\d,.]/.test(rest[end]) && /\d/.test(rest[end - 1] ?? '')) end += 1
  return rest.slice(0, end)
}

/** Hours the wage text states besides the shift length and the total, e.g. partial absences for appointments. */
function otherHoursIn(text: string, facts: WageFacts): boolean {
  return [...text.matchAll(/\b(\d{1,3})\s+(?:additional\s+|partial\s+|more\s+)?hours?\b/gi)]
    .map((m) => Number(m[1]))
    .some((n) => n !== facts.totalHours && n !== facts.hoursPerShift)
}

const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol

/**
 * The letter's wage figures against the wage records, and its own arithmetic:
 * shifts x hours x rate must equal the hours and the dollars it claims.
 */
function wageRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, ctx, files } = input
  const wageText = sentencesOf(content).filter((s) => WAGE_WORDS.test(s.text))
  if (!wageText.length) return
  const letterText = wageText.map((s) => s.text).join(' ')
  const letter = wageFactsIn(letterText)
  const lostWages = totalsOf(ctx).lostWages
  if (letter.total == null && lostWages > 0) letter.total = lostWages
  const claimOf = (quote?: string) => wageText.find((s) => quote && s.text.replace(/\s+/g, ' ').includes(quote.slice(20, 60)))?.text ?? wageText[0].text

  const wageFiles = files.filter((f) => f.category === 'wage_verification' || /wage|payroll|employer|pay ?stub|earning/i.test(f.originalName))
  const checks: Array<[keyof WageFacts, string, (n: number) => string]> = [
    ['shifts', 'missed shifts', (n) => `${n}`],
    ['hoursPerShift', 'hours per shift', (n) => `${n}`],
    ['hourlyRate', 'hourly rate', (n) => `$${n.toFixed(2)}`],
    ['total', 'lost-wage total', (n) => money(n)],
  ]
  for (const f of wageFiles) {
    const record = wageFactsIn(f.ocrText || '')
    for (const [field, label, show] of checks) {
      const mine = letter[field] as number | null
      const theirs = record[field] as number | null
      if (mine == null || theirs == null || near(mine, theirs, field === 'total' ? 1 : 0.001)) continue
      out.push({
        ruleId: 'DQA-312',
        key: `wage:${field}:${mine}:${theirs}`,
        source: 'deterministic',
        title: `The letter's ${label} (${show(mine)}) differs from ${f.originalName} (${show(theirs)})`,
        detail: `The wage record states ${show(theirs)}; the letter states ${show(mine)}.`,
        claim: claimOf((letter.quotes as any)[field]),
        support: 'contradicted',
        evidence: [fromFile(ctx, f, 'conflict', (record.quotes as any)[field] || '')],
        recommendation: 'Correct the letter to the wage record, or upload the record that supports the letter.',
      })
    }
  }

  const { shifts, hoursPerShift, hourlyRate, totalHours, total } = letter
  if (shifts != null && hoursPerShift != null && totalHours != null && shifts * hoursPerShift !== totalHours && !otherHoursIn(letterText, letter)) {
    out.push({
      ruleId: 'DQA-312',
      key: `wage-hours:${shifts}:${hoursPerShift}:${totalHours}`,
      source: 'deterministic',
      title: `${shifts} shifts of ${hoursPerShift} hours is ${shifts * hoursPerShift} hours, not ${totalHours}`,
      detail: 'The letter\u2019s missed hours do not equal its shifts times hours per shift.',
      claim: claimOf(letter.quotes.shifts),
      support: 'contradicted',
      recommendation: 'Correct the hours or the shift count.',
    })
  }
  const hours = totalHours ?? (shifts != null && hoursPerShift != null && !otherHoursIn(letterText, letter) ? shifts * hoursPerShift : null)
  if (hours != null && hourlyRate != null && total != null && !near(hours * hourlyRate, total)) {
    out.push({
      ruleId: 'DQA-312',
      key: `wage-total:${hours}:${hourlyRate}:${Math.round(total)}`,
      source: 'deterministic',
      title: `${hours} hours at $${hourlyRate.toFixed(2)} is ${money(hours * hourlyRate)}, not ${money(total)}`,
      detail: 'The lost-wage total does not equal the missed hours times the hourly rate.',
      claim: claimOf(letter.quotes.total ?? letter.quotes.hourlyRate),
      support: 'contradicted',
      recommendation: 'Recompute the lost wages from the hours and rate in the wage record.',
    })
  }
}

// ---- policy limits ----------------------------------------------------------------------

/** A policy limit the letter states that no case document prints beside a limit or coverage label. */
function policyLimitRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, files } = input
  const documented = documentedFigures(files)
  for (const s of sentencesOf(content)) {
    if (!/\bpolicy limits?\b|\blimits? of\b|\bcoverage limits?\b|\bbodily injury limits?\b/i.test(s.text)) continue
    for (const d of dollarsIn(s.text)) {
      const v = Math.round(d.value)
      if (documented.has(v)) continue
      out.push({
        ruleId: 'DQA-313',
        key: `policy-limit:${v}`,
        source: 'deterministic',
        title: `No case document states a ${money(v)} policy limit`,
        detail: 'The letter states a policy limit that no declarations page, carrier letter or claim record on the case prints.',
        claim: s.text,
        support: 'unsupported',
        evidence: [],
        recommendation: 'Upload the declarations page or carrier disclosure, or remove the figure.',
      })
    }
  }
}

/**
 * Figures a case document states as what they are: the rate and lost-wage total
 * in a wage record, and limits printed beside a coverage label. A letter figure
 * equal to one of these traces to the case even though no ledger line holds it.
 */
export function documentedFigures(files: AuditFile[]): Set<number> {
  const out = new Set<number>()
  for (const f of files) {
    const text = f.ocrText || ''
    if (f.category === 'wage_verification' || /wage|payroll|employer|pay ?stub|earning/i.test(f.originalName)) {
      const w = wageFactsIn(text)
      for (const n of [w.hourlyRate, w.total]) if (n) out.add(Math.round(n))
    }
    for (const d of dollarsIn(text)) {
      if (/\b(limits?|coverage|bodily injury|per person|per accident|per occurrence)\b/i.test(text.slice(Math.max(0, d.index - 80), d.index + 80))) {
        out.add(Math.round(d.value))
      }
    }
  }
  return out
}

// ---- medical totals -------------------------------------------------------------------

/** A labelled medical total in the letter that equals neither the ledger's medical total nor its billed total. */
function medicalTotalRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, ctx } = input
  const totals = totalsOf(ctx)
  const items = (ctx.caseRecord.damageItems ?? []).filter((i) => i.category === 'medical')
  const allowed = [totals.medical, ctx.ledger.totalBilled, items.reduce((s, i) => s + (i.billed ?? (Number(i.amount) || 0)), 0)].filter((n) => n > 0)
  if (!allowed.length) return
  for (const line of content.split('\n')) {
    if (!/\btotal (?:past )?medical(?: (?:specials|expenses|bills|charges))?\b|\bmedical (?:specials|expenses) (?:to date|total)\b/i.test(line)) continue
    const amounts = dollarsIn(line)
    if (amounts.length !== 1) continue
    const v = amounts[0].value
    if (allowed.some((a) => near(a, v))) continue
    out.push({
      ruleId: 'DQA-301',
      key: `medical-total:${Math.round(v)}`,
      source: 'deterministic',
      title: `The letter's medical total ${money(v)} is not the ledger's ${money(totals.medical)}`,
      detail: `The damages ledger's medical charges total ${money(totals.medical)}.`,
      claim: line.trim(),
      support: 'contradicted',
      recommendation: 'Redraft from the damages ledger so the medical total is computed from its lines.',
    })
  }
}

// ---- treatment status -----------------------------------------------------------------

const ONGOING = /\b(continues? to (?:treat|receive (?:treatment|care))|still (?:treating|in treatment|receiving (?:treatment|care))|ongoing (?:treatment|care)|currently (?:treating|in treatment))\b/i
const COMPLETED = /\b(completed (?:(?:his|her|their|the|my) )?(?:prescribed )?(?:course of )?(?:treatment|care|therapy)|discharged from (?:care|treatment|therapy)|released from care|treatment (?:has )?(?:ended|concluded))\b/i

/** The letter's treatment status against the records' documented discharge and the case's treatment status. */
function treatmentStatusRule(input: DeterministicInput, out: DraftFinding[]) {
  const { content, ctx } = input
  const attribution = caseAttribution(ctx.facts)
  const status = ctx.caseRecord.medical?.status
  const ended = attribution.discharge.length > 0 || ['completed', 'discharged', 'mmi'].includes(String(status?.treatmentStatus || '')) || !!status?.mmi
  const evidence: AuditEvidence[] = attribution.discharge.map((d) => ({
    role: 'conflict' as const,
    fileId: d.sourceFileId,
    fileName: d.sourceDocument,
    exhibit: d.sourceFileId ? exhibitOf(ctx, d.sourceFileId) : null,
    page: d.page,
    quote: d.quote,
  }))
  for (const s of sentencesOf(content)) {
    if (ONGOING.test(s.text) && ended) {
      out.push({
        ruleId: 'DQA-216',
        key: 'status:ongoing-vs-ended',
        source: 'deterministic',
        title: 'The letter says treatment is ongoing; the records document that it ended',
        detail: attribution.discharge.length
          ? `The records document a discharge: ${attribution.discharge.map((d) => `\u201c${d.quote}\u201d (${d.sourceDocument || 'record'}${d.page ? `, p. ${d.page}` : ''})`).join('; ')}.`
          : `The Medical tab records the treatment status as ${status?.treatmentStatus}.`,
        claim: s.text,
        support: 'contradicted',
        evidence,
        recommendation: 'Correct the treatment status in the letter, or record why care continues after the discharge.',
      })
      return
    }
    if (COMPLETED.test(s.text) && !ended && status?.treatmentStatus === 'treating') {
      out.push({
        ruleId: 'DQA-216',
        key: 'status:completed-vs-treating',
        source: 'deterministic',
        title: 'The letter says treatment is complete; no record documents a discharge',
        detail: 'The Medical tab says the client is still treating, and no record states a discharge or release from care.',
        claim: s.text,
        support: 'unsupported',
        recommendation: 'Upload the discharge record, or correct the letter or the treatment status.',
      })
      return
    }
  }
}

// ---- the ledger itself -----------------------------------------------------------------------

const SOURCED_CATEGORIES = new Set(['medical', 'lost_wages', 'future_medical'])

/**
 * Ledger figures with no source document, and ledger lines that restate the
 * sum of other lines for the same provider and day (the same charges twice).
 */
function ledgerRules(input: DeterministicInput, out: DraftFinding[]) {
  const items = (input.ctx.caseRecord.damageItems ?? []).filter((i) => (Number(i.amount) || 0) > 0)
  for (const i of items) {
    if (!SOURCED_CATEGORIES.has(i.category) || i.sourceFileId) continue
    const amount = Number(i.amount)
    out.push({
      ruleId: 'DQA-314',
      key: `unsourced:${i.category}:${Math.round(amount)}:${isoDay(i.incurredAt as any) || ''}`,
      source: 'deterministic',
      title: `${money(amount)} ${i.category === 'lost_wages' ? 'in lost wages' : 'in charges'}${i.provider ? ` (${i.provider})` : ''} has no source document`,
      detail: `The ledger line \u201c${i.description}\u201d is not linked to a bill, wage record or other document, so the figure cannot be checked against what a document prints.`,
      support: 'unsupported',
      recommendation: 'Replace the line by accepting the proposed entry from the bill or wage record, or link the line to its source document.',
    })
  }
  const keyOf = (i: (typeof items)[number]) =>
    `${i.category}|${String(i.provider || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 2).join(' ')}|${isoDay(i.incurredAt as any) || ''}`
  const groups = new Map<string, typeof items>()
  for (const i of items) groups.set(keyOf(i), [...(groups.get(keyOf(i)) ?? []), i])
  for (const [key, group] of groups) {
    if (group.length < 3) continue
    for (const whole of group) {
      const parts = group.filter((p) => p !== whole)
      const sum = parts.reduce((s, p) => s + Number(p.amount), 0)
      if (!near(sum, Number(whole.amount))) continue
      out.push({
        ruleId: 'DQA-308',
        key: `aggregate:${key}:${Math.round(Number(whole.amount))}`,
        source: 'deterministic',
        title: `${money(Number(whole.amount))} restates ${parts.length} other ledger lines`,
        detail: `\u201c${whole.description}\u201d equals the sum of ${parts.map((p) => money(Number(p.amount))).join(' + ')} for the same provider and day, so those charges are counted twice.`,
        support: 'contradicted',
        recommendation: 'Delete the summary line or the itemized lines, not both.',
      })
      break
    }
  }
}

export function structuredFactRules(input: DeterministicInput, out: DraftFinding[]) {
  ledgerRules(input, out)
  serviceDateRule(input, out)
  correspondenceDateRule(input, out)
  wageRule(input, out)
  policyLimitRule(input, out)
  medicalTotalRule(input, out)
  treatmentStatusRule(input, out)
}
