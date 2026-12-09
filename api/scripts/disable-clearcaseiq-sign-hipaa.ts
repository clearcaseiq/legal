/**
 * Disable ClearCaseIQ Sign Workstream B HIPAA FeatureToggle (global + firm).
 * Does not disable retainer Sign globals.
 *
 * Usage:
 *   pnpm exec tsx scripts/disable-clearcaseiq-sign-hipaa.ts
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import {
  DISABLE_HIPAA_PRODUCTION_CONFIRM,
  disableClearCaseIqSignHipaaProduction,
} from '../src/lib/esign/sign-production-readiness'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  const result = await disableClearCaseIqSignHipaaProduction({
    confirm: DISABLE_HIPAA_PRODUCTION_CONFIRM,
    disabledBy: process.env.USER || process.env.USERNAME || 'cli',
  })
  console.log(
    JSON.stringify(
      {
        ok: true,
        disabled: result.disabled,
        key: result.key,
        note: 'CLEARCASEIQ_SIGN_ENABLED left unchanged. Unset CLEARCASEIQ_SIGN_HIPAA_CAPABLE on hosts if rolling PHI off-platform.',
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
