/**
 * Enable ClearCaseIQ Sign global FeatureToggles (A20 production cutover).
 *
 * Usage:
 *   ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true \\
 *   pnpm exec tsx scripts/enable-clearcaseiq-sign-production.ts
 *
 * Also set CLEARCASEIQ_SIGN_CONFIGURED=true on API hosts.
 * Does not migrate HIPAA (Workstream B).
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import {
  ENABLE_PRODUCTION_CONFIRM,
  enableClearCaseIqSignProductionGlobals,
} from '../src/lib/esign/sign-production-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  if (process.env.NODE_ENV === 'production') {
    process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION =
      process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION || 'true'
  }
  const result = await enableClearCaseIqSignProductionGlobals({
    confirm: ENABLE_PRODUCTION_CONFIRM,
    enabledBy: process.env.USER || process.env.USERNAME || 'cli',
  })
  console.log(
    JSON.stringify(
      {
        ok: true,
        upserted: result.upserted,
        productionApproved: result.readiness.productionApproved,
        canEnableProduction: result.readiness.canEnableProduction,
        envHints: result.readiness.envHints,
        note: 'Set CLEARCASEIQ_SIGN_CONFIGURED=true on API hosts. HIPAA still needs CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true + enable-clearcaseiq-sign-hipaa.ts (or Admin → Enable HIPAA).',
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
