/**
 * Word export of a demand letter with its exhibits bound in behind it.
 *
 * The letter's ENCLOSURES block is the authority on numbering: the text an
 * adjuster reads says "See Exhibit 3", so Exhibit 3 in the appendix has to be
 * the file that was enclosed as Exhibit 3 when the letter was written, even if
 * files were added to the case since. Letters with no ENCLOSURES block (pasted,
 * imported, or written before exhibits existed) get the case's current exhibit
 * set instead.
 *
 * Word cannot show a PDF inline, so PDF pages are rasterized; images are
 * embedded; .docx and text files contribute their text.
 */
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'
import mammoth from 'mammoth'
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import { prisma } from './prisma'
import { logger } from './logger'
import { ensureLocalCopy } from './object-storage'
import { pdfPageCount, pdfPageImages } from './pdf-worker'
import { buildDemandExhibits } from './demand-drafting'
import { isHardIdentityMismatch, parseIdentityCheck } from './claimant-identity-check'
import type { ExhibitSection } from './demand-letter'
import {
  APPENDIX_HEADING,
  CONFIDENTIALITY_LEGENDS,
  PIPE_ROW,
  PIPE_RULE,
  SUPER_DEMAND_SUBTITLES,
  SUPER_DEMAND_TEMPLATE,
  SYNTHETIC_BANNER,
  pipeCells,
} from './super-demand'

export const DRAFT_STAMP = 'DRAFT \u2014 NOT YET ATTORNEY APPROVED \u2014 DO NOT SEND'

/** Letter page, 1" margins, at the 96 dpi docx uses for image transforms. */
const CONTENT_WIDTH_PX = 624
const CONTENT_HEIGHT_PX = 800
/** The same page in twips; without it Word opens the file as A4. */
const LETTER_PAGE = {
  page: {
    size: { width: 12240, height: 15840 },
    margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
  },
}

/**
 * A single medical-records PDF can run to hundreds of pages. Past these limits
 * the remaining pages are noted rather than embedded, which keeps the download
 * small enough to open and to email.
 */
const MAX_PAGES_PER_EXHIBIT = 40
const MAX_PAGES_TOTAL = 200

const ENCLOSURE_LINE = /^Exhibit (\d+|[A-Z]{1,2}) \u2014 (.+)$/
/** "ENCLOSURES", or the Super Demand's numbered index heading wherever a firm template puts it. */
const ENCLOSURE_HEADING = /^(?:ENCLOSURES|[IVXL]+\. ENCLOSURE INDEX)$/
/** Category subheadings inside the Super Demand enclosure index. */
const ENCLOSURE_GROUPS = new Set(['Liability', 'Medical Records', 'Damages', 'Additional Evidence'])

type ExhibitFile = {
  id: string
  originalName: string
  mimetype: string
  filePath: string
  fileUrl: string
  ocrText: string | null
}

export type PlannedExhibit = {
  number: string
  label: string
  section: ExhibitSection | null
  file: ExhibitFile | null
  /** Why `file` is null, for the note printed in its place. */
  missing?: string
}

export const EXHIBIT_NOT_ON_CASE = 'This exhibit is no longer on the case. Attach it separately.'
export const EXHIBIT_IDENTITY_HELD =
  'Held back: this file names someone other than the client. Confirm it on the Documents tab, then download again.'

export function enclosuresIn(content: string): Array<{ number: string; label: string }> {
  const lines = content.split(/\r?\n/)
  const start = lines.findIndex((l) => ENCLOSURE_HEADING.test(l.trim()))
  if (start < 0) return []
  const out: Array<{ number: string; label: string }> = []
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim()
    const m = ENCLOSURE_LINE.exec(line)
    if (m) {
      out.push({ number: m[1], label: m[2].trim() })
      continue
    }
    if (!line || ENCLOSURE_GROUPS.has(line)) continue
    break
  }
  return out
}

