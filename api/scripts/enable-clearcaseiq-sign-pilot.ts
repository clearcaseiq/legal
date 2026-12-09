/**
 * Enable ClearCaseIQ Sign for one law firm on QA (firm-scoped FeatureToggles).
 *
 * Usage:
 *   pnpm exec tsx scripts/enable-clearcaseiq-sign-pilot.ts <lawFirmId>
 *
 * Does not flip global toggles and does not enable production (A20).
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import { ensureClearCaseIqSignFeatureToggles } from '../src/lib/esign/clearcaseiq-sign-flags'
import {
  enableClearCaseIqSignPilotForFirm,
  getClearCaseIqSignPilotReadiness,
} from '../src/lib/esign/sign-pilot-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  const lawFirmId = process.argv[2]
  if (!lawFirmId) {
    console.error('Usage: pnpm exec tsx scripts/enable-clearcaseiq-sign-pilot.ts <lawFirmId>')
    process.exit(1)
  }
  await ensureClearCaseIqSignFeatureToggles()
  const enabled = await enableClearCaseIqSignPilotForFirm(lawFirmId)
  const readiness = await getClearCaseIqSignPilotReadiness({ lawFirmId })
  console.log(
    JSON.stringify(
      {
        ok: true,
        ...enabled,
        readyForInternalPilot: readiness.readyForInternalPilot,
        productionBlocked: readiness.productionBlocked,
        checks: readiness.checks.map((c) => ({ id: c.id, status: c.status })),
        note: 'Also set CLEARCASEIQ_SIGN_CONFIGURED=true on the QA API host. A20 production remains blocked.',
      },
      null,
      2,
    ),
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
