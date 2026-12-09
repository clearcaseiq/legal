/**
 * ClearCaseIQ Sign firm template library (Milestone A4 / FR-002).
 *
 * Private per-firm templates with immutable published versions. PDF binaries
 * live under uploads/; metadata in signature_* tables.
 */
import fs from 'fs'
import path from 'path'
import { prisma } from '../prisma'
import { persistUpload } from '../object-storage'
import { appendSignatureEvent } from './signature-events'
import { validateSignPdfUpload } from './pdf-upload-validation'
import {
  normalizeSignCategory,
  normalizeSignDocumentType,
  normalizeSignLanguage,
} from './signature-template-categories'
import { isWorkstreamBDocumentType } from './milestone-gate'

export class SignTemplateError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'SignTemplateError'
    this.status = status
  }
}

const templateInclude = {
  versions: {
    orderBy: { version: 'desc' as const },
    include: {
      documents: { orderBy: { createdAt: 'desc' as const } },
      fields: { orderBy: { sortOrder: 'asc' as const } },
    },
  },
}

export function serializeSignTemplate(row: any) {
  const versions = Array.isArray(row.versions) ? row.versions : []
  const latest = versions[0] || null
  const published = versions.find((v: any) => v.status === 'published') || null
  return {
    id: row.id,
    lawFirmId: row.lawFirmId,
    name: row.name,
    category: row.category,
    description: row.description,
    documentType: row.documentType,
    language: row.language,
    status: row.status,
    isDefault: row.isDefault,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    latestVersion: latest ? serializeVersion(latest) : null,
    publishedVersion: published ? serializeVersion(published) : null,
    versionCount: versions.length,
  }
}

export function serializeVersion(row: any) {
  return {
    id: row.id,
    templateId: row.templateId,
    version: row.version,
    status: row.status,
    publishedAt: row.publishedAt,
    publishedById: row.publishedById,
    sha256: row.sha256,
    createdAt: row.createdAt,
    documents: Array.isArray(row.documents) ? row.documents.map(serializeDocument) : [],
    fields: Array.isArray(row.fields) ? row.fields : [],
  }
}

function serializeDocument(row: any) {
  return {
    id: row.id,
    versionId: row.versionId,
    kind: row.kind,
    fileName: row.fileName,
    fileMime: row.fileMime,
    fileSize: row.fileSize,
    pageCount: row.pageCount,
    sha256: row.sha256,
    validationStatus: row.validationStatus,
    validationNotes: row.validationNotes,
    createdAt: row.createdAt,
    // Never expose absolute disk paths to clients.
    hasFile: Boolean(row.filePath),
  }
}

function uploadsDir(lawFirmId: string, templateId: string, version: number): string {
  return path.join(process.cwd(), 'uploads', 'sign-templates', lawFirmId, templateId, `v${version}`)
}

async function requireFirmTemplate(templateId: string, lawFirmId: string) {
  const row = await prisma.signatureTemplate.findFirst({
    where: { id: templateId, lawFirmId },
    include: templateInclude,
  })
  if (!row) throw new SignTemplateError('Template not found', 404)
  return row
}

export async function listSignTemplates(params: {
  lawFirmId: string
  status?: string | null
  category?: string | null
  includeArchived?: boolean
}) {
  const where: any = { lawFirmId: params.lawFirmId }
  if (params.status) where.status = params.status
  else if (!params.includeArchived) where.status = { not: 'archived' }
  if (params.category) where.category = normalizeSignCategory(params.category)

  const rows = await prisma.signatureTemplate.findMany({
    where,
    include: templateInclude,
    orderBy: [{ isDefault: 'desc' }, { category: 'asc' }, { name: 'asc' }],
  })
  return rows.map(serializeSignTemplate)
}

export async function getSignTemplate(templateId: string, lawFirmId: string) {
  const row = await requireFirmTemplate(templateId, lawFirmId)
  return serializeSignTemplate(row)
}