/** "Medical bill (05_Bills.pdf)" -> "05_Bills.pdf". */
export function enclosedFileName(label: string): string | null {
  const m = /^[^(]*\((.+)\)\s*$/.exec(label)
  return m ? m[1].trim() : null
}

export async function planDemandExhibits(assessmentId: string, content: string): Promise<PlannedExhibit[]> {
  return (await planDemandExhibitCandidates(assessmentId, content)).planned
}

/**
 * The exhibits the letter encloses, plus the case's other eligible files that
 * are not enclosed (`extras`), which an attorney can add to a package.
 */
export async function planDemandExhibitCandidates(
  assessmentId: string,
  content: string,
): Promise<{ planned: PlannedExhibit[]; extras: PlannedExhibit[] }> {
  const files = await prisma.evidenceFile.findMany({
    where: { assessmentId },
    select: {
      id: true,
      category: true,
      subcategory: true,
      originalName: true,
      createdAt: true,
      identityCheck: true,
      mimetype: true,
      filePath: true,
      fileUrl: true,
      ocrText: true,
      description: true,
      aiSummary: true,
    },
  })
  const byId = new Map(files.map((f) => [f.id, f]))
  const current: PlannedExhibit[] = buildDemandExhibits(files).map((e) => ({
    number: String(e.number),
    label: e.label,
    section: e.section,
    file: (e.fileId && byId.get(e.fileId)) || null,
  }))

  const listed = enclosuresIn(content)
  if (!listed.length) return { planned: current, extras: [] }

  // A file recategorized after the letter was written keeps its name but not its
  // label, so fall back to the filename in the enclosure line's parentheses.
  const used = new Set<PlannedExhibit>()
  const take = (match: PlannedExhibit | undefined) => (match && !used.has(match) ? (used.add(match), match) : undefined)
  const planned = listed.map((e) => {
    const name = enclosedFileName(e.label)
    const match =
      take(current.find((c) => c.label === e.label && !used.has(c))) ??
      (name ? take(current.find((c) => c.file?.originalName === name && !used.has(c))) : undefined)
    if (match) return { ...e, section: match.section, file: match.file }
    const held = name
      ? files.some(
          (f) => f.originalName === name && isHardIdentityMismatch(f.category, parseIdentityCheck(f.identityCheck ?? null)),
        )
      : false
    return { ...e, section: null, file: null, missing: held ? EXHIBIT_IDENTITY_HELD : EXHIBIT_NOT_ON_CASE }
  })
  return { planned, extras: current.filter((e) => !used.has(e)) }
}

export async function localPathFor(file: ExhibitFile): Promise<string | null> {
  const candidates = [
    file.fileUrl?.startsWith('/uploads/') ? path.join(process.cwd(), file.fileUrl) : null,
    file.filePath ? path.resolve(process.cwd(), file.filePath) : null,
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) {
    if (await ensureLocalCopy(p).catch(() => false)) return p
  }
  return null
}

function fitted(width: number, height: number, maxHeight = CONTENT_HEIGHT_PX) {
  const scale = Math.min(1, CONTENT_WIDTH_PX / width, maxHeight / height)
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

async function imageParagraph(input: Buffer, altName: string, pageBreakBefore: boolean): Promise<Paragraph> {
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: 1600, height: 2100, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 72 })
    .toBuffer({ resolveWithObject: true })
  return new Paragraph({
    pageBreakBefore,
    alignment: AlignmentType.CENTER,
    children: [
      new ImageRun({
        type: 'jpg',
        data,
        transformation: fitted(info.width, info.height, pageBreakBefore ? CONTENT_HEIGHT_PX + 60 : CONTENT_HEIGHT_PX),
        altText: { name: altName, title: altName, description: altName },
      }),
    ],
  })
}

function note(text: string): Paragraph {
  return new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text, italics: true, color: '666666' })] })
}

function textParagraphs(text: string): Paragraph[] {
  return text
    .replace(/\u0000/g, '')
    .split(/\r?\n/)
    .map((line) => new Paragraph(line))
}

async function pdfPages(
  abs: string,
  label: string,
  budget: { remaining: number },
): Promise<{ paragraphs: Paragraph[]; total: number; embedded: number }> {
  const data = fs.readFileSync(abs)
  const total = await pdfPageCount(data)
  const take = Math.min(total || MAX_PAGES_PER_EXHIBIT, MAX_PAGES_PER_EXHIBIT, budget.remaining)
  if (take <= 0) return { paragraphs: [], total, embedded: 0 }

  const shot = await pdfPageImages(data, { scale: 1.5, first: 1, last: take })
  const paragraphs: Paragraph[] = []
  for (const [i, page] of shot.pages.entries()) {
    paragraphs.push(await imageParagraph(page.data, `${label}, page ${page.pageNumber}`, i > 0))
  }
  budget.remaining -= paragraphs.length
  return { paragraphs, total: total || paragraphs.length, embedded: paragraphs.length }
}

