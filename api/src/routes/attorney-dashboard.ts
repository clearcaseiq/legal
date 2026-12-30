import { Router } from 'express'
import archiver from 'archiver'
import fs from 'fs'
import path from 'path'
import multer from 'multer'
import { v4 as uuidv4 } from 'uuid'
import { prisma } from '../lib/prisma'
import { leadAccessOr, TERMINAL_INTRO_STATUSES } from '../lib/lead-access'
import { authMiddleware } from '../lib/auth'
import { canWorkCaseAssistance, isCaseAssistanceManager } from '../lib/specialist-access'
import { logger } from '../lib/logger'
import { fileOutstandingOpposingUploads } from '../lib/opposing-upload-filing'
import { syncHipaaConsentFromSignedEnvelope } from '../lib/hipaa-consent'
import {
  addSuggestedDocument,
  listSuggestedDocuments,
  notifySuggestedDocument,
  removeSuggestedDocument,
} from '../lib/suggested-documents'
import { ensureLocalCopy, persistUpload } from '../lib/object-storage'
import { reconcileTasksAfterEvent, recordCaseChange } from '../lib/data-authority'
import { serializeCaseFacts } from '../lib/case-facts'
import { webUrl } from '../lib/app-url'
import { taskCreatorName } from '../lib/ai-author'
import { MAX_CASE_NAME_LENGTH, normalizeCaseName, plaintiffNameOf, resolveCaseName } from '../lib/case-name'
import { ensureReferenceCode } from '../lib/case-reference'
import { CLAIM_TYPES } from '../lib/validators'
import { createAttorneyOwnedCase, finalizeAttorneyCases, findExistingImportedCase, importOwnerKeyFor } from '../lib/attorney-case-factory'
import {
  duplicateReason,
  indexActiveCasesByEmail,
  matchExistingClaimant,
  normalizeClaimantEmail,
  secondMatterNotice,
} from '../lib/import-claimant-match'
import {
  claimantInviteUrl,
  getClaimantPortalStatus,
  inviteClaimants,
  inviteClaimantToCase,
  sendClaimantInviteFromCase,
  type ClaimantInviteBatchResult,
} from '../lib/claimant-invite'
import {
  importableFactPaths,
  INTAKE_IMPORT_SOURCES,
  normalizeImportedCase,
  type ImportedNegotiationEvent,
  type IntakeImportSource,
  type NormalizedImportedCase,
} from '../lib/import-mapping'
import { ENGAGED_LEAD_STATUSES, isEngagedLeadStatus } from '../lib/lead-status'
import { parseTaskDueDate } from '../lib/task-due-date'
import { isAcceptedUpload } from '../lib/upload-filter'
import { buildMergedSurvivor, reminderMessagesFor, validateMerge } from '../lib/task-merge'
import { runAnalysisForAssessment } from './evidence'
import { generateSceneImageForAssessment, hasSceneDescription, SCENE_NEEDS_DESCRIPTION } from '../services/incident-scene'
import {
  processEvidenceFileForExtraction,
  readDocumentPages,
  resolveEvidencePath,
  shouldAutoProcessEvidence,
} from '../lib/evidence-processing'
import {
  acceptDocumentFinding,
  categoriesForKinds,
  decPageReview,
  documentReadingMode,
  FINDING_KINDS,
  FindingReviewError,
  generateDocumentFindings,
  listDocumentFindings,
  MEDICAL_FINDING_KINDS,
  rejectDocumentFinding,
  verifyDecPage,
  type FindingKind,
} from '../lib/document-findings'
import { withConflicts } from '../lib/record-conflicts'
import { firmIdForAssessment, listDemandStyles } from '../lib/demand-style'
import { confirmIdentity, parseIdentityCheck } from '../lib/claimant-identity-check'
import { runCaseRecalculation } from '../lib/case-recalculation'
import {
  carrierCoverEmail,
  carrierLetterBody,
  loadCarrierEmailState,
  SECURE_UPLOAD_TOKEN,
  countBlanks,
  listCaseProviders,
  loadLetterContext,
  providerKey,
  readLetterPdf,
  renderLetterPdf,
  sendCarrierLetter,
  sendLetterOfProtection,
  sendProviderLetter,
  sendRecordsFollowUp,
  type LetterContext,
} from '../lib/representation-letters'
import {
  blockingChecks,
  defaultRecordTypes,
  defaultServiceRange,
  getHipaaCoverage,
  getRepresentationStatus,
  isTestCase,
  letterOfProtectionBody,
  lopSignatureBlock,
  patientDob,
  providerRequestBody,
  RECORD_TYPE_KEYS,
  RECORD_TYPES,
  REQUEST_TYPES,
  requestChecks,
  requestSubject,
  warningChecks,
  type RecordType,
  type RequestCheck,
} from '../lib/records-request'
import { caseFamily, caseTypeLabel } from '../lib/case-type-letters'
import { opposingProvenance } from '../lib/opposing-upload-filing'
import { lawFirmIdForLead, listLetterTemplates, parseLetterUse, renderLetterTemplate } from '../lib/letter-templates'
import { syncPlaintiffDocumentRequestStatuses, computeRequestStatus, countUploadsForRequest, parseRequestedDocs, normalizeRequestedDocKeys, DOCUMENT_REQUEST_LABELS, requestItemStages, requestedDocLabel, parseClientNotes } from '../lib/document-request-status'
import { countSupportingEvidence, SUPPORTING_EVIDENCE_WHERE } from '../lib/evidence-supporting'
import { CONTACT_REVEALED_STATUSES, deidentifyAssessmentForOffer, offerFileLabel } from '../lib/offer-deidentify'
import { createAndNotifyPlaintiffDocumentRequest } from '../lib/document-request-create'
import { claimantPortalUrl, sendDocumentRequestText } from '../lib/document-request-text'
import { textClient } from '../lib/client-packet'
import { readClaimantContact, updateClaimantContact } from '../lib/claimant-contact'
import { canReceiveInboundMedia } from '../lib/sms'
import { analyzeCaseWithChatGPT, CaseAnalysisRequest } from '../services/chatgpt'
import { z } from 'zod'
import { Document, Packer, Paragraph, TextRun } from 'docx'
import * as XLSX from 'xlsx'
import { TabularParseError, flattenRow, parseTabularText } from '../lib/tabular-import'
import {
  buildMatterPackagePlan,
  bundleCounts,
  detectMatterPackage,
  detectMatterPackageFromSheets,
  matterIsImportable,
  stateCode,
  type MatterPackagePlan,
  type MatterPackageTables,
} from '../lib/matter-package'
import { EMPTY_BUNDLE_COUNTS, importMatterBundle, type MatterImportReport } from '../lib/matter-package-import'
import {
  checkpointMatterImport,
  finishMatterImport,
  matterPackageChecksum,
  rollbackMatterImport,
  startOrResumeMatterImport,
} from '../lib/matter-import-run'
import PDFDocument from 'pdfkit'
import crypto from 'crypto'
import { getSOLStatus } from '../lib/solRules'
import { calculateSOL, deadlineInputFromFacts, deriveSOLStatusFromFacts, solTaskFields } from '../lib/deadline-engine'
import { legalVerificationForCase, type LegalVerification } from '../lib/legal-grounding'
import { buildMedicalChronology, buildMedicalChronologySummary, computeCasePreparation, getSettlementBenchmarks } from '../lib/case-insights'
import { buildMedicalOverview, findTestDocuments } from '../lib/medical-overview'
import { recordCaseOutcome } from '../lib/case-outcomes'
import { emitLeadDecided, suppressTasksRealtime } from '../lib/realtime'
import { buildMedicalSharingStatus, isMedicalEvidenceFile } from '../lib/medical-sharing'
import { computeMarketplacePerformance } from '../lib/marketplace-performance'
import {
  ROUTING_CASE_ALREADY_CLAIMED,
  calculateAttorneyReputationScore,
  claimCaseForAttorney,
  recordRoutingEvent,
  retireCompetingOffers,
  syncDecisionMemoryForAssessment,
  advanceRoutingAfterDecline
} from '../lib/routing-lifecycle'
import { hasSettledRoutingFee, isRoutingFeeDue, refundRoutingFee } from '../lib/routing-fee'
import { moveCaseChatToAttorney } from '../lib/case-chat-transfer'
import {
  sendPlaintiffAttorneyAccepted,
  notifyPlaintiffInApp,
  sendPlaintiffCaseClosed,
  sendPlaintiffStatusUpdate,
  isCaseCloseReason,
} from '../lib/case-notifications'
import {
  loadProofFiles,
  notifyPlaintiffOfNegotiationDecision,
  sanitizeProofFileIds,
  withProofFiles,
} from '../lib/negotiation-client'
import { createExternalCalendarEvent, deleteExternalCalendarEvent } from '../lib/calendar-sync'
import { notifyWaitlistForFreedSlot, syncLeadStatusAfterConsultCancelled } from '../lib/appointment-engagement'
import { createZoomMeeting, getAttorneyZoomConnection, isZoomEmbedEnabled } from '../lib/zoom'
import { deliverDirectNotification, createNotificationEvent, notifyAdmins } from '../lib/platform-notifications'
import { notifyTaskAssignee } from '../lib/task-assignment-notify'
import {
  decorateMessagesForReader,
  MESSAGE_EMAIL_I18N,
  translatePreviewForLanguage,
} from '../lib/messaging-translate'
import { normalizeLanguageCode } from '../lib/translate'
import { isValidPhone, normalizePhone, PHONE_ERROR_MESSAGE } from '../lib/phone'
import { wallClockToUtc, zonedWallClockToUtc } from '../lib/booking-slots'
import { resolveSchedulingTimezone } from '../lib/scheduling-timezone'
import { hasAppointmentConflict } from '../lib/availability-slots'
import { buildCaseAwareMessageTemplates, buildCaseCommandCenter } from '../lib/case-command-center'
import { ensurePredictionsForAssessments } from '../lib/prediction-materializer'
import { materializePredictionDiscrepancy } from '../lib/correction-learning'
import { computeSettlement, estimateAttorneyFee, isFeeOutstanding, parsePredictedMedian } from '../lib/settlement'
import { canDisburseWithStatement, canMutateTrust, fromCents, toCents } from '../lib/trust-accounting'
import {
  firmAllows,
  isMemberlessFirm,
  resolveFirmAccess,
  resolveMemberAccess,
  schedulableFirmAttorneysWhere,
  SCHEDULE_PERMISSION,
  type FirmAccess,
} from '../lib/firm-access'
import { closeFirmColleagueOffers } from '../lib/firm-decline'
import { ALL_FIRM_PERMISSIONS, CASE_ACCESS_PERMISSIONS } from '../lib/firm-roles'
import { buildAttorneyWorkQueue } from '../lib/attorney-work-queue'
import { buildReadinessAutomationPlan, filterPlanForStage } from '../lib/readiness-automation'
import { exportCaseToConnectionSafe } from '../lib/cms'
import { applyFirmWorkflowToCase, serializeCaseWorkflow } from '../lib/case-workflow'
import { readCaseAiCache, scheduleCaseAiEvent } from '../lib/case-ai-lifecycle'
import {
  closeRelatedOpenTasksForWorkflowItem,
  reconcileWorkflowProgress,
  reopenLinkedTasksForWorkflowItem,
  tasksRelatedToWorkflowItem,
} from '../lib/workflow-reconcile'
import {
  syncWorkflowStepTasks,
  syncWorkflowItemFromTask,
  activeWorkflowSlot,
  buildWorkflowCatalog,
  inferWorkflowCategoryForTask,
  parseWorkflowItemIdFromTaskKey,
  getActiveWorkflowStageOrder,
} from '../lib/workflow-step-tasks'
import {
  applySoleAttorneyAssignee,
  ensureSoleAttorneyTaskAssignments,
  findSoleFirmAttorney,
} from '../lib/sole-firm-attorney'
import { buildCaseIntelligence, type GapAction } from '../lib/case-intelligence'
import {
  annotateGaps,
  clampDeferUntil,
  computeReadiness,
  findOpenTaskForWork,
  GAP_AUDIT_ENTITY,
  gapOverrideAction,
  gapWorkKey,
  loadGapLinkContext,
  reopenTasksAfterEvidenceWithdrawn,
  type GapOverrideState,
} from '../lib/gap-readiness'
import { buildBaselineQuestions, BASELINE_QUESTION_GAP_KEYS } from '../lib/intake-questions'
import { generateIntelligentQuestions } from '../services/intelligent-questions'
import {
  acceptQuestionTaskProposal,
  declineQuestionTaskProposal,
  isHiddenQuestionProposal,
  listQuestionTaskProposals,
  syncQuestionTaskProposals,
} from '../lib/question-task-proposals'
import { syncCaseCoachTasks, resolveCaseAssignees } from '../lib/case-coach-loop'
import { buildCaseCoach } from '../lib/case-coach'
import {
  diffTaskEdits,
  normalizeDismissReason,
  recordAttorneyActivity,
  recordCaseOpened,
  taskOrigin,
  taskTiming,
} from '../lib/attorney-activity'
import { parseBeacon, recordUsage, type UsageActor } from '../lib/attorney-usage'
import { openCaseStage, syncCaseStage, reopenCaseStage } from '../lib/case-stage'
import { setLitigationStatus, isLitigationStatus, LITIGATION_LABELS } from '../lib/litigation'
import { completeHipaaOpeningTaskIfSatisfied, createCaseOpeningTasks } from '../lib/case-opening'
import { addCaseTasksToWorkflow } from '../lib/case-tasks-to-workflow'
import { assignRoleOnlyTasks } from '../lib/task-auto-assign'
import {
  acknowledgeConflictCheck,
  conflictNeedsAcknowledgment,
  getLatestConflictCheck,
  runAndPersistConflictCheck,
} from '../lib/conflict-check'
import { runImportedCaseIntakeHooksForBatch, runPostAcquireIntakeHooks } from '../lib/intake-acquire'
import {
  summarizeDamages,
  writeThroughDamages,
  recordDamageItemChanges,
  DAMAGE_CATEGORIES,
  MEDICAL_PAYERS,
  MEDICAL_SPECIALS_MEASURES,
} from '../lib/damages-ledger'
import { tryUpdateCaseFacts } from '../lib/case-facts'
import { getLiabilityRecord, upsertLiabilityRecord } from '../lib/liability-record'
import {
  LiabilityInputError,
  createDefendant,
  createEvidenceItem,
  deleteDefendant,
  deleteEvidenceItem,
  listLiabilityParties,
  updateDefendant,
  updateEvidenceItem,
} from '../lib/liability-parties'
import { sendWitnessUploadRequest, WitnessRequestError } from '../lib/witness-upload-request'
import {
  draftImpactStatement,
  getImpactStatement,
  ImpactStatementError,
  saveImpactStatement,
} from '../lib/impact-statement'
import { applyQuestionAnswerToCaseFacts } from '../lib/question-facts-sync'
import {
  getMedicalTimeline,
  createMedicalEntry,
  updateMedicalEntry,
  deleteMedicalEntry,
  upsertMedicalStatus,
  sourceFilesById,
} from '../lib/medical-record'
import { isReviewGateEnabled } from '../lib/task-review'
import { AI_AUTHOR_NAME } from '../lib/ai-author'
import {
  DEFAULT_DEMAND_RECIPIENT,
  analyzeDemandLetter,
  draftDemandForAssessment,
  saveDemandVersion,
} from '../lib/demand-drafting'
import { DemandGenerationBusyError, DemandLeaseLostError, withDemandGenerationLock } from '../lib/demand-generation-lock'
import { SUPER_DEMAND_TEMPLATE, summarizeApprovalGate, updateApprovalGate } from '../lib/super-demand'
import { approvalGateView, attestationRefusal, currentHashes, releaseDecision } from '../lib/demand-audit/service'
import { defaultBatesPrefix, demandExhibitCandidates, formatBates } from '../lib/demand-pdf-package'
import {
  enqueueDemandPackage,
  ensureShareLink,
  normalizePackageConfig,
  packageFile,
  packageView,
} from '../lib/demand-package-jobs'
import { sendTransactionalEmail } from '../lib/claims'
import { extractDemandText } from '../lib/demand-import'
import { findCoveringTask, objectiveGroupFor, parentForWorkKey, protectedWorkKey, resolveTaskWorkKeys, type TaskIdentitySource } from '../lib/task-identity'
import { loadWaitingSignals, waitingFor } from '../lib/task-waiting'
import {
  checkProtectedCompletion,
  closesTask,
  decideProtectedEdit,
  workflowItemIsProtected,
  parseDemandAttestation,
  demandApprovalView,
  DEMAND_ATTESTATION_STATEMENT,
} from '../lib/protected-milestones'
import {
  amendSolDate,
  foldSolEvents,
  solDeadlineEntry,
  type SolEvent,
  loadSolEvents,
  recordSolEvent,
  recordSolOutcome,
  restoreSolMonitoring,
  syncSolCalculation,
} from '../lib/sol-lifecycle'
import { carrierLetterFacts, limitVerification, policyIssues } from '../lib/insurance-review'
import { askCaseAssistant } from '../services/case-assistant'
import { buildCaseAssistantContext } from '../lib/case-assistant-context'
import { isAiCaseManagerEnabled } from '../lib/ai-case-manager-sweep'
import { syncQuestionTasks, syncSingleQuestionTask } from '../lib/question-tasks'
import { applyCachedRoseWording, deterministicCaseCoach, roseWordingInput } from '../services/case-coach-narrator'
import {
  resolveHourlyRate,
  computeAmount,
  serializeTimeEntry,
  ACTIVITY_TYPES,
  ACTIVITY_TYPE_VALUES,
} from '../lib/time-tracking'
import {
  formatAttorneyResponseDeadline,
  getAttorneyResponseDeadlineMinutes,
  getCaseRoutingFee,
  getMatchingRules,
} from '../lib/matching-rules-config'
import { triggerOfferExpirySweepSoon } from '../lib/offer-expiry-sweep'
import { buildRevenueProjection } from '../lib/revenue-projection'
import { hasAttorneyAcceptedAgreement } from '../lib/attorney-agreement'
import { loadUnderwritingInput } from '../lib/underwriting-input'
import { buildCaseIndicators } from '../lib/case-indicators'

const router = Router()

async function fetchAttorneyForDashboard(attorneyId: string) {
  try {
    return await prisma.attorney.findUnique({
      where: { id: attorneyId },
      include: {
        attorneyProfile: true
      }
    })
  } catch (error: any) {
    logger.warn('Attorney profile fetch failed; falling back to attorney row only', {
      attorneyId,
      error: error?.message,
      errorCode: error?.code,
    })
    return prisma.attorney.findUnique({
      where: { id: attorneyId },
    })
  }
}

/** Attorney uploads to an assigned lead — files attach to plaintiff assessment (same store as GET .../evidence). */
const leadAttorneyEvidenceMulter = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const uploadDir = path.join(process.cwd(), 'uploads', 'evidence')
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true })
      cb(null, uploadDir)
    },
    filename: (_req, file, cb) => {
      cb(null, `${uuidv4()}-${file.originalname}`)
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    // Shares the plaintiff evidence route's filter deliberately. This list used
    // to be a third private copy, and it had drifted: no video types at all, so
    // an attorney could not upload the dash-cam or scene footage their client
    // could, and no HEIC, so an iPhone photo was dropped too.
    const accepted = isAcceptedUpload(file)
    if (!accepted) {
      logger.warn('Attorney evidence upload rejected by file filter', {
        originalname: file.originalname,
        mimetype: file.mimetype,
      })
    }
    // Reject by returning false rather than raising. A raised error escapes the
    // route's own try/catch — it happens in middleware, before the handler — and
    // surfaces as a generic 500 instead of the clear 400 below.
    cb(null, accepted)
  },
})

const intakeImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
    // A Clio export is one CSV per table and can readily exceed ten files.
    // Individual routes still set their own lower cap where appropriate.
    files: 25,
  },
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'text/csv',
      'text/tab-separated-values',
      'text/plain',
      'application/json',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ]
    const extension = path.extname(file.originalname).toLowerCase()
    if (allowed.includes(file.mimetype) || ['.csv', '.tsv', '.txt', '.json', '.xls', '.xlsx'].includes(extension)) {
      cb(null, true)
      return
    }
    cb(new Error('Import files must be CSV, TSV, JSON, XLS, or XLSX exports'))
  },
})

/**
 * Upload of a demand letter authored outside the platform (Word / Google Docs /
 * PDF). Kept in memory so the route can extract text AND persist the original
 * file to a non-public dir itself — attorney work product is served through the
 * authenticated download route, never statically off /uploads.
 */
const demandImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase()
    const allowedExt = ['.pdf', '.docx', '.txt']
    const allowedMime = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
    ]
    if (allowedExt.includes(ext) || allowedMime.includes(file.mimetype)) {
      cb(null, true)
      return
    }
    cb(new Error('Upload a PDF, .docx, or .txt — or paste the text instead'))
  },
})

export type FirmVisibility = {
  /** Firm the caller belongs to, when any. */
  lawFirmId: string | null
  /** The caller's User id, for matching firm case-team assignments. */
  userId?: string | null
  /** `view_all_cases`: every case in the firm. */
  canViewAllCases: boolean
  /**
   * `review_cases` / `review_new_leads` / `view_all_cases`: the firm's live
   * offers (New Matches), so a colleague can review a case routed to the
   * firm's main attorney before anyone accepts it.
   */
  canReviewFirmMatches?: boolean
  /** `review_cases` / `view_all_cases`: may accept a live offer made to a firm colleague. */
  canAcceptFirmMatches?: boolean
  /**
   * Holds any case permission (`CASE_ACCESS_PERMISSIONS`): may see cases
   * through the firm — their case team's, and unstaffed firm cases. A member
   * whose admin removed all of them sees no firm cases at all.
   */
  canViewTeamCases?: boolean
}

/** Offer statuses that are still open for the firm to act on. */
const LIVE_INTRO_STATUSES = ['PENDING', 'REQUESTED_INFO']

/**
 * What the caller may see beyond their own cases, from the firm's role matrix
 * (with the firm's per-role overrides and the member's extra grants — the same
 * resolution firm-dashboard.ts uses). Creates no firm rows as a side effect.
 */
/** The caller's firm access, resolved once per request. */
async function getRequestFirmAccess(req: any): Promise<FirmAccess | null> {
  if (req.__firmAccess === undefined) {
    req.__firmAccess = await resolveFirmAccess(prisma as any, req.user).catch(() => null)
  }
  return req.__firmAccess
}

/**
 * Membership-only access for action gates. A caller with no active membership
 * is a solo attorney or a firm's founding attorney (its admin) — unrestricted
 * either way — so the attorney lookup is skipped.
 */
async function getRequestMemberAccess(req: any): Promise<FirmAccess | null> {
  if (req.__firmAccess !== undefined) return req.__firmAccess
  if (req.__memberAccess === undefined) {
    req.__memberAccess = await resolveMemberAccess(prisma as any, req.user).catch(() => null)
  }
  return req.__memberAccess
}

async function resolveFirmVisibility(req: any, _attorney: any): Promise<FirmVisibility> {
  const access = await getRequestFirmAccess(req)
  if (!access) return { lawFirmId: null, userId: req.user?.id ?? null, canViewAllCases: false }
  const has = (p: string) => access.permissions.includes(p)
  const canViewAllCases = has('view_all_cases')
  const canReviewFirmMatches = canViewAllCases || has('review_cases')
  const canAcceptFirmMatches = canReviewFirmMatches
  const canViewTeamCases = CASE_ACCESS_PERMISSIONS.some(has)
  return {
    lawFirmId: access.lawFirmId,
    userId: access.userId,
    canViewAllCases,
    canReviewFirmMatches,
    canAcceptFirmMatches,
    canViewTeamCases,
  }
}

/**
 * Refuse an action the caller's firm role does not grant. Sends the 403 and
 * returns true when refused. Callers outside a firm (solo attorneys, case
 * specialists) are not limited by firm roles.
 */
async function denyWithoutFirmPermission(req: any, res: any, anyOf: string[]): Promise<boolean> {
  const access = await getRequestMemberAccess(req)
  if (firmAllows(access, anyOf)) return false
  res.status(403).json({
    error: 'Your firm role does not allow this action. Ask your firm admin to update your permissions.',
    code: 'FIRM_PERMISSION_DENIED',
    permission: anyOf[0],
  })
  return true
}

/** Permission groups for the case actions the firm role matrix governs. */
const CASE_ACTION_PERMISSIONS = {
  message: ['message_plaintiffs'],
  demand: ['manage_documents'],
  documents: ['manage_documents'],
  request: ['manage_documents'],
  schedule: ['message_plaintiffs'],
  chronology: ['manage_assigned_cases'],
  accept: ['review_cases'],
  decline: ['review_cases'],
  manage: ['manage_assigned_cases'],
  billing: ['manage_billing'],
} as const satisfies Record<string, readonly string[]>

type CaseActionGroup = keyof typeof CASE_ACTION_PERMISSIONS

/** Whether a staff caller (no Attorney row) lacks the permission group. Attorneys are never refused here. */
async function staffLacks(req: any, auth: { attorney?: any }, group: CaseActionGroup): Promise<boolean> {
  if (auth.attorney) return false
  return !firmAllows(await getRequestMemberAccess(req), [...CASE_ACTION_PERMISSIONS[group]])
}

const STAFF_PERMISSION_DENIED = {
  error: 'Your firm role does not allow this action. Ask your firm admin to update your permissions.',
  code: 'FIRM_PERMISSION_DENIED',
}

/** Firm the acting user belongs to, whether they reached the case as an attorney or as staff. */
function actorFirmId(auth: { attorney?: any; firmMember?: any }): string | null {
  return auth.attorney?.lawFirmId ?? auth.firmMember?.lawFirmId ?? null
}

function caseAiEventScope(req: any, auth: { attorney?: any; firmMember?: any; lead: { assessmentId: string } }) {
  const tenantId = actorFirmId(auth)
  const actorUserId = req.user?.id
  return tenantId && typeof actorUserId === 'string' && actorUserId
    ? { tenantId, actorUserId, assessmentId: auth.lead.assessmentId }
    : null
}

/** Shared fields for an attorney-activity event raised on a lead's case. */
function leadActivityBase(req: any, auth: { attorney?: any; firmMember?: any; lead: any }, leadId: string) {
  return {
    assessmentId: auth.lead.assessmentId as string,
    leadId,
    lawFirmId: actorFirmId(auth),
    actor: { id: req.user?.id ?? null, role: auth.attorney ? 'attorney' : auth.firmMember ? 'staff' : req.user?.role ?? null },
  }
}

export const firmGate = (group: keyof typeof CASE_ACTION_PERMISSIONS) => async (req: any, res: any, next: any) => {
  try {
    if (await denyWithoutFirmPermission(req, res, [...CASE_ACTION_PERMISSIONS[group]])) return
    next()
  } catch (err) {
    next(err)
  }
}

/**
 * The caller's resolved firm permissions, so the web app hides actions the
 * server would refuse. `firm: null` means no firm role applies.
 */
router.get('/access', authMiddleware, async (req: any, res: any) => {
  try {
    const access = await getRequestFirmAccess(req)
    const lawFirm = access
      ? await prisma.lawFirm
          .findUnique({ where: { id: access.lawFirmId }, select: { name: true } })
          .catch(() => null)
      : null
    res.json({
      firm: access ? { id: access.lawFirmId, role: access.role, name: lawFirm?.name || null } : null,
      permissions: access ? access.permissions : ALL_FIRM_PERMISSIONS,
      actions: Object.fromEntries(
        Object.entries(CASE_ACTION_PERMISSIONS).map(([k, perms]) => [k, firmAllows(access, [...perms])]),
      ),
    })
  } catch (error: any) {
    logger.error('Failed to resolve firm access', { error: error?.message })
    res.status(500).json({ error: 'Failed to resolve permissions' })
  }
})

/**
 * The attorney whose dashboard row a firm staff member's view is built on: the
 * attorney linked to their membership, else the firm admin attorney, else the
 * firm's longest-standing attorney. Never decides which cases staff can see.
 */
async function firmStandInAttorney(lawFirmId: string, linkedAttorneyId: string | null) {
  if (linkedAttorneyId) {
    const linked = await prisma.attorney.findFirst({ where: { id: linkedAttorneyId, lawFirmId } })
    if (linked) return linked
  }
  const adminMember = await (prisma as any).firmMember.findFirst({
    where: { lawFirmId, status: 'active', role: 'firm_admin', attorneyId: { not: null } },
    select: { attorneyId: true },
    orderBy: { createdAt: 'asc' },
  })
  if (adminMember?.attorneyId) {
    const admin = await prisma.attorney.findFirst({ where: { id: adminMember.attorneyId, lawFirmId } })
    if (admin) return admin
  }
  return prisma.attorney.findFirst({ where: { lawFirmId }, orderBy: { createdAt: 'asc' } })
}

/** Leads the caller is on the firm case team for (lead attorney, paralegal, …). */
function firmCaseTeamTerm(attorneyId: string | null, firm: FirmVisibility): any | null {
  if (firm.canViewTeamCases === false) return null
  const who: any[] = []
  if (attorneyId) who.push({ assignedAttorneyId: attorneyId })
  if (firm.userId) who.push({ assignedUserId: firm.userId })
  if (!who.length) return null
  return { assessment: { firmCaseAssignments: { some: { status: 'active', OR: who } } } }
}

/**
 * The firm's taken cases that nobody has been put on. A case with a case team
 * is visible to that team only; until the admin staffs it, the whole firm sees
 * it. Limited to engaged statuses so an unanswered offer does not reach
 * members who cannot review new matches.
 */
function firmUnassignedCaseTerm(lawFirmId: string): any {
  return {
    status: { in: [...ENGAGED_LEAD_STATUSES] },
    assessment: { firmCaseAssignments: { none: { status: 'active' } } },
    // Not the assessment's firm stamp: routing writes it at offer time and it
    // outlives a rival firm's acceptance.
    assignedAttorney: { lawFirmId },
  }
}

/** Leads with a live offer to any attorney in the firm. */
function firmLiveOfferTerm(lawFirmId: string): any {
  return { assessment: { introductions: { some: { attorney: { lawFirmId }, status: { in: LIVE_INTRO_STATUSES } } } } }
}

// Re-exported for the surfaces already importing it from here. The definition
// lives beside `leadAccessOr` so the routes outside this file that apply the same
// rule cannot drift from it.
export { TERMINAL_INTRO_STATUSES }

/**
 * Build the lead visibility OR-clause for a caller. Always includes the
 * attorney's own assigned/introduced leads; when the caller is a firm admin
 * with firm-wide visibility, also includes every lead belonging to an attorney
 * in the same firm (CP-299).
 *
 * Introduction-based visibility is scoped to non-terminal offers so an expired
 * or declined match drops out of the attorney's list once it has moved on to the
 * next attorney. Accepted cases stay visible via `assignedAttorneyId`.
 */
function buildLeadVisibilityOr(attorneyId: string | null, firm: FirmVisibility, extra: any[] = []): any[] {
  // `null` is a firm staff member: no cases of their own, only what the firm role grants.
  const or: any[] = [
    ...(attorneyId
      ? [
          { assignedAttorneyId: attorneyId },
          { assessment: { introductions: { some: { attorneyId, status: { notIn: [...TERMINAL_INTRO_STATUSES] } } } } },
        ]
      : []),
    ...extra,
  ]
  const team = firmCaseTeamTerm(attorneyId, firm)
  if (team) or.push(team)
  if (firm.canViewAllCases && firm.lawFirmId) {
    or.push(
      { assignedAttorney: { lawFirmId: firm.lawFirmId } },
      { assessment: { lawFirmId: firm.lawFirmId } },
      { assessment: { introductions: { some: { attorney: { lawFirmId: firm.lawFirmId }, status: { notIn: [...TERMINAL_INTRO_STATUSES] } } } } },
    )
  } else if (firm.lawFirmId) {
    if (firm.canViewTeamCases !== false) or.push(firmUnassignedCaseTerm(firm.lawFirmId))
    if (firm.canReviewFirmMatches) or.push(firmLiveOfferTerm(firm.lawFirmId))
  }
  return or
}

/**
 * Visibility for surfaces that may only offer cases the attorney actually holds
 * — the scheduling, task, messaging and document pickers.
 *
 * Deliberately narrower than `buildLeadVisibilityOr` in two ways. It drops the
 * blanket `assignmentType: 'shared'` term, which carries no attorney predicate
 * at all and therefore matches every unassigned lead in the table for every
 * caller; and it requires an ACCEPTED introduction rather than merely a
 * non-terminal one, so a pending offer does not count as a case in hand.
 *
 * Accepting a case sets `assignedAttorneyId`, so the first term covers the
 * normal path. The second covers a case engaged through the introduction
 * lifecycle without the lead row being reassigned.
 *
 * Filtering by engaged *status* alone was not enough: status describes the row's
 * lifecycle, never the caller's relationship to it, so a newly registered
 * attorney who had accepted nothing was still offered other people's cases
 * (CP-481).
 */
/**
 * The leads among `leadIds` this caller holds as an accepted case. Identity is
 * disclosed only for these: the lead's status is shared by every attorney who
 * can see the row, so another firm moving it to `contacted` must not reveal the
 * claimant to an attorney still looking at an offer.
 */
async function leadIdsInHand(attorneyId: string, firm: FirmVisibility, leadIds: string[]): Promise<Set<string>> {
  if (leadIds.length === 0) return new Set()
  const rows = await prisma.leadSubmission.findMany({
    where: { id: { in: leadIds }, OR: buildEngagedLeadVisibilityOr(attorneyId, firm) },
    select: { id: true },
  })
  return new Set(rows.map((row: { id: string }) => row.id))
}

function buildEngagedLeadVisibilityOr(attorneyId: string, firm: FirmVisibility): any[] {
  // Routing assigns the lead and stamps the firm when it offers the case; only
  // acceptance (or the attorney's own case) locks it. Assignment, team and firm
  // terms count as "in hand" only on a locked case.
  const held = { routingLocked: true }
  const or: any[] = [
    { assignedAttorneyId: attorneyId, ...held },
    { assessment: { introductions: { some: { attorneyId, status: 'ACCEPTED' } } } },
  ]
  const team = firmCaseTeamTerm(attorneyId, firm)
  if (team) or.push({ ...team, ...held })
  if (firm.canViewAllCases && firm.lawFirmId) {
    or.push(
      { assignedAttorney: { lawFirmId: firm.lawFirmId }, ...held },
      { assessment: { introductions: { some: { attorney: { lawFirmId: firm.lawFirmId }, status: 'ACCEPTED' } } } },
    )
  } else if (firm.lawFirmId && firm.canViewTeamCases !== false) {
    or.push({ ...firmUnassignedCaseTerm(firm.lawFirmId), ...held })
  }
  return or
}

/**
 * Whether a firm with firm-wide visibility has a claim on this lead: it is
 * assigned to one of the firm's attorneys, the assessment is stamped to the
 * firm, or one of its attorneys holds an offer on it.
 *
 * Mirrors the firm terms in `buildLeadVisibilityOr` so a firm admin can act on a
 * colleague's offer without that permission widening to leads the firm was never
 * shown.
 */
async function firmHoldsLead(
  lead: { id: string },
  lawFirmId: string,
  options: { caseInHand?: boolean } = {},
): Promise<boolean> {
  // A colleague's open offer lets the firm act on the offer, not read or advance
  // the identified case. A declined, expired or transferred offer grants nothing:
  // a solo attorney is their own firm, so counting it would keep the case open
  // to the attorney who turned it down.
  // The assessment's firm stamp is written by routing at offer time and outlives
  // a rival firm's acceptance, so it says nothing about who holds the case.
  const introduction = options.caseInHand
    ? { attorney: { lawFirmId }, status: 'ACCEPTED' }
    : { attorney: { lawFirmId }, status: { notIn: [...TERMINAL_INTRO_STATUSES] } }
  const match = await prisma.leadSubmission.findFirst({
    where: {
      id: lead.id,
      OR: [
        { assignedAttorney: { lawFirmId } },
        ...(options.caseInHand ? [] : [{ assessment: { lawFirmId } }]),
        { assessment: { introductions: { some: introduction } } },
      ],
    },
    select: { id: true },
  })
  return !!match
}

/** Whether an attorney in the firm holds a live (unanswered) offer on this lead. */
async function firmHasLiveOffer(lead: { assessmentId: string }, lawFirmId: string): Promise<boolean> {
  const intro = await prisma.introduction.findFirst({
    where: { assessmentId: lead.assessmentId, status: { in: LIVE_INTRO_STATUSES }, attorney: { lawFirmId } },
    select: { id: true },
  })
  return !!intro
}

/** Whether the caller is on the firm case team for this lead. */
async function onFirmCaseTeam(lead: { assessmentId: string }, attorneyId: string | null, firm: FirmVisibility): Promise<boolean> {
  const team = firmCaseTeamTerm(attorneyId, firm)
  if (!team) return false
  const row = await (prisma as any).firmCaseAssignment.findFirst({
    where: { assessmentId: lead.assessmentId, ...team.assessment.firmCaseAssignments.some },
    select: { id: true },
  })
  return !!row
}

/**
 * The firm-level claims that let a colleague read a lead they don't hold
 * themselves: firm-wide visibility, a live firm offer they may review, or a
 * seat on the case team.
 */
async function firmGrantsLeadRead(
  lead: { id: string; assessmentId: string },
  attorneyId: string | null,
  firm: FirmVisibility,
  options: { caseInHand?: boolean } = {},
): Promise<boolean> {
  if (firm.lawFirmId && firm.canViewAllCases && (await firmHoldsLead(lead, firm.lawFirmId, options))) return true
  if (
    !options.caseInHand &&
    firm.lawFirmId &&
    firm.canReviewFirmMatches &&
    (await firmHasLiveOffer(lead, firm.lawFirmId))
  ) {
    return true
  }
  if (await onFirmCaseTeam(lead, attorneyId, firm)) return true
  if (firm.lawFirmId && (await holdsOpenTaskOnLead(lead, firm.userId)) && (await firmHoldsLead(lead, firm.lawFirmId, options))) {
    return true
  }
  return !!firm.lawFirmId && firm.canViewTeamCases !== false && (await isUnassignedFirmCase(lead, firm.lawFirmId))
}

/**
 * A colleague handed this user an open task on the case. Without this the task
 * shows in their queue but opening it answers 403 on a staffed case.
 */
async function holdsOpenTaskOnLead(lead: { assessmentId: string }, userId?: string | null): Promise<boolean> {
  if (!userId) return false
  const task = await prisma.caseTask.findFirst({
    where: {
      assessmentId: lead.assessmentId,
      assignedUserId: userId,
      mergedIntoId: null,
      NOT: { status: { in: ['completed', 'done', 'deleted'] } },
    },
    select: { id: true },
  })
  return !!task
}

/** Whether this lead is one of the firm's taken cases with no case team yet. */
async function isUnassignedFirmCase(lead: { id: string }, lawFirmId: string): Promise<boolean> {
  const match = await prisma.leadSubmission.findFirst({
    where: { id: lead.id, ...firmUnassignedCaseTerm(lawFirmId) },
    select: { id: true },
  })
  return !!match
}

/**
 * A firm colleague's claim to read a case beyond what they hold themselves.
 * Once the case has a case team, only that team (and firm-wide viewers) may
 * see it; an unstaffed case stays open to the whole firm.
 */
async function sameFirmMayRead(
  lead: { assessmentId: string },
  attorneyId: string | null,
  firm: FirmVisibility,
): Promise<boolean> {
  if (firm.canViewAllCases) return true
  if (firm.canViewTeamCases === false) return false
  const staffed = await (prisma as any).firmCaseAssignment.findFirst({
    where: { assessmentId: lead.assessmentId, status: 'active' },
    select: { id: true },
  })
  if (!staffed) return true
  return onFirmCaseTeam(lead, attorneyId, firm)
}

async function getAttorneyFromReq(req: any) {
  if (!req.user?.email) {
    return { error: { status: 401, message: 'Authentication required' } }
  }

  const attorney = await prisma.attorney.findFirst({
    where: { email: req.user.email }
  })

  if (!attorney) {
    return { error: { status: 403, message: 'Attorney profile not found' } }
  }

  const firm = await resolveFirmVisibility(req, attorney)

  return { attorney, firm }
}

type ScopeError = { error: { status: number; message: string } }

/**
 * The attorneys whose consults the caller manages. An attorney manages their
 * own. Firm staff holding `SCHEDULE_PERMISSION` have no calendar of their
 * own and manage every attorney in the firm on their behalf.
 */
async function getSchedulingScope(
  req: any,
): Promise<ScopeError | { self: any | null; attorneys: any[] }> {
  if (!req.user?.email) {
    return { error: { status: 401, message: 'Authentication required' } }
  }
  const self = await prisma.attorney.findFirst({ where: { email: req.user.email } })
  if (self) return { self, attorneys: [self] }

  const access = await getRequestMemberAccess(req)
  if (!access || !access.permissions.includes(SCHEDULE_PERMISSION)) {
    return {
      error: {
        status: 403,
        message: 'Your firm role does not allow scheduling consultations. Ask your firm admin to update your permissions.',
      },
    }
  }
  const attorneys = await prisma.attorney.findMany({
    where: schedulableFirmAttorneysWhere(access.lawFirmId) as any,
    orderBy: { name: 'asc' },
  })
  return { self: null, attorneys }
}

/** The attorney who owns an appointment, when the caller may manage it. */
async function getAppointmentAttorney(req: any, appointmentId: string): Promise<ScopeError | { attorney: any }> {
  const scope = await getSchedulingScope(req)
  if ('error' in scope) return scope
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, attorneyId: { in: scope.attorneys.map((a) => a.id) } },
    select: { attorneyId: true },
  })
  const attorney = appointment && scope.attorneys.find((a) => a.id === appointment.attorneyId)
  if (!attorney) return { error: { status: 404, message: 'Appointment not found' } }
  return { attorney }
}

/**
 * Non-attorney firm staff (paralegals, case managers) have a User + FirmMember
 * but no Attorney row. When a workflow step is assigned to them they must be
 * able to open the case, so callers can opt into this fallback instead of
 * dead-ending on "Attorney profile not found" (CP-332).
 *
 * Reads accept a pending invitation, which is deliberate: an invited colleague
 * should be able to look at the case they were brought in for. Writes must pass
 * `activeOnly`, so someone who was merely invited cannot change case data before
 * accepting.
 */
async function getFirmMemberLeadAccess(
  req: any,
  lead: { id: string; assessmentId: string },
  options: { activeOnly?: boolean; caseInHand?: boolean } = {}
) {
  const userId = req.user?.id
  if (!userId) return null

  const member = await (prisma as any).firmMember.findFirst({
    where: { userId, status: { in: options.activeOnly ? ['active'] : ['active', 'invited'] } },
    select: { id: true, lawFirmId: true, role: true }
  })
  if (!member) return null

  const caseWorkflow = await (prisma as any).caseWorkflow.findUnique({
    where: { assessmentId: lead.assessmentId },
    select: { lawFirmId: true, items: { select: { assignedFirmMemberId: true } } }
  })

  const firm = await resolveFirmVisibility(req, null)
  const assignedStep = (caseWorkflow?.items || []).some(
    (item: any) => item.assignedFirmMemberId === member.id
  )
  if (assignedStep && firm.canViewTeamCases !== false) return member
  const sameFirm = !!member.lawFirmId && caseWorkflow?.lawFirmId === member.lawFirmId
  if (sameFirm && (await sameFirmMayRead(lead, null, firm))) return member

  // A routed lead has no CaseWorkflow until somebody applies one, so requiring
  // that row dead-ended precisely the members whose work starts before it
  // exists: firm-wide visibility listed the lead for them under New Leads and
  // opening it then answered 403. Fall back to the same firm claim the list is
  // built from, so the two agree.
  return (await firmGrantsLeadRead(lead, null, firm, { caseInHand: options.caseInHand })) ? member : null
}

/**
 * Case Specialists have no Attorney row, so every lead-scoped endpoint refused
 * them. They need the read-only intelligence endpoints on the cases they work.
 *
 * Scope is the assisted-intake queue and nothing else: the case must have a
 * `CaseAssistance` row that is either theirs or unassigned. A case an attorney
 * has taken is firm casework — privileged work product between that firm and
 * its client — and a specialist has no business in it even if they handled the
 * intake, so `routingLocked` and the engaged statuses close the door.
 */
async function getSpecialistLeadAccess(req: any, lead: { assessmentId: string; status?: string | null; routingLocked?: boolean }) {
  if (!canWorkCaseAssistance(req.user)) return null

  if (lead.routingLocked || isEngagedLeadStatus(String(lead.status || '').toLowerCase())) {
    return null
  }

  const assistance = await prisma.caseAssistance.findUnique({
    where: { assessmentId: lead.assessmentId },
    select: { id: true, assignedSpecialistId: true },
  })
  if (!assistance) return null

  // Admins supervise the whole queue; a specialist sees their own plus whatever
  // nobody has picked up.
  const mine = assistance.assignedSpecialistId === req.user?.id
  const unassigned = !assistance.assignedSpecialistId
  if (!mine && !unassigned && !isCaseAssistanceManager(req.user)) return null

  return assistance
}

export async function getAuthorizedLead(
  req: any,
  leadId: string,
  // `firmMemberWrite` narrows the non-attorney fallback to accepted members, for
  // endpoints that change case data rather than just read it. `staffCan` opens
  // a write to accepted staff whose role holds that permission group ('any' for
  // collaboration every case-team member may do); attorneys are not affected.
  // `allowMarketplaceRead` is reserved for explicitly deidentified offer views.
  options: {
    allowFirmMember?: boolean
    firmMemberWrite?: boolean
    staffCan?: CaseActionGroup | 'any'
    allowMarketplaceRead?: boolean
    // Reads of identified client data: a pending offer is de-identified until
    // the attorney accepts, so it grants nothing here.
    caseInHand?: boolean
  } = {}
) {
  if (options.staffCan) {
    options = { ...options, allowFirmMember: true, firmMemberWrite: true }
  }
  // A pending offer is not yet bought: it opens only the explicitly de-identified
  // offer views. Every other read treats the case as not in hand.
  if (options.allowMarketplaceRead !== true) {
    options = { ...options, caseInHand: true }
  }
  if (!req.user?.email) {
    return { error: { status: 401, message: 'Authentication required' } }
  }

  const attorney = await prisma.attorney.findFirst({
    where: { email: req.user.email }
  })

  if (!attorney) {
    // Checked before the firm-member fallback because a specialist has no
    // FirmMember row either, and would otherwise fall through to the 403.
    if (canWorkCaseAssistance(req.user)) {
      const lead = await prisma.leadSubmission.findUnique({ where: { id: leadId } })
      if (!lead) {
        return { error: { status: 404, message: 'Lead not found' } }
      }
      const assistance = await getSpecialistLeadAccess(req, lead)
      if (assistance) {
        return { attorney: null as any, assistance, lead }
      }
    }
    if (options.allowFirmMember) {
      const lead = await prisma.leadSubmission.findUnique({ where: { id: leadId } })
      if (!lead) {
        return { error: { status: 404, message: 'Lead not found' } }
      }
      if (options.caseInHand && !lead.routingLocked) {
        return { error: { status: 403, message: 'Not authorized to view this lead' } }
      }
      const firmMember = await getFirmMemberLeadAccess(req, lead, {
        activeOnly: options.firmMemberWrite,
        caseInHand: options.caseInHand,
      })
      if (firmMember) {
        const group = options.staffCan
        if (group && group !== 'any') {
          const access = await getRequestMemberAccess(req)
          if (!firmAllows(access, [...CASE_ACTION_PERMISSIONS[group]])) {
            return {
              error: {
                status: 403,
                message: 'Your firm role does not allow this action. Ask your firm admin to update your permissions.',
              },
            }
          }
        }
        return { attorney: null as any, firmMember, lead }
      }
    } else if (req.user?.id) {
      const member = await (prisma as any).firmMember.findFirst({
        where: { userId: req.user.id, status: 'active' },
        select: { id: true },
      })
      if (member) {
        return {
          error: {
            status: 403,
            message: 'Your firm role does not allow this action. Ask your firm admin or the lead attorney.',
          },
        }
      }
    }
    return { error: { status: 403, message: 'Attorney profile not found' } }
  }

  const lead = await prisma.leadSubmission.findUnique({
    where: { id: leadId }
  })

  if (!lead) {
    return { error: { status: 404, message: 'Lead not found' } }
  }

  const isShared = lead.assignmentType === 'shared'
  const isAssigned = lead.assignedAttorneyId === attorney.id
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || 'GET').toUpperCase())
  const intro = await prisma.introduction.findFirst({
    where: {
      assessmentId: lead.assessmentId,
      attorneyId: attorney.id,
      status: isWrite || options.caseInHand ? 'ACCEPTED' : { in: ['PENDING', 'ACCEPTED'] },
    }
  })
  const ethicalWall = await prisma.ethicalWall.findFirst({
    where: {
      assessmentId: lead.assessmentId,
      blockedAttorneyId: attorney.id
    }
  })
  const assignedAttorney = lead.assignedAttorneyId
    ? await prisma.attorney.findUnique({
        where: { id: lead.assignedAttorneyId },
        select: { lawFirmId: true }
      })
    : null
  // A case that reached the firm by introduction has no assignedAttorneyId, so
  // fall back to the firm that owns the case workflow — otherwise a genuine
  // same-firm colleague assigned a step is refused access (CP-332).
  const workflowFirmId = attorney.lawFirmId
    ? (
        await (prisma as any).caseWorkflow.findUnique({
          where: { assessmentId: lead.assessmentId },
          select: { lawFirmId: true }
        })
      )?.lawFirmId ?? null
    : null
  const firmColleague =
    !!attorney.lawFirmId &&
    ((!!assignedAttorney?.lawFirmId && attorney.lawFirmId === assignedAttorney.lawFirmId) ||
      (!!workflowFirmId && attorney.lawFirmId === workflowFirmId))
  // A colleague reads the case only while it is unstaffed or they are on its team.
  const sameFirm =
    firmColleague && !isAssigned && (await sameFirmMayRead(lead, attorney.id, await resolveFirmVisibility(req, attorney)))
  const acceptedShare = await prisma.caseShare.findFirst({
    where: {
      assessmentId: lead.assessmentId,
      status: 'accepted',
      OR: [
        { sharedWithAttorneyId: attorney.id },
        { sharedWithEmail: attorney.email || undefined }
      ]
    }
  })
  const currentIntro = !!intro
  const writableShare = !!acceptedShare && acceptedShare.accessLevel === 'edit'

  if (ethicalWall) {
    return { error: { status: 403, message: 'Access restricted by ethical wall' } }
  }

  // Routing sets assignedAttorneyId and the firm stamp when it *offers* a case,
  // and decline/expiry clear neither, so assignment, firm and share claims below
  // all read as held before anyone has paid. Until acceptance locks the case,
  // the identified case opens only to an accepted offer.
  if (options.caseInHand && !lead.routingLocked && !currentIntro) {
    return { error: { status: 403, message: isWrite ? 'Not authorized to modify this lead' : 'Not authorized to view this lead' } }
  }

  // The shared/marketplace pool exposes live claimant PII. Access to a lead that
  // is *only* reachable because it sits in that pool requires a vetted attorney;
  // an unverified account must not read PII before its bar status is confirmed.
  // A real relationship (assigned, introduced, same firm, accepted share) still
  // grants access regardless, since that attorney has already engaged the case.
  const sharedAccess =
    !isWrite && !options.caseInHand && options.allowMarketplaceRead === true && isShared && attorney.isVerified

  const firmGrant =
    !isWrite && !sharedAccess && !isAssigned && !currentIntro && !sameFirm && !acceptedShare
      ? await firmGrantsLeadRead(lead, attorney.id, await resolveFirmVisibility(req, attorney), {
          caseInHand: options.caseInHand,
        })
      : false
  const shareAccess = isWrite ? writableShare : !!acceptedShare

  if (!sharedAccess && !isAssigned && !currentIntro && !sameFirm && !shareAccess && !firmGrant) {
    return {
      error: {
        status: 403,
        message: isWrite ? 'Not authorized to modify this lead' : 'Not authorized to view this lead',
      },
    }
  }

  return { attorney, lead }
}

const LEAD_STATUS_ORDER = ['submitted', 'contacted', 'consulted', 'retained']

/** Move a lead forward through the engagement statuses, never backward. */
export function advanceLeadStatus(current: string | null | undefined, next: string): string {
  const from = LEAD_STATUS_ORDER.indexOf(String(current || ''))
  const to = LEAD_STATUS_ORDER.indexOf(next)
  if (from === -1 && current) return current
  return to > from ? next : String(current || next)
}

/**
 * The attorney a non-attorney staff write is performed on behalf of: the case
 * team's lead attorney, else the lead's assigned attorney, and only within the
 * staff member's own firm. Consults land on that attorney's calendar and client
 * requests go out under their name.
 */
export async function resolveActingAttorney(auth: { attorney?: any; firmMember?: any; lead: any }) {
  if (auth.attorney) return auth.attorney
  const lawFirmId = auth.firmMember?.lawFirmId
  if (!lawFirmId) return null
  const teamLead = await (prisma as any).firmCaseAssignment.findFirst({
    where: {
      assessmentId: auth.lead.assessmentId,
      lawFirmId,
      role: 'lead_attorney',
      status: 'active',
      assignedAttorneyId: { not: null },
    },
    select: { assignedAttorneyId: true },
  })
  const attorneyId = teamLead?.assignedAttorneyId || auth.lead.assignedAttorneyId
  if (!attorneyId) return null
  const attorney = await prisma.attorney.findUnique({ where: { id: attorneyId } })
  return attorney && attorney.lawFirmId === lawFirmId ? attorney : null
}

/**
 * Who is speaking in a client chat. Attorneys speak for themselves. Staff whose
 * role may message clients post in the case's lead-attorney room, because chat
 * rooms are keyed by client + attorney.
 */
async function getMessagingActor(
  req: any,
  assessmentId: string | null | undefined,
): Promise<
  | { error: { status: number; message: string }; attorney?: undefined; staff?: undefined }
  | { error?: undefined; attorney: any; staff: { userId: string; name: string } | null }
> {
  const own = await getAttorneyFromReq(req)
  if (!own.error) return { attorney: own.attorney, staff: null }
  if (own.error.status !== 403 || !assessmentId) return { error: own.error }

  const leads = await prisma.leadSubmission.findMany({ where: { assessmentId }, select: { id: true } })
  let refusal: { status: number; message: string } = own.error
  for (const { id } of leads) {
    const auth = await getAuthorizedLead(req, id, { staffCan: 'message' })
    if (auth.error) {
      refusal = auth.error
      continue
    }
    const acting = await resolveActingAttorney(auth as any)
    if (!acting) return { error: { status: 409, message: 'Assign a lead attorney to this case first.' } }
    const name = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || 'Firm staff'
    return { attorney: acting, staff: { userId: req.user.id, name } }
  }
  return { error: refusal }
}

/**
 * Resolves the speaker for an existing chat room. Callers still scope their room
 * query to `attorney.id`, which is what confines staff to the lead attorney's room.
 */
async function getChatRoomActor(req: any, chatRoomId: string) {
  const own = await getAttorneyFromReq(req)
  if (!own.error) return { attorney: own.attorney, staff: null }
  if (own.error.status !== 403) return { error: own.error }
  const room = await prisma.chatRoom.findUnique({
    where: { id: chatRoomId },
    select: { attorneyId: true, assessmentId: true },
  })
  const actor = await getMessagingActor(req, room?.assessmentId)
  if (actor.error) return actor
  if (!room || room.attorneyId !== actor.attorney.id) {
    return { error: { status: 404, message: 'Chat room not found' } }
  }
  return actor
}

/**
 * Client-facing case work (document requests, consult scheduling) is only valid
 * once the attorney has taken the case. A routed offer still sitting in
 * `submitted` is a review, and a `rejected` lead is gone — reaching out to the
 * plaintiff in either state is out of bounds (CP-408).
 */
export function checkLeadIsAccepted(
  lead: { status?: string | null },
  action: string
): { status: number; message: string } | null {
  const status = String(lead?.status || '').trim().toLowerCase()
  if (isEngagedLeadStatus(status)) return null
  if (status === 'rejected' || status === 'declined') {
    return { status: 409, message: `This case was declined, so ${action} is no longer available.` }
  }
  // An allowlist rather than a denylist: this used to reject only 'submitted'
  // and 'rejected', so a lead in any other lifecycle state was actionable
  // (CP-426).
  return { status: 409, message: `Accept this case before ${action}.` }
}

async function computeCaseHealth(leadId: string, assessmentId: string, attorneyId?: string) {
  const now = new Date()
  let score = 100
  const factors: Array<{ key: string; detail: string }> = []
  const alerts: Array<{ type: string; severity: 'warning' | 'critical'; message: string }> = []

  const [
    leadSubmission,
    evidenceFiles,
    appointments,
    insuranceDetails,
    invoices,
    openTasks,
    negotiationEvents,
    openLiens,
    latestContact,
  ] = await Promise.all([
    prisma.leadSubmission.findUnique({
      where: { id: leadId },
      select: {
        liabilityScore: true,
        viabilityScore: true,
        causationScore: true,
        damagesScore: true,
        evidenceChecklist: true,
        submittedAt: true
      }
    }),
    prisma.evidenceFile.findMany({
      where: { assessmentId },
      select: { category: true, createdAt: true }
    }),
    prisma.appointment.findMany({
      where: { assessmentId },
      select: { status: true, scheduledAt: true }
    }),
    prisma.insuranceDetail.findMany({
      where: { assessmentId, archivedAt: null },
      select: { policyLimit: true }
    }),
    prisma.billingInvoice.findMany({
      where: { assessmentId },
      select: { amount: true, status: true, dueDate: true, createdAt: true }
    }),
    prisma.caseTask.findMany({
      where: { assessmentId, status: 'open', dueDate: { not: null } },
      select: { dueDate: true, taskType: true, title: true }
    }),
    prisma.negotiationEvent.findMany({
      where: { assessmentId },
      orderBy: { eventDate: 'asc' },
      select: { eventType: true, amount: true, eventDate: true, status: true, concessionValue: true }
    }),
    prisma.lienHolder.count({
      where: { assessmentId, status: { not: 'resolved' } }
    }),
    prisma.leadContact.findFirst({
      where: { leadId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true }
    })
  ])

  const overdueTasks = openTasks.filter((task) => task.dueDate && task.dueDate.getTime() < now.getTime()).length
  if (overdueTasks > 0) {
    const penalty = Math.min(30, overdueTasks * 10)
    score -= penalty
    factors.push({ key: 'overdue_tasks', detail: `${overdueTasks} overdue tasks` })
    alerts.push({ type: 'deadline_risk', severity: 'critical', message: `${overdueTasks} overdue tasks` })
  }

  if (openLiens > 0) {
    const penalty = Math.min(20, openLiens * 5)
    score -= penalty
    factors.push({ key: 'open_liens', detail: `${openLiens} open liens` })
  }

  const latestNegotiation = negotiationEvents.length > 0 ? negotiationEvents[negotiationEvents.length - 1] : null
  if (!latestNegotiation) {
    score -= 10
    factors.push({ key: 'negotiation_stale', detail: 'No negotiation events logged' })
    alerts.push({ type: 'stalled_case', severity: 'warning', message: 'No negotiation events logged' })
  } else {
    const days = Math.floor((now.getTime() - new Date(latestNegotiation.eventDate).getTime()) / 86400000)
    if (days > 30) {
      score -= 10
      factors.push({ key: 'negotiation_stale', detail: `No negotiation in ${days} days` })
      alerts.push({ type: 'stalled_case', severity: 'warning', message: `No negotiation in ${days} days` })
    }
  }

  if (!latestContact) {
    score -= 10
    factors.push({ key: 'contact_gap', detail: 'No contact attempts logged' })
    alerts.push({ type: 'stalled_case', severity: 'warning', message: 'No contact attempts logged' })
  } else {
    const days = Math.floor((now.getTime() - new Date(latestContact.createdAt).getTime()) / 86400000)
    if (days > 14) {
      score -= 10
      factors.push({ key: 'contact_gap', detail: `No contact in ${days} days` })
      if (days > 30) {
        alerts.push({ type: 'stalled_case', severity: 'warning', message: `No contact in ${days} days` })
      }
    }
  }

  const liabilityScores = [
    leadSubmission?.liabilityScore,
    leadSubmission?.viabilityScore,
    leadSubmission?.causationScore,
    leadSubmission?.damagesScore
  ].filter((value) => typeof value === 'number') as number[]
  // These four columns are stored 0-1, so the mean has to be scaled before it
  // can sit beside `evidenceCompleteness` and the other 0-100 components.
  // Rounding the raw mean produced 0 or 1 for every scored case, which both
  // rendered as "Liability strength: 1" and dragged the composite health score
  // down by roughly 16 points — so the check below always fired.
  const liabilityStrength = liabilityScores.length
    ? Math.round((liabilityScores.reduce((sum, value) => sum + value, 0) / liabilityScores.length) * 100)
    : 50
  if (liabilityStrength < 60) {
    factors.push({ key: 'liability_strength', detail: 'Liability strength is below target' })
  }

  const requiredCategories = ['medical_records', 'police_report', 'bills', 'photos']
  const categoriesPresent = new Set(evidenceFiles.map((file) => file.category))
  let checklistTotal = 0
  let checklistMissing = 0
  if (leadSubmission?.evidenceChecklist) {
    try {
      const parsed = JSON.parse(leadSubmission.evidenceChecklist)
      if (Array.isArray(parsed)) {
        parsed.forEach((item) => {
          checklistTotal += 1
          const status = String(item?.status || item?.state || '').toLowerCase()
          const completed = item?.completed === true || item?.present === true
          if (!completed && (status === 'missing' || status === 'needed' || status === 'incomplete' || status === '')) {
            checklistMissing += 1
          }
        })
      }
    } catch (err) {
      checklistTotal = 0
      checklistMissing = 0
    }
  }
  const evidenceCompleteness = checklistTotal > 0
    ? Math.round(((checklistTotal - checklistMissing) / checklistTotal) * 100)
    : Math.round((requiredCategories.filter((category) => categoriesPresent.has(category)).length / requiredCategories.length) * 100)
  if (evidenceCompleteness < 70) {
    factors.push({ key: 'evidence_completeness', detail: 'Evidence completeness below target' })
    alerts.push({ type: 'evidence_gaps', severity: 'warning', message: 'Evidence gaps detected' })
  }

  const medicalEvidenceCount = evidenceFiles.filter((file) => file.category === 'medical_records' || file.category === 'bills').length
  const completedAppointments = appointments.filter((item) => item.status === 'COMPLETED').length
  const medicalTreatment = medicalEvidenceCount > 0 && completedAppointments > 0
    ? 90
    : medicalEvidenceCount > 0
      ? 70
      : completedAppointments > 0
        ? 60
        : 40
  if (medicalTreatment < 60) {
    factors.push({ key: 'medical_treatment', detail: 'Medical treatment documentation is thin' })
    alerts.push({ type: 'evidence_gaps', severity: 'warning', message: 'Medical treatment records missing' })
  }

  const policyLimit = insuranceDetails.reduce((max, item) => Math.max(max, item.policyLimit || 0), 0)
  const latestDemand = negotiationEvents.filter((event) => event.eventType === 'demand').slice(-1)[0]?.amount || null
  const latestOffer = negotiationEvents.filter((event) => event.eventType === 'offer').slice(-1)[0]?.amount || null
  let insuranceConstraints = 100
  if (!insuranceDetails.length) {
    insuranceConstraints = 60
    factors.push({ key: 'insurance_constraints', detail: 'Insurance coverage not documented' })
  } else if (policyLimit && latestDemand && latestDemand > policyLimit) {
    insuranceConstraints = latestDemand > policyLimit * 1.2 ? 40 : 55
    factors.push({ key: 'insurance_constraints', detail: 'Demand exceeds policy limits' })
    alerts.push({ type: 'value_leakage', severity: 'warning', message: 'Demand exceeds policy limits' })
  }

  let timeRisk = 100
  const nextDueDate = openTasks
    .map((task) => task.dueDate)
    .filter((date): date is Date => Boolean(date))
    .sort((a, b) => a.getTime() - b.getTime())[0]
  if (nextDueDate) {
    const daysUntil = Math.floor((nextDueDate.getTime() - now.getTime()) / 86400000)
    if (daysUntil < 0) {
      timeRisk = 40
      alerts.push({ type: 'deadline_risk', severity: 'critical', message: 'Deadlines are overdue' })
    } else if (daysUntil <= 7) {
      timeRisk = 60
      alerts.push({ type: 'deadline_risk', severity: 'warning', message: 'Upcoming deadlines within 7 days' })
    } else if (daysUntil <= 30) {
      timeRisk = 80
    }
  }

  const invoiceTotal = invoices.reduce((sum, invoice) => sum + (invoice.amount || 0), 0)
  const costBasis = policyLimit || latestOffer || latestDemand || 1
  const costRatio = invoiceTotal / costBasis
  let costBurn = 95
  if (invoiceTotal > 0) {
    if (costRatio > 0.6) {
      costBurn = 40
    } else if (costRatio > 0.4) {
      costBurn = 55
    } else if (costRatio > 0.25) {
      costBurn = 70
    } else {
      costBurn = 85
    }
  }
  if (costRatio > 0.4) {
    alerts.push({ type: 'over_investment', severity: 'warning', message: 'Cost burn is high versus expected recovery' })
    factors.push({ key: 'cost_burn', detail: 'Cost burn is high versus expected recovery' })
  }

  const totalConcessions = negotiationEvents
    .filter((event) => Number(event.concessionValue))
    .reduce((sum, event) => sum + Number(event.concessionValue || 0), 0)
  if (latestDemand && latestOffer) {
    const gap = latestDemand - latestOffer
    if (gap > latestDemand * 0.25) {
      alerts.push({ type: 'value_leakage', severity: 'warning', message: 'Demand-offer gap remains wide' })
    }
  }
  if (latestDemand && totalConcessions > latestDemand * 0.15) {
    alerts.push({ type: 'value_leakage', severity: 'warning', message: 'Concessions are eroding case value' })
  }

  const components = {
    liabilityStrength,
    evidenceCompleteness,
    medicalTreatment,
    insuranceConstraints,
    timeRisk,
    costBurn
  }

  const baseScore = Math.round(
    Object.values(components).reduce((sum, value) => sum + value, 0) / Object.values(components).length
  )
  const alertPenalty = alerts.reduce((sum, alert) => sum + (alert.severity === 'critical' ? 10 : 5), 0)
  score = Math.max(0, Math.min(100, baseScore - alertPenalty))
  const level = score >= 80 ? 'green' : score >= 60 ? 'yellow' : 'red'

  let escalations: Array<{ threshold: number; action: string }> = []
  if (attorneyId) {
    const rules = await prisma.healthEscalationRule.findMany({
      where: { attorneyId },
      orderBy: { threshold: 'asc' },
      select: { threshold: true, action: true }
    })
    escalations = rules
      .filter(rule => score <= rule.threshold)
      .map(rule => ({ threshold: rule.threshold, action: rule.action }))
  }

  return { score, level, factors, escalations, alerts, components }
}

function buildDecisionRecommendation(
  lead: any,
  evidenceCount: number,
  profile?: { riskTolerance?: string | null; negotiationStyle?: string | null }
) {
  const viability = Number(lead.viabilityScore || 0)
  const liability = Number(lead.liabilityScore || 0)
  const causation = Number(lead.causationScore || 0)
  const damages = Number(lead.damagesScore || 0)
  const averageScore = (viability + liability + causation + damages) / 4
  const evidenceScore = Math.min(1, evidenceCount / 5)
  const baseScore = averageScore * 0.7 + evidenceScore * 0.3

  let threshold = 0.6
  if (profile?.riskTolerance === 'high') {
    threshold = 0.5
  } else if (profile?.riskTolerance === 'low') {
    threshold = 0.7
  }

  const confidence = Math.round(baseScore * 100)

  const recommendedDecision = averageScore >= threshold && evidenceScore >= 0.4 ? 'accept' : 'reject'
  const evidenceLabel = evidenceCount >= 5 ? 'strong' : evidenceCount >= 2 ? 'moderate' : 'thin'
  const styleNote = profile?.negotiationStyle ? ` Style: ${profile.negotiationStyle}.` : ''
  const riskNote = profile?.riskTolerance ? ` Risk tolerance: ${profile.riskTolerance}.` : ''
  const rationale = `Scores avg ${(averageScore * 100).toFixed(0)}% with ${evidenceLabel} evidence (${evidenceCount} files).${styleNote}${riskNote}`

  return {
    recommendedDecision,
    recommendedConfidence: confidence,
    recommendedRationale: rationale,
    recommendedData: JSON.stringify({
      viability,
      liability,
      causation,
      damages,
      averageScore,
      threshold,
      evidenceCount,
      evidenceScore
    })
  }
}

const attorneyDecisionProfileSelect = {
  id: true,
  attorneyId: true,
  lawFirmId: true,
  negotiationStyle: true,
  riskTolerance: true,
  preferences: true,
  createdAt: true,
  updatedAt: true,
} as const

const decisionMemorySelect = {
  id: true,
  leadId: true,
  assessmentId: true,
  attorneyId: true,
  lawFirmId: true,
  recommendedDecision: true,
  recommendedConfidence: true,
  recommendedRationale: true,
  recommendedData: true,
  attorneyDecision: true,
  attorneyRationale: true,
  override: true,
  decisionAt: true,
  outcomeStatus: true,
  outcomeNotes: true,
  outcomeAt: true,
  retained: true,
  settlementAmount: true,
  wentToTrial: true,
  attorneySatisfaction: true,
  attorneySatisfactionNotes: true,
  plaintiffSatisfaction: true,
  plaintiffSatisfactionNotes: true,
  plaintiffSatisfactionAt: true,
  createdAt: true,
  updatedAt: true,
} as const

const attorneyIdentitySelect = {
  id: true,
  lawFirmId: true,
} as const

const attorneyDecisionBenchmarkHistorySelect = {
  attorneyDecision: true,
  outcomeStatus: true,
} as const

const firmDecisionBenchmarkHistorySelect = {
  attorneyDecision: true,
  outcomeStatus: true,
  attorneyRationale: true,
} as const

const decisionSummaryHistorySelect = {
  attorneyDecision: true,
  outcomeStatus: true,
  override: true,
  recommendedConfidence: true,
  attorneyRationale: true,
} as const

const negotiationEventSelect = {
  id: true,
  assessmentId: true,
  eventType: true,
  amount: true,
  eventDate: true,
  status: true,
  notes: true,
  counterpartyType: true,
  insurerName: true,
  adjusterName: true,
  adjusterEmail: true,
  adjusterPhone: true,
  concessionValue: true,
  concessionNotes: true,
  acceptanceRationale: true,
  terms: true,
  proofFileIds: true,
  sharedWithClientAt: true,
  clientDecision: true,
  clientDecisionNote: true,
  clientDecidedAt: true,
  clientDecisionExpiresAt: true,
  createdByName: true,
  createdAt: true,
  updatedAt: true,
} as const

const negotiationInsightEventSelect = {
  eventType: true,
  amount: true,
  eventDate: true,
  status: true,
  insurerName: true,
  adjusterName: true,
  concessionValue: true,
} as const

const caseNoteSelect = {
  id: true,
  assessmentId: true,
  authorId: true,
  authorName: true,
  authorEmail: true,
  noteType: true,
  message: true,
  createdAt: true,
  updatedAt: true,
} as const

const caseCommentSelect = {
  id: true,
  threadId: true,
  authorId: true,
  authorName: true,
  authorEmail: true,
  message: true,
  mentions: true,
  createdAt: true,
  updatedAt: true,
} as const

const caseCommentThreadSelect = {
  id: true,
  assessmentId: true,
  title: true,
  threadType: true,
  allowedRoles: true,
  summary: true,
  createdById: true,
  createdByName: true,
  createdByEmail: true,
  lastCommentAt: true,
  createdAt: true,
  updatedAt: true,
} as const

const caseCommentThreadAccessSelect = {
  id: true,
  assessmentId: true,
  allowedRoles: true,
} as const

const insuranceDetailSelect = {
  id: true,
  assessmentId: true,
  carrierName: true,
  policyNumber: true,
  policyLimit: true,
  policyLimitBasis: true,
  archivedAt: true,
  adjusterName: true,
  adjusterEmail: true,
  adjusterPhone: true,
  notes: true,
  insuredParty: true,
  insuredName: true,
  insuredDriverName: true,
  coverageType: true,
  claimNumber: true,
  claimStatus: true,
  claimOpenedAt: true,
  decPageRequestId: true,
  coverageConfirmed: true,
  lorAcknowledgedAt: true,
  claimNumberAt: true,
  coverageConfirmedAt: true,
  liabilityDecision: true,
  liabilityDecisionAt: true,
  limitsDemandSentAt: true,
  limitsDemandDeadline: true,
  limitsDemandStatus: true,
  createdAt: true,
  updatedAt: true,
} as const

const INSURED_PARTIES = ['defendant', 'client'] as const
const COVERAGE_TYPES = ['liability', 'um', 'uim', 'medpay', 'pip', 'umbrella', 'health', 'other'] as const
const CLAIM_STATUSES = ['not_opened', 'open', 'accepted', 'denied', 'closed'] as const
const LIMIT_BASES = ['per_person', 'per_accident', 'combined_single', 'aggregate'] as const

function cleanName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 191) : null
}

function normalizeEnum<T extends readonly string[]>(
  value: unknown,
  allowed: T,
): T[number] | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T[number])
    : null
}

// Derive a suggested insurance record + claim-type (at-fault vs UM/UIM) from the
// plaintiff's intake answers, so the attorney's insurance form starts pre-filled
// rather than re-keying what the client already reported. The attorney still
// reviews and decides — this only proposes.
function buildInsuranceClaimSuggestion(facts: any) {
  const ins = (facts && typeof facts === 'object' ? facts.insurance : null) || {}
  const liability = (facts && typeof facts === 'object' ? facts.liability : null) || {}

  const otherPartyInsured: string | null = ins.other_party_insured ?? null
  const defendantPolicyLimit: number | null =
    typeof ins.policy_limit === 'number' ? ins.policy_limit : null
  const hasUmUim = Boolean(ins.has_um_uim_coverage)
  const hasPip = Boolean(ins.has_pip_coverage)
  const hasMedPay = Boolean(ins.has_med_pay_coverage)
  const plaintiffCarrier: string | null = ins.plaintiff_auto_carrier || null
  const faultBelief: string | null = liability.faultBelief ?? null

  const warnings: string[] = []
  let suggestion: {
    carrierName?: string
    policyLimit?: number
    insuredParty?: 'defendant' | 'client'
    coverageType?: 'liability' | 'um' | 'uim'
  } = {}
  let claimTypeLabel = 'Undetermined'
  let rationale = 'Confirm whether the at-fault party is insured to determine an at-fault vs UM claim.'
  let available = false

  if (otherPartyInsured === 'no') {
    available = true
    claimTypeLabel = "UM claim (client's own policy)"
    rationale = 'Intake indicates the at-fault party is uninsured, so recovery goes against the client’s own uninsured-motorist (UM) coverage.'
    suggestion = {
      insuredParty: 'client',
      coverageType: 'um',
      ...(plaintiffCarrier ? { carrierName: plaintiffCarrier } : {}),
    }
    if (!hasUmUim) {
      warnings.push('Client reported no UM/UIM coverage. Recovery may be limited. Confirm the policy.')
    }
  } else if (otherPartyInsured === 'yes') {
    available = true
    claimTypeLabel = 'At-fault claim (defendant’s insurer)'
    rationale = 'Intake indicates the at-fault party is insured; pursue the liability claim against their carrier.'
    suggestion = {
      insuredParty: 'defendant',
      coverageType: 'liability',
      ...(defendantPolicyLimit ? { policyLimit: defendantPolicyLimit } : {}),
    }
    if (hasUmUim && defendantPolicyLimit && defendantPolicyLimit <= 25000) {
      warnings.push('Defendant limits look low and the client has UM/UIM. Consider a UIM claim if liability limits are insufficient.')
    }
  } else if (otherPartyInsured === 'not_sure') {
    rationale = 'Client is unsure whether the at-fault party is insured. Request the Dec Page to confirm coverage before classifying the claim.'
  }

  return {
    available,
    claimTypeLabel,
    rationale,
    warnings,
    suggestion,
    intake: { otherPartyInsured, defendantPolicyLimit, hasUmUim, hasPip, hasMedPay, plaintiffCarrier, faultBelief },
  }
}

const lienHolderSelect = {
  id: true,
  assessmentId: true,
  name: true,
  type: true,
  amount: true,
  finalAmount: true,
  status: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const

const caseTaskSelect = {
  id: true,
  assessmentId: true,
  title: true,
  taskType: true,
  milestoneType: true,
  checkpointType: true,
  deadlineType: true,
  dueDate: true,
  reminderAt: true,
  escalationLevel: true,
  assignedRole: true,
  assignedTo: true,
  assignedUserId: true,
  status: true,
  reviewStatus: true,
  reviewedByName: true,
  reviewedAt: true,
  priority: true,
  notes: true,
  subtasks: true,
  estimateMinutes: true,
  createdById: true,
  createdByName: true,
  sourceTemplateId: true,
  sourceTemplateStepId: true,
  workflowPhase: true,
  workflowStage: true,
  mergedIntoId: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const

// How far either side of intake an unattached plaintiff upload may sit and still
// be treated as belonging to that intake. See the orphan recovery in
// `GET /leads/:leadId/evidence`.
const EVIDENCE_ORPHAN_WINDOW_DAYS = 7

const billingInvoiceSelect = {
  id: true,
  assessmentId: true,
  invoiceNumber: true,
  amount: true,
  status: true,
  dueDate: true,
  paidAt: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const

const billingPaymentSelect = {
  id: true,
  assessmentId: true,
  amount: true,
  method: true,
  receivedAt: true,
  reference: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const

const analyticsLeadSelect = {
  id: true,
  assessmentId: true,
  assignedAttorneyId: true,
  status: true,
  submittedAt: true,
  convertedAt: true,
  assessment: {
    select: {
      claimType: true,
      venueState: true,
    }
  }
} as const

const analyticsInvoiceSelect = {
  assessmentId: true,
  amount: true,
} as const

const analyticsPaymentSelect = {
  assessmentId: true,
  amount: true,
} as const

const analyticsNegotiationSelect = {
  assessmentId: true,
  eventType: true,
  status: true,
  amount: true,
} as const

const analyticsInsuranceSelect = {
  assessmentId: true,
  carrierName: true,
  adjusterName: true,
} as const

const analyticsForecastSelect = {
  totalFees: true,
  platformSpend: true,
} as const

const chatMessageSelect = {
  id: true,
  chatRoomId: true,
  senderId: true,
  senderType: true,
  content: true,
  messageType: true,
  metadata: true,
  isRead: true,
  readAt: true,
  createdAt: true,
} as const

const chatMessagePreviewSelect = {
  content: true,
  senderType: true,
  createdAt: true,
} as const

const chatRoomOwnershipSelect = {
  id: true,
} as const

const chatRoomSummarySelect = {
  id: true,
  assessmentId: true,
  lastMessageAt: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
    }
  },
  assessment: {
    select: {
      id: true,
      claimType: true,
      venueState: true,
    }
  },
  messages: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: chatMessagePreviewSelect
  }
} as const

const chatRoomDetailSelect = {
  id: true,
  lastMessageAt: true,
  user: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      avatar: true,
    }
  },
  assessment: {
    select: {
      id: true,
      claimType: true,
      venueState: true,
    }
  },
  messages: {
    orderBy: { createdAt: 'desc' as const },
    take: 20,
    select: chatMessageSelect
  }
} as const

function buildFirmPatterns(history: Array<{ attorneyDecision: string | null; outcomeStatus: string | null; attorneyRationale: string | null }>) {
  const successOutcomes = new Set(['retained', 'settled', 'won'])
  const acceptCases = history.filter(item => item.attorneyDecision === 'accept')
  const rejectCases = history.filter(item => item.attorneyDecision === 'reject')
  const acceptSuccess = acceptCases.filter(item => item.outcomeStatus && successOutcomes.has(item.outcomeStatus)).length
  const rejectSuccess = rejectCases.filter(item => item.outcomeStatus && successOutcomes.has(item.outcomeStatus)).length

  const topRationales = history
    .map(item => item.attorneyRationale)
    .filter((item): item is string => Boolean(item && item.length > 0))
    .slice(0, 3)

  return {
    totalDecisions: history.length,
    acceptSuccessRate: acceptCases.length ? Math.round((acceptSuccess / acceptCases.length) * 100) : 0,
    rejectSuccessRate: rejectCases.length ? Math.round((rejectSuccess / rejectCases.length) * 100) : 0,
    recentRationales: topRationales
  }
}

function buildAttorneyPatterns(history: Array<{ attorneyDecision: string | null; outcomeStatus: string | null }>) {
  const successOutcomes = new Set(['retained', 'settled', 'won'])
  const acceptCases = history.filter(item => item.attorneyDecision === 'accept')
  const rejectCases = history.filter(item => item.attorneyDecision === 'reject')
  const acceptSuccess = acceptCases.filter(item => item.outcomeStatus && successOutcomes.has(item.outcomeStatus)).length
  const rejectSuccess = rejectCases.filter(item => item.outcomeStatus && successOutcomes.has(item.outcomeStatus)).length

  return {
    totalDecisions: history.length,
    acceptSuccessRate: acceptCases.length ? Math.round((acceptSuccess / acceptCases.length) * 100) : 0,
    rejectSuccessRate: rejectCases.length ? Math.round((rejectSuccess / rejectCases.length) * 100) : 0
  }
}

function buildDecisionSummary(history: Array<{
  attorneyDecision: string | null
  outcomeStatus: string | null
  override: boolean | null
  recommendedConfidence: number | null
  attorneyRationale: string | null
}>) {
  const total = history.length
  const acceptCount = history.filter(item => item.attorneyDecision === 'accept').length
  const rejectCount = history.filter(item => item.attorneyDecision === 'reject').length
  const overrideCount = history.filter(item => item.override).length
  const avgConfidence = total
    ? Math.round(history.reduce((sum, item) => sum + (item.recommendedConfidence || 0), 0) / total)
    : 0
  const topRationales = history
    .map(item => item.attorneyRationale)
    .filter((item): item is string => Boolean(item && item.length > 0))
    .slice(0, 3)

  const outcomeCounts = history.reduce<Record<string, number>>((acc, item) => {
    if (!item.outcomeStatus) return acc
    acc[item.outcomeStatus] = (acc[item.outcomeStatus] || 0) + 1
    return acc
  }, {})

  return {
    totalDecisions: total,
    acceptCount,
    rejectCount,
    overrideRate: total ? Math.round((overrideCount / total) * 100) : 0,
    avgConfidence,
    outcomeCounts,
    topRationales
  }
}

function getUserRole(userEmail: string | undefined) {
  if (!userEmail) return 'staff'
  return 'attorney'
}

function parseAllowedRoles(value?: string | string[]) {
  if (!value) return null
  if (Array.isArray(value)) return value.map(role => role.toLowerCase())
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) {
      return parsed.map(role => String(role).toLowerCase())
    }
  } catch (error) {
    // ignore invalid json
  }
  return String(value)
    .split(',')
    .map(role => role.trim().toLowerCase())
    .filter(Boolean)
}

function canAccessThread(thread: { allowedRoles?: string | null }, role: string) {
  if (!thread.allowedRoles) return true
  const allowed = parseAllowedRoles(thread.allowedRoles)
  if (!allowed || allowed.length === 0) return true
  return allowed.includes(role.toLowerCase())
}

function extractMentions(message: string) {
  const emailMatches = message.match(/@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []
  const tagMatches = message.match(/@[A-Za-z0-9._-]{2,}/g) || []
  const combined = Array.from(new Set([...emailMatches, ...tagMatches]))
  return combined.map(item => item.trim())
}

function summarizeComments(comments: Array<{ message: string }>) {
  const snippets = comments
    .map(comment => comment.message.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 5)
  if (snippets.length === 0) return null
  const summary = snippets.join(' | ')
  return summary.length > 400 ? `${summary.slice(0, 400)}…` : summary
}

function addDays(base: Date, days: number) {
  const next = new Date(base)
  next.setDate(next.getDate() + days)
  return next
}

function isReadinessAutomationMessage(message: string) {
  return /^\[Readiness\]\[/.test(message || '')
}

function getAutomationAuditLabel(action: string) {
  switch (action) {
    case 'automation_feed_created':
      return 'Auto-created'
    case 'automation_feed_snoozed':
      return 'Snoozed'
    case 'automation_feed_dismissed':
      return 'Dismissed'
    case 'automation_feed_sent':
      return 'Delivered'
    case 'automation_task_created':
      return 'Task queued'
    default:
      return 'Updated'
  }
}

/** Status of a soft-deleted task: hidden from every list, restorable from Deleted tasks. */
const TASK_DELETED_STATUS = 'deleted'

function parseAuditMetadata(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function writeAutomationAudit(args: {
  userId?: string | null
  attorneyId?: string | null
  action: string
  entityType: string
  entityId: string
  metadata?: Record<string, unknown>
}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: args.userId || null,
        attorneyId: args.attorneyId || null,
        action: args.action,
        entityType: args.entityType,
        entityId: args.entityId,
        metadata: args.metadata ? JSON.stringify(args.metadata) : null,
      },
    })
  } catch (error: any) {
    logger.warn('Automation audit log write failed', { action: args.action, entityId: args.entityId, error: error?.message })
  }
}

// ---- Task detail helpers (subtasks, assignee directory, comment thread) -----

const TASK_ROLE_LABELS: Record<string, string> = {
  firm_admin: 'Admin',
  attorney: 'Attorney',
  case_manager: 'Case Manager',
  intake_specialist: 'Intake',
  paralegal: 'Paralegal',
  billing_admin: 'Billing',
  legal_assistant: 'Legal Assistant',
  demand_writer: 'Demand Writer',
  client: 'Client (Plaintiff)',
  medical_records: 'Medical Records',
}
const taskRoleLabel = (r?: string | null) => (r ? TASK_ROLE_LABELS[r] || r.replace(/_/g, ' ') : '')

// assignedRole is free text, and whether the plaintiff ever sees a task hinges on
// an exact string match against it. Casing or spacing drift from any caller
// silently produces a task the client is never told about, so every write funnels
// through here and settles on one spelling.
function normalizeTaskRole(role?: string | null): string | null {
  if (typeof role !== 'string') return null
  const trimmed = role.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (!trimmed) return null
  if (trimmed === 'plaintiff' || trimmed === 'client') return 'client'
  return trimmed
}

const isClientTaskRole = (role?: string | null) => normalizeTaskRole(role) === 'client'

function genSubtaskId(seed: number): string {
  try {
    const uuid = (globalThis as any).crypto?.randomUUID?.()
    if (uuid) return uuid
  } catch {
    /* fall through */
  }
  return `st_${Date.now().toString(36)}${seed}${Math.random().toString(36).slice(2, 8)}`
}

interface TaskSubtask {
  id: string
  title: string
  done: boolean
}

/** Coerce arbitrary client input into a clean subtask array (drops blank titles). */
function normalizeSubtasks(input: any): TaskSubtask[] {
  if (!Array.isArray(input)) return []
  return input
    .map((s: any, i: number) => ({
      id: typeof s?.id === 'string' && s.id ? s.id : genSubtaskId(i),
      title: String(s?.title ?? '').trim(),
      done: Boolean(s?.done),
    }))
    .filter((s) => s.title.length > 0)
}

/** Parse the JSON-stored subtasks column into a clean array. */
function parseSubtasks(value: any): TaskSubtask[] {
  if (!value) return []
  try {
    return normalizeSubtasks(typeof value === 'string' ? JSON.parse(value) : value)
  } catch {
    return []
  }
}

/** Assignable people for a task; returns real User ids (CaseTask.assignedUserId). */
async function taskAssigneeDirectory(
  lawFirmId: string | null | undefined,
): Promise<{ userId: string; name: string; role: string; roleLabel: string }[]> {
  if (!lawFirmId) return []
  const dir = await (prisma as any).firmMember.findMany({
    where: { lawFirmId, status: { in: ['active', 'invited'] } },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
  })
  return dir
    .filter((m: any) => m.userId)
    .map((m: any) => ({
      userId: m.userId as string,
      name: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim() || m.user?.email || 'Member',
      role: m.role as string,
      roleLabel: taskRoleLabel(m.role),
    }))
}

/** Find-or-create the comment thread that backs a specific task's discussion. */
async function getOrCreateTaskThread(assessmentId: string, taskId: string, req: any) {
  let thread = await prisma.caseCommentThread.findFirst({ where: { caseTaskId: taskId } as any })
  if (!thread) {
    const task = await prisma.caseTask.findUnique({ where: { id: taskId }, select: { title: true } })
    thread = await prisma.caseCommentThread.create({
      data: {
        assessmentId,
        caseTaskId: taskId,
        threadType: 'task',
        title: task?.title ? `Task: ${task.title}` : 'Task discussion',
        createdById: req.user?.id || null,
        createdByName: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || null : null,
        createdByEmail: req.user?.email || null,
      } as any,
    })
  }
  return thread
}

/**
 * Consolidate the comment threads of merged tasks onto the survivor.
 *
 * `getOrCreateTaskThread` finds a task's thread with `findFirst`, so leaving two
 * threads pointing at one task would make one of them permanently unreachable.
 * Comments are moved onto a single thread and the emptied ones are detached.
 */
async function mergeTaskCommentThreads(
  assessmentId: string,
  survivorId: string,
  absorbedIds: string[],
  survivorTitle: string,
) {
  if (absorbedIds.length === 0) return
  try {
    const absorbedThreads = await prisma.caseCommentThread.findMany({
      where: { caseTaskId: { in: absorbedIds } } as any,
      select: { id: true, lastCommentAt: true },
    })
    if (absorbedThreads.length === 0) return

    let target = await prisma.caseCommentThread.findFirst({
      where: { caseTaskId: survivorId } as any,
      select: { id: true, lastCommentAt: true },
    })

    // With no thread on the survivor, promote one of the absorbed threads rather
    // than creating an empty one and moving everything into it.
    let promotedId: string | null = null
    if (!target) {
      const [first, ...rest] = absorbedThreads
      promotedId = first!.id
      target = await prisma.caseCommentThread.update({
        where: { id: promotedId },
        data: { caseTaskId: survivorId, title: `Task: ${survivorTitle}` } as any,
        select: { id: true, lastCommentAt: true },
      })
      if (rest.length === 0) return
    }

    const sourceIds = absorbedThreads.map((t) => t.id).filter((id) => id !== promotedId && id !== target!.id)
    if (sourceIds.length === 0) return

    await prisma.caseComment.updateMany({ where: { threadId: { in: sourceIds } }, data: { threadId: target!.id } })

    // Detach rather than delete: the rows are harmless once empty, and deleting
    // them would cascade over any comment the move missed.
    await prisma.caseCommentThread.updateMany({
      where: { id: { in: sourceIds } },
      data: { caseTaskId: null } as any,
    })

    const latest = [target, ...absorbedThreads]
      .map((t) => (t?.lastCommentAt ? new Date(t.lastCommentAt).getTime() : 0))
      .reduce((max, ts) => Math.max(max, ts), 0)
    if (latest > 0) {
      await prisma.caseCommentThread.update({
        where: { id: target!.id },
        data: { lastCommentAt: new Date(latest) },
      })
    }
  } catch (error: any) {
    logger.warn('Task merge: comment thread consolidation failed', { assessmentId, error: error?.message })
  }
}

async function createCaseReminder(assessmentId: string, channel: string, message: string, dueAt: Date) {
  // Idempotency guard: never schedule a second identical, still-pending reminder
  // for the same case + channel. Multiple triggers (the AI Case Manager sweep,
  // event-driven coach runs, and the readiness endpoint) can race to create the
  // same reminder before any is delivered; returning the existing one keeps the
  // attorney from seeing duplicate alerts. Once a reminder is delivered (status
  // 'sent'), a future identical reminder is still allowed to re-notify.
  const existing = await prisma.caseReminder.findFirst({
    where: { assessmentId, channel, message, status: 'scheduled' },
  })
  if (existing) return existing
  return prisma.caseReminder.create({
    data: {
      assessmentId,
      channel,
      message,
      dueAt,
      status: 'scheduled',
      deliveryStatus: 'pending'
    }
  })
}

async function scheduleHealthAlerts(assessmentId: string, alerts: Array<{ type: string; severity: 'warning' | 'critical'; message: string }>) {
  const now = new Date()
  const windowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

  for (const alert of alerts) {
    const message = `[Case Health] ${alert.type}: ${alert.message}`
    const existing = await prisma.caseReminder.findFirst({
      where: {
        assessmentId,
        message,
        createdAt: { gte: windowStart }
      }
    })
    if (!existing) {
      await createCaseReminder(assessmentId, 'email', message, now)
    }
  }
}

async function scheduleCadenceReminders(attorneyId: string, assessmentId: string, triggerEventType: string, eventDate: Date) {
  const templates = await prisma.negotiationCadenceTemplate.findMany({
    where: { attorneyId, triggerEventType, isActive: true },
    include: { steps: { orderBy: { sortOrder: 'asc' } } }
  })

  for (const template of templates) {
    for (const step of template.steps) {
      const dueAt = addDays(eventDate, step.offsetDays)
      const message = `[${template.name}] ${step.message}`
      await createCaseReminder(assessmentId, step.channel, message, dueAt)
    }
  }
}

function resolveStoragePath(filePath: string) {
  return path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath)
}

function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function extractAttorneyVenueStates(attorney: any) {
  const states = new Set<string>()
  const addState = (value: unknown) => {
    const text = String(value || '').trim().toUpperCase()
    if (/^[A-Z]{2}$/.test(text)) states.add(text)
  }

  for (const venue of safeJsonParse<any[]>(attorney?.venues, [])) {
    if (typeof venue === 'string') addState(venue)
    else addState(venue?.state)
  }

  for (const jurisdiction of safeJsonParse<any[]>(attorney?.attorneyProfile?.jurisdictions, [])) {
    addState(jurisdiction?.state)
  }

  addState(attorney?.attorneyProfile?.licenseState)
  addState(attorney?.lawFirm?.state)

  return Array.from(states)
}

function sanitizeAssessmentForAttorney(assessment: any) {
  if (!assessment) return assessment
  const medicalSharing = buildMedicalSharingStatus(assessment)
  if (medicalSharing.canShareMedicalData) {
    return { ...assessment, medicalSharing }
  }

  const facts = typeof assessment.facts === 'string'
    ? safeJsonParse<Record<string, any>>(assessment.facts, {})
    : (assessment.facts || {})
  const sanitizedFacts = {
    ...facts,
    treatment: Array.isArray(facts?.treatment)
      ? facts.treatment.filter((item: any) => String(item?.provider || '').toLowerCase() !== 'from uploaded records')
      : facts?.treatment,
  }

  return {
    ...assessment,
    facts: typeof assessment.facts === 'string' ? JSON.stringify(sanitizedFacts) : sanitizedFacts,
    evidenceFiles: Array.isArray(assessment.evidenceFiles)
      ? assessment.evidenceFiles.filter((file: any) => !isMedicalEvidenceFile(file))
      : assessment.evidenceFiles,
    medicalSharing,
  }
}

/**
 * The filing deadline from the state rules. Computed from the full facts,
 * before de-identification removes the date of birth minor tolling needs.
 */
function leadStatuteSummary(assessment: any) {
  if (!assessment?.facts) return null
  const facts = typeof assessment.facts === 'string' ? safeJsonParse<any>(assessment.facts, {}) : assessment.facts
  const sol = deriveSOLStatusFromFacts({
    facts: facts || {},
    claimType: assessment.claimType || '',
    venueState: assessment.venueState,
    venueCounty: assessment.venueCounty,
  })
  const verification = legalVerificationForCase({ facts, state: assessment.venueState, claimType: assessment.claimType })
  if (sol.status === 'unknown' || !sol.expiresAt) return { status: 'unknown' as const, verification, review: sol.review }
  return {
    verification,
    review: sol.review,
    earliestAt: sol.earliestAt?.toISOString() ?? null,
    governmentClaim: sol.governmentClaim
      ? { ...sol.governmentClaim, dueAt: sol.governmentClaim.dueAt.toISOString() }
      : null,
    status: sol.status,
    expiresAt: sol.expiresAt.toISOString(),
    daysRemaining: sol.daysRemaining ?? null,
    years: sol.rule?.years ?? null,
    appliedDateType: sol.appliedDateType ?? 'incident',
  }
}

function sanitizeLeadForAttorney(lead: any, inHand: boolean) {
  if (!lead?.assessment) return lead
  const assessment = sanitizeAssessmentForAttorney(lead.assessment)
  return {
    ...lead,
    statuteOfLimitations: leadStatuteSummary(lead.assessment),
    assessment: inHand && CONTACT_REVEALED_STATUSES.has(lead.status) ? assessment : deidentifyAssessmentForOffer(assessment),
  }
}

function pickLatestPrediction(predictions: any[] | undefined) {
  if (!Array.isArray(predictions) || predictions.length === 0) return null
  return [...predictions].sort((a, b) => {
    const aDate = new Date(a.createdAt || 0).getTime()
    const bDate = new Date(b.createdAt || 0).getTime()
    return bDate - aDate
  })[0]
}

function buildRiskProfile(params: {
  evidenceCount: number
  injuryCount: number
  treatmentCount: number
  insuranceLimit: number | null
  /** `viability.overall`, on the stored 0-1 scale. Null when the case is unscored. */
  viabilityScore: number | null
}) {
  let riskScore = 50
  if (params.viabilityScore !== null) {
    // Scaled to 0-100 before the comparison. Measuring a 0-1 score against the
    // 50 midpoint put every scored case at roughly -(-49.5 * 0.4), a flat +20
    // risk penalty that no amount of case quality could move.
    riskScore -= (params.viabilityScore * 100 - 50) * 0.4
  }
  if (params.evidenceCount < 3) riskScore += 12
  if (params.injuryCount === 0) riskScore += 8
  if (params.treatmentCount === 0) riskScore += 6
  if (params.insuranceLimit !== null && params.insuranceLimit < 25000) riskScore += 6
  if (params.evidenceCount > 6) riskScore -= 6
  riskScore = Math.max(0, Math.min(100, Math.round(riskScore)))
  const riskLevel = riskScore >= 70 ? 'high' : riskScore >= 45 ? 'medium' : 'low'
  return { riskScore, riskLevel }
}

function parseReadinessReminder(reminder: {
  id: string
  assessmentId: string
  message: string
  dueAt: Date
  createdAt: Date
  updatedAt: Date
  status: string
}, leadByAssessmentId: Map<string, any>, auditEventsByReminderId: Map<string, Array<{ action: string; createdAt: Date }>>) {
  const lead = leadByAssessmentId.get(reminder.assessmentId)
  if (!lead) return null
  const match = reminder.message.match(/^\[Readiness\]\[([^\]]+)\]\s*(.*)$/)
  const category = match?.[1] || 'general'
  const detail = match?.[2] || reminder.message

  let title = 'Automation update'
  let severity: 'high' | 'medium' | 'low' = 'medium'
  let actionLabel = 'Open case'
  let targetSection = 'overview'

  if (category === 'missing_docs') {
    title = 'Documents requested by automation'
    severity = 'high'
    actionLabel = 'Open document workflow'
    targetSection = 'evidence'
  } else if (category === 'treatment_gap') {
    title = 'Treatment gap needs review'
    severity = 'high'
    actionLabel = 'Open health workspace'
    targetSection = 'health'
  } else if (category === 'negotiation') {
    title = 'Negotiation follow-up queued'
    severity = 'medium'
    actionLabel = 'Open negotiation workspace'
    targetSection = 'negotiation'
  } else if (category === 'demand_ready') {
    title = 'Demand-ready automation alert'
    severity = 'medium'
    actionLabel = 'Open demand workspace'
    targetSection = 'demand'
  }

  const activityTrail = (auditEventsByReminderId.get(reminder.id) || [])
    .map((event) => ({
      label: getAutomationAuditLabel(event.action),
      at: event.createdAt.toISOString(),
    }))
    .slice(-4)

  if (activityTrail.length === 0) {
    activityTrail.push({
      label: 'Auto-created',
      at: reminder.createdAt.toISOString(),
    })
    if (reminder.updatedAt.getTime() - reminder.createdAt.getTime() > 60 * 1000 && reminder.status === 'scheduled') {
      activityTrail.push({
        label: 'Snoozed',
        at: reminder.updatedAt.toISOString(),
      })
    }
  }

  return {
    id: reminder.id,
    leadId: lead.id,
    assessmentId: reminder.assessmentId,
    plaintiffName: [lead.assessment?.user?.firstName, lead.assessment?.user?.lastName].filter(Boolean).join(' ') || 'Plaintiff',
    claimType: lead.assessment?.claimType || 'case',
    category,
    title,
    detail,
    severity,
    actionLabel,
    targetSection,
    dueAt: reminder.dueAt.toISOString(),
    createdAt: reminder.createdAt.toISOString(),
    updatedAt: reminder.updatedAt.toISOString(),
    status: reminder.status,
    activityTrail,
  }
}

function calculateFeeSplit(projectedRecovery: number | null | undefined, feeSplitPercent: number | null | undefined) {
  if (!projectedRecovery || !feeSplitPercent) {
    return { referringFeeAmount: null, receivingFeeAmount: null }
  }
  const receivingFeeAmount = (projectedRecovery * feeSplitPercent) / 100
  const referringFeeAmount = Math.max(0, projectedRecovery - receivingFeeAmount)
  return { referringFeeAmount, receivingFeeAmount }
}

export async function createNotification(
  recipient: string,
  subject: string,
  message: string,
  metadata?: Record<string, unknown>,
  opts?: {
    // Sender identity so attorney-originated mail is branded to the attorney.
    replyTo?: string | null
    fromName?: string | null
    // Who wrote it. Distinct from `role`, which says who is being written to.
    // The plaintiff's Messages panel shows attorney correspondence and hides
    // the platform's own mail, and this is what tells the two apart; without
    // it the only evidence of authorship is a name buried in the payload.
    attorneyId?: string | null
    // When known, links an in-app notification to the plaintiff user.
    userId?: string | null
    assessmentId?: string | null
    role?: 'plaintiff' | 'attorney' | 'admin'
  }
) {
  if (!recipient) return
  // Actually deliver (email + recorded notification) instead of only recording a
  // row. Best-effort: deliverDirectNotification never throws to callers here.
  try {
    await deliverDirectNotification({
      type: 'email',
      recipient,
      subject,
      message,
      metadata,
      replyTo: opts?.replyTo ?? null,
      fromName: opts?.fromName ?? null,
      attorneyId: opts?.attorneyId ?? null,
      userId: opts?.userId ?? null,
      assessmentId: opts?.assessmentId ?? (typeof metadata?.assessmentId === 'string' ? metadata.assessmentId : null),
      role: opts?.role,
    })
  } catch (err) {
    logger.warn('createNotification delivery failed', { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Every field here was optional, and `claimType` was a bare string.
 *
 * That let the endpoint accept an empty body and mint a case with a guessed
 * claim type, today's date as the incident date and California as the venue —
 * three fabricated values on a legal record, two of which drive the statute of
 * limitations clock. A case is not worth creating until the attorney has said
 * what kind it is, where it happened and when.
 */
const intakeManualSchema = z.object({
  template: z.string().optional(),
  claimType: z.enum(CLAIM_TYPES),
  venueState: z.string().trim().length(2, 'A two-letter state code is required'),
  venueCounty: z.string().trim().optional(),
  // The SOL clock runs from here. Defaulting it to today silently gives every
  // imported case a fresh deadline it has not got.
  incidentDate: z.string().min(1, 'The incident date is required'),
  narrative: z.string().optional(),
  notes: z.string().optional(),
  plaintiffFirstName: z.string().optional(),
  plaintiffLastName: z.string().optional(),
  plaintiffEmail: z.string().email().optional(),
  plaintiffPhone: z.string().optional(),
  sendInvite: z.boolean().optional()
})

/**
 * A template picks the claim type and nothing else, so the two facts it cannot
 * guess are still required. Separate from `intakeManualSchema` because the
 * claim type comes from the template here rather than from the caller.
 */
const intakeTemplateSchema = z.object({
  template: z.string().min(1, 'A template is required'),
  venueState: z.string().trim().length(2, 'A two-letter state code is required'),
  venueCounty: z.string().trim().optional(),
  incidentDate: z.string().min(1, 'The incident date is required'),
})

const intakeFromLeadSchema = z.object({
  leadId: z.string()
})

const intakeImportSchema = z.object({
  source: z.enum(INTAKE_IMPORT_SOURCES),
  // No includeDocuments: a spreadsheet of case rows contains no files, so the
  // flag governed nothing. Document migration needs a live CMS connection.
  includeHistory: z.coerce.boolean().optional(),
  includeTasks: z.coerce.boolean().optional(),
  includeMedical: z.coerce.boolean().optional(),
  notes: z.string().optional(),
  files: z.array(z.object({ name: z.string(), size: z.number().optional() })).optional(),
  // Optional attorney-supplied column mapping (canonical field -> source header).
  // Overrides auto-detection so a preview/mapping UI can correct mismatches.
  mapping: z.record(z.string()).optional(),
  // Parse, map and check for duplicates, then report what would happen without
  // writing anything. The upload used to commit on the spot, so the first time
  // an attorney saw how their columns had been interpreted was after several
  // hundred cases already existed.
  dryRun: z.coerce.boolean().optional(),
  // Email every imported claimant a claim link, which is what turns a one-sided
  // imported case into a shared one (see `claimant-invite`).
  //
  // Opt-in, and deliberately not defaulted on: this is unsolicited mail to a
  // firm's own clients, sent in a batch as large as the file. An attorney has to
  // choose to send it, having seen the preview.
  sendInvites: z.coerce.boolean().optional(),
})

const smartIntakeSchema = z.object({
  dynamicQuestionnaires: z.boolean(),
  conditionalLogic: z.boolean(),
  missingInfoDetection: z.boolean(),
  autoFollowUps: z.boolean()
})

function getTemplateClaimType(template?: string) {
  switch ((template || '').toLowerCase()) {
    case 'mva':
      return 'auto'
    case 'premises':
      return 'slip_and_fall'
    case 'medmal':
      return 'medmal'
    case 'pi':
    default:
      return 'auto'
  }
}


type ParsedImportFile = {
  fileName: string
  rows: Record<string, string>[]
  /** Column names in file order, for the mapping screen. */
  headers: string[]
  unsupportedReason?: string
}


function parseBoolean(value: unknown, fallback = true) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true
    if (['false', '0', 'no', 'off'].includes(normalized)) return false
  }
  return fallback
}

/**
 * Rows from the first sheet of a workbook.
 *
 * Spreadsheets are what attorneys actually have, and this used to store the
 * file and return nothing — which, combined with the old create-one-anyway
 * fallback, meant every XLSX upload silently produced a single junk case.
 *
 * Only the first sheet is read. A workbook whose second tab is a lookup table
 * or a pivot would otherwise import its rows as cases.
 *
 * The one format `tabular-import` cannot take, since it is binary and this is
 * the layer that has `xlsx`.
 */
function parseWorkbookRows(file: Express.Multer.File): ParsedImportFile {
  const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: true })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) {
    return { fileName: file.originalname, rows: [], headers: [], unsupportedReason: 'The workbook has no sheets.' }
  }
  const sheet = workbook.Sheets[sheetName]
  // `raw: false` renders dates and numbers the way the author formatted them,
  // which is what the header matching and date parsing expect. A cell left as
  // a raw serial still imports: `parseIncidentDate` converts it.
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false })
  const flattened = rows.map((row) => flattenRow(row))
  const headers: string[] = []
  const seen = new Set<string>()
  for (const row of flattened) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key)
        headers.push(key)
      }
    }
  }
  return { fileName: file.originalname, rows: flattened, headers }
}

/**
 * One uploaded file as rows, or a sentence explaining why not.
 *
 * Workbooks by their extension because that is a binary format; everything
 * else by its *content*, which is the fix for an entire class of failed
 * import. The extension used to decide, so a Clio export saved as `.txt` was
 * read as a one-column CSV, and a `.json` whose only defect was a byte order
 * mark threw out of here and 500'd the request — `parseJsonRows` was the one
 * branch with no error handling around it.
 *
 * Never throws. An unreadable upload is an ordinary mistake and belongs in
 * `unsupportedReason`, where the attorney sees it, not in a stack trace.
 */
function parseImportFile(file: Express.Multer.File): ParsedImportFile {
  try {
    const extension = path.extname(file.originalname).toLowerCase()
    if (['.xlsx', '.xls'].includes(extension)) return parseWorkbookRows(file)

    const table = parseTabularText(file.buffer.toString('utf8'))
    return { fileName: file.originalname, rows: table.rows, headers: table.headers }
  } catch (error) {
    return {
      fileName: file.originalname,
      rows: [],
      headers: [],
      unsupportedReason:
        error instanceof TabularParseError
          ? error.message
          : error instanceof Error
            ? `This file could not be read: ${error.message}`
            : 'This file could not be read.',
    }
  }
}


async function applyTaskSlaTemplates(attorneyId: string, assessmentId: string, triggerStatus: string) {
  const templates = await prisma.taskSlaTemplate.findMany({
    where: { attorneyId, triggerStatus, isActive: true },
    include: { steps: { orderBy: { offsetDays: 'asc' } } }
  })

  for (const template of templates) {
    for (const step of template.steps) {
      const dueDate = addDays(new Date(), step.offsetDays)
      const existing = await prisma.caseTask.findFirst({
        where: {
          assessmentId,
          title: step.title,
          status: 'open'
        }
      })
      if (existing) continue
      await prisma.caseTask.create({
        data: {
          assessmentId,
          title: step.title,
          dueDate,
          priority: step.priority || 'medium',
          status: 'open'
        }
      })
    }
  }
}

async function createInvoiceReminder(assessmentId: string, invoice: { id: string; amount: number; dueDate: Date | null }) {
  if (!invoice.dueDate) return
  const dueReminder = addDays(invoice.dueDate, -3)
  if (dueReminder.getTime() < Date.now()) return
  const message = `Invoice ${invoice.id} is due on ${invoice.dueDate.toDateString()}`
  await createCaseReminder(assessmentId, 'email', message, dueReminder)
}

async function scheduleTaskReminder(assessmentId: string, task: { title: string; dueDate: Date | null; reminderAt?: Date | null }) {
  const dueAt = task.reminderAt || (task.dueDate ? addDays(task.dueDate, -1) : null)
  if (!dueAt) return
  if (dueAt.getTime() < Date.now()) return
  const message = `Task reminder: ${task.title} due ${task.dueDate ? task.dueDate.toDateString() : 'soon'}.`
  const existing = await prisma.caseReminder.findFirst({
    where: {
      assessmentId,
      channel: 'email',
      message,
      dueAt,
    },
  })
  if (!existing) {
    await createCaseReminder(assessmentId, 'email', message, dueAt)
  }
}

async function scheduleEscalationAlert(assessmentId: string, task: { title: string; dueDate: Date | null; escalationLevel?: string }) {
  if (!task.dueDate) return
  if (task.escalationLevel === 'none') return
  const dueAt = task.escalationLevel === 'critical'
    ? task.dueDate
    : addDays(task.dueDate, -1)
  const scheduledAt = dueAt.getTime() < Date.now() ? new Date() : dueAt
  const message = scheduledAt.getTime() > task.dueDate.getTime()
    ? `Escalation: Task overdue — ${task.title} was due ${task.dueDate.toDateString()}.`
    : `Escalation: ${task.title} is due ${task.dueDate.toDateString()}.`
  const existing = await prisma.caseReminder.findFirst({
    where: {
      assessmentId,
      channel: 'email',
      message,
      dueAt: scheduledAt,
    },
  })
  if (!existing) {
    await createCaseReminder(assessmentId, 'email', message, scheduledAt)
  }
}

async function createReadinessTasks(leadId: string, assessmentId: string) {
  const summary = await buildCaseCommandCenter({ assessmentId, leadId })
  const assessmentFirm = await prisma.assessment
    .findUnique({ where: { id: assessmentId }, select: { lawFirmId: true, caseStage: true } })
    .catch(() => null)
  const plan = filterPlanForStage(buildReadinessAutomationPlan(summary), assessmentFirm?.caseStage)
  // Dedupe against ALL tasks (any status) by work key so readiness does not
  // recreate work the Case Coach (or a completed task) already covers — CP OV/DM.
  const existingTasks = await prisma.caseTask.findMany({
    where: { assessmentId },
    select: { title: true, checkpointType: true, notes: true },
  })
  const { taskWorkAlreadyCovered } = await import('../lib/task-identity')
  const existingRows: TaskIdentitySource[] = existingTasks.map((task) => ({
    title: task.title,
    checkpointType: task.checkpointType,
    notes: task.notes,
  }))
  const created: any[] = []
  const sole = await findSoleFirmAttorney(assessmentFirm?.lawFirmId)
  const soleAssignee = applySoleAttorneyAssignee(
    { assignedUserId: null, assignedTo: null, assignedRole: 'attorney' },
    sole,
  )

  for (const suggestion of plan.tasks) {
    const candidate: TaskIdentitySource = {
      title: suggestion.title,
      checkpointType: suggestion.checkpointType,
    }
    if (taskWorkAlreadyCovered(existingRows, candidate)) continue
    const dueDate = addDays(new Date(), suggestion.dueInDays)
    const reminderAt = addDays(new Date(), suggestion.remindInDays)
    const record = await prisma.caseTask.create({
      data: {
        assessmentId,
        title: suggestion.title,
        dueDate,
        reminderAt,
        priority: suggestion.priority,
        status: 'open',
        notes: suggestion.notes,
        taskType: suggestion.taskType,
        checkpointType: suggestion.checkpointType,
        escalationLevel: suggestion.escalationLevel,
        assignedRole: soleAssignee.assignedRole || 'attorney',
        assignedTo: soleAssignee.assignedTo,
        assignedUserId: soleAssignee.assignedUserId,
      },
      select: caseTaskSelect,
    })
    await scheduleTaskReminder(assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      reminderAt: record.reminderAt,
    })
    await scheduleEscalationAlert(assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      escalationLevel: record.escalationLevel,
    })
    created.push(record)
    existingRows.push(candidate)
  }

  if (created.length > 0) {
    void recordCaseChange({
      assessmentId,
      source: 'rose_ai',
      action: 'task_created',
      entityType: 'task',
      summary: `Rose generated ${created.length} task${created.length === 1 ? '' : 's'}`,
      actor: { type: 'ai', label: 'Rose' },
    })
  }

  return { summary, plan, tasks: created }
}

async function syncReadinessAutomation(leadId: string, assessmentId: string) {
  const { summary, plan, tasks } = await createReadinessTasks(leadId, assessmentId)
  const remindersCreated: any[] = []

  // Don't re-nudge the same case for the same readiness category more than once per
  // cooldown window. Exact-message dedup alone is fragile: the nextBestAction detail
  // wording can drift slightly between runs (heuristics/label changes), which would
  // otherwise let each case-open spawn another near-identical readiness reminder and
  // spam the attorney's bell with look-alike alerts.
  const READINESS_COOLDOWN_DAYS = 14
  const cooldownCutoff = addDays(new Date(), -READINESS_COOLDOWN_DAYS)
  for (const reminder of plan.reminders) {
    const recent = await prisma.caseReminder.findFirst({
      where: {
        assessmentId,
        message: { startsWith: `[Readiness][${reminder.category}]` },
        createdAt: { gte: cooldownCutoff },
      },
      orderBy: { createdAt: 'desc' },
    })
    if (recent) continue
    const record = await createCaseReminder(assessmentId, 'email', reminder.message, addDays(new Date(), reminder.dueInDays))
    remindersCreated.push(record)
  }

  return { summary, tasks, reminders: remindersCreated }
}

// Lead Quality + Transparency endpoints

// Get attorney dashboard with lead quality metrics
router.get('/dashboard', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user || !req.user.id || !req.user.email) {
      logger.error('Dashboard request missing user info', { 
        hasUser: !!req.user,
        userId: req.user?.id,
        userEmail: req.user?.email
      })
      return res.status(401).json({ 
        error: 'Authentication required',
        details: 'User information not found in request'
      })
    }

    const userId = req.user.id
    const userEmail = (req.user.email || '').trim().toLowerCase()

    logger.info('Dashboard request received', { userId, userEmail })

    // Find attorney by email (attorneys and users share the same email)
    // Try exact match first, then case-insensitive + trimmed
    let attorney
    try {
      attorney = await prisma.attorney.findUnique({
        where: { email: req.user.email }
      })
      if (!attorney && userEmail) {
        // Case-insensitive + trimmed fallback (handles aaron@x.com vs Aaron@x.com, whitespace)
        const allAttorneys = await prisma.attorney.findMany({
          where: { email: { not: null } }
        })
        const matched = allAttorneys.find(a =>
          a.email && a.email.trim().toLowerCase() === userEmail
        )
        if (matched) {
          attorney = matched
          logger.info('Found attorney by case-insensitive/trimmed email match', { attorneyId: attorney.id })
        }
      }
      logger.info('Attorney lookup result', {
        found: !!attorney,
        userEmail,
        attorneyId: attorney?.id,
        attorneyEmail: attorney?.email
      })
    } catch (dbError: any) {
      logger.error('Database error finding attorney', {
        error: dbError?.message,
        stack: dbError?.stack,
        userEmail
      })
      return res.status(500).json({
        error: 'Database error while looking up attorney',
        details: process.env.NODE_ENV === 'development' ? dbError?.message : undefined
      })
    }

    // Firm staff have no attorney profile. They get the same dashboard scoped to
    // what their firm role grants, with the firm's lead attorney standing in for
    // the attorney-keyed parts (stats row, profile, scheduling timezone).
    let staffAccess: Awaited<ReturnType<typeof getRequestMemberAccess>> = null
    if (!attorney) {
      staffAccess = await getRequestMemberAccess(req)
      if (staffAccess?.lawFirmId) {
        attorney = await firmStandInAttorney(staffAccess.lawFirmId, staffAccess.attorneyId)
      }
    }

    if (!attorney) {
      logger.error('Attorney profile not found for user', { 
        userId, 
        userEmail,
        message: 'Attorney registration may not have completed successfully'
      })
      return res.status(404).json({ 
        error: 'Attorney profile not found. Please complete your attorney registration or contact support.',
        details: process.env.NODE_ENV === 'development' ? `User email: ${userEmail}` : undefined
      })
    }

    const isStaffView = !!staffAccess
    const attorneyId = attorney.id
    // Firm admins see cases routed to any attorney in their firm (CP-299).
    const firmVisibility = await resolveFirmVisibility(req, attorney)

    // Get or create dashboard
    let dashboard
    try {
      // First try without nested includes to see if that's the issue
      dashboard = await prisma.attorneyDashboard.findUnique({
        where: { attorneyId }
      })
      
      // If dashboard exists, fetch attorney separately. Some deployed DBs may lag
      // the current AttorneyProfile Prisma model, so profile fetch is best effort.
      if (dashboard) {
        const attorneyWithProfile = await fetchAttorneyForDashboard(attorneyId)
        // Attach attorney data to dashboard object
        dashboard = {
          ...dashboard,
          attorney: attorneyWithProfile
        } as any
      }
    } catch (dbError: any) {
      logger.error('Database error finding dashboard', { 
        error: dbError?.message, 
        stack: dbError?.stack,
        attorneyId,
        errorCode: dbError?.code,
        errorName: dbError?.name
      })
      console.error('Full database error:', dbError)
      return res.status(500).json({ 
        error: 'Database error while looking up dashboard',
        details: process.env.NODE_ENV === 'development' ? dbError?.message : undefined,
        errorCode: process.env.NODE_ENV === 'development' ? dbError?.code : undefined
      })
    }

    if (!dashboard) {
      logger.info('Creating new dashboard for attorney', { attorneyId })
      try {
        dashboard = await prisma.attorneyDashboard.create({
          data: { 
            attorneyId,
            totalLeadsReceived: 0,
            totalLeadsAccepted: 0,
            totalPlatformSpend: 0,
            pricingModel: 'per_lead'
          }
        })
        
        // Fetch attorney separately. Some deployed DBs may lag the current
        // AttorneyProfile Prisma model, so profile fetch is best effort.
        const attorneyWithProfile = await fetchAttorneyForDashboard(attorneyId)
        
        // Attach attorney data to dashboard
        dashboard = {
          ...dashboard,
          attorney: attorneyWithProfile
        } as any
        
        logger.info('Dashboard created successfully', { dashboardId: dashboard.id })
      } catch (createError: any) {
        logger.error('Failed to create dashboard', { 
          error: createError.message, 
          attorneyId,
          stack: createError.stack,
          errorCode: createError.code,
          errorName: createError.name
        })
        console.error('Full create error:', createError)
        throw createError
      }
    }

    const dashboardLeadWhere = {
      OR: buildLeadVisibilityOr(isStaffView ? null : attorneyId, firmVisibility)
    }
    const dashboardLeadInclude = {
      assessment: {
        include: {
          // Newest first: server-side readers take predictions[0] as current.
          predictions: { orderBy: { createdAt: 'desc' as const } },
          files: true,
          evidenceFiles: true,
          user: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
          // The case team, for the Active Cases "Assigned" column and Assign action.
          firmCaseAssignments: {
            where: { status: 'active' },
            select: { id: true, role: true, assignedAttorneyId: true, assignedUserId: true },
          },
          introductions: {
            // Firm admins should still see the routed introduction even when it
            // belongs to another attorney in the firm (CP-299).
            where:
              (firmVisibility.canViewAllCases || isStaffView) && firmVisibility.lawFirmId
                ? { OR: [{ attorneyId }, { attorney: { lawFirmId: firmVisibility.lawFirmId } }] }
                : firmVisibility.canReviewFirmMatches && firmVisibility.lawFirmId
                  ? { OR: [{ attorneyId }, { attorney: { lawFirmId: firmVisibility.lawFirmId }, status: { in: LIVE_INTRO_STATUSES } }] }
                  : { attorneyId },
            orderBy: { requestedAt: 'desc' as const },
            take: 1,
            select: {
              id: true,
              status: true,
              requestedAt: true,
              respondedAt: true,
              waveNumber: true
            }
          }
        }
      },
      contactAttempts: { where: { attorneyId } },
      conflictChecks: { where: { attorneyId } },
      qualityReports: true,
      documentRequests: { where: { attorneyId, status: 'pending' } }
    }
    const dashboardLeadPipelineSelect = {
      id: true,
      assessmentId: true,
      status: true,
      submittedAt: true,
      updatedAt: true,
      lastContactAt: true,
      contactAttempts: {
        where: { attorneyId },
        select: { completedAt: true, createdAt: true }
      },
      documentRequests: {
        where: { attorneyId, status: 'pending' },
        select: { id: true }
      },
      assessment: {
        select: {
          claimType: true,
          status: true,
          caseStage: true,
          closedAt: true,
          settlementScenario: { select: { grossAmount: true, contingencyPct: true, feeBasis: true, status: true } },
          caseExpenses: { select: { amount: true } },
          predictions: {
            orderBy: { createdAt: 'desc' as const },
            take: 1,
            select: { viability: true, bands: true }
          }
        }
      }
    }

    // Load the attorney's lead universe once, then derive recent/pipeline views from it.
    let recentLeads: any[] = []
    let allLeadsForPipeline: any[] = []
    let totalLeadsReceived = 0
    try {
      const [dashboardLeads, pipelineLeads, leadCount] = await Promise.all([
        prisma.leadSubmission.findMany({
          where: dashboardLeadWhere,
          include: dashboardLeadInclude,
          orderBy: { submittedAt: 'desc' },
          take: 100
        }),
        prisma.leadSubmission.findMany({
          where: dashboardLeadWhere,
          select: dashboardLeadPipelineSelect
        }),
        prisma.leadSubmission.count({
          where: dashboardLeadWhere
        })
      ])
      allLeadsForPipeline = pipelineLeads
      recentLeads = dashboardLeads
      totalLeadsReceived = leadCount
    } catch (leadsError: any) {
      logger.error('Database error fetching dashboard leads', {
        error: leadsError?.message,
        stack: leadsError?.stack,
        attorneyId
      })
      recentLeads = []
      allLeadsForPipeline = []
      totalLeadsReceived = 0
    }

    logger.info('Recent leads fetched', { count: recentLeads.length, attorneyId })

    // Backfill valuations for any case that never got one (non-blocking). Every
    // money figure on this dashboard reads the Prediction table, so an unvalued
    // case renders as $0 rather than as missing data. Fire-and-forget means the
    // numbers appear on the next load rather than this one, which is the right
    // trade against blocking the dashboard on a repair.
    void ensurePredictionsForAssessments(
      (recentLeads || []).map((lead: any) => lead.assessmentId).filter(Boolean),
    )

    // Kick off analysis generation for leads missing ChatGPT analysis (non-blocking)
    const leadsNeedingAnalysis = (recentLeads || [])
      .filter(lead => lead.assessment && !lead.assessment.chatgptAnalysis)
      .slice(0, 3)

    if (leadsNeedingAnalysis.length > 0) {
      void (async () => {
        for (const lead of leadsNeedingAnalysis) {
          try {
            const facts = JSON.parse(lead.assessment.facts)
            const evidenceData = (lead.assessment.evidenceFiles || []).map((file: any) => ({
              id: file.id,
              filename: file.filename,
              category: file.category,
              processingStatus: file.processingStatus,
              summary: file.aiSummary || null,
              highlights: file.aiHighlights ? JSON.parse(file.aiHighlights) : null
            }))

            const analysisRequest: CaseAnalysisRequest = {
              assessmentId: lead.assessment.id,
              caseData: {
                ...facts,
                evidence: evidenceData
              }
            }

            const analysisResult = await analyzeCaseWithChatGPT(analysisRequest)

            await prisma.assessment.update({
              where: { id: lead.assessment.id },
              data: {
                chatgptAnalysis: JSON.stringify(analysisResult),
                chatgptAnalysisDate: new Date()
              }
            })
          } catch (analysisError: any) {
            logger.error('Failed to generate ChatGPT analysis in dashboard', { 
              error: analysisError.message,
              leadId: lead.id 
            })
          }
        }
      })()
    }

    // Calculate lead quality metrics
    let qualityMetrics
    let urgentLeads
    try {
      qualityMetrics = {
        totalLeads: recentLeads.length,
        averageViability: recentLeads.length > 0 
          ? recentLeads.reduce((sum, lead) => sum + (lead.viabilityScore || 0), 0) / recentLeads.length 
          : 0,
        exclusiveLeads: recentLeads.filter(lead => lead.isExclusive).length,
        hotLeads: recentLeads.filter(lead => lead.hotnessLevel === 'hot').length,
        evidenceComplete: recentLeads.filter(lead => {
          try {
            if (!lead.evidenceChecklist) return false
            const checklist = JSON.parse(lead.evidenceChecklist)
            return checklist.required && Array.isArray(checklist.required) && checklist.required.every((item: any) => item.uploaded)
          } catch (e) {
            return false
          }
        }).length
      }

      // Get SOL alerts for urgent cases
      urgentLeads = recentLeads.filter(lead => {
        try {
          if (!lead.assessment?.facts) return false
          const facts = typeof lead.assessment.facts === 'string' 
            ? JSON.parse(lead.assessment.facts) 
            : lead.assessment.facts
          if (!facts?.incident?.date) return false
          const sol = deriveSOLStatusFromFacts({
            facts,
            claimType: lead.assessment.claimType || '',
            venueState: lead.assessment.venueState,
            venueCounty: lead.assessment.venueCounty,
          })
          // A deadline that cannot be worked out needs attention too.
          if (sol.status !== 'ok' || !sol.earliestAt) return true
          return getSOLStatus((sol.earliestAt.getTime() - Date.now()) / 86_400_000) !== 'safe'
        } catch (e) {
          logger.warn('Error parsing lead facts for SOL check', { error: e, leadId: lead.id })
          return false
        }
      })
    } catch (metricsError: any) {
      logger.error('Error calculating quality metrics', { 
        error: metricsError?.message, 
        stack: metricsError?.stack 
      })
      qualityMetrics = {
        totalLeads: 0,
        averageViability: 0,
        exclusiveLeads: 0,
        hotLeads: 0,
        evidenceComplete: 0
      }
      urgentLeads = []
    }

    // Ensure dashboard exists
    if (!dashboard) {
      logger.error('Dashboard is null after creation attempt', { attorneyId })
      return res.status(500).json({ 
        error: 'Failed to create dashboard',
        details: 'Dashboard could not be created or retrieved'
      })
    }

    let feesCollectedFromPayments = 0
    let totalPlatformSpend = Number(dashboard.totalPlatformSpend ?? 0)
    // Share of billable platform payments that were refunded — surfaced as
    // "Refund rate" on the Lead Quality header.
    let platformRefundRate = 0
    try {
      const paymentTotals = await prisma.billingPayment.aggregate({
        where: {
          assessment: {
            leadSubmission: {
              is: dashboardLeadWhere
            }
          }
        },
        _sum: {
          amount: true
        }
      })
      feesCollectedFromPayments = Number(paymentTotals._sum.amount ?? 0)
    } catch (billingError: any) {
      logger.warn('Failed to aggregate attorney billing payments', {
        error: billingError?.message,
        attorneyId
      })
    }

    // Platform spend = what this attorney has actually paid ClearCaseIQ (routing
    // fees, subscriptions, lead credits). Computed live from platform_payments —
    // the legacy stored `dashboard.totalPlatformSpend` is never updated by the
    // accept/checkout flow, which is why the marketplace KPIs read $0. Skip the
    // "skipped_*" records (fee bypassed when payments were disabled / Stripe not
    // configured) so they don't inflate spend.
    try {
      const platformPaymentRows = await prisma.platformPayment.findMany({
        where: { attorneyId },
        select: { amount: true, status: true }
      })
      const billable = platformPaymentRows.filter((p: any) => !String(p.status || '').startsWith('skipped'))
      const livePlatformSpend = billable.reduce((sum: number, p: any) => sum + Number(p.amount ?? 0), 0)
      totalPlatformSpend = livePlatformSpend
      const refundedCount = billable.filter((p: any) => String(p.status || '').toLowerCase().includes('refund')).length
      platformRefundRate = billable.length > 0 ? refundedCount / billable.length : 0
    } catch (platformSpendError: any) {
      logger.warn('Failed to aggregate attorney platform spend', {
        error: platformSpendError?.message,
        attorneyId
      })
    }

    // Active cases by workflow stage use the shared lead universe from above.
    // 6-stage pipeline: Matched (includes PENDING) → Accepted → Contacted → Consult Scheduled → Retained → Closed
    // Matched = case routed to attorney (status submitted). Includes both routingLocked (accepted) and !routingLocked (PENDING intro).
    const hasMadeContact = (l: any) => {
      if (l.lastContactAt) return true
      const attempts = (l.contactAttempts || []).filter((a: any) => a.completedAt)
      if (attempts.length > 0) return true
      // Accepted cases (status=contacted) count as contacted for display
      return (l.status || '') === 'contacted'
    }
    const matched = (allLeadsForPipeline || []).filter((l: any) => l.status === 'submitted')
    const accepted = (allLeadsForPipeline || []).filter((l: any) => l.status === 'contacted' && !hasMadeContact(l))
    const contacted = (allLeadsForPipeline || []).filter((l: any) => l.status === 'contacted' && hasMadeContact(l))
    const consultScheduled = (allLeadsForPipeline || []).filter((l: any) => l.status === 'consulted')
    const retained = (allLeadsForPipeline || []).filter((l: any) => l.status === 'retained')
    const closed = (allLeadsForPipeline || []).filter((l: any) => l.status === 'rejected')
    const acceptedCount = accepted.length + contacted.length + consultScheduled.length + retained.length
    const retainedCount = retained.length
    // Conversion = retained / accepted (not retained/total which can exceed 100%)
    const conversionRate = acceptedCount > 0 ? Math.round((retainedCount / acceptedCount) * 100) : 0

    // Pipeline conversion rates (6-stage funnel)
    const funnelMatched = matched.length
    const funnelAccepted = accepted.length
    const funnelContacted = contacted.length
    const funnelConsultScheduled = consultScheduled.length
    const funnelRetained = retained.length
    const funnelClosed = closed.length

    // The pipeline projection (allLeadsForPipeline) is intentionally lightweight and
    // omits venue, viabilityScore, the plaintiff, and full predictions. Surfaces that
    // render those fields (the "Cases ready for review" table, "top case today") must
    // read from the fully-hydrated + sanitized recentLeads instead, otherwise the UI
    // shows "Venue pending" / "Not scored" on first load until a refresh (A3-33).
    // We only pick the winning id here; hydration happens below once the sanitized
    // recentLeadsWithMessaging list is built.
    const topCaseTodayId = matched.length > 0
      ? matched
          .map((lead: any) => {
            const pred = lead.assessment?.predictions?.[0] || lead.assessment?.predictions
            const predObj = Array.isArray(pred) ? pred[0] : pred
            let viability = 0
            let median = 0
            if (predObj?.viability) {
              try {
                const v = typeof predObj.viability === 'string' ? JSON.parse(predObj.viability) : predObj.viability
                viability = v.overall ?? 0
              } catch {}
            }
            if (predObj?.bands) {
              try {
                const b = typeof predObj.bands === 'string' ? JSON.parse(predObj.bands) : predObj.bands
                median = b.median ?? 0
              } catch {}
            }
            return { lead, score: (median || 1000) * (viability || 0.1) }
          })
          .sort((a: any, b: any) => b.score - a.score)[0]?.lead?.id ?? null
      : null

    // Pipeline value and retained value are estimated contingency fees on cases
    // whose fee hasn't been paid yet, using the same math as the Settlement tab.
    const leadFee = (lead: any) => {
      const a = lead.assessment
      if (!isFeeOutstanding(a)) return 0
      const costs = (a?.caseExpenses || []).reduce((s: number, e: any) => s + Number(e.amount || 0), 0)
      return estimateAttorneyFee({ bands: a?.predictions?.[0]?.bands, claimType: a?.claimType, scenario: a?.settlementScenario, costs }).attorneyFee
    }
    const activeLeadsForValue = [...accepted, ...contacted, ...consultScheduled, ...retained]
    const pipelineValue = activeLeadsForValue.reduce((sum: number, lead: any) => sum + leadFee(lead), 0)
    const retainedValue = retained.reduce((sum: number, lead: any) => sum + leadFee(lead), 0)

    // Pipeline alerts
    const now = new Date()
    const HOURS_24 = 24 * 60 * 60 * 1000
    const matchedExpiringSoon = matched.filter((l: any) => {
      const submitted = new Date(l.submittedAt).getTime()
      return (now.getTime() - submitted) > (48 - 4) * 60 * 60 * 1000 // expiring in ~4 hours if 48h window
    }).length
    const acceptedNeedsFollowUp = accepted.filter((l: any) => {
      const lastContact = l.lastContactAt ? new Date(l.lastContactAt).getTime() : 0
      const attempts = (l.contactAttempts || []).sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      const lastAttemptAt = attempts[0]?.completedAt ? new Date(attempts[0].completedAt).getTime() : new Date(l.updatedAt).getTime()
      return (now.getTime() - Math.max(lastContact, lastAttemptAt)) > HOURS_24
    }).length

    // Cases requiring attention: no contact 24h+, missing docs, consult approaching
    let casesRequiringAttention = 0
    const consultApproachingHours = 24
    let upcomingAppointments: any[] = []
    // Include consults from local midnight rather than "now": a consult booked
    // for earlier today is still today's consult, and cutting it off at the
    // current time emptied the "Consults today" tile after the slot passed (CP-394).
    const consultWindowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    try {
      upcomingAppointments = await prisma.appointment.findMany({
        where: {
          attorneyId,
          assessmentId: { not: null },
          status: 'SCHEDULED',
          scheduledAt: { gte: consultWindowStart }
        },
        include: {
          assessment: {
            include: {
              user: { select: { firstName: true, lastName: true } }
            }
          }
        },
        orderBy: { scheduledAt: 'asc' },
        take: 20
      })
    } catch (aptError: any) {
      logger.warn('Upcoming appointments query failed', { error: aptError?.message })
    }
    const consultApproaching = upcomingAppointments.filter((a: any) => {
      const diff = new Date(a.scheduledAt).getTime() - now.getTime()
      return diff > 0 && diff <= consultApproachingHours * 60 * 60 * 1000
    }).length
    const todayStart = consultWindowStart
    const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000)
    const consultToday = upcomingAppointments.filter((a: any) => {
      const t = new Date(a.scheduledAt).getTime()
      return t >= todayStart.getTime() && t < todayEnd.getTime()
    }).length
    casesRequiringAttention += acceptedNeedsFollowUp
    casesRequiringAttention += (allLeadsForPipeline || []).filter((l: any) => (l.documentRequests || []).length > 0).length
    casesRequiringAttention += consultApproaching

    // Upcoming consults for calendar (lookup leadId by assessmentId)
    let leadByAssessment: Record<string, string> = {}
    try {
      const assessmentIds = [...new Set(upcomingAppointments.map((a: any) => a.assessmentId).filter(Boolean))]
      if (assessmentIds.length > 0) {
        const leads = await prisma.leadSubmission.findMany({
          where: { assessmentId: { in: assessmentIds } },
          select: { id: true, assessmentId: true }
        })
        leadByAssessment = Object.fromEntries(leads.map((l: any) => [l.assessmentId, l.id]))
      }
    } catch (_) { /* ignore */ }
    // Collapse to a single upcoming consult per case. Older data may contain
    // several SCHEDULED appointments for the same assessment (before scheduling
    // was made idempotent), which otherwise rendered the same case's appointment
    // card multiple times. upcomingAppointments is ordered by scheduledAt asc, so
    // the first entry per assessment is the soonest.
    const seenConsultAssessmentIds = new Set<string>()
    const upcomingConsults = upcomingAppointments
      .filter((a: any) => {
        const key = a.assessmentId || a.id
        if (seenConsultAssessmentIds.has(key)) return false
        seenConsultAssessmentIds.add(key)
        return true
      })
      .map((a: any) => ({
        id: a.id,
        leadId: leadByAssessment[a.assessmentId],
        scheduledAt: a.scheduledAt,
        type: a.type,
        duration: a.duration,
        status: a.status,
        assessmentId: a.assessmentId,
        notes: a.notes || null,
        meetingUrl: a.meetingUrl || null,
        hostMeetingUrl: a.hostMeetingUrl || null,
        location: a.location || null,
        phoneNumber: a.phoneNumber || null,
        plaintiffName: a.assessment?.user ? `${a.assessment.user.firstName || ''} ${a.assessment.user.lastName || ''}`.trim() || '—' : '—',
        claimType: a.assessment?.claimType || '—'
      }))

    // Messaging counts per lead (chat room by assessmentId + attorneyId)
    let messagingByLead: Record<string, { unreadCount: number; totalCount: number; lastMessageAt?: Date; awaitingReply: boolean }> = {}
    try {
      const assessmentIds = (recentLeads || []).map((l: any) => l.assessmentId).filter(Boolean)
      const chatRooms = assessmentIds.length > 0
        ? await prisma.chatRoom.findMany({
            where: { attorneyId, assessmentId: { in: assessmentIds } },
            include: {
              messages: {
                where: { senderType: 'user' },
                select: { isRead: true, createdAt: true }
              }
            }
          })
        : []
      const roomIds = chatRooms.map((room: any) => room.id)
      const attorneyMessages = roomIds.length > 0
        ? await prisma.message.findMany({
            where: { chatRoomId: { in: roomIds }, senderType: 'attorney' },
            select: { chatRoomId: true, createdAt: true },
            orderBy: { createdAt: 'desc' }
          })
        : []
      const lastAttorneyMessageByRoom = attorneyMessages.reduce<Record<string, Date>>((acc, message: any) => {
        if (!acc[message.chatRoomId]) {
          acc[message.chatRoomId] = message.createdAt
        }
        return acc
      }, {})
      for (const room of chatRooms) {
        const aid = room.assessmentId
        if (!aid) continue
        const unread = room.messages.filter((m: any) => !m.isRead).length
        const lastUserMsg = [...room.messages].sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
        const lastAttorneyMsgAt = lastAttorneyMessageByRoom[room.id]
        const awaitingReply = lastUserMsg && (!lastAttorneyMsgAt || new Date(lastUserMsg.createdAt) > new Date(lastAttorneyMsgAt))
        messagingByLead[aid] = {
          unreadCount: unread,
          totalCount: room.messages.length,
          lastMessageAt: room.lastMessageAt || undefined,
          awaitingReply: !!awaitingReply
        }
      }
    } catch (msgErr: any) {
      logger.warn('Messaging counts query failed', { error: msgErr?.message })
    }

    const matchingRules = await getMatchingRules()
    const caseFee = getCaseRoutingFee(matchingRules)
    const responseDeadlineMinutes = getAttorneyResponseDeadlineMinutes(matchingRules)
    const responseDeadlineLabel = formatAttorneyResponseDeadline(responseDeadlineMinutes)

    // Decided from the rows already loaded rather than another query: assigned
    // to the caller, on its case team, or behind an accepted introduction.
    // Assignment and team count on a locked case only; routing assigns at offer time.
    const leadInHand = (l: any) =>
      (l.routingLocked === true &&
        (l.assignedAttorneyId === attorneyId ||
          (l.assessment?.firmCaseAssignments || []).some((a: any) => a.assignedAttorneyId === attorneyId))) ||
      l.assessment?.introductions?.[0]?.status === 'ACCEPTED'

    // Augment recentLeads with messaging and attorney offer deadline metadata
    const recentLeadsWithMessaging = (recentLeads || []).map((l: any) => {
      const msg = messagingByLead[l.assessmentId] || { unreadCount: 0, totalCount: 0, awaitingReply: false }
      const intro = l.assessment?.introductions?.[0]
      // Every routed match should show a response-window countdown. When there's a
      // formal Introduction we use its requestedAt; otherwise (e.g. leads reaching the
      // attorney via assignedAttorneyId with no Introduction row) we fall back to the
      // lead's own submitted/created time so the timer is never blank.
      const introRequestedAt = intro?.requestedAt ? new Date(intro.requestedAt) : null
      const fallbackBase = l.submittedAt
        ? new Date(l.submittedAt)
        : l.createdAt
          ? new Date(l.createdAt)
          : null
      const requestedAt =
        introRequestedAt && !Number.isNaN(introRequestedAt.getTime())
          ? introRequestedAt
          : fallbackBase && !Number.isNaN(fallbackBase.getTime())
            ? fallbackBase
            : null
      const expiresAt = requestedAt
        ? new Date(requestedAt.getTime() + responseDeadlineMinutes * 60 * 1000)
        : null
      return sanitizeLeadForAttorney({
        ...l,
        messaging: msg,
        routingPricing: caseFee
          ? {
              label: caseFee.label,
              priceCents: caseFee.priceCents,
              description: caseFee.description,
            }
          : null,
        responseDeadlineMinutes,
        responseDeadlineLabel,
        offerRequestedAt: requestedAt?.toISOString?.() || null,
        offerExpiresAt: expiresAt?.toISOString?.() || null,
        offerStatus: intro?.status || null,
      }, leadInHand(l))
    })

    // "New matches" and "top case today" render venue, value, score, and plaintiff, so
    // they must be sourced from the fully-hydrated + sanitized leads (not the lightweight
    // pipeline projection) to avoid "Venue pending"/"Not scored" on first load (A3-33).
    const recentMatchedLeads = recentLeadsWithMessaging.filter((l: any) => l.status === 'submitted')
    // Defensive expiry guard: never surface an offer whose response window has already
    // lapsed, even when the offer-expiry sweep hasn't flipped it to EXPIRED yet — e.g.
    // routing is disabled by admin, or the match reached the attorney via direct
    // assignment with no PENDING Introduction for the sweep to act on. The card's
    // countdown is display-only, so without this an overdue match lingers in "New
    // Matches". Accepted cases already drop out (status !== 'submitted').
    const nowMs = Date.now()
    const isOfferStillOpen = (l: any) => {
      if (l.offerStatus === 'EXPIRED' || l.offerStatus === 'DECLINED') return false
      if (l.offerExpiresAt) {
        const exp = new Date(l.offerExpiresAt).getTime()
        if (!Number.isNaN(exp) && exp <= nowMs) return false
      }
      return true
    }
    // If this attorney (or anyone) still has a PENDING intro past its deadline,
    // kick the expiry+escalate sweep immediately so the next attorney is offered
    // without waiting up to a full sweep interval (CP-606).
    const hasLapsedOffer = recentMatchedLeads.some((l: any) => {
      if (l.offerStatus === 'EXPIRED' || l.offerStatus === 'DECLINED') return false
      if (!l.offerExpiresAt) return false
      const exp = new Date(l.offerExpiresAt).getTime()
      return !Number.isNaN(exp) && exp <= nowMs
    })
    if (hasLapsedOffer) triggerOfferExpirySweepSoon()
    const openMatchedLeads = recentMatchedLeads.filter(isOfferStillOpen)
    const newCaseMatches = openMatchedLeads.slice(0, 10)
    const topCaseToday = topCaseTodayId
      ? openMatchedLeads.find((l: any) => l.id === topCaseTodayId) || newCaseMatches[0] || null
      : newCaseMatches[0] || null

    const workQueueData = await buildAttorneyWorkQueue({
      attorneyId,
      leads: recentLeadsWithMessaging,
      upcomingConsults,
      messagingByAssessmentId: messagingByLead,
      prisma,
    })

    // Messaging summary for dashboard card
    const messagingSummary = {
      unreadCount: Object.values(messagingByLead).reduce((s, m) => s + m.unreadCount, 0),
      awaitingResponseCount: Object.values(messagingByLead).filter(m => m.awaitingReply).length
    }

    // Pipeline message counts (new messages in each stage)
    const pipelineMessageCounts: Record<string, number> = {
      matched: matched.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length,
      accepted: accepted.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length,
      contacted: contacted.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length,
      consultScheduled: consultScheduled.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length,
      retained: retained.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length,
      closed: closed.filter((l: any) => (messagingByLead[l.assessmentId]?.unreadCount || 0) > 0).length
    }

    // Recent contacts for dashboard widget
    let recentContacts: Array<{ id: string; leadId: string; contactType: string; contactMethod?: string; completedAt?: string; plaintiffName: string; claimType: string }> = []
    try {
      const contacts = await prisma.leadContact.findMany({
        where: { attorneyId },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: {
          lead: {
            include: {
              assessment: {
                include: {
                  user: { select: { firstName: true, lastName: true } }
                }
              }
            }
          }
        }
      })
      recentContacts = contacts.map((c: any) => ({
        id: c.id,
        leadId: c.leadId,
        contactType: c.contactType,
        contactMethod: c.contactMethod || undefined,
        completedAt: (c.completedAt || c.createdAt) ? new Date(c.completedAt || c.createdAt).toISOString() : undefined,
        plaintiffName: c.lead?.assessment?.user
          ? `${c.lead.assessment.user.firstName || ''} ${c.lead.assessment.user.lastName || ''}`.trim() || '—'
          : '—',
        claimType: c.lead?.assessment?.claimType || '—'
      }))
    } catch (contactErr: any) {
      logger.warn('Recent contacts query failed', { error: contactErr?.message })
    }

    // Case contacts count (people associated with cases)
    let caseContactsCount = 0
    try {
      caseContactsCount = await prisma.caseContact.count({
        where: { attorneyId }
      })
    } catch (caseContactErr: any) {
      logger.warn('Case contacts count failed', { error: caseContactErr?.message })
    }

    let importedCaseManagement = {
      importedCases: 0,
      pendingImports: 0,
      latestImportAt: null as string | null,
      bySource: {} as Record<string, number>
    }
    try {
      const importSources = ['filevine', 'needles', 'litify', 'spreadsheet']
      const importedRequests = await prisma.caseIntakeRequest.findMany({
        where: {
          attorneyId,
          source: { in: importSources }
        },
        select: {
          source: true,
          status: true,
          createdAt: true
        },
        orderBy: { createdAt: 'desc' }
      })
      importedCaseManagement = importedRequests.reduce((summary, request) => {
        const source = request.source || 'unknown'
        summary.importedCases += 1
        summary.bySource[source] = (summary.bySource[source] || 0) + 1
        if (request.status !== 'completed' && request.status !== 'created') {
          summary.pendingImports += 1
        }
        if (!summary.latestImportAt && request.createdAt) {
          summary.latestImportAt = request.createdAt.toISOString()
        }
        return summary
      }, importedCaseManagement)
    } catch (importCountErr: any) {
      logger.warn('Imported case management summary failed', { error: importCountErr?.message })
    }

    // Quick action counts (for attorney's cases)
    const assessmentIds = [...new Set((allLeadsForPipeline || []).map((l: any) => l.assessmentId).filter(Boolean))]
    const leadByAssessmentId = new Map(
      (allLeadsForPipeline || [])
        .filter((lead: any) => lead?.assessmentId)
        .map((lead: any) => [lead.assessmentId, lead]),
    )
    let tasksCount = 0
    let timeEntriesCount = 0
    let documentsCount = 0
    let notesCount = 0
    let invoicesCount = 0
    let expensesCount = 0
    let documentRequestsCount = 0
    try {
      if (assessmentIds.length > 0) {
        const [tasks, timeEntries, docs, notes, invoices, expenses] = await Promise.all([
          prisma.caseTask.count({ where: { assessmentId: { in: assessmentIds }, taskType: { not: 'time_entry' } } }),
          prisma.caseTask.count({ where: { assessmentId: { in: assessmentIds }, taskType: 'time_entry' } }),
          prisma.evidenceFile.count({ where: { assessmentId: { in: assessmentIds } } }),
          prisma.caseNote.count({ where: { assessmentId: { in: assessmentIds } } }),
          prisma.billingInvoice.count({ where: { assessmentId: { in: assessmentIds } } }),
          prisma.lienHolder.count({ where: { assessmentId: { in: assessmentIds } } })
        ])
        tasksCount = tasks
        timeEntriesCount = timeEntries
        documentsCount = docs
        notesCount = notes
        invoicesCount = invoices
        expensesCount = expenses
      }
      documentRequestsCount = await prisma.documentRequest.count({
        where: { attorneyId, status: 'pending' }
      })
    } catch (countErr: any) {
      logger.warn('Quick action counts failed', { error: countErr?.message })
    }

    let automationFeed: any[] = []
    try {
      if (assessmentIds.length > 0) {
        const reminders = await prisma.caseReminder.findMany({
          where: {
            assessmentId: { in: assessmentIds },
            status: 'scheduled',
            message: { startsWith: '[Readiness][' },
          },
          orderBy: [
            { dueAt: 'asc' },
            { createdAt: 'desc' },
          ],
          take: 20,
        })
        const reminderIds = reminders.map((reminder) => reminder.id)
        const auditEventsByReminderId = new Map<string, Array<{ action: string; createdAt: Date }>>()
        if (reminderIds.length > 0) {
          const automationAuditLogs = await prisma.auditLog.findMany({
            where: {
              entityType: 'automation_feed',
              entityId: { in: reminderIds },
            },
            orderBy: { createdAt: 'asc' },
          })
          for (const log of automationAuditLogs) {
            const entityId = log.entityId || ''
            if (!entityId) continue
            const events = auditEventsByReminderId.get(entityId) || []
            events.push({
              action: log.action,
              createdAt: log.createdAt,
            })
            auditEventsByReminderId.set(entityId, events)
          }
        }
        automationFeed = reminders
          .map((reminder) => parseReadinessReminder(reminder as any, leadByAssessmentId, auditEventsByReminderId))
          .filter(Boolean)
      }
    } catch (automationErr: any) {
      logger.warn('Automation feed failed', { error: automationErr?.message })
    }

    // Real performance metrics from this attorney's introductions (routed offers):
    // average time to respond and how often offers are accepted. Both power the
    // New Matches header tiles.
    let avgResponseMinutes: number | null = null
    let introAcceptanceRate = 0
    let respondedIntroCount = 0
    let totalIntroCount = 0
    // Accepted / declined matches bucketed by response window (7 / 30 / 90 days).
    // Anchored on Introduction.respondedAt (set the moment a decision is recorded).
    // Powers the Accepted + Declined tiles on New Matches and the Match Quality view.
    const declineStats = { last7: 0, last30: 0, last90: 0, total: 0 }
    const acceptStats = { last7: 0, last30: 0, last90: 0, total: 0 }
    // Speed-to-lead analytics: how fast the attorney responds to routed matches,
    // how many are still awaiting a decision (aging), and whether responding
    // faster correlates with a higher retain rate. Populated in the try below.
    let leadSpeed: any = null
    try {
      const performanceIntros = await prisma.introduction.findMany({
        where: { attorneyId },
        select: { status: true, requestedAt: true, respondedAt: true },
      })
      totalIntroCount = performanceIntros.length
      const acceptedIntros = performanceIntros.filter((i) => i.status === 'ACCEPTED').length
      introAcceptanceRate = totalIntroCount > 0 ? Math.round((acceptedIntros / totalIntroCount) * 100) : 0
      const responded = performanceIntros.filter((i) => i.respondedAt && i.requestedAt)
      respondedIntroCount = responded.length
      if (responded.length > 0) {
        const totalMs = responded.reduce(
          (sum, i) => sum + (i.respondedAt!.getTime() - i.requestedAt.getTime()),
          0,
        )
        avgResponseMinutes = Math.max(0, Math.round(totalMs / responded.length / 60000))
      }
      const nowMs = Date.now()
      const DAY_MS = 24 * 60 * 60 * 1000
      for (const intro of performanceIntros) {
        if (!intro.respondedAt) continue
        const bucket = intro.status === 'DECLINED' ? declineStats : intro.status === 'ACCEPTED' ? acceptStats : null
        if (!bucket) continue
        bucket.total += 1
        const ageMs = nowMs - intro.respondedAt.getTime()
        if (ageMs <= 7 * DAY_MS) bucket.last7 += 1
        if (ageMs <= 30 * DAY_MS) bucket.last30 += 1
        if (ageMs <= 90 * DAY_MS) bucket.last90 += 1
      }

      // --- Speed-to-lead -----------------------------------------------------
      // Response time = respondedAt − requestedAt for each decided introduction.
      const respondedMinutes = responded
        .map((i) => (i.respondedAt!.getTime() - i.requestedAt.getTime()) / 60000)
        .filter((m) => Number.isFinite(m) && m >= 0)
        .sort((a, b) => a - b)
      const median = (arr: number[]): number | null =>
        arr.length === 0 ? null : arr[Math.floor((arr.length - 1) / 2)]
      const medianResponseMinutes = median(respondedMinutes)
      const within1h = respondedMinutes.filter((m) => m <= 60).length
      const within24h = respondedMinutes.filter((m) => m <= 1440).length

      // Aging: introductions still awaiting a decision (no respondedAt), bucketed
      // by how long they've been sitting since routed.
      const openIntros = performanceIntros.filter((i) => !i.respondedAt && i.requestedAt)
      const openAgeMin = (i: any) => (nowMs - new Date(i.requestedAt).getTime()) / 60000
      const aging = {
        open: openIntros.length,
        over1h: openIntros.filter((i) => openAgeMin(i) > 60).length,
        over24h: openIntros.filter((i) => openAgeMin(i) > 1440).length,
        over72h: openIntros.filter((i) => openAgeMin(i) > 4320).length,
      }

      // Retain-rate by response speed: for leads the attorney actually contacted,
      // compare fast (<= 1h to first contact) vs slower cohorts' retain rate.
      const speed = { fast: { n: 0, retained: 0 }, slow: { n: 0, retained: 0 } }
      for (const l of allLeadsForPipeline || []) {
        const contactTimes = ((l.contactAttempts || []) as any[])
          .map((c) => c.completedAt || c.createdAt)
          .filter(Boolean)
          .map((d) => new Date(d).getTime())
        if (!contactTimes.length || !l.submittedAt) continue
        const firstContactMs = Math.min(...contactTimes)
        const responseMin = (firstContactMs - new Date(l.submittedAt).getTime()) / 60000
        if (!Number.isFinite(responseMin) || responseMin < 0) continue
        const bucket = responseMin <= 60 ? speed.fast : speed.slow
        bucket.n += 1
        if (String(l.status) === 'retained') bucket.retained += 1
      }

      leadSpeed = {
        medianResponseMinutes,
        avgResponseMinutes,
        decidedCount: respondedMinutes.length,
        within1h,
        within24h,
        within1hRate: respondedMinutes.length ? within1h / respondedMinutes.length : 0,
        within24hRate: respondedMinutes.length ? within24h / respondedMinutes.length : 0,
        aging,
        bySpeed: {
          fast: {
            n: speed.fast.n,
            retainRate: speed.fast.n ? speed.fast.retained / speed.fast.n : 0,
          },
          slow: {
            n: speed.slow.n,
            retainRate: speed.slow.n ? speed.slow.retained / speed.slow.n : 0,
          },
        },
      }
    } catch (metricsErr: any) {
      logger.warn('Performance metrics computation failed', { error: metricsErr?.message })
    }

    // All-time lead-quality breakdown by practice area. Computed from the
    // UNBOUNDED pipeline query (`allLeadsForPipeline` has no take cap), so these
    // numbers reflect the attorney's entire lead history — not the 100-lead
    // window used for `recentLeads`. The Lead Quality page prefers this block.
    const leadQuality = (() => {
      const ACCEPTED = ['contacted', 'consulted', 'retained']
      const toFraction = (v: any) => {
        const n = Number(v ?? 0)
        if (!Number.isFinite(n) || n <= 0) return 0
        return n <= 1 ? n : n / 100
      }
      // `predictions[].viability` is stored as a JSON blob ({ overall, liability,
      // ... }) or a JSON string — NOT a bare number. Coercing the object straight
      // to Number() yields NaN → 0, which made Avg Match read 0% for every
      // practice area (A3-54) and forced every match-quality dot red (A3-55).
      // Read `.overall` (already a 0–1 fraction); fall back to a numeric coercion
      // for any legacy rows that stored a plain score.
      const viabilityFraction = (raw: any) => {
        if (raw == null) return 0
        let obj: any = raw
        if (typeof raw === 'string') {
          try { obj = JSON.parse(raw) } catch { return toFraction(raw) }
        }
        if (obj && typeof obj === 'object') return toFraction(obj.overall)
        return toFraction(obj)
      }
      const groups: Record<string, { matches: number; accepted: number; retained: number; vsum: number }> = {}
      let total = 0
      let accepted = 0
      let retained = 0
      let vsumAll = 0
      for (const l of (allLeadsForPipeline || [])) {
        const status = String(l?.status || '')
        const key = l?.assessment?.claimType || 'other'
        const viability = viabilityFraction(l?.assessment?.predictions?.[0]?.viability)
        const g = groups[key] || (groups[key] = { matches: 0, accepted: 0, retained: 0, vsum: 0 })
        g.matches += 1
        g.vsum += viability
        total += 1
        vsumAll += viability
        if (ACCEPTED.includes(status)) {
          g.accepted += 1
          accepted += 1
        }
        if (status === 'retained') {
          g.retained += 1
          retained += 1
        }
      }
      const byPracticeArea = Object.entries(groups)
        .map(([type, g]) => ({
          type,
          matches: g.matches,
          accepted: g.accepted,
          retained: g.retained,
          acceptRate: g.matches ? g.accepted / g.matches : 0,
          avgMatch: g.matches ? g.vsum / g.matches : 0,
        }))
        .sort((a, b) => b.matches - a.matches)
      return {
        total,
        accepted,
        retained,
        acceptRate: total ? accepted / total : 0,
        retainRate: total ? retained / total : 0,
        avgMatch: total ? vsumAll / total : 0,
        // Marketplace efficiency: total routing spend divided by retained cases,
        // and the share of billable platform payments refunded.
        costPerRetained: retained > 0 ? totalPlatformSpend / retained : 0,
        refundRate: platformRefundRate,
        byPracticeArea,
      }
    })()

    // Decision quality — grades the attorney's accept/decline judgment against
    // the AI viability score. Surfaces "declined but high-value" regret and a
    // calibration table (do higher-fit matches actually convert better?).
    const decisionQuality = (() => {
      const ACCEPTED = ['contacted', 'consulted', 'retained']
      const toFraction = (v: any) => {
        const n = Number(v ?? 0)
        if (!Number.isFinite(n) || n <= 0) return 0
        return n <= 1 ? n : n / 100
      }
      const viabilityFraction = (raw: any) => {
        if (raw == null) return 0
        let obj: any = raw
        if (typeof raw === 'string') {
          try { obj = JSON.parse(raw) } catch { return toFraction(raw) }
        }
        if (obj && typeof obj === 'object') return toFraction(obj.overall)
        return toFraction(obj)
      }
      const HIGH_VALUE = 0.7
      const bands = [
        { key: 'strong', label: 'Strong ≥75%', min: 0.75, matches: 0, accepted: 0, retained: 0 },
        { key: 'fair', label: 'Fair 60–74%', min: 0.6, matches: 0, accepted: 0, retained: 0 },
        { key: 'weak', label: 'Weak <60%', min: 0, matches: 0, accepted: 0, retained: 0 },
      ]
      const bandFor = (v: number) => (v >= 0.75 ? bands[0] : v >= 0.6 ? bands[1] : bands[2])
      let declinedTotal = 0
      let declinedHigh = 0
      let declinedVsum = 0
      for (const l of allLeadsForPipeline || []) {
        const status = String(l?.status || '')
        const v = viabilityFraction(l?.assessment?.predictions?.[0]?.viability)
        if (status === 'rejected') {
          declinedTotal += 1
          declinedVsum += v
          if (v >= HIGH_VALUE) declinedHigh += 1
        }
        const b = bandFor(v)
        b.matches += 1
        if (ACCEPTED.includes(status)) b.accepted += 1
        if (status === 'retained') b.retained += 1
      }
      return {
        declined: {
          total: declinedTotal,
          highViability: declinedHigh,
          highViabilityRate: declinedTotal ? declinedHigh / declinedTotal : 0,
          avgViability: declinedTotal ? declinedVsum / declinedTotal : 0,
        },
        calibration: bands.map((b) => ({
          band: b.label,
          matches: b.matches,
          accepted: b.accepted,
          retained: b.retained,
          acceptRate: b.matches ? b.accepted / b.matches : 0,
          retainRate: b.matches ? b.retained / b.matches : 0,
        })),
      }
    })()

    // Marketplace Performance (mine scope): KPI tiles, acquisition funnel, and
    // the spend-vs-return monthly series. Computed live from the same lead
    // universe + this attorney's platform payments.
    let marketplace: any = null
    try {
      marketplace = await computeMarketplacePerformance(prisma, {
        attorneyIds: [attorneyId],
        leadWhere: dashboardLeadWhere,
      })
    } catch (mpError: any) {
      logger.warn('Failed to compute marketplace performance', { error: mpError?.message, attorneyId })
    }

    // Build response safely
    const response = {
      dashboard: {
        ...dashboard,
        feesCollectedFromPayments,
        totalPlatformSpend,
        totalLeadsReceived
      },
      leadQuality,
      decisionQuality,
      leadSpeed,
      marketplace,
      performanceMetrics: {
        avgResponseMinutes,
        acceptanceRate: introAcceptanceRate,
        respondedIntroductions: respondedIntroCount,
        totalIntroductions: totalIntroCount,
      },
      declineStats,
      acceptStats,
      recentLeads: workQueueData.leadsWithReadiness,
      messagingSummary,
      pipelineMessageCounts,
      qualityMetrics: qualityMetrics || {
        totalLeads: 0,
        averageViability: 0,
        exclusiveLeads: 0,
        hotLeads: 0,
        evidenceComplete: 0
      },
      urgentLeads: urgentLeads || [],
      analytics: {
        conversionRate,
        roi: totalPlatformSpend > 0 ?
          (feesCollectedFromPayments / totalPlatformSpend) : 0,
        averageFee: acceptedCount > 0 ?
          feesCollectedFromPayments / acceptedCount : 0
      },
      activeCases: {
        matched: matched.length,
        accepted: accepted.length,
        contacted: contacted.length,
        consultScheduled: consultScheduled.length,
        retained: retained.length,
        closed: closed.length
      },
      pipelineValue,
      retainedValue,
      pipelineAlerts: {
        matchedExpiringSoon,
        acceptedNeedsFollowUp,
        consultToday
      },
      casesRequiringAttention,
      upcomingConsults,
      // Zone the consult times above are meant to be read in, so clients don't
      // render them against the viewer's device clock (CP-425).
      timezone: resolveSchedulingTimezone(attorney.schedulingTimezone),
      needsActionToday: workQueueData.needsActionToday,
      dailyQueueSummary: workQueueData.dailyQueueSummary,
      automationFeed,
      pipelinePreviews: {
        matched: matched.slice(0, 3).map((l: any) => ({ id: l.id, claimType: l.assessment?.claimType, venue: [l.assessment?.venueCounty, l.assessment?.venueState].filter(Boolean).join(', '), estimatedValue: parsePredictedMedian(l.assessment?.predictions?.[0]?.bands), viability: l.viabilityScore })),
        accepted: accepted.slice(0, 3).map((l: any) => ({ id: l.id, claimType: l.assessment?.claimType, venue: [l.assessment?.venueCounty, l.assessment?.venueState].filter(Boolean).join(', '), estimatedValue: parsePredictedMedian(l.assessment?.predictions?.[0]?.bands), viability: l.viabilityScore })),
        contacted: contacted.slice(0, 3).map((l: any) => ({ id: l.id, claimType: l.assessment?.claimType, venue: [l.assessment?.venueCounty, l.assessment?.venueState].filter(Boolean).join(', '), estimatedValue: parsePredictedMedian(l.assessment?.predictions?.[0]?.bands), viability: l.viabilityScore })),
        consultScheduled: consultScheduled.slice(0, 3).map((l: any) => ({ id: l.id, claimType: l.assessment?.claimType, venue: [l.assessment?.venueCounty, l.assessment?.venueState].filter(Boolean).join(', ') })),
        retained: retained.slice(0, 3).map((l: any) => ({ id: l.id, claimType: l.assessment?.claimType, estimatedValue: parsePredictedMedian(l.assessment?.predictions?.[0]?.bands) }))
      },
      funnel: {
        matched: funnelMatched,
        accepted: funnelAccepted,
        contacted: funnelContacted,
        consultScheduled: funnelConsultScheduled,
        retained: funnelRetained,
        closed: funnelClosed
      },
      newCaseMatches,
      topCaseToday,
      recentContacts,
      caseContactsCount,
      importedCaseManagement,
      quickActionCounts: {
        tasks: tasksCount,
        timeEntries: timeEntriesCount,
        documents: documentsCount,
        notes: notesCount,
        invoices: invoicesCount,
        expenses: expensesCount,
        documentRequests: documentRequestsCount,
        events: (upcomingConsults || []).length
      }
    }

    if (isStaffView) {
      const view = response as any
      view.staffView = true
      if (!staffAccess?.permissions.includes('manage_billing')) {
        view.dashboard = { ...view.dashboard, feesCollectedFromPayments: 0, totalPlatformSpend: 0 }
        view.analytics = { ...view.analytics, roi: 0, averageFee: 0 }
        view.marketplace = null
      }
    }

    logger.info('Dashboard response prepared', { 
      attorneyId,
      dashboardId: dashboard.id,
      leadsCount: response.recentLeads.length
    })

    res.json(response)
  } catch (error: any) {
    const errorMessage = error?.message || String(error)
    const errorStack = error?.stack
    
    logger.error('Failed to get attorney dashboard', { 
      error: errorMessage, 
      stack: errorStack,
      userId: req.user?.id,
      userEmail: req.user?.email,
      errorType: error?.constructor?.name,
      errorCode: error?.code,
      errorName: error?.name
    })
    
    // Log the full error for debugging
    console.error('Dashboard error details:', {
      message: errorMessage,
      stack: errorStack,
      code: error?.code,
      name: error?.name,
      cause: error?.cause
    })
    
    // Ensure we always send a response
    if (!res.headersSent) {
      // Always include details in development, or if NODE_ENV is not production
      const isDevelopment = !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
      res.status(500).json({ 
        error: 'Failed to get dashboard data',
        details: isDevelopment ? errorMessage : undefined,
        errorType: isDevelopment ? error?.constructor?.name : undefined,
        errorCode: isDevelopment ? error?.code : undefined,
        requestId: req.id
      })
    }
  }
})

// Attorney calendar: consultations / meetings linked to cases (date range for mobile & web)
router.get('/appointments', authMiddleware, async (req: any, res) => {
  try {
    const scope = await getSchedulingScope(req)
    if ('error' in scope) {
      return res.status(scope.error.status).json({ error: scope.error.message })
    }
    const requestedAttorneyId = typeof req.query.attorneyId === 'string' ? req.query.attorneyId : ''
    const shown = requestedAttorneyId
      ? scope.attorneys.filter((a) => a.id === requestedAttorneyId)
      : scope.attorneys
    const attorneyNameById = new Map<string, string>(scope.attorneys.map((a) => [a.id, a.name]))

    const now = new Date()
    let from = req.query.from ? new Date(String(req.query.from)) : new Date(now.getFullYear(), now.getMonth(), 1)
    let to = req.query.to
      ? new Date(String(req.query.to))
      : new Date(now.getFullYear(), now.getMonth() + 3, 0, 23, 59, 59, 999)
    if (Number.isNaN(from.getTime())) from = new Date(now.getFullYear(), now.getMonth(), 1)
    if (Number.isNaN(to.getTime())) to = new Date(now.getFullYear(), now.getMonth() + 3, 0, 23, 59, 59, 999)
    if (to < from) {
      const swap = from
      from = to
      to = swap
    }

    // Include BOTH case-linked consults and public "Calendly-style" bookings
    // (which have no assessmentId — they come from the attorney's shareable
    // event-type link or a firm round-robin link).
    const appointments = await prisma.appointment.findMany({
      where: {
        attorneyId: { in: shown.map((a) => a.id) },
        scheduledAt: { gte: from, lte: to },
        status: { in: ['SCHEDULED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW'] },
      },
      select: {
        id: true,
        attorneyId: true,
        assessmentId: true,
        eventTypeId: true,
        manageToken: true,
        scheduledAt: true,
        type: true,
        duration: true,
        status: true,
        notes: true,
        meetingUrl: true,
        hostMeetingUrl: true,
        location: true,
        phoneNumber: true,
        assessment: {
          select: {
            claimType: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
        user: { select: { firstName: true, lastName: true, email: true } },
      },
      orderBy: { scheduledAt: 'asc' },
    })

    const assessmentIds = [...new Set(appointments.map((a) => a.assessmentId).filter(Boolean))] as string[]
    let leadByAssessment: Record<string, string> = {}
    if (assessmentIds.length > 0) {
      const leads = await prisma.leadSubmission.findMany({
        where: { assessmentId: { in: assessmentIds } },
        select: { id: true, assessmentId: true },
      })
      leadByAssessment = Object.fromEntries(leads.map((l) => [l.assessmentId, l.id]))
    }

    // Resolve event-type names for public bookings (batch).
    const eventTypeIds = [...new Set(appointments.map((a) => a.eventTypeId).filter(Boolean))] as string[]
    let eventTypeNameById: Record<string, string> = {}
    if (eventTypeIds.length > 0) {
      const types = await prisma.attorneyEventType.findMany({
        where: { id: { in: eventTypeIds } },
        select: { id: true, name: true },
      })
      eventTypeNameById = Object.fromEntries(types.map((t) => [t.id, t.name]))
    }

    // The client's consultation prep notes are stored as their own notification
    // rows; take the latest per appointment so the attorney sees them here.
    const prepNotesByAppointment = new Map<string, string>()
    const clientEmails = [...new Set(appointments.map((a) => a.user?.email).filter(Boolean))] as string[]
    if (clientEmails.length > 0) {
      const appointmentIds = new Set(appointments.map((a) => a.id))
      const prepRows = await prisma.notification.findMany({
        where: { subject: 'Consultation prep notes', recipient: { in: clientEmails } },
        select: { metadata: true },
        orderBy: { createdAt: 'desc' },
      })
      for (const row of prepRows) {
        const meta = safeJsonParse<{ appointmentId?: string; preparationNotes?: string }>(row.metadata || '', {})
        if (!meta.appointmentId || !appointmentIds.has(meta.appointmentId)) continue
        if (prepNotesByAppointment.has(meta.appointmentId)) continue
        prepNotesByAppointment.set(meta.appointmentId, (meta.preparationNotes || '').trim())
      }
    }

    const events = appointments.map((a) => {
      const isBooking = !a.assessmentId
      const bookerName = a.user
        ? `${a.user.firstName || ''} ${a.user.lastName || ''}`.trim()
        : ''
      const eventTypeName = a.eventTypeId ? eventTypeNameById[a.eventTypeId] || null : null
      return {
        id: a.id,
        attorneyId: a.attorneyId,
        attorneyName: a.attorneyId ? attorneyNameById.get(a.attorneyId) || null : null,
        leadId: a.assessmentId ? leadByAssessment[a.assessmentId] : undefined,
        scheduledAt: a.scheduledAt,
        type: a.type,
        duration: a.duration,
        status: a.status,
        assessmentId: a.assessmentId,
        notes: a.notes,
        clientPrepNotes: prepNotesByAppointment.get(a.id) || null,
        meetingUrl: a.meetingUrl,
        hostMeetingUrl: a.hostMeetingUrl,
        location: a.location,
        phoneNumber: a.phoneNumber,
        plaintiffName: a.assessment?.user
          ? `${a.assessment.user.firstName || ''} ${a.assessment.user.lastName || ''}`.trim() || '—'
          : bookerName || '—',
        claimType: a.assessment?.claimType || (isBooking ? eventTypeName || 'Online booking' : '—'),
        source: isBooking ? ('booking' as const) : ('case' as const),
        eventTypeName,
        bookerEmail: isBooking ? a.user?.email || null : null,
        manageToken: a.manageToken || null,
      }
    })

    // Surface the attorney's business timezone so the calendar can render times
    // in the zone the consult was scheduled in, rather than the viewer's browser
    // zone (which made times appear shifted / on the wrong slot) — CP-304.
    // A scheduler viewing the whole firm sees it in the first attorney's zone;
    // firms book in one market, and filtering to one attorney uses theirs.
    const timezone = resolveSchedulingTimezone((scope.self || shown[0])?.schedulingTimezone)
    const attorneys = scope.self ? [] : scope.attorneys.map((a) => ({ id: a.id, name: a.name }))

    res.json({ from: from.toISOString(), to: to.toISOString(), timezone, events, attorneys })
  } catch (error: any) {
    logger.error('Failed to get attorney appointments', { error: error.message })
    res.status(500).json({ error: 'Failed to load appointments' })
  }
})

router.get('/profile/preferences', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const attorney = await prisma.attorney.findUnique({
      where: { id: auth.attorney.id },
      include: {
        attorneyProfile: true,
        lawFirm: { select: { state: true } }
      }
    })

    if (!attorney) {
      return res.status(404).json({ error: 'Attorney profile not found' })
    }

    const venueStates = extractAttorneyVenueStates(attorney)
    res.json({
      attorneyId: attorney.id,
      defaultVenueState: venueStates[0] || '',
      venueStates
    })
  } catch (error: any) {
    logger.error('Failed to load attorney profile preferences', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to load attorney preferences' })
  }
})

router.patch('/appointments/:appointmentId', authMiddleware, firmGate('schedule'), async (req: any, res) => {
  try {
    const auth = await getAppointmentAttorney(req, req.params.appointmentId)
    if ('error' in auth) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const { appointmentId } = req.params
    const { scheduledAt, date, time, type, duration, notes, status } = req.body || {}
    const existing = await prisma.appointment.findFirst({
      where: { id: appointmentId, attorneyId: auth.attorney.id },
      include: {
        user: { select: { email: true, firstName: true, lastName: true } },
        assessment: { select: { claimType: true } }
      }
    })

    if (!existing) {
      return res.status(404).json({ error: 'Appointment not found' })
    }

    // A PATCH that only flips the status to CANCELLED is a cancellation, not an
    // edit: taking the update path below emailed "your consultation was updated"
    // with the old time and skipped the calendar/waitlist cleanup entirely.
    if (typeof status === 'string' && status.toUpperCase() === 'CANCELLED') {
      const reasonRaw =
        (typeof req.body?.reason === 'string' && req.body.reason.trim()) ||
        (typeof notes === 'string' && notes.trim()) ||
        ''
      if (!reasonRaw) {
        return res.status(400).json({ error: 'A cancellation reason is required' })
      }
      const cancelled = await cancelAttorneyAppointment({
        attorney: auth.attorney,
        appointmentId,
        reason: reasonRaw,
      })
      return res.json(cancelled)
    }

    const attorneyTz = resolveSchedulingTimezone(auth.attorney.schedulingTimezone)

    // Prefer the wall-clock date/time the attorney actually picked and interpret
    // it in their scheduling zone, exactly as the create path does. Clients used
    // to build the instant themselves from the device clock, so rescheduling from
    // a phone in another zone moved the consult by that offset — often onto a
    // different day, which read as "the reschedule didn't apply" (CP-413). The
    // ISO `scheduledAt` form is still accepted for older clients.
    let nextScheduledAt = existing.scheduledAt
    if (typeof date === 'string' && typeof time === 'string') {
      const parsed = wallClockToUtc(date, time, attorneyTz)
      if (!parsed) {
        return res.status(400).json({ error: 'Please choose a valid date and time.' })
      }
      nextScheduledAt = parsed
    } else if (scheduledAt) {
      nextScheduledAt = new Date(String(scheduledAt))
    }
    if (Number.isNaN(nextScheduledAt.getTime())) {
      return res.status(400).json({ error: 'Invalid appointment time' })
    }

    const nextDuration = Number.isFinite(Number(duration)) ? Number(duration) : existing.duration
    const moved = nextScheduledAt.getTime() !== existing.scheduledAt.getTime()

    // A move has to clear the same bar the create path sets, or rescheduling
    // becomes the way around both rules: it could land the consult in the past,
    // or on top of another client's slot, neither of which /schedule-consult
    // allows. Only checked when the time actually changes, so editing just the
    // notes or type on an appointment that has since passed still works.
    if (moved) {
      if (nextScheduledAt.getTime() < Date.now()) {
        return res.status(400).json({ error: 'Please choose a time in the future. You cannot schedule a consultation in the past.' })
      }
      const otherAppointments = await prisma.appointment.findMany({
        where: {
          attorneyId: auth.attorney.id,
          status: 'SCHEDULED',
          // Excluding itself matters for a short hop: moving 2:00 to 2:15 would
          // otherwise collide with the 30-minute block it is vacating.
          id: { not: appointmentId },
        },
        select: { scheduledAt: true, duration: true },
      })
      if (hasAppointmentConflict(nextScheduledAt, nextDuration, otherAppointments)) {
        return res.status(409).json({ error: 'A consultation is already scheduled for this date and time.' })
      }
    }

    // The hold on the attorney's connected Google/Outlook calendar is pinned to
    // the old instant and there is no update-in-place helper, so leaving it
    // reproduces the duplicate one layer down: the app shows one consult while
    // the synced calendar still blocks the time it moved off.
    if (moved && existing.externalCalendarEventId) {
      await deleteExternalCalendarEvent({
        attorneyId: auth.attorney.id,
        provider: existing.externalCalendarProvider,
        eventId: existing.externalCalendarEventId,
      }).catch((calendarError) => {
        logger.warn('External calendar event deletion failed during reschedule', {
          calendarError,
          appointmentId,
        })
      })
    }

    const appointment = await prisma.appointment.update({
      where: { id: appointmentId },
      data: {
        scheduledAt: nextScheduledAt,
        type: typeof type === 'string' ? type : existing.type,
        duration: nextDuration,
        notes: typeof notes === 'string' ? notes : existing.notes,
        status: typeof status === 'string' ? status : existing.status,
        ...(moved && existing.externalCalendarEventId
          ? { externalCalendarEventId: null, externalCalendarSyncedAt: new Date() }
          : {}),
      }
    })

    if (existing.user?.email) {
      const attorneyName = auth.attorney.name || 'Your attorney'
      // Quote the new slot in the attorney's zone, not the API server's — an email
      // saying 9:00 PM for a 2:00 PM consult is how CP-307 presented.
      const dateText = appointment.scheduledAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: attorneyTz })
      const timeText = appointment.scheduledAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: attorneyTz, timeZoneName: 'short' })
      const subject = moved ? 'Your consultation was rescheduled' : 'Your consultation was updated'
      const body = `Hi${existing.user.firstName ? ` ${existing.user.firstName}` : ''},\n\n${attorneyName} ${moved ? 'moved your consultation to a new time' : 'updated your consultation'}.\n\nDate: ${dateText}\nTime: ${timeText}\nType: ${appointment.type}\n\n${appointment.notes ? `Notes: ${appointment.notes}\n\n` : ''}Best regards,\nClearCaseIQ`
      await createNotification(
        existing.user.email,
        subject,
        body,
        {
          appointmentId: appointment.id,
          assessmentId: appointment.assessmentId,
          scheduledAt: appointment.scheduledAt.toISOString()
        },
        {
          replyTo: auth.attorney.email || null,
          fromName: auth.attorney.name || null,
          assessmentId: appointment.assessmentId,
          role: 'plaintiff',
        }
      )
      // Email alone meant a moved consult only reached someone who reads their
      // inbox; the dashboard they were told to watch said nothing. The create
      // and cancel paths both write to the bell, so a reschedule should too.
      await notifyPlaintiffInApp({
        userId: existing.userId,
        recipientEmail: existing.user.email,
        attorneyId: auth.attorney.id,
        assessmentId: appointment.assessmentId,
        eventType: moved ? 'consult_rescheduled' : 'consult_updated',
        subject,
        body,
        link: '/dashboard',
        payload: {
          appointmentId: appointment.id,
          scheduledAt: appointment.scheduledAt.toISOString(),
          previousScheduledAt: existing.scheduledAt.toISOString(),
        },
      }).catch(() => {})
    }

    res.json(appointment)
  } catch (error: any) {
    logger.error('Failed to update attorney appointment', { error: error.message, appointmentId: req.params.appointmentId })
    res.status(500).json({ error: 'Failed to update appointment' })
  }
})

// Cancelling on the attorney's behalf: flip the status, release the external
// calendar hold and the freed slot, and tell the plaintiff — by email and in the
// notification bell — which consult went away (CP-412).
async function cancelAttorneyAppointment(params: {
  attorney: { id: string; name?: string | null; email?: string | null; schedulingTimezone?: string | null }
  appointmentId: string
  reason: string
}) {
  const { attorney, appointmentId } = params
  const reason = params.reason.trim().slice(0, 500)

  const existing = await prisma.appointment.findFirst({
    where: { id: appointmentId, attorneyId: attorney.id },
    include: { user: { select: { id: true, email: true, firstName: true } } },
  })
  if (!existing) return null

  await deleteExternalCalendarEvent({
    attorneyId: attorney.id,
    provider: existing.externalCalendarProvider,
    eventId: existing.externalCalendarEventId,
  }).catch((calendarError) => {
    logger.warn('External calendar event deletion failed during attorney cancel', { calendarError, appointmentId })
  })

  const appointment = await prisma.appointment.update({
    where: { id: appointmentId },
    data: {
      status: 'CANCELLED',
      cancellationReason: reason,
      externalCalendarEventId: null,
      externalCalendarSyncedAt: new Date(),
    },
  })

  const attorneyTz = resolveSchedulingTimezone(attorney.schedulingTimezone)
  const dateText = existing.scheduledAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: attorneyTz })
  const timeText = existing.scheduledAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: attorneyTz, timeZoneName: 'short' })
  const attorneyName = attorney.name || 'Your attorney'
  const body = `Hi${existing.user?.firstName ? ` ${existing.user.firstName}` : ''},\n\n${attorneyName} cancelled your consultation scheduled for ${dateText} at ${timeText}.\n\nReason: ${reason}\n\nYou can book a new time from your ClearCaseIQ dashboard.\n\nBest regards,\nClearCaseIQ`

  if (existing.user?.email) {
    await createNotification(
      existing.user.email,
      'Your consultation was cancelled',
      body,
      {
        eventType: 'consult_cancelled',
        appointmentId: appointment.id,
        assessmentId: appointment.assessmentId,
        scheduledAt: existing.scheduledAt.toISOString(),
        status: 'CANCELLED',
      },
      {
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        attorneyId: attorney.id,
        // Without the userId the row is orphaned and never reaches the
        // plaintiff's in-app notification list.
        userId: existing.user.id || null,
        assessmentId: appointment.assessmentId,
        role: 'plaintiff',
      }
    )

    if (existing.user.id) {
      // Cancelling flips the Appointment out of SCHEDULED/CONFIRMED, so the
      // plaintiff's "upcoming consultation" bell entry silently disappears.
      // Without this the cancellation is invisible: something they were
      // counting on just stops being there, with no notice (CP-412).
      await notifyPlaintiffInApp({
        userId: existing.user.id,
        recipientEmail: existing.user.email,
        attorneyId: attorney.id,
        assessmentId: appointment.assessmentId || undefined,
        eventType: 'consult_cancelled',
        subject: 'Your consultation was cancelled',
        body: `${attorneyName} cancelled your consultation on ${dateText} at ${timeText}. Reason: ${reason}`,
        link: '/dashboard',
        payload: { appointmentId: appointment.id, cancellationReason: reason },
      })
    }
  }

  await notifyWaitlistForFreedSlot({
    attorneyId: attorney.id,
    slotStart: existing.scheduledAt,
    appointmentId: appointment.id,
  }).catch((err: any) => logger.warn('Waitlist notify failed after cancel', { error: err?.message, appointmentId }))

  await syncLeadStatusAfterConsultCancelled({
    assessmentId: existing.assessmentId,
    cancelledAppointmentId: appointment.id,
    attorneyId: attorney.id,
    reason,
  }).catch((err: any) => logger.warn('Lead status sync failed after cancel', { error: err?.message, appointmentId }))

  return appointment
}

router.post('/appointments/:appointmentId/cancel', authMiddleware, firmGate('schedule'), async (req: any, res) => {
  try {
    const auth = await getAppointmentAttorney(req, req.params.appointmentId)
    if ('error' in auth) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const reasonRaw = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (!reasonRaw) {
      return res.status(400).json({ error: 'A cancellation reason is required' })
    }

    const appointment = await cancelAttorneyAppointment({
      attorney: auth.attorney,
      appointmentId: req.params.appointmentId,
      reason: reasonRaw,
    })
    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' })
    }

    res.json(appointment)
  } catch (error: any) {
    logger.error('Failed to cancel attorney appointment', { error: error.message, appointmentId: req.params.appointmentId })
    res.status(500).json({ error: 'Failed to cancel appointment' })
  }
})

// Mint (or return) a video join link for an existing appointment so the calendar
// detail panel always has a Join action for video meetings (CP-601).
router.post('/appointments/:appointmentId/ensure-meeting-link', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAppointmentAttorney(req, String(req.params.appointmentId || ''))
    if ('error' in auth) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth
    const appointmentId = String(req.params.appointmentId || '')

    const appointment = await prisma.appointment.findFirst({
      where: { id: appointmentId, attorneyId: attorney.id },
      select: {
        id: true,
        type: true,
        scheduledAt: true,
        duration: true,
        assessmentId: true,
        userId: true,
        meetingUrl: true,
        hostMeetingUrl: true,
        status: true,
      },
    })
    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' })
    }
    if (String(appointment.type || '') !== 'video') {
      return res.status(400).json({ error: 'Meeting links are only available for video consultations' })
    }
    if (appointment.meetingUrl || appointment.hostMeetingUrl) {
      return res.json({
        meetingUrl: appointment.meetingUrl,
        hostMeetingUrl: appointment.hostMeetingUrl,
      })
    }

    let meetingUrl: string | null = null
    let hostMeetingUrl: string | null = null

    try {
      const zoomMeeting = await createZoomMeeting({
        attorneyId: attorney.id,
        topic: 'ClearCaseIQ Consultation',
        start: appointment.scheduledAt,
        durationMinutes: appointment.duration,
        agenda: appointment.assessmentId
          ? `Video consultation booked in ClearCaseIQ for assessment ${appointment.assessmentId}.`
          : 'Video consultation booked in ClearCaseIQ.',
        link: {
          appointmentId: appointment.id,
          assessmentId: appointment.assessmentId,
          userId: appointment.userId,
          createdByUserId: req.user?.id || null,
        },
      })
      if (zoomMeeting) {
        meetingUrl = zoomMeeting.joinUrl
        hostMeetingUrl = zoomMeeting.startUrl
        await prisma.appointment.update({
          where: { id: appointment.id },
          data: {
            meetingUrl,
            hostMeetingUrl,
            externalCalendarProvider: 'zoom',
            externalCalendarSyncedAt: new Date(),
          },
        })
      }
    } catch (zoomError: any) {
      logger.warn('Zoom ensure-meeting-link failed', {
        zoomError: zoomError?.message,
        appointmentId: appointment.id,
        attorneyId: attorney.id,
      })
    }

    if (!meetingUrl) {
      try {
        const externalEvent = await createExternalCalendarEvent({
          attorneyId: attorney.id,
          title: 'ClearCaseIQ Consultation (video)',
          start: appointment.scheduledAt,
          end: new Date(appointment.scheduledAt.getTime() + appointment.duration * 60000),
          description: appointment.assessmentId
            ? `Video consultation booked in ClearCaseIQ for assessment ${appointment.assessmentId}.`
            : 'Video consultation booked in ClearCaseIQ.',
          createVideoLink: true,
        })
        if (externalEvent?.meetingUrl) {
          meetingUrl = externalEvent.meetingUrl
          await prisma.appointment.update({
            where: { id: appointment.id },
            data: {
              meetingUrl,
              externalCalendarProvider: externalEvent.provider,
              externalCalendarEventId: externalEvent.externalEventId,
              externalCalendarSyncedAt: new Date(),
            },
          })
        }
      } catch (calendarError: any) {
        logger.warn('Calendar ensure-meeting-link failed', {
          calendarError: calendarError?.message,
          appointmentId: appointment.id,
          attorneyId: attorney.id,
        })
      }
    }

    if (!meetingUrl && !hostMeetingUrl) {
      return res.status(422).json({
        error: 'Could not create a meeting link. Connect Zoom or Google/Outlook calendar in Scheduling settings, then try again.',
      })
    }

    res.json({ meetingUrl, hostMeetingUrl })
  } catch (error: any) {
    logger.error('Failed to ensure meeting link', { error: error.message, appointmentId: req.params.appointmentId })
    res.status(500).json({ error: 'Failed to create meeting link' })
  }
})

// Start an ad-hoc video call on a case: an instant Zoom meeting on the
// attorney's own account, with the join link sent to the client. Attorney-only
// because the start link signs in as the Zoom host.
router.post('/leads/:leadId/video-call', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, String(req.params.leadId || ''))
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    if (!attorney) {
      return res.status(403).json({ error: 'Only attorneys can start a video call from their Zoom account.' })
    }
    const notAccepted = checkLeadIsAccepted(lead, 'starting a video call')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

    const connection = await getAttorneyZoomConnection(attorney.id)
    if (!connection || connection.syncStatus !== 'connected') {
      return res.status(409).json({ error: 'Connect your Zoom account first.', code: 'zoom_not_connected' })
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: {
        userId: true,
        facts: true,
        user: { select: { email: true, firstName: true } },
      },
    })
    let plaintiffEmail = assessment?.user?.email || null
    if (!plaintiffEmail && assessment?.facts) {
      try {
        const facts = typeof assessment.facts === 'string' ? JSON.parse(assessment.facts) : assessment.facts
        plaintiffEmail = (facts as any)?.plaintiffContext?.email || null
      } catch {}
    }

    const meeting = await createZoomMeeting({
      attorneyId: attorney.id,
      topic: `Video call with ${attorney.name || 'your attorney'}`,
      start: new Date(),
      durationMinutes: 30,
      instant: true,
      link: {
        kind: 'instant',
        assessmentId: lead.assessmentId,
        userId: assessment?.userId || null,
        createdByUserId: req.user?.id || null,
      },
    })
    if (!meeting) {
      return res.status(502).json({ error: 'Zoom could not create the meeting. Try reconnecting Zoom.' })
    }
    const record = await prisma.videoMeeting.findUnique({
      where: { externalMeetingId: meeting.meetingId },
      select: { id: true },
    })
    const embed = isZoomEmbedEnabled() && Boolean(record)
    // Clients with an account join inside the portal when embedding is on.
    const clientLink = embed && assessment?.userId ? webUrl(`/video/meeting/${record!.id}`) : meeting.joinUrl

    const attorneyName = attorney.name || 'Your attorney'
    const subject = `${attorneyName} started a video call`
    const body = `Hi${assessment?.user?.firstName ? ` ${assessment.user.firstName}` : ''},\n\n${attorneyName} started a video call about your case and is waiting for you.\n\nJoin: ${clientLink}\n\nClearCaseIQ`
    let notified = false

    if (assessment?.userId) {
      try {
        const room =
          (await prisma.chatRoom.findUnique({
            where: { userId_attorneyId: { userId: assessment.userId, attorneyId: attorney.id } },
            select: { id: true },
          })) ||
          (await prisma.chatRoom.create({
            data: { userId: assessment.userId, attorneyId: attorney.id, assessmentId: lead.assessmentId },
            select: { id: true },
          }))
        await prisma.message.create({
          data: {
            chatRoomId: room.id,
            senderId: attorney.id,
            senderType: 'attorney',
            content: `I started a video call. Join here: ${clientLink}`,
            messageType: 'text',
            metadata: JSON.stringify({ kind: 'video_call', videoMeetingId: record?.id || null, joinUrl: clientLink }),
          },
        })
        await prisma.chatRoom.update({ where: { id: room.id }, data: { lastMessageAt: new Date() } })
        notified = true
      } catch (chatErr: any) {
        logger.warn('Video call chat message failed', { error: chatErr?.message, leadId: lead.id })
      }
      await notifyPlaintiffInApp({
        userId: assessment.userId,
        recipientEmail: plaintiffEmail,
        attorneyId: attorney.id,
        assessmentId: lead.assessmentId,
        eventType: 'video_call_started',
        subject,
        body,
        link: embed && record ? `/video/meeting/${record.id}` : '/dashboard',
        payload: { leadId: lead.id, videoMeetingId: record?.id || null },
      }).catch(() => {})
    }
    if (plaintiffEmail) {
      await createNotification(plaintiffEmail, subject, body, { leadId: lead.id, assessmentId: lead.assessmentId }, {
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        attorneyId: attorney.id,
        userId: assessment?.userId || null,
        assessmentId: lead.assessmentId,
        role: 'plaintiff',
      })
      notified = true
    }

    await prisma.leadSubmission
      .update({ where: { id: lead.id }, data: { lastContactAt: new Date() } })
      .catch(() => {})

    res.status(201).json({
      videoMeetingId: record?.id || null,
      joinUrl: meeting.joinUrl,
      startUrl: meeting.startUrl,
      embed,
      clientNotified: notified,
    })
  } catch (error: any) {
    logger.error('Failed to start video call', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to start the video call' })
  }
})

// Register Expo push token for the signed-in attorney user (same User row as JWT).
router.post('/push/register', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const { expoPushToken, platform } = req.body || {}
    if (!expoPushToken || typeof expoPushToken !== 'string') {
      return res.status(400).json({ error: 'expoPushToken is required' })
    }
    await prisma.attorneyPushDevice.upsert({
      where: { expoPushToken },
      create: { userId, expoPushToken, platform: typeof platform === 'string' ? platform : null },
      update: { userId, platform: typeof platform === 'string' ? platform : null },
    })
    res.json({ ok: true })
  } catch (error: any) {
    const msg = error?.message || String(error)
    logger.error('Push register failed', { error: msg, code: error?.code })
    const missingTable =
      /attorney_push_devices|Unknown table|'attorney_push_devices'|doesn't exist|P2021/i.test(msg)
    res.status(500).json({
      error: 'Failed to register push token',
      code: missingTable ? 'MIGRATION_REQUIRED' : undefined,
      detail:
        missingTable
          ? 'Run DB migrations (attorney_push_devices). From repo: cd api && pnpm exec prisma migrate deploy'
          : process.env.NODE_ENV !== 'production'
            ? msg
            : undefined,
    })
  }
})

router.delete('/push/register', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const { expoPushToken } = req.body || {}
    if (!expoPushToken || typeof expoPushToken !== 'string') {
      return res.status(400).json({ error: 'expoPushToken is required' })
    }
    await prisma.attorneyPushDevice.deleteMany({
      where: { userId, expoPushToken },
    })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Push unregister failed', { error: error.message })
    res.status(500).json({ error: 'Failed to unregister push token' })
  }
})

// Open tasks across all leads the attorney can access (mobile Today / Overdue).
// Fees collected year-to-date for the signed-in attorney, with a per-case
// breakdown (sums BillingPayment.amount dated on/after Jan 1 of this year).
router.get('/fees/ytd', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const leadSelect = {
      id: true,
      assessmentId: true,
      assessment: {
        select: {
          claimType: true,
          caseName: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    } as const
    const assignedLeads = await prisma.leadSubmission.findMany({
      where: { assignedAttorneyId: attorney.id, routingLocked: true },
      select: leadSelect,
    })
    const introAssessments = await prisma.introduction.findMany({
      where: { attorneyId: attorney.id, status: { notIn: [...TERMINAL_INTRO_STATUSES] } },
      select: { assessmentId: true },
    })
    const introAssessIds = [...new Set(introAssessments.map((i) => i.assessmentId))]
    const introLeads =
      introAssessIds.length > 0
        ? await prisma.leadSubmission.findMany({
            where: { assessmentId: { in: introAssessIds } },
            select: leadSelect,
          })
        : []

    const byAssessment = new Map<
      string,
      { leadId: string; claimType?: string | null; clientName: string | null }
    >()
    const nameOf = (l: (typeof assignedLeads)[number]) =>
      l.assessment ? resolveCaseName(l.assessment, '') || null : null
    for (const l of assignedLeads) {
      byAssessment.set(l.assessmentId, { leadId: l.id, claimType: l.assessment?.claimType, clientName: nameOf(l) })
    }
    for (const l of introLeads) {
      if (!byAssessment.has(l.assessmentId)) {
        byAssessment.set(l.assessmentId, { leadId: l.id, claimType: l.assessment?.claimType, clientName: nameOf(l) })
      }
    }

    const assessmentIds = [...byAssessment.keys()]
    const year = new Date().getFullYear()
    if (assessmentIds.length === 0) {
      return res.json({ feesYtd: 0, year, cases: [] })
    }

    const startOfYear = new Date(year, 0, 1)
    const grouped = await prisma.billingPayment.groupBy({
      by: ['assessmentId'],
      where: { assessmentId: { in: assessmentIds }, receivedAt: { gte: startOfYear } },
      _sum: { amount: true },
    })

    let feesYtd = 0
    const cases = grouped
      .map((row) => {
        const amount = Number(row._sum.amount ?? 0)
        feesYtd += amount
        const meta = byAssessment.get(row.assessmentId)
        return {
          assessmentId: row.assessmentId,
          leadId: meta?.leadId ?? null,
          claimType: meta?.claimType ?? null,
          clientName: meta?.clientName ?? null,
          amount,
        }
      })
      .filter((c) => c.amount > 0)
      .sort((a, b) => b.amount - a.amount)

    res.json({ feesYtd, year, cases })
  } catch (error: any) {
    logger.error('Failed to compute fees YTD', { error: error?.message || String(error) })
    res.status(500).json({ error: 'Failed to compute fees YTD' })
  }
})

router.get('/tasks/summary', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    const myUserId: string | null = req.user?.id || null
    // Staff (paralegals, case managers) have no Attorney row but are handed
    // tasks too; they get just the tasks assigned to them on firm cases.
    let staffFirmId: string | null = null
    if (auth.error) {
      const member = myUserId
        ? await (prisma as any).firmMember.findFirst({
            where: { userId: myUserId, status: 'active' },
            select: { lawFirmId: true },
          })
        : null
      if (!member?.lawFirmId) return res.status(auth.error.status).json({ error: auth.error.message })
      staffFirmId = member.lawFirmId
    }
    const attorney = auth.error ? null : auth.attorney
    const lawFirmId: string | null = attorney?.lawFirmId || staffFirmId

    const taskSummaryLeadSelect = {
      id: true,
      assessmentId: true,
      assessment: {
        select: {
          claimType: true,
          caseName: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    } as const
    const assignedLeads = attorney
      ? await prisma.leadSubmission.findMany({
          where: { assignedAttorneyId: attorney.id, routingLocked: true },
          select: taskSummaryLeadSelect,
        })
      : []
    const introAssessments = attorney
      ? await prisma.introduction.findMany({
          where: { attorneyId: attorney.id, status: { notIn: [...TERMINAL_INTRO_STATUSES] } },
          select: { assessmentId: true },
        })
      : []
    const introAssessIds = [...new Set(introAssessments.map((i) => i.assessmentId))]
    const introLeads =
      introAssessIds.length > 0
        ? await prisma.leadSubmission.findMany({
            where: { assessmentId: { in: introAssessIds } },
            select: taskSummaryLeadSelect,
          })
        : []

    const byAssessment = new Map<
      string,
      { leadId: string; claimType?: string | null; caseName: string }
    >()
    for (const l of assignedLeads) {
      byAssessment.set(l.assessmentId, {
        leadId: l.id,
        claimType: l.assessment?.claimType,
        caseName: l.assessment ? resolveCaseName(l.assessment, 'Case') : 'Case',
      })
    }
    for (const l of introLeads) {
      if (!byAssessment.has(l.assessmentId)) {
        byAssessment.set(l.assessmentId, {
          leadId: l.id,
          claimType: l.assessment?.claimType,
          caseName: l.assessment ? resolveCaseName(l.assessment, 'Case') : 'Case',
        })
      }
    }

    // The caller's own caseload: every task on these cases is listed.
    const assessmentIds = [...byAssessment.keys()]

    // Tasks a colleague assigned to the caller on a case the caller doesn't
    // hold. Only those tasks are listed, never the rest of the case's work,
    // and only on cases the caller's firm holds.
    const sharedAssessmentIds: string[] = []
    if (myUserId && lawFirmId) {
      const handedToMe = await prisma.caseTask.findMany({
        where: {
          assignedUserId: myUserId,
          assessmentId: { notIn: assessmentIds },
          mergedIntoId: null,
          taskType: { not: 'time_entry' },
        },
        select: { assessmentId: true },
        distinct: ['assessmentId'],
        take: 200,
      })
      if (handedToMe.length > 0) {
        const firmLeads = await prisma.leadSubmission.findMany({
          where: {
            assessmentId: { in: handedToMe.map((t) => t.assessmentId) },
            OR: [
              { assignedAttorney: { lawFirmId } },
              { assessment: { lawFirmId } },
              { assessment: { introductions: { some: { attorney: { lawFirmId } } } } },
            ],
          },
          select: taskSummaryLeadSelect,
        })
        for (const l of firmLeads) {
          if (byAssessment.has(l.assessmentId)) continue
          byAssessment.set(l.assessmentId, {
            leadId: l.id,
            claimType: l.assessment?.claimType,
            caseName: l.assessment ? resolveCaseName(l.assessment, 'Case') : 'Case',
          })
          sharedAssessmentIds.push(l.assessmentId)
        }
      }
    }

    if (assessmentIds.length === 0 && sharedAssessmentIds.length === 0) {
      return res.json({ overdue: [], today: [], upcoming: [], noDueDate: [], recentlyCompleted: [] })
    }
    const taskScope = [
      ...(assessmentIds.length > 0 ? [{ assessmentId: { in: assessmentIds } }] : []),
      ...(sharedAssessmentIds.length > 0
        ? [{ assessmentId: { in: sharedAssessmentIds }, assignedUserId: myUserId }]
        : []),
    ]

    // Backfill workflow → CaseTask rows so the cross-case Tasks queue stays current.
    await Promise.all(
      assessmentIds.slice(0, 50).map((id) =>
        syncWorkflowStepTasks(id).catch((e: any) => {
          logger.warn('Workflow step → task sync failed on summary', {
            assessmentId: id,
            error: e?.message || String(e),
          })
        }),
      ),
    )

    const roleOnly = await prisma.caseTask
      .findMany({
        where: {
          assessmentId: { in: assessmentIds },
          mergedIntoId: null,
          status: { in: ['open', 'in_progress'] },
          assignedUserId: null,
        },
        select: { assessmentId: true },
        distinct: ['assessmentId'],
        take: 50,
      })
      .catch(() => [] as Array<{ assessmentId: string }>)
    for (const row of roleOnly) {
      await assignRoleOnlyTasks(row.assessmentId).catch((e: any) =>
        logger.warn('Assigning role-only tasks failed on summary', { assessmentId: row.assessmentId, error: e?.message }),
      )
    }

    const tasks = await prisma.caseTask.findMany({
      where: {
        OR: taskScope,
        taskType: { not: 'time_entry' },
        // Absorbed tasks are closed, so this queue already excludes them; the
        // filter is explicit so it survives any change to the status clause.
        mergedIntoId: null,
        NOT: { status: { in: ['completed', 'done', 'deleted'] } },
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
      take: 300,
    })

    // Recently completed tasks across the caseload — powers the "Recently
    // completed" toggle on the cross-case Tasks queue.
    const completedTasks = await prisma.caseTask.findMany({
      where: {
        OR: taskScope,
        taskType: { not: 'time_entry' },
        status: { in: ['completed', 'done'] },
      },
      orderBy: [{ completedAt: 'desc' }, { updatedAt: 'desc' }],
      take: 30,
    })

    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000)

    type TaskRow = {
      id: string
      title: string
      dueDate: string | null
      completedAt: string | null
      status: string
      reviewStatus: string | null
      priority: string
      taskType: string
      assessmentId: string
      leadId: string
      claimType: string | null | undefined
      /** Display caption for the case (case name → plaintiff → claim type). */
      caseName: string
      subtasks: TaskSubtask[]
    }

    const mapTask = (t: (typeof tasks)[0]): TaskRow | null => {
      const meta = byAssessment.get(t.assessmentId)
      if (!meta) return null
      return {
        id: t.id,
        title: t.title,
        dueDate: t.dueDate ? t.dueDate.toISOString() : null,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
        status: t.status,
        reviewStatus: (t as any).reviewStatus ?? null,
        priority: t.priority,
        taskType: t.taskType,
        assessmentId: t.assessmentId,
        leadId: meta.leadId,
        claimType: meta.claimType,
        caseName: meta.caseName,
        // Parsed here so clients without a task-detail screen (mobile) can still
        // show the checklist behind a grouped task.
        subtasks: parseSubtasks(t.subtasks),
      }
    }

    const overdue: TaskRow[] = []
    const today: TaskRow[] = []
    const upcoming: TaskRow[] = []
    const noDueDate: TaskRow[] = []

    for (const t of tasks) {
      const row = mapTask(t)
      if (!row) continue
      if (!t.dueDate) {
        noDueDate.push(row)
        continue
      }
      const d = t.dueDate.getTime()
      if (d < todayStart.getTime()) overdue.push(row)
      else if (d >= todayStart.getTime() && d < todayEnd.getTime()) today.push(row)
      else upcoming.push(row)
    }

    const recentlyCompleted = completedTasks
      .map(mapTask)
      .filter((r): r is TaskRow => r !== null)

    res.json({ overdue, today, upcoming, noDueDate, recentlyCompleted })
  } catch (error: any) {
    logger.error('Failed to load task summary', { error: error.message })
    res.status(500).json({ error: 'Failed to load tasks' })
  }
})

// ---- AI Case Manager -------------------------------------------------------
// The AI Case Manager works every retained case for the attorney: it runs the
// self-driving Case Coach loop (task generation, intelligent-question tasks,
// demand-ready detection) on a background sweep and on demand. These endpoints
// power the cross-case command center (a read-only overview + a manual "run").

/** Union of the attorney's caseload assessmentIds → { leadId, label metadata }. */
async function attorneyCaseloadByAssessment(attorneyId: string) {
  const select = {
    id: true,
    assessmentId: true,
    assessment: {
      select: {
        claimType: true,
        caseName: true,
        venueState: true,
        venueCounty: true,
        user: { select: { firstName: true, lastName: true } },
      },
    },
  } as const
  const assignedLeads = await prisma.leadSubmission.findMany({
    where: { assignedAttorneyId: attorneyId, routingLocked: true },
    select,
  })
  const introAssessments = await prisma.introduction.findMany({
    where: { attorneyId, status: { notIn: [...TERMINAL_INTRO_STATUSES] } },
    select: { assessmentId: true },
  })
  const introIds = [...new Set(introAssessments.map((i) => i.assessmentId))]
  const introLeads =
    introIds.length > 0
      ? await prisma.leadSubmission.findMany({ where: { assessmentId: { in: introIds } }, select })
      : []

  const byAssessment = new Map<
    string,
    { leadId: string; client: string; claimType: string | null; venue: string | null }
  >()
  const add = (l: (typeof assignedLeads)[number]) => {
    if (byAssessment.has(l.assessmentId)) return
    const venue = [l.assessment?.venueCounty, l.assessment?.venueState].filter(Boolean).join(', ')
    byAssessment.set(l.assessmentId, {
      leadId: l.id,
      client: l.assessment ? resolveCaseName(l.assessment, 'Client') : 'Client',
      claimType: l.assessment?.claimType ?? null,
      venue: venue || null,
    })
  }
  assignedLeads.forEach(add)
  introLeads.forEach(add)
  return byAssessment
}

router.get('/ai-case-manager/overview', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const byAssessment = await attorneyCaseloadByAssessment(attorney.id)
    const assessmentIds = [...byAssessment.keys()]
    const base = { gateEnabled: isReviewGateEnabled(), enabled: isAiCaseManagerEnabled() }
    if (assessmentIds.length === 0) {
      return res.json({ ...base, stats: { casesManaged: 0, pendingReview: 0, aiTasksOpen: 0, demandReady: 0 }, cases: [] })
    }

    const [tasks, demand] = await Promise.all([
      prisma.caseTask.findMany({
        where: { assessmentId: { in: assessmentIds }, taskType: { not: 'time_entry' }, status: { not: 'deleted' } },
        select: { assessmentId: true, taskType: true, status: true, reviewStatus: true, priority: true, title: true, createdAt: true },
      }),
      prisma.auditLog.findMany({
        where: { entityType: 'assessment', entityId: { in: assessmentIds }, action: 'case_demand_ready' },
        select: { entityId: true },
      }),
    ])
    const demandSet = new Set(demand.map((d) => d.entityId))

    const isOpen = (s: string) => s !== 'done' && s !== 'completed'
    const isAiType = (t: string) => t === 'coach' || t === 'question'
    const priorityRank = (p: string) => (p === 'high' || p === 'urgent' ? 0 : p === 'medium' ? 1 : 2)
    type TopAction = { title: string; priority: string; type: string } | null
    type Agg = { pendingReview: number; aiTasksOpen: number; openTasks: number; lastActivity: Date | null; top: TopAction }
    const agg = new Map<string, Agg>()
    for (const id of assessmentIds) agg.set(id, { pendingReview: 0, aiTasksOpen: 0, openTasks: 0, lastActivity: null, top: null })
    for (const t of tasks) {
      const a = agg.get(t.assessmentId)
      if (!a) continue
      if (t.reviewStatus === 'pending') a.pendingReview += 1
      if (isOpen(t.status)) {
        a.openTasks += 1
        if (isAiType(t.taskType)) {
          a.aiTasksOpen += 1
          // #1 next action = highest-priority open AI task; coach beats question
          // at equal priority (coach = strategic next move, question = info-gather).
          const better =
            !a.top ||
            priorityRank(t.priority) < priorityRank(a.top.priority) ||
            (priorityRank(t.priority) === priorityRank(a.top.priority) && t.taskType === 'coach' && a.top.type !== 'coach')
          if (better) a.top = { title: t.title, priority: t.priority, type: t.taskType }
        }
      }
      if (isAiType(t.taskType) && (!a.lastActivity || t.createdAt > a.lastActivity)) a.lastActivity = t.createdAt
    }

    const cases = assessmentIds
      .map((id) => {
        const meta = byAssessment.get(id)!
        const a = agg.get(id)!
        return {
          leadId: meta.leadId,
          assessmentId: id,
          client: meta.client,
          claimType: meta.claimType,
          venue: meta.venue,
          pendingReview: a.pendingReview,
          aiTasksOpen: a.aiTasksOpen,
          openTasks: a.openTasks,
          demandReady: demandSet.has(id),
          topAction: a.top,
          lastActivity: a.lastActivity ? a.lastActivity.toISOString() : null,
        }
      })
      // Cases needing attention first: pending review, then demand-ready, then AI activity.
      .sort(
        (x, y) =>
          y.pendingReview - x.pendingReview ||
          Number(y.demandReady) - Number(x.demandReady) ||
          y.aiTasksOpen - x.aiTasksOpen,
      )

    const stats = {
      casesManaged: assessmentIds.length,
      pendingReview: cases.reduce((n, c) => n + c.pendingReview, 0),
      aiTasksOpen: cases.reduce((n, c) => n + c.aiTasksOpen, 0),
      demandReady: cases.filter((c) => c.demandReady).length,
    }
    res.json({ ...base, stats, cases })
  } catch (error: any) {
    logger.error('Failed to load AI Case Manager overview', { error: error.message })
    res.status(500).json({ error: 'Failed to load AI Case Manager overview' })
  }
})

// Manually run the AI Case Manager across the attorney's whole caseload now.
router.post('/ai-case-manager/run', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const byAssessment = await attorneyCaseloadByAssessment(attorney.id)
    const assessmentIds = [...byAssessment.keys()]

    // Run in the background so the request returns immediately; sequential with a
    // small delay to bound load (mirrors the periodic sweep).
    void (async () => {
      for (const assessmentId of assessmentIds) {
        try {
          await syncCaseCoachTasks(assessmentId, { attorneyId: attorney.id, actor: req.user, trigger: 'manual' })
        } catch (e: any) {
          logger.warn('AI Case Manager manual run case failed', { assessmentId, error: e?.message })
        }
        await new Promise((r) => setTimeout(r, 50))
      }
      logger.info('AI Case Manager manual run completed', { attorneyId: attorney.id, count: assessmentIds.length })
    })()

    res.json({ ok: true, queued: assessmentIds.length })
  } catch (error: any) {
    logger.error('Failed to run AI Case Manager', { error: error.message })
    res.status(500).json({ error: 'Failed to run AI Case Manager' })
  }
})

// Approve every AI task pending review across the attorney's whole caseload.
router.post('/ai-case-manager/approve-all', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const byAssessment = await attorneyCaseloadByAssessment(attorney.id)
    const assessmentIds = [...byAssessment.keys()]
    if (assessmentIds.length === 0) return res.json({ ok: true, approved: 0 })

    const pending = await prisma.caseTask.findMany({
      where: { assessmentId: { in: assessmentIds }, reviewStatus: 'pending', status: { not: 'deleted' } },
      select: { id: true, assessmentId: true, assignedRole: true, assignedUserId: true, assignedTo: true, createdById: true, createdByName: true },
    })
    let approved = 0
    for (const task of pending) {
      await approvePendingTask(task, req.user).catch(() => undefined)
      approved += 1
    }
    if (approved > 0) {
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: attorney.id,
        action: 'task_review_approved_bulk',
        entityType: 'attorney',
        entityId: attorney.id,
        metadata: { approved, scope: 'caseload' },
      })
    }
    res.json({ ok: true, approved })
  } catch (error: any) {
    logger.error('Failed to approve all AI Case Manager tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to approve tasks' })
  }
})

// Cross-case deadlines radar: live-computed statute-of-limitations per case plus
// open, dated deadline tasks across the whole caseload. Powers the "Deadlines"
// left-nav page so an attorney can see filing-clock risk across their portfolio
// without opening each case.
router.get('/deadlines', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    // Cases in hand only: this view names the claimant, and an open offer (or the
    // assignment routing writes with it) is not yet a case the attorney holds.
    const assignedLeads = await prisma.leadSubmission.findMany({
      where: { assignedAttorneyId: attorney.id, routingLocked: true },
      select: { id: true, assessmentId: true },
    })
    const introAssessments = await prisma.introduction.findMany({
      where: { attorneyId: attorney.id, status: 'ACCEPTED' },
      select: { assessmentId: true },
    })
    const introAssessIds = [...new Set(introAssessments.map((i) => i.assessmentId))]
    const introLeads =
      introAssessIds.length > 0
        ? await prisma.leadSubmission.findMany({
            where: { assessmentId: { in: introAssessIds } },
            select: { id: true, assessmentId: true },
          })
        : []

    const leadByAssessment = new Map<string, string>()
    for (const l of assignedLeads) leadByAssessment.set(l.assessmentId, l.id)
    for (const l of introLeads) if (!leadByAssessment.has(l.assessmentId)) leadByAssessment.set(l.assessmentId, l.id)

    const assessmentIds = [...leadByAssessment.keys()]
    if (assessmentIds.length === 0) {
      return res.json({ items: [], caseCount: 0 })
    }

    const assessments = await prisma.assessment.findMany({
      where: { id: { in: assessmentIds } },
      select: {
        id: true,
        claimType: true,
        caseName: true,
        venueState: true,
        facts: true,
        user: { select: { firstName: true, lastName: true } },
      },
    })

    // Open, dated deadline tasks (excludes time entries + already-covered SOL
    // rows, since we compute the statute clock live below).
    const deadlineTasks = await prisma.caseTask.findMany({
      where: {
        assessmentId: { in: assessmentIds },
        dueDate: { not: null },
        taskType: { notIn: ['time_entry', 'statute'] },
        NOT: { status: { in: ['completed', 'done', 'deleted'] } },
      },
      orderBy: { dueDate: 'asc' },
      take: 500,
    })

    const now = Date.now()
    const dayMs = 1000 * 60 * 60 * 24
    type DeadlineItem = {
      id: string
      kind: 'sol' | 'task' | 'litigation'
      leadId: string
      clientName: string
      claimType: string | null
      title: string
      dueDate: string
      daysRemaining: number
      severity: 'expired' | 'critical' | 'warning' | 'safe'
      note?: string | null
      /** SOL rows only: why an attorney must verify the date. */
      verification?: LegalVerification
    }
    const items: DeadlineItem[] = []

    // Deadline rows are captions (they link into the case), so they show the
    // case name rather than strictly the client's name.
    const clientNameOf = (a?: (typeof assessments)[number] | null) =>
      a ? resolveCaseName(a, 'Unknown client') : 'Unknown client'

    const severityFor = (days: number): DeadlineItem['severity'] => {
      if (days < 0) return 'expired'
      const s = getSOLStatus(days)
      return s === 'critical' ? 'critical' : s === 'warning' ? 'warning' : 'safe'
    }

    const solEvents: SolEvent[] & Array<{ assessmentId: string }> = await (prisma as any).caseSolEvent
      .findMany({ where: { assessmentId: { in: assessmentIds } }, orderBy: { createdAt: 'asc' } })
      .catch(() => [])
    const solByAssessment = new Map<string, SolEvent[]>()
    for (const e of solEvents) solByAssessment.set(e.assessmentId, [...(solByAssessment.get(e.assessmentId) ?? []), e])

    for (const a of assessments) {
      const leadId = leadByAssessment.get(a.id)
      if (!leadId) continue
      const clientName = clientNameOf(a)
      let facts: any = {}
      try {
        facts = a.facts ? JSON.parse(a.facts) : {}
      } catch {
        facts = {}
      }
      if (a.claimType) {
        // Resolve through the canonical fact reader so the deadlines board agrees
        // with the routing gate and the SOL sweep. Hand-extracting fields here
        // read the claimant's DOB from the wrong key (`claimant` vs
        // `plaintiffContext`), which silently dropped minor tolling and produced
        // statute dates years too early — a malpractice risk (CP finding #5).
        const sol = deriveSOLStatusFromFacts({
          facts,
          claimType: a.claimType,
          venueState: a.venueState,
        })
        const entry = solDeadlineEntry(foldSolEvents(solByAssessment.get(a.id) ?? []), sol, new Date(now))
        if (entry) {
          items.push({
            id: `sol-${a.id}`,
            kind: 'sol',
            leadId,
            clientName,
            claimType: a.claimType,
            title: 'Statute of limitations',
            dueDate: entry.dueDate.toISOString(),
            daysRemaining: entry.daysRemaining,
            // A rules date that has passed is only 'expired' once every plausible reading has;
            // an attorney's own date means what it says.
            severity:
              !entry.attorneyDated && sol.status !== 'expired' && entry.daysRemaining < 0 ? 'critical' : severityFor(entry.daysRemaining),
            note: entry.note,
            verification: legalVerificationForCase({ facts, state: a.venueState, claimType: a.claimType }),
          })
        }
      }
    }

    for (const t of deadlineTasks) {
      const leadId = leadByAssessment.get(t.assessmentId)
      if (!leadId || !t.dueDate) continue
      const assessment = assessments.find((a) => a.id === t.assessmentId)
      const days = Math.ceil((t.dueDate.getTime() - now) / dayMs)
      // Litigation checklist items are court/procedural deadlines — the most
      // consequential kind — so tag them distinctly rather than as routine tasks.
      const kind = (t as any).milestoneType === 'litigation' ? 'litigation' : 'task'
      items.push({
        id: t.id,
        kind,
        leadId,
        clientName: clientNameOf(assessment),
        claimType: assessment?.claimType ?? null,
        title: t.title,
        dueDate: t.dueDate.toISOString(),
        daysRemaining: days,
        severity: severityFor(days),
        note: t.notes || null,
      })
    }

    items.sort((x, y) => x.daysRemaining - y.daysRemaining)

    res.json({ items, caseCount: assessmentIds.length })
  } catch (error: any) {
    logger.error('Failed to load deadlines', { error: error.message })
    res.status(500).json({ error: 'Failed to load deadlines' })
  }
})

// Universal search across the attorney's cases, contacts, and documents. Powers
// the workspace-wide command palette (⌘K) so the attorney can jump to anything
// without knowing which screen it lives on.
router.get('/search', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const q = String(req.query.q || '').trim().toLowerCase()
    if (q.length < 2) {
      return res.json({ query: q, cases: [], contacts: [], documents: [] })
    }
    const PER_GROUP = 8
    const humanize = (s?: string | null) =>
      (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    const fullName = (first?: string | null, last?: string | null) =>
      [first, last].filter(Boolean).join(' ').trim()
    const matches = (...fields: (string | null | undefined)[]) =>
      fields.some((f) => (f || '').toLowerCase().includes(q))

    // Leads power both the case results and the derived contacts (client +
    // adjusters), so we fetch them once. Locked only: routing assigns the lead
    // when it offers the case.
    const REVEALED = new Set(['contacted', 'consulted', 'retained'])
    const leads = await prisma.leadSubmission.findMany({
      where: { assignedAttorneyId: attorney.id, routingLocked: true },
      select: {
        id: true,
        status: true,
        assessment: {
          select: {
            claimType: true,
            caseName: true,
            venueCounty: true,
            venueState: true,
            user: { select: { firstName: true, lastName: true, email: true, phone: true } },
            insuranceDetails: {
              where: { archivedAt: null },
              select: {
                id: true,
                carrierName: true,
                adjusterName: true,
                adjusterEmail: true,
                adjusterPhone: true,
              },
            },
          },
        },
      },
      take: 500,
    })

    type Hit = { id: string; leadId: string; title: string; subtitle: string; href: string }

    // --- Cases ---
    const cases: Hit[] = []
    for (const lead of leads) {
      const a = lead.assessment
      if (!a) continue
      const client = fullName(a.user?.firstName, a.user?.lastName) || 'Client'
      const claim = humanize(a.claimType)
      const venue = [a.venueCounty, a.venueState].filter(Boolean).join(', ')
      // Match on the caption *and* the plaintiff name: an attorney who renamed a
      // case to "Rivera v. Delgado" still searches for it by the client's name.
      if (matches(a.caseName, client, claim, a.claimType, venue, lead.status)) {
        cases.push({
          id: lead.id,
          leadId: lead.id,
          title: resolveCaseName(a, 'Client'),
          // Keep the client's name visible when a caption replaced it in the title.
          subtitle: [a.caseName && client !== 'Client' ? client : null, claim, venue, humanize(lead.status)]
            .filter(Boolean)
            .join(' · '),
          href: `/attorney-dashboard/cases/${lead.id}/overview`,
        })
      }
    }

    // --- Contacts (manual + derived client/adjuster) ---
    const contacts: Hit[] = []
    const manualContacts = await prisma.caseContact.findMany({
      where: { attorneyId: attorney.id },
      select: {
        id: true,
        leadId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        companyName: true,
        title: true,
        contactType: true,
      },
      take: 500,
    })
    const seenContactKeys = new Set<string>()
    for (const c of manualContacts) {
      const name = fullName(c.firstName, c.lastName) || c.companyName || 'Contact'
      if (matches(name, c.email, c.phone, c.companyName, c.title, c.contactType)) {
        seenContactKeys.add(`${c.leadId}:${(c.email || '').toLowerCase()}`)
        contacts.push({
          id: c.id,
          leadId: c.leadId,
          title: name,
          subtitle: [humanize(c.title || c.contactType), c.companyName, c.email].filter(Boolean).join(' · '),
          href: `/attorney-dashboard/cases/${c.leadId}/overview`,
        })
      }
    }
    for (const lead of leads) {
      const a = lead.assessment
      if (!a) continue
      const u = a.user
      if (u && REVEALED.has((lead.status || '').toLowerCase())) {
        const name = fullName(u.firstName, u.lastName) || 'Client'
        const key = `${lead.id}:${(u.email || '').toLowerCase()}`
        if (!seenContactKeys.has(key) && matches(name, u.email, u.phone)) {
          seenContactKeys.add(key)
          contacts.push({
            id: `client_${lead.id}`,
            leadId: lead.id,
            title: name,
            subtitle: ['Client', u.email].filter(Boolean).join(' · '),
            href: `/attorney-dashboard/cases/${lead.id}/overview`,
          })
        }
      }
      for (const ins of a.insuranceDetails || []) {
        if (!ins.adjusterName && !ins.adjusterEmail) continue
        const key = `${lead.id}:${(ins.adjusterEmail || '').toLowerCase()}`
        if (!seenContactKeys.has(key) && matches(ins.adjusterName, ins.adjusterEmail, ins.adjusterPhone, ins.carrierName)) {
          seenContactKeys.add(key)
          contacts.push({
            id: `adjuster_${ins.id}`,
            leadId: lead.id,
            title: ins.adjusterName || 'Adjuster',
            subtitle: ['Adjuster', ins.carrierName, ins.adjusterEmail].filter(Boolean).join(' · '),
            href: `/attorney-dashboard/cases/${lead.id}/overview`,
          })
        }
      }
    }

    // --- Documents (requests + e-sign envelopes) ---
    const documents: Hit[] = []
    const [docRequests, envelopes] = await Promise.all([
      prisma.documentRequest.findMany({
        where: { attorneyId: attorney.id },
        select: {
          id: true,
          leadId: true,
          status: true,
          requestedDocs: true,
          recipientName: true,
          lead: { select: { assessment: { select: { user: { select: { firstName: true, lastName: true } } } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      prisma.documentEnvelope.findMany({
        where: { attorneyId: attorney.id },
        select: {
          id: true,
          leadId: true,
          title: true,
          documentType: true,
          status: true,
          signerName: true,
          lead: { select: { assessment: { select: { user: { select: { firstName: true, lastName: true } } } } } },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ])
    for (const r of docRequests) {
      let docs: string[] = []
      try {
        docs = JSON.parse(r.requestedDocs || '[]')
      } catch {
        docs = []
      }
      const client = fullName(r.lead?.assessment?.user?.firstName, r.lead?.assessment?.user?.lastName)
      const label = docs.map(humanize).join(', ') || 'Document request'
      if (matches(label, client, r.recipientName, r.status, ...docs)) {
        documents.push({
          id: r.id,
          leadId: r.leadId,
          title: label,
          subtitle: ['Request', client, humanize(r.status)].filter(Boolean).join(' · '),
          href: `/attorney-dashboard/cases/${r.leadId}/documents?view=requests`,
        })
      }
    }
    for (const e of envelopes) {
      const client = fullName(e.lead?.assessment?.user?.firstName, e.lead?.assessment?.user?.lastName)
      const label = e.title || humanize(e.documentType) || 'E-signature'
      if (matches(label, client, e.signerName, e.documentType, e.status)) {
        documents.push({
          id: e.id,
          leadId: e.leadId,
          title: label,
          subtitle: ['E-sign', client, humanize(e.status)].filter(Boolean).join(' · '),
          href: `/attorney-dashboard/cases/${e.leadId}/documents?view=signatures`,
        })
      }
    }

    res.json({
      query: q,
      cases: cases.slice(0, PER_GROUP),
      contacts: contacts.slice(0, PER_GROUP),
      documents: documents.slice(0, PER_GROUP),
      totals: { cases: cases.length, contacts: contacts.length, documents: documents.length },
    })
  } catch (error: any) {
    logger.error('Failed to run global search', { error: error.message })
    res.status(500).json({ error: 'Failed to run search' })
  }
})

// Pending document requests for this attorney (mobile status screen).
/**
 * Authorize access to one document request. Its creator always may; anyone
 * else needs access to its case (staff: `staffCan` for writes, case-team read
 * otherwise), so firm colleagues and staff see requests another member sent.
 */
async function authorizeDocumentRequest(
  req: any,
  requestId: string,
  staffCan?: CaseActionGroup,
): Promise<{ ok: true } | { error: { status: number; message: string } }> {
  const doc = await prisma.documentRequest.findUnique({
    where: { id: requestId },
    select: { attorneyId: true, leadId: true },
  })
  if (!doc) return { error: { status: 404, message: 'Document request not found' } }
  const own = req.user?.email
    ? await prisma.attorney.findFirst({ where: { email: req.user.email }, select: { id: true } })
    : null
  if (own && doc.attorneyId === own.id) return { ok: true }
  if (!doc.leadId) return { error: { status: 404, message: 'Document request not found' } }
  const auth = await getAuthorizedLead(req, doc.leadId, staffCan ? { staffCan } : { allowFirmMember: true })
  if (auth.error) {
    return { error: auth.error.status === 403 ? auth.error : { status: 404, message: 'Document request not found' } }
  }
  return { ok: true }
}

router.get('/document-requests', authMiddleware, async (req: any, res) => {
  try {
    // With ?leadId=, list that case's requests for anyone who can open the case
    // (including firm staff); without it, the attorney's own requests.
    const leadIdFilter = typeof req.query.leadId === 'string' && req.query.leadId ? req.query.leadId : null
    let where: any
    if (leadIdFilter) {
      const leadAuth = await getAuthorizedLead(req, leadIdFilter, { allowFirmMember: true })
      if (leadAuth.error) return res.status(leadAuth.error.status).json({ error: leadAuth.error.message })
      where = { leadId: leadIdFilter }
    } else {
      const auth = await getAttorneyFromReq(req)
      if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
      where = { attorneyId: auth.attorney.id }
    }

    const rows = await prisma.documentRequest.findMany({
      where,
      select: {
        id: true,
        leadId: true,
        status: true,
        requestedDocs: true,
        customMessage: true,
        uploadLink: true,
        targetType: true,
        recipientName: true,
        recipientRole: true,
        origin: true,
        attorneyViewedAt: true,
        lastNudgeAt: true,
        clientNotes: true,
        createdAt: true,
        lead: {
          select: {
            id: true,
            assessmentId: true,
            assessment: {
              select: {
                claimType: true,
                caseName: true,
                user: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
        _count: { select: { externalUploads: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })

    // Compute plaintiff-request status LIVE from uploaded evidence so the attorney's
    // "Request from client" list is correct even if the write-side sync never ran
    // (the persisted status could be a stale "pending") — CP-330.
    const plaintiffAssessmentIds = Array.from(
      new Set(
        rows
          .filter((r) => r.targetType !== 'opposing_party' && r.lead?.assessmentId)
          .map((r) => r.lead!.assessmentId as string),
      ),
    )
    const evidenceByAssessment = new Map<
      string,
      Array<{ id: string; category: string | null; subcategory: string | null; createdAt: Date; isVerified: boolean }>
    >()
    if (plaintiffAssessmentIds.length > 0) {
      const files = await prisma.evidenceFile.findMany({
        where: { assessmentId: { in: plaintiffAssessmentIds } },
        select: { id: true, assessmentId: true, category: true, subcategory: true, createdAt: true, isVerified: true },
      })
      for (const f of files) {
        if (!f.assessmentId) continue
        if (!evidenceByAssessment.has(f.assessmentId)) evidenceByAssessment.set(f.assessmentId, [])
        evidenceByAssessment.get(f.assessmentId)!.push({
          id: f.id,
          category: f.category,
          subcategory: f.subcategory,
          createdAt: f.createdAt,
          isVerified: f.isVerified,
        })
      }
    }
    const statusRank: Record<string, number> = { pending: 0, partial: 1, completed: 2 }

    const parsed = rows.map((r) => {
      let requested: string[] = []
      try {
        requested = JSON.parse(r.requestedDocs || '[]')
      } catch {
        requested = []
      }
      // Labels the case in the documents list, so it takes the caption.
      const clientName = r.lead?.assessment ? resolveCaseName(r.lead.assessment, '') || null : null

      // For plaintiff requests, surface the greater of persisted vs freshly-computed
      // status so a client's upload is reflected immediately (never regress).
      let status = r.status
      let uploadedCount = r._count?.externalUploads || 0
      let items: Array<ReturnType<typeof requestItemStages>[number] & { clientNote: string | null; clientNoteAt: string | null }> = []
      if (r.targetType !== 'opposing_party' && r.lead?.assessmentId) {
        const files = evidenceByAssessment.get(r.lead.assessmentId) || []
        const docs = parseRequestedDocs(r.requestedDocs)
        const live = computeRequestStatus(docs, files, r.createdAt)
        if (live && (statusRank[live] ?? 0) > (statusRank[r.status] ?? 0)) status = live
        uploadedCount = Math.max(uploadedCount, countUploadsForRequest(docs, files, r.createdAt))
        const clientNotes = parseClientNotes(r.clientNotes)
        items = requestItemStages(docs, files, r.createdAt).map((item) => ({
          ...item,
          clientNote: clientNotes[item.key]?.note ?? null,
          clientNoteAt: clientNotes[item.key]?.updatedAt || null,
        }))
      }

      return {
        id: r.id,
        leadId: r.leadId,
        status,
        requestedDocs: requested,
        customMessage: r.customMessage,
        uploadLink: r.uploadLink,
        targetType: r.targetType,
        recipientName: r.recipientName,
        recipientRole: r.recipientRole,
        origin: r.origin,
        uploadedCount,
        items,
        attorneyViewedAt: r.attorneyViewedAt,
        lastNudgeAt: r.lastNudgeAt,
        createdAt: r.createdAt,
        claimType: r.lead?.assessment?.claimType || null,
        clientName,
      }
    })

    res.json(parsed)
  } catch (error: any) {
    logger.error('Failed to list document requests', { error: error.message })
    res.status(500).json({ error: 'Failed to load document requests' })
  }
})

router.get('/document-envelopes', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const rows = await prisma.documentEnvelope.findMany({
      where: { attorneyId: attorney.id },
      select: {
        id: true,
        leadId: true,
        documentType: true,
        title: true,
        status: true,
        signerName: true,
        signerEmail: true,
        provider: true,
        signingUrl: true,
        auditTrailUrl: true,
        signedFilePath: true,
        sentAt: true,
        viewedAt: true,
        signedAt: true,
        declinedAt: true,
        clientSignedAt: true,
        expiresAt: true,
        createdAt: true,
        templateVersion: true,
        lead: {
          select: {
            id: true,
            assessment: {
              select: {
                claimType: true,
                caseName: true,
                user: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })

    const cciqIds = rows.filter((r) => r.provider === 'clearcaseiq_sign').map((r) => r.id)
    const signs =
      cciqIds.length > 0
        ? await prisma.signatureEnvelope.findMany({
            where: { documentEnvelopeId: { in: cciqIds } },
            select: {
              documentEnvelopeId: true,
              status: true,
              retainerAgreement: {
                select: {
                  id: true,
                  retainerStatus: true,
                  engagementConfirmedAt: true,
                },
              },
              recipients: {
                where: { status: 'DECLINED' },
                orderBy: { declinedAt: 'desc' },
                take: 1,
                select: { declineReason: true },
              },
            },
          })
        : []
    const signExtrasByDoc = new Map(
      signs
        .filter((s) => s.documentEnvelopeId)
        .map((s) => [
          s.documentEnvelopeId as string,
          {
            retainerAgreement: s.retainerAgreement
              ? {
                  id: s.retainerAgreement.id,
                  retainerStatus: s.retainerAgreement.retainerStatus,
                  engagementConfirmedAt: s.retainerAgreement.engagementConfirmedAt,
                  signStatus: s.status,
                }
              : null,
            declineReason: s.recipients[0]?.declineReason || null,
          },
        ]),
    )

    const parsed = rows.map((r) => {
      // Labels the case in the envelopes list, so it takes the caption. The
      // signer's own name stays on `signerName`.
      const clientName = r.lead?.assessment ? resolveCaseName(r.lead.assessment, '') || null : null
      const extras = signExtrasByDoc.get(r.id)
      return {
        id: r.id,
        leadId: r.leadId,
        documentType: r.documentType,
        title: r.title,
        status: r.status,
        signerName: r.signerName,
        signerEmail: r.signerEmail,
        provider: r.provider,
        signingUrl: r.signingUrl,
        auditTrailUrl: r.auditTrailUrl,
        hasSignedFile: Boolean(r.signedFilePath),
        sentAt: r.sentAt,
        viewedAt: r.viewedAt,
        signedAt: r.signedAt,
        declinedAt: r.declinedAt,
        clientSignedAt: r.clientSignedAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
        templateVersion: r.templateVersion,
        claimType: r.lead?.assessment?.claimType || null,
        clientName,
        retainerAgreement: extras?.retainerAgreement || null,
        declineReason: extras?.declineReason || null,
      }
    })

    res.json(parsed)
  } catch (error: any) {
    logger.error('Failed to list document envelopes', { error: error.message })
    res.status(500).json({ error: 'Failed to load document envelopes' })
  }
})

router.patch('/document-requests/:requestId/viewed', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { requestId } = req.params
    const updated = await prisma.documentRequest.updateMany({
      where: { id: requestId, attorneyId: auth.attorney.id },
      data: { attorneyViewedAt: new Date() },
    })
    if (updated.count === 0) return res.status(404).json({ error: 'Document request not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to mark document request viewed', { error: error.message })
    res.status(500).json({ error: 'Failed to update' })
  }
})

router.post('/document-requests/:requestId/nudge', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const { requestId } = req.params
    const authz = await authorizeDocumentRequest(req, requestId, 'request')
    if ('error' in authz) return res.status(authz.error.status).json({ error: authz.error.message })
    const doc = await prisma.documentRequest.findFirst({
      where: { id: requestId },
      select: {
        id: true,
        status: true,
        lastNudgeAt: true,
        uploadLink: true,
        leadId: true,
        targetType: true,
        recipientName: true,
        recipientEmail: true,
        secureToken: true,
        requestedDocs: true,
        attorney: { select: { name: true, email: true } },
        lead: {
          select: {
            assessmentId: true,
            assessment: {
              select: {
                facts: true,
                user: { select: { id: true, email: true, firstName: true, lastName: true } },
              },
            },
          },
        },
      },
    })
    if (!doc) return res.status(404).json({ error: 'Document request not found' })
    const sender = { name: doc.attorney?.name ?? null, email: doc.attorney?.email ?? null }
    if (doc.status === 'completed') {
      return res.status(400).json({ error: 'This request is already completed.' })
    }
    if (doc.lastNudgeAt) {
      const elapsed = Date.now() - doc.lastNudgeAt.getTime()
      if (elapsed < 24 * 60 * 60 * 1000) {
        return res.status(429).json({ error: 'You can send another reminder in 24 hours.' })
      }
    }

    // Opposing-party requests go to an external recipient with no platform account.
    if (doc.targetType === 'opposing_party') {
      if (req.body?.channel === 'text') {
        return res.status(400).json({ error: 'Requests to the other side can only be sent by email.' })
      }
      if (!doc.recipientEmail) {
        return res.status(400).json({ error: 'No email on file for this recipient.' })
      }
      const attorneyName = sender.name || 'the attorney'
      const subject = 'Reminder: documents requested for a claim'
      const message = `Hello ${doc.recipientName || 'there'},\n\nThis is a reminder from ${attorneyName} regarding the documents previously requested. You can upload them securely here:\n\n${doc.uploadLink}\n\nThank you,\nClearCaseIQ`
      await createNotification(doc.recipientEmail, subject, message, {
        leadId: doc.leadId,
        assessmentId: doc.lead?.assessmentId ?? undefined,
        documentRequestId: doc.id,
        targetType: 'opposing_party',
        uploadLink: doc.uploadLink,
        nudge: true,
      }, {
        replyTo: sender.email || null,
        fromName: sender.name || null,
      })
      await prisma.documentRequest.update({
        where: { id: doc.id },
        data: { lastNudgeAt: new Date() },
      })
      return res.json({ ok: true })
    }

    const assessment = doc.lead?.assessment
    if (req.body?.channel === 'text') {
      if (!doc.lead?.assessmentId) return res.status(400).json({ error: 'No client on this case.' })
      const labels = parseRequestedDocs(doc.requestedDocs).map(requestedDocLabel)
      const from = sender.name || 'Your attorney'
      const greeting = assessment?.user?.firstName ? `Hi ${assessment.user.firstName}` : 'Hi'
      const what = labels.length ? `: ${labels.join(', ')}` : ' your documents'
      const link = doc.secureToken ? claimantPortalUrl(doc.secureToken) : doc.uploadLink
      const texted = await textClient(
        doc.lead.assessmentId,
        `${from}: ${greeting}, a reminder to upload${what}. Open: ${link} (no login needed). Reply STOP to opt out.`,
      )
      if (!texted.ok) return res.status(texted.status).json({ error: texted.error })
      await prisma.documentRequest.update({ where: { id: doc.id }, data: { lastNudgeAt: new Date() } })
      return res.json({ ok: true, deliveredTo: texted.deliveredTo })
    }
    let plaintiffEmail = assessment?.user?.email
    if (!plaintiffEmail && assessment?.facts) {
      try {
        const facts = typeof assessment.facts === 'string' ? JSON.parse(assessment.facts) : assessment.facts
        plaintiffEmail = (facts as { plaintiffContext?: { email?: string } })?.plaintiffContext?.email
      } catch {
        /* ignore */
      }
    }
    if (!plaintiffEmail) {
      return res.status(400).json({ error: 'No email on file for this plaintiff.' })
    }

    const attorneyName = sender.name || 'Your attorney'
    const plaintiffName = assessment?.user?.firstName
      ? `${assessment.user.firstName} ${assessment.user.lastName || ''}`.trim()
      : 'there'
    const subject = 'Reminder: documents requested for your case'
    const message = `Hi ${plaintiffName},\n\nThis is a friendly reminder from ${attorneyName} to upload the documents we discussed. You can use your secure link:\n\n${doc.uploadLink}\n\nThank you,\nClearCaseIQ`

    await createNotification(plaintiffEmail, subject, message, {
      leadId: doc.leadId,
      assessmentId: doc.lead?.assessmentId ?? undefined,
      documentRequestId: doc.id,
      uploadLink: doc.uploadLink,
      nudge: true,
    }, {
      replyTo: sender.email || null,
      fromName: sender.name || null,
      userId: assessment?.user?.id ?? null,
      assessmentId: doc.lead?.assessmentId ?? null,
      role: 'plaintiff',
    })

    await prisma.documentRequest.update({
      where: { id: doc.id },
      data: { lastNudgeAt: new Date() },
    })

    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Document request nudge failed', { error: error.message })
    res.status(500).json({ error: 'Failed to send reminder' })
  }
})

// Get lead quality details for a specific lead
router.get('/leads/:leadId/quality', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const attorneyId = auth.attorney.id

    const lead = await prisma.leadSubmission.findFirst({
      where: {
        id: leadId,
        OR: leadAccessOr(attorneyId)
      },
      select: {
        id: true,
        assessmentId: true,
        status: true,
        submittedAt: true,
        updatedAt: true,
        lastContactAt: true,
        liabilityScore: true,
        causationScore: true,
        damagesScore: true,
        viabilityScore: true,
        isExclusive: true,
        sourceType: true,
        sourceDetails: true,
        hotnessLevel: true,
        evidenceChecklist: true,
        assessment: {
          select: {
            id: true,
            userId: true,
            claimType: true,
            venueState: true,
            venueCounty: true,
            facts: true,
            files: {
              select: {
                originalName: true,
                mimetype: true,
                createdAt: true,
              },
            },
          },
        },
        conflictChecks: {
          where: { attorneyId },
          select: {
            id: true,
            attorneyId: true,
            leadId: true,
            conflictType: true,
            conflictDetails: true,
            riskLevel: true,
            isResolved: true,
            resolutionNotes: true,
            resolvedAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        qualityReports: {
          select: {
            id: true,
            leadId: true,
            overallQuality: true,
            qualityScore: true,
            issues: true,
            isSpam: true,
            isDuplicate: true,
            reportedBy: true,
            reportReason: true,
            status: true,
            resolution: true,
            creditIssued: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    })

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' })
    }

    // Parse evidence checklist
    const evidenceChecklist = lead.evidenceChecklist ? JSON.parse(lead.evidenceChecklist) : {
      required: [
        { name: 'Police Report', uploaded: false, critical: true },
        { name: 'Medical Records', uploaded: false, critical: true },
        { name: 'Insurance Information', uploaded: false, critical: false },
        { name: 'Witness Statements', uploaded: false, critical: false }
      ],
      uploaded: lead.assessment.files.map(file => ({
        name: file.originalName,
        type: file.mimetype,
        uploadedAt: file.createdAt
      }))
    }

    // Calculate lead hotness
    const hoursSinceSubmission = Math.floor((Date.now() - lead.submittedAt.getTime()) / (1000 * 60 * 60))
    let hotnessLevel = 'cold'
    if (hoursSinceSubmission < 2) hotnessLevel = 'hot'
    else if (hoursSinceSubmission < 24) hotnessLevel = 'warm'

    // Get SOL information
    const facts = lead.assessment.facts ? JSON.parse(lead.assessment.facts) : {}
    const sol = deriveSOLStatusFromFacts({
      facts,
      claimType: lead.assessment.claimType,
      venueState: lead.assessment.venueState,
      venueCounty: lead.assessment.venueCounty,
    })

    const revealIdentity =
      CONTACT_REVEALED_STATUSES.has(lead.status) &&
      !(await getAuthorizedLead(req, leadId, { allowFirmMember: true, caseInHand: true })).error
    if (!revealIdentity) {
      evidenceChecklist.uploaded = (evidenceChecklist.uploaded || []).map((file: any) => ({
        ...file,
        name: offerFileLabel({ originalName: file.name, category: file.category }),
      }))
    }
    // The claimant's account id is read only to decide medical sharing; it is not sent.
    const { userId: claimantUserId, ...assessmentForResponse } = lead.assessment
    const underwritingInput = await loadUnderwritingInput(lead.assessment.id)
    const { canShareMedicalData } = buildMedicalSharingStatus({ userId: claimantUserId, facts })
    const indicators = underwritingInput
      ? buildCaseIndicators(underwritingInput, { medicalShareable: canShareMedicalData })
      : []

    res.json({
      lead: {
        ...lead,
        assessment: revealIdentity ? assessmentForResponse : deidentifyAssessmentForOffer(assessmentForResponse),
      },
      qualityDetails: {
        // Still sent for older mobile builds; current clients show `indicators` instead.
        viabilityBreakdown: {
          liability: lead.liabilityScore,
          causation: lead.causationScore,
          damages: lead.damagesScore,
          overall: lead.viabilityScore
        },
        indicators,
        evidenceChecklist,
        exclusivity: {
          isExclusive: lead.isExclusive,
          sourceType: lead.sourceType,
          sourceDetails: lead.sourceDetails ? JSON.parse(lead.sourceDetails) : null
        },
        hotness: {
          level: hotnessLevel,
          hoursSinceSubmission,
          lastContact: lead.lastContactAt
        },
        sol: {
          status: sol.status,
          expiresAt: sol.expiresAt?.toISOString() ?? null,
          daysUntilExpiration: sol.daysRemaining ?? null,
          isUrgent: sol.daysRemaining !== undefined && sol.daysRemaining < 90,
          incidentDate: facts.incident?.date ?? null,
          review: sol.review,
          verification: legalVerificationForCase({
            facts,
            state: lead.assessment.venueState,
            claimType: lead.assessment.claimType,
          })
        },
        conflicts: lead.conflictChecks,
        qualityReports: lead.qualityReports
      }
    })
  } catch (error: any) {
    logger.error('Failed to get lead quality details', { error: error.message })
    res.status(500).json({ error: 'Failed to get lead quality details' })
  }
})

// Update lead filters and preferences
router.put('/settings', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = req.user.id
    const { leadFilters, exclusivitySettings, pricingModel } = req.body

    const dashboard = await prisma.attorneyDashboard.upsert({
      where: { attorneyId },
      update: {
        leadFilters: leadFilters ? JSON.stringify(leadFilters) : undefined,
        exclusivitySettings: exclusivitySettings ? JSON.stringify(exclusivitySettings) : undefined,
        pricingModel
      },
      create: {
        attorneyId,
        leadFilters: leadFilters ? JSON.stringify(leadFilters) : null,
        exclusivitySettings: exclusivitySettings ? JSON.stringify(exclusivitySettings) : null,
        pricingModel: pricingModel || 'per_lead'
      }
    })

    res.json(dashboard)
  } catch (error: any) {
    logger.error('Failed to update attorney settings', { error: error.message })
    res.status(500).json({ error: 'Failed to update settings' })
  }
})

// Get filtered leads based on attorney preferences
router.get('/leads/filtered', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const attorneyId = auth.attorney.id
    const firmVisibility = auth.firm ?? { lawFirmId: null, canViewAllCases: false }
    const { 
      caseType, 
      venueState, 
      venueCounty, 
      status,
      minDamages, 
      maxDamages, 
      language, 
      sourceType,
      hotnessLevel,
      isExclusive,
      engagedOnly,
      page = 1,
      limit = 20
    } = req.query

    // An explicit `status` filter takes precedence over `engagedOnly` below, so
    // the narrower visibility only applies when `engagedOnly` is actually in
    // force.
    const engagedCaseloadOnly = engagedOnly === 'true' && !status

    // Build query filters. Firm admins see cases routed to any firm attorney (CP-299).
    const whereClause: any = {
      OR: engagedCaseloadOnly
        ? buildEngagedLeadVisibilityOr(attorneyId, firmVisibility)
        : buildLeadVisibilityOr(attorneyId, firmVisibility)
    }

    if (caseType) whereClause.assessment = { claimType: caseType }
    if (venueState) {
      whereClause.assessment = {
        ...whereClause.assessment,
        venueState
      }
    }
    if (venueCounty) {
      whereClause.assessment = {
        ...whereClause.assessment,
        venueCounty
      }
    }
    if (hotnessLevel) whereClause.hotnessLevel = hotnessLevel
    if (isExclusive !== undefined) whereClause.isExclusive = isExclusive === 'true'
    if (sourceType) whereClause.sourceType = sourceType
    if (status) {
      const requestedStatuses = String(status)
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
      const activeAttorneyStatuses = ['accepted', 'contacted', 'consulted', 'retained']
      const statusValues = requestedStatuses.includes('accepted')
        ? Array.from(new Set([...requestedStatuses, ...activeAttorneyStatuses]))
        : requestedStatuses
      if (statusValues.length === 1) whereClause.status = statusValues[0]
      else if (statusValues.length > 1) whereClause.status = { in: statusValues }
    } else if (engagedCaseloadOnly) {
      // Case pickers for scheduling, messaging and documents must only offer
      // cases the attorney has actually taken. They used to request every lead
      // and filter in the client, so an offered-but-unaccepted case could still
      // be selected (CP-426). The status filter pairs with the narrowed
      // visibility clause above — status alone let another attorney's engaged
      // case through (CP-481).
      whereClause.status = { in: [...ENGAGED_LEAD_STATUSES] }
    }

    const leads = await prisma.leadSubmission.findMany({
      where: whereClause,
      select: {
        id: true,
        assessmentId: true,
        assignedAttorneyId: true,
        assignmentType: true,
        status: true,
        submittedAt: true,
        updatedAt: true,
        lastContactAt: true,
        hotnessLevel: true,
        liabilityScore: true,
        causationScore: true,
        damagesScore: true,
        viabilityScore: true,
        isExclusive: true,
        sourceType: true,
        sourceDetails: true,
        evidenceChecklist: true,
        assessment: {
          select: {
            id: true,
            claimType: true,
            venueState: true,
            venueCounty: true,
            facts: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
              },
            },
            files: {
              select: {
                originalName: true,
                mimetype: true,
                createdAt: true,
              },
            },
          },
        },
        assignedAttorney: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
      orderBy: [
        { hotnessLevel: 'desc' },
        { viabilityScore: 'desc' },
        { submittedAt: 'desc' }
      ],
      skip: (parseInt(page as string) - 1) * parseInt(limit as string),
      take: parseInt(limit as string)
    })

    const inHand = await leadIdsInHand(attorneyId, firmVisibility, leads.map((lead) => lead.id))

    // Filter by damages if specified (this would require additional assessment parsing)
    let filteredLeads = leads
    if (minDamages || maxDamages) {
      filteredLeads = leads.filter(lead => {
        const facts = JSON.parse(lead.assessment.facts)
        const medicalBills = facts.medicalBills || 0
        const lostWages = facts.lostWages || 0
        const totalDamages = medicalBills + lostWages

        if (minDamages && totalDamages < parseFloat(minDamages as string)) return false
        if (maxDamages && totalDamages > parseFloat(maxDamages as string)) return false
        return true
      })
    }

    res.json({
      leads: filteredLeads.map((lead) => {
        if (!lead.assessment || (inHand.has(lead.id) && CONTACT_REVEALED_STATUSES.has(lead.status))) return lead
        return { ...lead, assessment: deidentifyAssessmentForOffer(lead.assessment) }
      }),
      totalCount: filteredLeads.length,
      page: parseInt(page as string),
      limit: parseInt(limit as string)
    })
  } catch (error: any) {
    logger.error('Failed to get filtered leads', { error: error.message })
    res.status(500).json({ error: 'Failed to get filtered leads' })
  }
})

// Firm-level case reassignment: firm admin can reassign a case to another
// attorney within the same firm.
router.post('/leads/:leadId/reassign', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { targetAttorneyId } = req.body
    if (!targetAttorneyId) {
      return res.status(400).json({ error: 'targetAttorneyId is required' })
    }
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (!auth) return res.status(403).json({ error: 'Not authorized' })

    // Determine the caller's firm — could be an attorney or a staff member
    const callerFirmId = auth.attorney?.lawFirmId || (auth as any).firmMember?.lawFirmId
    const callerName = auth.attorney?.name || (auth as any).firmMember?.title || 'A team member'
    const callerId = auth.attorney?.id || (auth as any).firmMember?.id
    const REASSIGN_ROLES = ['firm_admin', 'case_manager']

    if (!callerFirmId) {
      return res.status(403).json({ error: 'Only firm members can reassign cases' })
    }

    // Non-attorney staff must have a reassign-capable role
    if (!auth.attorney && (auth as any).firmMember) {
      const memberRole = (auth as any).firmMember.role || ''
      if (!REASSIGN_ROLES.includes(memberRole)) {
        return res.status(403).json({ error: 'Your role does not have permission to reassign cases' })
      }
    }

    const targetAttorney = await prisma.attorney.findUnique({
      where: { id: targetAttorneyId },
      select: { id: true, name: true, lawFirmId: true, isActive: true },
    })
    if (!targetAttorney || !targetAttorney.isActive) {
      return res.status(404).json({ error: 'Target attorney not found or inactive' })
    }
    if (targetAttorney.lawFirmId !== callerFirmId) {
      return res.status(403).json({ error: 'Target attorney must be in the same firm' })
    }

    await prisma.leadSubmission.update({
      where: { id: leadId },
      data: { assignedAttorneyId: targetAttorneyId },
    })

    const lead = await prisma.leadSubmission.findUnique({
      where: { id: leadId },
      select: { assessmentId: true },
    })
    if (lead?.assessmentId) {
      void recordCaseChange({
        assessmentId: lead.assessmentId,
        source: 'attorney',
        action: 'assigned',
        entityType: 'assessment',
        entityId: lead.assessmentId,
        summary: `Case assigned to ${targetAttorney.name}`,
        actor: { type: 'user', id: callerId ?? null, label: callerName ?? null },
      })
      const { createNotificationEvent } = await import('../lib/platform-notifications')
      await createNotificationEvent({
        userId: undefined,
        attorneyId: targetAttorneyId,
        assessmentId: lead.assessmentId,
        role: 'attorney',
        channel: 'in_app',
        eventType: 'attorney.case_reassigned',
        subject: 'A case has been assigned to you',
        body: `${callerName} assigned you a new case. Please review it in your Active Cases.`,
        recipient: undefined,
        payload: { leadId, reassignedBy: callerId },
      }).catch(() => {})
    }

    logger.info('Case reassigned within firm', {
      leadId,
      fromId: callerId,
      toAttorneyId: targetAttorneyId,
      lawFirmId: callerFirmId,
    })

    return res.json({ ok: true, assignedAttorneyId: targetAttorneyId, assignedAttorneyName: targetAttorney.name })
  } catch (err: any) {
    logger.error('Case reassignment failed', { error: err.message })
    return res.status(500).json({ error: 'Failed to reassign case' })
  }
})

// Lead contact and booking endpoints

// Create a contact attempt
router.post('/leads/:leadId/contact', authMiddleware, firmGate('message'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { contactType, contactMethod, scheduledAt, notes } = req.body

    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const attorney = auth.attorney
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const attorneyId = attorney.id

    const contact = await prisma.leadContact.create({
      data: {
        leadId,
        attorneyId,
        contactType,
        contactMethod,
        scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
        notes
      }
    })

    await prisma.leadSubmission.update({
      where: { id: leadId },
      data: {
        lastContactAt: new Date(),
        status: advanceLeadStatus(auth.lead.status, contactType === 'consult' ? 'consulted' : 'contacted')
      }
    })

    // Send in-app message + notification to plaintiff for document_request, consult, sms, or email (messages)
    const notifyContactTypes = ['document_request', 'consult', 'sms', 'email']
    if (notifyContactTypes.includes(contactType)) {
      const lead = await prisma.leadSubmission.findUnique({
        where: { id: leadId },
        select: {
          assessmentId: true,
          assessment: {
            select: {
              userId: true,
              facts: true,
              user: { select: { id: true, email: true, firstName: true, lastName: true } },
            },
          },
        },
      })
      let plaintiffEmail = lead?.assessment?.user?.email
      if (!plaintiffEmail && lead?.assessment?.facts) {
        try {
          const facts = typeof lead.assessment.facts === 'string' ? JSON.parse(lead.assessment.facts) : lead.assessment.facts
          plaintiffEmail = (facts.plaintiffContext as any)?.email
        } catch {}
      }
      const plaintiffUserId = lead?.assessment?.userId ?? lead?.assessment?.user?.id
      const leadAssessmentId = lead?.assessmentId ?? null
      const attorneyName = attorney.name || 'Your attorney'
      const plaintiffName = lead?.assessment?.user?.firstName
        ? `${lead.assessment.user.firstName} ${lead.assessment.user.lastName || ''}`.trim()
        : 'there'

      // In-app ChatRoom message (stays in platform)
      if (plaintiffUserId && (contactType === 'sms' || contactType === 'email')) {
        try {
          let chatRoom = await prisma.chatRoom.findUnique({
            where: {
              userId_attorneyId: { userId: plaintiffUserId, attorneyId }
            },
            select: { id: true },
          })
          if (!chatRoom) {
            chatRoom = await prisma.chatRoom.create({
              data: {
                userId: plaintiffUserId,
                attorneyId,
                assessmentId: leadAssessmentId
              }
            })
          }
          const messageContent = notes || 'Your attorney sent you a message.'
          await prisma.message.create({
            data: {
              chatRoomId: chatRoom.id,
              senderId: attorney.id,
              senderType: 'attorney',
              content: messageContent,
              messageType: 'text'
            }
          })
          await prisma.chatRoom.update({
            where: { id: chatRoom.id },
            data: { lastMessageAt: new Date() }
          })
        } catch (chatErr: any) {
          logger.error('Failed to create in-app chat message', { error: chatErr.message })
        }
      }
      // Document/consult: also add to chat room so plaintiff sees in-app
      if (plaintiffUserId && (contactType === 'document_request' || contactType === 'consult')) {
        try {
          let chatRoom = await prisma.chatRoom.findUnique({
            where: {
              userId_attorneyId: { userId: plaintiffUserId, attorneyId }
            },
            select: { id: true },
          })
          if (!chatRoom) {
            chatRoom = await prisma.chatRoom.create({
              data: {
                userId: plaintiffUserId,
                attorneyId,
                assessmentId: leadAssessmentId
              }
            })
          }
          const msg = contactType === 'document_request'
            ? `${attorneyName} has requested that you upload additional documents for your case.`
            : `${attorneyName} would like to schedule a consultation with you.`
          await prisma.message.create({
            data: {
              chatRoomId: chatRoom.id,
              senderId: attorney.id,
              senderType: 'attorney',
              content: msg,
              messageType: 'text'
            }
          })
          await prisma.chatRoom.update({
            where: { id: chatRoom.id },
            data: { lastMessageAt: new Date() }
          })
        } catch (chatErr: any) {
          logger.error('Failed to create in-app chat message', { error: chatErr.message })
        }
      }

      // Notification (for email alerts - kept for backwards compat)
      if (plaintiffEmail) {
        let subject: string
        let message: string
        if (contactType === 'document_request') {
          subject = 'Document Request from Your Attorney'
          message = `Hi ${plaintiffName},\n\n${attorneyName} has requested that you upload additional documents for your case. Please log in to your account to view the request and upload the requested documents.\n\nBest regards,\nClearCaseIQ`
        } else if (contactType === 'consult') {
          subject = 'Consultation Scheduling Request from Your Attorney'
          message = `Hi ${plaintiffName},\n\n${attorneyName} would like to schedule a consultation with you. Please log in to your account to view the request and select an available time.\n\nBest regards,\nClearCaseIQ`
        } else {
          subject = `Message from ${attorneyName}`
          message = notes
            ? `Hi ${plaintiffName},\n\n${attorneyName} sent you a message:\n\n${notes}\n\nBest regards,\nClearCaseIQ`
            : `Hi ${plaintiffName},\n\n${attorneyName} sent you a message. Please log in to your dashboard to view it.\n\nBest regards,\nClearCaseIQ`
        }
        await createNotification(plaintiffEmail, subject, message, {
          leadId,
          assessmentId: leadAssessmentId,
          contactType,
          contactId: contact.id
        }, {
          replyTo: attorney.email || null,
          fromName: attorney.name || null,
          attorneyId,
          userId: plaintiffUserId || null,
          assessmentId: leadAssessmentId,
          role: 'plaintiff',
        })
        // Plaintiff bell only lists `plaintiff.*` notification types. Email
        // delivery above uses `direct_notification` / `email`, which never
        // surfaces in that feed — so consult requests looked like "no notify".
        if (plaintiffUserId && (contactType === 'consult' || contactType === 'document_request')) {
          await notifyPlaintiffInApp({
            userId: plaintiffUserId,
            recipientEmail: plaintiffEmail,
            attorneyId,
            assessmentId: leadAssessmentId,
            eventType: contactType === 'consult' ? 'consult_requested' : 'doc_requested',
            subject,
            body: message,
            link: '/dashboard',
            payload: { leadId, contactId: contact.id, contactType },
          }).catch(() => {})
        }
      }
    }

    res.json(contact)
  } catch (error: any) {
    logger.error('Failed to create contact attempt', { error: error.message })
    res.status(500).json({ error: 'Failed to create contact attempt' })
  }
})

// Create document request (structured workflow)
router.post('/leads/:leadId/document-request', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { requestedDocs = [], customMessage, sendUploadLinkOnly } = req.body

    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const notAccepted = checkLeadIsAccepted(lead, 'requesting documents from the plaintiff')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

    const attorney = await resolveActingAttorney(auth)
    if (!attorney) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

    const result = await createAndNotifyPlaintiffDocumentRequest({
      leadId,
      assessmentId: lead.assessmentId,
      attorney,
      requestedDocs: Array.isArray(requestedDocs) ? requestedDocs : [],
      customMessage: customMessage || null,
      sendUploadLinkOnly: Boolean(sendUploadLinkOnly),
    })

    if (!result.created && !sendUploadLinkOnly) {
      return res.status(409).json({
        error:
          result.alreadyRequested.length === 1
            ? `${result.alreadyRequested[0]} is already in an open request. Nudge the client instead of requesting it again.`
            : 'Those documents are already in an open request. Nudge the client instead of requesting them again.',
        alreadyRequested: result.alreadyRequested,
      })
    }

    res.json(result.docRequest)
  } catch (error: any) {
    logger.error('Failed to create document request', { error: error.message })
    res.status(500).json({ error: 'Failed to create document request' })
  }
})

// Correct the claimant's contact details from the case file.
//
// Until this existed the firm had nowhere to act on "my number changed": the
// claimant could edit their own user row, but the SMS layer reads the intake
// copy in `Assessment.facts`, which froze at submission. Both copies move here.
router.get('/leads/:leadId/client-contact', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, caseInHand: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const contact = await readClaimantContact(auth.lead.assessmentId)
    if (!contact) return res.status(404).json({ error: 'Case not found' })
    res.json(contact)
  } catch (error: any) {
    logger.error('Failed to read client contact', { error: error.message })
    res.status(500).json({ error: 'Failed to read client contact' })
  }
})

router.patch('/leads/:leadId/client-contact', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, {
      allowFirmMember: true,
      firmMemberWrite: true,
    })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    // Picked out by name rather than forwarded wholesale, so a stray body key
    // cannot reach the update. Keep in step with `ClaimantContactPatch`: a field
    // missing here is dropped in silence, which is how the mailing address went
    // unsaved from this screen while the admin one worked.
    const { firstName, lastName, email, phone, addressLine1, addressLine2, city, state, postalCode } = req.body || {}
    const patch = { firstName, lastName, email, phone, addressLine1, addressLine2, city, state, postalCode }
    const result = await updateClaimantContact({
      assessmentId: auth.lead.assessmentId,
      patch,
      audit: {
        source: 'attorney',
        actor: {
          type: 'user',
          id: req.user?.id ?? null,
          label: req.user?.email ?? null,
        },
      },
    })
    if (!result.ok) return res.status(result.status).json({ error: result.message })

    logger.info('Client contact updated by firm', {
      leadId: req.params.leadId,
      actorUserId: req.user?.id,
      fields: Object.keys(patch).filter((k) => (req.body || {})[k] !== undefined),
    })

    res.json({
      contact: result.contact,
      loginEmailUnchanged: result.loginEmailUnchanged,
    })
  } catch (error: any) {
    logger.error('Failed to update client contact', { error: error.message })
    res.status(500).json({ error: 'Failed to update client contact' })
  }
})

// Whether the claimant is on the platform, and inviting them if not.
router.get('/leads/:leadId/client-invite', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const contact = await readClaimantContact(auth.lead.assessmentId)
    const status = await getClaimantPortalStatus(auth.lead.assessmentId, contact?.email)
    if (!status) return res.status(404).json({ error: 'Case not found' })
    res.json(status)
  } catch (error: any) {
    logger.error('Failed to read client invite status', { error: error.message })
    res.status(500).json({ error: 'Failed to read client invite status' })
  }
})

const CLIENT_INVITE_SKIP_MESSAGES: Record<string, { status: number; message: string }> = {
  no_email: { status: 422, message: 'Add the client’s email address first.' },
  already_claimed: { status: 409, message: 'The client already has access to this case.' },
  account_exists: { status: 409, message: 'That email belongs to a non-client account, so the case cannot be linked to it.' },
  recently_invited: { status: 429, message: 'An invite was sent in the last 24 hours. Try again later.' },
  invite_limit: { status: 429, message: 'This client has already been invited the maximum number of times.' },
  delivery_failed: { status: 502, message: 'The invite email could not be sent. Please try again in a few minutes.' },
}

router.post('/leads/:leadId/client-invite', authMiddleware, firmGate('message'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const assessmentId = auth.lead.assessmentId
    const contact = await readClaimantContact(assessmentId)
    const attorney = auth.lead.assignedAttorneyId
      ? await prisma.attorney.findUnique({
          where: { id: auth.lead.assignedAttorneyId },
          select: { name: true, email: true, lawFirmId: true },
        })
      : null

    const result = await sendClaimantInviteFromCase({
      assessmentId,
      email: contact?.email,
      firstName: contact?.firstName,
      attorneyName: attorney?.name,
      attorneyEmail: attorney?.email,
      firmName: await firmNameFor(attorney?.lawFirmId),
    })
    if (!result.sent) {
      const skip = CLIENT_INVITE_SKIP_MESSAGES[result.skipped || ''] || { status: 500, message: 'Could not send the invite.' }
      return res.status(skip.status).json({ error: skip.message, code: result.skipped })
    }

    recordAttorneyActivity({
      ...leadActivityBase(req, auth, req.params.leadId),
      action: 'client_invited',
      entityType: 'case',
      entityId: assessmentId,
    })
    res.json(await getClaimantPortalStatus(assessmentId, contact?.email))
  } catch (error: any) {
    logger.error('Failed to send client invite', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Could not send the invite.' })
  }
})

const DOCUMENT_REQUEST_TEXT_ERRORS: Record<string, string> = {
  no_phone: 'No mobile number on file for this client. Add one before texting a document request.',
  opted_out: 'This client texted STOP, so we cannot text them. Use the email request instead.',
  send_failed: 'The document request was created, but the text could not be delivered.',
}

// Ask the claimant for documents by text, and open the channel they reply on.
// Same DocumentRequest rows as the email flow, so a texted photo settles the
// request rather than arriving as an unattached file.
router.post('/leads/:leadId/document-request-text', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { requestedDocs = [], customMessage } = req.body

    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const notAccepted = checkLeadIsAccepted(lead, 'requesting documents from the plaintiff')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

    const attorney = await resolveActingAttorney(auth)
    if (!attorney) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

    const result = await sendDocumentRequestText({
      leadId,
      assessmentId: lead.assessmentId,
      attorney,
      requestedDocs: Array.isArray(requestedDocs) ? requestedDocs : [],
      customMessage: customMessage || null,
      firmName: await firmNameFor(attorney?.lawFirmId),
      boundByUserId: req.user?.id || null,
    })

    if (result.outcome === 'already_requested') {
      return res.status(409).json({
        error:
          result.alreadyRequested.length === 1
            ? `${result.alreadyRequested[0]} is already in an open request. Nudge the client instead of requesting it again.`
            : 'Those documents are already in an open request. Nudge the client instead of requesting them again.',
        alreadyRequested: result.alreadyRequested,
      })
    }
    if (result.outcome === 'no_phone' || result.outcome === 'opted_out') {
      return res.status(409).json({ error: DOCUMENT_REQUEST_TEXT_ERRORS[result.outcome] })
    }

    res.json({
      outcome: result.outcome,
      mode: result.mode,
      phoneLast4: result.phoneLast4,
      docs: result.docs,
      documentRequestId: result.documentRequestId,
      warning: result.outcome === 'send_failed' ? DOCUMENT_REQUEST_TEXT_ERRORS.send_failed : null,
    })
  } catch (error: any) {
    logger.error('Failed to text document request', { error: error.message })
    res.status(500).json({ error: 'Failed to text document request' })
  }
})

const INBOX_CATEGORY_LABELS: Record<string, string> = {
  medical_records: 'Medical records',
  bills: 'Medical bills',
  police_report: 'Police report',
  photos: 'Accident evidence',
  correspondence: 'Correspondence',
  insurance_letters: 'Insurance',
  wage_verification: 'Wage loss',
  other: 'Needs review',
}

function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)).filter(Boolean) : []
  } catch {
    return []
  }
}

// Everything the claimant texted in, with what we read off it. Separate from the
// Evidence tab because the question here is "what arrived and does it need me?",
// not "what is on the case file".
router.get('/leads/:leadId/document-inbox', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const [files, binding] = await Promise.all([
      prisma.evidenceFile.findMany({
        where: { assessmentId: lead.assessmentId, uploadMethod: 'sms' },
        orderBy: { createdAt: 'desc' },
        include: { extractedData: { orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      prisma.casePhoneBinding.findFirst({
        where: { assessmentId: lead.assessmentId, status: 'active' },
        orderBy: { boundAt: 'desc' },
        select: { phoneE164: true, lastInboundAt: true },
      }),
    ])

    const documents = files.map((file) => {
      const extracted = file.extractedData[0]
      return {
        id: file.id,
        originalName: file.originalName,
        category: file.category,
        categoryLabel: INBOX_CATEGORY_LABELS[file.category] || file.category.replace(/_/g, ' '),
        mimetype: file.mimetype,
        fileUrl: file.fileUrl,
        createdAt: file.createdAt,
        processingStatus: file.processingStatus,
        aiSummary: file.aiSummary,
        needsReview: file.processingStatus !== 'completed' || Boolean(extracted?.isManualReview),
        identityCheck: parseIdentityCheck(file.identityCheck),
        extracted: extracted
          ? {
              totalAmount: extracted.totalAmount,
              confidence: extracted.confidence,
              dates: parseJsonArray(extracted.dates).slice(0, 4),
              entities: parseJsonArray(extracted.entities).slice(0, 4),
              icdCodes: parseJsonArray(extracted.icdCodes).slice(0, 6),
              cptCodes: parseJsonArray(extracted.cptCodes).slice(0, 6),
            }
          : null,
      }
    })

    const byCategory = new Map<string, { category: string; label: string; count: number; totalAmount: number }>()
    for (const doc of documents) {
      const row = byCategory.get(doc.category) || {
        category: doc.category,
        label: doc.categoryLabel,
        count: 0,
        totalAmount: 0,
      }
      row.count += 1
      row.totalAmount += doc.extracted?.totalAmount || 0
      byCategory.set(doc.category, row)
    }

    res.json({
      received: documents.length,
      processed: documents.filter((doc) => doc.processingStatus === 'completed').length,
      needsReview: documents.filter((doc) => doc.needsReview).length,
      // Counted separately from `needsReview`, which it also contributes to: a
      // document about someone else is a different problem from one we read
      // badly, and it is the one worth interrupting an attorney for.
      identityFlags: documents.filter((doc) => doc.identityCheck?.verdict === 'mismatch').length,
      // Without this the tab is permanently empty on a provider that cannot
      // receive media, and looks like a bug rather than a capability gap.
      mediaCapable: canReceiveInboundMedia(),
      channelOpen: Boolean(binding),
      phoneLast4: binding?.phoneE164 ? binding.phoneE164.slice(-4) : null,
      lastInboundAt: binding?.lastInboundAt || null,
      categories: [...byCategory.values()].sort((a, b) => b.count - a.count),
      documents,
    })
  } catch (error: any) {
    logger.error('Failed to load document inbox', { error: error.message })
    res.status(500).json({ error: 'Failed to load document inbox' })
  }
})

// Labels for documents an attorney can request from the opposing party / defendant / insurer.
const OPPOSING_DOC_LABELS: Record<string, string> = {
  dec_page: 'Declarations (Dec) page confirming coverage limits',
  insurance_policy: 'Insurance policy / declarations page',
  incident_report: 'Incident / accident report',
  surveillance: 'Surveillance or camera footage',
  maintenance_records: 'Maintenance / inspection records',
  vehicle_records: 'Vehicle / black-box (EDR) data',
  employment_records: 'Employment / training records',
  correspondence: 'Relevant correspondence',
  photos: 'Photographs of the scene/vehicle',
  other: 'Other documents',
}

const opposingDocRequestSchema = z.object({
  requestedDocs: z.array(z.string()).optional(),
  customMessage: z.string().max(4000).optional(),
  recipientName: z.string().min(1).max(200),
  recipientEmail: z.string().email().optional().or(z.literal('')),
  recipientRole: z.enum(['defendant', 'opposing_counsel', 'insurer']).optional(),
  caseContactId: z.string().optional(),
  suggestionId: z.string().optional(),
})

// Create a document request directed at the DEFENDANT / opposing party / insurer.
// Unlike the plaintiff flow, the recipient has no platform account, so they receive a
// tokenized external upload portal link instead of an in-app message.
router.post('/leads/:leadId/opposing-document-request', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const parsed = opposingDocRequestSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() })
    }
    const {
      requestedDocs = [],
      customMessage,
      recipientName,
      recipientEmail,
      recipientRole,
      caseContactId,
      suggestionId,
    } = parsed.data

    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const notAccepted = checkLeadIsAccepted(lead, 'requesting documents on this case')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

    const docs = Array.isArray(requestedDocs) ? requestedDocs : []
    const secureToken = crypto.randomUUID()
    const uploadLink = webUrl(`/respond/documents/${secureToken}`)

    const docRequest = await prisma.documentRequest.create({
      data: {
        leadId,
        attorneyId: attorney.id,
        requestedDocs: JSON.stringify(docs),
        customMessage: customMessage || null,
        secureToken,
        uploadLink,
        status: 'pending',
        targetType: 'opposing_party',
        recipientName,
        recipientEmail: recipientEmail || null,
        recipientRole: recipientRole || null,
        caseContactId: caseContactId || null,
        origin: suggestionId ? 'plaintiff_suggested' : 'attorney',
      },
    })

    await prisma.leadSubmission.update({
      where: { id: leadId },
      data: { lastContactAt: new Date() },
    })

    // If this fulfills a plaintiff suggestion, mark it sent and link the request.
    if (suggestionId) {
      await prisma.opposingDocRequestSuggestion.updateMany({
        where: { id: suggestionId, assessmentId: lead.assessmentId },
        data: { status: 'sent', documentRequestId: docRequest.id },
      })
    }

    const attorneyName = attorney.name || 'the attorney'
    const docList = docs.length > 0
      ? docs.map((d: string) => `• ${OPPOSING_DOC_LABELS[d] || d}`).join('\n')
      : '• See message below'
    const roleLabel = recipientRole === 'opposing_counsel'
      ? 'opposing counsel'
      : recipientRole === 'insurer'
        ? 'the insurer'
        : recipientRole === 'defendant'
          ? 'the defendant'
          : 'the requested party'

    // Email the external recipient a secure upload link (they have no account).
    if (recipientEmail) {
      const subject = `Document request regarding a claim — ${attorneyName}`
      const message = `Hello ${recipientName},\n\n${attorneyName} has requested the following documents in connection with a personal injury claim:\n\n${docList}\n\n${customMessage ? `${customMessage}\n\n` : ''}Please upload the documents securely here:\n${uploadLink}\n\nThis is a secure, single-purpose link. If you believe you received this in error, please disregard it.\n\nRegards,\nClearCaseIQ on behalf of ${attorneyName}`
      await deliverDirectNotification({
        type: 'email',
        recipient: recipientEmail,
        subject,
        message,
        assessmentId: lead.assessmentId,
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        metadata: {
          eventType: 'opposing_document_request',
          leadId,
          assessmentId: lead.assessmentId,
          documentRequestId: docRequest.id,
          targetType: 'opposing_party',
          uploadLink,
        },
      })
    }

    // Keep the plaintiff in the loop: CC them (email + in-app notification) so
    // they know a document request went out to the opposing party.
    const oppAssessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: {
        userId: true,
        facts: true,
        user: { select: { email: true, firstName: true } },
      },
    })
    let ccPlaintiffEmail = oppAssessment?.user?.email
    if (!ccPlaintiffEmail && oppAssessment?.facts) {
      try {
        const facts = typeof oppAssessment.facts === 'string' ? JSON.parse(oppAssessment.facts) : oppAssessment.facts
        ccPlaintiffEmail = (facts.plaintiffContext as any)?.email
      } catch {}
    }
    if (ccPlaintiffEmail) {
      const ccName = oppAssessment?.user?.firstName || 'there'
      const ccSubject = 'Your attorney sent a document request on your case'
      const ccMessage = `Hi ${ccName},\n\n${attorneyName} sent a request for the following documents to ${recipientName} (${roleLabel}) as part of building your case:\n\n${docList}\n\n${customMessage ? `Note included: ${customMessage}\n\n` : ''}No action is needed from you. This is just to keep you informed.\n\nBest regards,\nClearCaseIQ`
      await deliverDirectNotification({
        type: 'email',
        recipient: ccPlaintiffEmail,
        subject: ccSubject,
        message: ccMessage,
        userId: oppAssessment?.userId || null,
        assessmentId: lead.assessmentId,
        role: 'plaintiff',
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        metadata: {
          eventType: 'opposing_document_request_cc',
          leadId,
          assessmentId: lead.assessmentId,
          documentRequestId: docRequest.id,
          targetType: 'opposing_party',
        },
      })
    }

    // Surface the CC as an in-app message so it shows in the plaintiff's inbox/bell.
    if (oppAssessment?.userId) {
      try {
        let ccRoom = await prisma.chatRoom.findUnique({
          where: { userId_attorneyId: { userId: oppAssessment.userId, attorneyId: attorney.id } },
          select: { id: true },
        })
        if (!ccRoom) {
          ccRoom = await prisma.chatRoom.create({
            data: { userId: oppAssessment.userId, attorneyId: attorney.id, assessmentId: lead.assessmentId },
          })
        }
        await prisma.message.create({
          data: {
            chatRoomId: ccRoom.id,
            senderId: attorney.id,
            senderType: 'attorney',
            content: `FYI. I've requested the following documents from ${recipientName} (${roleLabel}) to support your case:\n\n${docList}\n\nNo action is needed from you.`,
            messageType: 'text',
          },
        })
        await prisma.chatRoom.update({
          where: { id: ccRoom.id },
          data: { lastMessageAt: new Date() },
        })
      } catch (ccChatErr: any) {
        logger.error('Failed to create opposing-request CC message', { error: (ccChatErr as Error).message })
      }
    }

    res.json({ ...docRequest, requestedDocs: docs })
  } catch (error: any) {
    logger.error('Failed to create opposing-party document request', { error: error.message })
    res.status(500).json({ error: 'Failed to create document request' })
  }
})

// List documents an opposing party has uploaded against a request (attorney view).
router.get('/document-requests/:requestId/uploads', authMiddleware, async (req: any, res) => {
  try {
    const { requestId } = req.params
    const authz = await authorizeDocumentRequest(req, requestId)
    if ('error' in authz) return res.status(authz.error.status).json({ error: authz.error.message })

    const docRequest = await prisma.documentRequest.findFirst({
      where: { id: requestId },
      include: {
        externalUploads: { orderBy: { createdAt: 'desc' } },
      },
    })
    if (!docRequest) return res.status(404).json({ error: 'Document request not found' })

    res.json(
      docRequest.externalUploads.map((u) => ({
        id: u.id,
        originalName: u.originalName,
        docType: u.docType,
        mimeType: u.mimeType,
        sizeBytes: u.sizeBytes,
        uploadedByName: u.uploadedByName,
        note: u.note,
        createdAt: u.createdAt,
      }))
    )
  } catch (error: any) {
    logger.error('Failed to list opposing-party uploads', { error: error.message })
    res.status(500).json({ error: 'Failed to load uploads' })
  }
})

// Download a single opposing-party uploaded file (attorney only).
router.get('/document-requests/:requestId/uploads/:uploadId/download', authMiddleware, async (req: any, res) => {
  try {
    const { requestId, uploadId } = req.params
    const authz = await authorizeDocumentRequest(req, requestId)
    if ('error' in authz) return res.status(authz.error.status).json({ error: authz.error.message })

    const docRequest = await prisma.documentRequest.findFirst({
      where: { id: requestId },
      select: { id: true },
    })
    if (!docRequest) return res.status(404).json({ error: 'Document request not found' })

    const upload = await prisma.externalDocumentUpload.findFirst({
      where: { id: uploadId, documentRequestId: requestId },
    })
    if (!upload || !fs.existsSync(upload.filePath)) {
      return res.status(404).json({ error: 'File not found' })
    }
    res.download(upload.filePath, upload.originalName)
  } catch (error: any) {
    logger.error('Failed to download opposing-party upload', { error: error.message })
    res.status(500).json({ error: 'Failed to download file' })
  }
})

// Extra supporting documents suggested by the client or the firm.
router.get('/leads/:leadId/suggested-documents', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json({ documents: await listSuggestedDocuments(auth.lead.assessmentId) })
  } catch (error: any) {
    logger.error('Failed to load suggested documents', { error: error.message })
    res.status(500).json({ error: 'Failed to load suggested documents' })
  }
})

router.post('/leads/:leadId/suggested-documents', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'request' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const label = typeof req.body?.label === 'string' ? req.body.label : ''
    if (!label.trim()) return res.status(400).json({ error: 'Name the document you want the client to add.' })
    const doc = await addSuggestedDocument(auth.lead.assessmentId, {
      label,
      note: typeof req.body?.note === 'string' ? req.body.note : null,
      suggestedBy: 'attorney',
      suggestedByName: auth.attorney?.name || null,
    })
    if (!doc) return res.status(404).json({ error: 'Case not found' })
    void notifySuggestedDocument(auth.lead.assessmentId, doc)
    res.status(201).json({ document: doc })
  } catch (error: any) {
    logger.error('Failed to add suggested document', { error: error.message })
    res.status(500).json({ error: 'Failed to add the document' })
  }
})

router.delete('/leads/:leadId/suggested-documents/:docId', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'request' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const result = await removeSuggestedDocument(auth.lead.assessmentId, req.params.docId, 'attorney')
    if (result === 'not_found') return res.status(404).json({ error: 'Document not found' })
    if (result === 'forbidden') return res.status(403).json({ error: 'The client suggested this one; only they can remove it.' })
    if (result === 'has_files') return res.status(409).json({ error: 'Files were already uploaded for this document.' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to remove suggested document', { error: error.message })
    res.status(500).json({ error: 'Failed to remove the document' })
  }
})

// Plaintiff-suggested opposing-party document requests awaiting attorney review.
router.get('/leads/:leadId/opposing-document-suggestions', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const suggestions = await prisma.opposingDocRequestSuggestion.findMany({
      where: { OR: [{ leadId }, { assessmentId: lead.assessmentId }] },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })

    res.json(
      suggestions.map((s) => {
        let requested: string[] = []
        try {
          requested = JSON.parse(s.requestedDocs || '[]')
        } catch {
          requested = []
        }
        return {
          id: s.id,
          requestedDocs: requested,
          recipientName: s.recipientName,
          recipientRole: s.recipientRole,
          note: s.note,
          status: s.status,
          documentRequestId: s.documentRequestId,
          createdAt: s.createdAt,
        }
      })
    )
  } catch (error: any) {
    logger.error('Failed to list opposing-party suggestions', { error: error.message })
    res.status(500).json({ error: 'Failed to load suggestions' })
  }
})

// Schedule consultation (structured workflow)
router.post('/leads/:leadId/schedule-consult', authMiddleware, firmGate('schedule'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { date, time, meetingType, notes } = req.body

    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const notAccepted = checkLeadIsAccepted(lead, 'scheduling a consultation with the plaintiff')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

    const attorney = await resolveActingAttorney(auth)
    if (!attorney) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: {
        userId: true,
        user: { select: { email: true, firstName: true, lastName: true } },
      },
    })
    const userId = assessment?.userId
    if (!userId) {
      return res.status(400).json({ error: 'Plaintiff user not found for this case' })
    }

    const dateStr = date || new Date().toISOString().slice(0, 10)
    const timeStr = (time || '2:00 PM').trim()
    const isPm = /pm/i.test(timeStr)
    const numPart = timeStr.replace(/\s*[AP]M/i, '').trim()
    const [h, m] = numPart.split(':').map((x: string) => parseInt(x || '0', 10))
    let hour = isPm && h < 12 ? h + 12 : !isPm && h === 12 ? 0 : h
    const [y, mo, d] = dateStr.split('-').map(Number)
    // Interpret the entered wall-clock time in the attorney's own scheduling
    // timezone (not the API server's local zone). Building the Date with the raw
    // constructor previously stored e.g. "2:00 PM" as 2 PM server-local (UTC in
    // prod), so the calendar and confirmation email — rendered in the attorney's
    // zone — showed a shifted time (CP-304 / CP-307 / CP-344).
    const attorneyTz = resolveSchedulingTimezone(attorney.schedulingTimezone)
    const scheduledAt = zonedWallClockToUtc(y, mo, d, hour, m || 0, attorneyTz)
    const CONSULT_DURATION = 30

    // Reject a slot that has already passed (e.g. an earlier time today). Both
    // sides are absolute instants (UTC), so this is timezone-safe (CP-379).
    if (Number.isNaN(scheduledAt.getTime())) {
      return res.status(400).json({ error: 'Please choose a valid date and time.' })
    }
    if (scheduledAt.getTime() < Date.now()) {
      return res.status(400).json({ error: 'Please choose a time in the future. You cannot schedule a consultation in the past.' })
    }

    // This used to reuse *any* upcoming consult on the case, to stop repeated
    // "Schedule Consultation" presses stacking duplicate appointment cards. That
    // over-reached: booking a genuine second consult overwrote the first one's
    // date, type and notes, so the case only ever held one and the earlier
    // consult was silently destroyed (CP-427). The duplicate-click guard now
    // keys on the exact slot, which is what a repeated submit produces, leaving
    // a consult at a different time to be created as its own appointment.
    const duplicateSubmit = await prisma.appointment.findFirst({
      where: {
        userId,
        attorneyId: attorney.id,
        assessmentId: lead.assessmentId,
        status: 'SCHEDULED',
        scheduledAt,
      },
    })

    // Prevent double-booking the attorney at the same date/time. Look at this
    // attorney's other SCHEDULED appointments and reject overlapping slots
    // (CP-303). A repeated submit of the same slot is excluded so it stays
    // idempotent rather than colliding with itself.
    const otherAppointments = await prisma.appointment.findMany({
      where: {
        attorneyId: attorney.id,
        status: 'SCHEDULED',
        id: duplicateSubmit ? { not: duplicateSubmit.id } : undefined,
      },
      select: { scheduledAt: true, duration: true },
    })
    if (hasAppointmentConflict(scheduledAt, CONSULT_DURATION, otherAppointments)) {
      return res.status(409).json({ error: 'A consultation is already scheduled for this date and time.' })
    }

    const appointment = duplicateSubmit
      ? await prisma.appointment.update({
          where: { id: duplicateSubmit.id },
          data: {
            type: meetingType || 'phone',
            status: 'SCHEDULED',
            duration: CONSULT_DURATION,
            notes: notes || null,
          },
        })
      : await prisma.appointment.create({
          data: {
            userId,
            attorneyId: attorney.id,
            assessmentId: lead.assessmentId,
            type: meetingType || 'phone',
            status: 'SCHEDULED',
            scheduledAt,
            duration: CONSULT_DURATION,
            notes: notes || null
          }
        })

    // Do not downgrade a retained engagement when (re)scheduling a consult.
    const existingLeadRow = await prisma.leadSubmission.findUnique({
      where: { id: leadId },
      select: { status: true, lifecycleState: true },
    })
    const alreadyRetained =
      String(existingLeadRow?.status || '').toLowerCase() === 'retained' ||
      String(existingLeadRow?.lifecycleState || '') === 'engaged'
    await prisma.leadSubmission.update({
      where: { id: leadId },
      data: alreadyRetained
        ? { lastContactAt: new Date() }
        : {
            status: 'consulted',
            lastContactAt: new Date(),
            lifecycleState: 'consultation_scheduled',
          },
    })

    await prisma.leadContact.create({
      data: {
        leadId,
        attorneyId: attorney.id,
        contactType: 'consult',
        contactMethod: 'scheduled',
        scheduledAt,
        notes: notes || `Consultation scheduled for ${date} at ${time} (${meetingType})`,
        status: 'sent'
      }
    })

    // For video consults, mint a join link and persist it so it shows up on the
    // dashboard, calendar, and confirmation email. We prefer the attorney's
    // connected Zoom account (Option B); if Zoom isn't connected we fall back to
    // a Google Meet / Teams link via the connected calendar. Skip when a link
    // already exists to avoid creating a fresh room on repeated clicks.
    let meetingUrl = appointment.meetingUrl
    let hostMeetingUrl = appointment.hostMeetingUrl
    if (meetingType === 'video' && !meetingUrl) {
      // 1) Try Zoom on the attorney's own account.
      try {
        const zoomMeeting = await createZoomMeeting({
          attorneyId: attorney.id,
          topic: 'ClearCaseIQ Consultation',
          start: scheduledAt,
          durationMinutes: appointment.duration,
          agenda: `Video consultation booked in ClearCaseIQ for assessment ${lead.assessmentId}.`,
          link: {
            appointmentId: appointment.id,
            assessmentId: lead.assessmentId,
            userId: appointment.userId,
            createdByUserId: req.user?.id || null,
          },
        })
        if (zoomMeeting) {
          meetingUrl = zoomMeeting.joinUrl
          hostMeetingUrl = zoomMeeting.startUrl
          await prisma.appointment.update({
            where: { id: appointment.id },
            data: {
              meetingUrl: zoomMeeting.joinUrl,
              hostMeetingUrl: zoomMeeting.startUrl,
              externalCalendarProvider: 'zoom',
              externalCalendarSyncedAt: new Date(),
            },
          })
        }
      } catch (zoomError: any) {
        logger.warn('Zoom link creation for consult failed', {
          zoomError: zoomError?.message,
          appointmentId: appointment.id,
          attorneyId: attorney.id,
        })
      }
    }

    // 2) Fall back to (or still register on) the connected calendar. When Zoom
    // already produced a link we skip minting a duplicate Meet/Teams room.
    if (meetingType === 'video' && !meetingUrl) {
      try {
        const externalEvent = await createExternalCalendarEvent({
          attorneyId: attorney.id,
          title: `ClearCaseIQ Consultation (video)`,
          start: scheduledAt,
          end: new Date(scheduledAt.getTime() + appointment.duration * 60000),
          description: `Video consultation booked in ClearCaseIQ for assessment ${lead.assessmentId}.`,
          createVideoLink: true,
        })

        if (externalEvent) {
          meetingUrl = externalEvent.meetingUrl
          await prisma.appointment.update({
            where: { id: appointment.id },
            data: {
              externalCalendarProvider: externalEvent.provider,
              externalCalendarEventId: externalEvent.externalEventId,
              externalCalendarSyncedAt: new Date(),
              ...(externalEvent.meetingUrl ? { meetingUrl: externalEvent.meetingUrl } : {}),
            },
          })
        }
      } catch (calendarError: any) {
        logger.warn('Video link creation for consult failed', {
          calendarError: calendarError?.message,
          appointmentId: appointment.id,
          attorneyId: attorney.id,
        })
      }
    }

    const user = assessment.user
    const plaintiffEmail = user?.email
    if (plaintiffEmail) {
      const attorneyName = attorney.name || 'Smith Injury Law'
      const dateStr = scheduledAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: attorneyTz })
      const timeStr = scheduledAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: attorneyTz, timeZoneName: 'short' })
      const typeLabel = meetingType === 'phone' ? 'Phone consultation' : meetingType === 'video' ? 'Video call' : 'In person'
      const subject = 'Your consultation has been scheduled'
      const joinLine = meetingType === 'video' && meetingUrl ? `Join link: ${meetingUrl}\n` : ''
      const message = `Hi${user?.firstName ? ` ${user.firstName}` : ''},\n\nYour consultation has been scheduled.\n\nAttorney: ${attorneyName}\nDate: ${dateStr}\nTime: ${timeStr}\nType: ${typeLabel}\n${joinLine}\n${notes ? `Notes: ${notes}\n\n` : ''}Best regards,\nClearCaseIQ`
      await createNotification(plaintiffEmail, subject, message, {
        leadId,
        assessmentId: lead.assessmentId,
        appointmentId: appointment.id,
        scheduledAt: scheduledAt.toISOString()
      }, {
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        attorneyId: attorney.id,
        userId: userId || null,
        assessmentId: lead.assessmentId,
        role: 'plaintiff',
      })
      // In-app bell requires `plaintiff.*` types (see plaintiff-notifications feed).
      await notifyPlaintiffInApp({
        userId,
        recipientEmail: plaintiffEmail,
        attorneyId: attorney.id,
        assessmentId: lead.assessmentId,
        eventType: 'consult_scheduled',
        subject,
        body: message,
        link: '/dashboard',
        payload: {
          leadId,
          appointmentId: appointment.id,
          scheduledAt: scheduledAt.toISOString(),
        },
      }).catch(() => {})
    }

    res.json({ ...appointment, meetingUrl, hostMeetingUrl })
  } catch (error: any) {
    logger.error('Failed to schedule consultation', { error: error.message })
    res.status(500).json({ error: 'Failed to schedule consultation' })
  }
})

// Get lead contact history
router.get('/leads/:leadId/contacts', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    // The log belongs to the case, so anyone working it (including after a
    // transfer) sees every entry, and nobody else sees any.
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, caseInHand: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const contacts = await prisma.leadContact.findMany({
      where: { leadId },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        contactType: true,
        contactMethod: true,
        status: true,
        scheduledAt: true,
        completedAt: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' }
    })

    res.json(contacts)
  } catch (error: any) {
    logger.error('Failed to get contact history', { error: error.message })
    res.status(500).json({ error: 'Failed to get contact history' })
  }
})

// List all case contacts for the attorney (across all leads)
router.get('/case-contacts', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth

    const manual = await prisma.caseContact.findMany({
      where: { attorneyId: attorney.id },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        companyName: true,
        companyUrl: true,
        title: true,
        contactType: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
        lead: {
          select: {
            id: true,
            assessment: {
              select: { claimType: true, venueCounty: true, venueState: true }
            }
          },
        }
      },
      orderBy: { createdAt: 'desc' }
    })

    const contacts: any[] = manual.map((c) => ({ ...c, source: 'manual' }))

    // Auto-derive contacts already present elsewhere in the case file so the
    // directory isn't empty before anything is added by hand: the client comes
    // from the case's user, and adjusters come from recorded insurance details.
    // Locked only: routing assigns the lead when it offers the case.
    const REVEALED = new Set(['contacted', 'consulted', 'retained'])
    const leads = await prisma.leadSubmission.findMany({
      where: { assignedAttorneyId: attorney.id, routingLocked: true },
      select: {
        id: true,
        status: true,
        assessment: {
          select: {
            claimType: true,
            venueCounty: true,
            venueState: true,
            user: { select: { firstName: true, lastName: true, email: true, phone: true } },
            insuranceDetails: {
              where: { archivedAt: null },
              select: {
                id: true,
                carrierName: true,
                adjusterName: true,
                adjusterEmail: true,
                adjusterPhone: true,
                insuredParty: true,
              },
            },
          },
        },
      },
    })

    // Manual rows win over derived ones for the same lead + category.
    const manualKeys = new Set(
      manual.map((c) => `${c.leadId}:${(c.contactType || '').toLowerCase()}:${(c.email || '').toLowerCase()}`)
    )

    for (const lead of leads) {
      const a = lead.assessment
      if (!a) continue
      const leadMeta = { id: lead.id, assessment: { claimType: a.claimType, venueCounty: a.venueCounty, venueState: a.venueState } }

      const u = a.user
      if (u && REVEALED.has((lead.status || '').toLowerCase())) {
        const key = `${lead.id}:client:${(u.email || '').toLowerCase()}`
        if (!manualKeys.has(key)) {
          contacts.push({
            id: `client_${lead.id}`,
            leadId: lead.id,
            attorneyId: attorney.id,
            firstName: u.firstName || null,
            lastName: u.lastName || null,
            email: u.email || null,
            phone: u.phone || null,
            companyName: null,
            companyUrl: null,
            title: 'Client',
            contactType: 'client',
            notes: null,
            createdAt: null,
            updatedAt: null,
            lead: leadMeta,
            source: 'derived',
          })
        }
      }

      for (const ins of a.insuranceDetails || []) {
        if (!ins.adjusterName && !ins.adjusterEmail) continue
        const key = `${lead.id}:adjuster:${(ins.adjusterEmail || '').toLowerCase()}`
        if (manualKeys.has(key)) continue
        const [first, ...rest] = (ins.adjusterName || 'Adjuster').split(' ')
        contacts.push({
          id: `adjuster_${ins.id}`,
          leadId: lead.id,
          attorneyId: attorney.id,
          firstName: first || null,
          lastName: rest.join(' ') || null,
          email: ins.adjusterEmail || null,
          phone: ins.adjusterPhone || null,
          companyName: ins.carrierName || null,
          companyUrl: null,
          title: ins.insuredParty === 'client' ? 'Adjuster (client policy)' : 'Adjuster',
          contactType: 'adjuster',
          notes: null,
          createdAt: null,
          updatedAt: null,
          lead: leadMeta,
          source: 'derived',
        })
      }
    }

    res.json(contacts)
  } catch (error: any) {
    logger.error('Failed to get case contacts', { error: error.message })
    res.status(500).json({ error: 'Failed to get case contacts' })
  }
})

// List case contacts for a lead
router.get('/leads/:leadId/case-contacts', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth

    const contacts = await prisma.caseContact.findMany({
      where: { leadId, attorneyId: attorney.id },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        companyName: true,
        companyUrl: true,
        title: true,
        contactType: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' }
    })
    res.json(contacts)
  } catch (error: any) {
    logger.error('Failed to get case contacts', { error: error.message })
    res.status(500).json({ error: 'Failed to get case contacts' })
  }
})

// Create case contact
router.post('/leads/:leadId/case-contacts', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth

    const body = req.body
    const firstName = (body.firstName ?? '').trim()
    const lastName = (body.lastName ?? '').trim()
    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required' })
    }

    const rawPhone = body.phone?.trim() || ''
    if (rawPhone && !isValidPhone(rawPhone)) {
      return res.status(400).json({ error: PHONE_ERROR_MESSAGE })
    }
    const normalizedPhone = rawPhone ? normalizePhone(rawPhone) : null

    const contact = await prisma.caseContact.create({
      data: {
        leadId,
        attorneyId: attorney.id,
        firstName,
        lastName: lastName,
        email: body.email?.trim() || null,
        phone: normalizedPhone,
        companyName: body.companyName?.trim() || null,
        companyUrl: body.companyUrl?.trim() || null,
        title: body.title?.trim() || null,
        contactType: body.contactType?.trim() || null,
        notes: body.notes?.trim() || null
      },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        companyName: true,
        companyUrl: true,
        title: true,
        contactType: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    res.status(201).json(contact)
  } catch (error: any) {
    logger.error('Failed to create case contact', { error: error.message, stack: error.stack })
    res.status(500).json({
      error: 'Failed to create case contact',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    })
  }
})

// Update case contact
router.patch('/leads/:leadId/case-contacts/:contactId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, contactId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth

    const body = req.body
    const update: Record<string, any> = {}
    if (body.firstName != null) update.firstName = String(body.firstName).trim()
    if (body.lastName != null) update.lastName = String(body.lastName).trim()
    if (body.email != null) update.email = body.email ? String(body.email).trim() : null
    if (body.phone != null) {
      const trimmedPhone = String(body.phone).trim()
      if (trimmedPhone && !isValidPhone(trimmedPhone)) {
        return res.status(400).json({ error: PHONE_ERROR_MESSAGE })
      }
      update.phone = trimmedPhone ? normalizePhone(trimmedPhone) : null
    }
    if (body.companyName != null) update.companyName = body.companyName ? String(body.companyName).trim() : null
    if (body.companyUrl != null) update.companyUrl = body.companyUrl ? String(body.companyUrl).trim() : null
    if (body.title != null) update.title = body.title ? String(body.title).trim() : null
    if (body.contactType != null) update.contactType = body.contactType ? String(body.contactType).trim() : null
    if (body.notes != null) update.notes = body.notes ? String(body.notes).trim() : null

    const contact = await prisma.caseContact.updateMany({
      where: { id: contactId, leadId, attorneyId: attorney.id },
      data: update
    })
    if (contact.count === 0) {
      return res.status(404).json({ error: 'Case contact not found' })
    }
    const updated = await prisma.caseContact.findFirst({
      where: { id: contactId, leadId, attorneyId: attorney.id },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        companyName: true,
        companyUrl: true,
        title: true,
        contactType: true,
        notes: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to update case contact', { error: error.message })
    res.status(500).json({ error: 'Failed to update case contact' })
  }
})

// Delete case contact
router.delete('/leads/:leadId/case-contacts/:contactId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, contactId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { attorney } = auth

    const result = await prisma.caseContact.deleteMany({
      where: { id: contactId, leadId, attorneyId: attorney.id }
    })
    if (result.count === 0) {
      return res.status(404).json({ error: 'Case contact not found' })
    }
    res.status(204).send()
  } catch (error: any) {
    logger.error('Failed to delete case contact', { error: error.message })
    res.status(500).json({ error: 'Failed to delete case contact' })
  }
})

// Get evidence files for a lead
router.get('/leads/:leadId/evidence', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params

    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    // An attorney still deciding on an offer sees which kinds of evidence exist
    // (the pre-acceptance checklist) and nothing that could identify the client.
    const caseInHand = !(await getAuthorizedLead(req, leadId, { allowFirmMember: true, caseInHand: true })).error
    if (!caseInHand) {
      const categories = await prisma.evidenceFile.findMany({
        where: { assessmentId: lead.assessmentId },
        select: { id: true, category: true, subcategory: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      })
      return res.json({ files: categories, medicalSharing: null })
    }

    await syncHipaaConsentFromSignedEnvelope(leadId, lead.assessmentId).catch((error: any) =>
      logger.warn('Failed to sync HIPAA consent from signed authorization', { error: error?.message, leadId }),
    )

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: { userId: true, createdAt: true, facts: true }
    })

    // Legacy recovery: a few early plaintiff uploads were stored without an
    // assessmentId. Adopt those orphans onto this case only when the plaintiff
    // has exactly one assessment, because with two or more there is no way to
    // tell which case a file belongs to and guessing hands one case's documents
    // to another (CP-415).
    if (assessment?.userId) {
      const [existingCount, plaintiffAssessmentCount] = await Promise.all([
        prisma.evidenceFile.count({ where: { assessmentId: lead.assessmentId } }),
        prisma.assessment.count({ where: { userId: assessment.userId } }),
      ])

      if (existingCount === 0 && plaintiffAssessmentCount === 1) {
        const windowStart = new Date(assessment.createdAt)
        windowStart.setDate(windowStart.getDate() - EVIDENCE_ORPHAN_WINDOW_DAYS)
        const windowEnd = new Date(assessment.createdAt)
        windowEnd.setDate(windowEnd.getDate() + EVIDENCE_ORPHAN_WINDOW_DAYS)

        await prisma.evidenceFile.updateMany({
          where: {
            assessmentId: null,
            userId: assessment.userId,
            createdAt: { gte: windowStart, lte: windowEnd }
          },
          data: { assessmentId: lead.assessmentId }
        })
      }
    }

    await fileOutstandingOpposingUploads(leadId, lead.assessmentId).catch((error: any) =>
      logger.warn('Failed to backfill opposing-party uploads', { error: error?.message, leadId }),
    )

    // Scope strictly to this case. Matching on the plaintiff's userId as well
    // returned every file they had ever uploaded, across every case and every
    // attorney (CP-431).
    const evidenceFiles = await prisma.evidenceFile.findMany({
      where: { assessmentId: lead.assessmentId },
      select: {
        id: true,
        userId: true,
        assessmentId: true,
        originalName: true,
        filename: true,
        mimetype: true,
        size: true,
        fileUrl: true,
        category: true,
        subcategory: true,
        description: true,
        dataType: true,
        processingStatus: true,
        isVerified: true,
        createdAt: true,
        updatedAt: true,
        // Extraction + provenance so the attorney workspace can surface an AI
        // summary/highlights preview and an audit "source" tag without a second call.
        uploadMethod: true,
        aiSummary: true,
        aiHighlights: true,
        isHIPAA: true,
        identityCheck: true,
        provenanceSource: true,
        provenanceActor: true,
        extractedData: {
          select: { totalAmount: true, dollarAmounts: true, confidence: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' }
    })

    const medicalSharing = buildMedicalSharingStatus({
      ...assessment,
      evidenceFiles,
    })
    // The withheld files were being dropped silently, which the evidence tab could
    // only read as "the client never sent these" — so it counted them missing and
    // offered to request documents the client had already uploaded. Sending the
    // sharing status alongside lets it say "waiting on the authorization" instead.
    // `medicalFileCount` is computed before the filter, so it still reports how
    // many are being held back.
    // Records the firm requested itself (e.g. from a provider under a HIPAA
    // authorization) were never the client's to withhold.
    const visible = medicalSharing.canShareMedicalData
      ? evidenceFiles
      : evidenceFiles.filter(
          (file) => !isMedicalEvidenceFile(file) || String(file.provenanceSource || '').startsWith('opposing_portal:'),
        )

    // Executed documents are filed as `<envelopeId>.pdf`; link each back to the
    // signature request it came from. They are the signed record, so locked.
    const envelopeIds = visible
      .filter((file) => file.uploadMethod === 'esign')
      .map((file) => file.filename.replace(/\.pdf$/i, ''))
    const envelopes = envelopeIds.length
      ? await prisma.documentEnvelope.findMany({
          where: { id: { in: envelopeIds }, leadId },
          select: { id: true, title: true, documentType: true, signedAt: true, packetRequestId: true },
        })
      : []
    const envelopeById = new Map(envelopes.map((env) => [env.id, env]))

    res.json({
      // The verdict is parsed here rather than in the browser: the column holds
      // JSON as an implementation detail, and every consumer wants the verdict.
      files: visible.map(({ identityCheck, ...file }) => {
        const signedEnvelope =
          file.uploadMethod === 'esign' ? envelopeById.get(file.filename.replace(/\.pdf$/i, '')) || null : null
        return {
          ...file,
          identityCheck: parseIdentityCheck(identityCheck),
          locked: file.uploadMethod === 'esign',
          signedEnvelope,
        }
      }),
      medicalSharing,
    })
  } catch (error: any) {
    logger.error('Failed to load lead evidence files', { error: error.message })
    res.status(500).json({ error: 'Failed to load evidence files' })
  }
})

router.post('/leads/:leadId/evidence/:fileId/review', authMiddleware, firmGate('documents'), async (req: any, res) => {
  try {
    const { leadId, fileId } = req.params
    const { content, status } = req.body || {}
    // Verifying a document is staff work; only demand approval and the SOL need an attorney.
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'documents' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const reviewerId = attorney?.id || req.user?.id || null

    const file = await prisma.evidenceFile.findFirst({
      where: { id: fileId, assessmentId: lead.assessmentId },
      select: { id: true, category: true, originalName: true, isVerified: true }
    })
    if (!file) {
      return res.status(404).json({ error: 'Evidence file not found' })
    }

    const reviewed = status !== 'needs_follow_up'
    const updated = await prisma.evidenceFile.update({
      where: { id: fileId },
      data: {
        isVerified: reviewed,
        verifiedBy: reviewed ? reviewerId : null,
        verifiedAt: reviewed ? new Date() : null,
        description: content || undefined
      },
      select: {
        id: true,
        originalName: true,
        filename: true,
        mimetype: true,
        size: true,
        fileUrl: true,
        category: true,
        isVerified: true,
        verifiedAt: true,
        description: true,
        createdAt: true,
        updatedAt: true,
      }
    })

    // Always recorded: the latest review annotation is how a received file that
    // was flagged (never verified) is told apart from one nobody has looked at.
    if (req.user?.id) {
      await prisma.evidenceAnnotation.create({
        data: {
          evidenceFileId: fileId,
          authorId: req.user.id,
          content: content || (reviewed ? 'Reviewed' : 'Marked as needing follow-up'),
          anchor: reviewed ? 'reviewed' : 'needs_follow_up'
        }
      }).catch((error: any) => logger.warn('Failed to create evidence review annotation', { error: error?.message, fileId }))
    }

    if (reviewed) {
      void syncCaseCoachTasks(lead.assessmentId, { attorneyId: attorney?.id, actor: req.user, trigger: 'evidence_verified' })
      reconcileTasksAfterEvent(lead.assessmentId, 'evidence_verified')
    } else {
      void reopenTasksAfterEvidenceWithdrawn(lead.assessmentId, file.category, file.originalName)
        .then(() => reconcileTasksAfterEvent(lead.assessmentId, 'evidence_withdrawn'))
        .catch((e: any) => logger.warn('Reopen after evidence withdrawn failed', { fileId, error: e?.message }))
    }

    await scheduleCaseAiEvent(caseAiEventScope(req, auth), reviewed ? 'evidence_verified' : 'evidence_withdrawn')
    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to review evidence file', { error: error.message, leadId: req.params.leadId, fileId: req.params.fileId })
    res.status(500).json({ error: 'Failed to review evidence file' })
  }
})

// Upload a document to an accepted / assigned case (attorney adds to plaintiff file set)
router.post(
  '/leads/:leadId/evidence',
  authMiddleware,
  firmGate('documents'),
  leadAttorneyEvidenceMulter.single('file'),
  async (req: any, res) => {
    try {
      const { leadId } = req.params
      const auth = await getAuthorizedLead(req, leadId, { staffCan: 'documents' })
      if (auth.error) {
        return res.status(auth.error.status).json({ error: auth.error.message })
      }
      const { lead, attorney } = auth

      // Staff reach this only through their role's document permission.
      if (attorney && lead.assignedAttorneyId !== attorney.id) {
        return res.status(403).json({
          error: 'Only the assigned attorney can upload documents for this case.',
        })
      }
      if (lead.status === 'submitted' || lead.status === 'rejected') {
        return res.status(400).json({
          error: 'Upload is available after you accept this lead.',
        })
      }

      if (!req.file) {
        return res.status(400).json({
          error:
            'No file received. If you selected a file, its format may be unsupported. Please use a JPG, PNG, HEIC, PDF, MP4/MOV video, or common Office document (max 50MB).',
        })
      }

      const assessment = await prisma.assessment.findUnique({
        where: { id: lead.assessmentId },
        select: { userId: true },
      })
      if (!assessment?.userId) {
        return res.status(400).json({ error: 'Case has no plaintiff user linked; cannot attach documents.' })
      }

      const plaintiffUserId = assessment.userId
      const category = (req.body?.category as string) || 'other'
      const description = (req.body?.description as string) || null
      const dataType =
        ['medical_records', 'police_report', 'bills'].includes(category) ? 'structured' : 'unstructured'

      const provenanceNotes = JSON.stringify({
        source: attorney ? 'attorney_mobile_or_dashboard' : 'firm_staff_dashboard',
        attorneyId: attorney?.id ?? null,
        attorneyEmail: attorney?.email ?? null,
        uploadedByUserId: req.user?.id ?? null,
        uploadedAt: new Date().toISOString(),
      })

      const evidenceFile = await prisma.evidenceFile.create({
        data: {
          userId: plaintiffUserId,
          assessmentId: lead.assessmentId,
          originalName: req.file.originalname,
          filename: req.file.filename,
          mimetype: req.file.mimetype,
          size: req.file.size,
          filePath: req.file.path,
          fileUrl: `/uploads/evidence/${req.file.filename}`,
          category,
          subcategory: null,
          description,
          dataType,
          tags: JSON.stringify(['attorney_upload']),
          relevanceScore: 0,
          uploadMethod: 'file_picker',
          processingStatus: 'pending',
          isHIPAA: category === 'medical_records',
          accessLevel: 'private',
          provenanceSource: 'attorney',
          provenanceNotes,
          provenanceActor: req.user?.email || attorney?.email || null,
          provenanceDate: new Date(),
        },
        select: {
          id: true,
          userId: true,
          assessmentId: true,
          originalName: true,
          filename: true,
          mimetype: true,
          size: true,
          fileUrl: true,
          category: true,
          subcategory: true,
          description: true,
          dataType: true,
          processingStatus: true,
          isVerified: true,
          createdAt: true,
          updatedAt: true,
        },
      })

      await prisma.evidenceProcessingJob.create({
        data: {
          evidenceFileId: evidenceFile.id,
          jobType: 'full_processing',
          status: 'queued',
          priority: 5,
        },
      })

      // Actually run OCR/extraction so the document flips from "Processing" to a
      // completed status (mirrors the plaintiff upload route). Without this the
      // queued job is never picked up and the file stays "pending" forever.
      if (shouldAutoProcessEvidence(evidenceFile.category, evidenceFile.mimetype)) {
        void processEvidenceFileForExtraction(evidenceFile.id).catch((processingError: any) => {
          logger.error('Attorney evidence auto-processing failed', {
            error: processingError?.message || String(processingError),
            evidenceFileId: evidenceFile.id,
          })
        })
      }

      await prisma.evidenceAccessLog.create({
        data: {
          evidenceFileId: evidenceFile.id,
          accessedBy: req.user!.id,
          accessType: 'upload',
          ipAddress: req.ip,
          userAgent: req.get('User-Agent'),
          purpose: 'Attorney upload to case',
        },
      })

      void runAnalysisForAssessment(lead.assessmentId)
      // Re-run the valuation so an attorney-collected document updates the live
      // estimate the same way a client upload does.
      void runCaseRecalculation(lead.assessmentId, 'document_upload')
      // Advance any matching "Request from client" document request so it no
      // longer shows as pending once the document exists on the case (CP-330).
      void syncPlaintiffDocumentRequestStatuses(lead.assessmentId)
      logger.info('Attorney uploaded case document', {
        leadId,
        evidenceFileId: evidenceFile.id,
        attorneyId: attorney?.id ?? null,
        userId: req.user?.id ?? null,
      })
      res.status(201).json(evidenceFile)
    } catch (error: any) {
      logger.error('Attorney lead evidence upload failed', { error: error.message })
      res.status(500).json({ error: 'Failed to upload document', details: error.message })
    }
  }
)

// Delete a document from an accepted / assigned case. The plaintiff owns the
// EvidenceFile record, so the generic /v1/evidence/:id route (which checks
// ownership) 404s for the attorney; this attorney-scoped route authorizes by
// case assignment instead.
router.delete('/leads/:leadId/evidence/:fileId', authMiddleware, firmGate('documents'), async (req: any, res) => {
  try {
    const { leadId, fileId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    if (lead.assignedAttorneyId !== attorney.id) {
      return res.status(403).json({ error: 'Only the assigned attorney can delete documents for this case.' })
    }

    const evidenceFile = await prisma.evidenceFile.findUnique({
      where: { id: fileId },
      select: { id: true, assessmentId: true, filePath: true, uploadMethod: true },
    })
    if (!evidenceFile || evidenceFile.assessmentId !== lead.assessmentId) {
      return res.status(404).json({ error: 'Evidence file not found on this case.' })
    }
    if (evidenceFile.uploadMethod === 'esign') {
      return res.status(409).json({ error: 'Signed documents are the executed record and cannot be deleted or replaced.' })
    }

    if (evidenceFile.filePath) {
      try {
        const fs = await import('fs')
        if (fs.existsSync(evidenceFile.filePath)) fs.unlinkSync(evidenceFile.filePath)
      } catch (fsErr: any) {
        logger.warn('Could not remove physical evidence file', { fileId, error: fsErr?.message })
      }
    }

    await prisma.evidenceFile.delete({ where: { id: fileId } })

    if (evidenceFile.assessmentId) {
      void runCaseRecalculation(evidenceFile.assessmentId, 'document_deleted')
    }

    res.json({ message: 'Evidence file deleted successfully' })
  } catch (error: any) {
    logger.error('Attorney lead evidence delete failed', { error: error.message })
    res.status(500).json({ error: 'Failed to delete document' })
  }
})

// Case Insights - Medical Chronology, Case Preparation, Settlement Benchmarks (for accepted leads)
router.get('/leads/:leadId/medical-chronology', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const assessment = await prisma.assessment.findUnique({
      where: { id: auth.lead.assessmentId },
      include: { evidenceFiles: true, user: { select: { id: true } } }
    })
    const medicalSharing = buildMedicalSharingStatus(assessment)
    if (!medicalSharing.canShareMedicalData) {
      return res.json({ chronology: [], summary: null, medicalSharing })
    }
    const [chronology, summary] = await Promise.all([
      buildMedicalChronology(auth.lead.assessmentId),
      buildMedicalChronologySummary(auth.lead.assessmentId),
    ])
    res.json({ chronology, summary, medicalSharing })
  } catch (error: any) {
    logger.error('Failed to get medical chronology', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to get medical chronology' })
  }
})

/** Cases whose records have been read for findings since this process started. */
const medicalFindingsBackfilled = new Set<string>()

router.get('/leads/:leadId/medical-overview', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const assessmentId = auth.lead.assessmentId
    const medicalSharing = await findingsSharing(assessmentId)
    const overview = await buildMedicalOverview(assessmentId, { canShareMedical: medicalSharing.canShareMedicalData })

    // Records uploaded before rule-based findings existed were never read for
    // them, so the review queue would sit empty beside a full chronology.
    let scanning = false
    if (medicalSharing.canShareMedicalData && !medicalFindingsBackfilled.has(assessmentId)) {
      medicalFindingsBackfilled.add(assessmentId)
      const categories = categoriesForKinds(['treatment_visit', 'medical_charge'])
      const [files, read] = await Promise.all([
        prisma.evidenceFile.findMany({ where: { assessmentId, category: { in: categories } }, select: { id: true } }),
        (prisma as any).documentFinding.findMany({
          where: { assessmentId, kind: { in: ['treatment_visit', 'medical_charge'] } },
          select: { evidenceFileId: true },
          distinct: ['evidenceFileId'],
        }),
      ])
      const readIds = new Set((read as any[]).map((r) => r.evidenceFileId))
      const unread = files.filter((f) => !readIds.has(f.id))
      if (unread.length) {
        scanning = true
        void (async () => {
          for (const f of unread) await rescanCaseDocuments(assessmentId, categories, f.id)
        })().catch((error: any) => logger.warn('Medical findings backfill failed', { assessmentId, error: error?.message }))
      }
    }
    res.json({ ...overview, scanning, medicalSharing })
  } catch (error: any) {
    logger.error('Failed to build medical overview', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to build medical overview' })
  }
})

router.get('/leads/:leadId/case-preparation', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const preparation = await computeCasePreparation(auth.lead.assessmentId)
    res.json(preparation)
  } catch (error: any) {
    logger.error('Failed to get case preparation', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to get case preparation' })
  }
})

router.get('/leads/:leadId/settlement-benchmarks', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const benchmarks = await getSettlementBenchmarks(auth.lead.assessmentId)
    res.json({ benchmarks })
  } catch (error: any) {
    logger.error('Failed to get settlement benchmarks', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to get settlement benchmarks' })
  }
})

// Case intake & import endpoints

/**
 * The firm's name, for the claimant invite's "X at Y is using ClearCaseIQ" line.
 *
 * Best-effort and nullable: a solo has no firm row, and the invite reads fine
 * naming only the attorney. Never worth failing a case create over.
 */
async function firmNameFor(lawFirmId: string | null | undefined): Promise<string | null> {
  if (!lawFirmId) return null
  const firm = await prisma.lawFirm
    .findUnique({ where: { id: lawFirmId }, select: { name: true } })
    .catch(() => null)
  return firm?.name || null
}

router.post('/intake/manual', authMiddleware, async (req: any, res) => {
  try {
    const payload = intakeManualSchema.parse(req.body || {})
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    // A fully-formed case, owned by this attorney from birth. The old helper
    // wrote a bare DRAFT Assessment with no LeadSubmission, which meant the
    // attorney could not see the case they had just created.
    const created = await createAttorneyOwnedCase(
      {
        claimType: payload.claimType,
        venueState: payload.venueState.toUpperCase(),
        venueCounty: payload.venueCounty || null,
        incidentDate: payload.incidentDate,
        narrative: payload.narrative,
        plaintiffFirstName: payload.plaintiffFirstName,
        plaintiffLastName: payload.plaintiffLastName,
        plaintiffEmail: payload.plaintiffEmail,
        plaintiffPhone: payload.plaintiffPhone,
      },
      { attorneyId: auth.attorney.id, lawFirmId: auth.attorney.lawFirmId ?? null, createdByUserId: req.user?.id ?? null },
      'manual',
    )
    const assessment = {
      id: created.assessmentId,
      claimType: payload.claimType,
      venueState: payload.venueState.toUpperCase(),
    }
    // A claim link, not the anonymous `/evidence-upload/:id` page this used to
    // send. That page let the claimant drop files on the case but created no
    // account, so the case stayed on the synthetic shadow owner and every other
    // claimant-facing surface — dashboard, messaging, document requests, fact
    // confirmations — still had nobody to talk to. Registering through the claim
    // link moves the case onto their real account and opens all of it, uploads
    // included.
    const inviteLink = claimantInviteUrl(assessment.id)
    const invite = payload.sendInvite
      ? await inviteClaimantToCase({
          assessmentId: assessment.id,
          email: payload.plaintiffEmail,
          firstName: payload.plaintiffFirstName,
          attorneyName: auth.attorney.name,
          attorneyEmail: auth.attorney.email,
          firmName: await firmNameFor(auth.attorney.lawFirmId),
        })
      : null
    const inviteRequested = Boolean(invite?.sent)
    await prisma.caseIntakeRequest.create({
      data: {
        attorneyId: auth.attorney.id,
        assessmentId: assessment.id,
        kind: 'manual',
        payload: JSON.stringify({
          template: payload.template || null,
          claimType: assessment.claimType,
          venueState: assessment.venueState,
          notes: payload.notes || null,
          plaintiffFirstName: payload.plaintiffFirstName || null,
          plaintiffLastName: payload.plaintiffLastName || null,
          plaintiffEmail: payload.plaintiffEmail || null,
          plaintiffPhone: payload.plaintiffPhone || null,
          inviteSent: inviteRequested,
          inviteLink
        })
      }
    })
    res.json({
      assessmentId: assessment.id,
      referenceCode: created.referenceCode,
      claimType: assessment.claimType,
      venueState: assessment.venueState,
      notes: payload.notes || null,
      plaintiffEmail: payload.plaintiffEmail || null,
      inviteSent: inviteRequested,
      // Named rather than left as a bare `inviteSent: false`, which reads as a
      // failure when the usual cause is that the attorney recorded no email.
      inviteSkipped: invite?.skipped ?? null,
      inviteLink
    })
  } catch (error: any) {
    // A validation failure names the field; anything else is ours. Returning
    // 400 for both told an attorney their input was wrong when the database
    // had rejected the write.
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid case details', details: error.flatten() })
    }
    logger.error('Failed to create manual intake', { error: error.message, stack: error.stack })
    res.status(500).json({ error: 'Failed to create the case' })
  }
})

router.post('/intake/from-lead', authMiddleware, async (req: any, res) => {
  try {
    const payload = intakeFromLeadSchema.parse(req.body || {})
    const auth = await getAuthorizedLead(req, payload.leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    await prisma.caseIntakeRequest.create({
      data: {
        attorneyId: auth.attorney.id,
        assessmentId: auth.lead.assessmentId,
        leadId: auth.lead.id,
        kind: 'from_lead',
        payload: JSON.stringify({
          leadId: auth.lead.id,
          assessmentId: auth.lead.assessmentId
        })
      }
    })
    res.json({ assessmentId: auth.lead.assessmentId })
  } catch (error: any) {
    logger.error('Failed to convert lead to case', { error: error.message })
    res.status(400).json({ error: 'Failed to convert lead to case' })
  }
})

router.post('/intake/clone-template', authMiddleware, async (req: any, res) => {
  try {
    const payload = intakeTemplateSchema.parse(req.body || {})
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    // The template only picks the claim type. Venue and incident date still
    // have to come from the attorney: this endpoint used to accept neither and
    // produced a case with a guessed claim type, California as the venue and
    // today as the incident date, none of which anyone had said.
    const created = await createAttorneyOwnedCase(
      {
        claimType: getTemplateClaimType(payload.template),
        venueState: payload.venueState.toUpperCase(),
        venueCounty: payload.venueCounty || null,
        incidentDate: payload.incidentDate,
      },
      { attorneyId: auth.attorney.id, lawFirmId: auth.attorney.lawFirmId ?? null, createdByUserId: req.user?.id ?? null },
      'manual',
    )
    await prisma.caseIntakeRequest.create({
      data: {
        attorneyId: auth.attorney.id,
        assessmentId: created.assessmentId,
        kind: 'clone_template',
        payload: JSON.stringify({
          template: payload.template,
          claimType: getTemplateClaimType(payload.template),
          venueState: payload.venueState.toUpperCase()
        })
      }
    })
    res.json({
      assessmentId: created.assessmentId,
      referenceCode: created.referenceCode,
      template: payload.template
    })
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid case details', details: error.flatten() })
    }
    logger.error('Failed to clone intake template', { error: error.message, stack: error.stack })
    res.status(500).json({ error: 'Failed to create the case' })
  }
})

/**
 * The related tables in an upload, when it is a whole-matter package rather
 * than a flat list of cases. Null for anything the basic importer should read.
 */
function readMatterPackage(file: Express.Multer.File): MatterPackageTables | null {
  try {
    const extension = path.extname(file.originalname).toLowerCase()
    if (['.xlsx', '.xls'].includes(extension)) {
      const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: true })
      const sheets = Object.fromEntries(
        workbook.SheetNames.map((name) => [
          name,
          XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[name], { defval: '', raw: false }),
        ]),
      )
      return detectMatterPackageFromSheets(sheets)
    }
    const text = file.buffer.toString('utf8')
    const trimmed = text.replace(/^\uFEFF/, '').trimStart()
    if (!trimmed.startsWith('{')) return null
    return detectMatterPackage(JSON.parse(trimmed))
  } catch {
    return null
  }
}

function mergeMatterTables(target: MatterPackageTables, found: MatterPackageTables) {
  for (const [kind, rows] of Object.entries(found) as Array<[keyof MatterPackageTables, any[]]>) {
    if (kind === 'unrecognized') {
      target.unrecognized = [...(target.unrecognized ?? []), ...rows]
    } else {
      ;(target as any)[kind] = [...((target as any)[kind] ?? []), ...rows]
    }
  }
}

/**
 * Read all selected exports as one package.
 *
 * Clio exports one CSV per table (`matters.csv`, `contacts.csv`, `tasks.csv`,
 * etc.). Looking at each file alone cannot identify a package: only the whole
 * selection has both the matter spine and its related records.
 */
function readMatterPackageFiles(files: Express.Multer.File[]): {
  tables: MatterPackageTables | null
  unreadable: string[]
} {
  const tables: MatterPackageTables = {}
  const namedTables: Record<string, Record<string, string>[]> = {}
  const unreadable: string[] = []
  let foundAny = false

  for (const file of files) {
    const packaged = readMatterPackage(file)
    if (packaged) {
      mergeMatterTables(tables, packaged)
      foundAny = true
      continue
    }

    const parsed = parseImportFile(file)
    if (parsed.unsupportedReason) {
      unreadable.push(file.originalname)
      continue
    }
    namedTables[file.originalname] = [
      ...(namedTables[file.originalname] ?? []),
      ...parsed.rows,
    ]
  }

  const separateCsvTables = detectMatterPackageFromSheets(namedTables)
  if (separateCsvTables) {
    mergeMatterTables(tables, separateCsvTables)
    foundAny = true
  } else {
    unreadable.push(...Object.keys(namedTables))
  }

  return { tables: foundAny ? tables : null, unreadable }
}

function matterPackageSummary(plan: MatterPackagePlan) {
  return {
    matterCount: plan.matters.length,
    tablesFound: plan.tablesFound,
    unrecognizedTables: plan.unrecognizedTables,
    matters: plan.matters.map((m) => ({
      externalId: m.externalId,
      label: m.label,
      counts: bundleCounts(m),
    })),
  }
}

const matterImportSchema = z.object({
  source: z.enum(INTAKE_IMPORT_SOURCES),
  dryRun: z.coerce.boolean().optional(),
  // What to do with a matter already imported from the same export: leave it,
  // or add only the related records that were not imported before.
  duplicateMode: z.enum(['skip', 'merge']).optional(),
})

/**
 * Complete matter migration: a relational package (JSON `tables.*`, or a
 * workbook with one sheet per table) imported as cases with their contacts,
 * insurance, medical visits and bills, liens, expenses, negotiations, tasks,
 * notes, timeline and document metadata attached.
 *
 * `dryRun` returns the relational preview with validation; the commit returns a
 * per-matter report. Matters with blocking errors are never written.
 */
router.post('/intake/import-matter', authMiddleware, intakeImportUpload.array('files', 25), async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const payload = matterImportSchema.parse({
      source: req.body?.source,
      dryRun: parseBoolean(req.body?.dryRun, false),
      duplicateMode: req.body?.duplicateMode || undefined,
    })
    const uploadedFiles = (req.files || []) as Express.Multer.File[]
    if (uploadedFiles.length === 0) return res.status(400).json({ error: 'No file was uploaded.' })

    const { tables, unreadable } = readMatterPackageFiles(uploadedFiles)
    if (!tables) {
      return res.status(400).json({
        error:
          'No matter package found. Select the related CMS CSV files together (including the matters, cases, or projects table), use a workbook with one sheet per table, or upload packaged JSON. Use Basic case import for one row per case.',
      })
    }

    const fallbackState = stateCode(auth.attorney.barState) ?? null
    const plan = buildMatterPackagePlan(tables, { fallbackState })
    const owner = {
      attorneyId: auth.attorney.id,
      lawFirmId: auth.firm.lawFirmId ?? auth.attorney.lawFirmId ?? null,
      createdByUserId: req.user?.id ?? null,
    }
    const duplicateMode = payload.duplicateMode ?? 'skip'

    const existing = new Map<string, string>()
    for (const m of plan.matters) {
      const found = await findExistingImportedCase({ importSource: payload.source, externalId: m.externalId }, owner)
      if (found) existing.set(m.externalId, found.id)
    }

    const matters = plan.matters.map((m) => {
      const importable = matterIsImportable(m)
      const existingAssessmentId = existing.get(m.externalId) ?? null
      return {
        externalId: m.externalId,
        label: m.label,
        claimType: m.claimType,
        incidentDate: m.incidentDate,
        incidentDateAmbiguous: m.incidentDateAmbiguous,
        venueState: m.venueState,
        venueCounty: m.venueCounty,
        clientName: m.client ? [m.client.firstName, m.client.lastName].filter(Boolean).join(' ') : null,
        clientEmail: m.client?.email ?? null,
        counts: bundleCounts(m),
        issues: m.issues,
        importable,
        existingAssessmentId,
        action: !importable ? 'blocked' : existingAssessmentId ? (duplicateMode === 'merge' ? 'merge' : 'skip') : 'create',
      }
    })
    const recordErrors = plan.issues.filter((i) => i.severity === 'error')

    const base = {
      dryRun: Boolean(payload.dryRun),
      source: payload.source,
      duplicateMode,
      tablesFound: plan.tablesFound,
      unrecognizedTables: plan.unrecognizedTables,
      unreadableFiles: unreadable,
      issues: plan.issues,
      matters,
      skippedRecordCount: recordErrors.length,
    }
    if (payload.dryRun) return res.json(base)

    const sourceChecksum = matterPackageChecksum(uploadedFiles)
    const importRun = await startOrResumeMatterImport({
      ownerKey: importOwnerKeyFor(owner),
      attorneyId: auth.attorney.id,
      source: payload.source,
      sourceChecksum,
      duplicateMode,
      externalIds: plan.matters.map((matter) => matter.externalId),
    })
    const importId = importRun.id
    const runMatters = new Map<string, any>(
      importRun.matters.map((matter: any) => [matter.externalId, matter]),
    )
    const actorName = auth.attorney.name || [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || null
    const report: MatterImportReport[] = []
    for (const bundle of plan.matters) {
      const runMatter = runMatters.get(bundle.externalId)
      if (!runMatter) throw new Error(`Import checkpoint missing for matter ${bundle.externalId}`)
      if (runMatter.status === 'completed' && runMatter.report) {
        report.push(runMatter.report as MatterImportReport)
        continue
      }
      if (!matterIsImportable(bundle)) {
        const blocked: MatterImportReport = {
          externalId: bundle.externalId,
          label: bundle.label,
          outcome: 'failed',
          assessmentId: null,
          imported: EMPTY_BUNDLE_COUNTS,
          alreadyImported: 0,
          reason: bundle.issues.filter((i) => i.severity === 'error').map((i) => i.message).join(' '),
        }
        report.push(blocked)
        await checkpointMatterImport(importId, runMatter.id, blocked)
        continue
      }
      const matterReport = await importMatterBundle({
        bundle,
        source: payload.source,
        owner,
        attorneyId: auth.attorney.id,
        importId,
        actor: { userId: req.user?.id ?? null, name: actorName, email: auth.attorney.email ?? null },
        existingAssessmentId: existing.get(bundle.externalId) ?? null,
        mode: duplicateMode,
        runId: importId,
        runMatterId: runMatter.id,
      })
      report.push(matterReport)
      await checkpointMatterImport(importId, runMatter.id, matterReport)
    }
    const finishedRun = await finishMatterImport(importId)

    logger.info('Matter package import finished', {
      importId,
      attorneyId: auth.attorney.id,
      outcomes: report.map((r) => r.outcome),
    })
    res.json({
      ...base,
      importId,
      importStatus: finishedRun.status,
      sourceChecksum,
      reconciliation: finishedRun.reconciliation,
      report,
    })

    // External effects are withheld while a run is partial, so rollback never
    // has to pretend an e-sign request or outbound sync did not happen.
    if (finishedRun.status === 'completed') {
      for (const item of report.filter((row) =>
        Boolean(row.assessmentId && (row.outcome === 'created' || row.outcome === 'merged')),
      )) {
        void recordCaseChange({
          assessmentId: item.assessmentId!,
          source: 'cms_inbound',
          action: item.outcome === 'merged' ? 'matter_import_merged' : 'matter_imported',
          entityType: 'assessment',
          entityId: item.assessmentId!,
          summary: `${item.outcome === 'merged' ? 'Merged' : 'Imported'} ${payload.source} matter ${item.externalId}`,
          actor: { type: 'user', id: req.user?.id ?? undefined, label: actorName ?? undefined },
        })
      }
      void runImportedCaseIntakeHooksForBatch(
        report.filter((r) => r.outcome === 'created' && r.assessmentId).map((r) => r.assessmentId!),
        {
          attorneyId: auth.attorney.id,
          lawFirmId: auth.attorney.lawFirmId ?? null,
          actorUserId: req.user?.id ?? null,
          actorName,
        },
      )
    }
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid import request', details: error.flatten() })
    }
    logger.error('Matter package import failed', { error: error.message, stack: error.stack })
    res.status(500).json({ error: 'Could not import the matter package' })
  }
})

router.post('/intake/import-matter/:importId/rollback', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const owner = {
      attorneyId: auth.attorney.id,
      lawFirmId: auth.firm.lawFirmId ?? auth.attorney.lawFirmId ?? null,
      createdByUserId: req.user?.id ?? null,
    }
    const run = await rollbackMatterImport(String(req.params.importId), importOwnerKeyFor(owner))
    res.json({ importId: run.id, status: run.status, rolledBackAt: run.rolledBackAt })
  } catch (error: any) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'Import run not found') return res.status(404).json({ error: message })
    if (
      message === 'Import rollback is already in progress' ||
      message === 'A completed import cannot be rolled back after external intake actions have started'
    ) return res.status(409).json({ error: message })
    logger.error('Matter package rollback failed', { importId: req.params.importId, error: message })
    res.status(500).json({ error: 'Could not roll back the matter import' })
  }
})

/**
 * Column names and a few rows, so the mapping screen has something to show.
 *
 * This exists because the browser used to parse the file itself, with a second
 * hand-written parser that was weaker than this one in every direction: it
 * refused Excel outright, decided the format from the file extension, did not
 * strip a byte order mark, and cut the file into lines before honouring
 * quotes. So the screen an attorney maps their columns on could disagree with
 * the import that followed it — or refuse a file the import would have taken.
 *
 * One parser, on this side, asked the same question. The mapping screen now
 * sees exactly what the import will see, including workbooks.
 */
router.post('/intake/parse-preview', authMiddleware, intakeImportUpload.array('files', 25), async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const uploadedFiles = (req.files || []) as Express.Multer.File[]
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: 'No file was uploaded.' })
    }

    const fallbackState = stateCode(auth.attorney.barState) ?? null
    const collection = readMatterPackageFiles(uploadedFiles)
    const collectionSummary = collection.tables
      ? matterPackageSummary(buildMatterPackagePlan(collection.tables, { fallbackState }))
      : null
    const files = uploadedFiles.map((file) => {
      const parsed = parseImportFile(file)
      const pkg = readMatterPackage(file)
      return {
        fileName: parsed.fileName,
        headers: parsed.headers,
        // Enough to check a mapping against, not the whole caseload: this
        // response only draws a table of examples.
        rows: parsed.rows.slice(0, 25),
        rowCount: parsed.rows.length,
        unsupportedReason: parsed.unsupportedReason ?? null,
        // A relational package flattened above reads as one meaningless row;
        // this tells the screen to offer the complete migration instead.
        matterPackage: pkg ? matterPackageSummary(buildMatterPackagePlan(pkg, { fallbackState })) : null,
      }
    })

    res.json({ files, matterPackage: collectionSummary })
  } catch (error: any) {
    logger.error('Failed to parse an import file for preview', { error: error.message })
    res.status(500).json({ error: 'Could not read that file' })
  }
})

router.post('/intake/import', authMiddleware, intakeImportUpload.array('files', 10), async (req: any, res) => {
  try {
    const uploadedFiles = (req.files || []) as Express.Multer.File[]
    const bodyFiles = Array.isArray(req.body?.files) ? req.body.files : undefined
    // Mapping arrives as a JSON string over multipart, or as an object on the
    // JSON path. Parse defensively so a malformed value can't 500 the import.
    let mapping: Record<string, string> | undefined
    const rawMapping = req.body?.mapping
    if (typeof rawMapping === 'string' && rawMapping.trim()) {
      try {
        const parsed = JSON.parse(rawMapping)
        if (parsed && typeof parsed === 'object') mapping = parsed
      } catch {
        mapping = undefined
      }
    } else if (rawMapping && typeof rawMapping === 'object') {
      mapping = rawMapping
    }
    const payload = intakeImportSchema.parse({
      ...(req.body || {}),
      includeHistory: parseBoolean(req.body?.includeHistory, true),
      includeTasks: parseBoolean(req.body?.includeTasks, true),
      includeMedical: parseBoolean(req.body?.includeMedical, true),
      files: bodyFiles,
      mapping,
    })
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const importId = crypto.randomUUID()
    const parsedFiles = uploadedFiles.map((file) => parseImportFile(file))
    const fileRows = parsedFiles.flatMap((file) => file.rows.map((row) => ({ fileName: file.fileName, row })))
    const uploadedFileSummaries = uploadedFiles.map((file) => ({
      name: file.originalname,
      size: file.size,
      mimetype: file.mimetype,
    }))
    const metadataFiles = payload.files || []
    const fileSummaries = uploadedFileSummaries.length > 0 ? uploadedFileSummaries : metadataFiles
    const unsupportedFiles = parsedFiles
      .filter((file) => file.unsupportedReason)
      .map((file) => ({ name: file.fileName, reason: file.unsupportedReason }))
    // Carries the claimant's contact details, so the post-commit invite does not
    // have to read back every case it just wrote.
    const createdAssessments: Array<{
      id: string
      fileName?: string
      externalId: string | null
      plaintiffEmail: string | null
      plaintiffFirstName: string | null
    }> = []
    let inviteResult: ClaimantInviteBatchResult | null = null
    /**
     * Rows we would have had to invent a fact to create.
     *
     * Reported back rather than skipped silently, and skipped rather than
     * filled in: an imported case with a made-up incident date carries a
     * statute-of-limitations deadline nobody has, which is worse than a case
     * that failed to import and said so.
     */
    const skippedRows: Array<{ fileName: string; externalId: string | null; reason: string }> = []
    /**
     * Rows the firm already has, matched either on the export's own matter id
     * or on the claimant's email and date of loss. Carries the reason, because
     * the two are different mistakes: a re-uploaded export against a client
     * entered twice.
     */
    const duplicateRows: Array<{
      fileName: string
      externalId: string | null
      assessmentId: string
      reason: string
    }> = []
    /**
     * Rows for a client the firm already has, but a different incident. These
     * are imported — a returning client is a second matter — and reported so
     * the attorney can say otherwise.
     */
    const secondMatterRows: Array<{
      fileName: string
      externalId: string | null
      assessmentId: string
      notice: string
    }> = []
    /**
     * Rows whose date could have been read the other way round, e.g.
     * `03/04/2026`. Imported as month-first, which is the right guess for a US
     * firm and the wrong one for an export from anywhere else — and only the
     * attorney knows which their CMS produced.
     */
    const ambiguousDateRows: Array<{
      fileName: string
      externalId: string | null
      incidentDate: string
    }> = []
    const owner = {
      attorneyId: auth.attorney.id,
      // The firm whose caseload the importer sees; `Attorney.lawFirmId` can name another.
      lawFirmId: auth.firm.lawFirmId ?? auth.attorney.lawFirmId ?? null,
      createdByUserId: req.user?.id ?? null,
    }
    /**
     * External ids already seen in this upload.
     *
     * The unique index catches a re-upload, but not the same id appearing
     * twice inside one file — a common shape when an export is joined against
     * another table and fans out a row per document.
     */
    const seenExternalIds = new Set<string>()

    // --- Plan -------------------------------------------------------------
    // Decide the fate of every row before writing any of them. Separating the
    // decisions from the writes is what makes both the dry run and the
    // all-or-nothing commit below possible, and it means the duplicate check
    // sees a consistent picture rather than racing the rows in front of it.
    // `incidentDate` is required here rather than optional: rows without one
    // are diverted to `skippedRows` below, so everything that reaches the plan
    // has a date, and the commit should not have to re-check that.
    const plan: Array<{
      fileName: string
      importedCase: NormalizedImportedCase & { incidentDate: string }
    }> = []
    // One query, not one per row: the claimant's email is not a column
    // anywhere, so matching on it means reading this firm's active caseload and
    // indexing it here. See `import-claimant-match.ts`.
    const existingByEmail = await indexActiveCasesByEmail(owner)
    /** Emails claimed earlier in this same upload, keyed with the date of loss. */
    const seenEmailKeys = new Set<string>()

    for (const item of fileRows) {
      const importedCase = normalizeImportedCase(payload.source, item.row, payload.mapping)
      if (!importedCase.incidentDate) {
        skippedRows.push({
          fileName: item.fileName,
          externalId: importedCase.externalId,
          // The parser's own words. "No incident date" on a row whose date
          // column holds `45000` or `13/45/2026` told the attorney nothing
          // they could act on.
          reason:
            importedCase.incidentDateIssue ??
            'No incident date. Map a date column, or add one to the row.',
        })
        continue
      }
      if (importedCase.incidentDateAmbiguous) {
        ambiguousDateRows.push({
          fileName: item.fileName,
          externalId: importedCase.externalId,
          incidentDate: importedCase.incidentDate,
        })
      }
      if (importedCase.externalId) {
        if (seenExternalIds.has(importedCase.externalId)) {
          skippedRows.push({
            fileName: item.fileName,
            externalId: importedCase.externalId,
            reason: 'This external ID appears more than once in the upload.',
          })
          continue
        }
        seenExternalIds.add(importedCase.externalId)
        // Re-uploading the same export used to duplicate the whole caseload,
        // because the external id lived in a JSON blob nothing could key on.
        const already = await findExistingImportedCase(
          { importSource: payload.source, externalId: importedCase.externalId },
          owner,
        )
        if (already) {
          duplicateRows.push({
            fileName: item.fileName,
            externalId: importedCase.externalId,
            assessmentId: already.id,
            reason: 'This case has already been imported from the same export.',
          })
          continue
        }
      }

      // The email check, for the rows the external id could not speak for —
      // which is most of them, since a hand-built spreadsheet rarely carries a
      // matter id. Matched on email *and* date of loss: a returning client with
      // a new accident is a second matter, not a duplicate, and refusing it
      // would be its own bug.
      const emailKey = normalizeClaimantEmail(importedCase.plaintiffEmail)
      if (emailKey) {
        const withinUpload = `${emailKey}|${importedCase.incidentDate}`
        if (seenEmailKeys.has(withinUpload)) {
          skippedRows.push({
            fileName: item.fileName,
            externalId: importedCase.externalId,
            reason: `${importedCase.plaintiffEmail} appears more than once in this upload with the same date of loss.`,
          })
          continue
        }
        seenEmailKeys.add(withinUpload)

        const match = matchExistingClaimant(existingByEmail, emailKey, importedCase.incidentDate)
        if (match.kind === 'duplicate') {
          duplicateRows.push({
            fileName: item.fileName,
            externalId: importedCase.externalId,
            assessmentId: match.existing.assessmentId,
            reason: duplicateReason(match.existing, importedCase.incidentDate),
          })
          continue
        }
        if (match.kind === 'second_matter') {
          secondMatterRows.push({
            fileName: item.fileName,
            externalId: importedCase.externalId,
            assessmentId: match.existing.assessmentId,
            notice: secondMatterNotice(match.existing, importedCase.incidentDate),
          })
        }
      }

      plan.push({
        fileName: item.fileName,
        importedCase: { ...importedCase, incidentDate: importedCase.incidentDate },
      })
    }

    // --- Preview ----------------------------------------------------------
    if (payload.dryRun) {
      return res.json({
        importId,
        dryRun: true,
        willCreateCount: plan.length,
        duplicateCount: duplicateRows.length,
        skippedCount: skippedRows.length,
        // Worth saying before the attorney commits, whether or not they intend
        // to send invites: the claimant's email is the only join key we have, so
        // a row imported without one can never be claimed by its owner, by the
        // invite or by any other route. It is a fixable column-mapping mistake
        // right up until the import is written.
        noEmailCount: plan.filter(({ importedCase }) => !importedCase.plaintiffEmail).length,
        // Clients the firm already has, being imported again for a different
        // incident. Not an error, but the one case where "import succeeded" on
        // its own would be misleading.
        secondMatterCount: secondMatterRows.length,
        secondMatterRows,
        // Dates read month-first that could have been day-first. Worth seeing
        // before the commit, because afterwards every SOL deadline on those
        // cases is computed from the guess.
        ambiguousDateCount: ambiguousDateRows.length,
        ambiguousDateRows,
        // A sample rather than the whole file: enough for the attorney to see
        // how their columns were read, without returning 500 clients' details
        // to render a confirmation screen.
        preview: plan.slice(0, 25).map(({ fileName, importedCase }) => ({
          fileName,
          externalId: importedCase.externalId,
          claimType: importedCase.claimType,
          venueState: importedCase.venueState,
          incidentDate: importedCase.incidentDate,
          plaintiffName: [importedCase.plaintiffFirstName, importedCase.plaintiffLastName]
            .filter(Boolean)
            .join(' '),
          // After the Medical checkbox, so the preview lists what will be
          // written rather than what was found in the file.
          mappedFields: Object.keys(
            importableFactPaths(importedCase.factPaths, payload.includeMedical ?? true),
          ),
          injuryCount: importedCase.injuryDiagnoses.length,
          negotiationCount: (payload.includeHistory ?? true) ? importedCase.negotiation.length : 0,
        })),
        duplicateRows,
        skippedRows,
        source: payload.source,
        files: fileSummaries,
        unsupportedFiles,
      })
    }

    // --- Commit -----------------------------------------------------------
    // One transaction for the whole file. Rows used to be written serially
    // with no rollback, so a 500-case import that failed at row 300 left 299
    // cases behind and no record of which ones.
    if (plan.length > 0) {
      await prisma.$transaction(
        async (tx) => {
          for (const { fileName, importedCase } of plan) {
            const created = await createAttorneyOwnedCase(
              {
                claimType: importedCase.claimType,
                venueState: importedCase.venueState,
                venueCounty: importedCase.venueCounty,
                plaintiffFirstName: importedCase.plaintiffFirstName,
                plaintiffLastName: importedCase.plaintiffLastName,
                plaintiffEmail: importedCase.plaintiffEmail,
                plaintiffPhone: importedCase.plaintiffPhone,
                plaintiffAddressLine1: importedCase.plaintiffAddressLine1,
                plaintiffCity: importedCase.plaintiffCity,
                plaintiffPostalCode: importedCase.plaintiffPostalCode,
                incidentDate: importedCase.incidentDate,
                narrative: importedCase.narrative,
                injuryDiagnoses: importedCase.injuryDiagnoses,
                importSource: payload.source,
                externalId: importedCase.externalId,
                rawImport: importedCase.raw,
                factPaths: importableFactPaths(importedCase.factPaths, payload.includeMedical ?? true),
              },
              owner,
              'import',
              tx,
            )
            await tx.caseIntakeRequest.create({
              data: {
                attorneyId: auth.attorney.id,
                assessmentId: created.assessmentId,
                kind: 'import',
                source: payload.source,
                status: 'imported',
                payload: JSON.stringify({
                  importId,
                  source: payload.source,
                  externalId: importedCase.externalId,
                  fileName,
                  includeHistory: payload.includeHistory ?? true,
                  includeTasks: payload.includeTasks ?? true,
                  includeMedical: payload.includeMedical ?? true,
                  notes: payload.notes || null,
                  importedCase,
                  files: fileSummaries,
                })
              }
            })
            // Prior offers and demands, so the negotiation tab does not open
            // empty on a case the firm has already been working for months.
            if ((payload.includeHistory ?? true) && importedCase.negotiation.length > 0) {
              await tx.negotiationEvent.createMany({
                data: importedCase.negotiation.map((event) => ({
                  assessmentId: created.assessmentId,
                  eventType: event.eventType,
                  amount: event.amount,
                  // Falls back to the incident date rather than now(): dating
                  // a two-year-old offer to today would make every imported
                  // case look like it moved this morning.
                  eventDate: event.eventDate ?? new Date(importedCase.incidentDate),
                  status: 'open',
                  counterpartyType: event.eventType === 'offer' ? 'insurer' : 'claimant',
                  insurerName: importedCase.factPaths['insurance.defendant_carrier'] || null,
                  notes: `Imported from ${payload.source}.`,
                })),
              })
            }
            if (payload.includeTasks && importedCase.taskTitle) {
              await tx.caseTask.create({
                data: {
                  assessmentId: created.assessmentId,
                  title: importedCase.taskTitle,
                  dueDate: importedCase.taskDueDate || null,
                  priority: 'medium',
                  status: 'open',
                }
              })
            }
            await tx.caseNote.create({
              data: {
                assessmentId: created.assessmentId,
                authorName: auth.attorney.name || null,
                authorEmail: auth.attorney.email || null,
                noteType: 'update',
                message: [
                  `${payload.source} import`,
                  importedCase.narrative,
                  payload.notes ? `Import notes: ${payload.notes}` : '',
                  importedCase.externalId ? `External ID: ${importedCase.externalId}` : '',
                ].filter(Boolean).join('\n\n') || `Imported from ${payload.source}.`,
              }
            })
            createdAssessments.push({
              id: created.assessmentId,
              fileName,
              externalId: importedCase.externalId,
              plaintiffEmail: importedCase.plaintiffEmail || null,
              plaintiffFirstName: importedCase.plaintiffFirstName || null,
            })
          }
        },
        // The default 5s ceiling is far too low for a few hundred rows, and
        // blowing it would roll back an import that was otherwise fine.
        { maxWait: 15_000, timeout: 120_000 },
      )

      // After the commit, deliberately. Reference codes and valuations are
      // self-healing on read, so they must not extend the transaction or
      // strand a code on a case that rolled away.
      await finalizeAttorneyCases(createdAssessments.map((entry) => entry.id))

      void runImportedCaseIntakeHooksForBatch(
        createdAssessments.map((entry) => entry.id),
        {
          attorneyId: auth.attorney.id,
          lawFirmId: auth.attorney.lawFirmId ?? null,
          actorUserId: req.user?.id ?? null,
          actorName: auth.attorney.name || null,
        },
      )

      // Also after the commit, and for the same reason: mail must not be sent
      // for cases a rollback would have taken away. Every outcome is a count
      // rather than an error — the common one is a row whose export carried no
      // email address.
      if (payload.sendInvites) {
        const firmName = await firmNameFor(auth.attorney.lawFirmId)
        inviteResult = await inviteClaimants(
          createdAssessments.map((entry) => ({
            assessmentId: entry.id,
            email: entry.plaintiffEmail,
            firstName: entry.plaintiffFirstName,
            attorneyName: auth.attorney.name,
            attorneyEmail: auth.attorney.email,
            firmName,
          })),
        )
      }
    }

    // A parse that produced no rows used to create one placeholder case
    // anyway — a junk record with a guessed claim type and venue, attributed
    // to an import that imported nothing. Every XLSX upload took that branch,
    // because XLSX is accepted and never parsed. Refuse instead, and say which
    // files could not be read.
    if (createdAssessments.length === 0) {
      // Everything already on file is a success, not a failure: it is what a
      // second upload of the same export should do.
      if (duplicateRows.length > 0 && skippedRows.length === 0 && unsupportedFiles.length === 0) {
        return res.json({
          importId,
          assessmentIds: [],
          createdCount: 0,
          duplicateCount: duplicateRows.length,
          duplicateRows,
          skippedRows,
          secondMatterCount: 0,
          secondMatterRows: [],
          ambiguousDateCount: ambiguousDateRows.length,
          ambiguousDateRows,
          source: payload.source,
          files: fileSummaries,
          unsupportedFiles,
        })
      }
      return res.status(422).json({
        error:
          unsupportedFiles.length > 0
            ? 'None of those files could be read.'
            : 'No rows could be imported from those files.',
        importId,
        createdCount: 0,
        duplicateCount: duplicateRows.length,
        duplicateRows,
        files: fileSummaries,
        unsupportedFiles,
        skippedRows,
      })
    }

    res.json({
      importId,
      assessmentId: createdAssessments[0]?.id,
      assessmentIds: createdAssessments.map((assessment) => assessment.id),
      createdCount: createdAssessments.length,
      // Null when invites were not requested, so the UI can tell "none sent"
      // apart from "not asked for".
      invites: inviteResult,
      source: payload.source,
      includeHistory: payload.includeHistory ?? true,
      includeTasks: payload.includeTasks ?? true,
      includeMedical: payload.includeMedical ?? true,
      files: fileSummaries,
      unsupportedFiles,
      skippedRows,
      duplicateCount: duplicateRows.length,
      duplicateRows,
      secondMatterCount: secondMatterRows.length,
      secondMatterRows,
      ambiguousDateCount: ambiguousDateRows.length,
      ambiguousDateRows,
    })
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid import request', details: error.flatten() })
    }
    logger.error('Failed to import cases', { error: error.message, stack: error.stack })
    res.status(500).json({ error: 'Failed to import those cases' })
  }
})

router.post('/intake/smart-config', authMiddleware, async (req: any, res) => {
  try {
    const payload = smartIntakeSchema.parse(req.body || {})
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const record = await prisma.attorneyIntakeConfig.upsert({
      where: { attorneyId: auth.attorney.id },
      update: { config: JSON.stringify(payload) },
      create: { attorneyId: auth.attorney.id, config: JSON.stringify(payload) }
    })
    res.json({ ok: true, config: payload, updatedAt: record.updatedAt })
  } catch (error: any) {
    logger.error('Failed to save smart intake config', { error: error.message })
    res.status(400).json({ error: 'Failed to save smart intake config' })
  }
})

// Download full case file (assessment + evidence)
router.get('/leads/:leadId/case-file', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { caseInHand: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      include: { files: true, evidenceFiles: true, user: { select: { id: true } } }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename=case-file-${leadId}.zip`)

    const archive = archiver('zip', { zlib: { level: 9 } })
    archive.on('error', (err: Error) => {
      logger.error('Failed to build case file zip', { error: err.message, leadId })
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to build case file' })
      }
    })
    archive.pipe(res)

    const included: Array<{ name: string; source: string }> = []
    const missing: Array<{ name: string; source: string }> = []

    const addFile = (filePath: string, archivePath: string, source: string) => {
      const resolved = resolveStoragePath(filePath)
      if (fs.existsSync(resolved)) {
        archive.file(resolved, { name: archivePath })
        included.push({ name: archivePath, source })
      } else {
        missing.push({ name: archivePath, source })
      }
    }

    for (const file of assessment.files || []) {
      const archivePath = path.posix.join('assessment-files', file.originalName || file.filename)
      addFile(file.path, archivePath, 'assessment')
    }

    const medicalSharing = buildMedicalSharingStatus(assessment)
    const evidenceFilesForDownload = medicalSharing.canShareMedicalData
      ? assessment.evidenceFiles || []
      : (assessment.evidenceFiles || []).filter((file: any) => !isMedicalEvidenceFile(file))

    for (const file of evidenceFilesForDownload) {
      const archivePath = path.posix.join('evidence-files', file.originalName || file.filename)
      addFile(file.filePath, archivePath, 'evidence')
    }

    const manifest = {
      leadId,
      assessmentId: assessment.id,
      includedCount: included.length,
      missingCount: missing.length,
      included,
      missing,
      medicalSharing
    }
    archive.append(Buffer.from(JSON.stringify(manifest, null, 2)), { name: 'manifest.json' })

    await archive.finalize()
  } catch (error: any) {
    logger.error('Failed to download case file', { error: error.message })
    res.status(500).json({ error: 'Failed to download case file' })
  }
})

// Bulk-download selected evidence files as ONE zip. Downloading multiple files by
// firing an <a download> per file makes the browser show a "download multiple
// files?" permission prompt and a Save-As per file; a single zip is one direct
// download with no prompts (CP: attorney evidence multi-download).
router.post('/leads/:leadId/evidence/bulk-download', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const rawIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds : []
    const fileIds = rawIds.filter((id: any) => typeof id === 'string' && id).slice(0, 200)
    if (fileIds.length === 0) {
      return res.status(400).json({ error: 'No files selected' })
    }

    // Scope strictly to this case's assessment so an attorney can't pull files by id
    // from another case.
    const files = await prisma.evidenceFile.findMany({
      where: { id: { in: fileIds }, assessmentId: lead.assessmentId },
      select: { id: true, filePath: true, originalName: true, filename: true },
    })
    if (files.length === 0) {
      return res.status(404).json({ error: 'No matching files found' })
    }

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename=evidence-${leadId}.zip`)

    const archive = archiver('zip', { zlib: { level: 9 } })
    archive.on('error', (err: Error) => {
      logger.error('Failed to build evidence zip', { error: err.message, leadId })
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to build download' })
      }
    })
    archive.pipe(res)

    const usedNames = new Set<string>()
    for (const file of files) {
      const resolved = resolveStoragePath(file.filePath)
      if (!fs.existsSync(resolved)) continue
      let name = file.originalName || file.filename || file.id
      // De-dupe identical original names so the zip keeps every file.
      if (usedNames.has(name)) {
        const dot = name.lastIndexOf('.')
        const base = dot > 0 ? name.slice(0, dot) : name
        const ext = dot > 0 ? name.slice(dot) : ''
        let n = 2
        while (usedNames.has(`${base} (${n})${ext}`)) n += 1
        name = `${base} (${n})${ext}`
      }
      usedNames.add(name)
      archive.file(resolved, { name })
    }

    await archive.finalize()
  } catch (error: any) {
    logger.error('Failed to bulk-download evidence', { error: error.message })
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to download files' })
    }
  }
})

// Litigation finance summary for a lead
router.get('/leads/:leadId/finance/summary', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      include: {
        predictions: true,
        files: true,
        evidenceFiles: true,
        user: { select: { id: true } },
        demandLetters: true,
        insuranceDetails: { where: { archivedAt: null } },
        lienHolders: true,
        caseTasks: true,
        negotiationEvents: true,
        caseNotes: true
      }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    const facts = safeJsonParse<any>(assessment.facts, {})
    const injuries = Array.isArray(facts.injuries) ? facts.injuries : []
    const treatment = Array.isArray(facts.treatment) ? facts.treatment : []
    const damages = facts.damages || {}
    const medicalDamages = Number(damages.medical || damages.medicalExpenses || 0)
    const wageDamages = Number(damages.lostWages || damages.wageLoss || 0)
    const otherDamages = Number(damages.other || 0)

    const prediction = pickLatestPrediction(assessment.predictions)
    const bands = safeJsonParse<any>(prediction?.bands, {})
    const viability = safeJsonParse<any>(prediction?.viability, {})
    const viabilityScore = typeof viability?.overall === 'number' ? viability.overall : null

    const evidenceCount = countSupportingEvidence(assessment.evidenceFiles)
    const fileCount = assessment.files?.length || 0
    const demandLetters = assessment.demandLetters || []
    const insuranceLimits = (assessment.insuranceDetails || [])
      .map((detail: any) => detail.policyLimit)
      .filter((limit: any) => typeof limit === 'number')
    const insuranceLimit = insuranceLimits.length > 0
      ? insuranceLimits.reduce((sum: number, limit: number) => sum + limit, 0)
      : null

    const lienTotal = (assessment.lienHolders || [])
      .map((lien: any) => lien.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)
    const openTaskCount = (assessment.caseTasks || []).filter((task: any) => task.status !== 'completed').length
    const negotiationCount = assessment.negotiationEvents?.length || 0
    const noteCount = assessment.caseNotes?.length || 0
    const [billingInvoices, billingPayments] = await Promise.all([
      prisma.billingInvoice.findMany({
        where: { assessmentId: assessment.id },
        select: { amount: true },
      }).catch((error) => {
        logger.warn('Failed to load billing invoices for finance summary', { assessmentId: assessment.id, error: error?.message })
        return []
      }),
      prisma.billingPayment.findMany({
        where: { assessmentId: assessment.id },
        select: { amount: true },
      }).catch((error) => {
        logger.warn('Failed to load billing payments for finance summary', { assessmentId: assessment.id, error: error?.message })
        return []
      }),
    ])
    const invoiceTotal = billingInvoices
      .map((inv: any) => inv.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)
    const paymentTotal = billingPayments
      .map((p: any) => p.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)

    const { riskScore, riskLevel } = buildRiskProfile({
      evidenceCount,
      injuryCount: injuries.length,
      treatmentCount: treatment.length,
      insuranceLimit,
      viabilityScore
    })

    const expectedValue = typeof bands?.median === 'number' ? bands.median : 0
    const downside = typeof bands?.p25 === 'number' ? bands.p25 : 0
    const upside = typeof bands?.p75 === 'number' ? bands.p75 : 0

    res.json({
      casePackaging: {
        leadId: lead.id,
        assessmentId: assessment.id,
        claimType: assessment.claimType,
        venueState: assessment.venueState || facts?.venue?.state || null,
        status: lead.status,
        incidentDate: facts?.incident?.date || null,
        injuriesCount: injuries.length,
        treatmentCount: treatment.length,
        evidenceCount,
        fileCount,
        demandLettersCount: demandLetters.length,
        insuranceLimit,
        lienTotal,
        openTaskCount,
        negotiationCount,
        noteCount
      },
      riskReturnProfile: {
        riskScore,
        riskLevel,
        expectedValue,
        downside,
        upside,
        confidence: expectedValue ? 'medium' : 'low'
      },
      underwritingView: {
        claimType: assessment.claimType,
        venueState: assessment.venueState || facts?.venue?.state || null,
        incidentDate: facts?.incident?.date || null,
        injuriesSummary: injuries.length ? injuries.slice(0, 5) : [],
        treatmentSummary: treatment.length ? treatment.slice(0, 5) : [],
        damages: {
          medical: medicalDamages,
          lostWages: wageDamages,
          other: otherDamages
        },
        evidenceCount,
        demandTarget: demandLetters[0]?.targetAmount || null,
        insuranceLimit,
        lienTotal,
        invoiceTotal,
        paymentTotal,
        viabilityScore,
        openTaskCount,
        negotiationCount,
        noteCount
      }
    })
  } catch (error: any) {
    logger.error('Failed to build finance summary', { error: error.message })
    res.status(500).json({ error: 'Failed to build finance summary' })
  }
})

const caseShareSchema = z.object({
  sharedWithAttorneyId: z.string().optional(),
  sharedWithFirmName: z.string().optional(),
  sharedWithEmail: z.string().optional(),
  accessLevel: z.enum(['view', 'edit']).optional(),
  message: z.string().optional()
})

const referralSchema = z.object({
  receivingAttorneyId: z.string().optional(),
  receivingFirmName: z.string().optional(),
  receivingEmail: z.string().optional(),
  feeSplitPercent: z.number().optional(),
  projectedRecovery: z.number().optional(),
  status: z.string().optional(),
  notes: z.string().optional()
})

const coCounselSchema = z.object({
  coCounselAttorneyId: z.string().optional(),
  coCounselFirmName: z.string().optional(),
  coCounselEmail: z.string().optional(),
  feeSplitPercent: z.number().optional(),
  projectedRecovery: z.number().optional(),
  workflowStatus: z.string().optional(),
  nextStep: z.string().optional(),
  notes: z.string().optional()
})

// Case sharing
router.get('/leads/:leadId/case-shares', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const shares = await prisma.caseShare.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' }
    })
    res.json(shares)
  } catch (error: any) {
    logger.error('Failed to load case shares', { error: error.message })
    res.status(500).json({ error: 'Failed to load case shares' })
  }
})

router.post('/leads/:leadId/case-shares', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const payload = caseShareSchema.parse(req.body || {})

    const share = await prisma.caseShare.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        sharedByAttorneyId: auth.attorney.id,
        sharedWithAttorneyId: payload.sharedWithAttorneyId || null,
        sharedWithFirmName: payload.sharedWithFirmName || null,
        sharedWithEmail: payload.sharedWithEmail || null,
        accessLevel: payload.accessLevel || 'view',
        message: payload.message || null
      }
    })
    const recipientEmail =
      payload.sharedWithEmail ||
      (payload.sharedWithAttorneyId
        ? (await prisma.attorney.findUnique({
            where: { id: payload.sharedWithAttorneyId },
            select: { email: true }
          }))?.email || ''
        : '')
    await createNotification(
      recipientEmail,
      'New case share request',
      `A case has been shared with you for review.`,
      { shareId: share.id, assessmentId: auth.lead.assessmentId }
    )
    res.json(share)
  } catch (error: any) {
    logger.error('Failed to create case share', { error: error.message })
    res.status(500).json({ error: 'Failed to create case share' })
  }
})

router.post('/case-shares/:shareId/accept', authMiddleware, async (req: any, res) => {
  try {
    const { shareId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const share = await prisma.caseShare.findUnique({ where: { id: shareId } })
    if (!share) {
      return res.status(404).json({ error: 'Share not found' })
    }

    const recipientMatch =
      share.sharedWithAttorneyId === auth.attorney.id ||
      (share.sharedWithEmail && auth.attorney.email && share.sharedWithEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to accept this share' })
    }

    const updated = await prisma.caseShare.update({
      where: { id: shareId },
      data: {
        status: 'accepted',
        sharedWithAttorneyId: share.sharedWithAttorneyId || auth.attorney.id
      }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: share.sharedByAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Case share accepted',
      'Your case share request has been accepted.',
      { shareId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to accept case share', { error: error.message })
    res.status(500).json({ error: 'Failed to accept case share' })
  }
})

router.post('/case-shares/:shareId/decline', authMiddleware, async (req: any, res) => {
  try {
    const { shareId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const share = await prisma.caseShare.findUnique({ where: { id: shareId } })
    if (!share) {
      return res.status(404).json({ error: 'Share not found' })
    }

    const recipientMatch =
      share.sharedWithAttorneyId === auth.attorney.id ||
      (share.sharedWithEmail && auth.attorney.email && share.sharedWithEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to decline this share' })
    }

    const updated = await prisma.caseShare.update({
      where: { id: shareId },
      data: { status: 'declined' }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: share.sharedByAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Case share declined',
      'Your case share request has been declined.',
      { shareId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to decline case share', { error: error.message })
    res.status(500).json({ error: 'Failed to decline case share' })
  }
})

// Referral tracking
router.get('/leads/:leadId/referrals', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const referrals = await prisma.referralAgreement.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' }
    })
    res.json(referrals)
  } catch (error: any) {
    logger.error('Failed to load referrals', { error: error.message })
    res.status(500).json({ error: 'Failed to load referrals' })
  }
})

router.post('/leads/:leadId/referrals', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const payload = referralSchema.parse(req.body || {})
    const feeSplit = calculateFeeSplit(payload.projectedRecovery, payload.feeSplitPercent)

    const referral = await prisma.referralAgreement.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        referringAttorneyId: auth.attorney.id,
        receivingAttorneyId: payload.receivingAttorneyId || null,
        receivingFirmName: payload.receivingFirmName || null,
        receivingEmail: payload.receivingEmail || null,
        feeSplitPercent: payload.feeSplitPercent ?? null,
        projectedRecovery: payload.projectedRecovery ?? null,
        referringFeeAmount: feeSplit.referringFeeAmount,
        receivingFeeAmount: feeSplit.receivingFeeAmount,
        status: payload.status || 'proposed',
        notes: payload.notes || null
      }
    })
    const recipientEmail =
      payload.receivingEmail ||
      (payload.receivingAttorneyId
        ? (await prisma.attorney.findUnique({
            where: { id: payload.receivingAttorneyId },
            select: { email: true }
          }))?.email || ''
        : '')
    await createNotification(
      recipientEmail,
      'New referral request',
      'A referral request has been sent to you.',
      { referralId: referral.id, assessmentId: auth.lead.assessmentId }
    )
    res.json(referral)
  } catch (error: any) {
    logger.error('Failed to create referral', { error: error.message })
    res.status(500).json({ error: 'Failed to create referral' })
  }
})

router.post('/referrals/:referralId/accept', authMiddleware, async (req: any, res) => {
  try {
    const { referralId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const referral = await prisma.referralAgreement.findUnique({ where: { id: referralId } })
    if (!referral) {
      return res.status(404).json({ error: 'Referral not found' })
    }

    const recipientMatch =
      referral.receivingAttorneyId === auth.attorney.id ||
      (referral.receivingEmail && auth.attorney.email && referral.receivingEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to accept this referral' })
    }

    const updated = await prisma.referralAgreement.update({
      where: { id: referralId },
      data: {
        status: 'accepted',
        receivingAttorneyId: referral.receivingAttorneyId || auth.attorney.id
      }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: referral.referringAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Referral accepted',
      'Your referral request has been accepted.',
      { referralId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to accept referral', { error: error.message })
    res.status(500).json({ error: 'Failed to accept referral' })
  }
})

router.post('/referrals/:referralId/decline', authMiddleware, async (req: any, res) => {
  try {
    const { referralId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const referral = await prisma.referralAgreement.findUnique({ where: { id: referralId } })
    if (!referral) {
      return res.status(404).json({ error: 'Referral not found' })
    }

    const recipientMatch =
      referral.receivingAttorneyId === auth.attorney.id ||
      (referral.receivingEmail && auth.attorney.email && referral.receivingEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to decline this referral' })
    }

    const updated = await prisma.referralAgreement.update({
      where: { id: referralId },
      data: { status: 'declined' }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: referral.referringAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Referral declined',
      'Your referral request has been declined.',
      { referralId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to decline referral', { error: error.message })
    res.status(500).json({ error: 'Failed to decline referral' })
  }
})

router.patch('/leads/:leadId/referrals/:referralId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, referralId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const payload = referralSchema.parse(req.body || {})
    const feeSplit = calculateFeeSplit(payload.projectedRecovery, payload.feeSplitPercent)

    const referral = await prisma.referralAgreement.update({
      where: { id: referralId },
      data: {
        receivingAttorneyId: payload.receivingAttorneyId || undefined,
        receivingFirmName: payload.receivingFirmName || undefined,
        receivingEmail: payload.receivingEmail || undefined,
        feeSplitPercent: payload.feeSplitPercent ?? undefined,
        projectedRecovery: payload.projectedRecovery ?? undefined,
        referringFeeAmount: feeSplit.referringFeeAmount ?? undefined,
        receivingFeeAmount: feeSplit.receivingFeeAmount ?? undefined,
        status: payload.status || undefined,
        notes: payload.notes || undefined
      }
    })
    res.json(referral)
  } catch (error: any) {
    logger.error('Failed to update referral', { error: error.message })
    res.status(500).json({ error: 'Failed to update referral' })
  }
})

// Co-counsel workflows
router.get('/leads/:leadId/co-counsel', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const workflows = await prisma.coCounselWorkflow.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' }
    })
    res.json(workflows)
  } catch (error: any) {
    logger.error('Failed to load co-counsel workflows', { error: error.message })
    res.status(500).json({ error: 'Failed to load co-counsel workflows' })
  }
})

router.post('/leads/:leadId/co-counsel', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const payload = coCounselSchema.parse(req.body || {})
    const feeSplit = calculateFeeSplit(payload.projectedRecovery, payload.feeSplitPercent)

    const workflow = await prisma.coCounselWorkflow.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        leadAttorneyId: auth.attorney.id,
        coCounselAttorneyId: payload.coCounselAttorneyId || null,
        coCounselFirmName: payload.coCounselFirmName || null,
        coCounselEmail: payload.coCounselEmail || null,
        feeSplitPercent: payload.feeSplitPercent ?? null,
        projectedRecovery: payload.projectedRecovery ?? null,
        leadFeeAmount: feeSplit.referringFeeAmount,
        coCounselFeeAmount: feeSplit.receivingFeeAmount,
        workflowStatus: payload.workflowStatus || 'initiated',
        nextStep: payload.nextStep || null,
        notes: payload.notes || null
      }
    })
    const recipientEmail =
      payload.coCounselEmail ||
      (payload.coCounselAttorneyId
        ? (await prisma.attorney.findUnique({
            where: { id: payload.coCounselAttorneyId },
            select: { email: true }
          }))?.email || ''
        : '')
    await createNotification(
      recipientEmail,
      'New co-counsel request',
      'A co-counsel workflow has been created for you.',
      { workflowId: workflow.id, assessmentId: auth.lead.assessmentId }
    )
    res.json(workflow)
  } catch (error: any) {
    logger.error('Failed to create co-counsel workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to create co-counsel workflow' })
  }
})

router.post('/co-counsel/:workflowId/accept', authMiddleware, async (req: any, res) => {
  try {
    const { workflowId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const workflow = await prisma.coCounselWorkflow.findUnique({ where: { id: workflowId } })
    if (!workflow) {
      return res.status(404).json({ error: 'Workflow not found' })
    }

    const recipientMatch =
      workflow.coCounselAttorneyId === auth.attorney.id ||
      (workflow.coCounselEmail && auth.attorney.email && workflow.coCounselEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to accept this workflow' })
    }

    const updated = await prisma.coCounselWorkflow.update({
      where: { id: workflowId },
      data: {
        workflowStatus: 'active',
        coCounselAttorneyId: workflow.coCounselAttorneyId || auth.attorney.id
      }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: workflow.leadAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Co-counsel accepted',
      'Your co-counsel request has been accepted.',
      { workflowId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to accept co-counsel workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to accept co-counsel workflow' })
  }
})

router.post('/co-counsel/:workflowId/decline', authMiddleware, async (req: any, res) => {
  try {
    const { workflowId } = req.params
    const auth = await getAttorneyFromReq(req)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const workflow = await prisma.coCounselWorkflow.findUnique({ where: { id: workflowId } })
    if (!workflow) {
      return res.status(404).json({ error: 'Workflow not found' })
    }

    const recipientMatch =
      workflow.coCounselAttorneyId === auth.attorney.id ||
      (workflow.coCounselEmail && auth.attorney.email && workflow.coCounselEmail === auth.attorney.email)

    if (!recipientMatch) {
      return res.status(403).json({ error: 'Not authorized to decline this workflow' })
    }

    const updated = await prisma.coCounselWorkflow.update({
      where: { id: workflowId },
      data: { workflowStatus: 'declined' }
    })

    const sharer = await prisma.attorney.findUnique({
      where: { id: workflow.leadAttorneyId },
      select: { email: true }
    })
    await createNotification(
      sharer?.email || '',
      'Co-counsel declined',
      'Your co-counsel request has been declined.',
      { workflowId: updated.id }
    )

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to decline co-counsel workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to decline co-counsel workflow' })
  }
})

router.patch('/leads/:leadId/co-counsel/:workflowId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, workflowId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const payload = coCounselSchema.parse(req.body || {})
    const feeSplit = calculateFeeSplit(payload.projectedRecovery, payload.feeSplitPercent)

    const workflow = await prisma.coCounselWorkflow.update({
      where: { id: workflowId },
      data: {
        coCounselAttorneyId: payload.coCounselAttorneyId || undefined,
        coCounselFirmName: payload.coCounselFirmName || undefined,
        coCounselEmail: payload.coCounselEmail || undefined,
        feeSplitPercent: payload.feeSplitPercent ?? undefined,
        projectedRecovery: payload.projectedRecovery ?? undefined,
        leadFeeAmount: feeSplit.referringFeeAmount ?? undefined,
        coCounselFeeAmount: feeSplit.receivingFeeAmount ?? undefined,
        workflowStatus: payload.workflowStatus || undefined,
        nextStep: payload.nextStep || undefined,
        notes: payload.notes || undefined
      }
    })
    res.json(workflow)
  } catch (error: any) {
    logger.error('Failed to update co-counsel workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to update co-counsel workflow' })
  }
})

// Data room export for litigation finance
router.get('/leads/:leadId/finance/dataroom', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { caseInHand: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      include: {
        predictions: true,
        files: true,
        evidenceFiles: true,
        demandLetters: true,
        insuranceDetails: { where: { archivedAt: null } },
        lienHolders: true,
        caseTasks: true,
        negotiationEvents: true,
        caseNotes: true,
        billingInvoices: true,
        billingPayments: true
      }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    const facts = safeJsonParse<any>(assessment.facts, {})
    const injuries = Array.isArray(facts.injuries) ? facts.injuries : []
    const treatment = Array.isArray(facts.treatment) ? facts.treatment : []
    const damages = facts.damages || {}
    const medicalDamages = Number(damages.medical || damages.medicalExpenses || 0)
    const wageDamages = Number(damages.lostWages || damages.wageLoss || 0)
    const otherDamages = Number(damages.other || 0)
    const prediction = pickLatestPrediction(assessment.predictions)
    const bands = safeJsonParse<any>(prediction?.bands, {})
    const viability = safeJsonParse<any>(prediction?.viability, {})
    const viabilityScore = typeof viability?.overall === 'number' ? viability.overall : null

    const evidenceCount = countSupportingEvidence(assessment.evidenceFiles)
    const fileCount = assessment.files?.length || 0
    const demandLetters = assessment.demandLetters || []
    const insuranceLimits = (assessment.insuranceDetails || [])
      .map((detail: any) => detail.policyLimit)
      .filter((limit: any) => typeof limit === 'number')
    const insuranceLimit = insuranceLimits.length > 0
      ? insuranceLimits.reduce((sum: number, limit: number) => sum + limit, 0)
      : null

    const lienTotal = (assessment.lienHolders || [])
      .map((lien: any) => lien.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)
    const openTaskCount = (assessment.caseTasks || []).filter((task: any) => task.status !== 'completed').length
    const negotiationCount = assessment.negotiationEvents?.length || 0
    const noteCount = assessment.caseNotes?.length || 0
    const invoiceTotal = (assessment.billingInvoices || [])
      .map((inv: any) => inv.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)
    const paymentTotal = (assessment.billingPayments || [])
      .map((p: any) => p.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)

    const { riskScore, riskLevel } = buildRiskProfile({
      evidenceCount,
      injuryCount: injuries.length,
      treatmentCount: treatment.length,
      insuranceLimit,
      viabilityScore
    })

    const summary = {
      leadId: lead.id,
      assessmentId: assessment.id,
      claimType: assessment.claimType,
      venueState: assessment.venueState || facts?.venue?.state || null,
      status: lead.status,
      incidentDate: facts?.incident?.date || null,
      injuriesCount: injuries.length,
      treatmentCount: treatment.length,
      evidenceCount,
      fileCount,
      demandLettersCount: demandLetters.length,
      insuranceLimit,
      lienTotal,
      openTaskCount,
      negotiationCount,
      noteCount
    }

    const underwriting = {
      claimType: summary.claimType,
      venueState: summary.venueState,
      incidentDate: summary.incidentDate,
      injuriesSummary: injuries,
      treatmentSummary: treatment,
      damages: {
        medical: medicalDamages,
        lostWages: wageDamages,
        other: otherDamages
      },
      evidenceCount,
      demandTarget: demandLetters[0]?.targetAmount || null,
      insuranceLimit,
      lienTotal,
      invoiceTotal,
      paymentTotal,
      viabilityScore,
      openTaskCount,
      negotiationCount,
      noteCount
    }

    const riskProfile = {
      riskScore,
      riskLevel,
      expectedValue: typeof bands?.median === 'number' ? bands.median : 0,
      downside: typeof bands?.p25 === 'number' ? bands.p25 : 0,
      upside: typeof bands?.p75 === 'number' ? bands.p75 : 0
    }

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename=dataroom-${leadId}.zip`)

    const archive = archiver('zip', { zlib: { level: 9 } })
    archive.on('error', (err: Error) => {
      logger.error('Failed to build dataroom zip', { error: err.message, leadId })
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to build dataroom export' })
      }
    })
    archive.pipe(res)

    const included: Array<{ name: string; source: string }> = []
    const missing: Array<{ name: string; source: string }> = []

    const addFile = (filePath: string, archivePath: string, source: string) => {
      const resolved = resolveStoragePath(filePath)
      if (fs.existsSync(resolved)) {
        archive.file(resolved, { name: archivePath })
        included.push({ name: archivePath, source })
      } else {
        missing.push({ name: archivePath, source })
      }
    }

    for (const file of assessment.files || []) {
      const archivePath = path.posix.join('assessment-files', file.originalName || file.filename)
      addFile(file.path, archivePath, 'assessment')
    }

    const medicalSharing = buildMedicalSharingStatus(assessment)
    const evidenceFilesForExport = medicalSharing.canShareMedicalData
      ? assessment.evidenceFiles || []
      : (assessment.evidenceFiles || []).filter((file: any) => !isMedicalEvidenceFile(file))

    for (const file of evidenceFilesForExport) {
      const archivePath = path.posix.join('evidence-files', file.originalName || file.filename)
      addFile(file.filePath, archivePath, 'evidence')
    }

    archive.append(Buffer.from(JSON.stringify(summary, null, 2)), { name: 'case-packaging.json' })
    archive.append(Buffer.from(JSON.stringify(underwriting, null, 2)), { name: 'underwriting-view.json' })
    archive.append(Buffer.from(JSON.stringify(riskProfile, null, 2)), { name: 'risk-return-profile.json' })

    const manifest = {
      leadId,
      assessmentId: assessment.id,
      includedCount: included.length,
      missingCount: missing.length,
      included,
      missing,
      medicalSharing
    }
    archive.append(Buffer.from(JSON.stringify(manifest, null, 2)), { name: 'manifest.json' })

    await archive.finalize()
  } catch (error: any) {
    logger.error('Failed to export dataroom', { error: error.message })
    res.status(500).json({ error: 'Failed to export dataroom' })
  }
})

// Underwriting PDF export for litigation finance
router.get('/leads/:leadId/finance/underwriting/pdf', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      include: {
        predictions: true,
        evidenceFiles: true,
        demandLetters: true,
        insuranceDetails: { where: { archivedAt: null } },
        lienHolders: true,
        caseTasks: true,
        negotiationEvents: true,
        caseNotes: true
      }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    const facts = safeJsonParse<any>(assessment.facts, {})
    const injuries = Array.isArray(facts.injuries) ? facts.injuries : []
    const treatment = Array.isArray(facts.treatment) ? facts.treatment : []
    const damages = facts.damages || {}
    const prediction = pickLatestPrediction(assessment.predictions)
    const bands = safeJsonParse<any>(prediction?.bands, {})
    const viability = safeJsonParse<any>(prediction?.viability, {})
    const viabilityScore = typeof viability?.overall === 'number' ? viability.overall : null

    const evidenceCount = countSupportingEvidence(assessment.evidenceFiles)
    const demandTarget = assessment.demandLetters?.[0]?.targetAmount || null
    const insuranceLimits = (assessment.insuranceDetails || [])
      .map((detail: any) => detail.policyLimit)
      .filter((limit: any) => typeof limit === 'number')
    const insuranceLimit = insuranceLimits.length > 0
      ? insuranceLimits.reduce((sum: number, limit: number) => sum + limit, 0)
      : null
    const lienTotal = (assessment.lienHolders || [])
      .map((lien: any) => lien.amount)
      .filter((amount: any) => typeof amount === 'number')
      .reduce((sum: number, amount: number) => sum + amount, 0)
    const openTaskCount = (assessment.caseTasks || []).filter((task: any) => task.status !== 'completed').length
    const negotiationCount = assessment.negotiationEvents?.length || 0
    const noteCount = assessment.caseNotes?.length || 0

    const { riskScore, riskLevel } = buildRiskProfile({
      evidenceCount,
      injuryCount: injuries.length,
      treatmentCount: treatment.length,
      insuranceLimit,
      viabilityScore
    })

    const doc = new PDFDocument({ margin: 50 })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename=underwriting-${leadId}.pdf`)
    doc.pipe(res)

    doc.fontSize(18).text('ClearCaseIQ Underwriting Summary', { underline: true })
    doc.moveDown()
    doc.fontSize(11).text(`Lead ID: ${lead.id}`)
    doc.text(`Assessment ID: ${assessment.id}`)
    doc.text(`Claim Type: ${assessment.claimType}`)
    doc.text(`Venue State: ${assessment.venueState || facts?.venue?.state || 'N/A'}`)
    doc.text(`Incident Date: ${facts?.incident?.date || 'N/A'}`)
    doc.moveDown()

    doc.fontSize(13).text('Risk / Return Profile', { underline: true })
    doc.fontSize(11)
      .text(`Risk Score: ${riskScore} (${riskLevel})`)
      .text(`Expected Value: ${bands?.median ?? 0}`)
      .text(`Range: ${bands?.p25 ?? 0} – ${bands?.p75 ?? 0}`)
      .text(`Viability Score: ${viabilityScore ?? 'N/A'}`)
    doc.moveDown()

    doc.fontSize(13).text('Underwriting Snapshot', { underline: true })
    doc.fontSize(11)
      .text(`Evidence Files: ${evidenceCount}`)
      .text(`Injuries Count: ${injuries.length}`)
      .text(`Treatment Count: ${treatment.length}`)
      .text(`Demand Target: ${demandTarget ?? 'N/A'}`)
      .text(`Insurance Limit: ${insuranceLimit ?? 'N/A'}`)
      .text(`Lien Total: ${lienTotal ?? 0}`)
      .text(`Open Tasks: ${openTaskCount}`)
      .text(`Negotiation Events: ${negotiationCount}`)
      .text(`Case Notes: ${noteCount}`)
    doc.moveDown()

    doc.fontSize(13).text('Damages Summary', { underline: true })
    doc.fontSize(11)
      .text(`Medical: ${Number(damages.medical || damages.medicalExpenses || 0)}`)
      .text(`Lost Wages: ${Number(damages.lostWages || damages.wageLoss || 0)}`)
      .text(`Other: ${Number(damages.other || 0)}`)

    doc.end()
  } catch (error: any) {
    logger.error('Failed to export underwriting pdf', { error: error.message })
    res.status(500).json({ error: 'Failed to export underwriting pdf' })
  }
})

// Insurance details
router.get('/leads/:leadId/insurance', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const includeArchived = req.query.includeArchived === '1'
    const records = await prisma.insuranceDetail.findMany({
      where: { assessmentId: lead.assessmentId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: { createdAt: 'desc' },
      select: insuranceDetailSelect
    })
    const decPages = new Set(
      (
        await prisma.insuranceDocument.findMany({
          where: { insuranceDetailId: { in: records.map((r) => r.id) }, docType: 'dec_page' },
          select: { insuranceDetailId: true },
        })
      ).map((d) => d.insuranceDetailId),
    )
    res.json(
      records.map((r) => {
        const opts = { decPageOnFile: decPages.has(r.id) }
        return { ...r, ...opts, limitVerification: limitVerification(r, opts), issues: policyIssues(r, opts) }
      }),
    )
  } catch (error: any) {
    logger.error('Failed to load insurance details', { error: error.message })
    res.status(500).json({ error: 'Failed to load insurance details' })
  }
})

// Suggested insurance prefill + claim-type, derived from the plaintiff's intake
// answers (defendant insured?, policy limit, UM/UIM). Read-only; the attorney
// decides whether to apply it.
router.get('/leads/:leadId/insurance/suggestion', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: { facts: true }
    })
    let facts: any = {}
    try {
      facts = assessment?.facts ? JSON.parse(assessment.facts) : {}
    } catch {
      facts = {}
    }
    res.json(buildInsuranceClaimSuggestion(facts))
  } catch (error: any) {
    logger.error('Failed to build insurance suggestion', { error: error.message })
    res.status(500).json({ error: 'Failed to build insurance suggestion' })
  }
})

router.post('/leads/:leadId/insurance', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const {
      carrierName,
      policyNumber,
      policyLimit,
      policyLimitBasis,
      adjusterName,
      adjusterEmail,
      adjusterPhone,
      notes,
      insuredParty,
      insuredName,
      insuredDriverName,
      coverageType,
      claimNumber,
      claimStatus,
      coverageConfirmed,
      createWorkflowTasks,
      sourceEvidenceFileId
    } = req.body

    if (!carrierName) {
      return res.status(400).json({ error: 'carrierName is required' })
    }

    const normalizedClaimStatus = normalizeEnum(claimStatus, CLAIM_STATUSES) ?? 'not_opened'
    const sourceFile =
      typeof sourceEvidenceFileId === 'string' && sourceEvidenceFileId
        ? await prisma.evidenceFile.findFirst({
            where: { id: sourceEvidenceFileId, assessmentId: lead.assessmentId },
            select: { id: true },
          })
        : null

    const record = await prisma.insuranceDetail.create({
      data: {
        assessmentId: lead.assessmentId,
        sourceEvidenceFileId: sourceFile?.id ?? null,
        carrierName,
        policyNumber: policyNumber || null,
        policyLimit: policyLimit ? Number(policyLimit) : null,
        policyLimitBasis: normalizeEnum(policyLimitBasis, LIMIT_BASES),
        adjusterName: adjusterName || null,
        adjusterEmail: adjusterEmail || null,
        adjusterPhone: adjusterPhone || null,
        notes: notes || null,
        insuredParty: normalizeEnum(insuredParty, INSURED_PARTIES),
        insuredName: cleanName(insuredName),
        insuredDriverName: cleanName(insuredDriverName),
        coverageType: normalizeEnum(coverageType, COVERAGE_TYPES),
        claimNumber: claimNumber || null,
        claimStatus: normalizedClaimStatus,
        claimOpenedAt: normalizedClaimStatus !== 'not_opened' ? new Date() : null,
        claimNumberAt: claimNumber ? new Date() : null,
        coverageConfirmed: Boolean(coverageConfirmed),
        coverageConfirmedAt: coverageConfirmed ? new Date() : null
      },
      select: insuranceDetailSelect
    })

    // Seed the recovery-path checklist so the attorney has the next two concrete
    // steps (confirm coverage via the Dec Page, then open the claim) on the board.
    // Steps the case already tracks (from the workflow, Day-1 checklist or Rose)
    // are not added again; a second policy gets its own carrier-named steps.
    if (createWorkflowTasks !== false) {
      const carrierLabel = record.carrierName
      const [existingTasks, otherPolicies] = await Promise.all([
        prisma.caseTask.findMany({
          where: { assessmentId: lead.assessmentId, mergedIntoId: null, status: { not: 'deleted' } },
          select: { id: true, title: true, checkpointType: true },
        }),
        prisma.insuranceDetail.findMany({
          where: { assessmentId: lead.assessmentId, id: { not: record.id }, archivedAt: null },
          select: { carrierName: true },
        }),
      ])
      const otherCarriers = otherPolicies.map((p) => p.carrierName.toLowerCase()).filter(Boolean)
      const steps = [
        {
          title: `Request Dec Page from ${carrierLabel}`,
          notes: 'Confirms available coverage (the ceiling on recovery).',
        },
        {
          title: `Open claim with ${carrierLabel} and record claim number`,
          notes: 'Open the claim with the adjuster and capture the claim number.',
        },
      ].filter((step) => {
        const covering = findCoveringTask(existingTasks, { title: step.title })
        if (!covering) return true
        const title = covering.title.toLowerCase()
        const forThisCarrier = title.includes(carrierLabel.toLowerCase())
        const forAnotherCarrier = otherCarriers.some((c) => title.includes(c))
        return !forThisCarrier && forAnotherCarrier
      })
      if (steps.length) {
        await prisma.caseTask.createMany({
          data: steps.map((step) => ({
            assessmentId: lead.assessmentId,
            title: step.title,
            taskType: 'general',
            assignedRole: 'paralegal',
            priority: 'high',
            notes: step.notes,
          })),
        })
      }
    }

    void runCaseRecalculation(lead.assessmentId, 'insurance_updated')
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create insurance detail', { error: error.message })
    res.status(500).json({ error: 'Failed to create insurance detail' })
  }
})

router.patch('/leads/:leadId/insurance/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    // Scope the child record to this case. Without it, an attorney authorized on
    // any one lead could edit another firm's insurance record by its id (IDOR).
    const owned = await prisma.insuranceDetail.findFirst({
      where: { id, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!owned) return res.status(404).json({ error: 'Insurance record not found' })
    const {
      carrierName,
      policyNumber,
      policyLimit,
      policyLimitBasis,
      adjusterName,
      adjusterEmail,
      adjusterPhone,
      notes,
      insuredParty,
      insuredName,
      insuredDriverName,
      coverageType,
      claimNumber,
      claimStatus,
      coverageConfirmed,
      archived
    } = req.body

    // When the claim moves off "not_opened" for the first time, stamp the opened
    // date; clear it if the claim is reset to not_opened.
    const existing = await prisma.insuranceDetail.findUnique({
      where: { id },
      select: { claimOpenedAt: true, claimNumber: true, coverageConfirmed: true }
    })
    let claimOpenedAtPatch: Record<string, Date | null> = {}
    if (claimStatus !== undefined) {
      const normalized = normalizeEnum(claimStatus, CLAIM_STATUSES) ?? 'not_opened'
      if (normalized === 'not_opened') {
        claimOpenedAtPatch = { claimOpenedAt: null }
      } else if (!existing?.claimOpenedAt) {
        claimOpenedAtPatch = { claimOpenedAt: new Date() }
      }
    }
    if (claimNumber !== undefined && Boolean(claimNumber) !== Boolean(existing?.claimNumber)) {
      claimOpenedAtPatch.claimNumberAt = claimNumber ? new Date() : null
    }
    if (coverageConfirmed !== undefined && Boolean(coverageConfirmed) !== Boolean(existing?.coverageConfirmed)) {
      claimOpenedAtPatch.coverageConfirmedAt = coverageConfirmed ? new Date() : null
    }

    const record = await prisma.insuranceDetail.update({
      where: { id },
      data: {
        ...(carrierName !== undefined ? { carrierName } : {}),
        ...(policyNumber !== undefined ? { policyNumber } : {}),
        ...(policyLimit !== undefined ? { policyLimit: policyLimit ? Number(policyLimit) : null } : {}),
        ...(policyLimitBasis !== undefined ? { policyLimitBasis: normalizeEnum(policyLimitBasis, LIMIT_BASES) } : {}),
        ...(archived === false ? { archivedAt: null } : {}),
        ...(adjusterName !== undefined ? { adjusterName } : {}),
        ...(adjusterEmail !== undefined ? { adjusterEmail } : {}),
        ...(adjusterPhone !== undefined ? { adjusterPhone } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(insuredParty !== undefined ? { insuredParty: normalizeEnum(insuredParty, INSURED_PARTIES) } : {}),
        ...(insuredName !== undefined ? { insuredName: cleanName(insuredName) } : {}),
        ...(insuredDriverName !== undefined ? { insuredDriverName: cleanName(insuredDriverName) } : {}),
        ...(coverageType !== undefined ? { coverageType: normalizeEnum(coverageType, COVERAGE_TYPES) } : {}),
        ...(claimNumber !== undefined ? { claimNumber: claimNumber || null } : {}),
        ...(claimStatus !== undefined ? { claimStatus: normalizeEnum(claimStatus, CLAIM_STATUSES) ?? 'not_opened' } : {}),
        ...(coverageConfirmed !== undefined ? { coverageConfirmed: Boolean(coverageConfirmed) } : {}),
        ...claimOpenedAtPatch
      },
      select: insuranceDetailSelect
    })
    void runCaseRecalculation(auth.lead.assessmentId, 'insurance_updated')
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to update insurance detail', { error: error.message })
    res.status(500).json({ error: 'Failed to update insurance detail' })
  }
})

router.delete('/leads/:leadId/insurance/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const owned = await prisma.insuranceDetail.findFirst({
      where: { id, assessmentId: auth.lead.assessmentId },
      select: { id: true, carrierName: true },
    })
    if (!owned) return res.status(404).json({ error: 'Insurance record not found' })
    // Letters and carrier correspondence are part of the case record; a policy
    // that carries them is archived so that history survives.
    const [letters, entries] = await Promise.all([
      prisma.caseLetter.count({ where: { insuranceDetailId: id } }),
      prisma.insuranceCorrespondence.count({ where: { insuranceDetailId: id } }),
    ])
    if (letters + entries > 0) {
      await prisma.insuranceDetail.update({ where: { id }, data: { archivedAt: new Date() } })
      await prisma.auditLog
        .create({
          data: {
            userId: req.user?.id || null,
            action: 'insurance_archived',
            entityType: 'insurance_detail',
            entityId: id,
            metadata: JSON.stringify({ carrierName: owned.carrierName, letters, correspondence: entries }),
          },
        })
        .catch(() => undefined)
      void runCaseRecalculation(auth.lead.assessmentId, 'insurance_updated')
      return res.json({ ok: true, archived: true })
    }
    await prisma.insuranceDetail.delete({ where: { id } })
    void runCaseRecalculation(auth.lead.assessmentId, 'insurance_updated')
    res.json({ ok: true, archived: false })
  } catch (error: any) {
    logger.error('Failed to delete insurance detail', { error: error.message })
    res.status(500).json({ error: 'Failed to delete insurance detail' })
  }
})

// Request the Dec Page (declarations page) to confirm available coverage, and
// link the resulting DocumentRequest back to the insurance record. The client's
// own policy is the client's to produce (usually a download from their insurer's
// app), so it goes to the plaintiff's Requested Documents. Any other policy goes
// to the adjuster through the opposing-party tokenized upload portal.
router.post('/leads/:leadId/insurance/:id/request-dec-page', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'request' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const attorney = await resolveActingAttorney(auth)
    if (!attorney) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

    const insurance = await prisma.insuranceDetail.findFirst({
      where: { id, assessmentId: lead.assessmentId },
      select: insuranceDetailSelect
    })
    if (!insurance) {
      return res.status(404).json({ error: 'Insurance record not found' })
    }

    const customMessage = req.body?.customMessage || null

    if (insurance.insuredParty === 'client') {
      const notAccepted = checkLeadIsAccepted(lead, 'requesting documents from the plaintiff')
      if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

      const policyRef = insurance.policyNumber ? ` (policy ${insurance.policyNumber})` : ''
      const result = await createAndNotifyPlaintiffDocumentRequest({
        leadId,
        assessmentId: lead.assessmentId,
        attorney,
        requestedDocs: ['dec_page'],
        customMessage:
          customMessage ||
          `Please upload the declarations page for your ${insurance.carrierName} policy${policyRef}. You can usually download it from your insurer's app or website, or ask your agent for a copy.`,
      })
      const updated = await prisma.insuranceDetail.update({
        where: { id },
        data: { decPageRequestId: result.docRequest.id },
        select: insuranceDetailSelect,
      })
      return res.json({
        insurance: updated,
        recipient: 'plaintiff',
        documentRequest: { ...result.docRequest, requestedDocs: result.docs },
      })
    }

    const recipientName = (req.body?.recipientName || insurance.carrierName || '').trim()
    const recipientEmail = (req.body?.recipientEmail || insurance.adjusterEmail || '').trim()
    if (!recipientName) {
      return res.status(400).json({ error: 'recipientName (or a carrier name) is required' })
    }
    // Without an email the request reached no one yet still marked the policy "Requested".
    if (!recipientEmail) {
      return res.status(400).json({
        error: "Add the adjuster's email to this policy first — that's where the declarations page request is sent.",
      })
    }

    const secureToken = crypto.randomUUID()
    const uploadLink = webUrl(`/respond/documents/${secureToken}`)

    const docRequest = await prisma.documentRequest.create({
      data: {
        leadId,
        attorneyId: attorney.id,
        requestedDocs: JSON.stringify(['dec_page']),
        customMessage,
        secureToken,
        uploadLink,
        status: 'pending',
        targetType: 'opposing_party',
        recipientName,
        recipientEmail,
        recipientRole: 'insurer',
        origin: 'attorney',
      },
    })

    const updated = await prisma.insuranceDetail.update({
      where: { id },
      data: { decPageRequestId: docRequest.id },
      select: insuranceDetailSelect
    })

    const attorneyName = attorney.name || 'the attorney'
    const subject = `Declarations page request — ${attorneyName}`
    const message = `Hello ${recipientName},\n\n${attorneyName} requests the declarations (Dec) page confirming the available coverage limits for this claim.\n\n${customMessage ? `${customMessage}\n\n` : ''}Please upload it securely here:\n${uploadLink}\n\nThis is a secure, single-purpose link. If you believe you received this in error, please disregard it.\n\nRegards,\nClearCaseIQ on behalf of ${attorneyName}`
    await createNotification(recipientEmail, subject, message, {
      leadId,
      assessmentId: lead.assessmentId,
      documentRequestId: docRequest.id,
      targetType: 'opposing_party',
      uploadLink,
    })

    res.json({ insurance: updated, recipient: 'adjuster', documentRequest: { ...docRequest, requestedDocs: ['dec_page'] } })
  } catch (error: any) {
    logger.error('Failed to request Dec Page', { error: error.message })
    res.status(500).json({ error: 'Failed to request Dec Page' })
  }
})

// Letters of representation — to each insurance carrier (Insurance tab) and each
// treating provider (Medical tab). See lib/representation-letters.
const letterDeliverySchema = z.object({
  body: z.string().trim().min(20).max(20000),
  delivery: z.enum(['email', 'download']),
  recipientEmail: z.string().trim().email().optional().or(z.literal('')),
  acknowledgeWarnings: z.boolean().optional(),
})

const carrierEmailSchema = z.object({
  emailSubject: z.string().trim().max(300).optional(),
  emailBody: z.string().trim().max(20000).optional(),
})

interface LetterTracking {
  status: string
  uploads: number
  lastUploadAt: Date | null
  filed: number
  processed: number
}

function serializeLetter(l: any, tracking?: LetterTracking | null) {
  return {
    id: l.id,
    kind: l.kind,
    insuranceDetailId: l.insuranceDetailId,
    caseContactId: l.caseContactId,
    providerName: l.providerName,
    recipientName: l.recipientName,
    recipientEmail: l.recipientEmail,
    deliveredVia: l.deliveredVia,
    includesLop: l.includesLop,
    subject: l.subject,
    createdAt: l.createdAt,
    recordsStatus: tracking?.status ?? null,
    requestType: l.requestType ?? null,
    recordTypes: parseJsonArray(l.recordTypes),
    recordsFrom: l.recordsFrom ?? null,
    recordsTo: l.recordsTo ?? null,
    representationBasis: l.representationBasis ?? null,
    approvedByEmail: l.approvedByEmail ?? l.sentByEmail ?? null,
    approvedByRole: l.approvedByRole ?? null,
    acknowledgedWarnings: Boolean(l.acknowledgedWarnings),
    signedByName: l.signedByName ?? null,
    followUpCount: l.followUpCount ?? 0,
    lastFollowUpAt: l.lastFollowUpAt ?? null,
    tracking: tracking
      ? { uploads: tracking.uploads, lastUploadAt: tracking.lastUploadAt, filed: tracking.filed, processed: tracking.processed }
      : null,
  }
}

async function listLeadLetters(leadId: string, assessmentId?: string | null) {
  const letters = await prisma.caseLetter.findMany({ where: { leadId }, orderBy: { createdAt: 'desc' } })
  const requestIds = letters.map((l) => l.documentRequestId).filter((id): id is string => Boolean(id))
  const [requests, evidence] = requestIds.length
    ? await Promise.all([
        prisma.documentRequest.findMany({
          where: { id: { in: requestIds } },
          select: { id: true, status: true, externalUploads: { select: { createdAt: true } } },
        }),
        assessmentId
          ? prisma.evidenceFile.findMany({
              where: { assessmentId, provenanceSource: { in: requestIds.map(opposingProvenance) } },
              select: { provenanceSource: true, processingStatus: true },
            })
          : Promise.resolve([] as Array<{ provenanceSource: string | null; processingStatus: string }>),
      ])
    : [[], []]
  const tracking = new Map<string, LetterTracking>()
  for (const r of requests) {
    const files = evidence.filter((e) => e.provenanceSource === opposingProvenance(r.id))
    const uploadDates = r.externalUploads.map((u) => u.createdAt.getTime())
    tracking.set(r.id, {
      status: r.status,
      uploads: r.externalUploads.length,
      lastUploadAt: uploadDates.length ? new Date(Math.max(...uploadDates)) : null,
      filed: files.length,
      processed: files.filter((f) => f.processingStatus === 'completed').length,
    })
  }
  return letters.map((l) => serializeLetter(l, l.documentRequestId ? tracking.get(l.documentRequestId) : null))
}

/** Test cases never send; staff may prepare but only attorneys sign a letter of protection. */
async function letterSafety(lead: { id: string; assessmentId: string }) {
  const [representation, test] = await Promise.all([getRepresentationStatus(lead.id), isTestCase(lead.assessmentId)])
  return { representation, isTest: test.isTest, testDocuments: test.documents.map((d) => d.fileName) }
}

function checksError(checks: RequestCheck[], acknowledged: boolean, isTest: boolean) {
  if (isTest) {
    return {
      status: 409,
      body: {
        error: 'This case contains synthetic or test documents, so nothing can be sent to a third party. Download a watermarked test copy instead.',
        code: 'TEST_CASE',
        checks,
      },
    }
  }
  const blocking = blockingChecks(checks)
  if (blocking.length) {
    return { status: 409, body: { error: blocking[0].detail, code: 'LETTER_CHECKS_FAILED', checks } }
  }
  if (warningChecks(checks).length && !acknowledged) {
    return {
      status: 409,
      body: { error: 'Review and acknowledge the warnings before sending.', code: 'LETTER_WARNINGS_UNACKNOWLEDGED', checks },
    }
  }
  return null
}

function sendPdfResponse(res: any, pdf: Buffer, fileName: string) {
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
  res.send(pdf)
}

router.get('/leads/:leadId/representation', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json(await getRepresentationStatus(auth.lead.id))
  } catch (error: any) {
    logger.error('Failed to load representation status', { error: error.message })
    res.status(500).json({ error: 'Failed to load representation status' })
  }
})

const attestationSchema = z.object({
  engagementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(1000).optional(),
  confirm: z.literal(true),
})

router.post('/leads/:leadId/representation/attest', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (!auth.attorney) return res.status(403).json({ error: 'Only an attorney can attest to the engagement.' })
    const parsed = attestationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Enter the engagement date and confirm the statement.' })
    const engagementDate = new Date(`${parsed.data.engagementDate}T00:00:00Z`)
    if (engagementDate.getTime() > Date.now()) return res.status(400).json({ error: 'The engagement date cannot be in the future.' })
    await (prisma as any).representationAttestation.create({
      data: {
        leadId: auth.lead.id,
        attorneyName: auth.attorney.name || req.user?.email || 'Attorney',
        attestedByUserId: req.user?.id || null,
        attestedByEmail: req.user?.email || null,
        engagementDate,
        note: parsed.data.note || null,
      },
    })
    logger.info('Representation attested', { leadId: auth.lead.id, by: req.user?.email })
    res.json(await getRepresentationStatus(auth.lead.id))
  } catch (error: any) {
    logger.error('Failed to record attestation', { error: error.message })
    res.status(500).json({ error: 'Failed to record the attestation' })
  }
})

router.delete('/leads/:leadId/representation/attest/:id', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (!auth.attorney) return res.status(403).json({ error: 'Only an attorney can withdraw an attestation.' })
    await (prisma as any).representationAttestation.updateMany({
      where: { id: req.params.id, leadId: auth.lead.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    res.json(await getRepresentationStatus(auth.lead.id))
  } catch (error: any) {
    logger.error('Failed to withdraw attestation', { error: error.message })
    res.status(500).json({ error: 'Failed to withdraw the attestation' })
  }
})

router.get('/leads/:leadId/letters', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json({ letters: await listLeadLetters(auth.lead.id, auth.lead.assessmentId) })
  } catch (error: any) {
    logger.error('Failed to list letters', { error: error.message })
    res.status(500).json({ error: 'Failed to load letters' })
  }
})

router.get('/leads/:leadId/letters/:letterId/pdf', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const letter = await prisma.caseLetter.findFirst({ where: { id: req.params.letterId, leadId: auth.lead.id } })
    const pdf = letter ? await readLetterPdf(letter.filePath) : null
    if (!letter || !pdf) return res.status(404).json({ error: 'Letter not found' })
    const prefix = letter.kind === 'provider_lor' ? 'records-request' : letter.kind === 'provider_lop' ? 'letter-of-protection' : 'letter-of-representation'
    sendPdfResponse(res, pdf, `${prefix}-${letter.id}.pdf`)
  } catch (error: any) {
    logger.error('Failed to download letter', { error: error.message })
    res.status(500).json({ error: 'Failed to download letter' })
  }
})

// Firm templates tagged for a letter of representation ('provider_lor' | 'carrier_lor').
router.get('/leads/:leadId/letter-templates', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const use = parseLetterUse(req.query.use)
    if (!use) return res.status(400).json({ error: 'use must be provider_lor, provider_lop or carrier_lor' })
    const lawFirmId = await lawFirmIdForLead(auth.lead)
    res.json({ templates: lawFirmId ? await listLetterTemplates(lawFirmId, use) : [] })
  } catch (error: any) {
    logger.error('Failed to list letter templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load templates' })
  }
})

router.get('/leads/:leadId/insurance/:id/dec-page-review', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json(await decPageReview(auth.lead.assessmentId, req.params.id))
  } catch (error: any) {
    logger.error('Failed to load dec page review', { error: error.message })
    res.status(500).json({ error: 'Failed to load the declarations page' })
  }
})

const decPageVerifySchema = z.object({
  policyNumber: z.string().max(191).nullable().optional(),
  insuredName: z.string().max(191).nullable().optional(),
  policyLimit: z.number().nonnegative().nullable().optional(),
  policyLimitBasis: z.enum(LIMIT_BASES).nullable().optional(),
  coverageStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  coverageEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
})

router.post('/leads/:leadId/insurance/:id/verify-dec-page', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = decPageVerifySchema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: 'Check the policy number, limit and dates.' })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    await verifyDecPage(auth.lead.assessmentId, req.params.id, parsed.data, { actorId: req.user?.id ?? null, actorName })
    void runCaseRecalculation(auth.lead.assessmentId, 'insurance_updated')
    const record = await prisma.insuranceDetail.findUnique({ where: { id: req.params.id }, select: insuranceDetailSelect })
    res.json(record)
  } catch (error: any) {
    if (error instanceof FindingReviewError) return res.status(error.status).json({ error: error.message })
    logger.error('Failed to verify dec page', { error: error.message })
    res.status(500).json({ error: 'Failed to verify the declarations page' })
  }
})

router.get('/leads/:leadId/insurance/:id/lor-preview', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const insurance = await prisma.insuranceDetail.findFirst({
      where: { id: req.params.id, assessmentId: auth.lead.assessmentId },
    })
    if (!insurance) return res.status(404).json({ error: 'Insurance record not found' })
    const ctx = await loadLetterContext(auth.lead.id)
    if (!ctx) return res.status(404).json({ error: 'Case not found' })
    const templateId = String(req.query.templateId || '').trim()
    let body = carrierLetterBody(ctx, insurance)
    if (templateId) {
      const lawFirmId = await lawFirmIdForLead(auth.lead)
      const fromTemplate = lawFirmId
        ? await renderLetterTemplate({
            lawFirmId,
            templateId,
            use: 'carrier_lor',
            ctx,
            recipient: {
              recipientName: insurance.carrierName,
              carrierName: insurance.carrierName,
              adjusterName: insurance.adjusterName,
              claimNumber: insurance.claimNumber?.trim() || 'Pending — please provide',
              policyNumber: insurance.policyNumber,
            },
          })
        : null
      if (!fromTemplate) return res.status(404).json({ error: 'That template is no longer available.' })
      body = fromTemplate
    }
    const safety = await letterSafety(auth.lead)
    const checks = requestChecks({
      kind: 'carrier_lor',
      body,
      delivery: insurance.adjusterEmail ? 'email' : 'download',
      recipientEmail: insurance.adjusterEmail,
      attorneyName: ctx.attorneyName,
      representation: safety.representation,
      isTest: safety.isTest,
    })
    const emailState = await loadCarrierEmailState(insurance)
    const { facts, recommendation } = carrierLetterFacts(ctx, insurance, { decPageOnFile: emailState.decPageOnFile })
    const email = carrierCoverEmail(ctx, insurance, emailState, { withUploadLink: true })
    res.json({
      body,
      email: { ...email, uploadToken: SECURE_UPLOAD_TOKEN, followUp: Boolean(emailState.priorLetterAt) },
      blanks: countBlanks(body),
      recipientName: insurance.carrierName,
      recipientEmail: insurance.adjusterEmail,
      checks,
      representation: safety.representation,
      isTest: safety.isTest,
      testDocuments: safety.testDocuments,
      facts,
      recommendation,
    })
  } catch (error: any) {
    logger.error('Failed to build carrier letter preview', { error: error.message })
    res.status(500).json({ error: 'Failed to build the letter' })
  }
})

router.post('/leads/:leadId/insurance/:id/lor', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const notAccepted = checkLeadIsAccepted(auth.lead, 'sending a letter of representation')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })
    const parsed = letterDeliverySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'The letter is empty or the email address is invalid.' })

    const insurance = await prisma.insuranceDetail.findFirst({
      where: { id: req.params.id, assessmentId: auth.lead.assessmentId },
    })
    if (!insurance) return res.status(404).json({ error: 'Insurance record not found' })
    const recipientEmail = (parsed.data.recipientEmail || insurance.adjusterEmail || '').trim()
    if (parsed.data.delivery === 'email' && !recipientEmail) {
      return res.status(400).json({ error: "Add the adjuster's email, or download the letter to fax it." })
    }
    const ctx = await loadLetterContext(auth.lead.id)
    if (!ctx) return res.status(404).json({ error: 'Case not found' })

    const safety = await letterSafety(auth.lead)
    const checks = requestChecks({
      kind: 'carrier_lor',
      body: parsed.data.body,
      delivery: parsed.data.delivery,
      recipientEmail,
      attorneyName: ctx.attorneyName,
      representation: safety.representation,
      isTest: safety.isTest,
    })
    const refused = checksError(checks, Boolean(parsed.data.acknowledgeWarnings), safety.isTest)
    if (refused) return res.status(refused.status).json(refused.body)

    const actingAttorney = await resolveActingAttorney(auth)
    const email = carrierEmailSchema.safeParse(req.body)
    const result = await sendCarrierLetter({
      ctx,
      insurance,
      emailState: await loadCarrierEmailState(insurance),
      email: email.success ? { subject: email.data.emailSubject, body: email.data.emailBody } : undefined,
      attorneyId: actingAttorney?.id ?? null,
      body: parsed.data.body,
      delivery: parsed.data.delivery,
      recipientEmail,
      sentByEmail: req.user?.email || null,
      audit: {
        representationBasis: safety.representation.basis ?? 'omitted',
        checks,
        acknowledgedWarnings: Boolean(parsed.data.acknowledgeWarnings),
        approvedByRole: auth.attorney ? 'attorney' : 'staff',
      },
    })
    res.json({ letter: serializeLetter(result.letter), emailed: result.emailed, tasksCompleted: result.tasksCompleted })
  } catch (error: any) {
    logger.error('Failed to send carrier letter', { error: error.message })
    res.status(500).json({ error: error.message || 'Failed to send the letter' })
  }
})

router.get('/leads/:leadId/providers', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const [providers, letters, safety, hipaaEnvelopes] = await Promise.all([
      listCaseProviders(auth.lead.id, auth.lead.assessmentId),
      listLeadLetters(auth.lead.id, auth.lead.assessmentId),
      letterSafety(auth.lead),
      // Case-level, so the banner is right before any provider is added. A client
      // signature on an envelope still awaiting countersignature or sealing is
      // reported separately: records requests need the completed PDF.
      prisma.documentEnvelope.findMany({
        where: { leadId: auth.lead.id, documentType: 'hipaa_authorization', clientSignedAt: { not: null }, status: { notIn: ['voided', 'declined'] } },
        orderBy: { clientSignedAt: 'desc' },
        select: { status: true, signedAt: true, clientSignedAt: true },
      }),
    ])
    const coverage = await Promise.all(providers.map((p) => getHipaaCoverage(auth.lead.id, p.name)))
    const completed = hipaaEnvelopes.find((e) => e.status === 'signed')
    const awaiting = completed ? null : hipaaEnvelopes[0] ?? null
    res.json({
      hipaa: {
        signed: Boolean(completed),
        signedAt: (completed?.signedAt ?? completed?.clientSignedAt)?.toISOString() ?? null,
        clientSignedAwaitingCompletion: Boolean(awaiting),
        clientSignedAt: awaiting?.clientSignedAt?.toISOString() ?? null,
      },
      representation: safety.representation,
      isTest: safety.isTest,
      testDocuments: safety.testDocuments,
      canSignLop: Boolean(auth.attorney),
      providers: providers.map((p, i) => ({
        ...p,
        hipaaStatus: coverage[i].status,
        letters: letters.filter((l) => l.kind === 'provider_lor' && providerKey(l.providerName || '') === p.key),
        lops: letters.filter((l) => l.kind === 'provider_lop' && providerKey(l.providerName || '') === p.key),
      })),
    })
  } catch (error: any) {
    logger.error('Failed to list case providers', { error: error.message })
    res.status(500).json({ error: 'Failed to load providers' })
  }
})

const providerContactSchema = z.object({
  name: z.string().trim().min(2).max(200),
  email: z.string().trim().email().optional().or(z.literal('')),
  fax: z
    .string()
    .trim()
    .max(40)
    .regex(/^[0-9+().\-\s]*$/)
    .refine((v) => !v || v.replace(/\D/g, '').length >= 7)
    .optional(),
  address: z.string().trim().max(300).optional(),
  specialty: z.string().trim().max(120).optional(),
})

router.put('/leads/:leadId/providers/contact', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = providerContactSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Enter the provider name, and a valid email or fax number.' })
    }
    const attorneyId = auth.lead.assignedAttorneyId || auth.attorney?.id
    if (!attorneyId) return res.status(409).json({ error: 'Assign an attorney to this case first.' })

    const key = providerKey(parsed.data.name)
    const contacts = await prisma.caseContact.findMany({
      where: { leadId: auth.lead.id, contactType: 'medical_provider' },
    })
    const match = contacts.find(
      (c) => providerKey(c.companyName || [c.firstName, c.lastName].filter(Boolean).join(' ')) === key,
    )
    // Only the fields sent are changed, so saving a fax keeps the email and vice versa.
    const data = {
      ...(parsed.data.email !== undefined ? { email: parsed.data.email || null } : {}),
      ...(parsed.data.fax !== undefined ? { fax: parsed.data.fax || null } : {}),
      ...(parsed.data.address !== undefined ? { address: parsed.data.address || null } : {}),
      ...(parsed.data.specialty ? { title: parsed.data.specialty } : {}),
    }
    const contact = match
      ? await prisma.caseContact.update({ where: { id: match.id }, data })
      : await prisma.caseContact.create({
          data: {
            leadId: auth.lead.id,
            attorneyId,
            firstName: parsed.data.name,
            lastName: '',
            companyName: parsed.data.name,
            contactType: 'medical_provider',
            ...data,
          },
        })
    res.json({ contactId: contact.id, email: contact.email, fax: contact.fax, address: contact.address })
  } catch (error: any) {
    logger.error('Failed to save provider contact', { error: error.message })
    res.status(500).json({ error: 'Failed to save the provider' })
  }
})

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const requestScopeSchema = z.object({
  name: z.string().trim().min(2).max(200),
  requestType: z.enum(REQUEST_TYPES).optional(),
  recordTypes: z.array(z.enum(RECORD_TYPE_KEYS as [RecordType, ...RecordType[]])).max(12).optional(),
  from: isoDay.nullable().optional(),
  to: isoDay.nullable().optional(),
  templateId: z.string().trim().max(64).optional(),
})
type RequestScopeInput = z.infer<typeof requestScopeSchema>

async function loadProviderRequest(lead: { id: string; assessmentId: string }, name: string) {
  const ctx = await loadLetterContext(lead.id)
  if (!ctx) return null
  const providers = await listCaseProviders(lead.id, lead.assessmentId)
  const provider = providers.find((p) => p.key === providerKey(name)) || null
  const providerName = provider?.name || name
  const [safety, hipaa] = await Promise.all([letterSafety(lead), getHipaaCoverage(lead.id, providerName)])
  const { dob, source: dobSource } = await patientDob(lead.assessmentId, hipaa)
  return { ctx, providers, provider, providerName, safety, hipaa, dob, dobSource }
}
type LoadedProviderRequest = NonNullable<Awaited<ReturnType<typeof loadProviderRequest>>>

async function resolveRequestScope(input: RequestScopeInput, loaded: LoadedProviderRequest, assessmentId: string) {
  const defaults = await defaultServiceRange(assessmentId, loaded.providerName, loaded.ctx.dateOfLoss || null)
  const requestType = input.requestType ?? 'records_and_billing'
  return {
    requestType,
    recordTypes:
      input.recordTypes ??
      defaultRecordTypes(loaded.providerName, loaded.provider?.specialty, loaded.ctx.claimType, loaded.ctx.caseSubtype),
    from: input.from !== undefined ? input.from : defaults.from,
    to: input.to !== undefined ? input.to : defaults.to,
  }
}
type ResolvedScope = Awaited<ReturnType<typeof resolveRequestScope>>

function longIsoDay(iso: string | null): string {
  if (!iso) return ''
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

/** The built-in request, or the firm template filled with the same facts. Null if the template is gone. */
async function buildProviderRequestBody(
  lead: { assignedAttorneyId?: string | null },
  loaded: LoadedProviderRequest,
  scope: ResolvedScope,
  templateId?: string,
): Promise<string | null> {
  const { ctx, provider, providerName, safety, hipaa, dob } = loaded
  if (!templateId) {
    return providerRequestBody(ctx, {
      providerName,
      fax: provider?.fax ?? null,
      address: provider?.address ?? null,
      requestType: scope.requestType,
      recordTypes: scope.recordTypes,
      from: scope.from,
      to: scope.to,
      representationVerified: safety.representation.verified,
      hipaaSignedAt: hipaa.status === 'ok' ? hipaa.signedAt : null,
      dob,
    })
  }
  const lawFirmId = await lawFirmIdForLead(lead)
  if (!lawFirmId) return null
  const requested = [
    ...(scope.requestType !== 'billing' ? scope.recordTypes.map((t) => `- ${RECORD_TYPES[t]}`) : []),
    ...(scope.requestType !== 'records' ? ['- An itemized billing statement with CPT/HCPCS codes, charges, payments, adjustments and balance'] : []),
  ].join('\n')
  return renderLetterTemplate({
    lawFirmId,
    templateId,
    use: 'provider_lor',
    ctx,
    recipient: { recipientName: providerName, providerName, fax: provider?.fax ?? null },
    extraTokens: {
      patient_dob: dob || '',
      provider_address: provider?.address || '',
      records_from: longIsoDay(scope.from) || ctx.dateOfLoss,
      records_to: scope.to ? longIsoDay(scope.to) : 'the present',
      records_requested: requested,
      hipaa_signed_date: hipaa.status === 'ok' && hipaa.signedAt ? longIsoDay(hipaa.signedAt.slice(0, 10)) : '',
    },
  })
}

function providerRequestChecks(
  loaded: LoadedProviderRequest,
  scope: ResolvedScope,
  body: string,
  delivery: 'email' | 'download',
  recipientEmail: string | null,
) {
  return requestChecks({
    kind: 'provider_request',
    body,
    delivery,
    recipientEmail,
    fax: loaded.provider?.fax ?? null,
    address: loaded.provider?.address ?? null,
    attorneyName: loaded.ctx.attorneyName,
    representation: loaded.safety.representation,
    hipaa: loaded.hipaa,
    dob: loaded.dob,
    isTest: loaded.safety.isTest,
    requestType: scope.requestType,
    recordTypes: scope.recordTypes,
    from: scope.from,
    to: scope.to,
    claimType: loaded.ctx.claimType,
    caseSubtype: loaded.ctx.caseSubtype,
  })
}

router.post('/leads/:leadId/providers/request-preview', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = requestScopeSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Choose a provider, request type, record types and dates.' })
    const loaded = await loadProviderRequest(auth.lead, parsed.data.name)
    if (!loaded) return res.status(404).json({ error: 'Case not found' })
    const scope = await resolveRequestScope(parsed.data, loaded, auth.lead.assessmentId)
    const body = await buildProviderRequestBody(auth.lead, loaded, scope, parsed.data.templateId)
    if (body === null) return res.status(404).json({ error: 'That template is no longer available.' })
    const email = loaded.provider?.email ?? null
    const { hipaa } = loaded
    res.json({
      body,
      blanks: countBlanks(body),
      subject: requestSubject(loaded.ctx.clientName, scope.requestType),
      scope,
      recordTypeOptions: RECORD_TYPES,
      checks: providerRequestChecks(loaded, scope, body, email ? 'email' : 'download', email),
      representation: loaded.safety.representation,
      hipaa: { status: hipaa.status, signedAt: hipaa.signedAt, expiresAt: hipaa.expiresAt, custodian: hipaa.custodian },
      patient: { name: loaded.ctx.clientName, dob: loaded.dob, dobSource: loaded.dobSource, dateOfInjury: loaded.ctx.dateOfLoss },
      caseType: {
        label: caseTypeLabel(loaded.ctx.claimType, loaded.ctx.caseSubtype),
        family: caseFamily(loaded.ctx.claimType, loaded.ctx.caseSubtype),
      },
      provider: {
        name: loaded.providerName,
        email,
        fax: loaded.provider?.fax ?? null,
        address: loaded.provider?.address ?? null,
        specialty: loaded.provider?.specialty ?? null,
      },
      isTest: loaded.safety.isTest,
      testDocuments: loaded.safety.testDocuments,
      recipientEmail: email,
    })
  } catch (error: any) {
    logger.error('Failed to build provider request preview', { error: error.message })
    res.status(500).json({ error: 'Failed to build the request' })
  }
})

const requestChecksSchema = requestScopeSchema.extend({
  body: z.string().max(20000),
  delivery: z.enum(['email', 'download']),
  recipientEmail: z.string().trim().max(320).optional(),
})

router.post('/leads/:leadId/providers/request-checks', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = requestChecksSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' })
    const loaded = await loadProviderRequest(auth.lead, parsed.data.name)
    if (!loaded) return res.status(404).json({ error: 'Case not found' })
    const scope = await resolveRequestScope(parsed.data, loaded, auth.lead.assessmentId)
    res.json({
      checks: providerRequestChecks(loaded, scope, parsed.data.body, parsed.data.delivery, parsed.data.recipientEmail || null),
    })
  } catch (error: any) {
    logger.error('Failed to check provider request', { error: error.message })
    res.status(500).json({ error: 'Failed to check the request' })
  }
})

const draftPdfSchema = z.object({
  body: z.string().trim().min(1).max(20000),
  kind: z.enum(['provider_lor', 'provider_lop', 'carrier_lor']),
})

/** A watermarked PDF of the current draft: the review preview, and the only output a test case allows. Not logged as sent. */
router.post('/leads/:leadId/letters/draft-pdf', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = draftPdfSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'The letter is empty.' })
    const ctx = await loadLetterContext(auth.lead.id)
    if (!ctx) return res.status(404).json({ error: 'Case not found' })
    const { isTest } = await isTestCase(auth.lead.assessmentId)
    const body = parsed.data.body.split('{{records_upload_link}}').join('[secure upload link is inserted when the letter is sent]')
    const filePath = await renderLetterPdf(ctx, body, 'draft', { watermark: isTest ? 'TEST — NOT SENT' : 'DRAFT — NOT SENT' })
    const pdf = await readLetterPdf(filePath)
    fs.promises.unlink(filePath).catch(() => undefined)
    if (!pdf) return res.status(500).json({ error: 'Could not render the PDF' })
    sendPdfResponse(res, pdf, `${isTest ? 'test-copy' : 'draft'}-${parsed.data.kind}.pdf`)
  } catch (error: any) {
    logger.error('Failed to render draft letter PDF', { error: error.message })
    res.status(500).json({ error: 'Failed to render the PDF' })
  }
})

router.post('/leads/:leadId/providers/lor', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const notAccepted = checkLeadIsAccepted(auth.lead, 'sending a records request')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })
    const parsed = letterDeliverySchema.merge(requestScopeSchema).safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'The letter is empty or the email address is invalid.' })
    const attorneyId = auth.lead.assignedAttorneyId || auth.attorney?.id
    if (!attorneyId) return res.status(409).json({ error: 'Assign an attorney to this case first.' })

    const loaded = await loadProviderRequest(auth.lead, parsed.data.name)
    if (!loaded) return res.status(404).json({ error: 'Case not found' })
    const scope = await resolveRequestScope(parsed.data, loaded, auth.lead.assessmentId)
    const recipientEmail = (parsed.data.recipientEmail || loaded.provider?.email || '').trim()
    const checks = providerRequestChecks(loaded, scope, parsed.data.body, parsed.data.delivery, recipientEmail || null)
    const refused = checksError(checks, Boolean(parsed.data.acknowledgeWarnings), loaded.safety.isTest)
    if (refused) return res.status(refused.status).json(refused.body)
    if (!loaded.hipaa.envelopeId) return res.status(409).json({ error: 'No signed HIPAA authorization covers this provider.', checks })

    const result = await sendProviderLetter({
      ctx: loaded.ctx,
      attorneyId,
      providerName: loaded.providerName,
      caseContactId: loaded.provider?.contactId || null,
      hipaa: { id: loaded.hipaa.envelopeId, signedFilePath: loaded.hipaa.signedFilePath },
      request: {
        type: scope.requestType,
        recordTypes: scope.requestType === 'billing' ? [] : scope.recordTypes,
        from: scope.from,
        to: scope.to,
        subject: requestSubject(loaded.ctx.clientName, scope.requestType),
      },
      allProviderNames: loaded.providers.map((p) => p.name),
      body: parsed.data.body,
      delivery: parsed.data.delivery,
      recipientEmail,
      sentByEmail: req.user?.email || null,
      audit: {
        representationBasis: loaded.safety.representation.basis ?? 'omitted',
        checks,
        acknowledgedWarnings: Boolean(parsed.data.acknowledgeWarnings),
        approvedByRole: auth.attorney ? 'attorney' : 'staff',
      },
    })
    const tracking = { status: 'pending', uploads: 0, lastUploadAt: null, filed: 0, processed: 0 }
    res.json({ letter: serializeLetter(result.letter, tracking), emailed: result.emailed, tasksCompleted: result.tasksCompleted })
  } catch (error: any) {
    logger.error('Failed to send provider records request', { error: error.message })
    res.status(500).json({ error: error.message || 'Failed to send the request' })
  }
})

const lopScopeSchema = z.object({
  name: z.string().trim().min(2).max(200),
  from: isoDay.nullable().optional(),
  to: isoDay.nullable().optional(),
  reductionTerms: z.string().trim().max(600).optional(),
  templateId: z.string().trim().max(64).optional(),
})

async function buildLopDraft(lead: { id: string; assessmentId: string; assignedAttorneyId?: string | null }, input: z.infer<typeof lopScopeSchema>) {
  const loaded = await loadProviderRequest(lead, input.name)
  if (!loaded) return null
  const defaults = await defaultServiceRange(lead.assessmentId, loaded.providerName, loaded.ctx.dateOfLoss || null)
  const from = input.from !== undefined ? input.from : defaults.from
  const to = input.to !== undefined ? input.to : null
  let body: string | null = letterOfProtectionBody(loaded.ctx, {
    providerName: loaded.providerName,
    fax: loaded.provider?.fax ?? null,
    address: loaded.provider?.address ?? null,
    from,
    to,
    reductionTerms: input.reductionTerms,
  })
  if (input.templateId) {
    const lawFirmId = await lawFirmIdForLead(lead)
    body = lawFirmId
      ? await renderLetterTemplate({
          lawFirmId,
          templateId: input.templateId,
          use: 'provider_lop',
          ctx: loaded.ctx,
          recipient: { recipientName: loaded.providerName, providerName: loaded.providerName, fax: loaded.provider?.fax ?? null },
          extraTokens: {
            provider_address: loaded.provider?.address || '',
            records_from: longIsoDay(from) || loaded.ctx.dateOfLoss,
            records_to: to ? longIsoDay(to) : 'onward',
          },
        })
      : null
  }
  return { loaded, from, to, body }
}

function lopChecks(loaded: LoadedProviderRequest, ctx: LetterContext, body: string, delivery: 'email' | 'download', recipientEmail: string | null, signer: string) {
  return requestChecks({
    kind: 'provider_lop',
    body,
    delivery,
    recipientEmail,
    fax: loaded.provider?.fax ?? null,
    address: loaded.provider?.address ?? null,
    attorneyName: signer || ctx.attorneyName,
    representation: loaded.safety.representation,
    isTest: loaded.safety.isTest,
    claimType: ctx.claimType,
    caseSubtype: ctx.caseSubtype,
  })
}

router.post('/leads/:leadId/providers/lop-preview', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = lopScopeSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' })
    const draft = await buildLopDraft(auth.lead, parsed.data)
    if (!draft) return res.status(404).json({ error: 'Case not found' })
    if (draft.body === null) return res.status(404).json({ error: 'That template is no longer available.' })
    const { loaded } = draft
    const email = loaded.provider?.email ?? null
    const signer = auth.attorney?.name || ''
    const existing = await prisma.caseLetter.count({
      where: { leadId: auth.lead.id, kind: 'provider_lop', providerName: { equals: loaded.providerName, mode: 'insensitive' } },
    })
    res.json({
      body: draft.body,
      from: draft.from,
      to: draft.to,
      checks: lopChecks(loaded, loaded.ctx, draft.body, email ? 'email' : 'download', email, signer),
      representation: loaded.safety.representation,
      canSign: Boolean(auth.attorney),
      signerName: signer,
      alreadyIssued: existing,
      provider: { name: loaded.providerName, email, fax: loaded.provider?.fax ?? null, address: loaded.provider?.address ?? null },
      isTest: loaded.safety.isTest,
      recipientEmail: email,
    })
  } catch (error: any) {
    logger.error('Failed to build letter of protection', { error: error.message })
    res.status(500).json({ error: 'Failed to build the letter of protection' })
  }
})

const lopSendSchema = letterDeliverySchema.merge(lopScopeSchema).extend({
  confirmTermsReviewed: z.literal(true),
  confirmClientAuthorized: z.literal(true),
  signatureName: z.string().trim().min(2).max(200),
})

router.post('/leads/:leadId/providers/lop', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (!auth.attorney) return res.status(403).json({ error: 'Only an attorney can sign and issue a letter of protection.' })
    const notAccepted = checkLeadIsAccepted(auth.lead, 'issuing a letter of protection')
    if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })
    const parsed = lopSendSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Confirm you reviewed the terms and the client authorized this letter, and type your name to sign.' })
    }
    const signer = String(auth.attorney.name || '').trim()
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, ' ').trim()
    if (!signer || norm(parsed.data.signatureName) !== norm(signer)) {
      return res.status(400).json({ error: `Type your full name exactly as "${signer || 'your attorney profile name'}" to sign.` })
    }
    const loaded = await loadProviderRequest(auth.lead, parsed.data.name)
    if (!loaded) return res.status(404).json({ error: 'Case not found' })
    const recipientEmail = (parsed.data.recipientEmail || loaded.provider?.email || '').trim()
    const checks = lopChecks(loaded, loaded.ctx, parsed.data.body, parsed.data.delivery, recipientEmail || null, signer)
    const refused = checksError(checks, Boolean(parsed.data.acknowledgeWarnings), loaded.safety.isTest)
    if (refused) return res.status(refused.status).json(refused.body)

    const signedBody = `${parsed.data.body.trimEnd()}\n\n${lopSignatureBlock(loaded.ctx, signer, new Date())}`
    const result = await sendLetterOfProtection({
      ctx: loaded.ctx,
      providerName: loaded.providerName,
      caseContactId: loaded.provider?.contactId || null,
      signedByName: signer,
      body: signedBody,
      delivery: parsed.data.delivery,
      recipientEmail,
      sentByEmail: req.user?.email || null,
      audit: {
        representationBasis: loaded.safety.representation.basis ?? 'omitted',
        checks: [
          ...checks,
          { key: 'terms_reviewed', label: 'Terms reviewed', status: 'ok', detail: 'Confirmed by the signing attorney.' },
          { key: 'client_authorized', label: 'Client authorized', status: 'ok', detail: 'Confirmed by the signing attorney.' },
        ],
        acknowledgedWarnings: Boolean(parsed.data.acknowledgeWarnings),
        approvedByRole: 'attorney',
      },
    })
    res.json({ letter: serializeLetter(result.letter), emailed: result.emailed, tasksCompleted: 0 })
  } catch (error: any) {
    logger.error('Failed to issue letter of protection', { error: error.message })
    res.status(500).json({ error: error.message || 'Failed to issue the letter of protection' })
  }
})

router.post('/leads/:leadId/letters/:letterId/follow-up', authMiddleware, firmGate('request'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { isTest } = await isTestCase(auth.lead.assessmentId)
    if (isTest) return res.status(409).json({ error: 'This case contains test documents, so nothing can be sent.', code: 'TEST_CASE' })
    const letter = await prisma.caseLetter.findFirst({ where: { id: req.params.letterId, leadId: auth.lead.id, kind: 'provider_lor' } })
    if (!letter) return res.status(404).json({ error: 'Records request not found' })
    const providers = await listCaseProviders(auth.lead.id, auth.lead.assessmentId)
    const provider = providers.find((p) => p.key === providerKey(letter.providerName || ''))
    const email = String(req.body?.recipientEmail || letter.recipientEmail || provider?.email || '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Add the provider's records email to send a follow-up, or follow up by fax or phone." })
    }
    const ctx = await loadLetterContext(auth.lead.id)
    if (!ctx) return res.status(404).json({ error: 'Case not found' })
    const result = await sendRecordsFollowUp({ ctx, letterId: letter.id, recipientEmail: email })
    res.json({ ...result, recipientEmail: email })
  } catch (error: any) {
    const status = typeof error?.status === 'number' ? error.status : 500
    if (status === 500) logger.error('Failed to send records follow-up', { error: error.message })
    res.status(status).json({ error: error.message || 'Failed to send the follow-up' })
  }
})

// Lien holders
router.get('/leads/:leadId/liens', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const records = await prisma.lienHolder.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: lienHolderSelect
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load lien holders', { error: error.message })
    res.status(500).json({ error: 'Failed to load lien holders' })
  }
})

router.post('/leads/:leadId/liens', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { name, type, amount, finalAmount, status, notes } = req.body

    if (!name) {
      return res.status(400).json({ error: 'name is required' })
    }

    const record = await prisma.lienHolder.create({
      data: {
        assessmentId: lead.assessmentId,
        name,
        type: type || null,
        amount: amount != null && amount !== '' ? Number(amount) : null,
        finalAmount: finalAmount != null && finalAmount !== '' ? Number(finalAmount) : null,
        status: status || 'open',
        notes: notes || null
      },
      select: lienHolderSelect
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create lien holder', { error: error.message })
    res.status(500).json({ error: 'Failed to create lien holder' })
  }
})

router.patch('/leads/:leadId/liens/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { name, type, amount, finalAmount, status, notes } = req.body

    const owned = await prisma.lienHolder.findFirst({
      where: { id, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!owned) return res.status(404).json({ error: 'Lien holder not found' })

    const record = await prisma.lienHolder.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(amount !== undefined ? { amount: amount != null && amount !== '' ? Number(amount) : null } : {}),
        ...(finalAmount !== undefined
          ? { finalAmount: finalAmount != null && finalAmount !== '' ? Number(finalAmount) : null }
          : {}),
        ...(status !== undefined ? { status } : {}),
        ...(notes !== undefined ? { notes } : {})
      },
      select: lienHolderSelect
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to update lien holder', { error: error.message })
    res.status(500).json({ error: 'Failed to update lien holder' })
  }
})

router.delete('/leads/:leadId/liens/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.lienHolder.deleteMany({
      where: { id, assessmentId: auth.lead.assessmentId },
    })
    if (removed.count === 0) return res.status(404).json({ error: 'Lien holder not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete lien holder', { error: error.message })
    res.status(500).json({ error: 'Failed to delete lien holder' })
  }
})

// ---------------------------------------------------------------------------
// Settlement / net-to-client engine
// ---------------------------------------------------------------------------

const caseExpenseSelect = {
  id: true,
  assessmentId: true,
  category: true,
  description: true,
  amount: true,
  incurredAt: true,
  createdAt: true,
  updatedAt: true,
} as const

// Full settlement waterfall (gross → fee → costs → liens → net) plus warnings.
router.get('/leads/:leadId/settlement', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const result = await computeSettlement(auth.lead.assessmentId)
    res.json({ ...result, assessmentId: auth.lead.assessmentId })
  } catch (error: any) {
    logger.error('Failed to compute settlement', { error: error.message })
    res.status(500).json({ error: 'Failed to compute settlement' })
  }
})

// Upsert the persisted scenario inputs, then return the recomputed waterfall.
router.patch('/leads/:leadId/settlement', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { grossAmount, contingencyPct, feeBasis, notes, includeStaffTime } = req.body

    const grossValue =
      grossAmount === null || grossAmount === '' ? null : grossAmount != null ? Number(grossAmount) : undefined
    const pctValue = contingencyPct != null && contingencyPct !== '' ? Number(contingencyPct) : undefined
    const basisValue = feeBasis === 'net_of_costs' || feeBasis === 'gross' ? feeBasis : undefined
    const staffValue = typeof includeStaffTime === 'boolean' ? includeStaffTime : undefined

    await prisma.settlementScenario.upsert({
      where: { assessmentId: lead.assessmentId },
      create: {
        assessmentId: lead.assessmentId,
        grossAmount: grossValue === undefined ? null : grossValue,
        contingencyPct: pctValue ?? 33.33,
        feeBasis: basisValue ?? 'gross',
        includeStaffTime: staffValue ?? false,
        notes: notes ?? null,
      },
      update: {
        ...(grossValue !== undefined ? { grossAmount: grossValue } : {}),
        ...(pctValue !== undefined ? { contingencyPct: pctValue } : {}),
        ...(basisValue !== undefined ? { feeBasis: basisValue } : {}),
        ...(staffValue !== undefined ? { includeStaffTime: staffValue } : {}),
        ...(notes !== undefined ? { notes: notes ?? null } : {}),
      },
    })

    void recordCaseChange({
      assessmentId: lead.assessmentId,
      source: 'attorney',
      action: 'settlement_updated',
      entityType: 'settlement',
      entityId: lead.assessmentId,
      summary: grossValue != null ? `Settlement scenario updated (gross ${grossValue})` : 'Settlement scenario updated',
      actor: { type: 'user', id: req.user?.id ?? null },
    })

    const result = await computeSettlement(lead.assessmentId)
    res.json({ ...result, assessmentId: lead.assessmentId })
  } catch (error: any) {
    logger.error('Failed to update settlement scenario', { error: error.message })
    res.status(500).json({ error: 'Failed to update settlement scenario' })
  }
})

/**
 * Advance the settlement lifecycle: draft → finalized → disbursed.
 *
 * These are the transitions that move the case stage into SETTLEMENT_PENDING and
 * then DISBURSEMENT — until now DISBURSEMENT was unreachable. Finalizing requires
 * a positive gross recovery to model against; disbursing requires a finalized
 * scenario. `reopen` returns to draft.
 */
router.post('/leads/:leadId/settlement/status', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const target = String(req.body?.status || '').toLowerCase()
    if (!['finalized', 'disbursed', 'draft'].includes(target)) {
      return res.status(400).json({ error: 'status must be finalized, disbursed, or draft' })
    }
    if (target === 'disbursed') {
      const member = await resolveMemberAccess(prisma as any, req.user)
      const firmId = attorney?.lawFirmId || auth.firmMember?.lawFirmId || null
      const permitted = member
        ? canMutateTrust({ membershipStatus: 'active', permissions: member.permissions })
        : canMutateTrust({
            assignedAttorney: Boolean(attorney),
            memberlessFirm: !firmId || await isMemberlessFirm(prisma as any, firmId),
          })
      if (!permitted) {
        return res.status(403).json({
          error: 'Active firm membership with financial or case-management permission is required.',
        })
      }
    }

    const current = await prisma.settlementScenario.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { status: true, grossAmount: true },
    })

    let clientApproval: { via: 'portal'; negotiationEventId: string } | { via: 'attorney_note'; note: string } | null = null
    if (target === 'finalized' && current?.status !== 'disbursed') {
      // The predicted median is an estimate; a settlement is only final against
      // the amount actually agreed, and only once the client has said yes to it.
      const agreed = Number(current?.grossAmount)
      if (!(agreed > 0)) {
        return res.status(409).json({
          code: 'AGREED_AMOUNT_REQUIRED',
          error: 'Enter the agreed settlement amount before finalizing. The estimate cannot be finalized.',
        })
      }
      const accepted = await prisma.negotiationEvent.findFirst({
        where: { assessmentId: lead.assessmentId, clientDecision: 'accepted', amount: { gte: agreed - 1, lte: agreed + 1 } },
        orderBy: { clientDecidedAt: 'desc' },
        select: { id: true },
      })
      const note = String(req.body?.clientApprovalNote ?? '').trim().slice(0, 1000)
      if (accepted) {
        clientApproval = { via: 'portal', negotiationEventId: accepted.id }
      } else if (note.length >= 10) {
        clientApproval = { via: 'attorney_note', note }
      } else {
        return res.status(409).json({
          code: 'CLIENT_ACCEPTANCE_REQUIRED',
          error:
            'The client has not accepted this amount in their portal. Share the offer with them from Negotiation, or record how they approved it.',
        })
      }
    }
    if (target === 'disbursed' && current?.status !== 'finalized' && current?.status !== 'disbursed') {
      return res.status(400).json({ error: 'Finalize the settlement before marking it disbursed.' })
    }
    if (target === 'disbursed' && process.env.TRUST_ACCOUNTING_LEGACY_BYPASS !== 'true') {
      const latest = await prisma.settlementStatement.findFirst({
        where: { assessmentId: lead.assessmentId, status: { not: 'void' } },
        include: { approvals: true },
        orderBy: { version: 'desc' },
      })
      if (!canDisburseWithStatement({
        statement: latest,
        latestVersion: latest?.version,
        approvals: latest?.approvals,
      })) {
        return res.status(409).json({
          code: 'SETTLEMENT_STATEMENT_APPROVAL_REQUIRED',
          error: 'The current settlement statement must be approved by both the client and attorney before disbursement.',
        })
      }
    }

    const actorName = requestActorName(req.user)
    const now = new Date()
    await prisma.settlementScenario.upsert({
      where: { assessmentId: lead.assessmentId },
      create: {
        assessmentId: lead.assessmentId,
        status: target,
        finalizedAt: target === 'finalized' || target === 'disbursed' ? now : null,
        finalizedByName: target === 'finalized' || target === 'disbursed' ? actorName : null,
        disbursedAt: target === 'disbursed' ? now : null,
        disbursedByName: target === 'disbursed' ? actorName : null,
      },
      update: {
        status: target,
        ...(target === 'finalized'
          ? { finalizedAt: current?.status === 'disbursed' ? undefined : now, finalizedByName: actorName, disbursedAt: null, disbursedByName: null }
          : {}),
        ...(target === 'disbursed' ? { disbursedAt: now, disbursedByName: actorName } : {}),
        ...(target === 'draft' ? { finalizedAt: null, finalizedByName: null, disbursedAt: null, disbursedByName: null } : {}),
      },
    })

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: `settlement_${target}`,
      entityType: 'settlement',
      entityId: lead.assessmentId,
      metadata: { leadId: lead.id, ...(clientApproval ? { clientApproval } : {}) },
    })

    void recordCaseChange({
      assessmentId: lead.assessmentId,
      source: 'attorney',
      action: target === 'disbursed' ? 'settlement_disbursed' : target === 'finalized' ? 'settlement_finalized' : 'settlement_reopened',
      entityType: 'settlement',
      entityId: lead.assessmentId,
      summary:
        target === 'disbursed'
          ? 'Settlement funds disbursed to client'
          : target === 'finalized'
            ? clientApproval?.via === 'attorney_note'
              ? `Settlement finalized; client approval recorded by attorney: ${clientApproval.note}`
              : 'Settlement finalized; client accepted the amount in their portal'
            : 'Settlement reopened',
      actor: { type: 'user', id: req.user?.id ?? null, label: actorName },
    })

    // Advance the case stage (→ SETTLEMENT_PENDING / DISBURSEMENT).
    void syncCaseStage(lead.assessmentId, { source: 'attorney' })

    const result = await computeSettlement(lead.assessmentId)
    res.json({ ...result, assessmentId: lead.assessmentId })
  } catch (error: any) {
    logger.error('Failed to update settlement status', { error: error.message })
    res.status(500).json({ error: 'Failed to update settlement status' })
  }
})

// Case expenses (costs advanced)
router.get('/leads/:leadId/expenses', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const records = await prisma.caseExpense.findMany({
      where: { assessmentId: auth.lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: caseExpenseSelect,
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load case expenses', { error: error.message })
    res.status(500).json({ error: 'Failed to load case expenses' })
  }
})

router.post('/leads/:leadId/expenses', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { category, description, amount, incurredAt } = req.body
    if (!description) {
      return res.status(400).json({ error: 'description is required' })
    }
    if (amount == null || amount === '' || Number.isNaN(Number(amount))) {
      return res.status(400).json({ error: 'amount is required' })
    }
    const record = await prisma.caseExpense.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        category: category || 'other',
        description,
        amount: Number(amount),
        incurredAt: incurredAt ? new Date(incurredAt) : null,
      },
      select: caseExpenseSelect,
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create case expense', { error: error.message })
    res.status(500).json({ error: 'Failed to create case expense' })
  }
})

router.patch('/leads/:leadId/expenses/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { category, description, amount, incurredAt } = req.body
    const owned = await prisma.caseExpense.findFirst({
      where: { id, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!owned) return res.status(404).json({ error: 'Case expense not found' })
    const record = await prisma.caseExpense.update({
      where: { id },
      data: {
        ...(category !== undefined ? { category: category || 'other' } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(amount !== undefined && amount !== '' ? { amount: Number(amount) } : {}),
        ...(incurredAt !== undefined ? { incurredAt: incurredAt ? new Date(incurredAt) : null } : {}),
      },
      select: caseExpenseSelect,
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to update case expense', { error: error.message })
    res.status(500).json({ error: 'Failed to update case expense' })
  }
})

router.delete('/leads/:leadId/expenses/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.caseExpense.deleteMany({
      where: { id, assessmentId: auth.lead.assessmentId },
    })
    if (removed.count === 0) return res.status(404).json({ error: 'Case expense not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete case expense', { error: error.message })
    res.status(500).json({ error: 'Failed to delete case expense' })
  }
})

// ---- Structured damages ledger ---------------------------------------------
// The plaintiff's economic picture as an itemized, auditable ledger. Rollups are
// written through to facts.damages so valuation/demand/settlement pick them up.
const damageItemSelect = {
  id: true,
  assessmentId: true,
  category: true,
  description: true,
  amount: true,
  billingStatus: true,
  provider: true,
  incurredAt: true,
  isFuture: true,
  source: true,
  notes: true,
  sourceFileId: true,
  sourcePage: true,
  sourceQuote: true,
  documentedAmount: true,
  paidAmount: true,
  adjustedAmount: true,
  payer: true,
  createdById: true,
  createdByName: true,
  createdAt: true,
  updatedAt: true,
} as const

const optionalMoney = (v: unknown) => (v === null || v === '' ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined)

const damageActor = (req: any) => ({
  actorId: req.user?.id ?? null,
  actorName: `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null,
})

router.put('/leads/:leadId/damages/measure', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const measure = req.body?.measure
    if (!(MEDICAL_SPECIALS_MEASURES as readonly string[]).includes(measure)) {
      return res.status(400).json({ error: 'measure must be billed or paid_or_owed' })
    }
    const assessmentId = auth.lead.assessmentId
    await tryUpdateCaseFacts({
      assessmentId,
      source: 'attorney',
      action: 'damages_measure_changed',
      entityType: 'damages',
      summary: measure === 'paid_or_owed' ? 'Past medical claimed at paid plus still owed' : 'Past medical claimed at billed charges',
      actor: { type: 'user', id: req.user?.id ?? null },
      mutate: (facts) => ({
        ...facts,
        damages: { ...(facts.damages && typeof facts.damages === 'object' ? facts.damages : {}), medicalSpecialsMeasure: measure },
      }),
    })
    const summary = await writeThroughDamages(assessmentId, { source: 'attorney', actorId: req.user?.id ?? null })
    res.json({ summary })
  } catch (error: any) {
    logger.error('Failed to change medical specials measure', { error: error.message })
    res.status(500).json({ error: 'Failed to change how medical specials are measured' })
  }
})

router.get('/leads/:leadId/damages/:id/history', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const changes = await (prisma as any).damageItemChange.findMany({
      where: { damageItemId: req.params.id, assessmentId: auth.lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })
    res.json({ changes })
  } catch (error: any) {
    logger.error('Failed to load damage item history', { error: error.message })
    res.status(500).json({ error: 'Failed to load the history for this line' })
  }
})

router.get('/leads/:leadId/damages', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const [items, summary] = await Promise.all([
      (prisma as any).damageItem.findMany({
        where: { assessmentId: auth.lead.assessmentId },
        orderBy: [{ category: 'asc' }, { createdAt: 'desc' }],
        select: damageItemSelect,
      }),
      summarizeDamages(auth.lead.assessmentId),
    ])
    const sourceFiles = await sourceFilesById(items as any[])
    res.json({
      items: (items as any[]).map((i) => ({ ...i, sourceFile: (i.sourceFileId && sourceFiles.get(i.sourceFileId)) || null })),
      summary,
    })
  } catch (error: any) {
    logger.error('Failed to load damages ledger', { error: error.message })
    res.status(500).json({ error: 'Failed to load damages ledger' })
  }
})

router.post('/leads/:leadId/damages', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { category, description, amount, billingStatus, provider, incurredAt, isFuture, notes, source, payer } = req.body
    if (!description) return res.status(400).json({ error: 'description is required' })
    if (amount == null || amount === '' || Number.isNaN(Number(amount))) {
      return res.status(400).json({ error: 'amount is required' })
    }
    const cat = (DAMAGE_CATEGORIES as readonly string[]).includes(category) ? category : 'other'
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    const src = source === 'evidence' || source === 'imported' ? source : 'manual'
    const paidAmount = cat === 'medical' ? optionalMoney(req.body.paidAmount) : null
    const adjustedAmount = cat === 'medical' ? optionalMoney(req.body.adjustedAmount) : null
    const record = await (prisma as any).damageItem.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        category: cat,
        description,
        amount: Number(amount),
        paidAmount: paidAmount ?? null,
        adjustedAmount: adjustedAmount ?? null,
        payer: cat === 'medical' && (MEDICAL_PAYERS as readonly string[]).includes(payer) ? payer : null,
        billingStatus: billingStatus || null,
        provider: provider || null,
        incurredAt: incurredAt ? new Date(incurredAt) : null,
        isFuture: Boolean(isFuture) || cat.startsWith('future_') || cat === 'lost_earning_capacity',
        source: src,
        notes: notes || null,
        createdById: req.user?.id ?? null,
        createdByName: actorName,
      },
      select: damageItemSelect,
    })
    await recordDamageItemChanges(null, record, {
      damageItemId: record.id,
      assessmentId: auth.lead.assessmentId,
      reason: 'Entered',
      ...damageActor(req),
    })
    const summary = await writeThroughDamages(auth.lead.assessmentId, { source: 'attorney', actorId: req.user?.id ?? null })
    res.json({ item: record, summary })
  } catch (error: any) {
    logger.error('Failed to create damage item', { error: error.message })
    res.status(500).json({ error: 'Failed to create damage item' })
  }
})

router.patch('/leads/:leadId/damages/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { category, description, amount, billingStatus, provider, incurredAt, isFuture, notes } = req.body
    const data: any = {}
    if (category !== undefined) data.category = (DAMAGE_CATEGORIES as readonly string[]).includes(category) ? category : 'other'
    if (description !== undefined) data.description = description
    if (amount !== undefined && amount !== '') data.amount = Number(amount)
    if (billingStatus !== undefined) data.billingStatus = billingStatus || null
    if (provider !== undefined) data.provider = provider || null
    if (incurredAt !== undefined) data.incurredAt = incurredAt ? new Date(incurredAt) : null
    if (isFuture !== undefined) data.isFuture = Boolean(isFuture)
    if (notes !== undefined) data.notes = notes || null
    for (const field of ['paidAmount', 'adjustedAmount'] as const) {
      if (req.body[field] === undefined) continue
      const value = optionalMoney(req.body[field])
      if (value === undefined) return res.status(400).json({ error: `${field} must be a positive amount` })
      data[field] = value
    }
    if (req.body.payer !== undefined) {
      data.payer = (MEDICAL_PAYERS as readonly string[]).includes(req.body.payer) ? req.body.payer : null
    }
    const before = await (prisma as any).damageItem.findFirst({
      where: { id, assessmentId: auth.lead.assessmentId },
      select: damageItemSelect,
    })
    if (!before) return res.status(404).json({ error: 'Damage item not found' })
    const record = await (prisma as any).damageItem.update({ where: { id }, data, select: damageItemSelect })
    await recordDamageItemChanges(before, record, {
      damageItemId: id,
      assessmentId: auth.lead.assessmentId,
      reason: typeof req.body.reason === 'string' ? req.body.reason : null,
      ...damageActor(req),
    })
    const summary = await writeThroughDamages(auth.lead.assessmentId, { source: 'attorney', actorId: req.user?.id ?? null })
    res.json({ item: record, summary })
  } catch (error: any) {
    logger.error('Failed to update damage item', { error: error.message })
    res.status(500).json({ error: 'Failed to update damage item' })
  }
})

router.delete('/leads/:leadId/damages/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await (prisma as any).damageItem.deleteMany({
      where: { id, assessmentId: auth.lead.assessmentId },
    })
    if (removed.count === 0) return res.status(404).json({ error: 'Damage item not found' })
    const summary = await writeThroughDamages(auth.lead.assessmentId, { source: 'attorney', actorId: req.user?.id ?? null })
    res.json({ ok: true, summary })
  } catch (error: any) {
    logger.error('Failed to delete damage item', { error: error.message })
    res.status(500).json({ error: 'Failed to delete damage item' })
  }
})

const attorneyPredictionReviewSchema = z
  .object({
    predictionId: z.string().min(1),
    acceptCase: z.boolean().optional().default(true),
    liability: z
      .object({
        disagrees: z.boolean(),
        score: z.number().min(0).max(100).nullable().optional(),
        notes: z.string().trim().max(5000).nullable().optional(),
      })
      .optional(),
    evidence: z
      .object({
        disagrees: z.boolean(),
        additions: z.array(z.string().trim().min(1).max(160)).max(50).optional().default([]),
        removals: z.array(z.string().trim().min(1).max(160)).max(50).optional().default([]),
        notes: z.string().trim().max(5000).nullable().optional(),
      })
      .optional(),
    valuation: z
      .object({
        disagrees: z.boolean(),
        settlementLow: z.number().min(0).nullable().optional(),
        settlementExpected: z.number().min(0).nullable().optional(),
        settlementHigh: z.number().min(0).nullable().optional(),
        trialLow: z.number().min(0).nullable().optional(),
        trialHigh: z.number().min(0).nullable().optional(),
        notes: z.string().trim().max(5000).nullable().optional(),
      })
      .optional(),
    confidence: z.number().min(0).max(1).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    const valuation = value.valuation
    if (!valuation) return
    const values = [
      valuation.settlementLow,
      valuation.settlementExpected,
      valuation.settlementHigh,
    ]
    if (
      values.every((item) => typeof item === 'number') &&
      !((values[0] as number) <= (values[1] as number) && (values[1] as number) <= (values[2] as number))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['valuation'],
        message: 'Settlement values must be ordered low, expected, high.',
      })
    }
  })

function attorneyPredictionReviewView(review: any) {
  let evidence = { additions: [] as string[], removals: [] as string[] }
  try {
    const parsed = JSON.parse(review?.evidenceRecommendations || '{}')
    evidence = {
      additions: Array.isArray(parsed?.additions) ? parsed.additions : [],
      removals: Array.isArray(parsed?.removals) ? parsed.removals : [],
    }
  } catch {
    // Legacy or malformed review content stays empty rather than breaking load.
  }
  return review
    ? {
        ...review,
        evidenceRecommendations: evidence,
      }
    : null
}

// Structured attorney opinion about one immutable prediction version.
router.get('/leads/:leadId/prediction-review', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const actingAttorney = await resolveActingAttorney(auth)
    if (!actingAttorney) return res.status(403).json({ error: 'No attorney is assigned to review this case.' })

    const prediction = req.query.predictionId
      ? await prisma.prediction.findFirst({
          where: { id: String(req.query.predictionId), assessmentId: auth.lead.assessmentId },
        })
      : await prisma.prediction.findFirst({
          where: { assessmentId: auth.lead.assessmentId },
          orderBy: { createdAt: 'desc' },
        })
    if (!prediction) return res.status(404).json({ error: 'No prediction is available for this case.' })

    const review = await prisma.attorneyCaseReview.findUnique({
      where: {
        attorneyId_predictionId: {
          attorneyId: actingAttorney.id,
          predictionId: prediction.id,
        },
      },
    })
    res.json({ prediction, review: attorneyPredictionReviewView(review) })
  } catch (error: any) {
    logger.error('Failed to load attorney prediction review', { error: error.message })
    res.status(500).json({ error: 'Failed to load the prediction review.' })
  }
})

// Read-only governance note. Deliberately returns no case facts, review text,
// attorney identity, or training snapshot.
router.get('/leads/:leadId/prediction-review/impact', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const actingAttorney = await resolveActingAttorney(auth)
    if (!actingAttorney) return res.status(403).json({ error: 'No attorney is assigned to this case.' })
    const prediction = await prisma.prediction.findFirst({
      where: { assessmentId: auth.lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, modelVersion: true },
    })
    if (!prediction) return res.status(404).json({ error: 'No prediction is available for this case.' })
    const review = await prisma.attorneyCaseReview.findUnique({
      where: { attorneyId_predictionId: { attorneyId: actingAttorney.id, predictionId: prediction.id } },
      select: { predictionDiscrepancy: { select: { status: true, severity: true } } },
    })
    const deployed = await prisma.calibrationRun.findFirst({
      where: { status: 'deployed' },
      orderBy: { deployedAt: 'desc' },
      select: { candidateVersion: true, deployedAt: true },
    })
    res.json({
      impact: review?.predictionDiscrepancy
        ? {
            reviewStatus: review.predictionDiscrepancy.status,
            severity: review.predictionDiscrepancy.severity,
            currentCalibrationVersion: deployed?.candidateVersion ?? null,
            deployedAt: deployed?.deployedAt ?? null,
            note:
              review.predictionDiscrepancy.status === 'approved'
                ? 'This correction was approved as a purpose-limited learning example. It does not change this case prediction.'
                : review.predictionDiscrepancy.status === 'dismissed'
                  ? 'This correction was reviewed and was not used for calibration.'
                  : 'This correction is awaiting governance review and does not change this case prediction.',
          }
        : null,
    })
  } catch (error: any) {
    logger.error('Failed to load correction impact note', { error: error.message })
    res.status(500).json({ error: 'Failed to load correction impact.' })
  }
})

router.put('/leads/:leadId/prediction-review', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const parsed = attorneyPredictionReviewSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid prediction review.', details: parsed.error.flatten() })
    }
    const actingAttorney = await resolveActingAttorney(auth)
    if (!actingAttorney) return res.status(403).json({ error: 'No attorney is assigned to review this case.' })
    const prediction = await prisma.prediction.findFirst({
      where: { id: parsed.data.predictionId, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!prediction) return res.status(404).json({ error: 'Prediction not found for this case.' })

    const liability = parsed.data.liability
    const evidence = parsed.data.evidence
    const valuation = parsed.data.valuation
    const data = {
      caseId: auth.lead.assessmentId,
      acceptCase: parsed.data.acceptCase,
      liabilityDisagrees: liability?.disagrees ?? false,
      liabilityScore: liability?.score ?? null,
      liabilityNotes: liability?.notes ?? null,
      evidenceDisagrees: evidence?.disagrees ?? false,
      evidenceRecommendations: JSON.stringify({
        additions: evidence?.additions ?? [],
        removals: evidence?.removals ?? [],
      }),
      evidenceNotes: evidence?.notes ?? null,
      valuationDisagrees: valuation?.disagrees ?? false,
      settlementLow: valuation?.settlementLow ?? null,
      settlementExpected: valuation?.settlementExpected ?? null,
      settlementHigh: valuation?.settlementHigh ?? null,
      trialLow: valuation?.trialLow ?? null,
      trialHigh: valuation?.trialHigh ?? null,
      valuationNotes: valuation?.notes ?? null,
      confidence: parsed.data.confidence ?? null,
      notes: parsed.data.notes ?? null,
    }
    const review = await prisma.attorneyCaseReview.upsert({
      where: {
        attorneyId_predictionId: {
          attorneyId: actingAttorney.id,
          predictionId: prediction.id,
        },
      },
      create: {
        attorneyId: actingAttorney.id,
        predictionId: prediction.id,
        ...data,
      },
      update: data,
    })
    await materializePredictionDiscrepancy(review.id).catch((error: any) => {
      logger.error('Failed to materialize prediction discrepancy', {
        reviewId: review.id,
        predictionId: prediction.id,
        error: error?.message,
      })
    })
    await recordCaseChange({
      assessmentId: auth.lead.assessmentId,
      source: 'attorney',
      action: 'prediction_reviewed',
      entityType: 'prediction',
      entityId: prediction.id,
      summary: 'Attorney recorded an opinion on an AI prediction',
      actor: {
        type: 'user',
        id: req.user?.id ?? actingAttorney.id,
        label: req.user?.email ?? actingAttorney.name,
      },
    })
    res.json({ predictionId: prediction.id, review: attorneyPredictionReviewView(review) })
  } catch (error: any) {
    logger.error('Failed to save attorney prediction review', { error: error.message })
    res.status(500).json({ error: 'Failed to save the prediction review.' })
  }
})

// Living liability record — one evolving analysis per case.
router.get('/leads/:leadId/liability', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const assessmentId = auth.lead.assessmentId
    const [liability, parties, policies, documents] = await Promise.all([
      getLiabilityRecord(assessmentId),
      listLiabilityParties(assessmentId),
      prisma.insuranceDetail.findMany({
        where: { assessmentId, archivedAt: null },
        select: { id: true, carrierName: true, policyNumber: true, insuredParty: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.evidenceFile.findMany({
        where: { assessmentId },
        select: { id: true, originalName: true, category: true },
        orderBy: { createdAt: 'desc' },
        take: 300,
      }),
    ])
    res.json({ liability, ...parties, policies, documents })
  } catch (error: any) {
    logger.error('Failed to load liability record', { error: error.message })
    res.status(500).json({ error: 'Failed to load liability record' })
  }
})

router.patch('/leads/:leadId/liability', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    const liability = await upsertLiabilityRecord(auth.lead.assessmentId, req.body || {}, {
      source: 'attorney',
      actorId: req.user?.id ?? null,
      actorName,
    })
    void runCaseRecalculation(auth.lead.assessmentId, 'liability_updated')
    res.json({ liability })
  } catch (error: any) {
    logger.error('Failed to update liability record', { error: error.message })
    res.status(500).json({ error: 'Failed to update liability record' })
  }
})

// Defendants and liability evidence items. Each change rolls back up into the
// liability record and returns it with the refreshed lists.
const liabilityPartyRoutes = [
  { path: 'defendants', create: createDefendant, update: updateDefendant, remove: deleteDefendant, label: 'defendant' },
  { path: 'evidence', create: createEvidenceItem, update: updateEvidenceItem, remove: deleteEvidenceItem, label: 'evidence item' },
] as const

for (const r of liabilityPartyRoutes) {
  const handle =
    (run: (assessmentId: string, req: any, actor: { actorId: string | null; actorName: string | null }) => Promise<unknown>) =>
    async (req: any, res: any) => {
      try {
        const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
        if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
        const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
        const liability = await run(auth.lead.assessmentId, req, { actorId: req.user?.id ?? null, actorName })
        if (!liability) return res.status(404).json({ error: `That ${r.label} was not found` })
        void runCaseRecalculation(auth.lead.assessmentId, 'liability_updated')
        res.json({ liability, ...(await listLiabilityParties(auth.lead.assessmentId)) })
      } catch (error: any) {
        if (error instanceof LiabilityInputError) return res.status(400).json({ error: error.message })
        logger.error(`Failed to save liability ${r.label}`, { error: error.message })
        res.status(500).json({ error: `Failed to save the ${r.label}` })
      }
    }
  router.post(`/leads/:leadId/liability/${r.path}`, authMiddleware, handle((a, req, actor) => r.create(a, req.body || {}, actor)))
  router.patch(
    `/leads/:leadId/liability/${r.path}/:itemId`,
    authMiddleware,
    handle((a, req, actor) => r.update(a, req.params.itemId, req.body || {}, actor)),
  )
  router.delete(
    `/leads/:leadId/liability/${r.path}/:itemId`,
    authMiddleware,
    handle((a, req, actor) => r.remove(a, req.params.itemId, actor)),
  )
}

// Send a witness or footage holder a secure link to upload photos, video or a
// written statement for one liability evidence item.
router.post('/leads/:leadId/liability/evidence/:itemId/request-upload', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const actingAttorney = await resolveActingAttorney(auth)
    const attorneyId = actingAttorney?.id || auth.lead.assignedAttorneyId
    if (!attorneyId) return res.status(400).json({ error: 'Assign an attorney to the case before sending upload links.' })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    const sent = await sendWitnessUploadRequest({
      leadId: auth.lead.id,
      assessmentId: auth.lead.assessmentId,
      attorneyId,
      itemId: req.params.itemId,
      body: req.body || {},
      actor: { actorId: req.user?.id ?? null, actorName },
    })
    if (!sent) return res.status(404).json({ error: 'That evidence item was not found' })
    void runCaseRecalculation(auth.lead.assessmentId, 'liability_updated')
    const [liability, parties] = await Promise.all([
      getLiabilityRecord(auth.lead.assessmentId),
      listLiabilityParties(auth.lead.assessmentId),
    ])
    res.json({ ...sent, liability, ...parties })
  } catch (error: any) {
    if (error instanceof WitnessRequestError) return res.status(400).json({ error: error.message })
    logger.error('Failed to send witness upload request', { error: error.message })
    res.status(500).json({ error: 'Failed to send the upload link' })
  }
})

// The daily-impact statement: drafted from the client's journal and interview
// notes, edited and approved by the attorney, then used in the demand.
router.get('/leads/:leadId/impact-statement', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json({ statement: await getImpactStatement(auth.lead.assessmentId) })
  } catch (error: any) {
    logger.error('Failed to load impact statement', { error: error.message })
    res.status(500).json({ error: 'Failed to load the impact statement' })
  }
})

router.post('/leads/:leadId/impact-statement/draft', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json({ draft: await draftImpactStatement(auth.lead.assessmentId, req.body?.interviewNotes) })
  } catch (error: any) {
    if (error instanceof ImpactStatementError) return res.status(400).json({ error: error.message })
    logger.error('Failed to draft impact statement', { error: error.message })
    res.status(500).json({ error: 'Failed to draft the impact statement' })
  }
})

router.put('/leads/:leadId/impact-statement', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    res.json(await saveImpactStatement(auth.lead.assessmentId, req.body || {}, actorName))
  } catch (error: any) {
    if (error instanceof ImpactStatementError) return res.status(400).json({ error: error.message })
    logger.error('Failed to save impact statement', { error: error.message })
    res.status(500).json({ error: 'Failed to save the impact statement' })
  }
})

// Case-level medical timeline — structured treatment episodes + medical status.
router.get('/leads/:leadId/medical-timeline', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const timeline = await getMedicalTimeline(auth.lead.assessmentId)
    res.json({ timeline })
  } catch (error: any) {
    logger.error('Failed to load medical timeline', { error: error.message })
    res.status(500).json({ error: 'Failed to load medical timeline' })
  }
})

router.post('/leads/:leadId/medical-timeline/entries', authMiddleware, firmGate('chronology'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (!req.body?.provider) return res.status(400).json({ error: 'provider is required' })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    const timeline = await createMedicalEntry(auth.lead.assessmentId, req.body || {}, {
      actorId: req.user?.id ?? null,
      actorName,
    })
    res.json({ timeline })
  } catch (error: any) {
    logger.error('Failed to create medical entry', { error: error.message })
    res.status(500).json({ error: 'Failed to create medical entry' })
  }
})

router.patch('/leads/:leadId/medical-timeline/entries/:entryId', authMiddleware, firmGate('chronology'), async (req: any, res) => {
  try {
    const { leadId, entryId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const timeline = await updateMedicalEntry(auth.lead.assessmentId, entryId, req.body || {}, {
      actorId: req.user?.id ?? null,
    })
    res.json({ timeline })
  } catch (error: any) {
    logger.error('Failed to update medical entry', { error: error.message })
    res.status(500).json({ error: 'Failed to update medical entry' })
  }
})

router.delete('/leads/:leadId/medical-timeline/entries/:entryId', authMiddleware, firmGate('chronology'), async (req: any, res) => {
  try {
    const { leadId, entryId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const timeline = await deleteMedicalEntry(auth.lead.assessmentId, entryId, { actorId: req.user?.id ?? null })
    res.json({ timeline })
  } catch (error: any) {
    if (error?.status === 404 || /not found/i.test(String(error?.message || ''))) {
      return res.status(404).json({ error: 'Visit not found' })
    }
    logger.error('Failed to delete medical entry', { error: error.message })
    res.status(500).json({ error: 'Failed to delete medical entry' })
  }
})

router.patch('/leads/:leadId/medical-timeline/status', authMiddleware, firmGate('chronology'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
    const timeline = await upsertMedicalStatus(auth.lead.assessmentId, req.body || {}, {
      actorId: req.user?.id ?? null,
      actorName,
    })
    res.json({ timeline })
  } catch (error: any) {
    logger.error('Failed to update medical status', { error: error.message })
    res.status(500).json({ error: 'Failed to update medical status' })
  }
})

// Document findings: visits, charges and wage figures read from the case's
// records, each with its page and passage, for the attorney to accept or reject.
async function findingsSharing(assessmentId: string) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { evidenceFiles: { select: { category: true, subcategory: true, mimetype: true } }, user: { select: { id: true } } },
  })
  return buildMedicalSharingStatus(assessment)
}

/** The finding kinds asked for, less the medical ones when the client has not authorized sharing them. */
function visibleFindingKinds(raw: unknown, canShareMedical: boolean): FindingKind[] {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',')
  const asked = list.filter((k): k is FindingKind => (FINDING_KINDS as string[]).includes(String(k)))
  const kinds = asked.length ? asked : FINDING_KINDS
  return canShareMedical ? kinds : kinds.filter((k) => !MEDICAL_FINDING_KINDS.includes(k))
}

/** Read every qualifying file on the case again, one at a time. */
async function rescanCaseDocuments(assessmentId: string, categories: string[], fileId?: string) {
  const files = await prisma.evidenceFile.findMany({
    where: { assessmentId, ...(fileId ? { id: fileId } : {}), category: { in: categories } },
    select: { id: true, filePath: true, mimetype: true },
    orderBy: { createdAt: 'asc' },
  })
  let proposed = 0
  for (const f of files) {
    try {
      const resolved = resolveEvidencePath(f.filePath)
      if (!(await ensureLocalCopy(resolved).catch(() => false))) continue
      const pages = await readDocumentPages(resolved, f.mimetype)
      const result = await generateDocumentFindings(f.id, pages)
      proposed += result.proposed
    } catch (error: any) {
      logger.warn('Document rescan failed for file', { fileId: f.id, error: error?.message })
    }
  }
  logger.info('Document rescan finished', { assessmentId, files: files.length, proposed })
}

/**
 * The attorney confirms a document flagged as naming someone else is this
 * client's. Nothing was read off it while the flag stood, so it is read now.
 */
router.post('/leads/:leadId/documents/:fileId/identity/confirm', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const file = await prisma.evidenceFile.findFirst({
      where: { id: req.params.fileId, assessmentId: auth.lead.assessmentId },
      select: { id: true, category: true, identityCheck: true },
    })
    if (!file) return res.status(404).json({ error: 'Document not found' })
    const check = parseIdentityCheck(file.identityCheck)
    if (!check || check.verdict !== 'mismatch') return res.status(409).json({ error: 'This document is not flagged.' })
    const actorName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || 'Attorney'
    const confirmed = confirmIdentity(check, actorName)
    await prisma.evidenceFile.update({ where: { id: file.id }, data: { identityCheck: JSON.stringify(confirmed) } })
    logger.info('Document identity confirmed', { leadId: auth.lead.id, fileId: file.id, by: req.user?.email })
    void rescanCaseDocuments(auth.lead.assessmentId, [file.category], file.id).then(() =>
      runCaseRecalculation(auth.lead.assessmentId, 'document_upload'),
    )
    res.json({ identityCheck: confirmed })
  } catch (error: any) {
    logger.error('Failed to confirm document identity', { error: error.message })
    res.status(500).json({ error: 'Failed to confirm the document' })
  }
})

router.get('/leads/:leadId/document-findings', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const assessmentId = auth.lead.assessmentId
    const medicalSharing = await findingsSharing(assessmentId)
    const kinds = visibleFindingKinds(req.query.kinds, medicalSharing.canShareMedicalData)
    if (!kinds.length) return res.json({ findings: [], mode: documentReadingMode(), medicalSharing })
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined
    const findings = await withConflicts(assessmentId, await listDocumentFindings(assessmentId, { status, kinds }))
    res.json({ findings, mode: documentReadingMode(), medicalSharing })
  } catch (error: any) {
    logger.error('Failed to load document findings', { error: error.message })
    res.status(500).json({ error: 'Failed to load document findings' })
  }
})

router.post('/leads/:leadId/document-findings/scan', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const assessmentId = auth.lead.assessmentId
    const medicalSharing = await findingsSharing(assessmentId)
    const kinds = visibleFindingKinds(req.body?.kinds, medicalSharing.canShareMedicalData)
    if (!kinds.length) {
      return res.status(403).json({ error: medicalSharing.message || 'Medical records are not shared on this case yet.' })
    }
    const categories = categoriesForKinds(kinds)
    const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : undefined
    const count = await prisma.evidenceFile.count({
      where: { assessmentId, ...(fileId ? { id: fileId } : {}), category: { in: categories } },
    })
    void rescanCaseDocuments(assessmentId, categories, fileId)
    res.status(202).json({ queued: count, mode: documentReadingMode() })
  } catch (error: any) {
    logger.error('Failed to start document scan', { error: error.message })
    res.status(500).json({ error: 'Failed to start document scan' })
  }
})

const findingActor = (req: any) => ({
  actorId: req.user?.id ?? null,
  actorName: `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null,
})

router.post('/leads/:leadId/document-findings/:findingId/accept', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const assessmentId = auth.lead.assessmentId
    const target = await (prisma as any).documentFinding.findFirst({
      where: { id: req.params.findingId, assessmentId },
      select: { kind: true },
    })
    if (target && MEDICAL_FINDING_KINDS.includes(target.kind)) {
      const medicalSharing = await findingsSharing(assessmentId)
      if (!medicalSharing.canShareMedicalData) {
        return res.status(403).json({ error: medicalSharing.message || 'Medical records are not shared on this case yet.' })
      }
    }
    const result = await acceptDocumentFinding(assessmentId, req.params.findingId, req.body || {}, findingActor(req))
    void runCaseRecalculation(assessmentId, 'document_finding_accepted')
    res.json(result)
  } catch (error: any) {
    if (error instanceof FindingReviewError) return res.status(error.status).json({ error: error.message })
    logger.error('Failed to accept document finding', { error: error.message })
    res.status(500).json({ error: 'Failed to accept this finding' })
  }
})

router.post('/leads/:leadId/document-findings/:findingId/reject', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const finding = await rejectDocumentFinding(auth.lead.assessmentId, req.params.findingId, findingActor(req))
    res.json({ finding })
  } catch (error: any) {
    if (error instanceof FindingReviewError) return res.status(error.status).json({ error: error.message })
    logger.error('Failed to reject document finding', { error: error.message })
    res.status(500).json({ error: 'Failed to reject this finding' })
  }
})

// Case tasks
router.get('/leads/:leadId/tasks', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    // Sync writes are part of this response. Do not push tasks:updated for them:
    // the open page would fetch this list again, the next fetch would write
    // again, and the tab would not stop.
    await suppressTasksRealtime(async () => {
      // Close Day-1 HIPAA before workflow sync. Sync reopens a done task whose
      // step is still pending, and doing that after the auto-complete made the
      // two fight on every refresh.
      try {
        await completeHipaaOpeningTaskIfSatisfied(lead.assessmentId)
      } catch (e: any) {
        logger.warn('HIPAA opening-task sync failed on tasks list', {
          assessmentId: lead.assessmentId,
          error: e?.message || String(e),
        })
      }

      // Ensure open workflow steps (active stage) appear as Tasks-tab rows, and
      // mirror any already-completed Tasks work back onto Workflow steps.
      try {
        await addCaseTasksToWorkflow(lead.assessmentId)
        await reconcileWorkflowProgress(lead.assessmentId)
        await syncWorkflowStepTasks(lead.assessmentId)
        await assignRoleOnlyTasks(lead.assessmentId)
      } catch (e: any) {
        logger.warn('Workflow step ↔ task sync failed on tasks list', {
          assessmentId: lead.assessmentId,
          error: e?.message || String(e),
        })
      }

      // Solo-attorney firms: claim any open tasks still lacking a person assignee.
      try {
        await ensureSoleAttorneyTaskAssignments(lead.assessmentId)
      } catch (e: any) {
        logger.warn('Sole-attorney task assignment failed on tasks list', {
          assessmentId: lead.assessmentId,
          error: e?.message || String(e),
        })
      }
    })

    const records = await prisma.caseTask.findMany({
      // Absorbed tasks are kept as closed rows so the AI loops do not recreate
      // them, but they are not work anyone did, so they stay out of the list.
      where: { assessmentId: lead.assessmentId, mergedIntoId: null, status: { not: 'deleted' } },
      orderBy: { createdAt: 'desc' },
      select: caseTaskSelect
    })

    // Attach workflow phase/stage so the Tasks UI can group by pipeline category.
    // Linked wfitem: rows use the exact step; day-1 / readiness / checklist tasks
    // are inferred into the case's phase→stage catalog so they aren't "Other".
    const wfItemIds = records
      .map((t) => parseWorkflowItemIdFromTaskKey(t.sourceTemplateStepId))
      .filter((id): id is string => Boolean(id))
    const wfMeta = new Map<
      string,
      {
        phaseName: string | null
        phaseOrder: number | null
        stageName: string | null
        stageOrder: number | null
        stepOrder: number | null
      }
    >()
    if (wfItemIds.length) {
      const items = await (prisma as any).caseWorkflowItem.findMany({
        where: { id: { in: wfItemIds } },
        select: { id: true, phaseName: true, phaseOrder: true, stageName: true, stageOrder: true, sortOrder: true },
      })
      for (const it of items as any[]) {
        wfMeta.set(it.id, {
          phaseName: it.phaseName || null,
          phaseOrder: typeof it.phaseOrder === 'number' ? it.phaseOrder : null,
          stageName: it.stageName || null,
          stageOrder: typeof it.stageOrder === 'number' ? it.stageOrder : null,
          stepOrder: typeof it.sortOrder === 'number' ? it.sortOrder : null,
        })
      }
    }

    const caseWf = await (prisma as any).caseWorkflow
      .findUnique({
        where: { assessmentId: lead.assessmentId },
        select: {
          items: {
            select: {
              phaseName: true,
              phaseOrder: true,
              stageName: true,
              stageOrder: true,
              status: true,
              stepType: true,
              blocksStage: true,
            },
          },
        },
      })
      .catch(() => null)
    const catalog = buildWorkflowCatalog((caseWf?.items || []) as any[])
    const currentSlot = activeWorkflowSlot((caseWf?.items || []) as any[])

    // Subtasks are stored as a JSON string; hand clients the parsed array so
    // list views can render a grouped task's checklist without a second fetch.
    // Workflow→task sync can add rows between requests; never serve a stale 304.
    // Pending/declined answer-derived proposals live in a separate accept/decline
    // queue (see /intelligence/question-proposals), not the main Tasks work list.
    const workRecords = records.filter((t) => !isHiddenQuestionProposal(t))
    const waiting = await loadWaitingSignals(leadId)

    res.setHeader('Cache-Control', 'no-store')
    res.json(
      workRecords.map((t) => {
        const itemId = parseWorkflowItemIdFromTaskKey(t.sourceTemplateStepId)
        let meta = itemId ? wfMeta.get(itemId) : null
        const chosenStage = !itemId ? (t as any).workflowStage?.trim() : null
        if (!meta && chosenStage) {
          const chosenPhase = (t as any).workflowPhase?.trim() || null
          const slot = catalog.find(
            (s) => s.stageName === chosenStage && (!chosenPhase || s.phaseName === chosenPhase),
          )
          meta = {
            phaseName: slot?.phaseName ?? chosenPhase,
            phaseOrder: slot?.phaseOrder ?? null,
            stageName: chosenStage,
            stageOrder: slot?.stageOrder ?? null,
            stepOrder: null,
          }
        }
        const inferred = meta ? null : inferWorkflowCategoryForTask(t, catalog, currentSlot)
        const phase = meta?.phaseName ?? inferred?.phaseName ?? null
        const stage = meta?.stageName ?? inferred?.stageName ?? null
        const objectiveKeys = resolveTaskWorkKeys(t)
        const protectedMilestone = protectedWorkKey(t as any)
        const parentKeys = protectedMilestone ? [protectedMilestone, ...objectiveKeys] : objectiveKeys
        const closed = ['completed', 'cancelled', 'skipped'].includes(String(t.status).toLowerCase())
        const waitingOn = closed ? null : waitingFor(objectiveKeys, waiting)
        return {
          ...t,
          objectiveKey: objectiveKeys[0] ?? null,
          objectiveGroup: objectiveGroupFor(objectiveKeys),
          parent: parentKeys.map(parentForWorkKey).find(Boolean) ?? null,
          protectedMilestone,
          waitingOn: waitingOn ? { ...waitingOn, since: waitingOn.since.toISOString() } : null,
          subtasks: parseSubtasks(t.subtasks),
          workflowPhase: phase,
          workflowPhaseOrder: meta?.phaseOrder ?? inferred?.phaseOrder ?? null,
          workflowStage: stage,
          workflowStageOrder: meta?.stageOrder ?? inferred?.stageOrder ?? null,
          workflowStepOrder: meta?.stepOrder ?? null,
          workflowCategoryInferred: Boolean(inferred),
        }
      }),
    )
  } catch (error: any) {
    logger.error('Failed to load case tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to load case tasks' })
  }
})

// ---- Case workflow (the firm's applied workflow, tracked on this case) -----

// Firm member directory for the workflow-step assignee picker.
async function workflowMemberDirectory(lawFirmId: string | null | undefined) {
  if (!lawFirmId) return []
  const dir = await (prisma as any).firmMember.findMany({
    where: { lawFirmId, status: { in: ['active', 'invited'] } },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
  })
  return dir.map((m: any) => ({
    firmMemberId: m.id,
    name: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim() || m.user?.email || 'Member',
    role: m.role,
  }))
}

// GET the case's workflow progress, or (if none) whether one can be applied.
router.get('/leads/:leadId/workflow', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const firmId: string | null = attorney?.lawFirmId ?? (auth as any).firmMember?.lawFirmId ?? null

    const members = await workflowMemberDirectory(firmId)
    const canAssign = Boolean(attorney?.lawFirmId)

    let cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      include: { items: true },
    })

    // Lazy provision + apply: if this retained case has no workflow yet, snapshot
    // the firm's default (auto-provisioning the standard PI blueprint if the firm
    // never authored one). This backfills already-retained cases the first time
    // their Workflow tab is opened, instead of leaving a dead-end empty state.
    if (!cw && attorney?.lawFirmId && process.env.AUTO_PROVISION_DEFAULT_WORKFLOW !== 'false') {
      const applied = await applyFirmWorkflowToCase({
        assessmentId: lead.assessmentId,
        lawFirmId: attorney.lawFirmId,
        appliedById: req.user?.id || null,
      }).catch((e: any) => {
        logger.warn('Lazy workflow apply failed', { assessmentId: lead.assessmentId, error: e?.message })
        return null
      })
      if (applied?.caseWorkflowId || applied?.created) {
        cw = await (prisma as any).caseWorkflow.findUnique({
          where: { assessmentId: lead.assessmentId },
          include: { items: true },
        })
      }
    }

    if (cw) {
      // Same echo as the tasks list: these writes are already in this response.
      const { checklistAdded, reconciled } = await suppressTasksRealtime(async () => {
        const added = await addCaseTasksToWorkflow(lead.assessmentId).catch(() => 0)
        const progress = await reconcileWorkflowProgress(lead.assessmentId).catch(() => null)
        await syncWorkflowStepTasks(lead.assessmentId).catch(() => undefined)
        return { checklistAdded: added, reconciled: progress }
      })
      // Tasks-tab completion + case-data proof → Workflow steps (no human needed
      // on the Workflow tab). Reload items when anything flipped.
      const flipped =
        checklistAdded +
        (reconciled?.fromTasks.completed || 0) +
          (reconciled?.fromTasks.reopened || 0) +
          (reconciled?.fromCaseData.completed || 0) >
        0
      if (flipped) {
        cw = await (prisma as any).caseWorkflow.findUnique({
          where: { assessmentId: lead.assessmentId },
          include: { items: true },
        })
      }
      return res.json({
        workflow: await serializeCaseWorkflow(cw),
        canApply: false,
        appliedWorkflow: null,
        members,
        canAssign,
      })
    }

    let appliedWorkflow: any = null
    if (attorney?.lawFirmId) {
      appliedWorkflow = await (prisma as any).firmWorkflow.findFirst({
        where: { lawFirmId: attorney.lawFirmId, isDefault: true },
        select: { id: true, name: true },
      })
    }
    res.json({ workflow: null, canApply: Boolean(appliedWorkflow), appliedWorkflow, members, canAssign })
  } catch (error: any) {
    logger.error('Failed to load case workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to load case workflow' })
  }
})

// Which Missing-Information gap keys have been addressed by an answered baseline
// question, mapped to the person who recorded the answer. Answering e.g. the
// carrier question resolves the `defendant_carrier` gap so it stops re-prompting.
async function resolvedGapKeysForAssessment(
  assessmentId: string,
): Promise<Map<string, string | null>> {
  const resolved = new Map<string, string | null>()
  const answers = await prisma.caseQuestionAnswer.findMany({
    where: { assessmentId, source: 'baseline' },
    select: { questionKey: true, answer: true, answeredByName: true },
  })
  for (const a of answers) {
    if (!a.answer || !a.answer.trim()) continue
    const questionId = a.questionKey.startsWith('base:') ? a.questionKey.slice(5) : a.questionKey
    const gapKeys = BASELINE_QUESTION_GAP_KEYS[questionId]
    if (!gapKeys) continue
    for (const key of gapKeys) resolved.set(key, a.answeredByName)
  }
  return resolved
}

// ---- Case Intelligence (Phase 0/1) ----
// Deterministic per-case "brain": Already Known facts + a star-rated gap registry.
router.get('/leads/:leadId/intelligence', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const intelligence = await buildCaseIntelligence(lead.assessmentId)
    if (!intelligence) return res.status(404).json({ error: 'Case data not available yet' })

    // Overlay answer-driven gap resolution so answering an Intelligent Question
    // closes the corresponding Missing-Information item.
    const resolved = await resolvedGapKeysForAssessment(lead.assessmentId)
    if (resolved.size > 0) {
      intelligence.gaps = intelligence.gaps.map((g) =>
        resolved.has(g.key) ? { ...g, resolved: true, resolvedByName: resolved.get(g.key) ?? null } : g,
      )
    }

    const linkContext = await loadGapLinkContext(lead.assessmentId)
    const trackedGaps = annotateGaps(intelligence.gaps, linkContext)
    const readiness = computeReadiness(trackedGaps)

    res.setHeader('Cache-Control', 'no-store')
    res.json({ intelligence: { ...intelligence, gaps: trackedGaps, readiness } })
  } catch (error: any) {
    logger.error('Failed to build case intelligence', { error: error.message })
    res.status(500).json({ error: 'Failed to build case intelligence' })
  }
})

// Stable key for an intelligent question so a captured answer survives question
// regeneration. Baseline questions have stable bank ids; AI questions get a hash
// of their (normalized) text so identical wording maps to the same answer.
function intelligentQuestionKey(q: { id: string; text: string; source: 'ai' | 'baseline' }): string {
  if (q.source === 'ai') {
    const norm = String(q.text || '').trim().toLowerCase().replace(/\s+/g, ' ')
    return `ai:${crypto.createHash('sha1').update(norm).digest('hex').slice(0, 16)}`
  }
  return `base:${q.id}`
}

// Case-specific intelligent intake questions (deterministic baseline + LLM personalization).
router.get('/leads/:leadId/intelligence/questions', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const intelligence = await buildCaseIntelligence(lead.assessmentId)
    if (!intelligence) return res.status(404).json({ error: 'Case data not available yet' })
    const baseline = buildBaselineQuestions(intelligence)
    const result = await generateIntelligentQuestions(intelligence, baseline)

    // Merge in any answers already captured for this case, keyed stably so they
    // stick to the right question across regenerations.
    const savedAnswers = await prisma.caseQuestionAnswer.findMany({
      where: { assessmentId: lead.assessmentId },
    })
    const answerByKey = new Map(savedAnswers.map((a) => [a.questionKey, a]))

    const questions = result.questions.map((q) => {
      const questionKey = intelligentQuestionKey(q)
      const saved = answerByKey.get(questionKey)
      return {
        ...q,
        questionKey,
        answer: saved?.answer ?? null,
        answeredByName: saved?.answeredByName ?? null,
        answeredAt: saved?.updatedAt ? saved.updatedAt.toISOString() : null,
      }
    })

    // Answers whose question is no longer generated shouldn't silently vanish —
    // surface them so the attorney still sees captured intake info.
    const currentKeys = new Set(questions.map((q) => q.questionKey))
    const answeredArchived = savedAnswers
      .filter((a) => !currentKeys.has(a.questionKey))
      .map((a) => ({
        questionKey: a.questionKey,
        section: a.section,
        text: a.questionText,
        source: a.source as 'ai' | 'baseline',
        answer: a.answer,
        answeredByName: a.answeredByName,
        answeredAt: a.updatedAt.toISOString(),
      }))

    // Tasks tab checklist: use the FULL gap-gated baseline (not the LLM-pruned
    // subset) plus any AI-personalized questions. Pruning used to shrink the
    // attorney task to a handful of items while Overview still looked fuller.
    const baselineForTasks = baseline.map((q) => {
      const questionKey = `base:${q.id}`
      const saved = answerByKey.get(questionKey)
      return {
        questionKey,
        text: q.text,
        section: q.section,
        source: 'baseline' as const,
        answer: saved?.answer ?? null,
      }
    })
    const aiForTasks = questions
      .filter((q) => q.source === 'ai')
      .map((q) => ({
        questionKey: q.questionKey,
        text: q.text,
        section: q.section,
        source: 'ai' as const,
        answer: q.answer,
      }))
    void syncQuestionTasks(lead.assessmentId, [...baselineForTasks, ...aiForTasks], { actor: req.user })

    res.json({ ...result, questions, answeredArchived })
  } catch (error: any) {
    logger.error('Failed to generate intelligent questions', { error: error.message })
    res.status(500).json({ error: 'Failed to generate intelligent questions' })
  }
})

// Save (or clear) an answer to an intelligent question. Upserts by questionKey so
// re-answering updates in place; an empty answer removes the record.
router.put('/leads/:leadId/intelligence/questions/answer', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const questionKey = String(req.body?.questionKey || '').trim()
    const questionText = String(req.body?.questionText || '').trim()
    const answer = String(req.body?.answer ?? '').trim()
    const section = req.body?.section ? String(req.body.section).trim() : null
    const source = String(req.body?.source || 'baseline').trim() === 'ai' ? 'ai' : 'baseline'
    if (!questionKey) return res.status(400).json({ error: 'questionKey is required' })
    if (!questionText) return res.status(400).json({ error: 'questionText is required' })

    const answeredByName = req.user
      ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email
      : null

    // Empty answer = clear the record.
    if (!answer) {
      await prisma.caseQuestionAnswer.deleteMany({
        where: { assessmentId: lead.assessmentId, questionKey },
      })
      // Reopen the backing question task since it's unanswered again.
      void syncSingleQuestionTask(lead.assessmentId, questionKey, false)
      await applyQuestionAnswerToCaseFacts(lead.assessmentId, questionKey, null, {
        questionText,
        section,
        source,
        actorId: req.user?.id || null,
        actorName: answeredByName,
      })
      return res.json({ answer: null })
    }

    const saved = await prisma.caseQuestionAnswer.upsert({
      where: { assessmentId_questionKey: { assessmentId: lead.assessmentId, questionKey } },
      create: {
        assessmentId: lead.assessmentId,
        questionKey,
        questionText,
        section,
        source,
        answer,
        answeredById: req.user?.id || null,
        answeredByName,
      },
      update: {
        answer,
        questionText,
        section,
        answeredById: req.user?.id || null,
        answeredByName,
      },
    })

    // Complete the backing question task now that it's answered.
    void syncSingleQuestionTask(lead.assessmentId, questionKey, true)

    // Await full question→facts write-through (liability, medical, damages,
    // insurance, AI free-text) so Overview summary moves with the answer.
    await applyQuestionAnswerToCaseFacts(lead.assessmentId, questionKey, answer, {
      questionText,
      section,
      source,
      actorId: req.user?.id || null,
      actorName: answeredByName,
    })

    // Propose follow-up work from answers for attorney accept/decline (rules-first).
    const proposals = await syncQuestionTaskProposals(lead.assessmentId).catch(() => ({
      created: 0,
      pending: [] as Awaited<ReturnType<typeof listQuestionTaskProposals>>,
    }))

    // Loop: a new answer is "new info" — re-run the coach to assign what's next.
    void syncCaseCoachTasks(lead.assessmentId, {
      attorneyId: auth.attorney?.id,
      actor: req.user,
      trigger: 'answer_saved',
    })

    await scheduleCaseAiEvent(caseAiEventScope(req, auth), 'answer_saved')
    res.json({
      answer: {
        questionKey: saved.questionKey,
        answer: saved.answer,
        answeredByName: saved.answeredByName,
        answeredAt: saved.updatedAt.toISOString(),
      },
      proposals: proposals.pending,
      proposalsCreated: proposals.created,
    })
  } catch (error: any) {
    logger.error('Failed to save question answer', { error: error.message })
    res.status(500).json({ error: 'Failed to save answer' })
  }
})

// Pending follow-up tasks suggested from Intelligent Question answers.
router.get('/leads/:leadId/intelligence/question-proposals', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (String(req.query.refresh || '') === '1') {
      const synced = await syncQuestionTaskProposals(auth.lead.assessmentId)
      return res.json({ proposals: synced.pending, created: synced.created })
    }
    const proposals = await listQuestionTaskProposals(auth.lead.assessmentId)
    res.json({ proposals, created: 0 })
  } catch (error: any) {
    logger.error('Failed to list question task proposals', { error: error.message })
    res.status(500).json({ error: 'Failed to load suggested tasks' })
  }
})

router.post(
  '/leads/:leadId/intelligence/question-proposals/:proposalId/accept',
  authMiddleware,
  async (req: any, res) => {
    try {
      const { leadId, proposalId } = req.params
      const auth = await getAuthorizedLead(req, leadId)
      if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
      const actorName =
        `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
      const accepted = await acceptQuestionTaskProposal({
        assessmentId: auth.lead.assessmentId,
        taskId: proposalId,
        actor: { id: req.user?.id, name: actorName },
      })
      if (!accepted) return res.status(404).json({ error: 'Suggested task not found or already reviewed' })
      const pending = await listQuestionTaskProposals(auth.lead.assessmentId)
      res.json({ proposal: accepted, proposals: pending })
    } catch (error: any) {
      logger.error('Failed to accept question task proposal', { error: error.message })
      res.status(500).json({ error: 'Failed to accept suggested task' })
    }
  },
)

router.post(
  '/leads/:leadId/intelligence/question-proposals/:proposalId/decline',
  authMiddleware,
  async (req: any, res) => {
    try {
      const { leadId, proposalId } = req.params
      const auth = await getAuthorizedLead(req, leadId)
      if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
      const actorName =
        `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null
      const declined = await declineQuestionTaskProposal({
        assessmentId: auth.lead.assessmentId,
        taskId: proposalId,
        actor: { id: req.user?.id, name: actorName },
      })
      if (!declined) return res.status(404).json({ error: 'Suggested task not found or already reviewed' })
      const pending = await listQuestionTaskProposals(auth.lead.assessmentId)
      res.json({ proposal: declined, proposals: pending })
    } catch (error: any) {
      logger.error('Failed to decline question task proposal', { error: error.message })
      res.status(500).json({ error: 'Failed to decline suggested task' })
    }
  },
)

// Spin up a follow-up CaseTask from an answered Intelligent Question (e.g. an
// answer that reveals work to do — obtain prior records, request the police
// report). Mirrors the gap-action task primitive.
router.post('/leads/:leadId/intelligence/questions/task', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const questionText = String(req.body?.questionText || '').trim()
    const answer = String(req.body?.answer || '').trim()
    const section = req.body?.section ? String(req.body.section).trim() : null
    if (!questionText) return res.status(400).json({ error: 'questionText is required' })

    const shortQuestion = questionText.length > 90 ? `${questionText.slice(0, 87)}…` : questionText
    const notesParts = [`From Intelligent Questions${section ? ` (${section})` : ''}.`, `Q: ${questionText}`]
    if (answer) notesParts.push(`Client answer: ${answer}`)

    const record = await prisma.caseTask.create({
      data: {
        assessmentId: lead.assessmentId,
        title: `Follow up: ${shortQuestion}`,
        priority: 'medium',
        status: 'open',
        taskType: 'general',
        assignedRole: 'attorney',
        notes: notesParts.join('\n'),
        createdById: req.user?.id || null,
        createdByName: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email : null,
        escalationLevel: 'none',
      },
      select: caseTaskSelect,
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'task_created',
      entityType: 'case_task',
      entityId: record.id,
      metadata: { title: record.title, source: 'intelligent_question' },
    }).catch(() => undefined)

    res.json({ task: record })
  } catch (error: any) {
    logger.error('Failed to create task from question answer', { error: error.message })
    res.status(500).json({ error: 'Failed to create follow-up task' })
  }
})

// One-click gap remediation. Document-facing actions create a real plaintiff
// DocumentRequest (Requested Documents). Firm-internal actions stay CaseTasks.
router.post('/leads/:leadId/intelligence/gap-action', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const label = String(req.body?.label || '').trim()
    const action = String(req.body?.action || '').trim() as GapAction
    const severity = Number(req.body?.severity || 0)
    const requestedDoc = typeof req.body?.requestedDoc === 'string' ? req.body.requestedDoc.trim() : ''
    const gapKeyRaw = typeof req.body?.gapKey === 'string' ? req.body.gapKey.trim() : ''
    const gapKey = /^[a-z0-9_]{2,60}$/.test(gapKeyRaw) ? gapKeyRaw : ''
    if (!label) return res.status(400).json({ error: 'label is required' })

    const validActions: GapAction[] = ['request_from_client', 'assign_paralegal', 'generate_doc_request', 'schedule_followup']
    if (!validActions.includes(action)) return res.status(400).json({ error: 'invalid action' })

    // Plaintiff-facing document asks must open Requested Documents — a client
    // CaseTask alone only showed up under Your next steps with no upload UI.
    const clientRequest = action === 'request_from_client' || action === 'generate_doc_request'
    if (await staffLacks(req, auth, clientRequest ? 'request' : 'manage')) {
      return res.status(403).json(STAFF_PERMISSION_DENIED)
    }

    if (clientRequest) {
      const notAccepted = checkLeadIsAccepted(lead, 'requesting documents from the plaintiff')
      if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

      const onBehalfOf = await resolveActingAttorney(auth)
      if (!onBehalfOf) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

      const keys = normalizeRequestedDocKeys([requestedDoc || label].filter(Boolean))
      const docs = keys.length ? keys : ['other']
      const result = await createAndNotifyPlaintiffDocumentRequest({
        leadId,
        assessmentId: lead.assessmentId,
        attorney: onBehalfOf,
        requestedDocs: docs,
        customMessage:
          docs.length === 1 && docs[0] === 'other' ? `Please provide: ${label}` : null,
      })
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: attorney?.id ?? null,
        action: 'document_request_created',
        entityType: 'document_request',
        entityId: result.docRequest.id,
        metadata: {
          source: 'case_intelligence',
          gapAction: action,
          label,
          requestedDocs: result.docs,
          created: result.created,
        },
      }).catch(() => undefined)
      return res.json({ documentRequest: result.docRequest, task: null, created: result.created })
    }

    const titleByAction: Record<GapAction, string> = {
      request_from_client: `Request from client: ${label}`,
      assign_paralegal: `${label} — order / obtain`,
      generate_doc_request: `Send document request: ${label}`,
      schedule_followup: `Follow up with client re: ${label}`,
    }
    const assignedRole = action === 'assign_paralegal' ? 'paralegal' : 'attorney'
    const workKey = gapKey ? gapWorkKey(gapKey) : null

    const existingTask = await findOpenTaskForWork(lead.assessmentId, {
      title: titleByAction[action],
      checkpointType: workKey,
    })
    if (existingTask) {
      const task = await prisma.caseTask.findUnique({ where: { id: existingTask.id }, select: caseTaskSelect })
      return res.json({ task, created: false })
    }

    const record = await prisma.caseTask.create({
      data: {
        assessmentId: lead.assessmentId,
        title: titleByAction[action],
        priority: severity >= 5 ? 'high' : severity >= 3 ? 'medium' : 'low',
        status: 'open',
        taskType: 'general',
        checkpointType: workKey,
        assignedRole,
        notes: `Auto-created from Case Intelligence (missing: ${label}).`,
        createdById: req.user?.id || null,
        createdByName: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email : null,
        escalationLevel: 'none',
      },
      select: caseTaskSelect,
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'task_created',
      entityType: 'case_task',
      entityId: record.id,
      metadata: { title: record.title, source: 'case_intelligence', gapAction: action, gapKey: gapKey || null },
    }).catch(() => undefined)
    res.json({ task: record, created: true })
  } catch (error: any) {
    logger.error('Failed to run gap action', { error: error.message })
    res.status(500).json({ error: 'Failed to run gap action' })
  }
})

// Dismiss, defer or mark a gap not applicable (or reopen it). Each change is an
// audit row, so the history of who set a gap aside and why is the record itself.
router.post('/leads/:leadId/intelligence/gaps/:gapKey/state', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const gapKey = String(req.params.gapKey || '').trim()
    if (!/^[a-z0-9_]{2,60}$/.test(gapKey)) return res.status(400).json({ error: 'invalid gap' })
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const state = String(req.body?.state || '').trim() as GapOverrideState | 'open'
    if (!['dismissed', 'deferred', 'not_applicable', 'open'].includes(state)) {
      return res.status(400).json({ error: 'state must be dismissed, deferred, not_applicable or open' })
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : ''
    const until = state === 'deferred' ? clampDeferUntil(req.body?.until).toISOString() : null
    const byName = req.user
      ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email || null
      : null

    await prisma.auditLog.create({
      data: {
        userId: req.user?.id || null,
        attorneyId: attorney?.id ?? null,
        action: gapOverrideAction(state),
        entityType: GAP_AUDIT_ENTITY,
        entityId: lead.assessmentId,
        metadata: JSON.stringify({ gapKey, reason: reason || null, until, byName }),
      },
    })
    await scheduleCaseAiEvent(caseAiEventScope(req, auth), 'gap_state_changed')
    res.json({ ok: true, gapKey, state, until })
  } catch (error: any) {
    logger.error('Failed to update gap state', { error: error.message })
    res.status(500).json({ error: 'Failed to update gap' })
  }
})

// ---- AI Case Coach (Phase 2) ----
// Passive display: no answer backfill, task automation, AI work admission, or provider call.
router.get('/leads/:leadId/coach', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const coach = await buildCaseCoach(auth.lead.assessmentId, { readOnly: true })
    if (!coach) return res.status(404).json({ error: 'Case data not available yet' })

    const cached = await readCaseAiCache(caseAiEventScope(req, auth), 'coach_narrate', roseWordingInput(coach))
    res.setHeader('Cache-Control', 'no-store')
    res.json({ coach: applyCachedRoseWording(coach, cached) })
  } catch (error: any) {
    logger.error('Failed to build case coach', { error: error.message })
    res.status(500).json({ error: 'Failed to build case coach' })
  }
})

// Explicit refresh retains the original task/review behavior without making a
// view an automation trigger. Provider work, when registered, uses the queue.
router.post('/leads/:leadId/coach/run', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if ('assistance' in auth && auth.assistance) return res.status(403).json({ error: 'Not authorized to run the Case Coach' })
    const coach = await syncCaseCoachTasks(auth.lead.assessmentId, {
      attorneyId: auth.attorney?.id,
      actor: req.user,
      trigger: 'manual',
    })
    if (!coach) return res.status(404).json({ error: 'Case data not available yet' })
    await scheduleCaseAiEvent(caseAiEventScope(req, auth), 'manual')
    res.setHeader('Cache-Control', 'no-store')
    res.json({ coach: deterministicCaseCoach(coach) })
  } catch (error: any) {
    logger.error('Failed to run the Case Coach', { error: error.message })
    res.status(500).json({ error: 'Failed to run the Case Coach' })
  }
})

// Act on a coach recommendation — document asks open Requested Documents;
// firm-internal actions create CaseTasks (mirrors gap-action).
router.post('/leads/:leadId/coach/action', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const title = String(req.body?.title || '').trim()
    const action = String(req.body?.action || '').trim() as GapAction
    const priority = String(req.body?.priority || 'medium').trim()
    const requestedDoc = typeof req.body?.requestedDoc === 'string' ? req.body.requestedDoc.trim() : ''
    if (!title) return res.status(400).json({ error: 'title is required' })

    const validActions: GapAction[] = ['request_from_client', 'assign_paralegal', 'generate_doc_request', 'schedule_followup']
    if (!validActions.includes(action)) return res.status(400).json({ error: 'invalid action' })

    const clientRequest = action === 'request_from_client' || action === 'generate_doc_request'
    if (await staffLacks(req, auth, clientRequest ? 'request' : 'manage')) {
      return res.status(403).json(STAFF_PERMISSION_DENIED)
    }

    if (clientRequest) {
      const notAccepted = checkLeadIsAccepted(lead, 'requesting documents from the plaintiff')
      if (notAccepted) return res.status(notAccepted.status).json({ error: notAccepted.message })

      const onBehalfOf = await resolveActingAttorney(auth)
      if (!onBehalfOf) return res.status(409).json({ error: 'Assign a lead attorney to this case first.' })

      const keys = normalizeRequestedDocKeys([requestedDoc || title].filter(Boolean))
      const docs = keys.length ? keys : ['other']
      const result = await createAndNotifyPlaintiffDocumentRequest({
        leadId,
        assessmentId: lead.assessmentId,
        attorney: onBehalfOf,
        requestedDocs: docs,
        customMessage:
          docs.length === 1 && docs[0] === 'other' ? `Please provide: ${title}` : null,
      })
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: attorney?.id ?? null,
        action: 'document_request_created',
        entityType: 'document_request',
        entityId: result.docRequest.id,
        metadata: {
          source: 'case_coach',
          coachAction: action,
          title,
          requestedDocs: result.docs,
          created: result.created,
        },
      }).catch(() => undefined)
      return res.json({ documentRequest: result.docRequest, task: null, created: result.created })
    }

    const titleByAction: Record<GapAction, string> = {
      request_from_client: `Request from client: ${title}`,
      assign_paralegal: `${title}`,
      generate_doc_request: `Send document request: ${title}`,
      schedule_followup: `Follow up: ${title}`,
    }
    const assignedRole = action === 'assign_paralegal' ? 'paralegal' : 'attorney'
    const taskPriority = priority === 'critical' || priority === 'high' ? 'high' : priority === 'low' ? 'low' : 'medium'

    const existingTask = await findOpenTaskForWork(lead.assessmentId, { title: titleByAction[action] })
    if (existingTask) {
      const task = await prisma.caseTask.findUnique({ where: { id: existingTask.id }, select: caseTaskSelect })
      return res.json({ task, created: false })
    }

    const record = await prisma.caseTask.create({
      data: {
        assessmentId: lead.assessmentId,
        title: titleByAction[action],
        priority: taskPriority,
        status: 'open',
        taskType: 'general',
        assignedRole,
        notes: `Auto-created from AI Case Coach: ${title}.`,
        createdById: req.user?.id || null,
        createdByName: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email : null,
        escalationLevel: 'none',
      },
      select: caseTaskSelect,
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'task_created',
      entityType: 'case_task',
      entityId: record.id,
      metadata: { title: record.title, source: 'case_coach', coachAction: action },
    }).catch(() => undefined)
    res.json({ task: record, created: true })
  } catch (error: any) {
    logger.error('Failed to run coach action', { error: error.message })
    res.status(500).json({ error: 'Failed to run coach action' })
  }
})

// Manually apply the firm's standard workflow (or a specific one) to this case.
router.post('/leads/:leadId/workflow/apply', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const firmId = actorFirmId(auth)
    if (!firmId) {
      return res.status(400).json({ error: 'You are not part of a firm with a workflow' })
    }

    const result = await applyFirmWorkflowToCase({
      assessmentId: lead.assessmentId,
      lawFirmId: firmId,
      appliedById: attorney?.id ?? req.user?.id ?? null,
      workflowId: typeof req.body?.workflowId === 'string' ? req.body.workflowId : undefined,
    })
    if (!result.created && result.reason === 'no_workflow') {
      return res.status(400).json({ error: 'Your firm has not applied a workflow yet' })
    }
    if (result.created) await scheduleCaseAiEvent(caseAiEventScope(req, auth), 'workflow_applied')

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      include: { items: true },
    })
    res.json({ workflow: cw ? await serializeCaseWorkflow(cw) : null })
  } catch (error: any) {
    logger.error('Failed to apply case workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to apply case workflow' })
  }
})

// Schedule planning through the same admission path as case changes.
router.post('/leads/:leadId/workflow/adapt', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      include: { items: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })
    const scope = caseAiEventScope(req, auth)
    if (!scope || cw.lawFirmId !== scope.tenantId) return res.status(403).json({ error: 'Not authorized to adapt this workflow' })
    const { queued } = await scheduleCaseAiEvent(scope, 'manual', ['workflow_adapt'])
    res.status(queued ? 202 : 200).json({
      queued,
      adapted: false,
      appliedCount: 0,
      rationale: null,
      aiRunId: null,
      workflow: await serializeCaseWorkflow(cw),
    })
  } catch (error: any) {
    logger.error('Failed to adapt case workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to adapt case workflow' })
  }
})

// Update a step: toggle status (pending/done/skipped) and/or edit its
// title / description / due date on this case.
router.patch('/leads/:leadId/workflow/items/:itemId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, itemId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth

    const body = req.body || {}
    const hasStatus = body.status !== undefined
    const hasTitle = typeof body.title === 'string'
    const hasDescription = body.description !== undefined
    const hasDueDate = body.dueDate !== undefined

    const status = hasStatus ? String(body.status) : null
    if (hasStatus && !['pending', 'done', 'skipped'].includes(status as string)) {
      return res.status(400).json({ error: 'Invalid status' })
    }
    if (hasTitle && !body.title.trim()) {
      return res.status(400).json({ error: 'Title cannot be empty' })
    }

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { id: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })

    const item = await (prisma as any).caseWorkflowItem.findFirst({
      where: { id: itemId, caseWorkflowId: cw.id },
    })
    if (!item) return res.status(404).json({ error: 'Step not found' })
    if (item.stepType === 'ai_milestone') {
      return res.status(400).json({ error: 'AI milestones are tracked automatically and cannot be edited' })
    }

    // Staff without case-management rights may only progress a step assigned to them.
    if (!attorney && !firmAllows(await getRequestMemberAccess(req), [...CASE_ACTION_PERMISSIONS.manage])) {
      const ownStep = !!item.assignedFirmMemberId && item.assignedFirmMemberId === (auth as any).firmMember?.id
      if (!ownStep || hasTitle || hasDescription || hasDueDate) {
        return res.status(403).json({
          error: ownStep
            ? 'Your firm role can only change the status of your own workflow steps.'
            : 'Your firm role can only update workflow steps assigned to you.',
          code: 'FIRM_PERMISSION_DENIED',
        })
      }
    }

    // A step is protected by its own title or by any protected task tied to it.
    const linkedTasks = await prisma.caseTask.findMany({
      where: { assessmentId: lead.assessmentId, mergedIntoId: null, status: { in: ['open', 'in_progress'] } },
      select: { id: true, title: true, status: true, notes: true, sourceTemplateStepId: true, checkpointType: true, deadlineType: true, taskType: true },
    })
    const stepProtectedKey =
      protectedWorkKey({ title: String(item.title || '') }) ||
      tasksRelatedToWorkflowItem({ id: item.id, title: String(item.title || ''), sourceTaskId: item.sourceTaskId }, linkedTasks as any)
        .map((t: any) => protectedWorkKey(t))
        .find(Boolean) ||
      null
    if (stepProtectedKey && hasTitle && !attorney && protectedWorkKey({ title: body.title }) !== stepProtectedKey) {
      return res.status(403).json({ error: 'Only an attorney can rename a protected milestone.', code: 'PROTECTED_MILESTONE_IDENTITY' })
    }
    let protectedCleared = false
    let approvalRef: string | null = null
    if (stepProtectedKey && hasStatus && (status === 'done' || status === 'skipped') && item.status !== status) {
      const decision = await checkProtectedCompletion(
        lead.assessmentId,
        { title: stepProtectedKey === 'sol' ? 'Statute of limitations' : 'Attorney review & approve demand' },
        Boolean(attorney),
      )
      if (!decision.ok) {
        return res.status(decision.status).json({ error: decision.error, code: decision.code })
      }
      if (stepProtectedKey === 'sol') {
        return res.status(409).json({
          error: 'Retire the limitations deadline from the SOL panel (suit filed or claim resolved).',
          code: 'PROTECTED_MILESTONE_SOL_DATE',
        })
      }
      protectedCleared = true
      approvalRef = decision.demandRef ?? null
    }

    const data: Record<string, unknown> = {}
    if (hasStatus) {
      data.status = status
      data.completedAt = status === 'done' ? new Date() : null
      data.completedById = status === 'done' ? attorney?.id ?? req.user?.id ?? null : null
    }
    if (hasTitle) data.title = body.title.trim()
    if (hasDescription) data.description = typeof body.description === 'string' && body.description.trim() ? body.description.trim() : null
    if (hasDueDate) {
      const d = body.dueDate ? new Date(body.dueDate) : null
      data.dueDate = d && !Number.isNaN(d.getTime()) ? d : null
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Nothing to update' })
    }

    const priorActiveStageOrder = hasStatus
      ? await getActiveWorkflowStageOrder(lead.assessmentId).catch(() => null)
      : null

    await (prisma as any).caseWorkflowItem.update({
      where: { id: itemId },
      data,
    })

    if (hasStatus && status === 'done') {
      await closeRelatedOpenTasksForWorkflowItem(
        lead.assessmentId,
        { id: item.id, title: String(item.title || '') },
        'Workflow step marked done',
        undefined,
        { allowProtected: protectedCleared, workRef: approvalRef },
      ).catch(() => undefined)
    } else if (hasStatus && status === 'pending') {
      await reopenLinkedTasksForWorkflowItem(lead.assessmentId, itemId).catch(() => undefined)
    } else if (hasStatus && status === 'skipped') {
      await closeRelatedOpenTasksForWorkflowItem(
        lead.assessmentId,
        { id: item.id, title: String(item.title || '') },
        'Workflow step skipped',
        undefined,
        { allowProtected: protectedCleared },
      ).catch(() => undefined)
    }

    // Same reconcile path as Tasks PATCH so either tab stays consistent.
    if (hasStatus) {
      await reconcileWorkflowProgress(lead.assessmentId).catch(() => undefined)
    }
    await syncWorkflowStepTasks(
      lead.assessmentId,
      hasStatus ? { priorActiveStageOrder } : undefined,
    ).catch(() => undefined)

    const fresh = await (prisma as any).caseWorkflow.findUnique({
      where: { id: cw.id },
      include: { items: true },
    })
    res.json({ workflow: await serializeCaseWorkflow(fresh) })
  } catch (error: any) {
    logger.error('Failed to update workflow step', { error: error.message })
    res.status(500).json({ error: 'Failed to update workflow step' })
  }
})

// Assign (or clear) the specific person responsible for a workflow step.
router.patch('/leads/:leadId/workflow/items/:itemId/assignee', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, itemId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth
    const firmId = actorFirmId(auth)
    if (!firmId) return res.status(400).json({ error: 'You are not part of a firm' })

    const rawId = req.body?.firmMemberId
    const firmMemberId = typeof rawId === 'string' && rawId ? rawId : null

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { id: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })

    const item = await (prisma as any).caseWorkflowItem.findFirst({
      where: { id: itemId, caseWorkflowId: cw.id },
    })
    if (!item) return res.status(404).json({ error: 'Step not found' })
    if (item.stepType === 'ai_milestone') {
      return res.status(400).json({ error: 'AI milestones are tracked automatically and cannot be assigned' })
    }

    // Validate the target member belongs to this firm.
    let member: any = null
    if (firmMemberId) {
      member = await (prisma as any).firmMember.findFirst({
        where: { id: firmMemberId, lawFirmId: firmId, status: { in: ['active', 'invited'] } },
        include: { user: { select: { id: true, email: true, firstName: true, lastName: true } } },
      })
      if (!member) return res.status(400).json({ error: 'That person is not a member of your firm' })
    }

    await (prisma as any).caseWorkflowItem.update({
      where: { id: itemId },
      data: { assignedFirmMemberId: firmMemberId },
    })

    await syncWorkflowStepTasks(lead.assessmentId).catch(() => undefined)

    // Notify the newly assigned member (system-generated), unless self-assigned.
    if (member?.user?.id && member.user.id !== req.user?.id) {
      try {
        await createNotificationEvent({
          userId: member.user.id,
          role: 'attorney',
          channel: 'in_app',
          eventType: 'attorney.workflow_assignment',
          subject: `You were assigned a workflow step`,
          body: item.stageName ? `“${item.title}” · ${item.stageName}` : `“${item.title}”`,
          recipient: member.user.email || undefined,
          payload: { link: `/attorney-dashboard/lead/${leadId}/workflow`, leadId },
        })
      } catch (err) {
        logger.warn('Failed to notify workflow assignee', { error: (err as Error).message })
      }
    }

    const fresh = await (prisma as any).caseWorkflow.findUnique({
      where: { id: cw.id },
      include: { items: true },
    })
    res.json({ workflow: await serializeCaseWorkflow(fresh) })
  } catch (error: any) {
    logger.error('Failed to assign workflow step', { error: error.message })
    res.status(500).json({ error: 'Failed to assign workflow step' })
  }
})

// Add an ad-hoc task to the case's workflow (within a given phase/stage).
router.post('/leads/:leadId/workflow/items', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth
    const firmId = actorFirmId(auth)

    const b = req.body || {}
    const title = typeof b.title === 'string' ? b.title.trim() : ''
    if (!title) return res.status(400).json({ error: 'Task title is required' })

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { id: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })

    const stageName = typeof b.stageName === 'string' && b.stageName.trim() ? b.stageName.trim() : 'Added tasks'
    const phaseName = typeof b.phaseName === 'string' && b.phaseName.trim() ? b.phaseName.trim() : stageName
    const phaseOrder = Number.isFinite(b.phaseOrder) ? Number(b.phaseOrder) : 0
    const stageOrder = Number.isFinite(b.stageOrder) ? Number(b.stageOrder) : 0

    // Validate optional assignee against the firm.
    let member: any = null
    const firmMemberId = typeof b.firmMemberId === 'string' && b.firmMemberId ? b.firmMemberId : null
    if (firmMemberId) {
      if (!firmId) return res.status(400).json({ error: 'You are not part of a firm' })
      member = await (prisma as any).firmMember.findFirst({
        where: { id: firmMemberId, lawFirmId: firmId, status: { in: ['active', 'invited'] } },
        include: { user: { select: { id: true, email: true } } },
      })
      if (!member) return res.status(400).json({ error: 'That person is not a member of your firm' })
    }

    // Place the new item last within its stage.
    const last = await (prisma as any).caseWorkflowItem.findFirst({
      where: { caseWorkflowId: cw.id, phaseOrder, stageOrder },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    })
    const sortOrder = (last?.sortOrder ?? -1) + 1

    const dueDate = b.dueDate ? new Date(b.dueDate) : null

    const created = await (prisma as any).caseWorkflowItem.create({
      data: {
        caseWorkflowId: cw.id,
        phaseName,
        phaseOrder,
        stageName,
        stageOrder,
        title,
        description: typeof b.description === 'string' && b.description.trim() ? b.description.trim() : null,
        stepType: 'task',
        assignedFirmMemberId: firmMemberId,
        dueDate: dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : null,
        required: Boolean(b.required),
        custom: true,
        status: 'pending',
        sortOrder,
      },
    })

    // Notify the assignee (system-generated), unless self-assigned.
    if (member?.user?.id && member.user.id !== req.user?.id) {
      try {
        await createNotificationEvent({
          userId: member.user.id,
          role: 'attorney',
          channel: 'in_app',
          eventType: 'attorney.workflow_assignment',
          subject: `You were assigned a workflow step`,
          body: `“${created.title}” · ${stageName}`,
          recipient: member.user.email || undefined,
          payload: { link: `/attorney-dashboard/lead/${leadId}/workflow`, leadId },
        })
      } catch (err) {
        logger.warn('Failed to notify workflow assignee', { error: (err as Error).message })
      }
    }

    await syncWorkflowStepTasks(lead.assessmentId).catch(() => undefined)

    const fresh = await (prisma as any).caseWorkflow.findUnique({
      where: { id: cw.id },
      include: { items: true },
    })
    res.json({ workflow: await serializeCaseWorkflow(fresh) })
  } catch (error: any) {
    logger.error('Failed to add workflow task', { error: error.message })
    res.status(500).json({ error: 'Failed to add workflow task' })
  }
})

// Delete an ad-hoc (custom) task from the case's workflow. Template steps can't be deleted.
router.delete('/leads/:leadId/workflow/items/:itemId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, itemId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { id: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })

    const item = await (prisma as any).caseWorkflowItem.findFirst({
      where: { id: itemId, caseWorkflowId: cw.id },
      select: { id: true, custom: true, title: true },
    })
    if (!item) return res.status(404).json({ error: 'Step not found' })
    if (!item.custom) {
      return res.status(400).json({ error: 'Only tasks you added can be deleted' })
    }
    if (!auth.attorney && protectedWorkKey({ title: item.title })) {
      return res.status(403).json({ error: 'Only an attorney can remove a protected milestone.', code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY' })
    }

    await (prisma as any).caseWorkflowItem.delete({ where: { id: itemId } })

    const fresh = await (prisma as any).caseWorkflow.findUnique({
      where: { id: cw.id },
      include: { items: true },
    })
    res.json({ workflow: await serializeCaseWorkflow(fresh) })
  } catch (error: any) {
    logger.error('Failed to delete workflow task', { error: error.message })
    res.status(500).json({ error: 'Failed to delete workflow task' })
  }
})

// Set the order of the steps in one stage, as dragged on the Workflow tab. The
// listed steps become that stage's full sequence; a step dragged in from another
// stage moves into this one. The Tasks tab orders linked tasks the same way.
router.post('/leads/:leadId/workflow/reorder', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth

    const itemIds: string[] = Array.isArray(req.body?.itemIds)
      ? Array.from(new Set(req.body.itemIds.map((v: any) => String(v || '').trim()).filter(Boolean)))
      : []
    const stageName = String(req.body?.stageName || '').trim()
    if (itemIds.length === 0 || !stageName) {
      return res.status(400).json({ error: 'stageName and itemIds are required' })
    }

    const cw = await (prisma as any).caseWorkflow.findUnique({
      where: { assessmentId: lead.assessmentId },
      select: { id: true },
    })
    if (!cw) return res.status(404).json({ error: 'No workflow on this case' })

    const items = await (prisma as any).caseWorkflowItem.findMany({
      where: { id: { in: itemIds }, caseWorkflowId: cw.id },
      select: { id: true },
    })
    if (items.length !== itemIds.length) {
      return res.status(404).json({ error: 'Step not found' })
    }

    const phaseName = req.body?.phaseName == null ? null : String(req.body.phaseName).trim() || null
    const phaseOrder = Number.isFinite(Number(req.body?.phaseOrder)) ? Number(req.body.phaseOrder) : null
    const stageOrder = Number.isFinite(Number(req.body?.stageOrder)) ? Number(req.body.stageOrder) : 0

    await prisma.$transaction(
      itemIds.map((id, index) =>
        (prisma as any).caseWorkflowItem.update({
          where: { id },
          data: { sortOrder: (index + 1) * 10, stageName, stageOrder, phaseName, phaseOrder },
        }),
      ),
    )

    const fresh = await (prisma as any).caseWorkflow.findUnique({
      where: { id: cw.id },
      include: { items: true },
    })
    res.json({ workflow: await serializeCaseWorkflow(fresh) })
  } catch (error: any) {
    logger.error('Failed to reorder workflow steps', { error: error.message })
    res.status(500).json({ error: 'Failed to reorder workflow steps' })
  }
})

// Detach the workflow from this case.
router.delete('/leads/:leadId/workflow', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead } = auth
    if (!auth.attorney) {
      const pending: Array<{ title: string }> = await (prisma as any).caseWorkflowItem.findMany({
        where: { caseWorkflow: { assessmentId: lead.assessmentId }, status: { not: 'done' } },
        select: { title: true },
      })
      if (pending.some((i) => protectedWorkKey({ title: i.title }))) {
        return res.status(403).json({
          error: 'This workflow still has an open attorney milestone. Only an attorney can remove it.',
          code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY',
        })
      }
    }
    await (prisma as any).caseWorkflow.deleteMany({ where: { assessmentId: lead.assessmentId } })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to remove case workflow', { error: error.message })
    res.status(500).json({ error: 'Failed to remove case workflow' })
  }
})

// GET workflow steps assigned to the current user, across all their firm's cases.
router.get('/my-workflow-tasks', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Unauthorized' })

    // Resolve the caller's firm membership (a user has one member row per firm).
    const membership = await (prisma as any).firmMember.findFirst({
      where: { userId, status: { in: ['active', 'invited'] } },
      select: { id: true, lawFirmId: true },
    })
    if (!membership) return res.json({ tasks: [] })

    const items = await (prisma as any).caseWorkflowItem.findMany({
      where: {
        assignedFirmMemberId: membership.id,
        status: 'pending',
      },
      include: {
        caseWorkflow: {
          select: {
            assessmentId: true,
            name: true,
            assessment: {
              select: { claimType: true, leadSubmission: { select: { id: true } } },
            },
          },
        },
      },
      orderBy: [{ dueDate: 'asc' }],
    })

    const tasks = items
      // AI milestones are auto-tracked, not actionable tasks. Filter in JS so
      // items with a null stepType (legacy applies) are NOT excluded — a SQL
      // `stepType != 'ai_milestone'` predicate drops NULLs.
      .filter((it: any) => it.stepType !== 'ai_milestone')
      .map((it: any) => {
        const leadId = it.caseWorkflow?.assessment?.leadSubmission?.id || null
        return {
          id: it.id,
          title: it.title,
          stepType: it.stepType || 'task',
          phaseName: it.phaseName || null,
          stageName: it.stageName || null,
          dueDate: it.dueDate,
          required: it.required,
          workflowName: it.caseWorkflow?.name || null,
          claimType: it.caseWorkflow?.assessment?.claimType || null,
          assessmentId: it.caseWorkflow?.assessmentId || null,
          leadId,
        }
      })
      // Only surface tasks we can deep-link to a case workspace.
      .filter((t: any) => t.leadId)

    res.json({ tasks })
  } catch (error: any) {
    logger.error('Failed to load my workflow tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to load my workflow tasks' })
  }
})

// ---- Case time tracking ----------------------------------------------------

// Resolve the acting user's firm identity for time-logging on a case.
async function resolveActingTimeIdentity(req: any, attorney: any, firmId?: string | null) {
  const lawFirmId = attorney?.lawFirmId || firmId || null
  const actingUser = req.user?.email
    ? await prisma.user.findUnique({ where: { email: req.user.email } })
    : null
  let actingMember: any = null
  if (actingUser && lawFirmId) {
    actingMember = await (prisma as any).firmMember.findFirst({
      where: { userId: actingUser.id, lawFirmId, status: 'active' },
    })
  }
  const isAdmin = actingMember?.role === 'firm_admin' || (Boolean(lawFirmId) && !actingMember && Boolean(attorney))
  return { lawFirmId, actingUser, actingMember, isAdmin }
}

async function memberNameMap(firmMemberIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(firmMemberIds.filter(Boolean))]
  if (!ids.length) return new Map()
  const members = await (prisma as any).firmMember.findMany({
    where: { id: { in: ids } },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
  })
  return new Map(
    members.map((m: any) => [
      m.id,
      [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim() || m.user?.email || 'Member',
    ])
  )
}

// GET time entries for this case.
router.get('/leads/:leadId/time', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const identity = await resolveActingTimeIdentity(req, attorney, actorFirmId(auth))

    const entries = await (prisma as any).timeEntry.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { workDate: 'desc' },
    })
    const names = await memberNameMap(entries.map((e: any) => e.firmMemberId).filter(Boolean))
    const serialized = entries.map((e: any) =>
      serializeTimeEntry(e, e.firmMemberId ? names.get(e.firmMemberId) || null : null)
    )

    const totalMinutes = entries.reduce((n: number, e: any) => n + e.minutes, 0)
    const billableAmount = entries.reduce((n: number, e: any) => n + (e.amount || 0), 0)

    // On-behalf directory for admins.
    let members: any[] = []
    if (identity.isAdmin && identity.lawFirmId) {
      const dir = await (prisma as any).firmMember.findMany({
        where: { lawFirmId: identity.lawFirmId, status: { in: ['active', 'invited'] } },
        include: { user: { select: { firstName: true, lastName: true, email: true } } },
      })
      members = dir.map((m: any) => ({
        firmMemberId: m.id,
        name: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim() || m.user?.email || 'Member',
        role: m.role,
      }))
    }

    res.json({
      entries: serialized,
      canLog: Boolean(identity.lawFirmId),
      isAdmin: identity.isAdmin,
      activityTypes: ACTIVITY_TYPES,
      members,
      totals: {
        totalHours: Math.round((totalMinutes / 60) * 100) / 100,
        billableAmount: Math.round(billableAmount * 100) / 100,
        entryCount: entries.length,
      },
    })
  } catch (error: any) {
    logger.error('Failed to load case time', { error: error.message })
    res.status(500).json({ error: 'Failed to load case time' })
  }
})

// POST a new time entry on this case.
router.post('/leads/:leadId/time', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const identity = await resolveActingTimeIdentity(req, attorney, actorFirmId(auth))
    if (!identity.lawFirmId) return res.status(400).json({ error: 'You are not part of a firm' })

    const hours = Number(req.body?.hours)
    if (!Number.isFinite(hours) || hours <= 0) return res.status(400).json({ error: 'Enter hours greater than 0' })
    const minutes = Math.round(hours * 60)

    const activityType = ACTIVITY_TYPE_VALUES.includes(req.body?.activityType) ? req.body.activityType : 'general'
    const billable = req.body?.billable !== false
    const workDate = req.body?.workDate ? new Date(String(req.body.workDate)) : new Date()
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() || null : null
    const status = req.body?.status === 'draft' ? 'draft' : 'submitted'

    // Determine the worker (self, or another member when an admin logs on behalf).
    let workerMemberId: string | null = identity.actingMember?.id || null
    let workerUserId: string | null = identity.actingUser?.id || null
    let workerRole: string | null = identity.actingMember?.role || (attorney ? 'attorney' : null)
    let workerAttorneyId: string | null = attorney?.id || null
    if (identity.isAdmin && req.body?.firmMemberId && req.body.firmMemberId !== workerMemberId) {
      const target = await (prisma as any).firmMember.findFirst({
        where: { id: String(req.body.firmMemberId), lawFirmId: identity.lawFirmId },
      })
      if (target) {
        workerMemberId = target.id
        workerUserId = target.userId
        workerRole = target.role
        workerAttorneyId = target.attorneyId || null
      }
    }

    const hourlyRate = await resolveHourlyRate(identity.lawFirmId, {
      firmMemberId: workerMemberId,
      role: workerRole,
    })
    const amount = computeAmount(minutes, hourlyRate, billable)

    const caseTaskId = typeof req.body?.caseTaskId === 'string' && req.body.caseTaskId ? req.body.caseTaskId : null

    const created = await (prisma as any).timeEntry.create({
      data: {
        lawFirmId: identity.lawFirmId,
        assessmentId: lead.assessmentId,
        caseTaskId,
        userId: workerUserId,
        firmMemberId: workerMemberId,
        attorneyId: workerAttorneyId,
        role: workerRole,
        workDate,
        minutes,
        activityType,
        description,
        billable,
        hourlyRate,
        amount,
        status,
        createdById: identity.actingUser?.id || null,
      },
    })
    const names = await memberNameMap([workerMemberId || ''])
    res.status(201).json(serializeTimeEntry(created, workerMemberId ? names.get(workerMemberId) || null : null))
  } catch (error: any) {
    logger.error('Failed to create time entry', { error: error.message })
    res.status(500).json({ error: 'Failed to create time entry' })
  }
})

// PATCH a time entry (edit fields / submit). Owner or admin.
router.patch('/leads/:leadId/time/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const identity = await resolveActingTimeIdentity(req, attorney, actorFirmId(auth))

    const entry = await (prisma as any).timeEntry.findFirst({
      where: { id, assessmentId: lead.assessmentId },
    })
    if (!entry) return res.status(404).json({ error: 'Time entry not found' })

    const isOwner = entry.createdById === identity.actingUser?.id || entry.firmMemberId === identity.actingMember?.id
    if (!isOwner && !identity.isAdmin) return res.status(403).json({ error: 'Not allowed to edit this entry' })
    if ((entry.status === 'approved' || entry.status === 'invoiced') && !identity.isAdmin) {
      return res.status(400).json({ error: 'This entry is locked. Ask an admin to reopen it.' })
    }

    const data: any = {}
    if (req.body?.hours !== undefined) {
      const hours = Number(req.body.hours)
      if (!Number.isFinite(hours) || hours <= 0) return res.status(400).json({ error: 'Enter hours greater than 0' })
      data.minutes = Math.round(hours * 60)
    }
    if (ACTIVITY_TYPE_VALUES.includes(req.body?.activityType)) data.activityType = req.body.activityType
    if ('description' in req.body)
      data.description = typeof req.body.description === 'string' ? req.body.description.trim() || null : null
    if ('billable' in req.body) data.billable = Boolean(req.body.billable)
    if (req.body?.workDate) data.workDate = new Date(String(req.body.workDate))
    if (req.body?.status && ['draft', 'submitted'].includes(String(req.body.status))) data.status = String(req.body.status)

    // Recompute amount if minutes/billable changed.
    const minutes = data.minutes ?? entry.minutes
    const billable = data.billable ?? entry.billable
    data.amount = computeAmount(minutes, entry.hourlyRate, billable)

    const updated = await (prisma as any).timeEntry.update({ where: { id: entry.id }, data })
    const names = await memberNameMap([updated.firmMemberId || ''])
    res.json(serializeTimeEntry(updated, updated.firmMemberId ? names.get(updated.firmMemberId) || null : null))
  } catch (error: any) {
    logger.error('Failed to update time entry', { error: error.message })
    res.status(500).json({ error: 'Failed to update time entry' })
  }
})

// DELETE a time entry. Owner (if not locked) or admin.
router.delete('/leads/:leadId/time/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { lead, attorney } = auth
    const identity = await resolveActingTimeIdentity(req, attorney, actorFirmId(auth))

    const entry = await (prisma as any).timeEntry.findFirst({
      where: { id, assessmentId: lead.assessmentId },
    })
    if (!entry) return res.status(404).json({ error: 'Time entry not found' })
    const isOwner = entry.createdById === identity.actingUser?.id || entry.firmMemberId === identity.actingMember?.id
    if (!isOwner && !identity.isAdmin) return res.status(403).json({ error: 'Not allowed to delete this entry' })
    if ((entry.status === 'approved' || entry.status === 'invoiced') && !identity.isAdmin) {
      return res.status(400).json({ error: 'This entry is locked. Ask an admin to reopen it.' })
    }
    await (prisma as any).timeEntry.delete({ where: { id: entry.id } })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete time entry', { error: error.message })
    res.status(500).json({ error: 'Failed to delete time entry' })
  }
})

// A task assigned to the client only reaches them if we tell them: it shows in
// their Tasks list, and we mirror it into the case chat plus an email. Shared by
// task creation and by reassigning an existing task onto the client (CP-388/CP-430).
async function notifyPlaintiffOfAssignedTask(params: {
  leadId: string
  assessmentId: string
  attorney: { id: string; name?: string | null; email?: string | null }
  task: { id: string; title: string; dueDate?: Date | null; notes?: string | null }
}): Promise<void> {
  const { leadId, assessmentId, attorney, task } = params
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { userId: true, user: { select: { firstName: true, lastName: true, email: true } } },
    })
    if (!assessment?.userId) return

    const attorneyName = attorney.name || 'Your attorney'
    const dueText = task.dueDate ? ` (due ${new Date(task.dueDate).toLocaleDateString()})` : ''
    const notesText = task.notes ? `\n\n${task.notes}` : ''
    const inAppMsg = `${attorneyName} added a task for you: ${task.title}${dueText}.${notesText}`

    let chatRoom = await prisma.chatRoom.findUnique({
      where: { userId_attorneyId: { userId: assessment.userId, attorneyId: attorney.id } },
      select: { id: true },
    })
    if (!chatRoom) {
      chatRoom = await prisma.chatRoom.create({
        data: { userId: assessment.userId, attorneyId: attorney.id, assessmentId },
        select: { id: true },
      })
    }
    await prisma.message.create({
      data: {
        chatRoomId: chatRoom.id,
        senderId: attorney.id,
        senderType: 'attorney',
        content: inAppMsg,
        messageType: 'text',
      },
    })
    await prisma.chatRoom.update({ where: { id: chatRoom.id }, data: { lastMessageAt: new Date() } })

    // The chat message and email above are easy to miss; the bell is where a
    // plaintiff looks for "what changed on my case" (CP-430).
    await notifyPlaintiffInApp({
      userId: assessment.userId,
      recipientEmail: assessment.user?.email,
      attorneyId: attorney.id,
      assessmentId,
      eventType: 'task_assigned',
      subject: `${attorneyName} added a task to your case`,
      body: `${task.title}${dueText}`,
      link: '/dashboard',
      payload: { leadId, taskId: task.id },
    })

    const plaintiffEmail = assessment.user?.email
    if (plaintiffEmail) {
      const plaintiffName = assessment.user?.firstName
        ? `${assessment.user.firstName} ${assessment.user.lastName || ''}`.trim()
        : 'there'
      await deliverDirectNotification({
        type: 'email',
        recipient: plaintiffEmail,
        subject: `${attorneyName} added a new task to your case`,
        message: `Hi ${plaintiffName},\n\n${attorneyName} added a task for you to complete${dueText}:\n\n• ${task.title}${notesText}\n\nSign in to your ClearCaseIQ dashboard to view it under "Your next steps".\n\nBest regards,\nClearCaseIQ`,
        userId: assessment.userId,
        assessmentId,
        role: 'plaintiff',
        replyTo: attorney.email || null,
        fromName: attorney.name || null,
        attorneyId: attorney.id,
        metadata: { eventType: 'client_task_assigned', leadId, assessmentId, taskId: task.id },
      })
    }
  } catch (notifyErr: any) {
    logger.error('Failed to notify plaintiff of assigned task', { error: notifyErr?.message, taskId: task.id })
  }
}

router.post('/leads/:leadId/tasks', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const firmId = actorFirmId(auth)
    const {
      title,
      dueDate,
      priority,
      status,
      notes,
      taskType,
      milestoneType,
      checkpointType,
      deadlineType,
      assignedRole,
      assignedTo,
      assignedUserId,
      reminderAt,
      escalationLevel,
      estimateMinutes,
      subtasks,
      sourceTemplateId,
      sourceTemplateStepId,
      workflowPhase,
      workflowStage
    } = req.body

    if (!title) {
      return res.status(400).json({ error: 'title is required' })
    }

    // A task born closed must clear the same bar as closing one: otherwise a
    // done "Approve demand" (or a done task linked to the approval step) would
    // complete the milestone, and a done SOL task would stop the real one being calendared.
    if (closesTask(status)) {
      const linkedItem = /^wfitem:(.+)$/.exec(String(sourceTemplateStepId || ''))?.[1]
      const linkedKey = linkedItem ? await workflowItemIsProtected(lead.assessmentId, linkedItem) : null
      const decision = await checkProtectedCompletion(
        lead.assessmentId,
        linkedKey ? { title: linkedKey === 'sol' ? 'Statute of limitations' : 'Attorney review & approve demand' } : { title, notes, checkpointType, deadlineType, taskType },
        Boolean(attorney),
      )
      if (!decision.ok) {
        return res.status(decision.status).json({ error: decision.error, code: decision.code })
      }
      if (decision.workKey === 'sol') {
        return res.status(409).json({
          error: 'Retire the limitations deadline from the SOL panel (suit filed or claim resolved), not by adding a completed task.',
          code: 'PROTECTED_MILESTONE_SOL_DATE',
        })
      }
    }

    // A person is typing this one, so a due date that has already passed is a
    // mistake rather than a historical fact (CP-479). Automated writers that
    // legitimately backdate — the SOL task, case import, task merge — do not
    // come through here.
    const parsedDueDate = parseTaskDueDate(dueDate)
    if (!parsedDueDate.ok) {
      return res.status(400).json({ error: parsedDueDate.error })
    }

    // When a specific person is chosen, denormalize their name/role for display.
    // The directory only holds firm staff, so letting it win would quietly
    // downgrade an explicit "client" assignment into an internal task.
    let assigneeName = assignedTo || null
    let assigneeRole = normalizeTaskRole(assignedRole)
    let assigneeUserId = assignedUserId || null
    const clientRequested = isClientTaskRole(assignedRole)
    if (assigneeUserId && !clientRequested) {
      const dir = await taskAssigneeDirectory(firmId)
      const found = dir.find((m) => m.userId === assigneeUserId)
      if (found) {
        assigneeName = found.name
        assigneeRole = normalizeTaskRole(found.role)
      }
    }
    if (!clientRequested && !assigneeUserId) {
      const sole = await findSoleFirmAttorney(firmId)
      const filled = applySoleAttorneyAssignee(
        { assignedUserId: assigneeUserId, assignedTo: assigneeName, assignedRole: assigneeRole },
        sole,
      )
      assigneeUserId = filled.assignedUserId
      assigneeName = filled.assignedTo
      assigneeRole = normalizeTaskRole(filled.assignedRole) || assigneeRole
    }

    const record = await prisma.caseTask.create({
      data: {
        assessmentId: lead.assessmentId,
        title,
        dueDate: parsedDueDate.dueDate,
        reminderAt: reminderAt ? new Date(reminderAt) : null,
        priority: priority || 'medium',
        status: status || 'open',
        notes: notes || null,
        taskType: taskType || 'general',
        milestoneType: milestoneType || null,
        checkpointType: checkpointType || null,
        deadlineType: deadlineType || null,
        assignedRole: assigneeRole,
        assignedTo: assigneeName,
        assignedUserId: clientRequested ? null : assigneeUserId || null,
        estimateMinutes:
          estimateMinutes === undefined || estimateMinutes === null || estimateMinutes === ''
            ? null
            : Number(estimateMinutes),
        subtasks: subtasks !== undefined ? JSON.stringify(normalizeSubtasks(subtasks)) : null,
        createdById: req.user?.id || null,
        createdByName: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email : null,
        escalationLevel: escalationLevel || 'none',
        sourceTemplateId: sourceTemplateId || null,
        sourceTemplateStepId: sourceTemplateStepId || null,
        workflowPhase: workflowStage ? String(workflowPhase || '').trim() || null : null,
        workflowStage: String(workflowStage || '').trim() || null,
      },
      select: caseTaskSelect
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'task_created',
      entityType: 'case_task',
      entityId: record.id,
      metadata: { title: record.title },
    })
    recordAttorneyActivity({
      ...leadActivityBase(req, auth, leadId),
      action: 'task_created',
      entityId: record.id,
      task: record,
      properties: {
        title: record.title,
        taskType: record.taskType,
        priority: record.priority,
        assignedRole: record.assignedRole,
        dueInDays: record.dueDate ? -(taskTiming(record).daysVsDue ?? 0) : null,
        estimateMinutes: record.estimateMinutes,
      },
    })
    await scheduleTaskReminder(record.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      reminderAt: record.reminderAt
    })
    await scheduleEscalationAlert(record.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      escalationLevel: record.escalationLevel
    })

    const onBehalfOf = isClientTaskRole(assigneeRole) ? await resolveActingAttorney(auth) : null
    if (onBehalfOf) {
      await notifyPlaintiffOfAssignedTask({
        leadId,
        assessmentId: lead.assessmentId,
        attorney: onBehalfOf,
        task: record,
      })
    }
    void notifyTaskAssignee({
      assigneeUserId: record.assignedUserId,
      actor: { userId: req.user?.id, name: record.createdByName },
      leadId,
      assessmentId: lead.assessmentId,
      task: record,
    })

    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create case task', { error: error.message })
    res.status(500).json({ error: 'Failed to create case task' })
  }
})

router.post('/leads/:leadId/tasks/from-readiness', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const { tasks: created } = await createReadinessTasks(leadId, lead.assessmentId)
    await Promise.all(
      created.map((task) => writeAutomationAudit({
        userId: req.user?.id || null,
        attorneyId: attorney?.id ?? null,
        action: 'automation_task_created',
        entityType: 'automation_task',
        entityId: task.id,
        metadata: {
          leadId,
          assessmentId: lead.assessmentId,
          title: task.title,
        },
      })),
    )

    res.json({
      createdCount: created.length,
      tasks: created,
      summary: created.length > 0
        ? 'Created blocker-driven tasks from the latest readiness snapshot.'
        : 'No new blocker-driven tasks were needed.',
    })
  } catch (error: any) {
    logger.error('Failed to create readiness tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to create readiness tasks' })
  }
})

router.post('/leads/:leadId/readiness/sync', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const result = await syncReadinessAutomation(leadId, lead.assessmentId)
    await Promise.all([
      ...result.tasks.map((task) => writeAutomationAudit({
        userId: req.user?.id || null,
        attorneyId: attorney?.id ?? null,
        action: 'automation_task_created',
        entityType: 'automation_task',
        entityId: task.id,
        metadata: {
          leadId,
          assessmentId: lead.assessmentId,
          title: task.title,
        },
      })),
      ...result.reminders.map((reminder) => writeAutomationAudit({
        userId: req.user?.id || null,
        attorneyId: attorney?.id ?? null,
        action: 'automation_feed_created',
        entityType: 'automation_feed',
        entityId: reminder.id,
        metadata: {
          leadId,
          assessmentId: lead.assessmentId,
          dueAt: reminder.dueAt,
          message: reminder.message,
        },
      })),
    ])
    res.json({
      createdTaskCount: result.tasks.length,
      createdReminderCount: result.reminders.length,
      tasks: result.tasks,
      reminders: result.reminders,
      readiness: {
        score: result.summary.readiness.score,
        label: result.summary.readiness.label,
        actionType: result.summary.nextBestAction.actionType,
      },
    })
  } catch (error: any) {
    logger.error('Failed to sync readiness automation', { error: error.message })
    res.status(500).json({ error: 'Failed to sync readiness automation' })
  }
})

router.patch('/leads/:leadId/tasks/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const {
      title,
      dueDate,
      priority,
      status,
      notes,
      taskType,
      milestoneType,
      checkpointType,
      deadlineType,
      assignedRole,
      assignedTo,
      assignedUserId,
      reminderAt,
      escalationLevel,
      estimateMinutes,
      subtasks,
      workflowPhase,
      workflowStage
    } = req.body

    const existing = await prisma.caseTask.findUnique({ where: { id }, select: caseTaskSelect })
    if (!existing || existing.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    if (
      status === 'done' &&
      existing.milestoneType === 'closeout' &&
      String(existing.title).toLowerCase().includes('record final case outcome')
    ) {
      const outcome = await prisma.caseOutcome.findFirst({
        where: { assessmentId: auth.lead.assessmentId },
        select: { id: true },
      })
      if (!outcome) {
        return res.status(409).json({
          error: 'Record the final case outcome before completing this close-out task.',
          code: 'FINAL_OUTCOME_REQUIRED',
        })
      }
    }

    const identityBefore = { ...existing, workKey: (existing as any).workKey ?? null }
    const identityAfter = {
      ...identityBefore,
      ...(title !== undefined ? { title } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(taskType !== undefined ? { taskType } : {}),
      ...(checkpointType !== undefined ? { checkpointType } : {}),
      ...(deadlineType !== undefined ? { deadlineType } : {}),
      workKey: null,
    }
    const editDecision = decideProtectedEdit({
      before: identityBefore,
      after: identityAfter,
      isAttorney: Boolean(auth.attorney),
      dueDateChanged:
        dueDate !== undefined &&
        String(dueDate || '').slice(0, 10) !== (existing.dueDate ? new Date(existing.dueDate).toISOString().slice(0, 10) : ''),
    })
    if (!editDecision.ok) {
      return res.status(editDecision.status).json({ error: editDecision.error, code: editDecision.code })
    }
    let protectedClosing: string | null = null
    let approvalBinding: { workRef: string | null; note: string; attested: boolean; attestedAt: string } | null = null
    const attestation = parseDemandAttestation(req.body?.approvalAttestation)
    if (closesTask(status) && !closesTask(existing.status)) {
      // A task tied to the approval (or SOL) step closes that step too, whatever it is called.
      const linkedStep = /^wfitem:(.+)$/.exec(String(existing.sourceTemplateStepId || ''))?.[1]
      const linkedKey =
        !protectedWorkKey(identityBefore) && linkedStep ? await workflowItemIsProtected(auth.lead.assessmentId, linkedStep) : null
      const decision = await checkProtectedCompletion(
        auth.lead.assessmentId,
        linkedKey ? { title: linkedKey === 'sol' ? 'Statute of limitations' : 'Attorney review & approve demand' } : identityBefore,
        Boolean(auth.attorney),
        { attestation },
      )
      if (!decision.ok) {
        return res.status(decision.status).json({ error: decision.error, code: decision.code })
      }
      protectedClosing = decision.workKey ?? null
      if (protectedClosing === 'demand_approve') {
        const who = actorDisplayName(req) || 'an attorney'
        const attestedAt = new Date().toISOString()
        approvalBinding = {
          workRef: decision.demandRef ?? null,
          attested: Boolean(decision.attested),
          attestedAt,
          note: decision.attested
            ? `Approval attested by ${who} on ${attestedAt} for ${decision.demandRef} (not audited by the Super Demand quality audit). Reason: ${attestation?.reason}`
            : `Approved by ${who} for ${decision.demandRef}.`,
        }
      }
    }
    if (protectedClosing === 'sol') {
      // Closing the task is not a filing or a resolution. Only those, confirmed by
      // an attorney in the SOL panel, retire the deadline (and close this task).
      const lifecycle = await syncSolCalculation(auth.lead.assessmentId)
      if (!lifecycle.filed && !lifecycle.resolved) {
        return res.status(409).json({
          error:
            'Completing this task does not retire the limitations deadline. Record that suit was filed or the claim resolved from the SOL panel.',
          code: 'SOL_OUTCOME_REQUIRED',
        })
      }
    }

    // Only when the caller is actually changing the date. An already-overdue task
    // — an expired SOL, say — stays editable in every other respect (CP-479).
    const parsedDueDate = dueDate !== undefined ? parseTaskDueDate(dueDate) : null
    if (parsedDueDate && !parsedDueDate.ok) {
      return res.status(400).json({ error: parsedDueDate.error })
    }

    // Resolve/denormalize assignee when a person is (re)selected or cleared.
    // As on create, an explicit "client" assignment outranks the staff directory.
    let assigneeUpdate: Record<string, any> = {}
    const clientRequested = isClientTaskRole(assignedRole)
    if (clientRequested) {
      assigneeUpdate = { assignedUserId: null, assignedTo: assignedTo ?? null, assignedRole: 'client' }
    } else if (assignedUserId !== undefined) {
      if (assignedUserId) {
        const dir = await taskAssigneeDirectory(actorFirmId(auth))
        const found = dir.find((m) => m.userId === assignedUserId)
        assigneeUpdate = {
          assignedUserId,
          assignedTo: found?.name ?? assignedTo ?? existing.assignedTo ?? null,
          assignedRole: normalizeTaskRole(found?.role ?? assignedRole ?? existing.assignedRole),
        }
      } else {
        assigneeUpdate = { assignedUserId: null, assignedTo: null, assignedRole: null }
      }
    } else {
      if (assignedTo !== undefined) assigneeUpdate.assignedTo = assignedTo
      if (assignedRole !== undefined) assigneeUpdate.assignedRole = normalizeTaskRole(assignedRole)
    }

    const record = await prisma.caseTask.update({
      where: { id },
      data: {
        ...(title !== undefined ? { title } : {}),
        ...(parsedDueDate?.ok ? { dueDate: parsedDueDate.dueDate } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(taskType !== undefined ? { taskType } : {}),
        ...(milestoneType !== undefined ? { milestoneType } : {}),
        ...(checkpointType !== undefined ? { checkpointType } : {}),
        ...(deadlineType !== undefined ? { deadlineType } : {}),
        ...assigneeUpdate,
        ...(reminderAt !== undefined ? { reminderAt: reminderAt ? new Date(reminderAt) : null } : {}),
        ...(escalationLevel !== undefined ? { escalationLevel } : {}),
        ...(estimateMinutes !== undefined
          ? { estimateMinutes: estimateMinutes === null || estimateMinutes === '' ? null : Number(estimateMinutes) }
          : {}),
        ...(subtasks !== undefined ? { subtasks: JSON.stringify(normalizeSubtasks(subtasks)) } : {}),
        ...(workflowStage !== undefined
          ? {
              workflowPhase: workflowStage ? String(workflowPhase || '').trim() || null : null,
              workflowStage: String(workflowStage || '').trim() || null,
            }
          : {}),
        ...(status === 'done' ? { completedAt: new Date() } : {}),
        ...(status !== undefined && status !== 'done' ? { completedAt: null } : {}),
        ...(approvalBinding
          ? {
              workRef: approvalBinding.workRef,
              notes: `${notes !== undefined ? notes || '' : existing.notes || ''}\n${approvalBinding.note}`.trim(),
            }
          : {}),
      },
      select: caseTaskSelect
    })

    if (approvalBinding) {
      await writeAutomationAudit({
        userId: req.user?.id ?? null,
        attorneyId: auth.attorney?.id ?? null,
        action: approvalBinding.attested ? 'demand_approval_attested' : 'demand_approval_task_completed',
        entityType: 'case_task',
        entityId: record.id,
        metadata: {
          demandRef: approvalBinding.workRef,
          attestation: approvalBinding.attested
            ? {
                statement: DEMAND_ATTESTATION_STATEMENT,
                statementAccepted: true,
                reason: attestation?.reason ?? null,
                attorneyId: auth.attorney?.id ?? null,
                attorneyName: actorDisplayName(req) || null,
                userId: req.user?.id ?? null,
                attestedAt: approvalBinding.attestedAt,
                qualityAudit: 'not_performed',
              }
            : null,
        },
      })
    }

    if (status === 'done' && existing.status !== 'done') {
      void recordCaseChange({
        assessmentId: auth.lead.assessmentId,
        source: 'attorney',
        action: 'task_completed',
        entityType: 'task',
        entityId: record.id,
        summary: `Task completed: ${record.title}`,
        actor: { type: 'user', id: req.user?.id ?? null },
      })
    }

    // Mirror status onto every related Workflow step (one step can own many tasks).
    let stageUnlock: { newTasks: number; stageOrder: number } | null = null
    if (status !== undefined && status !== existing.status) {
      const priorActiveStageOrder = await getActiveWorkflowStageOrder(auth.lead.assessmentId).catch(
        () => null,
      )
      await syncWorkflowItemFromTask({
        id: record.id,
        assessmentId: auth.lead.assessmentId,
        status: record.status,
        sourceTemplateStepId: (record as any).sourceTemplateStepId ?? existing.sourceTemplateStepId,
        completedAt: record.completedAt,
      }).catch(() => undefined)
      await reconcileWorkflowProgress(auth.lead.assessmentId).catch(() => undefined)
      // Completing the active stage may unlock the next stage's workflow → tasks.
      const syncResult = await syncWorkflowStepTasks(auth.lead.assessmentId, {
        priorActiveStageOrder,
      }).catch(() => null)
      stageUnlock = syncResult?.stageUnlock ?? null
    }

    // Handing an existing internal task to the client is the same event as
    // creating one for them, so it earns the same chat message and email.
    const handedToClient = isClientTaskRole(record.assignedRole) && !isClientTaskRole(existing.assignedRole)
    const onBehalfOf = handedToClient ? await resolveActingAttorney(auth) : null
    if (onBehalfOf) {
      await notifyPlaintiffOfAssignedTask({
        leadId,
        assessmentId: auth.lead.assessmentId,
        attorney: onBehalfOf,
        task: record,
      })
    }
    if (record.assignedUserId && record.assignedUserId !== (existing.assignedUserId || null)) {
      void notifyTaskAssignee({
        assigneeUserId: record.assignedUserId,
        actor: {
          userId: req.user?.id,
          name: req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email : null,
        },
        leadId,
        assessmentId: auth.lead.assessmentId,
        task: record,
      })
    }

    // Record meaningful changes for the task History tab.
    const audits: { action: string; metadata: Record<string, unknown> }[] = []
    if (status !== undefined && status !== existing.status) {
      audits.push({ action: 'task_status_changed', metadata: { from: existing.status, to: status } })
    }
    if (assignedUserId !== undefined && (assignedUserId || null) !== (existing.assignedUserId || null)) {
      audits.push({ action: 'task_assigned', metadata: { assignee: record.assignedTo || 'Unassigned' } })
    }
    if (dueDate !== undefined) {
      const before = existing.dueDate ? new Date(existing.dueDate).getTime() : null
      const after = dueDate ? new Date(dueDate).getTime() : null
      if (before !== after) audits.push({ action: 'task_due_changed', metadata: { dueDate: record.dueDate } })
    }
    if (subtasks !== undefined) {
      const n = normalizeSubtasks(subtasks)
      audits.push({ action: 'task_subtasks_updated', metadata: { completed: n.filter((s) => s.done).length, total: n.length } })
    }
    if (title !== undefined && title !== existing.title) {
      audits.push({ action: 'task_renamed', metadata: { title } })
    }
    if (priority !== undefined && priority !== existing.priority) {
      audits.push({ action: 'task_priority_changed', metadata: { priority } })
    }
    if (estimateMinutes !== undefined) {
      audits.push({ action: 'task_estimate_changed', metadata: { estimateMinutes: record.estimateMinutes } })
    }
    for (const a of audits) {
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: auth.attorney?.id ?? null,
        action: a.action,
        entityType: 'case_task',
        entityId: id,
        metadata: a.metadata,
      })
    }

    const activityBase = { ...leadActivityBase(req, auth, leadId), entityId: id, task: existing }
    if (status !== undefined && status !== existing.status) {
      recordAttorneyActivity({
        ...activityBase,
        action: 'task_status_changed',
        properties: { title: record.title, from: existing.status, to: record.status, ...taskTiming(existing) },
      })
    }
    const edits = diffTaskEdits(existing, record)
    if (Object.keys(edits).length > 0) {
      recordAttorneyActivity({
        ...activityBase,
        action: 'task_edited',
        properties: { title: record.title, changes: edits, statusAtEdit: existing.status },
      })
    }

    await scheduleTaskReminder(record.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      reminderAt: record.reminderAt
    })
    await scheduleEscalationAlert(record.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      escalationLevel: record.escalationLevel
    })

    // Loop: completing a task is "new info" — re-run the coach to assign what's next.
    if (status === 'done' && existing.status !== 'done') {
      void syncCaseCoachTasks(record.assessmentId, {
        attorneyId: auth.attorney?.id,
        actor: req.user,
        trigger: 'task_completed',
      })
      await scheduleCaseAiEvent(caseAiEventScope(req, auth), 'task_completed')
    }

    res.json(stageUnlock ? { ...record, stageUnlock } : record)
  } catch (error: any) {
    logger.error('Failed to update case task', { error: error.message })
    res.status(500).json({ error: 'Failed to update case task' })
  }
})

router.delete('/leads/:leadId/tasks/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    // Scope the delete to this case. Deleting by raw id let any caller
    // authorized on any lead remove any task in the database.
    const existing = await prisma.caseTask.findUnique({
      where: { id },
      select: {
        id: true,
        assessmentId: true,
        status: true,
        title: true,
        taskType: true,
        reviewStatus: true,
        createdById: true,
        sourceTemplateId: true,
        sourceTemplateStepId: true,
        dueDate: true,
        createdAt: true,
      },
    })
    if (!existing || existing.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    if (protectedWorkKey(existing) && !auth.attorney) {
      return res.status(403).json({
        error: 'Only an attorney can remove an attorney milestone.',
        code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY',
      })
    }
    const dismissReason = normalizeDismissReason(req.body?.reason ?? req.query?.reason)
    // Soft delete: the row stays so it can be restored from Deleted tasks, and
    // so the AI loops (which dedupe across every status) do not recreate it.
    if (existing.status !== TASK_DELETED_STATUS) {
      await prisma.caseTask.update({ where: { id }, data: { status: TASK_DELETED_STATUS, reviewStatus: null } })
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: auth.attorney?.id ?? null,
        action: 'task_deleted',
        entityType: 'case_task',
        entityId: id,
        metadata: { from: existing.status, title: existing.title, deletedByName: requestActorName(req.user) },
      })
      const ai = taskOrigin(existing) === 'ai'
      recordAttorneyActivity({
        ...leadActivityBase(req, auth, leadId),
        action: ai ? 'ai_suggestion_dismissed' : 'task_deleted',
        entityId: id,
        task: existing,
        properties: {
          title: existing.title,
          from: existing.status,
          reviewStatus: existing.reviewStatus,
          reason: dismissReason,
          ...taskTiming(existing),
        },
      })
      await reconcileWorkflowProgress(auth.lead.assessmentId).catch(() => undefined)
    }
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete case task', { error: error.message })
    res.status(500).json({ error: 'Failed to delete case task' })
  }
})

// Deleted tasks for this case, newest first, with who deleted them.
router.get('/leads/:leadId/tasks/deleted', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const rows = await prisma.caseTask.findMany({
      where: { assessmentId: auth.lead.assessmentId, status: TASK_DELETED_STATUS },
      orderBy: { updatedAt: 'desc' },
      select: caseTaskSelect,
      take: 200,
    })
    const audits = rows.length
      ? await prisma.auditLog
          .findMany({
            where: { entityType: 'case_task', action: 'task_deleted', entityId: { in: rows.map((r) => r.id) } },
            orderBy: { createdAt: 'desc' },
            select: { entityId: true, createdAt: true, metadata: true },
          })
          .catch(() => [] as Array<{ entityId: string | null; createdAt: Date; metadata: string | null }>)
      : []
    const latest = new Map<string, { createdAt: Date; metadata: string | null }>()
    for (const a of audits) {
      if (a.entityId && !latest.has(a.entityId)) latest.set(a.entityId, a)
    }
    res.json({
      tasks: rows.map((t) => {
        const audit = latest.get(t.id)
        const meta = parseAuditMetadata(audit?.metadata)
        return {
          ...t,
          deletedAt: (audit?.createdAt ?? (t as any).updatedAt ?? null) as Date | null,
          deletedByName: (meta?.deletedByName as string) || null,
        }
      }),
    })
  } catch (error: any) {
    logger.error('Failed to list deleted case tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to load deleted tasks' })
  }
})

// Put a deleted task back in the list with the status it had when deleted.
router.post('/leads/:leadId/tasks/:id/restore', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const existing = await prisma.caseTask.findUnique({ where: { id }, select: { id: true, assessmentId: true, status: true } })
    if (!existing || existing.assessmentId !== auth.lead.assessmentId || existing.status !== TASK_DELETED_STATUS) {
      return res.status(404).json({ error: 'Deleted task not found' })
    }
    const audit = await prisma.auditLog
      .findFirst({
        where: { entityType: 'case_task', action: 'task_deleted', entityId: id },
        orderBy: { createdAt: 'desc' },
        select: { metadata: true },
      })
      .catch(() => null)
    const prior = String(parseAuditMetadata(audit?.metadata)?.from || '')
    const status = prior && prior !== TASK_DELETED_STATUS ? prior : 'open'
    const record = await prisma.caseTask.update({
      where: { id },
      data: { status, ...(status === 'done' ? {} : { completedAt: null }) },
      select: caseTaskSelect,
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: auth.attorney?.id ?? null,
      action: 'task_restored',
      entityType: 'case_task',
      entityId: id,
      metadata: { to: status },
    })
    recordAttorneyActivity({
      ...leadActivityBase(req, auth, leadId),
      action: 'task_restored',
      entityId: id,
      task: record,
      properties: { title: record.title, to: status },
    })
    await reconcileWorkflowProgress(auth.lead.assessmentId).catch(() => undefined)
    res.json({ task: record })
  } catch (error: any) {
    logger.error('Failed to restore case task', { error: error.message })
    res.status(500).json({ error: 'Failed to restore task' })
  }
})

// Fold several overlapping tasks into one. The absorbed tasks are closed and
// tagged, never deleted — see api/src/lib/task-merge.ts for why deleting them
// would let the AI loops recreate them and would strand logged time.
router.post('/leads/:leadId/tasks/merge', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const survivorId = String(req.body?.survivorId || '').trim()
    const mergedIds: string[] = Array.isArray(req.body?.mergedIds)
      ? Array.from(new Set(req.body.mergedIds.map((v: any) => String(v || '').trim()).filter(Boolean)))
      : []
    if (!survivorId) return res.status(400).json({ error: 'survivorId is required' })

    const ids = Array.from(new Set([survivorId, ...mergedIds]))
    const rows = await prisma.caseTask.findMany({ where: { id: { in: ids } }, select: caseTaskSelect })

    // Every id must resolve, and must belong to this case. Checked per id rather
    // than in bulk so a request mixing two clients' cases cannot slip through.
    if (rows.length !== ids.length || rows.some((t) => t.assessmentId !== auth.lead.assessmentId)) {
      return res.status(404).json({ error: 'Task not found' })
    }

    const toMergeable = (t: (typeof rows)[number]) => ({
      id: t.id,
      assessmentId: t.assessmentId,
      title: t.title,
      taskType: t.taskType,
      status: t.status,
      priority: t.priority,
      dueDate: t.dueDate,
      notes: t.notes,
      estimateMinutes: t.estimateMinutes,
      subtasks: parseSubtasks(t.subtasks),
      mergedIntoId: t.mergedIntoId,
    })

    const survivorRow = rows.find((t) => t.id === survivorId)!
    // Merging closes the absorbed rows; judge them by every identifying field.
    const absorbedProtected = rows.find((t) => t.id !== survivorId && protectedWorkKey(t as any))
    if (absorbedProtected) {
      const survivorKey = protectedWorkKey(survivorRow as any)
      if (!auth.attorney || survivorKey !== protectedWorkKey(absorbedProtected as any)) {
        return res.status(auth.attorney ? 409 : 403).json({
          error: `"${absorbedProtected.title}" is an attorney milestone and can only be merged by an attorney into a task for the same milestone.`,
          code: 'protected_milestone',
        })
      }
    }
    const survivor = toMergeable(survivorRow)
    const absorbed = rows.filter((t) => t.id !== survivorId).map(toMergeable)

    const refusal = validateMerge(survivor, absorbed)
    if (refusal) return res.status(400).json({ error: refusal.message, code: refusal.code })

    const merged = buildMergedSurvivor(survivor, absorbed)
    const absorbedIds = absorbed.map((t) => t.id)

    const record = await prisma.caseTask.update({
      where: { id: survivorId },
      data: {
        // Title is deliberately untouched: renaming frees the old title for the
        // coach to recreate on its next run.
        dueDate: merged.dueDate,
        priority: merged.priority,
        estimateMinutes: merged.estimateMinutes,
        notes: merged.notes,
        subtasks: JSON.stringify(normalizeSubtasks(merged.subtasks)),
      },
      select: caseTaskSelect,
    })

    // Logged time follows the survivor. TimeEntry.caseTaskId is a bare string
    // with no cascade, so without this the minutes stay billable on the case but
    // vanish from every task view.
    await prisma.timeEntry
      .updateMany({ where: { caseTaskId: { in: absorbedIds } }, data: { caseTaskId: survivorId } })
      .catch((e: any) => logger.warn('Task merge: time entry repoint failed', { error: e?.message }))

    await mergeTaskCommentThreads(auth.lead.assessmentId, survivorId, absorbedIds, survivorRow.title)

    // Absorbed tasks are closed and tagged rather than deleted, which is what
    // makes the merge stick against the AI loops.
    await prisma.caseTask.updateMany({
      where: { id: { in: absorbedIds } },
      data: {
        status: 'done',
        completedAt: new Date(),
        mergedIntoId: survivorId,
        // Clear the queue state so a merged task cannot linger in someone's
        // pending-review count or task list.
        reviewStatus: null,
        assignedUserId: null,
        assignedTo: null,
      },
    })

    // Reminders carry no task id, so an absorbed task would keep emailing under
    // its old title. Rebuild the exact messages it scheduled and drop the ones
    // still waiting to go out.
    const staleMessages = absorbed.flatMap((t) =>
      reminderMessagesFor({
        title: t.title,
        dueDate: t.dueDate,
        escalationLevel: rows.find((r) => r.id === t.id)?.escalationLevel ?? null,
      }),
    )
    if (staleMessages.length > 0) {
      await prisma.caseReminder
        .deleteMany({
          where: { assessmentId: auth.lead.assessmentId, status: 'scheduled', message: { in: staleMessages } },
        })
        .catch((e: any) => logger.warn('Task merge: reminder cleanup failed', { error: e?.message }))
    }

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: auth.attorney?.id ?? null,
      action: 'tasks_merged',
      entityType: 'case_task',
      entityId: survivorId,
      metadata: { mergedCount: absorbedIds.length, mergedTitles: absorbed.map((t) => t.title) },
    })
    for (const t of absorbed) {
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: auth.attorney?.id ?? null,
        action: 'task_merged_away',
        entityType: 'case_task',
        entityId: t.id,
        metadata: { into: survivorId, intoTitle: survivorRow.title },
      })
    }

    res.json({ ...record, subtasks: parseSubtasks(record.subtasks), mergedCount: absorbedIds.length })
  } catch (error: any) {
    logger.error('Failed to merge case tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to merge tasks' })
  }
})

// Approve one AI-generated task pending review: assigns it to a real person and
// flips it live. A teammate picked while the task was pending keeps it;
// otherwise assignment mirrors the coach/question routing (paralegal →
// attorney → task creator fallback).
async function approvePendingTask(
  task: {
    id: string
    assessmentId: string
    assignedRole: string | null
    assignedUserId?: string | null
    assignedTo?: string | null
    createdById: string | null
    createdByName: string | null
  },
  reqUser: any,
) {
  const reviewerName = `${reqUser?.firstName || ''} ${reqUser?.lastName || ''}`.trim() || reqUser?.email || null
  if (task.assignedUserId) {
    return prisma.caseTask.update({
      where: { id: task.id },
      data: {
        reviewStatus: 'approved',
        reviewedById: reqUser?.id || null,
        reviewedByName: reviewerName,
        reviewedAt: new Date(),
      },
      select: caseTaskSelect,
    })
  }
  const assignees = await resolveCaseAssignees(task.assessmentId).catch(() => null)
  const role = task.assignedRole || 'attorney'
  let assignedUserId =
    role === 'paralegal'
      ? assignees?.paralegalUserId || assignees?.attorneyUserId || null
      : assignees?.attorneyUserId || null
  let assignedTo =
    role === 'paralegal'
      ? assignees?.paralegalName || assignees?.attorneyName || null
      : assignees?.attorneyName || null
  if (!assignedUserId && task.createdById) {
    assignedUserId = task.createdById
    assignedTo = task.createdByName || assignedTo
  }
  return prisma.caseTask.update({
    where: { id: task.id },
    data: {
      reviewStatus: 'approved',
      reviewedById: reqUser?.id || null,
      reviewedByName: reviewerName,
      reviewedAt: new Date(),
      assignedUserId,
      assignedTo,
      assignedRole: role,
    },
    select: caseTaskSelect,
  })
}

router.post('/leads/:leadId/tasks/:id/approve', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const task = await prisma.caseTask.findUnique({
      where: { id },
      select: {
        id: true,
        assessmentId: true,
        reviewStatus: true,
        assignedRole: true,
        assignedUserId: true,
        assignedTo: true,
        createdById: true,
        createdByName: true,
      },
    })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    if (task.reviewStatus !== 'pending') {
      return res.status(400).json({ error: 'Task is not pending review' })
    }
    const record = await approvePendingTask(task, req.user)
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: auth.attorney?.id ?? null,
      action: 'task_review_approved',
      entityType: 'case_task',
      entityId: id,
      metadata: { assignee: record.assignedTo || 'Unassigned' },
    })
    recordAttorneyActivity({
      ...leadActivityBase(req, auth, leadId),
      action: 'ai_suggestion_accepted',
      entityId: id,
      task,
      properties: { title: record.title, via: 'review_gate', assignedRole: record.assignedRole, ...taskTiming(record) },
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to approve case task', { error: error.message })
    res.status(500).json({ error: 'Failed to approve case task' })
  }
})

// Undo an approval: send an AI task back to pending review. Assignment is
// cleared so the task really is parked rather than merely relabelled — that
// mirrors how the gate holds a task when it is first generated.
router.post('/leads/:leadId/tasks/:id/unapprove', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const task = await prisma.caseTask.findUnique({
      where: { id },
      select: { id: true, assessmentId: true, reviewStatus: true, status: true },
    })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    if (task.reviewStatus !== 'approved') {
      // A task with no reviewStatus was never gated (someone created it by
      // hand), so there is no approval to take back.
      return res.status(400).json({ error: 'Task is not approved' })
    }
    if (task.status === 'done' || task.status === 'completed') {
      return res.status(400).json({ error: 'Completed tasks cannot be sent back for review' })
    }
    const record = await prisma.caseTask.update({
      where: { id },
      data: {
        reviewStatus: 'pending',
        reviewedById: null,
        reviewedByName: null,
        reviewedAt: null,
        assignedUserId: null,
        assignedTo: null,
      },
      select: caseTaskSelect,
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: auth.attorney?.id ?? null,
      action: 'task_review_unapproved',
      entityType: 'case_task',
      entityId: id,
    })
    recordAttorneyActivity({
      ...leadActivityBase(req, auth, leadId),
      action: 'ai_suggestion_unapproved',
      entityId: id,
      task: record,
      properties: { title: record.title },
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to unapprove case task', { error: error.message })
    res.status(500).json({ error: 'Failed to unapprove case task' })
  }
})

// Approve every pending AI task on a case in one action.
router.post('/leads/:leadId/tasks/approve-all', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const pending = await prisma.caseTask.findMany({
      where: { assessmentId: auth.lead.assessmentId, reviewStatus: 'pending', status: { not: 'deleted' } },
      select: { id: true, assessmentId: true, assignedRole: true, assignedUserId: true, assignedTo: true, createdById: true, createdByName: true },
    })
    let approved = 0
    for (const task of pending) {
      await approvePendingTask(task, req.user).catch(() => undefined)
      approved += 1
    }
    if (approved > 0) {
      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: auth.attorney?.id ?? null,
        action: 'task_review_approved_bulk',
        entityType: 'assessment',
        entityId: auth.lead.assessmentId,
        metadata: { approved },
      })
    }
    res.json({ ok: true, approved })
  } catch (error: any) {
    logger.error('Failed to bulk-approve case tasks', { error: error.message })
    res.status(500).json({ error: 'Failed to approve case tasks' })
  }
})

// Full detail for the task-detail modal: fields + subtasks + resolved assignee +
// logged time + the assignable member directory.
router.get('/leads/:leadId/tasks/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const task = await prisma.caseTask.findUnique({ where: { id }, select: caseTaskSelect })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    const members = await taskAssigneeDirectory(
      auth.attorney?.lawFirmId ?? (auth as any).firmMember?.lawFirmId ?? null,
    )
    const logged = await prisma.timeEntry.aggregate({
      where: { caseTaskId: id } as any,
      _sum: { minutes: true },
    })
    let assigneeName = task.assignedTo || null
    let assigneeRole = task.assignedRole || null
    if (task.assignedUserId) {
      const found = members.find((m) => m.userId === task.assignedUserId)
      if (found) {
        assigneeName = found.name
        assigneeRole = found.role
      }
    }
    let subtasks = parseSubtasks(task.subtasks)
    // Plaintiff-questions task: attach saved CaseQuestionAnswer rows so the
    // assignee can record a response per question without leaving the modal.
    if (task.taskType === 'question' && subtasks.length) {
      const keys = subtasks.map((s) => s.id).filter(Boolean)
      const answers = await prisma.caseQuestionAnswer
        .findMany({
          where: { assessmentId: task.assessmentId, questionKey: { in: keys } },
          select: {
            questionKey: true,
            answer: true,
            answeredByName: true,
            updatedAt: true,
            section: true,
            source: true,
          },
        })
        .catch(() => [])
      const byKey = new Map((answers as any[]).map((a) => [a.questionKey, a]))
      subtasks = subtasks.map((s) => {
        const a = byKey.get(s.id)
        const answer = a?.answer ? String(a.answer) : null
        return {
          ...s,
          done: Boolean(answer?.trim()) || s.done,
          answer,
          answeredByName: a?.answeredByName || null,
          answeredAt: a?.updatedAt ? new Date(a.updatedAt).toISOString() : null,
          section: a?.section || null,
          source: a?.source === 'ai' ? 'ai' : 'baseline',
        }
      })
    }

    res.json({
      ...task,
      subtasks,
      // Credit Rose on tasks she raised herself. The stored createdByName holds
      // whoever triggered the run (or nobody, on the sweep), which reads as if a
      // teammate wrote the task.
      createdByName: taskCreatorName(task),
      assigneeName,
      assigneeRole,
      assigneeRoleLabel: taskRoleLabel(assigneeRole),
      loggedMinutes: logged._sum.minutes || 0,
      members,
      leadId,
    })
  } catch (error: any) {
    logger.error('Failed to load task detail', { error: error.message })
    res.status(500).json({ error: 'Failed to load task detail' })
  }
})

// Task comment stream (backed by a dedicated CaseCommentThread linked via caseTaskId).
router.get('/leads/:leadId/tasks/:id/comments', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const task = await prisma.caseTask.findUnique({ where: { id }, select: { id: true, assessmentId: true } })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    const thread = await prisma.caseCommentThread.findFirst({ where: { caseTaskId: id } as any })
    if (!thread) return res.json([])
    const comments = await prisma.caseComment.findMany({
      where: { threadId: thread.id },
      orderBy: { createdAt: 'asc' },
      select: caseCommentSelect,
    })
    res.json(comments)
  } catch (error: any) {
    logger.error('Failed to load task comments', { error: error.message })
    res.status(500).json({ error: 'Failed to load task comments' })
  }
})

router.post('/leads/:leadId/tasks/:id/comments', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { message } = req.body
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'message is required' })
    }
    const task = await prisma.caseTask.findUnique({ where: { id }, select: { id: true, assessmentId: true } })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }

    const thread = await getOrCreateTaskThread(auth.lead.assessmentId, id, req)
    const mentions = extractMentions(message || '')
    const comment = await prisma.caseComment.create({
      data: {
        threadId: thread.id,
        message,
        mentions: mentions.length ? JSON.stringify(mentions) : null,
        authorId: req.user?.id,
        authorName: req.user ? `${req.user.firstName} ${req.user.lastName}` : null,
        authorEmail: req.user?.email || null,
      },
      select: caseCommentSelect,
    })
    await prisma.caseCommentThread.update({
      where: { id: thread.id },
      data: { lastCommentAt: new Date() },
    })
    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: auth.attorney?.id ?? null,
      action: 'task_comment_added',
      entityType: 'case_task',
      entityId: id,
      metadata: { snippet: String(message).slice(0, 140) },
    })

    // Notify @mentioned firm members in-app (email-form mentions resolve to a user).
    if (mentions.length) {
      const authorId = req.user?.id
      const authorName = req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() : 'A colleague'
      const snippet = (message || '').slice(0, 140)
      void (async () => {
        try {
          const emails = Array.from(
            new Set(
              mentions
                .map((t) => t.replace(/^@/, '').toLowerCase())
                .filter((t) => t.includes('@')),
            ),
          )
          if (!emails.length) return
          const users = await prisma.user.findMany({
            where: { email: { in: emails } },
            select: { id: true, email: true },
          })
          const link = `/attorney-dashboard/lead/${leadId}/tasks`
          for (const u of users) {
            if (u.id === authorId) continue
            await createNotificationEvent({
              userId: u.id,
              role: 'attorney',
              channel: 'in_app',
              eventType: 'attorney.mention',
              subject: `${authorName || 'A colleague'} mentioned you on a task`,
              body: snippet,
              recipient: u.email || undefined,
              payload: { link, leadId },
            })
          }
        } catch (err) {
          logger.warn('Failed to notify mentioned members (task)', { error: (err as Error).message })
        }
      })()
    }

    res.json(comment)
  } catch (error: any) {
    logger.error('Failed to add task comment', { error: error.message })
    res.status(500).json({ error: 'Failed to add task comment' })
  }
})

// Task activity history, derived from the audit log (entityId = task id).
router.get('/leads/:leadId/tasks/:id/history', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const task = await prisma.caseTask.findUnique({ where: { id }, select: { id: true, assessmentId: true } })
    if (!task || task.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Task not found' })
    }
    const logs = await prisma.auditLog.findMany({
      where: { entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { firstName: true, lastName: true, email: true } } },
    })
    res.json(
      logs.map((l) => {
        let metadata: any = null
        try {
          metadata = l.metadata ? JSON.parse(l.metadata) : null
        } catch {
          metadata = null
        }
        const actor =
          [l.user?.firstName, l.user?.lastName].filter(Boolean).join(' ').trim() || l.user?.email || 'System'
        return { id: l.id, action: l.action, actor, metadata, createdAt: l.createdAt }
      }),
    )
  } catch (error: any) {
    logger.error('Failed to load task history', { error: error.message })
    res.status(500).json({ error: 'Failed to load task history' })
  }
})

router.post('/leads/:leadId/tasks/sol', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId }
    })
    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }
    const facts = assessment.facts ? JSON.parse(assessment.facts) : {}
    const incidentDate = facts?.incident?.date
    const venueState = assessment.venueState
    const claimType = assessment.claimType

    if (!incidentDate || !venueState || !claimType) {
      return res.status(400).json({ error: 'Missing incident date, venue state, or claim type' })
    }

    const already = await prisma.caseTask.findFirst({
      where: {
        assessmentId: lead.assessmentId,
        mergedIntoId: null,
        status: { in: ['open', 'in_progress'] },
        OR: [{ deadlineType: 'sol' }, { taskType: 'statute' }],
      },
      select: caseTaskSelect,
    })
    if (already) {
      return res.json(already)
    }

    const sol = calculateSOL(incidentDate, { state: venueState }, claimType, deadlineInputFromFacts({ facts, claimType, venueState }))
    const docket = solTaskFields(sol)
    // Calendar the date in force: an attorney's verified or corrected date wins over the rules.
    const lifecycle = await syncSolCalculation(lead.assessmentId)
    if (lifecycle.filed || lifecycle.resolved) {
      return res.status(409).json({
        error: lifecycle.filed ? 'Suit has been filed; the limitations deadline is satisfied.' : 'The limitations deadline was retired when the claim was resolved.',
        code: 'SOL_RETIRED',
      })
    }
    const attorneyDate = lifecycle.dateSource === 'verified' || lifecycle.dateSource === 'corrected' ? lifecycle.effectiveDate : null
    const dueDate = attorneyDate ?? docket.dueDate
    const status = getSOLStatus(attorneyDate ? Math.ceil((attorneyDate.getTime() - Date.now()) / 86_400_000) : docket.daysRemaining)
    const { formatClaimType } = await import('../lib/claim-types')
    const title = `Statute of limitations (${venueState} • ${formatClaimType(claimType)})`
    const record = await prisma.caseTask.create({
      data: {
        assessmentId: lead.assessmentId,
        title,
        taskType: 'statute',
        deadlineType: 'sol',
        dueDate,
        priority: status === 'critical' ? 'high' : status === 'warning' ? 'medium' : 'low',
        escalationLevel: status === 'critical' ? 'critical' : status === 'warning' ? 'warning' : 'none',
        notes: attorneyDate
          ? `${lifecycle.dateSource === 'corrected' ? 'Corrected' : 'Verified'} by ${lifecycle.verified?.by || 'an attorney'}.`
          : docket.notes,
      },
      select: caseTaskSelect
    })
    await recordSolEvent(lead.assessmentId, {
      kind: 'calendared',
      solDate: dueDate,
      actorRole: auth.attorney ? 'attorney' : 'staff',
      actorId: req.user?.id ?? null,
      actorName: actorDisplayName(req),
      basis: lifecycle.verified ? 'Attorney-verified date' : 'Calculated date, not yet verified by an attorney',
    }).catch((e: any) => logger.warn('Recording SOL calendaring failed', { leadId, error: e?.message }))

    await scheduleTaskReminder(lead.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      reminderAt: record.reminderAt
    })
    await scheduleEscalationAlert(lead.assessmentId, {
      title: record.title,
      dueDate: record.dueDate,
      escalationLevel: record.escalationLevel
    })

    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create SOL task', { error: error.message })
    res.status(500).json({ error: 'Failed to create SOL task' })
  }
})

function actorDisplayName(req: any): string | null {
  const name = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ').trim()
  return name || req.user?.email || null
}

function parseSolDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null
  const date = new Date(value.length === 10 ? `${value}T12:00:00.000Z` : value)
  return Number.isNaN(date.getTime()) ? null : date
}

async function solResponse(assessmentId: string) {
  const lifecycle = await syncSolCalculation(assessmentId)
  const events = await loadSolEvents(assessmentId)
  return { lifecycle, events: [...events].reverse() }
}

// SOL lifecycle: what the rules calculated, what an attorney verified or
// corrected, when it was calendared, and how it ended — with full history.
router.get('/leads/:leadId/sol', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, caseInHand: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    res.json(await solResponse(auth.lead.assessmentId))
  } catch (error: any) {
    logger.error('Failed to load SOL lifecycle', { error: error.message })
    res.status(500).json({ error: 'Failed to load the limitations history' })
  }
})

/** The demand approval step: its state, why, and whether this user may attest. Read-only. */
router.get('/leads/:leadId/demand-approval', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, caseInHand: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const view = await demandApprovalView(auth.lead.assessmentId)
    const attested = view.ref
      ? await prisma.auditLog
          .findFirst({
            where: { action: 'demand_approval_attested', metadata: { contains: `"demandRef":"${view.ref}"` } },
            orderBy: { createdAt: 'desc' },
            select: { metadata: true, createdAt: true },
          })
          .catch(() => null)
      : null
    let attestation: Record<string, unknown> | null = null
    try {
      attestation = attested?.metadata ? JSON.parse(attested.metadata)?.attestation ?? null : null
    } catch {
      attestation = null
    }
    res.json({ ...view, canAttest: Boolean(auth.attorney) && view.attestable, attestation })
  } catch (error: any) {
    logger.error('Failed to load demand approval', { error: error.message })
    res.status(500).json({ error: 'Failed to load the demand approval' })
  }
})

router.post('/leads/:leadId/sol/:action', authMiddleware, async (req: any, res) => {
  try {
    const action = String(req.params.action)
    if (!['verify', 'correct', 'resolve'].includes(action)) return res.status(404).json({ error: 'Unknown SOL action' })
    const auth = await getAuthorizedLead(req, req.params.leadId, { staffCan: 'manage' })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    if (!auth.attorney) {
      return res.status(403).json({
        error: 'Only an attorney can verify, correct or retire the limitations deadline.',
        code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY',
      })
    }
    const assessmentId = auth.lead.assessmentId
    const actor = { actorRole: 'attorney' as const, actorId: req.user?.id ?? null, actorName: actorDisplayName(req) }
    const before = await syncSolCalculation(assessmentId)
    const reason = String(req.body?.reason || '').trim()

    if (action === 'verify') {
      const date = req.body?.solDate ? parseSolDate(req.body.solDate) : before.calculatedDate
      if (!date) return res.status(400).json({ error: 'There is no calculated date to verify; enter the date you rely on.' })
      if (before.calculatedDate && date.toISOString().slice(0, 10) !== before.calculatedDate.toISOString().slice(0, 10) && !reason) {
        return res.status(400).json({ error: 'Explain why the verified date differs from the calculated one.' })
      }
      await amendSolDate(assessmentId, { kind: 'verified', solDate: date, reason: reason || null, basis: req.body?.basis ?? null, ...actor })
    } else if (action === 'correct') {
      const date = parseSolDate(req.body?.solDate)
      if (!date) return res.status(400).json({ error: 'Enter the corrected limitations date (YYYY-MM-DD).' })
      if (!reason) return res.status(400).json({ error: 'A correction needs a reason.' })
      await amendSolDate(assessmentId, { kind: 'corrected', solDate: date, reason, basis: req.body?.basis ?? null, ...actor })
    } else {
      const kind = req.body?.outcome === 'filed' ? 'filed' : req.body?.outcome === 'resolved' ? 'resolved' : null
      if (!kind) return res.status(400).json({ error: "outcome must be 'filed' or 'resolved'" })
      if (kind === 'resolved' && !reason) return res.status(400).json({ error: 'Say how the claim was resolved.' })
      await recordSolOutcome(assessmentId, { kind, reason: reason || null, ...actor })
    }

    await writeAutomationAudit({
      userId: req.user?.id ?? null,
      attorneyId: auth.attorney.id,
      action: `sol_${action === 'resolve' ? 'retired' : action === 'verify' ? 'verified' : 'corrected'}`,
      entityType: 'case_sol',
      entityId: assessmentId,
      metadata: {
        previousDate: before.effectiveDate?.toISOString() ?? null,
        solDate: req.body?.solDate ?? null,
        outcome: req.body?.outcome ?? null,
        reason: reason || null,
      },
    })
    void recordCaseChange({
      assessmentId,
      source: 'attorney',
      action: `sol_${action}`,
      entityType: 'sol',
      summary: `Statute of limitations ${action === 'verify' ? 'verified' : action === 'correct' ? 'corrected' : 'retired'}`,
      actor: { type: 'attorney', id: req.user?.id ?? null, label: actor.actorName },
    })
    res.json(await solResponse(assessmentId))
  } catch (error: any) {
    logger.error('SOL lifecycle action failed', { error: error.message, action: req.params.action })
    res.status(500).json({ error: 'Failed to update the limitations deadline' })
  }
})

const buildNegotiationInsights = (events: any[]) => {
  const sorted = [...events]
    .filter((item) => item.eventDate)
    .sort((a, b) => new Date(a.eventDate).getTime() - new Date(b.eventDate).getTime())
  const demands = sorted.filter((item) => item.eventType === 'demand')
  const counters = sorted.filter((item) => item.eventType === 'counter')
  const offers = sorted.filter((item) => item.eventType === 'offer')
  const lastEvent = sorted[sorted.length - 1]
  const velocityDays = sorted.length > 1
    ? Math.round((new Date(sorted[sorted.length - 1].eventDate).getTime() - new Date(sorted[0].eventDate).getTime()) / (1000 * 60 * 60 * 24))
    : 0
  const totalConcessions = sorted
    .filter((item) => Number(item.concessionValue))
    .reduce((sum, item) => sum + Number(item.concessionValue || 0), 0)
  const latestOffer = offers[offers.length - 1]?.amount ?? null
  const latestDemand = demands[demands.length - 1]?.amount ?? null
  const gap = latestDemand && latestOffer ? Math.round((latestDemand - latestOffer) / 1000) * 1000 : null
  const adjusterKey = lastEvent?.adjusterName || lastEvent?.insurerName || 'Unknown'
  const adjusterEvents = sorted.filter(
    (item) => item.adjusterName === lastEvent?.adjusterName || item.insurerName === lastEvent?.insurerName
  )
  const acceptanceRate = sorted.length
    ? Math.round((sorted.filter((item) => item.status === 'accepted').length / sorted.length) * 100)
    : 0
  const nextMove = lastEvent?.eventType === 'offer'
    ? 'Counter with rationale and supporting docs'
    : lastEvent?.eventType === 'counter'
      ? 'Hold 3-5 days; prepare demand package'
      : lastEvent?.eventType === 'demand'
        ? 'Follow up in 5-7 days; consider litigation posture'
        : 'Log next contact and request adjuster response'
  const scenario = {
    wait: latestOffer ? Math.round(latestOffer * 1.02) : null,
    push: latestOffer ? Math.round(latestOffer * 1.08) : null,
    litigate: latestDemand ? Math.round(latestDemand * 1.2) : null
  }

  return {
    totals: {
      demandCount: demands.length,
      counterCount: counters.length,
      offerCount: offers.length,
      eventCount: sorted.length
    },
    latest: {
      demand: latestDemand,
      offer: latestOffer
    },
    velocityDays,
    totalConcessions: Math.round(totalConcessions),
    gap,
    adjusterProfile: {
      key: adjusterKey,
      eventCount: adjusterEvents.length,
      acceptanceRate
    },
    nextMove,
    scenario
  }
}

const upsertNegotiationInsights = async (assessmentId: string) => {
  const events = await prisma.negotiationEvent.findMany({
    where: { assessmentId },
    orderBy: { eventDate: 'asc' },
    select: negotiationInsightEventSelect
  })

  if (events.length === 0) {
    await prisma.negotiationInsight.deleteMany({ where: { assessmentId } })
    return
  }

  const data = buildNegotiationInsights(events)
  await prisma.negotiationInsight.upsert({
    where: { assessmentId },
    create: { assessmentId, data: JSON.stringify(data) },
    update: { data: JSON.stringify(data) }
  })
}

// Negotiation tracker
router.get('/leads/:leadId/negotiations', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const records = await prisma.negotiationEvent.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { eventDate: 'desc' },
      select: negotiationEventSelect
    })
    const proofById = await loadProofFiles(records)
    res.json(records.map((r) => withProofFiles(r, proofById)))
  } catch (error: any) {
    logger.error('Failed to load negotiation events', { error: error.message })
    res.status(500).json({ error: 'Failed to load negotiation events' })
  }
})

router.post('/leads/:leadId/negotiations', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const {
      eventType,
      amount,
      eventDate,
      status,
      notes,
      counterpartyType,
      insurerName,
      adjusterName,
      adjusterEmail,
      adjusterPhone,
      concessionValue,
      concessionNotes,
      acceptanceRationale,
      terms,
      proofFileIds,
      shareWithClient,
      decisionExpiresAt,
    } = req.body

    if (!eventType) {
      return res.status(400).json({ error: 'eventType is required' })
    }
    const parsedDecisionExpiry = decisionExpiresAt ? new Date(decisionExpiresAt) : null
    if (parsedDecisionExpiry && Number.isNaN(parsedDecisionExpiry.getTime())) {
      return res.status(400).json({ error: 'decisionExpiresAt must be a valid date' })
    }

    const proofIds = await sanitizeProofFileIds(lead.assessmentId, proofFileIds)
    const share = Boolean(shareWithClient)
    const record = await prisma.negotiationEvent.create({
      data: {
        terms: terms ? String(terms) : null,
        proofFileIds: proofIds.length ? JSON.stringify(proofIds) : null,
        ...(share
          ? {
              sharedWithClientAt: new Date(),
              clientDecision: 'pending',
              clientDecisionExpiresAt: parsedDecisionExpiry,
            }
          : {}),
        createdById: req.user?.id ?? null,
        createdByName:
          `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || null,
        assessmentId: lead.assessmentId,
        eventType,
        amount: amount ? Number(amount) : null,
        eventDate: eventDate ? new Date(eventDate) : new Date(),
        status: status || 'open',
        notes: notes || null,
        counterpartyType: counterpartyType || null,
        insurerName: insurerName || null,
        adjusterName: adjusterName || null,
        adjusterEmail: adjusterEmail || null,
        adjusterPhone: adjusterPhone || null,
        concessionValue: concessionValue ? Number(concessionValue) : null,
        concessionNotes: concessionNotes || null,
        acceptanceRationale: acceptanceRationale || null
      },
      select: negotiationEventSelect
    })
    await upsertNegotiationInsights(lead.assessmentId)
    void recordCaseChange({
      assessmentId: lead.assessmentId,
      source: 'attorney',
      action: 'negotiation_logged',
      entityType: 'negotiation',
      entityId: record.id,
      summary: `Negotiation event: ${eventType}${amount ? ` (${Number(amount)})` : ''}`,
      actor: { type: 'user', id: req.user?.id ?? null },
    })
    // An offer/counter/acceptance can advance the case (→ NEGOTIATION,
    // SETTLEMENT_PENDING). Fire-and-forget; monotonic so it never regresses.
    void syncCaseStage(lead.assessmentId, { source: 'attorney' })
    if (share) {
      void notifyPlaintiffOfNegotiationDecision({
        assessmentId: lead.assessmentId,
        eventId: record.id,
        eventType: record.eventType,
        amount: record.amount,
        attorneyId: auth.attorney?.id ?? null,
      })
    }
    res.json(withProofFiles(record, await loadProofFiles([record])))
  } catch (error: any) {
    logger.error('Failed to create negotiation event', { error: error.message })
    res.status(500).json({ error: 'Failed to create negotiation event' })
  }
})

router.patch('/leads/:leadId/negotiations/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const {
      eventType,
      amount,
      eventDate,
      status,
      notes,
      counterpartyType,
      insurerName,
      adjusterName,
      adjusterEmail,
      adjusterPhone,
      concessionValue,
      concessionNotes,
      acceptanceRationale,
      terms,
      proofFileIds,
      shareWithClient,
      decisionExpiresAt,
    } = req.body

    const existing = await prisma.negotiationEvent.findFirst({
      where: { id, assessmentId: lead.assessmentId },
      select: { id: true, clientDecision: true },
    })
    if (!existing) return res.status(404).json({ error: 'Negotiation entry not found' })
    // Re-sharing reopens the question, e.g. after the carrier revises its terms.
    const share = Boolean(shareWithClient) && existing.clientDecision !== 'pending'
    const parsedDecisionExpiry =
      decisionExpiresAt === undefined || decisionExpiresAt === null || decisionExpiresAt === ''
        ? null
        : new Date(decisionExpiresAt)
    if (parsedDecisionExpiry && Number.isNaN(parsedDecisionExpiry.getTime())) {
      return res.status(400).json({ error: 'decisionExpiresAt must be a valid date' })
    }
    const proofIds = proofFileIds !== undefined ? await sanitizeProofFileIds(lead.assessmentId, proofFileIds) : null

    const record = await prisma.negotiationEvent.update({
      where: { id },
      data: {
        ...(terms !== undefined ? { terms: terms ? String(terms) : null } : {}),
        ...(proofIds ? { proofFileIds: proofIds.length ? JSON.stringify(proofIds) : null } : {}),
        ...(share
          ? {
              sharedWithClientAt: new Date(),
              clientDecision: 'pending',
              clientDecisionNote: null,
              clientDecidedAt: null,
              clientDecisionExpiresAt: parsedDecisionExpiry,
            }
          : {}),
        ...(!share && decisionExpiresAt !== undefined
          ? { clientDecisionExpiresAt: parsedDecisionExpiry }
          : {}),
        ...(eventType !== undefined ? { eventType } : {}),
        ...(amount !== undefined ? { amount: amount ? Number(amount) : null } : {}),
        ...(eventDate !== undefined ? { eventDate: eventDate ? new Date(eventDate) : new Date() } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(counterpartyType !== undefined ? { counterpartyType } : {}),
        ...(insurerName !== undefined ? { insurerName } : {}),
        ...(adjusterName !== undefined ? { adjusterName } : {}),
        ...(adjusterEmail !== undefined ? { adjusterEmail } : {}),
        ...(adjusterPhone !== undefined ? { adjusterPhone } : {}),
        ...(concessionValue !== undefined ? { concessionValue: concessionValue ? Number(concessionValue) : null } : {}),
        ...(concessionNotes !== undefined ? { concessionNotes } : {}),
        ...(acceptanceRationale !== undefined ? { acceptanceRationale } : {})
      },
      select: negotiationEventSelect
    })
    await upsertNegotiationInsights(lead.assessmentId)
    void recordCaseChange({
      assessmentId: lead.assessmentId,
      source: 'attorney',
      action: 'negotiation_updated',
      entityType: 'negotiation',
      entityId: record.id,
      summary: `Negotiation event updated: ${record.eventType}`,
      actor: { type: 'user', id: req.user?.id ?? null },
    })
    void syncCaseStage(lead.assessmentId, { source: 'attorney' })
    if (share) {
      void notifyPlaintiffOfNegotiationDecision({
        assessmentId: lead.assessmentId,
        eventId: record.id,
        eventType: record.eventType,
        amount: record.amount,
        attorneyId: auth.attorney?.id ?? null,
      })
    }
    res.json(withProofFiles(record, await loadProofFiles([record])))
  } catch (error: any) {
    logger.error('Failed to update negotiation event', { error: error.message })
    res.status(500).json({ error: 'Failed to update negotiation event' })
  }
})

router.delete('/leads/:leadId/negotiations/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const deleted = await prisma.negotiationEvent.deleteMany({ where: { id, assessmentId: lead.assessmentId } })
    if (!deleted.count) return res.status(404).json({ error: 'Negotiation entry not found' })
    await upsertNegotiationInsights(lead.assessmentId)
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete negotiation event', { error: error.message })
    res.status(500).json({ error: 'Failed to delete negotiation event' })
  }
})

// Team collaboration notes
router.get('/leads/:leadId/notes', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const records = await prisma.caseNote.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: caseNoteSelect
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load case notes', { error: error.message })
    res.status(500).json({ error: 'Failed to load case notes' })
  }
})

router.post('/leads/:leadId/notes', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const { noteType, message } = req.body

    if (!message) {
      return res.status(400).json({ error: 'message is required' })
    }

    const staffName = `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim()
    const record = await prisma.caseNote.create({
      data: {
        assessmentId: lead.assessmentId,
        authorId: attorney?.id ?? req.user?.id ?? null,
        authorName: attorney ? attorney.name || null : staffName || null,
        authorEmail: attorney ? attorney.email || null : req.user?.email || null,
        noteType: noteType || 'general',
        message
      },
      select: caseNoteSelect
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create case note', { error: error.message })
    res.status(500).json({ error: 'Failed to create case note' })
  }
})

router.delete('/leads/:leadId/notes/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.caseNote.deleteMany({ where: { id, assessmentId: auth.lead.assessmentId } })
    if (removed.count === 0) return res.status(404).json({ error: 'Note not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete case note', { error: error.message })
    res.status(500).json({ error: 'Failed to delete case note' })
  }
})

// Collaboration comments & threads
router.get('/leads/:leadId/comments/threads', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const role = getUserRole(req.user?.email)
    const threads = await prisma.caseCommentThread.findMany({
      where: { assessmentId: auth.lead.assessmentId },
      orderBy: { updatedAt: 'desc' },
      select: {
        ...caseCommentThreadSelect,
        comments: {
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: caseCommentSelect
        }
      }
    })
    const filtered = threads.filter(thread => canAccessThread(thread, role))
    res.json(filtered)
  } catch (error: any) {
    logger.error('Failed to load comment threads', { error: error.message })
    res.status(500).json({ error: 'Failed to load comment threads' })
  }
})

router.post('/leads/:leadId/comments/threads', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { title, threadType, allowedRoles } = req.body
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const thread = await prisma.caseCommentThread.create({
      data: {
        assessmentId: auth.lead.assessmentId,
        title,
        threadType: threadType || 'general',
        allowedRoles: allowedRoles ? JSON.stringify(allowedRoles) : null,
        createdById: req.user?.id,
        createdByName: req.user ? `${req.user.firstName} ${req.user.lastName}` : null,
        createdByEmail: req.user?.email || null
      },
      select: caseCommentThreadSelect
    })

    res.json(thread)
  } catch (error: any) {
    logger.error('Failed to create comment thread', { error: error.message })
    res.status(500).json({ error: 'Failed to create comment thread' })
  }
})

router.get('/leads/:leadId/comments/threads/:threadId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, threadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const thread = await prisma.caseCommentThread.findUnique({
      where: { id: threadId },
      select: {
        ...caseCommentThreadSelect,
        comments: {
          orderBy: { createdAt: 'asc' },
          select: caseCommentSelect
        }
      }
    })

    if (!thread || thread.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Thread not found' })
    }

    const role = getUserRole(req.user?.email)
    if (!canAccessThread(thread, role)) {
      return res.status(403).json({ error: 'Not authorized to access this thread' })
    }

    res.json(thread)
  } catch (error: any) {
    logger.error('Failed to load comment thread', { error: error.message })
    res.status(500).json({ error: 'Failed to load comment thread' })
  }
})

router.post('/leads/:leadId/comments/threads/:threadId/comments', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, threadId } = req.params
    const { message } = req.body
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const thread = await prisma.caseCommentThread.findUnique({
      where: { id: threadId },
      select: caseCommentThreadAccessSelect
    })

    if (!thread || thread.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Thread not found' })
    }

    const role = getUserRole(req.user?.email)
    if (!canAccessThread(thread, role)) {
      return res.status(403).json({ error: 'Not authorized to access this thread' })
    }

    const mentions = extractMentions(message || '')
    const comment = await prisma.caseComment.create({
      data: {
        threadId,
        message,
        mentions: mentions.length ? JSON.stringify(mentions) : null,
        authorId: req.user?.id,
        authorName: req.user ? `${req.user.firstName} ${req.user.lastName}` : null,
        authorEmail: req.user?.email || null
      },
      select: caseCommentSelect
    })

    const recent = await prisma.caseComment.findMany({
      where: { threadId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { message: true }
    })
    const summary = summarizeComments(recent)
    await prisma.caseCommentThread.update({
      where: { id: threadId },
      data: {
        summary,
        lastCommentAt: new Date()
      }
    })

    // Notify @mentioned firm members in-app (shows in their notification bell).
    // Only email-form mentions (@name@firm.com) are resolvable to a user.
    if (mentions.length) {
      const authorId = req.user?.id
      const authorName = req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() : 'A colleague'
      const snippet = (message || '').slice(0, 140)
      void (async () => {
        try {
          const emails = Array.from(
            new Set(
              mentions
                .map((t) => t.replace(/^@/, '').toLowerCase())
                .filter((t) => t.includes('@')),
            ),
          )
          if (!emails.length) return
          const users = await prisma.user.findMany({
            where: { email: { in: emails } },
            select: { id: true, email: true },
          })
          const link = `/attorney-dashboard/lead/${leadId}/overview`
          for (const u of users) {
            if (u.id === authorId) continue
            await createNotificationEvent({
              userId: u.id,
              role: 'attorney',
              channel: 'in_app',
              eventType: 'attorney.mention',
              subject: `${authorName || 'A colleague'} mentioned you in a case discussion`,
              body: snippet,
              recipient: u.email || undefined,
              payload: { link, leadId },
            })
          }
        } catch (err) {
          logger.warn('Failed to notify mentioned members', { error: (err as Error).message })
        }
      })()
    }

    res.json(comment)
  } catch (error: any) {
    logger.error('Failed to create comment', { error: error.message })
    res.status(500).json({ error: 'Failed to create comment' })
  }
})

router.post('/leads/:leadId/comments/threads/:threadId/summary', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, threadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'any' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const thread = await prisma.caseCommentThread.findUnique({
      where: { id: threadId },
      select: caseCommentThreadAccessSelect
    })

    if (!thread || thread.assessmentId !== auth.lead.assessmentId) {
      return res.status(404).json({ error: 'Thread not found' })
    }

    const role = getUserRole(req.user?.email)
    if (!canAccessThread(thread, role)) {
      return res.status(403).json({ error: 'Not authorized to access this thread' })
    }

    const recent = await prisma.caseComment.findMany({
      where: { threadId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { message: true }
    })
    const summary = summarizeComments(recent)
    const updated = await prisma.caseCommentThread.update({
      where: { id: threadId },
      data: {
        summary,
        lastCommentAt: new Date()
      },
      select: caseCommentThreadSelect
    })

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to update thread summary', { error: error.message })
    res.status(500).json({ error: 'Failed to update thread summary' })
  }
})

// Billing & payments
router.get('/leads/:leadId/invoices', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const records = await prisma.billingInvoice.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: billingInvoiceSelect
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load invoices', { error: error.message })
    res.status(500).json({ error: 'Failed to load invoices' })
  }
})

router.post('/leads/:leadId/invoices', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { invoiceNumber, amount, status, dueDate, paidAt, notes } = req.body

    if (!amount) {
      return res.status(400).json({ error: 'amount is required' })
    }

    const record = await prisma.billingInvoice.create({
      data: {
        assessmentId: lead.assessmentId,
        invoiceNumber: invoiceNumber || null,
        amount: Number(amount),
        status: status || 'open',
        dueDate: dueDate ? new Date(dueDate) : null,
        paidAt: paidAt ? new Date(paidAt) : null,
        notes: notes || null
      },
      select: billingInvoiceSelect
    })
    await createInvoiceReminder(lead.assessmentId, record)
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to create invoice' })
  }
})

router.patch('/leads/:leadId/invoices/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { invoiceNumber, amount, status, dueDate, paidAt, notes } = req.body

    const record = await prisma.billingInvoice.update({
      where: { id },
      data: {
        ...(invoiceNumber !== undefined ? { invoiceNumber } : {}),
        ...(amount !== undefined ? { amount: amount ? Number(amount) : 0 } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {}),
        ...(paidAt !== undefined ? { paidAt: paidAt ? new Date(paidAt) : null } : {}),
        ...(notes !== undefined ? { notes } : {})
      },
      select: billingInvoiceSelect
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to update invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to update invoice' })
  }
})

router.get('/leads/:leadId/invoices/:id/docx', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const invoice = await prisma.billingInvoice.findUnique({
      where: { id },
      select: billingInvoiceSelect
    })
    if (!invoice || invoice.assessmentId !== lead.assessmentId) {
      return res.status(404).json({ error: 'Invoice not found' })
    }

    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              children: [new TextRun({ text: 'Invoice', bold: true, size: 28 })]
            }),
            new Paragraph(`Invoice #: ${invoice.invoiceNumber || 'N/A'}`),
            new Paragraph(`Amount: $${invoice.amount}`),
            new Paragraph(`Status: ${invoice.status}`),
            new Paragraph(`Due Date: ${invoice.dueDate ? invoice.dueDate.toDateString() : 'N/A'}`),
            new Paragraph(`Notes: ${invoice.notes || ''}`)
          ]
        }
      ]
    })

    const buffer = await Packer.toBuffer(doc)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    res.setHeader('Content-Disposition', `attachment; filename=invoice-${invoice.id}.docx`)
    res.send(buffer)
  } catch (error: any) {
    logger.error('Failed to download invoice docx', { error: error.message })
    res.status(500).json({ error: 'Failed to download invoice docx' })
  }
})

router.get('/leads/:leadId/invoices/:id/pdf', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const invoice = await prisma.billingInvoice.findUnique({
      where: { id },
      select: billingInvoiceSelect
    })
    if (!invoice || invoice.assessmentId !== lead.assessmentId) {
      return res.status(404).json({ error: 'Invoice not found' })
    }

    const doc = new PDFDocument({ margin: 50 })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename=invoice-${invoice.id}.pdf`)
    doc.pipe(res)

    doc.fontSize(20).text('Invoice', { underline: true })
    doc.moveDown()
    doc.fontSize(12).text(`Invoice #: ${invoice.invoiceNumber || 'N/A'}`)
    doc.text(`Amount: $${invoice.amount}`)
    doc.text(`Status: ${invoice.status}`)
    doc.text(`Due Date: ${invoice.dueDate ? invoice.dueDate.toDateString() : 'N/A'}`)
    if (invoice.notes) {
      doc.moveDown()
      doc.text(`Notes: ${invoice.notes}`)
    }
    doc.end()
  } catch (error: any) {
    logger.error('Failed to download invoice pdf', { error: error.message })
    res.status(500).json({ error: 'Failed to download invoice pdf' })
  }
})

router.delete('/leads/:leadId/invoices/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.billingInvoice.deleteMany({ where: { id, assessmentId: auth.lead.assessmentId } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to delete invoice' })
  }
})

router.get('/leads/:leadId/payments', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const records = await prisma.billingPayment.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { receivedAt: 'desc' },
      select: billingPaymentSelect
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load payments', { error: error.message })
    res.status(500).json({ error: 'Failed to load payments' })
  }
})

router.post('/leads/:leadId/payments', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { amount, method, receivedAt, reference, notes } = req.body

    if (!amount) {
      return res.status(400).json({ error: 'amount is required' })
    }

    const record = await prisma.billingPayment.create({
      data: {
        assessmentId: lead.assessmentId,
        amount: Number(amount),
        method: method || null,
        receivedAt: receivedAt ? new Date(receivedAt) : new Date(),
        reference: reference || null,
        notes: notes || null
      },
      select: billingPaymentSelect
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create payment', { error: error.message })
    res.status(500).json({ error: 'Failed to create payment' })
  }
})

router.get('/leads/:leadId/payments/:id/receipt/pdf', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const payment = await prisma.billingPayment.findUnique({
      where: { id },
      select: billingPaymentSelect
    })
    if (!payment || payment.assessmentId !== lead.assessmentId) {
      return res.status(404).json({ error: 'Payment not found' })
    }

    const doc = new PDFDocument({ margin: 50 })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename=receipt-${payment.id}.pdf`)
    doc.pipe(res)

    doc.fontSize(20).text('Payment Receipt', { underline: true })
    doc.moveDown()
    doc.fontSize(12).text(`Payment ID: ${payment.id}`)
    doc.text(`Amount: $${payment.amount}`)
    doc.text(`Method: ${payment.method || 'N/A'}`)
    doc.text(`Received At: ${payment.receivedAt.toDateString()}`)
    if (payment.reference) doc.text(`Reference: ${payment.reference}`)
    if (payment.notes) {
      doc.moveDown()
      doc.text(`Notes: ${payment.notes}`)
    }
    doc.end()
  } catch (error: any) {
    logger.error('Failed to download payment receipt', { error: error.message })
    res.status(500).json({ error: 'Failed to download payment receipt' })
  }
})

router.delete('/leads/:leadId/payments/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.billingPayment.deleteMany({ where: { id, assessmentId: auth.lead.assessmentId } })
    if (removed.count === 0) return res.status(404).json({ error: 'Payment not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete payment', { error: error.message })
    res.status(500).json({ error: 'Failed to delete payment' })
  }
})

// Case health score
router.get('/leads/:leadId/health', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const computed = await computeCaseHealth(leadId, lead.assessmentId, lead.assignedAttorneyId || attorney?.id)
    const latestSnapshot = await prisma.caseHealthSnapshot.findFirst({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' }
    })
    const snapshots = await prisma.caseHealthSnapshot.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      take: 10
    })
    res.json({ ...computed, latestSnapshot, snapshots })
  } catch (error: any) {
    logger.error('Failed to load case health score', { error: error.message })
    res.status(500).json({ error: 'Failed to load case health score' })
  }
})

router.post('/leads/:leadId/health', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'manage' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const computed = await computeCaseHealth(leadId, lead.assessmentId, lead.assignedAttorneyId || attorney?.id)
    const snapshot = await prisma.caseHealthSnapshot.create({
      data: {
        assessmentId: lead.assessmentId,
        score: computed.score,
        level: computed.level,
        factors: JSON.stringify({
          factors: computed.factors,
          alerts: computed.alerts,
          components: computed.components
        })
      }
    })
    if (computed.alerts?.length) {
      await scheduleHealthAlerts(lead.assessmentId, computed.alerts)
    }
    res.json({ ...computed, snapshot })
  } catch (error: any) {
    logger.error('Failed to save case health score', { error: error.message })
    res.status(500).json({ error: 'Failed to save case health score' })
  }
})

// Reminder templates
router.get('/templates/reminders', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const templates = await prisma.reminderTemplate.findMany({
      where: { attorneyId: attorney.id },
      orderBy: { createdAt: 'desc' }
    })
    res.json(templates)
  } catch (error: any) {
    logger.error('Failed to load reminder templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load reminder templates' })
  }
})

router.post('/templates/reminders', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const { name, channel, offsetDays, message } = req.body
    if (!name || !message) {
      return res.status(400).json({ error: 'name and message are required' })
    }
    const template = await prisma.reminderTemplate.create({
      data: {
        attorneyId: attorney.id,
        name,
        channel: channel || 'email',
        offsetDays: offsetDays ? Number(offsetDays) : 3,
        message
      }
    })
    res.json(template)
  } catch (error: any) {
    logger.error('Failed to create reminder template', { error: error.message })
    res.status(500).json({ error: 'Failed to create reminder template' })
  }
})

router.patch('/templates/reminders/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const { name, channel, offsetDays, message } = req.body
    const template = await prisma.reminderTemplate.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(channel !== undefined ? { channel } : {}),
        ...(offsetDays !== undefined ? { offsetDays: Number(offsetDays) } : {}),
        ...(message !== undefined ? { message } : {})
      }
    })
    res.json(template)
  } catch (error: any) {
    logger.error('Failed to update reminder template', { error: error.message })
    res.status(500).json({ error: 'Failed to update reminder template' })
  }
})

router.delete('/templates/reminders/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const removed = await prisma.reminderTemplate.deleteMany({ where: { id, attorneyId: attorney.id } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete reminder template', { error: error.message })
    res.status(500).json({ error: 'Failed to delete reminder template' })
  }
})

// Case reminders
router.get('/leads/:leadId/reminders', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const reminders = await prisma.caseReminder.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { dueAt: 'asc' }
    })
    res.json(reminders)
  } catch (error: any) {
    logger.error('Failed to load case reminders', { error: error.message })
    res.status(500).json({ error: 'Failed to load case reminders' })
  }
})

router.post('/leads/:leadId/reminders', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { templateId, channel, message, dueAt, offsetDays } = req.body

    let reminderMessage = message
    let reminderChannel = channel
    let reminderDueAt = dueAt ? new Date(dueAt) : null

    if (templateId) {
      const template = await prisma.reminderTemplate.findUnique({ where: { id: templateId } })
      if (template) {
        reminderMessage = reminderMessage || template.message
        reminderChannel = reminderChannel || template.channel
        if (!reminderDueAt) {
          const next = new Date()
          next.setDate(next.getDate() + (offsetDays ? Number(offsetDays) : template.offsetDays))
          reminderDueAt = next
        }
      }
    }

    if (!reminderMessage || !reminderChannel || !reminderDueAt) {
      return res.status(400).json({ error: 'message, channel, and dueAt are required' })
    }

    const reminder = await prisma.caseReminder.create({
      data: {
        assessmentId: lead.assessmentId,
        templateId: templateId || null,
        channel: reminderChannel,
        message: reminderMessage,
        dueAt: reminderDueAt,
        status: 'scheduled'
      }
    })
    res.json(reminder)
  } catch (error: any) {
    logger.error('Failed to create case reminder', { error: error.message })
    res.status(500).json({ error: 'Failed to create case reminder' })
  }
})

router.patch('/leads/:leadId/reminders/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const existingReminder = await prisma.caseReminder.findUnique({ where: { id } })
    if (!existingReminder) {
      return res.status(404).json({ error: 'Reminder not found' })
    }
    const { channel, message, dueAt, status } = req.body
    const reminder = await prisma.caseReminder.update({
      where: { id },
      data: {
        ...(channel !== undefined ? { channel } : {}),
        ...(message !== undefined ? { message } : {}),
        ...(dueAt !== undefined ? { dueAt: new Date(dueAt) } : {}),
        ...(status !== undefined ? { status } : {})
      }
    })
    if (isReadinessAutomationMessage(existingReminder.message || reminder.message)) {
      const nextStatus = typeof status === 'string' ? status : reminder.status
      const action =
        nextStatus === 'dismissed'
          ? 'automation_feed_dismissed'
          : dueAt !== undefined
            ? 'automation_feed_snoozed'
            : 'automation_feed_updated'
      await writeAutomationAudit({
        userId: req.user?.id || null,
        attorneyId: auth.attorney.id,
        action,
        entityType: 'automation_feed',
        entityId: reminder.id,
        metadata: {
          leadId,
          assessmentId: reminder.assessmentId,
          previousDueAt: existingReminder.dueAt,
          nextDueAt: reminder.dueAt,
          previousStatus: existingReminder.status,
          nextStatus,
        },
      })
    }
    res.json(reminder)
  } catch (error: any) {
    logger.error('Failed to update case reminder', { error: error.message })
    res.status(500).json({ error: 'Failed to update case reminder' })
  }
})

router.delete('/leads/:leadId/reminders/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.caseReminder.deleteMany({ where: { id, assessmentId: auth.lead.assessmentId } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete case reminder', { error: error.message })
    res.status(500).json({ error: 'Failed to delete case reminder' })
  }
})

router.post('/leads/:leadId/reminders/process', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const now = new Date()

    const dueReminders = await prisma.caseReminder.findMany({
      where: {
        assessmentId: lead.assessmentId,
        status: 'scheduled',
        dueAt: { lte: now }
      },
      orderBy: { dueAt: 'asc' }
    })

    const updated: any[] = []
    for (const reminder of dueReminders) {
      const record = await prisma.caseReminder.update({
        where: { id: reminder.id },
        data: {
          status: 'sent',
          deliveryStatus: 'delivered',
          attempts: reminder.attempts + 1,
          sentAt: now,
          lastAttemptAt: now
        }
      })
      if (isReadinessAutomationMessage(record.message)) {
        await writeAutomationAudit({
          userId: req.user?.id || null,
          attorneyId: auth.attorney.id,
          action: 'automation_feed_sent',
          entityType: 'automation_feed',
          entityId: record.id,
          metadata: {
            leadId,
            assessmentId: record.assessmentId,
            sentAt: now,
          },
        })
      }
      updated.push(record)
    }

    res.json({ processed: updated.length, reminders: updated })
  } catch (error: any) {
    logger.error('Failed to process reminders', { error: error.message })
    res.status(500).json({ error: 'Failed to process reminders' })
  }
})

// Health escalation rules
router.get('/health-rules', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const rules = await prisma.healthEscalationRule.findMany({
      where: { attorneyId: attorney.id },
      orderBy: { threshold: 'asc' }
    })
    res.json(rules)
  } catch (error: any) {
    logger.error('Failed to load health rules', { error: error.message })
    res.status(500).json({ error: 'Failed to load health rules' })
  }
})

router.post('/health-rules', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const { threshold, action } = req.body
    if (threshold === undefined || !action) {
      return res.status(400).json({ error: 'threshold and action are required' })
    }
    const rule = await prisma.healthEscalationRule.create({
      data: {
        attorneyId: attorney.id,
        threshold: Number(threshold),
        action
      }
    })
    res.json(rule)
  } catch (error: any) {
    logger.error('Failed to create health rule', { error: error.message })
    res.status(500).json({ error: 'Failed to create health rule' })
  }
})

router.delete('/health-rules/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const removed = await prisma.healthEscalationRule.deleteMany({ where: { id, attorneyId: attorney.id } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete health rule', { error: error.message })
    res.status(500).json({ error: 'Failed to delete health rule' })
  }
})

// Negotiation cadence templates
router.get('/templates/negotiation-cadence', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const templates = await prisma.negotiationCadenceTemplate.findMany({
      where: { attorneyId: attorney.id },
      include: { steps: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { createdAt: 'desc' }
    })
    res.json(templates)
  } catch (error: any) {
    logger.error('Failed to load negotiation cadence templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load negotiation cadence templates' })
  }
})

router.post('/templates/negotiation-cadence', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const { name, triggerEventType, steps } = req.body
    if (!name || !triggerEventType || !Array.isArray(steps) || steps.length === 0) {
      return res.status(400).json({ error: 'name, triggerEventType, and steps are required' })
    }

    const template = await prisma.negotiationCadenceTemplate.create({
      data: {
        attorneyId: attorney.id,
        name,
        triggerEventType,
        steps: {
          create: steps.map((step: any, index: number) => ({
            offsetDays: Number(step.offsetDays) || 0,
            channel: step.channel || 'email',
            message: step.message || '',
            sortOrder: step.sortOrder ?? index
          }))
        }
      },
      include: { steps: true }
    })
    res.json(template)
  } catch (error: any) {
    logger.error('Failed to create negotiation cadence template', { error: error.message })
    res.status(500).json({ error: 'Failed to create negotiation cadence template' })
  }
})

router.delete('/templates/negotiation-cadence/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const removed = await prisma.negotiationCadenceTemplate.deleteMany({ where: { id, attorneyId: attorney.id } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete negotiation cadence template', { error: error.message })
    res.status(500).json({ error: 'Failed to delete negotiation cadence template' })
  }
})

// Task SLA templates
router.get('/templates/task-sla', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const templates = await prisma.taskSlaTemplate.findMany({
      where: { attorneyId: attorney.id },
      include: { steps: { orderBy: { offsetDays: 'asc' } } },
      orderBy: { createdAt: 'desc' }
    })
    res.json(templates)
  } catch (error: any) {
    logger.error('Failed to load task SLA templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load task SLA templates' })
  }
})

router.post('/templates/task-sla', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const { name, triggerStatus, steps } = req.body
    if (!name || !triggerStatus || !Array.isArray(steps) || steps.length === 0) {
      return res.status(400).json({ error: 'name, triggerStatus, and steps are required' })
    }
    const template = await prisma.taskSlaTemplate.create({
      data: {
        attorneyId: attorney.id,
        name,
        triggerStatus,
        steps: {
          create: steps.map((step: any) => ({
            title: step.title || 'Follow up',
            offsetDays: Number(step.offsetDays) || 0,
            priority: step.priority || 'medium'
          }))
        }
      },
      include: { steps: true }
    })
    res.json(template)
  } catch (error: any) {
    logger.error('Failed to create task SLA template', { error: error.message })
    res.status(500).json({ error: 'Failed to create task SLA template' })
  }
})

router.delete('/templates/task-sla/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }
    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email } })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }
    const removed = await prisma.taskSlaTemplate.deleteMany({ where: { id, attorneyId: attorney.id } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete task SLA template', { error: error.message })
    res.status(500).json({ error: 'Failed to delete task SLA template' })
  }
})

// Workflow templates by case type
router.get('/templates/workflows', authMiddleware, async (req: any, res) => {
  try {
    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email }
    })
    if (!attorney) {
      return res.status(404).json({ error: 'Attorney not found' })
    }
    const templates = await prisma.caseWorkflowTemplate.findMany({
      where: { attorneyId: attorney.id },
      include: { steps: true },
      orderBy: { createdAt: 'desc' }
    })
    res.json(templates)
  } catch (error: any) {
    logger.error('Failed to load workflow templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load workflow templates' })
  }
})

router.post('/templates/workflows', authMiddleware, async (req: any, res) => {
  try {
    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email }
    })
    if (!attorney) {
      return res.status(404).json({ error: 'Attorney not found' })
    }
    const { name, caseType, description, steps } = req.body
    if (!name || !caseType || !Array.isArray(steps)) {
      return res.status(400).json({ error: 'name, caseType, and steps are required' })
    }

    const template = await prisma.caseWorkflowTemplate.create({
      data: {
        attorneyId: attorney.id,
        name,
        caseType,
        description: description || null,
        steps: {
          create: steps.map((step: any, idx: number) => ({
            title: step.title,
            offsetDays: Number(step.offsetDays || 0),
            priority: step.priority || 'medium',
            taskType: step.taskType || 'general',
            milestoneType: step.milestoneType || null,
            checkpointType: step.checkpointType || null,
            deadlineType: step.deadlineType || null,
            assignedRole: step.assignedRole || null,
            reminderOffsetDays: Number(step.reminderOffsetDays || 1),
            escalationLevel: step.escalationLevel || 'none'
          }))
        }
      },
      include: { steps: true }
    })
    res.json(template)
  } catch (error: any) {
    logger.error('Failed to create workflow template', { error: error.message })
    res.status(500).json({ error: 'Failed to create workflow template' })
  }
})

router.delete('/templates/workflows/:id', authMiddleware, async (req: any, res) => {
  try {
    const { id } = req.params
    const attorney = req.user?.email ? await prisma.attorney.findFirst({ where: { email: req.user.email }, select: { id: true } }) : null
    if (!attorney) return res.status(403).json({ error: 'Attorney profile not found' })
    const removed = await prisma.caseWorkflowTemplate.deleteMany({ where: { id, attorneyId: attorney.id } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete workflow template', { error: error.message })
    res.status(500).json({ error: 'Failed to delete workflow template' })
  }
})

router.post('/leads/:leadId/workflows/:templateId/apply', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, templateId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { baseDate } = req.body
    const base = baseDate ? new Date(baseDate) : new Date()

    const template = await prisma.caseWorkflowTemplate.findUnique({
      where: { id: templateId },
      include: { steps: true }
    })
    if (!template) {
      return res.status(404).json({ error: 'Template not found' })
    }

    const created = []
    for (const step of template.steps) {
      const dueDate = addDays(base, step.offsetDays)
      const reminderAt = addDays(dueDate, -Number(step.reminderOffsetDays || 1))
      const task = await prisma.caseTask.create({
        data: {
          assessmentId: lead.assessmentId,
          title: step.title,
          dueDate,
          reminderAt,
          priority: step.priority || 'medium',
          status: 'open',
          taskType: step.taskType || 'general',
          milestoneType: step.milestoneType || null,
          checkpointType: step.checkpointType || null,
          deadlineType: step.deadlineType || null,
          assignedRole: step.assignedRole || null,
          escalationLevel: step.escalationLevel || 'none',
          sourceTemplateId: template.id,
          sourceTemplateStepId: step.id
        }
      })
      await scheduleTaskReminder(lead.assessmentId, {
        title: task.title,
        dueDate: task.dueDate,
        reminderAt: task.reminderAt
      })
      created.push(task)
    }
    res.json({ createdCount: created.length, tasks: created })
  } catch (error: any) {
    logger.error('Failed to apply workflow template', { error: error.message })
    res.status(500).json({ error: 'Failed to apply workflow template' })
  }
})

// Recurring invoices
router.get('/leads/:leadId/recurring-invoices', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const records = await prisma.recurringInvoice.findMany({
      where: { assessmentId: lead.assessmentId },
      orderBy: { createdAt: 'desc' }
    })
    res.json(records)
  } catch (error: any) {
    logger.error('Failed to load recurring invoices', { error: error.message })
    res.status(500).json({ error: 'Failed to load recurring invoices' })
  }
})

router.post('/leads/:leadId/recurring-invoices', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const { amount, intervalDays, nextRunAt, notes } = req.body
    if (!amount) {
      return res.status(400).json({ error: 'amount is required' })
    }
    const record = await prisma.recurringInvoice.create({
      data: {
        assessmentId: lead.assessmentId,
        amount: Number(amount),
        intervalDays: intervalDays ? Number(intervalDays) : 30,
        nextRunAt: nextRunAt ? new Date(nextRunAt) : addDays(new Date(), 30),
        notes: notes || null
      }
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to create recurring invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to create recurring invoice' })
  }
})

router.patch('/leads/:leadId/recurring-invoices/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { amount, intervalDays, nextRunAt, status, notes } = req.body
    const record = await prisma.recurringInvoice.update({
      where: { id },
      data: {
        ...(amount !== undefined ? { amount: Number(amount) } : {}),
        ...(intervalDays !== undefined ? { intervalDays: Number(intervalDays) } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt: new Date(nextRunAt) } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(notes !== undefined ? { notes } : {})
      }
    })
    res.json(record)
  } catch (error: any) {
    logger.error('Failed to update recurring invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to update recurring invoice' })
  }
})

router.delete('/leads/:leadId/recurring-invoices/:id', authMiddleware, async (req: any, res) => {
  try {
    const { leadId, id } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const removed = await prisma.recurringInvoice.deleteMany({ where: { id, assessmentId: auth.lead.assessmentId } })
    if (removed.count === 0) return res.status(404).json({ error: 'Not found' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to delete recurring invoice', { error: error.message })
    res.status(500).json({ error: 'Failed to delete recurring invoice' })
  }
})

router.post('/leads/:leadId/recurring-invoices/process', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId, { staffCan: 'billing' })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const now = new Date()
    const records = await prisma.recurringInvoice.findMany({
      where: {
        assessmentId: lead.assessmentId,
        status: 'active',
        nextRunAt: { lte: now }
      }
    })

    const created: any[] = []
    for (const recurring of records) {
      const invoice = await prisma.billingInvoice.create({
        data: {
          assessmentId: lead.assessmentId,
          amount: recurring.amount,
          status: 'open',
          dueDate: addDays(now, recurring.intervalDays)
        }
      })
      await createInvoiceReminder(lead.assessmentId, invoice)
      await prisma.recurringInvoice.update({
        where: { id: recurring.id },
        data: {
          lastRunAt: now,
          nextRunAt: addDays(now, recurring.intervalDays)
        }
      })
      created.push(invoice)
    }

    res.json({ created: created.length, invoices: created })
  } catch (error: any) {
    logger.error('Failed to process recurring invoices', { error: error.message })
    res.status(500).json({ error: 'Failed to process recurring invoices' })
  }
})

// Decision intelligence & memory
router.get('/leads/:leadId/decision-intelligence', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const [evidenceCount, profile] = await Promise.all([
      prisma.evidenceFile.count({
        where: { assessmentId: lead.assessmentId, ...SUPPORTING_EVIDENCE_WHERE }
      }),
      prisma.attorneyDecisionProfile.findUnique({
        where: { attorneyId: attorney.id },
        select: attorneyDecisionProfileSelect
      })
    ])
    const recommendation = buildDecisionRecommendation(lead, evidenceCount, profile || undefined)

    const [memory, firmHistory, attorneyHistory] = await Promise.all([
      prisma.decisionMemory.upsert({
        where: { leadId },
        create: {
          leadId,
          assessmentId: lead.assessmentId,
          attorneyId: attorney.id,
          lawFirmId: attorney.lawFirmId || null,
          ...recommendation
        },
        update: {
          ...recommendation
        },
        select: decisionMemorySelect
      }),
      attorney.lawFirmId
        ? prisma.decisionMemory.findMany({
            where: { lawFirmId: attorney.lawFirmId, outcomeStatus: { not: null } },
            orderBy: { outcomeAt: 'desc' },
            take: 50,
            select: {
              attorneyDecision: true,
              outcomeStatus: true,
              attorneyRationale: true
            }
          })
        : Promise.resolve([]),
      prisma.decisionMemory.findMany({
        where: { attorneyId: attorney.id, outcomeStatus: { not: null } },
        orderBy: { outcomeAt: 'desc' },
        take: 50,
        select: {
          attorneyDecision: true,
          outcomeStatus: true
        }
      })
    ])

    const firmPatterns = firmHistory.length ? buildFirmPatterns(firmHistory) : null
    const recentWin = firmHistory.find(item => item.outcomeStatus && ['retained', 'settled', 'won'].includes(item.outcomeStatus))
    const lastWorked = recentWin
      ? {
          outcomeStatus: recentWin.outcomeStatus,
          attorneyDecision: recentWin.attorneyDecision,
          rationale: recentWin.attorneyRationale
        }
      : null
    const attorneyPatterns = buildAttorneyPatterns(attorneyHistory)

    res.json({
      recommendation,
      attorneyProfile: profile,
      attorneyPatterns,
      memory,
      firmPatterns,
      lastWorked
    })
  } catch (error: any) {
    logger.error('Failed to load decision intelligence', { error: error.message })
    res.status(500).json({ error: 'Failed to load decision intelligence' })
  }
})

router.get('/attorney/decision-profile', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email },
      select: attorneyIdentitySelect
    })

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const profile = await prisma.attorneyDecisionProfile.findUnique({
      where: { attorneyId: attorney.id },
      select: attorneyDecisionProfileSelect
    })

    res.json(profile)
  } catch (error: any) {
    logger.error('Failed to load attorney decision profile', { error: error.message })
    res.status(500).json({ error: 'Failed to load attorney decision profile' })
  }
})

router.post('/attorney/decision-profile', authMiddleware, async (req: any, res) => {
  try {
    const { negotiationStyle, riskTolerance, preferences } = req.body

    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email },
      select: attorneyIdentitySelect
    })

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const profile = await prisma.attorneyDecisionProfile.upsert({
      where: { attorneyId: attorney.id },
      create: {
        attorneyId: attorney.id,
        lawFirmId: attorney.lawFirmId || null,
        negotiationStyle: negotiationStyle || null,
        riskTolerance: riskTolerance || null,
        preferences: preferences ? JSON.stringify(preferences) : null
      },
      update: {
        negotiationStyle: negotiationStyle || null,
        riskTolerance: riskTolerance || null,
        preferences: preferences ? JSON.stringify(preferences) : null,
        lawFirmId: attorney.lawFirmId || null
      },
      select: attorneyDecisionProfileSelect
    })

    res.json(profile)
  } catch (error: any) {
    logger.error('Failed to save attorney decision profile', { error: error.message })
    res.status(500).json({ error: 'Failed to save attorney decision profile' })
  }
})

router.get('/attorney/decision-benchmark', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email },
      select: attorneyIdentitySelect
    })

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const [attorneyHistory, firmHistory] = await Promise.all([
      prisma.decisionMemory.findMany({
        where: { attorneyId: attorney.id, outcomeStatus: { not: null } },
        orderBy: { outcomeAt: 'desc' },
        take: 100,
        select: attorneyDecisionBenchmarkHistorySelect
      }),
      attorney.lawFirmId
        ? prisma.decisionMemory.findMany({
            where: { lawFirmId: attorney.lawFirmId, outcomeStatus: { not: null } },
            orderBy: { outcomeAt: 'desc' },
            take: 200,
            select: firmDecisionBenchmarkHistorySelect
          })
        : Promise.resolve([])
    ])

    res.json({
      attorney: buildAttorneyPatterns(attorneyHistory),
      firm: firmHistory.length ? buildFirmPatterns(firmHistory) : null
    })
  } catch (error: any) {
    logger.error('Failed to load decision benchmarks', { error: error.message })
    res.status(500).json({ error: 'Failed to load decision benchmarks' })
  }
})

router.get('/attorney/decision-summary', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email },
      select: attorneyIdentitySelect
    })

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const [attorneyHistory, firmHistory] = await Promise.all([
      prisma.decisionMemory.findMany({
        where: { attorneyId: attorney.id },
        orderBy: { decisionAt: 'desc' },
        take: 200,
        select: decisionSummaryHistorySelect
      }),
      attorney.lawFirmId
        ? prisma.decisionMemory.findMany({
            where: { lawFirmId: attorney.lawFirmId },
            orderBy: { decisionAt: 'desc' },
            take: 300,
            select: decisionSummaryHistorySelect
          })
        : Promise.resolve([])
    ])

    res.json({
      attorney: buildDecisionSummary(attorneyHistory),
      firm: firmHistory.length ? buildDecisionSummary(firmHistory) : null
    })
  } catch (error: any) {
    logger.error('Failed to load decision summary', { error: error.message })
    res.status(500).json({ error: 'Failed to load decision summary' })
  }
})

router.post('/leads/:leadId/decision-intelligence/override', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { decision, rationale } = req.body
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const [evidenceCount, profile] = await Promise.all([
      prisma.evidenceFile.count({
        where: { assessmentId: lead.assessmentId, ...SUPPORTING_EVIDENCE_WHERE }
      }),
      prisma.attorneyDecisionProfile.findUnique({
        where: { attorneyId: attorney.id },
        select: attorneyDecisionProfileSelect
      })
    ])
    const recommendation = buildDecisionRecommendation(lead, evidenceCount, profile || undefined)
    const override = decision ? decision !== recommendation.recommendedDecision : false

    const memory = await prisma.decisionMemory.upsert({
      where: { leadId },
      create: {
        leadId,
        assessmentId: lead.assessmentId,
        attorneyId: attorney.id,
        lawFirmId: attorney.lawFirmId || null,
        ...recommendation,
        attorneyDecision: decision,
        attorneyRationale: rationale || null,
        override,
        decisionAt: decision ? new Date() : null
      },
      update: {
        ...recommendation,
        attorneyDecision: decision,
        attorneyRationale: rationale || null,
        override,
        decisionAt: decision ? new Date() : null
      },
      select: decisionMemorySelect
    })

    res.json(memory)
  } catch (error: any) {
    logger.error('Failed to save decision override', { error: error.message })
    res.status(500).json({ error: 'Failed to save decision override' })
  }
})

router.patch('/leads/:leadId/decision-intelligence/outcome', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const {
      outcomeStatus,
      outcomeNotes,
      retained,
      settlementAmount,
      wentToTrial,
      attorneySatisfaction,
      attorneySatisfactionNotes,
    } = req.body
    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const normalizedOutcome = String(outcomeStatus || '').toLowerCase()

    // Coerce/validate optional resolution + satisfaction inputs.
    const parsedSettlement =
      settlementAmount === undefined || settlementAmount === null || settlementAmount === ''
        ? undefined
        : Number(settlementAmount)
    if (parsedSettlement !== undefined && (!Number.isFinite(parsedSettlement) || parsedSettlement < 0)) {
      return res.status(400).json({ error: 'settlementAmount must be a non-negative number' })
    }
    const parsedAttorneySatisfaction =
      attorneySatisfaction === undefined || attorneySatisfaction === null || attorneySatisfaction === ''
        ? undefined
        : Number(attorneySatisfaction)
    if (
      parsedAttorneySatisfaction !== undefined &&
      (!Number.isInteger(parsedAttorneySatisfaction) || parsedAttorneySatisfaction < 1 || parsedAttorneySatisfaction > 5)
    ) {
      return res.status(400).json({ error: 'attorneySatisfaction must be an integer from 1 to 5' })
    }

    // Derive retained/trial from the outcome status when not explicitly provided.
    const resolvedRetained =
      typeof retained === 'boolean'
        ? retained
        : ['retained', 'settled', 'won'].includes(normalizedOutcome)
          ? true
          : undefined
    const resolvedWentToTrial =
      typeof wentToTrial === 'boolean'
        ? wentToTrial
        : normalizedOutcome === 'won' || normalizedOutcome === 'verdict'
          ? true
          : undefined

    const outcomeFields = {
      outcomeStatus: outcomeStatus || null,
      outcomeNotes: outcomeNotes || null,
      outcomeAt: outcomeStatus ? new Date() : null,
      ...(resolvedRetained !== undefined ? { retained: resolvedRetained } : {}),
      ...(parsedSettlement !== undefined ? { settlementAmount: parsedSettlement } : {}),
      ...(resolvedWentToTrial !== undefined ? { wentToTrial: resolvedWentToTrial } : {}),
      ...(parsedAttorneySatisfaction !== undefined ? { attorneySatisfaction: parsedAttorneySatisfaction } : {}),
      ...(attorneySatisfactionNotes !== undefined ? { attorneySatisfactionNotes: attorneySatisfactionNotes || null } : {}),
    }

    const memory = await prisma.decisionMemory.upsert({
      where: { leadId },
      create: {
        leadId,
        assessmentId: lead.assessmentId,
        attorneyId: attorney.id,
        lawFirmId: attorney.lawFirmId || null,
        recommendedDecision: 'accept',
        recommendedConfidence: 50,
        ...outcomeFields,
      },
      update: outcomeFields,
      select: decisionMemorySelect
    })

    // When a monetary resolution is reported, mirror it into CaseOutcome so the
    // valuation-calibration dataset learns from the real settlement/verdict.
    if (parsedSettlement !== undefined && parsedSettlement > 0) {
      try {
        await recordCaseOutcome({
          assessmentId: lead.assessmentId,
          outcomeType: resolvedWentToTrial ? 'verdict' : 'settlement',
          grossAmount: parsedSettlement,
          resolvedAt: new Date(),
          source: 'attorney_reported',
          notes: outcomeNotes || null,
        })
      } catch (err: any) {
        logger.warn('Failed to record CaseOutcome from attorney outcome report', {
          error: err?.message,
          leadId,
        })
      }
    }

    if (normalizedOutcome) {
      const leadUpdate: Record<string, unknown> = {}
      if (normalizedOutcome === 'retained' || normalizedOutcome === 'settled' || normalizedOutcome === 'won') {
        leadUpdate.status = 'retained'
        leadUpdate.assignedAttorneyId = lead.assignedAttorneyId || attorney.id
        leadUpdate.convertedAt = new Date()
        leadUpdate.lifecycleState = 'engaged'
        leadUpdate.routingLocked = true
      } else if (normalizedOutcome === 'consulted') {
        leadUpdate.status = 'consulted'
        leadUpdate.lifecycleState = 'consultation_scheduled'
      } else if (normalizedOutcome === 'lost' || normalizedOutcome === 'rejected') {
        leadUpdate.status = 'rejected'
        leadUpdate.lifecycleState = 'closed'
        leadUpdate.routingLocked = false
      }

      if (Object.keys(leadUpdate).length > 0) {
        await prisma.leadSubmission.update({
          where: { id: leadId },
          data: leadUpdate
        })
      }

      const intro = await prisma.introduction.findFirst({
        where: {
          assessmentId: lead.assessmentId,
          attorneyId: attorney.id
        },
        select: { id: true }
      })

      await recordRoutingEvent(lead.assessmentId, intro?.id ?? null, attorney.id, 'feedback_recorded', {
        leadId,
        outcomeStatus: normalizedOutcome
      })

      if (normalizedOutcome === 'retained' || normalizedOutcome === 'settled' || normalizedOutcome === 'won') {
        const revenueProjection = await buildRevenueProjection(lead.assessmentId)
        await recordRoutingEvent(lead.assessmentId, intro?.id ?? null, attorney.id, 'revenue_realized', {
          leadId,
          outcomeStatus: normalizedOutcome,
          ...(revenueProjection || {})
        })
      }

      await calculateAttorneyReputationScore(attorney.id).catch((err: any) => {
        logger.warn('Failed to recalculate attorney reputation after outcome update', { error: err?.message, attorneyId: attorney.id })
      })
    }

    res.json(memory)
  } catch (error: any) {
    logger.error('Failed to update decision outcome', { error: error.message })
    res.status(500).json({ error: 'Failed to update decision outcome' })
  }
})

router.get('/leads/:leadId/command-center', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const summary = await buildCaseCommandCenter({
      assessmentId: auth.lead.assessmentId,
      leadId: auth.lead.id,
    })

    if (auth.attorney || auth.firmMember) recordCaseOpened(leadActivityBase(req, auth, auth.lead.id))

    res.json(summary)
  } catch (error: any) {
    logger.error('Failed to load lead command center', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to load lead command center' })
  }
})

/**
 * Ask the case assistant a free-text question.
 *
 * Answers are grounded in the deterministic command center and fall back to it
 * whenever the model is unavailable. Asking it to draft the demand letter
 * actually drafts one and returns the new letter, which is the one thing here
 * that writes to the case — so that path takes the write-level authorization.
 */
router.post('/leads/:leadId/command-center/copilot', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : ''
    if (!question) {
      return res.status(400).json({ error: 'Question is required' })
    }

    const history = Array.isArray(req.body?.history)
      ? req.body.history
          .filter((t: any) => typeof t?.question === 'string' && typeof t?.answer === 'string')
          .slice(-6)
          .map((t: any) => ({ question: t.question.slice(0, 500), answer: t.answer.slice(0, 1_200) }))
      : []

    const [summary, record] = await Promise.all([
      buildCaseCommandCenter({
        assessmentId: auth.lead.assessmentId,
        leadId: auth.lead.id,
      }),
      buildCaseAssistantContext(auth.lead.assessmentId).catch((err: any) => {
        logger.warn('Case assistant record load failed; answering from the summary', {
          leadId: auth.lead.id,
          error: err?.message,
        })
        return ''
      }),
    ])
    const result = await askCaseAssistant(summary, question, { record, history })

    if (result.action?.type === 'draft_demand') {
      const writeAuth = await getAuthorizedLead(req, req.params.leadId, {
        allowFirmMember: true,
        firmMemberWrite: true,
      })
      const mayDraft = firmAllows(await getRequestMemberAccess(req), [...CASE_ACTION_PERMISSIONS.demand])
      if (writeAuth.error || !mayDraft) {
        return res.json({
          question,
          answer: 'You do not have permission to draft a demand letter on this case.',
          sources: result.sources,
          source: 'deterministic',
        })
      }

      const generated = await withDemandGenerationLock({ assessmentId: auth.lead.assessmentId }, async (lease) => {
        const drafted = await draftDemandForAssessment({
          assessmentId: auth.lead.assessmentId,
          useAi: true,
          guidance: result.action!.guidance,
        })
        if (!drafted) return null
        const actorName = requestActorName(req.user)
        const byAi = drafted.source === 'ai'
        const letter = await lease.persist((tx) => tx.demandLetter.create({
          data: {
            assessmentId: auth.lead.assessmentId,
            targetAmount: drafted.targetAmount,
            recipient: JSON.stringify(drafted.recipient),
            content: drafted.content,
            status: 'DRAFT',
            origin: byAi ? 'ai' : 'attorney',
            contentSource: drafted.source,
            template: drafted.template,
            demandStyleId: drafted.demandStyleId,
            createdById: req.user?.id || null,
            createdByName: byAi ? AI_AUTHOR_NAME : actorName,
            updatedByName: byAi ? AI_AUTHOR_NAME : actorName,
            versions: {
              create: {
                version: 1,
                content: drafted.content,
                source: drafted.source,
                authorName: byAi ? AI_AUTHOR_NAME : actorName,
                authorId: byAi ? null : req.user?.id || null,
              },
            },
          },
          select: demandLetterSelect,
        }))
        return { drafted, letter }
      })
      if (!generated) {
        return res.status(404).json({ error: 'Case not found' })
      }
      const { drafted, letter } = generated

      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: writeAuth.attorney?.id ?? null,
        action: 'demand_letter_drafted',
        entityType: 'demand_letter',
        entityId: letter.id,
        metadata: { leadId: auth.lead.id, source: drafted.source, via: 'assistant' },
      })

      return res.json({
        question,
        answer: `I drafted the demand letter and saved it to this case. Open the Demand tab to read and edit it before it goes out.`,
        sources: result.sources,
        source: drafted.source,
        demandLetter: serializeDemandLetter(letter),
      })
    }

    res.json({
      question,
      answer: result.answer,
      sources: result.sources,
      source: result.source,
    })
  } catch (error: any) {
    if (error instanceof DemandGenerationBusyError || error instanceof DemandLeaseLostError) return res.status(409).json({ error: error.message })
    logger.error('Failed to answer command center copilot', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to answer command center copilot' })
  }
})

// Get single lead (for mobile app)
router.get('/leads/:leadId', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, {
      allowFirmMember: true,
      allowMarketplaceRead: true,
    })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const assessment = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      include: {
        evidenceFiles: { take: 10 },
        predictions: {
          orderBy: { createdAt: 'desc' },
          take: 1
        },
        user: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } }
      }
    })
    const matchingRules = await getMatchingRules()
    const caseFee = getCaseRoutingFee(matchingRules)

    // Backfill: older leads created before the scene feature (or with no image yet)
    // get one generated on first open (non-blocking). Reflect that as "pending".
    let sceneImageStatus = (assessment as any)?.sceneImageStatus ?? null
    if (assessment && !assessment.sceneImageUrl && sceneImageStatus !== 'pending') {
      if (!hasSceneDescription(assessment.facts)) {
        sceneImageStatus = SCENE_NEEDS_DESCRIPTION
      } else if (sceneImageStatus !== 'failed') {
        sceneImageStatus = 'pending'
        void generateSceneImageForAssessment(assessment.id).catch(() => {})
      }
    }

    // Same speakable case number plaintiffs see (CCIQ-XXXXXX), minting lazily for
    // legacy assessments that predate reference codes.
    const referenceCode = assessment
      ? await ensureReferenceCode(assessment.id, assessment.referenceCode)
      : null

    const revealIdentity =
      CONTACT_REVEALED_STATUSES.has(lead.status) &&
      !(await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, caseInHand: true })).error
    const assessmentView = (view: Record<string, any>) => (revealIdentity ? view : deidentifyAssessmentForOffer(view))

    res.json({
      ...lead,
      routingPricing: caseFee
        ? {
            label: caseFee.label,
            priceCents: caseFee.priceCents,
            description: caseFee.description,
          }
        : null,
      statuteOfLimitations: leadStatuteSummary(assessment),
      assessment: assessment
        ? assessmentView({
            id: assessment.id,
            claimType: assessment.claimType,
            venueState: assessment.venueState,
            venueCounty: assessment.venueCounty,
            status: assessment.status,
            // The attorney's caption, or null when the case has never been
            // renamed. Clients resolve the fallback themselves so the raw value
            // is what tells them whether a caption exists.
            caseName: assessment.caseName ?? null,
            referenceCode,
            facts: assessment.facts,
            sceneImageUrl: assessment.sceneImageUrl,
            sceneImageStatus,
            latestPrediction: assessment.predictions?.[0]
              ? {
                  viability: safeJsonParse<any>(assessment.predictions[0].viability, {}),
                  bands: safeJsonParse<any>(assessment.predictions[0].bands, {})
                }
              : null,
            evidenceCount: countSupportingEvidence(assessment.evidenceFiles),
            user: assessment.user,
            userId: assessment.userId
          })
        : null
    })
  } catch (error: any) {
    logger.error('Failed to get lead', { error: error.message })
    res.status(500).json({ error: 'Failed to get lead' })
  }
})

// ---------------------------------------------------------------------------
// Demand letters
//
// Rose drafts, a person edits, and every change is a version. `allowFirmMember`
// with `firmMemberWrite` throughout, because case managers and paralegals do
// most of the demand assembly; that fallback returns no Attorney row, so
// nothing below may assume one.
// ---------------------------------------------------------------------------

/**
 * Tell the plaintiff their demand went to the carrier.
 *
 * Sending the demand advances the case stage, and the stage strip on the
 * plaintiff's dashboard moves with it — but silently, which is how the one
 * milestone they have been waiting months for reached them as no news at all.
 * Both send paths (`/send` and an import marked sent) call this.
 *
 * Best-effort by design: a notification failure must not fail the send, which
 * has already been committed by the time this runs.
 */
async function notifyPlaintiffDemandSent(input: {
  assessmentId: string
  leadId: string
  demandLetterId: string
  attorney: { id?: string; name?: string | null } | null
  sentAt: Date
}) {
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: input.assessmentId },
      select: { userId: true, user: { select: { email: true } } },
    })
    // Guests have no account, and so no bell to write to.
    if (!assessment?.userId) return
    await notifyPlaintiffInApp({
      userId: assessment.userId,
      recipientEmail: assessment.user?.email,
      attorneyId: input.attorney?.id ?? null,
      assessmentId: input.assessmentId,
      eventType: 'demand_sent',
      subject: 'Your demand package was sent',
      body: `${input.attorney?.name || 'Your attorney'} sent the demand package to the insurance carrier. The carrier's response is the next step, and it usually takes a few weeks.`,
      link: '/dashboard',
      payload: {
        leadId: input.leadId,
        demandLetterId: input.demandLetterId,
        sentAt: input.sentAt.toISOString(),
      },
    })
  } catch (error: any) {
    logger.warn('Demand-sent plaintiff notification failed', {
      error: error?.message,
      demandId: input.demandLetterId,
    })
  }
}

const demandLetterSelect = {
  id: true,
  assessmentId: true,
  title: true,
  targetAmount: true,
  recipient: true,
  content: true,
  status: true,
  origin: true,
  contentSource: true,
  reviewStatus: true,
  reviewedByName: true,
  reviewedAt: true,
  createdByName: true,
  updatedByName: true,
  currentVersion: true,
  finalizedAt: true,
  finalizedByName: true,
  importedFilePath: true,
  importedFileName: true,
  importedFileMime: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
  template: true,
  demandStyleId: true,
  approvalChecklist: true,
  approvedDemandAmount: true,
  demandAmountApprovedByName: true,
  demandAmountApprovedAt: true,
  demandAmountRationale: true,
} as const

/** The firm demand template asked for: an id, "default" for the platform package, or undefined for the firm's default. */
function demandStyleChoice(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === '') return undefined
  if (raw === null || raw === 'default') return null
  return typeof raw === 'string' ? raw.slice(0, 64) : undefined
}

function parseDemandRecipient(raw: string | null | undefined) {
  if (!raw) return DEFAULT_DEMAND_RECIPIENT
  try {
    return JSON.parse(raw)
  } catch {
    return DEFAULT_DEMAND_RECIPIENT
  }
}

function serializeDemandLetter(letter: any, versions?: any[]) {
  return {
    id: letter.id,
    assessmentId: letter.assessmentId,
    title: letter.title || null,
    targetAmount: letter.targetAmount,
    recipient: parseDemandRecipient(letter.recipient),
    content: letter.content,
    status: letter.status,
    origin: letter.origin,
    contentSource: letter.contentSource || null,
    reviewStatus: letter.reviewStatus || null,
    reviewedByName: letter.reviewedByName || null,
    reviewedAt: letter.reviewedAt || null,
    createdByName: letter.createdByName || null,
    updatedByName: letter.updatedByName || null,
    currentVersion: letter.currentVersion,
    finalizedAt: letter.finalizedAt || null,
    finalizedByName: letter.finalizedByName || null,
    // Expose only whether an original file exists + its name; the path stays
    // server-side and the bytes are served through the authenticated route.
    hasOriginalFile: !!letter.importedFilePath,
    importedFileName: letter.importedFileName || null,
    sentAt: letter.sentAt || null,
    createdAt: letter.createdAt,
    updatedAt: letter.updatedAt,
    template: letter.template || null,
    demandStyleId: letter.demandStyleId || null,
    approvedDemandAmount: letter.approvedDemandAmount ?? null,
    demandAmountApprovedByName: letter.demandAmountApprovedByName || null,
    demandAmountApprovedAt: letter.demandAmountApprovedAt || null,
    demandAmountRationale: letter.demandAmountRationale || null,
    approvalGate:
      letter.template === SUPER_DEMAND_TEMPLATE
        ? summarizeApprovalGate(letter.approvalChecklist, letter.currentVersion)
        : null,
    ...(versions
      ? {
          versions: versions.map((v: any) => ({
            id: v.id,
            version: v.version,
            source: v.source,
            authorName: v.authorName || null,
            createdAt: v.createdAt,
            content: v.content,
          })),
        }
      : {}),
  }
}

export function requestActorName(reqUser: any): string | null {
  return `${reqUser?.firstName || ''} ${reqUser?.lastName || ''}`.trim() || reqUser?.email || null
}

/** Letters on a case, newest first. Content is included so the editor can open instantly. */
router.get('/leads/:leadId/demand-letters', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const letters = await prisma.demandLetter.findMany({
      where: { assessmentId: auth.lead.assessmentId },
      orderBy: { createdAt: 'desc' },
      select: demandLetterSelect,
    })

    res.json({ letters: letters.map((l) => serializeDemandLetter(l)) })
  } catch (error: any) {
    logger.error('Failed to list demand letters', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to list demand letters' })
  }
})

/** One letter with its full version history. */
router.get('/leads/:leadId/demand-letters/:demandId', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const letter = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: auth.lead.assessmentId },
      select: demandLetterSelect,
    })
    if (!letter) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }

    const versions = await prisma.demandLetterVersion.findMany({
      where: { demandLetterId: letter.id },
      orderBy: { version: 'desc' },
    })

    res.json(serializeDemandLetter(letter, versions))
  } catch (error: any) {
    logger.error('Failed to load demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to load demand letter' })
  }
})

/** The case firm's demand templates, for the picker when drafting a demand. */
router.get('/leads/:leadId/demand-styles', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const lawFirmId = await firmIdForAssessment(auth.lead.assessmentId)
    const styles = lawFirmId ? await listDemandStyles(lawFirmId) : []
    res.json({ styles: styles.map((s) => ({ id: s.id, name: s.name, isDefault: s.isDefault })) })
  } catch (error: any) {
    logger.error('Failed to list demand styles for case', { error: error.message })
    res.status(500).json({ error: 'Failed to load demand templates' })
  }
})

/**
 * Draft a new demand letter for the case.
 *
 * `guidance` is the free-text steer from whoever asked ("lead with the delayed
 * MRI"), which is how the case assistant hands a request down to the drafter.
 */
router.post('/leads/:leadId/demand-letters', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const guidance = typeof req.body?.guidance === 'string' ? req.body.guidance.trim().slice(0, 2000) : null
    const useAi = req.body?.useAi !== false
    const targetAmount = Number.isFinite(Number(req.body?.targetAmount)) ? Number(req.body.targetAmount) : undefined
    const recipient =
      req.body?.recipient && typeof req.body.recipient === 'object'
        ? {
            name: String(req.body.recipient.name || DEFAULT_DEMAND_RECIPIENT.name),
            address: String(req.body.recipient.address || DEFAULT_DEMAND_RECIPIENT.address),
            email: String(req.body.recipient.email || ''),
          }
        : undefined

    const generated = await withDemandGenerationLock({ assessmentId: lead.assessmentId }, async (lease) => {
      const drafted = await draftDemandForAssessment({
        assessmentId: lead.assessmentId,
        useAi,
        targetAmount,
        recipient,
        guidance,
        template: req.body?.template === 'standard' ? 'standard' : 'super',
        demandStyleId: demandStyleChoice(req.body?.demandStyleId),
      })
      if (!drafted) return null

      const actorName = requestActorName(req.user)
      const byAi = drafted.source === 'ai'
      const letter = await lease.persist((tx) => tx.demandLetter.create({
        data: {
          assessmentId: lead.assessmentId,
          title: typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) || null : null,
          targetAmount: drafted.targetAmount,
          recipient: JSON.stringify(drafted.recipient),
          content: drafted.content,
          status: 'DRAFT',
          origin: byAi ? 'ai' : 'attorney',
          contentSource: drafted.source,
          template: drafted.template,
          demandStyleId: drafted.demandStyleId,
          createdById: req.user?.id || null,
          // Rose gets the credit when she wrote the prose, so the case workspace
          // shows AI work as AI work rather than crediting whoever clicked.
          createdByName: byAi ? AI_AUTHOR_NAME : actorName,
          updatedByName: byAi ? AI_AUTHOR_NAME : actorName,
          versions: {
            create: {
              version: 1,
              content: drafted.content,
              source: drafted.source,
              authorName: byAi ? AI_AUTHOR_NAME : actorName,
              authorId: byAi ? null : req.user?.id || null,
            },
          },
        },
        select: demandLetterSelect,
      }))
      return { drafted, letter }
    })
    if (!generated) {
      return res.status(404).json({ error: 'Case not found' })
    }
    const { drafted, letter } = generated

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'demand_letter_drafted',
      entityType: 'demand_letter',
      entityId: letter.id,
      metadata: { leadId: lead.id, source: drafted.source, guidance: guidance || undefined },
    })

    res.status(201).json(serializeDemandLetter(letter))
  } catch (error: any) {
    if (error instanceof DemandGenerationBusyError || error instanceof DemandLeaseLostError) return res.status(409).json({ error: error.message })
    logger.error('Failed to draft demand letter', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to draft demand letter' })
  }
})

/**
 * Import a demand letter authored outside ClearCaseIQ (Word / Google Docs / PDF)
 * or pasted as plain text, so a case has one record of the demand.
 *
 * When a file is uploaded we keep the ORIGINAL as the canonical download (its
 * formatting is preserved exactly) and store extracted plain text in `content`
 * for the record, search, and AI context. Imported letters are attorney-authored
 * so they skip Rose's review gate. Optionally mark it already-sent, which mirrors
 * the /send path and advances the case to DEMAND_SENT.
 *
 * multipart/form-data fields: file? (pdf/docx/txt), content? (pasted text),
 * title?, recipientName?, recipientAddress?, recipientEmail?, targetAmount?,
 * markSent? ("true"), sentAt?.
 */
router.post(
  '/leads/:leadId/demand-letters/import',
  authMiddleware,
  firmGate('demand'),
  (req: any, res, next) => {
    demandImportUpload.single('file')(req, res, (err: any) => {
      if (err) return res.status(400).json({ error: err.message || 'Upload failed' })
      next()
    })
  },
  async (req: any, res) => {
    try {
      const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
      if (auth.error) {
        return res.status(auth.error.status).json({ error: auth.error.message })
      }
      const { lead, attorney } = auth

      let importedFilePath: string | null = null
      let importedFileName: string | null = null
      let importedFileMime: string | null = null
      let content = ''

      if (req.file) {
        const fileName = req.file.originalname || 'demand-letter'
        const fileMime = req.file.mimetype || 'application/octet-stream'
        importedFileName = fileName
        importedFileMime = fileMime
        // extractDemandText throws a caller-friendly message for unsupported files.
        content = await extractDemandText(req.file.buffer, fileMime, fileName)
        if (!content.trim()) {
          return res.status(400).json({
            error: 'That file had no readable text (it may be a scan). Paste the text instead, or upload a text-based PDF/.docx.',
          })
        }
      } else if (typeof req.body?.content === 'string' && req.body.content.trim()) {
        content = req.body.content
      } else {
        return res.status(400).json({ error: 'Upload a file or paste the letter text to import.' })
      }
      content = content.slice(0, 500_000)

      // `uploads/` is the only directory the container user can write and the
      // only one on a persistent volume. The static mount refuses
      // `demand-imports/` (see uploads-access), so the original stays reachable
      // only through the authenticated /original route.
      if (req.file) {
        const dir = path.join(process.cwd(), 'uploads', 'demand-imports')
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
        const safeName = (importedFileName || 'demand').replace(/[^\w.\-]+/g, '_')
        const stored = `${uuidv4()}-${safeName}`
        const abs = path.join(dir, stored)
        fs.writeFileSync(abs, req.file.buffer)
        await persistUpload(abs)
        importedFilePath = path.posix.join('uploads', 'demand-imports', stored)
      }

      const recipient = {
        name: String(req.body?.recipientName || DEFAULT_DEMAND_RECIPIENT.name).slice(0, 200),
        address: String(req.body?.recipientAddress || DEFAULT_DEMAND_RECIPIENT.address).slice(0, 500),
        email: String(req.body?.recipientEmail || '').slice(0, 200),
      }
      const targetAmount = Number.isFinite(Number(req.body?.targetAmount))
        ? Math.max(0, Number(req.body.targetAmount))
        : 0
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) || null : null
      const markSent = req.body?.markSent === 'true' || req.body?.markSent === true
      // Only an attorney may say a demand went out. Even then an imported letter never
      // satisfies the approval gate (see letterApprovalState): approval needs a written attestation.
      if (markSent && !auth.attorney) {
        return res.status(403).json({
          error: 'Only an attorney can record a demand as already sent. Import it as a draft instead.',
          code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY',
        })
      }
      const sentAt = markSent ? (req.body?.sentAt ? new Date(req.body.sentAt) : new Date()) : null
      const actorName = requestActorName(req.user)

      const letter = await prisma.demandLetter.create({
        data: {
          assessmentId: lead.assessmentId,
          title,
          targetAmount,
          recipient: JSON.stringify(recipient),
          content,
          status: markSent ? 'SENT' : 'DRAFT',
          origin: 'imported',
          contentSource: 'external',
          reviewStatus: null,
          importedFilePath,
          importedFileName,
          importedFileMime,
          createdById: req.user?.id || null,
          createdByName: actorName,
          updatedByName: actorName,
          ...(markSent ? { finalizedAt: new Date(), finalizedByName: actorName, sentAt } : {}),
          versions: {
            create: {
              version: 1,
              content,
              source: 'imported',
              authorName: actorName,
              authorId: req.user?.id || null,
            },
          },
        },
        select: demandLetterSelect,
      })

      await writeAutomationAudit({
        userId: req.user?.id,
        attorneyId: attorney?.id ?? null,
        action: 'demand_letter_imported',
        entityType: 'demand_letter',
        entityId: letter.id,
        metadata: { leadId: lead.id, hasFile: !!importedFilePath, markSent },
      })

      void recordCaseChange({
        assessmentId: lead.assessmentId,
        source: 'attorney',
        action: 'demand_imported',
        entityType: 'demand',
        entityId: letter.id,
        summary: `Demand letter imported${req.file ? ` (${importedFileName})` : ''}`,
        actor: { type: 'user', id: req.user?.id ?? null, label: actorName },
      })

      // Marking an imported letter sent mirrors /send: log the demand on the
      // negotiation timeline and advance the case stage to DEMAND_SENT.
      if (markSent && sentAt) {
        await prisma.negotiationEvent
          .create({
            data: {
              assessmentId: lead.assessmentId,
              eventType: 'demand',
              amount: targetAmount || null,
              eventDate: sentAt,
              status: 'open',
              counterpartyType: 'insurer',
              notes: 'Imported demand package sent to carrier',
            },
          })
          .catch(() => null)
        void recordCaseChange({
          assessmentId: lead.assessmentId,
          source: 'attorney',
          action: 'demand_sent',
          entityType: 'demand_letter',
          entityId: letter.id,
          summary: 'Demand package sent to carrier',
          actor: { type: 'user', id: req.user?.id ?? null, label: actorName },
        })
        void syncCaseStage(lead.assessmentId, { source: 'attorney' })
        void notifyPlaintiffDemandSent({
          assessmentId: lead.assessmentId,
          leadId: lead.id,
          demandLetterId: letter.id,
          attorney,
          sentAt,
        })
      }

      res.status(201).json(serializeDemandLetter(letter))
    } catch (error: any) {
      logger.error('Failed to import demand letter', { error: error.message, leadId: req.params.leadId })
      res.status(500).json({ error: error?.message || 'Failed to import demand letter' })
    }
  },
)

/** Stream the original uploaded file for an imported letter (auth-gated). */
router.get('/leads/:leadId/demand-letters/:demandId/original', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }

    const letter = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: auth.lead.assessmentId },
      select: { importedFilePath: true, importedFileName: true, importedFileMime: true },
    })
    if (!letter || !letter.importedFilePath) {
      return res.status(404).json({ error: 'No original file for this letter' })
    }

    const abs = path.join(process.cwd(), letter.importedFilePath)
    if (!(await ensureLocalCopy(abs))) {
      return res.status(404).json({ error: 'Original file is missing' })
    }

    const filename = (letter.importedFileName || 'demand-letter').replace(/["\r\n]/g, '')
    res.setHeader('Content-Type', letter.importedFileMime || 'application/octet-stream')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    fs.createReadStream(abs).pipe(res)
  } catch (error: any) {
    logger.error('Failed to download imported demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to download original file' })
  }
})

/** Re-draft an existing letter, keeping its history. */
router.post('/leads/:leadId/demand-letters/:demandId/regenerate', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth

    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, status: true, targetAmount: true, recipient: true, template: true, demandStyleId: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.status !== 'DRAFT') {
      return res.status(400).json({ error: 'Only a draft can be regenerated' })
    }
    // A redraft keeps the letter's template unless a different one is picked.
    const styleChoice =
      req.body?.demandStyleId !== undefined ? demandStyleChoice(req.body.demandStyleId) : existing.demandStyleId ?? null

    const guidance = typeof req.body?.guidance === 'string' ? req.body.guidance.trim().slice(0, 2000) : null
    const template =
      req.body?.template === 'super' || req.body?.template === 'standard'
        ? req.body.template
        : existing.template === SUPER_DEMAND_TEMPLATE
          ? 'super'
          : 'standard'
    const drafted = await withDemandGenerationLock({ assessmentId: lead.assessmentId }, async (lease) => {
      const result = await draftDemandForAssessment({
        assessmentId: lead.assessmentId,
        useAi: req.body?.useAi !== false,
        targetAmount: existing.targetAmount,
        recipient: parseDemandRecipient(existing.recipient),
        guidance,
        template,
        demandStyleId: styleChoice,
      })
      if (!result) return null
      return lease.persist(async (tx) => {
        // Finalized while we were drafting: a letter already approved is never rewritten.
        const current = await tx.demandLetter.findUnique({ where: { id: existing.id }, select: { status: true } })
        if (current?.status !== 'DRAFT') return 'finalized' as const
        await saveDemandVersion({ demandLetterId: existing.id, content: result.content, source: result.source, db: tx })
        if (result.template !== existing.template || result.demandStyleId !== (existing.demandStyleId ?? null)) {
          await tx.demandLetter.update({
            where: { id: existing.id },
            data: { template: result.template, demandStyleId: result.demandStyleId },
          })
        }
        return result
      })
    })
    if (!drafted) {
      return res.status(404).json({ error: 'Case not found' })
    }
    if (drafted === 'finalized') {
      return res.status(409).json({ error: 'This letter was finalized while it was being regenerated' })
    }

    const letter = await prisma.demandLetter.findUnique({ where: { id: existing.id }, select: demandLetterSelect })
    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    if (error instanceof DemandGenerationBusyError || error instanceof DemandLeaseLostError) return res.status(409).json({ error: error.message })
    logger.error('Failed to regenerate demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to regenerate demand letter' })
  }
})

/** Save a human edit as the next version. */
router.patch('/leads/:leadId/demand-letters/:demandId', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, status: true, content: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.status !== 'DRAFT') {
      return res.status(400).json({ error: 'This letter is finalized and can no longer be edited' })
    }

    const hasContent = typeof req.body?.content === 'string'
    const hasTitle = typeof req.body?.title === 'string'
    if (!hasContent && !hasTitle) {
      return res.status(400).json({ error: 'Nothing to update' })
    }

    if (hasTitle) {
      await prisma.demandLetter.update({
        where: { id: existing.id },
        data: { title: req.body.title.trim().slice(0, 200) || null },
      })
    }

    if (hasContent) {
      const content = req.body.content
      if (!content.trim()) {
        return res.status(400).json({ error: 'Letter content cannot be empty' })
      }
      // An unchanged save should not manufacture a version.
      if (content !== existing.content) {
        await saveDemandVersion({
          demandLetterId: existing.id,
          content,
          source: 'human',
          actor: { id: req.user?.id, name: requestActorName(req.user) },
        })
        await writeAutomationAudit({
          userId: req.user?.id,
          attorneyId: attorney?.id ?? null,
          action: 'demand_letter_edited',
          entityType: 'demand_letter',
          entityId: existing.id,
          metadata: { leadId: lead.id },
        })
      }
    }

    const letter = await prisma.demandLetter.findUnique({ where: { id: existing.id }, select: demandLetterSelect })
    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    logger.error('Failed to save demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to save demand letter' })
  }
})

/** Clear the review hold on a letter Rose drafted on her own. */
router.post('/leads/:leadId/demand-letters/:demandId/approve', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, reviewStatus: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.reviewStatus !== 'pending') {
      return res.status(400).json({ error: 'This letter is not awaiting review' })
    }
    // Clearing the hold, and any medical override recorded with it, is attorney review.
    if (!attorney) {
      return res.status(403).json({ error: 'Only an attorney can approve an AI-drafted demand.' })
    }

    // Synthetic or test documents can never support a real demand; no override.
    const testDocuments = await findTestDocuments(lead.assessmentId)
    if (testDocuments.length) {
      return res.status(409).json({
        error: 'This case contains documents labelled synthetic or test material. Remove them before approving a demand.',
        code: 'test_documents',
        testDocuments,
      })
    }
    // Medical assertions the attorney has not confirmed need an explicit, recorded override.
    const overview = await buildMedicalOverview(lead.assessmentId)
    const medicalWarnings = overview.gaps.filter((g) => g.severity === 'high').map((g) => g.label)
    const overrideReason = typeof req.body?.overrideReason === 'string' ? req.body.overrideReason.trim() : ''
    if (medicalWarnings.length && overrideReason.length < 10) {
      return res.status(409).json({
        error: 'Some medical facts in this demand are not confirmed yet.',
        code: 'medical_unconfirmed',
        warnings: medicalWarnings,
      })
    }

    const letter = await prisma.demandLetter.update({
      where: { id: existing.id },
      data: {
        reviewStatus: 'approved',
        reviewedById: req.user?.id || null,
        reviewedByName: requestActorName(req.user),
        reviewedAt: new Date(),
      },
      select: demandLetterSelect,
    })

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'demand_letter_review_approved',
      entityType: 'demand_letter',
      entityId: letter.id,
      metadata: { leadId: lead.id, ...(medicalWarnings.length ? { medicalWarnings, overrideReason } : {}) },
    })

    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    logger.error('Failed to approve demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to approve demand letter' })
  }
})

/**
 * Demand Intelligence for a letter: readiness, valuation, weaknesses,
 * statement confidence, quality check and the approval gate. Attorney-only;
 * none of it is part of the letter the carrier receives.
 */
router.get('/leads/:leadId/demand-letters/:demandId/intelligence', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const letter = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: auth.lead.assessmentId },
      select: {
        id: true,
        assessmentId: true,
        content: true,
        targetAmount: true,
        currentVersion: true,
        approvalChecklist: true,
        demandStyleId: true,
      },
    })
    if (!letter) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    const intelligence = await analyzeDemandLetter(letter)
    if (!intelligence) {
      return res.status(404).json({ error: 'Case not found' })
    }
    const [release, gate] = await Promise.all([releaseDecision(letter.id), approvalGateView(letter.id)])
    res.json({ ...intelligence, approvalGate: gate ?? intelligence.approvalGate, release })
  } catch (error: any) {
    logger.error('Failed to analyze demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to analyze demand letter' })
  }
})

/** Tick or untick attorney approval-gate items on the current version of a Super Demand. */
router.put('/leads/:leadId/demand-letters/:demandId/approval-gate', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth
    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, status: true, template: true, approvalChecklist: true, currentVersion: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.template !== SUPER_DEMAND_TEMPLATE) {
      return res.status(400).json({ error: 'Only a Super Demand has an approval gate' })
    }
    // A finalized letter can be re-attested after its case changed; a sent one cannot.
    if (existing.status === 'SENT') {
      return res.status(400).json({ error: 'This demand has already been sent' })
    }
    const raw = req.body?.items
    if (!raw || typeof raw !== 'object') {
      return res.status(400).json({ error: 'items is required' })
    }
    const changes: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'boolean') changes[key] = value
    }
    const signing = Object.keys(changes).filter((key) => changes[key])
    if (signing.length && !attorney) {
      return res.status(403).json({ error: 'Only an attorney can sign the approval gate.' })
    }
    const refusal = await attestationRefusal(existing.id, signing)
    if (refusal) {
      return res.status(refusal.status).json({ error: refusal.error, items: refusal.items, code: 'ATTESTATION_BLOCKED' })
    }

    const hashes = await currentHashes(existing.id)
    const next = updateApprovalGate(
      existing.approvalChecklist,
      existing.currentVersion,
      changes,
      requestActorName(req.user),
      hashes?.gateFingerprints,
    )
    const letter = await prisma.demandLetter.update({
      where: { id: existing.id },
      data: { approvalChecklist: JSON.stringify(next) },
      select: demandLetterSelect,
    })

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'demand_letter_approval_gate',
      entityType: 'demand_letter',
      entityId: letter.id,
      metadata: { leadId: lead.id, version: existing.currentVersion, changes },
    })

    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    logger.error('Failed to update demand approval gate', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to update approval gate' })
  }
})

/** Lock the letter. Finalized text is no longer editable. */
router.post('/leads/:leadId/demand-letters/:demandId/finalize', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, status: true, reviewStatus: true, template: true, approvalChecklist: true, currentVersion: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.status !== 'DRAFT') {
      return res.status(400).json({ error: 'This letter is already finalized' })
    }
    // A letter Rose wrote unprompted must be looked at before it can be locked.
    if (existing.reviewStatus === 'pending') {
      return res.status(400).json({ error: 'Approve the AI draft before finalizing it' })
    }
    // Finalizing is the attorney's approval of the letter; staff can prepare it but not approve it.
    if (!attorney) {
      return res.status(403).json({ error: 'Only an attorney can approve and finalize a demand.' })
    }
    const release = await releaseDecision(existing.id, 'finalize')
    if (!release.ok) {
      return res.status(409).json({ error: release.reasons[0], reasons: release.reasons, release, code: 'DEMAND_AUDIT_BLOCKED' })
    }

    const letter = await prisma.demandLetter.update({
      where: { id: existing.id },
      data: {
        status: 'FINAL',
        finalizedAt: new Date(),
        finalizedByName: requestActorName(req.user),
        approvedAuditId: release.auditId,
        approvedDraftHash: release.draftHash,
        approvedSourceHash: release.sourceHash,
        approvedById: req.user?.id ?? null,
      },
      select: demandLetterSelect,
    })

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'demand_letter_finalized',
      entityType: 'demand_letter',
      entityId: letter.id,
      metadata: { leadId: lead.id, auditId: release.auditId, draftHash: release.draftHash, sourceHash: release.sourceHash },
    })
    reconcileTasksAfterEvent(lead.assessmentId, 'demand_finalized')

    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    logger.error('Failed to finalize demand letter', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to finalize demand letter' })
  }
})

/**
 * Mark a finalized demand as sent to the carrier.
 *
 * This is the transition that advances the case to DEMAND_SENT — until now
 * nothing in the app ever set `sentAt`, so the demand-sent stage was
 * unreachable. Stamping `sentAt` + logging a negotiation "demand" event feeds
 * both the stage engine's demand-sent signal and the negotiation timeline.
 */
router.post('/leads/:leadId/demand-letters/:demandId/send', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const existing = await prisma.demandLetter.findFirst({
      where: { id: req.params.demandId, assessmentId: lead.assessmentId },
      select: { id: true, status: true, sentAt: true, targetAmount: true },
    })
    if (!existing) {
      return res.status(404).json({ error: 'Demand letter not found' })
    }
    if (existing.status === 'DRAFT') {
      return res.status(400).json({ error: 'Finalize the letter before marking it sent' })
    }
    if (existing.sentAt) {
      return res.status(400).json({ error: 'This demand has already been marked sent' })
    }
    if (!attorney) {
      return res.status(403).json({ error: 'Only an attorney can send a demand.' })
    }
    const testDocuments = await findTestDocuments(lead.assessmentId)
    if (testDocuments.length) {
      return res.status(409).json({
        error: 'This case contains documents labelled synthetic or test material and cannot be sent as a real demand.',
        code: 'test_documents',
        testDocuments,
      })
    }
    const release = await releaseDecision(existing.id, 'send')
    if (!release.ok) {
      return res.status(409).json({ error: release.reasons[0], reasons: release.reasons, release, code: 'DEMAND_AUDIT_BLOCKED' })
    }

    const sentAt = req.body?.sentAt ? new Date(req.body.sentAt) : new Date()
    const letter = await markDemandLetterSent(req, lead, attorney, existing, sentAt, 'Demand package sent to carrier')
    res.json(serializeDemandLetter(letter))
  } catch (error: any) {
    logger.error('Failed to mark demand letter sent', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to mark demand letter sent' })
  }
})

async function markDemandLetterSent(
  req: any,
  lead: { id: string; assessmentId: string },
  attorney: any,
  existing: { id: string; targetAmount: number | null },
  sentAt: Date,
  note: string,
) {
  const letter = await prisma.demandLetter.update({
    where: { id: existing.id },
    data: { status: 'SENT', sentAt },
    select: demandLetterSelect,
  })

  // Log the demand on the negotiation timeline (best-effort).
  await prisma.negotiationEvent
    .create({
      data: {
        assessmentId: lead.assessmentId,
        eventType: 'demand',
        amount: existing.targetAmount ?? null,
        eventDate: sentAt,
        status: 'open',
        counterpartyType: 'insurer',
        notes: note,
      },
    })
    .catch(() => null)

  await writeAutomationAudit({
    userId: req.user?.id,
    attorneyId: attorney?.id ?? null,
    action: 'demand_letter_sent',
    entityType: 'demand_letter',
    entityId: letter.id,
    metadata: { leadId: lead.id, sentAt: sentAt.toISOString() },
  })

  void recordCaseChange({
    assessmentId: lead.assessmentId,
    source: 'attorney',
    action: 'demand_sent',
    entityType: 'demand_letter',
    entityId: letter.id,
    summary: note,
    actor: { type: 'user', id: req.user?.id, label: requestActorName(req.user) },
  })

  // Advance the case stage to DEMAND_SENT.
  void syncCaseStage(lead.assessmentId, { source: 'attorney' })

  void notifyPlaintiffDemandSent({
    assessmentId: lead.assessmentId,
    leadId: lead.id,
    demandLetterId: letter.id,
    attorney,
    sentAt,
  })
  return letter
}

// ---- PDF demand packages ----------------------------------------------------

/** Largest package attached to an email; anything bigger goes as a download link. */
const PACKAGE_ATTACH_LIMIT = 9 * 1024 * 1024
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

async function loadPackageLetter(req: any, res: any, write: boolean) {
  const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: write })
  if (auth.error) {
    res.status(auth.error.status).json({ error: auth.error.message })
    return null
  }
  const letter = await prisma.demandLetter.findFirst({
    where: { id: req.params.demandId, assessmentId: auth.lead.assessmentId },
    select: {
      id: true,
      assessmentId: true,
      content: true,
      status: true,
      sentAt: true,
      targetAmount: true,
      currentVersion: true,
      title: true,
      origin: true,
      importedFilePath: true,
    },
  })
  if (!letter) {
    res.status(404).json({ error: 'Demand letter not found' })
    return null
  }
  return { ...auth, letter }
}

async function listPackages(demandLetterId: string, currentVersion: number) {
  const rows = await prisma.demandPackage.findMany({
    where: { demandLetterId },
    orderBy: { createdAt: 'desc' },
    take: 10,
  })
  return rows.map((r) => packageView(r, currentVersion))
}

router.get('/leads/:leadId/demand-letters/:demandId/package-options', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const ctx = await loadPackageLetter(req, res, false)
    if (!ctx) return
    const { lead, letter } = ctx

    const [candidates, ctxLetter, insurance, lastBates, lastForLetter, packages] = await Promise.all([
      demandExhibitCandidates(letter.assessmentId, letter.content || ''),
      loadLetterContext(lead.id).catch(() => null),
      prisma.insuranceDetail.findMany({
        where: { assessmentId: letter.assessmentId, archivedAt: null },
        select: { id: true, carrierName: true, adjusterName: true, adjusterEmail: true, claimNumber: true, insuredParty: true },
      }),
      prisma.demandPackage.findFirst({
        where: { assessmentId: letter.assessmentId, status: 'ready', batesEnd: { not: null } },
        orderBy: { completedAt: 'desc' },
        select: { batesPrefix: true, batesEnd: true },
      }),
      prisma.demandPackage.findFirst({
        where: { demandLetterId: letter.id },
        orderBy: { createdAt: 'desc' },
        select: { config: true },
      }),
      listPackages(letter.id, letter.currentVersion),
    ])

    let lastConfig: unknown = null
    try {
      lastConfig = lastForLetter?.config ? JSON.parse(lastForLetter.config) : null
    } catch {
      lastConfig = null
    }

    res.json({
      exhibits: candidates.map(({ planned: _planned, ...c }) => c),
      bates: {
        prefix: lastBates?.batesPrefix || defaultBatesPrefix(ctxLetter?.clientName),
        start: lastBates?.batesEnd != null ? lastBates.batesEnd + 1 : 1,
        lastEnd: lastBates?.batesEnd ?? null,
      },
      lastConfig,
      recipients: insurance
        .filter((i) => i.adjusterEmail)
        .map((i) => ({
          insuranceId: i.id,
          email: i.adjusterEmail,
          name: i.adjusterName,
          carrier: i.carrierName,
          claimNumber: i.claimNumber,
          defendantCarrier: i.insuredParty !== 'client',
        })),
      attachLimitBytes: PACKAGE_ATTACH_LIMIT,
      letter: { status: letter.status, sent: Boolean(letter.sentAt), currentVersion: letter.currentVersion },
      packages,
    })
  } catch (error: any) {
    logger.error('Failed to load demand package options', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to load package options' })
  }
})

router.get('/leads/:leadId/demand-letters/:demandId/packages', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const ctx = await loadPackageLetter(req, res, false)
    if (!ctx) return
    res.json({ packages: await listPackages(ctx.letter.id, ctx.letter.currentVersion) })
  } catch (error: any) {
    logger.error('Failed to list demand packages', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to list demand packages' })
  }
})

router.post('/leads/:leadId/demand-letters/:demandId/packages', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const ctx = await loadPackageLetter(req, res, true)
    if (!ctx) return
    const { lead, letter, attorney } = ctx
    if (letter.importedFilePath && !(letter.content || '').trim()) {
      return res.status(400).json({ error: 'This imported letter has no text to build a package from. Download the original file instead.' })
    }

    const active = await prisma.demandPackage.findFirst({
      where: { demandLetterId: letter.id, status: { in: ['queued', 'building'] } },
      select: { id: true },
    })
    if (active) {
      return res.status(409).json({ error: 'A package for this letter is already being built.' })
    }

    const created = await enqueueDemandPackage({
      demandLetterId: letter.id,
      assessmentId: letter.assessmentId,
      config: normalizePackageConfig(req.body),
      requestedById: req.user?.id ?? null,
      requestedByName: requestActorName(req.user) || null,
      requestedByAttorneyId: attorney?.id ?? null,
    })
    void writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: 'demand_package_requested',
      entityType: 'demand_letter',
      entityId: letter.id,
      metadata: { leadId: lead.id, packageId: created.id },
    })
    res.status(202).json(packageView(created, letter.currentVersion))
  } catch (error: any) {
    logger.error('Failed to queue demand package', { error: error.message, demandId: req.params.demandId })
    res.status(500).json({ error: 'Failed to start the package build' })
  }
})

router.get('/leads/:leadId/demand-letters/:demandId/packages/:packageId/file', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const ctx = await loadPackageLetter(req, res, false)
    if (!ctx) return
    const pkg = await prisma.demandPackage.findFirst({
      where: { id: req.params.packageId, demandLetterId: ctx.letter.id, status: 'ready' },
    })
    const abs = pkg ? await packageFile(pkg) : null
    if (!pkg || !abs) return res.status(404).json({ error: 'Package not found' })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="demand-package-${ctx.letter.id}.pdf"`)
    fs.createReadStream(abs).pipe(res)
  } catch (error: any) {
    logger.error('Failed to download demand package', { error: error.message, packageId: req.params.packageId })
    res.status(500).json({ error: 'Failed to download the package' })
  }
})

router.post('/leads/:leadId/demand-letters/:demandId/packages/:packageId/email', authMiddleware, firmGate('demand'), async (req: any, res) => {
  try {
    const ctx = await loadPackageLetter(req, res, true)
    if (!ctx) return
    const { lead, letter, attorney } = ctx

    const pkg = await prisma.demandPackage.findFirst({
      where: { id: req.params.packageId, demandLetterId: letter.id },
    })
    if (!pkg || pkg.status !== 'ready') return res.status(404).json({ error: 'Package not found' })
    if (letter.status === 'DRAFT') {
      return res.status(400).json({ error: 'Approve and finalize the letter before sending it to the adjuster.' })
    }
    if (pkg.draft || (pkg.letterVersion != null && pkg.letterVersion !== letter.currentVersion)) {
      return res.status(400).json({ error: 'This package was built from an earlier draft. Build a new package from the final letter, then send that.' })
    }
    if (!attorney) {
      return res.status(403).json({ error: 'Only an attorney can send a demand.' })
    }
    const release = await releaseDecision(letter.id, 'send')
    if (!release.ok) {
      return res.status(409).json({ error: release.reasons[0], reasons: release.reasons, release, code: 'DEMAND_AUDIT_BLOCKED' })
    }

    const to = String(req.body?.to || '').trim()
    if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'Enter a valid email address for the adjuster.' })
    const abs = await packageFile(pkg)
    if (!abs) return res.status(404).json({ error: 'The package file could not be found. Build it again.' })

    const lc = await loadLetterContext(lead.id).catch(() => null)
    const insurance = await prisma.insuranceDetail.findFirst({
      where: { assessmentId: letter.assessmentId, archivedAt: null, adjusterEmail: { equals: to, mode: 'insensitive' } },
      select: { id: true, carrierName: true, adjusterName: true, claimNumber: true },
    })
    const client = lc?.clientName || 'our client'
    const subject =
      String(req.body?.subject || '').trim().slice(0, 300) ||
      `Settlement demand — ${client}${insurance?.claimNumber ? ` — Claim ${insurance.claimNumber}` : ''}`
    const signature = [lc?.attorneyName, lc?.firmName].filter(Boolean).join('\n')
    const message =
      String(req.body?.message || '').trim().slice(0, 5000) ||
      `Hello ${insurance?.adjusterName?.trim() || 'Claims Representative'},\n\nPlease find our settlement demand package for ${client}, including the supporting exhibits. The response deadline is stated in the letter.\n\n${signature}`

    const attach = (pkg.fileSize ?? Number.MAX_SAFE_INTEGER) <= PACKAGE_ATTACH_LIMIT
    const filename = `Demand-Package-${client.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Client'}.pdf`
    let linkNote = ''
    let cta: { label: string; url: string } | null = null
    if (!attach) {
      const share = await ensureShareLink(pkg.id)
      cta = { label: 'Download demand package', url: webUrl(`/v1/demands/packages/shared/${share.token}`) }
      linkNote = `\n\nThe package (${pkg.pageCount ?? ''} pages) is too large to attach. Download it with the link below; it expires ${share.expiresAt.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}.`
    }

    const sent = await sendTransactionalEmail({
      to,
      subject,
      body: `${message}${linkNote}`,
      cta,
      attachments: attach ? [{ filename, content: fs.readFileSync(abs), contentType: 'application/pdf' }] : undefined,
      replyTo: lc?.attorneyEmail || undefined,
      fromName: [lc?.attorneyName, lc?.firmName].filter(Boolean).join(', ') || undefined,
    })
    if (!sent) {
      return res.status(502).json({ error: 'The email could not be sent. Try again, or download the package and send it yourself.' })
    }

    const sentAt = new Date()
    const updatedPkg = await prisma.demandPackage.update({
      where: { id: pkg.id },
      data: { sentTo: to, sentAt, sentById: req.user?.id ?? null },
    })
    await prisma.caseLetter
      .create({
        data: {
          leadId: lead.id,
          kind: 'demand_package',
          insuranceDetailId: insurance?.id ?? null,
          recipientName: insurance?.carrierName || to,
          recipientEmail: to,
          deliveredVia: 'email',
          subject,
          body: message,
          filePath: pkg.filePath || '',
          sentByEmail: req.user?.email ?? null,
        },
      })
      .catch(() => null)
    if (insurance) {
      await prisma.insuranceCorrespondence
        .create({
          data: {
            insuranceDetailId: insurance.id,
            assessmentId: letter.assessmentId,
            direction: 'outbound',
            channel: 'email',
            subject,
            body: `Demand package (${pkg.pageCount ?? '?'} pages${pkg.batesPrefix ? `, Bates ${formatBates(pkg.batesPrefix, pkg.batesStart ?? 1)}–${formatBates(pkg.batesPrefix, pkg.batesEnd ?? 1)}` : ''}) emailed to ${to}${attach ? ' as an attachment' : ' as a download link'}.`,
            emailed: true,
            createdById: req.user?.id ?? null,
            createdByName: requestActorName(req.user) || null,
          },
        })
        .catch(() => null)
    }

    let updatedLetter: any = null
    if (req.body?.markSent !== false && !letter.sentAt) {
      updatedLetter = await markDemandLetterSent(req, lead, attorney, letter, sentAt, `Demand package emailed to ${to}`)
    }

    res.json({
      package: packageView(updatedPkg, letter.currentVersion),
      letter: updatedLetter ? serializeDemandLetter(updatedLetter) : null,
      delivery: attach ? 'attachment' : 'link',
    })
  } catch (error: any) {
    logger.error('Failed to email demand package', { error: error.message, packageId: req.params.packageId })
    res.status(500).json({ error: 'Failed to send the demand package' })
  }
})

/**
 * Close a case. Sets the authoritative Assessment.status to 'closed' and drives
 * the stage engine to CLOSED (which materializes the close-out checklist).
 */
router.post('/leads/:leadId/close', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const rawReason = req.body?.reason
    if (rawReason != null && !isCaseCloseReason(rawReason)) {
      return res.status(400).json({ error: 'Invalid close reason' })
    }
    const reason = rawReason ?? null
    const finalOutcome = req.body?.finalOutcome
    if (['settled', 'verdict'].includes(String(reason))) {
      const amount = Number(finalOutcome?.grossAmount)
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({
          error: 'A positive final amount is required for a settlement or verdict.',
          code: 'FINAL_OUTCOME_REQUIRED',
        })
      }
    }
    const outcomeType =
      reason === 'settled'
        ? 'settlement'
        : reason === 'verdict'
          ? 'verdict'
          : reason === 'client_withdrew'
            ? 'withdrawn'
            : 'dismissed'
    await recordCaseOutcome({
      assessmentId: lead.assessmentId,
      outcomeType,
      grossAmount: finalOutcome?.grossAmount == null ? null : Number(finalOutcome.grossAmount),
      netToClient: finalOutcome?.netToClient == null ? null : Number(finalOutcome.netToClient),
      resolvedAt: finalOutcome?.resolvedAt || new Date(),
      source: 'attorney_reported',
      evidenceMetadata: finalOutcome?.evidenceMetadata ?? null,
      verificationProvenance: {
        capturedAtCloseout: true,
        userId: req.user?.id ?? null,
      },
      notes: finalOutcome?.notes || null,
    })
    const approvedTrustEntries = await prisma.trustLedgerEntry.findMany({
      where: { assessmentId: lead.assessmentId, status: 'approved' },
      select: { entryType: true, amount: true },
    })
    const trustBalanceCents = approvedTrustEntries.reduce((sum, entry) => {
      const cents = toCents(entry.amount)
      return sum + (entry.entryType === 'credit' ? cents : -cents)
    }, 0n)
    if (trustBalanceCents !== 0n) {
      const title = 'Resolve nonzero trust balance before completing close-out'
      const existing = await prisma.caseTask.findFirst({ where: { assessmentId: lead.assessmentId, title } })
      if (!existing) {
        await prisma.caseTask.create({
          data: {
            assessmentId: lead.assessmentId,
            title,
            taskType: 'milestone',
            milestoneType: 'closeout',
            status: 'open',
            priority: 'high',
            escalationLevel: 'warning',
            assignedRole: 'attorney',
            notes: `Firm-reported trust balance is ${fromCents(trustBalanceCents)}. Reconcile the ledger; this warning does not block closing.`,
            createdById: req.user?.id ?? null,
            createdByName: requestActorName(req.user),
          },
        })
      }
    }
    await prisma.assessment.update({
      where: { id: lead.assessmentId },
      data: { status: 'closed', closedAt: new Date() },
    })
    void recordCaseChange({
      assessmentId: lead.assessmentId,
      source: 'attorney',
      action: 'case_closed',
      entityType: 'case',
      summary: reason ? `Case closed (${reason.replace(/_/g, ' ')})` : 'Case closed',
      actor: { type: 'user', id: req.user?.id ?? null, label: requestActorName(req.user) },
    })
    // Closing a case says nothing about the claim's limitations period (a referral
    // or a withdrawal leaves it running), so this is a report for an attorney to
    // confirm in the SOL panel, never a retirement.
    await recordSolOutcome(lead.assessmentId, {
      kind: 'resolved',
      actorRole: 'system',
      actorId: req.user?.id ?? null,
      actorName: requestActorName(req.user),
      reason: reason ? `Case closed (${reason.replace(/_/g, ' ')})` : 'Case closed',
    }).catch((e: any) => logger.warn('Recording SOL resolution on close failed', { leadId: req.params.leadId, error: e?.message }))
    const stage = await syncCaseStage(lead.assessmentId, { source: 'attorney', force: true })
    // The client hears "settled" only when the attorney said so. Best-effort;
    // never block the close.
    void sendPlaintiffCaseClosed(lead.assessmentId, {
      attorneyId: lead.assignedAttorneyId ?? auth.attorney?.id ?? null,
      reason,
    })
    res.json({
      ok: true,
      caseStage: stage,
      ...(trustBalanceCents !== 0n
        ? { warning: `Case closed with a nonzero firm-reported trust balance of ${fromCents(trustBalanceCents)}; a reconciliation task was created.` }
        : {}),
    })
  } catch (error: any) {
    logger.error('Failed to close case', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to close case' })
  }
})

/** Reopen a closed case — recomputes the stage from current signals. */
router.post('/leads/:leadId/reopen', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    await prisma.assessment.update({
      where: { id: lead.assessmentId },
      data: { status: 'retained', closedAt: null },
    })
    try {
      await syncSolCalculation(lead.assessmentId)
      const { reopenedTaskIds } = await restoreSolMonitoring(lead.assessmentId, {
        actorRole: auth.attorney ? 'attorney' : 'staff',
        actorId: req.user?.id ?? null,
        actorName: requestActorName(req.user),
      })
      if (reopenedTaskIds.length) {
        const solTasks = await prisma.caseTask.findMany({
          where: { id: { in: reopenedTaskIds } },
          select: { title: true, dueDate: true, reminderAt: true, escalationLevel: true },
        })
        for (const t of solTasks) {
          const reminderAt = t.reminderAt && t.reminderAt.getTime() > Date.now() ? t.reminderAt : null
          await scheduleTaskReminder(lead.assessmentId, { title: t.title, dueDate: t.dueDate, reminderAt })
          await scheduleEscalationAlert(lead.assessmentId, { title: t.title, dueDate: t.dueDate, escalationLevel: t.escalationLevel ?? undefined })
        }
      }
    } catch (e: any) {
      logger.warn('Restoring SOL monitoring on reopen failed', { leadId: req.params.leadId, error: e?.message })
    }
    const stage = await reopenCaseStage(lead.assessmentId, { source: 'attorney' })
    res.json({ ok: true, caseStage: stage })
  } catch (error: any) {
    logger.error('Failed to reopen case', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to reopen case' })
  }
})

/** Set the litigation sub-track status (parallel to the settlement lifecycle). */
router.post('/leads/:leadId/litigation', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const status = String(req.body?.status || '')
    if (!isLitigationStatus(status)) {
      return res.status(400).json({ error: 'Invalid litigation status' })
    }
    const result = await setLitigationStatus(lead.assessmentId, status, {
      source: 'attorney',
      actorId: req.user?.id ?? null,
      actorName: requestActorName(req.user),
    })
    if (status === 'filed') {
      await recordSolOutcome(lead.assessmentId, {
        kind: 'filed',
        actorRole: auth.attorney ? 'attorney' : 'staff',
        actorId: req.user?.id ?? null,
        actorName: requestActorName(req.user),
        reason: `Complaint filed${result.filedAt ? ` ${new Date(result.filedAt).toISOString().slice(0, 10)}` : ''}`,
      }).catch((e: any) => logger.warn('Recording SOL filing failed', { leadId: req.params.leadId, error: e?.message }))
    }
    res.json({ ...result, label: LITIGATION_LABELS[status] })
  } catch (error: any) {
    logger.error('Failed to set litigation status', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to set litigation status' })
  }
})

/**
 * Rename a case.
 *
 * Attorneys name a matter by its caption ("Rivera v. Delgado Trucking"), which
 * cannot be derived: no defendant name is stored anywhere, so this is free text.
 * Sending an empty string clears the caption and the case reverts to the label
 * it always had (plaintiff name, then claim type).
 *
 * `allowFirmMember` is set because case managers and paralegals are the ones who
 * usually keep captions tidy. `firmMemberWrite` narrows that to members who have
 * accepted their invitation, since this writes case data. The fallback returns
 * no Attorney row, so nothing here may assume one.
 */
router.patch('/leads/:leadId/case-name', authMiddleware, firmGate('manage'), async (req: any, res) => {
  try {
    const { leadId } = req.params
    if (!('caseName' in (req.body || {}))) {
      return res.status(400).json({ error: 'caseName is required' })
    }
    const raw = req.body.caseName
    if (raw !== null && typeof raw !== 'string') {
      return res.status(400).json({ error: 'caseName must be a string' })
    }
    if (typeof raw === 'string' && raw.length > MAX_CASE_NAME_LENGTH * 4) {
      // Guard the payload itself; normalizeCaseName truncates the rest.
      return res.status(400).json({ error: `Case name must be ${MAX_CASE_NAME_LENGTH} characters or fewer` })
    }

    const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true, firmMemberWrite: true })
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const caseName = normalizeCaseName(raw)
    const assessment = await prisma.assessment.update({
      where: { id: lead.assessmentId },
      data: { caseName },
      select: { id: true, caseName: true, claimType: true, user: { select: { firstName: true, lastName: true } } },
    })

    await writeAutomationAudit({
      userId: req.user?.id,
      attorneyId: attorney?.id ?? null,
      action: caseName ? 'case_renamed' : 'case_name_cleared',
      entityType: 'assessment',
      entityId: assessment.id,
      metadata: { leadId, caseName },
    })

    res.json({
      leadId,
      assessmentId: assessment.id,
      caseName: assessment.caseName,
      caseDisplayName: resolveCaseName(assessment),
    })
  } catch (error: any) {
    logger.error('Failed to update case name', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to update case name' })
  }
})

// Regenerate the AI incident-scene schematic for a lead's assessment (attorney action).
router.post('/leads/:leadId/scene/regenerate', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAuthorizedLead(req, req.params.leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead } = auth
    const target = await prisma.assessment.findUnique({ where: { id: lead.assessmentId }, select: { facts: true } })
    if (!hasSceneDescription(target?.facts)) {
      await prisma.assessment
        .update({ where: { id: lead.assessmentId }, data: { sceneImageStatus: SCENE_NEEDS_DESCRIPTION } })
        .catch(() => {})
      return res.json({ status: SCENE_NEEDS_DESCRIPTION })
    }
    // Kick off regeneration (force) but don't block the request on the image call.
    void generateSceneImageForAssessment(lead.assessmentId, { force: true }).catch(() => {})
    res.json({ status: 'pending' })
  } catch (error: any) {
    logger.error('Failed to regenerate scene image', { error: error.message })
    res.status(500).json({ error: 'Failed to regenerate scene image' })
  }
})

// Accept or reject a lead
router.post('/leads/:leadId/decision', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { decision, notes, declineReason, conflictAcknowledged } = req.body // decision: 'accept' or 'reject'; declineReason for routing learning

    // Anything that is not exactly 'accept' used to fall through to the reject
    // branch, so a typo or a missing field silently declined the case on the
    // attorney's behalf and pushed it back into routing.
    if (decision !== 'accept' && decision !== 'reject') {
      return res.status(400).json({ error: "decision must be 'accept' or 'reject'" })
    }

    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    if (await denyWithoutFirmPermission(req, res, [...CASE_ACTION_PERMISSIONS[decision === 'accept' ? 'accept' : 'decline']])) {
      return
    }

    let attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email }
    })
    // Firm staff (no attorney profile) who passed the permission check above
    // decide for the firm attorney holding the live offer; that attorney takes
    // the case. `onBehalfOfAttorneyId` picks one when several hold offers.
    if (!attorney) {
      const access = await getRequestMemberAccess(req)
      const onBehalfOf = typeof req.body?.onBehalfOfAttorneyId === 'string' ? req.body.onBehalfOfAttorneyId : null
      const target = access?.lawFirmId
        ? await prisma.leadSubmission.findUnique({ where: { id: leadId }, select: { assessmentId: true } })
        : null
      if (access?.lawFirmId && target) {
        const offer = await prisma.introduction.findFirst({
          where: {
            assessmentId: target.assessmentId,
            status: { in: LIVE_INTRO_STATUSES },
            attorney: { lawFirmId: access.lawFirmId },
            ...(onBehalfOf ? { attorneyId: onBehalfOf } : {}),
          },
          orderBy: { requestedAt: 'desc' },
          include: { attorney: true },
        })
        attorney = offer?.attorney ?? null
      }
    }

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const attorneyId = attorney.id
    const firmVisibility = await resolveFirmVisibility(req, attorney)

    const existingLead = await prisma.leadSubmission.findUnique({
      where: { id: leadId }
    })

    if (!existingLead) {
      return res.status(404).json({ error: 'Lead not found' })
    }

    const isAssigned = existingLead.assignedAttorneyId === attorneyId
    const intro = await prisma.introduction.findFirst({
      where: {
        assessmentId: existingLead.assessmentId,
        attorneyId
      }
    })

    // Acting on a lead requires an actual relationship to it: an offer routed
    // here, or a case already in hand.
    //
    // `assignmentType === 'shared'` is not such a relationship and must never be
    // treated as one. It is the schema default and what the routing engine sets,
    // so every un-accepted lead carries it, and it names no attorney — honouring
    // it here let any authenticated attorney accept any unclaimed case just by
    // knowing its id, then take assignment of it through the backfill branch
    // below. This is the same defect CP-481 removed from the read surfaces.
    let authorized = isAssigned || !!intro
    if (!authorized && firmVisibility.canViewAllCases && firmVisibility.lawFirmId) {
      authorized = await firmHoldsLead(existingLead, firmVisibility.lawFirmId)
    }
    // Accept only: declining without an offer of one's own would reject the
    // lead for the whole firm while the colleague's offer is still open.
    if (!authorized && decision === 'accept' && firmVisibility.canAcceptFirmMatches && firmVisibility.lawFirmId) {
      authorized = await firmHasLiveOffer(existingLead, firmVisibility.lawFirmId)
    }
    if (!authorized) {
      return res.status(403).json({ error: 'Not authorized to update this lead' })
    }

    // The attorney may already have paid for this case on Stripe. When the case
    // turns out to be gone, the fee goes back before we answer.
    const refuseUnavailableCase = async (body: Record<string, unknown>) => {
      const { refunded } =
        decision === 'accept'
          ? await refundRoutingFee(attorneyId, leadId, String(body.code || 'case_unavailable')).catch(() => ({
              refunded: false,
            }))
          : { refunded: false }
      return res.status(409).json({ ...body, ...(refunded ? { routingFeeRefunded: true } : {}) })
    }

    // Prevent accepting a case that another attorney has already claimed. routingLocked
    // is only set on accept, so a lock held by a different attorney means the case is
    // gone — block it even if the client's response window looked open.
    const claimedByOther =
      !!existingLead.routingLocked &&
      !!existingLead.assignedAttorneyId &&
      existingLead.assignedAttorneyId !== attorneyId
    if (decision === 'accept' && claimedByOther) {
      return refuseUnavailableCase({
        error: 'This case has already been assigned to another attorney.',
        code: 'CASE_ALREADY_CLAIMED',
      })
    }

    // Checked on the attorney who takes the case, not whoever clicked: firm
    // staff can accept on an attorney's behalf, but the attorney is the party
    // bound by the participation agreement.
    if (decision === 'accept' && !(await hasAttorneyAcceptedAgreement(attorney.email))) {
      return res.status(403).json({
        error:
          attorney.email === req.user.email
            ? 'Please accept the Attorney Participation Agreement before accepting cases.'
            : `${attorney.name} must accept the Attorney Participation Agreement before cases can be accepted for them.`,
        code: 'AGREEMENT_REQUIRED',
      })
    }

    // Soft conflict gate: run/reuse pre-acquire screen; require acknowledgment when flagged.
    if (decision === 'accept') {
      let preCheck = await getLatestConflictCheck(attorneyId, leadId, 'pre_acquire')
      if (!preCheck) {
        const ran = await runAndPersistConflictCheck({
          attorneyId,
          leadId,
          phase: 'pre_acquire',
        })
        preCheck = ran.saved
      }
      if (preCheck && conflictNeedsAcknowledgment(preCheck) && !conflictAcknowledged && !preCheck.acknowledgedAt) {
        return res.status(409).json({
          error:
            'A preliminary conflict was flagged. Acknowledge the conflict check before accepting this case.',
          code: 'CONFLICT_ACK_REQUIRED',
          conflictCheck: preCheck,
        })
      }
      if (conflictAcknowledged && preCheck && !preCheck.acknowledgedAt) {
        await acknowledgeConflictCheck(preCheck.id).catch(() => undefined)
      }
    }

    // Block accepting a lapsed offer: once the response window elapses the match is
    // released to the next attorney (marked EXPIRED by the offer-expiry sweep), so it
    // is no longer this attorney's to accept.
    if (decision === 'accept' && intro) {
      let offerLapsed = intro.status === 'EXPIRED'
      if (!offerLapsed && intro.status === 'PENDING' && intro.requestedAt) {
        const matchingRules = await getMatchingRules()
        const deadlineMinutes = getAttorneyResponseDeadlineMinutes(matchingRules)
        offerLapsed = intro.requestedAt.getTime() + deadlineMinutes * 60 * 1000 <= Date.now()
      }
      if (offerLapsed) {
        return refuseUnavailableCase({
          error: 'The response window for this match has expired and it has been released to another attorney.',
          code: 'WINDOW_EXPIRED',
        })
      }
    }

    // A response is final: opening the same offer in two tabs and declining in
    // one then accepting in the other used to leave the case ACCEPTED with a
    // decline reason still attached, because both requests read PENDING and then
    // wrote last-write-wins (CP: accept after decline). The Introduction is the
    // decision ledger, so the transition itself is the point of truth — only the
    // writer that flips PENDING proceeds.
    const respondedStatus = decision === 'accept' ? 'ACCEPTED' : 'DECLINED'
    let decisionIntroId: string | null = intro?.id ?? null

    if (intro && intro.status !== 'PENDING') {
      const already =
        intro.status === 'ACCEPTED' ? 'accepted' : intro.status === 'DECLINED' ? 'declined' : null
      const body = {
        error: already
          ? `You have already ${already} this case.`
          : 'This match is no longer available to respond to.',
        code: 'ALREADY_RESPONDED',
      }
      return intro.status === 'ACCEPTED' ? res.status(409).json(body) : refuseUnavailableCase(body)
    }

    if (
      decision === 'accept' &&
      (await isRoutingFeeDue(existingLead, attorneyId)) &&
      !(await hasSettledRoutingFee(attorneyId, leadId))
    ) {
      return res.status(402).json({
        error: 'Pay the routing fee to accept this case.',
        code: 'ROUTING_FEE_REQUIRED',
      })
    }

    // Claim the decision and, on an accept, the case itself — together, in one
    // transaction.
    //
    // Claiming the Introduction only makes a single offer single-writer, which
    // is enough to stop one attorney answering twice. A wave hands the same case
    // to three attorneys as three separate PENDING rows, so three accepts could
    // each claim their own row and then race on an unconditional lead write,
    // leaving two attorneys holding the same case. `routingLocked` is the
    // case-level claim key. Losing that race has to release the decision too, or
    // the loser is left with an ACCEPTED offer on a case someone else holds.
    let offerLost = false
    let lead: any
    try {
      lead = await prisma.$transaction(async (tx: any) => {
        if (intro) {
          const introUpdate: Record<string, unknown> = {
            status: respondedStatus,
            respondedAt: new Date(),
          }
          if (decision === 'reject' && declineReason) {
            introUpdate.declineReason = declineReason
          }
          const claimed = await tx.introduction.updateMany({
            where: { id: intro.id, status: 'PENDING' },
            data: introUpdate as any,
          })
          if (claimed.count === 0) {
            offerLost = true
            return null
          }
        } else {
          // The tiles are derived entirely from this ledger, so a lead that
          // reached the attorney WITHOUT a formal Introduction row (shared/pool
          // or directly assigned) gets one backfilled so every explicit decision
          // is logged exactly once.
          const backfilled = await tx.introduction.create({
            data: {
              assessmentId: existingLead.assessmentId,
              attorneyId,
              status: respondedStatus,
              // Anchor the "offer time" to when the lead reached the attorney so
              // speed-to-lead analytics stay meaningful instead of reading ~0.
              requestedAt: existingLead.submittedAt ?? existingLead.createdAt ?? new Date(),
              respondedAt: new Date(),
              ...(decision === 'reject' && declineReason ? { declineReason } : {})
            } as any
          })
          decisionIntroId = backfilled.id
        }

        if (decision === 'accept') {
          const wonCase = await claimCaseForAttorney(existingLead.assessmentId, attorneyId, tx)
          if (!wonCase) throw new Error(ROUTING_CASE_ALREADY_CLAIMED)
          return {
            ...existingLead,
            status: 'contacted',
            assignedAttorneyId: attorneyId,
            assignmentType: 'exclusive',
            lifecycleState: 'attorney_matched',
            routingLocked: true,
            lastContactAt: new Date(),
          }
        }

        // A decline answers this attorney's offer only. The case stays
        // `submitted` so other attorneys holding offers in the same wave keep
        // seeing it and their offers keep their own expiry.
        if (existingLead.assignedAttorneyId !== attorneyId || existingLead.routingLocked) {
          return existingLead
        }
        return tx.leadSubmission.update({
          where: { id: leadId },
          data: { assignedAttorneyId: null }
        })
      })
    } catch (err: unknown) {
      if ((err as Error)?.message === ROUTING_CASE_ALREADY_CLAIMED) {
        return refuseUnavailableCase({
          error: 'This case has already been assigned to another attorney.',
          code: 'CASE_ALREADY_CLAIMED',
        })
      }
      throw err
    }

    if (offerLost) {
      const current = await prisma.introduction.findUnique({
        where: { id: intro!.id },
        select: { status: true },
      })
      const already =
        current?.status === 'ACCEPTED' ? 'accepted' : current?.status === 'DECLINED' ? 'declined' : null
      const body = {
        error: already
          ? `You have already ${already} this case.`
          : 'This match is no longer available to respond to.',
        code: 'ALREADY_RESPONDED',
      }
      return current?.status === 'ACCEPTED' ? res.status(409).json(body) : refuseUnavailableCase(body)
    }

    if (decision === 'accept' && decisionIntroId) {
      await retireCompetingOffers(existingLead.assessmentId, decisionIntroId).catch((err: unknown) => {
        logger.warn('Failed to retire competing offers after acceptance', {
          assessmentId: existingLead.assessmentId,
          error: (err as Error).message,
        })
      })
    }

    // Record routing event for analytics, admin dashboard, and matching algorithm
    if (decisionIntroId) {
      if (decision === 'reject') {
        const closedColleagueOffers = await closeFirmColleagueOffers(
          existingLead.assessmentId,
          attorney.lawFirmId,
          attorneyId,
        )
        await recordRoutingEvent(existingLead.assessmentId, decisionIntroId, attorneyId, 'declined', {
          declineReason: declineReason || notes || null,
          ...(closedColleagueOffers ? { firmDecline: true, closedColleagueOffers } : {}),
        })
        await advanceRoutingAfterDecline(existingLead.assessmentId, attorneyId).catch((err: unknown) => {
          logger.warn('Failed to advance routing after dashboard decline', {
            assessmentId: existingLead.assessmentId,
            error: (err as Error).message,
          })
        })
      } else if (decision === 'accept') {
        await recordRoutingEvent(existingLead.assessmentId, decisionIntroId, attorneyId, 'accepted', {})
        const revenueProjection = await buildRevenueProjection(existingLead.assessmentId)
        if (revenueProjection) {
          await recordRoutingEvent(existingLead.assessmentId, decisionIntroId, attorneyId, 'revenue_projected', revenueProjection)
        }
      }
    }

    // Update dashboard metrics
    await prisma.attorneyDashboard.upsert({
      where: { attorneyId },
      update: {
        totalLeadsAccepted: {
          increment: decision === 'accept' ? 1 : 0
        }
      },
      create: {
        attorneyId,
        totalLeadsAccepted: decision === 'accept' ? 1 : 0
      }
    })

    // Alert admins when an attorney declines so ops can re-route the case to
    // another attorney (CP-390). Best-effort; never blocks the decision response.
    if (decision === 'reject') {
      try {
        const assessment = await prisma.assessment.findUnique({
          where: { id: existingLead.assessmentId },
          select: { claimType: true, caseName: true, user: { select: { firstName: true, lastName: true } } },
        })
        // A caption already reads as the case itself ("Rivera v. Delgado
        // Trucking"), so only a person's name takes the possessive. The claim
        // type is deliberately not used here — "Motor Vehicle's case" reads
        // worse than the neutral id label.
        const caption = assessment ? normalizeCaseName(assessment.caseName) : null
        const claimantName = assessment ? plaintiffNameOf(assessment) : null
        const caseLabel =
          caption ?? (claimantName ? `${claimantName}'s case` : `case ${existingLead.assessmentId.slice(0, 8)}`)
        await notifyAdmins({
          subject: 'Attorney declined a routed case',
          message:
            `${attorney.name} declined ${caseLabel}` +
            `${assessment?.claimType ? ` (${assessment.claimType})` : ''}.` +
            `${declineReason ? ` Reason: ${declineReason}.` : ''}` +
            ' The case is back in routing and may need to be re-routed to another attorney.',
          assessmentId: existingLead.assessmentId,
          metadata: {
            eventType: 'lead.declined',
            attorneyId,
            attorneyName: attorney.name,
            declineReason: declineReason || null,
          },
        })
      } catch (adminErr: any) {
        logger.warn('Failed to notify admins of attorney decline', { error: adminErr?.message })
      }
    }

    if (decision === 'accept') {
      // Notify plaintiff that attorney accepted
      try {
        const attorneyWithFirm = await prisma.attorney.findUnique({
          where: { id: attorneyId },
          include: { lawFirm: true }
        })
        const profile = await prisma.attorneyProfile.findUnique({
          where: { attorneyId }
        })
        await sendPlaintiffAttorneyAccepted(
          existingLead.assessmentId,
          attorneyId,
          attorney.name,
          attorneyWithFirm?.lawFirm?.name,
          profile?.yearsExperience ?? undefined
        )
      } catch (notifyErr: any) {
        logger.error('Failed to notify plaintiff of acceptance', { error: notifyErr.message })
      }

      // Phase 0+: auto-export the accepted case to the firm's connected CMS platforms.
      try {
        const acceptingAttorney = await prisma.attorney.findUnique({
          where: { id: attorneyId },
          select: { lawFirmId: true },
        })
        const firmId = acceptingAttorney?.lawFirmId
        if (firmId) {
          const cmsConnections = await prisma.cmsConnection.findMany({
            where: { lawFirmId: firmId, status: 'connected' },
            select: { id: true },
          })
          for (const conn of cmsConnections) {
            void exportCaseToConnectionSafe({
              connectionId: conn.id,
              assessmentId: existingLead.assessmentId,
              actorAttorneyId: attorneyId,
            })
          }
        }
      } catch (cmsErr: any) {
        logger.warn('CMS auto-export trigger failed', { error: cmsErr?.message })
      }

      // Auto-apply the firm's standard (applied) workflow to this new case so
      // every matter the firm takes on follows the same lifecycle. No-op if the
      // firm hasn't applied a workflow or the case already has one.
      try {
        if (attorney.lawFirmId) {
          await applyFirmWorkflowToCase({
            assessmentId: existingLead.assessmentId,
            lawFirmId: attorney.lawFirmId,
            appliedById: null,
            startDate: new Date(),
          })
        }
      } catch (wfErr: any) {
        logger.warn('Auto-apply firm workflow failed', { error: wfErr?.message })
      }

      // Post-acquire intake: conflict re-screen, Send retainer task, optional auto-send.
      try {
        await runPostAcquireIntakeHooks({
          leadId,
          attorneyId,
          assessmentId: existingLead.assessmentId,
          lawFirmId: attorney.lawFirmId,
          actorUserId: req.user?.id || null,
          actorName: attorney.name || req.user?.email || null,
        })
      } catch (intakeErr: any) {
        logger.warn('Post-acquire intake hooks failed', { error: intakeErr?.message })
      }

      try {
        const assessment = await prisma.assessment.findUnique({
          where: { id: existingLead.assessmentId },
          include: { evidenceFiles: true }
        })

        if (assessment && !assessment.chatgptAnalysis) {
          const caseData = JSON.parse(assessment.facts)
          const evidenceData = assessment.evidenceFiles.map(file => ({
            id: file.id,
            filename: file.filename,
            category: file.category,
            processingStatus: file.processingStatus,
            summary: file.aiSummary || null,
            highlights: file.aiHighlights ? JSON.parse(file.aiHighlights) : null
          }))

          const analysisRequest: CaseAnalysisRequest = {
            assessmentId: assessment.id,
            caseData: {
              ...caseData,
              evidence: evidenceData
            }
          }

          const analysisResult = await analyzeCaseWithChatGPT(analysisRequest)

          await prisma.assessment.update({
            where: { id: assessment.id },
            data: {
              chatgptAnalysis: JSON.stringify(analysisResult),
              chatgptAnalysisDate: new Date()
            }
          })
        }
      } catch (analysisError: any) {
        logger.error('Failed to generate ChatGPT analysis on accept', { error: analysisError.message })
      }
    }

    const rationale =
      decision === 'reject' && declineReason
        ? notes
          ? `${declineReason}: ${notes}`
          : declineReason
        : notes || null

    await syncDecisionMemoryForAssessment({
      assessmentId: existingLead.assessmentId,
      attorneyId,
      attorneyDecision: decision,
      attorneyRationale: rationale,
      ...(decision === 'reject'
        ? { outcomeStatus: 'lost', outcomeNotes: rationale }
        : {})
    })
    await calculateAttorneyReputationScore(attorneyId).catch((err: any) => {
      logger.warn('Failed to recalculate attorney reputation after lead decision', { error: err?.message, attorneyId })
    })

    void emitLeadDecided(attorneyId, {
      assessmentId: existingLead.assessmentId,
      leadId: existingLead.id,
      decision,
    })

    res.json(lead)
  } catch (error: any) {
    logger.error('Failed to update lead decision', { error: error.message })
    res.status(500).json({ error: 'Failed to update lead decision' })
  }
})

// Transfer an accepted lead to another attorney in the same firm
router.post('/leads/:leadId/transfer', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { attorneyId: targetAttorneyId } = req.body

    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    if (!targetAttorneyId) {
      return res.status(400).json({ error: 'Target attorney is required' })
    }

    const currentAttorney = await prisma.attorney.findFirst({
      where: { email: req.user.email }
    })

    if (!currentAttorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    if (!currentAttorney.lawFirmId) {
      return res.status(404).json({ error: 'No law firm associated with this attorney' })
    }

    const lead = await prisma.leadSubmission.findUnique({
      where: { id: leadId }
    })

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' })
    }

    if (lead.assignedAttorneyId !== currentAttorney.id) {
      return res.status(403).json({ error: 'Only the assigned attorney can transfer this lead' })
    }

    const targetAttorney = await prisma.attorney.findUnique({
      where: { id: targetAttorneyId }
    })

    if (!targetAttorney || targetAttorney.lawFirmId !== currentAttorney.lawFirmId) {
      return res.status(404).json({ error: 'Target attorney not found in your firm' })
    }

    const updated = await prisma.leadSubmission.update({
      where: { id: leadId },
      data: {
        assignedAttorneyId: targetAttorney.id,
        assignmentType: 'exclusive'
      }
    })
    // The accepted offer is what grants a case's attorney read and write, so it
    // has to stop granting it once the case belongs to someone else.
    await prisma.introduction.updateMany({
      where: { assessmentId: lead.assessmentId, attorneyId: currentAttorney.id, status: 'ACCEPTED' },
      data: { status: 'TRANSFERRED' },
    })
    await moveCaseChatToAttorney({
      assessmentId: lead.assessmentId,
      leadId: lead.id,
      fromAttorneyId: currentAttorney.id,
      toAttorneyId: targetAttorney.id,
      fromName: currentAttorney.name,
      toName: targetAttorney.name,
    }).catch((err: Error) =>
      logger.warn('Moving case chat on transfer failed', { leadId, error: err.message }),
    )

    const currentDashboard = await prisma.attorneyDashboard.findUnique({
      where: { attorneyId: currentAttorney.id }
    })

    if (currentDashboard && currentDashboard.totalLeadsAccepted > 0) {
      await prisma.attorneyDashboard.update({
        where: { attorneyId: currentAttorney.id },
        data: {
          totalLeadsAccepted: {
            decrement: 1
          }
        }
      })
    }

    await prisma.attorneyDashboard.upsert({
      where: { attorneyId: targetAttorney.id },
      update: {
        totalLeadsAccepted: {
          increment: 1
        }
      },
      create: {
        attorneyId: targetAttorney.id,
        totalLeadsAccepted: 1
      }
    })

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to transfer lead', { error: error.message })
    res.status(500).json({ error: 'Failed to transfer lead' })
  }
})

// Update lead status (consulted/retained/etc.)
router.post('/leads/:leadId/status', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { status } = req.body

    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    const allowedStatuses = ['contacted', 'consulted', 'retained']
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' })
    }

    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email }
    })

    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const attorneyId = attorney.id
    const firmVisibility = await resolveFirmVisibility(req, attorney)

    const existingLead = await prisma.leadSubmission.findUnique({
      where: { id: leadId }
    })

    if (!existingLead) {
      return res.status(404).json({ error: 'Lead not found' })
    }

    const isAssigned = existingLead.assignedAttorneyId === attorneyId
    const intro = await prisma.introduction.findFirst({
      where: {
        assessmentId: existingLead.assessmentId,
        attorneyId
      }
    })

    // Same relationship requirement as the accept/decline endpoint, and for the
    // same reason: `assignmentType === 'shared'` names no attorney and is set on
    // every un-accepted lead. Advancing a lead to 'retained' here assigns it and
    // sets routingLocked, so honouring 'shared' was a second way to claim any
    // unclaimed case by id without ever being offered it.
    // Only a case in hand: a pending offer moved to 'retained' here would claim
    // the case without the accept, its fee or its agreement check.
    let authorized = isAssigned || intro?.status === 'ACCEPTED'
    if (!authorized && firmVisibility.canViewAllCases && firmVisibility.lawFirmId) {
      authorized = await firmHoldsLead(existingLead, firmVisibility.lawFirmId, { caseInHand: true })
    }
    if (!authorized) {
      return res.status(403).json({ error: 'Not authorized to update this lead' })
    }

    const lead = await prisma.leadSubmission.update({
      where: { id: leadId },
      data: {
        status,
        assignedAttorneyId: existingLead.assignedAttorneyId || attorneyId,
        convertedAt: status === 'retained' ? new Date() : existingLead.convertedAt,
        lifecycleState: status === 'retained'
          ? 'engaged'
          : status === 'consulted'
            ? 'consultation_scheduled'
            : 'attorney_matched',
        routingLocked: status === 'retained' ? true : existingLead.routingLocked
      }
    })

    await applyTaskSlaTemplates(attorneyId, existingLead.assessmentId, status)

    if (status === 'retained') {
      const intro = await prisma.introduction.findFirst({
        where: {
          assessmentId: existingLead.assessmentId,
          attorneyId
        },
        select: { id: true }
      })
      const revenueProjection = await buildRevenueProjection(existingLead.assessmentId)
      await recordRoutingEvent(existingLead.assessmentId, intro?.id ?? null, attorneyId, 'revenue_realized', {
        leadId,
        status,
        ...(revenueProjection || {})
      })
      await syncDecisionMemoryForAssessment({
        assessmentId: existingLead.assessmentId,
        attorneyId,
        outcomeStatus: 'retained',
        outcomeNotes: 'Lead marked retained from attorney dashboard status update'
      })

      // Enter the case-management lifecycle: stamp the OPENING stage and
      // auto-generate the Day-1 case opening checklist (retainer, HIPAA,
      // conflict check, LOR, open claim, identify adjuster, SOL deadline, …).
      const actorName = attorney.name || null
      await createCaseOpeningTasks(existingLead.assessmentId, {
        createdById: req.user?.id ?? null,
        createdByName: actorName,
      }).catch((err: any) =>
        logger.warn('Failed to create case opening tasks', { error: err?.message, assessmentId: existingLead.assessmentId })
      )
      await openCaseStage(existingLead.assessmentId, { source: 'attorney' }).catch((err: any) =>
        logger.warn('Failed to open case stage', { error: err?.message, assessmentId: existingLead.assessmentId })
      )
    }

    await calculateAttorneyReputationScore(attorneyId).catch((err: any) => {
      logger.warn('Failed to recalculate attorney reputation after status update', { error: err?.message, attorneyId })
    })

    res.json(lead)
  } catch (error: any) {
    logger.error('Failed to update lead status', { error: error.message })
    res.status(500).json({ error: 'Failed to update lead status' })
  }
})

router.patch('/leads/:leadId/plaintiff-status', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const { status, message } = req.body || {}
    const allowedStatuses = ['INTAKE', 'UNDER_REVIEW', 'FILED', 'NEGOTIATION', 'SETTLED', 'TRIAL', 'CLOSED']
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid plaintiff status' })
    }

    const auth = await getAuthorizedLead(req, leadId)
    if (auth.error) {
      return res.status(auth.error.status).json({ error: auth.error.message })
    }
    const { lead, attorney } = auth

    const previous = await prisma.assessment.findUnique({
      where: { id: lead.assessmentId },
      select: { status: true }
    })
    const assessment = await prisma.assessment.update({
      where: { id: lead.assessmentId },
      data: { status },
      select: { id: true, status: true, userId: true }
    })

    // Re-saving the same status with no note is a no-op for the client; anything
    // else is news they should hear about.
    const note = typeof message === 'string' ? message.trim() : ''
    let clientNotified = false
    if (assessment.userId && (previous?.status !== status || note)) {
      clientNotified = await sendPlaintiffStatusUpdate({
        assessmentId: assessment.id,
        status,
        message: note || null,
        attorneyId: attorney.id,
      }).catch((error: any) => {
        logger.warn('Failed to notify plaintiff of status update', { error: error?.message, leadId })
        return false
      })
    }

    if (message && assessment.userId) {
      await prisma.caseNote.create({
        data: {
          assessmentId: assessment.id,
          authorId: req.user.id,
          authorName: attorney.name || attorney.email || 'Attorney',
          authorEmail: attorney.email,
          noteType: 'client_update',
          message
        }
      }).catch((error: any) => logger.warn('Failed to record plaintiff status note', { error: error?.message, leadId }))
    }

    res.json({ leadId, assessmentId: assessment.id, status: assessment.status, message: message || null, clientNotified, updatedAt: new Date().toISOString() })
  } catch (error: any) {
    logger.error('Failed to update plaintiff status', { error: error.message, leadId: req.params.leadId })
    res.status(500).json({ error: 'Failed to update plaintiff status' })
  }
})

// ROI and Analytics endpoints

// Get ROI dashboard data
router.get('/analytics/roi', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = req.user.id
    const { period = 'monthly', startDate, endDate } = req.query

    const dashboard = await prisma.attorneyDashboard.findUnique({
      where: { attorneyId }
    })

    if (!dashboard) {
      return res.json({
        totalFees: 0,
        totalSpend: 0,
        roi: 0,
        averageFee: 0,
        conversionRate: 0
      })
    }

    // Get lead analytics for the period
    const analytics = await prisma.leadAnalytics.findMany({
      where: {
        attorneyId,
        periodType: period,
        ...(startDate && endDate && {
          periodStart: { gte: new Date(startDate as string) },
          periodEnd: { lte: new Date(endDate as string) }
        })
      },
      orderBy: { periodStart: 'desc' }
    })

    const totalFees = analytics.reduce((sum, a) => sum + a.totalFees, 0)
    const totalSpend = analytics.reduce((sum, a) => sum + a.platformSpend, 0)
    const totalLeads = analytics.reduce((sum, a) => sum + a.totalLeads, 0)
    const totalConverted = analytics.reduce((sum, a) => sum + a.leadsConverted, 0)

    res.json({
      totalFees,
      totalSpend,
      roi: totalSpend > 0 ? (totalFees / totalSpend) : 0,
      averageFee: totalConverted > 0 ? (totalFees / totalConverted) : 0,
      conversionRate: totalLeads > 0 ? (totalConverted / totalLeads) * 100 : 0,
      periodAnalytics: analytics
    })
  } catch (error: any) {
    logger.error('Failed to get ROI analytics', { error: error.message })
    res.status(500).json({ error: 'Failed to get ROI analytics' })
  }
})

// Get conversion funnel metrics
router.get('/analytics/funnel', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = req.user.id
    const { period = 'monthly' } = req.query

    const analytics = await prisma.leadAnalytics.findMany({
      where: {
        attorneyId,
        periodType: period
      },
      orderBy: { periodStart: 'desc' },
      take: 12 // Last 12 periods
    })

    const funnelData = analytics.map(analytics => ({
      period: analytics.periodStart,
      leads: analytics.totalLeads,
      contacted: analytics.leadsAccepted,
      consulted: Math.floor(analytics.leadsAccepted * 0.8), // Estimated
      retained: analytics.leadsConverted,
      conversionRate: analytics.totalLeads > 0 ? 
        (analytics.leadsConverted / analytics.totalLeads) * 100 : 0
    }))

    res.json({
      funnelData,
      averageConversionRate: funnelData.reduce((sum, f) => sum + f.conversionRate, 0) / funnelData.length || 0
    })
  } catch (error: any) {
    logger.error('Failed to get funnel analytics', { error: error.message })
    res.status(500).json({ error: 'Failed to get funnel analytics' })
  }
})

router.get('/analytics/intelligence', authMiddleware, async (req: any, res) => {
  try {
    if (!req.user?.email) {
      return res.status(401).json({ error: 'Authentication required' })
    }

    // JWT stores the User id, while attorney analytics is keyed by the Attorney row.
    // Match the rest of the attorney routes and resolve the attorney by shared email.
    const attorney = await prisma.attorney.findFirst({
      where: { email: req.user.email },
      select: attorneyIdentitySelect
    })
    if (!attorney) {
      return res.status(403).json({ error: 'Attorney profile not found' })
    }

    const leads = await prisma.leadSubmission.findMany({
      where: { assignedAttorneyId: attorney.id },
      orderBy: { submittedAt: 'desc' },
      take: 200,
      select: analyticsLeadSelect
    })

    const assessmentIds = leads.map(lead => lead.assessmentId)
    const [invoices, payments, negotiations] = assessmentIds.length
      ? await Promise.all([
          prisma.billingInvoice.findMany({
            where: { assessmentId: { in: assessmentIds } },
            select: analyticsInvoiceSelect
          }),
          prisma.billingPayment.findMany({
            where: { assessmentId: { in: assessmentIds } },
            select: analyticsPaymentSelect
          }),
          prisma.negotiationEvent.findMany({
            where: { assessmentId: { in: assessmentIds } },
            orderBy: { eventDate: 'asc' },
            select: analyticsNegotiationSelect
          })
        ])
      : [[], [], []]

    const invoicesByAssessment = invoices.reduce<Record<string, number>>((acc, invoice) => {
      acc[invoice.assessmentId] = (acc[invoice.assessmentId] || 0) + (invoice.amount || 0)
      return acc
    }, {})
    const paymentsByAssessment = payments.reduce<Record<string, number>>((acc, payment) => {
      acc[payment.assessmentId] = (acc[payment.assessmentId] || 0) + (payment.amount || 0)
      return acc
    }, {})
    const lastDemandByAssessment = negotiations.reduce<Record<string, number | null>>((acc, event) => {
      if (event.eventType === 'demand') {
        acc[event.assessmentId] = event.amount || null
      }
      return acc
    }, {})
    const lastAcceptedByAssessment = negotiations.reduce<Record<string, number | null>>((acc, event) => {
      if (event.status === 'accepted') {
        acc[event.assessmentId] = event.amount || null
      }
      return acc
    }, {})

    const caseLevel = leads.map(lead => {
      const assessment = lead.assessment as any
      const cost = invoicesByAssessment[lead.assessmentId] || 0
      const outcome = paymentsByAssessment[lead.assessmentId] || 0
      const lastDemand = lastDemandByAssessment[lead.assessmentId] || null
      const lastAccepted = lastAcceptedByAssessment[lead.assessmentId] || null
      const settlementEfficiency = lastDemand && lastAccepted ? Math.round((lastAccepted / lastDemand) * 100) : null
      const durationDays = lead.submittedAt
        ? Math.ceil((Number(lead.convertedAt || new Date()) - Number(lead.submittedAt)) / (1000 * 60 * 60 * 24))
        : null

      return {
        leadId: lead.id,
        assessmentId: lead.assessmentId,
        claimType: assessment?.claimType || 'unknown',
        venueState: assessment?.venueState || null,
        cost,
        outcome,
        durationDays,
        settlementEfficiency
      }
    })

    let firmLevel = null
    if (attorney.lawFirmId) {
      const firmAttorneys = await prisma.attorney.findMany({
        where: { lawFirmId: attorney.lawFirmId },
        select: { id: true, name: true }
      })
      const firmAttorneyIds = firmAttorneys.map(item => item.id)
      const firmAttorneyNameById = Object.fromEntries(firmAttorneys.map(item => [item.id, item.name || 'Unassigned']))
      const firmLeads = await prisma.leadSubmission.findMany({
        where: { assignedAttorneyId: { in: firmAttorneyIds } },
        orderBy: { submittedAt: 'desc' },
        take: 500,
        select: analyticsLeadSelect
      })

      const firmAssessmentIds = firmLeads.map(lead => lead.assessmentId)
      const [firmInvoices, firmPayments, firmInsurance, analytics] = await Promise.all([
        firmAssessmentIds.length
          ? prisma.billingInvoice.findMany({
              where: { assessmentId: { in: firmAssessmentIds } },
              select: analyticsInvoiceSelect
            })
          : Promise.resolve([]),
        firmAssessmentIds.length
          ? prisma.billingPayment.findMany({
              where: { assessmentId: { in: firmAssessmentIds } },
              select: analyticsPaymentSelect
            })
          : Promise.resolve([]),
        firmAssessmentIds.length
          ? prisma.insuranceDetail.findMany({
              where: { assessmentId: { in: firmAssessmentIds }, archivedAt: null },
              select: analyticsInsuranceSelect
            })
          : Promise.resolve([]),
        prisma.leadAnalytics.findMany({
          where: { attorneyId: attorney.id },
          orderBy: { periodStart: 'desc' },
          take: 6,
          select: analyticsForecastSelect
        })
      ])

      const firmInvoiceTotals = firmInvoices.reduce<Record<string, number>>((acc, invoice) => {
        acc[invoice.assessmentId] = (acc[invoice.assessmentId] || 0) + (invoice.amount || 0)
        return acc
      }, {})
      const firmPaymentTotals = firmPayments.reduce<Record<string, number>>((acc, payment) => {
        acc[payment.assessmentId] = (acc[payment.assessmentId] || 0) + (payment.amount || 0)
        return acc
      }, {})

      const profitabilityByCaseType = firmLeads.reduce<Record<string, { revenue: number; cost: number; profit: number; count: number }>>((acc, lead) => {
        const claimType = (lead.assessment as any)?.claimType || 'unknown'
        const revenue = firmPaymentTotals[lead.assessmentId] || 0
        const cost = firmInvoiceTotals[lead.assessmentId] || 0
        const entry = acc[claimType] || { revenue: 0, cost: 0, profit: 0, count: 0 }
        entry.revenue += revenue
        entry.cost += cost
        entry.profit += revenue - cost
        entry.count += 1
        acc[claimType] = entry
        return acc
      }, {})

      const attorneyPerformance = firmLeads.reduce<Record<string, { name: string; total: number; retained: number }>>((acc, lead) => {
        const key = lead.assignedAttorneyId || 'unassigned'
        const entry = acc[key] || { name: firmAttorneyNameById[key] || 'Unassigned', total: 0, retained: 0 }
        entry.total += 1
        entry.retained += lead.status === 'retained' ? 1 : 0
        acc[key] = entry
        return acc
      }, {})

      const roiByInsurer = firmInsurance.reduce<Record<string, { revenue: number; cost: number; roi: number }>>((acc, item) => {
        const key = item.carrierName || 'Unknown'
        const revenue = firmPaymentTotals[item.assessmentId] || 0
        const cost = firmInvoiceTotals[item.assessmentId] || 0
        const entry = acc[key] || { revenue: 0, cost: 0, roi: 0 }
        entry.revenue += revenue
        entry.cost += cost
        entry.roi = entry.cost > 0 ? entry.revenue / entry.cost : 0
        acc[key] = entry
        return acc
      }, {})

      const roiByAdjuster = firmInsurance.reduce<Record<string, { revenue: number; cost: number; roi: number }>>((acc, item) => {
        const key = item.adjusterName || 'Unknown'
        const revenue = firmPaymentTotals[item.assessmentId] || 0
        const cost = firmInvoiceTotals[item.assessmentId] || 0
        const entry = acc[key] || { revenue: 0, cost: 0, roi: 0 }
        entry.revenue += revenue
        entry.cost += cost
        entry.roi = entry.cost > 0 ? entry.revenue / entry.cost : 0
        acc[key] = entry
        return acc
      }, {})

      const roiByVenue = firmLeads.reduce<Record<string, { revenue: number; cost: number; roi: number }>>((acc, lead) => {
        const venue = (lead.assessment as any)?.venueState || 'Unknown'
        const revenue = firmPaymentTotals[lead.assessmentId] || 0
        const cost = firmInvoiceTotals[lead.assessmentId] || 0
        const entry = acc[venue] || { revenue: 0, cost: 0, roi: 0 }
        entry.revenue += revenue
        entry.cost += cost
        entry.roi = entry.cost > 0 ? entry.revenue / entry.cost : 0
        acc[venue] = entry
        return acc
      }, {})
      const avgFees = analytics.length
        ? analytics.reduce((sum, item) => sum + item.totalFees, 0) / analytics.length
        : 0
      const avgSpend = analytics.length
        ? analytics.reduce((sum, item) => sum + item.platformSpend, 0) / analytics.length
        : 0
      const forecast = {
        nextQuarterFees: Math.round(avgFees * 3),
        nextQuarterSpend: Math.round(avgSpend * 3),
        projectedRoi: avgSpend > 0 ? avgFees / avgSpend : 0
      }

      firmLevel = {
        profitabilityByCaseType,
        attorneyPerformance,
        roiByInsurer,
        roiByVenue,
        roiByAdjuster,
        forecast
      }
    }

    res.json({
      caseLevel,
      firmLevel
    })
  } catch (error: any) {
    logger.error('Failed to load analytics intelligence', { error: error.message })
    res.status(500).json({ error: 'Failed to load analytics intelligence' })
  }
})

// --- Attorney Messaging ---

// Get attorney's chat rooms (plaintiff conversations)
router.get('/messaging/chat-rooms', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const chatRooms = await prisma.chatRoom.findMany({
      where: { attorneyId: attorney.id },
      select: chatRoomSummarySelect,
      orderBy: { lastMessageAt: 'desc' }
    })

    const assessmentIds = chatRooms.map(r => r.assessmentId).filter(Boolean) as string[]
    const roomIds = chatRooms.map(r => r.id)
    const [leadRows, unreadByRoom] = await Promise.all([
      assessmentIds.length > 0
        ? prisma.leadSubmission.findMany({
            where: { assessmentId: { in: assessmentIds } },
            select: { id: true, assessmentId: true }
          })
        : Promise.resolve([]),
      roomIds.length > 0
        ? prisma.message.groupBy({
            by: ['chatRoomId'],
            where: {
              chatRoomId: { in: roomIds },
              senderType: 'user',
              isRead: false
            },
            _count: { id: true }
          })
        : Promise.resolve([])
    ])
    const leadByAssessment: Record<string, string> = Object.fromEntries(
      leadRows.map(l => [l.assessmentId, l.id])
    )
    const unreadMap = Object.fromEntries(unreadByRoom.map(u => [u.chatRoomId, u._count.id]))

    const parsed = await Promise.all(chatRooms.map(async room => {
      const lastMessage = room.messages[0]
        ? { content: room.messages[0].content, senderType: room.messages[0].senderType, createdAt: room.messages[0].createdAt }
        : null
      // CP-572: keep the sender's original wording — do not auto-translate chat bodies.
      return {
        id: room.id,
        leadId: room.assessmentId ? leadByAssessment[room.assessmentId] : null,
        plaintiff: room.user
          ? {
              id: room.user.id,
              name: `${room.user.firstName || ''} ${room.user.lastName || ''}`.trim() || 'Plaintiff',
              email: room.user.email,
              avatar: room.user.avatar || null,
            }
          : null,
        assessment: room.assessment,
        lastMessage,
        lastMessageAt: room.lastMessageAt,
        unreadCount: unreadMap[room.id] || 0
      }
    }))

    res.json(parsed)
  } catch (error: any) {
    logger.error('Failed to load attorney chat rooms', { error: error.message })
    res.status(500).json({ error: 'Failed to load chat rooms' })
  }
})

// Get unread message count for attorney
router.get('/messaging/unread-count', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth

    const count = await prisma.message.count({
      where: {
        chatRoom: { attorneyId: attorney.id },
        senderType: 'user',
        isRead: false
      }
    })

    res.json({ unreadCount: count })
  } catch (error: any) {
    logger.error('Failed to get unread count', { error: error.message })
    res.status(500).json({ error: 'Failed to get unread count' })
  }
})

// Get or create chat room for lead (userId from assessment)
router.post('/messaging/chat-room', authMiddleware, async (req: any, res) => {
  try {
    const { assessmentId } = req.body
    const auth = await getMessagingActor(req, assessmentId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const { attorney } = auth
    let { userId } = req.body

    // The attorney UI doesn't always have the plaintiff's user id loaded on the
    // lead (some lists omit the nested user object), which previously made chat
    // wrongly report "no account". Resolve the plaintiff's user id from the
    // assessment when it isn't supplied so messaging works whenever the case is
    // linked to an account.
    if (!userId && assessmentId) {
      const assessment = await prisma.assessment.findUnique({
        where: { id: assessmentId },
        select: { userId: true },
      })
      userId = assessment?.userId || undefined
    }

    if (!userId) {
      return res.status(409).json({ error: 'This plaintiff has not created an account yet, so in-app messaging is unavailable.' })
    }

    let chatRoom = await prisma.chatRoom.findUnique({
      where: { userId_attorneyId: { userId, attorneyId: attorney.id } },
      select: chatRoomDetailSelect
    })

    if (!chatRoom) {
      chatRoom = await prisma.chatRoom.create({
        data: { userId, attorneyId: attorney.id, assessmentId },
        select: chatRoomDetailSelect
      })
    }

    chatRoom.messages = (chatRoom.messages as any[]).reverse()

    // CP-572: return original message text as the sender typed it.
    const attorneyProfile = await prisma.attorneyProfile.findUnique({
      where: { attorneyId: attorney.id },
      select: { photoUrl: true },
    })

    res.json({
      chatRoomId: chatRoom.id,
      plaintiff: chatRoom.user
        ? {
            id: chatRoom.user.id,
            name: `${chatRoom.user.firstName || ''} ${chatRoom.user.lastName || ''}`.trim() || 'Plaintiff',
            email: chatRoom.user.email,
            avatar: chatRoom.user.avatar || null,
          }
        : null,
      attorney: {
        id: attorney.id,
        name: attorney.name,
        photoUrl: attorneyProfile?.photoUrl || null,
      },
      assessment: chatRoom.assessment,
      messages: chatRoom.messages,
      lastMessageAt: chatRoom.lastMessageAt
    })
  } catch (error: any) {
    logger.error('Failed to get/create chat room', { error: error.message })
    res.status(500).json({ error: 'Failed to get or create chat room' })
  }
})

// Get messages for chat room (attorney must own room)
router.get('/messaging/chat-room/:chatRoomId/messages', authMiddleware, async (req: any, res) => {
  try {
    const { chatRoomId } = req.params
    const auth = await getChatRoomActor(req, chatRoomId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 100)
    const offset = parseInt(req.query.offset as string) || 0

    const chatRoom = await prisma.chatRoom.findFirst({
      where: { id: chatRoomId, attorneyId: auth.attorney.id },
      select: {
        id: true,
        user: { select: { avatar: true, firstName: true, lastName: true } },
      },
    })
    if (!chatRoom) return res.status(404).json({ error: 'Chat room not found' })

    const [messages, attorneyProfile] = await Promise.all([
      prisma.message.findMany({
        where: { chatRoomId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        select: chatMessageSelect,
      }),
      prisma.attorneyProfile.findUnique({
        where: { attorneyId: auth.attorney.id },
        select: { photoUrl: true },
      }),
    ])
    messages.reverse()

    // CP-572: keep original `content`; attach English contentTranslated for non-English plaintiff messages.
    const decorated = await decorateMessagesForReader(messages as any[], 'en', 'attorney')
    // Array response kept for older clients; participants added for chat avatars.
    res.json({
      messages: decorated,
      participants: {
        plaintiff: {
          avatar: chatRoom.user?.avatar || null,
          name:
            `${chatRoom.user?.firstName || ''} ${chatRoom.user?.lastName || ''}`.trim() ||
            'Plaintiff',
        },
        attorney: {
          photoUrl: attorneyProfile?.photoUrl || null,
          name: auth.attorney.name || null,
        },
      },
    })
  } catch (error: any) {
    logger.error('Failed to load messages', { error: error.message })
    res.status(500).json({ error: 'Failed to load messages' })
  }
})

// Send message as attorney
router.post('/messaging/send', authMiddleware, firmGate('message'), async (req: any, res) => {
  try {
    const { chatRoomId, content, messageType } = req.body
    if (!chatRoomId || !content?.trim()) return res.status(400).json({ error: 'chatRoomId and content required' })
    const auth = await getChatRoomActor(req, String(chatRoomId))
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })
    const trimmedContent = String(content).trim()
    if (trimmedContent.length > 2000) {
      return res.status(400).json({ error: 'Message is too long (max 2000 characters)' })
    }

    const chatRoom = await prisma.chatRoom.findFirst({
      where: { id: chatRoomId, attorneyId: auth.attorney.id },
      select: chatRoomOwnershipSelect
    })
    if (!chatRoom) return res.status(404).json({ error: 'Chat room not found' })
    const viaSms = req.body?.channel === 'sms'
    const smsAssessmentId = viaSms
      ? (await prisma.chatRoom.findUnique({ where: { id: chatRoomId }, select: { assessmentId: true } }))?.assessmentId ?? null
      : null
    if (viaSms && !smsAssessmentId) {
      return res.status(400).json({ error: 'This conversation is not linked to a case, so it cannot be sent by text.' })
    }

    const message = await prisma.message.create({
      data: {
        chatRoomId,
        senderId: auth.staff ? auth.staff.userId : auth.attorney.id,
        senderType: 'attorney',
        content: trimmedContent,
        messageType: messageType || 'text',
        ...(auth.staff
          ? {
              metadata: JSON.stringify({
                sentByUserId: auth.staff.userId,
                sentByName: auth.staff.name,
                onBehalfOfAttorneyId: auth.attorney.id,
              }),
            }
          : {}),
      },
      select: {
        id: true,
        content: true,
        senderType: true,
        createdAt: true
      }
    })

    await prisma.chatRoom.update({
      where: { id: chatRoomId },
      data: { lastMessageAt: new Date() }
    })

    // Notify the plaintiff that their attorney sent a message. The in-app message
    // bell already reflects unread counts, but without an email/notification a
    // plaintiff who isn't actively on the site never learns a message arrived.
    try {
      const room = await prisma.chatRoom.findUnique({
        where: { id: chatRoomId },
        select: {
          userId: true,
          assessmentId: true,
          user: { select: { email: true, firstName: true, preferredLanguage: true } },
        },
      })
      if (room?.user?.email) {
        const attorneyName = auth.attorney.name || 'Your attorney'
        const plaintiffName = room.user.firstName || 'there'
        const lang = normalizeLanguageCode(room.user.preferredLanguage)
        const rawPreview =
          content.trim().length > 300 ? `${content.trim().slice(0, 297)}…` : content.trim()
        const preview = await translatePreviewForLanguage(rawPreview, lang, 'en')
        const messagingLink = webUrl('/messaging')
        const emailCopy = MESSAGE_EMAIL_I18N[lang]
        await deliverDirectNotification({
          type: 'email',
          recipient: room.user.email,
          subject: emailCopy.subject(attorneyName),
          message: emailCopy.body({
            plaintiffName,
            attorneyName,
            preview,
            link: messagingLink,
          }),
          userId: room.userId || null,
          assessmentId: room.assessmentId || null,
          role: 'plaintiff',
          replyTo: auth.attorney.email || null,
          fromName: attorneyName,
          metadata: {
            eventType: 'attorney_message',
            chatRoomId,
            assessmentId: room.assessmentId || null,
            link: messagingLink,
            language: lang,
          },
        })
      }
    } catch (notifyErr: any) {
      logger.warn('Failed to notify plaintiff of attorney message', {
        error: notifyErr?.message,
        chatRoomId,
      })
    }

    // The message is already in the thread; the text is a copy of it. A failed
    // text is reported alongside the saved message rather than as a failed send,
    // or a retry would post the message to the thread twice.
    let sms: { ok: true; deliveredTo: string } | { ok: false; error: string } | undefined
    if (smsAssessmentId) {
      const from = auth.staff?.name || auth.attorney.name || 'Your attorney'
      const body = trimmedContent.length > 480 ? `${trimmedContent.slice(0, 477)}...` : trimmedContent
      const texted = await textClient(
        smsAssessmentId,
        `${from}: ${body}\nReply in your ClearCaseIQ messages: ${webUrl('/messaging')} Reply STOP to opt out.`,
      )
      sms = texted.ok ? { ok: true, deliveredTo: texted.deliveredTo } : { ok: false, error: texted.error }
      if (!texted.ok) logger.warn('Messenger SMS not delivered', { chatRoomId, status: texted.status })
    }

    res.status(201).json({
      messageId: message.id,
      chatRoomId,
      content: message.content,
      senderType: message.senderType,
      createdAt: message.createdAt,
      ...(sms ? { sms } : {}),
    })
  } catch (error: any) {
    logger.error('Failed to send message', { error: error.message })
    res.status(500).json({ error: 'Failed to send message' })
  }
})

// Mark messages as read (attorney read plaintiff messages)
router.put('/messaging/chat-room/:chatRoomId/read', authMiddleware, async (req: any, res) => {
  try {
    const { chatRoomId } = req.params
    const auth = await getChatRoomActor(req, chatRoomId)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const chatRoom = await prisma.chatRoom.findFirst({
      where: { id: chatRoomId, attorneyId: auth.attorney.id },
      select: chatRoomOwnershipSelect
    })
    if (!chatRoom) return res.status(404).json({ error: 'Chat room not found' })

    await prisma.message.updateMany({
      where: { chatRoomId, senderType: 'user', isRead: false },
      data: { isRead: true, readAt: new Date() }
    })

    res.json({ success: true })
  } catch (error: any) {
    logger.error('Failed to mark messages read', { error: error.message })
    res.status(500).json({ error: 'Failed to mark messages read' })
  }
})

// Message templates for attorneys
const MESSAGE_TEMPLATES = [
  { id: 'request_police_report', label: 'Request police report', text: 'Hi, could you please upload a copy of the police report from your accident? This will help us build a stronger case.' },
  { id: 'request_medical_bills', label: 'Request medical bills', text: 'Please upload your medical bills and records so we can accurately assess your damages.' },
  { id: 'schedule_consultation', label: 'Schedule consultation', text: 'I\'d like to schedule a consultation to discuss your case. What times work best for you this week?' },
  { id: 'follow_up_reminder', label: 'Follow-up reminder', text: 'Just following up on my previous message. Please let me know when you have a chance to respond.' }
]

router.get('/messaging/templates', authMiddleware, async (req: any, res) => {
  try {
    const auth = await getAttorneyFromReq(req)
    if (auth.error) return res.status(auth.error.status).json({ error: auth.error.message })

    const leadId = typeof req.query?.leadId === 'string' ? req.query.leadId : null
    if (!leadId) {
      return res.json(MESSAGE_TEMPLATES)
    }

    const leadAuth = await getAuthorizedLead(req, leadId)
    if (leadAuth.error) {
      return res.status(leadAuth.error.status).json({ error: leadAuth.error.message })
    }

    const summary = await buildCaseCommandCenter({
      assessmentId: leadAuth.lead.assessmentId,
      leadId: leadAuth.lead.id,
    })
    const templates = buildCaseAwareMessageTemplates(summary)
    res.json(templates)
  } catch (error: any) {
    logger.error('Failed to load message templates', { error: error.message })
    res.status(500).json({ error: 'Failed to load templates' })
  }
})

// ---------------------------------------------------------------------------
// Attorney notifications feed (powers the in-app notifications bell).
// Reads standardized in-app Notification rows whose `type` starts with `attorney.`.
// ---------------------------------------------------------------------------
// Notifications are SYSTEM-generated events only. Human-to-human communication
// (client/plaintiff messages, colleague @mentions) is NOT a notification — it
// lives in Messages (its own unread bell/badge) and the Activity page. Excluding
// these keeps the two surfaces distinct and avoids double-counting unread state.
const HUMAN_NOTIFICATION_TYPES = [
  'attorney.new_message',
  'attorney.plaintiff_replied',
  'attorney.mention',
]

const attorneyNotificationWhere = (userId: string) => ({
  userId,
  type: { startsWith: 'attorney.', notIn: HUMAN_NOTIFICATION_TYPES },
})

function serializeAttorneyNotification(n: {
  id: string
  type: string
  subject: string | null
  message: string | null
  metadata: string | null
  readAt: Date | null
  createdAt: Date
}) {
  let link: string | null = null
  let leadId: string | null = null
  let assessmentId: string | null = null
  if (n.metadata) {
    try {
      const meta = JSON.parse(n.metadata)
      if (typeof meta?.link === 'string') link = meta.link
      if (typeof meta?.leadId === 'string') leadId = meta.leadId
      if (typeof meta?.assessmentId === 'string') assessmentId = meta.assessmentId
    } catch {}
  }
  return {
    id: n.id,
    type: n.type,
    title: n.subject || 'Notification',
    body: n.message || '',
    link,
    leadId,
    assessmentId,
    read: !!n.readAt,
    createdAt: n.createdAt,
  }
}

type SerializedAttorneyNotification = ReturnType<typeof serializeAttorneyNotification>

/**
 * Which case each notification is about, so the bell can group by case.
 * One lookup for the whole page; notifications about no case (or a case this
 * query cannot resolve) get `caseKey: null` and are grouped as general.
 */
async function withCaseLabels(items: SerializedAttorneyNotification[]) {
  const leadIdOf = (n: SerializedAttorneyNotification) =>
    n.leadId || n.link?.match(/\/attorney-dashboard\/(?:leadgen\/matches|lead)\/([^/?#]+)/)?.[1] || null
  const leadIds = [...new Set(items.map(leadIdOf).filter(Boolean))] as string[]
  const assessmentIds = [...new Set(items.map((n) => n.assessmentId).filter(Boolean))] as string[]
  if (!leadIds.length && !assessmentIds.length) return items.map((n) => ({ ...n, caseKey: null, caseLabel: null, caseId: null }))

  const leads = await prisma.leadSubmission.findMany({
    where: { OR: [{ id: { in: leadIds } }, { assessmentId: { in: assessmentIds } }] },
    select: {
      id: true,
      assessmentId: true,
      assessment: {
        select: {
          referenceCode: true,
          caseName: true,
          claimType: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    },
  })
  const byLead = new Map(leads.map((l) => [l.id, l]))
  const byAssessment = new Map(leads.map((l) => [l.assessmentId, l]))

  return items.map((n) => {
    const leadId = leadIdOf(n)
    const lead = (leadId && byLead.get(leadId)) || (n.assessmentId && byAssessment.get(n.assessmentId)) || null
    if (!lead) return { ...n, caseKey: null, caseLabel: null, caseId: null }
    return {
      ...n,
      caseKey: lead.id,
      caseLabel: lead.assessment ? resolveCaseName(lead.assessment) : 'Case',
      caseId: lead.assessment?.referenceCode || null,
    }
  })
}

router.get('/notifications', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '30'), 10) || 30, 1), 100)
    const [rows, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: attorneyNotificationWhere(userId),
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: { id: true, type: true, subject: true, message: true, metadata: true, readAt: true, createdAt: true },
      }),
      prisma.notification.count({ where: { ...attorneyNotificationWhere(userId), readAt: null } }),
    ])
    res.json({ notifications: await withCaseLabels(rows.map(serializeAttorneyNotification)), unreadCount })
  } catch (error: any) {
    logger.error('Failed to load attorney notifications', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to load notifications' })
  }
})

router.get('/notifications/unread-count', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const count = await prisma.notification.count({
      where: { ...attorneyNotificationWhere(userId), readAt: null },
    })
    res.json({ count })
  } catch (error: any) {
    logger.error('Failed to load unread notification count', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to load unread count' })
  }
})

router.post('/notifications/:id/read', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const result = await prisma.notification.updateMany({
      where: { id: req.params.id, userId, readAt: null },
      data: { readAt: new Date(), status: 'READ' },
    })
    const unreadCount = await prisma.notification.count({
      where: { ...attorneyNotificationWhere(userId), readAt: null },
    })
    res.json({ updated: result.count, unreadCount })
  } catch (error: any) {
    logger.error('Failed to mark notification read', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to mark read' })
  }
})

router.post('/notifications/read-all', authMiddleware, async (req: any, res) => {
  try {
    const userId = req.user?.id
    if (!userId) return res.status(401).json({ error: 'Authentication required' })
    const result = await prisma.notification.updateMany({
      where: { ...attorneyNotificationWhere(userId), readAt: null },
      data: { readAt: new Date(), status: 'READ' },
    })
    res.json({ updated: result.count, unreadCount: 0 })
  } catch (error: any) {
    logger.error('Failed to mark all notifications read', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to mark all read' })
  }
})

/**
 * Workspace usage beacon (screens, features, heartbeat) for the admin attorney
 * activity report. Events on cases the caller cannot open are dropped.
 */
router.post('/usage', authMiddleware, async (req: any, res) => {
  try {
    const parsed = parseBeacon(req.body)
    if ('error' in parsed) return res.status(400).json({ error: parsed.error })
    if (!req.user?.id || !req.user?.email) return res.status(401).json({ error: 'Authentication required' })

    const attorney = await prisma.attorney.findFirst({ where: { email: req.user.email }, select: { lawFirmId: true } })
    let actor: UsageActor
    if (attorney) {
      actor = { userId: req.user.id, role: 'attorney', lawFirmId: attorney.lawFirmId ?? null }
    } else {
      const member = await (prisma as any).firmMember.findFirst({
        where: { userId: req.user.id, status: 'active' },
        select: { lawFirmId: true, role: true },
      })
      if (!member) return res.status(403).json({ error: 'Attorney or firm staff only' })
      actor = { userId: req.user.id, role: member.role === 'attorney' ? 'attorney' : 'staff', lawFirmId: member.lawFirmId }
    }

    const leadIds = [...new Set(parsed.events.map((e) => ('leadId' in e ? e.leadId : undefined)).filter(Boolean) as string[])]
    const leadAssessments = new Map<string, string>()
    for (const leadId of leadIds) {
      const auth = await getAuthorizedLead(req, leadId, { allowFirmMember: true })
      if (!auth.error && auth.lead?.assessmentId) leadAssessments.set(leadId, auth.lead.assessmentId)
    }

    await recordUsage(actor, parsed.events, leadAssessments)
    res.status(204).end()
  } catch (error: any) {
    logger.error('Failed to record workspace usage', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to record usage' })
  }
})

// ---------------------------------------------------------------------------
// Firm activity inbox — @mentions of the current user + recent case discussion
// on their assigned matters. Read-only rollup of CaseComment activity.
// ---------------------------------------------------------------------------
router.get('/activity', authMiddleware, async (req: any, res) => {
  try {
    const email = req.user?.email
    const userId = req.user?.id
    if (!email) return res.status(401).json({ error: 'Authentication required' })

    const attorney = await prisma.attorney.findFirst({ where: { email }, select: { id: true } })

    const commentSelect = {
      id: true,
      message: true,
      authorName: true,
      authorEmail: true,
      authorId: true,
      createdAt: true,
      thread: { select: { id: true, title: true, assessmentId: true } },
    } as const

    // 1) Comments that @mention me (any case I've been tagged on).
    const mentionComments = await prisma.caseComment.findMany({
      where: { mentions: { contains: email, mode: 'insensitive' } },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: commentSelect,
    })

    // 2) Recent discussion on my assigned cases (excluding my own comments).
    let assignedAssessmentIds: string[] = []
    if (attorney) {
      const myLeads = await prisma.leadSubmission.findMany({
        where: { assignedAttorneyId: attorney.id, routingLocked: true },
        select: { assessmentId: true },
      })
      assignedAssessmentIds = Array.from(new Set(myLeads.map((l) => l.assessmentId).filter(Boolean))) as string[]
    }
    const discussionComments = assignedAssessmentIds.length
      ? await prisma.caseComment.findMany({
          where: {
            thread: { assessmentId: { in: assignedAssessmentIds } },
            ...(userId ? { NOT: { authorId: userId } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 40,
          select: commentSelect,
        })
      : []

    // Resolve leadId + case display name for every referenced assessment.
    const allAssessmentIds = Array.from(
      new Set(
        [...mentionComments, ...discussionComments]
          .map((c) => c.thread?.assessmentId)
          .filter(Boolean) as string[],
      ),
    )
    const [leads, assessments] = await Promise.all([
      allAssessmentIds.length
        ? prisma.leadSubmission.findMany({
            where: { assessmentId: { in: allAssessmentIds } },
            select: { id: true, assessmentId: true },
          })
        : Promise.resolve([] as Array<{ id: string; assessmentId: string | null }>),
      allAssessmentIds.length
        ? prisma.assessment.findMany({
            where: { id: { in: allAssessmentIds } },
            select: {
              id: true,
              claimType: true,
              caseName: true,
              user: { select: { firstName: true, lastName: true } },
            },
          })
        : Promise.resolve([] as any[]),
    ])
    const leadIdByAssessment = new Map<string, string>()
    for (const l of leads) if (l.assessmentId) leadIdByAssessment.set(l.assessmentId, l.id)
    const caseInfoByAssessment = new Map<string, { name: string; claimType: string | null }>()
    for (const a of assessments) {
      caseInfoByAssessment.set(a.id, { name: resolveCaseName(a), claimType: a.claimType || null })
    }

    const serialize = (c: (typeof mentionComments)[number]) => {
      const aid = c.thread?.assessmentId || null
      const leadId = aid ? leadIdByAssessment.get(aid) || null : null
      const info = aid ? caseInfoByAssessment.get(aid) || null : null
      return {
        id: c.id,
        author: c.authorName || c.authorEmail || 'Someone',
        snippet: (c.message || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        threadTitle: c.thread?.title || 'Case discussion',
        caseName: info?.name || 'Case',
        claimType: info?.claimType || null,
        leadId,
        link: leadId ? `/attorney-dashboard/lead/${leadId}/overview` : null,
        at: c.createdAt,
      }
    }

    res.json({
      mentions: mentionComments.map(serialize).filter((m) => m.leadId),
      discussion: discussionComments.map(serialize).filter((m) => m.leadId),
    })
  } catch (error: any) {
    logger.error('Failed to load activity inbox', { error: error.message, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to load activity' })
  }
})

export default router
