import { Router } from 'express'
import { authMiddleware, optionalAuthMiddleware } from '../lib/auth'
import { enforceAssessmentReadAccess } from '../lib/assessment-access'
import { logger } from '../lib/logger'
import { z } from 'zod'
import multer, { type FileFilterCallback } from 'multer'
import path from 'path'
import fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import sharp from 'sharp'
import exifr from 'exifr'
import { spawn } from 'child_process'
import { analyzeCaseWithChatGPT, CaseAnalysisRequest } from '../services/chatgpt'
import { runCaseRecalculation } from '../lib/case-recalculation'
import { getClientConsentCompliance, isGuestCaseUserEmail } from '../lib/client-consent-guard'
import { ENV } from '../env'
import { prisma } from '../lib/prisma'
import { recordCaseChange } from '../lib/data-authority'
import {
  analyzeTextFileRelevance,
  extractDataFromBuffer,
  processEvidenceFileForExtraction,
  shouldAutoProcessEvidence,
  textDocumentMime,
} from '../lib/evidence-processing'
import { scheduleCoachTaskSync } from '../lib/case-coach-task-sync'
import { analyzeImageRelevance, analyzePdfRelevance, analyzeVideoRelevance, type VisionRelevanceResult } from '../lib/evidence-vision'
import { evidenceCategoriesForListing, syncPlaintiffDocumentRequestStatuses } from '../lib/document-request-status'
import { recordAssistanceDocumentSubmission } from '../lib/assistance-document-intake'
import { ensureCaseOwnerUserId } from '../lib/case-owner'
import { uploadLimiter } from '../lib/rate-limits'
import { persistUploadedFiles, replicateUploads } from '../lib/object-storage'
import { isAcceptedUpload } from '../lib/upload-filter'

const router = Router()

// In-memory upload used only for the lightweight relevance pre-check (no persistence).
const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
})

/** Remove a file multer already wrote when the request is rejected afterwards. */
function discardUploadedFile(file: { path?: string } | undefined): void {
  if (!file?.path) return
  try {
    fs.unlinkSync(file.path)
  } catch (error) {
    logger.warn('Failed to remove rejected upload', { path: file.path, error })
  }
}

function discardUploadedFiles(files: Array<{ path?: string }> | undefined): void {
  for (const file of files ?? []) discardUploadedFile(file)
}

async function resolveUploadUserId(userId: string | null, assessmentId?: string) {
  if (userId) return userId
  if (!assessmentId) return null
  return ensureCaseOwnerUserId(assessmentId)
}

export async function runAnalysisForAssessment(assessmentId: string) {
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      include: {
        evidenceFiles: {
          include: {
            extractedData: {
              orderBy: { createdAt: 'desc' },
              take: 1
            }
          }
        }
      }
    })

    if (!assessment) return

    const facts = JSON.parse(assessment.facts)
    const evidenceData = (assessment.evidenceFiles || []).map((file: any) => ({
      id: file.id,
      filename: file.filename,
      category: file.category,
      processingStatus: file.processingStatus,
      extractedData: file.extractedData?.[0] || null
    }))

    const analysisRequest: CaseAnalysisRequest = {
      assessmentId: assessment.id,
      caseData: {
        ...facts,
        evidence: evidenceData
      }
    }

    const analysisResult = await analyzeCaseWithChatGPT(analysisRequest)
    await prisma.assessment.update({
      where: { id: assessment.id },
      data: {
        chatgptAnalysis: JSON.stringify(analysisResult),
        chatgptAnalysisDate: new Date()
      }
    })
  } catch (error: any) {
    logger.error('Failed to generate ChatGPT analysis after evidence upload', {
      error: error.message,
      assessmentId
    })
  }
}

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = path.join(process.cwd(), 'uploads', 'evidence')
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true })
    }
    cb(null, uploadDir)
  },
  filename: (req, file, cb) => {
    const uniqueName = `${uuidv4()}-${file.originalname}`
    cb(null, uniqueName)
  }
})

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb: FileFilterCallback) => {
    if (isAcceptedUpload(file)) {
      cb(null, true)
    } else {
      logger.warn('Evidence upload rejected by file filter', {
        originalname: file.originalname,
        mimetype: file.mimetype,
      })
      cb(null, false)
    }
  }
})

// Extract EXIF data from images
async function extractEXIFData(filePath: string): Promise<any> {
  try {
    if (filePath.toLowerCase().match(/\.(jpg|jpeg|png|tiff|tif)$/)) {
      const exifData = await exifr.parse(filePath)
      return exifData
    }
    return null
  } catch (error: any) {
    logger.error('Failed to extract EXIF data', { error, filePath })
    return null
  }
}

// Process image for thumbnails and optimization
async function processImage(filePath: string, filename: string): Promise<string> {
  try {
    const thumbnailPath = filePath.replace(/\.[^/.]+$/, '_thumb.jpg')
    const optimizedPath = filePath.replace(/\.[^/.]+$/, '_optimized.jpg')
    
    // Create thumbnail
    await sharp(filePath)
      .resize(300, 300, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toFile(thumbnailPath)
    
    // Create optimized version
    await sharp(filePath)
      .resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toFile(optimizedPath)
    
    return thumbnailPath
  } catch (error) {
    logger.error('Failed to process image', { error, filePath })
    return filePath
  }
}

// OCR processing using Tesseract - with error handling
async function performOCR(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const tesseract = spawn('tesseract', [filePath, 'stdout', '-l', 'eng'])
      let output = ''
      
      tesseract.stdout.on('data', (data) => {
        output += data.toString()
      })
      
      tesseract.stderr.on('data', (data) => {
        logger.warn('Tesseract stderr', { error: data.toString() })
      })
      
      tesseract.on('close', (code) => {
        if (code === 0) {
          resolve(output.trim())
        } else {
          logger.warn(`Tesseract exited with code ${code}, returning empty OCR result`)
          resolve('') // Don't fail, just return empty string
        }
      })
      
      tesseract.on('error', (error) => {
        logger.warn('Tesseract not available or failed', { error: error.message })
        resolve('') // Don't fail, just return empty string
      })
    } catch (error: any) {
      logger.warn('OCR processing failed, returning empty result', { error: error.message })
      resolve('') // Don't fail, just return empty string
    }
  })
}

