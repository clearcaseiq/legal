import { config } from 'dotenv'
import { resolve } from 'path'

const apiEnvPath = resolve(__dirname, '../.env')
// Deployment/CI-provided variables must win over the developer .env file.
// Overriding them here can silently point a QA or production process at the
// database named in a file baked into the image.
config({ path: apiEnvPath, override: false })

function req(name: string) {
  const v = process.env[name]
  if (!v) throw new Error(`Missing env ${name}`)
  return v
}

export const ENV = {
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  PORT: Number(process.env.PORT ?? 4000),
  /** Bind address — use 0.0.0.0 so phones on the same Wi‑Fi can reach the API (LAN IP). */
  HOST: process.env.HOST ?? '0.0.0.0',
  DATABASE_URL: req('DATABASE_URL'),
  FILE_BUCKET: process.env.FILE_BUCKET ?? 'local',
  JWT_SECRET: req('JWT_SECRET'),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN ?? '7d',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_ANALYSIS_MODEL: process.env.OPENAI_ANALYSIS_MODEL ?? 'gpt-4o-mini',
  /**
   * Stronger model for case-scoped Workflow/Task planning.
   * Defaults to gpt-4o, falling back to OPENAI_ANALYSIS_MODEL if it fails.
   */
  OPENAI_PLANNING_MODEL: process.env.OPENAI_PLANNING_MODEL ?? 'gpt-4o',
  /**
   * Optional model for prose/writing (coach narration, intelligent questions).
   * When unset, those paths use OPENAI_ANALYSIS_MODEL.
   */
  OPENAI_WRITING_MODEL: process.env.OPENAI_WRITING_MODEL,
  /**
   * Demand-letter narration. When unset, falls back to OPENAI_WRITING_MODEL,
   * then OPENAI_PLANNING_MODEL, so existing deployments keep working unchanged.
   */
  OPENAI_DEMAND_MODEL: process.env.OPENAI_DEMAND_MODEL,
  /** Second try for demand narration. When unset, OPENAI_ANALYSIS_MODEL. */
  OPENAI_DEMAND_FALLBACK_MODEL: process.env.OPENAI_DEMAND_FALLBACK_MODEL,
  /** SDK retries per demand model (transient errors only). Bounded to 0-2. */
  OPENAI_DEMAND_MAX_RETRIES: Math.min(2, Math.max(0, Number(process.env.OPENAI_DEMAND_MAX_RETRIES ?? 1) || 0)),
  /** Per-call timeout for demand narration. */
  OPENAI_DEMAND_TIMEOUT_MS: Math.max(5_000, Number(process.env.OPENAI_DEMAND_TIMEOUT_MS ?? 60_000) || 60_000),
  /**
   * When true (default), GPT may adapt the firm workflow snapshot to the case
   * at apply-time (and via the manual adapt endpoint). Fail-safe: blueprint
   * snapshot is kept unchanged if the call fails.
   */
  WORKFLOW_AI_ADAPT: process.env.WORKFLOW_AI_ADAPT !== 'false',
  /** Max patch ops GPT may propose per workflow adapt (default 18). */
  WORKFLOW_AI_ADAPT_MAX_OPS: Math.max(1, Number(process.env.WORKFLOW_AI_ADAPT_MAX_OPS ?? 18) || 18),
  /** Max add ops within that budget (default 8). */
  WORKFLOW_AI_ADAPT_MAX_ADDS: Math.max(0, Number(process.env.WORKFLOW_AI_ADAPT_MAX_ADDS ?? 8) || 8),
  /**
   * When true (default), coach sync re-runs workflow adapt if open gap keys
   * changed since the last successful adapt. Debounced by
   * WORKFLOW_AI_ADAPT_GAP_COOLDOWN_MS.
   */
  WORKFLOW_AI_ADAPT_ON_GAP_CHANGE: process.env.WORKFLOW_AI_ADAPT_ON_GAP_CHANGE !== 'false',
  /** Minimum ms between automatic gap-change adapts (default 15 minutes). */
  WORKFLOW_AI_ADAPT_GAP_COOLDOWN_MS: Math.max(
    0,
    Number(process.env.WORKFLOW_AI_ADAPT_GAP_COOLDOWN_MS ?? 15 * 60 * 1000) || 15 * 60 * 1000,
  ),
  /**
   * When false (default), LLM case prompts are gap-keys-only: no incident
   * narrative, injuries, treatment text, or other medical detail. Set true
   * only after a HIPAA BAA is in place with the active LLM vendor and counsel
   * has approved sending PHI in prompts. Contact PII is always redacted.
   */
  LLM_ALLOW_PHI: process.env.LLM_ALLOW_PHI === 'true',
  // Baichuan (optional OpenAI-compatible bake-off / experiment provider).
  BAICHUAN_API_KEY: process.env.BAICHUAN_API_KEY,
  BAICHUAN_BASE_URL: process.env.BAICHUAN_BASE_URL ?? 'https://api.baichuan-ai.com/v1',
  BAICHUAN_MODEL: process.env.BAICHUAN_MODEL ?? 'Baichuan4-Air',
  // DeepSeek (optional OpenAI-compatible bake-off / experiment provider).
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/v1',
  DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
  ROSE_LLM_MODEL: process.env.ROSE_LLM_MODEL,
  // Anthropic Claude (optional) — incident extraction + planning bake-off.
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001',
  /** Peer to OPENAI_PLANNING_MODEL for workflow-adapt bake-offs (defaults to Sonnet). */
  ANTHROPIC_PLANNING_MODEL: process.env.ANTHROPIC_PLANNING_MODEL ?? 'claude-sonnet-4-5',
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
  ML_SERVICE_URL: process.env.ML_SERVICE_URL,
  ML_PREDICTION_MODE: process.env.ML_PREDICTION_MODE ?? 'fallback',
  ML_REQUEST_TIMEOUT_MS: Number(process.env.ML_REQUEST_TIMEOUT_MS ?? 5000),
  ML_RETRIEVAL_ENABLED: process.env.ML_RETRIEVAL_ENABLED === 'true',
  ML_RETRIEVAL_TOP_K: Number(process.env.ML_RETRIEVAL_TOP_K ?? 4),
  ML_PROMPT_VERSION: process.env.ML_PROMPT_VERSION ?? 'legal-grounded-v1',
  // Optional JSON of valuation calibration coefficients (see lib/valuation-config.ts).
  // Overrides data/valuation-calibration.json; defaults to identity (no change).
  VALUATION_CALIBRATION: process.env.VALUATION_CALIBRATION,
  /** Generates persisted calibration candidates only; never activates them. Default off. */
  CORRECTION_RECALIBRATION_SCHEDULER_ENABLED:
    process.env.CORRECTION_RECALIBRATION_SCHEDULER_ENABLED === 'true',
  API_URL: process.env.API_URL ?? 'http://localhost:4000',
  /**
   * Public base URL of the web app.
   *
   * Read it through `lib/app-url` rather than from here. This entry keeps a
   * localhost default, which is correct for local work but became the source of
   * localhost links in production email; `webBaseUrl()` refuses that default
   * when NODE_ENV is production. Kept only for CORS, which needs the raw value.
   */
  WEB_URL: process.env.WEB_URL ?? 'http://localhost:5174',
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_PUBLISHABLE_KEY: process.env.STRIPE_PUBLISHABLE_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_PLATFORM_SUBSCRIPTION_PRICE_ID: process.env.STRIPE_PLATFORM_SUBSCRIPTION_PRICE_ID,
  STRIPE_LEAD_CREDIT_PRICE_ID: process.env.STRIPE_LEAD_CREDIT_PRICE_ID,
  // ---- E-signature (retainers, HIPAA authorizations) ----
  /** Default provider: 'dropbox_sign' | 'documenso'. Adapters in lib/esign/. */
  ESIGN_PROVIDER: process.env.ESIGN_PROVIDER,
  /** Dropbox Sign (HelloSign) API key. */
  DROPBOX_SIGN_API_KEY: process.env.DROPBOX_SIGN_API_KEY,
  /**
   * Force Dropbox Sign test_mode on/off regardless of NODE_ENV. Set to true to
   * send free non-binding test requests even from a production build (e.g. EC2
   * without a paid API plan). Leave unset to follow NODE_ENV (test in dev, live
   * in production).
   */
  DROPBOX_SIGN_TEST_MODE: process.env.DROPBOX_SIGN_TEST_MODE,
  // Nothing here sets the name or mailbox on signature-request emails. That is
  // a property of the account the API key belongs to; see lib/esign/dropbox-sign.ts.
  /** Self-hosted Documenso v2 API base, e.g. https://sign.yourfirm.com/api/v2. */
  DOCUMENSO_API_URL: process.env.DOCUMENSO_API_URL,
  DOCUMENSO_API_KEY: process.env.DOCUMENSO_API_KEY,
  /** Shared secret verified against the Documenso webhook header. */
  DOCUMENSO_WEBHOOK_SECRET: process.env.DOCUMENSO_WEBHOOK_SECRET,
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  /**
   * Server-side key for Places API (New), used by firm discovery. Must be
   * restricted to the Places API and to the server's IP — this key spends money
   * per request and must never reach the browser.
   */
  GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY,
  /**
   * Server-side key for the Geocoding API, used to resolve ZIP centre points for
   * provider radius search. Falls back to GOOGLE_PLACES_API_KEY, which only works
   * if the Geocoding API is enabled on that same project. With neither set,
   * radius search reports that it could not be applied rather than guessing.
   */
  GOOGLE_GEOCODING_API_KEY: process.env.GOOGLE_GEOCODING_API_KEY,
  GOOGLE_CALENDAR_CLIENT_ID: process.env.GOOGLE_CALENDAR_CLIENT_ID,
  GOOGLE_CALENDAR_CLIENT_SECRET: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
  GOOGLE_CALENDAR_REDIRECT_URI: process.env.GOOGLE_CALENDAR_REDIRECT_URI,
  GOOGLE_CALENDAR_WEBHOOK_URI: process.env.GOOGLE_CALENDAR_WEBHOOK_URI,
  MICROSOFT_CALENDAR_CLIENT_ID: process.env.MICROSOFT_CALENDAR_CLIENT_ID,
  MICROSOFT_CALENDAR_CLIENT_SECRET: process.env.MICROSOFT_CALENDAR_CLIENT_SECRET,
  MICROSOFT_CALENDAR_REDIRECT_URI: process.env.MICROSOFT_CALENDAR_REDIRECT_URI,
  MICROSOFT_CALENDAR_WEBHOOK_URI: process.env.MICROSOFT_CALENDAR_WEBHOOK_URI,
  CALENDAR_WEBHOOK_RENEWAL_ENABLED: process.env.CALENDAR_WEBHOOK_RENEWAL_ENABLED !== 'false',
  CALENDAR_WEBHOOK_RENEWAL_INTERVAL_MS: Number(process.env.CALENDAR_WEBHOOK_RENEWAL_INTERVAL_MS ?? 15 * 60 * 1000),
  // ---- Zoom (per-attorney OAuth) ----
  /** Zoom Marketplace OAuth app credentials (User-managed app). */
  ZOOM_CLIENT_ID: process.env.ZOOM_CLIENT_ID,
  ZOOM_CLIENT_SECRET: process.env.ZOOM_CLIENT_SECRET,
  /** Defaults to `${API_URL}/v1/attorney-zoom/callback` when unset. */
  ZOOM_REDIRECT_URI: process.env.ZOOM_REDIRECT_URI,
  /** Secret token from the Marketplace app's Event Subscriptions (meeting.started/ended). */
  ZOOM_WEBHOOK_SECRET_TOKEN: process.env.ZOOM_WEBHOOK_SECRET_TOKEN,
  /** 'true' runs video calls inside the platform via the Zoom Meeting SDK. */
  ZOOM_EMBED_ENABLED: process.env.ZOOM_EMBED_ENABLED,
  /** Meeting SDK credentials; default to the OAuth client id/secret (General app). */
  ZOOM_SDK_KEY: process.env.ZOOM_SDK_KEY,
  ZOOM_SDK_SECRET: process.env.ZOOM_SDK_SECRET,
  APPLE_CLIENT_ID: process.env.APPLE_CLIENT_ID,
  APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
  APPLE_KEY_ID: process.env.APPLE_KEY_ID,
  APPLE_PRIVATE_KEY: process.env.APPLE_PRIVATE_KEY,
  // ---- CMS integrations (Phase 0+) ----
  /** Key used to encrypt CMS tokens at rest; falls back to JWT_SECRET if unset. */
  CMS_TOKEN_ENCRYPTION_KEY: process.env.CMS_TOKEN_ENCRYPTION_KEY,
  /**
   * Clio Manage API (OAuth 2.0 Authorization Code). Self-serve developer app.
   *
   * Pull sync additionally needs the developer app to hold read permission on
   * Matters and Contacts. Clio grants scopes from the app's configuration
   * rather than the authorize request, so an app set up for export only will
   * connect fine and then 403 the first time it tries to read a caseload back.
   */
  CLIO_CLIENT_ID: process.env.CLIO_CLIENT_ID,
  CLIO_CLIENT_SECRET: process.env.CLIO_CLIENT_SECRET,
  CLIO_REDIRECT_URI: process.env.CLIO_REDIRECT_URI,
  /** Region base, e.g. https://app.clio.com (US) or https://eu.app.clio.com. */
  CLIO_API_BASE: process.env.CLIO_API_BASE ?? 'https://app.clio.com',
  /** Filevine API gateway. Client id/secret are issued by Filevine Partnerships. */
  FILEVINE_CLIENT_ID: process.env.FILEVINE_CLIENT_ID,
  FILEVINE_CLIENT_SECRET: process.env.FILEVINE_CLIENT_SECRET,
  FILEVINE_PAT: process.env.FILEVINE_PAT,
  FILEVINE_IDENTITY_BASE: process.env.FILEVINE_IDENTITY_BASE ?? 'https://identity.filevine.com',
  FILEVINE_API_BASE: process.env.FILEVINE_API_BASE ?? 'https://api.filevineapp.com',
  /** SmartAdvocate — partner program; base URL is firm-specific. */
  SMARTADVOCATE_API_BASE: process.env.SMARTADVOCATE_API_BASE,
  SMARTADVOCATE_API_KEY: process.env.SMARTADVOCATE_API_KEY,
  /** CasePeer (8am) — partner program. */
  CASEPEER_API_BASE: process.env.CASEPEER_API_BASE ?? 'https://api.casepeer.com',
  CASEPEER_API_KEY: process.env.CASEPEER_API_KEY,
  // ---- Transactional email ----
  /** AWS region for SES (and other AWS SDK clients). */
  AWS_REGION: process.env.AWS_REGION ?? 'us-east-1',
  /** Email provider: 'ses' | 'resend'. Auto-detects when unset (SES if SES_FROM_EMAIL set). */
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  /** Verified SES sender identity, e.g. "ClearCaseIQ <noreply@clearcaseiq.com>". */
  SES_FROM_EMAIL: process.env.SES_FROM_EMAIL,
  /** Optional SES configuration set for engagement/bounce tracking. */
  SES_CONFIGURATION_SET: process.env.SES_CONFIGURATION_SET,
  /** Comma-separated emails treated as admin in JWT role resolution */
  /**
   * No default in production: the dev fallback is on a domain we do not own, and
   * whoever controls an allowlisted inbox controls admin.
   */
  ADMIN_EMAILS: process.env.ADMIN_EMAILS ?? (process.env.NODE_ENV === 'production' ? '' : 'admin@caseiq.com'),
  /**
   * When true, sensitive plaintiff routes require user.emailVerified. On unless
   * explicitly 'false'. Admin, attorney, staff and specialist sign-in requires a
   * verified email regardless of this flag.
   */
  REQUIRE_EMAIL_VERIFICATION: process.env.REQUIRE_EMAIL_VERIFICATION !== 'false',
  /**
   * Roles (as resolved by `resolveUserRole`) that must complete TOTP MFA before
   * their session token reaches anything but the MFA endpoints.
   */
  MFA_REQUIRED_ROLES: (process.env.MFA_REQUIRED_ROLES ?? 'admin,attorney')
    .split(',')
    .map((role) => role.trim().toLowerCase())
    .filter(Boolean),
  // ---- Recorded calls (Amazon Connect + Contact Lens + Transcribe) ----
  /**
   * Region the Amazon Connect instance lives in. This is often different from
   * AWS_REGION (Textract/SES): Connect + its recordings S3 bucket + Transcribe
   * for those recordings must all target the instance region. Defaults to
   * AWS_REGION when unset.
   */
  CONNECT_REGION: process.env.CONNECT_REGION ?? process.env.AWS_REGION ?? 'us-east-1',
  /** Amazon Connect instance id (UUID) that places the outbound calls. */
  CONNECT_INSTANCE_ID: process.env.CONNECT_INSTANCE_ID,
  /**
   * Contact flow that bridges plaintiff -> attorney, plays the recording
   * disclosure, and enables recording + Contact Lens. Its ARN/id from the
   * Connect console.
   */
  CONNECT_CONTACT_FLOW_ID: process.env.CONNECT_CONTACT_FLOW_ID,
  /** Claimed Connect phone number used as the caller id (E.164). */
  CONNECT_SOURCE_PHONE_NUMBER: process.env.CONNECT_SOURCE_PHONE_NUMBER,
  /** Optional Connect queue id for outbound. */
  CONNECT_QUEUE_ID: process.env.CONNECT_QUEUE_ID,
  /** S3 bucket where Connect writes call recordings + Contact Lens output. */
  CONNECT_RECORDINGS_BUCKET: process.env.CONNECT_RECORDINGS_BUCKET,
  /** Fallback transcription language for Amazon Transcribe. */
  CALL_TRANSCRIBE_LANGUAGE: process.env.CALL_TRANSCRIBE_LANGUAGE ?? 'en-US',
  /** Master switch to enable the recorded-calls feature in the UI/API. */
  CALLS_ENABLED: process.env.CALLS_ENABLED !== 'false',
  /**
   * Where bar-licence lookups get their answers: 'live' (the California State
   * Bar) or 'mock' (the fixture table in lib/state-bar-mock.ts).
   *
   * Explicit rather than derived from NODE_ENV, following DROPBOX_SIGN_TEST_MODE,
   * so serving fabricated licence records is always a deliberate act. See the
   * boot guard below for why it cannot be one in production.
   */
  STATE_BAR_LOOKUP_MODE: (process.env.STATE_BAR_LOOKUP_MODE ?? 'live').trim().toLowerCase(),
}

if (ENV.STATE_BAR_LOOKUP_MODE !== 'live' && ENV.STATE_BAR_LOOKUP_MODE !== 'mock') {
  throw new Error(
    `STATE_BAR_LOOKUP_MODE must be 'live' or 'mock', got '${ENV.STATE_BAR_LOOKUP_MODE}'. ` +
      'Refusing to guess, because the wrong guess either fabricates licence records or ' +
      'quietly stops mocking a test environment.',
  )
}

// A production API serving mock licence records would hand a "California Bar
// Verified" badge to anyone who typed a TEST-CA- number. Failing at boot is the
// only way this cannot be true without anyone noticing.
if (ENV.STATE_BAR_LOOKUP_MODE === 'mock' && ENV.NODE_ENV === 'production') {
  throw new Error(
    'STATE_BAR_LOOKUP_MODE=mock is refused when NODE_ENV=production. Mock lookups ' +
      'fabricate State Bar records, so a production deployment would verify attorney ' +
      'licences that do not exist.',
  )
}
