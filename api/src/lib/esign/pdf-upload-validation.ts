/**
 * ClearCaseIQ Sign — secure PDF upload validation (Milestone A3).
 *
 * Validates firm template uploads before they leave quarantine:
 * content-type sniffing, size/page limits, encryption detection, SHA-256.
 * Does not execute PDF JavaScript or follow external streams.
 */
import { createHash } from 'crypto'
import { PDFDocument } from 'pdf-lib'

export const SIGN_PDF_DEFAULT_LIMITS = {
  maxBytes: 25 * 1024 * 1024,
  maxPages: 100,
} as const

export type SignPdfValidationStatus = 'validated' | 'rejected' | 'quarantined'

export interface SignPdfLimits {
  maxBytes: number
  maxPages: number
}

export interface SignPdfValidationResult {
  status: SignPdfValidationStatus
  sha256: string
  pageCount: number | null
  fileMime: string
  notes: string[]
}

const PDF_MAGIC = Buffer.from('%PDF-')

function looksLikePdf(buf: Buffer): boolean {
  if (buf.length < 5) return false
  return buf.subarray(0, 5).equals(PDF_MAGIC)
}

/** Reject obvious Office/ZIP uploads mislabeled as PDF. */
function looksLikeZip(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)
}

/**
 * Heuristic: encrypted / password-protected PDFs usually declare Encrypt in the
 * trailer dictionary. pdf-lib also throws on encrypted loads.
 */
function mentionsEncrypt(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 2 * 1024 * 1024)).toString('latin1')
  return /\/Encrypt\b/.test(sample)
}

export async function validateSignPdfUpload(
  bytes: Buffer,
  opts?: { limits?: Partial<SignPdfLimits>; originalName?: string },
): Promise<SignPdfValidationResult> {
  const limits: SignPdfLimits = {
    maxBytes: opts?.limits?.maxBytes ?? SIGN_PDF_DEFAULT_LIMITS.maxBytes,
    maxPages: opts?.limits?.maxPages ?? SIGN_PDF_DEFAULT_LIMITS.maxPages,
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const notes: string[] = []

  if (!bytes.length) {
    return { status: 'rejected', sha256, pageCount: null, fileMime: 'application/octet-stream', notes: ['Empty file'] }
  }
  if (bytes.length > limits.maxBytes) {
    return {
      status: 'rejected',
      sha256,
      pageCount: null,
      fileMime: 'application/octet-stream',
      notes: [`File exceeds ${limits.maxBytes} byte limit`],
    }
  }
  if (looksLikeZip(bytes)) {
    return {
      status: 'rejected',
      sha256,
      pageCount: null,
      fileMime: 'application/zip',
      notes: ['File looks like a ZIP/DOCX archive, not a PDF'],
    }
  }
  if (!looksLikePdf(bytes)) {
    return {
      status: 'rejected',
      sha256,
      pageCount: null,
      fileMime: 'application/octet-stream',
      notes: ['File content is not a PDF (missing %PDF- header)'],
    }
  }
  if (mentionsEncrypt(bytes)) {
    return {
      status: 'rejected',
      sha256,
      pageCount: null,
      fileMime: 'application/pdf',
      notes: ['Password-protected or encrypted PDFs are not supported'],
    }
  }

  let pageCount: number | null = null
  try {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: false,
      updateMetadata: false,
    })
    pageCount = doc.getPageCount()
    if (pageCount < 1) {
      return { status: 'rejected', sha256, pageCount, fileMime: 'application/pdf', notes: ['PDF has no pages'] }
    }
    if (pageCount > limits.maxPages) {
      return {
        status: 'rejected',
        sha256,
        pageCount,
        fileMime: 'application/pdf',
        notes: [`PDF exceeds ${limits.maxPages} page limit (${pageCount} pages)`],
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    notes.push(`PDF parse failed: ${message}`)
    // Quarantine rather than hard-reject on unexpected parse failures so ops can review.
    return { status: 'quarantined', sha256, pageCount: null, fileMime: 'application/pdf', notes }
  }

  if (opts?.originalName && !/\.pdf$/i.test(opts.originalName)) {
    notes.push('Filename extension was not .pdf; content validated as PDF anyway')
  }

  return { status: 'validated', sha256, pageCount, fileMime: 'application/pdf', notes }
}
