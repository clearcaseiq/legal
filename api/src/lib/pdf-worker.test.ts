import { afterAll, describe, expect, it } from 'vitest'
import PDFDocument from 'pdfkit'
import { analyzeDocumentText, closePdfWorker, pdfDocumentRelevance, pdfPageCount, pdfPageImages, pdfPlainText, pdfText } from './pdf-worker'
import { assessDocumentText } from './evidence-vision'
import { buildHighlights, classifyEvidence, processExtractedData, summarizeText } from './evidence-processing'

function makePdf(pages: number, line: string): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 54, autoFirstPage: false, compress: false })
    const chunks: Buffer[] = []
    doc.on('data', (c: Buffer) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    for (let i = 1; i <= pages; i++) doc.addPage().fontSize(9).text(`Page ${i}. ${line.repeat(30)}`)
    doc.end()
  })
}

afterAll(() => closePdfWorker())

describe('pdf worker', () => {
  it('extracts every page of text, counts pages and renders a page', async () => {
    const pdf = await makePdf(3, 'Cervical strain after rear-end collision. ')
    const text = await pdfText(pdf)
    expect(text.total).toBe(3)
    expect(text.pages.map((p) => p.num)).toEqual([1, 2, 3])
    expect(text.text).toContain('Page 3.')
    expect(await pdfPageCount(pdf)).toBe(3)

    const images = await pdfPageImages(pdf, { scale: 0.5, partial: [2] })
    expect(images.pages).toHaveLength(1)
    expect(images.pages[0].pageNumber).toBe(2)
    expect(images.pages[0].data.subarray(1, 4).toString()).toBe('PNG')
  }, 60_000)

  it('leaves the caller’s buffer intact', async () => {
    const pdf = await makePdf(1, 'Itemized bill. ')
    const before = pdf.length
    await pdfText(pdf)
    expect(pdf.length).toBe(before)
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF')
  }, 60_000)

  it('keeps the calling thread responsive while a large PDF is parsed', async () => {
    const pdf = await makePdf(400, 'Physical therapy progress note, range of motion improving. ')
    let worstGap = 0
    let last = performance.now()
    const ticker = setInterval(() => {
      const now = performance.now()
      worstGap = Math.max(worstGap, now - last)
      last = now
    }, 10)
    const text = await pdfText(pdf)
    clearInterval(ticker)
    expect(text.total).toBe(400)
    expect(text.text).toContain('Page 400.')
    // Parsing 400 pages on this thread blocks for well over a second; on the worker, timers keep firing.
    expect(worstGap).toBeLessThan(250)
  }, 120_000)

  it('fails the work in flight and recovers when the worker process is stopped mid-parse', async () => {
    const big = await makePdf(400, 'Emergency department triage note. ')
    const inFlight = pdfText(big)
    setTimeout(() => closePdfWorker(), 50)
    await expect(inFlight).rejects.toThrow(/closed|exited/)
    const small = await makePdf(1, 'After restart. ')
    expect((await pdfText(small)).text).toContain('After restart.')
  }, 120_000)

  it('returns plain text with whitespace collapsed', async () => {
    const text = await pdfPlainText(await makePdf(2, 'Lumbar   sprain.\n\nFollow-up in two weeks. '))
    expect(text).toContain('Page 2. Lumbar sprain. Follow-up in two weeks.')
    expect(text).not.toMatch(/\s{2,}/)
  }, 60_000)

  it('judges a digital PDF’s relevance from its full text, and hands back thin text for OCR', async () => {
    const base = { category: 'medical_records', topLabels: [], expected: 'medical records', provider: 'aws_rekognition' as const, checkedAt: '2026-12-19T00:00:00.000Z' }
    const record = await makePdf(3, 'Emergency department visit. Diagnosis: cervical strain. Patient discharged with physical therapy referral. ')
    const judged = await pdfDocumentRelevance(record, { category: 'medical_records', base, minChars: 40 })
    expect(judged).toEqual({ judged: true, verdict: assessDocumentText('medical_records', await pdfPlainText(record), base) })

    const thin = await pdfDocumentRelevance(await makePdf(1, ''), { category: 'medical_records', base, minChars: 40 })
    expect(thin).toEqual({ judged: false, embedded: 'Page 1. -- 1 of 1 --' })
  }, 60_000)

  it('analyzes document text the same as the in-process functions', async () => {
    const text = 'Westside Community Hospital (fictional). Patient: Jordan Sample. 09/14/2026 ED visit, cervical strain S13.4XXA, CPT 99284. Ibuprofen 600 mg. Total charges: $4,250.00'
    const args = { text, category: 'medical_records', originalName: 'er-visit.pdf' }
    const extractedData = await processExtractedData(text, args.category, args.originalName)
    expect(await analyzeDocumentText({ ...args, full: false })).toEqual({ extractedData })
    expect(await analyzeDocumentText({ ...args, full: true })).toEqual({
      extractedData,
      classification: classifyEvidence(args.originalName, args.category, text),
      summary: summarizeText(text),
      highlights: buildHighlights(extractedData, text),
    })
    expect(extractedData.icdCodes).toContain('S13.4XXA')
  }, 60_000)

  it('rejects a file that is not a PDF without taking the worker down', async () => {
    await expect(pdfText(Buffer.from('not a pdf'))).rejects.toThrow()
    const pdf = await makePdf(1, 'Still working. ')
    expect((await pdfText(pdf)).text).toContain('Still working.')
  }, 60_000)
})
