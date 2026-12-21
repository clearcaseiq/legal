/**
 * What a file on the case proves, by the kind of work a task asks for.
 *
 *  - Collection ("Request the police report", "Collect medical bills"): done
 *    when a usable document has been received. Administrative; nobody has to
 *    review it first.
 *  - Verification ("Review medical records", "Verify billing totals"): done
 *    only when a reviewer (staff with document permission, or an attorney) has
 *    marked the file reviewed.
 *  - Attorney approval (demand approval, SOL) never closes on evidence; see
 *    protected-milestones.ts.
 *
 * "Usable" excludes a file a reviewer flagged for follow-up, a file whose
 * processing failed, and a file that names someone other than the claimant.
 */
import type { Prisma } from '@prisma/client'
import { isHardIdentityMismatch, parseIdentityCheck } from './claimant-identity-check'

export type ProofTier = 'collection' | 'verification'

export const FOLLOW_UP_ANCHOR = 'needs_follow_up'

const VERIFICATION_VERBS =
  /^(?:attorney\s+|staff\s+|paralegal\s+)?(?:review|verify|confirm|validate|audit|reconcile|analy[sz]e|summari[sz]e|check|cross-check|qc)\b/i

export function proofTierForTitle(title: string | null | undefined): ProofTier {
  return VERIFICATION_VERBS.test(String(title || '').trim()) ? 'verification' : 'collection'
}

export type ProofFile = {
  category?: string | null
  aiClassification?: string | null
  isVerified?: boolean | null
  processingStatus?: string | null
  identityCheck?: string | null
  /** Latest review annotation anchor, when loaded. */
  annotations?: Array<{ anchor?: string | null }> | null
}

export function flaggedForFollowUp(file: ProofFile): boolean {
  return !file.isVerified && file.annotations?.[0]?.anchor === FOLLOW_UP_ANCHOR
}

export function fileProves(file: ProofFile, tier: ProofTier): boolean {
  if (isHardIdentityMismatch(file.category, parseIdentityCheck(file.identityCheck ?? null))) return false
  if (tier === 'verification') return Boolean(file.isVerified)
  if (file.isVerified) return true
  if (flaggedForFollowUp(file)) return false
  return String(file.processingStatus || '').toLowerCase() !== 'failed'
}

/** Categories (and AI classifications) proven at each tier, lower-cased. */
export function provenCategories(files: ProofFile[]): Record<ProofTier, Set<string>> {
  const out: Record<ProofTier, Set<string>> = { collection: new Set(), verification: new Set() }
  for (const file of files) {
    for (const tier of ['collection', 'verification'] as const) {
      if (!fileProves(file, tier)) continue
      if (file.category) out[tier].add(String(file.category).toLowerCase())
      if (file.aiClassification) out[tier].add(String(file.aiClassification).toLowerCase())
    }
  }
  return out
}

/** Prisma select for the fields `fileProves` reads. */
export const PROOF_FILE_SELECT = {
  category: true,
  aiClassification: true,
  isVerified: true,
  processingStatus: true,
  identityCheck: true,
  annotations: {
    where: { anchor: { in: [FOLLOW_UP_ANCHOR, 'reviewed'] } },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: { anchor: true as const },
  },
} satisfies Prisma.EvidenceFileSelect
