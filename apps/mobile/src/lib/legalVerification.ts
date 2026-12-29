/**
 * Client side of the API's `verification` contract (api/src/lib/legal-grounding.ts).
 * Mirrors app/src/lib/legalVerification.ts: plaintiffs see `plaintiffNotice`,
 * attorneys see `reasons`.
 */
export type LegalVerificationReason = { code: string; text: string }

export type LegalVerification = {
  required: boolean
  plaintiffNotice: string | null
  reasons: LegalVerificationReason[]
}

export const PLAINTIFF_VERIFICATION_NOTICE =
  'Your filing deadline requires legal verification. Please speak with an attorney promptly.'

/** Used when the API gave no verification result, so a failed check never reads as a verified deadline. */
export const LEGAL_VERIFICATION_UNAVAILABLE: LegalVerification = {
  required: true,
  plaintiffNotice: PLAINTIFF_VERIFICATION_NOTICE,
  reasons: [
    {
      code: 'verification_unavailable',
      text: 'The legal authority check did not complete. Confirm this deadline independently.',
    },
  ],
}

/**
 * For lists of deadlines: reasons common to every row are shown once above the
 * list, and each row keeps only what is specific to it.
 */
export function splitSharedReasons(verifications: Array<LegalVerification | null | undefined>): {
  shared: LegalVerificationReason[]
  own: (verification: LegalVerification | null | undefined) => LegalVerificationReason[]
} {
  const lists = verifications.map((v) => (v ?? LEGAL_VERIFICATION_UNAVAILABLE).reasons)
  const shared =
    lists.length > 1 ? lists[0].filter((r) => lists.every((list) => list.some((x) => x.code === r.code))) : []
  const sharedCodes = new Set(shared.map((r) => r.code))
  return {
    shared,
    own: (verification) =>
      (verification ?? LEGAL_VERIFICATION_UNAVAILABLE).reasons.filter((r) => !sharedCodes.has(r.code)),
  }
}