// NLP processing for extracted text
async function processExtractedData(ocrText: string): Promise<any> {
  try {
    // Extract monetary amounts
    const moneyRegex = /\$[\d,]+\.?\d*/g
    const dollarAmounts = ocrText.match(moneyRegex) || []
    
    // Extract dates
    const dateRegex = /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g
    const dates = ocrText.match(dateRegex) || []
    
    // Extract ICD codes (basic pattern)
    const icdRegex = /\b[A-Z]\d{2}(?:\.\d+)?\b/g
    const icdCodes = ocrText.match(icdRegex) || []
    
    // Extract CPT codes (basic pattern)
    const cptRegex = /\b\d{5}(?:\.\d+)?\b/g
    const cptCodes = ocrText.match(cptRegex) || []
    
    // Calculate total amount
    const totalAmount = dollarAmounts.reduce((sum, amount) => {
      const num = parseFloat(amount.replace(/[$,]/g, ''))
      return sum + (isNaN(num) ? 0 : num)
    }, 0)
    
    return {
      dollarAmounts,
      totalAmount,
      dates,
      icdCodes,
      cptCodes,
      confidence: 0.8, // Placeholder confidence score
      keywords: ocrText.toLowerCase().split(/\s+/).filter(word => 
        word.length > 3 && !['the', 'and', 'for', 'with', 'this', 'that'].includes(word)
      ).slice(0, 20)
    }
  } catch (error) {
    logger.error('Failed to process extracted data', { error })
    return {}
  }
}

function determineDataType(category: string, mimetype: string) {
  if (mimetype.startsWith('image/') || mimetype.startsWith('video/')) {
    return 'unstructured'
  }
  if (['medical_records', 'police_report', 'bills'].includes(category)) {
    return 'structured'
  }
  return 'unstructured'
}

function classifyEvidence(filename: string, category: string, ocrText: string) {
  const haystack = `${filename} ${category} ${ocrText}`.toLowerCase()
  if (haystack.includes('police') || haystack.includes('incident report')) return 'police_report'
  if (haystack.includes('invoice') || haystack.includes('bill') || haystack.includes('statement')) return 'bills'
  if (haystack.includes('mri') || haystack.includes('x-ray') || haystack.includes('diagnosis')) return 'medical_records'
  if (haystack.includes('photo') || haystack.includes('image')) return 'photos'
  if (haystack.includes('email') || haystack.includes('correspondence')) return 'correspondence'
  return category || 'other'
}

function summarizeText(ocrText: string) {
  const text = ocrText.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const sentences = text.split(/[.!?]\s+/).filter(Boolean)
  return sentences.slice(0, 2).join('. ').slice(0, 500)
}

function buildHighlights(extractedData: any, ocrText: string) {
  const highlights: string[] = []
  if (extractedData?.dollarAmounts?.length) {
    highlights.push(`Amounts: ${(extractedData.dollarAmounts as string[]).slice(0, 3).join(', ')}`)
  }
  if (extractedData?.dates?.length) {
    highlights.push(`Dates: ${(extractedData.dates as string[]).slice(0, 3).join(', ')}`)
  }
  if (extractedData?.icdCodes?.length) {
    highlights.push(`ICD: ${(extractedData.icdCodes as string[]).slice(0, 3).join(', ')}`)
  }
  if (extractedData?.cptCodes?.length) {
    highlights.push(`CPT: ${(extractedData.cptCodes as string[]).slice(0, 3).join(', ')}`)
  }
  if (!highlights.length && ocrText) {
    highlights.push(ocrText.split(/\s+/).slice(0, 15).join(' '))
  }
  return highlights
}

// Lightweight image relevance pre-check (no persistence). Used during intake before an
// assessment exists, so the UI can warn about obviously off-topic photos immediately.
router.post('/vision-precheck', uploadLimiter, optionalAuthMiddleware, memoryUpload.single('file'), async (req: any, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' })
    }
    const category = (req.body?.category as string) || 'other'
    const mimetype: string = req.file.mimetype || ''
    const buffer: Buffer = req.file.buffer
    const filename: string = req.file.originalname || ''
    const looksLikeImage = mimetype.startsWith('image/')
    // PDFs report application/pdf, or arrive as octet-stream with a %PDF header / .pdf name.
    const isPdf =
      mimetype === 'application/pdf' ||
      /\.pdf$/i.test(filename) ||
      (buffer && buffer.length > 4 && buffer.subarray(0, 5).toString('latin1') === '%PDF-')

    if (isPdf) {
      const vision = await analyzePdfRelevance({ category, buffer })
      return res.status(200).json({ vision })
    }

    if (textDocumentMime(mimetype, filename)) {
      const vision = await analyzeTextFileRelevance({ category, buffer, mimetype, originalName: filename })
      return res.status(200).json({ vision })
    }

    // Browsers often send picked images with an empty/octet-stream type; allow those
    // through and let sharp validate. Only skip clearly non-image types (video, etc.).
    const genericType = !mimetype || mimetype === 'application/octet-stream'
    if (!looksLikeImage && !genericType) {
      return res.status(200).json({ vision: { status: 'skipped', reason: 'not_an_image' } })
    }
    const vision = await analyzeImageRelevance({
      category,
      buffer,
      // Pass mimetype only when it's a real image type, otherwise let sharp decide.
      mimetype: looksLikeImage ? mimetype : undefined,
    })
    return res.status(200).json({ vision })
  } catch (error: any) {
    logger.error('Vision pre-check failed', { error: error?.message })
    return res.status(200).json({ vision: { status: 'error', reason: 'precheck_failed' } })
  }
})

