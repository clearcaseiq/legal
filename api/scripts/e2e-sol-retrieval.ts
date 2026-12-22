/**
 * Smoke SOL grounding against a live ML service.
 *   ML_SERVICE_URL=http://127.0.0.1:8000 ML_RETRIEVAL_ENABLED=true npx tsx scripts/e2e-sol-retrieval.ts
 */
import { searchSolCitations } from '../src/lib/legal-grounding'

async function main() {
  for (const [state, claimType] of [
    ['CA', 'auto'],
    ['CA', 'medical_malpractice'],
    ['NY', 'personal_injury'],
    ['TX', 'auto'],
    ['FL', 'auto'],
  ] as const) {
    const cites = await searchSolCitations({ state, claimType, topK: 3 })
    console.log(
      JSON.stringify(
        {
          state,
          claimType,
          citations: cites.map((c) => ({ citation: c.citation, source: c.source, score: c.score })),
        },
        null,
        2,
      ),
    )
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