export async function createSignTemplate(params: {
  lawFirmId: string
  createdById?: string | null
  name: string
  category?: string
  description?: string | null
  documentType?: string | null
  language?: string
  isDefault?: boolean
}) {
  const name = String(params.name || '').trim()
  if (!name) throw new SignTemplateError('A template name is required')
  let documentType: string | null = null
  try {
    documentType = normalizeSignDocumentType(params.documentType)
  } catch (err) {
    throw new SignTemplateError(err instanceof Error ? err.message : String(err))
  }
  if (documentType && isWorkstreamBDocumentType(documentType)) {
    const { isClearCaseIqSignHipaaEnabled } = await import('./clearcaseiq-sign-flags')
    if (!(await isClearCaseIqSignHipaaEnabled(params.lawFirmId))) {
      throw new SignTemplateError(
        'HIPAA / police-report templates require CLEARCASEIQ_SIGN_HIPAA_ENABLED (Workstream B)',
      )
    }
  }

  const category = normalizeSignCategory(params.category)
  const language = normalizeSignLanguage(params.language)

  const created = await prisma.$transaction(async (tx) => {
    if (params.isDefault) {
      await tx.signatureTemplate.updateMany({
        where: { lawFirmId: params.lawFirmId, isDefault: true },
        data: { isDefault: false },
      })
    }
    const template = await tx.signatureTemplate.create({
      data: {
        lawFirmId: params.lawFirmId,
        name,
        category,
        description: params.description?.trim() || null,
        documentType,
        language,
        status: 'draft',
        isDefault: Boolean(params.isDefault),
        createdById: params.createdById || null,
      },
    })
    await tx.signatureTemplateVersion.create({
      data: {
        templateId: template.id,
        version: 1,
        status: 'draft',
      },
    })
    return template.id
  })

  await appendSignatureEvent({
    eventType: 'TEMPLATE_CREATED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.createdById || null,
    metadata: { templateId: created, name, category, documentType },
  }).catch(() => undefined)

  return getSignTemplate(created, params.lawFirmId)
}

export async function updateSignTemplateMeta(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
  name?: string
  category?: string
  description?: string | null
  documentType?: string | null
  language?: string
  isDefault?: boolean
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  if (existing.status === 'archived') {
    throw new SignTemplateError('Archived templates cannot be edited', 409)
  }

  const data: any = {}
  if (params.name != null) {
    const name = String(params.name).trim()
    if (!name) throw new SignTemplateError('A template name is required')
    data.name = name
  }
  if (params.category != null) data.category = normalizeSignCategory(params.category)
  if (params.description !== undefined) data.description = params.description?.trim() || null
  if (params.language != null) data.language = normalizeSignLanguage(params.language)
  if (params.documentType !== undefined) {
    try {
      data.documentType = normalizeSignDocumentType(params.documentType)
    } catch (err) {
      throw new SignTemplateError(err instanceof Error ? err.message : String(err))
    }
  }
  if (params.isDefault === true) {
    await prisma.signatureTemplate.updateMany({
      where: { lawFirmId: params.lawFirmId, isDefault: true, NOT: { id: existing.id } },
      data: { isDefault: false },
    })
    data.isDefault = true
  } else if (params.isDefault === false) {
    data.isDefault = false
  }

  await prisma.signatureTemplate.update({ where: { id: existing.id }, data })
  if (params.isDefault === true) {
    await appendSignatureEvent({
      eventType: 'TEMPLATE_DEFAULT_SET',
      lawFirmId: params.lawFirmId,
      actorType: 'user',
      actorId: params.actorId || null,
      metadata: { templateId: existing.id },
    }).catch(() => undefined)
  }
  return getSignTemplate(existing.id, params.lawFirmId)
}

