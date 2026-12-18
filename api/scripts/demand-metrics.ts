/**
 * Print demand-generation metrics (model mix, tokens, estimated cost, latency,
 * fallback rate, audit outcomes) for the last N days. Read-only.
 *
 * Usage (from api/): npx tsx scripts/demand-metrics.ts [days=30]
 */
import '../src/env'
import { loadDemandGenerationMetrics } from '../src/lib/demand-metrics'
import { prisma } from '../src/lib/prisma'

async function main() {
  const days = Math.max(1, Number(process.argv[2]) || 30)
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const metrics = await loadDemandGenerationMetrics(since)
  console.log(JSON.stringify({ since: since.toISOString(), days, ...metrics }, null, 2))
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
