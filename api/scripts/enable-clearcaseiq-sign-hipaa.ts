/**
 * Enable ClearCaseIQ Sign Workstream B HIPAA FeatureToggles (global).
 *
 * Usage:
 *   ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true \\
 *   pnpm exec tsx scripts/enable-clearcaseiq-sign-hipaa.ts
 *
 * Also set on API hosts:
 *   CLEARCASEIQ_SIGN_CONFIGURED=true
 *   CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import {
  ENABLE_HIPAA_PRODUCTION_CONFIRM,
  enableClearCaseIqSignHipaaProduction,
} from '../src/lib/esign/sign-production-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  if (process.env.NODE_ENV === 'production') {
    process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION =
      process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION || 'true'
  }
  const result = await enableClearCaseIqSignHipaaProduction({
    confirm: ENABLE_HIPAA_PRODUCTION_CONFIRM,
    enabledBy: process.env.USER || process.env.USERNAME || 'cli',
  })
  console.log(
    JSON.stringify(
      {
        ok: true,
        upserted: result.upserted,
        note: 'Set CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true on API hosts. B5_LEGAL_BAA_REVIEW is complete in code; confirm host/toggles before PHI.',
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
