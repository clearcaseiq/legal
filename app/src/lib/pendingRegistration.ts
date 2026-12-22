// Carries the contact details a plaintiff already provided during intake
// (name/email/phone) over to the signup page, so account creation collapses to
// "just set a password" instead of re-typing everything.

const KEY = 'pending_registration'

export type PendingRegistration = {
  firstName?: string
  lastName?: string
  email?: string
  phone?: string
  /** Signed claim token from submit; sign-up redeems it so the case stays attached under a changed email. */
  claimToken?: string
  assessmentId?: string
}

export function savePendingRegistration(next: PendingRegistration) {
  try {
    const existing = getPendingRegistration()
    // Merge so a later source (e.g. Results contact form) can fill in fields the
    // earlier source (intake wizard) didn't have, without wiping known values.
    // A token belongs to one case, so it never carries over to a different one.
    const merged: PendingRegistration = { ...existing }
    if (next.assessmentId && existing.assessmentId && next.assessmentId.trim() !== existing.assessmentId) {
      delete merged.claimToken
    }
    if (next.assessmentId && next.claimToken) saveCaseClaimToken(next.assessmentId, next.claimToken)
    for (const [k, v] of Object.entries(next) as [keyof PendingRegistration, string | undefined][]) {
      if (v && v.trim()) merged[k] = v.trim()
    }
    localStorage.setItem(KEY, JSON.stringify(merged))
  } catch {
    /* ignore quota / private mode */
  }
}

export function getPendingRegistration(): PendingRegistration {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function clearPendingRegistration() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

// Claim tokens for guest cases created or sent from this browser, keyed by case id.
const CLAIM_TOKENS_KEY = 'case_claim_tokens'

function readCaseClaimTokens(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CLAIM_TOKENS_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function saveCaseClaimToken(assessmentId: string, token: string) {
  const id = assessmentId?.trim()
  const value = token?.trim()
  if (!id || !value) return
  try {
    localStorage.setItem(CLAIM_TOKENS_KEY, JSON.stringify({ ...readCaseClaimTokens(), [id]: value }))
  } catch {
    /* ignore quota / private mode */
  }
}

export function getCaseClaimToken(assessmentId: string | null | undefined): string | null {
  if (!assessmentId) return null
  return readCaseClaimTokens()[assessmentId.trim()] || null
}

/**
 * The claim token for the case a request names, matched on a whole path segment
 * or query value so one case's token is never sent with another case's request.
 */
export function caseClaimTokenForRequest(url: string, params?: Record<string, unknown>): string | null {
  const tokens = readCaseClaimTokens()
  if (!Object.keys(tokens).length) return null
  let parsed: URL
  try {
    parsed = new URL(url, 'http://local')
  } catch {
    return null
  }
  const candidates = [
    ...parsed.pathname.split('/'),
    ...parsed.searchParams.values(),
    ...Object.values(params || {}).map((v) => (typeof v === 'string' ? v : '')),
  ]
  for (const value of candidates) {
    if (value && tokens[value]) return tokens[value]
  }
  return null
}

const INTAKE_DRAFT_KEY = 'intake_quick_draft_v2'

function hasResumableIntakeDraft(raw: string | null | undefined): boolean {
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw)
    const step = String(parsed?.currentStep || '')
    const injury = String(parsed?.formData?.injuryType || parsed?.data?.claimType || '').trim()
    // A saved step past the first screen, or any chosen incident type, means they
    // already started. An empty first-step draft is the same as starting over.
    return Boolean(injury) || (Boolean(step) && step !== 'injury_type' && step !== 'basic')
  } catch {
    return false
  }
}

/**
 * Where "Continue as Guest" should land. A known case opens its report; an
 * in-progress intake resumes where they left off. Only a visitor with neither
 * starts a new assessment — `?fresh=1` clears the draft and resets to page 1.
 */
export function guestContinuePath(opts: { assessmentId?: string | null; draftJson?: string | null } = {}): string {
  const id = String(opts.assessmentId || getLatestClaimedCaseId() || '').trim()
  if (id) return `/results/${encodeURIComponent(id)}`
  let draft = opts.draftJson
  if (draft === undefined) {
    try {
      draft = localStorage.getItem(INTAKE_DRAFT_KEY)
    } catch {
      draft = null
    }
  }
  if (hasResumableIntakeDraft(draft)) return '/assess'
  return '/assess?fresh=1'
}

/** The case this browser most recently sent for review as a guest. */
export function getLatestClaimedCaseId(): string | null {
  const ids = Object.keys(readCaseClaimTokens())
  return ids.length ? ids[ids.length - 1] : null
}

export function getAllCaseClaimTokens(): string[] {
  return Object.values(readCaseClaimTokens()).filter(Boolean)
}

export function clearCaseClaimTokens() {
  try {
    localStorage.removeItem(CLAIM_TOKENS_KEY)
  } catch {
    /* ignore */
  }
}