/**
 * Ephemeral document extraction for intake previews. OCRs the uploaded file in memory
 * and returns parsed dollar amounts without persisting anything (mirrors vision-precheck).
 */
router.post('/extract-precheck', uploadLimiter, optionalAuthMiddleware, memoryUpload.single('file'), async (req: any, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' })
    }
    const category = (req.body?.category as string) || 'bills'
    const result = await extractDataFromBuffer(
      req.file.buffer,
      req.file.mimetype || '',
      category,
      req.file.originalname || 'document',
    )
    return res.status(200).json({ extraction: { status: 'ok', ...result } })
  } catch (error: any) {
    logger.error('Document extract pre-check failed', { error: error?.message })
    return res.status(200).json({ extraction: { status: 'error' } })
  }
})

/**
 * Upload evidence onto a case.
 *
 * This ran with no auth middleware at all (annotated "temporarily disable auth
 * for testing"), which had two consequences: `req.user` was always undefined so
 * the consent and email-verification gates below could never fire for a signed-in
 * uploader, and anyone holding an assessment id could attach files to a stranger's
 * case. `optionalAuthMiddleware` restores the identity, and the shared read guard
 * decides who may touch the case — anonymous intake still works because a case
 * with no owner (or a guest-shadow owner) is reachable by id by design.
 *
 * The check has to run after multer, since `assessmentId` arrives in the
 * multipart body, so a rejected upload deletes the file multer already wrote.
 */
