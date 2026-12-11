/**
 * Reading a firm template body on the phone: which {{merge_fields}} it uses,
 * which ones the server cannot fill (they are sent as blanks), and the body
 * filled with sample values or a real case's. Mirrors the web editor
 * (app/src/features/firm/templateBody.ts) so both flag the same fields.
 */
import type { TemplateTokenCatalog, TemplateTokenDef } from './firmApi'

const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.\- ]+?)\s*\}\}/g

export const BLANK = '__________'

export function normalizeTokenName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export type TokenScope = { tokens: TemplateTokenDef[]; accepted: Set<string> }

export function tokenScope(catalog: TemplateTokenCatalog | null, documentType: string | null | undefined, letterUse: string | null | undefined): TokenScope | null {
  const scope = catalog?.[`${documentType || ''}|${letterUse || ''}`]
  if (!scope) return null
  return { tokens: scope.tokens, accepted: new Set([...scope.tokens.map((t) => t.key), ...scope.aliases]) }
}

/** Fields the server would send as a blank, each once, as written. */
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

/** Every distinct field in the body, normalized, in order of appearance. */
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

/** The supported field an unknown one was most likely meant to be, if any is close. */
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

/** Replace every occurrence of one field (in any spacing) with another. */
export function replaceToken(body: string, from: string, to: string): string {
  return body.replace(TOKEN_RE, (whole, raw: string) => (raw === from ? `{{${to}}}` : whole))
}

/** Insert `{{key}}` at the selection, returning the new text and where the cursor goes. */
export function insertToken(body: string, key: string, selection: { start: number; end: number } | null): { text: string; cursor: number } {
  const token = `{{${key}}}`
  const start = selection ? Math.min(selection.start, body.length) : body.length
  const end = selection ? Math.min(Math.max(selection.end, start), body.length) : body.length
  return { text: body.slice(0, start) + token + body.slice(end), cursor: start + token.length }
}

export type FilledPart = { kind: 'text' | 'value' | 'missing' | 'blank'; text: string }

/**
 * The body with each field filled: sample values, or a case's values when
 * `caseValues` (normalized name → value) is given. A supported field the case
 * has no value for is `missing` and shown by its label; anything unknown is a blank.
 */
export function fillTemplate(body: string, scope: TokenScope | null, caseValues: Record<string, string> | null = null): FilledPart[] {
  const tokens = scope?.tokens || []
  const samples = new Map(tokens.map((t) => [t.key, t.sample]))
  const labels = new Map(tokens.map((t) => [t.key, t.label]))
  const parts: FilledPart[] = []
  let last = 0
  for (const match of body.matchAll(TOKEN_RE)) {
    if (match.index! > last) parts.push({ kind: 'text', text: body.slice(last, match.index) })
    const name = normalizeTokenName(match[1])
    if (caseValues) {
      const value = caseValues[name]
      if (value) parts.push({ kind: 'value', text: value })
      else if (scope?.accepted.has(name)) parts.push({ kind: 'missing', text: `[${labels.get(name) || name}]` })
      else parts.push({ kind: 'blank', text: BLANK })
    } else {
      const sample = samples.get(name)
      parts.push(sample ? { kind: 'value', text: sample } : { kind: 'blank', text: BLANK })
    }
    last = match.index! + match[0].length
  }
  if (last < body.length) parts.push({ kind: 'text', text: body.slice(last) })
  return parts
}

/** Supported fields grouped for the insert palette, in catalog order. */
export function tokenGroups(scope: TokenScope | null): Array<{ group: string; tokens: TemplateTokenDef[] }> {
  const byGroup = new Map<string, TemplateTokenDef[]>()
  for (const token of scope?.tokens || []) byGroup.set(token.group, [...(byGroup.get(token.group) || []), token])
  return Array.from(byGroup, ([group, list]) => ({ group, tokens: list }))
}
