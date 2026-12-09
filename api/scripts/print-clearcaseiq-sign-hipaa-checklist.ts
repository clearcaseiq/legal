/**
 * Print the Workstream B5 HIPAA / BAA readiness checklist (does not enable HIPAA).
 *
 * Usage: pnpm exec tsx scripts/print-clearcaseiq-sign-hipaa-checklist.ts [lawFirmId]
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import { ensureClearCaseIqSignFeatureToggles } from '../src/lib/esign/clearcaseiq-sign-flags'
import { getClearCaseIqSignHipaaReadiness } from '../src/lib/esign/sign-hipaa-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  const lawFirmId = process.argv[2] || null
  await ensureClearCaseIqSignFeatureToggles()
  const report = await getClearCaseIqSignHipaaReadiness({ lawFirmId })
  console.log(JSON.stringify(report, null, 2))
  if (!report.legalCleared) {
    console.error('\nB5 legal/BAA is still pending_approval. Counsel checklist is in counselChecklist.')
    process.exitCode = 2
  } else if (!report.canTreatAsProductionCleared) {
    console.error('\nLegal cleared but production HIPAA still blocked. See blockers / envHints.')
    process.exitCode = 2
  } else {
    console.error('\nB5 cleared. To flip HIPAA globals: pnpm exec tsx scripts/enable-clearcaseiq-sign-hipaa.ts')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
