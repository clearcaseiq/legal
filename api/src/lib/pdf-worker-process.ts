/**
 * Child-process side of `pdf-worker.ts`. Runs pdf.js (through pdf-parse) for
 * each message and sends the plain result back.
 */
import { loadPDFParse, type PDFParseInstance } from './pdf-parse-client'
import type { DocumentTextAnalysis, PdfTask, PdfTaskReply } from './pdf-worker'

if (!process.send) throw new Error('pdf-worker-process must be started with an IPC channel')
const send = process.send.bind(process)

// The API owns this process; without it there is no one to answer.
process.on('disconnect', () => process.exit(0))

async function analyzeText(task: Extract<PdfTask, { op: 'analyzeText' }>): Promise<DocumentTextAnalysis> {
  const m = require('./evidence-processing') as typeof import('./evidence-processing')
  const extractedData = await m.processExtractedData(task.text, task.category, task.originalName)
  if (!task.full) return { extractedData }
  return {
    extractedData,
    classification: m.classifyEvidence(task.originalName, task.category, task.text),
    summary: m.summarizeText(task.text),
    highlights: m.buildHighlights(extractedData, task.text),
  }
}

async function run(task: PdfTask): Promise<unknown> {
  if (task.op === 'analyzeText') return analyzeText(task)
  let parser: PDFParseInstance | null = null
  try {
    const PDFParse = await loadPDFParse()
    parser = new PDFParse({ data: task.data })
    if (task.op === 'text') {
      const r = await parser.getText(task.params)
      const pages = (r.pages || []).map((p) => ({ num: p.num, text: String(p.text ?? '') }))
      return { text: typeof r.text === 'string' ? r.text : '', pages, total: Number(r.total) || 0 }
    }
    if (task.op === 'plainText' || task.op === 'relevance') {
      const r = await parser.getText()
      const text = (typeof r.text === 'string' ? r.text : '').replace(/\u0000/g, ' ').replace(/\s+/g, ' ').trim()
      if (task.op === 'plainText') return text
      if (text.replace(/\s/g, '').length < task.minChars) return { judged: false, embedded: text }
      const { assessDocumentText } = require('./evidence-vision') as typeof import('./evidence-vision')
      return { judged: true, verdict: assessDocumentText(task.category, text, task.base) }
    }
    if (task.op === 'info') {
      const r = await parser.getInfo()
      return { total: Number(r?.total) || 0 }
    }
    const r = await parser.getScreenshot({ ...task.params, imageBuffer: true, imageDataUrl: false })
    const pages = (r.pages || []).flatMap((p) => (p?.data ? [{ pageNumber: p.pageNumber, data: new Uint8Array(p.data) }] : []))
    return { pages, total: Number(r.total) || 0 }
  } finally {
    await parser?.destroy?.().catch(() => undefined)
  }
}

process.on('message', (message: { id: number; task: PdfTask }) => {
  run(message.task).then(
    (result) => send({ id: message.id, ok: true, result } satisfies PdfTaskReply),
    (error: any) => send({ id: message.id, ok: false, error: error?.message || String(error) } satisfies PdfTaskReply),
  )
})
