/**
 * Finding the signature lines on a rendered PDF page, and snapping a field
 * onto one. Lines are found in the page image rather than the PDF's drawing
 * commands, so drawn rules, underscores typed as text, and scanned forms all count.
 */
import type { TemplateSignatureField } from '../../lib/api'

/** A horizontal line, as fractions of the page: `y` is its vertical centre. */
export interface PageLine {
  x: number
  y: number
  width: number
}

/** Shortest run that counts as a line, as a fraction of the page width. */
const MIN_LINE_WIDTH = 0.08
/** Thicker than this (as a fraction of page height) is a filled box or bar, not a line. */
const MAX_LINE_THICKNESS = 0.006
const DARK = 140
const MAX_LINES = 300

type Run = { x0: number; x1: number; y0: number; y1: number }

/**
 * Horizontal lines in an RGBA image. Rows are scanned for long dark runs;
 * runs on neighbouring rows that overlap merge into one line, and anything
 * too thick to be a line is dropped.
 */
export function detectLines(data: Uint8ClampedArray, width: number, height: number): PageLine[] {
  const minRun = Math.max(8, Math.round(width * MIN_LINE_WIDTH))
  const maxThickness = Math.max(2, Math.round(height * MAX_LINE_THICKNESS))
  let open: Run[] = []
  const done: Run[] = []

  for (let y = 0; y < height; y++) {
    const row: Array<{ x0: number; x1: number }> = []
    let start = -1
    for (let x = 0; x <= width; x++) {
      let dark = false
      if (x < width) {
        const i = (y * width + x) * 4
        dark = data[i + 3] > 128 && (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000 < DARK
      }
      if (dark && start < 0) start = x
      else if (!dark && start >= 0) {
        if (x - start >= minRun) row.push({ x0: start, x1: x - 1 })
        start = -1
      }
    }

    const next: Run[] = []
    for (const seg of row) {
      const prev = open.find((r) => r.y1 === y - 1 && seg.x0 <= r.x1 && seg.x1 >= r.x0)
      if (prev) {
        prev.x0 = Math.min(prev.x0, seg.x0)
        prev.x1 = Math.max(prev.x1, seg.x1)
        prev.y1 = y
        if (!next.includes(prev)) next.push(prev)
      } else {
        next.push({ ...seg, y0: y, y1: y })
      }
    }
    for (const r of open) if (!next.includes(r)) done.push(r)
    open = next
  }
  done.push(...open)

  return done
    .filter((r) => r.y1 - r.y0 + 1 <= maxThickness)
    .map((r) => ({ x: r.x0 / width, y: (r.y0 + r.y1 + 1) / 2 / height, width: (r.x1 - r.x0 + 1) / width }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .slice(0, MAX_LINES)
}

/** How far (fraction of page height) a field's bottom edge may be from a line to snap onto it. */
export const SNAP_DISTANCE = 0.015

/**
 * The position that sets `field` on the nearest line under it, or null when no
 * line is close. The field keeps its size, sits with its bottom edge on the
 * line, and is kept within the line's ends when it fits.
 */
export function snapToLine(
  field: Pick<TemplateSignatureField, 'x' | 'y' | 'width' | 'height' | 'type'>,
  lines: PageLine[],
): { x: number; y: number; line: PageLine } | null {
  if (field.type === 'checkbox' || !lines.length) return null
  const bottom = field.y + field.height
  const centre = field.x + field.width / 2
  let best: { line: PageLine; distance: number } | null = null
  for (const line of lines) {
    if (centre < line.x - 0.02 || centre > line.x + line.width + 0.02) continue
    const distance = Math.abs(line.y - bottom)
    if (distance > SNAP_DISTANCE) continue
    if (!best || distance < best.distance) best = { line, distance }
  }
  if (!best) return null
  const { line } = best
  const x =
    field.width <= line.width
      ? Math.min(Math.max(field.x, line.x), line.x + line.width - field.width)
      : field.x
  const y = Math.max(0, line.y - field.height)
  return { x: Math.min(Math.max(x, 0), 1 - field.width), y, line }
}