async function exhibitBody(file: ExhibitFile, label: string, budget: { remaining: number }): Promise<Paragraph[]> {
  const abs = await localPathFor(file)
  if (!abs) return [note('The file for this exhibit could not be found on the case. Attach it separately.')]

  const mime = (file.mimetype || '').toLowerCase()
  const ext = path.extname(file.originalName || abs).toLowerCase()

  try {
    if (mime === 'application/pdf' || ext === '.pdf') {
      if (budget.remaining <= 0) {
        return [note('Not embedded: this export reached its page limit. Attach the original file separately.')]
      }
      const { paragraphs, total, embedded } = await pdfPages(abs, label, budget)
      if (!embedded) throw new Error('No pages rendered')
      return total > embedded
        ? [...paragraphs, note(`Pages 1\u2013${embedded} of ${total} shown. Attach the original file for the complete exhibit.`)]
        : paragraphs
    }

    if (mime.startsWith('image/')) {
      return [await imageParagraph(fs.readFileSync(abs), label, false)]
    }

    if (ext === '.docx') {
      const { value } = await mammoth.extractRawText({ path: abs })
      if (value.trim()) return textParagraphs(value)
    }

    if (mime.startsWith('text/') || ext === '.txt') {
      return textParagraphs(fs.readFileSync(abs, 'utf8'))
    }
  } catch (error: any) {
    logger.warn('Demand export could not embed exhibit', { fileId: file.id, mime, error: error?.message })
  }

  if (file.ocrText?.trim()) {
    return [note('Extracted text of the original file:'), ...textParagraphs(file.ocrText)]
  }
  return [note('This file type cannot be shown inside a Word document. Attach the original file separately.')]
}

/** A numbered, upper-case section heading: the defaults, or a firm template's own. */
const SUPER_HEADING = /^[IVXL]+\. [^a-z]+$/

/**
 * One line of a Super Demand. The title block is everything above the first
 * blank line: the ClearCaseIQ title or a firm letterhead, then the subtitle
 * and the confidentiality notice.
 */
function superDemandParagraph(line: string, index: number, inTitleBlock: boolean): Paragraph {
  const trimmed = line.trim()
  if (inTitleBlock) {
    if (index === 0) {
      return new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: trimmed, bold: true, size: 32 })] })
    }
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({
          text: trimmed,
          bold: SUPER_DEMAND_SUBTITLES.includes(trimmed),
          italics: CONFIDENTIALITY_LEGENDS.includes(trimmed),
          size: 20,
        }),
      ],
    })
  }
  if (APPENDIX_HEADING.test(trimmed)) {
    return new Paragraph({ pageBreakBefore: true, spacing: { after: 160 }, children: [new TextRun({ text: trimmed, bold: true, size: 24 })] })
  }
  if (SUPER_HEADING.test(trimmed)) {
    return new Paragraph({ spacing: { before: 240, after: 80 }, children: [new TextRun({ text: trimmed, bold: true, size: 24 })] })
  }
  if (ENCLOSURE_GROUPS.has(trimmed)) {
    return new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text: trimmed, bold: true, underline: {} })] })
  }
  return new Paragraph(line)
}

const NUMERIC_CELL = /^[$(]?-?[\d,]+(?:\.\d+)?%?\)?$/
const CELL_BORDER = { style: BorderStyle.SINGLE, size: 4, color: '999999' }

/** "| a | b |" rows as a Word table: header shaded and bold, figures right-aligned. */
export function pipeRowsTable(rows: string[]): Table {
  const cells = rows.filter((r) => !PIPE_RULE.test(r.trim())).map(pipeCells)
  const width = Math.max(...cells.map((r) => r.length))
  const isTotal = (r: string[]) => /^total\b/i.test(r[0] ?? '')
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: cells.map(
      (r, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: Array.from({ length: width }, (_, c) => {
            const text = r[c] ?? ''
            const strong = i === 0 || isTotal(r)
            return new TableCell({
              borders: { top: CELL_BORDER, bottom: CELL_BORDER, left: CELL_BORDER, right: CELL_BORDER },
              margins: { top: 40, bottom: 40, left: 80, right: 80 },
              ...(i === 0 ? { shading: { type: ShadingType.CLEAR, fill: 'E7E6E6', color: 'auto' } } : {}),
              children: [
                new Paragraph({
                  alignment: i > 0 && NUMERIC_CELL.test(text) ? AlignmentType.RIGHT : AlignmentType.LEFT,
                  children: [new TextRun({ text, bold: strong, size: 20 })],
                }),
              ],
            })
          }),
        }),
    ),
  })
}

