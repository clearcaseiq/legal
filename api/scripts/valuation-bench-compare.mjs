#!/usr/bin/env node
/**
 * Before/after tables from two runs of the valuation sensitivity benchmark.
 *
 *   VALUATION_BENCH_JSON=before.json npx vitest run src/valuation-sensitivity.bench.test.ts   (on the base)
 *   VALUATION_BENCH_JSON=after.json  npx vitest run src/valuation-sensitivity.bench.test.ts   (on the change)
 *   node scripts/valuation-bench-compare.mjs before.json after.json > comparison.md
 *
 * Every scenario is listed; a cell shows "before → after" when the value moved.
 */
import { readFileSync } from 'fs'

const [beforePath, afterPath] = process.argv.slice(2)
if (!beforePath || !afterPath) {
  console.error('usage: valuation-bench-compare.mjs <before.json> <after.json>')
  process.exit(1)
}
const before = JSON.parse(readFileSync(beforePath, 'utf8'))
const after = JSON.parse(readFileSync(afterPath, 'utf8'))

const k = (n) => `$${Math.round(n / 1000)}k`
const COLUMNS = [
  ['Care courses', (r) => r.courses ?? '–'],
  ['Duration used (months)', (r) => r.durationMonths],
  ['Settlement low / exp / high', (r) => `${k(r.settlement[0])} / ${k(r.settlement[1])} / ${k(r.settlement[2])}`],
  ['Tier', (r) => r.tier],
  ['Heuristic severity', (r) => r.heuristicSeverity],
  ['UW severity', (r) => r.uwSeverity],
  ['Lead causation / damages', (r) => `${r.viabilityCausation} / ${r.viabilityDamages}`],
  ['Tx score', (r) => r.treatmentScore],
  ['Doc score', (r) => r.documentationScore],
  ['Case strength', (r) => r.caseStrength],
  ['Atty accept %', (r) => r.attorneyAcceptance],
]

const cell = (b, a) => (String(b) === String(a) ? String(a) : `**${b} → ${a}**`)

function section(title, beforeRows, afterRows) {
  const byId = new Map(beforeRows.map(([id, , r]) => [id, r]))
  const lines = [
    `## ${title}`,
    '',
    `| # | Scenario | ${COLUMNS.map(([name]) => name).join(' | ')} |`,
    `|${'---|'.repeat(COLUMNS.length + 2)}`,
  ]
  for (const [id, label, a] of afterRows) {
    const b = byId.get(id)
    lines.push(`| ${id} | ${label} | ${COLUMNS.map(([, get]) => (b ? cell(get(b), get(a)) : get(a))).join(' | ')} |`)
  }
  return lines.join('\n')
}

console.log([
  section('Core scenarios', before.core, after.core),
  '',
  section('Treatment duplication scenarios', before.treatment, after.treatment),
  '',
].join('\n'))
