/**
 * Cross-engine task identity — coach, readiness automation, and gap actions
 * historically invented different titles for the same work ("Secure police…" vs
 * "Collect Police…"). Exact-title dedupe therefore failed and attorneys saw
 * duplicate tasks with different due dates.
 *
 * Resolve every auto-generated task to a stable key before create, and skip
 * when that key (or a close title match) already exists in any status.
 */

export type TaskIdentitySource = {
  title?: string | null
  checkpointType?: string | null
  coachKey?: string | null
  notes?: string | null
}

/** Canonical work keys shared by Case Coach insights and readiness checkpoints. */
const COACH_TO_CHECKPOINT: Record<string, string> = {
  gap_police_report: 'police_report',
  gap_medical_records: 'medical_records',
  gap_medical_bills: 'bills',
  gap_photos: 'photos',
  gap_wage_proof: 'wage_loss',
  gap_hipaa: 'hipaa',
  gap_defendant_policy_limits: 'defendant_policy_limits',
  gap_defendant_carrier: 'defendant_carrier',
  gap_defendant_identity: 'defendant_identity',
  gap_product_preservation: 'product_preservation',
  gap_product_manufacturer: 'product_manufacturer',
  gap_first_party_coverage: 'first_party_coverage',
  gap_prior_injuries: 'prior_injuries',
  gap_employer_info: 'employer_info',
  gap_imaging_mri: 'imaging_mri',
  gap_witness_statements: 'witness_statements',
  gap_daily_impact: 'daily_impact',
  first_party_coverage: 'first_party_coverage',
  treatment_gap: 'treatment_gap',
  confirm_treatment_status: 'treatment_status',
  treatment_status: 'treatment_status',
  lien_investigation: 'lien_investigation',
  future_care: 'future_care',
  demand_ready: 'demand_ready',
  sol_urgency: 'sol',
  sol_expired: 'sol',
}

/** Titles that name two objectives at once ("Identify defendant and insurance carrier"). */
const COMPOUND_HINTS: Array<{ re: RegExp; keys: string[] }> = [
  { re: /identify (the )?(defendant|at[- ]fault party)\b.*\b(insurance|carrier|insurer)/i, keys: ['defendant_identity', 'defendant_carrier'] },
]

