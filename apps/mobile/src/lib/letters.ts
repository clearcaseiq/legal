/**
 * Letter of representation rules shared by the carrier letter and the provider
 * records request, matching the web LetterComposerModal and RecordsRequestModal.
 */

export const UPLOAD_LINK_TOKEN = '{{records_upload_link}}'

/** "__________" placeholders the attorney still has to fill in. */
export function countBlanks(body: string): number {
  return (body.match(/_{4,}/g) || []).length
}

type CheckLike = { key: string; status: 'ok' | 'warn' | 'block' }

export function checkCounts(checks: CheckLike[]): { block: number; warn: number } {
  return {
    block: checks.filter((c) => c.status === 'block').length,
    warn: checks.filter((c) => c.status === 'warn').length,
  }
}

/**
 * Whether the carrier letter can be sent. Blanks and the delivery address are re-checked
 * from the edited text on send; the blocking checks here are the ones tied to the case.
 */
export function carrierLetterBlocked(input: { isTest: boolean; checks: CheckLike[]; body: string; acknowledged: boolean }): boolean {
  const caseBlocks = input.checks.filter((c) => c.status === 'block' && ['representation', 'signature', 'hipaa'].includes(c.key))
  const warnings = input.checks.filter((c) => c.status === 'warn')
  return input.isTest || caseBlocks.length > 0 || countBlanks(input.body) > 0 || (warnings.length > 0 && !input.acknowledged)
}

export function recordsRequestBlocked(input: { isTest: boolean; checks: CheckLike[]; acknowledged: boolean }): boolean {
  const counts = checkCounts(input.checks)
  return input.isTest || counts.block > 0 || (counts.warn > 0 && !input.acknowledged)
}

type PolicyLike = { id: string; insuredParty: string | null }
type LetterLike = { kind: string; insuranceDetailId: string | null }

/** The policy the web opens for `insurance?letter=1`: an adverse carrier with no letter yet, else any policy without one. */
export function firstPolicyNeedingLetter<P extends PolicyLike>(policies: P[], letters: LetterLike[]): P | null {
  const sent = new Set(letters.filter((l) => l.kind === 'carrier_lor').map((l) => l.insuranceDetailId))
  return policies.find((p) => p.insuredParty !== 'client' && !sent.has(p.id)) || policies.find((p) => !sent.has(p.id)) || null
}

/** The provider the web opens for `medical?letter=1`: the first with no records request yet. */
export function firstProviderNeedingLetter<P extends { letters: unknown[] }>(providers: P[]): P | null {
  return providers.find((p) => !p.letters.length) || null
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
