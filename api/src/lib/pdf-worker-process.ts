/**
 * Child-process side of `pdf-worker.ts`. Runs pdf.js (through pdf-parse) for
 * each message and sends the plain result back.
 */
import { loadPDFParse, type PDFParseInstance } from './pdf-parse-client'
import type { PdfTask, PdfTaskReply } from './pdf-worker'

if (!process.send) throw new Error('pdf-worker-process must be started with an IPC channel')
const send = process.send.bind(process)

// The API owns this process; without it there is no one to answer.
process.on('disconnect', () => process.exit(0))

async function run(task: PdfTask): Promise<unknown> {
  let parser: PDFParseInstance | null = null
  try {
    const PDFParse = await loadPDFParse()
    parser = new PDFParse({ data: task.data })
    if (task.op === 'text') {
      const r = await parser.getText(task.params)
      const pages = (r.pages || []).map((p) => ({ num: p.num, text: String(p.text ?? '') }))
      return { text: typeof r.text === 'string' ? r.text : '', pages, total: Number(r.total) || 0 }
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