router.post('/upload', uploadLimiter, optionalAuthMiddleware, upload.single('file'), replicateUploads, async (req: any, res) => {
  try {
    logger.info('Upload request received', { 
      hasFile: !!req.file, 
      fileSize: req.file?.size,
      mimetype: req.file?.mimetype,
      userId: req.user?.id 
    })

    if (!req.file) {
      logger.warn('No file uploaded')
      return res.status(400).json({
        error: 'No file received. If you selected a file, its format may be unsupported. Please use a JPG, PNG, HEIC, PDF, or common document file.',
      })
    }

    let userId = req.user?.id || null
    const {
      assessmentId,
      category,
      subcategory,
      description,
      uploadMethod,
      captureDate,
      location,
      provenanceSource,
      provenanceNotes,
      provenanceActor,
      provenanceDate,
      tags,
      relevanceScore
    } = req.body

    if (assessmentId) {
      const allowed = await enforceAssessmentReadAccess({
        assessmentId: String(assessmentId),
        user: req.user,
        res,
        route: 'evidence.upload',
        access: 'write',
      })
      if (!allowed) {
        discardUploadedFile(req.file)
        return
      }
    } else if (!userId) {
      discardUploadedFile(req.file)
      return res.status(401).json({ error: 'Sign in or attach this upload to an assessment.' })
    }

    userId = await resolveUploadUserId(userId, assessmentId)

    if (!userId) {
      return res.status(400).json({ error: 'Missing user. Please sign in or attach to an assessment.' })
    }

    const uploadUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    })
    if (uploadUser && !isGuestCaseUserEmail(uploadUser.email)) {
      const { ok, missing, outdated } = await getClientConsentCompliance(userId)
      if (!ok) {
        return res.status(403).json({
          error: 'Required legal consents must be accepted for the current document versions.',
          code: 'REQUIRED_CONSENTS_INCOMPLETE',
          missingConsents: [...new Set([...missing, ...outdated])],
        })
      }
      if (ENV.REQUIRE_EMAIL_VERIFICATION && !uploadUser.emailVerified) {
        return res.status(403).json({
          error: 'Please verify your email address to upload evidence.',
          code: 'EMAIL_VERIFICATION_REQUIRED',
        })
      }
    }

    logger.info('Processing file', { 
      userId,
      assessmentId, 
      category, 
      originalName: req.file.originalname,
      filename: req.file.filename,
      path: req.file.path
    })

    // Extract EXIF data for images
    let exifData = null
    try {
      exifData = await extractEXIFData(req.file.path)
    } catch (exifError) {
      logger.warn('Failed to extract EXIF data', { error: exifError })
    }
    
    // Process images (create thumbnails, optimize)
    let thumbnailPath = req.file.path
    if (req.file.mimetype.startsWith('image/')) {
      try {
        thumbnailPath = await processImage(req.file.path, req.file.filename)
      } catch (imageError) {
        logger.warn('Failed to process image', { error: imageError })
        // Continue without thumbnail
      }
    }

    // Validate content relevance (AWS Rekognition for images, Textract text match
    // for PDFs). Non-blocking: a poor verdict only attaches a warning + flags the
    // file, it never rejects.
    let visionResult: VisionRelevanceResult | null = null
    const looksLikePdf =
      req.file.mimetype === 'application/pdf' || /\.pdf$/i.test(req.file.originalname || '')
    const looksLikeVideo =
      req.file.mimetype.startsWith('video/') || /\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(req.file.originalname || '')
    if (req.file.mimetype.startsWith('image/')) {
      try {
        visionResult = await analyzeImageRelevance({
          category: category || 'other',
          filePath: req.file.path,
          mimetype: req.file.mimetype,
        })
      } catch (visionError) {
        logger.warn('Image relevance check failed', { error: visionError })
      }
    } else if (looksLikePdf) {
      try {
        visionResult = await analyzePdfRelevance({
          category: category || 'other',
          buffer: fs.readFileSync(req.file.path),
        })
      } catch (visionError) {
        logger.warn('PDF relevance check failed', { error: visionError })
      }
    } else if (textDocumentMime(req.file.mimetype, req.file.originalname || '')) {
      try {
        visionResult = await analyzeTextFileRelevance({
          category: category || 'other',
          buffer: fs.readFileSync(req.file.path),
          mimetype: req.file.mimetype,
          originalName: req.file.originalname || '',
        })
      } catch (visionError) {
        logger.warn('Text document relevance check failed', { error: visionError })
      }
    } else if (looksLikeVideo) {
      try {
        visionResult = await analyzeVideoRelevance({
          category: category || 'video',
          filePath: req.file.path,
        })
      } catch (visionError) {
        logger.warn('Video relevance check failed', { error: visionError })
      }
    }

    const dataType = determineDataType(category || 'other', req.file.mimetype)
    const normalizedTags = typeof tags === 'string' && tags.length
      ? tags.split(',').map((t: string) => t.trim()).filter(Boolean)
      : Array.isArray(tags)
        ? tags
        : []

    // Create evidence file record
    const evidenceFile = await prisma.evidenceFile.create({
      data: {
        userId,
        assessmentId: assessmentId || null,
        originalName: req.file.originalname,
        filename: req.file.filename,
        mimetype: req.file.mimetype,
        size: req.file.size,
        filePath: req.file.path,
        fileUrl: `/uploads/evidence/${req.file.filename}`,
        category: category || 'other',
        subcategory: subcategory || null,
        description: description || null,
        dataType,
        tags: normalizedTags.length ? JSON.stringify(normalizedTags) : null,
        relevanceScore: visionResult ? visionResult.score : (relevanceScore ? Number(relevanceScore) : 0),
        visionLabels: visionResult ? JSON.stringify(visionResult) : null,
        uploadMethod: uploadMethod || 'drag_drop',
        captureDate: captureDate ? new Date(captureDate) : null,
        location: location || null,
        exifData: exifData ? JSON.stringify(exifData) : null,
        processingStatus: 'pending',
        isHIPAA: category === 'medical_records',
        accessLevel: 'private',
        provenanceSource: provenanceSource || null,
        provenanceNotes: provenanceNotes || null,
        provenanceActor: provenanceActor || null,
        provenanceDate: provenanceDate ? new Date(provenanceDate) : null
      }
    })

    if (assessmentId) {
      void recordCaseChange({
        assessmentId,
        source: 'web',
        action: 'evidence_added',
        entityType: 'evidence',
        entityId: evidenceFile.id,
        summary: `Evidence added: ${req.file.originalname} (${category || 'other'})`,
        actor: { type: 'user', id: userId ?? null },
      })
    }

    // Queue processing job
    await prisma.evidenceProcessingJob.create({
      data: {
        evidenceFileId: evidenceFile.id,
        jobType: 'full_processing',
        status: 'queued',
        priority: 5
      }
    })

    if (shouldAutoProcessEvidence(evidenceFile.category, evidenceFile.mimetype)) {
      void processEvidenceFileForExtraction(evidenceFile.id).catch((processingError) => {
        logger.error('Automatic evidence processing failed', {
          error: processingError,
          evidenceFileId: evidenceFile.id,
        })
      })
    }

    // Log access
    await prisma.evidenceAccessLog.create({
      data: {
        evidenceFileId: evidenceFile.id,
        accessedBy: userId,
        accessType: 'upload',
        ipAddress: req.ip,
        userAgent: req.get('User-Agent'),
        purpose: 'File upload'
      }
    })

    logger.info('File uploaded successfully', { 
      evidenceFileId: evidenceFile.id, 
      originalName: evidenceFile.originalName,
      userId 
    })
    if (assessmentId) {
      void runAnalysisForAssessment(assessmentId)
      // Advance any attorney "Request from client" document request this upload
      // fulfills so it no longer shows as pending on the attorney side (CP-330).
      void syncPlaintiffDocumentRequestStatuses(assessmentId)
      // Same for a specialist's request: move the case off "Document Requested"
      // and put the upload on the workbench timeline.
      void recordAssistanceDocumentSubmission({
        assessmentId,
        files: [{ originalName: evidenceFile.originalName, category: evidenceFile.category }],
      })
      await scheduleCoachTaskSync(assessmentId, 'document_upload')
    }
    res.status(201).json({ ...evidenceFile, vision: visionResult })
  } catch (error: any) {
    logger.error('Failed to upload evidence file', { 
      error: error.message, 
      stack: error.stack,
      userId: req.user?.id,
      filename: req.file?.originalname 
    })
    res.status(500).json({ 
      error: 'Failed to upload evidence file',
      details: error.message 
    })
  }
})