/** Ensure a draft version exists for edits; published versions are immutable. */
export async function ensureDraftVersion(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  if (existing.status === 'archived') {
    throw new SignTemplateError('Archived templates cannot be edited', 409)
  }
  const latest = existing.versions[0]
  if (latest && latest.status === 'draft') {
    return serializeVersion(latest)
  }

  const nextVersion = (latest?.version || 0) + 1
  const created = await prisma.signatureTemplateVersion.create({
    data: {
      templateId: existing.id,
      version: nextVersion,
      status: 'draft',
    },
    include: { documents: true, fields: true },
  })

  // Copy fields from the previous published version so editors start from the last layout.
  if (latest?.fields?.length) {
    await prisma.signatureTemplateField.createMany({
      data: latest.fields.map((f: any) => ({
        versionId: created.id,
        fieldKey: f.fieldKey,
        fieldType: f.fieldType,
        page: f.page,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        recipientRole: f.recipientRole,
        required: f.required,
        readOnly: f.readOnly,
        label: f.label,
        configJson: f.configJson,
        dataMappingKey: f.dataMappingKey,
        sortOrder: f.sortOrder,
      })),
    })
  }

  // Copy the last published PDF into the new draft as a starting original.
  const priorDoc =
    latest?.documents?.find((d: any) => d.kind === 'published' || d.kind === 'original') || null
  if (priorDoc?.filePath && fs.existsSync(priorDoc.filePath)) {
    const dir = uploadsDir(params.lawFirmId, existing.id, nextVersion)
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, priorDoc.fileName || 'template.pdf')
    fs.copyFileSync(priorDoc.filePath, dest)
    await persistUpload(dest, { optional: true })
    await prisma.signatureTemplateDocument.create({
      data: {
        versionId: created.id,
        kind: 'original',
        fileName: priorDoc.fileName,
        filePath: dest,
        fileMime: priorDoc.fileMime,
        fileSize: priorDoc.fileSize,
        pageCount: priorDoc.pageCount,
        sha256: priorDoc.sha256,
        validationStatus: priorDoc.validationStatus === 'validated' ? 'validated' : 'pending_validation',
        validationNotes: priorDoc.validationNotes,
      },
    })
  }

  if (existing.status === 'published') {
    await prisma.signatureTemplate.update({
      where: { id: existing.id },
      data: { status: 'draft' },
    })
  }

  await appendSignatureEvent({
    eventType: 'TEMPLATE_VERSION_CREATED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    documentVersion: String(nextVersion),
    metadata: { templateId: existing.id, versionId: created.id },
  }).catch(() => undefined)

  const refreshed = await prisma.signatureTemplateVersion.findUnique({
    where: { id: created.id },
    include: { documents: true, fields: { orderBy: { sortOrder: 'asc' } } },
  })
  return serializeVersion(refreshed)
}

