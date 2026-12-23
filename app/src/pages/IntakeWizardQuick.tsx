/**
 * ClearCaseIQ Universal + Branching 12-Screen Intake Flow
 */
import LegalVerificationNotice from '../components/LegalVerificationNotice'
import { Fragment, useCallback, useMemo, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { nameTokens, storedPlaintiffName } from '../lib/documentNameCheck'
import { SMS_CONSENT_VERSION } from '../lib/smsConsent'
import { submitIntakeAssessment, clearSubmitIdempotencyKey, predict, uploadEvidenceFile, processEvidenceFile, extractEvidenceData, calculateSOL, createIntakeLead, updateIntakeLead, getIntakeLead, getEvidenceFiles, lookupZipCounties, checkContactDuplicates, type ContactDuplicateCheck, type IntakeLeadPayload } from '../lib/api-plaintiff'
import {
  deleteEvidenceFile,
  updateEvidenceFile,
  extractIncidentDetails,
  getPlaintiffDocumentRequests,
  savePlaintiffRequestItemNote,
  getEvidenceNotes,
  saveEvidenceNote,
  type EvidenceCategoryNote,
  type IncidentExtraction,
  type PlaintiffDocumentRequest,
} from '../lib/api'
import { ChevronRight, ChevronLeft, ChevronDown, Car, Footprints, HardHat, Stethoscope, HelpCircle, Check, X, MapPin, Building2, Camera, Video, FileText, Shield, Mail, Phone, DollarSign, Dog, Package, AlertTriangle, Droplets, CalendarDays, Hospital, Scissors, Ambulance, PersonStanding, Scan, Syringe, Pill, Lock, MessageSquare, Info, CheckCircle2, Save, ShieldCheck, Users, HeartPulse, Activity, Bone, CalendarClock, Ban, BedDouble, Moon, Dumbbell, Bike, Truck, User, Briefcase, Landmark, CornerUpLeft, Receipt, Wine, RotateCw, XCircle, Clock, UserX, Lightbulb, ClipboardCheck, Umbrella, Pencil, FolderOpen, Scale, Star, Sparkles, TrendingUp, Brain, Upload, CalendarCheck, History, Hand, CircleDot, type LucideIcon } from 'lucide-react'
import InlineEvidenceUpload from '../components/InlineEvidenceUpload'
import TurnstileWidget, { useTurnstile } from '../components/TurnstileWidget'
import SuggestedDocumentsSection from '../components/SuggestedDocumentsSection'
import DynamicInjuryCards from '../components/DynamicInjuryCards'
import BodyRegionPicker from '../components/BodyRegionPicker'
import CaseTypeIntakePanel from '../components/CaseTypeIntakePanel'
import RecoveryImpactSection from '../components/RecoveryImpactSection'
import { REGION_LIBRARY, ALL_REGION_OPTIONS, deriveLegacyInjuryFields, type RegionDetailMap } from '../data/injuryQuestionLibrary'
import { caseTypeModuleFor } from '../data/caseTypeIntake'
import { useLanguage } from '../contexts/LanguageContext'
import { hasTranslation } from '../i18n'
import { buildCaseTaxonomy, injuryTypeToClaimType, planDetectionFill, sanitizeDetectedCounty, usesPoliceReportLabel } from '../lib/intakeQuickHelpers'
import { INCIDENT_SUBTYPE_PROMPTS, INCIDENT_SUBTYPE_FREE_TEXT, caseTypePreset, getIncidentSubtypes, hasIncidentSubtypes } from '../lib/caseTaxonomy'
import { US_STATES } from '../lib/constants'
import { getCountiesForState } from '../lib/usLocationData'
import { formatPhoneInput, validatePhoneField } from '../lib/phone'
import { savePendingRegistration } from '../lib/pendingRegistration'
import { supportingDocCategory } from '../lib/documentRequestUpload'
import { trackAssessmentSubmitted } from '../lib/assessmentTracking'
import { createConsent, fetchPublicConsentTemplate } from '../lib/api-consent'
import { hasValidAuthToken } from '../lib/auth'
import { recordIntakeVisit } from '../lib/intakeVisit'
import { formatCalendarDate } from '../lib/calendarDate'
import {
  clearEvidenceReturnTo,
  plaintiffDashboardReturnTo,
  safeInternalReturnTo,
  takeEvidenceReturnTo,
} from '../lib/evidenceUploadNav'

// Health-info (HIPAA) authorization captured at the moment a plaintiff adds
// medical records. Keeps the version in sync with the server consent template
// (CONSENT_TEMPLATES.hipaa) so the recorded authorization is traceable.
// Fallback only — prefer the live template version from fetchPublicConsentTemplate.
const HIPAA_CONSENT_VERSION = '1.1'
/** Version of the `contact_smsConsent` disclosure; must exist in api/src/lib/sms-consent.ts. */
// PHI-bearing document types gated behind health-info authorization. Medical bills
// reveal treatment/diagnosis, so they carry PHI just like medical records.
const HIPAA_UPLOAD_CATEGORIES = ['medical_records', 'bills']
type Step =
  | 'injury_type'
  | 'when'
  | 'narrative'
  | 'injury_severity'
  | 'injury_details'
  | 'case_details'
  | 'evidence'
  | 'financial_impact'
  | 'legal_status'
  | 'review'
  | 'consent'

// Nursing home abuse, wrongful death and catastrophic injury were translated in
// every locale and carried their own claim type and SOL rule, but had no option
// here, so a plaintiff had to file them under "Other injury" (CP-453).
const INJURY_TYPES = [
  { value: 'vehicle', labelKey: 'injuryType_vehicle', icon: Car },
  { value: 'slip_fall', labelKey: 'injuryType_slip_fall', icon: Footprints },
  { value: 'workplace', labelKey: 'injuryType_workplace', icon: HardHat },
  { value: 'medmal', labelKey: 'injuryType_medmal', icon: Stethoscope },
  { value: 'dog_bite', labelKey: 'injuryType_dog_bite', icon: Dog },
  { value: 'product', labelKey: 'injuryType_product', icon: Package },
  { value: 'assault', labelKey: 'injuryType_assault', icon: AlertTriangle },
  { value: 'toxic', labelKey: 'injuryType_toxic', icon: Droplets },
  { value: 'nursing_home_abuse', labelKey: 'injuryType_nursing_home_abuse', icon: BedDouble },
  { value: 'wrongful_death', labelKey: 'injuryType_wrongful_death', icon: HeartPulse },
  // "Catastrophic / high-severity injury" used to sit here. It describes how bad
  // the injury is, not what caused it — a catastrophic truck crash, surgical
  // error and workplace injury are all catastrophic — so it competed with every
  // other tile instead of belonging beside them. Severity is asked later, on the
  // injuries step. The high_severity_surgery *claim type* stays supported for
  // cases already filed under it.
  { value: 'other', labelKey: 'injuryType_other', icon: HelpCircle }
]

// Format a Date as YYYY-MM-DD using the viewer's *local* calendar date.
// toISOString() converts to UTC first, which shifts the day backward for
// timezones ahead of UTC (e.g. India, UTC+5:30) and made valid dates and
// "today" fail validation (#26).
const toLocalIso = (d: Date): string => {
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const isoToday = (): string => toLocalIso(new Date())

// Common email domains people mistype. Used to nudge ("Did you mean …?") rather than
// hard-reject, since plausibly-valid TLDs like .co should still be accepted.
const COMMON_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com',
  'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'comcast.net', 'protonmail.com',
  'proton.me', 'verizon.net', 'att.net', 'sbcglobal.net',
]

const levenshtein = (a: string, b: string): number => {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  let curr = new Array<number>(n + 1)
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[n]
}

/** Suggests a corrected email for likely domain typos (e.g. gmail.co → gmail.com). */
const suggestEmail = (email: string): string | null => {
  const trimmed = email.trim()
  const at = trimmed.lastIndexOf('@')
  if (at < 1 || at === trimmed.length - 1) return null
  const local = trimmed.slice(0, at)
  const domain = trimmed.slice(at + 1).toLowerCase()
  if (!domain.includes('.') || /\s/.test(domain)) return null
  if (COMMON_EMAIL_DOMAINS.includes(domain)) return null
  let best: string | null = null
  let bestDist = Infinity
  for (const candidate of COMMON_EMAIL_DOMAINS) {
    const dist = levenshtein(domain, candidate)
    if (dist < bestDist) {
      bestDist = dist
      best = candidate
    }
  }
  // Only suggest for a single-character miss (e.g. gmail.co → gmail.com). A
  // looser threshold flagged many legitimate custom/corporate domains and
  // displayed a "corrected" address the user never typed in the Save-progress
  // section (#1). Also require the suggestion to share the same second-level
  // name so we only fix the TLD/near-typo, never rewrite a real domain.
  if (best && bestDist === 1) {
    const sld = (d: string) => d.split('.')[0]
    if (sld(domain) === sld(best) || levenshtein(sld(domain), sld(best)) === 1) {
      return `${local}@${best}`
    }
  }
  return null
}

/**
 * Checks whether an email domain can actually receive mail by querying public
 * DNS-over-HTTPS for MX (and A as fallback) records. Returns true if the domain
 * looks deliverable OR if the lookup fails (we never block on network errors).
 */
const domainCanReceiveMail = async (domain: string): Promise<boolean> => {
  const query = async (type: 'MX' | 'A'): Promise<boolean> => {
    const res = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`)
    if (!res.ok) throw new Error('dns lookup failed')
    const json = await res.json()
    const wantType = type === 'MX' ? 15 : 1
    return Array.isArray(json.Answer) && json.Answer.some((a: { type?: number }) => a.type === wantType)
  }
  try {
    if (await query('MX')) return true
    if (await query('A')) return true
    return false
  } catch {
    return true
  }
}

// Earliest plausible incident date. Guards against invalid/typoed years like
// "0000" or "0203" that a native date input otherwise accepts as a past date.
const MIN_INCIDENT_DATE = '1900-01-01'

// A native <input type="date"> coerces a typo like "00-00-0000" into a real but
// nonsensical value such as "0001-01-01" and still lets the form advance (#26).
// Treat a date as valid only when it is a well-formed YYYY-MM-DD string that
// parses to a real calendar date no earlier than MIN_INCIDENT_DATE and no later
// than today.
function isValidIncidentDate(value: string, todayIso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return false
  // Reject roll-overs (e.g. 2023-02-31 → Mar 3) by round-tripping. Compare in
  // local time to match how the value was parsed — using toISOString() here
  // shifts the day backward in timezones ahead of UTC and rejects valid dates.
  if (toLocalIso(parsed) !== value) return false
  return value >= MIN_INCIDENT_DATE && value <= todayIso
}

const INJURY_SEVERITY_OPTIONS = [
  { value: 'minor', labelKey: 'minor' as const },
  { value: 'moderate', labelKey: 'moderate' as const },
  { value: 'serious', labelKey: 'serious' as const },
  { value: 'surgery', labelKey: 'surgery' as const },
  { value: 'unsure', labelKey: 'unsure' as const }
]

// Option definitions carry translation keys; the component maps them to
// localized `{ value, label }` arrays so every render site stays unchanged.
// Initial-care facility — where the plaintiff FIRST received care. EMS/ambulance
// is captured separately (it's transport, not a facility), and the specific
// clinical treatments (PT, MRI, injections, surgery, ...) are captured per body
// region in the dynamic injury cards, so this list is facility-only.
const MEDICAL_TREATMENT_OPTION_DEFS = [
  { value: 'er', labelKey: 'treatment_er' },
  { value: 'urgent_care', labelKey: 'treatment_urgent_care' },
  { value: 'primary_care', labelKey: 'treatment_primary_care' },
  { value: 'other', labelKey: 'treatment_other' },
  { value: 'none', labelKey: 'treatment_none' }
]

// How soon after the incident the plaintiff first received care. Timing is a
// strong causation / treatment-gap signal, so it's captured on the same screen.
const CARE_TIMING_OPTION_DEFS = [
  { value: 'same_day', labelKey: 'careTiming_sameDay' },
  { value: 'next_day', labelKey: 'careTiming_nextDay' },
  { value: 'within_2_3_days', labelKey: 'careTiming_2to3Days' },
  { value: 'within_week', labelKey: 'careTiming_withinWeek' },
  { value: 'more_than_week', labelKey: 'careTiming_moreThanWeek' },
  { value: 'not_sure', labelKey: 'careTiming_notSure' },
]

/** Splits a label like "Minor (soreness or bruises)" into main + description. */
const splitLabel = (label: string): { main: string; desc?: string } => {
  const match = label.match(/^(.*?)\s*\(([^)]*)\)\s*$/)
  return match ? { main: match[1].trim(), desc: match[2].trim() } : { main: label }
}

const PRIOR_INJURY_OPTION_DEFS = [
  { value: 'none', labelKey: 'prior_none' },
  { value: 'similar', labelKey: 'prior_similar' },
  { value: 'prior_claim', labelKey: 'prior_claim' },
  { value: 'prior_surgery', labelKey: 'prior_surgery' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const BODY_PART_OPTION_DEFS = [
  { value: 'neck', labelKey: 'body_neck' },
  { value: 'lower_back', labelKey: 'body_back' },
  { value: 'shoulder', labelKey: 'body_shoulder' },
  { value: 'knee', labelKey: 'body_knee' },
  { value: 'head_concussion', labelKey: 'body_head' },
  { value: 'hand_wrist', labelKey: 'body_hand' },
  { value: 'hip', labelKey: 'body_hip' },
  { value: 'other', labelKey: 'optionOther' },
]

/**
 * A form field the narrative filled in on the claimant's behalf.
 *
 * `key` is what the rest of the form calls the field, so an edit anywhere else
 * can drop the mark; `value` is the label shown back to them; `parts` carries
 * the body regions added by a merge, which is the only fill that is not simply
 * "was empty, now set" and so the only one whose undo needs to remember what it
 * changed.
 */
type AutoFillKey =
  | 'incidentDate'
  | 'venue'
  | 'injurySeverity'
  | 'medicalTreatment'
  | 'initialCareTiming'
  | 'emsResponded'
  | 'bodyParts'
  | 'crashType'
  | 'faultParty'
  | 'policeReport'
  | 'witnesses'
  | 'photosVideo'

type AutoFilledField = { key: AutoFillKey; label: string; value: string; parts?: string[] }

// Below this a narrative is too thin to extract anything but noise, and every
// attempt costs a model call.
const NARRATIVE_DETECT_MIN = 40
// Long enough to mean "stopped typing" rather than "paused mid-sentence".
const NARRATIVE_DETECT_DEBOUNCE_MS = 900

const SURGERY_STATUS_OPTION_DEFS = [
  { value: 'recommended', labelKey: 'surgst_recommended' },
  { value: 'scheduled', labelKey: 'surgst_scheduled' },
  { value: 'completed', labelKey: 'surgst_completed' },
  { value: 'not_discussed', labelKey: 'surgst_notDiscussed' },
]

const PROCEDURE_OPTION_DEFS = [
  { value: 'epidural_injections', labelKey: 'proc_epidural' },
  { value: 'nerve_blocks', labelKey: 'proc_nerveBlocks' },
  { value: 'radiofrequency_ablation', labelKey: 'proc_rfa' },
  { value: 'prp_stem_cell', labelKey: 'proc_prp' },
  { value: 'none', labelKey: 'optionNone' },
]

const FUTURE_TREATMENT_OPTION_DEFS = [
  { value: 'additional_pt', labelKey: 'future_pt' },
  { value: 'mri', labelKey: 'future_mri' },
  { value: 'injections', labelKey: 'future_injections' },
  { value: 'surgery', labelKey: 'future_surgery' },
  { value: 'specialist', labelKey: 'future_specialist' },
  { value: 'additional_testing', labelKey: 'future_testing' },
  { value: 'long_term_treatment', labelKey: 'future_longTerm' },
  { value: 'none', labelKey: 'future_none' },
  { value: 'not_sure', labelKey: 'future_notSure' },
]

const IMAGING_OPTION_DEFS = [
  { value: 'mri', labelKey: 'imaging_mri' },
  { value: 'ct_scan', labelKey: 'imaging_ct' },
  { value: 'xray', labelKey: 'imaging_xray' },
  { value: 'scheduled', labelKey: 'imaging_scheduled' },
  { value: 'none', labelKey: 'optionNone' },
]

const CONCUSSION_SYMPTOM_OPTION_DEFS = [
  { value: 'loss_of_consciousness', labelKey: 'concussion_loc' },
  { value: 'memory_issues', labelKey: 'concussion_memory' },
  { value: 'headaches', labelKey: 'concussion_headaches' },
  { value: 'dizziness', labelKey: 'concussion_dizziness' },
]

const LIFESTYLE_IMPACT_OPTION_DEFS = [
  { value: 'daily_pain', labelKey: 'impact_dailyPain' },
  { value: 'sleep_disruption', labelKey: 'impact_sleep' },
  { value: 'exercise_limitations', labelKey: 'impact_exercise' },
  { value: 'unable_to_work_normally', labelKey: 'impact_work' },
  { value: 'driving_difficulty', labelKey: 'impact_driving' },
  { value: 'household_chores', labelKey: 'impact_chores' },
  { value: 'parenting_difficulties', labelKey: 'impact_parenting' },
  { value: 'missed_family', labelKey: 'impact_family' },
  { value: 'emotional_distress', labelKey: 'impact_emotional' },
  { value: 'social_activities', labelKey: 'impact_social' },
]

const SHOULDER_FINDING_OPTION_DEFS = [
  { value: 'mri_completed', labelKey: 'finding_mriCompleted' },
  { value: 'tear_diagnosed', labelKey: 'finding_tear' },
  { value: 'surgery_recommended', labelKey: 'finding_surgeryRecommended' },
]

const BACK_FINDING_OPTION_DEFS = [
  { value: 'mri_completed', labelKey: 'finding_mriCompleted' },
  { value: 'herniation', labelKey: 'finding_herniation' },
  { value: 'radiculopathy', labelKey: 'finding_radiculopathy' },
  { value: 'surgery_recommended', labelKey: 'finding_surgeryRecommended' },
]

const DIAGNOSIS_OPTION_DEFS = [
  { value: 'herniation', labelKey: 'diag_herniation' },
  { value: 'radiculopathy', labelKey: 'diag_radiculopathy' },
  { value: 'muscle_strain', labelKey: 'diag_strain' },
  { value: 'tear', labelKey: 'diag_tear' },
  { value: 'whiplash', labelKey: 'diag_whiplash' },
  { value: 'concussion', labelKey: 'diag_concussion' },
  { value: 'fracture', labelKey: 'diag_fracture' },
  { value: 'tbi', labelKey: 'diag_tbi' },
  { value: 'other_diagnosis', labelKey: 'diag_other' },
]

// "Treatment received" tiles on the Injury Details screen (stored in injuryDetails.imaging).
const TREATMENT_RECEIVED_OPTION_DEFS = [
  { value: 'mri', labelKey: 'treatrec_mri' },
  { value: 'ct_scan', labelKey: 'treatrec_ct' },
  { value: 'xray', labelKey: 'treatrec_xray' },
  { value: 'physical_therapy', labelKey: 'treatrec_pt' },
  { value: 'chiropractic', labelKey: 'treatrec_chiro' },
  { value: 'injections', labelKey: 'treatrec_injections' },
  { value: 'surgery', labelKey: 'treatrec_surgery' },
  { value: 'other_treatment', labelKey: 'treatrec_other' },
]

const CURRENT_SYMPTOM_OPTION_DEFS = [
  { value: 'pain', labelKey: 'sym_pain' },
  { value: 'stiffness', labelKey: 'sym_stiffness' },
  { value: 'limited_rom', labelKey: 'sym_rom' },
  { value: 'numbness', labelKey: 'sym_numbness' },
  { value: 'weakness', labelKey: 'sym_weakness' },
  { value: 'headaches', labelKey: 'sym_headaches' },
  { value: 'other_symptom', labelKey: 'sym_other' },
]

const RECOVERY_STATUS_OPTION_DEFS = [
  { value: 'fully_recovered', labelKey: 'recov_full' },
  { value: 'mostly_improved', labelKey: 'recov_mostly' },
  { value: 'symptoms_ongoing', labelKey: 'recov_ongoing' },
  { value: 'getting_worse', labelKey: 'recov_worse' },
]

// Six headline "areas of life affected" tiles (stored in injuryDetails.lifestyleImpact).
const LIFE_AREA_OPTION_DEFS = [
  { value: 'unable_to_work_normally', labelKey: 'life_work' },
  { value: 'sleep_disruption', labelKey: 'life_sleep' },
  { value: 'exercise_limitations', labelKey: 'life_exercise' },
  { value: 'driving_difficulty', labelKey: 'life_driving' },
  { value: 'household_chores', labelKey: 'life_household' },
  { value: 'missed_family', labelKey: 'life_family' },
  { value: 'other_life', labelKey: 'life_other' },
]

const MISSED_WORK_OPTION_DEFS = [
  { value: 'no', labelKey: 'work_noMissed', icon: 'CalendarDays' },
  { value: 'few_days', labelKey: 'work_fewDays', icon: 'Clock' },
  { value: '1_4_weeks', labelKey: 'work_1to4weeks', icon: 'CalendarDays' },
  { value: 'over_month', labelKey: 'work_overMonth', icon: 'CalendarClock' },
  { value: 'unable_to_return', labelKey: 'work_unableToReturn', icon: 'Ban' },
  { value: 'lost_job_business_income', labelKey: 'work_selfEmployed', icon: 'Briefcase' },
  { value: 'retired', labelKey: 'work_retired', icon: 'UserX' },
]

const ACCIDENT_EXPENSE_OPTION_DEFS = [
  { value: 'medical_bills', labelKey: 'expense_medicalBills' },
  { value: 'prescriptions', labelKey: 'expense_prescriptions' },
  { value: 'transportation', labelKey: 'expense_transportation' },
  { value: 'medical_equipment', labelKey: 'expense_equipment' },
  { value: 'other_expenses', labelKey: 'expense_other' },
  { value: 'none', labelKey: 'optionNone' },
]

const TREATMENT_PAYER_OPTION_DEFS = [
  { value: 'health_insurance', labelKey: 'payer_healthInsurance' },
  { value: 'workers_comp', labelKey: 'payer_workersComp' },
  { value: 'auto_insurance', labelKey: 'payer_autoInsurance' },
  { value: 'attorney_lien', labelKey: 'payer_attorneyLien' },
  { value: 'medical_lien', labelKey: 'payer_medicalLien' },
  { value: 'out_of_pocket', labelKey: 'payer_outOfPocket' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const WAGE_LOSS_RANGE_OPTION_DEFS = [
  { value: 'under_1000', labelKey: 'wage_under1000', estimate: '500' },
  { value: '1000_5000', labelKey: 'wage_1000_5000', estimate: '3000' },
  { value: '5000_10000', labelKey: 'wage_5000_10000', estimate: '7500' },
  { value: 'over_10000', labelKey: 'wage_over10000', estimate: '10000' },
]

// Maps the coarse missed-work buckets to a conservative number of missed weeks, used to
// turn a documented weekly income (from an uploaded pay stub) into a documented wage-loss
// figure. Longer-term/permanent loss ("unable to return", lost business income) is capped
// because a single pay stub can't substantiate months of loss — that needs attorney /
// vocational review, and the self-reported range still applies via the max() below.
const MISSED_WORK_WEEKS: Record<string, number> = {
  few_days: 0.6,
  '1_4_weeks': 2.5,
  several_weeks: 3,
  over_month: 6,
  unable_to_return: 12,
  lost_job_business_income: 12,
}

const FINANCIAL_HARDSHIP_OPTION_DEFS = [
  { value: 'no', labelKey: 'optionNo' },
  { value: 'some', labelKey: 'hardship_some' },
  { value: 'significant', labelKey: 'hardship_significant' },
]

const DEFENDANT_COVERAGE_OPTION_DEFS = [
  { value: 'state_minimum', labelKey: 'coverage_stateMinimum' },
  { value: '50000', labelKey: 'coverage_50k' },
  { value: '100000', labelKey: 'coverage_100k' },
  { value: 'commercial_policy', labelKey: 'coverage_commercial' },
  { value: 'umbrella_policy', labelKey: 'coverage_umbrella' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const MEDICAL_BILL_RANGE_OPTION_DEFS = [
  { value: 'under_2500', labelKey: 'bills_under2500', estimate: 2500 },
  { value: '2500_10000', labelKey: 'bills_2500_10000', estimate: 7500 },
  { value: '10000_50000', labelKey: 'bills_10000_50000', estimate: 30000 },
  { value: 'over_50000', labelKey: 'bills_over50000', estimate: 50000 },
  { value: 'not_sure', labelKey: 'optionNotSure', estimate: 0 },
]

const FUTURE_MEDICAL_RANGE_OPTION_DEFS = [
  { value: 'none', labelKey: 'futmed_none', estimate: 0 },
  { value: 'under_5000', labelKey: 'futmed_under5000', estimate: 2500 },
  { value: '5000_25000', labelKey: 'futmed_5000_25000', estimate: 15000 },
  { value: 'over_25000', labelKey: 'futmed_over25000', estimate: 25000 },
  { value: 'not_sure', labelKey: 'optionNotSure', estimate: 0 },
]

const OUT_OF_POCKET_RANGE_OPTION_DEFS = [
  { value: 'none', labelKey: 'oop_none', estimate: 0 },
  { value: 'under_500', labelKey: 'oop_under500', estimate: 250 },
  { value: '500_2500', labelKey: 'oop_500_2500', estimate: 1500 },
  { value: 'over_2500', labelKey: 'oop_over2500', estimate: 2500 },
]

const UM_UIM_OPTION_DEFS = [
  { value: 'yes', labelKey: 'umuim_yes' },
  { value: 'no', labelKey: 'optionNo' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

// PIP / no-fault coverage (auto cases). Required medical-payer info in no-fault states.
const PIP_OPTION_DEFS = [
  { value: 'yes', labelKey: 'optionYes' },
  { value: 'no', labelKey: 'optionNo' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const FAULT_BELIEF_OPTION_DEFS = [
  { value: 'other_party', labelKey: 'fault_otherParty' },
  { value: 'shared_fault', labelKey: 'fault_shared' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const SETTLEMENT_OFFER_OPTION_DEFS = [
  { value: 'no', labelKey: 'optionNo' },
  { value: 'under_5k', labelKey: 'offer_under5k' },
  { value: '5k_25k', labelKey: 'offer_5k_25k' },
  { value: 'over_25k', labelKey: 'offer_over25k' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const INSURANCE_CONTACT_OPTION_DEFS = [
  { value: 'yes', labelKey: 'optionYes' },
  { value: 'no', labelKey: 'optionNo' },
  { value: 'not_sure', labelKey: 'optionNotSure' },
]

const ATTORNEY_STATUS_OPTION_DEFS = [
  { value: 'hired', labelKey: 'optionYes' },
  { value: 'no', labelKey: 'optionNo' },
]

// Vehicle branch
const VEHICLE_CRASH_OPTIONS = [
  { value: 'rear_end', labelKey: 'vehicle_rear_end' },
  { value: 'side_impact', labelKey: 'vehicle_side_impact' },
  { value: 'head_on', labelKey: 'vehicle_head_on' },
  { value: 'left_turn', labelKey: 'vehicle_left_turn' },
  { value: 'multi_vehicle', labelKey: 'vehicle_multi_vehicle' },
  { value: 'pedestrian', labelKey: 'vehicle_pedestrian' },
  { value: 'bicycle', labelKey: 'vehicle_bicycle' },
  { value: 'not_sure', labelKey: 'vehicle_not_sure' }
]

const VEHICLE_DEFENDANT_OPTIONS = [
  { value: 'private', labelKey: 'vehicle_defendant_private' },
  { value: 'uber_lyft', labelKey: 'vehicle_defendant_uber_lyft' },
  { value: 'delivery', labelKey: 'vehicle_defendant_delivery' },
  { value: 'trucking', labelKey: 'vehicle_defendant_trucking' },
  { value: 'company', labelKey: 'vehicle_defendant_company' },
  { value: 'government', labelKey: 'vehicle_defendant_government' },
  { value: 'not_sure', labelKey: 'vehicle_not_sure' }
]

const PROPERTY_DAMAGE_OPTIONS = [
  { value: 'minor', labelKey: 'vehicle_damage_minor' },
  { value: 'moderate', labelKey: 'vehicle_damage_moderate' },
  { value: 'not_drivable', labelKey: 'vehicle_damage_not_drivable' },
  { value: 'total_loss', labelKey: 'vehicle_damage_total_loss' }
]

// Optional explicit repair/replacement cost for vehicle cases. When provided it
// feeds the valuation's economic damages (estimated_property_damage) more precisely
// than the impact selector's coarse fallback.
const PROPERTY_DAMAGE_COST_OPTIONS = [
  { value: 'under_1000', labelKey: 'vehicle_cost_under_1000', estimate: 600 },
  { value: '1000_5000', labelKey: 'vehicle_cost_1000_5000', estimate: 3000 },
  { value: '5000_15000', labelKey: 'vehicle_cost_5000_15000', estimate: 9000 },
  { value: 'over_15000', labelKey: 'vehicle_cost_over_15000', estimate: 20000 },
  { value: 'not_sure', labelKey: 'vehicle_cost_not_sure', estimate: 0 },
]

// Rental car / alternate transportation cost while the vehicle was being repaired.
const RENTAL_COST_OPTIONS = [
  { value: 'none', labelKey: 'vehicle_rental_none', estimate: 0 },
  { value: 'under_500', labelKey: 'vehicle_rental_under_500', estimate: 300 },
  { value: '500_2000', labelKey: 'vehicle_rental_500_2000', estimate: 1200 },
  { value: 'over_2000', labelKey: 'vehicle_rental_over_2000', estimate: 3000 },
]

// Coarse fallback estimate from the damage-impact selector when no explicit cost is given.
const PROPERTY_DAMAGE_IMPACT_ESTIMATE: Record<string, number> = {
  minor: 1500, moderate: 4000, not_drivable: 9000, total_loss: 15000,
}

/**
 * Best available property-damage dollar figure for a vehicle case: an explicit
 * repair-cost range when provided, otherwise the coarse impact-based fallback,
 * plus any rental/transportation cost.
 */
function computePropertyDamage(branch: Record<string, any>): number {
  const repairFromRange = PROPERTY_DAMAGE_COST_OPTIONS.find(o => o.value === branch.propertyDamageCostRange)?.estimate ?? 0
  const repair = repairFromRange > 0
    ? repairFromRange
    : (PROPERTY_DAMAGE_IMPACT_ESTIMATE[branch.propertyDamage] || 0)
  const rental = RENTAL_COST_OPTIONS.find(o => o.value === branch.rentalCostRange)?.estimate ?? 0
  return repair + rental
}

// Slip & fall branch
const SLIP_HAZARD_OPTIONS = [
  { value: 'wet_floor', labelKey: 'slip_wet_floor' },
  { value: 'uneven', labelKey: 'slip_uneven' },
  { value: 'broken_stairs', labelKey: 'slip_broken_stairs' },
  { value: 'poor_lighting', labelKey: 'slip_poor_lighting' },
  { value: 'debris', labelKey: 'slip_debris' },
  { value: 'ice_snow', labelKey: 'slip_ice_snow' },
  { value: 'not_sure', labelKey: 'vehicle_not_sure' }
]

const SLIP_PROPERTY_OPTIONS = [
  { value: 'grocery', labelKey: 'slip_grocery' },
  { value: 'restaurant', labelKey: 'slip_restaurant' },
  { value: 'apartment', labelKey: 'slip_apartment' },
  { value: 'workplace', labelKey: 'slip_workplace' },
  { value: 'sidewalk', labelKey: 'slip_sidewalk' },
  { value: 'hotel', labelKey: 'slip_hotel' },
  { value: 'residence', labelKey: 'slip_residence' }
]

// Med mal branch
const MEDMAL_ERROR_OPTIONS = [
  { value: 'surgical', labelKey: 'medmal_surgical' },
  { value: 'misdiagnosis', labelKey: 'medmal_misdiagnosis' },
  { value: 'delayed_diagnosis', labelKey: 'medmal_delayed_diagnosis' },
  { value: 'medication', labelKey: 'medmal_medication' },
  { value: 'birth_injury', labelKey: 'medmal_birth_injury' },
  { value: 'treatment', labelKey: 'medmal_treatment' }
]

const MEDMAL_PROVIDER_OPTIONS = [
  { value: 'hospital', labelKey: 'medmal_hospital' },
  { value: 'clinic', labelKey: 'medmal_clinic' },
  { value: 'urgent', labelKey: 'medmal_urgent' },
  { value: 'nursing_home', labelKey: 'medmal_nursing_home' },
  { value: 'private', labelKey: 'medmal_private' }
]

// Dog bite branch
const DOG_OWNERSHIP_OPTIONS = [
  { value: 'yes', labelKey: 'dog_yes' },
  { value: 'no_stray', labelKey: 'dog_no_stray' },
  { value: 'not_sure', labelKey: 'vehicle_not_sure' }
]

const DOG_LOCATION_OPTIONS = [
  { value: 'public', labelKey: 'dog_public' },
  { value: 'private_home', labelKey: 'dog_private_home' },
  { value: 'apartment', labelKey: 'dog_apartment' },
  { value: 'workplace', labelKey: 'slip_workplace' }
]

const PRIOR_AGGRESSION_OPTIONS = [
  { value: 'yes', labelKey: 'dog_yes' },
  { value: 'no', labelKey: 'dog_no' },
  { value: 'not_sure', labelKey: 'vehicle_not_sure' }
]

const DOG_MEDICAL_OPTIONS = [
  { value: 'stitches', labelKey: 'dog_stitches' },
  { value: 'er', labelKey: 'dog_er' },
  { value: 'surgery', labelKey: 'dog_surgery' },
  { value: 'infection', labelKey: 'dog_infection' }
]

// Product branch
const PRODUCT_TYPE_OPTION_DEFS = [
  { value: 'vehicle', labelKey: 'product_vehicle' },
  { value: 'household', labelKey: 'product_household' },
  { value: 'medical_device', labelKey: 'product_medicalDevice' },
  { value: 'medication', labelKey: 'product_medication' },
  { value: 'machinery', labelKey: 'product_machinery' }
]

// Assault / negligent security branch — "where did it occur?"
const ASSAULT_TYPE_OPTIONS = [
  { value: 'apartment', labelKey: 'assault_apartment' },
  { value: 'hotel', labelKey: 'slip_hotel' },
  { value: 'parking_lot', labelKey: 'assault_parkingLot' },
  { value: 'store', labelKey: 'assault_store' },
  { value: 'bar_nightclub', labelKey: 'assault_barNightclub' },
  { value: 'other', labelKey: 'optionOther' }
]

// Toxic branch
const TOXIC_SUBSTANCE_OPTIONS = [
  { value: 'chemical', labelKey: 'toxic_chemical' },
  { value: 'mold', labelKey: 'toxic_mold' },
  { value: 'asbestos', labelKey: 'toxic_asbestos' },
  { value: 'water', labelKey: 'toxic_water' },
  { value: 'gas', labelKey: 'toxic_gas' }
]

const EXPOSURE_DURATION_OPTIONS = [
  { value: 'single', labelKey: 'toxic_single' },
  { value: 'days', labelKey: 'toxic_days' },
  { value: 'weeks', labelKey: 'toxic_weeks' },
  { value: 'months', labelKey: 'toxic_months' }
]

const YES_NO_NOT_SURE_OPTIONS = [
  { value: 'yes', labelKey: 'optionYes' },
  { value: 'no', labelKey: 'optionNo' },
  { value: 'not_sure', labelKey: 'optionNotSure' }
]

// Vehicle: who appears most at fault
const FAULT_PARTY_OPTIONS = [
  { value: 'other_driver', labelKey: 'fault_otherDriver' },
  { value: 'shared', labelKey: 'fault_shared' },
  { value: 'not_sure', labelKey: 'optionNotSure' }
]

// The step-4 fault question writes casePosture.faultBelief; branch.faultParty is
// the same answer in the AI-fill vocabulary, and both reach the liability payload.
const FAULT_BELIEF_TO_PARTY: Record<string, string> = {
  other_party: 'other_driver',
  shared_fault: 'shared',
  not_sure: 'not_sure',
}

// Workplace branch
const WORKPLACE_CAUSE_OPTIONS = [
  { value: 'fall', labelKey: 'wp_fall' },
  { value: 'equipment', labelKey: 'wp_equipment' },
  { value: 'vehicle', labelKey: 'wp_vehicle' },
  { value: 'repetitive', labelKey: 'wp_repetitive' },
  { value: 'chemical', labelKey: 'wp_chemical' },
  { value: 'other', labelKey: 'optionOther' }
]

const WORKPLACE_THIRD_PARTY_OPTIONS = [
  { value: 'contractor', labelKey: 'wp_contractor' },
  { value: 'vendor', labelKey: 'wp_vendor' },
  { value: 'equipment_mfr', labelKey: 'wp_equipmentMfr' },
  { value: 'no', labelKey: 'optionNo' }
]

// Dog bite: animal type
const ANIMAL_TYPE_OPTIONS = [
  { value: 'dog', labelKey: 'animal_dog' },
  { value: 'cat', labelKey: 'animal_cat' },
  { value: 'other', labelKey: 'optionOther' }
]

// Toxic: where exposure occurred + who it was reported to
const EXPOSURE_LOCATION_OPTIONS = [
  { value: 'home', labelKey: 'exp_home' },
  { value: 'apartment', labelKey: 'exp_apartment' },
  { value: 'workplace', labelKey: 'slip_workplace' },
  { value: 'school', labelKey: 'exp_school' },
  { value: 'hotel', labelKey: 'slip_hotel' },
  { value: 'other', labelKey: 'optionOther' }
]

const TOXIC_REPORTED_OPTIONS = [
  { value: 'landlord', labelKey: 'report_landlord' },
  { value: 'employer', labelKey: 'report_employer' },
  { value: 'government', labelKey: 'report_government' },
  { value: 'no', labelKey: 'optionNo' }
]

// Other injury: who caused it
const WHO_CAUSED_OPTIONS = [
  { value: 'another_person', labelKey: 'who_anotherPerson' },
  { value: 'business', labelKey: 'who_business' },
  { value: 'property_owner', labelKey: 'who_propertyOwner' },
  { value: 'employer', labelKey: 'who_employer' },
  { value: 'product', labelKey: 'who_product' },
  { value: 'not_sure', labelKey: 'optionNotSure' }
]

/**
 * The intake2 funnel: 3 screens.
 * - "What happened" asks the incident type, date, ZIP and a way to reach the
 *   claimant; the story and who was hurt are optional.
 * - "Your injuries & costs" asks severity, treatment so far and whether a lawyer
 *   is already involved; everything that only sharpens the estimate is optional.
 * - "Review" confirms and collects consent.
 * The other section keys still exist as render blocks composed onto these screens.
 */
const STEPS_V2: { key: Step; title: string }[] = [
  { key: 'injury_type', title: 'What happened' },
  { key: 'injury_severity', title: 'Your injuries & costs' },
  { key: 'consent', title: 'Review' },
]

/**
 * Section keys that render on a host screen rather than as their own step. Used
 * to remap "Edit" jumps and saved steps so navigation indexes stay valid.
 */
const V2_MERGED_INTO: Partial<Record<Step, Step>> = {
  when: 'injury_type',
  narrative: 'injury_type',
  case_details: 'injury_type',
  evidence: 'injury_type',
  injury_details: 'injury_severity',
  financial_impact: 'injury_severity',
  legal_status: 'injury_severity',
}

/** Steps that have no questions for a given injury type are skipped entirely. */
const HIDDEN_STEPS_BY_INJURY: Record<string, Step[]> = {}

/** Steps from older drafts and links, mapped to the screen that now asks them. */
const LEGACY_STEP_MAP: Record<string, Step> = {
  where: 'injury_type',
  narrative: 'injury_type',
  contact: 'injury_type',
  medical_treatment: 'injury_severity',
  branch_7: 'injury_type',
  branch_8: 'injury_type',
  branch_9: 'injury_type',
  branch_10: 'injury_type',
  review: 'consent',
}

/** Resolves a saved or linked step name to one of the current screens. */
const COSTS_ANCHOR_ID = 'intake-medical-bills'

function resolveStepKey(raw: string): Step | '' {
  if (!raw) return ''
  const legacy = LEGACY_STEP_MAP[raw] ?? (raw as Step)
  return V2_MERGED_INTO[legacy] ?? legacy
}

// Shared question header: title + optional helper, one style on every screen.
// `icon`, `number` and `accent` are accepted for older call sites but no longer drawn:
// colored badges on every question competed with the answers.
function SectionHeader({ title, helper }: {
  icon?: LucideIcon
  number?: number
  title: ReactNode
  helper?: ReactNode
  accent?: 'brand' | 'violet' | 'blue' | 'emerald'
}) {
  return (
    <div className="min-w-0">
      <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 font-display text-[15px] font-semibold leading-snug text-gray-900 dark:text-slate-100">{title}</h3>
      {helper && <p className="mt-0.5 text-xs leading-5 text-gray-500 dark:text-slate-400">{helper}</p>}
    </div>
  )
}

const PHONE_QUERY = '(max-width: 639px)'

/** True below Tailwind's `sm` breakpoint; tracks resizes and rotation. */
function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setIsPhone(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return isPhone
}

/** Marks a question the claimant must answer to continue. */
function RequiredTag({ label, missing = false }: { label: string; missing?: boolean }) {
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-wide ${missing ? 'bg-red-50 text-red-600 ring-1 ring-inset ring-red-200 dark:bg-red-500/10 dark:text-red-300 dark:ring-red-500/30' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>
      {label}
    </span>
  )
}

/**
 * The one answer tile used by every single- or multi-choice question: a check
 * circle, a bold label and an optional one-line subtitle.
 */
function ChoiceTile({ selected, onClick, label, sub, ariaLabel }: {
  selected: boolean
  onClick: () => void
  label: ReactNode
  sub?: ReactNode
  ariaLabel?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={ariaLabel}
      onClick={onClick}
      className={`flex min-h-[2.75rem] w-full min-w-0 items-center gap-2.5 rounded-xl border-[1.5px] px-3 py-2 text-left transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-600 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/15' : 'border-slate-200 bg-white hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:hover:border-brand-500/50'}`}
    >
      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-[1.5px] ${selected ? 'border-brand-600 bg-brand-600 text-white dark:border-brand-400 dark:bg-brand-400' : 'border-slate-300 dark:border-slate-600'}`} aria-hidden>
        {selected && <Check className="h-2.5 w-2.5" strokeWidth={3.5} />}
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold leading-tight text-gray-900 [overflow-wrap:anywhere] dark:text-slate-100">{label}</span>
        {sub && <span className="mt-0.5 block text-[11px] leading-tight text-gray-500 dark:text-slate-400">{sub}</span>}
      </span>
    </button>
  )
}

/**
 * Collapsed group holding every question on a screen that only sharpens the
 * estimate. Opens by itself when the claimant has already answered something in
 * it, so a resumed draft never hides their answers.
 */
function OptionalSection({ title, hint, optionalLabel, defaultOpen = false, children }: {
  title: string
  hint: string
  optionalLabel: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 dark:border-slate-600 dark:bg-slate-800/30">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left transition-colors hover:bg-slate-100/70 dark:hover:bg-slate-800/60"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2 font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100">
            {title}
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wide text-slate-600 dark:bg-slate-700 dark:text-slate-300">{optionalLabel}</span>
          </span>
          <span className="mt-1 block text-xs leading-snug text-gray-500 dark:text-slate-400">{hint}</span>
        </span>
        <ChevronDown className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <div className="border-t border-dashed border-slate-300 px-4 pb-4 pt-4 dark:border-slate-600">
          {children}
        </div>
      )}
    </section>
  )
}

/** One line at the top of a screen saying how much of it is actually required. */
function RequiredSummary({ text }: { text: string }) {
  return (
    <p className="flex items-center justify-center gap-1.5 text-center text-xs font-medium text-slate-600 dark:text-slate-300">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden />
      {text}
    </p>
  )
}

/**
 * Full-screen "AI is working" overlay shown while the case report is generated.
 * Cycles through reassuring status lines so the multi-second submit + analysis
 * wait reads as deliberate progress rather than a frozen screen.
 */
function ReportGeneratingOverlay({ title, subtitle, steps }: { title: string; subtitle: string; steps: string[] }) {
  const [stepIndex, setStepIndex] = useState(0)
  useEffect(() => {
    if (steps.length <= 1) return
    const handle = setInterval(() => {
      setStepIndex(index => (index + 1) % steps.length)
    }, 2200)
    return () => clearInterval(handle)
  }, [steps.length])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="status"
      aria-live="polite"
    >
      <div className="w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="relative mx-auto mb-6 flex h-20 w-20 items-center justify-center">
          <span
            className="absolute inset-0 animate-spin rounded-full border-4 border-accent-100 border-t-accent-600 dark:border-accent-900/60 dark:border-t-accent-400 [animation-duration:1.3s]"
            aria-hidden
          />
          <Sparkles className="h-8 w-8 animate-pulse text-accent-600 dark:text-accent-400" aria-hidden />
        </div>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">{title}</h2>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
        <div className="mt-5 flex min-h-[1.5rem] items-center justify-center">
          <p key={stepIndex} className="animate-toast-in text-sm font-semibold text-accent-700 dark:text-accent-300">
            {steps[stepIndex]}
          </p>
        </div>
        <div className="mt-5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className="h-full w-full animate-shimmer rounded-full bg-[length:200%_100%] bg-gradient-to-r from-accent-200 via-accent-600 to-accent-200" />
        </div>
      </div>
    </div>
  )
}

export default function IntakeWizardQuick() {
  const { t: translateKey, language } = useLanguage()
  const navigate = useNavigate()

  // Who "This happened to" names. Kept in a ref because formData is declared
  // further down; it is refreshed as soon as formData is read each render.
  const injuredPartyRef = useRef<'self' | 'child' | 'dependent' | 'deceased'>('self')

  /**
   * Intake copy is written to the claimant ("your injuries"). When they are
   * filing for someone else, prefer the `key__child` / `key__dependent` /
   * `key__deceased` wording if this language defines it, so a missing
   * translation falls back to the default wording rather than to English.
   */
  const t = (key: string, params?: Parameters<typeof translateKey>[1]) => {
    const party = injuredPartyRef.current
    if (party !== 'self' && key.startsWith('intake.')) {
      const variantKey = `${key}__${party}`
      if (hasTranslation(language, variantKey)) return translateKey(variantKey, params)
    }
    return translateKey(key, params)
  }

  /** Shorthand for keys in the intake namespace. */
  const tx = (key: string) => t(`intake.${key}`)
  const uploadedCountLabel = (count: number) =>
    count === 1 ? tx('evidence_uploadedCountOne') : tx('evidence_uploadedCount').replace('{count}', String(count))
  /** Maps key-based option defs to localized `{ value, label }` arrays. */
  const localizeOptions = <T extends { value: string; labelKey: string }>(defs: readonly T[]) =>
    defs.map(({ labelKey, ...rest }) => ({ ...rest, label: tx(labelKey) }))

  const MEDICAL_TREATMENT_OPTIONS = localizeOptions(MEDICAL_TREATMENT_OPTION_DEFS)
  const CARE_TIMING_OPTIONS = localizeOptions(CARE_TIMING_OPTION_DEFS)
  const PRIOR_INJURY_OPTIONS = localizeOptions(PRIOR_INJURY_OPTION_DEFS)
  // Existing localized body parts, plus every expanded region from the injury
  // library (inline-English labels) so summaries can resolve the new areas.
  const BODY_PART_OPTIONS = (() => {
    const base = localizeOptions(BODY_PART_OPTION_DEFS)
    const seen = new Set(base.map(o => o.value))
    const extra = ALL_REGION_OPTIONS.filter(o => !seen.has(o.id)).map(o => ({ value: o.id, label: o.label }))
    return [...base, ...extra]
  })()
  const SURGERY_STATUS_OPTIONS = localizeOptions(SURGERY_STATUS_OPTION_DEFS)
  const PROCEDURE_OPTIONS = localizeOptions(PROCEDURE_OPTION_DEFS)
  const FUTURE_TREATMENT_OPTIONS = localizeOptions(FUTURE_TREATMENT_OPTION_DEFS)
  const IMAGING_OPTIONS = localizeOptions(IMAGING_OPTION_DEFS)
  const CONCUSSION_SYMPTOM_OPTIONS = localizeOptions(CONCUSSION_SYMPTOM_OPTION_DEFS)
  const LIFESTYLE_IMPACT_OPTIONS = localizeOptions(LIFESTYLE_IMPACT_OPTION_DEFS)
  const SHOULDER_FINDING_OPTIONS = localizeOptions(SHOULDER_FINDING_OPTION_DEFS)
  const BACK_FINDING_OPTIONS = localizeOptions(BACK_FINDING_OPTION_DEFS)
  const DIAGNOSIS_OPTIONS = localizeOptions(DIAGNOSIS_OPTION_DEFS)
  const TREATMENT_RECEIVED_OPTIONS = localizeOptions(TREATMENT_RECEIVED_OPTION_DEFS)
  // Combined lookup so imaging-field values from either option set resolve to a label in summaries.
  const IMAGING_LABEL_OPTIONS = [...TREATMENT_RECEIVED_OPTIONS, ...IMAGING_OPTIONS]
  const CURRENT_SYMPTOM_OPTIONS = localizeOptions(CURRENT_SYMPTOM_OPTION_DEFS)
  const RECOVERY_STATUS_OPTIONS = localizeOptions(RECOVERY_STATUS_OPTION_DEFS)
  const LIFE_AREA_OPTIONS = localizeOptions(LIFE_AREA_OPTION_DEFS)
  const MISSED_WORK_OPTIONS = localizeOptions(MISSED_WORK_OPTION_DEFS)
  const ACCIDENT_EXPENSE_OPTIONS = localizeOptions(ACCIDENT_EXPENSE_OPTION_DEFS)
  const TREATMENT_PAYER_OPTIONS = localizeOptions(TREATMENT_PAYER_OPTION_DEFS)
  const WAGE_LOSS_RANGE_OPTIONS = localizeOptions(WAGE_LOSS_RANGE_OPTION_DEFS)
  const FINANCIAL_HARDSHIP_OPTIONS = localizeOptions(FINANCIAL_HARDSHIP_OPTION_DEFS)
  const DEFENDANT_COVERAGE_OPTIONS = localizeOptions(DEFENDANT_COVERAGE_OPTION_DEFS)
  const MEDICAL_BILL_RANGE_OPTIONS = localizeOptions(MEDICAL_BILL_RANGE_OPTION_DEFS)
  const FUTURE_MEDICAL_RANGE_OPTIONS = localizeOptions(FUTURE_MEDICAL_RANGE_OPTION_DEFS)
  const OUT_OF_POCKET_RANGE_OPTIONS = localizeOptions(OUT_OF_POCKET_RANGE_OPTION_DEFS)
  const UM_UIM_OPTIONS = localizeOptions(UM_UIM_OPTION_DEFS)
  const PIP_OPTIONS = localizeOptions(PIP_OPTION_DEFS)
  const FAULT_BELIEF_OPTIONS = localizeOptions(FAULT_BELIEF_OPTION_DEFS)
  const SETTLEMENT_OFFER_OPTIONS = localizeOptions(SETTLEMENT_OFFER_OPTION_DEFS)
  const INSURANCE_CONTACT_OPTIONS = localizeOptions(INSURANCE_CONTACT_OPTION_DEFS)
  const ATTORNEY_STATUS_OPTIONS = localizeOptions(ATTORNEY_STATUS_OPTION_DEFS)
  const PRODUCT_TYPE_OPTIONS = localizeOptions(PRODUCT_TYPE_OPTION_DEFS)

  // Focused "Supporting Documents" deep link from Case Snapshot / Dashboard
  // "Add documents" CTAs: /intake2?assessment=<id>&step=evidence[&from=dashboard]
  // opens the Step 6 evidence screen for an existing case. Computed once.
  const documentsModeRef = useRef<{
    mode: boolean
    assessmentId: string | null
    from: string | null
    returnTo: string | null
  } | null>(null)
  if (documentsModeRef.current === null) {
    let mode = false
    let deepLinkAssessmentId: string | null = null
    let from: string | null = null
    let returnTo: string | null = null
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search)
      deepLinkAssessmentId = p.get('assessment')
      mode = p.get('step') === 'evidence' && !!deepLinkAssessmentId
      from = p.get('from')
      const rawReturn = p.get('returnTo')
      if (rawReturn && rawReturn.startsWith('/') && !rawReturn.startsWith('//') && !rawReturn.includes('://')) {
        returnTo = rawReturn
      }
    }
    documentsModeRef.current = {
      mode: mode && !!deepLinkAssessmentId,
      assessmentId: mode ? deepLinkAssessmentId : null,
      from: mode ? from : null,
      returnTo: mode ? returnTo : null,
    }
  }
  const isDocumentsMode = documentsModeRef.current.mode

  const [currentStep, setCurrentStep] = useState<Step>(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const urlStep = sp.get('step')
      // Documents mode keeps its own 'evidence' view, so leave that key alone.
      if (urlStep === 'evidence') return 'evidence'
      const resolved = resolveStepKey(urlStep || '')
      if (resolved && STEPS_V2.some(s => s.key === resolved)) return resolved
    } catch { /* ignore */ }
    return 'injury_type'
  })
  const [loading, setLoading] = useState(false)
  const [generatingReport, setGeneratingReport] = useState(false)
  const [assessmentId, setAssessmentId] = useState<string | null>(documentsModeRef.current.assessmentId)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [uploadFailures, setUploadFailures] = useState<string[]>([])
  const [existingCase, setExistingCase] = useState<{ id: string; referenceCode: string | null } | null>(null)
  const [draftRestored, setDraftRestored] = useState(false)
  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [emailDeliverable, setEmailDeliverable] = useState<'unknown' | 'checking' | 'ok' | 'bad'>('unknown')
  // Step 1 duplicate check: an email/phone already on an account prompts the
  // claimant to file this new case (its own Case ID) under that account or change it.
  const [contactDuplicate, setContactDuplicate] = useState<ContactDuplicateCheck | null>(null)
  const [contactCheckPending, setContactCheckPending] = useState(false)
  const confirmedIntakeContactRef = useRef<string | null>(null)
  const [contactMethod, setContactMethod] = useState<'email' | 'phone'>('email')
  const [pendingEvidenceFiles, setPendingEvidenceFiles] = useState<Record<string, any[]>>({})
  const [evidenceReloadToken, setEvidenceReloadToken] = useState(0)
  // "Send documents" flow for the plaintiff document-upload page (CP-499).
  const [docsSent, setDocsSent] = useState(false)
  // When deep-linked with ?focus=, start on that category; plaintiff can expand.
  const [expandAllEvidenceCategories, setExpandAllEvidenceCategories] = useState(false)
  const [manageEvidence, setManageEvidence] = useState<Record<string, boolean>>({})
  // Attorney document requests, flattened to one row per requested item for the
  // "Additional Requested Documents" section.
  const [attorneyDocRequests, setAttorneyDocRequests] = useState<PlaintiffDocumentRequest[]>([])
  const refreshAttorneyDocRequests = useCallback(async () => {
    // A guest has no attorney requests to see, and the endpoint is signed-in only.
    if (!assessmentId || !hasValidAuthToken()) return
    try {
      const res = await getPlaintiffDocumentRequests(assessmentId)
      setAttorneyDocRequests(Array.isArray(res?.requests) ? res.requests : [])
    } catch {
      /* no attorney yet — the section simply stays hidden */
    }
  }, [assessmentId])
  useEffect(() => {
    void refreshAttorneyDocRequests()
  }, [refreshAttorneyDocRequests])
  const requestedDocUploadCounts = useRef<Record<string, number>>({})
  const requestedDocRows = useMemo(() => {
    type Row = {
      key: string
      label: string
      fulfilled: boolean
      uploadedCount: number
      category: string
      subcategory: string | null
      attorneyName: string | null
      requestedAt: string
      /** Request the client's note is saved on; null for specialist requests, which take no notes. */
      noteRequestId: string | null
      clientNote: string | null
    }
    const byKey = new Map<string, Row>()
    // Newest request first, so a repeated item shows its latest ask.
    for (const request of attorneyDocRequests) {
      for (const item of request.items || []) {
        const existing = byKey.get(item.key)
        if (existing) {
          existing.fulfilled = existing.fulfilled || item.fulfilled
          existing.uploadedCount = Math.max(existing.uploadedCount, item.uploadedCount || 0)
          continue
        }
        byKey.set(item.key, {
          key: item.key,
          label: item.label,
          fulfilled: item.fulfilled,
          uploadedCount: item.uploadedCount || 0,
          category: item.uploadCategory || 'other',
          subcategory: item.uploadSubcategory || null,
          attorneyName: request.attorney?.name || null,
          requestedAt: request.createdAt,
          noteRequestId: request.id.startsWith('specialist-') ? null : request.id,
          clientNote: item.clientNote || null,
        })
      }
    }
    return [...byKey.values()].sort((a, b) => Number(a.fulfilled) - Number(b.fulfilled))
  }, [attorneyDocRequests])
  const [requestNoteEditing, setRequestNoteEditing] = useState<string | null>(null)
  const [requestNoteDraft, setRequestNoteDraft] = useState('')
  const [requestNoteSaving, setRequestNoteSaving] = useState(false)
  const [requestNoteError, setRequestNoteError] = useState<string | null>(null)
  const [evidenceNotes, setEvidenceNotes] = useState<Record<string, EvidenceCategoryNote>>({})
  useEffect(() => {
    if (!assessmentId) return
    let cancelled = false
    getEvidenceNotes(assessmentId)
      .then((notes) => {
        if (!cancelled) setEvidenceNotes(notes)
      })
      .catch(() => {
        /* notes are optional; the rows still work without them */
      })
    return () => {
      cancelled = true
    }
  }, [assessmentId])
  const runNoteSave = async (save: () => Promise<void>) => {
    setRequestNoteSaving(true)
    setRequestNoteError(null)
    try {
      await save()
      setRequestNoteEditing(null)
    } catch {
      setRequestNoteError(t('plaintiffDashboard.requestedDocs.noteFailed'))
    } finally {
      setRequestNoteSaving(false)
    }
  }
  const saveRequestNote = (requestId: string, itemKey: string) =>
    runNoteSave(async () => {
      if (!assessmentId) return
      await savePlaintiffRequestItemNote(assessmentId, requestId, itemKey, requestNoteDraft.trim())
      await refreshAttorneyDocRequests()
    })
  const saveEvidenceRowNote = (category: string, label: string) =>
    runNoteSave(async () => {
      if (!assessmentId) return
      const result = await saveEvidenceNote(assessmentId, category, label, requestNoteDraft.trim())
      setEvidenceNotes((prev) => {
        const next = { ...prev }
        if (result.note) next[category] = { note: result.note, label, updatedAt: result.updatedAt || '' }
        else delete next[category]
        return next
      })
    })
  type EvidenceWarning = { fileName: string; status: string; message: string; title?: string; action?: { label: string; onClick: () => void } }
  const [evidenceWarnings, setEvidenceWarnings] = useState<Record<string, { items: EvidenceWarning[]; dismiss: (fileName: string) => void }>>({})
  // Per-category drop targets so the entire evidence row (not just the small upload
  // button) accepts dragged files, plus the category currently being dragged over.
  const evidenceDropRefs = useRef<Record<string, { current: HTMLDivElement | null }>>({})
  const getEvidenceDropRef = (cat: string) => {
    if (!evidenceDropRefs.current[cat]) evidenceDropRefs.current[cat] = { current: null }
    return evidenceDropRefs.current[cat]
  }
  const [evidenceDragCategory, setEvidenceDragCategory] = useState<string | null>(null)
  // Document-derived financial figures extracted from uploaded bills / wage docs during intake.
  // `weeklyIncome` is only populated for wage-verification docs (documented pay rate).
  const [docFinancials, setDocFinancials] = useState<Record<string, { total: number; amounts: string[]; weeklyIncome?: number }>>({})
  // The settlement band shown on the final step, straight from the valuation
  // engine. Null until it arrives, and left null if the request fails: showing
  // nothing is right, whereas the figure this replaced was a local formula that
  // contradicted the band on the very next screen.
  // Tracks which uploaded files have already been sent for extraction so we don't re-OCR them.
  const extractedFileSigRef = useRef<Map<string, { total: number; amounts: string[]; weeklyIncome?: number }>>(new Map())
  // Name-only identity consistency: the patient/person name extracted from each
  // uploaded document, used to flag when records appear to belong to different
  // people. Non-blocking — surfaces a warning the user can confirm or delete.
  const docNamesRef = useRef<Array<{ key: string; category: string; fileName: string; name: string; tokens: string[] }>>([])
  const nameSigRef = useRef<Set<string>>(new Set())
  const dismissedNameKeysRef = useRef<Set<string>>(new Set())
  const [nameWarnings, setNameWarnings] = useState<Record<string, { fileName: string; message: string }[]>>({})
  // Health-info authorization gate for medical uploads — guests only.
  // Signed-in plaintiffs already grant HIPAA at registration / complete-consent;
  // login + dashboard enforce it, and POST /v1/evidence/upload re-checks server-side.
  // A second in-page "Authorize" modal was incorrectly re-prompting them.
  const [hipaaModalOpen, setHipaaModalOpen] = useState(false)
  const [hipaaSummary, setHipaaSummary] = useState('')
  const [hipaaAgreed, setHipaaAgreed] = useState(false)
  const [hipaaAuthorized, setHipaaAuthorized] = useState<boolean>(() => {
    try {
      if (localStorage.getItem('consent_read_hipaa') === 'true') return true
      if (hasValidAuthToken()) return true
    } catch {
      /* ignore */
    }
    return false
  })
  // One-time "we are not a law firm" acknowledgement, shown alongside the first
  // question rather than on a screen of its own. Kept outside the draft so
  // "Start over" and ?fresh=1 do not nag a returning claimant, and so no answer
  // can be given before it is ticked.
  // Whether the "what kind of incident was it?" panel is showing. Opened by
  // picking a type that has subtypes, and by re-picking one to change the answer.
  const [subtypePanelOpen, setSubtypePanelOpen] = useState(false)
  const isPhone = useIsPhone()
  const [dateInputFocused, setDateInputFocused] = useState(false)
  // The option just picked, held for the moment between the click and the panel
  // collapsing so the choice can be confirmed on screen.
  const [subtypeConfirming, setSubtypeConfirming] = useState<string | null>(null)
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const validateAndNextRef = useRef<() => void>(() => {})
  useEffect(() => () => { if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current) }, [])
  const [returnToReviewFromStep, setReturnToReviewFromStep] = useState<Step | null>(null)
  const [customDate, setCustomDate] = useState('')
  const [detectedLocation, setDetectedLocation] = useState<{ city: string; county: string; state: string } | null>(null)
  const [locationAccepted, setLocationAccepted] = useState(false)
  // AI narrative extraction: status and last result.
  const [detecting, setDetecting] = useState(false)
  const [detection, setDetection] = useState<IncidentExtraction | null>(null)
  const [detectionDismissed, setDetectionDismissed] = useState(false)
  const [detectionError, setDetectionError] = useState(false)
  // What the narrative actually wrote into the form, so the claimant can see
  // each value and clear any one of them.
  const [autoFilled, setAutoFilled] = useState<AutoFilledField[]>([])
  // The last narrative we sent. Detection runs on a debounce as the claimant
  // types, and without this every re-render of the same text would spend
  // another model call.
  const detectionAttemptRef = useRef('')
  // Increments per request so a slow earlier response cannot overwrite the
  // result for text the claimant has since replaced.
  const detectionRunIdRef = useRef(0)
  // Detection is for what the claimant writes now, not for a narrative restored
  // from a saved draft — resuming a draft should not spend a model call.
  const narrativeTypedRef = useRef(false)
  const [solPreview, setSolPreview] = useState<any>(null)
  const [solPreviewError, setSolPreviewError] = useState<string | null>(null)
  const [furthestReachedStepIndex, setFurthestReachedStepIndex] = useState(0)

  const [formData, setFormData] = useState({
    injuredParty: 'self' as 'self' | 'child' | 'dependent' | 'deceased',
    injuryType: '' as string,
    incidentSubtype: '' as string,
    otherInjuryDescription: '' as string,
    claimType: '' as string,
    incidentDate: '',
    incidentDatePreset: '' as string,
    venue: { state: '', county: '', city: '', zip: '' },
    narrative: '' as string,
    injurySeverity: '' as string,
    // Initial-care screen: where the plaintiff FIRST received care (facility),
    // whether EMS/ambulance responded, and how soon after the incident. Kept
    // distinct from the detailed per-region treatments captured later.
    medicalTreatment: [] as string[],
    emsResponded: '' as string,
    initialCareTiming: '' as string,
    injuryDetails: {
      priorInjury: '' as string,
      bodyParts: [] as string[],
      bodyPartSeverity: {} as Record<string, string>,
      bodyPartsOther: '' as string,
      imaging: [] as string[],
      surgeryStatus: '' as string,
      procedures: [] as string[],
      futureTreatment: [] as string[],
      concussionSymptoms: [] as string[],
      lifestyleImpact: [] as string[],
      lifestyleOther: '' as string,
      symptomFrequency: '' as string,
      symptomTrend: '' as string,
      shoulderFindings: [] as string[],
      backFindings: [] as string[],
      diagnoses: [] as string[],
      currentSymptoms: [] as string[],
      otherSymptomDescription: '' as string,
      recoveryStatus: '' as string,
      // Optional self-rated recovery (0-100) and current treatment status —
      // richer recovery signal captured alongside recoveryStatus.
      recoveryPercent: null as number | null,
      treatmentStatus: '' as string,
      // Per-area daily-life follow-ups: { areaId: string[] } (e.g. work -> [reduced_hours]).
      lifeImpactDetail: {} as Record<string, string[]>,
      biggestImpact: '' as string,
      // Structured, provenance-tagged per-region answers from the dynamic Step 3
      // cards (see DynamicInjuryCards / injuryQuestionLibrary). Rides along in the
      // submitted payload; the flat legacy fields above are derived from it.
      regionDetail: {} as RegionDetailMap,
      // Answers for the non-body-part case modules (toxic exposure, med-mal,
      // wrongful death, dog bite). See caseTypeIntake / CaseTypeIntakePanel.
      caseTypeDetail: {} as Record<string, any>,
    },
    branch: {} as Record<string, any>,
    contact: { email: '', phone: '' },
    casePosture: {} as Record<string, any>,
    insuranceCoverage: {
      healthCoverage: '' as '' | 'yes' | 'no' | 'unsure',
      otherPartyInsured: '' as '' | 'yes' | 'no' | 'unsure',
      coverageTypes: [] as string[],
      medicarePlanType: '' as '' | 'original' | 'advantage' | 'unsure',
      healthInsurancePaid: '' as string,
      outOfPocketRange: '' as string,
      billPaymentSources: [] as string[],
      defendantCoverageLimits: '' as string,
      accidentExpenses: [] as string[],
      medicalBillRange: '' as string,
      medicalBillExact: '' as string,
      billsComplete: '' as '' | 'yes' | 'no',
      futureMedicalRange: '' as string,
      umUimCoverage: '' as string,
      pipCoverage: '' as string,
      medPayCoverage: '' as string,
      plaintiffAutoCarrier: '' as string,
    },
    consents: { tos: false, privacy: false, ml_use: false }
  })
  injuredPartyRef.current = formData.injuredParty

  // A detection response lands a second or two after the request, by which time
  // the claimant may have answered one of the fields it wants to fill. Deciding
  // from the closure's `formData` would read the form as it was while they were
  // still typing and overwrite that answer; this always holds the current one.
  const formDataRef = useRef(formData)
  formDataRef.current = formData

  const activeSteps = STEPS_V2
  const draftKey = 'intake_quick_draft_v2'
  const hiddenSteps = HIDDEN_STEPS_BY_INJURY[formData.injuryType] || []
  const visibleSteps = activeSteps.filter(s => !hiddenSteps.includes(s.key))
  const currentStepIndex = visibleSteps.findIndex(s => s.key === currentStep)
  // Fraction (0..1) of the gating fields answered on a given step. Drives a
  // progress bar that fills as the claimant types/selects rather than only
  // jumping when they advance. Steps the user has already passed count as fully
  // complete (they cleared validation to get here); steps ahead count as 0.
  const stepFieldFraction = (stepKey: Step): number => {
    switch (stepKey) {
      case 'injury_type': {
        const needsSubtype = !!formData.injuryType && hasIncidentSubtypes(formData.injuryType)
        const subtypeOk = needsSubtype
          ? (INCIDENT_SUBTYPE_FREE_TEXT.has(formData.injuryType)
              ? !!formData.otherInjuryDescription.trim()
              : !!formData.incidentSubtype)
          : true
        const preset = formData.incidentDatePreset
        const dateOk = !!preset && (preset === 'custom' ? !!customDate : preset === 'month_year' ? !!formData.incidentDate : true)
        const checks = [
          !!formData.injuryType,
          ...(needsSubtype ? [subtypeOk] : []),
          dateOk,
          !!formData.venue.state && !!formData.venue.county?.trim(),
        ]
        return checks.filter(Boolean).length / checks.length
      }
      case 'injury_severity': {
        const checks = [!!formData.injurySeverity, formData.medicalTreatment.length > 0, !!formData.insuranceCoverage.medicalBillRange, !!formData.casePosture.faultBelief, !!formData.casePosture.attorneyStatus]
        return checks.filter(Boolean).length / checks.length
      }
      case 'consent': {
        const c = formData.consents || {}
        const checks = [!!c.tos, !!c.privacy, !!c.ml_use]
        return checks.filter(Boolean).length / checks.length
      }
      default:
        return 0
    }
  }
  const completedFraction = visibleSteps.reduce((sum, step, index) => {
    if (index < currentStepIndex) return sum + 1
    if (index === currentStepIndex) return sum + stepFieldFraction(step.key)
    return sum
  }, 0)
  const progressPercent = currentStepIndex === visibleSteps.length - 1
    // On the final step the claimant has answered every question; the only thing
    // left is ticking the consent gate, which isn't a "question". Show a full bar
    // so "Step N of N" doesn't read as still-incomplete (CP-569).
    ? 100
    : Math.max(
        // Keep a little bar showing on step 1 even before anything is filled.
        Math.round((currentStepIndex / visibleSteps.length) * 100) + 2,
        Math.round((completedFraction / visibleSteps.length) * 100),
      )
  const uploadedEvidenceCount = Object.values(pendingEvidenceFiles).reduce((total, files) => total + (Array.isArray(files) ? files.length : 0), 0)

  // --- Draft autosave: nothing used to be saved until final submit, so a refresh lost all 15 steps. ---
  const draftLoadedRef = useRef(false)
  useEffect(() => {
    // Documents mode is a focused view over an existing case; skip lead/draft
    // resume so it never overwrites the deep-linked assessment or its evidence.
    if (isDocumentsMode) {
      draftLoadedRef.current = true
      return
    }
    // Resume from an emailed/SMS "return later" link (?lead=<id>) on any device.
    const leadParam = new URLSearchParams(window.location.search).get('lead')
    if (leadParam) {
      void (async () => {
        try {
          const lead = await getIntakeLead(leadParam)
          const snap: any = lead?.formSnapshot
          const hasSnapshot = snap && typeof snap === 'object' && Object.keys(snap).length > 0
          const { customDate: snapCustomDate, ...answers } = hasSnapshot ? snap : {}

          // Always restore the email/phone the user already provided (they returned
          // via a link sent to that contact) plus any saved answers. The snapshot
          // never stores contact, so pull it from the lead's own columns — this way
          // it rehydrates even if the user left right after entering contact info,
          // before answering anything else. Consents are legal confirmations, not
          // answers, so they are always re-collected.
          setFormData(prev => ({
            ...prev,
            ...answers,
            venue: { ...prev.venue, ...(answers.venue || {}) },
            injuryDetails: { ...prev.injuryDetails, ...(answers.injuryDetails || {}) },
            insuranceCoverage: { ...prev.insuranceCoverage, ...(answers.insuranceCoverage || {}) },
            contact: {
              ...prev.contact,
              ...(lead.email ? { email: lead.email } : {}),
              ...(lead.phone ? { phone: lead.phone } : {}),
            },
            consents: { tos: false, privacy: false, ml_use: false },
          }))
          if (typeof snapCustomDate === 'string') setCustomDate(snapCustomDate)
          const hidden = HIDDEN_STEPS_BY_INJURY[snap?.injuryType] || []
          const validKeys = activeSteps.map(s => s.key).filter(key => !hidden.includes(key))
          // A step in the URL (shared/copied assessment link) wins over the lead's
          // last saved step so reopening the same URL lands on that step (CP-518).
          const urlStepRaw = new URLSearchParams(window.location.search).get('step') || ''
          const urlStep = resolveStepKey(urlStepRaw)
          const leadStep = typeof lead.currentStep === 'string'
            ? resolveStepKey(lead.currentStep)
            : undefined
          const restoredStep = (urlStep && validKeys.includes(urlStep as Step)) ? urlStep : leadStep
          if (restoredStep && validKeys.includes(restoredStep as Step)) {
            setCurrentStep(restoredStep as Step)
          }
          // Merge a same-device local draft when it belongs to this lead so form
          // fields that hadn't synced yet aren't lost on resume.
          try {
            const raw = localStorage.getItem(draftKey)
            if (raw) {
              const draft = JSON.parse(raw)
              if (draft?.leadId === lead.id && draft.formData?.injuryType) {
                setFormData(prev => ({
                  ...prev,
                  ...draft.formData,
                  venue: { ...prev.venue, ...(draft.formData.venue || {}) },
                  injuryDetails: { ...prev.injuryDetails, ...(draft.formData.injuryDetails || {}) },
                  insuranceCoverage: { ...prev.insuranceCoverage, ...(draft.formData.insuranceCoverage || {}) },
                  contact: { ...prev.contact, ...(draft.formData.contact || {}) },
                  consents: { tos: false, privacy: false, ml_use: false },
                }))
                if (typeof draft.customDate === 'string') setCustomDate(draft.customDate)
                if (typeof draft.furthestReachedStepIndex === 'number') {
                  setFurthestReachedStepIndex(Math.min(draft.furthestReachedStepIndex, STEPS_V2.length - 1))
                }
              }
            }
          } catch { /* ignore corrupt draft */ }
          // Track the lead id so continued progress updates the same lead instead
          // of spawning a duplicate.
          leadIdRef.current = lead.id
          if (hasSnapshot) setDraftRestored(true)
        } catch {
          /* invalid or expired link; fall through to a fresh start */
        } finally {
          draftLoadedRef.current = true
        }
      })()
      return
    }

    // "Free case assessment" routes through /assessment/start → /assess?fresh=1 to
    // signal an intentional new start. Without honoring it, a returning/new user on
    // a device that already has a browser-global draft was dropped onto their old
    // step instead of step 1 (#214). Clear the draft and start at the first step.
    if (new URLSearchParams(window.location.search).get('fresh') === '1') {
      try { localStorage.removeItem(draftKey) } catch { /* ignore */ }
      setCurrentStep('injury_type')
      setFurthestReachedStepIndex(0)
      draftLoadedRef.current = true
      recordIntakeVisit()
      // A case-type link from the home page answers the first question already.
      const preset = caseTypePreset(new URLSearchParams(window.location.search).get('type'))
      if (preset) {
        setFormData(prev => ({
          ...prev,
          injuryType: preset.injuryType,
          claimType: injuryTypeToClaimType(preset.injuryType),
          incidentSubtype: preset.incidentSubtype,
          branch: {},
        }))
        setSubtypePanelOpen(!preset.incidentSubtype && hasIncidentSubtypes(preset.injuryType))
      }
      // Drop the one-shot ?fresh flag so a later refresh mid-assessment doesn't
      // wipe the in-progress draft we start saving below.
      try {
        const url = new URL(window.location.href)
        url.searchParams.delete('fresh')
        url.searchParams.delete('type')
        window.history.replaceState(null, '', url.pathname + url.search + url.hash)
      } catch { /* ignore */ }
      return
    }

    let resumedDraft = false
    try {
      const raw = localStorage.getItem(draftKey)
      if (raw) {
        const draft = JSON.parse(raw)
        if (draft && typeof draft === 'object' && draft.formData?.injuryType) {
          resumedDraft = true
          setFormData(prev => ({
            ...prev,
            ...draft.formData,
            venue: { ...prev.venue, ...(draft.formData.venue || {}) },
            injuryDetails: { ...prev.injuryDetails, ...(draft.formData.injuryDetails || {}) },
            insuranceCoverage: { ...prev.insuranceCoverage, ...(draft.formData.insuranceCoverage || {}) },
            contact: { ...prev.contact, ...(draft.formData.contact || {}) },
            // Consents are confirmations, not answers — always re-confirm on resume.
            consents: { tos: false, privacy: false, ml_use: false },
          }))
          if (typeof draft.customDate === 'string') setCustomDate(draft.customDate)
          const hidden = HIDDEN_STEPS_BY_INJURY[draft.formData.injuryType] || []
          const validKeys = activeSteps.map(s => s.key).filter(key => !hidden.includes(key))
          // A step explicitly present in the URL (a copied/shared link) takes
          // precedence over the draft's own saved step, so pasting the link into a
          // fresh tab resumes at the same step instead of the draft's last step
          // (CP-518). Fall back to the draft step when the URL has no ?step=.
          const urlStepRaw = new URLSearchParams(window.location.search).get('step') || ''
          const urlStep = resolveStepKey(urlStepRaw)
          const draftStep = typeof draft.currentStep === 'string'
            ? resolveStepKey(draft.currentStep)
            : undefined
          const restoredStep = (urlStep && validKeys.includes(urlStep as Step)) ? urlStep : draftStep
          if (restoredStep && validKeys.includes(restoredStep as Step)) {
            setCurrentStep(restoredStep as Step)
          }
          if (typeof draft.furthestReachedStepIndex === 'number') {
            setFurthestReachedStepIndex(Math.min(draft.furthestReachedStepIndex, STEPS_V2.length - 1))
          }
          if (typeof draft.leadId === 'string' && draft.leadId) {
            leadIdRef.current = draft.leadId
          }
          setDraftRestored(true)
        }
      }
    } catch {
      /* corrupt draft or storage unavailable */
    } finally {
      draftLoadedRef.current = true
    }
    // A plain /assess with nothing to resume is a fresh start too.
    if (!resumedDraft) recordIntakeVisit()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!draftLoadedRef.current || !formData.injuryType) return
    const handle = setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({ formData, currentStep, customDate, furthestReachedStepIndex, leadId: leadIdRef.current, savedAt: Date.now() })
        )
      } catch {
        /* ignore quota / private mode */
      }
    }, 400)
    return () => clearTimeout(handle)
  }, [formData, currentStep, customDate, furthestReachedStepIndex])

  // When an assessment id is present (a resumed/edited case, or one that already
  // has server-persisted evidence), load its uploaded files once and merge them
  // into pendingEvidenceFiles grouped by category. This ensures verification
  // factors and summaries recognize bills/records uploaded and OCR'd in a prior
  // session — not just files queued during the current session. Files queued
  // this session (temp_ ids with a rawFile) are preserved and de-duplicated.
  const loadedEvidenceAssessmentRef = useRef<string | null>(null)
  useEffect(() => {
    if (!assessmentId || loadedEvidenceAssessmentRef.current === assessmentId) return
    loadedEvidenceAssessmentRef.current = assessmentId
    let cancelled = false
    void (async () => {
      try {
        const serverFiles: any[] = await getEvidenceFiles(assessmentId)
        if (cancelled || !Array.isArray(serverFiles) || serverFiles.length === 0) return
        const byCategory: Record<string, any[]> = {}
        for (const file of serverFiles) {
          const cat = supportingDocCategory(file?.category)
          ;(byCategory[cat] ||= []).push(file)
        }
        setPendingEvidenceFiles((prev) => {
          const next: Record<string, any[]> = { ...prev }
          for (const [cat, files] of Object.entries(byCategory)) {
            const existing = Array.isArray(prev[cat]) ? prev[cat] : []
            const existingIds = new Set(existing.map((f) => f?.id))
            const merged = [...existing, ...files.filter((f) => !existingIds.has(f?.id))]
            next[cat] = merged
          }
          return next
        })

        // Seed financial aggregates from already-OCR'd server files so the
        // damages/review money figures reflect prior-session extractions.
        const parseAmounts = (raw: unknown): string[] => {
          if (Array.isArray(raw)) return raw.map(String)
          if (typeof raw === 'string') {
            try { const p = JSON.parse(raw); return Array.isArray(p) ? p.map(String) : [] } catch { return [] }
          }
          return []
        }
        // The documented pay rate is persisted inside ExtractedData.entities.wage.
        const parseWeeklyIncome = (raw: unknown): number => {
          let entities: any = raw
          if (typeof raw === 'string') {
            try { entities = JSON.parse(raw) } catch { return 0 }
          }
          return Number(entities?.wage?.weeklyIncome) || 0
        }
        setDocFinancials((prev) => {
          const next = { ...prev }
          for (const cat of FINANCIAL_DOC_CATEGORIES) {
            const files = byCategory[cat]
            if (!files || files.length === 0) continue
            const agg = files.reduce(
              (acc, file) => {
                const ext = file?.extractedData?.[0]
                const total = Number(ext?.totalAmount) || 0
                if (total > 0) {
                  acc.total += total
                  acc.amounts.push(...parseAmounts(ext?.dollarAmounts))
                }
                acc.weeklyIncome = Math.max(acc.weeklyIncome, parseWeeklyIncome(ext?.entities))
                return acc
              },
              { total: 0, amounts: [] as string[], weeklyIncome: 0 },
            )
            // Don't overwrite a richer current-session extraction with an empty one.
            const hasNewData = agg.total > 0 || agg.weeklyIncome > 0
            const hasCurrentData = !!(prev[cat]?.total) || !!(prev[cat]?.weeklyIncome)
            if (hasNewData && !hasCurrentData) next[cat] = agg
          }
          return next
        })
      } catch {
        // Best-effort: a failed load just leaves the current-session state intact.
      }
    })()
    return () => { cancelled = true }
  }, [assessmentId])

  // v2 asks fault inline as "who was at fault?" (branch.faultParty) on the incident
  // screen. Mirror it into casePosture.faultBelief so the estimate's liability mapping
  // still reflects comparative fault without the full legal screen.
  useEffect(() => {
    const fp = formData.branch.faultParty
    const mapped = fp === 'other_driver' ? 'other_party' : fp === 'shared' ? 'shared_fault' : fp === 'not_sure' ? 'not_sure' : ''
    if (mapped && formData.casePosture.faultBelief !== mapped) {
      setFormData(prev => ({ ...prev, casePosture: { ...prev.casePosture, faultBelief: mapped } }))
    }
  }, [formData.branch.faultParty])

  const clearDraft = () => {
    try {
      localStorage.removeItem(draftKey)
    } catch {
      /* ignore */
    }
    clearSubmitIdempotencyKey()
  }

  const discardDraftAndRestart = () => {
    clearDraft()
    // Prevent the auto-save effect from re-writing the draft before the navigation
    // completes by marking the draft as not yet loaded (guards the save effect).
    draftLoadedRef.current = false
    // Navigate to the intake path with only ?fresh=1 — stripping any ?lead= or
    // other query params so the init effect cannot restore the old session from
    // the server or localStorage.
    window.location.href = window.location.pathname + '?fresh=1'
  }

  // --- Server-side partial lead: once contact info exists, mirror progress to the API
  // so the team can follow up even if the intake is abandoned before final submit. ---
  const leadIdRef = useRef<string | null>(null)
  const leadSyncInFlightRef = useRef(false)
  const leadCaptcha = useTurnstile()

  const buildLeadSnapshot = (): Record<string, unknown> => {
    const { consents: _consents, contact: _contact, ...answers } = formData
    return { ...answers, customDate }
  }

  const syncLead = async (overrides: Partial<IntakeLeadPayload> = {}) => {
    const email = formData.contact.email.trim()
    const phone = formData.contact.phone.trim()
    if (!leadIdRef.current && !email && !phone) return
    // Progress pings may be dropped while a sync is in flight, but never the completion link.
    if (leadSyncInFlightRef.current && overrides.status !== 'completed') return
    leadSyncInFlightRef.current = true
    try {
      const payload: IntakeLeadPayload = {
        email,
        phone,
        injuryType: formData.injuryType,
        venueState: formData.venue.state,
        venueCounty: formData.venue.county,
        currentStep,
        formSnapshot: buildLeadSnapshot(),
        // The SMS disclosure renders unconditionally beside the phone field, so
        // any number sent from here was entered under it.
        ...(phone ? { smsConsent: { version: SMS_CONSENT_VERSION, locale: language } } : {}),
        ...overrides,
      }
      if (leadIdRef.current) {
        await updateIntakeLead(leadIdRef.current, payload)
      } else {
        const captchaToken = await leadCaptcha.takeToken()
        // Turnstile is on but has not produced a token yet; the next sync retries.
        if (captchaToken === null) return
        leadIdRef.current = await createIntakeLead(payload, captchaToken)
      }
      // Reflect the lead id in the URL so a copied/shared link can rehydrate the
      // wizard from the server snapshot in any browser or incognito tab (#15).
      // The ?lead= handler at mount restores the saved answers.
      if (leadIdRef.current && typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        if (url.searchParams.get('lead') !== leadIdRef.current) {
          url.searchParams.set('lead', leadIdRef.current)
          window.history.replaceState(window.history.state, '', url.toString())
        }
      }
    } catch {
      /* lead capture is best-effort; never block the wizard */
    } finally {
      leadSyncInFlightRef.current = false
    }
  }

  // Persist the "save your progress" contact info as soon as the user finishes
  // typing it (on blur), instead of only when they click Next. This makes the
  // email/phone capture work even if they don't advance past this step.
  const saveContactProgress = () => {
    const email = formData.contact.email.trim()
    const phone = formData.contact.phone.trim()
    if (!email && !phone) return
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return
    if (phone && validatePhoneField(phone)) return
    void syncLead()
  }

  // Keep the server lead in sync as the user moves through later steps.
  useEffect(() => {
    if (!leadIdRef.current) return
    void syncLead()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep])

  useEffect(() => {
    if (currentStepIndex >= 0) {
      setFurthestReachedStepIndex((previous) => Math.max(previous, currentStepIndex))
    }
    // Persist step in URL so a copied link resumes at the same step.
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.get('step') !== currentStep) {
        url.searchParams.set('step', currentStep)
        window.history.replaceState(window.history.state, '', url.toString())
      }
    } catch { /* ignore */ }
  }, [currentStepIndex, currentStep])

  // Results liability tips deep-link with ?focus=<category> — scroll that upload
  // row into view once the Supporting Documents step is on screen.
  useEffect(() => {
    if (currentStep !== 'evidence') return
    let focus = ''
    try {
      focus = new URLSearchParams(window.location.search).get('focus') || ''
    } catch { /* ignore */ }
    if (!focus) return
    const timer = window.setTimeout(() => {
      const el = document.querySelector(`[data-evidence-category="${CSS.escape(focus)}"]`) as HTMLElement | null
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('ring-2', 'ring-brand-400', 'ring-offset-2')
      window.setTimeout(() => {
        el.classList.remove('ring-2', 'ring-brand-400', 'ring-offset-2')
      }, 2200)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [currentStep])

  // Review cards can ask for a section further down the step; read by the
  // step-change scroll.
  const reviewJumpRef = useRef<string | null>(null)

  const editReviewStep = (step: Step, anchorId?: string) => {
    // Several review categories are folded into a host screen; jump to the host
    // so currentStepIndex stays valid and "return to review" still works.
    const target = V2_MERGED_INTO[step] ?? step
    reviewJumpRef.current = anchorId ?? null
    setReturnToReviewFromStep(target)
    setCurrentStep(target)
  }

  // The step panel scrolls internally on desktop; reset it so each step starts at
  // the top. On mobile the panel is a normal block (the page scrolls), so reset the
  // window scroll too — otherwise a new step can start mid-page.
  const stepScrollRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    // Dismiss the on-screen keyboard first. Arriving on a step with a text
    // field still focused (e.g. the Step 2 description box) keeps the mobile
    // keyboard up; on iOS the keyboard offsets the visual viewport and shrinks
    // the dvh-sized <main>, so the window is left scrolled past the content
    // and the new step reads as a blank white screen until the user scrolls.
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) active.blur()
    const jumpTo = reviewJumpRef.current
    reviewJumpRef.current = null
    const scrollTop = () => {
      const jumpEl = jumpTo ? document.getElementById(jumpTo) : null
      if (jumpEl) {
        jumpEl.scrollIntoView({ block: 'start' })
        return
      }
      // Plain assignment rather than scrollTo({behavior:'instant'}): an unknown
      // enum value throws a TypeError, which would abort this function before
      // the containers below were reset.
      window.scrollTo(0, 0)
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0

      // Walk up from the step panel and reset anything that actually scrolls.
      // Earlier passes at CP-503 named containers one at a time (<main>, the
      // step panel) and kept missing whichever one was carrying the offset for
      // a given step; the ancestor walk cannot miss one, because it asks the
      // element rather than assuming.
      for (
        let node: HTMLElement | null = stepScrollRef.current;
        node;
        node = node.parentElement
      ) {
        if (node.scrollHeight > node.clientHeight && node.scrollTop !== 0) {
          node.scrollTop = 0
        }
      }
    }
    scrollTop()
    requestAnimationFrame(scrollTop)
    // Heavy steps (e.g. insurance / legal) may not finish layout within a
    // single frame. Multiple timeouts catch late reflows that push the
    // viewport down; the last one runs after the iOS keyboard-close
    // animation (~400ms) has restored the visual viewport.
    const t1 = setTimeout(scrollTop, 80)
    const t2 = setTimeout(scrollTop, 300)
    const t3 = setTimeout(scrollTop, 650)
    setSubtypePanelOpen(false)
    setSubtypeConfirming(null)
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3) }
  }, [currentStep])

  // Keep validation errors in one consistent place (top of the step) and bring it into view.
  const errorSummaryRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      errorSummaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [errors])

  // Keep the fixed mobile Back/Next bar above the on-screen keyboard. iOS anchors
  // `position: fixed; bottom: 0` to the *layout* viewport, so when the keyboard
  // opens (e.g. focusing a text field on the injury-details step) the bar slides
  // underneath it and appears to vanish. The VisualViewport API reports the
  // keyboard overlap; we translate the bar up by that amount so it stays visible.
  const navBarRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : undefined
    if (!vv) return
    // The lift exists solely to keep the bar above the on-screen keyboard. It must
    // therefore fire ONLY while a text field is focused (the only time the keyboard
    // is up). Otherwise the same viewport `resize`/`scroll` events that iOS emits
    // when the toolbar collapses or the page scrolls — e.g. when expanding the
    // "Additional information" section on step 3 — compute a phantom overlap and
    // translate the bar up off its position, so Back/Next appear to vanish.
    const keyboardIsUp = () => {
      const ae = document.activeElement as HTMLElement | null
      if (!ae) return false
      const tag = ae.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || ae.isContentEditable === true
    }
    const apply = () => {
      const el = navBarRef.current
      if (!el) return
      // Only lift on mobile widths where the bar is `fixed`; at sm+ (>=640px) it
      // is a static, in-flow element and must never be transformed.
      const isMobile = window.matchMedia('(max-width: 639px)').matches
      const overlap =
        isMobile && keyboardIsUp()
          ? Math.max(0, window.innerHeight - (vv.height + vv.offsetTop))
          : 0
      el.style.transform = overlap > 1 ? `translateY(-${Math.round(overlap)}px)` : ''
    }
    apply()
    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    // Blur/focus don't emit a visualViewport event on their own, so re-evaluate on
    // focus changes too — this snaps the bar back down the instant a field is blurred.
    document.addEventListener('focusin', apply)
    document.addEventListener('focusout', apply)
    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
      document.removeEventListener('focusin', apply)
      document.removeEventListener('focusout', apply)
      if (navBarRef.current) navBarRef.current.style.transform = ''
    }
  }, [])

  // Prefetch the IP-based location as soon as the wizard mounts (not when the user
  // first reaches the "when/where" step). Resolving it ahead of time means step 2
  // renders in its final state on first paint, instead of swapping the location
  // fields for the "we detected your location" banner mid-view — which read as a jump.
  // The ref guard runs the lookup once. We intentionally do NOT cancel the in-flight
  // fetch on effect cleanup: under React StrictMode the cleanup fires between the
  // double-invoked mount effects, and cancelling there would discard the only request,
  // leaving the banner to never resolve. A late setState after a real unmount is a
  // harmless no-op.
  const geoRequestedRef = useRef(false)
  useEffect(() => {
    if (geoRequestedRef.current || formData.venue.state) return
    geoRequestedRef.current = true
    fetch('https://ipapi.co/json/')
      .then(r => r.json())
      .then(async data => {
        // Only pre-fill for US locations. Foreign region codes can collide with
        // US state codes (e.g. Western Australia "WA" → Washington, Bhopal "MP"),
        // which would surface a wrong/partial banner that fills city but not a
        // valid US state/county (#13).
        const country = String(data.country_code || data.country || '').toUpperCase()
        if (country && country !== 'US') return
        const city = data.city || ''
        // Resolve a valid 2-letter US state code. ipapi sometimes returns an empty
        // or non-standard region_code, which previously left the state blank after
        // "Use this location". Fall back to mapping the full region name, and drop
        // anything that isn't a known US state (e.g. international locations).
        const rawCode = String(data.region_code || '').toUpperCase()
        const regionName = String(data.region || '').trim().toLowerCase()
        const state =
          US_STATES.find(s => s.code === rawCode)?.code ||
          (regionName ? US_STATES.find(s => s.name.toLowerCase() === regionName)?.code : undefined) ||
          ''
        // Without a resolvable US state there's nothing useful to pre-fill; let the
        // user select manually rather than showing a banner that can't fill state.
        if (!state) return
        let county = sanitizeDetectedCounty(state, data.county || '')
        // ipapi rarely returns a county; resolve it from coordinates via the
        // free FCC census area API so "Use this location" can fill county too.
        if (!county && data.latitude && data.longitude) {
          try {
            const fcc = await fetch(
              `https://geo.fcc.gov/api/census/area?lat=${data.latitude}&lon=${data.longitude}&format=json`,
            ).then(r => r.json())
            const result = fcc?.results?.[0]
            if (result?.county_name) {
              county = sanitizeDetectedCounty(result.state_code || state, result.county_name)
            }
          } catch {
            /* fall back to no county — user can pick it manually */
          }
        }
        setDetectedLocation({ city, county, state })
      })
      .catch(() => {})
  }, [formData.venue.state])

  // Verify the email's domain can actually receive mail (debounced). This catches
  // plausibly-formatted but non-deliverable domains (e.g. typo'd custom domains)
  // that format/typo checks can't. Network failures never block the user.
  useEffect(() => {
    const email = formData.contact.email.trim()
    const at = email.lastIndexOf('@')
    const validFormat = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    if (!validFormat) {
      setEmailDeliverable('unknown')
      return
    }
    const domain = email.slice(at + 1).toLowerCase()
    if (COMMON_EMAIL_DOMAINS.includes(domain)) {
      setEmailDeliverable('ok')
      return
    }
    let cancelled = false
    setEmailDeliverable('checking')
    const handle = setTimeout(async () => {
      const ok = await domainCanReceiveMail(domain)
      if (!cancelled) setEmailDeliverable(ok ? 'ok' : 'bad')
    }, 500)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [formData.contact.email])

  useEffect(() => {
    const incidentDate =
      formData.incidentDatePreset === 'custom' ? customDate : formData.incidentDate
    const claimType = formData.claimType || injuryTypeToClaimType(formData.injuryType)
    if (!incidentDate || !formData.venue.state || !claimType) {
      setSolPreview(null)
      setSolPreviewError(null)
      return
    }

    let cancelled = false
    calculateSOL(incidentDate, { state: formData.venue.state, county: formData.venue.county || undefined }, claimType, {
      facts: {
        intakeData: {
          injuredParty: formData.injuredParty,
          incidentDateApproximate: formData.incidentDatePreset === 'month_year',
          branch: { defendantType: formData.branch.defendantType },
        },
      },
    })
      .then((data) => {
        if (cancelled) return
        setSolPreview(data)
        setSolPreviewError(null)
      })
      .catch((error: any) => {
        if (cancelled) return
        setSolPreview(null)
        setSolPreviewError(error?.response?.data?.error || tx('sol_unableCalc'))
      })

    return () => {
      cancelled = true
    }
  }, [customDate, formData.branch.defendantType, formData.claimType, formData.incidentDate, formData.incidentDatePreset, formData.injuredParty, formData.injuryType, formData.venue.county, formData.venue.state])

  /** Forget the "filled in from your description" mark once the claimant edits that field. */
  const clearAutoFillMarks = (keys: string[]) => {
    if (!keys.length) return
    setAutoFilled(prev => (prev.length ? prev.filter(f => !keys.includes(f.key)) : prev))
  }

  const updateForm = (updates: Partial<typeof formData>) => {
    setFormData(prev => ({ ...prev, ...updates }))
    setErrors({})
    // Once the claimant edits a field themselves it is no longer something the
    // narrative filled in for them. Keys that were never auto-filled simply do
    // not match, so this needs no list of its own to stay in sync.
    clearAutoFillMarks([
      ...Object.keys(updates),
      ...('injuryDetails' in updates ? ['bodyParts'] : []),
    ])
  }

  const updateVenue = (venueUpdates: Partial<typeof formData.venue>) => {
    setFormData(prev => ({
      ...prev,
      venue: { ...prev.venue, ...venueUpdates },
    }))
    setErrors({})
    clearAutoFillMarks(['venue'])
  }

  // ZIP is the primary way to give a location; it resolves to the state and
  // county routing needs. A ZIP crossing a county line offers those counties.
  const [zipLookup, setZipLookup] = useState<{ status: 'idle' | 'loading' | 'found' | 'unknown'; counties: string[] }>({ status: 'idle', counties: [] })
  const [manualLocation, setManualLocation] = useState(false)
  const latestZipRef = useRef('')
  const zipFilledVenueRef = useRef(false)
  const changeZip = async (raw: string) => {
    const zip = raw.replace(/\D/g, '').slice(0, 5)
    latestZipRef.current = zip
    // State and county from an earlier ZIP no longer describe this one. Picks made
    // by hand in the dropdowns are the claimant's own and stay.
    if (zipFilledVenueRef.current) {
      zipFilledVenueRef.current = false
      updateVenue({ zip, state: '', county: '', city: '' })
    } else {
      updateVenue({ zip })
    }
    if (zip.length < 5) {
      setZipLookup({ status: 'idle', counties: [] })
      return
    }
    setZipLookup({ status: 'loading', counties: [] })
    let result: Awaited<ReturnType<typeof lookupZipCounties>> = null
    try {
      result = await lookupZipCounties(zip)
    } catch {
      result = null
    }
    if (latestZipRef.current !== zip) return
    if (!result) {
      setZipLookup({ status: 'unknown', counties: [] })
      setManualLocation(true)
      return
    }
    const counties = Array.from(new Set(
      result.counties
        .filter((c) => c.state === result!.state)
        .map((c) => sanitizeDetectedCounty(result!.state, c.county))
        .filter(Boolean)
    ))
    const stateChanged = formData.venue.state !== result.state
    updateVenue({
      state: result.state,
      county: counties.length === 1 ? counties[0] : '',
      ...(stateChanged ? { city: '' } : {}),
    })
    zipFilledVenueRef.current = true
    setZipLookup({ status: 'found', counties })
    if (counties.length === 0) setManualLocation(true)
  }

  const setBranch = (key: string, value: any) => {
    setFormData(prev => {
      // Re-selecting the same single-select value clears it (toggle off). Checkboxes/selects/
      // textareas never resend an identical value, so this only affects re-clicked option buttons.
      const current = (prev.branch as Record<string, any>)[key]
      return {
        ...prev,
        branch: { ...prev.branch, [key]: current === value ? '' : value },
      }
    })
    setErrors({})
    clearAutoFillMarks([key])
  }

  const getIncidentDate = (): string => {
    if (formData.incidentDatePreset === 'custom') return customDate
    return formData.incidentDate
  }

  /**
   * What the exact-date field shows. A month/year answer sets `incidentDate` but
   * is not a full date, so the field stays empty for it — and empty is what
   * drives the placeholder.
   */
  const exactDateValue = formData.incidentDatePreset === 'custom' ? customDate : ''

  /** Month/year produces an estimated date — deadline math from it is approximate. */
  const incidentDateIsApproximate = formData.incidentDatePreset === 'month_year'

  const formatVenueLocation = (venue: { city?: string; county?: string; state?: string }) =>
    [venue.city, venue.county, venue.state].filter(Boolean).join(', ')

  const buildNarrative = (): string => {
    const parts: string[] = []
    const it = INJURY_TYPES.find(a => a.value === formData.injuryType)
    const subtype = getIncidentSubtypes(formData.injuryType).find(o => o.value === formData.incidentSubtype)
    const typeLabel = it ? t(`intake.${it.labelKey}`) : formData.injuryType
    // Narrative text is read by the valuation model, so the specific answer is
    // worth more here than the category it sits under.
    if (subtype) {
      parts.push(`${typeLabel} — ${tx(subtype.labelKey)}`)
    } else if (formData.otherInjuryDescription.trim()) {
      parts.push(`${typeLabel} — ${formData.otherInjuryDescription.trim()}`)
    } else {
      parts.push(typeLabel)
    }
    parts.push(`Incident date: ${getIncidentDate()}`)
    parts.push(`Location: ${formatVenueLocation(formData.venue)}`)
    if (formData.narrative) parts.push(formData.narrative)
    const sevKey = INJURY_SEVERITY_OPTIONS.find(o => o.value === formData.injurySeverity)?.labelKey
    parts.push(sevKey ? t(`intake.${sevKey}`) : formData.injurySeverity)
    if (formData.medicalTreatment.length) {
      const tx = formData.medicalTreatment.map(v => {
        const opt = MEDICAL_TREATMENT_OPTIONS.find(o => o.value === v)
        return opt ? getOptionLabel(MEDICAL_TREATMENT_OPTIONS, opt.value) : v
      }).join(', ')
      parts.push(tx)
    }
    if (formData.injuryDetails.bodyParts.length) parts.push(`Body parts: ${labelsForValues(BODY_PART_OPTIONS, formData.injuryDetails.bodyParts)}`)
    if (formData.injuryDetails.bodyPartsOther.trim()) parts.push(`Other injuries (in their words): ${formData.injuryDetails.bodyPartsOther.trim()}`)
    if (formData.injuryDetails.otherSymptomDescription.trim()) {
      parts.push(`Other injury details: ${formData.injuryDetails.otherSymptomDescription.trim()}`)
    }
    if (formData.injuryDetails.priorInjury) parts.push(`Prior injuries: ${labelForValue(PRIOR_INJURY_OPTIONS, formData.injuryDetails.priorInjury)}`)
    if (formData.injuryDetails.surgeryStatus) parts.push(`Surgery status: ${labelForValue(SURGERY_STATUS_OPTIONS, formData.injuryDetails.surgeryStatus)}`)
    if (formData.injuryDetails.imaging.length) parts.push(`Imaging: ${labelsForValues(IMAGING_LABEL_OPTIONS, formData.injuryDetails.imaging)}`)
    if (formData.injuryDetails.procedures.length) parts.push(`Procedures: ${labelsForValues(PROCEDURE_OPTIONS, formData.injuryDetails.procedures)}`)
    if (formData.injuryDetails.futureTreatment.length) parts.push(`Future treatment: ${labelsForValues(FUTURE_TREATMENT_OPTIONS, formData.injuryDetails.futureTreatment)}`)
    if (formData.injuryDetails.shoulderFindings.length) parts.push(`Shoulder findings: ${labelsForValues(SHOULDER_FINDING_OPTIONS, formData.injuryDetails.shoulderFindings)}`)
    if (formData.injuryDetails.backFindings.length) parts.push(`Back findings: ${labelsForValues(BACK_FINDING_OPTIONS, formData.injuryDetails.backFindings)}`)
    if (formData.injuryDetails.diagnoses.length) parts.push(`Diagnoses: ${labelsForValues(DIAGNOSIS_OPTIONS, formData.injuryDetails.diagnoses)}`)
    if (formData.insuranceCoverage.medicalBillRange) parts.push(`Medical bills: ${labelForValue(MEDICAL_BILL_RANGE_OPTIONS, formData.insuranceCoverage.medicalBillRange)}`)
    if (formData.insuranceCoverage.futureMedicalRange) parts.push(`Future medical: ${labelForValue(FUTURE_MEDICAL_RANGE_OPTIONS, formData.insuranceCoverage.futureMedicalRange)}`)
    if (formData.insuranceCoverage.umUimCoverage) parts.push(`UM/UIM: ${labelForValue(UM_UIM_OPTIONS, formData.insuranceCoverage.umUimCoverage)}`)
    Object.entries(formData.branch).forEach(([k, v]) => {
      if (v != null && v !== '' && v !== false) parts.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
    })
    return parts.join('. ')
  }

  const getOptionLabel = (options: Array<{ value: string; labelKey?: string; label?: string }>, value?: string) => {
    const option = options.find(o => o.value === value)
    if (!option) return value || tx('notAnsweredYet')
    return option.labelKey ? t(`intake.${option.labelKey}`) : option.label || option.value
  }

  const getMedicalTreatmentSummary = () => {
    if (!formData.medicalTreatment.length) return tx('notAnsweredYet')
    return formData.medicalTreatment
      .map(value => getOptionLabel(MEDICAL_TREATMENT_OPTIONS, value))
      .join(', ')
  }

  const labelForValue = (options: Array<{ value: string; label: string }>, value?: string) => {
    return options.find(option => option.value === value)?.label || value || tx('notAnsweredYet')
  }

  const labelsForValues = (options: Array<{ value: string; label: string }>, values?: string[]) => {
    const selected = Array.isArray(values) ? values : []
    if (!selected.length) return tx('notAnsweredYet')
    return selected.map(value => labelForValue(options, value)).join(', ')
  }

  const getInjuryDetailsSummary = () => {
    const details = formData.injuryDetails
    const pieces = [
      details.bodyParts.length ? labelsForValues(BODY_PART_OPTIONS, details.bodyParts) : null,
      details.imaging.length ? `${tx('sum_imaging')}: ${labelsForValues(IMAGING_LABEL_OPTIONS, details.imaging)}` : null,
      details.surgeryStatus ? `${tx('sum_surgery')}: ${labelForValue(SURGERY_STATUS_OPTIONS, details.surgeryStatus)}` : null,
      details.procedures.length ? labelsForValues(PROCEDURE_OPTIONS, details.procedures) : null,
      details.diagnoses.length ? `${tx('sum_diagnoses')}: ${labelsForValues(DIAGNOSIS_OPTIONS, details.diagnoses)}` : null,
      details.shoulderFindings.length ? `${tx('sum_shoulder')}: ${labelsForValues(SHOULDER_FINDING_OPTIONS, details.shoulderFindings)}` : null,
      details.backFindings.length ? `${tx('sum_back')}: ${labelsForValues(BACK_FINDING_OPTIONS, details.backFindings)}` : null,
      details.priorInjury ? `${tx('sum_prior')}: ${labelForValue(PRIOR_INJURY_OPTIONS, details.priorInjury)}` : null,
    ].filter(Boolean)
    return pieces.length ? pieces.join(' • ') : tx('notAnsweredYet')
  }

  const getFinancialSummary = () => {
    const pieces = [
      formData.insuranceCoverage.healthCoverage ? `${tx('sum_coverage')}: ${formData.insuranceCoverage.healthCoverage === 'yes' ? tx('optionYes') : formData.insuranceCoverage.healthCoverage === 'no' ? tx('optionNo') : tx('optionNotSure')}` : null,
      formData.insuranceCoverage.accidentExpenses.length ? `${tx('sum_expenses')}: ${labelsForValues(ACCIDENT_EXPENSE_OPTIONS, formData.insuranceCoverage.accidentExpenses)}` : null,
      formData.insuranceCoverage.medicalBillRange ? `${tx('sum_bills')}: ${labelForValue(MEDICAL_BILL_RANGE_OPTIONS, formData.insuranceCoverage.medicalBillRange)}` : null,
      formData.insuranceCoverage.futureMedicalRange ? `${tx('sum_futureMedical')}: ${labelForValue(FUTURE_MEDICAL_RANGE_OPTIONS, formData.insuranceCoverage.futureMedicalRange)}` : null,
      formData.insuranceCoverage.billPaymentSources.length ? `${tx('sum_treatmentPaidBy')}: ${labelsForValues(TREATMENT_PAYER_OPTIONS, formData.insuranceCoverage.billPaymentSources)}` : null,
      formData.casePosture.missedWork ? `${tx('sum_income')}: ${labelForValue(MISSED_WORK_OPTIONS, formData.casePosture.missedWork)}` : null,
      formData.insuranceCoverage.defendantCoverageLimits ? `${tx('sum_limits')}: ${labelForValue(DEFENDANT_COVERAGE_OPTIONS, formData.insuranceCoverage.defendantCoverageLimits)}` : null,
      formData.insuranceCoverage.umUimCoverage ? `${tx('sum_umuim')}: ${labelForValue(UM_UIM_OPTIONS, formData.insuranceCoverage.umUimCoverage)}` : null,
    ].filter(Boolean)
    return pieces.length ? pieces.join(' • ') : tx('notAnsweredYet')
  }

  const getLegalStatusSummary = () => {
    const cp = formData.casePosture
    const pieces = [
      cp.settlementOfferStatus === 'yes'
        ? `${tx('sum_offer')}: ${cp.settlementOffer ? labelForValue(SETTLEMENT_OFFER_OPTIONS, cp.settlementOffer) : tx('optionYes')}`
        : cp.settlementOfferStatus
          ? `${tx('sum_offer')}: ${cp.settlementOfferStatus === 'no' ? tx('optionNo') : tx('optionNotSure')}`
          : null,
      cp.acceptedSettlement ? `${tx('sum_acceptedSettlement')}: ${cp.acceptedSettlement === 'yes' ? tx('optionYes') : cp.acceptedSettlement === 'no' ? tx('optionNo') : tx('optionNotSure')}` : null,
      cp.faultBelief ? `${tx('sum_fault')}: ${labelForValue(FAULT_BELIEF_OPTIONS, cp.faultBelief)}` : null,
      cp.insuranceContact ? `${tx('sum_reported')}: ${labelForValue(INSURANCE_CONTACT_OPTIONS, cp.insuranceContact)}` : null,
      formData.insuranceCoverage.otherPartyInsured ? `${tx('legal_otherPartyInsuredQuestion')} ${formData.insuranceCoverage.otherPartyInsured === 'yes' ? tx('optionYes') : formData.insuranceCoverage.otherPartyInsured === 'no' ? tx('optionNo') : tx('optionNotSure')}` : null,
      cp.attorneyStatus ? `${tx('sum_lawyer')}: ${labelForValue(ATTORNEY_STATUS_OPTIONS, cp.attorneyStatus)}` : null,
      cp.deadlineWarning ? `${tx('sum_deadline')}: ${cp.deadlineWarning === 'yes' ? tx('sum_deadlineFlagged') : cp.deadlineWarning === 'no' ? tx('sum_noDeadlineWarning') : tx('optionNotSure')}` : null,
    ].filter(Boolean)
    return pieces.length ? pieces.join(' • ') : tx('notAnsweredYet')
  }

  // Four consolidated cards: What happened, Injuries & treatment, Money & documents, Legal.
  const getReviewItems = () => [
    {
      title: tx('review_whatHappenedTitle'),
      value: formData.narrative || tx('review_whatHappenedEmpty'),
      step: 'when' as Step,
      helper: `${getIncidentDate() || tx('review_dateNotSet')}${formData.venue.state ? ` • ${formatVenueLocation(formData.venue)}` : ''}`
    },
    {
      title: tx('review_injuriesTreatmentTitle'),
      value: `${getOptionLabel(INJURY_SEVERITY_OPTIONS, formData.injurySeverity)} • ${getMedicalTreatmentSummary()}`,
      step: 'injury_severity' as Step,
      helper: getInjuryDetailsSummary()
    },
    {
      title: tx('review_moneyDocsTitle'),
      value: getFinancialSummary(),
      step: 'financial_impact' as Step,
      helper: uploadedEvidenceCount > 0 ? `${uploadedEvidenceCount} ${uploadedEvidenceCount === 1 ? tx('review_fileAdded') : tx('review_filesAdded')}` : tx('review_noDocuments')
    },
    {
      title: tx('review_legalTitle'),
      value: getLegalStatusSummary(),
      step: 'legal_status' as Step,
      helper: tx('review_legalHelper')
    }
  ]

  const getPreliminaryInsights = () => {
    const insights: string[] = []
    const imaging = formData.injuryDetails.imaging
    const treatment = formData.medicalTreatment
    const priorInjury = formData.injuryDetails.priorInjury
    const missedWork = formData.casePosture.missedWork
    const offerStatus = formData.casePosture.settlementOfferStatus

    const rtx = regionTreatmentCodes()
    if (imaging.includes('mri') || treatment.includes('mri') || rtx.has('mri')) insights.push(tx('insight_mri'))
    if (imaging.includes('ct_scan') || imaging.includes('xray')) insights.push(tx('insight_imaging'))
    if (treatment.includes('injections') || formData.injuryDetails.procedures.some(value => value !== 'none') || rtx.has('injection')) insights.push(tx('insight_injections'))
    if (formData.injuryDetails.surgeryStatus && formData.injuryDetails.surgeryStatus !== 'not_discussed') insights.push(tx('insight_surgery'))
    if (missedWork && missedWork !== 'no') insights.push(tx('insight_missedWork'))
    if (priorInjury === 'none') insights.push(tx('insight_noPrior'))
    if (priorInjury && priorInjury !== 'none' && priorInjury !== 'not_sure') insights.push(tx('insight_prior'))
    if (offerStatus === 'no') insights.push(tx('insight_noOffer'))
    if (offerStatus === 'yes') insights.push(tx('insight_offerAnchor'))
    if (formData.casePosture.faultBelief === 'other_party') insights.push(tx('insight_fault'))
    if (uploadedEvidenceCount > 0) insights.push(tx('insight_uploads'))

    if (insights.length === 0) {
      insights.push(tx('insight_fallback1'))
      insights.push(tx('insight_fallback2'))
    }

    return insights.slice(0, 4)
  }

  const getEstimateConfidence = () => {
    const confidenceSignals = [
      uploadedEvidenceCount > 0,
      formData.medicalTreatment.length > 0 && !formData.medicalTreatment.includes('none'),
      formData.injuryDetails.bodyParts.length > 0,
      formData.injuryDetails.imaging.length > 0,
      formData.injuryDetails.shoulderFindings.length > 0 || formData.injuryDetails.backFindings.length > 0 || formData.injuryDetails.concussionSymptoms.length > 0,
      formData.injuryDetails.procedures.length > 0 || formData.injuryDetails.futureTreatment.length > 0 || !!formData.injuryDetails.surgeryStatus,
      !!formData.casePosture.faultBelief,
      !!formData.casePosture.missedWork,
      !!formData.narrative.trim(),
    ].filter(Boolean).length

    if (confidenceSignals >= 5) return 'high'
    if (confidenceSignals >= 3) return 'moderate'
    return 'early'
  }

  /** Categories whose uploads we OCR at intake time to surface document-derived dollar figures. */
  const FINANCIAL_DOC_CATEGORIES = ['bills', 'wage_verification']
  // Document categories that carry a person's name, used for the name-only
  // identity consistency check. bills/wage already OCR via the financial path.
  const IDENTITY_DOC_CATEGORIES = ['medical_records', 'bills', 'wage_verification', 'insurance_letters', 'dec_page']

  const handleEvidenceFiles = (category: string, files: any[]) => {
    setPendingEvidenceFiles(prev => ({ ...prev, [category]: files }))
    // Drop cached names for files removed from this category, then recompute.
    if (IDENTITY_DOC_CATEGORIES.includes(category)) {
      const currentNames = new Set(
        (Array.isArray(files) ? files : [])
          .map((f: any) => f?.originalName || f?.filename || f?.name)
          .filter(Boolean),
      )
      docNamesRef.current = docNamesRef.current.filter(
        (e) => e.category !== category || currentNames.has(e.fileName),
      )
      recomputeNameWarnings()
    }
    if (FINANCIAL_DOC_CATEGORIES.includes(category)) {
      void extractFinancialsForCategory(category, files)
    } else if (IDENTITY_DOC_CATEGORIES.includes(category)) {
      void captureNamesForCategory(category, files)
    }
  }

  // --- Name-only identity consistency ------------------------------------------------
  /** Records (or clears) the extracted person name for one document and re-evaluates mismatches. */
  const recordDocName = (category: string, fileName: string, name: string | null) => {
    const key = `${category}:${fileName}`
    const rest = docNamesRef.current.filter((e) => e.key !== key)
    if (name) rest.push({ key, category, fileName, name, tokens: nameTokens(name) })
    docNamesRef.current = rest
    recomputeNameWarnings()
  }

  /**
   * Flags documents whose person name shares no significant token with the
   * reference name (e.g. "John Doe" vs "Jane Smith"). The reference is the
   * signed-in plaintiff when they are the injured person, so even a single
   * document is checked; otherwise it is the first document's name. Tolerates middle initials
   * and "Last, First" ordering. Non-blocking; dismissed rows stay dismissed.
   */
  const recomputeNameWarnings = () => {
    const entries = docNamesRef.current.filter((e) => e.tokens.length > 0)
    const next: Record<string, { fileName: string; message: string }[]> = {}
    // Filing for a child or loved one, their records rightly name someone else.
    const plaintiffName = injuredPartyRef.current === 'self' ? storedPlaintiffName() : ''
    const reference = plaintiffName
      ? { key: '', name: plaintiffName, tokens: nameTokens(plaintiffName) }
      : entries[0]
    const compared = plaintiffName ? entries : entries.slice(1)
    if (reference && reference.tokens.length > 0) {
      for (const e of compared) {
        const shares = e.tokens.some((t) => reference.tokens.includes(t))
        if (!shares && !dismissedNameKeysRef.current.has(e.key)) {
          const template =
            plaintiffName && (e.category === 'insurance_letters' || e.category === 'dec_page')
              ? 'evidence_insuranceNameMismatch'
              : 'evidence_nameMismatch'
          ;(next[e.category] || (next[e.category] = [])).push({
            fileName: e.fileName,
            message: tx(template).replace('{name}', e.name).replace('{other}', reference.name),
          })
        }
      }
    }
    setNameWarnings(next)
  }

  /** OCRs freshly-picked identity docs (medical records, insurance letters) to capture the person name. */
  const captureNamesForCategory = async (category: string, files: any[]) => {
    const arr = Array.isArray(files) ? files : []
    for (const file of arr) {
      const raw: File | undefined = file?.rawFile
      const fileName = file?.originalName || file?.filename || file?.name
      if (!raw || !fileName) continue
      const key = `${category}:${fileName}`
      if (nameSigRef.current.has(key)) continue
      nameSigRef.current.add(key)
      try {
        const fd = new FormData()
        fd.append('file', raw)
        fd.append('category', category)
        const res = await extractEvidenceData(fd)
        recordDocName(category, fileName, res?.extraction?.patientName || null)
      } catch {
        /* name capture is best-effort */
      }
    }
  }

  const dismissNameWarning = (category: string, fileName: string) => {
    dismissedNameKeysRef.current.add(`${category}:${fileName}`)
    setNameWarnings((prev) => ({
      ...prev,
      [category]: (prev[category] || []).filter((w) => w.fileName !== fileName),
    }))
  }

  // --- Health-info (HIPAA) authorization gate -----------------------------------------
  const openHipaaModal = () => {
    setHipaaAgreed(false)
    setHipaaModalOpen(true)
    if (!hipaaSummary) {
      fetchPublicConsentTemplate('hipaa')
        .then((tpl) => setHipaaSummary(tpl.plainLanguageSummary || ''))
        .catch(() => setHipaaSummary(tx('hipaa_fallbackSummary')))
    }
  }

  const authorizeHipaa = () => {
    setHipaaAuthorized(true)
    try { localStorage.setItem('consent_read_hipaa', 'true') } catch { /* ignore */ }
    // Best-effort durable record when a session exists; guests are recorded via the
    // case facts (consents.hipaa) on submit plus the per-file upload access log (IP + time).
    // Use the live template version (not a hardcoded constant) so a guest who later
    // registers is not immediately flagged as outdated vs CONSENT_TEMPLATES.hipaa.
    void fetchPublicConsentTemplate('hipaa')
      .then((tpl) =>
        createConsent({
          consentType: 'hipaa',
          version: tpl.version || HIPAA_CONSENT_VERSION,
          documentId: tpl.documentId || `hipaa-v${tpl.version || HIPAA_CONSENT_VERSION}`,
          granted: true,
          signatureMethod: 'clicked',
          consentText: hipaaSummary || tpl.plainLanguageSummary || 'HIPAA authorization',
        }),
      )
      .catch(() => {
        void createConsent({
          consentType: 'hipaa',
          version: HIPAA_CONSENT_VERSION,
          documentId: `hipaa-v${HIPAA_CONSENT_VERSION}`,
          granted: true,
          signatureMethod: 'clicked',
          consentText: hipaaSummary || 'HIPAA authorization',
        }).catch(() => { /* unauthenticated guest — recorded downstream */ })
      })
    setHipaaModalOpen(false)
  }

  /** OCRs newly-added bill/wage files (ephemerally, nothing persisted) and aggregates extracted totals. */
  const extractFinancialsForCategory = async (category: string, files: any[]) => {
    const arr = Array.isArray(files) ? files : []
    for (const file of arr) {
      const raw: File | undefined = file?.rawFile
      if (!raw) continue
      const sig = `${category}:${raw.name}:${raw.size}`
      if (extractedFileSigRef.current.has(sig)) continue
      // Reserve the signature immediately so rapid re-renders don't double-fire extraction.
      extractedFileSigRef.current.set(sig, { total: 0, amounts: [] })
      try {
        const fd = new FormData()
        fd.append('file', raw)
        fd.append('category', category)
        const res = await extractEvidenceData(fd)
        const extraction = res?.extraction
        const total = Number(extraction?.totalAmount) || 0
        const amounts: string[] = Array.isArray(extraction?.dollarAmounts) ? extraction.dollarAmounts : []
        const weeklyIncome = Number(extraction?.wage?.weeklyIncome) || 0
        extractedFileSigRef.current.set(sig, { total, amounts, weeklyIncome })
        // Reuse this OCR pass for the name-only identity consistency check.
        recordDocName(category, file?.originalName || raw.name, extraction?.patientName || null)
      } catch {
        extractedFileSigRef.current.set(sig, { total: 0, amounts: [] })
      }
    }
    // Recompute the category aggregate from every still-queued file's cached extraction.
    // Dollar totals sum across bills; weekly income takes the max across pay stubs since
    // multiple stubs document the same job's pay rate rather than additive income.
    const aggregate = (Array.isArray(files) ? files : []).reduce(
      (acc, file) => {
        const raw: File | undefined = file?.rawFile
        if (!raw) return acc
        const cached = extractedFileSigRef.current.get(`${category}:${raw.name}:${raw.size}`)
        if (cached && cached.total > 0) {
          acc.total += cached.total
          acc.amounts.push(...cached.amounts)
        }
        if (cached?.weeklyIncome) acc.weeklyIncome = Math.max(acc.weeklyIncome, cached.weeklyIncome)
        return acc
      },
      { total: 0, amounts: [] as string[], weeklyIncome: 0 },
    )
    setDocFinancials(prev => ({ ...prev, [category]: aggregate }))
  }

  /** Relocate a queued file flagged as the wrong type (e.g. a video dropped on Photos) to a better-fit category. */
  const handleMoveEvidence = (fromCategory: string, toCategory: string, fileName: string) => {
    const subcategoryByCategory: Record<string, string> = { video: 'incident_video', photos: 'injury_photos' }
    const fromFiles = Array.isArray(pendingEvidenceFiles[fromCategory]) ? pendingEvidenceFiles[fromCategory] : []
    const persisted = fromFiles.find((f: any) => (f?.originalName || f?.filename || f?.name) === fileName)
    // Each row lists its category from the server, so a saved file has to move there too.
    if (persisted?.id && !String(persisted.id).startsWith('temp_')) {
      void updateEvidenceFile(persisted.id, {
        category: toCategory,
        subcategory: subcategoryByCategory[toCategory] || persisted.subcategory,
      })
        .then(() => setEvidenceReloadToken((n) => n + 1))
        .catch(() => {})
    }
    setPendingEvidenceFiles(prev => {
      const fromList = Array.isArray(prev[fromCategory]) ? prev[fromCategory] : []
      const moving = fromList.find(f => (f?.originalName || f?.filename || f?.name) === fileName)
      if (!moving) return prev
      const toList = Array.isArray(prev[toCategory]) ? prev[toCategory] : []
      return {
        ...prev,
        [fromCategory]: fromList.filter(f => f !== moving),
        [toCategory]: [...toList, { ...moving, category: toCategory, subcategory: subcategoryByCategory[toCategory] || moving?.subcategory }],
      }
    })
  }

  /** Remove a queued/persisted evidence file flagged as the wrong type for its category. */
  const handleDeleteEvidence = (category: string, fileName: string) => {
    const matches = (f: any) => (f?.originalName || f?.filename || f?.name) === fileName
    const list = Array.isArray(pendingEvidenceFiles[category]) ? pendingEvidenceFiles[category] : []
    const target = list.find(matches)
    const id = target?.id
    // Persisted files (non-temp ids) are removed server-side; queued files are local only.
    if (id && !String(id).startsWith('temp_')) {
      void deleteEvidenceFile(id, assessmentId || undefined).catch(() => {})
    }
    handleEvidenceFiles(category, list.filter((f: any) => !matches(f)))
  }

  /** Uploads queued files, keeps only the failed ones queued, and returns the failed file names. */
  const uploadPendingEvidence = async (id: string): Promise<string[]> => {
    const failedNames: string[] = []
    const remaining: Record<string, any[]> = {}
    for (const [category, files] of Object.entries(pendingEvidenceFiles)) {
      const arr = Array.isArray(files) ? files : []
      const stillPending: any[] = []
      for (const file of arr) {
        if (file?.rawFile && String(file.id || '').startsWith('temp_')) {
          try {
            const fd = new FormData()
            fd.append('file', file.rawFile)
            fd.append('assessmentId', id)
            fd.append('category', category)
            fd.append('subcategory', file.subcategory || '')
            fd.append('description', file.description || '')
            fd.append('uploadMethod', 'manual')
            const uploaded = await uploadEvidenceFile(fd)
            if (uploaded?.id) await processEvidenceFile(uploaded.id, id).catch(() => {})
          } catch (e) {
            console.error('Evidence upload failed', e)
            failedNames.push(file?.name || file?.fileName || file?.rawFile?.name || 'document')
            stillPending.push(file)
          }
        }
      }
      if (stillPending.length) remaining[category] = stillPending
    }
    setPendingEvidenceFiles(remaining)
    return failedNames
  }

  const goToResults = (id: string) => {
    setUploadFailures([])
    navigate(`/results/${id}`, { replace: true })
  }

  const retryFailedUploads = async () => {
    if (!assessmentId) return
    setLoading(true)
    try {
      const failed = await uploadPendingEvidence(assessmentId)
      setUploadFailures(failed)
      if (failed.length === 0) goToResults(assessmentId)
    } finally {
      setLoading(false)
    }
  }

  // Required questions flagged by the last Next/Submit that are still unanswered;
  // their Required tag turns red. Answering one turns it back to gray even when
  // the error itself is only cleared on the next Next.
  const missingRequired = {
    incidentType:
      (!!errors.injuryType && !formData.injuryType) ||
      (!!errors.incidentSubtype && !formData.incidentSubtype && !formData.otherInjuryDescription.trim()),
    incidentDate: !!errors.incidentDate && !formData.incidentDate,
    location: (!!errors.state && !formData.venue.state) || (!!errors.county && !formData.venue.county?.trim()),
    contact: !!errors.contactEmail || !!errors.contactPhone,
    severity: !!errors.injurySeverity && !formData.injurySeverity,
    treatment: !!errors.medicalTreatment && formData.medicalTreatment.length === 0,
    bills: !!errors.medicalBillRange && !formData.insuranceCoverage.medicalBillRange,
    fault: !!errors.faultBelief && !formData.casePosture?.faultBelief,
    attorney: !!errors.attorneyStatus && !formData.casePosture?.attorneyStatus,
  }

  const validateAndNext = () => {
    const err: Record<string, string> = {}
    if (currentStep === 'injury_type' && !formData.injuryType) err.injuryType = tx('error_selectInjuryType')
    // The subtype drives valuation and which follow-ups get asked, so a type that
    // has one cannot be left at the broad level.
    if (currentStep === 'injury_type' && formData.injuryType && hasIncidentSubtypes(formData.injuryType)) {
      if (INCIDENT_SUBTYPE_FREE_TEXT.has(formData.injuryType)) {
        if (!formData.otherInjuryDescription.trim()) {
          err.incidentSubtype = tx('subtype_required_describe')
          setSubtypePanelOpen(true)
        }
      } else if (!formData.incidentSubtype) {
        err.incidentSubtype = tx('subtype_required')
        setSubtypePanelOpen(true)
      }
    }
    if (currentStep === 'injury_type') {
      const preset = formData.incidentDatePreset
      const today = isoToday()
      if (!preset) {
        err.incidentDate = tx('error_enterDate')
      } else if (preset === 'custom') {
        if (!customDate) err.incidentDate = tx('error_enterDate')
        else if (customDate > today) err.incidentDate = tx('error_futureDate')
        else if (!isValidIncidentDate(customDate, today)) err.incidentDate = tx('error_invalidDate')
        else updateForm({ incidentDate: customDate })
      } else if (preset === 'month_year') {
        // Date was already set when both month and year were chosen.
        if (!formData.incidentDate) err.incidentDate = tx('error_enterDate')
        else if (formData.incidentDate > today) err.incidentDate = tx('error_futureDate')
        else if (!isValidIncidentDate(formData.incidentDate, today)) err.incidentDate = tx('error_invalidDate')
      }
      if (!formData.venue.state) err.state = t('intake.selectStateError')
      if (!formData.venue.county?.trim()) err.county = t('intake.enterCounty')
      // Contact is optional here: it saves progress, and the results page asks
      // again for anyone who skipped it. What is typed must still be valid.
      const email = formData.contact.email.trim()
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) err.contactEmail = tx('contact_emailError')
      else if (email && emailDeliverable === 'bad') err.contactEmail = tx('contact_emailUndeliverable')
      const phoneError = validatePhoneField(formData.contact.phone)
      if (phoneError) err.contactPhone = tx('contact_phoneError')
    }
    if (currentStep === 'injury_severity') {
      if (!formData.injurySeverity) err.injurySeverity = t('intake.selectSeverity')
      // "No treatment yet" counts as an answer.
      if (formData.medicalTreatment.length === 0) err.medicalTreatment = tx('treatment_required')
      // "Not sure" counts as an answer; the server estimates bills from severity.
      if (!formData.insuranceCoverage.medicalBillRange) err.medicalBillRange = tx('financial_billsRequired')
      if (!formData.casePosture?.faultBelief) err.faultBelief = tx('legal_faultRequired')
      if (!formData.casePosture?.attorneyStatus) err.attorneyStatus = tx('legal_attorneyRequired')
    }
    if (currentStep === 'consent') {
      const c = formData.consents || {}
      if (!c.tos) err.tos = t('intake.acceptTos')
      if (!c.privacy) err.privacy = t('intake.acceptPrivacy')
      if (!c.ml_use) err.ml_use = t('intake.consentAi')
    }
    setErrors(err)
    if (Object.keys(err).length > 0) return
    if (currentStep === 'injury_type' && (formData.contact.email.trim() || formData.contact.phone.trim())) {
      const email = formData.contact.email.trim().toLowerCase()
      const phone = formData.contact.phone.trim()
      const key = `${email}|${phone.replace(/\D/g, '').slice(-10)}`
      if (confirmedIntakeContactRef.current !== key) {
        if (contactCheckPending) return
        setContactCheckPending(true)
        checkContactDuplicates({ email: email || undefined, phone: phone || undefined })
          .then((duplicate) => {
            const emailTaken = Boolean(duplicate.email?.exists)
            const phoneTaken = Boolean(duplicate.phone?.exists && !duplicate.phone.sameAccountAsEmail)
            if (emailTaken || phoneTaken) {
              setContactDuplicate(duplicate)
              return
            }
            confirmedIntakeContactRef.current = key
            validateAndNextRef.current()
          })
          .catch(() => {
            // A failed lookup never blocks intake.
            confirmedIntakeContactRef.current = key
            validateAndNextRef.current()
          })
          .finally(() => setContactCheckPending(false))
        return
      }
      void syncLead()
    }
    if (returnToReviewFromStep === currentStep) {
      setReturnToReviewFromStep(null)
      setCurrentStep('consent')
      return
    }
    if (currentStepIndex < visibleSteps.length - 1) {
      setCurrentStep(visibleSteps[currentStepIndex + 1].key)
    }
  }
  validateAndNextRef.current = validateAndNext

  /**
   * Everything intake tells the server about the case, assembled in one place.
   *
   * This lived inline in handleSubmit, which left the final step with no way to
   * ask what the case was worth, so it computed its own answer: the medical-bill
   * bracket midpoint times 0.8 and 2.4. That range disagreed with the modelled
   * band the claimant saw seconds later, and only ever in the one direction,
   * because a 2.4x ceiling on raw bills overstates exactly the cases where
   * liability or causation is contested.
   *
   * The valuation preview now sends what submit sends. Assembling that request a
   * second way would have drifted from the stored valuation just as surely as a
   * second formula did, and rather less visibly.
   */
  const buildAssessmentPayload = (consents: { tos: boolean; privacy: boolean; ml_use: boolean }) => {
    const claimType = injuryTypeToClaimType(formData.injuryType)
    const caseTaxonomy = buildCaseTaxonomy({
      injuryType: formData.injuryType,
      claimType,
      incidentSubtype: formData.incidentSubtype,
      branch: formData.branch,
      insuranceCoverage: formData.insuranceCoverage,
      injuryDetails: formData.injuryDetails,
      casePosture: formData.casePosture,
    })
    const medicalSignalDefaults = {
      imaging: formData.injuryDetails.imaging.length > 0 ? 'answered' : 'unknown',
      procedures: formData.injuryDetails.procedures.length > 0 ? 'answered' : 'unknown',
      futureTreatment: formData.injuryDetails.futureTreatment.length > 0 ? 'answered' : 'unknown',
      surgeryStatus: formData.injuryDetails.surgeryStatus || 'unknown',
    }
    const medicalBillRangeEstimate = MEDICAL_BILL_RANGE_OPTIONS.find(option => option.value === formData.insuranceCoverage.medicalBillRange)?.estimate || 0
    // For the open-ended "$50k+" bucket, prefer an exact figure if the user supplied one
    // so large cases are not anchored at the $50k floor.
    const medicalBillExactValue = Number(String(formData.insuranceCoverage.medicalBillExact || '').replace(/[$,\s]/g, '')) || 0
    const medicalBillEstimate = medicalBillExactValue > 0 ? medicalBillExactValue : medicalBillRangeEstimate
    // Bills uploaded during intake are OCR'd to an actual documented total. Send
    // the greater of the self-reported estimate and the documented total so the
    // stored valuation reflects real bills immediately (the backend recalculation
    // later reconciles this once files are persisted and re-OCR'd server-side).
    const billsDocTotalForSubmit = docFinancials['bills']?.total || 0
    const medicalChargesForSubmit = Math.max(medicalBillEstimate, billsDocTotalForSubmit)
    const futureMedicalEstimate = FUTURE_MEDICAL_RANGE_OPTIONS.find(option => option.value === formData.insuranceCoverage.futureMedicalRange)?.estimate || 0
    // Wage loss: send the greater of the self-reported estimate and the documented figure
    // (uploaded pay stub's weekly income × missed-work duration). Mirrors med_charges.
    const selfReportedWageLoss = Number(String(formData.casePosture.lostWagesEstimate || '').replace(/[$,]/g, '')) || 0
    const wageWeeklyIncomeForSubmit = docFinancials['wage_verification']?.weeklyIncome || 0
    const documentedWageLossForSubmit = Math.round(wageWeeklyIncomeForSubmit * (MISSED_WORK_WEEKS[formData.casePosture.missedWork as string] || 0))
    const wageLossForSubmit = Math.max(selfReportedWageLoss, documentedWageLossForSubmit)
    const payload = {
      claimType: claimType as any,
      caseSubtype: caseTaxonomy.caseSubtype,
      incidentTags: caseTaxonomy.incidentTags,
      taxonomyPath: caseTaxonomy.taxonomyPath,
      caseTaxonomy,
      venue: { state: formData.venue.state, county: formData.venue.county.trim() },
      incident: {
        date: getIncidentDate(),
        location: formatVenueLocation(formData.venue),
        narrative: buildNarrative(),
        caseSubtype: caseTaxonomy.caseSubtype,
        incidentTags: caseTaxonomy.incidentTags,
        taxonomyPath: caseTaxonomy.taxonomyPath,
      },
      injuries: [
        {
          description: formData.injurySeverity,
          bodyParts: formData.injuryDetails.bodyParts.map(bodyPart => ({
            part: bodyPart,
            severity: formData.injuryDetails.bodyPartSeverity[bodyPart] || 'unspecified',
          })),
          otherDescription: formData.injuryDetails.bodyPartsOther.trim() || undefined,
          priorInjury: formData.injuryDetails.priorInjury,
          concussionSymptoms: formData.injuryDetails.concussionSymptoms,
          lifestyleImpact: formData.injuryDetails.lifestyleImpact,
          shoulderFindings: formData.injuryDetails.shoulderFindings,
          backFindings: formData.injuryDetails.backFindings,
          diagnoses: formData.injuryDetails.diagnoses,
          fracture: formData.injuryDetails.diagnoses.includes('fracture'),
          tbi: formData.injuryDetails.diagnoses.includes('tbi'),
        }
      ],
      treatment: [
        // 'none' is the "I haven't had treatment" answer. Recording it as a
        // treatment entry made downstream code that tests `treatment.length`
        // read an untreated plaintiff as treated (CP-415).
        ...formData.medicalTreatment.filter(t => t !== 'none').map(t => ({ type: t, notes: '' })),
        // Per-region clinical treatments (PT, MRI, injection, surgery, ...) now
        // captured in the dynamic injury cards. Fold them into the treatment
        // array so the backend/valuation see them like any other treatment.
        ...Object.entries(formData.injuryDetails.regionDetail || {}).flatMap(([region, d]: [string, any]) =>
          (Array.isArray(d?.treatments) ? (d.treatments as string[]) : []).map(code => ({
            type: code,
            region,
            notes:
              code === 'other_tx'
                ? String(d?.treatmentsOtherText || '').trim()
                : '',
          }))
        ),
        ...formData.injuryDetails.imaging.map(imaging => ({ type: 'imaging', imaging })),
        ...(formData.injuryDetails.surgeryStatus ? [{ type: 'surgery_status', status: formData.injuryDetails.surgeryStatus }] : []),
        ...formData.injuryDetails.procedures.map(procedure => ({ type: 'procedure', procedure })),
        ...formData.injuryDetails.futureTreatment.map(futureTreatment => ({ type: 'future_treatment', recommendation: futureTreatment })),
        ...formData.injuryDetails.shoulderFindings.map(finding => ({ type: 'shoulder_finding', finding })),
        ...formData.injuryDetails.backFindings.map(finding => ({ type: 'back_finding', finding })),
      ],
      liability: {
        ...formData.branch,
        faultBelief: formData.casePosture.faultBelief,
        comparativeFault: formData.casePosture.comparativeFault || (
          formData.casePosture.faultBelief === 'mostly_me'
            ? 'yes'
            : formData.casePosture.faultBelief === 'shared_fault' || formData.casePosture.faultBelief === 'not_sure'
              ? 'possibly'
              : 'no'
        ),
        comparativeNegligence:
          formData.casePosture.faultBelief === 'mostly_me' || formData.casePosture.comparativeFault === 'yes'
            ? 0.35
            : formData.casePosture.faultBelief === 'shared_fault' ||
                formData.casePosture.faultBelief === 'not_sure' ||
                formData.casePosture.comparativeFault === 'possibly' ||
                formData.casePosture.comparativeFault === 'not_sure'
              ? 0.15
              : 0,
      },
      damages: {
        med_charges: medicalChargesForSubmit,
        intake_med_charges: medicalBillEstimate,
        // When bills were uploaded and OCR'd at intake we already have a documented
        // total, so flag it as partially_documented; otherwise it's a self-reported
        // range/estimate. Once files persist server-side, runCaseRecalculation
        // reconciles this to documented/partially_documented. The valuation weights
        // confidence by this so early estimates aren't treated as verified.
        med_charges_source: billsDocTotalForSubmit > 0 ? 'partially_documented' as const : 'self_reported' as const,
        bills_complete: formData.insuranceCoverage.billsComplete === 'yes',
        future_medical: futureMedicalEstimate,
        estimated_out_of_pocket:
          OUT_OF_POCKET_RANGE_OPTIONS.find(option => option.value === formData.insuranceCoverage.outOfPocketRange)?.estimate || 0,
        medical_bill_range: formData.insuranceCoverage.medicalBillRange,
        future_medical_range: formData.insuranceCoverage.futureMedicalRange,
        estimated_wage_loss: wageLossForSubmit,
        wage_loss: wageLossForSubmit,
        // Property/rental damage for vehicle cases. Previously this only fed the
        // client-side preview and never reached the backend valuation.
        estimated_property_damage: formData.injuryType === 'vehicle' ? computePropertyDamage(formData.branch) : 0,
      },
      insurance: {
        health_coverage: formData.insuranceCoverage.healthCoverage,
        other_party_insured: formData.insuranceCoverage.otherPartyInsured,
        coverage_types:
          formData.insuranceCoverage.healthCoverage === 'yes'
            ? [...formData.insuranceCoverage.coverageTypes]
            : [],
        medicare_plan_type:
          formData.insuranceCoverage.healthCoverage === 'yes' &&
          formData.insuranceCoverage.coverageTypes.includes('medicare')
            ? formData.insuranceCoverage.medicarePlanType || 'unsure'
            : undefined,
        health_insurance_paid: formData.insuranceCoverage.healthInsurancePaid,
        out_of_pocket_range: formData.insuranceCoverage.outOfPocketRange,
        bill_payment_sources: formData.insuranceCoverage.billPaymentSources,
        accident_expenses_paid: formData.insuranceCoverage.accidentExpenses,
        medical_bill_range: formData.insuranceCoverage.medicalBillRange,
        future_medical_range: formData.insuranceCoverage.futureMedicalRange,
        um_uim: formData.insuranceCoverage.umUimCoverage,
        has_um_uim_coverage: formData.insuranceCoverage.umUimCoverage === 'yes',
        pip_coverage: formData.insuranceCoverage.pipCoverage,
        has_pip_coverage: formData.insuranceCoverage.pipCoverage === 'yes',
        med_pay_coverage: formData.insuranceCoverage.medPayCoverage,
        has_med_pay_coverage: formData.insuranceCoverage.medPayCoverage === 'yes',
        plaintiff_auto_carrier: formData.insuranceCoverage.plaintiffAutoCarrier?.trim() || undefined,
        defendant_coverage_limits: formData.insuranceCoverage.defendantCoverageLimits,
        policy_limit:
          formData.insuranceCoverage.defendantCoverageLimits === '50000'
            ? 50000
            : formData.insuranceCoverage.defendantCoverageLimits === '100000'
              ? 100000
              : formData.insuranceCoverage.defendantCoverageLimits === 'state_minimum'
                ? 25000
                : undefined
      },
      caseAcceleration: {
        wageLoss: {
          missedWork: formData.casePosture.missedWork,
          estimatedAmount: formData.casePosture.lostWagesEstimate,
          estimatedRange: formData.casePosture.lostWagesRange,
          documentedWeeklyIncome: wageWeeklyIncomeForSubmit || undefined,
          documentedAmount: documentedWageLossForSubmit || undefined,
        }
      },
      plaintiffContext: {
        representationStage:
          formData.casePosture.attorneyStatus === 'hired'
            ? 'lawyer_retained'
            : formData.casePosture.attorneyStatus === 'looking'
              ? 'no_lawyer'
              : undefined,
        settlementOfferStatus: formData.casePosture.settlementOfferStatus,
        settlementOffer: formData.casePosture.settlementOffer,
        acceptedSettlement: formData.casePosture.acceptedSettlement,
        acceptedSettlementAmount: formData.casePosture.acceptedSettlementAmount,
        insuranceContact: formData.casePosture.insuranceContact,
        financialHardship: formData.casePosture.financialHardship,
        attorneyStatus: formData.casePosture.attorneyStatus,
        secondOpinionInterest: formData.casePosture.secondOpinionInterest,
        deadlineWarning: formData.casePosture.deadlineWarning,
        painLifestyleImpact: formData.injuryDetails.lifestyleImpact,
      },
      consents: {
        tos: consents.tos,
        privacy: consents.privacy,
        ml_use: consents.ml_use,
        ...(hipaaAuthorized ? { hipaa: true } : {})
      },
    }
    ;(payload as any).intakeData = {
      incidentZip: formData.venue.zip || undefined,
      injuredParty: formData.injuredParty,
      injuryType: formData.injuryType,
      // Kept alongside injuryType rather than only folded into caseSubtype, so
      // the claimant's own answer stays legible next to the broad category.
      incidentSubtype: formData.incidentSubtype,
      otherInjuryDescription: formData.otherInjuryDescription.trim() || undefined,
      caseTaxonomy,
      // Initial-care signal: first facility, whether EMS responded, and how
      // soon after the incident. Feeds causation / treatment-gap analysis.
      initialCare: {
        facility: formData.medicalTreatment[0] || null,
        emsResponded: formData.emsResponded || null,
        timing: formData.initialCareTiming || null,
      },
      narrative: formData.narrative,
      branch: formData.branch,
      injuryDetails: formData.injuryDetails,
      medicalSignalDefaults,
      casePosture: formData.casePosture,
      insuranceCoverage: formData.insuranceCoverage,
      contact: {
        email: formData.contact.email.trim(),
        phone: formData.contact.phone.trim(),
      },
      incidentDatePreset: formData.incidentDatePreset,
      incidentDateApproximate: incidentDateIsApproximate
    }

    return payload
  }

  const handleSubmit = async () => {
    // The assessment was already created but some documents failed: retry uploads instead of re-submitting.
    if (assessmentId) {
      await retryFailedUploads()
      return
    }
    if (!formData.insuranceCoverage.medicalBillRange) {
      setErrors({ medicalBillRange: tx('financial_billsRequired') })
      setReturnToReviewFromStep('injury_severity')
      setCurrentStep('injury_severity')
      return
    }
    if (!formData.casePosture?.faultBelief) {
      setErrors({ faultBelief: tx('legal_faultRequired') })
      setReturnToReviewFromStep('injury_severity')
      setCurrentStep('injury_severity')
      return
    }
    if (!formData.casePosture?.attorneyStatus) {
      setErrors({ attorneyStatus: tx('legal_attorneyRequired') })
      setReturnToReviewFromStep('injury_severity')
      setCurrentStep('injury_severity')
      return
    }
    const consents = formData.consents || { tos: false, privacy: false, ml_use: false }
    const err: Record<string, string> = {}
    if (!formData.venue.state) err.state = t('intake.selectStateError')
    if (!formData.venue.county?.trim()) err.county = t('intake.enterCounty')
    if (!consents.tos) err.tos = t('intake.acceptTos')
    if (!consents.privacy) err.privacy = t('intake.acceptPrivacy')
    if (!consents.ml_use) err.ml_use = t('intake.consentAi')
    setErrors(err)
    if (Object.keys(err).length > 0) return
    setLoading(true)
    setGeneratingReport(true)
    // Keep the "AI is working" overlay up for at least this long so a fast submit
    // reads as deliberate progress rather than a jarring flash.
    const overlayStartedAt = Date.now()
    const holdOverlay = async () => {
      const remaining = 1500 - (Date.now() - overlayStartedAt)
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
    }
    try {
      const payload = buildAssessmentPayload(consents)

      const submitted = await submitIntakeAssessment(payload)
      const id = submitted.assessmentId
      if (!id || id === 'undefined' || id === 'null') {
        throw new Error('Assessment was created without a valid ID.')
      }
      setAssessmentId(id)
      if (submitted.answersChangedSinceCreated) {
        // An earlier attempt created the case and these edits are not in it. Say so
        // rather than open results that silently ignore them; the draft is kept.
        setExistingCase({ id, referenceCode: submitted.referenceCode })
        await holdOverlay()
        return
      }
      trackAssessmentSubmitted({ caseType: formData.claimType || formData.injuryType || undefined })
      try {
        localStorage.setItem('pending_assessment_id', id)
      } catch {
        /* ignore quota / private mode */
      }
      // Carry the contact info the user already gave into the signup step so
      // account creation collapses to "just set a password".
      savePendingRegistration({
        email: formData.contact.email.trim(),
        phone: formData.contact.phone.trim(),
        assessmentId: id,
      })
      clearDraft()
      void syncLead({ assessmentId: id, status: 'completed' })
      // Prediction is best-effort background work; the results page recomputes it.
      // Swallow failures so they never surface as console errors during submission
      // (guests can legitimately 401 on this endpoint). The server starts the case
      // analysis itself when the assessment is created.
      predict(id).catch(() => {})
      const failedUploads = await uploadPendingEvidence(id)
      if (failedUploads.length > 0) {
        // Stay on this step so the user can retry or knowingly continue without the documents.
        await holdOverlay()
        setUploadFailures(failedUploads)
        return
      }
      await holdOverlay()
      goToResults(id)
    } catch (e: any) {
      const msg = e.response?.data?.error || e.message || tx('error_submitFailed')
      setErrors({ submit: msg })
    } finally {
      setLoading(false)
      setGeneratingReport(false)
    }
  }

  // Turn the free-text narrative into structured incident facts and fold them
  // straight into the form. Best-effort: any failure leaves the manual flow
  // untouched.
  const runIncidentDetection = async (rawText?: string) => {
    const text = (rawText ?? formDataRef.current.narrative).trim()
    if (text.length < NARRATIVE_DETECT_MIN) return
    // Re-sending text we already tried would repeat the charge and, on a
    // failing endpoint, retry it on every keystroke.
    if (text === detectionAttemptRef.current) return
    detectionAttemptRef.current = text

    const runId = detectionRunIdRef.current + 1
    detectionRunIdRef.current = runId
    setDetecting(true)
    setDetectionError(false)
    setDetectionDismissed(false)
    try {
      const result = await extractIncidentDetails(text, formDataRef.current.injuryType || undefined)
      // A response for a narrative the claimant has already rewritten is stale;
      // applying it would fill the form from a story that no longer exists.
      if (detectionRunIdRef.current !== runId) return
      if (result) {
        setDetection(result)
        applyDetection(result)
      } else {
        setDetection(null)
        setDetectionError(true)
      }
    } catch {
      if (detectionRunIdRef.current !== runId) return
      setDetection(null)
      setDetectionError(true)
    } finally {
      if (detectionRunIdRef.current === runId) setDetecting(false)
    }
  }

  // Run once the claimant stops typing rather than behind a button they have to
  // find. The cleanup cancels the pending run on every keystroke, so a single
  // call goes out per pause, not one per character.
  useEffect(() => {
    if (!narrativeTypedRef.current) return
    const text = formData.narrative.trim()
    if (text.length < NARRATIVE_DETECT_MIN || text === detectionAttemptRef.current) return
    const timer = setTimeout(() => { void runIncidentDetection(text) }, NARRATIVE_DETECT_DEBOUNCE_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.narrative, formData.injuryType])

  const faultPartyLabel = (fault: string) =>
    fault === 'other_driver' ? tx('fault_otherDriver') : fault === 'shared' ? tx('fault_shared') : tx('optionNotSure')

  // Fold the detected facts into the form so they flow into the estimate, and
  // record each one so the claimant can see and undo it. planDetectionFill
  // decides *what* may be written; this decides how to write and describe it.
  const applyDetection = (result: IncidentExtraction) => {
    const prev = formDataRef.current
    const fills = planDetectionFill(
      {
        incidentDatePreset: prev.incidentDatePreset,
        incidentDate: prev.incidentDate,
        venue: prev.venue,
        injurySeverity: prev.injurySeverity,
        medicalTreatmentCount: prev.medicalTreatment.length,
        initialCareTiming: prev.initialCareTiming,
        emsResponded: prev.emsResponded,
        bodyParts: prev.injuryDetails.bodyParts,
        branch: prev.branch,
      },
      result,
    )
    if (!fills.length) {
      setAutoFilled([])
      return
    }

    const patch: Partial<typeof formData> = {}
    const branchPatch: Record<string, any> = {}
    const filled: AutoFilledField[] = []

    for (const fill of fills) {
      switch (fill.key) {
        case 'incidentDate':
          patch.incidentDatePreset = 'custom'
          patch.incidentDate = fill.date
          setCustomDate(fill.date)
          filled.push({ key: fill.key, label: tx('ai_field_date'), value: fill.date })
          break
        case 'venue':
          patch.venue = { ...prev.venue, state: fill.state, county: fill.county }
          filled.push({
            key: fill.key,
            label: tx('ai_field_location'),
            value: [fill.county, fill.state].filter(Boolean).join(', '),
          })
          break
        case 'injurySeverity':
          patch.injurySeverity = fill.value
          filled.push({
            key: fill.key,
            label: tx('ai_field_severity'),
            value: getOptionLabel(INJURY_SEVERITY_OPTIONS, fill.value),
          })
          break
        case 'medicalTreatment':
          patch.medicalTreatment = [fill.value]
          filled.push({
            key: fill.key,
            label: tx('ai_field_firstCare'),
            value: getOptionLabel(MEDICAL_TREATMENT_OPTIONS, fill.value),
          })
          break
        case 'initialCareTiming':
          patch.initialCareTiming = fill.value
          filled.push({
            key: fill.key,
            label: tx('ai_field_careTiming'),
            value: getOptionLabel(CARE_TIMING_OPTIONS, fill.value),
          })
          break
        case 'emsResponded':
          patch.emsResponded = fill.value
          filled.push({
            key: fill.key,
            label: tx('ai_field_ambulance'),
            value: fill.value === 'yes' ? tx('optionYes') : tx('optionNo'),
          })
          break
        case 'bodyParts':
          patch.injuryDetails = {
            ...prev.injuryDetails,
            bodyParts: [...prev.injuryDetails.bodyParts, ...fill.parts],
          }
          filled.push({
            key: fill.key,
            label: tx('ai_field_bodyParts'),
            value: labelsForValues(BODY_PART_OPTIONS, fill.parts),
            parts: fill.parts,
          })
          break
        case 'crashType':
          branchPatch.crashType = fill.value
          filled.push({ key: fill.key, label: tx('ai_crashLabel'), value: tx('vehicle_' + fill.value) })
          break
        case 'faultParty':
          branchPatch.faultParty = fill.value
          filled.push({ key: fill.key, label: tx('ai_faultLabel'), value: faultPartyLabel(fill.value) })
          break
        case 'policeReport':
          branchPatch.policeReport = true
          filled.push({ key: fill.key, label: tx('ai_police'), value: tx('optionYes') })
          break
        case 'witnesses':
          branchPatch.witnesses = true
          filled.push({ key: fill.key, label: tx('ai_witnesses'), value: tx('optionYes') })
          break
        case 'photosVideo':
          branchPatch.photosVideo = true
          filled.push({ key: fill.key, label: tx('ai_photos'), value: tx('optionYes') })
          break
      }
    }

    setFormData(p => ({
      ...p,
      ...patch,
      ...(Object.keys(branchPatch).length ? { branch: { ...p.branch, ...branchPatch } } : {}),
    }))
    setAutoFilled(filled)
  }

  /** Undo one auto-filled field, returning it to the unanswered state. */
  const clearAutoFilledField = (field: AutoFilledField) => {
    switch (field.key) {
      case 'incidentDate':
        setCustomDate('')
        updateForm({ incidentDatePreset: '', incidentDate: '' })
        break
      case 'venue':
        updateVenue({ state: '', county: '' })
        break
      case 'injurySeverity':
        updateForm({ injurySeverity: '' })
        break
      case 'medicalTreatment':
        updateForm({ medicalTreatment: [] })
        break
      case 'initialCareTiming':
        updateForm({ initialCareTiming: '' })
        break
      case 'emsResponded':
        updateForm({ emsResponded: '' })
        break
      case 'bodyParts': {
        const removed = field.parts ?? []
        setFormData(p => ({
          ...p,
          injuryDetails: {
            ...p.injuryDetails,
            bodyParts: p.injuryDetails.bodyParts.filter(part => !removed.includes(part)),
          },
        }))
        break
      }
      case 'policeReport':
      case 'witnesses':
      case 'photosVideo':
        setBranch(field.key, false)
        break
      default:
        setBranch(field.key, '')
    }
    clearAutoFillMarks([field.key])
  }

  // "Where did you FIRST receive care?" is a single facility, so selecting one
  // replaces any prior choice (re-selecting clears it).
  const toggleMedicalTreatment = (v: string) => {
    setFormData(prev => ({
      ...prev,
      medicalTreatment: prev.medicalTreatment.includes(v) ? [] : [v],
    }))
  }

  const toggleInjuryDetail = (
    field: 'bodyParts' | 'imaging' | 'procedures' | 'futureTreatment' | 'concussionSymptoms' | 'lifestyleImpact' | 'shoulderFindings' | 'backFindings' | 'diagnoses' | 'currentSymptoms',
    value: string,
    exclusiveNone = false
  ) => {
    setFormData(prev => {
      const current = prev.injuryDetails[field]
      const next = exclusiveNone && value === 'none'
        ? current.includes('none') ? [] : ['none']
        : current.includes(value)
          ? current.filter(item => item !== value)
          : [...current.filter(item => item !== 'none'), value]
      return {
        ...prev,
        injuryDetails: {
          ...prev.injuryDetails,
          [field]: next,
          ...(field === 'bodyParts'
            ? {
                bodyPartSeverity: Object.fromEntries(
                  Object.entries(prev.injuryDetails.bodyPartSeverity).filter(([part]) => next.includes(part))
                )
              }
            : {})
        }
      }
    })
    setErrors({})
  }

  const setBodyPartSeverity = (bodyPart: string, severity: string) => {
    setFormData(prev => ({
      ...prev,
      injuryDetails: {
        ...prev.injuryDetails,
        bodyPartSeverity: {
          ...prev.injuryDetails.bodyPartSeverity,
          [bodyPart]: severity
        }
      }
    }))
    setErrors({})
  }

  // Dynamic injury cards are the source of truth for per-region symptoms /
  // findings / treatment. On every change we also derive the flat legacy fields
  // (diagnoses, currentSymptoms, concussion/shoulder/back findings) so the
  // existing scoring, AI summary, and submit payload keep working untouched.
  const handleRegionDetailChange = (next: RegionDetailMap) => {
    const derived = deriveLegacyInjuryFields(next)
    // Clinical treatments now live per-region. Keep the legacy `imaging` signal
    // populated (MRI) so downstream scoring, insights, and the submit payload
    // still see imaging without a separate global imaging question.
    const regionTx = new Set<string>(
      Object.values(next || {}).flatMap((d: any) => (Array.isArray(d?.treatments) ? (d.treatments as string[]) : []))
    )
    const imaging: string[] = []
    if (regionTx.has('mri')) imaging.push('mri')
    if (regionTx.has('ct')) imaging.push('ct_scan')
    if (regionTx.has('xray')) imaging.push('xray')
    const hasRegionDetail = Object.keys(next || {}).length > 0
    setFormData(prev => ({
      ...prev,
      injuryDetails: {
        ...prev.injuryDetails,
        regionDetail: next,
        imaging,
        diagnoses: derived.diagnoses,
        currentSymptoms: derived.currentSymptoms,
        concussionSymptoms: derived.concussionSymptoms,
        shoulderFindings: derived.shoulderFindings,
        backFindings: derived.backFindings,
        // Region-card "Other" free text folds into the legacy catch-all field so
        // summaries/submit still surface it when the generic symptoms list is hidden.
        otherSymptomDescription: hasRegionDetail
          ? derived.otherSymptomDescription
          : prev.injuryDetails.otherSymptomDescription,
      },
    }))
  }

  // Union of clinical treatment codes selected across all injured regions.
  // Used to keep injection/surgery/MRI signals flowing now that the global
  // treatment tiles are gone (care setting only).
  const regionTreatmentCodes = (): Set<string> =>
    new Set<string>(
      Object.values(formData.injuryDetails.regionDetail || {}).flatMap((d: any) =>
        Array.isArray(d?.treatments) ? (d.treatments as string[]) : []
      )
    )

  const handleCaseTypeDetailChange = (next: Record<string, any>) => {
    setFormData(prev => ({
      ...prev,
      injuryDetails: { ...prev.injuryDetails, caseTypeDetail: next },
    }))
  }

  const setCasePostureField = (key: string, value: any) => {
    setFormData(prev => {
      // Re-selecting the same single-select value clears it (toggle off).
      const current = (prev.casePosture as Record<string, any>)[key]
      return {
        ...prev,
        casePosture: { ...prev.casePosture, [key]: current === value ? '' : value },
      }
    })
    setErrors({})
  }

  const toggleBillPaymentSource = (value: string) => {
    setFormData(prev => {
      const current = prev.insuranceCoverage.billPaymentSources
      const nextSources = value === 'not_sure'
        ? current.includes('not_sure') ? [] : ['not_sure']
        : current.includes(value)
          ? current.filter(item => item !== value)
          : [...current.filter(item => item !== 'not_sure'), value]
      return {
        ...prev,
        insuranceCoverage: {
          ...prev.insuranceCoverage,
          billPaymentSources: nextSources
        }
      }
    })
    setErrors({})
  }

  const toggleAccidentExpense = (value: string) => {
    setFormData(prev => {
      const current = prev.insuranceCoverage.accidentExpenses || []
      const nextExpenses = value === 'none'
        ? current.includes('none') ? [] : ['none']
        : current.includes(value)
          ? current.filter(item => item !== value)
          : [...current.filter(item => item !== 'none'), value]
      return {
        ...prev,
        insuranceCoverage: {
          ...prev.insuranceCoverage,
          accidentExpenses: nextExpenses
        }
      }
    })
    setErrors({})
  }

  const toggleCoverageType = (v: string) => {
    setFormData(prev => {
      const ic = prev.insuranceCoverage
      const nextTypes = ic.coverageTypes.includes(v)
        ? ic.coverageTypes.filter(x => x !== v)
        : [...ic.coverageTypes, v]
      const medicarePlanType =
        v === 'medicare' && ic.coverageTypes.includes('medicare') && !nextTypes.includes('medicare')
          ? ''
          : ic.medicarePlanType
      return {
        ...prev,
        insuranceCoverage: { ...ic, coverageTypes: nextTypes, medicarePlanType }
      }
    })
    setErrors({})
  }

  const it = formData.injuryType
  const isVehicle = it === 'vehicle'
  const isSlipFall = it === 'slip_fall'
  const isWorkplace = it === 'workplace'
  const isMedmal = it === 'medmal'
  const isDogBite = it === 'dog_bite'
  const isProduct = it === 'product'
  const isAssault = it === 'assault'
  const isToxic = it === 'toxic'
  const isOther = it === 'other'

  const hasSavedAnswerForStep = (step: Step) => {
    switch (step) {
      case 'injury_type':
        return !!formData.injuryType
      case 'when':
        return !!formData.incidentDatePreset || !!formData.incidentDate || !!formData.venue.state || !!formData.venue.county || !!formData.venue.city
      case 'injury_severity':
        return (
          !!formData.injurySeverity ||
          formData.medicalTreatment.length > 0 ||
          !!formData.casePosture.attorneyStatus ||
          formData.injuryDetails.bodyParts.length > 0
        )
      case 'injury_details':
        return (
          formData.injuryDetails.imaging.length > 0 ||
          formData.injuryDetails.diagnoses.length > 0 ||
          formData.injuryDetails.currentSymptoms.length > 0 ||
          !!formData.injuryDetails.recoveryStatus ||
          formData.injuryDetails.lifestyleImpact.length > 0 ||
          formData.injuryDetails.futureTreatment.length > 0
        )
      case 'case_details':
        return Boolean(
          formData.branch.crashType ||
          formData.branch.hazardType ||
          formData.branch.errorType ||
          formData.branch.dogOwned ||
          formData.branch.productType ||
          formData.branch.assaultType ||
          formData.branch.substance ||
          formData.branch.otherDetails ||
          formData.branch.policeReport ||
          formData.branch.ticketIssued ||
          formData.branch.witnesses ||
          formData.branch.photosVideo ||
          formData.branch.videoEvidence ||
          formData.branch.redLightViolation ||
          formData.branch.duiOtherDriver ||
          formData.branch.propertyType ||
          formData.branch.providerType ||
          formData.branch.biteLocation ||
          formData.branch.productMalfunction ||
          formData.branch.productRecalled ||
          formData.branch.securityPresent ||
          formData.branch.poorLighting ||
          formData.branch.exposureDuration ||
          formData.branch.propertyDamage ||
          formData.branch.priorAggression ||
          formData.branch.medicalTreatment ||
          formData.branch.defectKnown ||
          formData.branch.symptomsStarted ||
          formData.branch.defendantType ||
          formData.branch.dogMedical ||
          formData.branch.warningLabel ||
          formData.branch.doctorVisit ||
          formData.branch.faultParty ||
          formData.branch.workplaceCause ||
          formData.branch.reportedToEmployer ||
          formData.branch.missedWorkWC ||
          formData.branch.wcClaimFiled ||
          formData.branch.thirdParty ||
          formData.branch.animalType ||
          formData.branch.brokeSkin ||
          formData.branch.dogPhotos ||
          formData.branch.anotherDoctorConfirmed ||
          formData.branch.productPhotos ||
          formData.branch.productMedicalTreatment ||
          formData.branch.exposureLocation ||
          formData.branch.reportedTo ||
          formData.branch.priorIncidents ||
          formData.branch.securityCameras ||
          formData.branch.injuriesTreated ||
          formData.branch.incidentReport ||
          formData.branch.slipPhotos ||
          formData.branch.whoCaused ||
          formData.branch.otherPhotos ||
          formData.branch.otherMedicalTreatment
        )
      case 'financial_impact':
        return (
          !!formData.insuranceCoverage.medicalBillRange ||
          !!formData.insuranceCoverage.futureMedicalRange ||
          !!formData.casePosture.missedWork ||
          !!formData.insuranceCoverage.outOfPocketRange ||
          !!formData.casePosture.faultBelief ||
          !!formData.casePosture.attorneyStatus
        )
      case 'legal_status':
        return (
          !!formData.casePosture.faultBelief ||
          !!formData.casePosture.comparativeFault ||
          !!formData.casePosture.insuranceContact ||
          !!formData.casePosture.attorneyStatus ||
          !!formData.casePosture.acceptedSettlement ||
          (isVehicle && (!!formData.casePosture.autoInsuranceStatus || !!formData.insuranceCoverage.umUimCoverage))
        )
      default:
        return false
    }
  }

  // Save-progress (email/phone) block. In v1 it renders at the bottom of the
  // When step; in v2 it is re-ordered below the folded-in case details so it
  // stays the last thing before the Next action.
  const renderSaveProgress = () => {
    const emailSuggestion = suggestEmail(formData.contact.email)
    // These inputs sit outside any <form>, so a phone keyboard's Enter/Go key
    // does nothing unless it is handled here.
    const continueOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
      e.preventDefault()
      e.currentTarget.blur()
      validateAndNext()
    }
    return (
    <div id="intake-contact" className="scroll-mt-24">
      <SectionHeader title={<>{tx('contact_requiredTitle')}<RequiredTag label={tx('optional_tag')} missing={missingRequired.contact} /></>} helper={tx('contact_optionalDesc')} />
      <div className="mt-3 space-y-2">
          {/*
            Each row is a grid item, and grid items default to min-width:auto —
            the column can't shrink below the row's min-content. With the label
            marked shrink-0, that min-content is radio + icon + full label +
            input, which at two columns on a phone-width screen overflowed the
            step and pushed the fields off the right edge (CP-457). min-w-0 lets
            the column shrink, the label truncates instead of forcing width, and
            the side-by-side layout waits for md where there's actually room.
          */}
          <div className="grid gap-2 sm:max-w-2xl md:grid-cols-2 md:gap-5">
          {/* Email */}
          <div className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border-[1.5px] px-3 py-2 transition-colors ${contactMethod === 'email' ? 'border-brand-300 bg-brand-50/40 dark:border-brand-500/40 dark:bg-brand-500/10' : 'border-slate-200 dark:border-slate-700'}`}>
            <input
              type="radio"
              name="contact-method"
              checked={contactMethod === 'email'}
              onChange={() => setContactMethod('email')}
              aria-label={tx('contact_emailShort')}
              className="!h-4 !w-4 !min-h-0 shrink-0 accent-brand-600"
            />
            <Mail className={`h-4 w-4 shrink-0 ${contactMethod === 'email' ? 'text-brand-600' : 'text-slate-400'}`} aria-hidden />
            <span className="truncate text-sm font-medium text-gray-700 dark:text-slate-200">{tx('contact_emailShort')}</span>
            <input
              id="contact-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              enterKeyHint="next"
              onKeyDown={continueOnEnter}
              value={formData.contact.email}
              onFocus={() => setContactMethod('email')}
              onBlur={saveContactProgress}
              onChange={e => updateForm({ contact: { ...formData.contact, email: e.target.value } })}
              placeholder="name@email.com"
              maxLength={254}
              aria-invalid={!!errors.contactEmail || !!errors.contact}
              className="!min-h-0 min-w-0 flex-1 !border-0 !bg-transparent !p-0 !text-base sm:!text-sm text-gray-900 placeholder:text-gray-400 focus:!ring-0 dark:text-slate-100"
            />
          </div>
          {/* Phone */}
          <div className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border-[1.5px] px-3 py-2 transition-colors ${contactMethod === 'phone' ? 'border-brand-300 bg-brand-50/40 dark:border-brand-500/40 dark:bg-brand-500/10' : 'border-slate-200 dark:border-slate-700'}`}>
            <input
              type="radio"
              name="contact-method"
              checked={contactMethod === 'phone'}
              onChange={() => setContactMethod('phone')}
              aria-label={tx('contact_phoneShort')}
              className="!h-4 !w-4 !min-h-0 shrink-0 accent-brand-600"
            />
            <Phone className={`h-4 w-4 shrink-0 ${contactMethod === 'phone' ? 'text-brand-600' : 'text-slate-400'}`} aria-hidden />
            <span className="truncate text-sm font-medium text-gray-700 dark:text-slate-200">{tx('contact_phoneShort')}</span>
            <input
              id="contact-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              enterKeyHint="next"
              onKeyDown={continueOnEnter}
              value={formData.contact.phone}
              onFocus={() => setContactMethod('phone')}
              onBlur={saveContactProgress}
              onChange={e => updateForm({ contact: { ...formData.contact, phone: formatPhoneInput(e.target.value) } })}
              placeholder="(555) 123-4567"
              maxLength={20}
              aria-invalid={!!errors.contactPhone || !!errors.contact}
              className="!min-h-0 min-w-0 flex-1 !border-0 !bg-transparent !p-0 !text-base sm:!text-sm text-gray-900 placeholder:text-gray-400 focus:!ring-0 dark:text-slate-100"
            />
          </div>
          </div>
          {errors.contact && (
            <p className="text-xs text-red-600">{errors.contact}</p>
          )}
          {errors.contactEmail && (
            <p className="text-xs text-red-600">{errors.contactEmail}</p>
          )}
          {!errors.contactEmail && emailSuggestion && (
            <p className="text-xs text-amber-700">
              {tx('contact_emailDidYouMean')}{' '}
              <button
                type="button"
                onClick={() => updateForm({ contact: { ...formData.contact, email: emailSuggestion } })}
                className="!min-h-0 font-semibold underline underline-offset-2 hover:opacity-80"
              >
                {emailSuggestion}
              </button>
              ?
            </p>
          )}
          {!errors.contactEmail && !emailSuggestion && emailDeliverable === 'bad' && (
            <p className="text-xs text-amber-700">{tx('contact_emailUndeliverable')}</p>
          )}
          {errors.contactPhone && (
            <p className="text-xs text-red-600">{errors.contactPhone}</p>
          )}
        {/* SMS consent — documents opt-in for A2P/toll-free compliance. Changing
            this wording means bumping SMS_CONSENT_VERSION and adding the new
            text to api/src/lib/sms-consent.ts. */}
        <p className="mt-1 whitespace-pre-line text-[11px] leading-snug text-gray-400 sm:max-w-3xl">
          {tx('contact_smsConsent')}{' '}
          <a href="/terms-of-service" target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2 hover:text-gray-600">{tx('contact_smsConsentTerms')}</a>
          {' '}&{' '}
          <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2 hover:text-gray-600">{tx('contact_smsConsentPrivacy')}</a>.
        </p>
        {/* Trust badges */}
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-gray-400">
          <span className="flex items-center gap-1"><Lock className="h-3.5 w-3.5" aria-hidden /> {tx('badge_private')}</span>
          <span className="flex items-center gap-1"><ShieldCheck className="h-3.5 w-3.5" aria-hidden /> {tx('badge_neverShared')}</span>
          <span className="flex items-center gap-1"><Users className="h-3.5 w-3.5" aria-hidden /> {tx('badge_noObligation')}</span>
        </div>
        {leadCaptcha.siteKey && !leadIdRef.current && (
          <TurnstileWidget
            siteKey={leadCaptcha.siteKey}
            onToken={leadCaptcha.onToken}
            resetSignal={leadCaptcha.resetSignal}
            action="intake_lead"
          />
        )}
      </div>
    </div>
    )
  }

  // Insurance & Representation (+ optional insurance details). Extracted so it can be
  // merged into the "Damages & Insurance" step. Renders standalone (no liability column).
  /**
   * Case-type questions for step 2's optional group. Answers land in `branch`,
   * which is sent as `facts.liability`: vehicle crash type moves the liability
   * score and vehicle damage feeds `estimated_property_damage`; the rest is
   * detail for the attorney. Toxic, med-mal, wrongful-death and dog-bite also
   * have a case-type module in the injury block, so only what that module
   * does not ask is repeated here. The sub-type chosen on step 1 already covers
   * where a premises, assault or product incident happened.
   */
  const renderIncidentDetails = () => {
    const b = formData.branch as Record<string, any>
    const single = (key: string, defs: { value: string; labelKey: string }[], cols = 'grid-cols-2 sm:grid-cols-3') => (
      <div className={`mt-3 grid gap-2 ${cols}`}>
        {defs.map(({ value, labelKey }) => (
          <ChoiceTile key={value} selected={b[key] === value} onClick={() => setBranch(key, value)} label={t(`intake.${labelKey}`)} />
        ))}
      </div>
    )
    const checks = (items: { key: string; label: string }[]) => (
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {items.map(({ key, label }) => (
          <ChoiceTile key={key} selected={!!b[key]} onClick={() => setBranch(key, !b[key])} label={label} />
        ))}
      </div>
    )
    const question = (key: string, title: string, body: ReactNode, helper?: string) => (
      <div key={key}>
        <SectionHeader title={title} helper={helper} />
        {body}
      </div>
    )

    let questions: ReactNode[] = []
    if (isVehicle) {
      // A pedestrian had no vehicle to damage or rent a replacement for.
      const wasPedestrian = formData.incidentSubtype === 'pedestrian_accident' || b.crashType === 'pedestrian'
      questions = [
        question('crash', t('intake.vehicle_crashQuestion'), single('crashType', VEHICLE_CRASH_OPTIONS, 'grid-cols-2 sm:grid-cols-4'), tx('vehicle_crashHelper')),
        (!wasPedestrian || !!b.propertyDamage) && question('damage', t('intake.vehicle_propertyDamage'), (
          <>
            {single('propertyDamage', PROPERTY_DAMAGE_OPTIONS, 'grid-cols-2 sm:grid-cols-4')}
            {!!b.propertyDamage && (
              <div className="mt-4 space-y-4">
                <div>
                  <p className="text-[13px] font-semibold text-gray-800 dark:text-slate-200">{tx('vehicle_repairCostQuestion')}</p>
                  {single('propertyDamageCostRange', PROPERTY_DAMAGE_COST_OPTIONS)}
                </div>
                <div>
                  <p className="text-[13px] font-semibold text-gray-800 dark:text-slate-200">{tx('vehicle_rentalCostQuestion')}</p>
                  {single('rentalCostRange', RENTAL_COST_OPTIONS, 'grid-cols-2 sm:grid-cols-4')}
                </div>
              </div>
            )}
          </>
        )),
        question('evidence', t('intake.vehicle_liabilityEvidence'), checks([
          { key: 'policeReport', label: t('intake.vehicle_policeReport') },
          { key: 'ticketIssued', label: t('intake.vehicle_ticket') },
          { key: 'witnesses', label: t('intake.vehicle_witnesses') },
          { key: 'photosVideo', label: tx('vehicle_photos') },
          { key: 'videoEvidence', label: tx('vehicle_video') },
          { key: 'redLightViolation', label: tx('vehicle_redLight') },
          { key: 'duiOtherDriver', label: tx('vehicle_dui') },
        ]), tx('vehicle_evidenceHelper')),
        question('defendant', t('intake.vehicle_defendantQuestion'), single('defendantType', VEHICLE_DEFENDANT_OPTIONS)),
      ]
    } else if (isWorkplace) {
      questions = [
        question('cause', tx('wp_causeQuestion'), single('workplaceCause', WORKPLACE_CAUSE_OPTIONS), tx('wp_causeHelper')),
        question('reporting', tx('wp_reportingQuestion'), checks([
          { key: 'reportedToEmployer', label: tx('wp_reportedToEmployer') },
          { key: 'wcClaimFiled', label: tx('wp_claimFiled') },
        ])),
        question('thirdParty', tx('wp_thirdPartyQuestion'), single('thirdParty', WORKPLACE_THIRD_PARTY_OPTIONS, 'grid-cols-2 sm:grid-cols-4')),
      ]
    } else if (isSlipFall) {
      questions = [
        question('hazard', t('intake.slip_hazardQuestion'), single('hazardType', SLIP_HAZARD_OPTIONS), tx('slip_hazardHelper')),
        question('awareness', t('intake.slip_hazardAwareness'), checks([
          { key: 'employeesKnew', label: t('intake.slip_employeesKnew') },
          { key: 'warningSigns', label: t('intake.slip_warningSigns') },
          { key: 'hazardDuration', label: t('intake.slip_hazardDuration') },
        ]), tx('slip_awarenessHelper')),
        question('documentation', tx('slip_documentationQuestion'), checks([
          { key: 'incidentReport', label: tx('slip_incidentReport') },
          { key: 'slipPhotos', label: tx('slip_photosTaken') },
        ])),
      ]
    } else if (isProduct) {
      questions = [
        question('failure', t('intake.product_failureQuestion'), checks([
          { key: 'productMalfunction', label: t('intake.product_malfunction') },
          { key: 'productRecalled', label: t('intake.product_recalled') },
        ])),
        question('evidence', t('intake.product_evidenceQuestion'), checks([
          { key: 'hasProduct', label: t('intake.product_hasProduct') },
          { key: 'hasPackaging', label: t('intake.product_hasPackaging') },
          { key: 'hasReceipt', label: t('intake.product_hasReceipt') },
          { key: 'productPhotos', label: tx('product_photosAvailable') },
        ])),
      ]
    } else if (isAssault) {
      questions = [
        question('prior', tx('assault_priorIncidentsQuestion'), single('priorIncidents', YES_NO_NOT_SURE_OPTIONS), tx('assault_priorIncidentsHelper')),
        question('security', t('intake.assault_securityQuestion'), checks([
          { key: 'securityPresent', label: t('intake.assault_securityPresent') },
          { key: 'securityCameras', label: tx('assault_securityCameras') },
          { key: 'poorLighting', label: t('intake.assault_poorLighting') },
        ])),
        question('police', t('intake.assault_policeQuestion'), checks([
          { key: 'policeCalled', label: t('intake.assault_policeCalled') },
          { key: 'arrested', label: t('intake.assault_arrested') },
        ])),
      ]
    } else if (isDogBite) {
      questions = [
        question('owner', t('intake.dog_ownershipQuestion'), single('dogOwned', DOG_OWNERSHIP_OPTIONS), tx('dog_ownershipHelper')),
        question('aggression', t('intake.dog_priorAggressionQuestion'), single('priorAggression', PRIOR_AGGRESSION_OPTIONS)),
      ]
    } else if (isMedmal) {
      questions = [
        question('provider', t('intake.medmal_providerQuestion'), single('providerType', MEDMAL_PROVIDER_OPTIONS)),
        question('secondOpinion', tx('medmal_anotherDoctorQuestion'), single('anotherDoctorConfirmed', YES_NO_NOT_SURE_OPTIONS)),
      ]
    } else if (it === 'nursing_home_abuse') {
      questions = [
        question('reported', tx('nh_reportedQuestion'), single('nhReported', YES_NO_NOT_SURE_OPTIONS)),
        question('resident', tx('nh_stillResidentQuestion'), single('nhStillResident', YES_NO_NOT_SURE_OPTIONS)),
        question('complaints', tx('nh_priorComplaintsQuestion'), single('nhPriorComplaints', YES_NO_NOT_SURE_OPTIONS)),
      ]
    } else if (isOther) {
      questions = [
        question('whoCaused', tx('who_causedQuestion'), single('whoCaused', WHO_CAUSED_OPTIONS)),
        question('evidence', tx('other_evidenceQuestion'), checks([{ key: 'otherPhotos', label: tx('other_photos') }])),
      ]
    }
    if (questions.length === 0) return null
    return (
      <section className="space-y-5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{tx('incidentDetails_title')}</p>
        {questions}
      </section>
    )
  }

  const renderInsuranceStatus = (part?: 'attorney' | 'fault') => {
        const icLegal = formData.insuranceCoverage
        const cpLegal = formData.casePosture || {}
        const setInsuranceField = (field: string, value: string) =>
          updateForm({ insuranceCoverage: { ...icLegal, [field]: (icLegal as any)[field] === value ? '' : value } })
        const setFaultBelief = (value: string) => {
          setFormData(prev => {
            const next = prev.casePosture.faultBelief === value ? '' : value
            return {
              ...prev,
              casePosture: { ...prev.casePosture, faultBelief: next },
              branch: { ...prev.branch, faultParty: FAULT_BELIEF_TO_PARTY[next] || '' },
            }
          })
        }
        const liabilityOptionsForClaim = FAULT_BELIEF_OPTIONS.map((option) => {
          if (option.value !== 'other_party') return option
          const label = isVehicle
            ? tx('fault_otherDriver')
            : isSlipFall
              ? tx('fault_propertyOwner')
              : isMedmal
                ? tx('fault_provider')
                : tx('fault_otherPartyGeneric')
          return { ...option, label }
        })
        // Insurance & legal status — redesigned two-card layout with icon choices.
        const faultIconFor = (value: string): LucideIcon =>
          value === 'shared_fault' ? Users : value === 'not_sure' ? HelpCircle : isVehicle ? Car : Users
        const renderChoice = (
          active: boolean,
          onClick: () => void,
          _icon: LucideIcon,
          label: string,
          opts?: { tone?: 'emerald' | 'amber' | 'red'; stack?: boolean; key?: string }
        ) => <ChoiceTile key={opts?.key} selected={active} onClick={onClick} label={label} />
        const detailCard = (
          active: boolean,
          onClick: () => void,
          Icon: LucideIcon,
          title: string,
          subtitle: string,
          iconWrap: string,
          key?: string
        ) => (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={onClick}
            className={`flex items-center gap-2.5 rounded-xl border-[1.5px] px-3 py-2.5 text-left shadow-sm transition-all active:scale-[0.99] ${active ? 'border-brand-600 bg-brand-50 shadow' : 'border-gray-200 bg-white hover:border-brand-400 hover:bg-brand-50/40 hover:shadow-md'}`}
          >
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${active ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-300 bg-white'}`}>
              {active && <Check className="h-3.5 w-3.5" aria-hidden />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold leading-tight text-slate-900">{title}</span>
              <span className="block text-[11px] leading-4 text-slate-500">{subtitle}</span>
            </span>
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconWrap}`}><Icon className="h-4 w-4" aria-hidden /></span>
          </button>
        )
        const coverageMeta: Record<string, { Icon: LucideIcon; sub: string; wrap: string }> = {
          state_minimum: { Icon: Landmark, sub: tx('coverage_stateMinimum_sub'), wrap: 'bg-violet-100 text-violet-600' },
          '50000': { Icon: DollarSign, sub: tx('coverage_50k_sub'), wrap: 'bg-emerald-100 text-emerald-600' },
          '100000': { Icon: Shield, sub: tx('coverage_100k_sub'), wrap: 'bg-emerald-100 text-emerald-600' },
          commercial_policy: { Icon: Briefcase, sub: tx('coverage_commercial_sub'), wrap: 'bg-blue-100 text-blue-600' },
          umbrella_policy: { Icon: Umbrella, sub: tx('coverage_umbrella_sub'), wrap: 'bg-violet-100 text-violet-600' },
          not_sure: { Icon: HelpCircle, sub: tx('coverage_notSure_sub'), wrap: 'bg-slate-100 text-slate-500' },
        }
        const umUimMeta: Record<string, { Icon: LucideIcon; sub: string; wrap: string }> = {
          yes: { Icon: ShieldCheck, sub: tx('umuim_yes_sub'), wrap: 'bg-blue-100 text-blue-600' },
          no: { Icon: XCircle, sub: tx('umuim_no_sub'), wrap: 'bg-rose-100 text-rose-500' },
          not_sure: { Icon: HelpCircle, sub: tx('umuim_notSure_sub'), wrap: 'bg-slate-100 text-slate-500' },
        }
        const medPayMeta: Record<string, { Icon: LucideIcon; sub: string; wrap: string }> = {
          yes: { Icon: ShieldCheck, sub: '', wrap: 'bg-emerald-100 text-emerald-600' },
          no: { Icon: XCircle, sub: '', wrap: 'bg-rose-100 text-rose-500' },
          not_sure: { Icon: HelpCircle, sub: '', wrap: 'bg-slate-100 text-slate-500' },
        }
        const pipMeta: Record<string, { Icon: LucideIcon; sub: string; wrap: string }> = {
          yes: { Icon: ShieldCheck, sub: tx('pip_yes_sub'), wrap: 'bg-emerald-100 text-emerald-600' },
          no: { Icon: XCircle, sub: tx('pip_no_sub'), wrap: 'bg-rose-100 text-rose-500' },
          not_sure: { Icon: HelpCircle, sub: tx('pip_notSure_sub'), wrap: 'bg-slate-100 text-slate-500' },
        }
    const attorneyQuestion = (
                  <div id="intake-attorney-status" className="scroll-mt-24">
                    <SectionHeader title={<>{tx('legal_attorneyQuestion')}<RequiredTag label={tx('required_tag')} missing={missingRequired.attorney} /></>} helper={tx('legal_attorneyHelper')} />
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:max-w-md">
                      {ATTORNEY_STATUS_OPTIONS.map(({ value, label }) =>
                        renderChoice(
                          cpLegal.attorneyStatus === value,
                          () => {
                            setFormData(prev => ({
                              ...prev,
                              casePosture: {
                                ...prev.casePosture,
                                attorneyStatus: prev.casePosture.attorneyStatus === value ? '' : value,
                                ...(value !== 'hired' ? { attorneyName: '', secondOpinionInterest: '' } : {})
                              }
                            }))
                            setErrors(({ attorneyStatus: _cleared, ...rest }) => rest)
                          },
                          value === 'hired' ? User : UserX,
                          label,
                          { key: value }
                        )
                      )}
                    </div>
                  </div>
    )
    const faultQuestion = (
                  <div id="intake-fault" className="scroll-mt-24">
                    <SectionHeader title={<>{tx('legal_faultQuestion')}<RequiredTag label={tx('required_tag')} missing={missingRequired.fault} /></>} helper={tx('legal_faultHelper')} />
                    <div className="mt-3 grid gap-2 sm:grid-cols-3">
                      {liabilityOptionsForClaim.map(({ value, label }) =>
                        renderChoice(
                          cpLegal.faultBelief === value,
                          () => {
                            setFaultBelief(value)
                            setErrors(({ faultBelief: _cleared, ...rest }) => rest)
                          },
                          faultIconFor(value),
                          label,
                          { key: value }
                        )
                      )}
                    </div>
                    {errors.faultBelief && (
                      <p className="mt-2 text-xs text-red-600">{errors.faultBelief}</p>
                    )}
                  </div>
    )
    if (part === 'attorney') return attorneyQuestion
    if (part === 'fault') return faultQuestion
    return (
                <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                  {/* Settlement */}
                  <div>
                    <SectionHeader title={tx('legal_acceptedQuestion')} />
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {([
                        { value: 'no', label: tx('optionNo'), Icon: CheckCircle2, tone: 'emerald' as const },
                        { value: 'yes_received', label: tx('settlement_received'), Icon: Receipt, tone: 'amber' as const },
                        { value: 'yes', label: tx('settlement_accepted'), Icon: CheckCircle2, tone: 'amber' as const },
                        { value: 'not_sure', label: tx('optionNotSure'), Icon: HelpCircle, tone: undefined },
                      ]).map(({ value, label, Icon, tone }) =>
                        renderChoice(
                          cpLegal.acceptedSettlement === value,
                          () => {
                            setFormData(prev => ({
                              ...prev,
                              casePosture: {
                                ...prev.casePosture,
                                acceptedSettlement: prev.casePosture.acceptedSettlement === value ? '' : value,
                                ...(value !== 'yes' ? { acceptedSettlementAmount: '' } : {})
                              }
                            }))
                          },
                          Icon,
                          label,
                          { tone, key: value }
                        )
                      )}
                    </div>
                    {cpLegal.acceptedSettlement === 'yes' && (
                      <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                        <p className="text-sm font-semibold">{tx('legal_settledTitle')}</p>
                        <p className="mt-1 text-xs leading-5">{tx('legal_settledWarning')}</p>
                      </div>
                    )}
                  </div>
                </div>
    )
  }

  const subtypeOptions = getIncidentSubtypes(formData.injuryType)
  const isFreeTextSubtype = INCIDENT_SUBTYPE_FREE_TEXT.has(formData.injuryType)
  const selectedSubtype = subtypeOptions.find((option) => option.value === formData.incidentSubtype)
  const selectedSubtypeLabel = selectedSubtype
    ? tx(selectedSubtype.labelKey)
    : isFreeTextSubtype && formData.otherInjuryDescription.trim()
      ? formData.otherInjuryDescription.trim()
      : ''

  const chooseSubtype = (value: string) => {
    updateForm({ incidentSubtype: value })
    setErrors(({ incidentSubtype: _cleared, ...rest }) => rest)
    setSubtypeConfirming(value)
    if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current)
    collapseTimerRef.current = setTimeout(() => {
      setSubtypePanelOpen(false)
      setSubtypeConfirming(null)
      // The rest of step 1's required questions sit below, so carry the claimant to
      // the first one still empty rather than advancing.
      const fd = formDataRef.current
      const targetId = !fd.incidentDate
        ? 'intake-incident-basics'
        : !(fd.venue.state && fd.venue.county?.trim())
          ? 'intake-where'
          : null
      if (!targetId) return
      // Closing the panel brings the other case-type cards back above the target;
      // scrolling before that layout lands far past it on phones.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }))
    }, 400)
  }

  /**
   * The "what kind" question, opened in place under the row holding the type it
   * belongs to so the eye never has to leave the card that was just picked.
   *
   * One layout at every width. It began as an inline panel on desktop and a
   * bottom sheet on mobile, but once the options became chips the sheet was
   * carrying no weight the inline panel could not — and a sheet reads as a modal
   * interruption, which is the opposite of what a follow-up question is.
   */
  const renderSubtypePicker = () => {
    if (!subtypePanelOpen) return null
    if (subtypeOptions.length === 0 && !isFreeTextSubtype) return null
    const prompt = tx(INCIDENT_SUBTYPE_PROMPTS[formData.injuryType] || 'subtype_prompt_generic')
    const selectedType = INJURY_TYPES.find((entry) => entry.value === formData.injuryType)
    const primary = subtypeOptions.filter((option) => !option.secondary)

    // Subtype options render as compact cards (icon inside a soft circle, label
    // beneath, ring + check badge when chosen) so they read as a smaller echo of
    // the primary incident tiles above rather than as a separate pill toolbar.
    const chip = (option: (typeof subtypeOptions)[number], index: number, _muted = false) => {
      const { value, labelKey, chipLabelKey, icon: OptionIcon } = option
      const isChosen = formData.incidentSubtype === value
      const isConfirming = subtypeConfirming === value
      return (
        <button
          key={value}
          type="button"
          aria-pressed={isChosen}
          onClick={() => chooseSubtype(value)}
          style={{ animationDelay: `${Math.min(index, 8) * 25}ms` }}
          className={`cc-option-rise relative flex w-[96px] shrink-0 flex-col items-center justify-start gap-2.5 rounded-2xl px-3 py-4 text-center transition-all duration-150 active:scale-[0.99] motion-reduce:transition-none sm:w-28 ${
            isChosen
              ? 'bg-brand-50 shadow-md ring-2 ring-brand-500 dark:bg-brand-950/40 dark:ring-brand-400'
              : 'bg-white ring-1 ring-slate-200 hover:bg-slate-50 hover:ring-brand-300 dark:bg-slate-900/50 dark:ring-slate-700 dark:hover:bg-slate-900'
          }`}
        >
          {isChosen && (
            <span className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-brand-600 shadow-sm ring-2 ring-white dark:ring-slate-900" aria-hidden>
              <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />
            </span>
          )}
          <span
            className={`flex h-12 w-12 items-center justify-center rounded-full sm:h-14 sm:w-14 ${
              isChosen ? 'bg-brand-100 dark:bg-brand-900/50' : 'bg-slate-100 dark:bg-slate-800'
            }`}
          >
            {isConfirming ? (
              <Check className="h-6 w-6 text-brand-600 dark:text-brand-300" strokeWidth={3} aria-hidden />
            ) : (
              <OptionIcon
                className={`h-6 w-6 ${isChosen ? 'text-brand-600 dark:text-brand-300' : 'text-slate-500 dark:text-slate-400'}`}
                strokeWidth={1.9}
                aria-hidden
              />
            )}
          </span>
          <span
            className={`text-[13px] font-medium leading-tight sm:text-sm ${
              isChosen ? 'text-brand-900 dark:text-brand-100' : 'text-slate-700 dark:text-slate-200'
            }`}
          >
            {tx(chipLabelKey || labelKey)}
          </span>
        </button>
      )
    }

    return (
      <div className="cc-panel-drop col-span-3 mt-5 rounded-2xl bg-slate-50/80 px-4 py-5 dark:bg-slate-800/40">
        {/* Reads as a second question rather than a stray box: the answered part
            is stated, ruled off, and the new question sits underneath it. */}
        {/* Stack + center on narrow screens so "Choose another incident" isn't
            pinned to the right edge (CP-543). Keep the side-by-side chip/button
            layout from sm and up. */}
        <div className="flex flex-col items-center gap-3 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <span className="inline-flex min-w-0 items-center gap-2 rounded-full border border-brand-100 bg-white py-1 pl-1 pr-3.5 shadow-sm dark:border-brand-800/60 dark:bg-slate-800/80">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white shadow-sm">
              <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />
            </span>
            <span className="truncate text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              {selectedType ? t(`intake.${selectedType.labelKey}`) : ''}
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              setSubtypePanelOpen(false)
              updateForm({ injuryType: '', claimType: '', incidentSubtype: '', otherInjuryDescription: '', branch: {} })
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-[11px] font-semibold text-slate-600 shadow-sm transition-all hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 hover:shadow sm:text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-brand-200"
          >
            <CornerUpLeft className="h-3.5 w-3.5" aria-hidden />
            {tx('subtype_chooseAnother')}
          </button>
        </div>
        <div className="border-t border-slate-200/80 pt-5 dark:border-slate-700/70">
          <p className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100 sm:text-base">{prompt}</p>
          <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">{tx('subtype_helper')}</p>
          {isFreeTextSubtype ? (
            <textarea
              value={formData.otherInjuryDescription}
              onChange={(e) => {
                updateForm({ otherInjuryDescription: e.target.value })
                if (e.target.value.trim()) setErrors(({ incidentSubtype: _cleared, ...rest }) => rest)
              }}
              placeholder={tx('subtype_other_placeholder')}
              rows={3}
              className="mt-4 w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-brand-500 dark:focus:ring-brand-800"
            />
          ) : (
            <div className="mt-5 flex flex-wrap justify-center gap-3 sm:gap-4">
              {primary.map((option, index) => chip(option, index))}
            </div>
          )}
        </div>
      </div>
    )
  }

  /**
   * Renders one section. Sections that are split across the required and optional
   * parts of a screen take `part` to pick which piece to return.
   */
  const renderStepContent = (step: Step, part?: string): ReactNode => {
    switch (step) {
      case 'injury_type': {
        const selectedIndex = INJURY_TYPES.findIndex((entry) => entry.value === formData.injuryType)
        const columns = isPhone ? 2 : 3
        // The follow-up question opens under the row holding the chosen tile
        // rather than under the whole grid, so the answer and the question it
        // raised stay next to each other. A tile in the last, short row puts the
        // panel after the final tile.
        const panelAfterIndex =
          selectedIndex < 0
            ? -1
            : subtypePanelOpen
              ? selectedIndex
              : Math.min(Math.floor(selectedIndex / columns) * columns + columns - 1, INJURY_TYPES.length - 1)
        return (
          <div>
            <SectionHeader title={<>{t('intake.injuryType')}<RequiredTag label={tx('required_tag')} missing={missingRequired.incidentType} /></>} helper={t('intake.injuryTypeHelp')} />
            <div className={`mt-3 grid gap-2 ${subtypePanelOpen && formData.injuryType ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3'}`}>
              {INJURY_TYPES.map(({ value, labelKey, icon: Icon }, index) => {
                if (subtypePanelOpen && formData.injuryType && value !== formData.injuryType) return null
                return (
                <Fragment key={value}>
                <button
                  type="button"
                  aria-pressed={formData.injuryType === value}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.currentTarget.focus({ preventScroll: true })
                    if (formData.injuryType === value) {
                      if (hasIncidentSubtypes(value)) {
                        setSubtypePanelOpen(true)
                        return
                      }
                      updateForm({ injuryType: '', claimType: '', incidentSubtype: '', otherInjuryDescription: '', branch: {} })
                      return
                    }
                    updateForm({
                      injuryType: value,
                      claimType: injuryTypeToClaimType(value),
                      incidentSubtype: '',
                      branch: {},
                    })
                    setSubtypePanelOpen(hasIncidentSubtypes(value))
                  }}
                  className={`relative flex min-h-[3.25rem] min-w-0 items-center gap-2.5 rounded-xl border-[1.5px] px-3 py-2 text-left transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 motion-reduce:transition-none ${
                    formData.injuryType === value
                      ? 'border-brand-600 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/15'
                      : 'border-slate-200 bg-white hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:hover:border-brand-500/50'
                  }`}
                >
                  <Icon
                    className={`h-5 w-5 shrink-0 ${formData.injuryType === value ? 'text-brand-600 dark:text-brand-300' : 'text-slate-400 dark:text-slate-500'}`}
                    strokeWidth={formData.injuryType === value ? 2.2 : 1.9}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold leading-tight text-gray-900 [overflow-wrap:anywhere] sm:text-sm dark:text-slate-100">
                      {t(`intake.${labelKey}`)}
                    </span>
                    {formData.injuryType === value && selectedSubtypeLabel && (
                      <span className="mt-0.5 block truncate text-[11px] font-medium leading-tight text-brand-700 dark:text-brand-300">
                        {selectedSubtypeLabel}
                      </span>
                    )}
                  </span>
                  {formData.injuryType === value && (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white dark:bg-brand-400" aria-hidden>
                      <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
                    </span>
                  )}
                </button>
                {index === panelAfterIndex && renderSubtypePicker()}
                </Fragment>
                )
              })}
            </div>
          </div>
        )
      }

      case 'when': {
        const detectedDisplay = detectedLocation ? [detectedLocation.city, detectedLocation.county, detectedLocation.state].filter(Boolean).join(', ') : ''
        const countyOptions = formData.venue.state ? getCountiesForState(formData.venue.state) : []
        // A location that arrived without a ZIP (detected, restored, or filled from
        // the narrative) is shown in the full fields so it can be checked.
        const showManualLocation = manualLocation || (!formData.venue.zip && !!formData.venue.state)
        // For a wrongful-death claim the medical question is reframed to ask, in past
        // tense, about the care the decedent received before passing.
        const isDeceased = formData.injuredParty === 'deceased'
        const NARRATIVE_MAX = 1000
        const narrativeLen = formData.narrative.length
        // Helpful-detail prompts adapt to the incident type chosen in "What happened?".
        const narrativeHints = isVehicle
          ? [tx('hint_whoCaused'), tx('hint_policeCalled'), tx('hint_witnesses'), tx('hint_photos')]
          : isSlipFall
            ? [tx('hint_slip_cause'), tx('hint_slip_reported'), tx('hint_witnesses'), tx('hint_slip_photos')]
            : isWorkplace
            ? [tx('hint_wp_what'), tx('hint_wp_reported'), tx('hint_wp_missedWork'), tx('hint_wp_thirdParty')]
            : isMedmal
              ? [tx('hint_medmal_provider'), tx('hint_medmal_wrong'), tx('hint_medmal_when'), tx('hint_medmal_records')]
              : isDogBite
                ? [tx('hint_dog_owner'), tx('hint_dog_reported'), tx('hint_witnesses'), tx('hint_dog_photos')]
                : isProduct
                  ? [tx('hint_product_what'), tx('hint_product_malfunction'), tx('hint_product_have'), tx('hint_product_receipt')]
                  : isAssault
                    ? [tx('hint_assault_where'), tx('hint_policeCalled'), tx('hint_witnesses'), tx('hint_assault_security')]
                      : isToxic
                      ? [tx('hint_toxic_substance'), tx('hint_toxic_where'), tx('hint_toxic_symptoms'), tx('hint_medmal_records')]
                      : [tx('hint_whatHappened'), tx('hint_whoCaused'), tx('hint_witnesses'), tx('hint_photos')]
        // The narrative example also adapts to the incident type chosen in step 1
        // so the prompt feels relevant to the claimant's situation.
        const narrativePlaceholder = isVehicle
          ? tx('narrative_ph_vehicle')
          : isSlipFall
            ? tx('narrative_ph_slipFall')
            : isWorkplace
              ? tx('narrative_ph_workplace')
              : isMedmal
                ? tx('narrative_ph_medmal')
                : isDogBite
                  ? tx('narrative_ph_dogBite')
                  : isProduct
                    ? tx('narrative_ph_product')
                    : isAssault
                      ? tx('narrative_ph_assault')
                      : isToxic
                        ? tx('narrative_ph_toxic')
                        : tx('narrative_placeholder')
        const isoOffset = (opts: { days?: number; months?: number; years?: number }) => {
          const d = new Date()
          if (opts.days) d.setDate(d.getDate() - opts.days)
          if (opts.months) d.setMonth(d.getMonth() - opts.months)
          if (opts.years) d.setFullYear(d.getFullYear() - opts.years)
          return toLocalIso(d)
        }
        const datePresets = [
          { key: 'today', label: tx('datePreset_today'), iso: isoToday(), Icon: CalendarCheck },
          { key: 'lastWeek', label: tx('datePreset_lastWeek'), iso: isoOffset({ days: 7 }), Icon: CalendarDays },
          { key: 'lastMonth', label: tx('datePreset_lastMonth'), iso: isoOffset({ months: 1 }), Icon: CalendarClock },
          { key: 'lastYear', label: tx('datePreset_lastYear'), iso: isoOffset({ years: 1 }), Icon: History },
        ]
        const applyPresetDate = (iso: string) => {
          setCustomDate(iso)
          updateForm({ incidentDatePreset: 'custom', incidentDate: iso })
          setErrors(({ incidentDate: _cleared, ...rest }) => rest)
        }
        const venueStateName = US_STATES.find(s => s.code === formData.venue.state)?.name
        const basics = (
                <div id="intake-incident-basics" className="scroll-mt-24 space-y-5">
                {/* When */}
                <div>
                  <SectionHeader title={<>{tx('when_heading')}<RequiredTag label={tx('required_tag')} missing={missingRequired.incidentDate} /></>} helper={tx('when_helper')} />
                  {/* When + Where now share a row, so the "When" column is only half-width.
                      Stack the deadline card BELOW the date field/presets (rather than beside
                      them) so the date box and preset buttons keep their full width. */}
                  <div className="mt-2 space-y-3">
                    <div>
                      {/* Date box + presets span the full column width. The old 3/4 cap on
                          sm+ left the 4-up presets too cramped on tablets (iPad), where the
                          fixed-size labels spilled outside their buttons and overlapped
                          neighbours — CP-577 (also CP-372/CP-369). Full width gives every
                          preset room in every language. */}
                      <div className="flex w-full flex-col gap-2">
                      {/* Exact date drives the filing deadline, so lead with it. */}
                      {/* Any click in the box opens the picker. showPicker() needs a user
                          gesture, which this click is; iOS ignores it and opens the picker
                          from the focused input / bound label instead. */}
                      <div
                        onClick={() => {
                          const el = document.getElementById('incident-exact-date') as (HTMLInputElement & { showPicker?: () => void }) | null
                          if (!el) return
                          el.focus({ preventScroll: true })
                          try {
                            if (typeof el.showPicker === 'function') el.showPicker()
                          } catch { /* already open, or not allowed in this browser */ }
                        }}
                        className={`group relative w-full cursor-pointer rounded-xl border bg-white py-1 pl-3.5 pr-2.5 shadow-sm transition-all focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/25 dark:bg-slate-900/40 ${errors.incidentDate ? 'border-red-400 ring-1 ring-red-400' : 'border-slate-300 hover:border-slate-400 dark:border-slate-600 dark:hover:border-slate-500'}`}>
                        <div className="flex items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <label htmlFor="incident-exact-date" className="block text-center !text-[13px] font-semibold uppercase tracking-wide text-gray-500 dark:text-slate-400">{tx('when_selectDate')}</label>
                            <div className="relative">
                            <input
                              id="incident-exact-date"
                              type="date"
                              min={MIN_INCIDENT_DATE}
                              max={isoToday()}
                              data-empty={exactDateValue || dateInputFocused ? undefined : 'true'}
                              value={exactDateValue}
                              onFocus={() => setDateInputFocused(true)}
                              onBlur={() => setDateInputFocused(false)}
                              onChange={e => {
                                const val = e.target.value
                                // An incident can't happen in the future. `max` disables
                                // future dates in the native picker, but a typed-in future
                                // date can still slip through on some browsers — reject it
                                // so it never sticks, and flag it inline.
                                if (val && val > isoToday()) {
                                  setErrors(prev => ({ ...prev, incidentDate: tx('error_futureDate') }))
                                  return
                                }
                                setCustomDate(val)
                                if (val) {
                                  updateForm({ incidentDatePreset: 'custom', incidentDate: val })
                                  setErrors(({ incidentDate: _cleared, ...rest }) => rest)
                                } else {
                                  updateForm({ incidentDatePreset: '', incidentDate: '' })
                                }
                              }}
                              className="date-input-clean !min-h-0 w-full min-w-0 max-w-full !border-0 !bg-transparent !p-0 text-center !text-[17px] font-medium text-gray-900 focus:!ring-0 dark:text-slate-100"
                            />
                            {/* While focused the browser's own mm/dd/yyyy segments show instead:
                                its highlighted segment bleeds through this overlay otherwise. */}
                            {!exactDateValue && !dateInputFocused && (
                              <span
                                aria-hidden
                                className="pointer-events-none absolute inset-0 flex items-center justify-center text-[17px] font-medium tracking-wide text-slate-400 dark:text-slate-500"
                              >
                                {tx('when_datePlaceholder')}
                              </span>
                            )}
                            </div>
                          </div>
                          {/* A <label> bound to the input is the only reliable way to open
                              the native date picker on iOS Safari, where showPicker() is
                              gated behind user activation and a synthetic click is ignored,
                              so tapping the button did nothing (CP-521). The box's click
                              handler calls showPicker() for desktop. */}
                          <label
                            htmlFor="incident-exact-date"
                            aria-label={tx('when_selectDate')}
                            className="flex h-8 w-14 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-brand-50 text-brand-600 transition-colors hover:bg-brand-100 dark:bg-brand-500/15 dark:text-brand-300 dark:hover:bg-brand-500/25"
                          >
                            <CalendarDays className="h-5 w-5" aria-hidden />
                          </label>
                        </div>
                      </div>
                      {/* Quick date presets. Two columns on mobile so each label fits in
                          full ("Last Week" was being truncated to "Last" and buttons
                          overlapped in a cramped 4-up row — CP-369); single row on sm+. */}
                      <div className="grid w-full grid-cols-2 gap-1.5 sm:grid-cols-4 sm:gap-1">
                        {datePresets.map(p => {
                          const active = formData.incidentDatePreset === 'custom' && customDate === p.iso
                          return (
                            <button
                              key={p.key}
                              type="button"
                              onClick={() => applyPresetDate(p.iso)}
                              className={`flex !min-h-0 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg border px-1.5 py-1.5 text-center text-xs font-semibold leading-tight transition-colors sm:text-[11px] ${active ? 'border-brand-600 bg-brand-50 text-brand-800 dark:border-brand-400 dark:bg-brand-500/15 dark:text-brand-200' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                            >
                              {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                              {p.label}
                            </button>
                          )
                        })}
                      </div>
                      </div>
                      {!whenDateChosen && (
                        <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-tight text-gray-500">
                          <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-brand-600" aria-hidden /> <span className="min-w-0">{tx('when_dateReassure')}</span>
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Where */}
                <div id="intake-where" className="scroll-mt-24">
                  <SectionHeader title={<>{t('intake.where')}<RequiredTag label={tx('required_tag')} missing={missingRequired.location} /></>} helper={t('intake.whereHelp')} />
                  <div className="mt-2">
                    {detectedLocation && !locationAccepted && !formData.venue.state && (
                      <div className="mb-3 flex w-fit max-w-full flex-wrap items-center gap-2.5 rounded-xl border border-brand-200 bg-gradient-to-br from-brand-50 to-white px-3 py-2 shadow-sm dark:border-brand-500/30 dark:from-brand-500/10 dark:to-slate-900/20">
                        <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-brand-600 shadow-sm ring-1 ring-brand-100 dark:bg-slate-800 dark:text-brand-300 dark:ring-brand-500/30">
                          <MapPin className="h-4 w-4" aria-hidden />
                          <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white dark:ring-slate-900">
                            <Check className="h-2 w-2" aria-hidden />
                          </span>
                        </span>
                        <div className="min-w-0">
                          <p className="text-[10px] font-semibold uppercase leading-none tracking-wide text-brand-600 dark:text-brand-300">{t('intake.weDetectedLocation').replace(/[:：]\s*$/, '')}</p>
                          <p className="truncate font-display text-sm font-bold leading-tight text-slate-900 dark:text-slate-100">{detectedDisplay}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const county = sanitizeDetectedCounty(detectedLocation.state, detectedLocation.county)
                            updateForm({ venue: { ...formData.venue, state: detectedLocation.state, county, city: detectedLocation.city } })
                            setLocationAccepted(true)
                            setDetectedLocation(null)
                            if (!county) {
                              setErrors((current) => ({ ...current, county: t('intake.enterCounty') }))
                            }
                          }}
                          className="ml-1 inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden /> {t('intake.useLocation')}
                        </button>
                        <button type="button" onClick={() => setDetectedLocation(null)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">{t('intake.change')}</button>
                      </div>
                    )}
                    {(!detectedLocation || locationAccepted || formData.venue.state) && (
                      <>
                      <div className="flex flex-wrap items-end gap-x-3 gap-y-1.5">
                        <div className="w-36">
                          <label htmlFor="intake-zip" className="mb-1 flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-gray-700 md:text-xs"><MapPin className="h-3.5 w-3.5 shrink-0 text-brand-600" /> {tx('where_zipLabel')}</label>
                          <input
                            id="intake-zip"
                            type="text"
                            inputMode="numeric"
                            autoComplete="postal-code"
                            maxLength={5}
                            value={formData.venue.zip || ''}
                            onChange={(e) => void changeZip(e.target.value)}
                            placeholder={tx('where_zipPlaceholder')}
                            aria-invalid={!showManualLocation && !!(errors.state || errors.county)}
                            className={`input w-full border-gray-300 text-base tracking-wider focus-visible:ring-inset focus-visible:ring-offset-0 md:text-sm ${!showManualLocation && (errors.state || errors.county) ? 'border-red-500' : ''}`}
                          />
                        </div>
                        {zipLookup.status === 'loading' && (
                          <p className="pb-2.5 text-xs text-gray-500">{tx('where_zipLookingUp')}</p>
                        )}
                        {!showManualLocation && formData.venue.state && formData.venue.county && (
                          <p className="flex items-center gap-1.5 pb-2 text-sm font-medium text-gray-800 dark:text-slate-200">
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                            {formData.venue.county}, {formData.venue.state}
                            <button type="button" onClick={() => setManualLocation(true)} className="!min-h-0 text-xs font-semibold text-brand-700 underline underline-offset-2 hover:opacity-80">{t('intake.change')}</button>
                          </p>
                        )}
                        {!showManualLocation && !formData.venue.zip && (
                          <button type="button" onClick={() => setManualLocation(true)} className="!min-h-0 pb-2.5 text-xs font-semibold text-brand-700 underline underline-offset-2 hover:opacity-80">{tx('where_manualLink')}</button>
                        )}
                      </div>
                      {zipLookup.status === 'unknown' && (
                        <p className="mt-1.5 text-xs text-amber-700">{tx('where_zipUnknown')}</p>
                      )}
                      {!showManualLocation && zipLookup.status === 'found' && zipLookup.counties.length > 1 && (
                        <div className="mt-2">
                          <p className="text-xs font-semibold text-gray-700 dark:text-slate-300">{tx('where_zipWhichCounty')}</p>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {zipLookup.counties.map((county) => {
                              const selected = formData.venue.county === county
                              return (
                                <button
                                  key={county}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => updateVenue({ county })}
                                  className={`rounded-lg border-[1.5px] px-3 py-1.5 text-xs font-semibold transition-colors ${selected ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-400'}`}
                                >
                                  {county}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}
                      {showManualLocation && (
                      // Keep State/County/City stacked through tablet widths so the
                      // native dropdowns stay readable (CP-544). Side-by-side from md+.
                      // text-base on mobile avoids iOS focus-zoom; md:text-sm restores denser desktop.
                      <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1.2fr)]">
                        <div className="min-w-0">
                          <label className="mb-1 flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-gray-700 md:text-xs"><MapPin className="h-3.5 w-3.5 shrink-0 text-brand-600" /> {t('intake.state')}<span className="ml-0.5 font-semibold text-red-500" aria-hidden>*</span></label>
                          <select
                            value={formData.venue.state}
                            onChange={e => {
                              const state = e.target.value
                              // Changing the state invalidates a previously detected/entered
                              // county AND city (both are state-specific). Clearing the city too
                              // prevents mismatches like "Palo Alto, Litchfield, CT".
                              const stateChanged = formData.venue.state !== state
                              updateVenue({
                                state,
                                county: stateChanged ? '' : formData.venue.county,
                                city: stateChanged ? '' : formData.venue.city,
                              })
                            }}
                            className={`input w-full border-gray-300 text-base focus-visible:ring-inset focus-visible:ring-offset-0 md:text-sm ${errors.state ? 'border-red-500' : ''}`}
                          >
                            <option value="">{t('intake.selectState')}</option>
                            {US_STATES.map(s => (<option key={s.code} value={s.code}>{s.name}</option>))}
                          </select>
                        </div>
                        <div className="min-w-0">
                          <label className="mb-1 flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-gray-700 md:text-xs"><Building2 className="h-3.5 w-3.5 shrink-0 text-brand-600" /> {t('intake.county')}<span className="ml-0.5 font-semibold text-red-500" aria-hidden>*</span></label>
                          {countyOptions.length > 0 ? (
                            <select value={formData.venue.county} onChange={e => updateVenue({ county: e.target.value })} className={`input w-full border-gray-300 text-base focus-visible:ring-inset focus-visible:ring-offset-0 md:text-sm ${errors.county ? 'border-red-500' : ''}`}>
                              <option value="">{t('intake.searchCounty')}</option>
                              {(countyOptions ?? []).map(c => (<option key={c} value={c}>{c}</option>))}
                            </select>
                          ) : (
                            <input type="text" maxLength={80} value={formData.venue.county} onChange={e => updateVenue({ county: e.target.value })} className={`input w-full border-gray-300 text-base focus-visible:ring-inset focus-visible:ring-offset-0 md:text-sm ${errors.county ? 'border-red-500' : ''}`} placeholder={tx('where_countyPlaceholder')} />
                          )}
                        </div>
                        <div className="min-w-0">
                          <label className="mb-1 flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-gray-700 md:text-xs"><MapPin className="h-3.5 w-3.5 shrink-0 text-brand-600" /> {t('intake.city')}</label>
                          <input type="text" maxLength={80} value={formData.venue.city} onChange={e => updateVenue({ city: e.target.value })} className="input w-full border-gray-300 text-base focus-visible:ring-inset focus-visible:ring-offset-0 md:text-sm" placeholder={tx('where_cityPlaceholder')} />
                        </div>
                      </div>
                      )}
                      </>
                    )}
                    <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-tight text-gray-400">
                      <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> <span className="min-w-0">{tx('where_reassure')}</span>
                    </p>
                  </div>
                </div>
                {/* Estimated filing deadline: full-width banner across the When + Where
                    columns, laid out on two lines (headline row + estimate note). */}
                {hasFilingDeadline && (() => {
                  const isExpired = solPreview?.status === 'expired'
                  const isCritical = solPreview?.status === 'critical'
                  const isWarning = solPreview?.status === 'warning'
                  const isUrgent = isExpired || isCritical
                  const bannerBorder = isUrgent ? 'border-red-300' : isWarning ? 'border-amber-200' : 'border-emerald-200'
                  const bannerBg = isUrgent ? 'bg-red-50/80' : isWarning ? 'bg-amber-50/70' : 'bg-emerald-50/70'
                  const bannerDarkBorder = isUrgent ? 'dark:border-red-500/40' : isWarning ? 'dark:border-amber-500/30' : 'dark:border-emerald-500/30'
                  const bannerDarkBg = isUrgent ? 'dark:bg-red-500/10' : isWarning ? 'dark:bg-amber-500/10' : 'dark:bg-emerald-500/10'
                  const labelColor = isUrgent ? 'text-red-700 dark:text-red-300' : isWarning ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'
                  const dateColor = isUrgent ? 'text-red-900 dark:text-red-200' : isWarning ? 'text-amber-800 dark:text-amber-200' : 'text-emerald-800 dark:text-emerald-200'
                  const noteColor = isUrgent ? 'text-red-700/80 dark:text-red-300/80' : isWarning ? 'text-amber-700/80 dark:text-amber-300/80' : 'text-emerald-700/80 dark:text-emerald-300/80'
                  return (
                  <div className={`w-fit max-w-full rounded-lg border px-3 py-1.5 ${bannerBorder} ${bannerBg} ${bannerDarkBorder} ${bannerDarkBg}`}>
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <span className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${labelColor}`}>
                        {isUrgent
                          ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 self-center" aria-hidden />
                          : <CalendarClock className="h-3.5 w-3.5 shrink-0 self-center" aria-hidden />}
                        {' '}{isExpired ? tx('sol_expired') : tx('sol_estimatedFilingDeadline')}
                      </span>
                      <span className={`font-display text-base font-bold leading-none ${dateColor}`}>{filingDeadlineLong}</span>
                      {filingDaysRemaining != null && (
                        <span className={`text-[11px] font-medium ${labelColor}`}>
                          {isExpired
                            ? tx('sol_expiredAgo')
                            : tx(filingDaysRemaining === 1 ? 'sol_dayRemainingShort' : 'sol_daysRemainingShort').replace('{days}', String(filingDaysRemaining))}
                        </span>
                      )}
                    </div>
                    {isExpired && (
                      <p className={`mt-1 text-xs font-semibold leading-snug ${labelColor}`}>
                        {tx('sol_expiredWarning')}
                      </p>
                    )}
                    <p className={`mt-0.5 text-[11px] leading-snug ${noteColor}`}>{tx('whenCard_estimateNote').replace('{state}', venueStateName || tx('whenCard_yourState'))}</p>
                    <LegalVerificationNotice
                      verification={solPreview?.authority?.verification}
                      audience="plaintiff"
                      message={tx('sol_legalVerification')}
                      compact
                      className="mt-1.5"
                    />
                  </div>
                  )
                })()}
                </div>
        )
        const whoInjured = (
                <div>
                  <p className="flex items-center gap-1.5 font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100">{tx('injuredParty_heading')}</p>
                  <p className="mt-0.5 text-xs leading-snug text-gray-500 sm:text-sm">{tx('injuredParty_helper')}</p>
                  <div className="mt-2">
                    <select
                      id="injuredParty-when"
                      value={formData.injuredParty}
                      onChange={(e) => updateForm({ injuredParty: e.target.value as typeof formData.injuredParty })}
                      className="input w-full max-w-md border-gray-300 text-base focus-visible:ring-inset focus-visible:ring-offset-0 md:max-w-xs md:text-sm"
                    >
                      <option value="self">{tx('injuredParty_self')}</option>
                      <option value="child">{tx('injuredParty_child')}</option>
                      <option value="dependent">{tx('injuredParty_dependent')}</option>
                      <option value="deceased">{tx('injuredParty_deceased')}</option>
                    </select>
                  </div>
                </div>
        )
        const story = (
                <div>
                  <p className="flex items-center gap-1.5 font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100">{tx('narrative_heading')}</p>
                  <p className="mt-0.5 text-xs leading-snug text-gray-500 sm:text-sm">{tx('narrative_helper')}</p>
                  <div className="mt-2">
                    <div className="relative">
                      <textarea
                        value={formData.narrative}
                        onChange={e => {
                          narrativeTypedRef.current = true
                          updateForm({ narrative: e.target.value.slice(0, NARRATIVE_MAX) })
                        }}
                        // Leaving the box is a clearer "I'm done" than any pause,
                        // so don't make them wait out the debounce.
                        onBlur={() => { if (narrativeTypedRef.current) void runIncidentDetection() }}
                        placeholder={narrativePlaceholder}
                        rows={5}
                        maxLength={NARRATIVE_MAX}
                        className="input w-full resize-none rounded-xl border-gray-300 py-3 pb-7 text-base leading-relaxed !min-h-[9rem] focus-visible:ring-inset focus-visible:ring-offset-0"
                      />
                      <span className="pointer-events-none absolute bottom-2 right-3 text-[11px] tabular-nums text-gray-400">
                        {narrativeLen} / {NARRATIVE_MAX}
                      </span>
                    </div>
                    {/* Helpful details: suggestions to spark recall, not a checklist */}
                    <div className="mt-1 flex w-full flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800/40">
                      <p className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        <Lightbulb className="h-3.5 w-3.5 text-amber-500" aria-hidden /> {tx('narrative_hintsLabel')}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {narrativeHints.map(hint => (
                          <span key={hint} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 shadow-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-brand-400" aria-hidden /> {hint}
                          </span>
                        ))}
                      </div>
                    </div>
                    {/*
                      Detection runs itself once the story is long enough. What
                      the claimant sees is the result — the fields it filled in,
                      each one clearable — rather than a button to press and a
                      confirmation to give before anything happens.
                    */}
                    {detecting && (
                      <p className="mt-3 flex items-center gap-1.5 text-[13px] font-medium text-brand-700 dark:text-brand-300">
                        <RotateCw className="h-3.5 w-3.5 animate-spin" aria-hidden /> {tx('ai_detecting')}
                      </p>
                    )}
                    {!detecting && detectionError && formData.narrative.trim().length >= NARRATIVE_DETECT_MIN && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <p className="text-[11px] text-slate-500">{tx('ai_error')}</p>
                        <button
                          type="button"
                          onClick={() => { detectionAttemptRef.current = ''; void runIncidentDetection() }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-300"
                        >
                          <RotateCw className="h-3.5 w-3.5" aria-hidden /> {tx('ai_retry')}
                        </button>
                      </div>
                    )}
                    {!detecting && !detectionDismissed && autoFilled.length > 0 && (
                      <div className="mt-3 rounded-xl border border-brand-200 bg-brand-50/60 p-3 dark:border-brand-500/30 dark:bg-brand-500/10">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white"><Sparkles className="h-3.5 w-3.5" aria-hidden /></span>
                            <p className="text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('ai_autoFilledTitle')}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDetectionDismissed(true)}
                            aria-label={tx('ai_dismiss')}
                            className="shrink-0 rounded-lg p-1 text-slate-400 transition-colors hover:bg-white/60 hover:text-slate-600 dark:hover:bg-slate-800"
                          >
                            <X className="h-4 w-4" aria-hidden />
                          </button>
                        </div>
                        <p className="mt-1 text-xs leading-snug text-slate-600 dark:text-slate-300">{tx('ai_autoFilledHelp')}</p>
                        {detection?.summary && (
                          <p className="mt-2 text-sm leading-snug text-slate-700 dark:text-slate-200"><span className="font-semibold">{tx('ai_summaryLabel')}:</span> {detection.summary}</p>
                        )}
                        <ul className="mt-2.5 space-y-1.5">
                          {autoFilled.map(field => (
                            <li key={field.key} className="flex items-center justify-between gap-2 rounded-lg border border-brand-200/70 bg-white px-2.5 py-1.5 dark:border-brand-500/20 dark:bg-slate-900/40">
                              <span className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                                <span className="font-semibold text-slate-800 dark:text-slate-100">{field.label}:</span> {field.value}
                              </span>
                              <button
                                type="button"
                                onClick={() => clearAutoFilledField(field)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                <X className="h-3 w-3" aria-hidden /> {tx('ai_clearField')}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
        )
        // EMS / ambulance — transport, not a facility, so captured as its own yes/no.
        const emsQuestion = !isDeceased && (
                <div>
                  <p className="flex items-center gap-1.5 font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100">{tx('initialCare_emsQuestion')}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:max-w-xs">
                    {[
                      { value: 'yes', label: tx('optionYes') },
                      { value: 'no', label: tx('optionNo') },
                    ].map(({ value, label }) => {
                      const selected = formData.emsResponded === value
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => updateForm({ emsResponded: formData.emsResponded === value ? '' : value })}
                          className={`flex items-center justify-center gap-1.5 rounded-xl border-[1.5px] px-3 py-2 text-sm font-semibold transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-gray-200 bg-white text-gray-800 hover:border-brand-400'}`}
                        >
                          {selected && <Check className="h-4 w-4 text-brand-600" aria-hidden />}
                          {label}
                        </button>
                      )
                    })}
                  </div>
                </div>
        )
        // Where care was FIRST received (single facility).
        const treatment = (
                <div id="intake-treatment">
                  <SectionHeader title={<>{tx(isDeceased ? 'treatment_heading_deceased' : 'treatment_heading')}<RequiredTag label={tx('required_tag')} missing={missingRequired.treatment} /></>} helper={tx(isDeceased ? 'treatment_helper_deceased' : 'treatment_helper')} />
                  <div className="mt-3">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                      {MEDICAL_TREATMENT_OPTIONS.map(({ value }) => (
                        <ChoiceTile
                          key={value}
                          selected={formData.medicalTreatment.includes(value)}
                          onClick={() => toggleMedicalTreatment(value)}
                          label={value === 'none' && isDeceased ? tx('treatment_none_deceased') : getOptionLabel(MEDICAL_TREATMENT_OPTIONS, value)}
                        />
                      ))}
                    </div>
                    {errors.medicalTreatment && (
                      <p className="mt-2 text-xs text-red-600">{errors.medicalTreatment}</p>
                    )}
                    <p className="mt-2 text-[11px] leading-snug text-gray-500">{tx('treatment_tip')}</p>
                  </div>
                </div>
        )
        // How soon after the incident — only relevant once some care was received.
        const careTiming = formData.medicalTreatment.length > 0 && !formData.medicalTreatment.includes('none') && (
                <div>
                  <p className="flex items-center gap-1.5 font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100">{tx('careTiming_question')}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {CARE_TIMING_OPTIONS.map(({ value, label }) => {
                      const selected = formData.initialCareTiming === value
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => updateForm({ initialCareTiming: formData.initialCareTiming === value ? '' : value })}
                          className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-center text-sm font-semibold transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-500 bg-brand-50/70 text-brand-800 dark:border-brand-500/50 dark:bg-brand-500/10 dark:text-brand-200' : 'border-slate-200 bg-white text-gray-800 hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-200'}`}
                        >
                          {selected && <Check className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />}
                          {label}
                        </button>
                      )
                    })}
                  </div>
                </div>
        )
        switch (part) {
          case 'whoInjured': return whoInjured
          case 'story': return story
          case 'treatment': return treatment
          case 'careExtras': return (emsQuestion || careTiming) ? <div className="space-y-5">{emsQuestion}{careTiming}</div> : null
          default: return basics
        }
      }

      case 'injury_severity':
      case 'injury_details': {
        const isSeverityStep = step === 'injury_severity'
        // Severity + treatment are merged onto one screen: show both sub-sections.
        const mergeInjuries = step === 'injury_severity'
        const showSeverity = isSeverityStep || mergeInjuries
        // When severity + treatment are merged onto one screen, the treatment/details
        // sub-sections continue the severity numbering (which uses 1-2) instead of
        // restarting at 1. On the standalone treatment step this offset is 0.
        const detailsSectionBase = mergeInjuries ? 2 : 0
        // Any selected body part drives a dynamic injury card (which now owns
        // per-region symptoms + findings), so the generic symptom/diagnosis
        // blocks below are hidden to avoid asking the same thing twice.
        const hasDynamicRegions = formData.injuryDetails.bodyParts.some(r => !!REGION_LIBRARY[r])
        // Non-body-part case module (toxic / med-mal / wrongful death / dog bite).
        const caseTypeModule = caseTypeModuleFor(formData.injuryType)
        const regionTx = regionTreatmentCodes()
        const hasInjectionTreatment = formData.medicalTreatment.includes('injections') || formData.injuryDetails.imaging.includes('injections') || formData.injuryDetails.procedures.some(item => item !== 'none') || regionTx.has('injection')
        const hasSurgeryTreatment = formData.medicalTreatment.includes('surgery') || formData.injuryDetails.imaging.includes('surgery') || formData.injuryDetails.futureTreatment.includes('surgery') || !!formData.injuryDetails.surgeryStatus || regionTx.has('surgery') || regionTx.has('arthroscopy')
        // Distinct Lucide icons (not repeated bone emoji) so Mac Chrome and
        // mobile show a clear body-part affordance on every breakpoint (CP-542).
        const bodyPartDisplay: Record<string, { Icon: LucideIcon; label: string }> = {
          head_concussion: { Icon: Brain, label: tx('bodyShort_head') },
          neck: { Icon: PersonStanding, label: tx('bodyShort_neck') },
          lower_back: { Icon: Bone, label: tx('bodyShort_back') },
          shoulder: { Icon: Dumbbell, label: tx('bodyShort_shoulder') },
          knee: { Icon: Footprints, label: tx('bodyShort_knee') },
          hand_wrist: { Icon: Hand, label: tx('bodyShort_hand') },
          hip: { Icon: CircleDot, label: tx('bodyShort_hip') },
          other: { Icon: Pencil, label: tx('optionOther') },
        }
        // `overflow-hidden` only clipped a too-long label at the border, which still
        // reads as text escaping the tile. Let the label wrap instead, and break
        // mid-word if a single word is wider than the track (CP-374).
        // Selectable option tiles stack the icon above a centered label at one
        // uniform label size, matching the severity buttons above. The selected
        // check floats in the corner so it never pushes the centered text.
        const tileClass = (selected: boolean) =>
          `relative flex min-h-[3.5rem] w-full min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-center transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-500 bg-brand-50/70 dark:border-brand-500/50 dark:bg-brand-500/10' : 'border-slate-200 bg-white hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40'}`
        const tileIconClass = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-brand-600 dark:bg-slate-800'
        const tileLabelClass = 'w-full [overflow-wrap:anywhere] text-center text-[13px] font-semibold leading-tight text-gray-800 dark:text-slate-200'
        const renderCheck = (on: boolean) =>
          on ? <Check className="absolute right-1.5 top-1.5 h-4 w-4 text-brand-600" aria-hidden /> : null
        const symptomIcons: Record<string, LucideIcon> = { pain: HeartPulse, stiffness: Bone, limited_rom: RotateCw, numbness: Activity, weakness: Dumbbell, headaches: Brain, other_symptom: Pencil }
        const diagnosisIcons: Record<string, LucideIcon> = { herniation: Bone, radiculopathy: Activity, muscle_strain: Dumbbell, tear: Bone, whiplash: PersonStanding, concussion: Brain, fracture: Bone, tbi: Brain, other_diagnosis: Pill }
        const lifeAreaIcons: Record<string, LucideIcon> = { unable_to_work_normally: Briefcase, sleep_disruption: Moon, exercise_limitations: Dumbbell, driving_difficulty: Car, household_chores: Building2, missed_family: CalendarDays, other_life: Pencil }
        const futureTreatmentIcons: Record<string, LucideIcon> = { additional_pt: PersonStanding, mri: Scan, injections: Syringe, surgery: Scissors, specialist: Stethoscope, additional_testing: ClipboardCheck, long_term_treatment: CalendarClock, none: Clock, not_sure: HelpCircle }
        const radioDot = (on: boolean) =>
          on ? <Check className="absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-600" aria-hidden /> : null
        const radioCardClass = (selected: boolean) =>
          `relative flex min-h-[2.25rem] items-center justify-center rounded-xl border px-6 py-2 text-center transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-500 bg-brand-50/70 dark:border-brand-500/50 dark:bg-brand-500/10' : 'border-slate-200 bg-white hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40'}`

        // --- Case Snapshot + sidebar metrics (derived from selections) ---
        const idd = formData.injuryDetails
        // A "recovery" question is meaningless for a wrongful-death claim, so it is
        // hidden below and excluded from the Step 3 completeness score here.
        const isDeceased = formData.injuredParty === 'deceased'
        const treatmentsSelected = new Set([...idd.imaging, ...formData.medicalTreatment, ...regionTx].filter(v => v !== 'none')).size
        const diagnosesSelected = idd.diagnoses.length
        // Symptoms / daily-life impact are hidden for deceased claims, so they must not
        // count toward the severity or completeness scores.
        const symptomsSelected = isDeceased ? 0 : idd.currentSymptoms.length
        const lifeAreasSelected = isDeceased ? 0 : idd.lifestyleImpact.length
        const bodyCount = idd.bodyParts.length
        const seriousDx = idd.diagnoses.some(d => ['tear', 'herniation', 'fracture', 'tbi'].includes(d))
        let sevScore = bodyCount * 8 + treatmentsSelected * 6 + diagnosesSelected * 8 + lifeAreasSelected * 3 + symptomsSelected * 3
        if (seriousDx) sevScore += 15
        if (hasSurgeryTreatment) sevScore += 18
        if (!isDeceased && idd.recoveryStatus === 'getting_worse') sevScore += 10
        if (!isDeceased && idd.recoveryStatus === 'fully_recovered') sevScore -= 12
        sevScore = Math.max(0, Math.min(100, sevScore))
        const sevStars = Math.max(0, Math.min(5, Math.round(sevScore / 20)))
        const sevLevel = sevScore === 0
          ? tx('injuryDetails_sevUnknown')
          : sevScore >= 67 ? tx('injuryDetails_sevSerious') : sevScore >= 34 ? tx('injuryDetails_sevModerate') : tx('injuryDetails_sevMinor')
        const completenessGroups = [
          bodyCount > 0,
          treatmentsSelected > 0,
          diagnosesSelected > 0,
          // These questions are hidden for deceased claims, so exclude them entirely
          // rather than counting them as unanswered.
          ...(isDeceased ? [] : [symptomsSelected > 0, !!idd.recoveryStatus, lifeAreasSelected > 0, idd.futureTreatment.length > 0]),
        ]
        const filledGroups = completenessGroups.filter(Boolean).length
        const valueConfidence = filledGroups === 0 ? 0 : Math.min(90, Math.round((filledGroups / completenessGroups.length) * 75) + 15)
        const docLevel = filledGroups <= 2 ? tx('injuryDetails_docEarly') : filledGroups <= 4 ? tx('injuryDetails_docBuilding') : tx('injuryDetails_docStrong')
        const snapshotCards: { key: string; icon: LucideIcon; label: string; value: string; sub: string; tone: string; tip: string }[] = [
          { key: 'severity', icon: Star, label: tx('injuryDetails_metricSeverity'), value: sevLevel, sub: '★★★★★'.slice(0, sevStars) + '☆☆☆☆☆'.slice(0, 5 - sevStars), tone: sevScore >= 67 ? 'text-rose-600' : sevScore >= 34 ? 'text-amber-600' : 'text-emerald-600', tip: tx('injuryDetails_tipSeverity') },
          { key: 'doc', icon: FileText, label: tx('injuryDetails_metricDocumentation'), value: docLevel, sub: tx('injuryDetails_metricKeepBuilding'), tone: 'text-brand-600', tip: tx('injuryDetails_tipDocumentation') },
          { key: 'confidence', icon: TrendingUp, label: tx('injuryDetails_metricValueConfidence'), value: `${valueConfidence}%`, sub: tx('injuryDetails_metricMoreEvidence'), tone: 'text-brand-600', tip: tx('injuryDetails_tipConfidence') },
        ]
        // Liability strength only appears once the user has given a real fault signal on an earlier step.
        // Until then we hide the card rather than show a meaningless "Unknown / More info needed" placeholder.
        const faultBelief = formData.casePosture?.faultBelief
        const comparativeFault = formData.casePosture?.comparativeFault
        const faultParty = formData.branch?.faultParty
        const liabilityCard =
          comparativeFault === 'yes' || faultParty === 'me' || faultParty === 'mostly_me'
            ? { value: tx('injuryDetails_liabLimited'), sub: tx('injuryDetails_liabLimitedSub'), tone: 'text-rose-600' }
            : faultBelief === 'shared_fault' || faultParty === 'shared' || comparativeFault === 'possibly'
            ? { value: tx('injuryDetails_liabShared'), sub: tx('injuryDetails_liabSharedSub'), tone: 'text-amber-600' }
            : faultBelief === 'other_party' || faultParty === 'other_driver' || comparativeFault === 'no'
            ? { value: tx('injuryDetails_liabFavorable'), sub: tx('injuryDetails_liabFavorableSub'), tone: 'text-emerald-600' }
            : null
        if (liabilityCard) {
          snapshotCards.unshift({ key: 'liability', icon: ShieldCheck, label: tx('injuryDetails_metricLiability'), tip: tx('injuryDetails_tipLiability'), ...liabilityCard })
        }
        const snapshotBar = (
            // Case Snapshot metric bar
            <div className={`grid grid-cols-2 gap-1.5 sm:gap-2 ${snapshotCards.length >= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
              {snapshotCards.map(({ key, icon: Icon, label, value, sub, tone, tip }, i) => (
                <div key={key} className="group relative min-w-0 cursor-help overflow-hidden rounded-lg border border-slate-200 bg-white px-2 py-1 sm:px-2.5 dark:border-slate-700 dark:bg-slate-900/40" tabIndex={0}>
                  {/*
                    These wrap rather than truncate. On a two-column grid at
                    ~340px each card is about 160px wide, and `truncate` was
                    cutting the metric values and captions off mid-word — which
                    is precisely what CP-528 and CP-515 report as "text is
                    getting hidden". Hiding the overflow made the earlier fixes
                    look correct on a desktop viewport while leaving the phone
                    worse off, since a clipped number is not just ugly, it is
                    wrong. Letting them run to a second line costs a few pixels
                    of height and keeps the value readable.
                  */}
                  <div className="flex items-start gap-1 text-[9px] font-semibold uppercase leading-tight tracking-wide text-gray-600 dark:text-slate-300">
                    <Icon className="mt-px h-3 w-3 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{label}</span>
                    {tip && <Info className="ml-auto mt-px h-3 w-3 shrink-0 text-slate-400" aria-hidden />}
                  </div>
                  <p className={`mt-0.5 break-words font-display text-[13px] font-bold leading-tight ${tone}`}>{value}</p>
                  <p className="mt-0.5 break-words text-[9px] font-medium leading-tight text-gray-600 dark:text-slate-400">{sub}</p>
                  {tip && (
                    /*
                      The tooltip is 15rem wide but the card it hangs off is half
                      a phone screen, so centring it pushed roughly half the
                      tooltip past the edge of the viewport (CP-378). Anchor it
                      to whichever side of the two-column grid the card is on so
                      it can only grow inwards; from lg the row is wide enough
                      that centring is safe again.
                    */
                    <span
                      role="tooltip"
                      className={`pointer-events-none absolute bottom-full z-50 mb-2 w-60 max-w-[80vw] rounded-lg bg-slate-900 px-3 py-2 text-[11px] font-medium leading-snug text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus:opacity-100 lg:left-1/2 lg:right-auto lg:-translate-x-1/2 dark:bg-slate-700 ${
                        i % 2 === 0 ? 'left-0' : 'right-0'
                      }`}
                    >
                      {tip}
                    </span>
                  )}
                </div>
              ))}
            </div>
        )
        const severityQuestion = (
            <div id="intake-severity">
              <SectionHeader icon={HeartPulse} title={<>{t('intake.injurySeverity')}<RequiredTag label={tx('required_tag')} missing={missingRequired.severity} /></>} helper={tx('injurySeverity_helper')} />
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {INJURY_SEVERITY_OPTIONS.map(({ value, labelKey }) => {
                  const { main, desc } = splitLabel(t(`intake.${labelKey}`))
                  const selected = formData.injurySeverity === value
                  return (
                    <ChoiceTile
                      key={value}
                      selected={selected}
                      onClick={() => updateForm({ injurySeverity: selected ? '' : value })}
                      label={main}
                      sub={desc ? desc.charAt(0).toUpperCase() + desc.slice(1) : undefined}
                    />
                  )
                })}
              </div>
              {/* Reported by the step's error summary banner, same as every other
                  field. Repeating it here showed the message twice. */}
            </div>
        )
        const noCareYet = formData.medicalTreatment.length > 0 && formData.medicalTreatment.every((value) => value === 'none')
        const injuryOptional = (
          <div className="space-y-4">
            {/* Case-type module that leads (toxic / med-mal / wrongful death):
                symptom/harm/decedent questions come before the body map. */}
            {caseTypeModule?.leadWith && (
              <div>
                <CaseTypeIntakePanel
                  module={caseTypeModule}
                  value={formData.injuryDetails.caseTypeDetail}
                  onChange={handleCaseTypeDetailChange}
                />
              </div>
            )}

            {/* Body parts — grouped, incident-aware picker with progressive
                disclosure. The most relevant areas surface first; the full
                catalog (musculoskeletal, head/neuro, internal, skin,
                psychological, other) sits behind "More body areas". */}
            <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
              <SectionHeader icon={Bone} title={tx('injuryDetails_whereInjured')} helper={tx('injuryDetails_whereInjuredHelper')} />
              <BodyRegionPicker
                injuryType={formData.injuryType}
                value={formData.injuryDetails.bodyParts}
                onToggle={(id) => toggleInjuryDetail('bodyParts', id)}
              />

              {formData.injuryDetails.bodyParts.includes('other') && (
                <div className="mt-3 min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900/40">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-brand-600 dark:bg-slate-800"><Pencil className="h-3.5 w-3.5" aria-hidden /></span>
                    <span className="min-w-0 text-xs font-semibold text-gray-800 dark:text-slate-200">{tx('injuryDetails_otherInjuryDescribe')}</span>
                  </div>
                  <textarea
                    value={formData.injuryDetails.bodyPartsOther}
                    onChange={(e) => updateForm({ injuryDetails: { ...formData.injuryDetails, bodyPartsOther: e.target.value } })}
                    placeholder={tx('injuryDetails_otherInjuryPlaceholder')}
                    rows={3}
                    maxLength={2000}
                    className="mt-2 box-border w-full max-w-full min-w-0 resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              {/* Dynamic, per-region injury cards. Symptoms / findings / treatment
                  and incident-specific follow-ups (e.g. auto + head → airbag,
                  loss of consciousness) come from injuryQuestionLibrary, plus
                  red-flag safety messaging. Replaces the old hardcoded
                  head/shoulder/back blocks and covers every selected region. */}
              {!isDeceased && (
                <DynamicInjuryCards
                  injuryType={formData.injuryType}
                  selectedRegions={formData.injuryDetails.bodyParts}
                  value={formData.injuryDetails.regionDetail as RegionDetailMap}
                  onChange={handleRegionDetailChange}
                />
              )}

              {/* Case-type module that augments the body map (dog bite): bite
                  location, punctures, stitches, scarring, etc. */}
              {caseTypeModule && !caseTypeModule.leadWith && (
                <div className="mt-3">
                  <CaseTypeIntakePanel
                    module={caseTypeModule}
                    value={formData.injuryDetails.caseTypeDetail}
                    onChange={handleCaseTypeDetailChange}
                  />
                </div>
              )}
            </div>

            {/* Clinical treatment (PT, MRI, injections, surgery, ...) is captured
                per body region in the dynamic injury cards above, so this generic
                diagnoses list only appears when the claimant skipped the body map. */}
            {/* A diagnosis needs a provider, so it is not asked of someone with no care yet. */}
            {!hasDynamicRegions && (!noCareYet || formData.injuryDetails.diagnoses.length > 0) && (
            <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
              <div>
                <SectionHeader icon={ClipboardCheck} title={tx('injuryDetails_diagnosesQuestion')} helper={tx('injuryDetails_diagnosesHelper')} />
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-2.5">
                  {DIAGNOSIS_OPTIONS.map(({ value, label }) => {
                    const selected = formData.injuryDetails.diagnoses.includes(value)
                    const Icon = diagnosisIcons[value] || Stethoscope
                    return (
                      <button key={value} type="button" aria-pressed={selected} onClick={() => toggleInjuryDetail('diagnoses', value)} className={tileClass(selected)}>
                        {renderCheck(selected)}
                        <span className={tileIconClass}><Icon className="h-4 w-4" aria-hidden /></span>
                        <span className={tileLabelClass}>{label}</span>
                      </button>
                    )
                  })}
                </div>
                <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-gray-400 dark:text-slate-500"><HelpCircle className="mt-px h-3 w-3 shrink-0" aria-hidden />{tx('injuryDetails_notSureNote')}</p>
              </div>
            </div>
            )}

            {/* Symptoms, recovery, and daily-life impact are all present/future-tense
                 questions about a living person, so they are hidden for wrongful-death
                 (deceased) claims. */}
            {!isDeceased && (
            <div className="space-y-4">
            {/* Symptoms — captured per body area in the dynamic region cards, so
                this generic list only appears when no body part was selected. */}
            {!hasDynamicRegions && (
            <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
              <SectionHeader icon={HeartPulse} title={tx('injuryDetails_currentSymptomsQuestion')} helper={tx('injuryDetails_selectAllApply')} />
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {CURRENT_SYMPTOM_OPTIONS.map(({ value, label }) => {
                  const selected = formData.injuryDetails.currentSymptoms.includes(value)
                  const Icon = symptomIcons[value] || Activity
                  return (
                    <button key={value} type="button" aria-pressed={selected} onClick={() => toggleInjuryDetail('currentSymptoms', value)} className={tileClass(selected)}>
                      {renderCheck(selected)}
                      <span className={tileIconClass}><Icon className="h-4 w-4" aria-hidden /></span>
                      <span className={tileLabelClass}>{label}</span>
                    </button>
                  )
                })}
              </div>
              {formData.injuryDetails.currentSymptoms.includes('other_symptom') && (
                <input
                  type="text"
                  value={formData.injuryDetails.otherSymptomDescription}
                  onChange={(e) => updateForm({ injuryDetails: { ...formData.injuryDetails, otherSymptomDescription: e.target.value } })}
                  placeholder={tx('sym_other_placeholder')}
                  className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              )}
              <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-gray-400 dark:text-slate-500"><HelpCircle className="mt-px h-3 w-3 shrink-0" aria-hidden />{tx('injuryDetails_notSureNote')}</p>
            </div>
            )}

            {/* Recovery + daily-life impact — richer recovery (6 levels, optional
                self-rating, still-treating) and universal life areas with
                lightweight branching follow-ups. */}
            <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
              <SectionHeader icon={Activity} title={tx('injuryDetails_recoveryQuestion')} />
              <div className="mt-3">
                <RecoveryImpactSection
                  value={{
                    recoveryStatus: formData.injuryDetails.recoveryStatus,
                    treatmentStatus: formData.injuryDetails.treatmentStatus,
                    lifestyleImpact: formData.injuryDetails.lifestyleImpact,
                    lifestyleOther: formData.injuryDetails.lifestyleOther,
                    lifeImpactDetail: formData.injuryDetails.lifeImpactDetail,
                  }}
                  onPatch={(patch) => updateForm({ injuryDetails: { ...formData.injuryDetails, ...patch } })}
                />
              </div>
            </div>
            </div>
            )}

                {/* Future treatment is asked once: what was recommended, then roughly
                    what it will cost once something has been. A deceased claimant
                    will have no future treatment, nor will someone fully recovered. */}
                {!isDeceased && (formData.injuryDetails.recoveryStatus !== 'fully_recovered' || formData.injuryDetails.futureTreatment.length > 0) && (
                <section className="border-t border-slate-200 pt-4 dark:border-slate-700">
                  <SectionHeader icon={CalendarClock} title={tx('injuryDetails_futureTreatmentQuestion')} helper={tx('injuryDetails_selectAllApply')} />
                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {FUTURE_TREATMENT_OPTIONS.map(({ value, label }) => {
                      const selected = formData.injuryDetails.futureTreatment.includes(value)
                      const Icon = futureTreatmentIcons[value] || Stethoscope
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            toggleInjuryDetail('futureTreatment', value, value === 'none')
                            if (value === 'none' && !selected) {
                              setFormData(prev => ({ ...prev, insuranceCoverage: { ...prev.insuranceCoverage, futureMedicalRange: 'none' } }))
                            }
                          }}
                          className={tileClass(selected)}
                        >
                          {renderCheck(selected)}
                          <span className={tileIconClass}><Icon className="h-4 w-4" aria-hidden /></span>
                          <span className={tileLabelClass}>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                  {formData.injuryDetails.futureTreatment.some(v => v !== 'none' && v !== 'not_sure') && (
                    <div className="mt-4">
                      <p className="font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('financial_futureCareQuestion')}</p>
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {FUTURE_MEDICAL_RANGE_OPTIONS.filter(o => o.value !== 'none').map(({ value, label }) => {
                          const selected = formData.insuranceCoverage.futureMedicalRange === value
                          return (
                            <button
                              key={value}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => updateForm({ insuranceCoverage: { ...formData.insuranceCoverage, futureMedicalRange: selected ? '' : value } })}
                              className={`relative rounded-xl border-[1.5px] px-3 py-2.5 text-center text-xs font-semibold shadow-sm transition-all active:scale-[0.99] ${selected ? 'border-brand-600 bg-brand-50 text-brand-900 shadow' : 'border-gray-200 bg-white text-gray-800 hover:border-brand-400 hover:bg-brand-50/50'}`}
                            >
                              {selected && <Check className="absolute top-1.5 right-1.5 h-3.5 w-3.5 text-brand-600" aria-hidden />}
                              <span className="whitespace-nowrap !text-[13px] leading-tight">{label}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </section>
                )}

                {hasInjectionTreatment && (
                  <section className="border-t border-slate-200 pt-4 dark:border-slate-700">
                    <p className="text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('injuryDetails_injectionsMore')}</p>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {PROCEDURE_OPTIONS.filter(option => option.value !== 'none').map(({ value, label }) => {
                        const selected = formData.injuryDetails.procedures.includes(value)
                        return (
                          <button key={value} type="button" aria-pressed={selected} onClick={() => toggleInjuryDetail('procedures', value)} className={tileClass(selected)}>
                            {renderCheck(selected)}
                            <span className={tileLabelClass}>{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )}

                {hasSurgeryTreatment && (
                  <section className="border-t border-slate-200 pt-4 dark:border-slate-700">
                    <p className="text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('injuryDetails_surgeryDiscussed')}</p>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {SURGERY_STATUS_OPTIONS.map(({ value, label }) => {
                        const selected = formData.injuryDetails.surgeryStatus === value
                        return (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => updateForm({ injuryDetails: { ...formData.injuryDetails, surgeryStatus: formData.injuryDetails.surgeryStatus === value ? '' : value } })}
                            className={`relative flex min-h-[2.25rem] items-center justify-center rounded-lg border px-6 py-2 text-center text-[13px] font-semibold transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-500 bg-brand-50/70 text-brand-800 dark:border-brand-500/50 dark:bg-brand-500/10 dark:text-brand-200' : 'border-slate-200 bg-white text-gray-800 hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-200'}`}
                          >
                            {selected && <Check className="absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-600" aria-hidden />}
                            {label}
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )}
          </div>
        )
        if (part === 'optional') return injuryOptional
        if (part === 'snapshot') return snapshotBar
        return severityQuestion
      }

      case 'case_details': {
        const cdTileClass = (selected: boolean) =>
          `flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 ${selected ? 'border-brand-500 bg-brand-50/70 dark:border-brand-500/50 dark:bg-brand-500/10' : 'border-slate-200 bg-white hover:border-brand-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40'}`
        const cdSingleGrid = (opts: { value: string; label: string; icon?: LucideIcon }[], current: string, onPick: (v: string) => void, gridClass = 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3') => (
          <div className={`grid gap-2.5 ${gridClass}`}>
            {opts.map(({ value, label, icon: Icon }) => {
              const selected = current === value
              return (
                <button key={value} type="button" aria-pressed={selected} onClick={() => onPick(value)} className={cdTileClass(selected)}>
                  {Icon && <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-brand-600 dark:bg-slate-800"><Icon className="h-3.5 w-3.5" aria-hidden /></span>}
                  <span className="min-w-0 flex-1 text-sm font-medium leading-tight text-gray-800 dark:text-slate-200">{label}</span>
                  {selected && <Check className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />}
                </button>
              )
            })}
          </div>
        )
        const cdCheckList = (items: { key: string; label: string; checked: boolean; onToggle: (v: boolean) => void; icon?: LucideIcon }[]) => (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {items.map(({ key, label, checked, onToggle, icon: Icon }) => (
              <button key={key} type="button" aria-pressed={checked} onClick={() => onToggle(!checked)} className={cdTileClass(checked)}>
                {Icon && <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-brand-600 dark:bg-slate-800"><Icon className="h-3.5 w-3.5" aria-hidden /></span>}
                <span className="min-w-0 flex-1 text-sm font-medium leading-tight text-gray-800 dark:text-slate-200">{label}</span>
                {checked && <Check className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />}
              </button>
            ))}
          </div>
        )
        // Pill-style single-select grid matching the non-vehicle branch visuals.
        // labelClass wraps the text in a <span> so the parent's responsive type
        // overrides scale it the same way as cdSingleGrid tiles (span.text-sm →
        // text-base), keeping option text the same size across both grids.
        const cdPillGrid = (opts: { value: string; labelKey: string }[], current: string, onPick: (v: string) => void, labelClass?: string) => (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {opts.map(({ value, labelKey }) => (
              <button key={value} type="button" aria-pressed={current === value} onClick={() => onPick(value)} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${current === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                {labelClass ? <span className={labelClass}>{t(`intake.${labelKey}`)}</span> : t(`intake.${labelKey}`)} {current === value && <Check className="h-5 w-5 text-brand-600" />}
              </button>
            ))}
          </div>
        )
        const cdNativeCheck = (key: string, label: string, checked: boolean) => (
          <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={checked} onChange={e => setBranch(key, e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{label}</span></label>
        )
        const crashIcons: Record<string, LucideIcon> = { rear_end: Car, side_impact: Car, head_on: Car, left_turn: CornerUpLeft, multi_vehicle: Car, pedestrian: Footprints, bicycle: Bike, not_sure: HelpCircle }
        const defendantIcons: Record<string, LucideIcon> = { private: User, uber_lyft: Car, delivery: Package, trucking: Truck, company: Briefcase, government: Landmark, not_sure: HelpCircle }
        const damageIcons: Record<string, LucideIcon> = { minor: Car, moderate: Car, not_drivable: AlertTriangle, total_loss: Ban }
        const vehOpts = (arr: { value: string; labelKey: string }[], icons?: Record<string, LucideIcon>) => arr.map(o => ({ value: o.value, label: t(`intake.${o.labelKey}`), icon: icons?.[o.value] }))
        // In the v2 flow these questions are folded under the "When/Where/Who/Describe/
        // Treatment" screen (sections 1-5), so they continue that screen's numbering:
        // the first folded question is section 6, the second is section 7. In v1 the
        // case-details step stands alone and stays unnumbered.
        const nFirst = '6. '
        const nSecond = '7. '
        // Renders a folded question in the same visual format as the on-screen
        // sections above (icon badge + numbered heading + helper + indented content).
        const cdV2Section = (opts: { num: string; icon: LucideIcon; heading: string; helper: string; body: ReactNode; topBorder?: boolean }) => (
          <div className={opts.topBorder ? 'border-t border-slate-200 pt-4 dark:border-slate-700' : ''}>
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/15">
                <opts.icon className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="font-display text-[15px] font-semibold leading-tight text-gray-900 dark:text-slate-100 sm:text-[17px]">{opts.num}{opts.heading}</p>
                <p className="mt-0.5 text-xs leading-snug text-gray-500 sm:text-sm">{opts.helper}</p>
              </div>
            </div>
            <div className="mt-2 sm:pl-12">{opts.body}</div>
          </div>
        )
        const section1 = (() => {
        if (isVehicle) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Car,
                heading: t('intake.vehicle_crashQuestion'),
                helper: tx('vehicle_crashHelper'),
                body: cdSingleGrid(vehOpts(VEHICLE_CRASH_OPTIONS, crashIcons), formData.branch.crashType, (v) => setBranch('crashType', v), 'grid-cols-2 lg:grid-cols-4'),
              })}
              {cdV2Section({
                num: nSecond,
                icon: Scale,
                heading: tx('vehicle_faultQuestion'),
                helper: tx('vehicle_faultHelper'),
                body: cdPillGrid(FAULT_PARTY_OPTIONS, formData.branch.faultParty, (v) => setBranch('faultParty', v), 'text-sm font-medium'),
                topBorder: true,
              })}
            </div>
          )
        }
        if (isWorkplace) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: HardHat,
                heading: tx('wp_causeQuestion'),
                helper: tx('wp_causeHelper'),
                body: cdPillGrid(WORKPLACE_CAUSE_OPTIONS, formData.branch.workplaceCause, (v) => setBranch('workplaceCause', v), 'text-sm font-medium'),
              })}
            </div>
          )
        }
        if (isSlipFall) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: AlertTriangle,
                heading: t('intake.slip_hazardQuestion'),
                helper: tx('slip_hazardHelper'),
                body: cdPillGrid(SLIP_HAZARD_OPTIONS, formData.branch.hazardType, (v) => setBranch('hazardType', v), 'text-sm font-medium'),
              })}
            </div>
          )
        }
        if (isMedmal) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Stethoscope,
                heading: t('intake.medmal_errorQuestion'),
                helper: tx('medmal_errorHelper'),
                body: cdPillGrid(MEDMAL_ERROR_OPTIONS, formData.branch.errorType, (v) => setBranch('errorType', v), 'text-sm font-medium'),
              })}
            </div>
          )
        }
        if (isDogBite) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Dog,
                heading: tx('animal_typeQuestion'),
                helper: tx('animal_typeHelper'),
                body: cdPillGrid(ANIMAL_TYPE_OPTIONS, formData.branch.animalType, (v) => setBranch('animalType', v), 'text-sm font-medium'),
              })}
              {cdV2Section({
                num: nSecond,
                icon: User,
                heading: t('intake.dog_ownershipQuestion'),
                helper: tx('dog_ownershipHelper'),
                body: cdPillGrid(DOG_OWNERSHIP_OPTIONS, formData.branch.dogOwned, (v) => setBranch('dogOwned', v), 'text-sm font-medium'),
                topBorder: true,
              })}
            </div>
          )
        }
        if (isProduct) {
          const productGrid = () => (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PRODUCT_TYPE_OPTIONS.map((option) => {
                const label = 'labelKey' in option ? t(`intake.${option.labelKey}`) : option.label
                return (
                  <button key={option.value} type="button" onClick={() => { setBranch('productType', option.value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.productType === option.value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    <span className="text-sm font-medium">{label}</span> {formData.branch.productType === option.value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                )
              })}
            </div>
          )
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Package,
                heading: t('intake.product_typeQuestion'),
                helper: tx('product_typeHelper'),
                body: productGrid(),
              })}
            </div>
          )
        }
        if (isAssault) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: MapPin,
                heading: tx('assault_whereQuestion'),
                helper: tx('assault_whereHelper'),
                body: cdPillGrid(ASSAULT_TYPE_OPTIONS, formData.branch.assaultType, (v) => setBranch('assaultType', v), 'text-sm font-medium'),
              })}
              {cdV2Section({
                num: nSecond,
                icon: Clock,
                heading: tx('assault_priorIncidentsQuestion'),
                helper: tx('assault_priorIncidentsHelper'),
                body: cdPillGrid(YES_NO_NOT_SURE_OPTIONS, formData.branch.priorIncidents, (v) => setBranch('priorIncidents', v), 'text-sm font-medium'),
                topBorder: true,
              })}
            </div>
          )
        }
        if (isToxic) {
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Droplets,
                heading: t('intake.toxic_substanceQuestion'),
                helper: tx('toxic_substanceHelper'),
                body: cdPillGrid(TOXIC_SUBSTANCE_OPTIONS, formData.branch.substance, (v) => setBranch('substance', v), 'text-sm font-medium'),
              })}
              {cdV2Section({
                num: nSecond,
                icon: MapPin,
                heading: tx('exp_locationQuestion'),
                helper: tx('exp_locationHelper'),
                body: cdPillGrid(EXPOSURE_LOCATION_OPTIONS, formData.branch.exposureLocation, (v) => setBranch('exposureLocation', v), 'text-sm font-medium'),
                topBorder: true,
              })}
            </div>
          )
        }
        if (isOther) {
          const otherTextarea = (
            <textarea value={formData.branch.otherDetails || ''} onChange={e => setBranch('otherDetails', e.target.value)} placeholder={t('intake.otherDetailsPlaceholder')} rows={3} maxLength={2000} className="input w-full resize-none border-gray-300" />
          )
          return (
            <div className="space-y-4">
              {cdV2Section({
                num: nFirst,
                icon: Pencil,
                heading: t('intake.tellMore'),
                helper: tx('tellMoreHelper'),
                body: otherTextarea,
              })}
            </div>
          )
        }
        return null
        })()

        const section2 = (() => {
        if (isVehicle) {
          return (
            <div className="space-y-3">
              <div>
                <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{t('intake.vehicle_liabilityEvidence')}</p>
                <p className="mt-0.5 text-xs leading-snug text-gray-500">{tx('vehicle_evidenceHelper')}</p>
              </div>
              {cdCheckList([
                { key: 'policeReport', label: t('intake.vehicle_policeReport'), checked: !!formData.branch.policeReport, onToggle: (v) => setBranch('policeReport', v), icon: FileText },
                { key: 'ticketIssued', label: t('intake.vehicle_ticket'), checked: !!formData.branch.ticketIssued, onToggle: (v) => setBranch('ticketIssued', v), icon: Receipt },
                { key: 'witnesses', label: t('intake.vehicle_witnesses'), checked: !!formData.branch.witnesses, onToggle: (v) => setBranch('witnesses', v), icon: Users },
                { key: 'photosVideo', label: tx('vehicle_photos'), checked: !!formData.branch.photosVideo, onToggle: (v) => setBranch('photosVideo', v), icon: Camera },
                { key: 'videoEvidence', label: tx('vehicle_video'), checked: !!formData.branch.videoEvidence, onToggle: (v) => setBranch('videoEvidence', v), icon: Video },
                { key: 'redLightViolation', label: tx('vehicle_redLight'), checked: !!formData.branch.redLightViolation, onToggle: (v) => setBranch('redLightViolation', v), icon: AlertTriangle },
                { key: 'duiOtherDriver', label: tx('vehicle_dui'), checked: !!formData.branch.duiOtherDriver, onToggle: (v) => setBranch('duiOtherDriver', v), icon: Wine },
              ])}
            </div>
          )
        }
        if (isWorkplace) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('wp_reportingQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('reportedToEmployer', tx('wp_reportedToEmployer'), !!formData.branch.reportedToEmployer)}
                {cdNativeCheck('missedWorkWC', tx('wp_missedWork'), !!formData.branch.missedWorkWC)}
                {cdNativeCheck('wcClaimFiled', tx('wp_claimFiled'), !!formData.branch.wcClaimFiled)}
              </div>
            </div>
          )
        }
        if (isSlipFall) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.slip_propertyQuestion')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {SLIP_PROPERTY_OPTIONS.map(({ value, labelKey }) => (
                  <button key={value} type="button" onClick={() => { setBranch('propertyType', value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.propertyType === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    {t(`intake.${labelKey}`)} {formData.branch.propertyType === value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                ))}
              </div>
            </div>
          )
        }
        if (isMedmal) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.medmal_providerQuestion')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {MEDMAL_PROVIDER_OPTIONS.map(({ value, labelKey }) => (
                  <button key={value} type="button" onClick={() => { setBranch('providerType', value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.providerType === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    {t(`intake.${labelKey}`)} {formData.branch.providerType === value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                ))}
              </div>
            </div>
          )
        }
        if (isDogBite) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.dog_locationQuestion')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {DOG_LOCATION_OPTIONS.map(({ value, labelKey }) => (
                  <button key={value} type="button" onClick={() => { setBranch('biteLocation', value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.biteLocation === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    {t(`intake.${labelKey}`)} {formData.branch.biteLocation === value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                ))}
              </div>
            </div>
          )
        }
        if (isProduct) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.product_failureQuestion')}</p>
              <div className="space-y-2">
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.productMalfunction} onChange={e => setBranch('productMalfunction', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.product_malfunction')}</span></label>
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.productRecalled} onChange={e => setBranch('productRecalled', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.product_recalled')}</span></label>
              </div>
            </div>
          )
        }
        if (isAssault) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.assault_securityQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('securityPresent', t('intake.assault_securityPresent'), !!formData.branch.securityPresent)}
                {cdNativeCheck('securityCameras', tx('assault_securityCameras'), !!formData.branch.securityCameras)}
                {cdNativeCheck('poorLighting', t('intake.assault_poorLighting'), !!formData.branch.poorLighting)}
                {cdNativeCheck('injuriesTreated', tx('assault_injuriesTreated'), !!formData.branch.injuriesTreated)}
              </div>
            </div>
          )
        }
        if (isToxic) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.toxic_durationQuestion')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {EXPOSURE_DURATION_OPTIONS.map(({ value, labelKey }) => (
                  <button key={value} type="button" onClick={() => { setBranch('exposureDuration', value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.exposureDuration === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    {t(`intake.${labelKey}`)} {formData.branch.exposureDuration === value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                ))}
              </div>
            </div>
          )
        }
        if (isOther) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('who_causedQuestion')}</p>
              {cdPillGrid(WHO_CAUSED_OPTIONS, formData.branch.whoCaused, (v) => setBranch('whoCaused', v))}
            </div>
          )
        }
        return null
        })()

        const section3 = (() => {
        if (isVehicle) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{t('intake.vehicle_propertyDamage')}</p>
              {cdSingleGrid(vehOpts(PROPERTY_DAMAGE_OPTIONS, damageIcons), formData.branch.propertyDamage, (v) => setBranch('propertyDamage', v))}
              {!!formData.branch.propertyDamage && (
                <>
                  <p className="pt-1 font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('vehicle_repairCostQuestion')}</p>
                  {cdPillGrid(PROPERTY_DAMAGE_COST_OPTIONS, formData.branch.propertyDamageCostRange, (v) => setBranch('propertyDamageCostRange', v))}
                  <p className="pt-1 font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('vehicle_rentalCostQuestion')}</p>
                  {cdPillGrid(RENTAL_COST_OPTIONS, formData.branch.rentalCostRange, (v) => setBranch('rentalCostRange', v))}
                </>
              )}
            </div>
          )
        }
        if (isWorkplace) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('wp_thirdPartyQuestion')}</p>
              {cdPillGrid(WORKPLACE_THIRD_PARTY_OPTIONS, formData.branch.thirdParty, (v) => setBranch('thirdParty', v))}
            </div>
          )
        }
        if (isSlipFall) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.slip_hazardAwareness')}</p>
              <p className="mt-0.5 text-xs leading-5 text-slate-600">
                {tx('slip_awarenessHelper')}
              </p>
              <div className="space-y-2">
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.employeesKnew} onChange={e => setBranch('employeesKnew', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.slip_employeesKnew')}</span></label>
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.warningSigns} onChange={e => setBranch('warningSigns', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.slip_warningSigns')}</span></label>
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.hazardDuration} onChange={e => setBranch('hazardDuration', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.slip_hazardDuration')}</span></label>
              </div>
            </div>
          )
        }
        if (isMedmal) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.medmal_harmSeverity')}</p>
              <div className="space-y-2">
                {cdNativeCheck('additionalTreatment', t('intake.medmal_additionalTreatment'), !!formData.branch.additionalTreatment)}
                {cdNativeCheck('permanentInjury', t('intake.medmal_permanentInjury'), !!formData.branch.permanentInjury)}
              </div>
              <p className="pt-1 font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('medmal_anotherDoctorQuestion')}</p>
              {cdPillGrid(YES_NO_NOT_SURE_OPTIONS, formData.branch.anotherDoctorConfirmed, (v) => setBranch('anotherDoctorConfirmed', v))}
            </div>
          )
        }
        if (isDogBite) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.dog_priorAggressionQuestion')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {PRIOR_AGGRESSION_OPTIONS.map(({ value, labelKey }) => (
                  <button key={value} type="button" onClick={() => { setBranch('priorAggression', value) }} className={`flex min-h-[3rem] items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 py-2 text-center text-sm font-semibold leading-tight shadow-sm transition-all active:scale-[0.99] ${formData.branch.priorAggression === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}>
                    {t(`intake.${labelKey}`)} {formData.branch.priorAggression === value && <Check className="h-5 w-5 text-brand-600" />}
                  </button>
                ))}
              </div>
            </div>
          )
        }
        if (isProduct) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.product_injuryCauseQuestion')}</p>
              <textarea value={formData.branch.injuryCause || ''} onChange={e => setBranch('injuryCause', e.target.value)} placeholder={t('intake.product_injuryPlaceholder')} rows={3} maxLength={2000} className="input w-full resize-none border-gray-300" />
            </div>
          )
        }
        if (isAssault) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.assault_policeQuestion')}</p>
              <div className="space-y-2">
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.policeCalled} onChange={e => setBranch('policeCalled', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.assault_policeCalled')}</span></label>
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.arrested} onChange={e => setBranch('arrested', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.assault_arrested')}</span></label>
              </div>
            </div>
          )
        }
        if (isToxic) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.toxic_symptomsQuestion')}</p>
              <textarea value={formData.branch.symptoms || ''} onChange={e => setBranch('symptoms', e.target.value)} placeholder={t('intake.toxic_symptomsPlaceholder')} rows={3} maxLength={2000} className="input w-full resize-none border-gray-300" />
            </div>
          )
        }
        if (isOther) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('other_evidenceQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('otherPhotos', tx('other_photos'), !!formData.branch.otherPhotos)}
                {cdNativeCheck('otherMedicalTreatment', tx('other_medicalTreatment'), !!formData.branch.otherMedicalTreatment)}
              </div>
            </div>
          )
        }
        return null
        })()

        const section4 = (() => {
        if (isVehicle) {
          return (
            <div className="space-y-3">
              <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{t('intake.vehicle_defendantQuestion')}</p>
              {cdSingleGrid(vehOpts(VEHICLE_DEFENDANT_OPTIONS, defendantIcons), formData.branch.defendantType, (v) => setBranch('defendantType', v))}
            </div>
          )
        }
        if (isSlipFall) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.slip_injuryImpact')}</p>
              <div className="space-y-2">
                {cdNativeCheck('hitHead', t('intake.slip_hitHead'), !!formData.branch.hitHead)}
                {cdNativeCheck('ambulance', t('intake.slip_ambulance'), !!formData.branch.ambulance)}
              </div>
              <p className="pt-1 font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('slip_documentationQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('incidentReport', tx('slip_incidentReport'), !!formData.branch.incidentReport)}
                {cdNativeCheck('slipPhotos', tx('slip_photosTaken'), !!formData.branch.slipPhotos)}
              </div>
            </div>
          )
        }
        if (isMedmal) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.medmal_evidence')}</p>
              <div className="space-y-2">
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.hasMedicalRecords} onChange={e => setBranch('hasMedicalRecords', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.medmal_hasRecords')}</span></label>
                <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={!!formData.branch.knowDoctorHospital} onChange={e => setBranch('knowDoctorHospital', e.target.checked)} className="rounded border-gray-300 accent-brand-600" /><span className="text-sm">{t('intake.medmal_knowProvider')}</span></label>
              </div>
            </div>
          )
        }
        if (isDogBite) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.dog_medicalQuestion')}</p>
              <div className="space-y-2">
                {DOG_MEDICAL_OPTIONS.map(({ value, labelKey }) => (
                  <label key={value} className="flex items-center gap-3 cursor-pointer">
                    <input type="checkbox" checked={formData.branch.dogMedical?.includes(value)} onChange={e => { const arr = formData.branch.dogMedical || []; const next = e.target.checked ? [...arr, value] : arr.filter((x: string) => x !== value); setBranch('dogMedical', next) }} className="rounded border-gray-300 accent-brand-600" />
                    <span className="text-sm">{t(`intake.${labelKey}`)}</span>
                  </label>
                ))}
              </div>
              <p className="pt-1 font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('dog_detailsQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('brokeSkin', tx('dog_brokeSkin'), !!formData.branch.brokeSkin)}
                {cdNativeCheck('dogPhotos', tx('dog_photosAvailable'), !!formData.branch.dogPhotos)}
              </div>
            </div>
          )
        }
        if (isProduct) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.product_evidenceQuestion')}</p>
              <div className="space-y-2">
                {cdNativeCheck('hasProduct', t('intake.product_hasProduct'), !!formData.branch.hasProduct)}
                {cdNativeCheck('hasPackaging', t('intake.product_hasPackaging'), !!formData.branch.hasPackaging)}
                {cdNativeCheck('hasReceipt', t('intake.product_hasReceipt'), !!formData.branch.hasReceipt)}
                {cdNativeCheck('productPhotos', tx('product_photosAvailable'), !!formData.branch.productPhotos)}
                {cdNativeCheck('productMedicalTreatment', tx('product_medicalTreatment'), !!formData.branch.productMedicalTreatment)}
              </div>
            </div>
          )
        }
        if (isAssault) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950">{t('intake.assault_propertyOwnerQuestion')}</p>
              <input type="text" maxLength={160} value={formData.branch.propertyOwner || ''} onChange={e => setBranch('propertyOwner', e.target.value)} placeholder={t('intake.assault_propertyPlaceholder')} className="input w-full border-gray-300" />
            </div>
          )
        }
        if (isToxic) {
          return (
            <div className="space-y-4">
              <p className="font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{t('intake.toxic_doctorQuestion')}</p>
              {cdPillGrid(YES_NO_NOT_SURE_OPTIONS, formData.branch.doctorLinked, (v) => setBranch('doctorLinked', v))}
              <p className="pt-1 font-display text-sm font-semibold text-slate-950 dark:text-slate-100">{tx('toxic_reportedQuestion')}</p>
              {cdPillGrid(TOXIC_REPORTED_OPTIONS, formData.branch.reportedTo, (v) => setBranch('reportedTo', v))}
            </div>
          )
        }
        return null
        })()

        // Emergency response details — surfaced for case types where 911 / first-responder
        // records are commonly probative (low-impact collisions, premises, slip-and-fall, dog bites).
        const emergencySection = (() => {
          const showEmergency = isVehicle || isSlipFall || isDogBite || isAssault || isOther
          if (!showEmergency) return null
          return (
            <div className="space-y-3">
              <div>
                <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">Emergency response</p>
                <p className="mt-0.5 text-xs leading-snug text-gray-500">Whether 911 was called and who responded adds objective, time-stamped proof — especially valuable in low-impact collisions, slip-and-fall, dog bite, and other premises cases.</p>
              </div>
              <p className="font-display text-sm font-semibold text-slate-950 dark:text-slate-100">Was 911 called?</p>
              {cdPillGrid(YES_NO_NOT_SURE_OPTIONS, formData.branch.nineOneOneCalled, (v) => setBranch('nineOneOneCalled', v))}
              {formData.branch.nineOneOneCalled === 'yes' && (() => {
                // Controlled hour/minute/AM-PM selects instead of the native
                // <input type="time">. This keeps the label on its own line (the
                // native picker's value overlapped the label text, #8) and avoids
                // the browser time picker's stray blank minute row (#37).
                const raw = formData.branch.emergencyCallTime || ''
                const [rawH, rawM] = raw.split(':')
                const h24 = rawH !== undefined && rawH !== '' ? parseInt(rawH, 10) : NaN
                const hasTime = !Number.isNaN(h24)
                const minute = rawM ?? ''
                const hour12 = hasTime ? String(h24 % 12 === 0 ? 12 : h24 % 12) : ''
                const period = hasTime ? (h24 < 12 ? 'AM' : 'PM') : ''
                const baseMinutes = Array.from({ length: 12 }, (_, i) => i * 5)
                const minuteNums = minute && !baseMinutes.includes(parseInt(minute, 10))
                  ? [...baseMinutes, parseInt(minute, 10)].sort((a, b) => a - b)
                  : baseMinutes
                const minuteOptions = minuteNums.map((n) => String(n).padStart(2, '0'))
                const commit = (nextHour: string, nextMinute: string, nextPeriod: string) => {
                  const hr = parseInt(nextHour || hour12 || '12', 10)
                  const per = nextPeriod || period || 'AM'
                  const min = nextMinute || minute || '00'
                  let h = hr % 12
                  if (per === 'PM') h += 12
                  setBranch('emergencyCallTime', `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`)
                }
                const selectCls = 'input w-auto border-gray-300'
                return (
                  <div>
                    <label className="mb-1 block font-display text-sm font-semibold text-slate-950 dark:text-slate-100">Approximate time of the call</label>
                    <div className="flex flex-wrap items-center gap-2">
                      <select aria-label="Hour" value={hour12} onChange={(e) => commit(e.target.value, minute, period)} className={selectCls}>
                        <option value="" disabled>Hour</option>
                        {Array.from({ length: 12 }, (_, i) => String(i + 1)).map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                      <span className="text-slate-500" aria-hidden="true">:</span>
                      <select aria-label="Minutes" value={minute} onChange={(e) => commit(hour12, e.target.value, period)} className={selectCls}>
                        <option value="" disabled>Min</option>
                        {minuteOptions.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                      <select aria-label="AM or PM" value={period} onChange={(e) => commit(hour12, minute, e.target.value)} className={selectCls}>
                        <option value="" disabled>AM/PM</option>
                        <option value="AM">AM</option>
                        <option value="PM">PM</option>
                      </select>
                    </div>
                  </div>
                )
              })()}
              {/* Only ask who responded when 911 was actually called — otherwise the
                  follow-up is irrelevant and shouldn't appear. */}
              {formData.branch.nineOneOneCalled === 'yes' && (
                <>
                  <p className="pt-1 font-display text-sm font-semibold text-slate-950 dark:text-slate-100">Who responded to the scene?</p>
                  {cdCheckList([
                    { key: 'responderPolice', label: 'Police', checked: !!formData.branch.responderPolice, onToggle: (v) => setBranch('responderPolice', v), icon: Shield },
                    { key: 'responderEms', label: 'EMS / ambulance', checked: !!formData.branch.responderEms, onToggle: (v) => setBranch('responderEms', v), icon: Ambulance },
                    { key: 'responderFire', label: 'Fire department', checked: !!formData.branch.responderFire, onToggle: (v) => setBranch('responderFire', v), icon: AlertTriangle },
                    { key: 'responderNone', label: 'No one responded', checked: !!formData.branch.responderNone, onToggle: (v) => setBranch('responderNone', v), icon: HelpCircle },
                  ])}
                </>
              )}
            </div>
          )
        })()

        const cdBranch = formData.branch
        const sectionAnswered = [
          Boolean(
            cdBranch.crashType || cdBranch.faultParty || cdBranch.workplaceCause || cdBranch.hazardType ||
            cdBranch.errorType || cdBranch.dogOwned || cdBranch.animalType || cdBranch.productType ||
            cdBranch.assaultType || cdBranch.priorIncidents || cdBranch.substance || cdBranch.exposureLocation ||
            (cdBranch.otherDetails || '').trim()
          ),
          Boolean(
            cdBranch.policeReport || cdBranch.ticketIssued || cdBranch.witnesses || cdBranch.photosVideo ||
            cdBranch.videoEvidence || cdBranch.redLightViolation || cdBranch.duiOtherDriver ||
            cdBranch.reportedToEmployer || cdBranch.missedWorkWC || cdBranch.wcClaimFiled ||
            cdBranch.propertyType || cdBranch.providerType || cdBranch.biteLocation ||
            cdBranch.productMalfunction || cdBranch.productRecalled || cdBranch.securityPresent ||
            cdBranch.securityCameras || cdBranch.injuriesTreated || cdBranch.poorLighting ||
            cdBranch.exposureDuration || cdBranch.whoCaused
          ),
          Boolean(
            cdBranch.propertyDamage || cdBranch.thirdParty || cdBranch.employeesKnew || cdBranch.warningSigns ||
            cdBranch.hazardDuration || cdBranch.additionalTreatment || cdBranch.permanentInjury ||
            cdBranch.anotherDoctorConfirmed || cdBranch.priorAggression || (cdBranch.injuryCause || '').trim() ||
            cdBranch.policeCalled || cdBranch.arrested || (cdBranch.symptoms || '').trim() ||
            cdBranch.otherPhotos || cdBranch.otherMedicalTreatment
          ),
          Boolean(
            cdBranch.defendantType || cdBranch.hitHead || cdBranch.ambulance || cdBranch.incidentReport ||
            cdBranch.slipPhotos || cdBranch.hasMedicalRecords || cdBranch.knowDoctorHospital ||
            (cdBranch.dogMedical || []).length || cdBranch.brokeSkin || cdBranch.dogPhotos || cdBranch.hasProduct ||
            cdBranch.hasPackaging || cdBranch.hasReceipt || cdBranch.productPhotos || cdBranch.productMedicalTreatment ||
            (cdBranch.propertyOwner || '').trim() || cdBranch.doctorLinked || cdBranch.reportedTo
          ),
          Boolean(
            cdBranch.nineOneOneCalled || cdBranch.responderPolice || cdBranch.responderEms ||
            cdBranch.responderFire || cdBranch.responderNone || (cdBranch.emergencyCallTime || '')
          ),
        ]
        // Fold only the primary descriptor (e.g. crash type + fault) into the
        // incident screen; the secondary evidence/damage battery is deferred.
        const sectionEntries = [section1]
          .map((node, index) => ({ node, answered: sectionAnswered[index] }))
          .filter((entry) => entry.node)
        return (
          <div className="space-y-4">
            {sectionEntries.map((entry, index) => (
              <div key={index} className="min-w-0">{entry.node}</div>
            ))}
          </div>
        )
      }

      case 'evidence':
        {
          type EvItem = { category: string; subcategory: string; title: string; helper: string; button: string; icon: LucideIcon }
          const itemDefs: Record<string, EvItem> = {
            photos: { category: 'photos', subcategory: 'injury_photos', title: tx('evidence_photos'), helper: tx('evidence_photosHelper'), button: t('intake.uploadPhotos'), icon: Camera },
            video: { category: 'video', subcategory: 'incident_video', title: tx('evidence_videos'), helper: tx('evidence_videosHelper'), button: tx('evidence_uploadVideos'), icon: Video },
            police_report: { category: 'police_report', subcategory: 'report', title: usesPoliceReportLabel(formData.injuryType) ? tx('evidence_policeReport') : tx('evidence_incidentReport'), helper: tx('evidence_policeReportHelper'), button: t('intake.uploadReport'), icon: Shield },
            witness_statements: { category: 'witness_statements', subcategory: 'statements', title: tx('evidence_witnessStatements'), helper: tx('evidence_witnessStatementsHelper'), button: tx('evidence_uploadWitnessStatements'), icon: Users },
            medical_records: { category: 'medical_records', subcategory: 'records', title: tx('evidence_medicalRecords'), helper: tx('evidence_medicalRecordsHelper'), button: t('intake.uploadRecords'), icon: Hospital },
            bills: { category: 'bills', subcategory: 'medical_bill', title: tx('evidence_medicalBills'), helper: tx('evidence_medicalBillsHelper'), button: t('intake.uploadBills'), icon: FileText },
            insurance_letters: { category: 'insurance_letters', subcategory: 'carrier_letters', title: tx('evidence_insuranceLetters'), helper: tx('evidence_insuranceLettersHelper'), button: tx('evidence_uploadInsuranceLetters'), icon: Mail },
            dec_page: { category: 'dec_page', subcategory: 'declarations', title: tx('evidence_decPage'), helper: tx('evidence_decPageHelper'), button: tx('evidence_uploadDecPage'), icon: Umbrella },
            wage_verification: { category: 'wage_verification', subcategory: 'income_loss', title: tx('evidence_wageVerification'), helper: tx('evidence_wageVerificationHelper'), button: tx('evidence_uploadWageVerification'), icon: DollarSign },
          }
          // Goal-centric grouping, highest-value documents first within each group.
          const groupIcons: Record<string, LucideIcon> = { accident: Car, medical: HeartPulse, financial: DollarSign }
          const allEvGroups = [
            { id: 'accident', title: tx('evidence_groupAccident'), helper: tx('evidence_sectionEvidenceHelper'), items: [itemDefs.photos, itemDefs.video, itemDefs.police_report, itemDefs.witness_statements] },
            { id: 'medical', title: tx('evidence_groupMedical'), helper: tx('evidence_sectionMedicalHelper'), items: [itemDefs.bills, itemDefs.medical_records] },
            // Include Dec page + insurance letters so attorney DEC requests can be
            // fulfilled from this upload step (CP-583).
            { id: 'financial', title: tx('evidence_groupFinancial'), helper: tx('evidence_groupFinancialHelper'), items: [itemDefs.dec_page, itemDefs.insurance_letters, itemDefs.wage_verification] },
          ]
          // `?focus=` carries every requested type, comma-separated. An attorney
          // asking for six documents sent the plaintiff here focused on one of
          // them, so the other five looked like they had not been asked for.
          let focusCategories: string[] = []
          try {
            focusCategories = (new URLSearchParams(window.location.search).get('focus') || '')
              .split(',')
              .map((value) => value.trim())
              .filter((value) => value && itemDefs[value])
          } catch { /* ignore */ }
          const focusSet = new Set(focusCategories)
          const focusingOne =
            isDocumentsMode && focusSet.size > 0 && !expandAllEvidenceCategories
          // Preset attorney requests upload into a standard row's bucket, so they are
          // shown on that row instead of as a second row listing the same files.
          const standardCategories = new Set(allEvGroups.flatMap((g) => g.items.map((it) => it.category)))
          const requestsByCategory = new Map<string, typeof requestedDocRows>()
          const separateRequestRows: typeof requestedDocRows = []
          for (const row of requestedDocRows) {
            const cat = supportingDocCategory(row.category)
            if (!row.subcategory && standardCategories.has(cat)) {
              requestsByCategory.set(cat, [...(requestsByCategory.get(cat) || []), row])
            } else {
              separateRequestRows.push(row)
            }
          }
          const requestRank = (cat: string) => {
            const rows = requestsByCategory.get(cat)
            if (!rows) return 2
            return rows.some((r) => !r.fulfilled) ? 0 : 1
          }
          const evGroups = allEvGroups
            .map((g) => ({
              ...g,
              items: g.items
                .filter((it) => !focusingOne || focusSet.has(it.category) || requestsByCategory.has(it.category))
                .sort((a, b) => requestRank(a.category) - requestRank(b.category)),
            }))
            .filter((g) => g.items.length > 0)
          const focusedItemTitle = focusingOne
            ? focusCategories.map((cat) => itemDefs[cat]?.title).filter(Boolean).join(', ')
            : ''
          // Only files the vision precheck accepted (or the user confirmed) count as
          // uploaded — a flagged mismatch stays "not uploaded" until confirmed/deleted.
          const isUploaded = (cat: string) => validEvidenceCount(cat) > 0
          const weightFor = (cat: string) => evidenceStatusItems.find((it) => it.category === cat)?.weight || 0
          // Stable 1..N ordering across all groups for the row status chips.
          const orderedCats = evGroups.flatMap((g) => g.items.map((it) => it.category))
          const stepNumberFor = (cat: string) => orderedCats.indexOf(cat) + 1
          const scoreDrivers = evGroups
            .flatMap((g) => g.items)
            .filter((it) => weightFor(it.category) > 0 && !isUploaded(it.category))
            .sort((a, b) => weightFor(b.category) - weightFor(a.category))
            .slice(0, 3)
          const relativeUploadTime = (cat: string): string => {
            const times = (pendingEvidenceFiles[cat] || [])
              .map((f: any) => new Date(f?.createdAt || 0).getTime())
              .filter((t: number) => t > 0)
            if (!times.length) return ''
            const diffMin = Math.max(0, Math.round((Date.now() - Math.max(...times)) / 60000))
            if (diffMin < 1) return tx('evidence_justNow')
            if (diffMin < 60) return tx('evidence_minAgo').replace('{n}', String(diffMin))
            const diffHr = Math.round(diffMin / 60)
            if (diffHr < 24) return tx('evidence_hrAgo').replace('{n}', String(diffHr))
            return tx('evidence_dayAgo').replace('{n}', String(Math.round(diffHr / 24)))
          }

          // Circular readiness ring geometry.
          const ringRadius = 34
          const ringCirc = 2 * Math.PI * ringRadius
          const ringOffset = ringCirc * (1 - Math.min(100, Math.max(0, evidenceCompletenessScore)) / 100)

          // Upload check results render full-width under a row; inside the narrow
          // upload slot they squeeze the row's title and buttons out of shape.
          const renderRowWarnings = (warningsKey: string, deleteCategory?: string) => {
            const rowWarnings = evidenceWarnings[warningsKey]
            if (!rowWarnings || rowWarnings.items.length === 0) return null
            return (
              <div className="mt-2 space-y-1.5">
                {rowWarnings.items.map((warning) => (
                  <div
                    key={warning.fileName}
                    className={`flex items-center gap-1.5 rounded-md border px-2 py-0 text-[12px] leading-none ${
                      warning.status === 'relevant'
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                        : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                    }`}
                  >
                    {warning.status === 'relevant' ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden />
                    ) : (
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                    )}
                    <p className="min-w-0 flex-1 [overflow-wrap:anywhere] leading-snug">
                      <span className="font-semibold">{warning.title || warning.fileName}</span>
                      <span className="opacity-90"> {warning.message}</span>
                    </p>
                    {warning.action && (
                      <button type="button" onClick={warning.action.onClick} className="shrink-0 whitespace-nowrap px-1.5 py-0 !text-[12px] !leading-none font-semibold text-blue-700 underline-offset-2 hover:underline dark:text-blue-300">
                        {warning.action.label}
                      </button>
                    )}
                    <button type="button" onClick={() => rowWarnings.dismiss(warning.fileName)} className="shrink-0 rounded px-1.5 py-0 !text-[12px] !leading-none font-semibold text-slate-600 hover:text-slate-800 dark:text-slate-300">
                      Dismiss
                    </button>
                    {deleteCategory && warning.status !== 'relevant' && (
                      <button
                        type="button"
                        onClick={() => { handleDeleteEvidence(deleteCategory, warning.fileName); rowWarnings.dismiss(warning.fileName) }}
                        className="shrink-0 rounded px-1.5 py-0 !text-[12px] !leading-none font-semibold text-red-600 hover:text-red-700 dark:text-red-400"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          }

          const renderNoteButton = (editKey: string, currentNote: string | null) =>
            requestNoteEditing === editKey ? null : (
              <button
                type="button"
                onClick={() => {
                  setRequestNoteEditing(editKey)
                  setRequestNoteDraft(currentNote || '')
                  setRequestNoteError(null)
                }}
                className="inline-flex !min-h-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-200"
              >
                {currentNote
                  ? t('plaintiffDashboard.requestedDocs.editNote')
                  : t('plaintiffDashboard.requestedDocs.addNote')}
              </button>
            )

          const renderNoteArea = (
            editKey: string,
            currentNote: string | null,
            label: string,
            onSave: () => Promise<void>,
          ) => {
            if (requestNoteEditing !== editKey) {
              return currentNote ? (
                <p className="mt-1.5 whitespace-pre-wrap break-words pl-[4.5rem] text-xs text-gray-600 dark:text-slate-300">
                  {currentNote}
                </p>
              ) : null
            }
            return (
              <div className="mt-2 space-y-2">
                <textarea
                  autoFocus
                  value={requestNoteDraft}
                  onChange={(e) => setRequestNoteDraft(e.target.value)}
                  maxLength={1000}
                  rows={3}
                  placeholder={t('plaintiffDashboard.requestedDocs.notePlaceholder', { doc: label })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-1 focus:ring-brand-400 dark:border-slate-600 dark:bg-slate-900"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onSave()}
                    disabled={requestNoteSaving || (!requestNoteDraft.trim() && !currentNote)}
                    className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                  >
                    {requestNoteSaving
                      ? t('plaintiffDashboard.requestedDocs.savingNote')
                      : t('plaintiffDashboard.requestedDocs.saveNote')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRequestNoteEditing(null)}
                    disabled={requestNoteSaving}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-700"
                  >
                    {t('plaintiffDashboard.requestedDocs.cancelNote')}
                  </button>
                </div>
                {requestNoteError ? <p className="text-xs text-rose-600">{requestNoteError}</p> : null}
              </div>
            )
          }

          const renderRow = (item: EvItem) => {
            const Icon = item.icon
            const uploaded = isUploaded(item.category)
            const itemCount = pendingEvidenceFiles[item.category]?.length || 0
            const managing = !!manageEvidence[item.category]
            const setManaging = (open: boolean) => setManageEvidence((p) => ({ ...p, [item.category]: open }))
            const rel = uploaded ? relativeUploadTime(item.category) : ''
            const dropRef = getEvidenceDropRef(item.category)
            const isDragging = evidenceDragCategory === item.category
            const weight = weightFor(item.category)
            const stepNo = stepNumberFor(item.category)
            const requests = requestsByCategory.get(item.category) || []
            const requestPending = requests.some((r) => !r.fulfilled)
            const requestMeta = requests.length
              ? [
                  requests[0].attorneyName ? tx('evidence_requestedBy').replace('{name}', requests[0].attorneyName) : null,
                  Number.isNaN(new Date(requests[0].requestedAt).getTime()) ? null : new Date(requests[0].requestedAt).toLocaleDateString(),
                ].filter(Boolean).join(' · ')
              : ''
            return (
              <div
                key={item.category}
                ref={dropRef}
                data-evidence-category={item.category}
                className={`rounded-xl border px-3 py-2 transition-all ${
                  isDragging
                    ? 'border-brand-400 bg-white ring-2 ring-brand-300 ring-offset-1 dark:border-brand-500 dark:bg-slate-900/40'
                    : uploaded
                      ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-500/[0.06]'
                      : 'border-slate-200 bg-white hover:border-brand-300 hover:shadow-sm dark:border-slate-700 dark:bg-slate-900/40 dark:hover:border-brand-600'
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${uploaded ? 'bg-emerald-600 text-white' : 'border-2 border-slate-300 text-slate-500 dark:border-slate-600 dark:text-slate-400'}`}>
                    {uploaded ? <Check className="h-3 w-3" aria-hidden /> : stepNo}
                  </span>
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${uploaded ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>
                    <Icon className="h-3.5 w-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="min-w-0 break-words text-sm font-semibold text-gray-900 dark:text-slate-100">{item.title}</p>
                      {weight > 0 && (
                        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${uploaded ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'}`}>
                          +{weight}%
                        </span>
                      )}
                      {requestPending && (
                        <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                          {tx('evidence_requestedPending')}
                        </span>
                      )}
                    </div>
                    <p className="break-words text-xs text-gray-500">{item.helper}</p>
                    {requests.length > 0 && (
                      <p className="break-words text-xs text-gray-500">
                        {[requestMeta, requests.map((r) => r.label).join(', ')].filter(Boolean).join(': ')}
                      </p>
                    )}
                  </div>
                  <div className="hidden w-[104px] shrink-0 text-right sm:block">
                    {isDragging ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-2 py-0.5 text-xs font-semibold text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
                        <Upload className="h-3 w-3" aria-hidden />
                        {tx('evidence_dropToUpload')}
                      </span>
                    ) : uploaded ? (
                      <>
                        <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">{uploadedCountLabel(itemCount)}</p>
                        <p className="text-[11px] text-gray-400">{rel ? tx('evidence_lastUpload').replace('{time}', rel) : tx('evidence_savedSecurely')}</p>
                      </>
                    ) : (
                      <>
                        <p className="text-xs font-medium text-gray-500">{tx('evidence_notUploaded')}</p>
                        <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-500">{tx('evidence_recommended')}</p>
                      </>
                    )}
                  </div>
                  <div className="flex w-full shrink-0 items-center justify-end gap-2 sm:w-auto">
                    {assessmentId ? renderNoteButton(`evidence:${item.category}`, evidenceNotes[item.category]?.note ?? null) : null}
                    {uploaded && (
                      <button type="button" onClick={() => setManaging(true)} className="inline-flex !min-h-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-200">
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden /><span className="hidden sm:inline">{tx('evidence_manageShort')}</span>
                      </button>
                    )}
                    <div className={uploaded ? '' : 'w-[104px]'}>
                      {HIPAA_UPLOAD_CATEGORIES.includes(item.category) && !hipaaAuthorized && !uploaded ? (
                        <button
                          type="button"
                          onClick={openHipaaModal}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600"
                          title={tx('hipaa_authorizeHint')}
                        >
                          <Lock className="h-3.5 w-3.5" aria-hidden />
                          {tx('hipaa_authorizeAction')}
                        </button>
                      ) : (
                      <InlineEvidenceUpload
                        assessmentId={assessmentId || undefined}
                        category={item.category}
                        subcategory={item.subcategory}
                        description={item.title}
                        initialFiles={pendingEvidenceFiles[item.category] || []}
                        reloadToken={evidenceReloadToken}
                        compact
                        tightChrome
                        hideCameraButton
                        alwaysShowUpload={!uploaded}
                        hideHeader
                        hideTightSummary
                        manageOpen={managing}
                        onManageOpenChange={setManaging}
                        uploadButtonLabel={tx('evidence_uploadAction')}
                        uploadButtonColorClass="bg-amber-500 text-white hover:bg-amber-600"
                        onFilesUploaded={(f) => {
                          handleEvidenceFiles(item.category, f)
                          if (requests.length === 0) return
                          const countKey = `category:${item.category}`
                          const previous = requestedDocUploadCounts.current[countKey]
                          requestedDocUploadCounts.current[countKey] = f.length
                          if (previous !== undefined && previous !== f.length) void refreshAttorneyDocRequests()
                        }}
                        onMoveMismatch={(fileName, target) => handleMoveEvidence(item.category, target, fileName)}
                        hideInlineWarnings
                        onWarningsChange={(items, dismiss) => setEvidenceWarnings((prev) => ({ ...prev, [item.category]: { items, dismiss } }))}
                        dropTargetRef={dropRef}
                        onDragStateChange={(active) => setEvidenceDragCategory(active ? item.category : null)}
                      />
                      )}
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" aria-hidden />
                  </div>
                </div>
                {renderNoteArea(`evidence:${item.category}`, evidenceNotes[item.category]?.note ?? null, item.title, () =>
                  saveEvidenceRowNote(item.category, item.title),
                )}
                {renderRowWarnings(item.category, item.category)}
                {(nameWarnings[item.category]?.length ?? 0) > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {nameWarnings[item.category].map((warning) => (
                      <div
                        key={`name-${warning.fileName}`}
                        className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[12px] leading-none text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                        <p className="min-w-0 flex-1 [overflow-wrap:anywhere] leading-snug">{warning.message}</p>
                        <button type="button" onClick={() => dismissNameWarning(item.category, warning.fileName)} className="shrink-0 rounded px-1.5 py-0 !text-[12px] !leading-none font-semibold text-slate-600 hover:text-slate-800 dark:text-slate-300">
                          Dismiss
                        </button>
                        <button
                          type="button"
                          onClick={() => { handleDeleteEvidence(item.category, warning.fileName); dismissNameWarning(item.category, warning.fileName) }}
                          className="shrink-0 rounded px-1.5 py-0 !text-[12px] !leading-none font-semibold text-red-600 hover:text-red-700 dark:text-red-400"
                        >
                          Delete
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          }

          return (
            <div className="space-y-4">
              {/* Attorney review readiness */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900/40">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <div className="relative h-[88px] w-[88px] shrink-0">
                    <svg className="h-full w-full -rotate-90" viewBox="0 0 80 80" aria-hidden>
                      <circle cx="40" cy="40" r={ringRadius} fill="none" strokeWidth="7" className="stroke-slate-200 dark:stroke-slate-700" />
                      <circle cx="40" cy="40" r={ringRadius} fill="none" strokeWidth="7" strokeLinecap="round" className="stroke-emerald-500" strokeDasharray={ringCirc} strokeDashoffset={ringOffset} />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="font-display text-lg font-bold leading-none text-gray-900 dark:text-slate-100">{evidenceCompletenessScore}%</span>
                      <span className="text-[10px] font-medium text-gray-500">{tx('evidence_complete')}</span>
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[15px] font-semibold text-gray-900 dark:text-slate-100">{tx('evidence_readinessTitle')}</p>
                    <p className="mt-0.5 text-xs leading-snug text-gray-500">{tx('evidence_readinessSubtitle')}</p>
                    {scoreDrivers.length > 0 && (
                      <>
                        <p className="mt-3 text-xs font-semibold text-gray-700 dark:text-slate-300">{tx('evidence_topItems')}</p>
                        <div className="mt-2 grid gap-2 sm:grid-cols-3">
                          {scoreDrivers.map((it) => {
                            const DriverIcon = it.icon
                            const driverTip = tx('evidence_topItemTip')
                              .replace('{item}', it.title)
                              .replace('{percent}', `+${weightFor(it.category)}%`)
                            return (
                              <div key={it.category} tabIndex={0} className="group relative cursor-help rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-700 dark:bg-slate-800/40">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white text-brand-600 shadow-sm dark:bg-slate-900"><DriverIcon className="h-3.5 w-3.5" aria-hidden /></span>
                                  <span className="flex items-center gap-1">
                                    <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">+{weightFor(it.category)}%</span>
                                    <Info className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
                                  </span>
                                </div>
                                <p className="mt-1.5 text-xs font-semibold leading-tight text-gray-900 dark:text-slate-100">{it.title}</p>
                                <p className="text-[11px] leading-tight text-gray-500">{it.helper}</p>
                                <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-60 max-w-[80vw] -translate-x-1/2 rounded-lg bg-slate-900 px-3 py-2 text-left text-[11px] font-medium leading-snug text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus:opacity-100 dark:bg-slate-700">
                                  {driverTip}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </section>

              {/* Drag-and-drop affordance */}
              <p className="flex items-center justify-center gap-1.5 text-center text-xs text-gray-500 dark:text-slate-400">
                <Upload className="h-3.5 w-3.5 shrink-0 text-brand-500" aria-hidden />
                {tx('evidence_dragDropTip')}
              </p>

              {focusingOne && focusedItemTitle ? (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/70 px-3 py-2.5 text-center dark:border-brand-500/30 dark:bg-brand-500/10 sm:flex-row sm:justify-between sm:text-left">
                  <p className="text-sm font-medium text-brand-900 dark:text-brand-100">
                    {tx('documents_focusedHint').replace('{doc}', focusedItemTitle)}
                  </p>
                  <button
                    type="button"
                    onClick={() => setExpandAllEvidenceCategories(true)}
                    className="shrink-0 text-xs font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
                  >
                    {tx('documents_showAllTypes')}
                  </button>
                </div>
              ) : null}

              {separateRequestRows.length > 0 && (
                <details open className="group rounded-2xl border border-brand-200 bg-white dark:border-brand-500/30 dark:bg-slate-900/40">
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-3 [&::-webkit-details-marker]:hidden">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10"><ClipboardCheck className="h-4 w-4" aria-hidden /></span>
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('evidence_requestedTitle')}</p>
                      <p className="break-words text-xs text-gray-500">{tx('evidence_requestedHelper')}</p>
                    </div>
                    <span className="hidden shrink-0 text-xs font-medium text-gray-500 sm:inline">
                      {tx('evidence_xOfYUploaded')
                        .replace('{done}', String(separateRequestRows.filter((r) => r.fulfilled).length))
                        .replace('{total}', String(separateRequestRows.length))}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 text-gray-400 transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-700">
                    {separateRequestRows.map((row) => {
                      const manageKey = `request:${row.key}`
                      const managing = !!manageEvidence[manageKey]
                      const setManaging = (open: boolean) => setManageEvidence((p) => ({ ...p, [manageKey]: open }))
                      const requestedOn = new Date(row.requestedAt)
                      const meta = [
                        row.attorneyName ? tx('evidence_requestedBy').replace('{name}', row.attorneyName) : null,
                        Number.isNaN(requestedOn.getTime()) ? null : requestedOn.toLocaleDateString(),
                      ].filter(Boolean).join(' · ')
                      const needsHipaa = HIPAA_UPLOAD_CATEGORIES.includes(row.category) && !hipaaAuthorized && !row.fulfilled
                      const canNote = Boolean(row.noteRequestId) && (Boolean(row.clientNote) || !row.fulfilled)
                      const noteKey = `request:${row.key}`
                      return (
                        <div
                          key={row.key}
                          className={`rounded-xl border px-3 py-2 ${
                            row.fulfilled
                              ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-500/[0.06]'
                              : 'border-amber-200 bg-amber-50/40 dark:border-amber-500/30 dark:bg-amber-500/[0.06]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${row.fulfilled ? 'bg-emerald-600 text-white' : 'border-2 border-amber-400 text-amber-500'}`}>
                              {row.fulfilled ? <Check className="h-3 w-3" aria-hidden /> : <Clock className="h-3 w-3" aria-hidden />}
                            </span>
                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${row.fulfilled ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>
                              <FileText className="h-3.5 w-3.5" aria-hidden />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="break-words text-sm font-semibold text-gray-900 dark:text-slate-100">{row.label}</p>
                              {meta ? <p className="break-words text-xs text-gray-500">{meta}</p> : null}
                            </div>
                            <div className="hidden w-[104px] shrink-0 text-right sm:block">
                              {row.fulfilled ? (
                                <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                  {uploadedCountLabel(Math.max(1, row.uploadedCount))}
                                </p>
                              ) : (
                                <p className="text-xs font-semibold text-amber-600 dark:text-amber-500">{tx('evidence_requestedPending')}</p>
                              )}
                            </div>
                            <div className="flex w-full shrink-0 items-center justify-end gap-2 sm:w-auto">
                              {canNote && renderNoteButton(noteKey, row.clientNote)}
                              {row.fulfilled && (
                                <button type="button" onClick={() => setManaging(true)} className="inline-flex !min-h-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-200">
                                  <FolderOpen className="h-3.5 w-3.5" aria-hidden /><span className="hidden sm:inline">{tx('evidence_manageShort')}</span>
                                </button>
                              )}
                              <div className={row.fulfilled ? '' : 'w-[104px]'}>
                                {needsHipaa ? (
                                  <button
                                    type="button"
                                    onClick={openHipaaModal}
                                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600"
                                    title={tx('hipaa_authorizeHint')}
                                  >
                                    <Lock className="h-3.5 w-3.5" aria-hidden />
                                    {tx('hipaa_authorizeAction')}
                                  </button>
                                ) : (
                                  <InlineEvidenceUpload
                                    assessmentId={assessmentId || undefined}
                                    category={supportingDocCategory(row.category)}
                                    subcategory={row.subcategory || undefined}
                                    filterBySubcategory={Boolean(row.subcategory)}
                                    description={row.label}
                                    compact
                                    tightChrome
                                    hideCameraButton
                                    alwaysShowUpload={!row.fulfilled}
                                    hideHeader
                                    hideTightSummary
                                    manageOpen={managing}
                                    onManageOpenChange={setManaging}
                                    uploadButtonLabel={tx('evidence_uploadAction')}
                                    uploadButtonColorClass="bg-amber-500 text-white hover:bg-amber-600"
                                    hideInlineWarnings
                                    onWarningsChange={(items, dismiss) => setEvidenceWarnings((prev) => ({ ...prev, [manageKey]: { items, dismiss } }))}
                                    onFilesUploaded={(files) => {
                                      // Preset items share their category's bucket with the rows below.
                                      if (!row.subcategory) handleEvidenceFiles(supportingDocCategory(row.category), files)
                                      const count = files.length
                                      const previous = requestedDocUploadCounts.current[row.key]
                                      requestedDocUploadCounts.current[row.key] = count
                                      if (previous !== undefined && previous !== count) void refreshAttorneyDocRequests()
                                    }}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                          {renderRowWarnings(manageKey)}
                          {canNote
                            ? renderNoteArea(noteKey, row.clientNote, row.label, () =>
                                saveRequestNote(row.noteRequestId!, row.key),
                              )
                            : null}
                        </div>
                      )
                    })}
                  </div>
                </details>
              )}

              {/* Grouped evidence accordions */}
              {evGroups.map((group) => {
                const GroupIcon = groupIcons[group.id] || FileText
                const total = group.items.length
                const done = group.items.filter((it) => isUploaded(it.category)).length
                return (
                  <details key={group.id} open className="group rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900/40">
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-3 [&::-webkit-details-marker]:hidden">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10"><GroupIcon className="h-4 w-4" aria-hidden /></span>
                      <div className="min-w-0 flex-1">
                        <p className="font-display text-sm font-semibold text-gray-900 dark:text-slate-100">{group.title}</p>
                        <p className="break-words text-xs text-gray-500">{group.helper}</p>
                      </div>
                      <span className="hidden shrink-0 text-xs font-medium text-gray-500 sm:inline">{tx('evidence_xOfYUploaded').replace('{done}', String(done)).replace('{total}', String(total))}</span>
                      <ChevronDown className="h-4 w-4 shrink-0 text-gray-400 transition-transform group-open:rotate-180" aria-hidden />
                    </summary>
                    <div className="space-y-2 border-t border-slate-200 p-3 dark:border-slate-700">
                      {group.items.map((item) => renderRow(item))}
                    </div>
                  </details>
                )
              })}

              {/* Signed-in only: its endpoints sit behind authMiddleware, so for a
                  guest the list 401s and adding a document cannot work. */}
              {assessmentId && !focusingOne && hasValidAuthToken() ? (
                <SuggestedDocumentsSection assessmentId={assessmentId} />
              ) : null}

              {/* Secure footer */}
              <div className="flex items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-700 dark:bg-slate-800/40">
                <div className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 dark:text-slate-100">{tx('evidence_secureTitle')}</p>
                    <p className="mt-0.5 text-xs leading-snug text-gray-500">{tx('evidence_secureBody')}</p>
                  </div>
                </div>
                <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" className="hidden shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-brand-600 transition-colors hover:text-brand-700 sm:inline-flex">{tx('evidence_learnSecurity')}<ChevronRight className="h-3.5 w-3.5" aria-hidden /></a>
              </div>

              {hipaaModalOpen && createPortal(
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
                  <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900">
                    <div className="flex items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10"><ShieldCheck className="h-5 w-5" aria-hidden /></span>
                      <div className="min-w-0">
                        <p className="font-display text-base font-semibold text-gray-900 dark:text-slate-100">{tx('hipaa_modalTitle')}</p>
                        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{tx('hipaa_modalSubtitle')}</p>
                      </div>
                    </div>
                    <div className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-800 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-200">
                      {hipaaSummary || tx('hipaa_fallbackSummary')}
                    </div>
                    <a href={`/hipaa-authorization?return=${encodeURIComponent('/intake2')}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">{tx('hipaa_readFull')}<ChevronRight className="h-3.5 w-3.5" aria-hidden /></a>
                    <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/40">
                      <input type="checkbox" checked={hipaaAgreed} onChange={(e) => setHipaaAgreed(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-brand-600" />
                      <span className="text-xs font-medium leading-snug text-slate-900 dark:text-slate-100">{tx('hipaa_agreeLabel')}</span>
                    </label>
                    <div className="mt-4 flex items-center justify-end gap-2">
                      <button type="button" onClick={() => setHipaaModalOpen(false)} className="rounded-lg px-3 py-2 text-sm font-semibold text-gray-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">{tx('hipaa_cancel')}</button>
                      <button type="button" disabled={!hipaaAgreed} onClick={authorizeHipaa} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700">{tx('hipaa_authorizeConfirm')}</button>
                    </div>
                  </div>
                </div>,
                document.body
              )}
            </div>
          )
        }

      case 'financial_impact': {
        const icFinancial = formData.insuranceCoverage
        const cpFinancial = formData.casePosture || {}
        const hasIncomeImpact = cpFinancial.missedWork && cpFinancial.missedWork !== 'no'
        // Uploaded evidence must count toward the verification factors below.
        // Previously these were keyed only off typed answers, so a medical bill
        // uploaded in the Evidence step still showed "Medical Bills: Missing"
        // while "Medical Records" showed "Included" from body-part answers —
        // a confusing mismatch for users who had, in fact, uploaded a bill.
        const evCountFinancial = (cat: string) => (pendingEvidenceFiles[cat]?.length || 0)
        const hasUploadedBills = evCountFinancial('bills') > 0
        const hasUploadedMedicalRecords = evCountFinancial('medical_records') > 0
        // Pay stubs / wage verification uploads document employment and income, so
        // they must flip "Employment / Income" off "Missing" even before the client
        // fills in the missed-work / lost-wages range answers.
        const hasUploadedWageDocs = evCountFinancial('wage_verification') > 0
        const hasMedicalBillsInfo = (!!icFinancial.medicalBillRange && icFinancial.medicalBillRange !== 'not_sure') || hasUploadedBills
        const medicalBillEstimate = MEDICAL_BILL_RANGE_OPTIONS.find((option) => option.value === icFinancial.medicalBillRange)?.estimate || 0
        const futureMedicalEstimate = FUTURE_MEDICAL_RANGE_OPTIONS.find((option) => option.value === icFinancial.futureMedicalRange)?.estimate || 0
        const completedFinancialFactors = [
          !!icFinancial.medicalBillRange,
          !!cpFinancial.missedWork,
          !!icFinancial.futureMedicalRange,
        ].filter(Boolean).length
        const financialProgressPercent = Math.min(100, Math.round((completedFinancialFactors / 3) * 100))
        const showCaseValueIncrease = medicalBillEstimate >= 30000 || futureMedicalEstimate >= 15000 || cpFinancial.lostWagesRange === 'over_10000'
        const medicalBillCards = MEDICAL_BILL_RANGE_OPTIONS
        const missingFinancialFactors = [
          !icFinancial.medicalBillRange ? tx('financial_missingBills') : null,
          !icFinancial.futureMedicalRange ? tx('financial_missingFutureCare') : null,
          !cpFinancial.missedWork ? tx('financial_missingWork') : null,
        ].filter(Boolean)

        // --- Live valuation (estimated from the ranges the user already entered) ---
        const usd = (n: number) => '$' + Math.round(n).toLocaleString('en-US')
        const parseMoney = (raw: string | undefined) => {
          const n = parseFloat(String(raw ?? '').replace(/[^\d.]/g, ''))
          return Number.isFinite(n) ? n : 0
        }
        const idet = formData.injuryDetails
        const selfReportedMedical = icFinancial.medicalBillRange === 'over_50000' && parseMoney(icFinancial.medicalBillExact) > 0
          ? parseMoney(icFinancial.medicalBillExact)
          : medicalBillEstimate
        // Uploaded + OCR'd bills give an actual documented total. Prefer it when it
        // exceeds the self-reported range so real bills (e.g. a $20,120 hospital
        // total) drive the estimate instead of the coarse dropdown bucket. Without
        // this, an uploaded bill flipped "Medical Bills: Included" but contributed
        // $0 to the damages, leaving the estimate far below the actual bills.
        const billsDocTotal = docFinancials['bills']?.total || 0
        const pastMedical = Math.max(selfReportedMedical, billsDocTotal)
        const futureMedical = futureMedicalEstimate
        const selfReportedLostWages = parseMoney(cpFinancial.lostWagesEstimate)
        // A pay stub documents weekly income; combined with the missed-work duration this
        // yields a documented wage loss. Prefer it when it exceeds the coarse self-reported
        // range so real income drives the estimate instead of the dropdown bucket. Without
        // this an uploaded pay stub flipped "Employment/Income: Included" but contributed
        // $0 to the damages.
        const wageWeeklyIncome = docFinancials['wage_verification']?.weeklyIncome || 0
        const missedWorkWeeks = MISSED_WORK_WEEKS[cpFinancial.missedWork as string] || 0
        const documentedLostWages = Math.round(wageWeeklyIncome * missedWorkWeeks)
        const lostWages = Math.max(selfReportedLostWages, documentedLostWages)
        const propertyDamage = isVehicle ? computePropertyDamage(formData.branch) : 0
        const specials = pastMedical + futureMedical
        const economicTotal = specials + lostWages + propertyDamage
        // Clinical treatments now come from the per-region injury cards; fold
        // them in so the settlement multiplier still reflects MRI/surgery/etc.
        const rtxFin = regionTreatmentCodes()
        const hasMRI = idet.imaging.includes('mri') || formData.medicalTreatment.includes('mri') || rtxFin.has('mri')
        const hasSurgery = formData.medicalTreatment.includes('surgery') || idet.imaging.includes('surgery') || (idet.procedures?.some(p => p !== 'none') ?? false) || rtxFin.has('surgery') || rtxFin.has('arthroscopy')
        const hasInjections = formData.medicalTreatment.includes('injections') || idet.imaging.includes('injections') || rtxFin.has('injection')
        const hasPT = formData.medicalTreatment.includes('physical_therapy') || formData.medicalTreatment.includes('chiropractic') || rtxFin.has('pt') || rtxFin.has('chiropractic')
        const hasDiagnoses = idet.diagnoses.length > 0
        const hasOngoing = !!icFinancial.futureMedicalRange && icFinancial.futureMedicalRange !== 'none' && icFinancial.futureMedicalRange !== 'not_sure'
        const severityMultiplierBase: Record<string, number> = { minor: 1.3, moderate: 1.8, serious: 2.4, major: 3.2, not_sure: 1.6 }
        const painMultiplier = Math.min(5, Math.round(((severityMultiplierBase[formData.injurySeverity] || 1.6) + (hasSurgery ? 0.4 : 0) + (hasInjections ? 0.2 : 0)) * 10) / 10)
        const nonEconomic = Math.round(specials * (painMultiplier - 1))
        const mostLikely = economicTotal + nonEconomic
        const roundTo = (n: number, step: number) => Math.max(step, Math.round(n / step) * step)
        const lowEstimate = roundTo(mostLikely * 0.65, 500)
        const highEstimate = roundTo(mostLikely * 1.4, 500)
        const trialLow = roundTo(mostLikely * 2.2, 1000)
        const trialHigh = roundTo(mostLikely * 4.8, 1000)

        // A report the client filed OR uploaded (police or incident report both land in
        // the police_report category) should flip this factor to Included.
        const hasPolice = !!formData.branch.policeReport || (pendingEvidenceFiles['police_report']?.length || 0) > 0
        // Witnesses confirmed via the liability question OR by an uploaded coworker /
        // bystander statement. Workplace intakes never ask the question, so without the
        // upload path this factor was permanently "Missing".
        const hasWitnesses = !!formData.branch.witnesses || (pendingEvidenceFiles['witness_statements']?.length || 0) > 0
        const sharedFault = (formData.casePosture?.faultBelief === 'shared_fault') || (formData.branch.faultParty === 'shared')

        const dvConfidenceFactors: { label: string; status: 'included' | 'partial' | 'missing' }[] = [
          { label: tx('dv_factorMedRecords'), status: (idet.bodyParts.length > 0 || hasUploadedMedicalRecords) ? 'included' : 'missing' },
          { label: tx('dv_factorTreatmentHistory'), status: formData.medicalTreatment.length > 0 ? 'included' : 'missing' },
          { label: tx('dv_factorMedBills'), status: hasMedicalBillsInfo ? 'included' : 'missing' },
          { label: usesPoliceReportLabel(formData.injuryType) ? tx('dv_factorPoliceReport') : tx('dv_factorIncidentReport'), status: hasPolice ? 'included' : (isVehicle ? 'missing' : 'partial') },
          { label: tx('dv_factorWitness'), status: hasWitnesses ? 'included' : 'missing' },
          { label: tx('dv_factorEmployment'), status: ((cpFinancial.missedWork && cpFinancial.missedWork !== 'no') || hasUploadedWageDocs) ? ((cpFinancial.lostWagesRange || hasUploadedWageDocs) ? 'included' : 'partial') : 'missing' },
        ]
        const confScore = Math.round(dvConfidenceFactors.reduce((acc, f) => acc + (f.status === 'included' ? 1 : f.status === 'partial' ? 0.5 : 0), 0) / dvConfidenceFactors.length * 100)
        const readinessNow = Math.min(95, Math.round(confScore * 0.85 + 12))
        const readinessPotential = Math.min(98, readinessNow + 7)

        const breakdownRows = [
          { label: tx('dv_brMedical'), value: pastMedical },
          { label: tx('dv_brFuture'), value: futureMedical },
          { label: tx('dv_brWages'), value: lostWages },
          { label: tx('dv_brProperty'), value: propertyDamage },
        ].filter(r => r.value > 0)

        const compMedianMap: Record<string, number> = { vehicle: 42000, slip_fall: 38000, workplace: 46000, medmal: 120000, dog_bite: 34000, product: 62000, toxic: 78000, assault: 54000, other: 31000 }
        const compMedian = compMedianMap[formData.injuryType] || 38000
        const compP25 = Math.round(compMedian * 0.55)
        const compP75 = Math.round(compMedian * 1.85)
        const timelineMonths = hasSurgery ? '12 – 24' : economicTotal > 30000 ? '9 – 18' : '7 – 14'
        const dvHasValue = mostLikely > 0

        const billsQuestion = (
              <div id={COSTS_ANCHOR_ID} className="scroll-mt-24">
                <SectionHeader title={<>{tx('financial_billsSoFar')}<RequiredTag label={tx('required_tag')} missing={missingRequired.bills} /></>} helper={tx('financial_billsRequiredHelper')} />
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                  {medicalBillCards.map(({ value, label }) => (
                    <ChoiceTile
                      key={value}
                      selected={icFinancial.medicalBillRange === value}
                      onClick={() => {
                        updateForm({ insuranceCoverage: { ...icFinancial, medicalBillRange: icFinancial.medicalBillRange === value ? '' : value } })
                        setErrors(({ medicalBillRange: _cleared, ...rest }) => rest)
                      }}
                      label={<span className="whitespace-nowrap">{label}</span>}
                    />
                  ))}
                </div>

                {icFinancial.medicalBillRange === 'over_50000' && (
                  <div className="mt-2">
                    <label htmlFor="medical-bill-exact" className="text-xs font-semibold text-slate-700">{tx('financial_exactAmountLabel')}</label>
                    <div className="mt-1 flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 focus-within:border-brand-500">
                      <span aria-hidden="true" className="text-sm text-slate-500">$</span>
                      <input
                        id="medical-bill-exact"
                        inputMode="numeric"
                        maxLength={12}
                        placeholder={tx('financial_exactAmountPlaceholder')}
                        value={icFinancial.medicalBillExact}
                        onChange={(event) => updateForm({ insuranceCoverage: { ...icFinancial, medicalBillExact: event.target.value.replace(/[^\d.,]/g, '') } })}
                        className="w-full bg-transparent text-sm text-slate-900 outline-none"
                      />
                    </div>
                    <p className="mt-1 text-[11px] leading-4 text-slate-500">{tx('financial_exactAmountHelper')}</p>
                  </div>
                )}

                {showCaseValueIncrease && (
                  <p className="mt-2 rounded-lg border border-emerald-100 bg-emerald-50 px-2 py-1.5 text-xs font-semibold text-emerald-800">↑ {tx('financial_valueSignal')}</p>
                )}
                {errors.medicalBillRange && (
                  <p className="mt-2 text-xs text-red-600">{errors.medicalBillRange}</p>
                )}
              </div>
        )
        if (part === 'bills') return billsQuestion

        return (
          <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-700">
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <SectionHeader icon={Briefcase} accent="brand" title={tx('financial_workImpact')} helper={tx('financial_workImpactHelper')} />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {MISSED_WORK_OPTIONS.map(({ value, label }) => {
                    const selected = cpFinancial.missedWork === value
                    const iconMap: Record<string, LucideIcon> = { no: CalendarDays, few_days: Clock, '1_4_weeks': CalendarDays, several_weeks: CalendarClock, over_month: CalendarClock, unable_to_return: Ban, lost_job_business_income: Briefcase, retired: UserX }
                    const WIcon = iconMap[value] || CalendarDays
                    return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setFormData(prev => ({
                          ...prev,
                          casePosture: {
                            ...prev.casePosture,
                            missedWork: prev.casePosture.missedWork === value ? '' : value,
                            ...(value === 'no' || value === 'retired' ? { lostWagesRange: '', lostWagesEstimate: '' } : {})
                          }
                        }))
                      }}
                      className={`relative flex flex-col items-center gap-1.5 rounded-xl border-[1.5px] px-3 py-3 text-center text-xs font-semibold shadow-sm transition-all active:scale-[0.99] ${selected ? 'border-brand-600 bg-brand-50 text-brand-900 shadow' : 'border-gray-200 bg-white text-gray-800 hover:border-brand-400 hover:bg-brand-50/50'}`}
                    >
                      <WIcon className={`h-5 w-5 ${selected ? 'text-brand-600' : 'text-slate-400'}`} aria-hidden />
                      {selected && <Check className="absolute top-2 right-2 h-4 w-4 text-brand-600" aria-hidden />}
                      <span>{label}</span>
                    </button>
                    )
                  })}
                </div>

                {hasIncomeImpact && (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
                    <p className="font-display text-sm font-semibold text-slate-950">{tx('financial_lostIncome')}</p>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {WAGE_LOSS_RANGE_OPTIONS.map(({ value, label, estimate }) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={cpFinancial.lostWagesRange === value}
                          onClick={() => {
                            setFormData(prev => ({
                              ...prev,
                              casePosture: {
                                ...prev.casePosture,
                                lostWagesRange: prev.casePosture.lostWagesRange === value ? '' : value,
                                lostWagesEstimate: prev.casePosture.lostWagesRange === value ? '' : estimate
                              }
                            }))
                          }}
                          className={`flex items-center gap-2 rounded-lg border-[1.5px] px-3 py-2 text-left text-xs font-semibold shadow-sm transition-all active:scale-[0.99] ${cpFinancial.lostWagesRange === value ? 'border-brand-600 bg-brand-100 text-brand-900 shadow' : 'border-gray-300 bg-white text-gray-800 hover:border-brand-500 hover:bg-brand-50/50 hover:shadow-md'}`}
                        >
                          <span aria-hidden="true" className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${cpFinancial.lostWagesRange === value ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-300 text-transparent'}`}>✓</span>
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

              </div>
              <div className="border-t border-slate-200 pt-4 dark:border-slate-700 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
                <SectionHeader icon={Receipt} accent="brand" title={tx('financial_outOfPocket')} helper={tx('financial_outOfPocketHelper')} />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {OUT_OF_POCKET_RANGE_OPTIONS.map(({ value, label }) => {
                    const selected = icFinancial.outOfPocketRange === value
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => updateForm({ insuranceCoverage: { ...icFinancial, outOfPocketRange: selected ? '' : value } })}
                        className={`relative rounded-xl border-[1.5px] px-3 py-2.5 text-center text-xs font-semibold shadow-sm transition-all active:scale-[0.99] ${selected ? 'border-brand-600 bg-brand-50 text-brand-900 shadow' : 'border-gray-200 bg-white text-gray-800 hover:border-brand-400 hover:bg-brand-50/50'}`}
                      >
                        {selected && <Check className="absolute top-1.5 right-1.5 h-3.5 w-3.5 text-brand-600" aria-hidden />}
                        <span className="whitespace-nowrap !text-[13px] leading-tight">{label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        )
      }

      case 'legal_status': {
        return renderInsuranceStatus()
      }

      case 'consent':
        const consents = formData.consents || { tos: false, privacy: false, ml_use: false }
        {
          const previewMedicalBillEstimate = MEDICAL_BILL_RANGE_OPTIONS.find(option => option.value === formData.insuranceCoverage.medicalBillRange)?.estimate || 0
          const previewFutureMedicalEstimate = FUTURE_MEDICAL_RANGE_OPTIONS.find(option => option.value === formData.insuranceCoverage.futureMedicalRange)?.estimate || 0
          const previewWageLossEstimate = Number(String(formData.casePosture.lostWagesEstimate || '').replace(/[$,]/g, '')) || 0
          const previewConfidence = getEstimateConfidence()

          const evCount = (cat: string) => (pendingEvidenceFiles[cat]?.length || 0)
          const anyEvidence = uploadedEvidenceCount > 0 || Object.values(pendingEvidenceFiles).some((arr: any) => (arr?.length || 0) > 0)
          const profileChecks = [
            !!formData.injuryType,
            !!getIncidentDate(),
            !!formData.venue.state,
            !!formData.narrative.trim(),
            !!formData.injurySeverity,
            formData.medicalTreatment.length > 0,
            formData.injuryDetails.bodyParts.length > 0,
            !!formData.insuranceCoverage.medicalBillRange,
            !!formData.casePosture.missedWork,
            !!formData.casePosture.faultBelief,
            anyEvidence,
          ]
          const profilePercent = Math.max(20, Math.round((profileChecks.filter(Boolean).length / profileChecks.length) * 100))
          const ringCirc = 2 * Math.PI * 15.5
          const readinessLabel = previewConfidence === 'high' ? tx('readiness_high') : previewConfidence === 'moderate' ? tx('readiness_moderate') : tx('readiness_building')
          const strengthenItems = ([
            evCount('police_report') === 0 ? { label: usesPoliceReportLabel(formData.injuryType) ? tx('strengthen_police') : tx('strengthen_incident'), step: 'evidence' as Step } : null,
            evCount('medical_records') === 0 ? { label: tx('strengthen_records'), step: 'evidence' as Step } : null,
            (!formData.casePosture.missedWork || formData.casePosture.missedWork === 'no') ? { label: tx('strengthen_income'), step: 'financial_impact' as Step } : null,
          ].filter(Boolean) as { label: string; step: Step }[]).slice(0, 3)

          const incidentLines = [
            getIncidentDate() || tx('notAnsweredYet'),
            formatVenueLocation(formData.venue) || tx('notAnsweredYet'),
            getOptionLabel(INJURY_TYPES, formData.injuryType),
            formData.casePosture.faultBelief ? labelForValue(FAULT_BELIEF_OPTIONS, formData.casePosture.faultBelief) : null,
          ].filter(Boolean) as string[]
          const injuryLines = [
            formData.injuryDetails.bodyParts.length ? `${tx('card_primary')}: ${labelsForValues(BODY_PART_OPTIONS, formData.injuryDetails.bodyParts.slice(0, 1))}` : null,
            formData.injurySeverity ? getOptionLabel(INJURY_SEVERITY_OPTIONS, formData.injurySeverity) : null,
            formData.medicalTreatment.length ? getMedicalTreatmentSummary() : null,
            (formData.injuryDetails.imaging.length && !formData.injuryDetails.imaging.includes('none')) ? labelsForValues(IMAGING_LABEL_OPTIONS, formData.injuryDetails.imaging) : null,
          ].filter(Boolean) as string[]
          const injuryCount = formData.injuryDetails.bodyParts.length
          const billsDocTotal = docFinancials['bills']?.total || 0
          // A pay stub's raw OCR total is meaningless (gross + net + YTD + deductions), so
          // show the documented wage loss = weekly income × missed-work duration instead.
          const wageWeeklyIncomeReview = docFinancials['wage_verification']?.weeklyIncome || 0
          const wageDocLoss = Math.round(wageWeeklyIncomeReview * (MISSED_WORK_WEEKS[formData.casePosture.missedWork as string] || 0))
          const fmtMoney = (n: number) => `$${Math.round(n).toLocaleString()}`
          const financialLines = [
            billsDocTotal > 0
              ? { k: tx('card_medicalBills'), v: fmtMoney(billsDocTotal), doc: true }
              : formData.insuranceCoverage.medicalBillRange
                ? { k: tx('card_medicalBills'), v: labelForValue(MEDICAL_BILL_RANGE_OPTIONS, formData.insuranceCoverage.medicalBillRange), doc: false }
                : evCount('bills') > 0
                  ? { k: tx('card_medicalBills'), v: uploadedCountLabel(evCount('bills')), doc: true }
                  : { k: tx('card_medicalBills'), v: tx('notAnsweredYet'), doc: false },
            { k: tx('card_futureMedical'), v: formData.insuranceCoverage.futureMedicalRange ? labelForValue(FUTURE_MEDICAL_RANGE_OPTIONS, formData.insuranceCoverage.futureMedicalRange) : tx('notAnsweredYet'), doc: false },
            // Keep this in sync with the "Employment / Income" confidence factor: an
            // uploaded pay stub, a missed-work answer, or a lost-wages range each count
            // as answered, so the summary must not show "Not answered yet" when the
            // factor reads Included/Partial.
            wageDocLoss > 0
              ? { k: tx('card_lostIncome'), v: fmtMoney(wageDocLoss), doc: true }
              : evCount('wage_verification') > 0
                ? { k: tx('card_lostIncome'), v: uploadedCountLabel(evCount('wage_verification')), doc: true }
                : formData.casePosture.missedWork
                  ? { k: tx('card_lostIncome'), v: labelForValue(MISSED_WORK_OPTIONS, formData.casePosture.missedWork), doc: false }
                  : formData.casePosture.lostWagesRange
                    ? { k: tx('card_lostIncome'), v: labelForValue(WAGE_LOSS_RANGE_OPTIONS, formData.casePosture.lostWagesRange), doc: false }
                    : { k: tx('card_lostIncome'), v: tx('notAnsweredYet'), doc: false },
          ]
          // Bills are required; future care and lost income are optional, so an
          // unanswered row there is noise rather than a gap to flag.
          const shownFinancialLines = financialLines.filter((row, i) => i === 0 || row.v !== tx('notAnsweredYet'))
          // Financial specials (bills / future care / lost income) are the biggest driver of
          // case value, so when the claimant skipped all of them the review card should invite
          // them to add it rather than just reporting three "Not answered yet" lines.
          const hasAnyFinancial =
            billsDocTotal > 0 ||
            !!formData.insuranceCoverage.medicalBillRange ||
            evCount('bills') > 0 ||
            !!formData.insuranceCoverage.futureMedicalRange ||
            wageDocLoss > 0 ||
            evCount('wage_verification') > 0 ||
            !!formData.casePosture.missedWork ||
            !!formData.casePosture.lostWagesRange
          const docRows = [
            { k: tx('evidence_medicalBills'), n: evCount('bills') },
            { k: tx('evidence_medicalRecords'), n: evCount('medical_records') },
            { k: tx('evidence_photos'), n: evCount('photos') },
            { k: tx('evidence_videos'), n: evCount('video') },
            { k: usesPoliceReportLabel(formData.injuryType) ? tx('evidence_policeReport') : tx('evidence_incidentReport'), n: evCount('police_report') },
          ]
          const legalLines = [
            { k: tx('card_lawyerRetained'), v: formData.casePosture.attorneyStatus ? labelForValue(ATTORNEY_STATUS_OPTIONS, formData.casePosture.attorneyStatus) : tx('notAnsweredYet') },
            { k: tx('card_fault'), v: formData.casePosture.faultBelief ? labelForValue(FAULT_BELIEF_OPTIONS, formData.casePosture.faultBelief) : tx('notAnsweredYet') },
          ]
          const notesText = formData.narrative.trim() || tx('notAnsweredYet')
          const priorNote = formData.injuryDetails.priorInjury ? `${tx('sum_prior')}: ${labelForValue(PRIOR_INJURY_OPTIONS, formData.injuryDetails.priorInjury)}` : null

          // ---- Case strength / readiness / AI insights (rule-based; reuses answers) ----
          const csImagingDone = formData.injuryDetails.imaging.filter(v => v !== 'none').length > 0 || ['mri', 'ct_scan', 'xray'].some(v => formData.medicalTreatment.includes(v))
          const csHasBills = !!formData.insuranceCoverage.medicalBillRange || billsDocTotal > 0 || evCount('bills') > 0
          const csHasPolice = evCount('police_report') > 0
          const csHasWages = !!formData.casePosture.missedWork && formData.casePosture.missedWork !== 'no'
          const csLiabilityFav = formData.casePosture.faultBelief === 'other_party'
          const csHasTreatment = formData.medicalTreatment.length > 0
          const strengthFactorDefs: { label: string; met: boolean; weight: number }[] = [
            { label: tx('cs_factorTreatment'), met: csHasTreatment, weight: 20 },
            { label: tx('cs_factorBills'), met: csHasBills, weight: 15 },
            { label: usesPoliceReportLabel(formData.injuryType) ? tx('cs_factorPolice') : tx('cs_factorIncident'), met: csHasPolice, weight: 20 },
            { label: tx('cs_factorLiability'), met: csLiabilityFav, weight: 20 },
            { label: tx('cs_factorImaging'), met: csImagingDone, weight: 15 },
            { label: tx('cs_factorWages'), met: csHasWages, weight: 10 },
          ]
          const caseStrengthScore = strengthFactorDefs.reduce((a, f) => a + (f.met ? f.weight : 0), 0)
          const caseStrengthStars = Math.max(1, Math.min(5, Math.round(caseStrengthScore / 20)))
          const caseStrengthLabel = caseStrengthScore >= 80 ? tx('cs_strong') : caseStrengthScore >= 55 ? tx('cs_good') : caseStrengthScore >= 35 ? tx('cs_moderate') : tx('cs_building')
          const missingFactors = strengthFactorDefs.filter(f => !f.met)
          const confidencePct = previewConfidence === 'high' ? 85 : previewConfidence === 'moderate' ? 60 : 35
          const confidenceText = previewConfidence === 'high' ? tx('dv_confHigh') : previewConfidence === 'moderate' ? tx('dv_confMedium') : tx('dv_confLow')
          const settlementBreakdown = ([
            previewMedicalBillEstimate > 0 ? { k: tx('br_medical'), v: fmtMoney(previewMedicalBillEstimate) } : null,
            previewFutureMedicalEstimate > 0 ? { k: tx('br_future'), v: fmtMoney(previewFutureMedicalEstimate) } : null,
            previewWageLossEstimate > 0 ? { k: tx('br_wages'), v: fmtMoney(previewWageLossEstimate) } : null,
          ].filter(Boolean) as { k: string; v: string }[])
          const aiInsights = ([
            (formData.injuryType === 'vehicle' && formData.branch?.crashType === 'rear_end') ? tx('ai_ins_rearEnd') : null,
            csHasTreatment ? tx('ai_ins_treatment') : null,
            !csImagingDone ? tx('ai_ins_noImaging') : null,
            csLiabilityFav ? tx('ai_ins_liability') : null,
            !csHasPolice ? tx('ai_ins_noPolice') : null,
            csHasWages ? tx('ai_ins_wages') : null,
          ].filter(Boolean) as string[]).slice(0, 4)
          const planItems: { label: string; done: boolean; step?: Step }[] = [
            { label: tx('plan_intakeComplete'), done: true },
            { label: tx('cs_factorTreatment'), done: csHasTreatment, step: 'injury_severity' as Step },
            { label: usesPoliceReportLabel(formData.injuryType) ? tx('cs_factorPolice') : tx('cs_factorIncident'), done: csHasPolice, step: 'evidence' as Step },
            { label: tx('cs_factorBills'), done: csHasBills, step: 'financial_impact' as Step },
            { label: tx('cs_factorImaging'), done: csImagingDone, step: 'evidence' as Step },
          ]
          const planDone = planItems.filter(p => p.done).length
          const planPct = Math.round((planDone / planItems.length) * 100)
          const whatNextSteps = [tx('next_s1'), tx('next_s2'), tx('next_s3'), tx('next_s4'), tx('next_s5')]

          const renderCard = (opts: { title: string; icon: LucideIcon; step: Step; anchorId?: string; count?: string; children: ReactNode }) => {
            const { title, icon: Icon, step, anchorId, count, children } = opts
            return (
              <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900/40">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-gray-900 dark:text-slate-100">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-900/40"><Icon className="h-4 w-4" aria-hidden /></span>
                    <span className="truncate">{title}</span>
                  </span>
                  <button type="button" onClick={() => editReviewStep(step, anchorId)} className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold text-brand-600 hover:text-brand-700"><Pencil className="h-3 w-3" aria-hidden />{tx('review_edit')}</button>
                </div>
                <div className="mt-2 space-y-1 text-[13px] leading-snug text-gray-600 dark:text-slate-300">{children}</div>
                <button type="button" onClick={() => editReviewStep(step, anchorId)} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">{count || tx('card_viewDetails')} <ChevronRight className="h-3 w-3" aria-hidden /></button>
              </div>
            )
          }

        return (
          <div className="space-y-3">
            {/* Completion delight */}
            <div className="flex items-center justify-center gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-center dark:border-emerald-500/30 dark:bg-emerald-500/10">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" aria-hidden />
              <div>
                <p className="font-display text-sm font-bold text-emerald-800 dark:text-emerald-200">{tx('delight_title')}</p>
                <p className="text-xs leading-snug text-emerald-700/80 dark:text-emerald-300/80">{tx('delight_body')}</p>
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {renderCard({ title: tx('card_incident'), icon: Car, step: 'when', children: (
                <>{incidentLines.map((l, i) => <p key={i} className="truncate">{l}</p>)}</>
              ) })}
              {renderCard({ title: tx('card_injury'), icon: HeartPulse, step: 'injury_severity', count: injuryCount > 0 ? `${tx('card_viewAllInjuries')} (${injuryCount})` : undefined, children: (
                <>{injuryLines.length ? injuryLines.map((l, i) => <p key={i} className="flex items-center gap-1.5"><CheckCircle2 className="h-3 w-3 shrink-0 text-brand-500" aria-hidden /><span className="truncate">{l}</span></p>) : <p>{tx('notAnsweredYet')}</p>}</>
              ) })}
              {renderCard({ title: tx('card_financial'), icon: DollarSign, step: 'financial_impact', anchorId: COSTS_ANCHOR_ID, children: (
                hasAnyFinancial ? (
                <>{shownFinancialLines.map((row) => (
                  <p key={row.k} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-gray-500">{row.k}</span>
                    <span className="flex min-w-0 items-center gap-1 text-right font-medium text-gray-800 dark:text-slate-200">
                      {row.doc && <FileText className="h-3 w-3 shrink-0 text-emerald-600" aria-label={tx('card_fromDocuments')} />}
                      <span className="min-w-0 break-words">{row.v}</span>
                    </span>
                  </p>
                ))}</>
                ) : (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 dark:border-amber-500/30 dark:bg-amber-500/10">
                    <p className="flex items-start gap-1.5 text-[13px] leading-snug text-amber-800 dark:text-amber-200">
                      <TrendingUp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
                      {tx('financialEmpty_prompt')}
                    </p>
                    <button
                      type="button"
                      onClick={() => editReviewStep('financial_impact', COSTS_ANCHOR_ID)}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-amber-600"
                    >
                      <DollarSign className="h-3.5 w-3.5" aria-hidden />
                      {tx('financialEmpty_cta')}
                    </button>
                  </div>
                )
              ) })}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900/40">
              <p className="mb-2 font-display text-sm font-bold text-slate-900 dark:text-slate-100">{tx('consent_beforeTitle')}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className={`flex cursor-pointer items-start gap-2 rounded-xl border px-2.5 py-2 transition-all ${consents.tos && consents.privacy ? 'border-brand-300 bg-brand-50 dark:bg-brand-900/30' : (errors.tos || errors.privacy) ? 'border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/10' : 'border-slate-200 bg-slate-50 hover:border-brand-200 dark:border-slate-700 dark:bg-slate-800/40'}`}>
                  <input type="checkbox" checked={!!(consents.tos && consents.privacy)} onChange={e => { const checked = e.target.checked; updateForm({ consents: { ...consents, tos: checked, privacy: checked } }) }} className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-brand-600" />
                  <span className="text-xs leading-snug text-gray-700 dark:text-slate-300">
                    {tx('consent_agreeTermsPre')}
                    <a href="/terms-of-service" target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="font-medium text-brand-600 underline underline-offset-2 hover:text-brand-700">{tx('consent_termsLink')}</a>
                    {tx('consent_termsMid')}
                    <span className="whitespace-nowrap">
                      <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="font-medium text-brand-600 underline underline-offset-2 hover:text-brand-700">{tx('consent_privacyLink')}</a>
                      <span className="font-semibold text-red-500" aria-hidden>*</span>
                    </span>
                  </span>
                </label>
                <label className={`flex cursor-pointer items-start gap-2 rounded-xl border px-2.5 py-2 transition-all ${consents.ml_use ? 'border-brand-300 bg-brand-50 dark:bg-brand-900/30' : errors.ml_use ? 'border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/10' : 'border-slate-200 bg-slate-50 hover:border-brand-200 dark:border-slate-700 dark:bg-slate-800/40'}`}>
                  <input type="checkbox" checked={!!consents.ml_use} onChange={e => updateForm({ consents: { ...consents, ml_use: e.target.checked } })} className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-brand-600" />
                  <span className="text-xs leading-snug text-gray-700 dark:text-slate-300">
                    {tx('consent_agreeAiPre')}
                    <span className="whitespace-nowrap">
                      <a href="/ai-ml-consent" target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="font-medium text-brand-600 underline underline-offset-2 hover:text-brand-700">{tx('consent_aiLink')}</a>
                      <span className="font-semibold text-red-500" aria-hidden>*</span>
                    </span>
                  </span>
                </label>
              </div>
              {/* No inline copy of the consent errors here: the step already
                  renders every error in the summary banner at the top, so this
                  printed the same sentence twice on one screen. */}
              <p className="mt-2 flex items-center gap-1.5 text-xs text-gray-400"><Lock className="h-3 w-3" aria-hidden />{tx('consent_privacySecure')}</p>
            </div>

            {existingCase && (
              <div role="alert" className="rounded-xl border border-sky-300 bg-sky-50 p-4 text-sky-950">
                <p className="text-sm font-semibold">{tx('existingCase_title')}</p>
                <p className="mt-1 text-sm leading-6">{tx('existingCase_body')}</p>
                {existingCase.referenceCode && (
                  <p className="mt-1 text-sm font-medium">{tx('existingCase_reference').replace('{ref}', existingCase.referenceCode)}</p>
                )}
                <p className="mt-1 text-xs leading-5">{tx('existingCase_correct')}</p>
                <button
                  type="button"
                  onClick={() => {
                    clearDraft()
                    goToResults(existingCase.id)
                  }}
                  className="mt-3 rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
                >
                  {tx('existingCase_open')}
                </button>
              </div>
            )}

            {uploadFailures.length > 0 && assessmentId && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
                <p className="text-sm font-semibold">
                  {tx(uploadFailures.length === 1 ? 'uploadFailed_one' : 'uploadFailed_many').replace('{count}', String(uploadFailures.length))}
                </p>
                <p className="mt-1 text-xs leading-5">{uploadFailures.join(', ')}</p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={retryFailedUploads}
                    disabled={loading}
                    className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {loading ? tx('consent_retrying') : tx('consent_retryUpload')}
                  </button>
                  <button
                    type="button"
                    onClick={() => goToResults(assessmentId)}
                    disabled={loading}
                    className="rounded-lg border border-amber-300 bg-white px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    {tx('consent_continueWithoutDocs')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )
        }

      default:
        return null
    }
  }

  // Each screen shows its required questions first, marked, then one collapsed
  // group for everything that only improves the estimate.
  const renderStep = () => {
    if (currentStep === 'injury_type') {
      return (
        <div className="space-y-6">
          <RequiredSummary text={tx('required_summary').replace('{count}', '3')} />
          {renderStepContent('injury_type')}
          <div className="min-w-0 space-y-6">
              {renderStepContent('when', 'basics')}
              {renderSaveProgress()}
              <OptionalSection
                title={tx('optional_story_title')}
                hint={tx('optional_story_hint')}
                optionalLabel={tx('optional_tag')}
                defaultOpen={!!formData.narrative.trim() || formData.injuredParty !== 'self'}
              >
                <div className="space-y-5">
                  {renderStepContent('when', 'whoInjured')}
                  {renderStepContent('when', 'story')}
                </div>
              </OptionalSection>
          </div>
        </div>
      )
    }
    if (currentStep === 'injury_severity') {
      const idd = formData.injuryDetails
      const ic = formData.insuranceCoverage
      const cp = formData.casePosture
      const hasOptionalAnswers =
        idd.bodyParts.length > 0 || idd.diagnoses.length > 0 || idd.currentSymptoms.length > 0 ||
        !!idd.recoveryStatus || idd.futureTreatment.length > 0 || !!formData.emsResponded ||
        !!ic.outOfPocketRange || !!cp.missedWork || !!cp.acceptedSettlement ||
        // faultParty mirrors the required fault answer, so it says nothing about this group.
        Object.entries(formData.branch).some(([key, value]) => key !== 'faultParty' && (Array.isArray(value) ? value.length > 0 : !!value))
      return (
        <div className="space-y-6">
          <RequiredSummary text={tx('required_summary').replace('{count}', '5')} />
          <div className="min-w-0 space-y-6">
            {renderStepContent('injury_severity')}
            {renderStepContent('when', 'treatment')}
            {renderStepContent('financial_impact', 'bills')}
            {renderInsuranceStatus('fault')}
            {renderInsuranceStatus('attorney')}
            <OptionalSection
              title={tx('optional_estimate_title')}
              hint={tx('optional_estimate_hint')}
              optionalLabel={tx('optional_tag')}
              defaultOpen={hasOptionalAnswers}
            >
              <div className="space-y-4">
                {renderIncidentDetails()}
                {renderStepContent('when', 'careExtras')}
                {renderStepContent('injury_severity', 'optional')}
                {renderStepContent('financial_impact')}
                {renderInsuranceStatus()}
              </div>
            </OptionalSection>
          </div>
        </div>
      )
    }
    return renderStepContent(currentStep)
  }

  const stepTitles: Record<string, string> = {
    injury_type: t('intake.stepTitles_injury_type'),
    when: tx('stepTitles_incidentFacts'),
    narrative: t('intake.stepTitles_narrative'),
    injury_severity: tx('stepTitles_injuries'),
    injury_details: tx('stepTitles_treatment'),
    case_details: t('intake.stepTitles_branch_7'),
    evidence: tx('stepTitles_evidence'),
    financial_impact: tx('stepTitles_damagesValuation'),
    legal_status: tx('stepTitles_legal_status'),
    consent: t('intake.stepTitles_consent')
  }
  stepTitles.injury_type = tx('stepHeading_whatHappened')
  stepTitles.injury_severity = tx('stepHeading_injuriesCosts')
  stepTitles.consent = tx('stepHeading_review')

  const isFirstStep = currentStep === 'injury_type'
  const isRevisitingAnsweredStep =
    currentStepIndex >= 0 &&
    currentStepIndex < furthestReachedStepIndex &&
    hasSavedAnswerForStep(currentStep)
  const casePostureFit = currentStep === 'financial_impact' || currentStep === 'legal_status'
  const injuryDetailsFit = currentStep === 'injury_details' || currentStep === 'injury_severity'
  const showReassurance = currentStep !== 'consent' && !casePostureFit && !injuryDetailsFit && !isFirstStep
  const evidenceFit = currentStep === 'evidence'
  const denseStepFit = currentStep === 'consent'
  const savedAnswerHintExcludedSteps: Step[] = ['injury_type', 'when', 'evidence', 'consent']
  const showSavedAnswerHint =
    isRevisitingAnsweredStep &&
    !savedAnswerHintExcludedSteps.includes(currentStep) &&
    hasSavedAnswerForStep(currentStep)
  /**
   * The white panel hugs its content, but may shrink (and scroll internally) when content
   * exceeds the leftover viewport height — so the Back/Next bar always stays visible.
   */
  const previewIncidentDate = getIncidentDate()
  const solPreviewTone = solPreview?.status === 'critical' || solPreview?.status === 'expired'
    ? 'bg-red-50 border-red-200 text-red-800'
    : solPreview?.status === 'warning'
      ? 'bg-amber-50 border-amber-200 text-amber-800'
      : solPreview?.status
        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
        : 'bg-slate-50 border-slate-200 text-slate-700'
  const solPreviewMessage = solPreview?.expiresAt
    ? `${incidentDateIsApproximate ? tx('sol_approxDeadline') : tx('sol_estimatedDeadline')}: ${formatCalendarDate(solPreview.expiresAt, { year: 'numeric', month: 'numeric', day: 'numeric' })}`
    : formData.venue.state
      ? solPreviewError || tx('sol_noDeadline')
      : tx('sol_selectState')
  const showExactDatePrompt = incidentDateIsApproximate && !!solPreview?.expiresAt
  // Compact, always-available filing deadline chip (shown on every step once a deadline is known).
  const filingDeadlineDate = solPreview?.expiresAt ? new Date(solPreview.expiresAt) : null
  const hasFilingDeadline = !!filingDeadlineDate && !isNaN(filingDeadlineDate.getTime())
  const filingDeadlineLong = hasFilingDeadline
    ? formatCalendarDate(solPreview.expiresAt) ?? ''
    : ''
  const filingDaysRemaining = solPreview?.daysRemaining != null ? Math.max(0, solPreview.daysRemaining) : null
  const filingDeadlineDotTone =
    solPreview?.status === 'critical' || solPreview?.status === 'expired'
      ? 'bg-red-500'
      : solPreview?.status === 'warning'
        ? 'bg-amber-500'
        : 'bg-emerald-500'
  // A date has been provided (typed or month/year) but the deadline also needs venue.
  const whenDateChosen =
    (formData.incidentDatePreset === 'custom' && !!customDate) ||
    (formData.incidentDatePreset === 'month_year' && !!formData.incidentDate)
  const promptForExactDate = () => {
    updateForm({ incidentDatePreset: 'custom' })
    setCurrentStep('injury_type')
  }
  // A file the vision precheck flagged as the wrong type (status 'mismatch' or
  // 'review') must NOT count toward readiness until the user confirms it (dismisses
  // the warning) or deletes it. Only files with no active flag are "valid".
  const flaggedEvidenceNames = (cat: string): Set<string> => {
    const items = evidenceWarnings[cat]?.items || []
    // A name mismatch is a heads-up (a family policy is fine), not a wrong file.
    return new Set(items.filter((w) => w.status !== 'relevant' && w.status !== 'name_mismatch').map((w) => w.fileName))
  }
  const validEvidenceCount = (cat: string): number => {
    const files = Array.isArray(pendingEvidenceFiles[cat]) ? pendingEvidenceFiles[cat] : []
    const flagged = flaggedEvidenceNames(cat)
    if (flagged.size === 0) return files.length
    return files.filter((f: any) => !flagged.has(f?.originalName || f?.filename || f?.name)).length
  }
  const evidenceStatusItems = [
    { category: 'photos', label: tx('evidence_photos'), weight: 20 },
    { category: 'video', label: tx('evidence_videos'), weight: 0 },
    { category: 'police_report', label: usesPoliceReportLabel(formData.injuryType) ? tx('evidence_policeReport') : tx('evidence_incidentReport'), weight: 25 },
    { category: 'bills', label: tx('evidence_medicalBills'), weight: 25 },
    { category: 'medical_records', label: tx('evidence_medicalRecords'), weight: 30 },
    { category: 'dec_page', label: tx('evidence_decPage'), weight: 0 },
    { category: 'insurance_letters', label: tx('evidence_insuranceLetters'), weight: 0 },
    { category: 'wage_verification', label: tx('evidence_wageVerification'), weight: 15 },
  ]
  const evidenceCompletenessScore = Math.min(
    100,
    evidenceStatusItems.reduce((score, item) => {
      const count = validEvidenceCount(item.category)
      return count > 0 ? score + item.weight : score
    }, 0),
  )
  const hasInjuryProcedureSignal =
    formData.medicalTreatment.includes('injections') ||
    formData.medicalTreatment.includes('surgery') ||
    formData.injuryDetails.procedures.some((item) => item !== 'none') ||
    !!formData.injuryDetails.surgeryStatus ||
    regionTreatmentCodes().has('injection') ||
    regionTreatmentCodes().has('surgery') ||
    regionTreatmentCodes().has('arthroscopy')
  const injuryConfidenceSignals = [
    formData.injuryDetails.bodyParts.length > 0,
    formData.injuryDetails.imaging.length > 0 && !formData.injuryDetails.imaging.includes('none'),
    formData.injuryDetails.diagnoses.length > 0,
    hasInjuryProcedureSignal,
    !!formData.casePosture.missedWork && formData.casePosture.missedWork !== 'no',
    formData.injuryDetails.lifestyleImpact.length > 0,
    formData.injuryDetails.concussionSymptoms.length > 0 ||
      formData.injuryDetails.shoulderFindings.length > 0 ||
      formData.injuryDetails.backFindings.length > 0,
  ].filter(Boolean).length
  const injuryConfidencePercent = Math.min(100, Math.max(20, 20 + injuryConfidenceSignals * 10))
  const liabilitySignalLabel =
    formData.casePosture.faultBelief === 'other_party' || formData.branch.policeReport || formData.branch.ticketIssued
      ? 'strong'
      : formData.casePosture.faultBelief
        ? 'developing'
        : 'unknown'
  const injurySeveritySignalLabel =
    hasInjuryProcedureSignal || formData.injuryDetails.diagnoses.length > 0
      ? 'strong'
      : formData.injuryDetails.imaging.length > 0 || formData.medicalTreatment.length > 0
        ? 'moderate'
        : 'early'
  const documentationSignalLabel = injuryConfidencePercent >= 70 ? 'strong' : injuryConfidencePercent >= 40 ? 'moderate' : 'early'

  // Focused "Supporting Documents" (Step 6 evidence) screen for an existing case,
  // reached from Case Snapshot / Dashboard "Add documents" CTAs. Reuses the wizard
  // evidence UI without the multi-step chrome. Prefer from=dashboard / returnTo /
  // sessionStorage so Done returns to where the user started; otherwise fall
  // back to the case report (Results).
  if (isDocumentsMode) {
    // We deliberately do NOT use navigate(-1): the /evidence-upload/:id entry is
    // `replace`d by /intake2, so the prior history entry can be a login/redirect
    // page — sending the user to "Welcome back, continue your injury case"
    // instead of their case.
    const goBackToCase = () => {
      const params = new URLSearchParams(window.location.search)
      const fromLive = params.get('from') || documentsModeRef.current?.from
      const returnToLive = safeInternalReturnTo(
        params.get('returnTo') || documentsModeRef.current?.returnTo,
        '',
      )
      const resultsFallback = assessmentId ? `/results/${assessmentId}` : '/results'
      let backTo = resultsFallback
      // Prefer explicit returnTo (e.g. /dashboard?case=…&tab=tasks) over generic
      // from=dashboard, so Done lands on the tab the plaintiff started from.
      if (returnToLive) {
        backTo = returnToLive
        clearEvidenceReturnTo()
      } else if (fromLive === 'dashboard') {
        backTo = plaintiffDashboardReturnTo(assessmentId)
        clearEvidenceReturnTo()
      } else {
        // EvidenceUploadRedirect persists this when from=dashboard is present.
        backTo = takeEvidenceReturnTo(resultsFallback)
      }
      navigate(backTo)
    }
    // Uploaded files already attach to the case as they drop, so submit is just a
    // confirmation + return to the case (CP-499 added the action). We deliberately
    // do NOT call any plaintiff-only endpoint here: that endpoint 401s for guests
    // and stale sessions, and the global 401 interceptor would then wipe auth and
    // bounce the user to the login screen instead of back to their case.
    const handleSendDocuments = () => {
      // Files already attach to the case as they upload, so with nothing (new) to
      // confirm this is simply "done" — return to the case without the toast.
      if (!assessmentId || uploadedEvidenceCount === 0) { goBackToCase(); return }
      setDocsSent(true)
      window.setTimeout(() => goBackToCase(), 1400)
    }
    return (
      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-[1440px] flex-col px-2 py-3 sm:px-4 md:px-8 md:py-4">
        <div className="mb-3 flex shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={goBackToCase}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-200"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden /> {tx('documents_backToCase')}
          </button>
        </div>
        <div className="mb-4 shrink-0 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-brand-700 dark:text-brand-300">{tx('documents_eyebrow')}</p>
          <h1 className="font-display text-xl font-bold leading-tight text-slate-900 dark:text-slate-50 sm:text-2xl">{tx('stepTitles_evidence')}</h1>
          <p className="mx-auto mt-1 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300">
            {(() => {
              try {
                const focus = new URLSearchParams(window.location.search).get('focus') || ''
                if (focus && !expandAllEvidenceCategories) return tx('documents_focusedSubtitle')
              } catch { /* ignore */ }
              return tx('documents_subtitle')
            })()}
          </p>
        </div>
        <div className="mb-4 rounded-2xl border border-slate-200/90 bg-white p-3 shadow-card dark:border-slate-700 dark:bg-slate-900/80 sm:p-4 md:p-6">
          {renderStepContent('evidence')}
        </div>
        <div className="mt-auto flex shrink-0 flex-col items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-700">
          {docsSent ? (
            <p className="flex items-center justify-center gap-1.5 text-sm font-medium text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" aria-hidden /> {tx('documents_sentToast')}
            </p>
          ) : null}
          <button
            type="button"
            onClick={handleSendDocuments}
            disabled={docsSent}
            className="inline-flex min-h-11 w-full max-w-md items-center justify-center gap-1.5 rounded-lg bg-brand-700 px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {docsSent ? (
              <>{tx('documents_sent')} <Check className="h-4 w-4" aria-hidden /></>
            ) : (
              <>{tx('documents_done')} <ChevronRight className="h-4 w-4" aria-hidden /></>
            )}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={`mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-[1600px] flex-col overflow-visible px-0 pb-[calc(6.75rem+env(safe-area-inset-bottom))] sm:px-4 sm:pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:min-h-[calc(100dvh-7.5rem)] md:overflow-visible md:px-8 md:py-3 ${isFirstStep ? 'py-1' : 'py-1.5 sm:py-2'}`}>
      {generatingReport && createPortal(
        <ReportGeneratingOverlay
          title={tx('generatingTitle')}
          subtitle={tx('generatingSubtitle')}
          steps={[
            tx('generatingStep_analyzing'),
            tx('generatingStep_liability'),
            tx('generatingStep_value'),
            tx('generatingStep_evidence'),
            tx('generatingStep_finalizing'),
          ]}
        />,
        document.body
      )}
      {/* Sticky so the step title and progress bar stay pinned to the top of the
          intake scroll area as the claimant scrolls a long step. top-0 is
          relative to <main> (the scroll container on intake routes), which sits
          just below the site nav, so there is no overlap with the nav.
          Full-bleed + border/shadow so scrolled step content does not show
          through the sides of an inset rounded bar (CP-568). */}
      <div className="sticky top-0 z-30 mb-1 shrink-0 border-b border-slate-200/90 bg-white/95 px-4 pt-2 pb-1.5 shadow-[0_4px_12px_rgba(15,23,42,0.06)] backdrop-blur-md sm:px-0 dark:border-slate-800 dark:bg-slate-950/95" aria-busy={loading}>
        <p className={`mb-0.5 text-center text-[11px] font-semibold uppercase tracking-[0.08em] text-brand-700 dark:text-brand-300 md:text-sm ${isFirstStep ? 'hidden sm:block' : 'hidden'}`}>
          {t('intake.timePromise')}
        </p>
        <h1 className={`text-center font-display font-bold leading-tight text-slate-900 dark:text-slate-50 ${isFirstStep ? 'text-lg sm:text-xl md:text-2xl' : 'text-base sm:text-lg'}`}>
          {isFirstStep ? t('intake.startHeadline') : stepTitles[currentStep] || visibleSteps[currentStepIndex]?.title}
        </h1>
        {isFirstStep && (
          <p className="mx-auto mt-0.5 hidden max-w-2xl text-center text-xs leading-5 text-slate-600 dark:text-slate-300 sm:block sm:text-sm sm:leading-6 md:text-base md:leading-6">
            {t('intake.startHelper')}
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums sm:text-sm">
          {/* Position, then what this step is about. A percentage is a worse
              answer to "how much is left?" than the step count next to it, and
              naming the step is the only place the claimant is told what they
              are being asked about on the opening screen. */}
          <span className="flex items-center gap-2 ml-2 sm:ml-3">
            <span className="font-semibold text-brand-700 dark:text-brand-300">
              {t('intake.step')} {currentStepIndex + 1} {t('intake.of')} {visibleSteps.length}
            </span>
            {/* Only on the opening screen, where the heading below is the
                marketing headline and nothing else says what is being asked.
                Every later step puts its own name in that heading, so repeating
                it here would print it twice. Dropped on narrow screens either
                way, where it loses the fight for room with the time estimate. */}
            {isFirstStep && (
              <>
                <span className="hidden text-slate-300 sm:inline dark:text-slate-600">·</span>
                <span className="hidden truncate sm:inline">{stepTitles[currentStep] || visibleSteps[currentStepIndex]?.title}</span>
              </>
            )}
          </span>
          {/* No time estimate here. The header used to count down from a budget
              of 60 seconds for the whole assessment, which the step list has
              long since outgrown - it promised a minute to someone about to
              answer fifteen steps. "Step N of M" on the left is the honest
              version of the same reassurance. */}
          <span className="flex min-w-0 items-center gap-2.5 mr-2 sm:mr-3">
            <button
              type="button"
              onClick={() => setShowResetConfirm(true)}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-slate-500 transition-colors hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              {tx('draft_startOver')}
              <RotateCw className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        </div>
        <div
          className="mt-2"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progressPercent)}
          aria-label={tx('progress_ariaLabel')}
        >
          <div className="cc-progress">
            <div
              className="cc-progress-bar motion-reduce:transition-none"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>
        <p className="sr-only">{Math.round(progressPercent)} {tx('progress_percentComplete')}</p>
        {/* Step 1 shows the deadline in its own card; later steps repeat it only when it is close. */}
        {hasFilingDeadline && !isFirstStep && (solPreview?.status === 'critical' || solPreview?.status === 'expired') && (
          <div className="mt-2 flex justify-center">
            <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center text-xs leading-5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${filingDeadlineDotTone}`} aria-hidden />
              <span className="font-semibold text-slate-700 dark:text-slate-200">{tx('sol_estimatedFilingDeadline')}:</span>
              <span className="font-semibold text-slate-900 dark:text-slate-50">{filingDeadlineLong}</span>
              {filingDaysRemaining != null && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden>·</span>
                  <span className={`font-semibold ${
                    solPreview?.status === 'critical' || solPreview?.status === 'expired'
                      ? 'text-red-600'
                      : solPreview?.status === 'warning'
                        ? 'text-amber-600'
                        : 'text-emerald-600'
                  }`}>
                    {tx(filingDaysRemaining === 1 ? 'sol_dayRemainingShort' : 'sol_daysRemainingShort').replace('{days}', String(filingDaysRemaining))}
                  </span>
                </>
              )}
              <span className="text-slate-300 dark:text-slate-600" aria-hidden>·</span>
              <span className="text-slate-600 dark:text-slate-300">{tx('sol_basedOnAnswers')}</span>
              <span className="font-medium text-slate-600 dark:text-slate-300">{tx('sol_notLegalAdvice')}</span>
              {showExactDatePrompt && (
                <button
                  type="button"
                  onClick={promptForExactDate}
                  className="font-semibold text-blue-600 underline underline-offset-2 hover:text-blue-700"
                >
                  {tx('sol_enterExactDate')}
                </button>
              )}
            </p>
          </div>
        )}
        {hasFilingDeadline && !isFirstStep && (solPreview?.status === 'critical' || solPreview?.status === 'expired') && (
          <LegalVerificationNotice
            verification={solPreview?.authority?.verification}
            audience="plaintiff"
            message={tx('sol_legalVerification')}
            compact
            className="mx-auto mt-1.5 w-fit"
          />
        )}
      </div>

      {draftRestored && (
        <div className="mx-4 mb-1 flex shrink-0 items-center justify-between gap-3 rounded-xl border border-sky-100 bg-sky-50 px-3 py-1.5 text-xs leading-5 text-sky-900 sm:mx-0 sm:px-4 sm:py-2 sm:text-sm">
          <span><span className="font-semibold">{tx('draft_welcomeBack')}</span> {tx('draft_savedProgress')}</span>
          <button type="button" onClick={() => setDraftRestored(false)} aria-label={tx('draft_dismiss')} className="shrink-0 rounded-full p-0.5 text-sky-700 hover:text-sky-900">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      {showReassurance && !evidenceFit && Object.keys(errors).length === 0 && (
        <div
          className={`mx-4 mb-1 shrink-0 rounded-xl border border-brand-100 bg-brand-50 text-brand-900 sm:mx-0 ${
            evidenceFit ? 'px-3 py-1.5 text-xs leading-snug' : 'px-3 py-1.5 text-xs leading-5 sm:px-4 sm:py-2 sm:text-sm sm:leading-6'
          }`}
        >
          {isFirstStep ? t('intake.skipReassurance') : t('intake.answerReassurance')}
        </div>
      )}

      {showSavedAnswerHint && Object.keys(errors).length === 0 && (
        <div className="mx-4 mb-1 shrink-0 rounded-lg border border-emerald-100 bg-emerald-50 px-3 py-1 text-xs leading-5 text-emerald-900 sm:mx-0 sm:px-4 sm:text-sm">
          <span className="inline-flex items-center gap-1 font-semibold"><Check className="h-3.5 w-3.5" aria-hidden /> {tx('savedAnswer_title')}</span> {tx('savedAnswer_hint')}
        </div>
      )}

      {/* Step 1: reserve the hint's space so returning to an answered first step doesn't shift the layout. */}
      {isFirstStep && Object.keys(errors).length === 0 && (
        <div
          aria-hidden={!isRevisitingAnsweredStep}
          className={`mx-4 mb-1 shrink-0 rounded-lg border px-3 py-1 text-xs leading-5 sm:mx-0 sm:px-4 sm:text-sm ${
            isRevisitingAnsweredStep ? 'border-emerald-100 bg-emerald-50 text-emerald-900' : 'invisible border-transparent'
          }`}
        >
          <span className="inline-flex items-center gap-1 font-semibold"><Check className="h-3.5 w-3.5" aria-hidden /> {tx('savedAnswer_title')}</span> {tx('savedAnswer_hint')}
        </div>
      )}

      {Object.keys(errors).length > 0 && (
        <div
          ref={errorSummaryRef}
          role="alert"
          aria-live="assertive"
          className="mx-4 mb-1 flex shrink-0 items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium leading-snug text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300 sm:mx-0"
        >
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{Object.values(errors).filter(Boolean).join(' · ')}</span>
        </div>
      )}

      <div
        className={`mx-4 mb-1 flex flex-col overflow-visible rounded-xl border border-slate-200/90 bg-white shadow-card transition-shadow hover:shadow-card-hover dark:border-slate-700 dark:bg-slate-900/80 motion-reduce:hover:shadow-card sm:mx-0 sm:rounded-2xl md:overflow-visible md:rounded-3xl ${denseStepFit ? 'px-0 py-2.5 sm:p-2.5 md:p-4' : casePostureFit ? 'px-0 py-3 sm:p-4 md:p-5' : 'px-0 py-3 sm:p-4 md:p-6'} ${isFirstStep ? 'py-2 sm:py-2.5 md:py-3' : ''} ${denseStepFit ? 'text-sm md:text-base' : 'text-base'} ${
          denseStepFit
            ? "[&_button]:min-h-9 [&_button]:py-2 [&_button]:text-xs [&_button]:leading-tight md:[&_button]:min-h-10 md:[&_button]:text-sm [&_input:not([type='checkbox'])]:min-h-10 [&_input:not([type='checkbox'])]:text-sm [&_select]:min-h-10 [&_select]:text-sm [&_p.text-lg]:text-sm [&_p.text-sm]:text-xs [&_span.text-sm]:text-xs [&_textarea]:min-h-[3rem] [&_textarea]:py-2 [&_textarea]:text-sm"
            : casePostureFit
              ? "[&_button]:min-h-10 [&_button]:py-2 [&_button]:text-sm [&_button]:leading-snug md:[&_button]:min-h-11 [&_input:not([type='checkbox'])]:min-h-11 [&_input:not([type='checkbox'])]:text-base [&_label]:text-sm [&_p.text-sm]:text-[15px] [&_p.text-xs]:text-[13px] [&_select]:min-h-11 [&_select]:text-base [&_textarea]:min-h-[3.5rem] [&_textarea]:py-2 [&_textarea]:text-sm"
              : "[&_input:not([type='checkbox'])]:min-h-11 [&_input:not([type='checkbox'])]:text-base [&_select]:min-h-11 [&_select]:text-base [&_textarea]:min-h-[4.75rem] [&_textarea]:py-2 [&_textarea]:text-base [&_textarea]:leading-snug"
        } min-h-0`}
      >
        <div ref={stepScrollRef} className="px-4 pb-2 sm:px-2 sm:pb-0">
          {renderStep()}
        </div>
      </div>

      <p className={`mb-1 hidden shrink-0 text-center text-xs leading-relaxed text-slate-500 dark:text-slate-400 sm:block md:text-sm`}>
        {t('intake.privacyNote')}
      </p>

      {/* Mobile: a fixed bottom bar so Back/Next stay reachable no matter how tall
          the step grows (e.g. expanding "Additional information"). `sticky` on a
          last child collapsed to the end of the scrolled content and vanished.
          sm+: back to an in-flow card below the step. */}
      <div ref={navBarRef} className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200/90 bg-white/95 px-4 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(15,23,42,0.10)] backdrop-blur transition-transform duration-150 ease-out dark:border-slate-700 dark:bg-slate-950/95 sm:static sm:inset-auto sm:z-20 sm:mx-0 sm:shrink-0 sm:transform-none sm:rounded-2xl sm:border sm:px-1.5 sm:py-1.5 sm:shadow-lg sm:shadow-slate-200/70 md:rounded-3xl">
      <div className="flex flex-row items-stretch gap-2 sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={() => {
            setErrors({})
            if (currentStepIndex === 0) {
              if (subtypePanelOpen) {
                setSubtypePanelOpen(false)
                updateForm({ injuryType: '', claimType: '', incidentSubtype: '', otherInjuryDescription: '', branch: {} })
              } else {
                navigate('/')
              }
              return
            }
            if (returnToReviewFromStep === currentStep) {
              setReturnToReviewFromStep(null)
              setCurrentStep('consent')
              return
            }
            setCurrentStep(visibleSteps[currentStepIndex - 1].key)
          }}
          className={`${currentStepIndex === 0 && !subtypePanelOpen ? 'hidden' : 'inline-flex'} min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 sm:px-5`}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden /> {t('common.back')}
        </button>
        {currentStep === 'consent' ? (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="min-h-11 flex-1 rounded-xl bg-accent-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-700 disabled:opacity-50 sm:ml-auto sm:flex-none sm:px-6"
          >
            {loading ? t('intake.submitting') : tx('cta_generateReport')}
          </button>
        ) : currentStep === 'evidence' || currentStep === 'case_details' ? (
          <div className="flex flex-1 items-center justify-end gap-3 sm:ml-auto sm:flex-none">
            <button
              type="button"
              onClick={validateAndNext}
              className="!min-h-0 text-sm font-semibold text-slate-500 underline-offset-2 transition-colors hover:text-slate-700 hover:underline dark:text-slate-400 dark:hover:text-slate-200"
            >
              {currentStep === 'case_details' ? tx('caseDetails_skip') : tx('evidence_skipForNow')}
            </button>
            <button
              type="button"
              onClick={validateAndNext}
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-accent-600 px-6 py-2.5 text-sm font-bold text-white shadow-md transition-all hover:bg-accent-700 hover:shadow-lg sm:min-h-11 sm:rounded-xl sm:px-6"
            >
              {t('common.next')} <ChevronRight className="h-4 w-4 ml-1" aria-hidden />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={validateAndNext}
            disabled={contactCheckPending}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-accent-600 px-6 py-2.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-accent-700 disabled:opacity-70 sm:ml-auto sm:flex-none"
          >
            {contactCheckPending ? tx('dupContact_checking') : currentStep === 'injury_severity' ? tx('cta_continueReview') : t('common.next')} <ChevronRight className="h-4 w-4 ml-1" aria-hidden />
          </button>
        )}
      </div>
      </div>

      {contactDuplicate && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dup-contact-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700"><AlertTriangle className="h-5 w-5" aria-hidden /></span>
              <div>
                <h2 id="dup-contact-title" className="text-base font-semibold text-slate-900 dark:text-slate-50">{tx('dupContact_title')}</h2>
                <ul className="mt-1.5 space-y-1 text-sm text-slate-700 dark:text-slate-300">
                  {contactDuplicate.email?.exists && <li>{tx('dupContact_email')}</li>}
                  {contactDuplicate.phone?.exists && !contactDuplicate.phone.sameAccountAsEmail && <li>{tx('dupContact_phone')}</li>}
                </ul>
                <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">{tx('dupContact_body')}</p>
              </div>
            </div>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={() => {
                  const email = formData.contact.email.trim().toLowerCase()
                  confirmedIntakeContactRef.current = `${email}|${formData.contact.phone.replace(/\D/g, '').slice(-10)}`
                  setContactDuplicate(null)
                  validateAndNextRef.current()
                }}
                className="inline-flex min-h-10 flex-1 items-center justify-center rounded-lg bg-accent-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-700"
              >
                {tx('dupContact_continue')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setContactDuplicate(null)
                  window.setTimeout(() => document.getElementById('contact-email')?.focus(), 50)
                }}
                className="inline-flex min-h-10 flex-1 items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                {tx('dupContact_change')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {showResetConfirm && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-confirm-title"
          onClick={() => setShowResetConfirm(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="reset-confirm-title" className="text-base font-semibold text-slate-900 dark:text-slate-50">
              {tx('reset_confirmTitle')}
            </h2>
            <p className="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {tx('reset_confirmBody')}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                {tx('reset_cancel')}
              </button>
              <button
                type="button"
                onClick={discardDraftAndRestart}
                className="inline-flex min-h-10 items-center justify-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-red-700"
              >
                {tx('reset_confirmCta')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