// Upload multiple files
router.post('/upload-multiple', uploadLimiter, optionalAuthMiddleware, upload.array('files', 10), async (req: any, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? []
  const completedPaths = new Set<string>()
  try {
    if (files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' })
    }

    let userId = req.user?.id || null
    const { assessmentId, category, subcategory, description, tags, relevanceScore, provenanceSource, provenanceNotes, provenanceActor, provenanceDate } = req.body

    // Multer must parse the multipart body before assessmentId is available.
    // Authorize immediately afterwards, before resolving/creating an owner,
    // copying bytes to durable storage, or processing any file.
    if (assessmentId) {
      const allowed = await enforceAssessmentReadAccess({
        assessmentId: String(assessmentId),
        user: req.user,
        res,
        route: 'evidence.upload-multiple',
        access: 'write',
      })
      if (!allowed) {
        discardUploadedFiles(files)
        return
      }
    } else if (!userId) {
      discardUploadedFiles(files)
      return res.status(401).json({ error: 'Sign in or attach this upload to an assessment.' })
    }

    userId = await resolveUploadUserId(userId, assessmentId)
    if (!userId) {
      discardUploadedFiles(files)
      return res.status(400).json({ error: 'Missing user. Please sign in or attach to an assessment.' })
    }

    const multiUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    })
    if (multiUser && !isGuestCaseUserEmail(multiUser.email)) {
      const { ok, missing, outdated } = await getClientConsentCompliance(userId)
      if (!ok) {
        discardUploadedFiles(files)
        return res.status(403).json({
          error: 'Required legal consents must be accepted for the current document versions.',
          code: 'REQUIRED_CONSENTS_INCOMPLETE',
          missingConsents: [...new Set([...missing, ...outdated])],
        })
      }
      if (ENV.REQUIRE_EMAIL_VERIFICATION && !multiUser.emailVerified) {
        discardUploadedFiles(files)
        return res.status(403).json({
          error: 'Please verify your email address to upload evidence.',
          code: 'EMAIL_VERIFICATION_REQUIRED',
        })
      }
    }

    try {
      await persistUploadedFiles(files)
    } catch (storageError) {
      discardUploadedFiles(files)
      logger.error('Rejecting batch upload that could not be stored durably', { error: storageError })
      return res.status(503).json({
        error: 'Upload storage is unavailable. Please try again.',
        code: 'STORAGE_UNAVAILABLE',
      })
    }

    const results = []

    for (const file of files) {
      try {
        // Extract EXIF data
        const exifData = await extractEXIFData(file.path)
        
        // Process images
        let thumbnailPath = file.path
        if (file.mimetype.startsWith('image/')) {
          thumbnailPath = await processImage(file.path, file.filename)
        }

        let visionResult: VisionRelevanceResult | null = null
        const looksLikePdf =
          file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname || '')
        const looksLikeVideo =
          file.mimetype.startsWith('video/') || /\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(file.originalname || '')
        if (file.mimetype.startsWith('image/')) {
          try {
            visionResult = await analyzeImageRelevance({
              category: category || 'other',
              filePath: file.path,
              mimetype: file.mimetype,
            })
          } catch (visionError) {
            logger.warn('Image relevance check failed (batch)', { error: visionError, filename: file.originalname })
          }
        } else if (looksLikePdf) {
          try {
            visionResult = await analyzePdfRelevance({
              category: category || 'other',
              buffer: fs.readFileSync(file.path),
            })
          } catch (visionError) {
            logger.warn('PDF relevance check failed (batch)', { error: visionError, filename: file.originalname })
          }
        } else if (textDocumentMime(file.mimetype, file.originalname || '')) {
          try {
            visionResult = await analyzeTextFileRelevance({
              category: category || 'other',
              buffer: fs.readFileSync(file.path),
              mimetype: file.mimetype,
              originalName: file.originalname || '',
            })
          } catch (visionError) {
            logger.warn('Text document relevance check failed (batch)', { error: visionError, filename: file.originalname })
          }
        } else if (looksLikeVideo) {
          try {
            visionResult = await analyzeVideoRelevance({
              category: category || 'video',
              filePath: file.path,
            })
          } catch (visionError) {
            logger.warn('Video relevance check failed (batch)', { error: visionError, filename: file.originalname })
          }
        }

        const dataType = determineDataType(category || 'other', file.mimetype)
        const normalizedTags = typeof tags === 'string' && tags.length
          ? tags.split(',').map((t: string) => t.trim()).filter(Boolean)
          : Array.isArray(tags)
            ? tags
            : []

        // Create evidence file record
        const evidenceFile = await prisma.evidenceFile.create({
          data: {
            userId,
            assessmentId: assessmentId || null,
            originalName: file.originalname,
            filename: file.filename,
            mimetype: file.mimetype,
            size: file.size,
            filePath: file.path,
            fileUrl: `/uploads/evidence/${file.filename}`,
            category: category || 'other',
            subcategory: subcategory || null,
            description: description || null,
            dataType,
            tags: normalizedTags.length ? JSON.stringify(normalizedTags) : null,
            relevanceScore: visionResult ? visionResult.score : (relevanceScore ? Number(relevanceScore) : 0),
            visionLabels: visionResult ? JSON.stringify(visionResult) : null,
            uploadMethod: 'drag_drop',
            exifData: exifData ? JSON.stringify(exifData) : null,
            processingStatus: 'pending',
            isHIPAA: category === 'medical_records',
            accessLevel: 'private',
            provenanceSource: provenanceSource || null,
            provenanceNotes: provenanceNotes || null,
            provenanceActor: provenanceActor || null,
            provenanceDate: provenanceDate ? new Date(provenanceDate) : null
          }
        })

        // Queue processing job
        await prisma.evidenceProcessingJob.create({
          data: {
            evidenceFileId: evidenceFile.id,
            jobType: 'full_processing',
            status: 'queued',
            priority: 5
          }
        })

        if (shouldAutoProcessEvidence(evidenceFile.category, evidenceFile.mimetype)) {
          void processEvidenceFileForExtraction(evidenceFile.id).catch((processingError) => {
            logger.error('Automatic evidence processing failed', {
              error: processingError,
              evidenceFileId: evidenceFile.id,
            })
          })
        }

        results.push({ ...evidenceFile, vision: visionResult })
        completedPaths.add(file.path)
      } catch (fileError) {
        logger.error('Failed to process file in batch upload', { error: fileError, filename: file.originalname })
        discardUploadedFile(file)
        results.push({ error: `Failed to process ${file.originalname}` })
      }
    }

    if (assessmentId && completedPaths.size > 0) {
      void runAnalysisForAssessment(assessmentId)
      // Persist admission before responding. Re-admit after a successful
      // recalculation so the worker also sees evidence merged into case facts.
      await scheduleCoachTaskSync(assessmentId, 'document_upload')
      void runCaseRecalculation(assessmentId, 'document_upload').then(async (result) => {
        if (result) await scheduleCoachTaskSync(assessmentId, 'document_upload')
      }).catch(() => undefined)
      // Advance any attorney "Request from client" document requests this batch
      // fulfills so they no longer show as pending on the attorney side (CP-330).
      void syncPlaintiffDocumentRequestStatuses(assessmentId)
      // One timeline entry for the batch rather than one per file, so a claimant
      // sending six photos does not bury the rest of the case history.
      void recordAssistanceDocumentSubmission({
        assessmentId,
        files: results
          .filter((file: any) => file && !file.error)
          .map((file: any) => ({ originalName: file.originalName, category: file.category })),
      })
    }
    res.status(201).json({ files: results, count: results.length })
  } catch (error) {
    logger.error('Failed to upload multiple evidence files', { error })
    discardUploadedFiles(files.filter((file) => !completedPaths.has(file.path)))
    res.status(500).json({ error: 'Failed to upload evidence files' })
  }
})