export async function uploadSignTemplatePdf(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
  originalName: string
  bytes: Buffer
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  if (existing.status === 'archived') {
    throw new SignTemplateError('Archived templates cannot be edited', 409)
  }

  let draft = existing.versions.find((v: any) => v.status === 'draft')
  if (!draft) {
    await ensureDraftVersion({
      templateId: params.templateId,
      lawFirmId: params.lawFirmId,
      actorId: params.actorId,
    })
    const refreshed = await requireFirmTemplate(params.templateId, params.lawFirmId)
    draft = refreshed.versions.find((v: any) => v.status === 'draft')
  }
  if (!draft) throw new SignTemplateError('Could not create a draft version', 500)
  if (draft.status !== 'draft') {
    throw new SignTemplateError('Published versions are immutable; create a new version first', 409)
  }

  const validation = await validateSignPdfUpload(params.bytes, { originalName: params.originalName })
  const safeName = path.basename(params.originalName || 'template.pdf').replace(/[^\w.\-()+ ]+/g, '_')
  const dir = uploadsDir(params.lawFirmId, params.templateId, draft.version)
  const quarantineDir = path.join(dir, 'quarantine')
  fs.mkdirSync(quarantineDir, { recursive: true })

  const quarantinePath = path.join(quarantineDir, `${Date.now()}-${safeName || 'template.pdf'}`)
  fs.writeFileSync(quarantinePath, params.bytes)
  await persistUpload(quarantinePath, { optional: true })

  await appendSignatureEvent({
    eventType: 'TEMPLATE_UPLOADED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    documentHash: validation.sha256,
    documentVersion: String(draft.version),
    metadata: { templateId: params.templateId, versionId: draft.id, status: validation.status },
  }).catch(() => undefined)

  if (validation.status === 'rejected') {
    await prisma.signatureTemplateDocument.create({
      data: {
        versionId: draft.id,
        kind: 'quarantine',
        fileName: safeName,
        filePath: quarantinePath,
        fileMime: validation.fileMime,
        fileSize: params.bytes.length,
        pageCount: validation.pageCount,
        sha256: validation.sha256,
        validationStatus: 'rejected',
        validationNotes: validation.notes.join('; '),
      },
    })
    throw new SignTemplateError(`PDF rejected: ${validation.notes.join('; ')}`, 400)
  }

  const finalDir = dir
  fs.mkdirSync(finalDir, { recursive: true })
  const finalPath = path.join(finalDir, safeName || 'template.pdf')
  fs.copyFileSync(quarantinePath, finalPath)
  await persistUpload(finalPath, { optional: true })

  const kind = validation.status === 'validated' ? 'original' : 'quarantine'
  const doc = await prisma.signatureTemplateDocument.create({
    data: {
      versionId: draft.id,
      kind,
      fileName: safeName,
      filePath: finalPath,
      fileMime: validation.fileMime,
      fileSize: params.bytes.length,
      pageCount: validation.pageCount,
      sha256: validation.sha256,
      validationStatus: validation.status === 'validated' ? 'validated' : 'quarantined',
      validationNotes: validation.notes.length ? validation.notes.join('; ') : null,
    },
  })

  if (validation.status === 'validated') {
    await prisma.signatureTemplateVersion.update({
      where: { id: draft.id },
      data: { sha256: validation.sha256 },
    })
    // Clear prior field placements when the PDF changes (same rule as FirmTemplate).
    await prisma.signatureTemplateField.deleteMany({ where: { versionId: draft.id } })
    await appendSignatureEvent({
      eventType: 'TEMPLATE_VALIDATED',
      lawFirmId: params.lawFirmId,
      actorType: 'user',
      actorId: params.actorId || null,
      documentHash: validation.sha256,
      documentVersion: String(draft.version),
      metadata: { templateId: params.templateId, documentId: doc.id, pageCount: validation.pageCount },
    }).catch(() => undefined)
  }

  return {
    validation,
    document: serializeDocument(doc),
    template: await getSignTemplate(params.templateId, params.lawFirmId),
  }
}

export async function publishSignTemplateVersion(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
  versionId?: string | null
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  if (existing.status === 'archived') {
    throw new SignTemplateError('Archived templates cannot be published', 409)
  }

  const draft = params.versionId
    ? existing.versions.find((v: any) => v.id === params.versionId)
    : existing.versions.find((v: any) => v.status === 'draft')
  if (!draft) throw new SignTemplateError('No draft version to publish', 404)
  if (draft.status !== 'draft') throw new SignTemplateError('Only draft versions can be published', 409)

  const validatedDoc =
    draft.documents?.find((d: any) => d.kind === 'original' && d.validationStatus === 'validated') ||
    draft.documents?.find((d: any) => d.validationStatus === 'validated')
  if (!validatedDoc?.filePath || !fs.existsSync(validatedDoc.filePath)) {
    throw new SignTemplateError('Publish requires a validated PDF on the draft version', 400)
  }

  const { requirePublishReadyFields } = await import('./sign-template-fields')
  const fieldCheck = requirePublishReadyFields(draft.fields || [], {
    pageCount: validatedDoc.pageCount || 1,
    documentType: existing.documentType,
  })
  if ('error' in fieldCheck) throw new SignTemplateError(fieldCheck.error, 400)

  const publishedPath = path.join(
    uploadsDir(params.lawFirmId, params.templateId, draft.version),
    `published-${validatedDoc.fileName || 'template.pdf'}`,
  )
  fs.copyFileSync(validatedDoc.filePath, publishedPath)
  await persistUpload(publishedPath, { optional: true })

  await prisma.$transaction(async (tx) => {
    await tx.signatureTemplateDocument.create({
      data: {
        versionId: draft.id,
        kind: 'published',
        fileName: validatedDoc.fileName,
        filePath: publishedPath,
        fileMime: validatedDoc.fileMime,
        fileSize: validatedDoc.fileSize,
        pageCount: validatedDoc.pageCount,
        sha256: validatedDoc.sha256,
        validationStatus: 'validated',
      },
    })
    await tx.signatureTemplateVersion.update({
      where: { id: draft.id },
      data: {
        status: 'published',
        publishedAt: new Date(),
        publishedById: params.actorId || null,
        sha256: validatedDoc.sha256,
      },
    })
    await tx.signatureTemplate.update({
      where: { id: existing.id },
      data: { status: 'published' },
    })
  })

  await appendSignatureEvent({
    eventType: 'TEMPLATE_PUBLISHED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    documentHash: validatedDoc.sha256,
    documentVersion: String(draft.version),
    metadata: { templateId: existing.id, versionId: draft.id },
  }).catch(() => undefined)

  return getSignTemplate(existing.id, params.lawFirmId)
}

