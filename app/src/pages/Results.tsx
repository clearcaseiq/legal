import LegalVerificationNotice from '../components/LegalVerificationNotice'
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useParams, Link, useSearchParams } from 'react-router-dom'
import { getApiOrigin } from '../lib/runtimeEnv'
import {
  getAssessment,
  getAssessmentCommandCenter,
  predict,
  calculateSOL,
  associateAssessments,
  getEvidenceFiles,
  getSimilarCaseOutcomes,
  updateAssessment,
  getMedicalChronology,
  getCasePreparation,
  getPlaintiffMedicalReview,
  getSettlementBenchmarks,
  savePlaintiffMedicalReview,
  saveDamageEstimates,
  searchAttorneys,
  getWaveConfig,
  submitCaseForReview,
  requestCaseSubmitOtp,
  checkContactDuplicates,
  type CaseSubmitOtpChallenge,
  type ContactDuplicateCheck,
  getPendingAttorneyBatch,
  approvePendingAttorneyBatch,
  declinePendingAttorneyBatch,
  type PendingAttorneyBatch,
  type PlaintiffMedicalReviewEdit,
  type PlaintiffMedicalReviewPayload,
} from '../lib/api-plaintiff'
import ChatGPTAnalysis from '../components/ChatGPTAnalysis'
import BrandLogo from '../components/BrandLogo'
import TurnstileWidget, { useTurnstile } from '../components/TurnstileWidget'
import { formatPercentage, formatCurrency } from '../lib/formatters'
import { useHeuristics } from '../contexts/HeuristicsContext'
import { UNDOCUMENTED_READINESS_CEILING, type HeuristicsConfig } from '../lib/heuristics'
import { liabilityTier, liabilityConfidenceLevel, LIABILITY_TIER_COPY_KEY } from '../lib/liabilityGrade'
import { buildLiabilityChecklist, hasUploadableGap } from '../lib/liabilityChecklist'
import { coverageNoteKind } from '../lib/coverageNote'
import { formatAttorneyLicensure } from '../lib/attorneyLicensure'
import { isDanglingFragment, isLegacyTruncated } from '../lib/liabilityFactors'
import { AttorneyContactOrder } from '../components/AttorneyContactOrder'
import {
  getResponseSignal,
  promoteToFirst,
  reorderById,
  toContactOrderAttorney,
} from '../lib/attorneyContactOrder'
import { ResultsPanelSkeleton } from '../components/PageSkeletons'
import PlaintiffCaseCommandCenter from '../components/PlaintiffCaseCommandCenter'
import PlaintiffMedicalChronology from '../components/PlaintiffMedicalChronology'
import PlaintiffFactConfirmations from '../components/PlaintiffFactConfirmations'
import InfoDisclosure from '../components/InfoDisclosure'
import EstimateAccuracyStages from '../components/EstimateAccuracyStages'
import CaseFileChecklist from '../components/CaseFileChecklist'
import ResultsContactPrompt from '../components/ResultsContactPrompt'
import { resolveClaimantContact } from '../lib/claimantContact'
import { useLanguage } from '../contexts/LanguageContext'
import { formatPhoneInput, validatePhoneField } from '../lib/phone'
import { isValidEmail } from '../lib/email'
import { getCaseClaimToken, savePendingRegistration } from '../lib/pendingRegistration'
import type { CaseCommandCenter } from '../lib/api'
import { loadPlaintiffSessionSummary } from '../hooks/usePlaintiffSessionSummary'
import { getStoredRole, hasValidAuthToken, getLoginRedirect } from '../lib/auth'
import { formatCalendarDate } from '../lib/calendarDate'
import {
  AlertTriangle,
  CheckCircle,
  Calendar,
  ClipboardList,
  BarChart3,
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  Phone,
  Mail,
  MessageSquare,
  Star,
  Car,
  MapPin,
  DollarSign,
  Shield,
  ShieldCheck,
  User,
  FileText,
  Download,
  Upload,
  Lock,
  Scale,
  Activity,
  TrendingUp,
  Stethoscope,
  Lightbulb,
  Camera,
  Briefcase,
  HelpCircle,
  Eye,
  Pencil,
  Info,
  X,
  ArrowLeft,
} from 'lucide-react'

const NON_CLAIMANT_ROLES = ['attorney', 'admin', 'staff', 'specialist']

/** A session counts as the claimant's own only for a claimant account, never for an admin or attorney testing the flow. */
function isClaimantSession(session: { user?: { role?: string | null } | null } | null | undefined): boolean {
  if (!session?.user) return false
  if (NON_CLAIMANT_ROLES.includes(String(session.user.role || '').toLowerCase())) return false
  const storedRole = getStoredRole()
  return !storedRole || storedRole === 'plaintiff'
}

function initialPlaintiffLoggedInState(): boolean | null {
  try {
    if (typeof window === 'undefined') return null
    if (!hasValidAuthToken()) return false
    const role = getStoredRole()
    if (role === 'attorney' || role === 'admin') return false
    return true
  } catch {
    return false
  }
}

const ResultsSubmittedView = lazy(() =>
  import('../components/ResultsDeferredContent').then((module) => ({ default: module.ResultsSubmittedView }))
)
const ResultsReportDetails = lazy(() =>
  import('../components/ResultsDeferredContent').then((module) => ({ default: module.ResultsReportDetails }))
)

interface Assessment {
  id: string
  claimType: string
  venue?: { state: string; county?: string }
  venueState?: string
  venueCounty?: string
  status: string
  caseStage?: string | null
  closedAt?: string | null
  leadStatus?: string | null
  facts: any
  created_at: string
  submittedForReview?: boolean
  /** Every attorney the case was offered to, oldest first, with their answer. */
  introductions?: Array<{
    id: string
    status: string
    waveNumber?: number
    requestedAt?: string
    respondedAt?: string | null
    attorney?: { id: string; name?: string | null; firmName?: string | null; photoUrl?: string | null }
  }>
  /** Populated once an introduction is ACCEPTED. No contact details here. */
  attorneyMatched?: { id: string; name?: string | null; firmName?: string | null } | null
  latest_prediction?: any
}

interface SimilarCase {
  id: string
  description: string
  venue: string
  injuryType: string
  medicalBills: number
  settlementAmount: number
  duration: string
  keyFactors: string[]
}

type ResultsTab = 'overview' | 'liability' | 'medical' | 'documents' | 'value' | 'attorney'

type TimelineEstimate = {
  label: string
  stage: string
  confidence: 'low' | 'medium' | 'high'
  drivers: string[]
}

const CLAIM_TYPE_LABELS: Record<string, string> = {
    auto: 'auto accident',
    slip_and_fall: 'slip and fall',
    workplace: 'workplace injury',
    medmal: 'medical malpractice',
    dog_bite: 'dog bite',
    product: 'product liability',
    assault: 'assault',
    toxic: 'toxic exposure',
}

const CASE_SUBTYPE_LABELS: Record<string, string> = {
  auto_accident: 'auto accident',
  car_accident: 'car accident',
  motorcycle_accident: 'motorcycle accident',
  bus_accident: 'bus or public transit accident',
  other_vehicle_accident: 'vehicle accident',
    rideshare_accident: 'rideshare accident',
    truck_accident: 'truck accident',
    delivery_vehicle_accident: 'delivery vehicle accident',
    pedestrian_accident: 'pedestrian accident',
    bicycle_accident: 'bicycle accident',
    multi_vehicle_accident: 'multi-vehicle accident',
    rear_end_collision: 'rear-end collision',
    head_on_collision: 'head-on collision',
    left_turn_collision: 'left-turn collision',
    grocery_premises: 'grocery store premises case',
    restaurant_premises: 'restaurant premises case',
    apartment_premises: 'apartment premises case',
    hotel_premises: 'hotel premises case',
    workplace_injury: 'workplace injury',
    birth_injury: 'birth injury malpractice',
    nursing_home_abuse: 'nursing home abuse',
    negligent_security: 'negligent security',
    toxic_exposure: 'toxic exposure',
  // Catch-all bucket. Without this it fell back to the raw slug ("other pi"),
  // which the capitalize style rendered as "Other Pi".
  other_pi: 'personal injury',
  other: 'personal injury',
}

// Passing the `t` translator localizes the label; omitting it keeps the English
// fallback (used where a translator is not in scope, e.g. attorney tags).
function formatClaimTypeLabel(claimType?: string, t?: (key: string) => string) {
  if (!claimType) return t ? t('results.claimTypes.default') : 'personal injury'
  if (t && claimType in CLAIM_TYPE_LABELS) return t(`results.claimTypes.${claimType}`)
  return CLAIM_TYPE_LABELS[claimType] || claimType.replace(/_/g, ' ')
}

function formatCaseSubtypeLabel(caseSubtype?: string, t?: (key: string) => string) {
  if (!caseSubtype) return ''
  if (t && caseSubtype in CASE_SUBTYPE_LABELS) return t(`results.caseSubtypes.${caseSubtype}`)
  return CASE_SUBTYPE_LABELS[caseSubtype] || caseSubtype.replace(/_/g, ' ')
}

function formatVenueLabel(venueState?: string, venueCounty?: string) {
  const normalizedCounty = venueCounty
    ? /county/i.test(venueCounty) ? venueCounty : `${venueCounty} County`
    : ''
  const normalizedState = venueState === 'CA' ? 'CA' : venueState || ''
  return [normalizedCounty, normalizedState].filter(Boolean).join(', ')
}

function normalizeReportText(value?: string | null) {
  return (value ?? '')
    .replace(/\bnarrativ\b/gi, 'narrative')
    .trim()
}

function isLostWageEvidence(file: any) {
  const text = `${file?.category ?? ''} ${file?.originalName ?? ''} ${file?.aiClassification ?? ''} ${file?.aiSummary ?? ''}`.toLowerCase()
  return /\b(wage|wages|lost wages|payroll|pay stub|employer|income|earnings)\b/.test(text)
}

function isDamagesSummaryEvidence(file: any) {
  const text = `${file?.originalName ?? ''} ${file?.aiClassification ?? ''} ${file?.aiSummary ?? ''}`.toLowerCase()
  return /\b(damages summary|economic damages|total economic damages)\b/.test(text)
}

