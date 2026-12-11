/**
 * Editor-side reading of a firm template body: which {{tokens}} it uses, which
 * of those the server cannot fill, and how the filled body will be laid out.
 * The layout rules mirror renderMarkdown in api/src/lib/esign/firm-template-doc.ts.
 */
import type { TemplateTokenCatalog, TemplateTokenDef } from '../../lib/api'

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.\- ]+?)\s*\}\}/g

export function normalizeTokenName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export function tokenScopeKey(documentType: string | null | undefined, letterUse: string | null | undefined): string {
  return `${documentType || ''}|${letterUse || ''}`
}

export interface TokenScope {
  tokens: TemplateTokenDef[]
  accepted: Set<string>
}

export function tokenScope(
  catalog: TemplateTokenCatalog | null,
  documentType: string | null | undefined,
  letterUse: string | null | undefined,
): TokenScope | null {
  const scope = catalog?.[tokenScopeKey(documentType, letterUse)]
  if (!scope) return null
  return { tokens: scope.tokens, accepted: new Set([...scope.tokens.map((t) => t.key), ...scope.aliases]) }
}

/** Tokens the server would send as a blank, each once, in order of appearance. */
export function unknownTokens(body: string, scope: TokenScope | null): string[] {
  if (!scope) return []
  const unknown: string[] = []
  for (const match of body.matchAll(TOKEN_RE)) {
    const raw = match[1]
    if (scope.accepted.has(normalizeTokenName(raw)) || unknown.includes(raw)) continue
    unknown.push(raw)
  }
  return unknown
}

/** Every distinct token in the body, normalized, in order of appearance. */
export function usedTokens(body: string): string[] {
  const seen = new Set<string>()
  for (const match of body.matchAll(TOKEN_RE)) seen.add(normalizeTokenName(match[1]))
  return Array.from(seen)
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const temp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = temp
    }
  }
  return row[b.length]
}

/** The supported token an unknown one was most likely meant to be, if any is close. */
export function suggestToken(unknown: string, tokens: TemplateTokenDef[]): string | null {
  const name = normalizeTokenName(unknown)
  let best: { key: string; distance: number } | null = null
  for (const token of tokens) {
    const distance = editDistance(name, token.key)
    if (!best || distance < best.distance) best = { key: token.key, distance }
  }
  if (!best) return null
  return best.distance <= Math.max(2, Math.floor(name.length / 4)) ? best.key : null
}

/** Replace every occurrence of one token (in any spacing or case) with another. */
export function replaceToken(body: string, from: string, to: string): string {
  return body.replace(TOKEN_RE, (whole, raw: string) => (raw === from ? `{{${to}}}` : whole))
}

/**
 * `missing` is a supported field the chosen case has no value for: sent blank
 * unless it is filled in on the case, or (for letters) from the recipient.
 */
export type PreviewPart =
  | { kind: 'text'; text: string }
  | { kind: 'token'; text: string }
  | { kind: 'missing'; text: string }
  | { kind: 'blank' }
export type PreviewBlock =
  | { kind: 'h1' | 'h2' | 'h3' | 'bullet' | 'para'; parts: PreviewPart[] }
  | { kind: 'space' }

type Fill = (name: string) => PreviewPart

function fillLine(line: string, fill: Fill): PreviewPart[] {
  const parts: PreviewPart[] = []
  let last = 0
  for (const match of line.matchAll(TOKEN_RE)) {
    if (match.index! > last) parts.push({ kind: 'text', text: line.slice(last, match.index) })
    parts.push(fill(normalizeTokenName(match[1])))
    last = match.index! + match[0].length
  }
  if (last < line.length) parts.push({ kind: 'text', text: line.slice(last) })
  return parts
}

/**
 * The body as the PDF renderer will lay it out, filled with sample values, or
 * with one case's values when `caseValues` (normalized token name → value) is given.
 */
export function previewBlocks(
  body: string,
  scope: TokenScope | null,
  caseValues: Record<string, string> | null = null,
): PreviewBlock[] {
  const tokens = scope?.tokens || []
  const samples = new Map(tokens.map((t) => [t.key, t.sample]))
  const labels = new Map(tokens.map((t) => [t.key, t.label]))
  const fill: Fill = caseValues
    ? (name) => {
        const value = caseValues[name]
        if (value) return { kind: 'token', text: value }
        if (scope?.accepted.has(name)) return { kind: 'missing', text: labels.get(name) || name }
        return { kind: 'blank' }
      }
    : (name) => {
        const sample = samples.get(name)
        return sample ? { kind: 'token', text: sample } : { kind: 'blank' }
      }
  return body.split('\n').map((raw): PreviewBlock => {
    const line = raw.trimEnd()
    if (line === '') return { kind: 'space' }
    if (line.startsWith('### ')) return { kind: 'h3', parts: fillLine(line.slice(4), fill) }
    if (line.startsWith('## ')) return { kind: 'h2', parts: fillLine(line.slice(3), fill) }
    if (line.startsWith('# ')) return { kind: 'h1', parts: fillLine(line.slice(2), fill) }
    if (line.startsWith('- ') || line.startsWith('• ')) return { kind: 'bullet', parts: fillLine(line.slice(2), fill) }
    return { kind: 'para', parts: fillLine(line, fill) }
  })
}

export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string }

/** Line-by-line difference from `before` to `after` (longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i++] })
    } else {
      out.push({ kind: 'added', text: b[j++] })
    }
  }
  while (i < a.length) out.push({ kind: 'removed', text: a[i++] })
  while (j < b.length) out.push({ kind: 'added', text: b[j++] })
  return out
}
