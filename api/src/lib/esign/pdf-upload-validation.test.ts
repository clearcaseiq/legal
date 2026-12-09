import { describe, it, expect } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { validateSignPdfUpload, SIGN_PDF_DEFAULT_LIMITS } from './pdf-upload-validation'

async function minimalPdf(pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage()
  const bytes = await doc.save()
  return Buffer.from(bytes)
}

describe('validateSignPdfUpload', () => {
  it('validates a minimal PDF', async () => {
    const buf = await minimalPdf(2)
    const result = await validateSignPdfUpload(buf, { originalName: 'retainer.pdf' })
    expect(result.status).toBe('validated')
    expect(result.pageCount).toBe(2)
    expect(result.fileMime).toBe('application/pdf')
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('rejects empty files', async () => {
    const result = await validateSignPdfUpload(Buffer.alloc(0))
    expect(result.status).toBe('rejected')
    expect(result.notes[0]).toMatch(/Empty/)
  })

  it('rejects non-PDF content', async () => {
    const result = await validateSignPdfUpload(Buffer.from('hello world'))
    expect(result.status).toBe('rejected')
    expect(result.notes.join(' ')).toMatch(/%PDF-/)
  })

  it('rejects ZIP/DOCX disguised content', async () => {
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])
    const result = await validateSignPdfUpload(zip)
    expect(result.status).toBe('rejected')
    expect(result.notes.join(' ')).toMatch(/ZIP/)
  })

  it('rejects oversized files', async () => {
    const buf = await minimalPdf(1)
    const result = await validateSignPdfUpload(buf, { limits: { maxBytes: 10 } })
    expect(result.status).toBe('rejected')
    expect(result.notes.join(' ')).toMatch(/byte limit/)
  })

  it('rejects too many pages', async () => {
    const buf = await minimalPdf(3)
    const result = await validateSignPdfUpload(buf, { limits: { maxPages: 2 } })
    expect(result.status).toBe('rejected')
    expect(result.notes.join(' ')).toMatch(/page limit/)
  })

  it('exposes default limits matching the PRS (25 MB / 100 pages)', () => {
    expect(SIGN_PDF_DEFAULT_LIMITS.maxBytes).toBe(25 * 1024 * 1024)
    expect(SIGN_PDF_DEFAULT_LIMITS.maxPages).toBe(100)
  })
})