const TITLE_HINTS: Array<{ re: RegExp; key: string }> = [
  // More specific workflow / intake titles first so send vs confirm don't collapse.
  { re: /^send retainer|send retainer for signature/i, key: 'send_retainer' },
  { re: /confirm signed (retainer|representation)/i, key: 'confirm_retainer' },
  { re: /scope of (the )?representation/i, key: 'scope_of_representation' },
  { re: /claims? adjuster|log (the )?adjuster/i, key: 'claims_adjuster' },
  { re: /conflict check|open matter.*conflict/i, key: 'conflict_check' },
  { re: /welcome packet|welcome letter/i, key: 'welcome_packet' },
  { re: /letter of representation|letters of representation|\blors?\b/i, key: 'lor' },
  { re: /open insurance claim/i, key: 'open_insurance_claim' },
  { re: /special damages|compile.*damages|itemize.*damages/i, key: 'special_damages' },
  { re: /monitor ongoing treatment/i, key: 'monitor_treatment' },
  { re: /analy[sz]e (the )?(medical|imaging|treatment|pt\b)|medical (history|chronology) (review|analysis)/i, key: 'medical_analysis' },
  { re: /daily[- ]impact|pain journal/i, key: 'daily_impact' },
  { re: /settlement range/i, key: 'settlement_range' },
  { re: /police|incident report/i, key: 'police_report' },
  { re: /medical records?/i, key: 'medical_records' },
  { re: /medical bills?|billing ledger/i, key: 'bills' },
  { re: /\bhipaa\b/i, key: 'hipaa' },
  { re: /photos?|injury\/damage/i, key: 'photos' },
  { re: /wage|pay stubs?|employer/i, key: 'employer_info' },
  { re: /treatment (continuity )?gap|treatment gap/i, key: 'treatment_gap' },
  { re: /confirm (current )?treatment (status|complete)|treatment is complete|discharge\s*\/\s*mmi|\bmmi\b|maximum medical improvement/i, key: 'treatment_status' },
  { re: /preserve the product|product preservation|spoliation/i, key: 'product_preservation' },
  { re: /manufacturer|brand,? and model/i, key: 'product_manufacturer' },
  { re: /policy limits?/i, key: 'defendant_policy_limits' },
  { re: /defendant (insurance )?carrier|claim number/i, key: 'defendant_carrier' },
  { re: /identify (the )?defendant|defendant('s)? (name|identity|identification)/i, key: 'defendant_identity' },
  { re: /client'?s?\b.*\bcoverage|own (applicable )?coverage/i, key: 'first_party_coverage' },
  { re: /um\/uim|own coverage|medpay|pip/i, key: 'first_party_coverage' },
  { re: /prior injur/i, key: 'prior_injuries' },
  // Draft, approve and send are separate steps. Folding them into demand_ready
  // tied every demand task to every demand workflow step, so completing one was
  // undone while any other stayed open.
  { re: /approv\w* (the )?demand/i, key: 'demand_approve' },
  { re: /demand (letter |package )?sent|send (the )?demand/i, key: 'demand_send' },
  { re: /\bdraft\w* (and finalize )?(the )?demand|finali[sz]e (the )?demand/i, key: 'demand_draft' },
  { re: /\bdemand\b/i, key: 'demand_ready' },
  { re: /\bliens?\b|subrogation/i, key: 'lien_investigation' },
  { re: /future (treatment|care|medical)/i, key: 'future_care' },
  { re: /filing deadline|statute of limitations|\bsol\b/i, key: 'sol' },
  { re: /questions for the plaintiff/i, key: 'plaintiff_questions' },
]

export function resolveTaskWorkKey(source: TaskIdentitySource): string | null {
  const coachKey = String(source.coachKey || '').trim()
  if (coachKey) {
    if (COACH_TO_CHECKPOINT[coachKey]) return COACH_TO_CHECKPOINT[coachKey]
    if (coachKey.startsWith('gap_')) return coachKey.slice(4)
    return coachKey
  }

  const checkpoint = String(source.checkpointType || '').trim()
  if (checkpoint) {
    if (checkpoint === 'medical_checkpoint') return 'treatment_status'
    return checkpoint
  }

  // Coach audits store coachKey in metadata; notes sometimes echo the why-line.
  const notes = String(source.notes || '')
  const coachFromNotes = notes.match(/coachKey[=:]\s*([a-z0-9_]+)/i)
  if (coachFromNotes?.[1]) return resolveTaskWorkKey({ coachKey: coachFromNotes[1] })

  const title = String(source.title || '').trim()
  if (!title) return null
  for (const hint of COMPOUND_HINTS) {
    if (hint.re.test(title)) return hint.keys[0]
  }
  for (const hint of TITLE_HINTS) {
    if (hint.re.test(title)) return hint.key
  }
  return null
}

/**
 * Every objective a task covers, primary first. Most tasks have one; a compound
 * title covers several, so a later task for either half is recognized as done.
 */
export function resolveTaskWorkKeys(source: TaskIdentitySource): string[] {
  const primary = resolveTaskWorkKey(source)
  if (!primary) return []
  if (source.coachKey || source.checkpointType) return [primary]
  const title = String(source.title || '').trim()
  const compound = COMPOUND_HINTS.find((h) => h.re.test(title))
  return compound ? [...compound.keys] : [primary]
}

/** Parent workflows that group related objectives in the Tasks queue. Each objective keeps its own task. */
export const TASK_OBJECTIVE_GROUPS: Array<{ key: string; label: string; objectives: string[] }> = [
  {
    key: 'retainer',
    label: 'Retainer & representation',
    objectives: ['send_retainer', 'confirm_retainer', 'scope_of_representation'],
  },
  {
    key: 'defendant_insurance',
    label: 'Identify defendant & establish insurance claim',
    objectives: ['defendant_identity', 'defendant_carrier', 'claims_adjuster', 'open_insurance_claim'],
  },
  {
    key: 'client_coverage',
    label: "Verify client's insurance coverage",
    objectives: ['first_party_coverage'],
  },
]

export function objectiveGroupFor(keys: string[]): { key: string; label: string } | null {
  const primary = keys[0]
  if (!primary) return null
  const group = TASK_OBJECTIVE_GROUPS.find((g) => g.objectives.includes(primary))
  return group ? { key: group.key, label: group.label } : null
}

export function normalizeTaskTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Work that happens once per case, so two open tasks for it are duplicates. */
const SINGLE_INSTANCE_WORK = new Set([
  'send_retainer',
  'confirm_retainer',
  'conflict_check',
  'welcome_packet',
  'open_insurance_claim',
  'treatment_status',
  'defendant_policy_limits',
  'defendant_carrier',
  'defendant_identity',
  'demand_draft',
  'demand_approve',
  'demand_send',
  'sol',
  'plaintiff_questions',
  'first_party_coverage',
  'scope_of_representation',
])

/**
 * Stricter than taskWorkAlreadyCovered: true only when finishing one task means
 * the other is finished too. Records requests to two providers share a work key
 * but are separate work, so a shared key alone is not enough.
 */
export function isSameUnitOfWork(a: TaskIdentitySource, b: TaskIdentitySource): boolean {
  const titleA = normalizeTaskTitle(a.title || '')
  if (titleA && titleA === normalizeTaskTitle(b.title || '')) return true
  const keyA = resolveTaskWorkKey(a)
  return Boolean(keyA && SINGLE_INSTANCE_WORK.has(keyA) && keyA === resolveTaskWorkKey(b))
}

/** The first existing task that already covers the candidate's objective, if any. */
export function findCoveringTask<T extends TaskIdentitySource>(existing: T[], candidate: TaskIdentitySource): T | undefined {
  const candidateKeys = resolveTaskWorkKeys(candidate)
  const candidateTitle = normalizeTaskTitle(candidate.title || '')

  for (const row of existing) {
    const keys = resolveTaskWorkKeys(row)
    if (candidateKeys.length && keys.some((k) => candidateKeys.includes(k))) return row
    const title = normalizeTaskTitle(row.title || '')
    if (candidateTitle && title && (title === candidateTitle || title.includes(candidateTitle) || candidateTitle.includes(title))) {
      // Avoid collapsing unrelated short titles ("Photos" vs "Photos of scene").
      if (candidateTitle.length >= 12 || title.length >= 12 || title === candidateTitle) return row
    }
  }
  return undefined
}

/** True when an existing task already covers the same unit of work. */
export function taskWorkAlreadyCovered(
  existing: TaskIdentitySource[],
  candidate: TaskIdentitySource,
): boolean {
  return Boolean(findCoveringTask(existing, candidate))
}

export function isSingleInstanceWork(key: string | null | undefined): boolean {
  return Boolean(key && SINGLE_INSTANCE_WORK.has(key))
}

/**
 * Parent work items for the task workspace. Every objective maps to exactly one
 * parent; the parent is derived, never stored, so task rows keep their own ids,
 * assignments, due dates and history.
 */
export const TASK_PARENTS: Array<{ key: string; label: string; objectives: string[] }> = [
  {
    key: 'retainer',
    label: 'Retainer & representation',
    objectives: ['conflict_check', 'send_retainer', 'confirm_retainer', 'scope_of_representation', 'welcome_packet'],
  },
  {
    key: 'defendant_claim',
    label: 'Defendant & insurance claim',
    objectives: ['defendant_identity', 'defendant_carrier', 'claims_adjuster', 'open_insurance_claim', 'lor', 'defendant_policy_limits'],
  },
  { key: 'client_coverage', label: "Client's coverage", objectives: ['first_party_coverage'] },
  {
    key: 'medical',
    label: 'Medical records & bills',
    objectives: ['hipaa', 'medical_records', 'bills', 'imaging_mri'],
  },
  { key: 'treatment', label: 'Treatment', objectives: ['treatment_status', 'treatment_gap', 'monitor_treatment'] },
  {
    key: 'liability',
    label: 'Liability evidence',
    objectives: ['police_report', 'photos', 'witness_statements', 'product_preservation', 'product_manufacturer'],
  },
  {
    key: 'damages',
    label: 'Damages',
    objectives: ['employer_info', 'wage_loss', 'special_damages', 'daily_impact', 'future_care', 'prior_injuries'],
  },
  { key: 'liens', label: 'Liens', objectives: ['lien_investigation'] },
  {
    key: 'demand',
    label: 'Demand',
    objectives: ['medical_analysis', 'settlement_range', 'demand_ready', 'demand_draft', 'demand_approve', 'demand_send'],
  },
  { key: 'client_questions', label: 'Client questions', objectives: ['plaintiff_questions'] },
  { key: 'deadlines', label: 'Deadlines', objectives: ['sol'] },
]

const PARENT_BY_OBJECTIVE = new Map(TASK_PARENTS.flatMap((p) => p.objectives.map((o) => [o, p] as const)))

export function parentForWorkKey(key: string | null | undefined): { key: string; label: string } | null {
  const parent = key ? PARENT_BY_OBJECTIVE.get(key) : undefined
  return parent ? { key: parent.key, label: parent.label } : null
}

/**
 * Milestones only an attorney can complete, and only through the action that
 * proves them: demand approval through the Super Demand gate, the limitations
 * deadline by an attorney. A checkbox never completes these.
 */
export const PROTECTED_MILESTONE_KEYS = new Set(['demand_approve', 'sol'])

export type ProtectedIdentitySource = TaskIdentitySource & {
  deadlineType?: string | null
  taskType?: string | null
  workKey?: string | null
}

/**
 * The protected milestone a task is, judged by every identifying field rather
 * than the one `resolveTaskWorkKey` prefers: a checkpointType or a coachKey in
 * the notes would otherwise outrank the title, so editing either could take a
 * milestone out of protection.
 */
export function protectedWorkKey(source: ProtectedIdentitySource): string | null {
  if (source.deadlineType === 'sol' || source.taskType === 'statute') return 'sol'
  const candidates = [
    source.workKey,
    resolveTaskWorkKey(source),
    resolveTaskWorkKey({ title: source.title }),
    resolveTaskWorkKey({ checkpointType: source.checkpointType }),
    resolveTaskWorkKey({ notes: source.notes }),
    resolveTaskWorkKey({ coachKey: source.coachKey }),
  ]
  for (const key of candidates) if (key && PROTECTED_MILESTONE_KEYS.has(key)) return key
  return null
}

/** Work the system completes from case events or verified evidence. */
export const EVENT_TRACKED_WORK = new Set([
  'conflict_check',
  'send_retainer',
  'confirm_retainer',
  'welcome_packet',
  'open_insurance_claim',
  'police_report',
  'photos',
  'medical_records',
  'bills',
  'hipaa',
  'demand_draft',
  'demand_send',
])

export type TaskKind = 'protected' | 'proposal' | 'event_tracked' | 'staff'

export function classifyTaskKind(task: ProtectedIdentitySource & { reviewStatus?: string | null }): TaskKind {
  if (protectedWorkKey(task)) return 'protected'
  const key = resolveTaskWorkKey(task)
  if (task.reviewStatus === 'pending') return 'proposal'
  if (key && EVENT_TRACKED_WORK.has(key)) return 'event_tracked'
  return 'staff'
}

/** Normalize question text for de-duplication across baseline + AI layers. */
export function normalizeQuestionText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
