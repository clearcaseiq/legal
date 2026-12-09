/**
 * ClearCaseIQ Sign template library API (Milestone A4).
 *
 * Mounted at /v1/sign/templates. Gated by FeatureToggle keys; Dropbox firm
 * templates under /v1/firm-dashboard/templates remain unchanged.
 */
import fs from 'fs'
import path from 'path'
import multer from 'multer'
import { Router, type Response } from 'express'
import { authMiddleware } from '../lib/auth'
import { logger } from '../lib/logger'
import {
  CLEARCASEIQ_SIGN_FLAGS,
  isClearCaseIqSignFlagEnabled,
} from '../lib/esign/clearcaseiq-sign-flags'
import { SIGN_TEMPLATE_CATEGORIES } from '../lib/esign/signature-template-categories'
import {
  SignTemplateError,
  archiveSignTemplate,
  createSignTemplate,
  duplicateSignTemplate,
  ensureDraftVersion,
  getSignTemplate,
  listSignTemplateVersions,
  listSignTemplates,
  publishSignTemplateVersion,
  resolveSignTemplateDocumentPath,
  updateSignTemplateMeta,
  uploadSignTemplatePdf,
} from '../lib/esign/signature-template-library'
import {
  listSignTemplateFields,
  saveSignTemplateFields,
  SIGN_FIELD_TYPES,
  SIGN_RECIPIENT_ROLES,
} from '../lib/esign/sign-template-fields'
import { canManageSignTemplates, resolveSignFirmAccess } from '../lib/esign/sign-firm-access'

const router = Router()

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname || '')) {
      cb(null, true)
      return
    }
    cb(new Error('Only PDF files are supported in ClearCaseIQ Sign Workstream A'))
  },
})

function respondSignError(res: Response, err: unknown) {
  if (err instanceof SignTemplateError) {
    return res.status(err.status).json({ error: err.message })
  }
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.message })
  }
  const message = err instanceof Error ? err.message : String(err)
  if (/Only PDF/.test(message)) return res.status(400).json({ error: message })
  logger.error('ClearCaseIQ Sign template route failed', { error: message })
  return res.status(500).json({ error: 'Internal server error' })
}

async function gateRead(req: any, res: Response): Promise<{ access: NonNullable<Awaited<ReturnType<typeof resolveSignFirmAccess>>> } | null> {
  const access = await resolveSignFirmAccess(req)
  if (!access) {
    res.status(404).json({ error: 'No law firm associated with this user' })
    return null
  }
  const enabled = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, {
    lawFirmId: access.lawFirmId,
  })
  if (!enabled) {
    res.status(403).json({
      error: 'ClearCaseIQ Sign is not enabled. Ask a platform admin to enable CLEARCASEIQ_SIGN_ENABLED for QA.',
      code: 'clearcaseiq_sign_disabled',
    })
    return null
  }
  return { access }
}

async function gateWrite(req: any, res: Response) {
  const gated = await gateRead(req, res)
  if (!gated) return null
  if (!canManageSignTemplates(gated.access)) {
    res.status(403).json({ error: 'You do not have permission to manage signature templates' })
    return null
  }
  const editorOn = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.TEMPLATE_EDITOR, {
    lawFirmId: gated.access.lawFirmId,
  })
  if (!editorOn) {
    res.status(403).json({
      error: 'ClearCaseIQ Sign template editor is not enabled (CLEARCASEIQ_SIGN_TEMPLATE_EDITOR_ENABLED).',
      code: 'clearcaseiq_sign_editor_disabled',
    })
    return null
  }
  return gated
}

// GET /v1/sign/templates
router.get('/', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateRead(req, res)
    if (!gated) return
    const canManage = canManageSignTemplates(gated.access)
    const templates = await listSignTemplates({
      lawFirmId: gated.access.lawFirmId,
      status: typeof req.query.status === 'string' ? req.query.status : null,
      category: typeof req.query.category === 'string' ? req.query.category : null,
      includeArchived: req.query.includeArchived === '1' || req.query.includeArchived === 'true',
    })
    res.json({
      canManage,
      categories: SIGN_TEMPLATE_CATEGORIES,
      templates,
    })
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates
router.post('/', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const created = await createSignTemplate({
      lawFirmId: gated.access.lawFirmId,
      createdById: gated.access.userId,
      name: req.body?.name,
      category: req.body?.category,
      description: req.body?.description,
      documentType: req.body?.documentType,
      language: req.body?.language,
      isDefault: Boolean(req.body?.isDefault),
    })
    res.status(201).json(created)
  } catch (err) {
    respondSignError(res, err)
  }
})

