/**
 * Ensure ClearCaseIQ Sign FeatureToggle rows exist (disabled by default).
 *
 * Usage: pnpm exec tsx scripts/ensure-clearcaseiq-sign-toggles.ts
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import { ensureClearCaseIqSignFeatureToggles, CLEARCASEIQ_SIGN_FLAGS } from '../src/lib/esign/clearcaseiq-sign-flags'

config({ path: resolve(__dirname, '../.env'), override: false })

async function main() {
  const result = await ensureClearCaseIqSignFeatureToggles()
  console.log(
    JSON.stringify(
      {
        ok: true,
        ...result,
        keys: Object.values(CLEARCASEIQ_SIGN_FLAGS),
        note: 'Toggles are created disabled. Enable in Admin → Configuration for QA only.',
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
