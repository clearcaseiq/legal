/**
 * The merge-token values one real case would fill into a template, for the
 * editor's "preview with a case". Built from the same sources the senders use:
 * the generic case tokens, then the essential-field prefill for retainer / HIPAA
 * / police templates, then the case-level letter tokens. Tokens that depend on
 * the recipient of a letter or on the send itself are left out.
 */
import { prisma } from './prisma'
import { resolveTemplateTokens } from './esign/firm-template-doc'
import { buildEssentialPrefill, isEssentialDocType, normalizeFieldName, valueLookup } from './esign/essential-fields'
import { letterTokens, parseLetterUse } from './letter-templates'
import { loadLetterContext } from './representation-letters'

const SEND_TIME_TOKENS = new Set(['records_upload_link'])

export async function caseTemplateValues(params: {
  leadId: string
  attorneyId: string
  documentType?: string | null
  letterUse?: string | null
}): Promise<Record<string, string>> {
  const values = new Map<string, string>()
  const put = (key: string, value: unknown, override = true) => {
    const k = normalizeFieldName(key)
    const v = String(value ?? '').trim()
    if (!v || SEND_TIME_TOKENS.has(k)) return
    if (override || !values.has(k)) values.set(k, v)
  }

  const generic = await resolveTemplateTokens(params.leadId)
  for (const [k, v] of Object.entries(generic)) put(k, v)

  if (isEssentialDocType(params.documentType)) {
    const prefill = await buildEssentialPrefill({
      leadId: params.leadId,
      attorneyId: params.attorneyId,
      docType: params.documentType,
    })
    for (const [k, v] of valueLookup(params.documentType, prefill)) put(k, v)
  }

  if (parseLetterUse(params.letterUse)) {
    const ctx = await loadLetterContext(params.leadId)
    if (ctx) {
      for (const [k, v] of Object.entries(await letterTokens(ctx, { recipientName: '' }))) put(k, v, false)
    }
  }

  return Object.fromEntries(values)
}

/**
 * Clients on this firm's cases to preview against (every case, or the
 * attorney's own), most recently updated first, optionally matching `query`
 * against the client's name or email.
 */
export async function previewCasesForFirm(params: {
  lawFirmId: string
  attorneyId: string | null
  allCases: boolean
  query?: string | null
}): Promise<Array<{ leadId: string; name: string; claimType: string | null }>> {
  // Locked only: routing assigns the lead when it offers the case, and these
  // results name the claimant.
  const scope = params.allCases
    ? { assignedAttorney: { lawFirmId: params.lawFirmId }, routingLocked: true }
    : params.attorneyId
      ? { assignedAttorneyId: params.attorneyId, routingLocked: true }
      : null
  if (!scope) return []
  const words = String(params.query || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
  const where = words.length
    ? {
        AND: [
          scope,
          ...words.map((word) => ({
            assessment: {
              user: {
                OR: [
                  { firstName: { contains: word, mode: 'insensitive' as const } },
                  { lastName: { contains: word, mode: 'insensitive' as const } },
                  { email: { contains: word, mode: 'insensitive' as const } },
                ],
              },
            },
          })),
        ],
      }
    : scope
  const leads = await prisma.leadSubmission.findMany({
    where,
    select: {
      id: true,
      assessment: { select: { claimType: true, user: { select: { firstName: true, lastName: true, email: true } } } },
    },
    orderBy: { updatedAt: 'desc' },
    take: words.length ? 50 : 100,
  })
  return leads
    .map((l) => {
      const u = l.assessment?.user
      const name = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || u?.email || ''
      return { leadId: l.id, name, claimType: l.assessment?.claimType || null }
    })
    .filter((c) => c.name)
}