// GET /v1/sign/templates/:id
router.get('/:id', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateRead(req, res)
    if (!gated) return
    const template = await getSignTemplate(req.params.id, gated.access.lawFirmId)
    res.json(template)
  } catch (err) {
    respondSignError(res, err)
  }
})

// PATCH /v1/sign/templates/:id
router.patch('/:id', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const updated = await updateSignTemplateMeta({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
      name: req.body?.name,
      category: req.body?.category,
      description: req.body?.description,
      documentType: req.body?.documentType,
      language: req.body?.language,
      isDefault: req.body?.isDefault,
    })
    res.json(updated)
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates/:id/versions — create a new draft version from published
router.post('/:id/versions', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const version = await ensureDraftVersion({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
    })
    res.status(201).json(version)
  } catch (err) {
    respondSignError(res, err)
  }
})

// GET /v1/sign/templates/:id/versions
router.get('/:id/versions', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateRead(req, res)
    if (!gated) return
    const versions = await listSignTemplateVersions(req.params.id, gated.access.lawFirmId)
    res.json({ versions })
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates/:id/publish
router.post('/:id/publish', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const published = await publishSignTemplateVersion({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
      versionId: req.body?.versionId || null,
    })
    res.json(published)
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates/:id/duplicate
router.post('/:id/duplicate', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const copy = await duplicateSignTemplate({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
      name: req.body?.name,
    })
    res.status(201).json(copy)
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates/:id/archive
router.post('/:id/archive', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const archived = await archiveSignTemplate({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
    })
    res.json(archived)
  } catch (err) {
    respondSignError(res, err)
  }
})

// POST /v1/sign/templates/:id/upload — PDF upload into draft version (quarantine → validate)
router.post('/:id/upload', authMiddleware as any, (req: any, res: Response) => {
  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) return respondSignError(res, uploadErr)
    try {
      const gated = await gateWrite(req, res)
      if (!gated) return
      if (!req.file?.buffer) return res.status(400).json({ error: 'A PDF file is required' })
      const result = await uploadSignTemplatePdf({
        templateId: req.params.id,
        lawFirmId: gated.access.lawFirmId,
        actorId: gated.access.userId,
        originalName: req.file.originalname || 'template.pdf',
        bytes: req.file.buffer,
      })
      res.status(201).json(result)
    } catch (err) {
      respondSignError(res, err)
    }
  })
})

// GET /v1/sign/templates/:id/fields — load fields for draft (or ?versionId=)
router.get('/:id/fields', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateRead(req, res)
    if (!gated) return
    const result = await listSignTemplateFields({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      versionId: typeof req.query.versionId === 'string' ? req.query.versionId : null,
    })
    res.json({
      ...result,
      fieldTypes: SIGN_FIELD_TYPES,
      recipientRoles: SIGN_RECIPIENT_ROLES,
    })
  } catch (err) {
    respondSignError(res, err)
  }
})

// PUT /v1/sign/templates/:id/fields — save field placements on the draft version
router.put('/:id/fields', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateWrite(req, res)
    if (!gated) return
    const result = await saveSignTemplateFields({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      actorId: gated.access.userId,
      fields: req.body?.fields,
      versionId: req.body?.versionId || null,
    })
    res.json(result)
  } catch (err) {
    respondSignError(res, err)
  }
})

// GET /v1/sign/templates/:id/documents/:documentId — authorized download (no public S3 URL)
router.get('/:id/documents/:documentId', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const gated = await gateRead(req, res)
    if (!gated) return
    const doc = await resolveSignTemplateDocumentPath({
      templateId: req.params.id,
      lawFirmId: gated.access.lawFirmId,
      documentId: req.params.documentId,
    })
    if (!fs.existsSync(doc.filePath)) {
      return res.status(404).json({ error: 'Document file missing' })
    }
    res.setHeader('Content-Type', doc.fileMime || 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${path.basename(doc.fileName || 'template.pdf')}"`)
    fs.createReadStream(doc.filePath).pipe(res)
  } catch (err) {
    respondSignError(res, err)
  }
})

export default router