/** The letter's lines as Word blocks, consecutive pipe rows becoming one table. */
export function superDemandBlocks(lines: string[]): Array<Paragraph | Table> {
  const titleEnd = lines.findIndex((l) => !l.trim())
  const out: Array<Paragraph | Table> = []
  for (let i = 0; i < lines.length; i += 1) {
    if (PIPE_ROW.test(lines[i].trim()) && i > titleEnd) {
      const rows: string[] = []
      while (i < lines.length && PIPE_ROW.test(lines[i].trim())) rows.push(lines[i++].trim())
      i -= 1
      out.push(pipeRowsTable(rows), new Paragraph({ spacing: { after: 80 }, children: [] }))
      continue
    }
    out.push(superDemandParagraph(lines[i], i, titleEnd > 0 && i < titleEnd))
  }
  return out
}

export async function buildDemandLetterDocx(demand: {
  assessmentId: string
  content: string | null
  template?: string | null
  status?: string | null
  /** A claimant's own self-help letter is theirs to send; it carries no attorney watermark. */
  origin?: string | null
  /** Exhibits already planned, e.g. for an export outside a case; otherwise they are planned from the case. */
  planned?: PlannedExhibit[]
}): Promise<Buffer> {
  const synthetic = (demand.content || '').includes(SYNTHETIC_BANNER)
  // The synthetic marking moves to every page's header; in the body it would displace the letterhead.
  const content = synthetic ? (demand.content || '').split(/\r?\n/).filter((l) => l.trim() !== SYNTHETIC_BANNER).join('\n').trim() : demand.content || ''
  const isSuper = demand.template === SUPER_DEMAND_TEMPLATE
  // Every page of a working draft carries the stamp, as the PDF package does; a synthetic case carries its marking whatever its status.
  const stamps = [
    ...(synthetic ? [SYNTHETIC_BANNER] : []),
    ...(demand.status === 'DRAFT' && demand.origin !== 'pro_se' ? [DRAFT_STAMP] : []),
  ]
  const headers = stamps.length
    ? {
        default: new Header({
          children: stamps.map(
            (text) =>
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ text, bold: true, size: 18, color: 'C00000' })],
              }),
          ),
        }),
      }
    : undefined
  const footers = {
    default: new Footer({
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 18, color: '808080' })],
        }),
      ],
    }),
  }
  const page = { properties: LETTER_PAGE, ...(headers ? { headers } : {}), footers }
  const lines = content.split(/\r?\n/)
  const letter = {
    ...page,
    children: isSuper ? superDemandBlocks(lines) : lines.map((line) => new Paragraph(line)),
  }

  const planned =
    demand.planned ??
    (await planDemandExhibits(demand.assessmentId, content).catch((error: any) => {
      logger.warn('Demand export could not load exhibits', { assessmentId: demand.assessmentId, error: error?.message })
      return [] as PlannedExhibit[]
    }))

  const budget = { remaining: MAX_PAGES_TOTAL }
  const exhibitSections = []
  for (const exhibit of planned) {
    const heading = [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: `EXHIBIT ${exhibit.number}`, bold: true, size: 32 })],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 240 },
        children: [new TextRun({ text: exhibit.label, size: 22 })],
      }),
    ]
    const body = exhibit.file
      ? await exhibitBody(exhibit.file, `Exhibit ${exhibit.number}`, budget)
      : [note(exhibit.missing ?? EXHIBIT_NOT_ON_CASE)]
    exhibitSections.push({ ...page, children: [...heading, ...body] })
  }

  // Times 11 pt body, as the PDF package sets it, so the two exports read alike.
  const doc = new Document({
    styles: { default: { document: { run: { font: 'Times New Roman', size: 22 } } } },
    sections: [letter, ...exhibitSections],
  })
  return Packer.toBuffer(doc)
}
