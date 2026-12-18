/**
 * Renders a provider-directed HIPAA authorization PDF (layer 2) from the same
 * canonical text used for platform consent (consent-templates.ts `hipaa`), so
 * the two never drift. The rendered PDF becomes the source document for a
 * DocumentEnvelope of documentType 'hipaa_authorization'.
 *
 * The e-signature provider adds the binding signature + tamper-evident audit
 * trail; this file only produces the unsigned, filled-in authorization.
 */
import fs from 'fs'
import path from 'path'
import PDFDocument from 'pdfkit'
import { logger } from '../logger'
import { persistUpload } from '../object-storage'
import { CONSENT_TEMPLATES } from '../consent-templates'
import { drawInlineTextField, drawSignatureBlock, type AbsoluteField } from './signature-fields'

const OUTPUT_DIR = path.join(process.cwd(), 'uploads', 'signable-documents')

export interface HipaaAuthorizationContext {
  leadId: string
  /** The person authorizing disclosure (the client/plaintiff). */
  clientName: string
  clientDob?: string
  /** The provider/records custodian this authorization is directed to. */
  recordsCustodian?: string
  /** Date range of records covered (defaults to all dates relevant to claim). */
  recordsDateRange?: string
  /** Optional case/matter reference printed on the form. */
  caseRef?: string
}

function ensureDir() {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true })
}

type PdfDoc = InstanceType<typeof PDFDocument>

/** Minimal markdown -> pdfkit renderer covering the subset used by the template. */
function renderMarkdown(doc: PdfDoc, markdown: string) {
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trimEnd()
    if (line === '') {
      doc.moveDown(0.5)
      continue
    }
    if (line.startsWith('### ')) {
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(11).fillColor('#111827').text(line.slice(4))
      doc.font('Helvetica').fontSize(10).fillColor('#1f2937')
    } else if (line.startsWith('## ')) {
      doc.moveDown(0.4).font('Helvetica-Bold').fontSize(13).fillColor('#0b1220').text(line.slice(3))
      doc.font('Helvetica').fontSize(10).fillColor('#1f2937')
    } else if (line.startsWith('# ')) {
      doc.font('Helvetica-Bold').fontSize(17).fillColor('#0b1220').text(line.slice(2))
      doc.font('Helvetica').fontSize(10).fillColor('#1f2937')
    } else if (line.startsWith('- ')) {
      doc.font('Helvetica').fontSize(10).fillColor('#1f2937').text(`•  ${line.slice(2)}`, { indent: 12 })
    } else {
      doc.font('Helvetica').fontSize(10).fillColor('#1f2937').text(line)
    }
  }
}

/**
 * Render the filled HIPAA authorization to disk and return its absolute path
 * plus a title suitable for the envelope.
 */
export async function renderHipaaAuthorizationPdf(
  ctx: HipaaAuthorizationContext
): Promise<{ filePath: string; title: string; fieldMode: 'text_tags'; placedFields: AbsoluteField[] }> {
  ensureDir()
  const tpl = CONSENT_TEMPLATES.hipaa
  const title = `HIPAA authorization — ${ctx.clientName}`
  const filePath = path.join(OUTPUT_DIR, `hipaa-${ctx.leadId}-${Date.now()}.pdf`)

  let placedFields: AbsoluteField[] = []
  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 54 })
    const stream = fs.createWriteStream(filePath)
    stream.on('finish', resolve)
    stream.on('error', reject)
    doc.on('error', reject)
    doc.pipe(stream)

    // Filled-in header (the case-specific facts).
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#6b7280').text('AUTHORIZATION FOR RELEASE OF PROTECTED HEALTH INFORMATION')
    doc.moveDown(0.5)
    // Records custodians match the authorization to the patient by date of
    // birth. When intake did not capture one, the patient fills it in on this
    // line, so the signed copy states it where the other facts are.
    let dobField: AbsoluteField | null = null
    const facts: [string, string | null][] = [
      ['Patient / authorizing party', ctx.clientName],
      ['Date of birth', ctx.clientDob || null],
      ['Records custodian / provider', ctx.recordsCustodian || 'As directed by counsel'],
      ['Records date range', ctx.recordsDateRange || 'All dates relevant to the claim'],
      ['Authorization version', `${tpl.version} (effective ${tpl.effectiveDate})`],
      ['Case ID', ctx.caseRef || ctx.leadId],
    ]
    const left = doc.page.margins.left
    for (const [label, value] of facts) {
      if (value === null) {
        const top = doc.y
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827').text(`${label}: `, left, top, { lineBreak: false })
        const x = left + doc.widthOfString(`${label}: `) + 2
        dobField = drawInlineTextField(doc, { x, y: top, width: 150, role: 'client', label: 'Patient date of birth', id: 'patient_dob' }).field
        doc.x = left
        doc.y = top + 15
        continue
      }
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#111827').text(`${label}: `, { continued: true })
      doc.font('Helvetica').fillColor('#1f2937').text(value)
    }
    doc.moveDown(0.5)

    // Canonical authorization text.
    renderMarkdown(doc, tpl.content)

    const drawn = drawSignatureBlock(doc, [
      { label: 'Patient signature', role: 'client', printedName: ctx.clientName },
    ])
    placedFields = dobField ? [dobField, ...drawn.fields] : drawn.fields

    doc.end()
  })

  await persistUpload(filePath)
  logger.info('Rendered HIPAA authorization PDF', { leadId: ctx.leadId, filePath })
  return { filePath, title, fieldMode: 'text_tags' as const, placedFields }
}