export async function archiveSignTemplate(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  await prisma.signatureTemplate.update({
    where: { id: existing.id },
    data: { status: 'archived', isDefault: false },
  })
  await appendSignatureEvent({
    eventType: 'TEMPLATE_ARCHIVED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    metadata: { templateId: existing.id },
  }).catch(() => undefined)
  return getSignTemplate(existing.id, params.lawFirmId)
}

export async function duplicateSignTemplate(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
  name?: string
}) {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  const sourceVersion =
    existing.versions.find((v: any) => v.status === 'published') || existing.versions[0]
  const copy = await createSignTemplate({
    lawFirmId: params.lawFirmId,
    createdById: params.actorId,
    name: params.name?.trim() || `${existing.name} (Copy)`,
    category: existing.category,
    description: existing.description,
    documentType: existing.documentType,
    language: existing.language,
    isDefault: false,
  })

  if (sourceVersion) {
    // Upload PDF before copying fields — upload clears placements when the PDF changes.
    const sourceDoc =
      sourceVersion.documents?.find((d: any) => d.kind === 'published' || d.kind === 'original') || null
    if (sourceDoc?.filePath && fs.existsSync(sourceDoc.filePath)) {
      const bytes = fs.readFileSync(sourceDoc.filePath)
      await uploadSignTemplatePdf({
        templateId: copy.id,
        lawFirmId: params.lawFirmId,
        actorId: params.actorId,
        originalName: sourceDoc.fileName || 'template.pdf',
        bytes,
      })
    }
    const afterUpload = await getSignTemplate(copy.id, params.lawFirmId)
    const draftVersionId = afterUpload.latestVersion?.id
    if (draftVersionId && sourceVersion.fields?.length) {
      await prisma.signatureTemplateField.deleteMany({ where: { versionId: draftVersionId } })
      await prisma.signatureTemplateField.createMany({
        data: sourceVersion.fields.map((f: any) => ({
          versionId: draftVersionId,
          fieldKey: f.fieldKey,
          fieldType: f.fieldType,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          recipientRole: f.recipientRole,
          required: f.required,
          readOnly: f.readOnly,
          label: f.label,
          configJson: f.configJson,
          dataMappingKey: f.dataMappingKey,
          sortOrder: f.sortOrder,
        })),
      })
    }
  }

  await appendSignatureEvent({
    eventType: 'TEMPLATE_DUPLICATED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    metadata: { sourceTemplateId: existing.id, templateId: copy.id },
  }).catch(() => undefined)

  return getSignTemplate(copy.id, params.lawFirmId)
}

export async function listSignTemplateVersions(templateId: string, lawFirmId: string) {
  const existing = await requireFirmTemplate(templateId, lawFirmId)
  return existing.versions.map(serializeVersion)
}

/** Absolute path for authorized download of a template document (tenant-scoped). */
export async function resolveSignTemplateDocumentPath(params: {
  templateId: string
  lawFirmId: string
  documentId: string
}): Promise<{ filePath: string; fileName: string; fileMime: string }> {
  const existing = await requireFirmTemplate(params.templateId, params.lawFirmId)
  for (const version of existing.versions) {
    const doc = version.documents?.find((d: any) => d.id === params.documentId)
    if (doc?.filePath) {
      return { filePath: doc.filePath, fileName: doc.fileName, fileMime: doc.fileMime }
    }
  }
  throw new SignTemplateError('Document not found', 404)
}
