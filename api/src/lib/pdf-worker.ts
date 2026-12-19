/**
 * PDF text extraction, page rendering and document-text analysis in a separate
 * process.
 *
 * pdf.js runs on the calling thread under Node, and parsing is CPU-bound: a
 * 25 MB digital PDF (about 1,300 pages) held the API's event loop for 18 s, so
 * every other request on the container waited while one file uploaded. The
 * regex extraction run on the resulting text held it for another 10 s. All of
 * that goes through one shared child process instead. Documents are still read
 * in full; only where it happens changes. One process keeps this work to one
 * core and leaves the other for requests.
 *
 * A child process rather than a worker thread: pdf-parse loads a native canvas
 * module, and terminating a worker thread that has loaded it crashes the whole
 * process, so a stuck parse could not be stopped safely. A child can be killed,
 * and a crash or out-of-memory inside pdf.js takes down only the child.
 */
import path from 'path'
import { fork, type ChildProcess } from 'child_process'
import type { ParseParameters } from 'pdf-parse'
import type { VisionRelevanceResult } from './evidence-vision'
import { logger } from './logger'

export type PdfTextParams = Pick<ParseParameters, 'first' | 'last' | 'partial'>
export type PdfScreenshotParams = Pick<ParseParameters, 'first' | 'last' | 'partial'> & { scale?: number }

export type RelevanceBase = Pick<VisionRelevanceResult, 'category' | 'topLabels' | 'expected' | 'provider' | 'checkedAt'>

export type PdfTask =
  | { op: 'text'; data: Uint8Array; params?: PdfTextParams }
  | { op: 'plainText'; data: Uint8Array }
  | { op: 'relevance'; data: Uint8Array; category: string; base: RelevanceBase; minChars: number }
  | { op: 'info'; data: Uint8Array }
  | { op: 'screenshot'; data: Uint8Array; params: PdfScreenshotParams }
  | { op: 'analyzeText'; text: string; category: string; originalName: string; full: boolean }

export type DocumentTextAnalysis = {
  extractedData: any
  /** Only when `full`. */
  classification?: string
  summary?: string
  highlights?: string[]
}

export type PdfRelevance = { judged: true; verdict: VisionRelevanceResult | null } | { judged: false; embedded: string }

export type PdfTaskReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string }

export type PdfText = { text: string; pages: { num: number; text: string }[]; total: number }
export type PdfPageImage = { pageNumber: number; data: Buffer }

/** A parse still running after this long is treated as stuck; the process is replaced. */
const TASK_TIMEOUT_MS = Number(process.env.PDF_WORKER_TIMEOUT_MS) || 120_000
/** A malformed PDF that balloons in memory ends the child, not the API. */
const WORKER_HEAP_MB = Number(process.env.PDF_WORKER_HEAP_MB) || 1024

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

let child: ChildProcess | null = null
let nextId = 1
const pending = new Map<number, Pending>()

