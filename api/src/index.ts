import './lib/node-dom-polyfills'
import './load-env'
import { flushErrorReporting, initErrorReporting } from './lib/error-reporting'
import { buildApp } from './build-app'
import { ENV } from './env'
import { logger } from './lib/logger'
import { prisma } from './lib/prisma'
import { renewCalendarWebhookSubscriptions } from './lib/calendar-sync'
import { runAppointmentEngagementSweep } from './lib/appointment-engagement'
import { retryPendingPlatformNotifications } from './lib/platform-notifications'
import { runIntakeAbandonmentSweep } from './lib/intake-abandonment'
import { runReportReadySweep } from './lib/report-ready'
import { runRoutingEscalationSweep } from './lib/routing-escalation-sweep'
import { runOfferExpirySweep } from './lib/offer-expiry-sweep'
import { runRoutingStallSweep } from './lib/routing-stall-sweep'
import { runCaseReminderSweep } from './lib/case-reminder-sweep'
import { runSolExpirySweep } from './lib/sol-expiry-sweep'
import { runEsignEnvelopeSweep } from './lib/esign-envelope-sweep'
import {
  runSignFinalizationSweep,
  runSignExpirySweep,
  runSignAutoReminderSweep,
} from './lib/esign/sign-envelope-service'
import { runSignatureNotificationSweep } from './lib/esign/signature-notification-outbox'
import { runAiCaseManagerSweep, isAiCaseManagerEnabled } from './lib/ai-case-manager-sweep'
import { startCaseAiWorker } from './lib/case-ai-lifecycle'
import { startCoachTaskSyncWorker } from './lib/case-coach-task-sync'
import { runActivityCanarySweep, isActivityCanaryEnabled } from './lib/activity-canary-sweep'
import { sweepRawUsageEvents } from './lib/attorney-usage'
import { runErrorRateSweep, isErrorRateMonitorEnabled } from './lib/error-rate-monitor'
import { runAdsConversionSweep } from './lib/ads-conversion-sweep'
import { runClaimInviteSweep } from './lib/claim-invite-campaign'
import { runIntakeLeadIpPurge } from './lib/intake-lead-ip-retention'
import { isGoogleAdsConfigured } from './lib/google-ads-conversions'
import { runInboundSyncSweep, SYNC_INTERVAL_MS } from './lib/cms/inbound-sync-sweep'
import { runEvidenceProcessingSweep } from './lib/evidence-processing-sweep'
import { sweepDemandPackages } from './lib/demand-package-jobs'
import { sweepDataExports } from './lib/data-export-jobs'
import { sweepDeliveryJobs } from './lib/delivery/jobs'
import { runInsuranceFollowUps } from './lib/insurance-workbench'
import { reconcileAllAttorneyRatingAggregates } from './lib/attorney-rating-aggregates'
import { beginSweep, registerSweep } from './lib/ops-status'
import { startSchedulerLeadership, stopSchedulerLeadership } from './lib/scheduler-leader'
import { closeRealtime, initRealtime } from './lib/realtime'
import { createCalibrationRun, hydratePersistedCalibration } from './lib/correction-learning'

if (initErrorReporting()) {
  logger.info('Error reporting enabled (Sentry)')
} else {
  logger.warn('Error reporting disabled: SENTRY_DSN is not set')
}

const app = buildApp()

let calendarWebhookRenewalTimer: NodeJS.Timeout | null = null
let appointmentEngagementTimer: NodeJS.Timeout | null = null
let notificationRetryTimer: NodeJS.Timeout | null = null
let intakeAbandonmentTimer: NodeJS.Timeout | null = null
let reportReadyTimer: NodeJS.Timeout | null = null
let routingEscalationTimer: NodeJS.Timeout | null = null
let offerExpiryTimer: NodeJS.Timeout | null = null
let routingStallTimer: NodeJS.Timeout | null = null
let caseReminderTimer: NodeJS.Timeout | null = null
let solExpiryTimer: NodeJS.Timeout | null = null
let esignEnvelopeTimer: NodeJS.Timeout | null = null
let signFinalizationTimer: NodeJS.Timeout | null = null
let signExpiryTimer: NodeJS.Timeout | null = null
let signAutoReminderTimer: NodeJS.Timeout | null = null
let signNotificationTimer: NodeJS.Timeout | null = null
let aiCaseManagerTimer: NodeJS.Timeout | null = null
let activityCanaryTimer: NodeJS.Timeout | null = null
let usageRetentionTimer: NodeJS.Timeout | null = null
let errorRateTimer: NodeJS.Timeout | null = null
let adsConversionTimer: NodeJS.Timeout | null = null
let claimInviteTimer: NodeJS.Timeout | null = null
let inboundSyncTimer: NodeJS.Timeout | null = null
let evidenceProcessingTimer: NodeJS.Timeout | null = null
let demandPackageTimer: NodeJS.Timeout | null = null
let dataExportTimer: NodeJS.Timeout | null = null
let insuranceFollowUpTimer: NodeJS.Timeout | null = null
let intakeLeadIpPurgeTimer: NodeJS.Timeout | null = null
let correctionRecalibrationTimer: NodeJS.Timeout | null = null
let deliveryJobTimer: NodeJS.Timeout | null = null

async function runCorrectionRecalibrationLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('correction-recalibration')
  try {
    const run = await createCalibrationRun(null)
    sweep.succeed()
    logger.info('Governed recalibration candidate created', { trigger, runId: run.id })
  } catch (error) {
    sweep.fail(error)
    logger.warn('Governed recalibration candidate was not created', { trigger, error })
  }
}

function startCorrectionRecalibrationLoop() {
  const intervalMs = 24 * 60 * 60 * 1000
  if (!ENV.CORRECTION_RECALIBRATION_SCHEDULER_ENABLED) {
    registerSweep('correction-recalibration', { label: 'Governed valuation recalibration', enabled: false })
    return
  }
  registerSweep('correction-recalibration', {
    label: 'Governed valuation recalibration',
    enabled: true,
    intervalMs,
  })
  void runCorrectionRecalibrationLoop('startup')
  correctionRecalibrationTimer = setInterval(() => void runCorrectionRecalibrationLoop('interval'), intervalMs)
}

async function runCalendarWebhookRenewalSweep(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('calendar-webhook-renewal')
  try {
    const result = await renewCalendarWebhookSubscriptions()
    sweep.succeed()
    if (result.processedCount > 0 || trigger === 'startup') {
      logger.info('Calendar webhook renewal sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Calendar webhook renewal sweep failed', { error, trigger })
  }
}

function startCalendarWebhookRenewalLoop() {
  if (!ENV.CALENDAR_WEBHOOK_RENEWAL_ENABLED) {
    registerSweep('calendar-webhook-renewal', { label: 'Calendar webhook renewal', enabled: false })
    logger.info('Calendar webhook renewal loop disabled')
    return
  }

  const intervalMs = Math.max(60_000, ENV.CALENDAR_WEBHOOK_RENEWAL_INTERVAL_MS)
  registerSweep('calendar-webhook-renewal', {
    label: 'Calendar webhook renewal',
    enabled: true,
    intervalMs,
  })
  void runCalendarWebhookRenewalSweep('startup')
  calendarWebhookRenewalTimer = setInterval(() => {
    void runCalendarWebhookRenewalSweep('interval')
  }, intervalMs)
}

async function runAppointmentEngagementLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('appointment-engagement')
  try {
    const result = await runAppointmentEngagementSweep()
    sweep.succeed()
    if (result.sentCount > 0 || trigger === 'startup') {
      logger.info('Appointment engagement sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Appointment engagement sweep failed', { error, trigger })
  }
}

function startAppointmentEngagementLoop() {
  const intervalMs = 5 * 60 * 1000
  registerSweep('appointment-engagement', {
    label: 'Appointment engagement',
    enabled: true,
    intervalMs,
  })
  void runAppointmentEngagementLoop('startup')
  appointmentEngagementTimer = setInterval(() => {
    void runAppointmentEngagementLoop('interval')
  }, intervalMs)
}

async function runNotificationRetryLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('notification-retry')
  try {
    const result = await retryPendingPlatformNotifications()
    sweep.succeed()
    if (result.attemptedCount > 0 || trigger === 'startup') {
      logger.info('Notification retry sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Notification retry sweep failed', { error, trigger })
  }
}

function startNotificationRetryLoop() {
  const intervalMs = 60 * 1000
  registerSweep('notification-retry', {
    label: 'Notification retry',
    enabled: true,
    intervalMs,
  })
  void runNotificationRetryLoop('startup')
  notificationRetryTimer = setInterval(() => {
    void runNotificationRetryLoop('interval')
  }, intervalMs)
}

async function runIntakeAbandonmentLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('intake-abandonment')
  try {
    const result = await runIntakeAbandonmentSweep()
    sweep.succeed()
    if (result.sent > 0 || trigger === 'startup') {
      logger.info('Intake abandonment sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Intake abandonment sweep failed', { error, trigger })
  }
}

function startIntakeAbandonmentLoop() {
  const intervalMs = 10 * 60 * 1000
  // Off by default: the copy is now SB 37 clean, but the message still cannot
  // carry the responsible-party disclosure § 6157.2(b) requires until this
  // platform's status under § 6155 is settled. See intake-abandonment.ts. The
  // sweep still registers so the admin ops view shows it disabled, not missing.
  if (process.env.INTAKE_ABANDONMENT_OUTREACH_ENABLED !== 'true') {
    registerSweep('intake-abandonment', { label: 'Intake abandonment', enabled: false })
    logger.warn('Intake abandonment outreach is disabled', {
      reason: 'SB 37 § 6157.2(b) disclosure pending — set INTAKE_ABANDONMENT_OUTREACH_ENABLED=true to re-enable',
    })
    return
  }
  registerSweep('intake-abandonment', {
    label: 'Intake abandonment',
    enabled: true,
    intervalMs,
  })
  void runIntakeAbandonmentLoop('startup')
  intakeAbandonmentTimer = setInterval(() => {
    void runIntakeAbandonmentLoop('interval')
  }, intervalMs)
}

async function runReportReadyLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('report-ready')
  try {
    const result = await runReportReadySweep()
    sweep.succeed()
    if (result.sent > 0 || result.superseded > 0 || trigger === 'startup') {
      logger.info('Report-ready sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Report-ready sweep failed', { error, trigger })
  }
}

function startReportReadyLoop() {
  // A fraction of the deferral window, so the email lands close to when it came
  // due rather than up to a full interval late.
  const intervalMs = 3 * 60 * 1000
  registerSweep('report-ready', { label: 'Case report ready email', enabled: true, intervalMs })
  void runReportReadyLoop('startup')
  reportReadyTimer = setInterval(() => {
    void runReportReadyLoop('interval')
  }, intervalMs)
}

async function runRoutingEscalationLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('routing-escalation')
  try {
    const result = await runRoutingEscalationSweep()
    sweep.succeed()
    if (result.processed > 0 || trigger === 'startup') {
      logger.info('Routing escalation sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Routing escalation sweep failed', { error, trigger })
  }
}

function startRoutingEscalationLoop() {
  const intervalMs = 10 * 60 * 1000
  registerSweep('routing-escalation', {
    label: 'Routing escalation',
    enabled: true,
    intervalMs,
  })
  void runRoutingEscalationLoop('startup')
  routingEscalationTimer = setInterval(() => {
    void runRoutingEscalationLoop('interval')
  }, intervalMs)
}

async function runOfferExpiryLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('offer-expiry')
  try {
    const result = await runOfferExpirySweep()
    sweep.succeed()
    if (result.expired > 0 || trigger === 'startup') {
      logger.info('Offer expiry sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Offer expiry sweep failed', { error, trigger })
  }
}

function startOfferExpiryLoop() {
  // Attorney response windows are short (minutes). Sweep every 15s so a lapsed
  // offer is re-routed to the next attorney quickly (CP-606) without hammering
  // the DB — the sweep is idempotent and usually finds nothing to expire.
  const intervalMs = 15 * 1000
  registerSweep('offer-expiry', { label: 'Offer expiry', enabled: true, intervalMs })
  void runOfferExpiryLoop('startup')
  offerExpiryTimer = setInterval(() => {
    void runOfferExpiryLoop('interval')
  }, intervalMs)
}

async function runRoutingStallLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('routing-stall')
  try {
    const result = await runRoutingStallSweep()
    sweep.succeed()
    if (result.stalled > 0 || trigger === 'startup') {
      logger.info('Routing stall sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Routing stall sweep failed', { error, trigger })
  }
}

function startRoutingStallLoop() {
  // A stalled case is already stuck, so finding it a few minutes sooner changes
  // nothing; the scan is the expensive part and hourly keeps it cheap.
  const intervalMs = 60 * 60 * 1000
  registerSweep('routing-stall', { label: 'Stalled routing reconciliation', enabled: true, intervalMs })
  void runRoutingStallLoop('startup')
  routingStallTimer = setInterval(() => {
    void runRoutingStallLoop('interval')
  }, intervalMs)
}

async function runSolExpiryLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('sol-expiry')
  try {
    const result = await runSolExpirySweep()
    sweep.succeed()
    if (result.held > 0 || result.notified > 0 || trigger === 'startup') {
      logger.info('SOL expiry sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('SOL expiry sweep failed', { error, trigger })
  }
}

function startSolExpiryLoop() {
  // The SOL moves a day at a time, so hourly is ample and keeps the scan cheap.
  const intervalMs = 60 * 60 * 1000
  registerSweep('sol-expiry', { label: 'Statute of limitations expiry', enabled: true, intervalMs })
  void runSolExpiryLoop('startup')
  solExpiryTimer = setInterval(() => {
    void runSolExpiryLoop('interval')
  }, intervalMs)
}

async function runEsignEnvelopeLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('esign-envelope')
  try {
    const result = await runEsignEnvelopeSweep()
    sweep.succeed()
    if (result.advanced > 0 || trigger === 'startup') {
      logger.info('E-sign envelope sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('E-sign envelope sweep failed', {
      trigger,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startEsignEnvelopeLoop() {
  // A signature the webhook missed holds up the whole case spine, so this is
  // the reconciliation worth running often. Ten minutes keeps the provider's
  // rate limit comfortable while bounding how long a signed retainer can sit
  // unnoticed.
  const intervalMs = 10 * 60 * 1000
  registerSweep('esign-envelope', { label: 'E-signature envelope reconciliation', enabled: true, intervalMs })
  void runEsignEnvelopeLoop('startup')
  esignEnvelopeTimer = setInterval(() => {
    void runEsignEnvelopeLoop('interval')
  }, intervalMs)
}

async function runSignFinalizationLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('sign-finalization')
  try {
    const result = await runSignFinalizationSweep()
    sweep.succeed()
    if (result.finalized > 0 || result.failed > 0 || result.dead > 0 || trigger === 'startup') {
      logger.info('ClearCaseIQ Sign finalization sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('ClearCaseIQ Sign finalization sweep failed', {
      trigger,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startSignFinalizationLoop() {
  const intervalMs = 60 * 1000
  registerSweep('sign-finalization', {
    label: 'ClearCaseIQ Sign PDF seal / certificate of completion',
    enabled: true,
    intervalMs,
  })
  void runSignFinalizationLoop('startup')
  signFinalizationTimer = setInterval(() => {
    void runSignFinalizationLoop('interval')
  }, intervalMs)
}

async function runSignExpiryLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('sign-expiry')
  try {
    const result = await runSignExpirySweep()
    sweep.succeed()
    if (result.expired > 0 || trigger === 'startup') {
      logger.info('ClearCaseIQ Sign expiry sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('ClearCaseIQ Sign expiry sweep failed', {
      trigger,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startSignExpiryLoop() {
  const intervalMs = 15 * 60 * 1000
  registerSweep('sign-expiry', {
    label: 'ClearCaseIQ Sign envelope expiry',
    enabled: true,
    intervalMs,
  })
  void runSignExpiryLoop('startup')
  signExpiryTimer = setInterval(() => {
    void runSignExpiryLoop('interval')
  }, intervalMs)
}

async function runSignAutoReminderLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('sign-auto-reminder')
  try {
    const result = await runSignAutoReminderSweep()
    sweep.succeed()
    if (result.reminded > 0 || trigger === 'startup') {
      logger.info('ClearCaseIQ Sign auto-reminder sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('ClearCaseIQ Sign auto-reminder sweep failed', {
      trigger,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startSignAutoReminderLoop() {
  const intervalMs = 60 * 60 * 1000
  registerSweep('sign-auto-reminder', {
    label: 'ClearCaseIQ Sign unsigned plaintiff auto reminders',
    enabled: true,
    intervalMs,
  })
  void runSignAutoReminderLoop('startup')
  signAutoReminderTimer = setInterval(() => {
    void runSignAutoReminderLoop('interval')
  }, intervalMs)
}

async function runSignNotificationLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('sign-notifications')
  try {
    const result = await runSignatureNotificationSweep()
    sweep.succeed()
    if (result.sent > 0 || result.failed > 0 || trigger === 'startup') {
      logger.info('ClearCaseIQ Sign notification sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('ClearCaseIQ Sign notification sweep failed', {
      trigger,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startSignNotificationLoop() {
  const intervalMs = 5 * 60 * 1000
  registerSweep('sign-notifications', {
    label: 'ClearCaseIQ Sign notification outbox',
    enabled: true,
    intervalMs,
  })
  void runSignNotificationLoop('startup')
  signNotificationTimer = setInterval(() => {
    void runSignNotificationLoop('interval')
  }, intervalMs)
}

async function runCaseReminderLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('case-reminder')
  try {
    const result = await runCaseReminderSweep()
    sweep.succeed()
    if (result.sent > 0 || result.failed > 0 || trigger === 'startup') {
      logger.info('Case reminder sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Case reminder sweep failed', { error, trigger })
  }
}

function startCaseReminderLoop() {
  const intervalMs = 5 * 60 * 1000
  registerSweep('case-reminder', { label: 'Case reminders', enabled: true, intervalMs })
  void runCaseReminderLoop('startup')
  caseReminderTimer = setInterval(() => {
    void runCaseReminderLoop('interval')
  }, intervalMs)
}

async function runAiCaseManagerLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('ai-case-manager')
  try {
    const result = await runAiCaseManagerSweep()
    sweep.succeed()
    if (result.processed > 0 || trigger === 'startup') {
      logger.info('AI Case Manager sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('AI Case Manager sweep failed', { error, trigger })
  }
}

function startAiCaseManagerLoop() {
  if (!isAiCaseManagerEnabled()) {
    registerSweep('ai-case-manager', { label: 'AI Case Manager (Rose)', enabled: false })
    logger.info('AI Case Manager loop disabled')
    return
  }
  // Proactive re-run cadence for the whole caseload. Event triggers still handle
  // immediate reactions; this catches cases with no recent activity.
  const raw = Number(process.env.AI_CASE_MANAGER_SWEEP_INTERVAL_MS)
  const intervalMs = Number.isFinite(raw) && raw >= 60_000 ? raw : 30 * 60 * 1000
  registerSweep('ai-case-manager', {
    label: 'AI Case Manager (Rose)',
    enabled: true,
    intervalMs,
  })
  void runAiCaseManagerLoop('startup')
  aiCaseManagerTimer = setInterval(() => {
    void runAiCaseManagerLoop('interval')
  }, intervalMs)
}

async function runActivityCanaryLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('activity-canary')
  try {
    const result = await runActivityCanarySweep()
    sweep.succeed()
    if (result.alerted || trigger === 'startup') {
      logger.info('Activity canary sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Activity canary sweep failed', { error, trigger })
  }
}

function startActivityCanaryLoop() {
  if (!isActivityCanaryEnabled()) {
    registerSweep('activity-canary', { label: 'Activity canary', enabled: false })
    logger.info('Activity canary loop disabled')
    return
  }
  // The canary detects hours-long silence, so sweeping more often than this
  // buys nothing but repeated counts.
  const intervalMs = 30 * 60 * 1000
  registerSweep('activity-canary', { label: 'Activity canary', enabled: true, intervalMs })
  void runActivityCanaryLoop('startup')
  activityCanaryTimer = setInterval(() => {
    void runActivityCanaryLoop('interval')
  }, intervalMs)
}

async function runUsageRetentionLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('usage-retention')
  try {
    const result = await sweepRawUsageEvents()
    sweep.succeed()
    if (result.deleted > 0 || trigger === 'startup') {
      logger.info('Usage retention sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Usage retention sweep failed', { error, trigger })
  }
}

function startUsageRetentionLoop() {
  const intervalMs = 24 * 60 * 60 * 1000
  registerSweep('usage-retention', { label: 'Attorney usage retention', enabled: true, intervalMs })
  void runUsageRetentionLoop('startup')
  usageRetentionTimer = setInterval(() => {
    void runUsageRetentionLoop('interval')
  }, intervalMs)
}

async function runErrorRateLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('error-rate')
  try {
    const result = await runErrorRateSweep()
    sweep.succeed()
    if (result.alerted) {
      logger.info('Error rate sweep alerted', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Error rate sweep failed', { error, trigger })
  }
}

function startErrorRateLoop() {
  if (!isErrorRateMonitorEnabled()) {
    registerSweep('error-rate', { label: 'Error rate monitor', enabled: false })
    logger.info('Error rate monitor disabled')
    return
  }
  // Runs on a fraction of the alert window so a spike is caught partway through
  // it rather than up to a full window late.
  const intervalMs = 5 * 60 * 1000
  registerSweep('error-rate', { label: 'Error rate monitor', enabled: true, intervalMs })
  errorRateTimer = setInterval(() => {
    void runErrorRateLoop('interval')
  }, intervalMs)
}

async function runAdsConversionLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('ads-conversion')
  try {
    const result = await runAdsConversionSweep()
    sweep.succeed()
    if (result.uploaded > 0 || result.failed > 0 || trigger === 'startup') {
      logger.info('Ads conversion sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Ads conversion sweep failed', { error, trigger })
  }
}

function startAdsConversionLoop() {
  if (!isGoogleAdsConfigured()) {
    registerSweep('ads-conversion', { label: 'Google Ads conversion upload', enabled: false })
    logger.info('Google Ads conversion upload disabled')
    return
  }
  // Hourly. Nothing downstream is waiting on this — Ads uses the conversion's
  // own timestamp, not its arrival time, so reporting a retention promptly buys
  // nothing and only spends quota against someone else's API.
  const intervalMs = 60 * 60 * 1000
  registerSweep('ads-conversion', { label: 'Google Ads conversion upload', enabled: true, intervalMs })
  void runAdsConversionLoop('startup')
  adsConversionTimer = setInterval(() => {
    void runAdsConversionLoop('interval')
  }, intervalMs)
}

async function runClaimInviteLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('claim-invites')
  try {
    const result = await runClaimInviteSweep()
    sweep.succeed()
    if (result.blockedReason === 'no_postal_address' && trigger === 'startup') {
      logger.warn('Claim invites are queued but no postal address is configured; nothing will send', result)
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Claim invite sweep failed', { error, trigger })
  }
}

function startClaimInviteLoop() {
  // Short interval, small slices: the daily cap is spread across the day
  // rather than spent in one burst at the top of the hour.
  const intervalMs = 2 * 60 * 1000
  registerSweep('claim-invites', { label: 'Attorney claim invitations', enabled: true, intervalMs })
  void runClaimInviteLoop('startup')
  claimInviteTimer = setInterval(() => {
    void runClaimInviteLoop('interval')
  }, intervalMs)
}

async function runInboundSyncLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('cms-inbound-sync')
  try {
    const result = await runInboundSyncSweep()
    sweep.succeed()
    if (result.attempted > 0 || trigger === 'startup') {
      logger.info('CMS inbound sync sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('CMS inbound sync sweep failed', { error, trigger })
  }
}

function startInboundSyncLoop() {
  // Always registered and always running. Unlike the Ads loop there is no
  // global switch to check: pull sync is opted into per connection, and the
  // sweep does nothing at all when no connection has opted in. Gating the loop
  // on a server-wide setting would mean a firm turning sync on in their
  // integrations screen had no effect until the next deploy.
  //
  // Checked more often than SYNC_INTERVAL_MS so a connection becomes due within
  // an hour of its window opening rather than up to six hours late.
  const intervalMs = 60 * 60 * 1000
  registerSweep('cms-inbound-sync', {
    label: 'CMS caseload pull sync',
    enabled: true,
    intervalMs,
  })
  void runInboundSyncLoop('startup')
  inboundSyncTimer = setInterval(() => {
    void runInboundSyncLoop('interval')
  }, intervalMs)
}

async function runEvidenceProcessingLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('evidence-processing-retry')
  try {
    const result = await runEvidenceProcessingSweep()
    sweep.succeed()
    if (result.consideredCount > 0 || trigger === 'startup') {
      logger.info('Evidence processing retry sweep completed', {
        trigger,
        ...result,
      })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Evidence processing retry sweep failed', { error, trigger })
  }
}

async function runDemandPackageLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('demand-package-builds')
  try {
    const result = await sweepDemandPackages()
    sweep.succeed()
    if (result.requeued > 0 || result.started > 0) {
      logger.info('Demand package sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Demand package sweep failed', { error, trigger })
  }
}

function startDemandPackageLoop() {
  const intervalMs = 2 * 60 * 1000
  registerSweep('demand-package-builds', {
    label: 'Demand package PDF builds',
    enabled: true,
    intervalMs,
  })
  void runDemandPackageLoop('startup')
  demandPackageTimer = setInterval(() => {
    void runDemandPackageLoop('interval')
  }, intervalMs)
}

async function runDataExportLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('data-exports')
  try {
    const result = await sweepDataExports()
    sweep.succeed()
    if (result.requeued || result.started || result.expired || result.webhooks || trigger === 'startup') {
      logger.info('Data export sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Data export sweep failed', { trigger, error })
  }
}

function startDataExportLoop() {
  const intervalMs = 2 * 60 * 1000
  registerSweep('data-exports', { label: 'Secure firm data exports', enabled: true, intervalMs })
  void runDataExportLoop('startup')
  dataExportTimer = setInterval(() => {
    void runDataExportLoop('interval')
  }, intervalMs)
}

async function runDeliveryJobLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('delivery-jobs')
  try {
    const result = await sweepDeliveryJobs()
    sweep.succeed()
    if (result.processed || trigger === 'startup') {
      logger.info('Delivery job sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Delivery job sweep failed', { trigger, error })
  }
}

function startDeliveryJobLoop() {
  const intervalMs = 60 * 1000
  registerSweep('delivery-jobs', { label: 'Outbound delivery and retrieval', enabled: true, intervalMs })
  void runDeliveryJobLoop('startup')
  deliveryJobTimer = setInterval(() => void runDeliveryJobLoop('interval'), intervalMs)
}

function startEvidenceProcessingLoop() {
  const intervalMs = 5 * 60 * 1000
  registerSweep('evidence-processing-retry', {
    label: 'Document extraction retry',
    enabled: true,
    intervalMs,
  })
  void runEvidenceProcessingLoop('startup')
  evidenceProcessingTimer = setInterval(() => {
    void runEvidenceProcessingLoop('interval')
  }, intervalMs)
}

async function runInsuranceFollowUpLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('insurance-followups')
  try {
    const result = await runInsuranceFollowUps()
    sweep.succeed()
    if (result.created > 0 || result.expired > 0 || trigger === 'startup') {
      logger.info('Insurance follow-up sweep completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Insurance follow-up sweep failed', { error, trigger })
  }
}

function startInsuranceFollowUpLoop() {
  const intervalMs = 60 * 60 * 1000
  registerSweep('insurance-followups', {
    label: 'Insurance carrier follow-ups',
    enabled: true,
    intervalMs,
  })
  void runInsuranceFollowUpLoop('startup')
  insuranceFollowUpTimer = setInterval(() => {
    void runInsuranceFollowUpLoop('interval')
  }, intervalMs)
}

async function runIntakeLeadIpPurgeLoop(trigger: 'startup' | 'interval') {
  const sweep = beginSweep('intake-lead-ip-purge')
  try {
    const result = await runIntakeLeadIpPurge()
    sweep.succeed()
    if (result.cleared > 0 || trigger === 'startup') {
      logger.info('Intake lead IP purge completed', { trigger, ...result })
    }
  } catch (error) {
    sweep.fail(error)
    logger.error('Intake lead IP purge failed', { error, trigger })
  }
}

function startIntakeLeadIpPurgeLoop() {
  // Retention is counted in days, so daily is as precise as it needs to be.
  const intervalMs = 24 * 60 * 60 * 1000
  registerSweep('intake-lead-ip-purge', { label: 'Intake lead IP retention', enabled: true, intervalMs })
  void runIntakeLeadIpPurgeLoop('startup')
  intakeLeadIpPurgeTimer = setInterval(() => {
    void runIntakeLeadIpPurgeLoop('interval')
  }, intervalMs)
}

let caseAiWorkerTimer: ReturnType<typeof startCaseAiWorker> = null
let coachTaskSyncWorkerTimer: ReturnType<typeof startCoachTaskSyncWorker> | null = null
function startBackgroundLoops() {
  caseAiWorkerTimer = startCaseAiWorker()
  coachTaskSyncWorkerTimer = startCoachTaskSyncWorker()
  startCorrectionRecalibrationLoop()
  startInsuranceFollowUpLoop()
  startIntakeLeadIpPurgeLoop()
  startCalendarWebhookRenewalLoop()
  startAppointmentEngagementLoop()
  startNotificationRetryLoop()
  startIntakeAbandonmentLoop()
  startReportReadyLoop()
  startRoutingEscalationLoop()
  startOfferExpiryLoop()
  startRoutingStallLoop()
  startSolExpiryLoop()
  startEsignEnvelopeLoop()
  startSignFinalizationLoop()
  startSignExpiryLoop()
  startSignAutoReminderLoop()
  startSignNotificationLoop()
  startCaseReminderLoop()
  startAiCaseManagerLoop()
  startActivityCanaryLoop()
  startUsageRetentionLoop()
  startErrorRateLoop()
  startAdsConversionLoop()
  startClaimInviteLoop()
  startInboundSyncLoop()
  startEvidenceProcessingLoop()
  startDemandPackageLoop()
  startDataExportLoop()
  startDeliveryJobLoop()
}

const leadershipHandlers = {
  onAcquire: startBackgroundLoops,
  onRelease: stopBackgroundLoops,
}

const server = app.listen(ENV.PORT, ENV.HOST, () => {
  logger.info(`API server listening on http://${ENV.HOST}:${ENV.PORT}`)
  void hydratePersistedCalibration()
    .then((version) => logger.info('Persisted valuation calibration hydrated', { version }))
    .catch((error) => logger.error('Failed to hydrate persisted valuation calibration', { error }))
  // Heal any stale attorney rating aggregates left by reviews created before
  // the on-write sync existed, so ratings render everywhere (CP-308/321/326).
  void reconcileAllAttorneyRatingAggregates()

  // The sweeps start only on the instance that wins the lease, not on every
  // instance that boots. They mail claimants, escalate offers to attorneys and
  // generate AI tasks, so a second instance running them in parallel does not
  // share the work — it does all of it twice, silently, with both instances
  // reporting healthy.
  //
  // On a single-instance deployment this is very nearly a no-op: the one
  // process wins immediately and starts everything, one database round trip
  // later than before.
  startSchedulerLeadership(leadershipHandlers)
})
initRealtime(server)

function stopBackgroundLoops() {
  if (caseAiWorkerTimer) clearInterval(caseAiWorkerTimer)
  caseAiWorkerTimer = null
  if (coachTaskSyncWorkerTimer) clearInterval(coachTaskSyncWorkerTimer)
  coachTaskSyncWorkerTimer = null
  if (calendarWebhookRenewalTimer) clearInterval(calendarWebhookRenewalTimer)
  if (appointmentEngagementTimer) clearInterval(appointmentEngagementTimer)
  if (notificationRetryTimer) clearInterval(notificationRetryTimer)
  if (intakeAbandonmentTimer) clearInterval(intakeAbandonmentTimer)
  if (reportReadyTimer) clearInterval(reportReadyTimer)
  if (routingEscalationTimer) clearInterval(routingEscalationTimer)
  if (offerExpiryTimer) clearInterval(offerExpiryTimer)
  if (routingStallTimer) clearInterval(routingStallTimer)
  if (solExpiryTimer) clearInterval(solExpiryTimer)
  if (esignEnvelopeTimer) clearInterval(esignEnvelopeTimer)
  if (signFinalizationTimer) clearInterval(signFinalizationTimer)
  if (signExpiryTimer) clearInterval(signExpiryTimer)
  if (signAutoReminderTimer) clearInterval(signAutoReminderTimer)
  if (signNotificationTimer) clearInterval(signNotificationTimer)
  if (caseReminderTimer) clearInterval(caseReminderTimer)
  if (aiCaseManagerTimer) clearInterval(aiCaseManagerTimer)
  if (activityCanaryTimer) clearInterval(activityCanaryTimer)
  if (usageRetentionTimer) clearInterval(usageRetentionTimer)
  if (errorRateTimer) clearInterval(errorRateTimer)
  if (adsConversionTimer) clearInterval(adsConversionTimer)
  if (claimInviteTimer) clearInterval(claimInviteTimer)
  if (inboundSyncTimer) clearInterval(inboundSyncTimer)
  if (evidenceProcessingTimer) clearInterval(evidenceProcessingTimer)
  if (demandPackageTimer) clearInterval(demandPackageTimer)
  if (dataExportTimer) clearInterval(dataExportTimer)
  if (insuranceFollowUpTimer) clearInterval(insuranceFollowUpTimer)
  if (intakeLeadIpPurgeTimer) clearInterval(intakeLeadIpPurgeTimer)
  if (correctionRecalibrationTimer) clearInterval(correctionRecalibrationTimer)
  if (deliveryJobTimer) clearInterval(deliveryJobTimer)
  insuranceFollowUpTimer = null
  intakeLeadIpPurgeTimer = null
  correctionRecalibrationTimer = null
  calendarWebhookRenewalTimer = null
  appointmentEngagementTimer = null
  notificationRetryTimer = null
  intakeAbandonmentTimer = null
  reportReadyTimer = null
  routingEscalationTimer = null
  offerExpiryTimer = null
  routingStallTimer = null
  solExpiryTimer = null
  esignEnvelopeTimer = null
  signFinalizationTimer = null
  signExpiryTimer = null
  signAutoReminderTimer = null
  signNotificationTimer = null
  caseReminderTimer = null
  aiCaseManagerTimer = null
  activityCanaryTimer = null
  errorRateTimer = null
  adsConversionTimer = null
  claimInviteTimer = null
  inboundSyncTimer = null
  evidenceProcessingTimer = null
  demandPackageTimer = null
  dataExportTimer = null
  deliveryJobTimer = null
}

function closeHttpServer() {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

async function shutdown(signal: 'SIGTERM' | 'SIGINT') {
  logger.info(`${signal} received, shutting down gracefully`)
  // Stops the sweeps and expires our lease while the database is still
  // reachable, so the other instance takes over in seconds rather than waiting
  // out the full TTL. This has to happen before $disconnect below.
  await stopSchedulerLeadership(leadershipHandlers)
  try {
    await closeRealtime()
    await closeHttpServer()
    await prisma.$disconnect()
    logger.info('Server closed')
    await flushErrorReporting()
    process.exit(0)
  } catch (error) {
    logger.error('Graceful shutdown failed', { error })
    await flushErrorReporting()
    process.exit(1)
  }
}

// Node raises an unhandled rejection here too while no 'unhandledRejection'
// listener exists, so this keeps the crash-and-restart behaviour for both and
// only adds a report on the way out.
process.on('uncaughtException', (error) => {
  logger.fatal('Uncaught exception; exiting', { error })
  void flushErrorReporting().finally(() => process.exit(1))
})

process.on('SIGTERM', () => {
  void shutdown('SIGTERM')
})

process.on('SIGINT', () => {
  void shutdown('SIGINT')
})