// Get evidence files for user/assessment
router.get('/', optionalAuthMiddleware, async (req: any, res) => {
  try {
    const { assessmentId, category, processingStatus, query } = req.query

    // Listing by assessment previously needed no authentication at all, which
    // exposed file names and OCR-derived medical summaries to anyone with the id.
    // The shared guard makes the case itself the unit of authorization: once the
    // caller may read the case they see all of its files, including the ones a
    // guest uploaded before the account existed.
    const where: any = {}
    if (assessmentId) {
      const allowed = await enforceAssessmentReadAccess({
        assessmentId: String(assessmentId),
        user: req.user,
        res,
        route: 'evidence.list',
      })
      if (!allowed) return
      where.assessmentId = String(assessmentId)
    } else if (req.user?.id) {
      where.userId = req.user.id
    } else {
      return res.status(401).json({ error: 'Unauthorized' })
    }
    if (category) where.category = { in: evidenceCategoriesForListing(String(category)) }
    if (processingStatus) where.processingStatus = processingStatus
    if (query) {
      where.OR = [
        { originalName: { contains: String(query), mode: 'insensitive' } },
        { description: { contains: String(query), mode: 'insensitive' } },
        { ocrText: { contains: String(query), mode: 'insensitive' } },
        { aiSummary: { contains: String(query), mode: 'insensitive' } }
      ]
    }

    // Each row drags along extracted data, a job and up to five annotations, so an
    // uncapped case could return a very large payload. Newest-first with a ceiling
    // keeps the response bounded; the shape stays an array for existing callers.
    const requestedLimit = Number(req.query.limit)
    const take = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 500)
      : 200

    const evidenceFiles = await prisma.evidenceFile.findMany({
      where,
      include: {
        extractedData: true,
        processingJobs: {
          orderBy: { createdAt: 'desc' },
          take: 1
        },
        annotations: {
          orderBy: { createdAt: 'desc' },
          take: 5
        }
      },
      orderBy: { createdAt: 'desc' },
      take
    })

    res.json(evidenceFiles)
  } catch (error) {
    logger.error('Failed to fetch evidence files', { error })
    res.status(500).json({ error: 'Failed to fetch evidence files' })
  }
})

// Get single evidence file
router.get('/:fileId', authMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const userId = req.user.id

    const evidenceFile = await prisma.evidenceFile.findFirst({
      where: { id: fileId, userId },
      include: {
        extractedData: true,
        processingJobs: true,
        accessLogs: {
          orderBy: { createdAt: 'desc' },
          take: 10
        },
        annotations: {
          orderBy: { createdAt: 'desc' },
          take: 20
        }
      }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    // Log access
    await prisma.evidenceAccessLog.create({
      data: {
        evidenceFileId: fileId,
        accessedBy: userId,
        accessType: 'view',
        ipAddress: req.ip,
        userAgent: req.get('User-Agent'),
        purpose: 'View evidence file'
      }
    })

    res.json(evidenceFile)
  } catch (error) {
    logger.error('Failed to fetch evidence file', { error })
    res.status(500).json({ error: 'Failed to fetch evidence file' })
  }
})

/**
 * Whether a caller without an account may change a guest-case file. The file id
 * is not a credential: it has to belong to a case whose claim token the caller
 * holds. Sends the refusal itself when the case check fails.
 */
async function guestMayChangeFile(
  file: { assessmentId: string | null; user: { email: string } | null },
  req: any,
  res: any,
  route: string,
): Promise<boolean> {
  if (!file.assessmentId || !isGuestCaseUserEmail(file.user?.email || '')) return false
  return enforceAssessmentReadAccess({ assessmentId: file.assessmentId, user: null, res, route, access: 'write' })
}

