import { describe, expect, it, vi } from 'vitest'

const findMany = vi.fn()
vi.mock('./prisma', () => ({ prisma: { evidenceFile: { findMany: (...args: unknown[]) => findMany(...args) } } }))
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./object-storage', () => ({ ensureLocalCopy: vi.fn() }))
vi.mock('./pdf-worker', () => ({ pdfPageCount: vi.fn(), pdfPageImages: vi.fn() }))

import JSZip from 'jszip'
import { EXHIBIT_NOT_ON_CASE, buildDemandLetterDocx, enclosedFileName, enclosuresIn, planDemandExhibitCandidates } from './demand-docx'
import { SYNTHETIC_BANNER } from './super-demand'

async function documentText(buffer: Buffer) {
  return (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string')
}

/** Body, headers and footers together. */
async function allText(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer)
  const parts = Object.keys(zip.files).filter((name) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(name))
  return (await Promise.all(parts.map((name) => zip.file(name)!.async('string')))).join('\n')
}

describe('buildDemandLetterDocx watermark', () => {
  const WATERMARK = 'NOT YET ATTORNEY APPROVED'

  it('AT-029: stamps every attorney working draft, not only a Super Demand', async () => {
    findMany.mockResolvedValue([])
    const draft = await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,\nWe demand $25,000.', status: 'DRAFT', origin: 'attorney' })
    const zip = await JSZip.loadAsync(draft)
    const header = Object.keys(zip.files).find((name) => /^word\/header\d*\.xml$/.test(name))
    expect(await zip.file(header!)!.async('string')).toContain(WATERMARK)
  })

  it('carries the synthetic-data marking on every page, even on an approved letter, and not in the body', async () => {
    findMany.mockResolvedValue([])
    const content = `${SYNTHETIC_BANNER}\n\nEXAMPLE LAW\nDear Adjuster,\nWe demand $25,000.\n\n${SYNTHETIC_BANNER}`
    const zip = await JSZip.loadAsync(await buildDemandLetterDocx({ assessmentId: 'a1', content, status: 'FINAL', origin: 'attorney' }))
    const header = Object.keys(zip.files).find((name) => /^word\/header\d*\.xml$/.test(name))
    expect(await zip.file(header!)!.async('string')).toContain('SYNTHETIC TEST DATA')
    expect(await zip.file('word/document.xml')!.async('string')).not.toContain('SYNTHETIC TEST DATA')

    const real = await JSZip.loadAsync(await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,', status: 'FINAL', origin: 'attorney' }))
    expect(Object.keys(real.files).some((name) => /^word\/header\d*\.xml$/.test(name))).toBe(false)
  })

  it('numbers every page "Page X of Y" in Times, as the PDF package does', async () => {
    findMany.mockResolvedValue([])
    const buffer = await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,', status: 'FINAL', origin: 'attorney' })
    const zip = await JSZip.loadAsync(buffer)
    const footer = Object.keys(zip.files).find((name) => /^word\/footer\d*\.xml$/.test(name))
    const xml = await zip.file(footer!)!.async('string')
    expect(xml).toContain('PAGE')
    expect(xml).toContain('NUMPAGES')
    expect(await zip.file('word/styles.xml')!.async('string')).toContain('Times New Roman')
  })

  it('lays the letter out on US Letter paper with 1" margins, not the A4 default', async () => {
    findMany.mockResolvedValue([])
    const xml = await documentText(await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,', status: 'FINAL', origin: 'attorney' }))
    expect(xml).toMatch(/<w:pgSz w:w="12240" w:h="15840"/)
    expect(xml).toMatch(/<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/)
    expect(xml).not.toContain('w:w="11906"')
  })

  it('leaves the finalized letter and a claimant\u2019s own letter unstamped', async () => {
    findMany.mockResolvedValue([])
    const final = await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,', status: 'FINAL', origin: 'attorney' })
    const proSe = await buildDemandLetterDocx({ assessmentId: 'a1', content: 'Dear Adjuster,', status: 'DRAFT', origin: 'pro_se' })
    expect(await allText(final)).not.toContain(WATERMARK)
    expect(await allText(proSe)).not.toContain(WATERMARK)
  })
})

const file = (id: string, originalName: string, category: string, identityCheck: string | null = null) => ({
  id,
  originalName,
  category,
  subcategory: null,
  createdAt: new Date('2026-01-01'),
  identityCheck,
  mimetype: 'application/pdf',
  filePath: `uploads/${id}.pdf`,
  fileUrl: `/uploads/${id}.pdf`,
  ocrText: null,
})

describe('planDemandExhibitCandidates', () => {
  it('finds an enclosed file by name after it was recategorized', async () => {
    findMany.mockResolvedValueOnce([file('f1', '05_Itemized_Medical_Bills.pdf', 'medical_records')])
    const { planned, extras } = await planDemandExhibitCandidates(
      'a1',
      'ENCLOSURES\nExhibit 8 \u2014 Medical bill (05_Itemized_Medical_Bills.pdf)',
    )
    expect(planned[0]).toMatchObject({ number: '8', file: { id: 'f1' }, section: 'treatment' })
    expect(extras).toEqual([])
  })

  it('says why an enclosed file is gone', async () => {
    findMany.mockResolvedValueOnce([])
    const { planned } = await planDemandExhibitCandidates('a1', 'ENCLOSURES\nExhibit 1 \u2014 Medical bill (gone.pdf)')
    expect(planned[0]).toMatchObject({ file: null, missing: EXHIBIT_NOT_ON_CASE })
  })

  it('reads a filename that itself has parentheses', () => {
    expect(enclosedFileName('Medical bill (bill (1).pdf)')).toBe('bill (1).pdf')
    expect(enclosedFileName('Medical bill')).toBeNull()
  })
})

describe('enclosuresIn', () => {
  it('reads the exhibit list under a renumbered Super Demand index', () => {
    const content = [
      'XV. ENCLOSURE INDEX',
      'Liability',
      'Exhibit 1 \u2014 Police / incident report (report.pdf)',
      '',
      'Medical Records',
      'Exhibit 2 \u2014 Medical records (er.pdf)',
      '',
      'This letter is confidential.',
    ].join('\n')
    expect(enclosuresIn(content)).toEqual([
      { number: '1', label: 'Police / incident report (report.pdf)' },
      { number: '2', label: 'Medical records (er.pdf)' },
    ])
  })

  it('still reads a standard letter\u2019s ENCLOSURES block', () => {
    expect(enclosuresIn('ENCLOSURES\nExhibit A \u2014 Bill (bill.pdf)')).toEqual([{ number: 'A', label: 'Bill (bill.pdf)' }])
  })
})
