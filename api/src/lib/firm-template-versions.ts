/**
 * Version history for firm templates. Every change to a template writes the
 * state it ends in as a new version; restore writes the chosen version's state
 * back as one more version, so nothing is ever overwritten.
 */
import { prisma } from './prisma'

const db = prisma as any

/** The template columns a version keeps. */
export interface TemplateState {
  name: string
  category: string
  description: string | null
  body: string | null
  documentType: string | null
  letterUse: string | null
  letterDefault: boolean
  isActive: boolean
  signatureFields: string | null
  fileName: string | null
  filePath: string | null
}

export interface VersionActor {
  id?: string | null
  name?: string | null
}

export function templateState(t: any): TemplateState {
  return {
    name: t.name,
    category: t.category,
    description: t.description ?? null,
    body: t.body ?? null,
    documentType: t.documentType ?? null,
    letterUse: t.letterUse ?? null,
    letterDefault: Boolean(t.letterDefault),
    isActive: t.isActive !== false,
    signatureFields: t.signatureFields ?? null,
    fileName: t.fileName ?? null,
    filePath: t.filePath ?? null,
  }
}

function fieldCount(stored: string | null): number {
  if (!stored) return 0
  try {
    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed.length : 0
  } catch {
    return 0
  }
}

/** A short description of what changed between two states, or null if nothing did. */
export function describeTemplateChange(before: TemplateState | null, after: TemplateState): string | null {
  if (!before) return 'Created'
  const parts: string[] = []
  if ((before.body || '') !== (after.body || '')) parts.push('Edited the body')
  if (before.name !== after.name) parts.push(`Renamed to “${after.name}”`)
  if ((before.description || '') !== (after.description || '')) parts.push('Changed the description')
  if (before.category !== after.category) parts.push('Changed the category')
  if (before.documentType !== after.documentType) parts.push('Changed what it signs as')
  if (before.letterUse !== after.letterUse || before.letterDefault !== after.letterDefault) parts.push('Changed the letter setting')
  if (before.isActive !== after.isActive) parts.push(after.isActive ? 'Activated' : 'Deactivated')
  if (before.filePath !== after.filePath) {
    parts.push(after.fileName ? (before.fileName ? `Replaced the file with ${after.fileName}` : `Attached ${after.fileName}`) : 'Removed the file')
  } else if ((before.signatureFields || '') !== (after.signatureFields || '')) {
    const n = fieldCount(after.signatureFields)
    parts.push(n ? `Placed ${n} signature field${n === 1 ? '' : 's'}` : 'Cleared the signature fields')
  }
  return parts.length ? parts.join('; ') : null
}

/**
 * Record the change from `before` to the template's current state. A template
 * with no history yet first gets its `before` state as version 1, so the
 * wording that existed before history began can still be restored.
 */
export async function recordTemplateVersion(params: {
  templateId: string
  before: TemplateState | null
  after: TemplateState
  actor: VersionActor
  summary?: string
}): Promise<void> {
  const summary = params.summary ?? describeTemplateChange(params.before, params.after)
  if (!summary) return
  const last = await db.firmTemplateVersion.findFirst({
    where: { templateId: params.templateId },
    orderBy: { version: 'desc' },
    select: { version: true },
  })
  let next = (last?.version ?? 0) + 1
  if (!last && params.before) {
    await db.firmTemplateVersion.create({
      data: { templateId: params.templateId, version: next, ...params.before, summary: 'Before history was kept' },
    })
    next += 1
  }
  await db.firmTemplateVersion.create({
    data: {
      templateId: params.templateId,
      version: next,
      ...params.after,
      summary,
      createdById: params.actor.id ?? null,
      createdByName: params.actor.name ?? null,
    },
  })
}

/**
 * The version number a document sent from this template now carries, or null
 * when `templateId` is not a firm template (e.g. a ClearCaseIQ Sign template).
 * A template with no history yet gets its current state recorded first, so
 * every sent document points at wording that can be looked up.
 */
export async function currentTemplateVersion(templateId: string): Promise<number | null> {
  const last = await db.firmTemplateVersion.findFirst({
    where: { templateId },
    orderBy: { version: 'desc' },
    select: { version: true },
  })
  if (last) return last.version
  const template = await db.firmTemplate.findUnique({ where: { id: templateId } })
  if (!template) return null
  try {
    await db.firmTemplateVersion.create({
      data: { templateId, version: 1, ...templateState(template), summary: 'Wording when first sent' },
    })
  } catch (err: any) {
    // A concurrent send recorded version 1 first.
    if (err?.code !== 'P2002') throw err
  }
  return 1
}

export function serializeTemplateVersion(v: any, sentCount = 0) {
  return {
    id: v.id,
    version: v.version,
    sentCount,
    summary: v.summary,
    createdByName: v.createdByName || null,
    createdAt: v.createdAt,
    name: v.name,
    category: v.category,
    description: v.description || null,
    body: v.body || null,
    documentType: v.documentType || null,
    letterUse: v.letterUse || null,
    fileName: v.fileName || null,
    signatureFieldCount: fieldCount(v.signatureFields),
  }
}

/**
 * The template columns to write when restoring a version. The attached file is
 * not part of a restore (replaced files are deleted), so placed fields come back
 * only if they were placed on the file that is attached now.
 */
export function restoreData(version: any, current: { filePath: string | null }) {
  return {
    name: version.name,
    category: version.category,
    description: version.description,
    body: version.body,
    documentType: version.documentType,
    letterUse: version.letterUse,
    letterDefault: version.letterDefault,
    isActive: version.isActive,
    ...(version.filePath && version.filePath === current.filePath ? { signatureFields: version.signatureFields } : {}),
  }
}