// Process evidence file (OCR, NLP)
router.post('/:fileId/process', uploadLimiter, optionalAuthMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const authedUserId = req.user?.id || null

    const evidenceFile = await prisma.evidenceFile.findUnique({
      where: { id: fileId },
      select: { id: true, userId: true, assessmentId: true, user: { select: { email: true } } }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    // Access control: authenticated users may only process their own files.
    // Guests finishing the intake flow need the claim token for the file's
    // case, the same credential the upload endpoint asks for.
    const isOwner = !!authedUserId && evidenceFile.userId === authedUserId
    if (!isOwner) {
      if (authedUserId || !(await guestMayChangeFile(evidenceFile, req, res, 'evidence.process'))) {
        if (!res.headersSent) res.status(404).json({ error: 'Evidence file not found' })
        return
      }
    }

    try {
      const extractedData = await processEvidenceFileForExtraction(fileId)
      res.json({ message: 'Processing completed', extractedData })
    } catch (processingError) {
      logger.error('Failed to process evidence file', { error: processingError })
      res.status(500).json({ error: 'Processing failed' })
    }
  } catch (error) {
    logger.error('Failed to process evidence file', { error })
    res.status(500).json({ error: 'Failed to process evidence file' })
  }
})

// Update evidence file metadata
// Nullable+optional on the string fields: the edit modal is populated from the
// stored record, whose unset columns are `null`, and sends those values back on
// save. Plain `.optional()` rejects `null`, which surfaced as a 500 "Failed to
// update evidence file" whenever any of these fields was empty (#30).
const UpdateEvidenceFileSchema = z.object({
  category: z.string().optional(),
  subcategory: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  accessLevel: z.enum(['private', 'attorney', 'shared']).optional(),
  isVerified: z.boolean().optional(),
  tags: z.union([z.string(), z.array(z.string())]).nullable().optional(),
  // Relevance is a 0–1 score; clamp so a negative or out-of-range value can't be
  // persisted even if the client bypasses the input controls (#210).
  relevanceScore: z.number().transform((value) => Math.min(1, Math.max(0, value))).optional(),
  provenanceSource: z.string().nullable().optional(),
  provenanceNotes: z.string().nullable().optional(),
  provenanceActor: z.string().nullable().optional(),
  provenanceDate: z.string().nullable().optional()
})

router.put('/:fileId', authMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const userId = req.user.id
    const validatedData = UpdateEvidenceFileSchema.parse(req.body)
    const normalizedTags = typeof validatedData.tags === 'string'
      ? validatedData.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : Array.isArray(validatedData.tags)
        ? validatedData.tags
        : []

    const evidenceFile = await prisma.evidenceFile.findFirst({
      where: { id: fileId, userId }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    const updatedFile = await prisma.evidenceFile.update({
      where: { id: fileId },
      data: {
        ...validatedData,
        tags: normalizedTags.length ? JSON.stringify(normalizedTags) : validatedData.tags === undefined ? undefined : null,
        provenanceDate: validatedData.provenanceDate ? new Date(validatedData.provenanceDate) : undefined
      }
    })

    await prisma.evidenceAccessLog.create({
      data: {
        evidenceFileId: fileId,
        accessedBy: userId,
        accessType: 'update',
        ipAddress: req.ip,
        userAgent: req.get('User-Agent'),
        purpose: 'Update evidence metadata'
      }
    })

    res.json(updatedFile)
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid evidence update', details: error.issues })
    }
    logger.error('Failed to update evidence file', { error })
    res.status(500).json({ error: 'Failed to update evidence file' })
  }
})

// Delete evidence file
router.delete('/:fileId', optionalAuthMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const authedUserId = req.user?.id || null

    const evidenceFile = await prisma.evidenceFile.findUnique({
      where: { id: fileId },
      include: {
        user: { select: { email: true } },
        assessment: { select: { userId: true } },
      }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    // Access control mirrors the upload/process routes (which are guest-open):
    // authenticated users may delete their own files; guests finishing the
    // intake flow may delete files owned by a guest-case user.
    const isOwner = !!authedUserId && evidenceFile.userId === authedUserId
    // Intake uploads attach to a synthetic guest-case user, so a logged-in
    // plaintiff's own file can have a different userId. Allow deletion when the
    // file belongs to an assessment the authenticated user owns (#19).
    const ownsAssessment = !!authedUserId && evidenceFile.assessment?.userId === authedUserId
    if (!isOwner && !ownsAssessment) {
      if (authedUserId || !(await guestMayChangeFile(evidenceFile, req, res, 'evidence.delete'))) {
        if (!res.headersSent) res.status(404).json({ error: 'Evidence file not found' })
        return
      }
    }

    // Delete physical file
    try {
      if (fs.existsSync(evidenceFile.filePath)) {
        fs.unlinkSync(evidenceFile.filePath)
      }
    } catch (fileError) {
      logger.error('Failed to delete physical file', { error: fileError, filePath: evidenceFile.filePath })
    }

    // Delete database record (cascade will handle related records)
    await prisma.evidenceFile.delete({
      where: { id: fileId }
    })

    // Recompute derived damages (e.g. documented medical specials) now that a
    // document was removed. Uploads already recalc; deletes did not, so the
    // Medical Specials figure went stale after removing a bill (#163).
    if (evidenceFile.assessmentId) {
      void runCaseRecalculation(evidenceFile.assessmentId, 'document_deleted')
    }

    res.json({ message: 'Evidence file deleted successfully' })
  } catch (error) {
    logger.error('Failed to delete evidence file', { error })
    res.status(500).json({ error: 'Failed to delete evidence file' })
  }
})

const EvidenceAnnotationSchema = z.object({
  content: z.string().min(1),
  anchor: z.string().optional(),
  pageNumber: z.number().optional()
})

