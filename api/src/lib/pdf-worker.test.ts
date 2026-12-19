import { afterAll, describe, expect, it } from 'vitest'
import PDFDocument from 'pdfkit'
import { closePdfWorker, pdfPageCount, pdfPageImages, pdfText } from './pdf-worker'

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

  it('rejects a file that is not a PDF without taking the worker down', async () => {
    await expect(pdfText(Buffer.from('not a pdf'))).rejects.toThrow()
    const pdf = await makePdf(1, 'Still working. ')
    expect((await pdfText(pdf)).text).toContain('Still working.')
  }, 60_000)
})
