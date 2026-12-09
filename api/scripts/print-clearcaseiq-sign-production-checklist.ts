/**
 * Print the A20 production rollout checklist (does not enable production).
 *
 * Usage: pnpm exec tsx scripts/print-clearcaseiq-sign-production-checklist.ts [lawFirmId]
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import { ensureClearCaseIqSignFeatureToggles } from '../src/lib/esign/clearcaseiq-sign-flags'
import { getClearCaseIqSignProductionReadiness } from '../src/lib/esign/sign-production-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  const lawFirmId = process.argv[2] || null
  await ensureClearCaseIqSignFeatureToggles()
  const report = await getClearCaseIqSignProductionReadiness({ lawFirmId })
  console.log(JSON.stringify(report, null, 2))
  if (!report.productionApproved) {
    console.error('\nA20 is not approved in code.')
    process.exitCode = 2
  } else if (!report.canEnableProduction) {
    console.error('\nProduction enable is blocked on this host. See blockers / envHints above.')
    process.exitCode = 2
  } else {
    console.error('\nA20 approved. To flip globals: pnpm exec tsx scripts/enable-clearcaseiq-sign-production.ts')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