router.get('/:fileId/annotations', authMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const userId = req.user.id

    const evidenceFile = await prisma.evidenceFile.findFirst({
      where: { id: fileId, userId }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    const annotations = await prisma.evidenceAnnotation.findMany({
      where: { evidenceFileId: fileId },
      orderBy: { createdAt: 'desc' }
    })

    res.json(annotations)
  } catch (error) {
    logger.error('Failed to fetch evidence annotations', { error })
    res.status(500).json({ error: 'Failed to fetch annotations' })
  }
})

router.post('/:fileId/annotations', authMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const userId = req.user.id
    const payload = EvidenceAnnotationSchema.parse(req.body || {})

    const evidenceFile = await prisma.evidenceFile.findFirst({
      where: { id: fileId, userId }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    const annotation = await prisma.evidenceAnnotation.create({
      data: {
        evidenceFileId: fileId,
        authorId: userId,
        content: payload.content,
        anchor: payload.anchor || null,
        pageNumber: payload.pageNumber ?? null
      }
    })

    await prisma.evidenceAccessLog.create({
      data: {
        evidenceFileId: fileId,
        accessedBy: userId,
        accessType: 'annotate',
        ipAddress: req.ip,
        userAgent: req.get('User-Agent'),
        purpose: 'Add annotation'
      }
    })

    res.status(201).json(annotation)
  } catch (error) {
    logger.error('Failed to create evidence annotation', { error })
    res.status(500).json({ error: 'Failed to create annotation' })
  }
})

// Get processing jobs
router.get('/:fileId/jobs', authMiddleware, async (req: any, res) => {
  try {
    const { fileId } = req.params
    const userId = req.user.id

    const evidenceFile = await prisma.evidenceFile.findFirst({
      where: { id: fileId, userId }
    })

    if (!evidenceFile) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    const jobs = await prisma.evidenceProcessingJob.findMany({
      where: { evidenceFileId: fileId },
      orderBy: { createdAt: 'desc' }
    })

    res.json(jobs)
  } catch (error) {
    logger.error('Failed to fetch processing jobs', { error })
    res.status(500).json({ error: 'Failed to fetch processing jobs' })
  }
})

router.get('/insights/summary', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user.id
    const { assessmentId } = req.query as { assessmentId?: string }

    const where: any = { userId }
    if (assessmentId) where.assessmentId = assessmentId

    const evidenceFiles = await prisma.evidenceFile.findMany({
      where,
      include: { extractedData: true }
    })

    if (!assessmentId) {
      const byCategory = evidenceFiles.reduce((acc: Record<string, number>, file) => {
        acc[file.category] = (acc[file.category] || 0) + 1
        return acc
      }, {})
      return res.json({
        scope: 'all',
        totalFiles: evidenceFiles.length,
        byCategory
      })
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      include: { evidenceFiles: true }
    })

    const facts = assessment?.facts ? JSON.parse(assessment.facts) : {}
    const incidentDate = facts?.incident?.date ? new Date(facts.incident.date) : null
    const categoriesPresent = new Set(evidenceFiles.map(file => file.category))
    const gaps = ['medical_records', 'police_report', 'photos', 'bills'].filter(cat => !categoriesPresent.has(cat))

    const extractedDates = evidenceFiles.flatMap(file => {
      const data = file.extractedData?.[0]
      if (!data?.dates) return []
      try {
        return JSON.parse(data.dates)
      } catch {
        return []
      }
    }).map((d: string) => new Date(d)).filter((d: Date) => !isNaN(d.getTime()))

    const contradictions: string[] = []
    if (incidentDate && extractedDates.length) {
      const earliest = extractedDates.sort((a, b) => a.getTime() - b.getTime())[0]
      const latest = extractedDates.sort((a, b) => b.getTime() - a.getTime())[0]
      if (earliest.getTime() < incidentDate.getTime() - 30 * 24 * 60 * 60 * 1000) {
        contradictions.push('Evidence dates precede reported incident date')
      }
      if (latest.getTime() > incidentDate.getTime() + 365 * 24 * 60 * 60 * 1000) {
        contradictions.push('Evidence dates extend far beyond incident date')
      }
    }

    const totalAmount = evidenceFiles.reduce((sum, file) => {
      const data = file.extractedData?.[0]
      return sum + (data?.totalAmount || 0)
    }, 0)
    const medicalCount = evidenceFiles.filter(file => file.category === 'medical_records').length
    const policeCount = evidenceFiles.filter(file => file.category === 'police_report').length
    const severityScore = Math.min(1, (medicalCount / 3) + (totalAmount / 100000))
    const liabilityScore = Math.min(1, policeCount / 2 + (categoriesPresent.has('photos') ? 0.2 : 0))

    const chronology = extractedDates
      .sort((a, b) => a.getTime() - b.getTime())
      .slice(0, 20)
      .map(date => date.toISOString().split('T')[0])

    res.json({
      scope: 'assessment',
      gaps,
      contradictions,
      severitySignals: {
        score: Number(severityScore.toFixed(2)),
        drivers: [
          `${medicalCount} medical records`,
          `$${Math.round(totalAmount).toLocaleString()} extracted amount`
        ]
      },
      liabilitySignals: {
        score: Number(liabilityScore.toFixed(2)),
        drivers: [
          `${policeCount} police reports`,
          categoriesPresent.has('photos') ? 'Photos available' : 'No photos'
        ]
      },
      medicalChronology: chronology
    })
  } catch (error) {
    logger.error('Failed to generate evidence insights', { error })
    res.status(500).json({ error: 'Failed to generate evidence insights' })
  }
})

export default router
