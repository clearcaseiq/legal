/**
 * Smoke curated SOL authority selection. SOL citations no longer use retrieval,
 * so no ML service is needed.
 *   npx tsx scripts/e2e-sol-retrieval.ts
 */
import { resolveSolAuthority } from '../src/lib/legal-grounding'

const accrualDate = '2025-06-01'

for (const [state, claimType, defendantType] of [
  ['CA', 'auto', 'unknown'],
  ['CA', 'auto', 'private'],
  ['CA', 'medical_malpractice', 'private'],
  ['CA', 'auto', 'government'],
  ['NY', 'personal_injury', 'private'],
  ['TX', 'auto', 'private'],
  ['FL', 'auto', 'private'],
  ['MO', 'auto', 'unknown'],
] as const) {
  const result = resolveSolAuthority({ state, claimType, accrualDate, defendantType })
  console.log(
    JSON.stringify(
      {
        state,
        claimType,
        defendantType,
        status: result.status,
        attorneyReviewStatus: result.attorneyReviewStatus,
        requiresAttorneyDeadlineVerification: result.requiresAttorneyDeadlineVerification,
        reasons: result.reasons,
        message: result.message,
        citations: result.citations.map((c) => c.citation),
      },
      null,
      2,
    ),
  )
}