function startChild(): ChildProcess {
  // Compiled builds run dist/lib/pdf-worker-process.js; source runs (tsx, vitest) load it through tsx's require hook.
  const ext = path.extname(__filename)
  const file = path.join(__dirname, `pdf-worker-process${ext}`)
  const execArgv = [`--max-old-space-size=${WORKER_HEAP_MB}`]
  if (ext === '.ts') execArgv.push('--require', require.resolve('tsx/cjs'))
  return fork(file, [], { execArgv, serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
}

function setIdle(proc: ChildProcess, idle: boolean) {
  // An idle child must not keep a script or test process alive; a busy one must.
  if (idle) {
    proc.unref()
    proc.channel?.unref()
  } else {
    proc.ref()
    proc.channel?.ref()
  }
}

function failAll(error: Error) {
  for (const [id, task] of pending) {
    clearTimeout(task.timer)
    task.reject(error)
    pending.delete(id)
  }
}

function getChild(): ChildProcess {
  if (child) return child
  const created = startChild()
  created.on('message', (reply: PdfTaskReply) => {
    const task = pending.get(reply.id)
    if (!task) return
    clearTimeout(task.timer)
    pending.delete(reply.id)
    if (reply.ok) task.resolve(reply.result)
    else task.reject(new Error(reply.error))
    if (pending.size === 0) setIdle(created, true)
  })
  created.on('error', (error: Error) => {
    logger.error('PDF worker process failed', { error: error.message })
  })
  created.on('exit', (code, signal) => {
    if (child !== created) return
    child = null
    if (pending.size) logger.warn('PDF worker process exited with work in progress', { code, signal, inFlight: pending.size })
    failAll(new Error(`PDF worker exited (${signal ?? code})`))
  })
  child = created
  return created
}

function runTask<T>(task: PdfTask): Promise<T> {
  const proc = getChild()
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      logger.warn('PDF worker task timed out; restarting the worker process', { op: task.op, timeoutMs: TASK_TIMEOUT_MS })
      if (child === proc) child = null
      failAll(new Error(`PDF ${task.op} timed out after ${TASK_TIMEOUT_MS} ms`))
      proc.kill('SIGKILL')
    }, TASK_TIMEOUT_MS)
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
    setIdle(proc, false)
    proc.send({ id, task }, (error) => {
      if (!error || !pending.has(id)) return
      clearTimeout(timer)
      pending.delete(id)
      reject(error)
    })
  })
}

export function pdfText(data: Uint8Array, params?: PdfTextParams): Promise<PdfText> {
  return runTask<PdfText>({ op: 'text', data, params })
}

/** All embedded text with whitespace collapsed to single spaces. */
export function pdfPlainText(data: Uint8Array): Promise<string> {
  return runTask<string>({ op: 'plainText', data })
}

/**
 * The upload relevance check for a PDF, judged next to the parse. A digital PDF
 * (at least `minChars` of embedded text) comes back with its verdict; the
 * keyword check reads the whole document, which took 2 s of main-thread time
 * for a 25 MB file. Otherwise the little text there is comes back for the
 * caller's OCR fallback.
 */
export function pdfDocumentRelevance(
  data: Uint8Array,
  args: { category: string; base: RelevanceBase; minChars: number },
): Promise<PdfRelevance> {
  return runTask<PdfRelevance>({ op: 'relevance', data, ...args })
}

/**
 * The deterministic extraction run on a document's text (dates, amounts, codes,
 * medications, timeline; with `full`, also classification, summary and
 * highlights), in the same process. It reads the whole text with regular
 * expressions: 7.6 s of main-thread time for a 25 MB digital PDF.
 */
export function analyzeDocumentText(args: AnalyzeTextArgs & { full: true }): Promise<Required<DocumentTextAnalysis>>
export function analyzeDocumentText(args: AnalyzeTextArgs & { full: false }): Promise<DocumentTextAnalysis>
export function analyzeDocumentText(args: AnalyzeTextArgs & { full: boolean }): Promise<DocumentTextAnalysis> {
  return runTask<DocumentTextAnalysis>({ op: 'analyzeText', ...args })
}

type AnalyzeTextArgs = { text: string; category: string; originalName: string }

export async function pdfPageCount(data: Uint8Array): Promise<number> {
  return (await runTask<{ total: number }>({ op: 'info', data })).total
}

export async function pdfPageImages(
  data: Uint8Array,
  params: PdfScreenshotParams,
): Promise<{ pages: PdfPageImage[]; total: number }> {
  const r = await runTask<{ pages: { pageNumber: number; data: Uint8Array }[]; total: number }>({ op: 'screenshot', data, params })
  return { total: r.total, pages: r.pages.map((p) => ({ pageNumber: p.pageNumber, data: Buffer.from(p.data.buffer, p.data.byteOffset, p.data.byteLength) })) }
}

/** Stops the worker process; for tests and shutdown. */
export function closePdfWorker(): void {
  const proc = child
  child = null
  failAll(new Error('PDF worker closed'))
  proc?.kill()
}