function parseJsonArrayValue(value?: string | null) {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function getDocumentProcessingLabel(t: TFn, file: any) {
  const latestJob = Array.isArray(file?.processingJobs) ? file.processingJobs[0] : null
  if (file?.processingStatus === 'failed' || latestJob?.status === 'failed') return t('results.calc.docCouldNotRead')
  if (file?.processingStatus === 'processing' || latestJob?.status === 'running') return t('results.calc.docReading')
  if (file?.processingStatus === 'completed') {
    return file?.extractedData?.[0]?.isManualReview ? t('results.calc.docNeedsReview') : t('results.calc.docExtracted')
  }
  return t('results.calc.docUploaded')
}

function normalizeExplainability(value: any) {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  return Object.values(value).filter((item) => item && typeof item === 'object')
}

function getMissingDocAction(t: TFn, item: any, assessmentId?: string) {
  const label = String(item?.label ?? '').toLowerCase()
  if (label.includes('hipaa')) {
    const returnPath = assessmentId ? `/results/${assessmentId}` : '/results'
    return {
      label: t('results.calc.completeHipaa'),
      to: `/hipaa-authorization?return=${encodeURIComponent(returnPath)}`,
    }
  }

  const uploadLabel = item?.label ? t('results.calc.uploadItem', { label: String(item.label).toLowerCase() }) : t('results.calc.uploadDocGeneric')
  return {
    label: uploadLabel,
    to: assessmentId ? `/intake2?assessment=${encodeURIComponent(assessmentId)}&step=evidence` : '/intake2?step=evidence',
  }
}

// An uploaded headshot comes back as a server-relative path (/uploads/avatars/…)
// served by the API origin, not the web app. Rendered as a bare <img src> against
// the web origin it 404s and the card silently falls back to initials, so resolve
// relative paths here. Absolute/data URLs pass through untouched.
function resolveAttorneyPhoto(url?: string | null): string {
  if (!url) return ''
  if (/^(blob:|data:|https?:)/i.test(url)) return url
  return `${getApiOrigin()}${url.startsWith('/') ? '' : '/'}${url}`
}

type TFn = (key: string, params?: Record<string, string | number>) => string

function buildTimelineEstimate(t: TFn, params: {
  claimType?: string
  missingDocCount: number
  treatmentGapCount: number
  hasTreatment: boolean
  evidenceCount: number
  severityLevel?: number
  chronologyCount: number
}): TimelineEstimate {
  const ranges: Record<string, [number, number]> = {
    auto: [6, 12],
    slip_and_fall: [8, 14],
    workplace: [6, 12],
    medmal: [18, 30],
    dog_bite: [5, 10],
    product: [12, 24],
    assault: [8, 16],
    toxic: [18, 36],
  }
  const [baseMin, baseMax] = ranges[params.claimType || ''] || [8, 16]
  const missingDocPenalty = params.missingDocCount >= 4 ? 4 : params.missingDocCount >= 2 ? 2 : params.missingDocCount === 1 ? 1 : 0
  const treatmentGapPenalty = params.treatmentGapCount > 0 ? 2 : 0
  const noTreatmentPenalty = params.hasTreatment ? 0 : 2
  const severeCasePenalty = (params.severityLevel || 0) >= 3 ? 4 : 0
  const lowEvidencePenalty = params.evidenceCount === 0 ? 2 : 0
  const chronologyBonus = params.chronologyCount >= 3 ? -1 : 0

  const minMonths = Math.max(3, baseMin + missingDocPenalty + treatmentGapPenalty + noTreatmentPenalty + chronologyBonus)
  const maxMonths = Math.max(
    minMonths + 2,
    baseMax + missingDocPenalty + treatmentGapPenalty + noTreatmentPenalty + severeCasePenalty + lowEvidencePenalty
  )

  const drivers: string[] = []
  if (params.claimType === 'medmal') drivers.push(t('results.calc.timelineDriverMedmal'))
  if (params.missingDocCount > 0) drivers.push(t(params.missingDocCount === 1 ? 'results.calc.timelineDriverMissingDocsOne' : 'results.calc.timelineDriverMissingDocsMany', { count: params.missingDocCount }))
  if (!params.hasTreatment) drivers.push(t('results.calc.timelineDriverNoTreatment'))
  if (params.treatmentGapCount > 0) drivers.push(t('results.calc.timelineDriverGaps'))
  if (drivers.length === 0) drivers.push(t('results.calc.timelineDriverOrganized'))

  const confidence: TimelineEstimate['confidence'] =
    params.missingDocCount === 0 && params.evidenceCount >= 2
      ? 'high'
      : params.missingDocCount <= 2
        ? 'medium'
        : 'low'

  const stage =
    params.missingDocCount > 0
      ? t('results.calc.timelineStageDocCollection')
      : params.hasTreatment
        ? t('results.calc.timelineStageReviewReady')
        : t('results.calc.timelineStageEarlyIntake')

  return {
    label: t('results.calc.monthsRange', { min: minMonths, max: maxMonths }),
    stage,
    confidence,
    drivers
  }
}

function getBaseCaseTypeRange(t: TFn, claimType?: string) {
  const ex = (base: string) => [t(`${base}Ex1`), t(`${base}Ex2`), t(`${base}Ex3`)]
  const auto = {
    label: t('results.calc.baselineAutoLabel'),
    range: '$15,000 - $75,000',
    floor: t('results.calc.baselineAutoFloor'),
    why: t('results.calc.baselineAutoWhy'),
    examples: ex('results.calc.baselineAuto'),
  }
  const slip = {
    label: t('results.calc.baselineSlipLabel'),
    range: '$12,000 - $60,000',
    floor: t('results.calc.baselineSlipFloor'),
    why: t('results.calc.baselineSlipWhy'),
    examples: ex('results.calc.baselineSlip'),
  }
  const ranges: Record<string, {
    label: string
    range: string
    floor: string
    why: string
    examples: string[]
  }> = {
    auto,
    auto_accident: auto,
    slip_and_fall: slip,
    premises: { ...slip, label: t('results.calc.baselinePremisesLabel') },
    dog_bite: {
      label: t('results.calc.baselineDogLabel'),
      range: '$20,000 - $90,000',
      floor: t('results.calc.baselineDogFloor'),
      why: t('results.calc.baselineDogWhy'),
      examples: ex('results.calc.baselineDog'),
    },
    medmal: {
      label: t('results.calc.baselineMedmalLabel'),
      range: '$50,000 - $250,000+',
      floor: t('results.calc.baselineMedmalFloor'),
      why: t('results.calc.baselineMedmalWhy'),
      examples: ex('results.calc.baselineMedmal'),
    },
    nursing_home_abuse: {
      label: t('results.calc.baselineNursingLabel'),
      range: '$50,000 - $250,000+',
      floor: t('results.calc.baselineNursingFloor'),
      why: t('results.calc.baselineNursingWhy'),
      examples: ex('results.calc.baselineNursing'),
    },
    wrongful_death: {
      label: t('results.calc.baselineDeathLabel'),
      range: '$100,000 - $500,000+',
      floor: t('results.calc.baselineDeathFloor'),
      why: t('results.calc.baselineDeathWhy'),
      examples: ex('results.calc.baselineDeath'),
    },
    product: {
      label: t('results.calc.baselineProductLabel'),
      range: '$25,000 - $150,000+',
      floor: t('results.calc.baselineProductFloor'),
      why: t('results.calc.baselineProductWhy'),
      examples: ex('results.calc.baselineProduct'),
    },
  }

  return ranges[claimType || ''] || {
    label: formatClaimTypeLabel(claimType, t),
    range: '$10,000 - $75,000',
    floor: t('results.calc.baselineGenericFloor'),
    why: t('results.calc.baselineGenericWhy'),
    examples: ex('results.calc.baselineGeneric'),
  }
}

function getLiabilityModifierExplanation(t: TFn, params: {
  liabilityScore: number
  comparativeFaultPercent: number
}) {
  const tier = liabilityTier(params.liabilityScore * 100)
  if ((tier === 'very_strong' || tier === 'strong') && params.comparativeFaultPercent < 20) {
    return {
      label: t('results.calc.liabClearerLabel'),
      effect: t('results.calc.liabClearerEffect'),
      range: t('results.calc.liabClearerRange'),
      explanation: t('results.calc.liabClearerExplanation'),
    }
  }

  if (tier === 'moderate' || tier === 'strong' || tier === 'very_strong') {
    return {
      label: t('results.calc.liabMixedLabel'),
      effect: t('results.calc.liabMixedEffect'),
      range: t('results.calc.liabMixedRange'),
      explanation: t('results.calc.liabMixedExplanation'),
    }
  }

  return {
    label: t('results.calc.liabUnclearLabel'),
    effect: t('results.calc.liabUnclearEffect'),
    range: t('results.calc.liabUnclearRange'),
    explanation: t('results.calc.liabUnclearExplanation'),
  }
}

function getInjuryTreatmentModifierExplanation(t: TFn, params: {
  severityLevel?: number
  hasTreatment: boolean
  chronologyCount: number
  treatmentGapCount: number
}) {
  if ((params.severityLevel ?? 0) >= 3) {
    return {
      label: t('results.calc.injHighLabel'),
      effect: t('results.calc.injHighEffect'),
      range: t('results.calc.injHighRange'),
      explanation: t('results.calc.injHighExplanation'),
    }
  }

  if (params.hasTreatment && params.chronologyCount >= 2 && params.treatmentGapCount === 0) {
    return {
      label: t('results.calc.injDocumentedLabel'),
      effect: t('results.calc.injDocumentedEffect'),
      range: t('results.calc.injDocumentedRange'),
      explanation: t('results.calc.injDocumentedExplanation'),
    }
  }

  if (params.treatmentGapCount > 0) {
    return {
      label: t('results.calc.injGapsLabel'),
      effect: t('results.calc.injGapsEffect'),
      range: t('results.calc.injGapsRange'),
      explanation: t('results.calc.injGapsExplanation'),
    }
  }

  return {
    label: t('results.calc.injEarlyLabel'),
    effect: t('results.calc.injEarlyEffect'),
    range: t('results.calc.injEarlyRange'),
    explanation: t('results.calc.injEarlyExplanation'),
  }
}

function getEvidenceModifierExplanation(t: TFn, confidence: string) {
  if (confidence === 'Very high') {
    return {
      label: t('results.calc.evStrongLabel'),
      effect: t('results.calc.evStrongEffect'),
      range: t('results.calc.evStrongRange'),
      explanation: t('results.calc.evStrongExplanation'),
    }
  }

  if (confidence === 'High') {
    return {
      label: t('results.calc.evGoodLabel'),
      effect: t('results.calc.evGoodEffect'),
      range: t('results.calc.evGoodRange'),
      explanation: t('results.calc.evGoodExplanation'),
    }
  }

  if (confidence === 'Medium') {
    return {
      label: t('results.calc.evPartialLabel'),
      effect: t('results.calc.evPartialEffect'),
      range: t('results.calc.evPartialRange'),
      explanation: t('results.calc.evPartialExplanation'),
    }
  }

  return {
    label: t('results.calc.evIntakeLabel'),
    effect: t('results.calc.evIntakeEffect'),
    range: t('results.calc.evIntakeRange'),
    explanation: t('results.calc.evIntakeExplanation'),
  }
}

type ConsumerConfidenceLevel = 'Low' | 'Medium' | 'High'

function getConsumerConfidenceLevel(score: number): ConsumerConfidenceLevel {
  if (score >= 70) return 'High'
  if (score >= 40) return 'Medium'
  return 'Low'
}

function formatStrengthLabel(t: TFn, level: ConsumerConfidenceLevel): string {
  if (level === 'High') return t('results.calc.strengthHigh')
  if (level === 'Medium') return t('results.calc.strengthModerate')
  return t('results.calc.strengthLow')
}

function clampPercent(value: number) {
  return Math.max(0, Math.min(100, Math.round(value)))
}

function scoreLabel(score: number, labels: { high: string; medium: string; low: string }) {
  if (score >= 75) return labels.high
  if (score >= 45) return labels.medium
  return labels.low
}

function formatMatchScore(value: unknown, fallback: number) {
  const numeric = Number(value)
  if (Number.isFinite(numeric) && numeric > 0) {
    return `${numeric > 1 ? Math.round(numeric) : Math.round(numeric * 100)}%`
  }
  return `${fallback}%`
}

function buildAttorneyAcceptanceProbability(params: {
  settlementHigh: number
  settlementLow: number
  liabilityPercent: number
  severityPercent: number
  completenessPercent: number
  hasMedicalRecords: boolean
  hasMedicalBills: boolean
  policyLimitConstrained: boolean
}) {
  const expectedSettlement = Math.max(params.settlementLow, params.settlementHigh * 0.55)
  const expectedFee = expectedSettlement * 0.33
  const estimatedCost = params.severityPercent >= 80 ? 15000 : params.severityPercent >= 60 ? 10000 : 6500
  const feeCostSpread = expectedFee - estimatedCost
  const economicsScore = feeCostSpread >= 25000 ? 30 : feeCostSpread >= 12000 ? 23 : feeCostSpread >= 4000 ? 15 : 6
  const liabilityScore = params.liabilityPercent >= 75 ? 24 : params.liabilityPercent >= 55 ? 16 : 7
  const severityScore = params.severityPercent >= 75 ? 18 : params.severityPercent >= 55 ? 12 : 6
  const documentationScore = Math.min(14, Math.round(params.completenessPercent * 0.14))
  const documentBonus = (params.hasMedicalRecords ? 6 : 0) + (params.hasMedicalBills ? 4 : 0)
  const policyPenalty = params.policyLimitConstrained ? 6 : 0

  return clampPercent(8 + economicsScore + liabilityScore + severityScore + documentationScore + documentBonus - policyPenalty)
}

function hasErTreatmentReported(treatment: any[], parsedFacts: any): boolean {
  const medicalTreatment = parsedFacts?.medicalTreatment || parsedFacts?.caseAcceleration?.medicalTreatment
  if (Array.isArray(medicalTreatment) && medicalTreatment.includes('er')) return true
  return treatment.some((item) => {
    const type = String(item?.type || '').toLowerCase()
    const provider = String(item?.provider || item?.facility || item?.location || '').toLowerCase()
    return type === 'er' || type.includes('emergency') || provider.includes('emergency') || /\ber\b/.test(provider)
  })
}

function hasMriReported(treatment: any[], structuredValuationDrivers: any): boolean {
  const imaging = structuredValuationDrivers?.imaging || []
  if (Array.isArray(imaging) && imaging.includes('mri')) return true
  return treatment.some((item) =>
    (item?.type === 'imaging' && item?.imaging === 'mri') ||
    item?.type === 'mri' ||
    String(item?.imaging || '').includes('mri'),
  )
}

function isRearEndCollision(parsedFacts: any, liabilityFactors: string[]): boolean {
  const crashType = parsedFacts?.liability?.crashType || parsedFacts?.auto?.crashType
  if (crashType === 'rear_end') return true
  const narrative = String(parsedFacts?.incident?.narrative || '').toLowerCase()
  if (/\b(rear[-\s]?end|hit from behind)\b/.test(narrative)) return true
  return liabilityFactors.some((factor) => /rear[-\s]?end/i.test(factor))
}

function buildEstimateConfidenceScore(params: {
  hasMedicalRecords: boolean
  hasMedicalBills: boolean
  hasPoliceReport: boolean
  hasTreatment: boolean
  hasErTreatment: boolean
  hasMri: boolean
  hasInjuryPhotos: boolean
  hasWageLossProof: boolean
  effectiveEvidenceCount: number
  liabilityOutlook: string
  readinessPercent: number
}): number {
  let score = 18
  if (params.hasTreatment) score += 12
  if (params.hasErTreatment) score += 8
  if (params.hasMri) score += 10
  if (params.hasMedicalRecords) score += 18
  if (params.hasMedicalBills) score += 14
  if (params.hasPoliceReport) score += 12
  if (params.hasInjuryPhotos) score += 6
  if (params.hasWageLossProof) score += 6
  if (params.liabilityOutlook === 'strong') score += 10
  else if (params.liabilityOutlook === 'moderate') score += 5
  if (params.effectiveEvidenceCount >= 2) score += 4
  if (params.readinessPercent >= 70) score += 6
  return Math.min(100, Math.max(8, score))
}

function buildAttorneyInterestLevel(params: {
  /** Null when the case has not been scored; contributes no points rather than a made-up midpoint. */
  viability: number | null
  liabilityOutlook: string
  hasErTreatment: boolean
  hasMri: boolean
  isRearEnd: boolean
  hasMedicalRecords: boolean
  hasTreatment: boolean
}): ConsumerConfidenceLevel {
  let points = 0
  if (params.viability != null && params.viability >= 0.65) points += 2
  else if (params.viability != null && params.viability >= 0.45) points += 1
  if (params.liabilityOutlook === 'strong') points += 2
  else if (params.liabilityOutlook === 'moderate') points += 1
  if (params.hasErTreatment || params.hasMri) points += 1
  if (params.isRearEnd) points += 1
  if (params.hasMedicalRecords) points += 1
  if (params.hasTreatment) points += 1
  if (!params.hasMedicalRecords) points -= 1
  if (points >= 5) return 'High'
  if (points >= 3) return 'Medium'
  return 'Low'
}

function getReadinessStatusLabel(t: TFn, score: number, bands: HeuristicsConfig['readinessLabels']): string {
  if (score >= bands.demandGateMin) return t('results.calc.readinessWellPositioned')
  if (score >= bands.strengtheningMin) return t('results.calc.readinessNeedsStrengthening')
  return t('results.calc.readinessEarlyStage')
}

function getTreatmentStrengthLabel(params: {
  hasErTreatment: boolean
  hasMri: boolean
  treatmentCount: number
  chronologyCount: number
}): ConsumerConfidenceLevel {
  if (params.hasMri || params.chronologyCount >= 3) return 'High'
  if (params.hasErTreatment || params.treatmentCount >= 2) return 'Medium'
  if (params.treatmentCount > 0) return 'Medium'
  return 'Low'
}

function upsertMedicalReviewEdit(
  edits: PlaintiffMedicalReviewEdit[],
  eventId: string,
  field: keyof PlaintiffMedicalReviewEdit,
  value: string | boolean,
) {
  const next = [...edits]
  const index = next.findIndex((item) => item.eventId === eventId)
  const current = index >= 0 ? next[index] : { eventId }
  const updated = {
    ...current,
    [field]: value,
  } as PlaintiffMedicalReviewEdit

  if (index >= 0) next[index] = updated
  else next.push(updated)

  return next
}

type SubmitVerifyState = {
  /** 'already_submitted': the server matched a recent case of this type under the same contact. */
  stage: 'duplicate' | 'otp' | 'already_submitted'
  attorneyIds: string[]
  duplicate?: ContactDuplicateCheck
  challenge?: CaseSubmitOtpChallenge
  code: string
  error: string | null
  busy: boolean
  resendAt: number
  /** A resend was refused as too soon; show a live countdown instead of the server's fixed-time message. */
  resendTooSoon?: boolean
}

function contactKey(email: string, phone: string): string {
  return `${email.trim().toLowerCase()}|${phone.replace(/\D/g, '').slice(-10)}`
}

export default function Results() {
  const { t } = useLanguage()
  const { assessmentId } = useParams<{ assessmentId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const reviewRequested = searchParams.get('review') === '1'
  // Dashboard "View Case Report" (and similar) use ?view=report so a submitted
  // case still opens the full snapshot — not the post-submit confirmation page
  // (which prominently offers Supporting Documents / evidence upload).
  const forceReportView = searchParams.get('view') === 'report'
  const cameFromDashboard = searchParams.get('from') === 'dashboard'
  // Full Case Report section tabs can be deep-linked (?tab=liability) so liability
  // tips and Done-from-upload can return to the same Liability Analysis panel.
  const tabFromUrl = searchParams.get('tab')
  // A report opened via the "Copy Link" share URL carries ?share=1 and is
  // presented read-only: recipients can view but not edit estimates, reorder
  // attorneys, or otherwise mutate the case (#12).
  const isSharedReadOnly = searchParams.get('share') === '1'
  const resolvedAssessmentId =
    assessmentId && assessmentId !== 'undefined' && assessmentId !== 'null'
      ? assessmentId
      : undefined
  const [assessment, setAssessment] = useState<Assessment | null>(null)
  const [prediction, setPrediction] = useState<any>(null)
  const [sol, setSol] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(initialPlaintiffLoggedInState)
  const [resubmitLoading, setResubmitLoading] = useState(false)
  const [resubmitMessage, setResubmitMessage] = useState<string | null>(null)
  const [evidenceCount, setEvidenceCount] = useState(0)
  const [evidenceFiles, setEvidenceFiles] = useState<any[]>([])
  const [similarCases, setSimilarCases] = useState<SimilarCase[]>([])
  const [templateCopied, setTemplateCopied] = useState(false)
  const [wageLossForm, setWageLossForm] = useState({
    employerName: '',
    supervisorContact: '',
    positionTitle: '',
    datesMissed: '',
    reasonMissed: '',
    hourlyRate: '',
    typicalHours: '',
    notes: ''
  })
  const [wageLossHydrated, setWageLossHydrated] = useState(false)
  const [wageLossSaving, setWageLossSaving] = useState(false)
  const [wageLossStatus, setWageLossStatus] = useState<string | null>(null)
  const [damageEstimateHydrated, setDamageEstimateHydrated] = useState(false)
  const [damageEstimateForm, setDamageEstimateForm] = useState({
    medicalBillsEstimate: '',
    lostWagesEstimate: '',
    outOfPocketEstimate: '',
    propertyDamageEstimate: '',
    futureTreatmentEstimate: '',
    notes: '',
  })
  const [damageEstimateSaving, setDamageEstimateSaving] = useState(false)
  const [damageEstimateStatus, setDamageEstimateStatus] = useState<string | null>(null)
  const [coachQuestion, setCoachQuestion] = useState('')
  const [coachAnswer, setCoachAnswer] = useState<string | null>(null)
  const [medicalChronology, setMedicalChronology] = useState<any[]>([])
  const heuristics = useHeuristics()
  const [casePreparation, setCasePreparation] = useState<any>(null)
  const [settlementBenchmarks, setSettlementBenchmarks] = useState<any>(null)
  const [plaintiffMedicalReview, setPlaintiffMedicalReview] = useState<PlaintiffMedicalReviewPayload | null>(null)
  const [medicalReviewSaving, setMedicalReviewSaving] = useState(false)
  const [medicalReviewStatus, setMedicalReviewStatus] = useState<string | null>(null)
  const [medicalReviewError, setMedicalReviewError] = useState<string | null>(null)
  const [matchedAttorneys, setMatchedAttorneys] = useState<any[]>([])
  const [attorneySearchLoading, setAttorneySearchLoading] = useState(false)
  // An empty result and a failed request both used to end up as an empty array,
  // so a marketplace with nobody matching this claim was reported to the
  // claimant as "We could not load attorney matches" — an error they cannot fix
  // by retrying, about a problem that is not theirs.
  const [attorneySearchFailed, setAttorneySearchFailed] = useState(false)
  const [rankedAttorneyIds, setRankedAttorneyIds] = useState<string[]>([])
  // Whether the claimant has actually named a first choice. The order itself is
  // always populated — the search returns it ranked — so this is what separates
  // a deliberate pick from the arrival order.
  const [firstChoiceChosen, setFirstChoiceChosen] = useState(false)
  // Attorneys the plaintiff took off the slate. Kept separate from the ranked
  // order so a match refresh can never quietly put a rejected attorney back.
  const [dismissedAttorneyIds, setDismissedAttorneyIds] = useState<string[]>([])
  // Admin-configured wave-1 size caps how many attorney choices the plaintiff
  // sees/ranks in the Case Snapshot popup (#219). Defaults to 3.
  const [waveOneSize, setWaveOneSize] = useState(3)
  const [autoReviewHandled, setAutoReviewHandled] = useState(false)
  const [shareCopied, setShareCopied] = useState(false)
  const [caseSubmittedForReview, setCaseSubmittedForReview] = useState(false)
  const [submitLoading, setSubmitLoading] = useState(false)
  const [sendModalOpen, setSendModalOpen] = useState(false)
  // Soft interstitial shown when a plaintiff sends with no documents: a one-tap
  // informed choice (add records vs. send limited) rather than a hard block.
  const [sendInterstitialOpen, setSendInterstitialOpen] = useState(false)
  const [attorneyInterestWhyOpen, setAttorneyInterestWhyOpen] = useState(false)
  const [contactForm, setContactForm] = useState({ firstName: '', email: '', phone: '', preferredContactMethod: 'text' as 'text' | 'email' })
  const [hipaaAuthorizationComplete, setHipaaAuthorizationComplete] = useState(() =>
    typeof window !== 'undefined' && localStorage.getItem('consent_read_hipaa') === 'true'
  )
  const [sendHipaaConsent, setSendHipaaConsent] = useState(false)
  // The case is disclosed to a firm on the plaintiff's instruction, so what we record
  // is an authorization to share, captured at the moment the case would leave the
  // platform rather than inferred from the Terms.
  const [shareAuthorized, setShareAuthorized] = useState(false)
  const [contactFormError, setContactFormError] = useState<string | null>(null)
  const [contactPhoneError, setContactPhoneError] = useState<string | null>(null)
  // Contact details already on the case (or confirmed by the claimant after a
  // duplicate warning). Editing to anything else on the send screen re-runs the
  // duplicate check before the verification code goes out.
  const confirmedContactKeysRef = useRef<Set<string>>(new Set())
  const [submitVerify, setSubmitVerify] = useState<SubmitVerifyState | null>(null)
  const [resendTick, setResendTick] = useState(0)
  const otpCaptcha = useTurnstile()
  // Human-friendly case reference (e.g. "CCIQ-7Q2K9F") shown after a guest sends
  // their case, so they can quote it to support and find their way back.
  const [caseReferenceCode, setCaseReferenceCode] = useState<string | null>(null)
  // Send modal: collapse heavy/optional steps so the form reads as "send as… + consent + send".
  const [showAttorneyRanking, setShowAttorneyRanking] = useState(false)
  const [showContactEdit, setShowContactEdit] = useState(false)
  const [commandCenter, setCommandCenter] = useState<CaseCommandCenter | null>(null)
  const [activeResultsTab, setActiveResultsTab] = useState<ResultsTab>(() => {
    const initial = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('tab')
      : null
    const valid: ResultsTab[] = ['overview', 'liability', 'medical', 'documents', 'value', 'attorney']
    return initial && (valid as string[]).includes(initial) ? (initial as ResultsTab) : 'overview'
  })
  // Attorneys beyond the plaintiff's own picks are proposed, never contacted, until
  // approved here (SB 37 / Bus. & Prof. Code § 6155(g)).
  const [pendingBatch, setPendingBatch] = useState<PendingAttorneyBatch | null>(null)
  const [pendingBatchSelection, setPendingBatchSelection] = useState<string[]>([])
  const [pendingBatchBusy, setPendingBatchBusy] = useState(false)
  const [pendingBatchError, setPendingBatchError] = useState<string | null>(null)
  const [pendingBatchResolved, setPendingBatchResolved] = useState<'approved' | 'declined' | null>(null)
  const medicalReviewRef = useRef<HTMLDivElement | null>(null)
  const fullReportDetailsRef = useRef<HTMLDetailsElement | null>(null)
  // Invalidate in-flight case-insights polls so a stale GET cannot overwrite a
  // just-confirmed medical review (5s polling raced the confirm POST).
  const caseInsightsRequestIdRef = useRef(0)
  const medicalReviewSavingRef = useRef(false)

  useEffect(() => {
    const valid: ResultsTab[] = ['overview', 'liability', 'medical', 'documents', 'value', 'attorney']
    if (!tabFromUrl || !(valid as string[]).includes(tabFromUrl)) return
    setActiveResultsTab(tabFromUrl as ResultsTab)
    // Liability / Documents / Medical tips live inside the collapsible Full Case Report.
    const openFullReport = () => {
      const el = fullReportDetailsRef.current
      if (el) el.open = true
    }
    openFullReport()
    // Details may mount after the first paint when the report finishes loading.
    const t = window.setTimeout(openFullReport, 80)
    return () => window.clearTimeout(t)
    // Only react to tab URL changes — not assessment reloads — so Confirm Timeline
    // (and similar in-tab actions) are not yanked back to a stale ?tab= value.
  }, [tabFromUrl])

  const parsedFacts = (() => {
    if (typeof assessment?.facts === 'string') {
      try {
        return JSON.parse(assessment.facts)
      } catch {
        return {}
      }
    }
    return assessment?.facts || {}
  })()

  // Intake lets the claimant skip email and phone; ask once more here. Only the
  // browser that filed the case can add them, so only it is asked.
  const claimantContactOnFile = resolveClaimantContact({ facts: parsedFacts })
  const askForContact =
    !!assessment?.id &&
    !isSharedReadOnly &&
    !hasValidAuthToken() &&
    !!getCaseClaimToken(assessment.id) &&
    !claimantContactOnFile.email &&
    !claimantContactOnFile.phone

  const venueState = assessment?.venue?.state || assessment?.venueState || 'Unknown'
  const venueCounty = assessment?.venue?.county || assessment?.venueCounty
  const caseSubtype = parsedFacts?.caseSubtype || parsedFacts?.caseTaxonomy?.caseSubtype || parsedFacts?.intakeData?.caseTaxonomy?.caseSubtype
  const caseSnapshotClaimLabel = formatCaseSubtypeLabel(caseSubtype, t) || formatClaimTypeLabel(assessment?.claimType, t)
  const hasHipaaConsent = parsedFacts?.consents?.hipaa === true || hipaaAuthorizationComplete

  useEffect(() => {
    let cancelled = false
    void getWaveConfig().then((config) => {
      if (!cancelled) setWaveOneSize(Math.max(1, config.maxAttorneysWave1 || 3))
    })
    return () => { cancelled = true }
  }, [])

  const refreshMatchedAttorneys = async () => {
    if (!assessment) return []
    try {
      setAttorneySearchLoading(true)
      const effectiveVenue = venueState && venueState !== 'Unknown' ? venueState : undefined
      const data = await searchAttorneys({
        venue: effectiveVenue,
        claim_type: assessment.claimType,
        limit: Math.max(waveOneSize, 3)
      })
      const list = (Array.isArray(data) ? data : (data?.attorneys ?? [])).slice(0, Math.max(waveOneSize, 3))
      setMatchedAttorneys(list)
      setAttorneySearchFailed(false)
      const defaultIds = list.map((attorney: any) => attorney.id || attorney.attorney_id).filter(Boolean)
      // If the plaintiff already customized their attorney order (persisted on the
      // assessment when they sent it for review), preserve that order instead of
      // resetting to the default match ranking — otherwise the case report shows
      // the wrong choice order (#189).
      const savedRankedIds = Array.isArray(parsedFacts?.plaintiffAttorneyPreferences?.rankedAttorneyIds)
        ? (parsedFacts.plaintiffAttorneyPreferences.rankedAttorneyIds as string[]).filter(Boolean)
        : []
      const savedDismissedIds = Array.isArray(parsedFacts?.plaintiffAttorneyPreferences?.dismissedAttorneyIds)
        ? (parsedFacts.plaintiffAttorneyPreferences.dismissedAttorneyIds as string[]).filter(Boolean)
        : []
      const rejectedIds = new Set([...dismissedAttorneyIds, ...savedDismissedIds])
      if (savedDismissedIds.length > 0) {
        setDismissedAttorneyIds((current) => [...new Set([...current, ...savedDismissedIds])])
      }
      const orderedIds = savedRankedIds.length > 0
        ? [
            ...savedRankedIds.filter((id) => defaultIds.includes(id)),
            ...defaultIds.filter((id: string) => !savedRankedIds.includes(id)),
          ]
        : defaultIds
      setRankedAttorneyIds(orderedIds.filter((id: string) => !rejectedIds.has(id)).slice(0, waveOneSize))
      return list
    } catch {
      setMatchedAttorneys([])
      setRankedAttorneyIds([])
      setAttorneySearchFailed(true)
      return []
    } finally {
      setAttorneySearchLoading(false)
    }
  }

  const loadPendingAttorneyBatch = useCallback(async () => {
    if (!resolvedAssessmentId || isSharedReadOnly) return
    try {
      const pending = await getPendingAttorneyBatch(resolvedAssessmentId)
      setPendingBatch(pending)
      setPendingBatchSelection(pending ? pending.attorneys.map((a) => a.id) : [])
    } catch {
      // A missing or unauthorized proposal simply means there is nothing to approve.
      setPendingBatch(null)
    }
  }, [resolvedAssessmentId, isSharedReadOnly])

  useEffect(() => {
    void loadPendingAttorneyBatch()
  }, [loadPendingAttorneyBatch])

  const togglePendingBatchAttorney = (attorneyId: string) => {
    setPendingBatchError(null)
    setPendingBatchSelection((current) =>
      current.includes(attorneyId)
        ? current.filter((id) => id !== attorneyId)
        : [...current, attorneyId]
    )
  }

  const handleApprovePendingBatch = async () => {
    if (!resolvedAssessmentId || pendingBatchSelection.length === 0) {
      setPendingBatchError('Select at least one attorney, or choose Do not contact anyone.')
      return
    }
    try {
      setPendingBatchBusy(true)
      setPendingBatchError(null)
      // Preserve the proposed order for the attorneys the plaintiff kept.
      const ordered = (pendingBatch?.attorneys ?? [])
        .map((a) => a.id)
        .filter((id) => pendingBatchSelection.includes(id))
      await approvePendingAttorneyBatch(resolvedAssessmentId, ordered)
      setPendingBatch(null)
      setPendingBatchResolved('approved')
    } catch (err: any) {
      setPendingBatchError(err?.response?.data?.error || 'We could not save your choice. Please try again.')
    } finally {
      setPendingBatchBusy(false)
    }
  }

  const handleDeclinePendingBatch = async () => {
    if (!resolvedAssessmentId) return
    try {
      setPendingBatchBusy(true)
      setPendingBatchError(null)
      await declinePendingAttorneyBatch(resolvedAssessmentId)
      setPendingBatch(null)
      setPendingBatchResolved('declined')
    } catch (err: any) {
      setPendingBatchError(err?.response?.data?.error || 'We could not save your choice. Please try again.')
    } finally {
      setPendingBatchBusy(false)
    }
  }

  // Deliberately not gated on the medical-timeline review, which used to send a
  // pending case to the review card instead of opening this. It interrupted at
  // the point of highest intent, and "Skip for now" sat on that card — so it
  // collected confirmations from people who would have given them anyway, and
  // cost the ones who abandoned instead of clicking through.
  //
  // Nothing downstream needs it: the pre-routing gate does not read the review
  // status, and the chronology marks every event documented, estimated or
  // needs_review, so an unconfirmed timeline reaches the attorney visibly
  // unconfirmed rather than silently wrong. The review is still offered on the
  // Medical tab; it is no longer in the way.
  const openSendModal = async () => {
    // Guests can submit as a "limited" lead using the contact info collected in the
    // send modal; account creation is offered as a value-add on the confirmation
    // screen (showSavePrompt) rather than gating the send. We still stash the
    // assessment id so a later account/sign-in can claim this case.
    if (isLoggedIn === false && resolvedAssessmentId) {
      localStorage.setItem('pending_assessment_id', resolvedAssessmentId)
    }

    setContactFormError(null)
    setSendHipaaConsent(hasHipaaConsent)
    // Show the attorney choices expanded when the popup opens. Defaulting this to
    // collapsed meant the plaintiff only saw a one-line summary and the actual list
    // of attorneys was hidden until they found the "Customize order" toggle, which
    // read as "attorney choices not displaying" (CP-511).
    setShowAttorneyRanking(true)
    setShowContactEdit(false)
    if (isLoggedIn) {
      loadPlaintiffSessionSummary().then((session) => {
        const user = session.user
        confirmedContactKeysRef.current.add(contactKey(user?.email || '', user?.phone || ''))
        setContactForm(prev => ({
          firstName: user?.firstName || '',
          email: user?.email || '',
          phone: user?.phone || '',
          preferredContactMethod: prev.preferredContactMethod
        }))
      }).catch(() => {})
    } else {
      const intakeContact = parsedFacts?.intakeData?.contact
      if (intakeContact) {
        confirmedContactKeysRef.current.add(contactKey(intakeContact.email || '', intakeContact.phone || ''))
        setContactForm(prev => ({
          ...prev,
          email: prev.email || intakeContact.email || '',
          phone: prev.phone || intakeContact.phone || '',
        }))
      }
    }
    setSendModalOpen(true)
    void refreshMatchedAttorneys()
  }

  const rankedAttorneyCards = rankedAttorneyIds
    .map((attorneyId) => matchedAttorneys.find((attorney) => (attorney.id || attorney.attorney_id) === attorneyId))
    .filter(Boolean)

  /**
   * The offers that actually went out, for the post-submission review list.
   *
   * That list used to render `rankedAttorneyCards` — the claimant's saved
   * picks crossed with a live directory search — which is who they asked for,
   * not who holds the case. So the screen named firms that were never
   * approached, and the attorney who accepted could not appear at all unless
   * they happened to be a saved pick still turning up in today's search.
   */
  const attorneyMatched = assessment?.attorneyMatched ?? null
  const attorneyReviewRows = (Array.isArray(assessment?.introductions) ? assessment.introductions : []).map(
    (intro: any) => ({
      id: intro.id,
      status: intro.status,
      name: intro.attorney?.name ?? null,
      firmName: intro.attorney?.firmName ?? null,
    })
  )

  const moveRankedAttorney = (attorneyId: string, direction: -1 | 1) => {
    if (isSharedReadOnly) return // view-only shared report cannot reorder attorneys (#12)
    setRankedAttorneyIds((current) => {
      const index = current.indexOf(attorneyId)
      const targetIndex = index + direction
      if (index === -1 || targetIndex < 0 || targetIndex >= current.length) {
        return current
      }
      const next = [...current]
      ;[next[index], next[targetIndex]] = [next[targetIndex], next[index]]
      return next
    })
  }

  const reorderRankedAttorney = (draggedId: string, targetId: string) => {
    if (isSharedReadOnly) return
    setRankedAttorneyIds((current) => reorderById(current, draggedId, targetId))
  }

  const chooseFirstAttorney = (attorneyId: string) => {
    if (isSharedReadOnly) return
    setRankedAttorneyIds((current) => promoteToFirst(current, attorneyId))
    setFirstChoiceChosen(true)
  }

  const removedAttorneyCards = dismissedAttorneyIds
    .map((attorneyId) => matchedAttorneys.find((attorney) => (attorney.id || attorney.attorney_id) === attorneyId))
    .filter(Boolean)

  const contactOrderContext = {
    claimType: assessment?.claimType,
    venueState,
    formatClaimType: (claimType?: string) => formatClaimTypeLabel(claimType, t),
    resolvePhoto: resolveAttorneyPhoto,
  }
  const contactOrderAttorneys = rankedAttorneyCards.map((attorney: any) =>
    toContactOrderAttorney(attorney, contactOrderContext, t)
  )
  const removedContactOrderAttorneys = removedAttorneyCards.map((attorney: any) => ({
    id: attorney.id || attorney.attorney_id,
    name: attorney?.name ?? t('results.calc.attorneyFallback'),
  }))

  const removeRankedAttorney = (attorneyId: string) => {
    if (isSharedReadOnly) return // view-only shared report cannot change the slate (#12)
    setDismissedAttorneyIds((current) => (current.includes(attorneyId) ? current : [...current, attorneyId]))
    setRankedAttorneyIds((current) => current.filter((id) => id !== attorneyId))
  }

  const restoreRankedAttorney = (attorneyId: string) => {
    if (isSharedReadOnly) return
    setDismissedAttorneyIds((current) => current.filter((id) => id !== attorneyId))
    setRankedAttorneyIds((current) => (current.includes(attorneyId) ? current : [...current, attorneyId]))
  }

  const syncFullReportTab = (tab: ResultsTab) => {
    setActiveResultsTab(tab)
    const next = new URLSearchParams(searchParams)
    next.set('tab', tab)
    if (forceReportView || caseSubmittedForReview) next.set('view', 'report')
    setSearchParams(next, { replace: true })
    if (fullReportDetailsRef.current) fullReportDetailsRef.current.open = true
  }

  const persistPlaintiffMedicalReview = async (options?: {
    status?: 'pending' | 'confirmed' | 'skipped'
    successMessage?: string
  }) => {
    // Only the assessment id is truly required to save. Previously this also
    // required plaintiffMedicalReview to be loaded, which left the
    // "I'll do this later" / confirm buttons silently dead when the review
    // payload hadn't loaded (e.g. the medical-malpractice snapshot), since
    // edits already falls back to [] below (#25).
    const assessmentIdForSave = resolvedAssessmentId || assessment?.id
    if (!assessmentIdForSave) {
      setMedicalReviewError('We could not find this case to save your timeline. Refresh and try again.')
      return
    }
    if (isSharedReadOnly) {
      setMedicalReviewError('This shared report is view-only. Open your own case to confirm the timeline.')
      return
    }
    if (medicalReviewSavingRef.current) return

    const nextStatus = options?.status
    const sanitizedEdits = (plaintiffMedicalReview?.review?.edits ?? []).filter(
      (edit) => typeof edit?.eventId === 'string' && edit.eventId.trim().length > 0,
    )

    // Drop any in-flight poll so it cannot rewrite status back to pending.
    caseInsightsRequestIdRef.current += 1
    medicalReviewSavingRef.current = true
      setMedicalReviewSaving(true)
      setMedicalReviewError(null)
      setMedicalReviewStatus(null)

    // Optimistic UI — plaintiffs should see "confirmed" immediately even if the
    // network is slow or a poll was mid-flight.
    if (nextStatus === 'confirmed' || nextStatus === 'skipped' || nextStatus === 'pending') {
      const nowIso = new Date().toISOString()
      setPlaintiffMedicalReview((current) => {
        const base: PlaintiffMedicalReviewPayload = current ?? {
          chronology: medicalChronology,
          missingItems: { important: [], helpful: [] },
          review: { status: 'pending', edits: sanitizedEdits },
        }
        return {
          ...base,
          review: {
            ...base.review,
            status: nextStatus,
            edits: sanitizedEdits,
            confirmedAt: nextStatus === 'confirmed' ? nowIso : undefined,
            skippedAt: nextStatus === 'skipped' ? nowIso : undefined,
          },
        }
      })
    }

    try {
      const nextReview = await savePlaintiffMedicalReview(assessmentIdForSave, {
        status: nextStatus,
        edits: sanitizedEdits,
      })
      setPlaintiffMedicalReview(nextReview)
      setMedicalChronology(Array.isArray(nextReview.chronology) ? nextReview.chronology : [])
      setMedicalReviewStatus(
        options?.successMessage ||
          (nextStatus === 'confirmed'
            ? 'Your medical story is confirmed.'
            : nextStatus === 'skipped'
              ? 'You can still send your case now, and attorneys can follow up if needed.'
              : 'Your medical-story updates were saved.')
      )
      if (nextStatus === 'confirmed' || nextStatus === 'skipped') {
        // After submit (Full Case Report / ?view=report), stay on Medical Story so
        // the plaintiff sees the confirmed state — do not yank them to the
        // pre-submit "Send My Case" attorney handoff. Avoid setSearchParams here;
        // URL churn was fighting the confirmed UI.
        if (caseSubmittedForReview || forceReportView) {
          setActiveResultsTab('medical')
          if (fullReportDetailsRef.current) fullReportDetailsRef.current.open = true
          window.setTimeout(() => {
            medicalReviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }, 80)
        } else {
          syncFullReportTab('attorney')
        window.setTimeout(() => {
          document.getElementById('attorney-handoff')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          if (reviewRequested) {
              void openSendModal()
          }
        }, 100)
        }
      }
    } catch (error: any) {
      setMedicalReviewError(error?.response?.data?.error || 'We could not save your medical-story review. Please try again.')
      // Invalidate so the next poll restores server state after the failed write.
      caseInsightsRequestIdRef.current += 1
    } finally {
      medicalReviewSavingRef.current = false
      setMedicalReviewSaving(false)
    }
  }

  const handleMedicalReviewEditChange = (
    eventId: string,
    field: keyof PlaintiffMedicalReviewEdit,
    value: string | boolean,
  ) => {
    if (isSharedReadOnly) return // view-only shared report cannot edit the medical review (#12)
    setMedicalReviewStatus(null)
    setMedicalReviewError(null)
    setPlaintiffMedicalReview((current) => {
      if (!current) return current
      return {
        ...current,
        review: {
          ...(current.review ?? {}),
          status: 'pending',
          confirmedAt: undefined,
          skippedAt: undefined,
          edits: upsertMedicalReviewEdit(current?.review?.edits ?? [], eventId, field, value),
        },
      }
    })
  }

  const handleSubmitForReview = async () => {
    if (!resolvedAssessmentId) return
    if (isSharedReadOnly) return // view-only shared report cannot submit the case (#12)
    const { firstName, email, phone, preferredContactMethod } = contactForm
    if (!firstName?.trim()) {
      setContactFormError('Name is required')
      return
    }
    if (!email?.trim()) {
      setContactFormError('Email is required')
      return
    }
    // The send button is not inside a form, so type="email" never blocks
    // anything. Without this, a mistyped address reached the API and came back
    // as a bare "Invalid input" with no indication of which field was wrong.
    if (!isValidEmail(email)) {
      setContactFormError('Please enter a valid email address')
      return
    }
    if (!phone?.trim()) {
      setContactFormError('Phone number is required')
      return
    }
    const phoneValidationError = validatePhoneField(phone, { required: true })
    if (phoneValidationError) {
      setContactPhoneError(phoneValidationError)
      setContactFormError(phoneValidationError)
      return
    }
    if (!shareAuthorized) {
      setContactFormError(t('disclosures.shareAuthorizationRequired'))
      return
    }
    let selectedRankedAttorneyIds = rankedAttorneyIds
    if (attorneySearchLoading) {
      setContactFormError('Please wait while we load your attorney matches.')
      return
    }
    if (selectedRankedAttorneyIds.length === 0) {
      const refreshedMatches = await refreshMatchedAttorneys()
      if (refreshedMatches.length > 0) {
        selectedRankedAttorneyIds = refreshedMatches
          .map((attorney: any) => attorney.id || attorney.attorney_id)
          .filter(Boolean)
          // An attorney the plaintiff removed must never be backfilled here. If that
          // leaves nobody, we submit an empty slate on purpose: the server then
          // proposes a fresh batch and waits for approval rather than contacting
          // anyone the plaintiff did not pick.
          .filter((attorneyId: string) => !dismissedAttorneyIds.includes(attorneyId))
          .slice(0, waveOneSize)
      }
    }
    setContactFormError(null)

    // The claimant edited their contact details on this screen: tell them if the
    // new email/phone already belongs to an account before anything is sent.
    const key = contactKey(email, phone)
    if (!confirmedContactKeysRef.current.has(key)) {
      setSubmitLoading(true)
      let duplicate: ContactDuplicateCheck | null = null
      try {
        duplicate = await checkContactDuplicates({ email: email.trim(), phone: phone.trim() })
      } catch {
        duplicate = null
      } finally {
        setSubmitLoading(false)
      }
      const emailTaken = Boolean(duplicate?.email?.exists)
      const phoneTaken = Boolean(duplicate?.phone?.exists && !duplicate.phone.sameAccountAsEmail)
      if (duplicate && (emailTaken || phoneTaken)) {
        setSubmitVerify({ stage: 'duplicate', attorneyIds: selectedRankedAttorneyIds, duplicate, code: '', error: null, busy: false, resendAt: 0 })
        return
      }
      confirmedContactKeysRef.current.add(key)
    }

    await startSubmitVerification(selectedRankedAttorneyIds)
  }

  /** Send the one-time code and open the entry prompt. */
  const startSubmitVerification = async (attorneyIds: string[]) => {
    if (!resolvedAssessmentId) return
    const { email, phone, preferredContactMethod } = contactForm
    setSubmitVerify((current) => ({
      stage: 'otp',
      attorneyIds,
      code: '',
      error: null,
      busy: true,
      resendAt: current?.resendAt ?? 0,
      challenge: current?.challenge,
    }))
    const captchaToken = await otpCaptcha.takeToken()
    if (captchaToken === null) {
      setSubmitVerify((current) => ({
        stage: 'otp',
        attorneyIds,
        challenge: current?.challenge,
        code: current?.code ?? '',
        busy: false,
        error: t('results.sendReview.captchaPending'),
        resendAt: current?.resendAt ?? 0,
      }))
      return
    }
    try {
      const challenge = await requestCaseSubmitOtp(resolvedAssessmentId, {
        email: email.trim(),
        phone: phone.trim(),
        preferredContactMethod,
      }, captchaToken)
      if (!challenge.required) {
        setSubmitVerify(null)
        await finalizeSubmitForReview(attorneyIds, undefined)
        return
      }
      setSubmitVerify({
        stage: 'otp',
        attorneyIds,
        challenge,
        code: challenge.devCode ?? '',
        error: null,
        busy: false,
        resendAt: Date.now() + (challenge.resendAfterSeconds ?? 30) * 1000,
      })
    } catch (err: any) {
      const retryAfter = Number(err?.response?.data?.retryAfterSeconds) || 0
      const tooSoon = err?.response?.data?.code === 'OTP_RESEND_TOO_SOON' && retryAfter > 0
      setSubmitVerify((current) => ({
        stage: 'otp',
        attorneyIds,
        challenge: current?.challenge,
        code: current?.code ?? '',
        busy: false,
        error: tooSoon ? null : err?.response?.data?.error || 'We could not send your verification code. Please try again.',
        resendAt: retryAfter ? Date.now() + retryAfter * 1000 : current?.resendAt ?? 0,
        resendTooSoon: tooSoon,
      }))
    }
  }

  const confirmDuplicateContact = async () => {
    if (!submitVerify) return
    confirmedContactKeysRef.current.add(contactKey(contactForm.email, contactForm.phone))
    await startSubmitVerification(submitVerify.attorneyIds)
  }

  const editContactAfterDuplicate = () => {
    setSubmitVerify(null)
    setShowContactEdit(true)
  }

  const verifyCodeAndSubmit = async (enteredCode?: string) => {
    if (!submitVerify || submitVerify.busy) return
    const code = (enteredCode ?? submitVerify.code).replace(/\D/g, '')
    if (code.length !== 6) {
      setSubmitVerify({ ...submitVerify, error: 'Enter the 6-digit code.' })
      return
    }
    setSubmitVerify({ ...submitVerify, code, busy: true, error: null })
    const error = await finalizeSubmitForReview(submitVerify.attorneyIds, code)
    if (error) setSubmitVerify((current) => (current ? { ...current, busy: false, error } : current))
    else setSubmitVerify((current) => (current?.stage === 'already_submitted' ? current : null))
  }

  /** The claimant says the matched earlier case is a different incident; send this one too. */
  const sendSeparateCase = async () => {
    if (!submitVerify || submitVerify.busy) return
    setSubmitVerify({ ...submitVerify, busy: true, error: null })
    const error = await finalizeSubmitForReview(submitVerify.attorneyIds, submitVerify.code || undefined, { confirmSeparateCase: true })
    if (error) setSubmitVerify((current) => (current ? { ...current, busy: false, error } : current))
    else setSubmitVerify(null)
  }

  /**
   * Returns an error message for the code prompt, or null once the case is sent
   * (or once it has been matched to a case we already have, which opens that prompt instead).
   */
  const finalizeSubmitForReview = async (
    selectedRankedAttorneyIds: string[],
    otpCode: string | undefined,
    options: { confirmSeparateCase?: boolean } = {},
  ): Promise<string | null> => {
    if (!resolvedAssessmentId) return null
    const { firstName, email, phone, preferredContactMethod } = contactForm
    try {
      setSubmitLoading(true)
      setContactFormError(null)
      // Link case to user's account so it appears on their dashboard
      if (isLoggedIn) {
        try {
          await associateAssessments([resolvedAssessmentId])
        } catch (e) {
          console.warn('Could not associate case with account:', e)
        }
      }
      const submitResult = await submitCaseForReview(resolvedAssessmentId, {
        firstName: firstName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        preferredContactMethod,
        hipaa: isLoggedIn ? hasHipaaConsent || sendHipaaConsent : false,
        rankedAttorneyIds: selectedRankedAttorneyIds,
        dismissedAttorneyIds,
        attorneyShareAuthorized: shareAuthorized,
        ...(otpCode ? { otpCode } : {}),
        ...(options.confirmSeparateCase ? { confirmSeparateCase: true } : {}),
      })
      if (submitResult?.reference_code) setCaseReferenceCode(submitResult.reference_code)
      setCaseSubmittedForReview(true)
      setSendModalOpen(false)
      // Store case ID so Dashboard can associate if needed (backup for API association)
      localStorage.setItem('pending_assessment_id', resolvedAssessmentId)
      // Carry the choose-attorney contact details into signup so Create Account
      // prefills email/phone/name (the confirmation screen uses a separate CTA
      // that previously never wrote pending_registration). The claim token keeps
      // this exact case on the new account even if they sign up with a new email.
      if (!isLoggedIn) {
        savePendingRegistration({
          firstName: firstName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          assessmentId: resolvedAssessmentId,
          ...(submitResult?.claim_token ? { claimToken: submitResult.claim_token } : {}),
        })
      }
      if (isLoggedIn) {
        // Redirect signed-in users to dashboard with case param so they land on their case
        const target = `${window.location.origin}/dashboard?case=${resolvedAssessmentId}`
        window.location.replace(target)
      }
      return null
    } catch (err: any) {
      if (err.response?.data?.code === 'CASE_ALREADY_SUBMITTED') {
        setSubmitVerify({
          stage: 'already_submitted',
          attorneyIds: selectedRankedAttorneyIds,
          code: otpCode ?? '',
          error: null,
          busy: false,
          resendAt: 0,
        })
        return null
      }
      console.error('Failed to submit for review:', err)
      const message = err.response?.data?.error || 'Failed to submit. Please try again.'
      const otpError = typeof err.response?.data?.code === 'string' && err.response.data.code.startsWith('OTP_')
      if (!otpError) setContactFormError(message)
      return message
    } finally {
      setSubmitLoading(false)
    }
  }

  // Re-render once a second while the resend button is cooling down.
  useEffect(() => {
    if (!submitVerify || submitVerify.stage !== 'otp' || submitVerify.resendAt <= Date.now()) return
    const handle = window.setTimeout(() => setResendTick((n) => n + 1), 1000)
    return () => window.clearTimeout(handle)
  }, [submitVerify, resendTick])

  const handleResubmit = async () => {
    if (!resolvedAssessmentId) return
    if (isSharedReadOnly) return // view-only shared report cannot re-submit the case (#12)
    try {
      setResubmitLoading(true)
      setResubmitMessage(null)
      const predictionData = await predict(resolvedAssessmentId)
      setPrediction(predictionData)
      setResubmitMessage('Case re-submitted. Results updated.')
    } catch (err: any) {
      setResubmitMessage(err.response?.data?.error || 'Failed to re-submit case')
    } finally {
      setResubmitLoading(false)
    }
  }

  const handlePrint = () => {
    window.print()
  }

  const handleDownload = () => {
    if (!assessment) return
    const payload = {
      assessment,
      prediction,
      sol
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `case-details-${assessment.id}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const associateAssessmentWithUser = async () => {
    if (resolvedAssessmentId && isLoggedIn) {
      try {
        await associateAssessments([resolvedAssessmentId])
        console.log('Assessment associated with user successfully')
      } catch (error) {
        console.error('Failed to associate assessment with user:', error)
      }
    }
  }

  useEffect(() => {
    if (!resolvedAssessmentId) return
    let cancelled = false

    const loadData = async () => {
      try {
        setLoading(true)
        setError(null)
        
        try {
          const session = await loadPlaintiffSessionSummary()
          if (!cancelled) setIsLoggedIn(isClaimantSession(session))
        } catch {
          if (!cancelled) setIsLoggedIn(false)
        }

        // Guest reports stay readable by id (including after evidence upload
        // attaches a guest-shadow owner). A stale/wrong session can still 401/403
        // the first attempt — retry once without credentials before failing (CP-540).
        let assessmentData: any
        try {
          assessmentData = await getAssessment(resolvedAssessmentId)
        } catch (firstErr: any) {
          const status = firstErr?.response?.status
          if ((status === 401 || status === 403) && hasValidAuthToken()) {
            assessmentData = await getAssessment(resolvedAssessmentId, { skipAuth: true })
          } else {
            throw firstErr
          }
        }
        if (cancelled) return
        setAssessment(assessmentData)
        if (assessmentData.reference_code) setCaseReferenceCode(assessmentData.reference_code)
        setCaseSubmittedForReview(!!assessmentData.submittedForReview)
        
        // Get prediction if not already available. A valuation failure must
        // never blank the whole results page — fall back to whatever the
        // assessment already carries so the UI can still show a preliminary
        // estimate (and the missing-data note) instead of an error screen.
        if (assessmentData.latest_prediction) {
          setPrediction(assessmentData.latest_prediction)
        } else {
          try {
            const predictionData = await predict(resolvedAssessmentId)
            if (!cancelled) setPrediction(predictionData)
          } catch (predictErr) {
            console.error('Prediction unavailable; rendering preliminary view', predictErr)
            if (!cancelled) setPrediction(null)
          }
        }
        
        // Calculate SOL
        const facts = typeof assessmentData.facts === 'string'
          ? JSON.parse(assessmentData.facts)
          : assessmentData.facts
        if (facts?.incident?.date) {
          // SOL is supplemental — an unsupported jurisdiction (e.g. non-U.S.) returns
          // a 400 and must not break the rest of the results page.
          try {
            const solData = await calculateSOL(
              facts.incident.date,
              facts.venue || { state: assessmentData.venue?.state, county: assessmentData.venue?.county },
              assessmentData.claimType || facts.claimType,
              { facts },
            )
            if (!cancelled) setSol(solData)
          } catch (solErr) {
            console.warn('SOL unavailable for this venue; continuing without it', solErr)
            if (!cancelled) setSol(null)
          }
        }
        
      } catch (err: any) {
        if (cancelled) return
        console.error('Failed to load results:', err)
        console.error('Error details:', {
          message: err.message,
          response: err.response?.data,
          status: err.response?.status,
          assessmentId: resolvedAssessmentId
        })
        // An owned case can only be read by the signed-in plaintiff. A guest who
        // followed an upload/report link lands here with a 401 — send them to
        // login and bring them straight back to this report instead of a
        // dead-end "We couldn't load your report" screen (CP-540).
        // The browser that just submitted this case holds a claim token and
        // already sent it on the request. A leftover 401 must not bounce that
        // guest to login; the report they have open stays put.
        if (err.response?.status === 401 && !hasValidAuthToken() && !getCaseClaimToken(resolvedAssessmentId)) {
          window.location.assign(getLoginRedirect(window.location.pathname + window.location.search, 'plaintiff'))
          return
        }
        const errorMessage = err.response?.data?.error || err.message || 'Failed to load assessment results'
        setError(errorMessage)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadData()
    return () => { cancelled = true }
  }, [resolvedAssessmentId, isLoggedIn])

  useEffect(() => {
    const loadSimilarCases = async () => {
      if (!resolvedAssessmentId) return
      try {
        const data = await getSimilarCaseOutcomes(resolvedAssessmentId)
        setSimilarCases(data.similarCases || [])
      } catch {
        setSimilarCases([])
      }
    }
    loadSimilarCases()
  }, [resolvedAssessmentId])

  useEffect(() => {
    const loadEvidence = async () => {
      if (!resolvedAssessmentId) return
      try {
        const files = await getEvidenceFiles(resolvedAssessmentId)
        const fileList = Array.isArray(files) ? files : []
        setEvidenceCount(fileList.length)
        setEvidenceFiles(fileList)
      } catch {
        setEvidenceCount(0)
        setEvidenceFiles([])
      }
    }
    loadEvidence()
  }, [resolvedAssessmentId])

  // Refresh evidence + assessment/prediction after the client adds a document so
  // the case-file checklist and the live estimate reflect the new upload (the
  // multi-upload path re-runs the valuation server-side).
  const handleEvidenceUploaded = useCallback(async () => {
    if (!resolvedAssessmentId) return
    try {
      const files = await getEvidenceFiles(resolvedAssessmentId)
      const fileList = Array.isArray(files) ? files : []
      setEvidenceCount(fileList.length)
      setEvidenceFiles(fileList)
    } catch {
      /* keep prior evidence on transient failure */
    }
    try {
      const assessmentData = await getAssessment(resolvedAssessmentId)
      setAssessment(assessmentData)
      if (assessmentData?.latest_prediction) setPrediction(assessmentData.latest_prediction)
    } catch {
      /* estimate refresh is best-effort */
    }
  }, [resolvedAssessmentId])

  const loadCaseInsights = useCallback(async () => {
    if (!resolvedAssessmentId) return
    const requestId = ++caseInsightsRequestIdRef.current
    try {
      const [assessmentData, chronology, preparation, plaintiffReview, benchmarks, commandSummary] = await Promise.all([
        getAssessment(resolvedAssessmentId).catch(() => null),
        getMedicalChronology(resolvedAssessmentId).catch(() => []),
        getCasePreparation(resolvedAssessmentId).catch(() => null),
        getPlaintiffMedicalReview(resolvedAssessmentId).catch(() => null),
        getSettlementBenchmarks(resolvedAssessmentId).catch(() => null),
        getAssessmentCommandCenter(resolvedAssessmentId).catch(() => null),
      ])
      // A newer poll or confirm/skip write started while we were in flight.
      if (requestId !== caseInsightsRequestIdRef.current) return
      if (medicalReviewSavingRef.current) return
      if (assessmentData) {
        setAssessment(assessmentData)
        setCaseSubmittedForReview(!!assessmentData.submittedForReview)
        if (assessmentData.latest_prediction) {
          setPrediction(assessmentData.latest_prediction)
        }
      }
      const fallbackReview: PlaintiffMedicalReviewPayload = plaintiffReview || {
        chronology: Array.isArray(chronology) ? chronology : [],
        missingItems: {
          important: Array.isArray(preparation?.missingDocs)
            ? preparation.missingDocs
                .filter((item: any) => item.priority === 'high')
                .map((item: any) => ({
                  key: item.key,
                  label: item.label,
                  priority: item.priority,
                  guidance: 'This would help complete your medical story before attorneys review it.',
                }))
            : [],
          helpful: Array.isArray(preparation?.missingDocs)
            ? preparation.missingDocs
                .filter((item: any) => item.priority !== 'high')
                .map((item: any) => ({
                  key: item.key,
                  label: item.label,
                  priority: item.priority,
                  guidance: 'You may still want to upload this if you have it.',
                }))
            : [],
        },
        review: {
          status: 'pending',
          edits: [],
        },
      }
      const reviewChronology = Array.isArray(fallbackReview?.chronology) ? fallbackReview.chronology : []
      setMedicalChronology(reviewChronology.length > 0 ? reviewChronology : (Array.isArray(chronology) ? chronology : []))
      setCasePreparation(preparation)
      setPlaintiffMedicalReview(fallbackReview)
      setSettlementBenchmarks(benchmarks)
      setCommandCenter(commandSummary)
    } catch {
      if (requestId !== caseInsightsRequestIdRef.current) return
      setMedicalChronology([])
      setCasePreparation(null)
      setPlaintiffMedicalReview(null)
      setSettlementBenchmarks(null)
      setCommandCenter(null)
    }
  }, [resolvedAssessmentId])

  // React Query owns the refetch cadence for case insights so the page (Medical Story,
  // settlement ranges, missing docs, etc.) stays fresh automatically: it refetches on tab
  // focus and network reconnect, and polls every few seconds while the tab is visible
  // (polling auto-pauses in the background). loadCaseInsights remains the single place that
  // writes the derived state consumed throughout this component.
  useQuery({
    queryKey: ['caseInsights', resolvedAssessmentId],
    enabled: !!resolvedAssessmentId,
    queryFn: async () => {
      await loadCaseInsights()
      return Date.now()
    },
    // Pause while confirming so a mid-save poll cannot flash the pending banner back.
    refetchInterval: medicalReviewSaving ? false : 5000,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    const loadCommandCenter = async () => {
      if (!resolvedAssessmentId) return
      try {
        const summary = await getAssessmentCommandCenter(resolvedAssessmentId)
        setCommandCenter(summary)
      } catch {
        setCommandCenter(null)
      }
    }
    loadCommandCenter()
  }, [resolvedAssessmentId])

  useEffect(() => {
    const loadMatchedAttorneys = async () => {
      await refreshMatchedAttorneys()
    }
    loadMatchedAttorneys()
  }, [assessment?.id, venueState, assessment?.claimType])

  // `?review=1` is the claimant asking to send the case for attorney review, so
  // open the send modal on arrival. It no longer detours to the medical review
  // first, for the reasons on openSendModal.
  //
  // Fires once. It used to mark itself handled only when the review was already
  // confirmed, so on a pending case it stayed armed for the life of the page and
  // re-entered on any later change to the review status — normally the
  // claimant's own confirm, which handleMedicalReviewSave is already responding
  // to, and which deliberately keeps an already-sent case on the Medical tab
  // rather than reopening the send popup over it.
  useEffect(() => {
    if (!reviewRequested || autoReviewHandled || loading || !assessment) return
    const timer = window.setTimeout(() => {
      setAutoReviewHandled(true)
      void openSendModal()
    }, 100)
    return () => window.clearTimeout(timer)
  }, [reviewRequested, autoReviewHandled, loading, assessment?.id])

  useEffect(() => {
    if (matchedAttorneys.length === 0) {
      setRankedAttorneyIds([])
      return
    }
    setRankedAttorneyIds((current) => {
      const availableIds = matchedAttorneys.map((attorney) => attorney.id || attorney.attorney_id).filter(Boolean)
      const preserved = current.filter((attorneyId) => availableIds.includes(attorneyId))
      const missing = availableIds.filter((attorneyId) => !preserved.includes(attorneyId))
      return [...preserved, ...missing].slice(0, waveOneSize)
    })
  }, [matchedAttorneys, waveOneSize])

  // Associate assessment with user when they become logged in
  useEffect(() => {
    if (isLoggedIn && resolvedAssessmentId) {
      associateAssessmentWithUser()
    }
  }, [isLoggedIn, resolvedAssessmentId])

  // Persist assessmentId for account-creation flow (OAuth loses URL params)
  useEffect(() => {
    if (resolvedAssessmentId && isLoggedIn === false) {
      localStorage.setItem('pending_assessment_id', resolvedAssessmentId)
    }
  }, [resolvedAssessmentId, isLoggedIn])

  useEffect(() => {
    if (localStorage.getItem('consent_read_hipaa') === 'true') {
      setHipaaAuthorizationComplete(true)
      setSendHipaaConsent(true)
    }
  }, [])

  // Check authentication status on page load (for redirects from login/register)
  useEffect(() => {
    const checkAuthStatus = async () => {
      try {
        const session = await loadPlaintiffSessionSummary()
        if (isLoggedIn === null) {
          setIsLoggedIn(isClaimantSession(session))
        }
      } catch {
        if (isLoggedIn === null) {
          setIsLoggedIn(false)
        }
      }
    }

    checkAuthStatus()
  }, [isLoggedIn])

  useEffect(() => {
    if (!assessment || wageLossHydrated) return
    const saved = parsedFacts?.caseAcceleration?.wageLoss
    if (saved) {
      setWageLossForm({
        employerName: saved.employerName || '',
        supervisorContact: saved.supervisorContact || '',
        positionTitle: saved.positionTitle || '',
        datesMissed: saved.datesMissed || '',
        reasonMissed: saved.reasonMissed || '',
        hourlyRate: saved.hourlyRate || '',
        typicalHours: saved.typicalHours || '',
        notes: saved.notes || ''
      })
    }
    setWageLossHydrated(true)
  }, [assessment, wageLossHydrated, parsedFacts])

  useEffect(() => {
    if (!assessment || damageEstimateHydrated) return
    const damages = parsedFacts?.damages || {}
    setDamageEstimateForm({
      medicalBillsEstimate: damages.estimated_med_charges ? String(damages.estimated_med_charges) : '',
      lostWagesEstimate: damages.estimated_wage_loss ? String(damages.estimated_wage_loss) : '',
      outOfPocketEstimate: damages.estimated_out_of_pocket ? String(damages.estimated_out_of_pocket) : '',
      propertyDamageEstimate: damages.estimated_property_damage ? String(damages.estimated_property_damage) : '',
      futureTreatmentEstimate: damages.estimated_future_med_charges ? String(damages.estimated_future_med_charges) : '',
      notes: damages.damage_estimate_notes || '',
    })
    setDamageEstimateHydrated(true)
  }, [assessment, damageEstimateHydrated, parsedFacts])


  if (!resolvedAssessmentId) {
    return (
      <div className="max-w-4xl mx-auto">
        <div className="text-center py-12">
          <AlertTriangle className="h-12 w-12 text-amber-500 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 mb-2">{t('results.calc.invalidLinkTitle')}</h2>
          <p className="text-gray-600">{t('results.calc.invalidLinkBody')}</p>
          <Link to="/assess" className="btn-primary mt-4">
            {t('results.calc.startNewAssessment')}
          </Link>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto">
        <div className="text-center py-16">
          <div className="animate-spin rounded-full h-11 w-11 border-2 border-slate-200 border-t-brand-600 mx-auto" />
          <p className="mt-5 text-sm font-medium text-slate-600">{t('results.calc.preparingReport')}</p>
        </div>
      </div>
    )
  }

  if (error || !assessment) {
    return (
      <div className="max-w-4xl mx-auto">
        <div className="text-center py-12">
          <AlertTriangle className="h-12 w-12 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 mb-2">{t('results.calc.loadErrorTitle')}</h2>
          <p className="text-gray-600">{error || t('results.calc.assessmentNotFound')}</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            {/* A transient fetch failure (e.g. when navigating back to this page)
                shouldn't force the user to lose their case — let them retry the
                same report before starting over (#24). */}
            {resolvedAssessmentId && (
              <button type="button" onClick={() => window.location.reload()} className="btn-primary">
                {t('results.calc.tryAgain')}
              </button>
            )}
            <Link to="/assess" className={resolvedAssessmentId ? 'btn-outline' : 'btn-primary'}>
              {t('results.calc.startNewAssessment')}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const viability = prediction?.viability
  const valueBands = prediction?.value_bands
  const underwriting = prediction?.underwriting
  const explainability = normalizeExplainability(prediction?.explainability)
  // Readiness comes from the server so the claimant, the attorney and the case
  // specialist quote one number. This page used to score how completely the
  // *intake form* had been filled in, while every other surface scored how well
  // the *file* was documented — so a claimant who answered every question and
  // uploaded one photo read 100% here and 18% to their own attorney.
  const readinessDetails = (() => {
    const factors = Array.isArray(casePreparation?.readinessFactors) ? casePreparation.readinessFactors : []
    if (factors.length > 0) {
      const satisfied = (factor: any) => Number(factor?.points ?? 0) >= Number(factor?.max ?? 0)
      return {
        percent: Math.max(0, Math.min(100, Math.round(Number(casePreparation?.readinessScore ?? 0)) || 0)),
        missing: factors.filter((factor: any) => !satisfied(factor)).map((factor: any) => String(factor?.label ?? '')),
        complete: factors.filter(satisfied).length,
        total: factors.length,
      }
    }

    // Nothing served yet, which is the case for a guest whose assessment has not
    // been created. Fall back to intake completeness rather than showing zero,
    // and keep it under the server's own no-evidence ceiling so the number can
    // only move up once the real score arrives.
    const facts = parsedFacts
    const injuries = Array.isArray(facts.injuries) ? facts.injuries : []
    const treatment = Array.isArray(facts.treatment) ? facts.treatment : []
    const damages = facts.damages || {}
    const hasNarrative = !!facts.incident?.narrative
    const hasLocation = !!facts.incident?.location
    const hasInjuries = injuries.length > 0 && !!injuries[0]?.description
    const hasTreatment = treatment.length > 0
    const hasDamages = damages.med_charges || damages.med_paid || damages.wage_loss || damages.services || damages.workImpact
    const hasEvidence = evidenceCount > 0

    const points = [
      hasNarrative,
      hasLocation,
      hasInjuries,
      hasTreatment,
      hasDamages,
      hasEvidence
    ].filter(Boolean).length
    const percent = Math.min(UNDOCUMENTED_READINESS_CEILING, Math.round((points / 6) * 100))
    const missing: string[] = []
    if (!hasNarrative) missing.push('Incident narrative')
    if (!hasLocation) missing.push('Incident location')
    if (!hasInjuries) missing.push('Injury details')
    if (!hasTreatment) missing.push('Treatment history')
    if (!hasDamages) missing.push('Damages/financial impact')
    if (!hasEvidence) missing.push('Evidence uploads')

    return { percent, missing, complete: points, total: 6 }
  })()
  const readinessMissing = Array.isArray(readinessDetails?.missing) ? readinessDetails.missing : []

  // Consumers were shown a bare percentage derived from the model's view of case
  // viability. Whatever it is labelled, "82" reads as "I have an 82% chance of
  // winning". Readiness instead describes how complete the file is — every point of
  // it is accounted for by the checklist below — and is reported as a band, so there
  // is no number to mistake for a probability.
  const caseReadinessPercent = readinessDetails.percent
  const caseReadinessComplete = readinessDetails.complete
  const caseReadinessTotal = readinessDetails.total
  // Thresholds come from the shared readiness bands so the plaintiff's wording
  // flips at the same score the attorney's does. The strings stay translated
  // rather than reusing the server's English label.
  const caseReadinessLabel =
    caseReadinessPercent >= heuristics.readinessLabels.demandReadyMin
      ? t('results.readiness.high')
      : caseReadinessPercent >= heuristics.readinessLabels.reviewReadyMin
        ? t('results.readiness.moderate')
        : t('results.readiness.building')

  const progressChecklist = [
    { label: 'Incident narrative', done: !readinessMissing.includes('Incident narrative') },
    { label: 'Incident location', done: !readinessMissing.includes('Incident location') },
    { label: 'Injury details', done: !readinessMissing.includes('Injury details') },
    { label: 'Treatment history', done: !readinessMissing.includes('Treatment history') },
    { label: 'Damages/financial impact', done: !readinessMissing.includes('Damages/financial impact') },
    { label: 'Evidence uploads', done: !readinessMissing.includes('Evidence uploads') }
  ]

  const damagesObj = parsedFacts?.damages || {}
  const documentedMedicalCharges = Number(
    underwriting?.settlement?.economicDamages?.medicalBills ||
    damagesObj.med_charges ||
    damagesObj.extracted_med_charges ||
    damagesObj.estimated_med_charges ||
    0,
  )
  const documentedWageLoss = Number(
    underwriting?.settlement?.economicDamages?.lostWages ||
    damagesObj.wage_loss ||
    damagesObj.extracted_wage_loss ||
    damagesObj.estimated_wage_loss ||
    parsedFacts?.caseAcceleration?.wageLoss ||
    0,
  )
  const documentedOutOfPocket = Number(
    underwriting?.settlement?.economicDamages?.outOfPocket ||
    damagesObj.out_of_pocket ||
    damagesObj.extracted_out_of_pocket ||
    damagesObj.estimated_out_of_pocket ||
    0,
  )
  const hasInjuryPhotos = evidenceFiles.some(f => f.category === 'photos')
  const hasExtractedMedicalChronology = medicalChronology.some((event: any) => event?.source === 'medical_record')
  const hasMedicalRecords = evidenceFiles.some(f => f.category === 'medical_records') || hasExtractedMedicalChronology
  const hasMedicalBills = evidenceFiles.some(f => f.category === 'bills' && !isLostWageEvidence(f)) || documentedMedicalCharges > 0
  const hasPoliceReport = evidenceFiles.some(f => f.category === 'police_report')
  const hasWageLossProof = evidenceFiles.some(f => f.category === 'wage_loss') || documentedWageLoss > 0
  // Inputs for the case-file checklist and accuracy-stages tracker.
  const hasInsuranceDoc =
    evidenceFiles.some(f => f.category === 'insurance') ||
    !!(parsedFacts?.insurance?.defendant_coverage_limits || parsedFacts?.insurance?.policy_limit || parsedFacts?.insurance?.has_um_uim_coverage)
  const economicsEnteredForStages =
    documentedMedicalCharges > 0 ||
    documentedWageLoss > 0 ||
    Number(damagesObj.estimated_property_damage || 0) > 0 ||
    Number(damagesObj.estimated_future_med_charges || 0) > 0
  const hasSupportingDocuments = evidenceFiles.some(f => f.category === 'bills' || f.category === 'medical_records')
  // The chronology also carries the incident and intake-reported treatment, and
  // med charges include the self-reported range — none of that is anything to confirm.
  const hasUploadedMedicalEvidence =
    evidenceFiles.some(f => f.category === 'medical_records' || (f.category === 'bills' && !isLostWageEvidence(f))) ||
    medicalChronology.some((event: any) => event?.source === 'medical_record')
  const medicalSpecialsVerified = damagesObj.med_charges_source === 'documented'
  const effectiveEvidenceCount = Math.max(
    evidenceCount,
    evidenceFiles.length,
    hasMedicalRecords || hasMedicalBills || hasWageLossProof ? 1 : 0,
  )
  const medicalDocumentFiles = evidenceFiles.filter((file) => ['medical_records', 'bills'].includes(file.category))
  const extractedBillItems = medicalDocumentFiles
    .filter((file) => file.category === 'bills' && !isLostWageEvidence(file) && !isDamagesSummaryEvidence(file))
    .map((file) => {
      const totalAmount = Number(file.extractedData?.[0]?.totalAmount || 0)
      return {
        id: file.id || file.originalName,
        name: file.originalName || 'Uploaded bill',
        totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
      }
    })
    .filter((item) => item.totalAmount > 0)
  const extractedBillTotal = extractedBillItems.reduce((sum, item) => sum + item.totalAmount, 0)
  const extractedWageLossItems = medicalDocumentFiles
    .filter((file) => isLostWageEvidence(file))
    .map((file) => {
      const totalAmount = Number(file.extractedData?.[0]?.totalAmount || 0)
      return {
        id: file.id || file.originalName,
        name: file.originalName || 'Wage loss document',
        totalAmount: Number.isFinite(totalAmount) ? totalAmount : 0,
      }
    })
    .filter((item) => item.totalAmount > 0)
  const extractedWageLossTotal = extractedWageLossItems.reduce((sum, item) => sum + item.totalAmount, 0)
  const evidenceCompletionChecklist = [
    { label: t('results.calc.evcIncidentDescription'), done: !!parsedFacts?.incident?.narrative, valueBoost: null },
    { label: t('results.calc.evcLocationConfirmed'), done: !!(parsedFacts?.incident?.location || parsedFacts?.venue?.state), valueBoost: null },
    { label: t('results.calc.evcInjuryPhotos'), done: hasInjuryPhotos, valueBoost: t('results.calc.boost1020') },
    { label: t('results.calc.evcMedicalRecords'), done: hasMedicalRecords, valueBoost: t('results.calc.boost1540') },
    { label: t('results.calc.evcWageLoss'), done: hasWageLossProof, valueBoost: t('results.calc.boost1025') }
  ]
  const evidenceCompletionPercent = Math.round((evidenceCompletionChecklist.filter(c => c.done).length / 5) * 100)

  // Viability exists only once the prediction engine has actually scored the case.
  // It is no longer surfaced to consumers as a score of any kind — see caseReadiness
  // above — and remains only where an internal caller needs the raw model output.
  const overallViability = typeof viability?.overall === 'number' ? viability.overall : null
  const attorneyInterestPercent = Math.max(0, Math.min(100, Math.round(readinessDetails.percent)))
  const settlementRange = valueBands?.settlement || valueBands || {}
  const trialRange = valueBands?.trial || {}
  const settlementLow = underwriting?.settlement?.low ?? settlementRange?.p25 ?? valueBands?.p25 ?? 15000
  const settlementHigh = underwriting?.settlement?.high ?? settlementRange?.p75 ?? valueBands?.p75 ?? 75000
  const settlementExpected = underwriting?.settlement?.expected ?? settlementRange?.median ?? valueBands?.median ?? Math.round((settlementLow + settlementHigh) / 2)
  const policyLimitConstrained = !!(settlementRange?.policyLimitConstrained || trialRange?.policyLimitConstrained)
  // The trial band is derived further down, once the settlement figure actually shown on
  // the card exists. Anchoring it here to the raw settlement was what let the two numbers
  // tell different stories — see the note beside displaySettlementLow.
  const settlementRangeText = `${formatCurrency(settlementLow)} - ${formatCurrency(settlementHigh)}`
  const insuranceRecoveryPercent = clampPercent(
    policyLimitConstrained
      ? 42
      : (parsedFacts?.insurance?.defendant_coverage_limits || parsedFacts?.insurance?.um_uim || parsedFacts?.insurance?.has_um_uim_coverage)
        ? 85
        : 62
  )
  const insuranceRecoveryLabel = insuranceRecoveryPercent >= 75 ? t('results.calc.insCoverageSufficient') : insuranceRecoveryPercent >= 50 ? t('results.calc.insCoverageNeedsConfirm') : t('results.calc.insCoveragePolicyConcerns')
  const missingDocItems = (Array.isArray(casePreparation?.missingDocs) ? casePreparation.missingDocs : [])
    .filter((item: any) => !(hasHipaaConsent && String(item?.label ?? '').toLowerCase().includes('hipaa')))
  const treatmentGapItems = Array.isArray(casePreparation?.treatmentGaps) ? casePreparation.treatmentGaps : []
  const benchmarkRangeText = settlementBenchmarks
    ? `${formatCurrency(settlementBenchmarks.p25)} - ${formatCurrency(settlementBenchmarks.p75)}`
    : settlementRangeText
  const baseCaseTypeRange = getBaseCaseTypeRange(t, assessment?.claimType)
  const timelineEstimate = buildTimelineEstimate(t, {
    claimType: assessment?.claimType,
    missingDocCount: missingDocItems.length,
    treatmentGapCount: treatmentGapItems.length,
    hasTreatment: Array.isArray(parsedFacts?.treatment) && parsedFacts.treatment.length > 0,
    evidenceCount: effectiveEvidenceCount,
    severityLevel: prediction?.severity?.level,
    chronologyCount: medicalChronology.length,
  })
  const timelineDrivers = Array.isArray(timelineEstimate?.drivers) ? timelineEstimate.drivers : []
  // The server's range is the one the attorney screens show; the local one is
  // only a fallback while case preparation loads.
  const serverTimeline = casePreparation?.timeline
  if (serverTimeline && Number.isFinite(serverTimeline.minMonths) && Number.isFinite(serverTimeline.maxMonths)) {
    timelineEstimate.label = t('results.calc.monthsRange', { min: serverTimeline.minMonths, max: serverTimeline.maxMonths })
  }
  const estimatedTimeline = timelineEstimate.label
  // Sub-scores live on the same prediction as viability.overall, so an unscored case
  // has no liability figure either. hasLiabilityScore gates every place a liability
  // percentage or grade is shown; the numeric value stays 0 only for internal
  // thresholds, never for display.
  const hasLiabilityScore = typeof viability?.liability === 'number'
  const liabilityScore: number = hasLiabilityScore ? viability.liability : 0
  // Tiered by the same module the underwriting engine grades with, so this page
  // and the attorney's file can no longer put one score in two different tiers.
  const liabilityTierValue = liabilityTier(liabilityScore * 100)
  // Three-way collapse for the branching below, which only asks whether fault
  // looks clear, arguable, or unsupported.
  const liabilityOutlook = !hasLiabilityScore
    ? 'unknown'
    : liabilityTierValue === 'very_strong' || liabilityTierValue === 'strong'
      ? 'strong'
      : liabilityTierValue
  const liabilityDetails = prediction?.liability
  const rawLiabilityFactors = Array.isArray(liabilityDetails?.factors)
    ? liabilityDetails.factors.slice(0, 3)
    : explainability
        .filter((item: any) => typeof item?.feature === 'string' && item.feature.startsWith('liability_factor: '))
        .map((item: any) => String(item.feature).replace('liability_factor: ', ''))
        .slice(0, 3)
  // Predictions stored before the 40-character cap was removed still serve
  // sentences cut mid-clause, so the raw strings are screened before display.
  const liabilityFactors = rawLiabilityFactors
    .filter((factor: any) => typeof factor === 'string' && !isLegacyTruncated(factor))
    .map((factor: string) => normalizeReportText(factor))
    .filter(Boolean)
    .filter((factor: string) => !isDanglingFragment(factor))
  const comparativeFaultPercent = Math.round((liabilityDetails?.comparativeNegligence || 0) * 100)
  const liabilitySummary = normalizeReportText(liabilityFactors[0])
    || (liabilityOutlook === 'strong'
      ? t('results.calc.liabSummaryStrong')
      : liabilityOutlook === 'moderate'
        ? t('results.calc.liabSummaryModerate')
        : t('results.calc.liabSummaryWeak'))
  const liabilityConfidence = hasPoliceReport || (hasInjuryPhotos && !!parsedFacts?.incident?.narrative)
    ? 'Medium'
    : effectiveEvidenceCount > 0 || !!parsedFacts?.incident?.narrative
      ? 'Low'
      : 'Very low'
  const comparativeFaultRisk = comparativeFaultPercent >= 30 ? 'High' : comparativeFaultPercent > 0 ? 'Medium' : 'Low'
  const liabilityPositiveSignals = [
    ...liabilityFactors,
    hasPoliceReport && t('results.calc.liabPosPoliceReport'),
    hasInjuryPhotos && t('results.calc.liabPosPhotos'),
    parsedFacts?.incident?.narrative && t('results.calc.liabPosNarrative'),
  ].filter(Boolean).slice(0, 4) as string[]
  const liabilityRiskSignals = [
    !hasPoliceReport && t('results.calc.liabRiskNoPolice'),
    !hasInjuryPhotos && t('results.calc.liabRiskNoPhotos'),
    !parsedFacts?.incident?.narrative && t('results.calc.liabRiskLimitedDesc'),
    comparativeFaultPercent > 0 && t('results.calc.liabRiskSharedFault', { percent: comparativeFaultPercent }),
  ].filter(Boolean).slice(0, 4) as string[]
  const liabilityStrengthenActions = [
    !hasPoliceReport && t('results.calc.liabActUploadPolice'),
    !hasInjuryPhotos && t('results.calc.liabActAddPhotos'),
    !parsedFacts?.incident?.narrative && t('results.calc.liabActClarify'),
    t('results.calc.liabActAddWitness'),
  ].filter(Boolean).slice(0, 3) as string[]
  const evidenceLevelConfidence = (() => {
    if (effectiveEvidenceCount === 0) return { level: 'No documents', confidence: 'Low' }
    if (hasPoliceReport && hasMedicalRecords) return { level: 'Police report + medical records', confidence: 'Very high' }
    if (hasMedicalRecords) return { level: 'Medical records', confidence: 'High' }
    if (hasMedicalBills) return { level: 'Medical bills', confidence: 'Medium' }
    return { level: 'Other documents', confidence: 'Low' }
  })()
  // Round to a readable figure, but never upward. This used to snap to $5,000 steps with a
  // $5,000 minimum, which pinned every case worth less than roughly $15,000 to exactly
  // "$5,000 - $10,000" no matter what its inputs were: uploading a police report or medical
  // records could not move the number a claimant reads, even though the estimate underneath
  // was rising. Worse, the minimum sat *above* small cases, so when a case gained enough
  // evidence to leave the early-stage band it switched to its true, lower figure and looked
  // like it had lost value for supplying proof.
  // Step with the magnitude. A flat step reads as noise on a large figure and swallows
  // real movement on a small one: at $1,000 steps a $1,800 estimate displayed as $1,000,
  // a further 44% haircut on top of the early-stage discount below.
  const isEarlyStageEstimate =
    evidenceLevelConfidence.confidence === 'Low' ||
    effectiveEvidenceCount === 0 ||
    readinessDetails.percent <= 50 ||
    liabilityOutlook !== 'strong'
  // The band arrives already widened for a thin file: `calculateSettlement` drops
  // its low end as documentation confidence falls, so an unevidenced case reads as
  // less certain rather than as worth less, and it can still only be revised
  // upward as proof arrives. This page used to take 0.7x/0.9x off the endpoints
  // itself, which showed the claimant a different figure from the Dashboard, the
  // Case Tracker and both PDFs for one case — and contradicted the undiscounted
  // range this same page prints further down. `isEarlyStageEstimate` survives
  // because the caveat copy below still needs to say the file is early.
  const displaySettlementLow = settlementLow
  const displaySettlementHigh = settlementHigh
  const displaySettlementHighValue = settlementHigh
  // A band that coverage has flattened onto a single number is a cap, not a range, and
  // reads as nonsense written out as "$50,000 - $50,000".
  const displaySettlementRangeText =
    displaySettlementLow >= displaySettlementHighValue
      ? formatCurrency(displaySettlementHighValue)
      : `${formatCurrency(displaySettlementLow)} - ${formatCurrency(displaySettlementHighValue)}`
  // Keep the "most likely" point inside the range. The clamp is retained because
  // coverage caps the band's top without moving the expected value, so a capped
  // case can still hand us a median above its own high.
  const displaySettlementExpected = Math.min(
    displaySettlementHighValue,
    Math.max(displaySettlementLow, settlementExpected),
  )
  // The trial band hangs off the settlement figure on the same card, so the two can never
  // tell different stories. It used to be anchored to the raw settlement while the number
  // beside it was discounted for early-stage cases, so evidence visibly moved the trial
  // range while the settlement range sat still — the claimant saw their police report help
  // a verdict but not a settlement, which is not a distinction the engine actually makes.
  // Unless the case is genuinely policy-limit constrained (where a low cap is legitimate),
  // only trust the backend band when it lands within a defensible multiple; otherwise fall
  // back to a settlement-anchored range.
  const backendTrialLow = typeof trialRange?.p25 === 'number' ? trialRange.p25 : null
  const backendTrialHigh = typeof trialRange?.p75 === 'number' ? trialRange.p75 : null
  let potentialTrialLow: number
  let potentialTrialHigh: number
  if (policyLimitConstrained && backendTrialLow != null && backendTrialHigh != null) {
    potentialTrialLow = backendTrialLow
    potentialTrialHigh = backendTrialHigh
  } else {
    const trialFloor = Math.round(displaySettlementHighValue * 1.3)
    const trialCeil = Math.round(displaySettlementHighValue * 4)
    const backendWithinBounds =
      backendTrialLow != null &&
      backendTrialHigh != null &&
      backendTrialHigh >= backendTrialLow &&
      backendTrialLow >= trialFloor &&
      backendTrialHigh <= trialCeil
    potentialTrialLow = backendWithinBounds ? (backendTrialLow as number) : Math.round(displaySettlementHighValue * 1.35)
    potentialTrialHigh = backendWithinBounds ? (backendTrialHigh as number) : Math.round(displaySettlementHighValue * 3.25)
  }
  const treatment = Array.isArray(parsedFacts?.treatment) ? parsedFacts.treatment : []
  const structuredValuationDrivers = valueBands?.drivers || {}
  const hasErTreatment = hasErTreatmentReported(treatment, parsedFacts)
  const hasMriReportedFlag = hasMriReported(treatment, structuredValuationDrivers)
  const isRearEndCase = isRearEndCollision(parsedFacts, liabilityFactors)
  const statuteSafe = sol?.status !== 'critical' && sol?.status !== 'expired' && sol?.status !== 'warning'
  // The engine's documentation score is what actually widens the settlement
  // band, so the confidence shown beside the range now comes from the same
  // number. The local ladder below it is the pre-score fallback only.
  const servedDocumentationScore =
    typeof underwriting?.scores?.documentation === 'number' ? underwriting.scores.documentation : null
  const estimateConfidenceScore = servedDocumentationScore ?? buildEstimateConfidenceScore({
    hasMedicalRecords,
    hasMedicalBills,
    hasPoliceReport,
    hasTreatment: treatment.length > 0,
    hasErTreatment,
    hasMri: hasMriReportedFlag,
    hasInjuryPhotos,
    hasWageLossProof,
    effectiveEvidenceCount,
    liabilityOutlook,
    readinessPercent: readinessDetails.percent,
  })
  const estimateConfidenceLevel = getConsumerConfidenceLevel(estimateConfidenceScore)
  // "Litigation readiness" is the same question as "case readiness" asked with
  // different words, so it reads the one served score rather than counting a
  // different set of booleans and disagreeing with the dial above it.
  const litigationReadinessScore = readinessDetails.percent
  const litigationReadinessStatus = getReadinessStatusLabel(t, litigationReadinessScore, heuristics.readinessLabels)
  const attorneyInterestLevel = buildAttorneyInterestLevel({
    viability: overallViability,
    liabilityOutlook,
    hasErTreatment,
    hasMri: hasMriReportedFlag,
    isRearEnd: isRearEndCase,
    hasMedicalRecords,
    hasTreatment: treatment.length > 0,
  })
  const liabilityPercent = clampPercent(liabilityScore * 100)
  const liabilitySnapshotLabel = hasLiabilityScore
    ? t(LIABILITY_TIER_COPY_KEY[liabilityTierValue])
    : t('results.notScoredYet')
  // Severity has three real sources before we fall back to the damages sub-score;
  // when none of them exist the case simply has no severity figure.
  const severityRaw =
    typeof underwriting?.scores?.severity === 'number'
      ? underwriting.scores.severity
      : typeof prediction?.severity?.score === 'number'
      ? prediction.severity.score * 100
      : typeof prediction?.severity?.level === 'number'
        ? (prediction.severity.level / 4) * 100
        : typeof viability?.damages === 'number'
          ? viability.damages * 100
          : null
  const hasSeverityScore = severityRaw != null
  const severityPercent = clampPercent(severityRaw ?? 0)
  const severitySnapshotLabel = hasSeverityScore
    ? scoreLabel(severityPercent, {
        high: t('results.snapshotGrades.moderateSevere'),
        medium: t('results.snapshotGrades.moderate'),
        low: t('results.snapshotGrades.developing'),
      })
    : t('results.notScoredYet')
  // Data-driven description for the Injury Severity driver row: reflect the actual
  // reported injuries (count of injured areas) plus strong severity signals (ER, MRI)
  // instead of a static line. Falls back to the generic copy when nothing is known.
  const reportedInjuryCount = Math.max(
    Array.isArray(parsedFacts?.injuries) ? parsedFacts.injuries.length : 0,
    Array.isArray(parsedFacts?.intakeData?.injuryDetails?.bodyParts)
      ? parsedFacts.intakeData.injuryDetails.bodyParts.length
      : 0,
  )
  const severitySignals = [
    reportedInjuryCount > 0
      ? `${reportedInjuryCount} ${reportedInjuryCount === 1 ? t('results.chrome.injuryAreaOne') : t('results.chrome.injuryAreaMany')}`
      : null,
    hasErTreatment ? t('results.chrome.erTreatment') : null,
    hasMriReportedFlag ? t('results.chrome.mriImaging') : null,
  ].filter(Boolean) as string[]
  const severitySnapshotDesc = severitySignals.length > 0
    ? severitySignals.join(' • ')
    : t('results.chrome.reportedInjuries')

  // ---- Potential litigation costs (itemized, informational) ----
  // Pre-suit items are typically incurred even when a case settles without a
  // lawsuit; deposition + expert items only apply if the case is litigated.
  const hasValuation = displaySettlementExpected > 0
  const costFilingFees = hasValuation ? 400 : 0
  const costServiceFees = hasValuation ? 125 : 0
  const costRecordRetrieval = hasValuation ? Math.min(Math.max(medicalDocumentFiles.length * 75, 150), 1500) : 0
  const costOtherExpenses = hasValuation ? 350 : 0
  const costDeposition = hasValuation ? (severityPercent >= 66 ? 3000 : severityPercent >= 40 ? 2000 : 1200) : 0
  const costExpertWitness = hasValuation ? (severityPercent >= 66 ? 7500 : severityPercent >= 40 ? 4000 : 1800) : 0
  const litigationCostItems = [
    { label: 'Court filing fees', amount: costFilingFees, stage: 'pre' as const },
    { label: 'Service / citation fees', amount: costServiceFees, stage: 'pre' as const },
    { label: 'Medical record retrieval', amount: costRecordRetrieval, stage: 'pre' as const },
    { label: 'Deposition expenses', amount: costDeposition, stage: 'litigation' as const },
    { label: 'Expert witness fees', amount: costExpertWitness, stage: 'litigation' as const },
    { label: 'Other litigation expenses', amount: costOtherExpenses, stage: 'pre' as const },
  ]
  const litigationCostTotal = litigationCostItems.reduce((sum, item) => sum + item.amount, 0)
  // Inputs that would most improve a sparse valuation (shown as a missing-data note).
  const valuationMissingInputs = [
    !hasMedicalRecords && 'medical records',
    !hasMedicalBills && 'medical bills',
    treatment.length === 0 && medicalChronology.length === 0 && 'treatment history',
    documentedWageLoss === 0 && 'proof of lost wages',
  ].filter(Boolean) as string[]

  // A range, and nothing more. The high end used to carry a trailing "+" whenever no
  // policy limit capped the model, which read as a floor on the upside rather than the
  // top of a modeled band — a specific implied claim about how much a case could be
  // worth. The uncertainty belongs in the surrounding copy, not in the figure.
  const trialValueText = `${formatCurrency(potentialTrialLow)} - ${formatCurrency(potentialTrialHigh)}`
  const severityFactorRows = [
    { label: 'MRI findings', present: hasMriReportedFlag },
    { label: 'Treatment duration', present: treatment.length >= 2 || medicalChronology.length >= 2 },
    {
      label: 'Injections',
      present: Array.isArray(structuredValuationDrivers.procedures) &&
        structuredValuationDrivers.procedures.some((item: string) => /injection|epidural/i.test(String(item))),
    },
    {
      label: 'Surgery',
      present: prediction?.severity?.level >= 4 ||
        String(structuredValuationDrivers.surgeryStatus || '').toLowerCase().includes('surgery'),
    },
  ]
  const attorneyAcceptanceProbability = underwriting?.attorneyAcceptance?.probability ?? buildAttorneyAcceptanceProbability({
    settlementHigh: displaySettlementHigh,
    settlementLow: displaySettlementLow,
    liabilityPercent,
    severityPercent,
    completenessPercent: readinessDetails.percent,
    hasMedicalRecords,
    hasMedicalBills,
    policyLimitConstrained,
  })
  const attorneyAcceptanceLabel = scoreLabel(attorneyAcceptanceProbability, {
    high: t('results.snapshotGrades.veryLikely'),
    medium: t('results.snapshotGrades.possible'),
    low: t('results.snapshotGrades.uncertain'),
  })
  const attorneyAcceptanceDrivers = [
    liabilityOutlook === 'strong' && 'Strong liability',
    severityPercent >= 70 && 'Severe injuries',
    venueCounty && `${venueCounty} venue`,
    insuranceRecoveryPercent >= 70 && 'Insurance available',
    hasMedicalRecords && 'Treatment records available',
  ].filter(Boolean).slice(0, 4) as string[]
  const rankedSnapshotAttorneys = rankedAttorneyCards.slice(0, 3)
  // The same score that widened the settlement band, so the row explaining the
  // band and the band itself cannot disagree. `evidenceCompletionPercent` is a
  // local five-item checklist that reads close enough to be believed and is not
  // what the engine used: a case showing "60% of key documents added" had its
  // low end widened on a documentation score nearer 47.
  const documentationScore = servedDocumentationScore ?? evidenceCompletionPercent
  const treatmentStrengthLevel = getTreatmentStrengthLabel({
    hasErTreatment,
    hasMri: hasMriReportedFlag,
    treatmentCount: treatment.length,
    chronologyCount: medicalChronology.length,
  })
  const liabilityStrengthLevel: ConsumerConfidenceLevel = liabilityConfidenceLevel(liabilityTierValue)
  const deadlineRiskLabel =
    sol?.status === 'critical' || sol?.status === 'expired'
      ? t('results.calc.riskUrgent')
      : sol?.status === 'warning'
        ? t('results.calc.riskWatch')
        : t('results.calc.riskSafe')
  const estimateConfidenceReasons = [
    !hasMedicalRecords && t('results.calc.reasonMissingMedRecords'),
    !hasMedicalBills && t('results.calc.reasonMissingMedBills'),
    !hasPoliceReport && t('results.calc.reasonNoPoliceReport'),
    liabilityOutlook !== 'strong' && t('results.calc.reasonLiabilityNotEstablished'),
    treatment.length === 0 && t('results.calc.reasonLimitedTreatment'),
  ].filter(Boolean).slice(0, 4) as string[]
  const litigationReadinessMissing = [
    !hasMedicalRecords && t('results.calc.readyMedicalRecords'),
    !hasMedicalBills && t('results.calc.readyBills'),
    !hasPoliceReport && t('results.calc.readyPoliceReport'),
    !hasInjuryPhotos && t('results.calc.readyPhotos'),
    !hasWageLossProof && t('results.calc.readyWageLoss'),
    treatment.length === 0 && t('results.calc.readyTreatmentHistory'),
  ].filter(Boolean).slice(0, 4) as string[]
  const attorneyInterestFactors = [
    isRearEndCase && 'Rear-end collision',
    assessment?.claimType === 'auto' && !isRearEndCase && 'Auto accident',
    assessment?.claimType && assessment.claimType !== 'auto' && `${formatClaimTypeLabel(assessment.claimType)} case type`,
    hasErTreatment && 'ER visit',
    hasMriReportedFlag && 'MRI reported',
    liabilityOutlook === 'strong' && 'Clear liability signals',
    treatment.length > 0 && 'Treatment documented',
  ].filter(Boolean).slice(0, 4) as string[]
  const attorneyInterestMissing = [
    !hasMedicalRecords && t('results.calc.aimMedicalRecords'),
    treatment.length === 0 && t('results.calc.aimTreatmentHistory'),
    !hasPoliceReport && liabilityOutlook !== 'strong' && t('results.calc.aimLiabilityDocs'),
  ].filter(Boolean).slice(0, 3) as string[]
  const caseCompletenessItems = [
    { key: 'medicalRecords', label: t('results.calc.ccMedicalRecords'), done: hasMedicalRecords, boost: '+10%' },
    { key: 'medicalBills', label: t('results.calc.ccMedicalBills'), done: hasMedicalBills, boost: '+8%' },
    { key: 'policeReport', label: t('results.calc.ccPoliceReport'), done: hasPoliceReport, boost: '+12%' },
    { key: 'wageLoss', label: t('results.calc.ccWageLoss'), done: hasWageLossProof, boost: '+6%' },
  ]
  const caseCompletenessPercent = Math.round(
    (caseCompletenessItems.filter((item) => item.done).length / caseCompletenessItems.length) * 100
  )
  const strongestCaseFactors = [
    hasErTreatment && 'ER treatment reported',
    hasMriReportedFlag && 'MRI reported',
    treatment.length > 0 && 'Treatment documented',
    hasPoliceReport && 'Police report on file',
    liabilityOutlook === 'strong' && 'Clear responsibility signals',
    hasMedicalRecords && 'Medical records provided',
  ].filter(Boolean).slice(0, 4) as string[]
  const missingValueDrivers = caseCompletenessItems.filter((item) => !item.done)
  const aiCaseSummaryBullets = Array.from(new Set([
    liabilityOutlook === 'strong'
      ? t('results.summaryBullets.defendantResponsible')
      : liabilityOutlook === 'moderate'
        ? t('results.summaryBullets.responsibilityDisputed')
        : t('results.summaryBullets.liabilityNeedsFacts'),
    treatment.length > 0 || hasMedicalRecords
      ? t('results.summaryBullets.injuriesSupported')
      : t('results.summaryBullets.treatmentLimited'),
    hasMedicalRecords || hasMedicalBills || hasPoliceReport
      ? t('results.summaryBullets.documentationSupports')
      : t('results.summaryBullets.additionalEvidence'),
    missingValueDrivers.length > 0
      ? t('results.summaryBullets.additionalEvidence')
      : t('results.summaryBullets.coreDocsPresent')
  ]))
  const totalEconomicLoss = documentedMedicalCharges + documentedWageLoss + documentedOutOfPocket
  const venueFriendlinessScore = venueState === 'CA'
    ? /los angeles/i.test(String(venueCounty || '')) ? 4 : 3
    : 3
  const venueImpactPercent = venueState === 'CA'
    ? /los angeles/i.test(String(venueCounty || '')) ? 18 : 10
    : 5
  const deadlineWarningText =
    sol?.status === 'critical' || sol?.status === 'expired' || sol?.status === 'warning'
      ? sol?.status === 'expired'
        ? 'Your filing deadline may have already passed.'
        : 'Your claim may be approaching a filing deadline.'
      : null
  const confidenceImprovesWhen = [
    { label: 'Medical records uploaded', done: hasMedicalRecords },
    { label: 'Medical bills uploaded', done: hasMedicalBills },
    { label: 'Police report uploaded', done: hasPoliceReport },
  ]
  const improveCaseActions = [
    !hasMedicalRecords && { label: 'Medical records', impact: 'Highest impact' as const },
    !hasMedicalBills && { label: 'Medical bills', impact: 'Medium impact' as const },
    !hasPoliceReport && { label: 'Police report', impact: 'Medium impact' as const },
    !hasInjuryPhotos && hasMedicalRecords && hasMedicalBills && { label: 'Injury photos', impact: 'Helpful' as const },
  ].filter(Boolean) as Array<{ label: string; impact: string }>
  const topImproveStep = !hasMedicalRecords
    ? {
        title: 'Upload injury treatment records',
        helper: 'Treatment records are usually the fastest way to improve estimate confidence.',
      }
    : !hasMedicalBills
      ? {
          title: 'Upload medical bills',
          helper: 'Bills help confirm economic damages and improve confidence.',
        }
      : !hasPoliceReport
        ? {
            title: 'Upload police report',
            helper: 'A police report can strengthen liability documentation.',
          }
        : null
  const caseSignalRows = [
    { signal: t('results.calc.signalDocumentation'), status: `${documentationScore}%` },
    { signal: t('results.calc.signalTreatment'), status: formatStrengthLabel(t, treatmentStrengthLevel) },
    { signal: t('results.calc.signalLiability'), status: formatStrengthLabel(t, liabilityStrengthLevel) },
    { signal: t('results.calc.signalDeadline'), status: deadlineRiskLabel },
  ]
  const estimateConfidenceLevelLabel = estimateConfidenceLevel === 'High' ? t('results.shared.high') : estimateConfidenceLevel === 'Medium' ? t('results.shared.medium') : t('results.shared.low')
  const consumerEstimateLabel = t('results.calc.confidenceLabel', { level: estimateConfidenceLevelLabel })
  // Self-reported economic inputs the client may have skipped at intake. Unlike
  // the document-evidence prompts above, these are the dollar figures that feed
  // the valuation directly — when missing, the estimate is a conservative floor.
  const hasReportedInsuranceInfo =
    policyLimitConstrained ||
    !!(
      parsedFacts?.insurance?.defendant_coverage_limits ||
      parsedFacts?.insurance?.um_uim ||
      parsedFacts?.insurance?.has_um_uim_coverage
    )
  // Coverage is the one missing input that can invalidate the headline number
  // rather than refine it: a $177,000 claim against a 15/30 policy recovers
  // $15,000. It was a single bullet in the five-item list below, ranked
  // alongside property damage, and the range itself said nothing at all — so
  // the figure a claimant reads first looked unconditional when the largest
  // condition on it was simply unknown. See `coverageNote.ts` for why this is
  // three states rather than two.
  const coveragePolicyLimit =
    underwriting?.settlement?.coverage?.defendantLimit ?? settlementRange?.policyLimit ?? null
  const coverageNoteType = coverageNoteKind({
    policyLimitConstrained,
    policyLimit: coveragePolicyLimit,
  })
  const coverageNote =
    coverageNoteType === 'capped'
      ? t('results.value.coverageCapped', {
          limit: formatCurrency(coveragePolicyLimit),
          modelled: formatCurrency(
            underwriting?.settlement?.uncappedExpected ??
              settlementRange?.uncappedExpected ??
              settlementExpected,
          ),
        })
      : coverageNoteType === 'unknown'
        ? t(assessment?.claimType === 'auto' ? 'results.value.coverageUnknown' : 'results.value.coverageUnknownGeneric')
        : null

  const reportedPropertyDamage = Number(
    damagesObj.estimated_property_damage || damagesObj.property_damage || 0
  )
  const reportedFutureTreatment = Number(
    damagesObj.estimated_future_med_charges || damagesObj.future_medical || 0
  )
  // What the estimate is missing, described as inputs to a calculation rather than as
  // levers on the outcome. These are losses a claimant either has or does not have;
  // recording them makes the estimate reflect them, which is not the same thing as
  // making the case worth more — and future medical care in particular is a decision
  // for a doctor, so nothing here should read as a reason to seek more treatment.
  const missingEstimateInputs = [
    documentedMedicalCharges <= 0 && {
      label: t('results.calc.inputMedicalBillTotal'),
      helper: t('results.calc.inputMedicalBillTotalHelper'),
    },
    documentedWageLoss <= 0 && {
      label: t('results.calc.inputLostWages'),
      helper: t('results.calc.inputLostWagesHelper'),
    },
    !hasReportedInsuranceInfo && {
      label: t('results.calc.inputInsuranceLimits'),
      helper: t('results.calc.inputInsuranceLimitsHelper'),
    },
    reportedPropertyDamage <= 0 && {
      label: t('results.calc.inputPropertyDamage'),
      helper: t('results.calc.inputPropertyDamageHelper'),
    },
    reportedFutureTreatment <= 0 && {
      label: t('results.calc.inputFutureTreatment'),
      helper: t('results.calc.inputFutureTreatmentHelper'),
    },
  ].filter(Boolean) as Array<{ label: string; helper: string }>
  const litigationExposureText = isEarlyStageEstimate
    ? t('results.calc.litExposurePreliminary')
    : `${formatCurrency(potentialTrialLow)} - ${formatCurrency(potentialTrialHigh)}`
  const litigationExposureHelper = isEarlyStageEstimate
    ? t('results.calc.litExposureHelperEarly')
    : t('results.calc.litExposureHelperModeled')
  const formatSolRemaining = () => {
    if (sol?.yearsRemaining == null) return t('results.calc.solFallback')
    const y = Math.floor(sol.yearsRemaining)
    const m = Math.round((sol.yearsRemaining % 1) * 12)
    const parts = []
    if (y > 0) parts.push(t(y > 1 ? 'results.calc.years' : 'results.calc.year', { count: y }))
    if (m > 0) parts.push(t(m > 1 ? 'results.calc.months' : 'results.calc.month', { count: m }))
    return parts.join(' ') || t('results.calc.solFallback')
  }
  const solRemaining = formatSolRemaining()
  const solDeadline = formatCalendarDate(sol?.expiresAt, undefined, 'en-US')
  const solStatusTone = sol?.status === 'critical' || sol?.status === 'expired'
    ? 'bg-red-50 border-red-200 text-red-800'
    : sol?.status === 'warning'
      ? 'bg-amber-50 border-amber-200 text-amber-800'
      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
  const handleCopyShareLink = () => {
    // Build a read-only share URL (?share=1) so recipients get a view-only
    // report rather than the fully editable owner view (#12).
    const url = new URL(window.location.href)
    url.searchParams.set('share', '1')
    navigator.clipboard.writeText(url.toString()).then(() => {
      setShareCopied(true)
      setTimeout(() => setShareCopied(false), 2000)
    })
  }

  const handleDownloadReportPdf = async () => {
   try {
    const { downloadResultsCaseReportPdf } = await import('../lib/reportPdfExports')
    const toneFromPct = (p: number): 'strong' | 'moderate' | 'weak' => (p >= 66 ? 'strong' : p >= 40 ? 'moderate' : 'weak')
    const jurisdiction = [venueCounty, venueState === 'CA' ? 'California' : venueState].filter(Boolean).join(', ') || 'Jurisdiction unavailable'
    const caseDetails: { label: string; value: string; tone: 'strong' | 'moderate' | 'weak'; desc: string }[] = [
      { label: 'Fault / Liability', value: liabilitySnapshotLabel, tone: toneFromPct(liabilityPercent), desc: liabilitySummary || 'Based on the reported facts.' },
      { label: 'Injury Severity', value: severitySnapshotLabel, tone: toneFromPct(severityPercent), desc: severitySnapshotDesc },
      { label: 'Treatment History', value: treatmentStrengthLevel, tone: treatmentStrengthLevel === 'High' ? 'strong' : treatmentStrengthLevel === 'Medium' ? 'moderate' : 'weak', desc: treatment.length > 0 ? `${treatment.length} treatment record${treatment.length === 1 ? '' : 's'} on file.` : 'No treatment records yet.' },
      { label: 'Lost Income', value: documentedWageLoss > 0 ? 'Documented' : 'Not added', tone: documentedWageLoss > 0 ? 'moderate' : 'weak', desc: documentedWageLoss > 0 ? `${formatCurrency(documentedWageLoss)} in lost wages reported.` : 'Add wage-loss proof to strengthen this.' },
      { label: 'Insurance Coverage', value: insuranceRecoveryPercent >= 75 ? 'Sufficient' : insuranceRecoveryPercent >= 50 ? 'Developing' : 'Unclear', tone: toneFromPct(insuranceRecoveryPercent), desc: insuranceRecoveryLabel },
      { label: 'Documentation', value: scoreLabel(documentationScore, { high: 'Strong', medium: 'Developing', low: 'Low' }), tone: toneFromPct(documentationScore), desc: `${documentationScore}% of key documents added.` },
      { label: 'Venue (Location)', value: venueFriendlinessScore >= 4 ? 'Favorable' : 'Moderate', tone: venueFriendlinessScore >= 4 ? 'strong' : 'moderate', desc: formatVenueLabel(venueState, venueCounty) || 'Venue unavailable' },
    ]
    const litigationCosts = hasValuation
      ? {
          items: litigationCostItems.map((item) => ({
            label: item.label,
            amountText: formatCurrency(item.amount),
            litigated: item.stage === 'litigation',
          })),
          totalText: formatCurrency(litigationCostTotal),
        }
      : null
    const attorneyMatches = (rankedSnapshotAttorneys.length > 0
      ? rankedSnapshotAttorneys.map((a: any, i: number) => ({
          name: String(a?.name ?? a?.law_firm?.name ?? `Top match ${i + 1}`),
          detail: [venueCounty || venueState, formatClaimTypeLabel(assessment?.claimType)].filter(Boolean).join(' - '),
          meta: [getResponseSignal(a, t), 'Free consultation'].filter(Boolean).join(' - '),
          score: formatMatchScore(a?.matchScore ?? a?.match_score ?? a?.score, 94 - i * 3),
        }))
      : [
          { name: 'Top local match', detail: [venueCounty || venueState, formatClaimTypeLabel(assessment?.claimType)].filter(Boolean).join(' - '), meta: 'Responds quickly - Free consultation', score: '94%' },
          { name: 'Experienced attorney', detail: [venueCounty || venueState, formatClaimTypeLabel(assessment?.claimType)].filter(Boolean).join(' - '), meta: 'Personal injury - Bilingual - Free consultation', score: '91%' },
          { name: 'Local trial attorney', detail: [venueCounty || venueState, formatClaimTypeLabel(assessment?.claimType)].filter(Boolean).join(' - '), meta: 'Local experts - Free consultation', score: '88%' },
        ]
    ).slice(0, 3)
    // Build the PDF's next-steps list from primitives rather than the render-scope
    // `nextStepItems` const: in the submitted-case view the component early-returns
    // before `nextStepItems` is initialized, so referencing it here would throw a TDZ
    // ReferenceError when a guest downloads the PDF from that screen. Keep the copy in
    // sync with the on-screen nextStepItems.
    const pdfDocsDesc = hasMedicalRecords
      ? 'Add injury photos and wage-loss proof so attorneys see the full picture. Stronger files draw more attorney interest.'
      : 'Attorneys see a limited summary until you add medical records. Cases with records are valued materially higher.'
    const nextSteps = [
      ...(hasUploadedMedicalEvidence && medicalChronology.length > 0
        ? [{ title: 'Review your treatment timeline', desc: 'Confirm or adjust your medical story so attorneys see an accurate timeline.', done: !medicalReviewPending, optional: false }]
        : []),
      { title: 'Send your case for attorney review', desc: 'Attorneys who handle cases like yours review it. Free, with no obligation.', done: false, optional: false },
      { title: 'Add records for a stronger review', desc: pdfDocsDesc, done: hasMedicalRecords && hasInjuryPhotos && hasWageLossProof, optional: false },
    ]
    const fmtTimelineDate = (iso: unknown) => {
      if (!iso) return 'Treatment'
      const t = new Date(iso as string)
      return Number.isFinite(t.getTime())
        ? t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : 'Treatment'
    }
    const treatmentTimeline: { label: string; detail: string }[] = (Array.isArray(medicalChronology) ? medicalChronology : [])
      .filter((e: any) => e?.source === 'medical_record' || e?.source === 'treatment' || e?.date)
      .slice(0, 6)
      .map((e: any) => ({
        label: fmtTimelineDate(e?.date) === 'Treatment' ? String(e?.label || 'Treatment') : fmtTimelineDate(e?.date),
        detail: String(e?.description || e?.summary || e?.provider || e?.details || e?.label || '').slice(0, 80),
      }))
      .filter((r) => r.detail)
    if (treatmentTimeline.length === 0 && Array.isArray(treatment)) {
      for (const t of treatment.slice(0, 6)) {
        const detail = String((t as any)?.type || (t as any)?.provider || (t as any)?.facility || (t as any)?.description || '').slice(0, 80)
        if (detail) treatmentTimeline.push({ label: fmtTimelineDate((t as any)?.date), detail })
      }
    }
    const hasAnyTreatment = treatment.length > 0 || (Array.isArray(medicalChronology) && medicalChronology.length > 0)
    const medicalSummary = hasMedicalRecords
      ? 'Medical records are on file and support the reported injuries and treatment history.'
      : hasAnyTreatment
        ? 'Treatment has been reported. Uploading medical records and bills will strengthen the injury and damages picture.'
        : 'No medical treatment has been documented yet. Adding records and bills will significantly strengthen the case.'
    await downloadResultsCaseReportPdf({
      referenceId: (assessment?.id ?? '').slice(0, 8).toUpperCase() || null,
      claimLabel: caseSnapshotClaimLabel,
      jurisdiction,
      incidentDate: snapshotIncidentDate ?? 'Not provided',
      caseReadinessLabel,
      caseReadinessProgress: `${caseReadinessComplete}/${caseReadinessTotal}`,
      evidenceCompletionPercent,
      solRemaining,
      solDeadline,
      estimatedTimeline,
      settlementRangeText: displaySettlementRangeText,
      settlementExpectedText: formatCurrency(displaySettlementExpected),
      estimateConfidenceLevel,
      valuationMissingInputs,
      trialValueText,
      trialExpectedText: formatCurrency(Math.round((potentialTrialLow + potentialTrialHigh) / 2)),
      litigationCosts,
      liabilityLabel: liabilitySnapshotLabel,
      liabilitySummary: liabilitySummary || 'Based on the facts provided, fault may rest with the other party. More evidence will strengthen liability.',
      liabilityChecklist: liabilityChecklist.map((r) => ({ label: r.label, ok: r.ok })),
      liabilityPercent: Math.round(liabilityPercent),
      medicalTreatmentStrength: treatmentStrengthLevel,
      medicalRecordsOnFile: hasMedicalRecords,
      medicalBillsDocumented: hasMedicalBills,
      medicalBillsText: documentedMedicalCharges > 0 ? formatCurrency(documentedMedicalCharges) : null,
      medicalSummary,
      treatmentTimeline,
      attorneyInterestWord,
      attorneyInterestPercent: attorneyInterestPct,
      attorneyInterestSummary: attorneyInterestLevel === 'High' ? 'Your case looks attractive to attorneys based on the current facts.' : 'Your case has potential, but additional records will help attract more attorney interest.',
      attorneyInterestMissing,
      attorneyMatches,
      caseDetails,
      topActions: snapshotTopActions.map((a) => ({ title: a.title, desc: a.desc, boost: a.boost })),
      nextSteps,
      aiSummaryBullets: aiCaseSummaryBullets,
      valueDrivers: valueDriverRows.map((r) => ({ label: r.label, level: impactWord(r.level) })),
      deadlineWarning:
        [
          deadlineWarningText,
          sol && (sol.authority?.verification?.required ?? true) ? t('intake.sol_legalVerification') : null,
        ]
          .filter(Boolean)
          .join(' ') || null,
      assessmentId: assessment?.id,
    })
   } catch (err) {
     console.error('Failed to generate case report PDF:', err)
     const detail = err instanceof Error && err.message ? `\n\nDetails: ${err.message}` : ''
     alert(`Sorry, the case report PDF could not be generated right now. Please try again.${detail}`)
   }
  }
  const nextSteps = missingDocItems.length > 0
    ? missingDocItems.slice(0, 3).map((item: any) => item.label)
    : readinessMissing.slice(0, 3)
  const facts = parsedFacts
  const injuries = Array.isArray(facts.injuries) ? facts.injuries : []
  const damages = facts.damages || {}
  const strengths = [
    facts.incident?.narrative ? 'Clear incident narrative' : null,
    evidenceCount > 0 ? 'Supporting evidence uploaded' : null,
    treatment.length > 0 ? 'Treatment documented' : null,
    damages.med_charges || damages.med_paid || damages.wage_loss ? 'Financial impact documented' : null
  ].filter(Boolean) as string[]
  const weaknesses = [
    !facts.incident?.narrative ? 'Incident narrative is missing' : null,
    !facts.incident?.location ? 'Incident location is missing' : null,
    injuries.length === 0 ? 'Injury details are missing' : null,
    treatment.length === 0 ? 'Treatment history is missing' : null,
    evidenceCount === 0 ? 'Evidence files are missing' : null
  ].filter(Boolean) as string[]
  const insurerArguments = [
    treatment.length === 0 ? 'They may argue there is a treatment gap or no injury documentation.' : null,
    evidenceCount === 0 ? 'They may claim the case lacks objective evidence.' : null,
    !facts.incident?.narrative ? 'They may dispute how the incident happened.' : null
  ].filter(Boolean) as string[]
  const buildWageLossTemplate = (form: typeof wageLossForm) => `Wage Loss Documentation

Employer name: ${form.employerName || ''}
Supervisor/HR contact: ${form.supervisorContact || ''}
Position/title: ${form.positionTitle || ''}

Dates missed: ${form.datesMissed || ''}
Reason missed (injury-related): ${form.reasonMissed || ''}
Hourly rate / salary: ${form.hourlyRate || ''}
Typical hours per week: ${form.typicalHours || ''}

Notes:
${form.notes || ''}

Checklist:
- Attach pay stubs for 3 months prior to incident
- Include a letter from employer confirming missed time
`
  const filledWageLossTemplate = buildWageLossTemplate(wageLossForm)
  const showSavePrompt = isLoggedIn === false
  const alertMessages = [
    readinessMissing.includes('Evidence uploads') ? 'You’re falling behind on documentation.' : null,
    readinessMissing.includes('Treatment history') ? 'This gap could weaken your case.' : null,
    readinessMissing.includes('Incident narrative') ? 'Now is a good time to follow up on your incident details.' : null,
    readinessMissing.includes('Damages/financial impact') ? 'Now is a good time to add wage loss or bills.' : null
  ].filter(Boolean) as string[]
  const statusUpdates = [
    `Your case readiness is ${readinessDetails.percent}%.`,
    evidenceCount > 0 ? 'Evidence is uploaded and attached to your assessment.' : 'No evidence uploaded yet.',
    parsedFacts?.incident?.date ? 'Incident date is on file.' : 'Incident date is still missing.',
    treatment.length > 0 ? 'Treatment history is documented.' : 'Treatment history is still missing.'
  ]
  const getCoachAnswer = (question: string) => {
    const normalized = question.toLowerCase()
    if (normalized.includes('normal')) {
      return treatment.length > 0
        ? 'Based on your recorded treatment history, ongoing symptoms can be common. Keep documenting each visit.'
        : 'It may be normal, but no treatment history is recorded yet. If you sought care, add it to strengthen your case.'
    }
    if (normalized.includes('worried') || normalized.includes('worry')) {
      return readinessMissing.length > 0
        ? `You still have a few gaps: ${readinessMissing.join(', ')}. Filling these reduces risk.`
        : 'You look in good shape—no major gaps detected in your assessment.'
    }
    if (normalized.includes('next')) {
      if (readinessMissing.length === 0) {
        return 'You are ready for attorney review. Consider uploading any new evidence as it comes in.'
      }
      return `Focus next on: ${readinessMissing.slice(0, 2).join(' and ')}.`
    }
    return 'I can help. Try asking about what to do next, whether something is normal, or if you should worry.'
  }

  const handleSaveWageLoss = async () => {
    if (!assessment) return
    if (isSharedReadOnly) return // view-only shared report cannot save wage loss (#12)
    if (!isLoggedIn) {
      setWageLossStatus('Sign in to save this to your assessment.')
      return
    }
    try {
      setWageLossSaving(true)
      setWageLossStatus(null)
      await updateAssessment(assessment.id, {
        caseAcceleration: {
          wageLoss: { ...wageLossForm }
        }
      })
      setAssessment({
        ...assessment,
        facts: {
          ...parsedFacts,
          caseAcceleration: {
            ...(parsedFacts?.caseAcceleration || {}),
            wageLoss: { ...wageLossForm }
          }
        }
      })
      setWageLossStatus('Saved to your assessment.')
    } catch (error) {
      setWageLossStatus('Failed to save. Please try again.')
    } finally {
      setWageLossSaving(false)
    }
  }

  const handleDownloadWageLossPdf = async () => {
    const { downloadWageLossTemplatePdf } = await import('../lib/reportPdfExports')
    await downloadWageLossTemplatePdf({
      templateText: filledWageLossTemplate,
      assessmentId: assessment?.id,
    })
  }

  const parseEstimateAmount = (value: string) => {
    const parsed = Number(value.replace(/[$,]/g, ''))
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  }

  const handleSaveDamageEstimates = async () => {
    if (!assessment) return
    if (isSharedReadOnly) return // view-only shared report cannot mutate the case (#12)
    try {
      setDamageEstimateSaving(true)
      setDamageEstimateStatus(null)
      const result = await saveDamageEstimates(assessment.id, {
        medicalBillsEstimate: parseEstimateAmount(damageEstimateForm.medicalBillsEstimate),
        lostWagesEstimate: parseEstimateAmount(damageEstimateForm.lostWagesEstimate),
        outOfPocketEstimate: parseEstimateAmount(damageEstimateForm.outOfPocketEstimate),
        propertyDamageEstimate: parseEstimateAmount(damageEstimateForm.propertyDamageEstimate),
        futureTreatmentEstimate: parseEstimateAmount(damageEstimateForm.futureTreatmentEstimate),
        notes: damageEstimateForm.notes.trim() || undefined,
      })
      setDamageEstimateStatus('Saved estimates and refreshed your settlement and trial ranges.')
      setDamageEstimateHydrated(false)
      await loadCaseInsights()
      if (result?.facts) {
        setAssessment((current: any) => current ? { ...current, facts: result.facts } : current)
      }
    } catch (error) {
      setDamageEstimateStatus('Could not save estimates. Please try again.')
    } finally {
      setDamageEstimateSaving(false)
    }
  }

  const whatThisMeansStateLabel = venueState === 'CA' ? t('results.calc.california') : venueState
  const whatThisMeansBullets = [
    liabilitySummary,
    injuries.length > 0 && t('results.calc.wtmInjuryDamages'),
    treatment.length > 0 && t('results.calc.wtmTreatmentSupports'),
    settlementBenchmarks
      ? t('results.calc.wtmComparable', { claim: formatClaimTypeLabel(assessment?.claimType, t), state: whatThisMeansStateLabel, p50: formatCurrency(settlementBenchmarks.p50), range: benchmarkRangeText })
      : t('results.calc.wtmSimilar', { state: whatThisMeansStateLabel, range: displaySettlementRangeText }),
    missingDocItems.length > 0 && t('results.calc.wtmFastest', { items: missingDocItems.slice(0, 2).map((item: any) => (item?.label ?? '').toLowerCase()).join(` ${t('results.calc.and')} `) })
  ].filter(Boolean) as string[]
  const displayedPlaintiffMedicalReview = hasHipaaConsent && plaintiffMedicalReview
    ? {
        ...plaintiffMedicalReview,
        missingItems: {
          important: (plaintiffMedicalReview.missingItems?.important ?? [])
            .filter((item: any) => !String(`${item?.key ?? ''} ${item?.label ?? ''}`).toLowerCase().includes('hipaa')),
          helpful: (plaintiffMedicalReview.missingItems?.helpful ?? [])
            .filter((item: any) => !String(`${item?.key ?? ''} ${item?.label ?? ''}`).toLowerCase().includes('hipaa')),
        },
      }
    : plaintiffMedicalReview
  const displayedCommandCenter = hasHipaaConsent && commandCenter
    ? {
        ...commandCenter,
        missingItems: (commandCenter.missingItems ?? [])
          .filter((item: any) => !String(`${item?.key ?? ''} ${item?.label ?? ''}`).toLowerCase().includes('hipaa')),
      }
    : commandCenter
  // Only treat the medical-story review as "pending" when there's an actual
  // timeline to confirm; otherwise the attorney-review CTA stayed stuck
  // redirecting to an empty medical section instead of opening the popup (#225).
  const medicalReviewPending = hasUploadedMedicalEvidence && medicalChronology.length > 0 && (plaintiffMedicalReview?.review.status ?? 'pending') === 'pending'
  const topMissingDocLabels = missingDocItems
    .slice(0, 3)
    .map((item: any) => item?.label)
    .filter(Boolean)
  const bestMissingDoc = missingDocItems.find((item: any) => item?.priority === 'high') ?? missingDocItems[0]
  const supportingNextAction = bestMissingDoc
    ? getMissingDocAction(t, bestMissingDoc, assessment?.id)
    : medicalReviewPending
      ? { label: 'Review medical story', to: '#medical-story-review' }
      : null
  const primaryReviewActionLabel = 'See if an attorney wants your case'
  // No medical-review branch here any more. It promised "we will ask you to
  // confirm or skip the medical story before attorneys receive the case", which
  // stopped being true when that stopped gating the send.
  const primaryReviewActionHelper = isLoggedIn === false
    ? 'Create a secure account first so attorneys have a real contact, saved case, and consent trail.'
    : 'Cases with similar characteristics are commonly reviewed by personal injury attorneys.'
  const liabilityClarityDisplay = t(LIABILITY_TIER_COPY_KEY[liabilityTierValue])
  const liabilityModifierExplanation = getLiabilityModifierExplanation(t, {
    liabilityScore,
    comparativeFaultPercent,
  })
  const injuryTreatmentModifierExplanation = getInjuryTreatmentModifierExplanation(t, {
    severityLevel: prediction?.severity?.level,
    hasTreatment: treatment.length > 0,
    chronologyCount: medicalChronology.length,
    treatmentGapCount: treatmentGapItems.length,
  })
  const evidenceModifierExplanation = getEvidenceModifierExplanation(t, evidenceLevelConfidence.confidence)
  const calculationModifierRows = [
    liabilityModifierExplanation,
    injuryTreatmentModifierExplanation,
    evidenceModifierExplanation,
  ]
  const valuationKeyDrivers = [
    liabilityOutlook === 'strong' ? t('results.calc.driverClearLiability') : liabilityOutlook === 'moderate' ? t('results.calc.driverMixedLiability') : t('results.calc.driverUnclearLiability'),
    hasMedicalRecords ? t('results.calc.driverMedicalRecords') : null,
    hasMedicalBills ? t('results.calc.driverMedicalBillsIncluded') : null,
    structuredValuationDrivers.priorInjury && structuredValuationDrivers.priorInjury !== 'none' ? t('results.calc.driverPriorInjury') : null,
    structuredValuationDrivers.representationStage && structuredValuationDrivers.representationStage !== 'no_lawyer' ? t('results.calc.driverLitigationStage') : null,
    structuredValuationDrivers.surgeryStatus && structuredValuationDrivers.surgeryStatus !== 'not_discussed' ? t('results.calc.driverSurgeryStatus') : null,
    Array.isArray(structuredValuationDrivers.procedures) && structuredValuationDrivers.procedures.some((item: string) => item !== 'none' && item !== 'unknown') ? t('results.calc.driverProcedures') : null,
    Array.isArray(structuredValuationDrivers.futureTreatment) && structuredValuationDrivers.futureTreatment.some((item: string) => item !== 'none' && item !== 'unknown') ? t('results.calc.driverFutureTreatment') : null,
    structuredValuationDrivers.wageLoss > 0 ? t('results.calc.driverWageLoss') : null,
    prediction?.severity?.level >= 3 ? t('results.calc.driverHighSeverity') : prediction?.severity?.level >= 2 ? t('results.calc.driverModerateSeverity') : null,
    treatment.length > 0 ? t('results.calc.driverTreatmentDocumented') : t('results.calc.driverTreatmentUndocumented'),
    policyLimitConstrained ? t('results.calc.driverPolicyLimits') : null,
    evidenceLevelConfidence.confidence !== 'Very high' ? t('results.calc.driverEvidenceLimits') : null,
  ].filter(Boolean).slice(0, 7) as string[]
  const estimateImprovementItems = [
    !hasMedicalRecords && t('results.calc.improveMedicalRecords'),
    !hasMedicalBills && t('results.calc.improveMedicalBills'),
    !hasPoliceReport && t('results.calc.improvePoliceReport'),
    treatment.length === 0 && t('results.calc.improveTreatmentDetails'),
    !hasWageLossProof && t('results.calc.improveWageLoss'),
  ].filter(Boolean).slice(0, 4) as string[]
  const diyRiskFlags = [
    settlementHigh >= 75000 && t('results.calc.diyFlagHighSettlement'),
    comparativeFaultPercent >= 20 && t('results.calc.diyFlagSharedFault'),
    missingDocItems.some((item: any) => item?.priority === 'high') && t('results.calc.diyFlagMissingRecords'),
    sol?.status === 'critical' || sol?.status === 'expired' ? t('results.calc.diyFlagDeadline') : null,
  ].filter(Boolean) as string[]
  const diySuitabilityLabel = diyRiskFlags.length >= 2
    ? t('results.calc.diyAttorneyRecommended')
    : diyRiskFlags.length === 1
      ? t('results.calc.diyUseCaution')
      : t('results.calc.diyPotentialFit')
  const deadlineUrgencyLabel = sol?.status === 'critical' || sol?.status === 'expired'
    ? t('results.calc.riskUrgent')
    : sol?.status === 'warning'
      ? t('results.calc.riskWatch')
      : solDeadline
        ? t('results.calc.riskLow')
        : t('results.calc.riskUnknown')
  const guidedNextSteps = [
    isLoggedIn === false && 'Create your secure account so the case can be saved and sent to attorney review.',
    isLoggedIn !== false && medicalReviewPending && 'Confirm or skip the medical story so attorneys know whether the treatment timeline is accurate.',
    topMissingDocLabels.length > 0 && `Upload ${topMissingDocLabels.join(', ')} when you have them to strengthen the file.`,
    'See if an attorney wants your case.',
  ].filter(Boolean) as string[]
  const resultsTabs: Array<{ id: ResultsTab; label: string; badge?: string; badgeNeedsAction?: boolean }> = [
    { id: 'overview', label: t('results.tabs.overview') },
    { id: 'liability', label: t('results.tabs.liability'), badge: liabilityClarityDisplay },
    { id: 'medical', label: t('results.tabs.medical'), badge: medicalReviewPending ? t('results.tabs.reviewNeeded') : undefined, badgeNeedsAction: medicalReviewPending },
    { id: 'value', label: t('results.tabs.value') },
    { id: 'documents', label: t('results.tabs.documents'), badge: missingDocItems.length > 0 ? `${missingDocItems.length} ${t('results.tabs.missingSuffix')}` : t('results.tabs.ready'), badgeNeedsAction: missingDocItems.length > 0 },
    // No badge for a pending medical review. It marked this tab "Action needed"
    // for something that is neither on it nor required, and is now not blocking
    // either; the Medical tab carries its own badge for that.
    { id: 'attorney', label: t('results.tabs.attorney') },
  ]
  const openAnchoredResultsSection = (target: string) => {
    const tab: ResultsTab = target === '#attorney-handoff' ? 'attorney' : target === '#medical-story-review' ? 'medical' : activeResultsTab
    if (target === '#attorney-handoff' || target === '#medical-story-review') {
      fullReportDetailsRef.current?.setAttribute('open', '')
    }
    // Clearing here drops any stale gate message so the review card doesn't
    // look like it failed after we scrolled the user to it.
    if (target === '#medical-story-review') setMedicalReviewError(null)
    setActiveResultsTab(tab)
    window.setTimeout(() => {
      document.querySelector(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  }

  // Proceed straight to the send modal (used by the "Send limited file" choice on the
  // interstitial). The medical-timeline confirmation is no longer a blocking gate here.
  const proceedSendForReview = () => {
    void openSendModal()
  }
  const openAttorneyReviewFlow = () => {
    // Already in the attorney-review queue — don't reopen the send flow from
    // the case report (?view=report) after submission.
    if (caseSubmittedForReview) return
    // Non-blocking: surface an informed choice when the file has no documents so
    // attorneys aren't reviewing a limited summary. "Send limited" bypasses this.
    if (evidenceCount === 0 && !isSharedReadOnly && evidenceUploadPath) {
      setSendInterstitialOpen(true)
      return
    }
    void openSendModal()
  }

  // What each document establishes, not what it is worth. These carried percentage
  // ranges — "+15-40% potential increase" — rendered in bold as though computed from
  // the case. They were hardcoded, and a percentage attached to an act the claimant
  // has not taken yet is a promise about a result.
  const improveCaseValueItems = [
    { label: t('results.calc.icvInjuryPhotos'), done: hasInjuryPhotos, boost: t('results.calc.icvInjuryPhotosBoost') },
    { label: t('results.calc.icvMedicalRecords'), done: hasMedicalRecords, boost: t('results.calc.icvMedicalRecordsBoost') },
    { label: t('results.calc.icvWageLoss'), done: hasWageLossProof, boost: t('results.calc.icvWageLossBoost') }
  ]
  const attorneyReviewRedirect = resolvedAssessmentId ? `/results/${resolvedAssessmentId}?review=1` : '/dashboard'
  const authAssessmentQuery = resolvedAssessmentId ? `&assessmentId=${encodeURIComponent(resolvedAssessmentId)}` : ''
  const createAccountForReviewUrl = `/register?redirect=${encodeURIComponent(attorneyReviewRedirect)}${authAssessmentQuery}`
  const signInForReviewUrl = `/login?redirect=${encodeURIComponent(attorneyReviewRedirect)}${authAssessmentQuery}`
  // Hand the contact details we already have to the signup step so the plaintiff
  // only has to set a password there (name/email/phone arrive prefilled).
  const handleGoCreateAccount = () => {
    if (resolvedAssessmentId) localStorage.setItem('pending_assessment_id', resolvedAssessmentId)
    savePendingRegistration({
      firstName: contactForm.firstName,
      email: contactForm.email,
      phone: contactForm.phone,
      assessmentId: resolvedAssessmentId || undefined,
    })
  }

  const contactComplete = Boolean(contactForm.firstName.trim() && contactForm.email.trim() && contactForm.phone.trim())

  // ---- Case Snapshot (redesigned) derived values ----
  const snapshotIncidentDate = formatCalendarDate(parsedFacts?.incident?.date)
  const attorneyInterestWord =
    attorneyInterestLevel === 'High' ? t('results.snapshotGrades.strong') : attorneyInterestLevel === 'Medium' ? t('results.snapshotGrades.building') : t('results.snapshotGrades.early')
  const attorneyInterestPct =
    attorneyInterestLevel === 'High' ? 85 : attorneyInterestLevel === 'Medium' ? 55 : 28
  const hasWitnessStatements = /witness/i.test(String(parsedFacts?.incident?.narrative || ''))
  const liabilityChecklist = buildLiabilityChecklist({
    claimType: assessment?.claimType,
    hasReport: hasPoliceReport,
    hasPhotos: hasInjuryPhotos,
    hasWitnesses: hasWitnessStatements,
    faultClear: liabilityOutlook === 'strong',
    labels: {
      policeReport: t('results.liabilityChecklist.policeReport'),
      incidentReport: t('results.liabilityChecklist.incidentReport'),
      photosOfDamage: t('results.liabilityChecklist.photosOfDamage'),
      photosOfScene: t('results.liabilityChecklist.photosOfScene'),
      witnessStatements: t('results.liabilityChecklist.witnessStatements'),
      faultAppearsClear: t('results.liabilityChecklist.faultAppearsClear'),
    },
  })
  const impactWord = (level: ConsumerConfidenceLevel) =>
    level === 'High' ? 'High impact' : level === 'Medium' ? 'Medium impact' : 'Low impact'
  const severityImpactLevel: ConsumerConfidenceLevel =
    severityPercent >= 66 ? 'High' : severityPercent >= 40 ? 'Medium' : 'Low'
  const valueDriverRows: { label: string; level: ConsumerConfidenceLevel }[] = [
    { label: 'Severity of injuries', level: severityImpactLevel },
    { label: 'Medical treatment', level: treatmentStrengthLevel },
    { label: 'Lost income', level: documentedWageLoss > 0 ? 'Medium' : 'Low' },
    { label: 'Pain & suffering', level: severityImpactLevel },
    { label: 'Liability strength', level: liabilityStrengthLevel },
  ]
  const snapshotActionMeta: Record<string, { icon: typeof FileText; cta: string; title: string; desc: string }> = {
    policeReport: { icon: FileText, cta: t('results.calc.actUpload'), title: t('results.calc.actUploadPoliceTitle'), desc: t('results.calc.actUploadPoliceDesc') },
    medicalRecords: { icon: Stethoscope, cta: t('results.calc.actUpload'), title: t('results.calc.actUploadRecordsTitle'), desc: t('results.calc.actUploadRecordsDesc') },
    medicalBills: { icon: FileText, cta: t('results.calc.actUpload'), title: t('results.calc.actUploadBillsTitle'), desc: t('results.calc.actUploadBillsDesc') },
    wageLoss: { icon: DollarSign, cta: t('results.calc.actAdd'), title: t('results.calc.actAddWageTitle'), desc: t('results.calc.actAddWageDesc') },
  }
  const snapshotTopActions = [
    ...caseCompletenessItems
      .filter((item) => !item.done)
      .map((item) => ({
        title: snapshotActionMeta[item.key]?.title ?? item.label,
        desc: snapshotActionMeta[item.key]?.desc ?? t('results.calc.actStrengthens'),
        boost: item.boost,
        icon: snapshotActionMeta[item.key]?.icon ?? FileText,
        cta: snapshotActionMeta[item.key]?.cta ?? t('results.calc.actAdd'),
      })),
    { title: t('results.calc.actContinueTreatment'), desc: t('results.calc.actContinueTreatmentDesc'), boost: '+5%', icon: Calendar, cta: t('results.calc.actLearnMore') },
  ].slice(0, 4)

  // Localized labels for the case-snapshot cost/action sections (#14). The
  // underlying data keeps its English label (used as React keys and in the PDF
  // export); only the displayed text is translated, falling back to English.
  const snapshotLabelMap: Record<string, string> = {
    'Court filing fees': t('results.snap.costFiling'),
    'Service / citation fees': t('results.snap.costService'),
    'Medical record retrieval': t('results.snap.costRecords'),
    'Deposition expenses': t('results.snap.costDeposition'),
    'Expert witness fees': t('results.snap.costExpert'),
    'Other litigation expenses': t('results.snap.costOther'),
    'Upload police report': t('results.snap.actPoliceTitle'),
    'Upload medical records': t('results.snap.actRecordsTitle'),
    'Upload medical bills': t('results.snap.actBillsTitle'),
    'Add wage verification or pay stubs': t('results.snap.actWageTitle'),
    'Continue consistent treatment': t('results.snap.actTreatmentTitle'),
    'Liability is easier to prove with official documentation.': t('results.snap.actPoliceDesc'),
    'Shows the extent of your injuries and treatment.': t('results.snap.actRecordsDesc'),
    'Documents the economic value of your treatment.': t('results.snap.actBillsDesc'),
    'Helps prove lost income and work impact.': t('results.snap.actWageDesc'),
    'Ongoing treatment improves case value.': t('results.snap.actTreatmentDesc'),
    'Strengthens your case.': t('results.snap.actDefaultDesc'),
    'Upload': t('results.snap.ctaUpload'),
    'Add': t('results.snap.ctaAdd'),
    'Learn more': t('results.snap.ctaLearnMore'),
  }
  const trSnap = (value: string) => snapshotLabelMap[value] ?? value

  // Canonical target for evidence uploads: open the intake wizard's Supporting
  // Documents (Step 6 evidence) screen for this case via a focused deep link.
  const evidenceUploadTargetId = resolvedAssessmentId || assessment?.id
  const isCaseClosed =
    String(assessment?.status || '').toLowerCase() === 'closed' ||
    String(assessment?.caseStage || '').toUpperCase() === 'CLOSED' ||
    String(assessment?.leadStatus || '').toLowerCase() === 'closed' ||
    !!assessment?.closedAt
  const evidenceUploadPath = evidenceUploadTargetId && !isCaseClosed
    ? `/intake2?assessment=${evidenceUploadTargetId}&step=evidence`
    : undefined

  // ---- Documents-as-readiness framing --------------------------------------------------
  // Product guidance: documents drive a better review, so quantify the upside and use
  // loss framing instead of a passive "Optional" label. The estimate is data-driven —
  // weighted by which high-value records are still missing — and capped by the headroom
  // left in the readiness meter so the number never over-promises.
  const keyDocsComplete = hasMedicalRecords && hasInjuryPhotos && hasWageLossProof
  const rawDocReadinessBoost =
    (!hasMedicalRecords ? 25 : 0) +
    (!hasWageLossProof ? (documentedWageLoss > 0 ? 8 : 5) : 0) +
    (!hasInjuryPhotos ? 7 : 0)
  const docReadinessBoost = Math.min(rawDocReadinessBoost, Math.max(0, 100 - readinessDetails.percent))
  const docStepDesc = hasMedicalRecords
    ? t('results.calc.docStepDescHasRecords')
    : t('results.calc.docStepDescNoRecords')

  // ---- "Your next step" guidance: the single linear path the plaintiff should follow ----
  const nextStepItems: Array<{
    title: string
    desc: string
    done: boolean
    optional?: boolean
    primary?: boolean
    boost?: string
    boostPct?: number
    readiness?: number
    cta: string
    action?: () => void
    href?: string
  }> = (() => {
    // Only surface the treatment-timeline review when there is an actual medical
    // story to confirm. In the streamlined intake (no uploads yet) the timeline
    // is empty, so this step would otherwise render struck-through as if the user
    // already completed a review they never did.
    const treatmentReviewStep = hasUploadedMedicalEvidence && medicalChronology.length > 0
      ? [{
          title: t('results.calc.nsReviewTimeline'),
          desc: t('results.calc.nsReviewTimelineDesc'),
      done: !medicalReviewPending,
          cta: t('results.calc.nsReviewCta'),
      action: () => openAnchoredResultsSection('#medical-story-review'),
        }]
      : []
    const docsStep = {
      title: t('results.calc.nsAddRecords'),
      desc: docStepDesc,
      done: keyDocsComplete,
      boost: t('results.calc.nsStrengthens'),
      boostPct: docReadinessBoost,
      readiness: readinessDetails.percent,
      cta: t('results.calc.nsAddRecordsCta'),
      href: evidenceUploadPath,
    }
    const sendStep = {
      title: t('results.calc.nsSendReview'),
      desc: t('results.calc.nsSendReviewDesc'),
      done: caseSubmittedForReview,
      primary: !caseSubmittedForReview,
      cta: t('results.calc.nsSendCta'),
      action: openAttorneyReviewFlow,
    }
    // Send leads (Step 1) as the primary action; adding records follows as Step 2.
    // The soft interstitial (shown when sending with no documents) is the safety net
    // that still forces an informed "add records vs. send limited" choice, so we don't
    // need documents to lead the list to nudge uploads.
    return [
      ...treatmentReviewStep,
      sendStep,
      docsStep,
    ]
  })()
  const currentNextStepIndex = nextStepItems.findIndex((s) => !!s.primary && !s.done)

  // ---- Full Case Report: Case Overview tab derived values ----
  const solDaysRemaining = sol?.expiresAt
    ? Math.max(0, Math.round((new Date(sol.expiresAt).getTime() - Date.now()) / 86_400_000))
    : null
  const solDeadlineShort = sol?.expiresAt
    ? formatCalendarDate(sol.expiresAt, { month: 'short', day: 'numeric', year: 'numeric' })
    : null
  const overviewLiabilityChecks = [
    { label: isRearEndCase ? 'Rear-end collision' : 'Reported incident', value: isRearEndCase ? 'Supports fault' : 'Noted', ok: true },
    { label: 'Fault appears clear', value: liabilityOutlook === 'strong' ? 'Yes' : 'Disputed', ok: liabilityOutlook === 'strong' },
    { label: 'Police report', value: hasPoliceReport ? 'On file' : 'Missing', ok: hasPoliceReport },
    { label: 'Witnesses', value: hasWitnessStatements ? 'Noted' : 'Missing', ok: hasWitnessStatements },
  ]
  const futureMedicalEstimateLow = hasMriReportedFlag || treatment.length >= 3 ? 5000 : 0
  const futureMedicalEstimateHigh = hasMriReportedFlag || treatment.length >= 3 ? 10000 : 0
  const painSufferingLow = Math.round(displaySettlementLow * 0.4)
  const painSufferingHigh = Math.round(displaySettlementHigh * 0.6)
  const overviewDamageRows = [
    { label: t('results.calc.ovMedicalSpecials'), value: documentedMedicalCharges > 0 ? formatCurrency(documentedMedicalCharges) : t('results.calc.ovNotProvided') },
    { label: t('results.calc.ovFutureMedical'), value: futureMedicalEstimateHigh > 0 ? `${formatCurrency(futureMedicalEstimateLow)} – ${formatCurrency(futureMedicalEstimateHigh)}` : t('results.calc.ovNotCalculated') },
    { label: t('results.calc.ovLostWages'), value: documentedWageLoss > 0 ? formatCurrency(documentedWageLoss) : t('results.calc.ovNotProvided') },
    { label: t('results.calc.ovReducedEarning'), value: t('results.calc.ovNotCalculated') },
    { label: t('results.calc.ovPainSuffering'), value: `${formatCurrency(painSufferingLow)} – ${formatCurrency(painSufferingHigh)}` },
  ]
  const overviewMissingMeta: Record<string, { range: string; priority: 'High' | 'Medium' | 'Low' }> = {
    policeReport: { range: '+10-15%', priority: 'High' },
    medicalRecords: { range: '+10-15%', priority: 'High' },
    medicalBills: { range: '+5-10%', priority: 'Medium' },
    wageLoss: { range: '+5-10%', priority: 'Medium' },
  }
  const overviewMissingRows: { label: string; range: string; priority: 'High' | 'Medium' | 'Low' }[] = caseCompletenessItems
    .filter((item) => !item.done)
    .map((item) => ({
      label: item.label,
      range: overviewMissingMeta[item.key]?.range ?? item.boost,
      priority: overviewMissingMeta[item.key]?.priority ?? 'Medium',
    }))
  if (!hasInjuryPhotos) {
    overviewMissingRows.push({ label: t('results.calc.ovPhotosVehicleDamage'), range: '+2-5%', priority: 'Low' })
  }
  const overviewNarrative = [
    isRearEndCase ? 'You were rear-ended' : `Your ${caseSnapshotClaimLabel.toLowerCase()} occurred`,
    venueCounty ? ` in ${venueCounty}` : venueState ? ` in ${venueState === 'CA' ? 'California' : venueState}` : '',
    '. ',
    (treatment.length > 0 || hasMedicalRecords) ? 'You received medical care' : 'Treatment documentation is still limited',
    hasMriReportedFlag ? ' including MRI findings' : '',
    '. ',
    liabilityOutlook === 'strong' ? 'Liability appears favorable' : liabilityOutlook === 'moderate' ? 'Liability looks shared or disputed' : 'Liability needs more support',
    !hasPoliceReport ? ', though the police report is still missing' : '',
    `. Current settlement value is estimated between ${displaySettlementRangeText}, with higher value possible if treatment continues and supporting records are added.`,
  ].join('')

  // ---- Liability Analysis tab derived values ----
  const liabFaultOther = clampPercent(Math.round(liabilityPercent))
  const liabFaultYou = clampPercent(Math.round((100 - liabilityPercent) * 0.35))
  const liabFaultShared = clampPercent(100 - liabFaultOther - liabFaultYou)
  const liabMostLikelyAtFault = liabFaultOther >= liabFaultShared && liabFaultOther >= liabFaultYou
    ? t('results.calc.faultOtherDriver')
    : liabFaultShared >= liabFaultYou ? t('results.calc.faultShared') : t('results.calc.faultYou')
  // The inverse of the strength meter: shared-fault risk is low exactly when the
  // shared grader calls liability strong, so the two cannot describe one case as
  // both favourable and high-risk.
  const sharedFaultRiskWord = liabilityConfidenceLevel(liabilityTierValue) === 'High'
    ? 'Low'
    : liabilityConfidenceLevel(liabilityTierValue) === 'Medium' ? 'Medium' : 'High'
  const sharedFaultRiskLabel = sharedFaultRiskWord === 'Low' ? t('results.calc.riskLow') : sharedFaultRiskWord === 'Medium' ? t('results.calc.strengthModerate') : t('results.calc.strengthHigh')
  const sharedFaultRiskDesc = sharedFaultRiskWord === 'Low' ? t('results.calc.sharedFaultDescLow') : sharedFaultRiskWord === 'Medium' ? t('results.calc.sharedFaultDescMedium') : t('results.calc.sharedFaultDescHigh')
  const sharedFaultRiskPos = sharedFaultRiskWord === 'Low' ? 18 : sharedFaultRiskWord === 'Medium' ? 50 : 82
  // Four phrasings for the four shared tiers. On its own ladder of 70/55/40 this
  // called a 42 "Mixed" while the snapshot tile above it, and the attorney's
  // file, called the same case unsupported.
  const liabStrengthLabel = t({
    very_strong: 'results.calc.liabStronglyFavorable',
    strong: 'results.calc.liabModeratelyFavorable',
    moderate: 'results.calc.liabMixed',
    weak: 'results.calc.liabNeedsProof',
  }[liabilityTierValue])
  const liabStrongFactors = ([
    isRearEndCase ? { label: t('results.calc.liabFactorRearEnd'), impact: 25 } : null,
    (treatment.length > 0 || hasMedicalRecords) ? { label: t('results.calc.liabFactorImmediateTreatment'), impact: 10 } : null,
    hasMriReportedFlag ? { label: t('results.calc.liabFactorInjuryConsistent'), impact: 8 } : null,
    { label: t('results.calc.liabFactorConsistentTimeline'), impact: 7 },
    { label: t('results.calc.liabFactorDefendantIdentified'), impact: 5 },
  ].filter(Boolean) as { label: string; impact: number }[])
  const liabPositiveTotal = liabStrongFactors.reduce((sum, f) => sum + f.impact, 0)
  const liabInsuranceArgues = ([
    !hasPoliceReport ? t('results.calc.liabArgueNoPolice') : null,
    !hasWitnessStatements ? t('results.calc.liabArgueNoWitness') : null,
    !hasInjuryPhotos ? t('results.calc.liabArgueNoPhotos') : null,
    t('results.calc.liabArgueDescriptionOnly'),
    isRearEndCase ? t('results.calc.liabArgueSuddenStop') : null,
  ].filter(Boolean) as string[])
  const liabNegativeTotal = Math.min(45, liabInsuranceArgues.length * 7)
  const liabAdditionalEvidence = ([
    !hasPoliceReport ? { label: t('results.calc.liabEvPoliceReport'), impact: 15, icon: FileText } : null,
    !hasWitnessStatements ? { label: t('results.calc.liabEvWitnessStatement'), impact: 12, icon: User } : null,
    !hasInjuryPhotos ? { label: t('results.calc.liabEvScenePhotos'), impact: 10, icon: MapPin } : null,
    { label: t('results.calc.liabEvTrafficCitation'), impact: 10, icon: Scale },
    { label: t('results.calc.liabEvDashcam'), impact: 20, icon: Activity },
  ].filter(Boolean) as { label: string; impact: number; icon: typeof FileText }[])
  const liabMaxIncrease = liabAdditionalEvidence.reduce((sum, e) => sum + e.impact, 0)
  // Projecting a liability gain requires a measured starting point.
  const liabImproveSteps = !hasLiabilityScore ? [] : [
    { score: `${clampPercent(Math.round(liabilityPercent))}%`, label: t('results.calc.liabStepCurrent'), desc: t('results.calc.liabStepCurrentDesc') },
    { score: `${clampPercent(Math.round(liabilityPercent) + 15)}%`, label: t('results.calc.liabStepPolice'), desc: t('results.calc.liabStepPoliceDesc') },
    { score: `${clampPercent(Math.round(liabilityPercent) + 25)}%`, label: t('results.calc.liabStepPolicePhotos'), desc: t('results.calc.liabStepPolicePhotosDesc') },
    { score: `${clampPercent(Math.round(liabilityPercent) + 35)}%`, label: t('results.calc.liabStepReportPhotosWitness'), desc: t('results.calc.liabStepReportPhotosWitnessDesc') },
    { score: '95%+', label: t('results.calc.liabStepReportPhotosVideo'), desc: t('results.calc.liabStepReportPhotosVideoDesc') },
  ]
  const liabVenueImpactLow = Math.max(5, Math.round(venueImpactPercent * 0.6))
  // Full Case Report → Liability Analysis tips: deep-link Supporting Documents with
  // a category focus, and return to this Liability panel after upload.
  const liabReportReturnTo = evidenceUploadTargetId
    ? `/results/${evidenceUploadTargetId}?${new URLSearchParams({
        ...(forceReportView || caseSubmittedForReview ? { view: 'report' } : {}),
        ...(cameFromDashboard ? { from: 'dashboard' } : {}),
        tab: 'liability',
      }).toString()}`
    : undefined
  const liabEvidenceHref = (focus?: string) => {
    if (!evidenceUploadTargetId || isSharedReadOnly) return undefined
    const qs = new URLSearchParams({
      assessment: evidenceUploadTargetId,
      step: 'evidence',
      from: 'results',
    })
    if (focus) qs.set('focus', focus)
    if (liabReportReturnTo) qs.set('returnTo', liabReportReturnTo)
    return `/intake2?${qs.toString()}`
  }
  const openFullReportDocumentsTab = () => {
    if (isSharedReadOnly) return
    setActiveResultsTab('documents')
    if (fullReportDetailsRef.current) fullReportDetailsRef.current.open = true
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'documents')
    if (forceReportView || caseSubmittedForReview) next.set('view', 'report')
    setSearchParams(next, { replace: true })
  }
  const liabRecommendedSteps: Array<{
    label: string
    impact: string
    desc: string
    cta: string
    href?: string
    onActivate?: () => void
  }> = [
    {
      label: t('results.calc.liabRecUploadPolice'),
      impact: '+15%',
      desc: t('results.calc.liabRecUploadPoliceDesc'),
      cta: t('results.shared.upload'),
      href: liabEvidenceHref('police_report'),
    },
    {
      label: t('results.calc.liabRecAddWitness'),
      impact: '+12%',
      desc: t('results.calc.liabRecAddWitnessDesc'),
      cta: t('results.shared.upload'),
      href: liabEvidenceHref('witness_statements'),
    },
    {
      label: t('results.calc.liabRecUploadPhotos'),
      impact: '+10%',
      desc: t('results.calc.liabRecUploadPhotosDesc'),
      cta: t('results.shared.upload'),
      href: liabEvidenceHref('photos'),
    },
    {
      label: t('results.calc.liabRecConfirmInsurance'),
      impact: '+8%',
      desc: t('results.calc.liabRecConfirmInsuranceDesc'),
      cta: t('results.liability.viewInsurance'),
      // Stays inside Full Case Report → Evidence & Documents.
      onActivate: isSharedReadOnly ? undefined : openFullReportDocumentsTab,
    },
  ]

  // ---- Medical Story tab derived values ----
  const medTreatmentEvents: any[] = Array.isArray(medicalChronology) ? medicalChronology : []
  const medTreatmentStrengthPct = clampPercent(
    30 + Math.min(medTreatmentEvents.length, 6) * 8 + (hasMriReportedFlag ? 8 : 0) + (hasErTreatment ? 6 : 0),
  )
  const medTreatmentStrengthLabel = scoreLabel(medTreatmentStrengthPct, { high: t('results.snapshotGrades.strong'), medium: t('results.snapshotGrades.moderate'), low: t('results.snapshotGrades.limited') })
  const medSeverityPct = Math.round(severityPercent)

  const medTimelineTimes = medTreatmentEvents
    .map((e) => (e?.date ? new Date(e.date).getTime() : NaN))
    .filter((t) => Number.isFinite(t)) as number[]
  const medFirstTime = medTimelineTimes.length ? Math.min(...medTimelineTimes) : null
  const medTreatmentLengthDays = medTimelineTimes.length >= 2
    ? Math.max(0, Math.round((Math.max(...medTimelineTimes) - Math.min(...medTimelineTimes)) / 86_400_000))
    : 0
  const fmtMedDate = (iso: string | null | undefined) => {
    if (!iso) return t('results.calc.medPresent')
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return t('results.calc.medPresent')
    return d.toLocaleDateString(undefined, { month: 'short', day: '2-digit', year: 'numeric' }).toUpperCase()
  }
  const medDayLabel = (iso: string | null | undefined) => {
    if (!iso || medFirstTime == null) return t('results.calc.medOngoing')
    const time = new Date(iso).getTime()
    if (!Number.isFinite(time)) return t('results.calc.medOngoing')
    return t('results.calc.medDay', { count: Math.max(0, Math.round((time - medFirstTime) / 86_400_000)) })
  }
  const medTimelineRows = medTreatmentEvents.map((e, i) => ({
    id: e?.id ?? `med-ev-${i}`,
    dateLabel: fmtMedDate(e?.date),
    title: e?.label || (e?.source === 'incident' ? t('results.calc.medIncident') : t('results.calc.medTreatment')),
    detail: e?.details || e?.provider || '',
    dayLabel: medDayLabel(e?.date),
    amount: typeof e?.amount === 'number' && e.amount > 0 ? e.amount : null,
    ongoing: !e?.date,
  }))

  const hasPhysicalTherapy = medTreatmentEvents.some((e) => /therapy|rehab/i.test(`${e?.label || ''} ${e?.details || ''}`))
  const medMissingEvidence = [
    { label: t('results.calc.medEvMedicalRecords'), present: hasMedicalRecords, impact: '+10%' },
    { label: t('results.calc.medEvMedicalBills'), present: hasMedicalBills, impact: '+8%' },
    { label: t('results.calc.medEvMriReport'), present: hasMriReportedFlag, impact: '+7%' },
    { label: t('results.calc.medEvPhysicalTherapy'), present: hasPhysicalTherapy, impact: '+5%' },
    { label: t('results.calc.medEvDoctorNotes'), present: false, impact: '+5%' },
  ].filter((row) => !row.present)

  // Confidence in the estimate is a function of which documents are on file, so it is
  // anchored to the documentation score rather than to predicted case viability.
  const medConfidenceSteps = [
    { label: t('results.calc.medStepCurrent'), pct: clampPercent(estimateConfidenceScore) },
    { label: t('results.calc.medStepRecords'), pct: clampPercent(estimateConfidenceScore + 10) },
    { label: t('results.calc.medStepBills'), pct: clampPercent(estimateConfidenceScore + 18) },
    { label: t('results.calc.medStepAll'), pct: clampPercent(estimateConfidenceScore + 30) },
  ]

  const medEconomicRows = [
    { label: t('results.calc.medEconMedicalBills'), value: documentedMedicalCharges },
    { label: t('results.calc.medEconLostWages'), value: documentedWageLoss },
    { label: t('results.calc.medEconPropertyDamage'), value: Number(damagesObj.property_damage || damagesObj.estimated_property_damage || 0) },
    { label: t('results.calc.medEconOutOfPocket'), value: documentedOutOfPocket },
  ]
  const medEconomicTotal = medEconomicRows.reduce((sum, row) => sum + (Number(row.value) || 0), 0)

  const medFutureIndicators: { label: string; status: 'yes' | 'unconfirmed' | 'unknown' }[] = [
    { label: t('results.calc.medFuturePhysicalTherapy'), status: hasPhysicalTherapy ? 'yes' : 'unconfirmed' },
    { label: t('results.calc.medFutureSymptoms'), status: 'yes' },
    { label: t('results.calc.medFutureSpecialist'), status: 'unconfirmed' },
    { label: t('results.calc.medFutureInjection'), status: 'unconfirmed' },
    { label: t('results.calc.medFutureSurgery'), status: 'unknown' },
  ]
  const medFutureRiskWord = (hasMriReportedFlag || medTreatmentEvents.length >= 4)
    ? t('results.calc.strengthModerate')
    : severityPercent >= 66 ? t('results.calc.medRiskElevated') : t('results.calc.riskLow')

  const medRequiredEvidence = [
    { title: t('results.calc.medReqRecords'), desc: t('results.calc.medReqRecordsDesc'), present: hasMedicalRecords, icon: Stethoscope },
    { title: t('results.calc.medReqBills'), desc: t('results.calc.medReqBillsDesc'), present: hasMedicalBills, icon: FileText },
    { title: t('results.calc.medReqImaging'), desc: t('results.calc.medReqImagingDesc'), present: hasMriReportedFlag, icon: Activity },
    { title: t('results.calc.medReqSpecialist'), desc: t('results.calc.medReqSpecialistDesc'), present: false, icon: ClipboardList },
  ]
  const medHelpfulEvidence = [
    { title: t('results.calc.medHelpPhotos'), desc: t('results.calc.medHelpPhotosDesc'), icon: Camera },
    { title: t('results.calc.medHelpReceipts'), desc: t('results.calc.medHelpReceiptsDesc'), icon: FileText },
    { title: t('results.calc.medHelpRestrictions'), desc: t('results.calc.medHelpRestrictionsDesc'), icon: Briefcase },
    { title: t('results.calc.medHelpSummaries'), desc: t('results.calc.medHelpSummariesDesc'), icon: Calendar },
  ]
  const medAiSummary = t('results.calc.medAiSummary', {
    treatmentClause: (treatment.length > 0 || hasMedicalRecords) ? t('results.calc.medAiTreatmentSought') : t('results.calc.medAiTreatmentLimited'),
    careClause: medTreatmentEvents.length > 0
      ? t('results.calc.medAiCareIncludes', { parts: `${hasErTreatment ? t('results.calc.medAiEmergency') : ''}${hasMriReportedFlag ? t('results.calc.medAiImaging') : ''}` })
      : t('results.calc.medAiAddRecords'),
  })

  // "What to do now" banner state for the Medical Story tab.
  const medReviewStatusValue = plaintiffMedicalReview?.review.status ?? 'pending'
  const medHasAnyRecords = hasUploadedMedicalEvidence

  // Post-submission layout — transition from assessment to case tracking.
  // Placed after all snapshot-derived values so handlers passed into the submitted
  // view (e.g. handleDownloadReportPdf) can safely reference them; an earlier return
  // would leave those consts in the temporal dead zone and throw when a guest uses
  // the confirmation screen (e.g. Download PDF).
  if (caseSubmittedForReview && !forceReportView) {
    const submissionTimeline = [
      { label: t('results.calc.subCaseSubmitted'), done: true },
      { label: t('results.calc.subAttorneysReviewing'), done: attorneyReviewRows.length > 0 },
      { label: t('results.calc.subAttorneyResponses'), done: !!attorneyMatched },
      { label: t('results.calc.subChooseAttorney'), done: false }
    ]
  return (
      <Suspense fallback={<ResultsPanelSkeleton message={t('results.calc.subLoading')} />}>
        <ResultsSubmittedView
          assessmentId={assessment?.id}
          assessmentClaimType={assessment?.claimType}
          referenceCode={caseReferenceCode}
          handleDownloadReportPdf={handleDownloadReportPdf}
          handleCopyShareLink={handleCopyShareLink}
          improveCaseValueItems={improveCaseValueItems}
          isLoggedIn={isLoggedIn}
          rankedAttorneys={rankedAttorneyCards}
          attorneyReview={attorneyReviewRows}
          attorneyMatched={attorneyMatched}
          shareCopied={shareCopied}
          showSavePrompt={showSavePrompt}
          submissionTimeline={submissionTimeline}
          venueCounty={venueCounty}
          venueState={venueState}
          contactPrefill={{
            firstName: contactForm.firstName,
            email: contactForm.email,
            phone: contactForm.phone,
          }}
          onViewReport={() => {
            const next = new URLSearchParams(searchParams)
            next.set('view', 'report')
            setSearchParams(next)
          }}
        />
      </Suspense>
    )
  }

  // Pre-submission layout — full case report.
  // Uses the wider workspace column (matches the attorney experience) so the
  // snapshot's dense cards get the same horizontal room.
  return (
    // px-0 on mobile: the snapshot goes edge-to-edge like the intake steps; cards keep their own inner padding.
    <div className="page-shell overflow-safe max-w-[1600px] px-0 sm:px-6 lg:px-8">
      {/* Soft interstitial — informed choice when sending with no documents */}
      {sendInterstitialOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm" onClick={() => setSendInterstitialOpen(false)} role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600"><FileText className="h-5 w-5" aria-hidden /></span>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-semibold text-slate-900">{t('results.calc.interstitialTitle')}</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">
                  {t('results.calc.interstitialBody')}
                </p>
              </div>
            </div>
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <span>{t('results.calc.fileReady', { percent: readinessDetails.percent })}</span>
                {docReadinessBoost > 0 ? <span className="text-amber-600">{t('results.calc.withRecords', { percent: docReadinessBoost })}</span> : null}
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(4, readinessDetails.percent)}%` }} />
              </div>
            </div>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
              {evidenceUploadPath && (
                <Link
                  to={evidenceUploadPath}
                  onClick={() => setSendInterstitialOpen(false)}
                  className="group inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-3 text-sm font-bold text-white shadow-md shadow-amber-500/30 transition-all hover:-translate-y-0.5 hover:shadow-lg"
                >
                  <Upload className="h-4 w-4" aria-hidden /> {t('results.calc.nsAddRecordsCta')}
                  {docReadinessBoost > 0 ? <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold leading-none">+{docReadinessBoost}%</span> : null}
                </Link>
              )}
                <button
                  type="button"
                onClick={() => { setSendInterstitialOpen(false); proceedSendForReview() }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50"
                >
                {t('results.calc.sendLimitedFile')}
                </button>
            </div>
          </div>
        </div>
      )}
      {/* Send Case Modal — minimal contact info before routing */}
      {sendModalOpen && (
        <div className="space-y-5 px-4 py-6 sm:px-0">
          <button
            type="button"
            onClick={() => !submitLoading && setSendModalOpen(false)}
            disabled={submitLoading}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ChevronLeft className="h-4 w-4" />
            {t('results.calc.backToResults')}
          </button>
          <div className="space-y-5 pb-8">
                  <div className="min-w-0">
                <h3 className="text-2xl font-bold text-slate-900">{t('results.sendReview.readyTitle')}</h3>
                <p className="mt-1 text-sm text-slate-600">{t('results.sendReview.readySubtitle')}</p>
                  </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
                <span className="flex shrink-0 items-center gap-1.5 font-semibold text-slate-800"><Info className="h-4 w-4 text-brand-600" />{t('results.sendReview.howTitle')}:</span>
                <span className="leading-relaxed">{t('results.sendReview.howBody')}</span>
                <Link to="/disclosures#how-it-works" target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 font-semibold text-brand-700 hover:text-brand-800">
                  {t('results.sendReview.viewFullDisclosure')} <ChevronRight className="h-3 w-3" />
                </Link>
                </div>
              <div className="space-y-5">
              <section className="rounded-2xl border border-slate-200 bg-white px-4 py-4 sm:px-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><User className="h-4 w-4 text-slate-500" />{t('results.sendReview.contactTitle')}</span>
                    <span className="flex items-center gap-1 text-xs text-slate-400"><Lock className="h-3 w-3" />{t('results.sendReview.contactOnlyUsed')}</span>
                  </div>
                  {contactComplete && (
                    <button type="button" onClick={() => setShowContactEdit(v => !v)} className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50">
                      {showContactEdit ? t('results.calc.done') : t('results.calc.edit')}
                    </button>
                  )}
                </div>
                {(showContactEdit || !contactComplete) ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">{t('results.calc.firstNameLabel')}</label>
                      <input type="text" value={contactForm.firstName} onChange={e => { setShowContactEdit(true); setContactForm(f => ({ ...f, firstName: e.target.value })) }} className="input" placeholder={t('results.calc.firstNamePlaceholder')} />
              </div>
              <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">{t('results.calc.emailLabel')}</label>
                      <input type="email" value={contactForm.email} onChange={e => { setShowContactEdit(true); setContactForm(f => ({ ...f, email: e.target.value })) }} className="input" placeholder="john@example.com" />
              </div>
              <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">{t('results.calc.phoneLabel')}</label>
                      <input type="tel" inputMode="tel" value={contactForm.phone}
                        onChange={e => { setShowContactEdit(true); setContactForm(f => ({ ...f, phone: formatPhoneInput(e.target.value) })); if (contactPhoneError) setContactPhoneError(null) }}
                  onBlur={e => setContactPhoneError(validatePhoneField(e.target.value, { required: true }) ?? null)}
                  aria-invalid={!!contactPhoneError}
                  className={`input ${contactPhoneError ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : ''}`}
                        placeholder="(555) 123-4567" />
                {contactPhoneError && <p className="mt-1 text-xs text-red-600">{contactPhoneError}</p>}
              </div>
              <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">{t('results.calc.preferredContact')}</label>
                      <div className="flex flex-wrap gap-2">
                  {(['text', 'email'] as const).map(m => (
                          <button key={m} type="button" onClick={() => setContactForm(f => ({ ...f, preferredContactMethod: m }))}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${contactForm.preferredContactMethod === m ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                            {m === 'text' ? <MessageSquare className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                            {t(`results.calc.contactMethod_${m}`)}
                          </button>
                  ))}
                </div>
              </div>
                </div>
                ) : (
                  <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-semibold text-white">
                        {(contactForm.firstName || 'You').trim().split(/\s+/).map(s => s[0]).slice(0, 2).join('').toUpperCase() || 'YOU'}
                      </span>
                    <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{contactForm.firstName || t('results.sendReview.you')}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600">
                          {contactForm.phone && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3 text-slate-400" />{contactForm.phone}</span>}
                          {contactForm.email && <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3 text-slate-400" />{contactForm.email}</span>}
                        </p>
                    </div>
                    </div>
                    <div className="sm:text-right">
                      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">{t('results.calc.preferredContact')}</p>
                      <div className="flex flex-wrap gap-2 sm:justify-end">
                        {(['text', 'email'] as const).map(m => (
                          <button key={m} type="button" onClick={() => setContactForm(f => ({ ...f, preferredContactMethod: m }))}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${contactForm.preferredContactMethod === m ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                            {m === 'text' ? <MessageSquare className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                            {t(`results.calc.contactMethod_${m}`)}
                    </button>
                        ))}
                  </div>
                    </div>
                  </div>
                )}
              </section>
              <section>
                {attorneySearchLoading && (
                  <div className="rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm text-slate-600">{t('results.calc.findingAttorneys')}</div>
                )}
                {!attorneySearchLoading && rankedAttorneyCards.length > 0 && (
                  <AttorneyContactOrder
                    attorneys={contactOrderAttorneys}
                    removed={removedContactOrderAttorneys}
                    firstChoiceChosen={firstChoiceChosen}
                    readOnly={isSharedReadOnly}
                    venueLabel={
                      venueState && venueState !== 'Unknown'
                        ? (venueState === 'CA' ? t('results.calc.california') : venueState)
                        : undefined
                    }
                    t={t}
                    onChooseFirst={chooseFirstAttorney}
                    onReorder={reorderRankedAttorney}
                    onMove={moveRankedAttorney}
                    onRemove={removeRankedAttorney}
                    onRestore={restoreRankedAttorney}
                    onEditFirstChoice={() => setFirstChoiceChosen(false)}
                  />
                )}
                {!attorneySearchLoading && rankedAttorneyCards.length === 0 && dismissedAttorneyIds.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                    <p className="font-medium text-amber-950">{t('results.calc.removedEveryoneTitle')}</p>
                    <p className="mt-1 text-xs leading-relaxed text-amber-900/90">{t('results.calc.removedEveryoneBody')}</p>
                    {removedAttorneyCards.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {removedAttorneyCards.map((attorney: any) => (
                          <li key={attorney.id || attorney.attorney_id} className="flex items-center justify-between gap-3 text-xs text-amber-900">
                            <span className="truncate">{attorney?.name ?? t('results.calc.attorneyFallback')}</span>
                            <button type="button" onClick={() => restoreRankedAttorney(attorney.id || attorney.attorney_id)} disabled={isSharedReadOnly} className="shrink-0 font-semibold underline decoration-amber-700 underline-offset-2 hover:text-amber-950 disabled:opacity-40">{t('results.calc.addBack')}</button>
                          </li>
                        ))}
                      </ul>
                  )}
                </div>
              )}
                {!attorneySearchLoading && attorneySearchFailed && rankedAttorneyCards.length === 0 && dismissedAttorneyIds.length === 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
                    <p className="font-medium text-amber-950">{t('results.calc.couldNotLoadMatches')}</p>
                    <p className="mt-1 text-xs leading-relaxed text-amber-900/90">
                      {t('results.calc.couldNotLoadMatchesBody1')}{' '}
                      <button type="button" className="font-semibold underline decoration-amber-700 underline-offset-2 hover:text-amber-950" onClick={() => void refreshMatchedAttorneys()}>{t('results.calc.reloadMatches')}</button>{' '}
                      {t('results.calc.couldNotLoadMatchesBody2')}
                  </p>
                </div>
              )}
                {!attorneySearchLoading && !attorneySearchFailed && rankedAttorneyCards.length === 0 && dismissedAttorneyIds.length === 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800">
                    <p className="font-medium text-slate-900">{t('results.calc.noMatchesYetTitle')}</p>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">{t('results.calc.noMatchesYetBody')}</p>
                  </div>
                )}
              </section>
              <section className="rounded-2xl border border-slate-200 bg-white px-4 py-4 sm:px-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="flex max-w-xs items-start gap-2">
                    <Lock className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{t('results.sendReview.privacyTitle')}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{t('results.sendReview.privacyBody')}</p>
                    </div>
                  </div>
                  <div className="grid flex-1 gap-4 sm:grid-cols-2">
                    <div>
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><CheckCircle className="h-4 w-4" />{t('results.sendReview.willSendNow')}</p>
                      <ul className="mt-2 space-y-1.5">
                        {[t('results.sendReview.send1'), t('results.sendReview.send2'), t('results.sendReview.send3'), t('results.sendReview.send4')].map((s) => (
                          <li key={s} className="flex items-start gap-1.5 text-xs text-slate-700"><CheckCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /><span>{s}</span></li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500"><Lock className="h-4 w-4" />{t('results.sendReview.wontSendYet')}</p>
                      <ul className="mt-2 space-y-1.5">
                        {[t('results.sendReview.hold1'), t('results.sendReview.hold2'), t('results.sendReview.hold3'), t('results.sendReview.hold4')].map((s) => (
                          <li key={s} className="flex items-start gap-1.5 text-xs text-slate-500"><span className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center leading-none">·</span><span>{s}</span></li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
                <p className="mt-3 border-t border-slate-100 pt-3 text-center text-xs text-slate-500">{t('results.sendReview.privacyFooter')}</p>
                {isLoggedIn && (
                  <label className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
                    <input type="checkbox" checked={hasHipaaConsent || sendHipaaConsent} onChange={(e) => setSendHipaaConsent(e.target.checked)} disabled={hasHipaaConsent} className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-brand-600 accent-brand-600 focus:ring-brand-500" />
                    <span className="text-xs text-amber-900">
                      {t('results.calc.iAuthorize')}{' '}
                      <Link to="/hipaa-authorization" target="_blank" rel="noreferrer" className="font-medium underline">{t('results.calc.hipaaLinkText')}</Link>{' '}
                      {t('results.calc.hipaaConsentBody')} {hasHipaaConsent ? t('results.calc.hipaaAlreadyOnFile') : t('results.calc.hipaaOptionalNeeded')}
                    </span>
                  </label>
                )}
              </section>
              <div className={`rounded-2xl border-2 px-4 py-3.5 transition-colors ${shareAuthorized ? 'border-brand-500 bg-brand-50' : 'border-amber-300 bg-amber-50/70'}`}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <label className="flex cursor-pointer items-start gap-3">
                    <input type="checkbox" checked={shareAuthorized} onChange={(e) => setShareAuthorized(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 rounded border-2 border-brand-400 text-brand-600 accent-brand-600 focus:ring-brand-500" />
                    <span>
                      <span className={`block text-sm font-semibold ${shareAuthorized ? 'text-brand-900' : 'text-slate-800'}`}>{t('results.sendReview.authBody')}</span>
                      <span className="mt-0.5 block text-xs text-slate-600">{t('results.sendReview.authSubbody')}</span>
                      {!shareAuthorized && <span className="mt-0.5 block text-xs font-medium text-amber-700">{t('results.calc.requiredToSend')}</span>}
                    </span>
                  </label>
                  <Link to="/disclosures" target="_blank" rel="noreferrer" className="shrink-0 whitespace-nowrap text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.sendReview.viewAuthDisclosures')} →</Link>
                </div>
                </div>
              <section>
                <h4 className="mb-3 text-sm font-semibold text-slate-900">{t('results.sendReview.nextTitle')}</h4>
                <div className="grid gap-4 sm:grid-cols-3">
                  {[
                    { icon: <Mail className="h-4 w-4" />, title: t('results.sendReview.next1Title'), body: t('results.sendReview.next1Body') },
                    { icon: <Phone className="h-4 w-4" />, title: t('results.sendReview.next2Title'), body: t('results.sendReview.next2Body') },
                    { icon: <User className="h-4 w-4" />, title: t('results.sendReview.next3Title'), body: t('results.sendReview.next3Body') },
                  ].map((step, i) => (
                    <div key={i} className="flex gap-3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700">{step.icon}</span>
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{step.title}</p>
                        <p className="mt-0.5 text-xs text-slate-600">{step.body}</p>
            </div>
                    </div>
                  ))}
                </div>
              </section>
              </div>
            <div className="mx-auto mt-5 max-w-xl text-center">
            {contactFormError && <p className="mt-2 text-sm text-red-600">{contactFormError}</p>}
              {otpCaptcha.siteKey && (
                <TurnstileWidget
                  siteKey={otpCaptcha.siteKey}
                  onToken={otpCaptcha.onToken}
                  resetSignal={otpCaptcha.resetSignal}
                  action="case_submit_otp"
                  className="mt-3 flex justify-center"
                />
              )}
              <p className="mt-4 text-xs text-slate-500">{t('results.calc.sendFooter1')}</p>
              <p className="mt-1 text-xs text-slate-500">{t('results.calc.sendFooter2')}</p>
            <button
              onClick={handleSubmitForReview}
                disabled={submitLoading || attorneySearchLoading || !shareAuthorized}
              className="btn-primary mt-4 w-full py-3 text-base disabled:cursor-not-allowed disabled:opacity-70"
            >
                {submitLoading ? t('results.calc.sending') : attorneySearchLoading ? t('results.calc.findingMatches') : t('results.calc.sendMyCase')}
            </button>
              <button
                type="button"
                onClick={() => !submitLoading && setSendModalOpen(false)}
                className="btn-ghost mt-2 w-full"
              >
                {t('results.chrome.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
      {submitVerify && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 px-4" role="dialog" aria-modal="true" aria-labelledby="submit-verify-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            {submitVerify.stage === 'already_submitted' ? (
              <>
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700"><CheckCircle className="h-5 w-5" /></span>
                  <div>
                    <h3 id="submit-verify-title" className="text-base font-semibold text-slate-900">{t('results.sendReview.alreadySubmittedTitle')}</h3>
                    <p className="mt-1 text-sm text-slate-600">
                      {t(isLoggedIn ? 'results.sendReview.alreadySubmittedBody' : 'results.sendReview.alreadySubmittedGuestBody')}
                    </p>
                  </div>
                </div>
                {submitVerify.error && <p className="mt-3 text-sm text-red-600" role="alert">{submitVerify.error}</p>}
                <div className="mt-5 flex flex-col gap-2">
                  {/* The dashboard needs a claimant sign-in, which a guest does not have yet. */}
                  {isLoggedIn ? (
                    <Link to="/dashboard" className="btn-primary w-full text-center">{t('results.sendReview.alreadySubmittedCta')}</Link>
                  ) : (
                    <Link
                      to={`/register?redirect=${encodeURIComponent('/dashboard')}`}
                      onClick={() =>
                        savePendingRegistration({
                          firstName: contactForm.firstName,
                          email: contactForm.email,
                          phone: contactForm.phone,
                        })
                      }
                      className="btn-primary w-full text-center"
                    >
                      {t('results.sendReview.alreadySubmittedGuestCta')}
                    </Link>
                  )}
                  <button type="button" className="btn-ghost w-full" disabled={submitVerify.busy} onClick={() => void sendSeparateCase()}>
                    {submitVerify.busy ? t('results.calc.sending') : t('results.sendReview.alreadySubmittedDifferent')}
                  </button>
                  <button type="button" className="text-sm text-slate-500 hover:text-slate-700" disabled={submitVerify.busy} onClick={() => setSubmitVerify(null)}>
                    {t('results.chrome.cancel')}
                  </button>
                </div>
              </>
            ) : submitVerify.stage === 'duplicate' ? (
              <>
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700"><AlertTriangle className="h-5 w-5" /></span>
                  <div>
                    <h3 id="submit-verify-title" className="text-base font-semibold text-slate-900">These contact details are already on file</h3>
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                      {submitVerify.duplicate?.email?.exists && (
                        <li><span className="font-medium">{contactForm.email.trim()}</span> is already registered with ClearCaseIQ.</li>
                      )}
                      {submitVerify.duplicate?.phone?.exists && !submitVerify.duplicate.phone.sameAccountAsEmail && (
                        <li><span className="font-medium">{contactForm.phone.trim()}</span> is already linked to {submitVerify.duplicate?.email?.exists ? 'a different' : 'an existing'} account.</li>
                      )}
                    </ul>
                    <p className="mt-3 text-sm text-slate-600">
                      Do you want to continue with these details? This case keeps its own Case ID and will be filed under that account alongside any other cases.
                    </p>
                  </div>
                </div>
                <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
                  <button type="button" className="btn-primary flex-1" onClick={() => void confirmDuplicateContact()}>Yes, continue</button>
                  <button type="button" className="btn-ghost flex-1" onClick={editContactAfterDuplicate}>Use different details</button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700"><ShieldCheck className="h-5 w-5" /></span>
                  <div>
                    <h3 id="submit-verify-title" className="text-base font-semibold text-slate-900">Confirm it's you</h3>
                    <p className="mt-1 text-sm text-slate-600">
                      {submitVerify.challenge?.destination
                        ? <>We sent a 6-digit code by {submitVerify.challenge.channel === 'sms' ? 'text' : 'email'} to <span className="font-medium text-slate-900">{submitVerify.challenge.destination}</span>. Enter it to send your case to attorneys.</>
                        : submitVerify.busy ? 'Sending your verification code…' : 'Enter the verification code to send your case to attorneys.'}
                    </p>
                  </div>
                </div>
                <form
                  className="mt-4"
                  onSubmit={(e) => { e.preventDefault(); void verifyCodeAndSubmit(submitVerify.code) }}
                >
                  <label htmlFor="submit-otp-code" className="mb-1 block text-sm font-medium text-slate-700">Verification code</label>
                  <input
                    id="submit-otp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    value={submitVerify.code}
                    onChange={(e) => {
                      const code = e.target.value.replace(/\D/g, '').slice(0, 6)
                      if (code.length === 6 && code !== submitVerify.code) void verifyCodeAndSubmit(code)
                      else setSubmitVerify({ ...submitVerify, code, error: null })
                    }}
                    className="input text-center text-2xl tracking-[0.5em]"
                    placeholder="••••••"
                    disabled={submitVerify.busy}
                  />
                  {submitVerify.error && <p className="mt-2 text-sm text-red-600" role="alert">{submitVerify.error}</p>}
                  {!submitVerify.error && submitVerify.resendTooSoon && submitVerify.resendAt > Date.now() && (
                    <p className="mt-2 text-sm text-slate-600" aria-live="polite">
                      We already sent you a code. You can request a new one in {Math.ceil((submitVerify.resendAt - Date.now()) / 1000)}s.
                    </p>
                  )}
                  <button
                    type="submit"
                    className="btn-primary mt-4 w-full py-3 disabled:cursor-not-allowed disabled:opacity-70"
                    disabled={submitVerify.busy || submitVerify.code.length !== 6}
                  >
                    {submitVerify.busy ? t('results.calc.sending') : 'Verify & Send My Case'}
                  </button>
                </form>
                <div className="mt-3 flex items-center justify-between text-sm">
                  <button
                    type="button"
                    className="font-semibold text-brand-700 hover:text-brand-800 disabled:cursor-not-allowed disabled:text-slate-400"
                    disabled={submitVerify.busy || submitVerify.resendAt > Date.now()}
                    onClick={() => void startSubmitVerification(submitVerify.attorneyIds)}
                  >
                    {submitVerify.resendAt > Date.now()
                      ? `Resend code in ${Math.ceil((submitVerify.resendAt - Date.now()) / 1000)}s`
                      : 'Resend code'}
                  </button>
                  <button type="button" className="text-slate-500 hover:text-slate-700" disabled={submitVerify.busy} onClick={() => setSubmitVerify(null)}>
                    {t('results.chrome.cancel')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {!sendModalOpen && (
      <>
      {pendingBatchResolved && (
        <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {pendingBatchResolved === 'approved'
            ? t('results.calc.batchApprovedMsg')
            : t('results.calc.batchDeclinedMsg')}
        </div>
      )}
      {pendingBatch && pendingBatch.attorneys.length > 0 && (
        <section
          id="approve-attorneys"
          className="mb-4 rounded-2xl border border-brand-200 bg-brand-50/70 px-4 py-4 sm:px-5"
        >
          <h2 className="text-base font-semibold text-slate-900">
            {t('results.calc.approveNextTitle')}
          </h2>
          <p className="mt-1 text-sm text-slate-700">
            {t('results.calc.approveNextBody')}
          </p>
          <div className="mt-3 rounded-xl border border-slate-200 bg-white px-3 py-3">
            <p className="text-xs font-semibold text-slate-700">{t('disclosures.participationTitle')}</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              {t('disclosures.participationBody')}
            </p>
          </div>
          <ul className="mt-3 space-y-2">
            {pendingBatch.attorneys.map((attorney, index) => {
              const location = [attorney.city, attorney.state].filter(Boolean).join(', ')
              const checked = pendingBatchSelection.includes(attorney.id)
              return (
                <li key={attorney.id}>
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={pendingBatchBusy}
                      onChange={() => togglePendingBatchAttorney(attorney.id)}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold uppercase tracking-wide text-brand-700">
                        {t('results.calc.choice', { n: index + 1 })}
                      </span>
                      <span className="block text-sm font-semibold text-slate-900">{attorney.name}</span>
                      <span className="block text-xs text-slate-600">
                        {[attorney.firmName, location].filter(Boolean).join(' • ') || t('results.calc.lawFirmDetailsOnRequest')}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {pendingBatchError && <p className="mt-2 text-sm text-red-600">{pendingBatchError}</p>}
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={handleApprovePendingBatch}
              disabled={pendingBatchBusy || pendingBatchSelection.length === 0}
              className="btn-primary disabled:cursor-not-allowed disabled:opacity-70"
            >
              {pendingBatchBusy
                ? t('results.calc.saving')
                : t('results.calc.contactSelected', { count: pendingBatchSelection.length })}
            </button>
            <button
              type="button"
              onClick={handleDeclinePendingBatch}
              disabled={pendingBatchBusy}
              className="btn-ghost"
            >
              {t('results.calc.doNotContactAnyone')}
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {t('results.calc.uncheckingNote')}
          </p>
        </section>
      )}
      <div className="premium-panel overflow-hidden rounded-none p-0 sm:rounded-3xl">
        <header className="border-b border-slate-200 bg-gradient-to-b from-slate-50 via-white to-white px-5 py-5 sm:px-8 sm:py-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {(cameFromDashboard || isLoggedIn === true) && !isSharedReadOnly && (
                <Link
                  to="/dashboard"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> {t('results.chrome.backToDashboard')}
                </Link>
              )}
              {caseSubmittedForReview && !(cameFromDashboard || isLoggedIn === true) && !isSharedReadOnly && resolvedAssessmentId && (
                <Link
                  to={`/results/${resolvedAssessmentId}`}
                  className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-bold text-white shadow-md shadow-brand-600/25 transition-colors hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden /> {t('results.chrome.backToConfirmation')}
                </Link>
              )}
              <BrandLogo appName={t('common.appName')} size="md" />
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                {t('results.chrome.preliminaryConfidential')}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <span className="hidden text-xs text-slate-500 sm:inline">
                {t('results.chrome.reference')} <span className="font-mono text-slate-700">{(assessment?.id ?? '').slice(0, 8).toUpperCase()}</span>
              </span>
              <button
                type="button"
                onClick={() => { void handleDownloadReportPdf() }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" /> {t('results.chrome.downloadSummary')}
              </button>
            </div>
          </div>
          {isSharedReadOnly && (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
              <Eye className="h-4 w-4 shrink-0" aria-hidden />
              <span>{t('results.chrome.sharedReadOnly')}</span>
            </div>
          )}
          <div className="mt-5">
              <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-slate-900 sm:text-3xl">
                {t('results.headings.snapshot')}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                {t('results.headings.snapshotSub')}
              </p>
          </div>
        </header>

        <div className="px-6 sm:px-10 pt-9 pb-28 sm:pt-10 lg:pb-10">
        <section className="mb-6 space-y-5" aria-label={t('results.aria.snapshot')}>
          {/* Your next step — the single primary guidance card */}
          <div className="rounded-2xl border border-brand-200 bg-gradient-to-br from-brand-50 to-white p-5 shadow-sm">
            <p className="flex items-center gap-1.5 font-display text-base font-semibold text-slate-900">
              <ClipboardList className="h-4 w-4 text-brand-700" aria-hidden /> {t('results.chrome.yourNextStep')}
            </p>
            <p className="mt-0.5 text-sm text-slate-600">{t('results.chrome.followSteps')}</p>
            <ol className="mt-4 space-y-2.5">
              {nextStepItems.map((step, i) => {
                const isCurrent = i === currentNextStepIndex
                const isDone = step.done
                // The "add records" step should draw the eye — give it a warm, standout
                // card even though Send is the primary action. Both are always actionable
                // (non-blocking), so every open step shows its button.
                const isBoost = !!step.boost && !isDone
                const showAction = !isDone && (step.action || step.href)
                return (
                  <li
                    key={step.title}
                    className={`flex flex-col gap-3 rounded-xl border px-3.5 py-3 transition-all sm:flex-row sm:items-center ${
                      isBoost
                        ? 'border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50/70 to-amber-50 shadow-sm ring-1 ring-amber-200/70 hover:shadow-md'
                        : isCurrent ? 'border-brand-300 bg-white shadow-sm' : 'border-transparent bg-white/60'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        isDone ? 'bg-emerald-100 text-emerald-700' : isBoost ? 'bg-amber-500 text-white shadow-sm shadow-amber-500/30' : isCurrent ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {isDone ? <CheckCircle className="h-4 w-4" aria-hidden /> : i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className={`flex flex-wrap items-center gap-1.5 text-sm font-semibold ${isDone ? 'text-slate-400' : 'text-slate-900'}`}>
                        <span className={isDone ? 'line-through' : undefined}>{step.title}</span>
                        {step.boost && !isDone && (
                          <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${isBoost ? 'bg-amber-500 text-white shadow-sm shadow-amber-500/30' : 'bg-amber-100 text-amber-700'}`}>
                            <TrendingUp className="h-3 w-3" aria-hidden /> {step.boost}
                          </span>
                        )}
                      </p>
                      <p className={`text-xs ${isBoost ? 'text-slate-600' : 'text-slate-500'}`}>{step.desc}</p>
                      {typeof step.readiness === 'number' && !isDone && (
                        <div className="mt-2 max-w-[240px]">
                          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            <span>{step.readiness}% ready</span>
                            {step.boostPct && step.boostPct > 0 ? (
                              <span className="text-amber-600">+{step.boostPct}% with records</span>
                            ) : null}
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                            <div className="h-full rounded-full bg-amber-500 transition-all" style={{ width: `${Math.max(4, step.readiness)}%` }} />
                          </div>
                        </div>
                      )}
                    </div>
                    </div>
                    {showAction && step.href ? (
                      <Link
                        to={step.href}
                        className={`group inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-lg px-4 py-2.5 text-xs font-bold text-white transition-all sm:w-52 ${
                          isBoost
                            ? 'bg-gradient-to-r from-amber-500 to-orange-500 shadow-md shadow-amber-500/30 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-amber-500/40'
                            : 'bg-amber-500 shadow-sm hover:bg-amber-600'
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden /> {step.cta}
                        {step.boostPct && step.boostPct > 0 ? (
                          <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold leading-none">+{step.boostPct}%</span>
                        ) : null}
                        {isBoost && <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />}
                      </Link>
                    ) : showAction && step.action ? (
                      <button
                        type="button"
                        onClick={step.action}
                        className={`inline-flex w-full shrink-0 items-center justify-center gap-1.5 rounded-lg px-4 py-2.5 text-xs font-bold shadow-sm sm:w-52 ${
                          isCurrent ? 'bg-brand-700 text-white hover:bg-brand-800' : 'border border-slate-200 bg-white text-brand-700 hover:bg-brand-50'
                        }`}
                      >
                        {step.cta}
                        {isCurrent && <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                      </button>
                    ) : null}
                  </li>
                )
              })}
            </ol>
          </div>

          {/* Fact row */}
          <div className="grid grid-cols-1 gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <Car className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <span className="capitalize">{caseSnapshotClaimLabel}</span>
            </div>
            <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <MapPin className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <span>{[venueCounty, venueState === 'CA' ? t('results.calc.california') : venueState].filter(Boolean).join(', ') || t('results.chrome.jurisdictionUnavailable')}</span>
            </div>
            <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <Calendar className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <span>{t('results.chrome.incidentDate')} {snapshotIncidentDate ?? t('results.chrome.notProvided')}</span>
            </div>
            <div className="flex items-start gap-2 text-sm font-medium text-slate-800">
              <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-hidden />
              <span className="min-w-0">
                {t('results.chrome.filingDeadline')} {solDeadlineShort ?? t('results.chrome.tbd')}
                {solDaysRemaining != null && <span className="block text-xs font-normal text-slate-500">{solDaysRemaining} {t('results.chrome.daysRemaining')}</span>}
                <InfoDisclosure
                  caption={t('results.chrome.filingDeadlineTipCaption')}
                  detail={t('results.chrome.filingDeadlineTipInfo')}
                  moreLabel={t('results.chrome.moreInfo')}
                  compact
                />
              </span>
            </div>
          </div>
          {/* Shown once for the whole page; the deadline repeats in the tabs and report below. */}
          <LegalVerificationNotice
            verification={sol?.authority?.verification}
            audience="plaintiff"
            message={t('intake.sol_legalVerification')}
          />

          {/* Three core cards */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Settlement estimate */}
            <div className="card !p-5">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"><DollarSign className="h-4 w-4" aria-hidden /></span>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('results.chrome.settlementEstimateRange')}</p>
              </div>
              <p className="mt-4 font-display text-2xl font-bold tabular-nums text-emerald-600 [overflow-wrap:anywhere]">{displaySettlementRangeText}</p>
              {/* The caveat sits with the number, not in the Damages tab further down
                  the page: the figure a claimant reads first should not look
                  authoritative on its own (C3). */}
              <p className="mt-1 text-xs text-slate-500">{t('results.chrome.basedOnYourInfo')}</p>
              {coverageNote && (
                <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs leading-relaxed text-amber-900">
                  {coverageNote}
                </p>
              )}
              <InfoDisclosure
                caption={t('results.chrome.notAGuarantee')}
                detail={t('results.chrome.notAGuaranteeInfo')}
                moreLabel={t('results.chrome.moreInfo')}
              />
              <p className="mt-2 text-sm text-slate-600">{t('results.chrome.mostLikely')} <span className="font-semibold text-slate-900">{formatCurrency(displaySettlementExpected)}</span></p>
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-xs text-slate-500">{t('results.chrome.confidence')}</span>
                <span className={estimateConfidenceLevel === 'High' ? 'text-xs font-semibold text-emerald-700' : estimateConfidenceLevel === 'Medium' ? 'text-xs font-semibold text-amber-600' : 'text-xs font-semibold text-rose-600'}>{estimateConfidenceLevelLabel}</span>
                {estimateConfidenceLevel !== 'High' && (
                  <span className="text-[11px] text-slate-500">{t('results.chrome.addRecordsSharpen')}</span>
                )}
              </div>
              {valuationMissingInputs.length > 0 && (
                <div className="mt-3 rounded-lg border border-amber-100 bg-amber-50/60 px-3 py-2">
                  <p className="text-[11px] font-semibold text-amber-800">{t('results.chrome.preliminaryEstimate')}</p>
                  <p className="mt-0.5 text-[11px] leading-5 text-amber-700">
                    {t('results.chrome.rangeBasedOnA')} {valuationMissingInputs.slice(0, 3).join(', ')} {t('results.chrome.rangeBasedOnB')}
                  </p>
                </div>
              )}
              <div className="mt-4 border-t border-slate-100 pt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('results.chrome.ifTrial')}</p>
                <p className="mt-1 text-xs text-slate-500">{t('results.chrome.trialRange')}</p>
                <p className="font-display text-xl font-bold tabular-nums text-slate-900 [overflow-wrap:anywhere]">{trialValueText}</p>
                <InfoDisclosure
                  caption={t('results.chrome.notAGuarantee')}
                  detail={t('results.chrome.notAGuaranteeInfo')}
                  moreLabel={t('results.chrome.moreInfo')}
                />
                <p className="mt-2 text-sm text-slate-600">{t('results.chrome.mostLikely')} <span className="font-semibold text-slate-900">{formatCurrency(Math.round((potentialTrialLow + potentialTrialHigh) / 2))}</span></p>
                <p className="mt-2 text-xs leading-5 text-slate-500">{t('results.chrome.trialGrossA')} <span className="font-semibold text-slate-600">{t('results.chrome.trialGrossMid')}</span>{t('results.chrome.trialGrossB')}</p>
                <button
                  type="button"
                  onClick={() => { const el = fullReportDetailsRef.current; if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800"
                >
                  {t('results.chrome.howWeCalc')} <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Liability */}
            <div className="card !p-5 flex flex-col">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-50 text-brand-600"><Shield className="h-4 w-4" aria-hidden /></span>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('results.chrome.liability')}</p>
              </div>
              <span className="mt-4 inline-flex rounded-md bg-brand-50 px-2.5 py-1 text-sm font-semibold text-brand-700">{liabilitySnapshotLabel}</span>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{liabilitySummary || t('results.chrome.liabilityDefault')}</p>
              <div className="mt-3 space-y-1.5">
                {liabilityChecklist.map((row) => (
                  <div key={row.label} className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 text-slate-700">
                      {row.ok ? <CheckCircle className="h-4 w-4 text-emerald-600" /> : <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-slate-300 text-[10px] text-slate-400">○</span>}
                      {row.label}
                    </span>
                    {/* "Not added" only makes sense for something the claimant
                        can add. Fault being clear is a reading of the facts, and
                        labelling it "Not added" invited them to go looking for a
                        document that does not exist. */}
                    <span className={row.ok ? 'text-xs font-semibold text-emerald-600' : 'text-xs text-slate-400'}>
                      {row.ok
                        ? t('results.chrome.yes')
                        : row.uploadable
                          ? t('results.chrome.notAdded')
                          : t('results.chrome.notEstablished')}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-4">
                <div className="cc-progress">
                  <div className="cc-progress-bar" style={{ width: `${clampPercent(liabilityPercent)}%` }} />
                </div>
                <div className="mt-1.5 flex justify-between text-[11px] text-slate-500"><span>{t('results.shared.weak')}</span><span>{t('results.shared.moderate')}</span><span>{t('results.shared.strong')}</span></div>
              </div>
              <InfoDisclosure
                caption={t('results.chrome.liabilityTipCaption')}
                detail={t('results.chrome.liabilityTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
              {evidenceUploadPath && hasUploadableGap(liabilityChecklist) && (
                <div className="mt-auto pt-4">
                  <Link
                    to={evidenceUploadPath}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-600"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden /> {t('results.chrome.addDocuments')}
                  </Link>
                </div>
              )}
            </div>

            {/* Attorney interest */}
            <div className="card !p-5 flex flex-col">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-50 text-violet-600"><User className="h-4 w-4" aria-hidden /></span>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('results.chrome.attorneyInterest')}</p>
              </div>
              <span className="mt-4 inline-flex rounded-md bg-violet-50 px-2.5 py-1 text-sm font-semibold text-violet-700">{attorneyInterestWord}</span>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{attorneyInterestLevel === 'High' ? t('results.chrome.attractiveHigh') : t('results.chrome.potentialLow')}</p>
              {attorneyInterestMissing.length > 0 && (
                <div className="mt-3 rounded-lg border border-amber-100 bg-amber-50/60 p-3">
                  <p className="text-xs font-semibold text-slate-700">{t('results.chrome.whatsHoldingBack')}</p>
                  <ul className="mt-1.5 space-y-1">
                    {attorneyInterestMissing.map((item) => (
                      <li key={item} className="flex items-center gap-1.5 text-xs text-amber-800"><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" /> {item}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-4">
                <div className="cc-progress">
                  <div className="cc-progress-bar" style={{ width: `${attorneyInterestPct}%` }} />
                </div>
                <div className="mt-1.5 flex justify-between text-[11px] text-slate-500"><span>{t('results.shared.low')}</span><span>{t('results.shared.building')}</span><span>{t('results.shared.high')}</span></div>
              </div>
              <InfoDisclosure
                caption={t('results.chrome.attorneyInterestTipCaption')}
                detail={t('results.chrome.attorneyInterestTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
              {evidenceUploadPath && attorneyInterestMissing.length > 0 && (
                <div className="mt-auto pt-4">
                  <Link
                    to={evidenceUploadPath}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-600"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden /> {t('results.chrome.addDocuments')}
                  </Link>
            </div>
            )}
          </div>
          </div>

          {/* Your case strength — unified narrative, quality score, and factor/value breakdown */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.chrome.yourCaseStrength')}</p>
                <p className="mt-0.5 text-sm text-slate-500">{t('results.chrome.plainLanguage')}</p>
              </div>
              <div className="flex shrink-0 flex-col items-center">
                <p className="text-center text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.readiness.title')}</p>
                <div className="relative mt-1.5 h-16 w-16">
                  <svg viewBox="0 0 36 36" className="h-16 w-16 -rotate-90">
                    <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#e2e8f0" strokeWidth="3.4" />
                    <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#10b981" strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${caseReadinessPercent} ${100 - caseReadinessPercent}`} />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="font-display text-sm font-bold text-slate-900">{caseReadinessComplete}/{caseReadinessTotal}</span>
                  </div>
                </div>
                <span className="text-[10px] font-medium text-emerald-600">{caseReadinessLabel}</span>
              </div>
            </div>
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {aiCaseSummaryBullets.map((bullet) => (
                <li key={bullet} className="flex items-start gap-2 text-sm text-slate-700"><CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /><span>{bullet}</span></li>
              ))}
            </ul>
            <div className="mt-5 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('results.chrome.keyFactors')}</p>
                <span className="text-[11px] text-slate-400">{t('results.chrome.whatShapes')}</span>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {([
                  { icon: Scale, label: t('results.chrome.faultLiability'), value: liabilitySnapshotLabel, tone: liabilityOutlook === 'strong' ? 'strong' : liabilityOutlook === 'moderate' ? 'moderate' : 'weak', desc: liabilitySummary || t('results.chrome.basedOnFacts') },
                  { icon: Activity, label: t('results.chrome.injurySeverity'), value: severitySnapshotLabel, tone: severityPercent >= 66 ? 'strong' : severityPercent >= 40 ? 'moderate' : 'weak', desc: severitySnapshotDesc },
                  { icon: Calendar, label: t('results.chrome.treatmentHistory'), value: treatmentStrengthLevel === 'High' ? t('results.shared.high') : treatmentStrengthLevel === 'Medium' ? t('results.shared.medium') : t('results.shared.low'), tone: treatmentStrengthLevel === 'High' ? 'strong' : treatmentStrengthLevel === 'Medium' ? 'moderate' : 'weak', desc: treatment.length > 0 ? `${treatment.length} ${t('results.chrome.treatmentRecords')}` : t('results.chrome.noTreatmentRecords') },
                  { icon: DollarSign, label: t('results.chrome.lostIncome'), value: documentedWageLoss > 0 ? t('results.chrome.documented') : t('results.chrome.notAdded'), tone: documentedWageLoss > 0 ? 'moderate' : 'weak', desc: documentedWageLoss > 0 ? `${formatCurrency(documentedWageLoss)} ${t('results.chrome.wageLossReported')}` : t('results.chrome.addWageLoss') },
                  { icon: Shield, label: t('results.chrome.insuranceCoverage'), value: insuranceRecoveryPercent >= 75 ? t('results.chrome.sufficient') : insuranceRecoveryPercent >= 50 ? t('results.chrome.developing') : t('results.chrome.unclear'), tone: insuranceRecoveryPercent >= 75 ? 'strong' : insuranceRecoveryPercent >= 50 ? 'moderate' : 'weak', desc: insuranceRecoveryLabel },
                  { icon: FileText, label: t('results.chrome.documentation'), value: scoreLabel(documentationScore, { high: t('results.chrome.docStrong'), medium: t('results.chrome.docDeveloping'), low: t('results.chrome.docLow') }), tone: documentationScore >= 66 ? 'strong' : documentationScore >= 40 ? 'moderate' : 'weak', desc: `${documentationScore}% ${t('results.chrome.docsAdded')}` },
                  { icon: MapPin, label: t('results.chrome.venueLocation'), value: venueFriendlinessScore >= 4 ? t('results.chrome.favorable') : t('results.chrome.moderate'), tone: venueFriendlinessScore >= 4 ? 'strong' : 'moderate', desc: formatVenueLabel(venueState, venueCounty) || t('results.chrome.venueUnavailable') },
                ] as { icon: typeof Scale; label: string; value: string; tone: string; desc: string }[]).map((row) => {
                  const Icon = row.icon
                  const tone = row.tone === 'strong' ? 'bg-emerald-50 text-emerald-700' : row.tone === 'moderate' ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-700'
                  return (
                    <div key={row.label} className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-slate-500 shadow-sm"><Icon className="h-4 w-4" aria-hidden /></span>
                      {/* Label gets its own full-width line so the status badge can't
                          squeeze it narrow enough to trigger mid-word breaking
                          (index.css `.overflow-safe` sets overflow-wrap: anywhere). */}
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-800 [overflow-wrap:normal]">{row.label}</p>
                        <div className="mt-0.5 flex items-start justify-between gap-2">
                          <p className="min-w-0 text-xs leading-5 text-slate-500">{row.desc}</p>
                          <span className={`mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold capitalize ${tone}`}>{row.value}</span>
                      </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          {deadlineWarningText ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-4 shadow-sm">
              <p className="text-sm font-semibold text-red-900">{t('results.chrome.important')}</p>
              <p className="mt-1 text-sm leading-relaxed text-red-800">{deadlineWarningText}</p>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => { const el = fullReportDetailsRef.current; if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }}
            className="flex w-full items-center justify-center gap-1.5 text-sm font-semibold text-brand-700 hover:text-brand-800"
          >
            {t('results.chrome.reviewFullDetails')} <ChevronDown className="h-4 w-4" />
          </button>
        </section>

        <details ref={fullReportDetailsRef} className="group mb-6 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 text-sm font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
            <span>{t('results.chrome.fullCaseReport')}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-t border-slate-100 px-4 py-4 sm:px-5">
        {/* Full Case Report header */}
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{t('results.chrome.fullCaseReport')}</h2>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">{t('results.chrome.comprehensiveAnalysis')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => { void handleDownloadReportPdf() }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> {t('results.chrome.downloadReport')}
            </button>
            {caseSubmittedForReview ? (
              <Link
                to="/dashboard"
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-brand-800"
              >
                {t('evidence.viewDashboard')} <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            ) : (
            <button
              type="button"
              onClick={openAttorneyReviewFlow}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-brand-800"
            >
              {t('results.shared.continueReview')} <ChevronRight className="h-3.5 w-3.5" />
            </button>
            )}
          </div>
        </div>
        <nav className="surface-panel mb-6 overflow-x-auto p-2" aria-label={t('results.aria.sections')}>
          <div className="flex min-w-max gap-2">
            {resultsTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveResultsTab(tab.id)
                  const next = new URLSearchParams(searchParams)
                  next.set('tab', tab.id)
                  setSearchParams(next, { replace: true })
                }}
                className={`workspace-tab text-left ${
                  activeResultsTab === tab.id
                    ? 'workspace-tab-active'
                    : ''
                }`}
              >
                <span>{tab.label}</span>
                {tab.badge && (
                  <span className={`ml-2 px-2 py-0.5 text-[11px] ${tab.badgeNeedsAction ? 'inline-flex items-center rounded-full border border-amber-200 bg-amber-50 font-semibold text-amber-800' : 'status-pill-neutral'}`}>
                    {tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </nav>

        {/* Above the tabs on purpose: the claimant arrives here from an email
            asking them to confirm something, and it must not be buried in
            whichever tab happened to be open. Renders nothing when nothing is
            waiting, which is the normal case. */}
        <PlaintiffFactConfirmations assessmentId={resolvedAssessmentId} readOnly={isSharedReadOnly} />

        {activeResultsTab === 'overview' && (
        <div className="mb-8 space-y-5" aria-label={t('results.aria.overview')}>
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3">
            <p className="text-sm text-slate-600">{t('results.overview.intro')}</p>
          </div>

          {askForContact && <ResultsContactPrompt assessmentId={assessment.id} />}

          {/* Medical timeline | Damages | What's missing */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Calendar className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.overview.medicalTimeline')}</p>
                <button type="button" onClick={() => setActiveResultsTab('medical')} className="text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.overview.viewFullTimeline')}</button>
              </div>
              {medicalChronology.length > 0 ? (
                <ol className="mt-3 space-y-3">
                  {medicalChronology.slice(0, 6).map((ev: any, i: number) => (
                    <li key={i} className="flex gap-3">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-500" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800">{ev?.title || ev?.eventType || ev?.type || t('results.overview.treatment')}</p>
                        <p className="text-[11px] leading-5 text-slate-500">{[ev?.date ? new Date(ev.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null, ev?.description || ev?.summary || ev?.provider].filter(Boolean).join(' — ')}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="mt-3 text-sm leading-relaxed text-slate-500">{t('results.overview.noTimeline')}</p>
              )}
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><DollarSign className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.overview.damagesBreakdown')}</p>
                <button type="button" onClick={() => setActiveResultsTab('value')} className="text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.overview.viewDetails')}</button>
              </div>
              <div className="mt-3 space-y-2">
                {overviewDamageRows.map((r) => (
                  <div key={r.label} className="flex items-baseline justify-between gap-3 text-xs">
                    <span className="min-w-0 text-slate-600">{r.label}</span>
                    <span className="min-w-0 text-right font-semibold tabular-nums text-slate-900 [overflow-wrap:anywhere]">{r.value}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 rounded-xl border border-amber-100 bg-amber-50/60 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t('results.overview.settlementRange')}</p>
                <div className="mt-1 grid grid-cols-3 gap-2 text-center">
                  <div className="min-w-0"><p className="text-[10px] text-slate-500">{t('results.overview.low')}</p><p className="text-xs font-bold tabular-nums text-slate-700 [overflow-wrap:anywhere]">{formatCurrency(displaySettlementLow)}</p></div>
                  <div className="min-w-0"><p className="text-[10px] text-slate-500">{t('results.overview.mostLikely')}</p><p className="text-xs font-bold tabular-nums text-emerald-600 [overflow-wrap:anywhere]">{formatCurrency(displaySettlementExpected)}</p></div>
                  <div className="min-w-0"><p className="text-[10px] text-slate-500">{t('results.overview.high')}</p><p className="text-xs font-bold tabular-nums text-slate-700 [overflow-wrap:anywhere]">{formatCurrency(displaySettlementHighValue)}</p></div>
                </div>
              </div>
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden /> {t('results.overview.whatsMissing')} <span className="text-slate-400">{t('results.overview.impact')}</span></p>
              <div className="mt-3 space-y-2.5">
                {overviewMissingRows.length > 0 ? overviewMissingRows.map((r) => (
                  <div key={r.label} className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs text-slate-700"><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" /> <span className="min-w-0">{r.label}</span></span>
                    <span className="flex shrink-0 items-center gap-2 text-[11px]">
                      <span className={r.priority === 'High' ? 'font-semibold text-rose-600' : r.priority === 'Medium' ? 'font-semibold text-amber-600' : 'font-semibold text-slate-400'}>{r.priority === 'High' ? t('results.shared.high') : r.priority === 'Medium' ? t('results.shared.medium') : t('results.shared.low')}</span>
                      <span className="font-semibold text-emerald-600">{r.range}</span>
                    </span>
                  </div>
                )) : (
                  <p className="text-sm text-slate-500">{t('results.overview.docsInPlace')}</p>
                )}
              </div>
              <button type="button" onClick={() => setActiveResultsTab('documents')} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.overview.uploadToIncrease')} <ChevronRight className="h-3 w-3" /></button>
            </div>
          </div>

          {/* Your options: the self-help demand used to be reachable only from the bottom of the Value tab */}
          {!isSharedReadOnly && (
            <div className="min-w-0 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-5 shadow-sm" data-testid="results-overview-options">
              <p className="font-display text-base font-semibold text-slate-900">{t('results.overview.optionsTitle')}</p>
              <div className={`mt-3 grid grid-cols-1 gap-3 ${caseSubmittedForReview ? '' : 'md:grid-cols-2'}`}>
                <div className="flex flex-col rounded-xl border border-indigo-100 bg-white p-4">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><FileText className="h-4 w-4 text-indigo-600" aria-hidden /> {t('results.overview.diyTitle')}</p>
                  <p className="mt-1 text-sm leading-relaxed text-slate-600">{t('results.overview.diyBody')}</p>
                  <p className="mt-2 text-xs text-slate-500"><span className="font-semibold text-slate-700">{diySuitabilityLabel}</span>{diyRiskFlags.length > 0 ? ` ${diyRiskFlags[0]}` : ''}</p>
                  <Link to={`/demand/${assessment.id}`} className="btn-primary mt-3 self-start">{t('results.overview.diyCta')}</Link>
                </div>
                {!caseSubmittedForReview && (
                  <div className="flex flex-col rounded-xl border border-indigo-100 bg-white p-4">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Briefcase className="h-4 w-4 text-indigo-600" aria-hidden /> {t('results.overview.attorneyTitle')}</p>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600">{t('results.overview.attorneyBody')}</p>
                    <button type="button" onClick={openAttorneyReviewFlow} className="btn-outline mt-3 self-start">{t('results.overview.attorneyCta')}</button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Important notes */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="font-display text-base font-semibold text-slate-900">{t('results.overview.importantNotes')}</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-600">
                {[
                  t('results.overview.note1'),
                  t('results.overview.note2'),
                  t('results.overview.note3'),
                  t('results.overview.note4'),
                ].map((note) => (
                  <li key={note} className="flex items-start gap-2"><CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /><span>{note}</span></li>
                ))}
              </ul>
          </div>
        </div>
        )}

        {activeResultsTab === 'liability' && (
        <div className="mb-8 space-y-5" aria-label={t('results.aria.liability')}>
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{t('results.liability.title')}</h2>
            <p className="mt-1 text-sm text-slate-600">{t('results.liability.subtitle')}</p>
          </div>

          {/* Four cards */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {/* Liability strength gauge */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t('results.headings.liabilityStrength')}</p>
              <div className="relative mx-auto mt-3 h-28 w-28">
                <svg viewBox="0 0 36 36" className="h-28 w-28 -rotate-90">
                  <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#e2e8f0" strokeWidth="3.2" />
                  <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#10b981" strokeWidth="3.2" strokeLinecap="round" strokeDasharray={`${clampPercent(liabilityPercent)} ${100 - clampPercent(liabilityPercent)}`} />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="font-display text-3xl font-bold text-slate-900">
                    {hasLiabilityScore ? `${Math.round(liabilityPercent)}%` : '\u2014'}
                  </span>
                </div>
              </div>
              <p className="mt-2 text-sm font-semibold text-emerald-600">
                {hasLiabilityScore ? liabStrengthLabel : t('results.notScoredYet')}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">{t('results.liability.strengthOfPosition')}</p>
              <InfoDisclosure
                caption={t('results.liability.strengthTipCaption')}
                detail={t('results.liability.strengthTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
            </div>

            {/* Most likely at fault */}
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500"><Scale className="h-3.5 w-3.5" aria-hidden /> {t('results.liability.mostLikelyAtFault')}</p>
              <p className="mt-3 font-display text-xl font-bold text-emerald-600">{liabMostLikelyAtFault}</p>
              <p className="text-[11px] text-slate-500">{t('results.liability.basedOnInfo')}</p>
              <div className="mt-3 space-y-2">
                {[
                  { label: t('results.liability.otherDriver'), pct: liabFaultOther, color: 'bg-emerald-500' },
                  { label: t('results.liability.sharedFault'), pct: liabFaultShared, color: 'bg-amber-400' },
                  { label: t('results.liability.you'), pct: liabFaultYou, color: 'bg-rose-400' },
                ].map((row) => (
                  <div key={row.label}>
                    <div className="flex items-center justify-between text-[11px] text-slate-600"><span>{row.label}</span><span className="font-semibold text-slate-800">{row.pct}%</span></div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${row.color}`} style={{ width: `${row.pct}%` }} /></div>
                  </div>
                ))}
              </div>
            </div>

            {/* Shared fault risk */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm">
              <p className="flex items-center justify-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500"><Shield className="h-3.5 w-3.5" aria-hidden /> {t('results.liability.sharedFaultRisk')}</p>
              <p className="mt-3 font-display text-2xl font-bold text-emerald-600">{sharedFaultRiskLabel}</p>
              <p className="text-[11px] text-slate-500">{sharedFaultRiskDesc}</p>
              <p className="mt-4 text-[11px] text-slate-500">{t('results.liability.comparativeNegligence')}</p>
              <div className="mt-2">
                <div className="relative h-1.5 rounded-full bg-gradient-to-r from-emerald-300 via-amber-200 to-rose-300">
                  <span className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-emerald-600 bg-white shadow" style={{ left: `${sharedFaultRiskPos}%` }} />
                </div>
                <div className="mt-1.5 flex justify-between text-[10px] text-slate-500"><span>{t('results.shared.low')}</span><span>{t('results.shared.medium')}</span><span>{t('results.shared.high')}</span></div>
              </div>
              <InfoDisclosure
                caption={t('results.liability.comparativeTipCaption')}
                detail={t('results.liability.comparativeTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
            </div>
          </div>

          {/* AI liability summary */}
          <div className="rounded-2xl border border-brand-100 bg-brand-50/40 p-5 shadow-sm">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><BarChart3 className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.liability.aiSummary')}</p>
                <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-700">
                  {t('results.liability.aiPrefix')} {isRearEndCase ? t('results.liability.aiRearEnd') : `${t('results.liability.aiGenericA')} ${caseSnapshotClaimLabel.toLowerCase()} ${t('results.liability.aiGenericB')}`} {(treatment.length > 0 || hasMedicalRecords) ? t('results.liability.aiCausationYes') : t('results.liability.aiCausationAdd')} {(!hasPoliceReport || !hasWitnessStatements || !hasInjuryPhotos) ? t('results.liability.aiDispute') : t('results.liability.aiStrong')}
                </p>
              </div>
              <div className="shrink-0 rounded-xl border border-brand-200 bg-white p-4 lg:w-64">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Scale className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.liability.currentOutlook')}</p>
                <p className="mt-1 font-display text-lg font-bold text-brand-700">{liabStrengthLabel}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-500">{t('results.liability.moreEvidenceNeeded')}</p>
              </div>
            </div>
          </div>

          {/* Three columns: strongest factors | what insurer argues | additional evidence */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm font-semibold text-slate-900">{t('results.liability.strongestFactors')}</p>
              <div className="mt-3 space-y-2">
                {liabStrongFactors.map((f) => (
                  <div key={f.label} className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2 text-slate-700"><CheckCircle className="h-4 w-4 shrink-0 text-emerald-600" /> {f.label}</span>
                    <span className="shrink-0 font-semibold text-emerald-600">+{f.impact}%</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
                <span className="font-semibold text-slate-700">{t('results.liability.totalPositive')}</span>
                <span className="font-bold text-emerald-600">+{liabPositiveTotal}%</span>
              </div>
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm font-semibold text-amber-700">{t('results.liability.insurerArgue')}</p>
              <div className="mt-3 space-y-2">
                {liabInsuranceArgues.map((item) => (
                  <div key={item} className="flex items-start gap-2 text-sm text-slate-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /> <span>{item}</span></div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
                <span className="font-semibold text-slate-700">{t('results.liability.potentialNegative')}</span>
                <span className="font-bold text-rose-600">-{liabNegativeTotal}%</span>
              </div>
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm font-semibold text-slate-900">{t('results.liability.estImpactEvidence')}</p>
              <div className="mt-3 space-y-2">
                {liabAdditionalEvidence.map((e) => {
                  const Icon = e.icon
                  return (
                    <div key={e.label} className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex items-center gap-2 text-slate-700"><Icon className="h-4 w-4 shrink-0 text-slate-400" /> {e.label}</span>
                      <span className="shrink-0 font-semibold text-emerald-600">+{e.impact}%</span>
                    </div>
                  )
                })}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
                <span className="font-semibold text-slate-700">{t('results.liability.maxIncrease')}</span>
                <span className="font-bold text-emerald-600">+{liabMaxIncrease}%</span>
              </div>
            </div>
          </div>

          {/* How liability could improve */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm font-semibold text-slate-900">{t('results.liability.howImprove')}</p>
            <p className="mt-0.5 text-sm text-slate-500">{t('results.liability.howImproveSub')}</p>
            <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              {liabImproveSteps.map((step, i) => (
                <div key={step.label} className="relative text-center">
                  {i < liabImproveSteps.length - 1 && <span className="absolute left-1/2 top-4 hidden h-px w-full bg-slate-200 lg:block" aria-hidden />}
                  <span className={`relative z-10 mx-auto flex h-8 w-8 items-center justify-center rounded-full border-2 ${i === 0 ? 'border-brand-600 bg-brand-600 text-white' : 'border-emerald-400 bg-white text-emerald-600'}`}>
                    <span className="h-2 w-2 rounded-full bg-current" />
                  </span>
                  <p className="mt-2 font-display text-base font-bold text-slate-900">{step.score}</p>
                  <p className="text-[11px] font-semibold text-slate-700">{step.label}</p>
                  <p className="mt-0.5 text-[10px] leading-4 text-slate-400">{step.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Venue intelligence + insurance recovery */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><MapPin className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.liability.venueIntel')}</p>
              <div className="mt-3 flex items-center gap-2">
                <p className="font-semibold text-slate-900">{formatVenueLabel(venueState, venueCounty) || t('results.liability.venueUnavailable')}</p>
                {venueFriendlinessScore >= 4 && <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">{t('results.liability.plaintiffFriendly')}</span>}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{t('results.liability.venueHistPrefix')} {venueFriendlinessScore >= 4 ? t('results.liability.venueHistBetter') : t('results.liability.venueHistAvg')}.</p>
              <div className="mt-3 rounded-xl border border-emerald-100 bg-emerald-50/60 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t('results.liability.expectedImpact')}</p>
                <p className="font-display text-xl font-bold text-emerald-600">+{liabVenueImpactLow}% to +{venueImpactPercent}%</p>
                <p className="text-[11px] text-slate-500">{t('results.liability.comparedNeutral')}</p>
              </div>
              <div className="mt-3 divide-y divide-slate-100 text-sm">
                {[
                  [t('results.liability.juryTendencies'), venueFriendlinessScore >= 4 ? t('results.liability.juryFavorable') : t('results.liability.juryBalanced')],
                  [t('results.liability.avgVerdict'), t('results.liability.higher')],
                  [t('results.liability.timeToResolution'), t('results.liability.months12to18')],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between py-2"><span className="text-slate-600">{label}</span><span className="font-semibold text-slate-800">{value}</span></div>
                ))}
              </div>
              <button type="button" onClick={() => setActiveResultsTab('value')} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.liability.viewVenue')} <ChevronRight className="h-3 w-3" /></button>
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Shield className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.liability.insuranceOutlook')}</p>
              <p className="mt-0.5 text-sm text-slate-500">{t('results.liability.insuranceSub')}</p>
              <div className="mt-3 space-y-3">
                {[
                  { label: t('results.liability.defAutoPolicy'), status: insuranceRecoveryPercent >= 50 ? t('results.liability.likelyAvailable') : t('results.liability.unknown'), tone: insuranceRecoveryPercent >= 50 ? 'emerald' : 'amber', sub: t('results.liability.estLimits'), value: insuranceRecoveryPercent >= 50 ? '$50,000' : t('results.liability.unknown') },
                  { label: t('results.liability.umuim'), status: t('results.liability.unknown'), tone: 'amber', sub: t('results.liability.yourPolicy'), value: t('results.liability.notProvided') },
                  { label: t('results.liability.commercialCov'), status: t('results.liability.noEvidence'), tone: 'slate', sub: t('results.liability.evidenceFound'), value: t('results.liability.none') },
                ].map((row) => (
                  <div key={row.label} className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-800">{row.label}</p>
                      <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${row.tone === 'emerald' ? 'bg-emerald-50 text-emerald-700' : row.tone === 'amber' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>{row.status}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                      <span>{row.sub}</span>
                      <span className="font-semibold text-slate-700">{row.value}</span>
                    </div>
                  </div>
                ))}
              </div>
              <button type="button" onClick={() => setActiveResultsTab('documents')} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800">{t('results.liability.viewInsurance')} <ChevronRight className="h-3 w-3" /></button>
            </div>
          </div>

          {/* Recommended next steps — Full Case Report → Liability Analysis */}
          <div className="rounded-2xl border border-amber-100 bg-amber-50/40 p-5 shadow-sm">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Lightbulb className="h-4 w-4 text-amber-500" aria-hidden /> {t('results.liability.recommendedSteps')}</p>
            <p className="mt-0.5 text-sm text-slate-500">{t('results.liability.recommendedStepsSub')}</p>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {liabRecommendedSteps.map((step, i) => {
                const cardClass =
                  'group block cursor-pointer rounded-xl border border-slate-200 bg-white p-3 shadow-sm text-left transition-all hover:border-brand-300 hover:bg-brand-50/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
                const body = (
                  <>
                  <div className="flex items-center justify-between">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-100 text-[11px] font-bold text-brand-700">{i + 1}</span>
                    <span className="text-xs font-bold text-emerald-600">{step.impact}</span>
                  </div>
                  <p className="mt-2 text-sm font-semibold text-slate-900">{step.label}</p>
                  <p className="text-[11px] text-slate-500">{step.desc}</p>
                    {(step.href || step.onActivate) && (
                      <p className="mt-2 inline-flex items-center gap-0.5 text-[11px] font-semibold text-brand-700">
                        {step.cta} <ChevronRight className="h-3 w-3" aria-hidden />
                      </p>
                    )}
                  </>
                )
                if (step.href) {
                  return (
                    <Link key={step.label} to={step.href} className={cardClass}>
                      {body}
                    </Link>
                  )
                }
                if (step.onActivate) {
                  return (
                    <button key={step.label} type="button" onClick={step.onActivate} className={cardClass}>
                      {body}
                    </button>
                  )
                }
                return (
                  <div key={step.label} className={cardClass}>
                    {body}
                </div>
                )
              })}
            </div>
          </div>

          <p className="text-center text-xs text-slate-400">{t('results.liability.updatedFooter')}</p>
        </div>
        )}

        {activeResultsTab === 'medical' && (
        <div id="medical-story-review" ref={medicalReviewRef} className="mb-8 scroll-mt-6 space-y-5">
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{t('results.medical.title')}</h2>
            <p className="mt-1 text-sm text-slate-600">{t('results.medical.subtitle')}</p>
          </div>

          {/* What to do now — single, prominent next step for this tab */}
          {medReviewStatusValue === 'confirmed' ? (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5 shadow-sm">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white"><CheckCircle className="h-5 w-5" aria-hidden /></span>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">{t('results.medical.allSet')}</p>
                    <p className="mt-0.5 font-display text-base font-bold text-slate-900">{t('results.medical.confirmedTitle')}</p>
                    <p className="mt-1 text-sm text-slate-600">{t('results.medical.confirmedDesc')}</p>
                  </div>
                </div>
                <Link to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50">
                  <Upload className="h-4 w-4" aria-hidden /> {t('results.shared2.uploadMoreRecords')}
                </Link>
              </div>
            </div>
          ) : medHasAnyRecords ? (
            <div className="rounded-2xl border border-brand-200 bg-brand-50/60 p-5 shadow-sm">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white"><ClipboardList className="h-5 w-5" aria-hidden /></span>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-brand-700">{t('results.medical.whatToDoNow')}</p>
                    <p className="mt-0.5 font-display text-base font-bold text-slate-900">{t('results.medical.reviewTimelineTitle')}</p>
                    <p className="mt-1 text-sm text-slate-600">{t('results.medical.reviewTimelineDesc')}</p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                  <button
                    type="button"
                    disabled={medicalReviewSaving}
                    onClick={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      void persistPlaintiffMedicalReview({ status: 'confirmed' })
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <CheckCircle className="h-4 w-4" aria-hidden />
                    {medicalReviewSaving ? t('results.calc.saving') : t('results.medical.confirmTimeline')}
                  </button>
                  <div className="flex gap-3 text-xs font-semibold">
                    <Link to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`} className="text-brand-700 hover:text-brand-800">{t('results.shared2.uploadMoreRecords')}</Link>
                    <button
                      type="button"
                      disabled={medicalReviewSaving}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        void persistPlaintiffMedicalReview({ status: 'skipped' })
                      }}
                      className="text-slate-500 hover:text-slate-700 disabled:opacity-60"
                    >
                      {t('results.shared.iolLater')}
                    </button>
                  </div>
                  {medicalReviewError && (
                    <p className="max-w-xs text-right text-xs font-medium text-red-600" role="alert">{medicalReviewError}</p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5 shadow-sm">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white"><Upload className="h-5 w-5" aria-hidden /></span>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">{t('results.medical.whatToDoNow')}</p>
                    <p className="mt-0.5 font-display text-base font-bold text-slate-900">{t('results.medical.startAddingTitle')}</p>
                    <p className="mt-1 text-sm text-slate-600">{t('results.medical.startAddingDesc')}</p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col gap-2 sm:items-end">
                  <Link to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                    <Upload className="h-4 w-4" aria-hidden /> {t('results.shared2.uploadRecordsBills')}
                  </Link>
                  <div className="flex gap-3 text-xs font-semibold">
                    <button type="button" onClick={() => { const el = document.getElementById('medical-estimates') as HTMLDetailsElement | null; if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }} className="text-brand-700 hover:text-brand-800">{t('results.medical.enterEstimates')}</button>
                    <button type="button" onClick={() => persistPlaintiffMedicalReview({ status: 'skipped' })} className="text-slate-500 hover:text-slate-700">{t('results.shared.iolLater')}</button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Four metric cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {/* Treatment strength */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.medical.treatmentStrength')}</p>
              <div className="relative mx-auto mt-2 h-20 w-20">
                <svg viewBox="0 0 36 36" className="h-20 w-20 -rotate-90">
                  <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#e2e8f0" strokeWidth="3.4" />
                  <circle cx="18" cy="18" r="15.9155" fill="none" stroke="#10b981" strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${medTreatmentStrengthPct} ${100 - medTreatmentStrengthPct}`} />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center"><span className="font-display text-xl font-bold text-slate-900">{medTreatmentStrengthPct}%</span></div>
              </div>
              <p className="mt-1 text-xs font-semibold text-emerald-600">{medTreatmentStrengthLabel}</p>
              <p className="mt-0.5 text-[10px] leading-4 text-slate-400">{t('results.medical.treatmentStrengthSub')}</p>
              <InfoDisclosure
                caption={t('results.medical.treatmentStrengthTipCaption')}
                detail={t('results.medical.treatmentStrengthTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
            </div>
            {/* Injury severity (semicircle) */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.medical.injurySeverity')}</p>
              <div className="relative mx-auto mt-2 h-12 w-24 overflow-hidden">
                <svg viewBox="0 0 36 18" className="h-12 w-24">
                  <path d="M2 18 A16 16 0 0 1 34 18" fill="none" stroke="#e2e8f0" strokeWidth="3.4" strokeLinecap="round" />
                  <path d="M2 18 A16 16 0 0 1 34 18" fill="none" stroke="#f59e0b" strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${(medSeverityPct / 100) * 50.26} 50.26`} />
                </svg>
              </div>
              <p className="text-xs font-semibold text-amber-600">{severitySnapshotLabel}</p>
              <p className="mt-0.5 text-[10px] leading-4 text-slate-400">
                {t('results.medical.severityScore')} {hasSeverityScore ? `${medSeverityPct} / 100` : '\u2014'}
              </p>
              <InfoDisclosure
                caption={t('results.medical.injurySeverityTipCaption')}
                detail={t('results.medical.injurySeverityTipInfo')}
                moreLabel={t('results.chrome.moreInfo')}
                compact
              />
            </div>
            {/* Case readiness */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.readiness.title')}</p>
              <p className="mt-3 font-display text-2xl font-bold text-emerald-600">{caseReadinessLabel}</p>
              <p className="mt-1 text-xs font-semibold text-slate-500">
                {caseReadinessComplete}/{caseReadinessTotal} {t('results.readiness.itemsComplete')}
              </p>
              <p className="mt-0.5 text-[10px] leading-4 text-slate-400">{t('results.readiness.helper')}</p>
            </div>
            {/* Treatment length */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.medical.treatmentLength')}</p>
              <Calendar className="mx-auto mt-2 h-7 w-7 text-brand-500" aria-hidden />
              <p className="mt-2 font-display text-2xl font-bold text-slate-900">{medTreatmentLengthDays} {t('results.medical.days')}</p>
              <p className="mt-0.5 text-[10px] leading-4 text-slate-400">{t('results.medical.fromFirstToRecent')}</p>
            </div>
          </div>

          {/* Main two-column grid */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Left: AI summary + timeline (2 cols) */}
            <div className="space-y-4 lg:col-span-2">
              <div className="rounded-2xl border border-brand-100 bg-brand-50/40 p-5 shadow-sm">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><BarChart3 className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.medical.aiMedSummary')}</p>
                <p className="mt-2 text-sm leading-relaxed text-slate-700">{medAiSummary}</p>
                <p className="mt-2 text-sm leading-relaxed text-slate-700">{t('results.medical.aiMedExtra')}</p>
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-brand-200 bg-white px-3 py-2.5 text-xs text-slate-600">
                  <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" aria-hidden />
                  <span><span className="font-semibold text-slate-700">{t('results.medical.tip')}</span> {t('results.medical.tipBody')}</span>
                </div>
              </div>

              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t('results.medical.yourTimeline')}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{t('results.medical.yourTimelineSub')}</p>
                  </div>
                  <Link to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Upload className="h-3.5 w-3.5" aria-hidden /> {t('results.medical.addMissingVisit')}
                  </Link>
                </div>
                {medTimelineRows.length > 0 ? (
                  <ol className="mt-4 space-y-0">
                    {medTimelineRows.map((row, i) => (
                      <li key={row.id} className="relative flex gap-4 pb-5 last:pb-0">
                        <div className="flex flex-col items-center">
                          <span className={`mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${row.ongoing ? 'bg-brand-100 text-brand-700' : 'bg-emerald-100 text-emerald-700'}`}>
                            <span className="h-2 w-2 rounded-full bg-current" />
                          </span>
                          {i < medTimelineRows.length - 1 && <span className="mt-1 w-px flex-1 bg-slate-200" aria-hidden />}
                        </div>
                        <div className="min-w-0 flex-1 pt-0.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{row.dateLabel}</p>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-semibold text-slate-900">{row.title}</p>
                            <span className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-semibold ${row.ongoing ? 'bg-brand-50 text-brand-700' : 'bg-emerald-50 text-emerald-700'}`}>{row.dayLabel}</span>
                          </div>
                          {row.detail && <p className="mt-0.5 text-xs leading-snug text-slate-600">{row.detail}</p>}
                          {row.amount != null && <p className="mt-0.5 text-xs font-semibold text-slate-700">{formatCurrency(row.amount)}</p>}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{t('results.medical.noEvents')}</p>
                )}
                {medTreatmentLengthDays > 0 && (
                  <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-center text-xs font-medium text-slate-600">{t('results.medical.totalDurationA')}{medTreatmentLengthDays} {t('results.medical.totalDurationB')}</p>
                )}
              </div>
            </div>

            {/* Right column */}
            <div className="space-y-4">
              {/* Missing evidence impact */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="text-sm font-semibold text-slate-900">{t('results.medical.missingEvidenceImpact')}</p>
                <div className="mt-3 space-y-2">
                  {medMissingEvidence.length > 0 ? medMissingEvidence.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex items-center gap-2 text-slate-700"><FileText className="h-4 w-4 shrink-0 text-slate-400" /> {row.label}</span>
                      <span className="flex items-center gap-2"><span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600">{t('results.shared2.missing')}</span><span className="font-semibold text-emerald-600">{row.impact}</span></span>
                    </div>
                  )) : (
                    <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle className="h-4 w-4" /> {t('results.medical.allKeyOnFile')}</p>
                  )}
                </div>
              </div>

              {/* Confidence if added */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="text-sm font-semibold text-slate-900">{t('results.medical.confidenceIfAdded')}</p>
                <div className="mt-4 flex items-end justify-between gap-1">
                  {medConfidenceSteps.map((step, i) => (
                    <div key={step.label} className="flex flex-1 flex-col items-center text-center">
                      <span className="font-display text-sm font-bold text-slate-900">{step.pct}%</span>
                      <span className={`mt-1 h-2.5 w-2.5 rounded-full ${i === 0 ? 'bg-brand-500' : 'bg-emerald-400'}`} />
                      <span className="mt-1 text-[9px] leading-3 text-slate-400">{step.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Known economic damages */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="text-sm font-semibold text-slate-900">{t('results.medical.knownEconomic')}</p>
                <div className="mt-3 divide-y divide-slate-100 text-sm">
                  {medEconomicRows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between py-2">
                      <span className="text-slate-600">{row.label}</span>
                      <span className="font-semibold text-slate-900">{formatCurrency(Number(row.value) || 0)}</span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between py-2">
                    <span className="font-semibold text-slate-700">{t('results.medical.totalEconomic')}</span>
                    <span className="font-display text-base font-bold text-emerald-600">{formatCurrency(medEconomicTotal)}</span>
                  </div>
                </div>
                <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">{t('results.medical.estimatesUpdate')}</p>
              </div>

              {/* Future treatment indicators */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="text-sm font-semibold text-slate-900">{t('results.medical.futureIndicators')}</p>
                <div className="mt-3 space-y-2 text-sm">
                  {medFutureIndicators.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-slate-700">
                        {row.status === 'yes'
                          ? <CheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
                          : <HelpCircle className="h-4 w-4 shrink-0 text-slate-300" />}
                        {row.label}
                      </span>
                      {row.status !== 'yes' && (
                        <span className={`shrink-0 text-[11px] font-semibold ${row.status === 'unknown' ? 'text-slate-400' : 'text-amber-600'}`}>{row.status === 'unknown' ? t('results.medical.unknown') : t('results.medical.notConfirmed')}</span>
                      )}
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex items-center justify-between rounded-xl border border-amber-100 bg-amber-50/60 px-3 py-2">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t('results.medical.futureRisk')}</p>
                    <p className="font-display text-base font-bold text-amber-600">{medFutureRiskWord}</p>
                  </div>
                  <p className="max-w-[8rem] text-right text-[10px] leading-3 text-slate-500">{t('results.medical.futureRiskSub')}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Required + helpful evidence */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-rose-100 bg-rose-50/30 p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-rose-700"><AlertTriangle className="h-4 w-4" aria-hidden /> {t('results.medical.requiredToMax')}</p>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {medRequiredEvidence.map((item) => {
                  const Icon = item.icon
                  return (
                    <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-3 text-center shadow-sm">
                      <Icon className="mx-auto h-5 w-5 text-rose-500" aria-hidden />
                      <p className="mt-2 text-xs font-semibold text-slate-900">{item.title}</p>
                      <p className="mt-0.5 text-[10px] leading-3 text-slate-500">{item.desc}</p>
                      <span className={`mt-2 inline-block rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${item.present ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>{item.present ? t('results.shared2.onFile') : t('results.shared2.missing')}</span>
                    </div>
                  )
                })}
              </div>
            </div>
            <div className="rounded-2xl border border-brand-100 bg-brand-50/30 p-5 shadow-sm">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-brand-700"><ShieldCheck className="h-4 w-4" aria-hidden /> {t('results.medical.helpfulSupporting')}</p>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {medHelpfulEvidence.map((item) => {
                  const Icon = item.icon
                  return (
                    <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-3 text-center shadow-sm">
                      <Icon className="mx-auto h-5 w-5 text-brand-500" aria-hidden />
                      <p className="mt-2 text-xs font-semibold text-slate-900">{item.title}</p>
                      <p className="mt-0.5 text-[10px] leading-3 text-slate-500">{item.desc}</p>
                      <span className="mt-2 inline-block rounded-md bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-600">{t('results.shared.optional')}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          {/* Footer: next best action + support */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Upload className="h-4 w-4 text-emerald-600" aria-hidden /> {t('results.medical.nextBestAction')}</p>
              <p className="mt-1 text-sm text-slate-600">{t('results.medical.nextBestActionDesc')}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                  <Upload className="h-4 w-4" aria-hidden /> {t('results.shared2.uploadRecordsBills')}
                </Link>
                <button type="button" onClick={() => persistPlaintiffMedicalReview({ status: 'skipped' })} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  {t('results.shared.iolLater')}
                </button>
              </div>
            </div>
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm font-semibold text-slate-900">{t('results.medical.haveQuestions')}</p>
              <p className="mt-1 text-sm text-slate-600">{t('results.medical.haveQuestionsDesc')}</p>
              <Link to="/help" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:text-brand-800">{t('results.medical.contactSupport')} <ChevronRight className="h-3.5 w-3.5" /></Link>
            </div>
          </div>

          <p className="flex items-center justify-center gap-1.5 text-center text-xs text-slate-400"><Lock className="h-3.5 w-3.5" aria-hidden /> {t('results.medical.privacyFooter')}</p>

          {/* Edit / correct workflow (preserves review + estimate functionality) */}
          <details id="medical-estimates" className="group scroll-mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm">
            <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-sm font-semibold text-slate-900">
              <span className="flex items-center gap-2"><Pencil className="h-4 w-4 text-slate-400" aria-hidden /> {t('results.medical.reviewCorrect')}</span>
              <ChevronDown className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="border-t border-slate-100 px-5 py-4">
              {extractedWageLossTotal > 0 && (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <p className="font-semibold">{t('results.medical.lostWagesSeparate')} {formatCurrency(extractedWageLossTotal)}</p>
                  <p className="mt-1 text-xs leading-relaxed">
                    {t('results.medical.lostWagesNote')}
                  </p>
                </div>
              )}
              <div className="mb-4 rounded-2xl border border-slate-200 bg-white px-5 py-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t('results.medical.noDocsYet')}</p>
                    <p className="mt-1 text-sm text-slate-600">
                      {t('results.medical.noDocsYetDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveDamageEstimates}
                    disabled={damageEstimateSaving || isSharedReadOnly}
                    className="inline-flex shrink-0 items-center justify-center rounded-lg bg-brand-700 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {damageEstimateSaving ? t('results.medical.saving') : t('results.medical.saveEstimates')}
                  </button>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {[
                    ['medicalBillsEstimate', t('results.medical.estMedicalBills')],
                    ['lostWagesEstimate', t('results.medical.estLostWages')],
                    ['outOfPocketEstimate', t('results.medical.outOfPocket')],
                    ['propertyDamageEstimate', t('results.medical.propertyDamage')],
                    ['futureTreatmentEstimate', t('results.medical.futureTreatment')],
                  ].map(([key, label]) => (
                    <label key={key} className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                      {label}
                      <div className="relative mt-1">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-400">$</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={damageEstimateForm[key as keyof typeof damageEstimateForm]}
                          onChange={(e) => {
                            // Dollar amounts are whole numbers only — strip letters, symbols,
                            // and the number-input escapes (e/+/-/.) that slipped through (CP-368).
                            const digitsOnly = e.target.value.replace(/[^0-9]/g, '')
                            setDamageEstimateForm((current) => ({ ...current, [key]: digitsOnly }))
                          }}
                          disabled={isSharedReadOnly}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 pl-7 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:cursor-not-allowed disabled:bg-slate-50"
                          placeholder="0"
                        />
                      </div>
                    </label>
                  ))}
                </div>
                <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {t('results.medical.notesAbout')}
                  <textarea
                    value={damageEstimateForm.notes}
                    onChange={(e) => setDamageEstimateForm((current) => ({ ...current, notes: e.target.value }))}
                    rows={2}
                    disabled={isSharedReadOnly}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:cursor-not-allowed disabled:bg-slate-50"
                    placeholder={t('results.medical.notesPlaceholder')}
                  />
                </label>
                {damageEstimateStatus && (
                  <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{damageEstimateStatus}</p>
                )}
              </div>
              <PlaintiffMedicalChronology
                review={displayedPlaintiffMedicalReview}
                saving={medicalReviewSaving}
                statusMessage={medicalReviewStatus}
                errorMessage={medicalReviewError}
                onEditChange={handleMedicalReviewEditChange}
                onSaveDraft={() => persistPlaintiffMedicalReview({ status: 'pending' })}
                onConfirm={() => persistPlaintiffMedicalReview({ status: 'confirmed' })}
                onSkip={() => persistPlaintiffMedicalReview({ status: 'skipped' })}
                readOnly={isSharedReadOnly}
              />
            </div>
          </details>
        </div>
        )}

        {activeResultsTab === 'documents' && (
        <section className="mb-8 space-y-5" aria-label={t('results.aria.documents')}>
          {/* Header + headline metrics */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="max-w-md">
                <h2 className="font-display text-2xl font-bold tracking-tight text-slate-950">{t('results.headings.strengthenYourCase')}</h2>
                <p className="mt-2 text-sm text-slate-600">{t('results.documents.subtitle')}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.readiness.title')}</p>
                  <p className="mt-2 text-2xl font-bold text-slate-900">{caseReadinessLabel}</p>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${caseReadinessPercent}%` }} /></div>
                  <p className="mt-1.5 text-xs font-medium text-slate-500">
                    {caseReadinessComplete}/{caseReadinessTotal} {t('results.readiness.itemsComplete')}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.documents.settlementConfidence')}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="relative inline-flex h-14 w-14 shrink-0 items-center justify-center">
                      <svg className="absolute h-14 w-14 -rotate-90 text-slate-200" viewBox="0 0 36 36" aria-hidden>
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="3.6" />
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" className="text-blue-600" strokeWidth="3.6" strokeDasharray={`${estimateConfidenceScore} ${100 - estimateConfidenceScore}`} strokeLinecap="round" />
                      </svg>
                      <span className="relative text-sm font-bold text-slate-900 tabular-nums">{estimateConfidenceScore}%</span>
                    </div>
                    <p className="text-xs font-medium text-blue-600">{estimateConfidenceScore >= 70 ? t('results.documents.strong') : t('results.documents.canImprove')}</p>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.documents.attorneyInterest')}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="relative inline-flex h-14 w-14 shrink-0 items-center justify-center">
                      <svg className="absolute h-14 w-14 -rotate-90 text-slate-200" viewBox="0 0 36 36" aria-hidden>
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="3.6" />
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" className="text-indigo-600" strokeWidth="3.6" strokeDasharray={`${caseReadinessPercent} ${100 - caseReadinessPercent}`} strokeLinecap="round" />
                      </svg>
                      <span className="relative text-xs font-bold text-slate-900">{caseReadinessComplete}/{caseReadinessTotal}</span>
                    </div>
                    <p className="text-xs font-medium text-indigo-600">{caseReadinessLabel}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Missing documents + progress/unlocks */}
          <div className="grid gap-5 lg:grid-cols-3">
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
              <p className="font-display text-base font-semibold text-slate-900">{t('results.documents.mostImportantMissing')}</p>
              <p className="mt-0.5 text-xs text-slate-500">{t('results.documents.biggestImpact')}</p>
              {missingDocItems.length > 0 ? (
                <div className="mt-4 space-y-3">
                  {missingDocItems.slice(0, 4).map((item: any, idx: number) => {
                    const action = getMissingDocAction(t, item, assessment?.id)
                    const l = String(item?.label ?? '').toLowerCase()
                    const DocIcon = l.includes('police') || l.includes('incident report') ? Shield : l.includes('photo') ? Camera : l.includes('bill') ? DollarSign : (l.includes('wage') || l.includes('employ')) ? Briefcase : FileText
                    const files = l.includes('photo') ? 'JPG, PNG' : 'PDF, JPG, PNG'
                    const meta = item?.priority === 'high'
                      ? { tier: t('results.documents.veryHigh'), conf: '+12%', value: '+$5,000 – $20,000', tierText: 'text-rose-600', iconBg: 'bg-rose-50 text-rose-500' }
                      : item?.priority === 'medium'
                        ? { tier: t('results.documents.high'), conf: '+8%', value: '+$2,000 – $8,000', tierText: 'text-amber-600', iconBg: 'bg-amber-50 text-amber-500' }
                        : { tier: t('results.documents.medium'), conf: '+5%', value: '+$2,000 – $4,000', tierText: 'text-amber-500', iconBg: 'bg-amber-50 text-amber-500' }
                    return (
                      <div key={item.key ?? item.label} className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 sm:flex-row sm:items-center">
                        <div className={`flex w-16 shrink-0 flex-col items-center justify-center gap-1 rounded-lg py-2 ${meta.iconBg}`}>
                          <DocIcon className="h-5 w-5" aria-hidden />
                          <span className={`text-[8px] font-bold uppercase tracking-wide ${meta.tierText}`}>{meta.tier}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-slate-900"><span className="text-slate-400">{idx + 1}. </span>{item?.label?.trim() ? item.label : t('results.shared.missingDocument')}</p>
                          <p className="mt-0.5 text-xs text-slate-500">{item?.priority === 'high' ? t('results.documents.criticalDesc') : t('results.documents.strengthensDesc')}</p>
                        </div>
                        <div className="shrink-0 sm:text-right">
                          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t('results.documents.potentialImpact')}</p>
                          <p className="text-sm font-bold text-emerald-600">{meta.conf} <span className="font-medium text-slate-500">{t('results.documents.confidence')}</span></p>
                          <p className="text-xs font-medium text-slate-600">{meta.value} <span className="text-slate-400">{t('results.documents.estValue')}</span></p>
                        </div>
                        <Link to={action.to} className="inline-flex w-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-600 sm:w-44">
                          <Upload className="h-3.5 w-3.5" aria-hidden />
                          {t('results.shared.upload')}
                          <span className="ml-1 text-[10px] font-normal text-amber-100">{files}</span>
                        </Link>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-800">
                  {t('results.documents.noGaps')}
                </div>
              )}
            </div>

            <div className="space-y-5">
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.documents.yourProgress')}</p>
                <p className="mt-0.5 text-xs text-slate-500">{t('results.documents.yourProgressSub')}</p>
                <div className="mt-4 space-y-4">
                  {[
                    { label: t('results.documents.attorneyReviewReadiness'), pct: attorneyInterestPercent, sub: t('results.documents.attorneyReviewReadinessSub'), color: 'bg-indigo-500' },
                    { label: t('results.documents.demandReadiness'), pct: evidenceCompletionPercent, sub: t('results.documents.demandReadinessSub'), color: 'bg-violet-500' },
                    { label: t('results.documents.settlementConfidence'), pct: estimateConfidenceScore, sub: t('results.documents.settlementConfidenceSub'), color: 'bg-blue-500' },
                  ].map((row) => (
                    <div key={row.label}>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">{row.label}</span>
                        <span className="font-bold text-slate-900 tabular-nums">{row.pct}%</span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"><div className={`h-full rounded-full ${row.color}`} style={{ width: `${row.pct}%` }} /></div>
                      <p className="mt-1 text-[11px] text-slate-400">{row.sub}</p>
                    </div>
                  ))}
                </div>
              </div>
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.documents.unlocksTitle')}</p>
                <p className="mt-0.5 text-xs text-slate-500">{t('results.documents.unlocksSub')}</p>
                <div className="mt-4 space-y-3">
                  {[
                    { Icon: Activity, title: t('results.documents.uMedicalTimeline'), sub: t('results.documents.uMedicalTimelineSub') },
                    { Icon: Stethoscope, title: t('results.documents.uTreatmentAnalysis'), sub: t('results.documents.uTreatmentAnalysisSub') },
                    { Icon: FileText, title: t('results.documents.uDemandPackage'), sub: t('results.documents.uDemandPackageSub') },
                    { Icon: Scale, title: t('results.documents.uSettlementAnalysis'), sub: t('results.documents.uSettlementAnalysisSub') },
                    { Icon: User, title: t('results.documents.uAttorneyMatches'), sub: t('results.documents.uAttorneyMatchesSub') },
                  ].map((u) => (
                    <div key={u.title} className="flex items-center gap-3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600"><u.Icon className="h-4 w-4" aria-hidden /></span>
                      <div>
                        <p className="text-xs font-semibold text-slate-800">{u.title}</p>
                        <p className="text-[11px] text-slate-400">{u.sub}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Impact of uploading */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="font-display text-base font-semibold text-slate-900">{t('results.documents.seeImpact')}</p>
            <p className="mt-0.5 text-xs text-slate-500">{t('results.documents.seeImpactSub')}</p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    <th className="pb-2 pr-4 font-semibold">{t('results.documents.currentWithHave')}</th>
                    <th className="pb-2 pr-4 font-semibold">{t('results.documents.withKeyDocs')}</th>
                    <th className="pb-2 font-semibold">{t('results.documents.potentialImprovement')}</th>
                  </tr>
                </thead>
                {/* Rows here may only project how complete the file becomes. Projecting
                    case viability or whether an attorney will take the case states an
                    outcome to a consumer, which this table must not do. */}
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2 pr-4"><span className="text-slate-500">{t('results.documents.settlementConfidence')}</span> <span className="font-semibold text-slate-900">{estimateConfidenceScore}%</span></td>
                    <td className="py-2 pr-4 font-semibold text-slate-900">{Math.min(98, estimateConfidenceScore + 18)}%</td>
                    <td className="py-2 font-semibold text-emerald-600">+{Math.min(98, estimateConfidenceScore + 18) - estimateConfidenceScore}%</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {treatmentGapItems.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-4 text-sm text-amber-800">
              {t('results.documents.treatmentGapA')} {treatmentGapItems?.[0]?.gapDays ?? t('results.documents.gapUnknown')} {t('results.documents.treatmentGapDays')} {treatmentGapItems?.[0]?.startDate ? new Date(treatmentGapItems[0].startDate).toLocaleDateString() : t('results.documents.gapUnknownStart')} {t('results.documents.treatmentGapAnd')} {treatmentGapItems?.[0]?.endDate ? new Date(treatmentGapItems[0].endDate).toLocaleDateString() : t('results.documents.gapUnknownEnd')}.
            </div>
          )}

          {medicalDocumentFiles.length > 0 && (
            <div className="mt-5 rounded-xl border border-slate-200 bg-white px-4 py-4">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t('results.documents.docExtraction')}</p>
                  <p className="text-xs text-slate-600">{t('results.documents.docExtractionSub')}</p>
                </div>
                <Link
                  to={assessment?.id ? `/intake2?assessment=${encodeURIComponent(assessment.id)}&step=evidence` : '/intake2?step=evidence'}
                  className="text-xs font-semibold text-brand-700 hover:text-brand-900"
                >
                  {t('results.documents.manageUploads')}
                </Link>
              </div>
              <div className="mt-4 rounded-xl border border-brand-100 bg-brand-50 px-4 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-700">{t('results.documents.extractedBillTotal')}</p>
                    <p className="mt-1 text-2xl font-bold text-brand-950">
                      {extractedBillTotal > 0 ? formatCurrency(extractedBillTotal) : t('results.documents.noBillTotal')}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-brand-900/80">
                      {extractedBillTotal > 0
                        ? t('results.documents.billTotalNote')
                        : t('results.documents.billTotalEmpty')}
                    </p>
                  </div>
                  <Link
                    to={`/intake2?assessment=${encodeURIComponent(resolvedAssessmentId || assessment?.id || '')}&step=evidence`}
                    className="inline-flex shrink-0 items-center justify-center rounded-lg bg-white px-3 py-2 text-sm font-semibold text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50"
                  >
                    {t('results.documents.addUpdateBills')}
                  </Link>
                </div>
                {extractedBillItems.length > 0 && (
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {extractedBillItems.slice(0, 4).map((item) => (
                      <div key={item.id} className="rounded-lg bg-white/80 px-3 py-2 text-xs text-brand-900 ring-1 ring-brand-100">
                        <p className="truncate font-medium">{item.name}</p>
                        <p className="mt-0.5 font-semibold">{formatCurrency(item.totalAmount)}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {extractedWageLossTotal > 0 && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <p className="font-semibold">{t('results.medical.lostWagesSeparate')} {formatCurrency(extractedWageLossTotal)}</p>
                  <p className="mt-1 text-xs leading-relaxed">
                    {t('results.documents.wageLossNote2')}
                  </p>
                </div>
              )}
              <div className="mt-3 grid gap-2">
                {medicalDocumentFiles.slice(0, 4).map((file) => {
                  const extracted = file.extractedData?.[0]
                  const timelineCount = parseJsonArrayValue(extracted?.timeline).length
                  const datesCount = parseJsonArrayValue(extracted?.dates).length
                  return (
                    <div key={file.id || file.originalName} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                        <span className="font-medium text-slate-900">{file.originalName || t('results.documents.medicalDocument')}</span>
                        <span className="font-semibold text-brand-700">{getDocumentProcessingLabel(t, file)}</span>
                      </div>
                      {(timelineCount > 0 || datesCount > 0 || extracted?.totalAmount) && (
                        <p className="mt-1 text-slate-500">
                          {[
                            timelineCount > 0 ? `${timelineCount} ${timelineCount === 1 ? t('results.documents.timelineItem') : t('results.documents.timelineItems')}` : null,
                            datesCount > 0 ? `${datesCount} ${datesCount === 1 ? t('results.documents.dateOne') : t('results.documents.dateMany')}` : null,
                            extracted?.totalAmount ? `$${Number(extracted.totalAmount).toLocaleString()} ${t('results.documents.found')}` : null,
                          ].filter(Boolean).join(' • ')}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Demand package status */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Briefcase className="h-5 w-5" aria-hidden /></span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t('results.documents.demandStatus')}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{t('results.documents.demandStatusSub')}</p>
                </div>
              </div>
              <div className="text-center">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t('results.documents.overallCompletion')}</p>
                <p className="text-2xl font-bold text-slate-900 tabular-nums">{evidenceCompletionPercent}%</p>
                <p className="text-[11px] text-slate-400">{evidenceCompletionChecklist.filter(c => c.done).length} {t('results.documents.keyItemsUploadedA')} {evidenceCompletionChecklist.length} {t('results.documents.keyItemsUploadedB')}</p>
              </div>
              {missingDocItems.length > 0 ? (
                <div className="text-xs">
                  <p className="font-semibold text-slate-600">{t('results.documents.neededToUnlock')}</p>
                  <ul className="mt-1 space-y-0.5">
                    {missingDocItems.slice(0, 3).map((item: any) => (
                      <li key={item.key ?? item.label} className="flex items-center gap-1.5 text-slate-500"><span className="text-rose-400">✕</span>{item?.label}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-xs font-medium text-emerald-600">{t('results.documents.allKeyUploaded')}</p>
              )}
              {/* The builder works without these documents, so the button never looks locked. */}
              <Link to={`/demand/${assessment.id}`} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700">
                <FileText className="h-4 w-4" aria-hidden />
                {t('results.documents.buildDemand')}
              </Link>
            </div>
          </div>

          {/* Get help */}
          <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><ShieldCheck className="h-5 w-5" aria-hidden /></span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t('results.documents.needHelpDocs')}</p>
                  <p className="text-xs text-slate-500">{t('results.documents.needHelpDocsSub')}</p>
                </div>
              </div>
              <Link to="/help" className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                <HelpCircle className="h-4 w-4" aria-hidden />
                {t('results.documents.getHelp')}
              </Link>
            </div>
          </div>
        </section>
        )}

        {activeResultsTab === 'value' && (
        <section className="surface-panel mb-10 px-5 py-5" aria-label={t('results.aria.value')}>
        <div className="mt-1 mb-8">
          <PlaintiffCaseCommandCenter summary={displayedCommandCenter} />
        </div>

        <div className="rounded-xl border-l-4 border-l-brand-600 border border-slate-200 bg-slate-50/60 p-6 sm:p-8 mb-10 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500 mb-2">{t('results.value.modeledRange')}</p>
          <p className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight mb-1">
            {displaySettlementRangeText}
          </p>
          {coverageNote && (
            <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">
              {coverageNote}
            </p>
          )}
          <div className="mb-4">
            <p className="text-sm text-gray-700">
              <span className="font-semibold">{consumerEstimateLabel}</span>
              <span className="text-gray-500"> · {t('results.value.estConfidence')} {estimateConfidenceScore}/100</span>
            </p>
            {estimateConfidenceReasons.length > 0 && (
              <ul className="mt-2 text-xs text-gray-500 space-y-0.5">
                {estimateConfidenceReasons.map((reason) => (
                  <li key={reason}>• {reason}</li>
                ))}
              </ul>
            )}
            {evidenceLevelConfidence.confidence !== 'Very high' && (
              <>
                <p className="text-xs text-gray-400 mt-2">
                  {t('results.uploadHint')}
                </p>
                <div className="mt-2 text-xs text-gray-500 border-t border-gray-200 pt-2">
                  <p className="font-medium text-gray-600 mb-1">{t('results.evidenceLevel')}</p>
                  <table className="w-full">
                    <tbody>
                      <tr><td className="py-0.5">{t('results.noDocuments')}</td><td className="py-0.5 text-right">{t('results.low')}</td></tr>
                      <tr><td className="py-0.5">{t('results.medicalBills')}</td><td className="py-0.5 text-right">{t('results.medium')}</td></tr>
                      <tr><td className="py-0.5">{t('results.medicalRecords')}</td><td className="py-0.5 text-right">{t('results.high')}</td></tr>
                      <tr><td className="py-0.5">{t('results.policeAndRecords')}</td><td className="py-0.5 text-right">{t('results.veryHigh')}</td></tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
          <div className="space-y-3">
            <div>
              <p className="text-sm text-gray-500">{t('results.value.likelyTimeline')}</p>
              <p className="text-lg font-semibold text-gray-900">{estimatedTimeline}</p>
            </div>
            <div>
              <p className="text-sm text-gray-500">{t('results.value.recommendedNext')}</p>
              <p className="text-lg font-semibold text-brand-600">{t('results.value.seeIfAttorney')}</p>
            </div>
          </div>
          <p className="text-sm text-slate-600 mt-4 leading-relaxed">
            {t('results.value.settlementDisclaimer')}
          </p>
        </div>

        {missingEstimateInputs.length > 0 && (
          <div className="mb-8 rounded-2xl border border-amber-200 bg-amber-50/60 p-5">
            <p className="text-sm font-semibold text-amber-900">
              {t('results.value.preliminaryTitle')}
            </p>
            <p className="mt-1 text-sm text-amber-800 leading-relaxed">
              {t('results.value.preliminaryBody')}
            </p>
            <ul className="mt-3 space-y-2">
              {missingEstimateInputs.map((item) => (
                <li key={item.label} className="flex items-start gap-2 text-sm">
                  <span className="mt-1.5 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" />
                  <span>
                    <span className="font-medium text-amber-900">{item.label}</span>
                    <span className="text-amber-700"> — {item.helper}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-amber-700">
              {t('results.value.preliminaryHint')}
            </p>
          </div>
        )}

        <EstimateAccuracyStages
          hasEstimate={!!prediction}
          economicsEntered={economicsEnteredForStages}
          hasDocuments={hasSupportingDocuments}
          isVerified={medicalSpecialsVerified}
        />

        <CaseFileChecklist
          assessmentId={resolvedAssessmentId}
          hasInsurance={hasInsuranceDoc}
          hasMedicalBills={hasMedicalBills}
          hasMedicalRecords={hasMedicalRecords}
          hasPoliceReport={hasPoliceReport}
          hasWageLossProof={hasWageLossProof}
          hasInjuryPhotos={hasInjuryPhotos}
          onUploaded={handleEvidenceUploaded}
        />

        <div className="mb-8 grid gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-5 shadow-sm sm:p-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-indigo-700">{t('results.value.litigationPotential')}</p>
            <p className="mt-2 text-sm leading-relaxed text-indigo-900">
              {t('results.value.litigationPotentialBody')}
            </p>
            <p className="mt-3 text-xl font-bold tracking-tight text-indigo-950">{litigationExposureText}</p>
            {!isEarlyStageEstimate && (
              <p className="mt-3 text-xs leading-relaxed text-indigo-800">
                {t('results.value.litigationPotentialNote')}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.value.keyDrivers')}</p>
            <ul className="mt-3 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
              {valuationKeyDrivers.map((driver) => (
                <li key={driver} className="flex gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                  <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                  <span>{driver}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.value.caseSignals')}</p>
            <table className="mt-2 w-full text-sm">
              <tbody>
                {caseSignalRows.map((row) => (
                  <tr key={row.signal} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-4 font-medium text-slate-700">{row.signal}</td>
                    <td className="py-2 text-right font-semibold text-slate-950">{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 shadow-sm sm:p-6">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">{t('results.value.litigationReadiness')}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-950">{litigationReadinessScore}%</p>
            <p className="text-sm text-slate-600">{litigationReadinessStatus}</p>
            {litigationReadinessMissing.length > 0 && (
              <p className="mt-2 text-xs text-slate-600">
                {t('results.value.missingPrefix')} {litigationReadinessMissing.join(', ')}.
              </p>
            )}
          </div>
        </div>

        <details className="group mb-8 rounded-xl border border-slate-200 bg-white shadow-sm">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 text-sm font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
            <span>{t('results.value.howCalculated')}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-t border-slate-100 p-5 sm:p-6">
          <h3 className="text-lg font-semibold text-slate-950">{t('results.value.baseCaseTypeRange')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            {t('results.value.baseCaseTypeBody')}
          </p>

          <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <div className="rounded-xl border border-brand-100 bg-brand-50 px-4 py-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{t('results.value.yourSelectedType')}</p>
              <p className="mt-1 text-xl font-bold text-slate-950">{baseCaseTypeRange.label}</p>
              <p className="mt-2 text-2xl font-bold text-brand-800">{baseCaseTypeRange.range}</p>
              <p className="mt-2 text-sm leading-relaxed text-brand-950">{baseCaseTypeRange.floor}</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-4">
              <p className="text-sm font-semibold text-slate-950">{t('results.value.whyStartsThere')}</p>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">{baseCaseTypeRange.why}</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-700">
                {baseCaseTypeRange.examples.map((example) => (
                  <li key={example} className="flex gap-2">
                    <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                    <span>{example}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <p className="mt-4 text-xs leading-relaxed text-slate-500">
            {t('results.value.startingPointA')} {settlementRangeText}
            {' '}{t('results.value.startingPointB')}
          </p>

          <h3 className="mt-6 border-t border-slate-100 pt-6 text-lg font-semibold text-slate-950">{t('results.value.howBaselineAdjusted')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            {t('results.value.howBaselineBody')}
          </p>

          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-4">
            <p className="text-sm font-semibold text-slate-950">{t('results.value.settlementCalcModel')}</p>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {t('results.value.settlementCalcFormula')}
            </p>
            <div className="mt-3 grid gap-2 text-sm text-slate-700 sm:grid-cols-5">
              {[
                t('results.value.partInjury'),
                t('results.value.partCompression'),
                t('results.value.partLiability'),
                t('results.value.partEvidence'),
                t('results.value.partVenue'),
              ].map((part, index) => (
                <div key={part} className="rounded-lg border border-slate-200 bg-white px-3 py-3">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{t('results.value.step')} {index + 1}</p>
                  <p className="mt-1 font-semibold text-slate-950">{part}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              {t('results.value.settlementCalcNote')}
            </p>
          </div>

          <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-4">
            <p className="text-sm font-semibold text-indigo-950">{t('results.value.trialCalcModel')}</p>
            <p className="mt-2 text-xs leading-relaxed text-indigo-900">
              {t('results.value.trialCalcFormula')}
            </p>
          </div>

          <div className="mt-5 overflow-hidden rounded-xl border border-slate-200">
            <div className="grid grid-cols-3 bg-slate-100 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <span>{t('results.value.modifier')}</span>
              <span>{t('results.value.currentEffect')}</span>
              <span>{t('results.value.howItChanges')}</span>
            </div>
            {calculationModifierRows.map((row) => (
              <div key={row.label} className="grid grid-cols-3 gap-3 border-t border-slate-200 px-3 py-3 text-sm text-slate-700">
                <span>
                  <span className="block font-semibold text-slate-950">{row.label}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{row.range}</span>
                </span>
                <span className="font-medium text-slate-900">{row.effect}</span>
                <span>{row.explanation}</span>
              </div>
            ))}
          </div>

          <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950">
            {t('results.value.calcExample')}
          </div>
          </div>
        </details>

        <div className="mb-8 rounded-xl border border-indigo-200 bg-indigo-50 p-5 sm:p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-indigo-700">{t('results.value.selfHelpOption')}</p>
              <h3 className="mt-1 text-lg font-semibold text-slate-950">{t('results.value.prepareOwnDemand')}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                {t('results.value.prepareOwnBody')}
              </p>
              <div className="mt-3 rounded-lg bg-white/70 px-3 py-3 text-sm text-slate-700">
                <span className="font-semibold text-slate-950">{diySuitabilityLabel}:</span>{' '}
                {diyRiskFlags.length > 0
                  ? diyRiskFlags.slice(0, 2).join(' ')
                  : t('results.value.noDiyFlags')}
              </div>
            </div>
            <div className="flex shrink-0 flex-col gap-2">
              <Link to={`/demand/${assessment.id}`} className="btn-primary">
                {t('results.value.buildDemand')}
              </Link>
              <Link to={`/attorneys?assessmentId=${assessment.id}`} className="btn-outline">
                {t('results.value.compareAttorney')}
              </Link>
            </div>
          </div>
        </div>

        <div className="grid gap-5 mb-10">
          <div className="grid sm:grid-cols-2 gap-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm">
              <div className="flex items-center gap-2 mb-3">
                <BarChart3 className="h-5 w-5 text-brand-600 shrink-0" />
                <h3 className="text-base font-semibold text-slate-900 tracking-tight">{t('results.value.comparableBenchmarks')}</h3>
              </div>
              {settlementBenchmarks ? (
                <>
                  <p className="text-2xl font-bold text-gray-900">{formatCurrency(settlementBenchmarks.p50)}</p>
                  <p className="text-sm text-gray-600 mt-1">
                    {t('results.value.midpointA')} {formatClaimTypeLabel(assessment?.claimType, t)} {t('results.value.midpointB')} {venueState === 'CA' ? t('results.calc.california') : venueState}
                  </p>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
                    <div className="rounded-lg bg-gray-50 px-3 py-2">
                      <p className="text-gray-500">{t('results.value.pct25')}</p>
                      <p className="font-semibold text-gray-900">{formatCurrency(settlementBenchmarks.p25)}</p>
                    </div>
                    <div className="rounded-lg bg-gray-50 px-3 py-2">
                      <p className="text-gray-500">{t('results.value.pct75')}</p>
                      <p className="font-semibold text-gray-900">{formatCurrency(settlementBenchmarks.p75)}</p>
                    </div>
                    <div className="rounded-lg bg-gray-50 px-3 py-2">
                      <p className="text-gray-500">{t('results.value.sampleSize')}</p>
                      <p className="font-semibold text-gray-900">{settlementBenchmarks.count}</p>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-sm text-gray-600">
                  {t('results.value.notEnoughBenchmark')}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm">
              <div className="flex items-center gap-2 mb-3">
                <Calendar className="h-5 w-5 text-brand-600 shrink-0" />
                <h3 className="text-base font-semibold text-slate-900 tracking-tight">{t('results.value.expectedTimeline')}</h3>
              </div>
              <p className="text-2xl font-bold text-gray-900">{timelineEstimate.label}</p>
              <p className="text-sm text-gray-600 mt-1">
                {t('results.value.stage')} {timelineEstimate.stage} • {t('results.value.confidence')} {timelineEstimate.confidence}
              </p>
              <ul className="mt-3 space-y-2 text-sm text-gray-700">
                {timelineDrivers.slice(0, 3).map((driver) => (
                  <li key={driver} className="flex items-start gap-2">
                    <ChevronRight className="h-4 w-4 text-brand-500 shrink-0 mt-0.5" />
                    <span>{driver}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className={`${solStatusTone} border rounded-xl p-5 sm:p-6 shadow-sm`}>
            <div className="flex items-center gap-2 mb-2">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-semibold text-slate-900 tracking-tight">{t('results.value.statuteOfLimitations')}</h3>
            </div>
            <p className="font-medium">
              {solDeadline ? `${t('results.value.estFilingDeadlineA')} ${solDeadline}` : t('results.value.couldNotCalcDeadline')}
            </p>
            <p className="text-sm mt-1">
              {solDeadline ? `${t('results.value.timeRemainingA')} ${solRemaining}.` : t('results.value.addIncidentDate')}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm">
            <div className="flex items-center gap-2 mb-3">
              <ClipboardList className="h-5 w-5 text-brand-600 shrink-0" />
              <h3 className="text-base font-semibold text-slate-900 tracking-tight">{t('results.value.documentationReadiness')}</h3>
            </div>
            {missingDocItems.length > 0 ? (
              <div className="space-y-3">
                {missingDocItems.slice(0, 5).map((item: any) => (
                  <div key={item.key} className="flex items-start justify-between gap-3 rounded-lg bg-gray-50 px-3 py-3">
                    <div>
                      <p className="font-medium text-gray-900">{item?.label ?? t('results.value.missingItem')}</p>
                      <p className="text-sm text-gray-600">
                        {item.priority === 'high' ? t('results.value.highImpactDesc') : item.priority === 'medium' ? t('results.value.helpfulDesc') : t('results.value.usefulDesc')}
                      </p>
                    </div>
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                      item.priority === 'high'
                        ? 'bg-red-100 text-red-700'
                        : item.priority === 'medium'
                          ? 'bg-amber-100 text-amber-700'
                          : 'bg-slate-100 text-slate-700'
                    }`}>
                      {item.priority === 'high' ? t('results.shared.high') : item.priority === 'medium' ? t('results.shared.medium') : t('results.shared.low')}
                    </span>
                  </div>
                ))}
                {treatmentGapItems.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
                    {t('results.documents.treatmentGapA')} {treatmentGapItems?.[0]?.gapDays ?? t('results.documents.gapUnknown')} {t('results.documents.treatmentGapDays')} {treatmentGapItems?.[0]?.startDate ? new Date(treatmentGapItems[0].startDate).toLocaleDateString() : t('results.documents.gapUnknownStart')} {t('results.documents.treatmentGapAnd')} {treatmentGapItems?.[0]?.endDate ? new Date(treatmentGapItems[0].endDate).toLocaleDateString() : t('results.documents.gapUnknownEnd')}.
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg bg-emerald-50 px-3 py-3 text-sm text-emerald-800">
                {t('results.value.noGapsFromFile')}
              </div>
            )}
          </div>
        </div>
        </section>
        )}

        {activeResultsTab === 'attorney' && (
        <section className="mb-8 space-y-5" aria-label={t('results.aria.next')}>
          {/* Our role, stated once at the hand-off from answering questions to
              choosing an attorney — the point where a claimant is most likely to
              assume the platform is the law firm (T2). */}
          <div className="flex items-start gap-3 rounded-2xl border border-brand-200 bg-brand-50/70 px-4 py-3.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-700" aria-hidden />
            <div>
              <p className="text-sm font-semibold text-slate-900">{t('results.next.handoffTitle')}</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">{t('results.next.handoffBody')}</p>
            </div>
          </div>
          {/* Header + headline metrics */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="max-w-sm">
                <h2 className="font-display text-2xl font-bold tracking-tight text-slate-950">{t('results.headings.almostDone')}</h2>
                <p className="mt-2 text-sm text-slate-600">{t('results.next.caseLooksStrong')}</p>
              </div>
              <div className="grid grid-cols-2 items-stretch gap-3 lg:grid-cols-4">
                <div className="flex h-full flex-col rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3 text-center">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{t('results.readiness.title')}</p>
                  <p className="mt-1 text-2xl font-bold text-emerald-600">{caseReadinessLabel}</p>
                  <p className="text-[11px] text-slate-400">{caseReadinessComplete}/{caseReadinessTotal} {t('results.readiness.itemsComplete')}</p>
                  <div className="mt-auto flex h-8 items-center justify-center pt-2">
                    <div className="h-2 w-20 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${caseReadinessPercent}%` }} /></div>
                  </div>
                </div>
                <div className="flex h-full flex-col rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3 text-center">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{t('results.headings.estimatedSettlement')}</p>
                  {/* Two-column on phones, so a range like "$45,000 – $120,000"
                      cannot fit on one line — nowrap pushed it off screen (CP-378). */}
                  <p className="mt-1 text-base font-bold text-emerald-600 tabular-nums [overflow-wrap:anywhere]">{formatCurrency(settlementLow)} – {formatCurrency(settlementHigh)}</p>
                  <p className="text-[11px] text-slate-400">{t('results.next.rangeMostLikely')}</p>
                  <p className="mt-1 text-[11px] leading-4 text-slate-500">{t('results.chrome.notAGuarantee')}</p>
                  <div className="mt-auto flex h-8 items-center justify-center pt-2">
                    <div className="relative h-2 w-24 rounded-full bg-slate-200"><div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-500" /></div>
                  </div>
                </div>
                <div className="flex h-full flex-col rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3 text-center">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{t('results.headings.liabilityStrength')}</p>
                  <p className="mt-1 text-lg font-bold text-amber-500">{liabilityOutlook === 'strong' ? t('results.next.strong') : liabilityOutlook === 'moderate' ? t('results.next.moderate') : t('results.next.developing')}</p>
                  <p className="text-[11px] text-slate-400">{liabilityOutlook === 'strong' ? t('results.next.wellSupported') : t('results.next.roomToImprove')}</p>
                  <div className="mt-auto flex h-8 items-center justify-center pt-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-50 text-amber-500"><Scale className="h-4 w-4" aria-hidden /></span>
                  </div>
                </div>
                <div className="flex h-full flex-col rounded-xl border border-slate-100 bg-slate-50/70 px-4 py-3 text-center">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{t('results.next.reviewTime')}</p>
                  <p className="mt-1 text-lg font-bold text-blue-600">{t('results.next.oneDay')}</p>
                  <p className="text-[11px] text-slate-400">{t('results.next.averageResponse')}</p>
                  <div className="mt-auto flex h-8 items-center justify-center pt-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-50 text-blue-600"><Calendar className="h-4 w-4" aria-hidden /></span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            {/* Left column */}
            <div className="space-y-5 lg:col-span-2">
              {/* Attorney Review Readiness */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.headings.attorneyReviewReadiness')}</p>
                <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start">
                  <div className="flex shrink-0 flex-col items-center">
                    <div className="relative inline-flex h-28 w-28 items-center justify-center">
                      <svg className="absolute h-28 w-28 -rotate-90 text-slate-200" viewBox="0 0 36 36" aria-hidden>
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" strokeWidth="3" />
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="currentColor" className="text-emerald-500" strokeWidth="3" strokeDasharray={`${readinessDetails?.percent ?? 0} ${100 - (readinessDetails?.percent ?? 0)}`} strokeLinecap="round" />
                      </svg>
                      <div className="relative text-center">
                        <p className="text-2xl font-bold text-slate-900 tabular-nums">{readinessDetails?.percent ?? 0}%</p>
                        <p className="text-[10px] font-medium text-emerald-600">{caseReadinessPercent >= heuristics.readinessLabels.demandReadyMin ? t('results.next.strong') : caseReadinessPercent >= heuristics.readinessLabels.reviewReadyMin ? t('results.next.good') : t('results.next.building')}<br />{t('results.next.submission')}</p>
                      </div>
                    </div>
                  </div>
                  <div className="grid flex-1 gap-5 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-700">{t('results.next.whatWeHave')}</p>
                      <ul className="mt-2 space-y-1.5">
                        {evidenceCompletionChecklist.filter(c => c.done).slice(0, 5).map((c) => (
                          <li key={c.label} className="flex items-center gap-2 text-xs text-slate-600"><CheckCircle className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />{c.label}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-slate-700">{t('results.next.itemsStrengthen')}</p>
                      <ul className="mt-2 space-y-2">
                        {missingDocItems.slice(0, 3).map((item: any) => {
                          const action = getMissingDocAction(t, item, assessment?.id)
                          return (
                            <li key={item.key ?? item.label} className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-2 text-xs text-slate-600"><AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />{item?.label?.trim() ? item.label : t('results.shared.missingDocument')}</span>
                              <Link to={action.to} className="inline-flex shrink-0 items-center rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-50">{t('results.shared.upload')}</Link>
                            </li>
                          )
                        })}
                        {missingDocItems.length === 0 && (
                          <li className="flex items-center gap-2 text-xs text-emerald-600"><CheckCircle className="h-4 w-4 shrink-0" aria-hidden />{t('results.next.fileComplete')}</li>
                        )}
                      </ul>
                    </div>
                  </div>
                </div>
                {missingDocItems.length > 0 && (
                  <div className="mt-4 flex flex-col gap-2 rounded-xl border border-emerald-100 bg-emerald-50/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="flex items-center gap-2 text-xs text-emerald-800"><TrendingUp className="h-4 w-4 shrink-0" aria-hidden />{t('results.next.addingItems')}</p>
                    <Link to={assessment?.id ? `/intake2?assessment=${encodeURIComponent(assessment.id)}&step=evidence` : '/intake2?step=evidence'} className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-900">{t('results.next.seeMoreWays')} <ChevronRight className="h-3.5 w-3.5" /></Link>
                  </div>
                )}
              </div>

              {/* What happens next */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.next.whatHappensNext')}</p>
                <div className="mt-4 grid gap-4 sm:grid-cols-4">
                  {[
                    { Icon: FileText, title: t('results.next.step1Title'), sub: t('results.next.step1Sub') },
                    { Icon: User, title: t('results.next.step2Title'), sub: t('results.next.step2Sub') },
                    { Icon: HelpCircle, title: t('results.next.step3Title'), sub: t('results.next.step3Sub') },
                    { Icon: ShieldCheck, title: t('results.next.step4Title'), sub: t('results.next.step4Sub') },
                  ].map((s, i) => (
                    <div key={s.title} className="flex flex-col items-center text-center">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600"><s.Icon className="h-5 w-5" aria-hidden /></span>
                      <p className="mt-2 text-xs font-semibold text-slate-800"><span className="text-blue-600">{i + 1}.</span> {s.title}</p>
                      <p className="text-[11px] text-slate-400">{s.sub}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
                  <Shield className="h-4 w-4 shrink-0 text-blue-600" aria-hidden />
                  <span><span className="font-semibold">{t('results.next.freePrivate')}</span> {t('results.next.reviewNotHiring')}</span>
                </div>
              </div>

              {/* Increase your case value */}
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <p className="font-display text-base font-semibold text-slate-900">{t('results.headings.increaseValue')}</p>
                <p className="mt-0.5 text-xs text-slate-500">{t('results.next.increaseValueSub')}</p>
                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  {improveCaseValueItems.map((item) => (
                    <div key={item.label} className="rounded-xl border border-slate-200 p-3">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 text-violet-600"><Upload className="h-4 w-4" aria-hidden /></span>
                      <p className="mt-2 text-xs font-semibold text-slate-800">{item.label}</p>
                      <p className="text-xs text-slate-500">{item.boost}</p>
                      <Link to={assessment?.id ? `/intake2?assessment=${encodeURIComponent(assessment.id)}&step=evidence` : '/intake2?step=evidence'} className="mt-2 inline-flex items-center rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-50">{item.done ? t('results.next.added') : t('results.next.uploadNow')}</Link>
                    </div>
                  ))}
                </div>
                <Link to={assessment?.id ? `/intake2?assessment=${encodeURIComponent(assessment.id)}&step=evidence` : '/intake2?step=evidence'} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-900">{t('results.next.seeAllWays')} <ChevronRight className="h-3.5 w-3.5" /></Link>
              </div>
            </div>

            {/* Right column */}
            <div className="space-y-5">
              {/* Save your case — signed-out users create/sign in; signed-in users jump to their case */}
              {isLoggedIn ? (
                <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="flex items-center gap-1.5 font-display text-base font-semibold text-slate-900">{t('results.next.caseSaved')} <CheckCircle className="h-4 w-4 text-emerald-500" aria-hidden /></p>
                  <p className="mt-0.5 text-xs text-slate-500">{t('results.next.caseSavedSub')}</p>
                  <Link
                    to="/dashboard"
                    className="mt-4 block w-full rounded-lg bg-brand-700 px-6 py-3 text-center text-sm font-semibold text-white shadow-sm hover:bg-brand-800"
                  >
                    {t('results.next.goToDashboard')}
                  </Link>
                  {resolvedAssessmentId && (
                    <Link
                      to={`/dashboard?case=${resolvedAssessmentId}`}
                      className="mt-2 block w-full rounded-lg border border-brand-200 bg-white px-4 py-2.5 text-center text-sm font-semibold text-brand-700 hover:bg-brand-50"
                    >
                      {t('results.next.viewThisCase')}
                    </Link>
                  )}
                </div>
              ) : (
                <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="flex items-center gap-1.5 font-display text-base font-semibold text-slate-900">{t('results.next.saveYourCase')} <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden /></p>
                  <p className="mt-0.5 text-xs text-slate-500">{t('results.next.saveYourCaseSub')}</p>
                  <ul className="mt-3 space-y-1.5">
                    {[t('results.next.benefit1'), t('results.next.benefit2'), t('results.next.benefit3'), t('results.next.benefit4'), t('results.next.benefit5')].map((b) => (
                      <li key={b} className="flex items-center gap-2 text-xs text-slate-600"><CheckCircle className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />{b}</li>
                    ))}
                  </ul>
                  <Link
                    to={createAccountForReviewUrl}
                    onClick={handleGoCreateAccount}
                    className="mt-4 block w-full rounded-lg bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white shadow-sm hover:bg-brand-800"
                  >
                    {t('results.next.createFreeAccount')}
                  </Link>
                  <Link
                    to={signInForReviewUrl}
                    onClick={() => { if (resolvedAssessmentId) localStorage.setItem('pending_assessment_id', resolvedAssessmentId) }}
                    className="mt-2 block w-full rounded-lg border border-brand-200 bg-white px-4 py-2.5 text-center text-sm font-semibold text-brand-700 hover:bg-brand-50"
                  >
                    {t('results.next.alreadyHaveAccount')}
                  </Link>
                </div>
              )}
            </div>
          </div>

          {/* Bottom submit CTA — after submit, show status instead of re-send */}
          <div id="attorney-handoff" className="scroll-mt-6 min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            {caseSubmittedForReview ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"><CheckCircle className="h-5 w-5" aria-hidden /></span>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t('plaintiffDashboard.myCases.underReview')}</p>
                    <p className="text-xs text-slate-500">{t('results.next.submitNowResponses')}</p>
                  </div>
                </div>
                <Link
                  to="/dashboard"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-700 px-6 py-3 text-base font-semibold text-white shadow-sm transition-colors hover:bg-brand-800 sm:w-auto"
                >
                  {t('evidence.viewDashboard')}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            ) : (
              <>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600"><Star className="h-5 w-5" aria-hidden /></span>
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t('results.next.readyToSee')}</p>
                  <p className="text-xs text-slate-500">{t('results.next.submitNowResponses')}</p>
                </div>
              </div>
              <div className="text-center sm:text-right">
                <button
                  type="button"
                  onClick={openAttorneyReviewFlow}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-700 px-6 py-3 text-base font-semibold text-white shadow-sm transition-colors hover:bg-brand-800 sm:w-auto"
                >
                      {t('results.next.sendMyCase')}
                  <ChevronRight className="h-4 w-4" aria-hidden />
                </button>
                <p className="mt-1.5 text-[11px] text-slate-400">{t('results.next.noObligationFree')}</p>
              </div>
            </div>
              </>
            )}
          </div>

          {/* Sticky next-step bar (mobile) — hide after submit; keep for pre-submit only */}
          {!caseSubmittedForReview && (
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] backdrop-blur lg:hidden">
            <div className="mx-auto flex max-w-lg items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{t('results.next.nextStep')}</p>
                <p className="truncate text-sm font-semibold text-slate-900">
                  {t('results.next.sendCaseReview')}
                </p>
              </div>
              <button
                type="button"
                onClick={openAttorneyReviewFlow}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-800"
              >
                {t('results.next.sendForReview')}
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </div>
          )}
        </section>
        )}
          </div>
        </details>
        </div>
      </div>

      <Suspense fallback={<ResultsPanelSkeleton message={t('results.next.loadingReport')} />}>
        <ResultsReportDetails
          assessmentId={assessment.id}
          assessmentClaimType={assessment?.claimType}
          caseSubmittedForReview={caseSubmittedForReview}
          evidenceCompletionPercent={evidenceCompletionPercent}
          handleCopyShareLink={handleCopyShareLink}
          handleDownloadReportPdf={handleDownloadReportPdf}
          improveCaseValueItems={improveCaseValueItems}
          isLoggedIn={isLoggedIn}
          rankedAttorneys={rankedAttorneyCards}
          shareCopied={shareCopied}
          solDeadline={solDeadline}
          solRemaining={solRemaining}
          settlementHigh={formatCurrency(settlementHigh)}
          settlementLow={formatCurrency(settlementLow)}
          venueCounty={venueCounty}
          venueState={venueState}
          whatThisMeansBullets={whatThisMeansBullets}
        />
      </Suspense>
      </>
      )}
    </div>
  )
}
