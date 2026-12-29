import { defineConfig } from 'vitest/config'

/** Database suites run only against a throwaway local server (see scripts/with-test-db.mjs). */
function loopbackOnly(name: string): string {
  const url = process.env[name]
  if (!url) return ''
  const host = new URL(url).hostname
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    throw new Error(`${name} points at ${host}. Tests may only use a database on this machine.`)
  }
  return url
}

const lineageUrl = loopbackOnly('LINEAGE_QA_DATABASE_URL')

/** Blank, not unset: dotenv fills an unset key from .env but leaves a blank one alone. */
const DISABLED = [
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'BAICHUAN_API_KEY', 'DEEPSEEK_API_KEY', 'ML_SERVICE_URL',
  'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET',
  'EMAIL_PROVIDER', 'RESEND_API_KEY', 'SES_FROM_EMAIL', 'SMS_PROVIDER',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN',
  'DOCUMENSO_API_KEY', 'DOCUMO_API_KEY', 'DROPBOX_SIGN_API_KEY', 'RECORDS_PARTNER_API_KEY',
  'CLIO_CLIENT_SECRET', 'FILEVINE_CLIENT_SECRET', 'SMARTADVOCATE_API_KEY', 'CASEPEER_API_KEY',
  'GOOGLE_PLACES_API_KEY', 'GOOGLE_GEOCODING_API_KEY', 'GOOGLE_ADS_DEVELOPER_TOKEN',
  'REDIS_URL', 'SENTRY_DSN', 'AWS_PROFILE', 'AWS_SESSION_TOKEN',
]

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    env: {
      ...Object.fromEntries(DISABLED.map((name) => [name, ''])),
      NODE_ENV: 'test',
      // Prisma is mocked. Port 1 refuses connections, so a missed mock fails
      // here instead of reaching whatever database the shell or .env names.
      DATABASE_URL: lineageUrl || 'postgresql://test:test@127.0.0.1:1/unit_tests_use_mocks',
      LINEAGE_QA_DATABASE_URL: lineageUrl,
      DEMAND_LOCK_PG_URL: loopbackOnly('DEMAND_LOCK_PG_URL'),
      JWT_SECRET: 'test-only-not-a-real-secret',
      AWS_ACCESS_KEY_ID: 'test',
      AWS_SECRET_ACCESS_KEY: 'test',
      AWS_EC2_METADATA_DISABLED: 'true',
      // Suites that sign tokens directly would otherwise all need an MFA step;
      // auth.mfa.test.ts turns enforcement on for itself.
      MFA_REQUIRED_ROLES: '',
    },
    include: ['src/**/*.test.ts'],
    /** Large `buildApp()` imports keep memory predictable in CI and on Windows. */
    fileParallelism: false,
    maxConcurrency: 1,
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
  },
})
