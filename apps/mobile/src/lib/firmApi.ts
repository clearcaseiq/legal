import { api } from './api'

/** Firm workspace endpoints (/v1/firm-dashboard), mirroring app/src/lib/api.ts. */

export type FirmCaseAssignment = {
  id?: string
  role: string
  name: string | null
  assignedAttorneyId?: string | null
  assignedUserId?: string | null
}

export type FirmCaseRow = {
  assessmentId: string
  leadId: string | null
  clientName: string | null
  claimType: string | null
  venueCounty?: string | null
  venueState?: string | null
  leadStatus: string
  updatedAt?: string | null
  primaryAttorney?: { id: string; name: string } | null
  assignments: FirmCaseAssignment[]
  openTaskCount: number
  unassigned: boolean
  officeId?: string | null
  canOpen?: boolean
}

export type FirmMemberRow = {
  id: string
  role: string
  title?: string | null
  phone?: string | null
  status?: string | null
  permissions?: unknown
  office?: { id: string; name: string } | null
  user?: { id: string; email: string; firstName?: string; lastName?: string; phone?: string | null }
  attorney?: { id: string; name: string; email?: string | null } | null
  [key: string]: unknown
}

export type FirmAttorneyRow = {
  id: string
  name: string
  email: string | null
  isVerified: boolean
  isActive?: boolean
  responseTimeHours: number
  averageRating: number
  totalReviews: number
  verifiedReviewCount: number
  subscriptionTier: string | null
  specialties: string[]
  jurisdictions: Array<{ state: string; counties?: string[] }>
  dashboard: { totalLeadsReceived: number; totalLeadsAccepted: number; feesCollectedFromPayments: number; totalPlatformSpend: number } | null
  [key: string]: unknown
}

export type FirmOffice = { id: string; name: string; city?: string | null; state?: string | null; address?: string | null; phone?: string | null; capacity?: number | null }

export type FirmTeam = {
  id: string
  name: string
  teamType: string
  office?: { id: string; name: string } | null
  members: Array<{ id: string; firmMemberId?: string; teamRole?: string; role: string; name?: string; email?: string }>
}

export type FirmDashboardData = {
  firm: {
    id: string
    name: string
    address?: string | null
    city?: string | null
    state?: string | null
    zip?: string | null
    website?: string | null
    phone?: string | null
    primaryEmail?: string | null
    logoUrl?: string | null
  }
  metrics: {
    attorneyCount: number
    totalLeadsReceived: number
    totalLeadsAccepted: number
    feesCollectedFromPayments?: number
    totalPlatformSpend?: number
    avgAttorneyRating: number
    totalReviews: number
    verifiedReviewCount: number
    activeCases?: number
    acceptedCases?: number
    retainedCases?: number
    operationsQueueCount?: number
    firmROI?: number | null
  }
  workspace?: {
    currentRole: string
    currentMemberId?: string | null
    permissions: string[]
    roleCapabilities: Record<string, string[]>
    assignmentRoles: string[]
    multiAssigneeRoles?: string[]
    subscription: { planName: string; includedSeats: number; seatMix: Record<string, number> }
  }
  offices?: FirmOffice[]
  teams?: FirmTeam[]
  members?: FirmMemberRow[]
  operationsQueue?: Array<{
    id: string
    assessmentId: string
    title: string
    taskType: string
    assignedRole?: string | null
    assignedTo?: string | null
    priority: string
    dueDate?: string | null
    caseType: string
    venueCounty?: string | null
    leadStatus: string
  }>
  cases?: FirmCaseRow[]
  attorneys: FirmAttorneyRow[]
}

export async function getFirmDashboard(): Promise<FirmDashboardData> {
  const { data } = await api.get('/v1/firm-dashboard')
  return data
}

export type FirmAccess = {
  firm: { id: string; role: string; name?: string | null } | null
  permissions: string[]
  actions: Record<string, boolean>
}

/** The signed-in user's firm role and permissions as the server resolves them. */
export async function getFirmAccess(): Promise<FirmAccess | null> {
  try {
    const { data } = await api.get('/v1/attorney-dashboard/access')
    return data ?? null
  } catch {
    return null
  }
}

// ---- Caseload, new leads, case detail --------------------------------------------

export type FirmCaseloadData = {
  teams: Array<{ teamId: string; name: string; teamType: string; memberCount: number; activeCaseCount: number }>
  offices: Array<{ officeId: string; name: string; capacity: number | null; assignedCases: number; utilization: number | null }>
}

export async function getFirmTeamCaseload(): Promise<FirmCaseloadData> {
  const { data } = await api.get('/v1/firm-dashboard/teams/caseload')
  return data
}

export type FirmNewLead = {
  assessmentId: string
  leadId: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  referenceCode: string | null
  caseName: string | null
  createdAt: string | null
  routedAt: string | null
  status: 'new' | 'expired'
  waveNumber: number
  attorneys: Array<{ id: string; name: string }>
}

export type FirmNewLeadPermissions = { canReview: boolean; canAccept: boolean; canDecline: boolean }

export async function getFirmNewLeads(): Promise<{ active: FirmNewLead[]; expired: FirmNewLead[]; permissions?: FirmNewLeadPermissions }> {
  const { data } = await api.get('/v1/firm-dashboard/new-leads')
  return data
}

export type CaseSummary = {
  severity: { label: string; score: number }
  estimatedValue: { low: number; expected: number; high: number }
  liability: { grade: string; score: number }
  caseStrength: number
  sol: { daysRemaining: number | null; expiresAt: string | null; status: string }
  documentation: { score: number; grade: string }
} | null

export type FirmNewLeadDetail = {
  assessmentId: string
  referenceCode: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  caseName: string | null
  createdAt: string | null
  incident: { date: string | null; narrative: string | null }
  summary: CaseSummary
  known: Array<{ key: string; label: string; value: string; detail?: string }>
  gaps: Array<{ key: string; label: string; severity: number }>
  evidenceCounts: Record<string, number>
  offers: Array<{
    id: string
    status: string
    attorney: { id: string; name: string } | null
    waveNumber: number
    routedAt: string | null
    respondedAt: string | null
    requestedInfoNotes: string | null
  }>
}

export async function getFirmNewLeadDetail(assessmentId: string): Promise<FirmNewLeadDetail> {
  const { data } = await api.get(`/v1/firm-dashboard/new-leads/${encodeURIComponent(assessmentId)}`)
  return data
}

export type FirmCaseDetail = {
  assessmentId: string
  leadId: string | null
  referenceCode: string | null
  claimType: string
  venueState: string
  venueCounty: string | null
  leadStatus: string
  updatedAt: string | null
  client: { name: string | null; email: string | null; phone: string | null }
  primaryAttorney: { id: string; name: string } | null
  assignments: Array<{ role: string; name: string | null }>
  incident: { date: string | null; narrative: string | null }
  summary: CaseSummary
  gaps: Array<{ key: string; label: string; severity: number }>
  evidenceCounts: Record<string, number>
  openTasks: Array<{ id: string; title: string; priority: string | null; dueDate: string | null; assignedRole: string | null }>
}

export async function getFirmCaseDetail(assessmentId: string): Promise<FirmCaseDetail> {
  const { data } = await api.get(`/v1/firm-dashboard/cases/${encodeURIComponent(assessmentId)}`)
  return data
}

export type FirmRoutingLearningAttorney = {
  attorneyId: string
  name: string
  claimTypes: Array<{ claimType: string; weight: number; blocked: boolean }>
  counties: Array<{ state: string; county: string; weight: number; blocked: boolean }>
  minValue: number | null
  pausedUntil: string | null
  weakLiability: number
  resetAt: string | null
  declinesConsidered: number
}

export async function getFirmRoutingLearning(): Promise<{ windowDays: number; attorneys: FirmRoutingLearningAttorney[] }> {
  const { data } = await api.get('/v1/firm-dashboard/routing-learning')
  return data
}

export async function resetFirmRoutingLearning(attorneyId: string): Promise<void> {
  await api.post(`/v1/firm-dashboard/routing-learning/${encodeURIComponent(attorneyId)}/reset`)
}

/** Staff decide for the attorney the lead was routed to; the fee is charged to that attorney. */
export async function decideLeadOnBehalf(
  leadId: string,
  decision: 'accept' | 'reject',
  opts: { onBehalfOfAttorneyId?: string; notes?: string; declineReason?: string }
): Promise<void> {
  await api.post(`/v1/attorney-dashboard/leads/${leadId}/decision`, {
    decision,
    notes: opts.notes,
    declineReason: opts.declineReason,
    onBehalfOfAttorneyId: opts.onBehalfOfAttorneyId,
  })
}

export async function createRoutingFeeSessionOnBehalf(payload: {
  leadId: string
  onBehalfOfAttorneyId?: string
  successUrl: string
  cancelUrl: string
}): Promise<{ status?: string; amount?: number; checkoutUrl?: string }> {
  const { data } = await api.post('/v1/payments/platform/routing-fee-session', payload)
  return data
}

// ---- Case team & offices ----------------------------------------------------------

export async function assignFirmCase(assessmentId: string, payload: { role: string; assignedUserId?: string; assignedAttorneyId?: string }): Promise<void> {
  await api.post(`/v1/firm-dashboard/cases/${assessmentId}/assignments`, payload)
}

export async function removeFirmCaseAssignment(assessmentId: string, assignmentId: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/cases/${assessmentId}/assignments/${assignmentId}`)
}

export async function setCaseOffice(assessmentId: string, officeId: string | null): Promise<void> {
  await api.patch(`/v1/firm-dashboard/cases/${assessmentId}/office`, { officeId })
}

// ---- Team & roles -----------------------------------------------------------------

export type AttorneyCoverage = Array<{ state: string; counties?: string[] }>

export async function addFirmAttorney(payload: {
  email: string
  firstName?: string
  middleName?: string
  lastName?: string
  specialties?: string[]
  venues?: string[]
  jurisdictions?: AttorneyCoverage
  officeId?: string
}): Promise<{ emailSent?: boolean }> {
  const { data } = await api.post('/v1/firm-dashboard/attorneys', payload)
  return data
}

export async function updateFirmAttorney(
  attorneyId: string,
  payload: { firstName?: string; middleName?: string; lastName?: string; specialties?: string[]; venues?: string[]; jurisdictions?: AttorneyCoverage }
): Promise<void> {
  await api.put(`/v1/firm-dashboard/attorneys/${attorneyId}`, payload)
}

export async function addFirmMember(payload: { email: string; firstName?: string; lastName?: string; role: string; title?: string; officeId?: string }): Promise<{ emailSent?: boolean }> {
  const { data } = await api.post('/v1/firm-dashboard/members', payload)
  return data
}

export async function updateFirmMember(
  memberId: string,
  payload: {
    officeId?: string | null
    role?: string
    title?: string | null
    permissions?: { grant: string[]; revoke: string[] } | null
    status?: string
    firstName?: string
    lastName?: string
    phone?: string | null
  }
): Promise<void> {
  await api.patch(`/v1/firm-dashboard/members/${memberId}`, payload)
}

export async function removeFirmMember(memberId: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/members/${memberId}`)
}

export async function resendFirmMemberInvite(memberId: string): Promise<{ emailSent: boolean }> {
  const { data } = await api.post(`/v1/firm-dashboard/members/${memberId}/resend-invite`, {})
  return data
}

export type FirmOfficePayload = { name: string; city?: string; state?: string; address?: string; phone?: string; capacity?: number }

export async function addFirmOffice(payload: FirmOfficePayload): Promise<void> {
  await api.post('/v1/firm-dashboard/offices', payload)
}

export async function updateFirmOffice(officeId: string, payload: Partial<FirmOfficePayload>): Promise<void> {
  await api.patch(`/v1/firm-dashboard/offices/${officeId}`, payload)
}

export async function removeFirmOffice(officeId: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/offices/${officeId}`)
}

export type FirmTeamPayload = { name: string; teamType?: string; officeId?: string | null }

export async function addFirmTeam(payload: FirmTeamPayload): Promise<void> {
  await api.post('/v1/firm-dashboard/teams', payload)
}

export async function updateFirmTeam(teamId: string, payload: Partial<FirmTeamPayload>): Promise<void> {
  await api.patch(`/v1/firm-dashboard/teams/${teamId}`, payload)
}

export async function removeFirmTeam(teamId: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/teams/${teamId}`)
}

export async function addFirmTeamMember(teamId: string, payload: { firmMemberId: string; role?: 'lead' | 'member' }): Promise<void> {
  await api.post(`/v1/firm-dashboard/teams/${teamId}/members`, payload)
}

export async function removeFirmTeamMember(teamId: string, firmMemberId: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/teams/${teamId}/members/${firmMemberId}`)
}

export async function updateFirmRolePermissions(role: string, permissions: string[]): Promise<void> {
  await api.patch(`/v1/firm-dashboard/roles/${role}/permissions`, { permissions })
}

// ---- Firm settings ---------------------------------------------------------------

export type FirmProfilePayload = {
  name?: string
  primaryEmail?: string | null
  phone?: string | null
  website?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
}

export async function updateFirm(payload: FirmProfilePayload): Promise<void> {
  await api.put('/v1/firm-dashboard', payload)
}

export type WelcomePacketContents = { retainer: boolean; hipaa: boolean; templateIds: string[] }

export type FirmIntakeSettings = {
  autoSendRetainerOnAcquire: boolean
  autoSendWelcomePacketOnAcquire: boolean
  autoSendOnboardingOnImport: boolean
  welcomePacket: WelcomePacketContents
  defaultContingencyPercent?: number | null
}

export async function getFirmIntakeSettings(): Promise<FirmIntakeSettings> {
  const { data } = await api.get('/v1/firm-dashboard/intake-settings')
  return data
}

export async function updateFirmIntakeSettings(payload: Partial<FirmIntakeSettings>): Promise<FirmIntakeSettings> {
  const { data } = await api.put('/v1/firm-dashboard/intake-settings', payload)
  return data
}

type UploadFile = { uri: string; name: string; mimeType?: string | null }

export async function uploadFirmLogo(file: UploadFile): Promise<{ logoUrl: string }> {
  const form = new FormData()
  form.append('logo', { uri: file.uri, name: file.name, type: file.mimeType || 'image/png' } as any)
  const { data } = await api.post('/v1/firm-dashboard/logo', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  return data
}

export async function removeFirmLogo(): Promise<void> {
  await api.delete('/v1/firm-dashboard/logo')
}

// ---- Firm templates --------------------------------------------------------------

export type LetterUse = 'provider_lor' | 'carrier_lor' | 'provider_lop'

export type FirmTemplate = {
  id: string
  name: string
  category: string
  description: string | null
  body: string | null
  hasFile: boolean
  fileName: string | null
  fileMime: string | null
  fileSize: number | null
  isPdf: boolean
  documentType?: string | null
  letterUse?: LetterUse | null
  letterDefault?: boolean
  signatureFields?: Array<{ id: string; type: string; signer: string; page: number }>
  isActive: boolean
  sortOrder: number
  updatedAt: string
  createdAt: string
}

export type FirmTemplateRecipient = { leadId: string; name: string; email: string; claimType: string | null; attorneyId: string | null }

export type FirmTemplatesResponse = {
  canManage: boolean
  categories: Array<{ key: string; label: string }>
  providers: Array<{ id: string; label: string; configured: boolean; hipaaCapable: boolean; notes?: string }>
  recipients: FirmTemplateRecipient[]
  templates: FirmTemplate[]
}

export type FirmTemplateInput = {
  name: string
  category: string
  description?: string | null
  body?: string | null
  isActive?: boolean
  documentType?: string | null
  letterUse?: LetterUse | null
  letterDefault?: boolean
  /** Save even though the body has merge fields that would be sent as blanks. */
  allowUnknownTokens?: boolean
}

export type TemplateTokenDef = { key: string; label: string; group: string; sample: string }
/** Merge fields by scope key `${documentType}|${letterUse}`, empty string for none. */
export type TemplateTokenCatalog = Record<string, { tokens: TemplateTokenDef[]; aliases: string[] }>

let tokenCatalogRequest: Promise<TemplateTokenCatalog> | null = null

export function getTemplateTokenCatalog(): Promise<TemplateTokenCatalog> {
  tokenCatalogRequest ??= api
    .get('/v1/firm-dashboard/templates/token-catalog')
    .then(({ data }) => data.scopes as TemplateTokenCatalog)
    .catch((error) => {
      tokenCatalogRequest = null
      throw error
    })
  return tokenCatalogRequest
}

export type TemplatePreviewCase = { leadId: string; name: string; claimType: string | null }

/** The firm's most recent cases, or those whose client name or email matches `q`. */
export async function getTemplatePreviewCases(q?: string): Promise<TemplatePreviewCase[]> {
  const { data } = await api.get('/v1/firm-dashboard/templates/preview-cases', { params: q ? { q } : undefined })
  return data.cases
}

/** What each merge field would be filled with on a case, keyed by normalized field name. */
export async function getTemplateCaseValues(params: { leadId: string; documentType?: string | null; letterUse?: string | null }): Promise<Record<string, string>> {
  const { data } = await api.get('/v1/firm-dashboard/templates/case-values', {
    params: { leadId: params.leadId, documentType: params.documentType || undefined, letterUse: params.letterUse || undefined },
  })
  return data.values
}

/** An attached Word file's text as it is read when sent, merge fields unfilled. */
export async function getFirmTemplateWordText(id: string): Promise<string> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/word-text`)
  return data.text
}

export type FirmTemplateVersion = {
  id: string
  version: number
  /** Signature requests sent while this was the current version. */
  sentCount: number
  summary: string
  createdByName: string | null
  createdAt: string
  name: string
  body: string | null
  fileName: string | null
  signatureFieldCount: number
}

export async function getFirmTemplateVersions(id: string): Promise<FirmTemplateVersion[]> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/versions`)
  return data.versions
}

export async function restoreFirmTemplateVersion(id: string, versionId: string): Promise<FirmTemplate> {
  const { data } = await api.post(`/v1/firm-dashboard/templates/${id}/versions/${versionId}/restore`)
  return data
}

export async function getFirmTemplates(): Promise<FirmTemplatesResponse> {
  const { data } = await api.get('/v1/firm-dashboard/templates')
  return data
}

export async function createFirmTemplate(payload: FirmTemplateInput): Promise<FirmTemplate> {
  const { data } = await api.post('/v1/firm-dashboard/templates', payload)
  return data
}

export async function updateFirmTemplate(id: string, payload: Partial<FirmTemplateInput>): Promise<FirmTemplate> {
  const { data } = await api.patch(`/v1/firm-dashboard/templates/${id}`, payload)
  return data
}

export async function uploadFirmTemplateFile(id: string, file: UploadFile): Promise<FirmTemplate> {
  const form = new FormData()
  form.append('file', { uri: file.uri, name: file.name, type: file.mimeType || 'application/pdf' } as any)
  const { data } = await api.post(`/v1/firm-dashboard/templates/${id}/file`, form, { headers: { 'Content-Type': 'multipart/form-data' } })
  return data
}

export async function removeFirmTemplateFile(id: string): Promise<FirmTemplate> {
  const { data } = await api.delete(`/v1/firm-dashboard/templates/${id}/file`)
  return data
}

export async function deleteFirmTemplate(id: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/templates/${id}`)
}

export async function seedRecommendedFirmTemplates(): Promise<{ added: number; templates: FirmTemplate[] }> {
  const { data } = await api.post('/v1/firm-dashboard/templates/seed-recommended')
  return data
}

export async function sendFirmTemplateForSignature(
  id: string,
  payload: { leadId: string; signerName: string; signerEmail: string; title?: string; provider?: string }
): Promise<void> {
  await api.post(`/v1/firm-dashboard/templates/${id}/send`, payload)
}

/** Template body with merge tokens filled from a case. */
export async function previewFirmTemplate(id: string, leadId: string): Promise<{ body: string }> {
  const { data } = await api.get(`/v1/firm-dashboard/templates/${id}/preview`, { params: { leadId } })
  return data
}

// ---- Demand letter templates --------------------------------------------------------

export type DemandStyleConfig = {
  letterhead: 'clearcaseiq' | 'firm'
  subtitle: string | null
  confidentiality: boolean
  tone: 'measured' | 'firm' | 'assertive'
  responseDays: number
  sections: Array<{ key: string; heading: string; include: boolean }>
  openingText: string | null
  closingText: string | null
  houseStyle: string | null
}

export type DemandStyle = {
  id: string
  name: string
  isDefault: boolean
  config: DemandStyleConfig
  updatedByName: string | null
  updatedAt: string
}

export type DemandStylesResponse = {
  canManage: boolean
  styles: DemandStyle[]
  defaults: DemandStyleConfig
  sectionTitles: Record<string, string>
  optionalSections: string[]
  shownWhenClaimed: string[]
  mergeTokens: string[]
  letterhead: { name: string | null; address: string | null; phone: string | null }
}

export async function getFirmDemandStyles(): Promise<DemandStylesResponse> {
  const { data } = await api.get('/v1/firm-dashboard/demand-styles')
  return data
}

export async function createFirmDemandStyle(body: { name: string; config?: DemandStyleConfig; isDefault?: boolean }): Promise<void> {
  await api.post('/v1/firm-dashboard/demand-styles', body)
}

export async function updateFirmDemandStyle(id: string, body: { name?: string; config?: DemandStyleConfig; isDefault?: boolean }): Promise<void> {
  await api.patch(`/v1/firm-dashboard/demand-styles/${id}`, body)
}

export async function deleteFirmDemandStyle(id: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/demand-styles/${id}`)
}

// ---- Workflows ------------------------------------------------------------------------

export type WorkflowStepType = 'task' | 'milestone' | 'checkpoint' | 'deadline' | 'document' | 'ai_milestone'

export type FirmWorkflowStep = {
  id?: string
  title: string
  description: string | null
  stepType: WorkflowStepType
  aiSignal: string | null
  assigneeRole: string | null
  assigneeFirmMemberId: string | null
  assigneeName?: string | null
  dueOffsetDays: number | null
  required: boolean
  templateId: string | null
  templateName?: string | null
  conditionField: string | null
  conditionOp: string | null
  conditionValue: string | null
}

export type FirmWorkflowStage = { id?: string; name: string; description: string | null; steps: FirmWorkflowStep[] }

export type FirmWorkflowPhase = { id?: string; name: string; key: string | null; description: string | null; stages: FirmWorkflowStage[] }

export type FirmWorkflow = {
  id: string
  name: string
  description: string | null
  practiceArea: string | null
  isDefault: boolean
  isActive: boolean
  sortOrder: number
  phaseCount: number
  stageCount: number
  stepCount: number
  phases: FirmWorkflowPhase[]
  updatedAt: string
  createdAt: string
}

export type WorkflowOption = { value: string; label: string; description?: string }

export type FirmWorkflowsResponse = {
  canManage: boolean
  roles: Array<{ value: string; label: string }>
  stepTypes: WorkflowOption[]
  aiSignals: WorkflowOption[]
  conditionFields: WorkflowOption[]
  conditionOps: WorkflowOption[]
  templates: Array<{ id: string; name: string; category: string }>
  members: Array<{ firmMemberId: string; name: string; role: string }>
  workflows: FirmWorkflow[]
}

export async function getFirmWorkflows(): Promise<FirmWorkflowsResponse> {
  const { data } = await api.get('/v1/firm-dashboard/workflows')
  return data
}

export async function createFirmWorkflow(payload: { name: string }): Promise<FirmWorkflow> {
  const { data } = await api.post('/v1/firm-dashboard/workflows', payload)
  return data
}

export async function seedDefaultFirmWorkflow(): Promise<FirmWorkflow> {
  const { data } = await api.post('/v1/firm-dashboard/workflows/seed-default', {})
  return data
}

export async function updateFirmWorkflow(
  id: string,
  payload: Partial<{ name: string; description: string | null; practiceArea: string | null; isActive: boolean; isDefault: boolean }>
): Promise<FirmWorkflow> {
  const { data } = await api.patch(`/v1/firm-dashboard/workflows/${id}`, payload)
  return data
}

export async function saveFirmWorkflowStructure(id: string, phases: FirmWorkflowPhase[]): Promise<FirmWorkflow> {
  const { data } = await api.put(`/v1/firm-dashboard/workflows/${id}/structure`, { phases })
  return data
}

export async function deleteFirmWorkflow(id: string): Promise<void> {
  await api.delete(`/v1/firm-dashboard/workflows/${id}`)
}

// ---- Time & billing -----------------------------------------------------------------

export type TimeEntryStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'invoiced'

export type FirmTimeEntry = {
  id: string
  caseLabel: string | null
  role: string | null
  workerName: string | null
  workDate: string
  hours: number
  activityType: string
  billable: boolean
  amount: number | null
  status: TimeEntryStatus
}

type BillingMember = { firmMemberId: string; userId: string; name: string; role: string; email: string | null }

export type FirmBillingRatesResponse = {
  canManage: boolean
  roles: Array<{ value: string; label: string }>
  members: BillingMember[]
  roleRates: Record<string, number>
  memberRates: Record<string, number>
}

export type FirmTimeFilters = { from?: string; to?: string; firmMemberId?: string; status?: TimeEntryStatus }

export type FirmTimeResponse = {
  canManage: boolean
  members: BillingMember[]
  entries: FirmTimeEntry[]
  totals: { totalHours: number; billableHours: number; billableAmount: number; unbilledAmount: number; pendingApproval: number; entryCount: number }
}

export async function getFirmBillingRates(): Promise<FirmBillingRatesResponse> {
  const { data } = await api.get('/v1/firm-dashboard/billing-rates')
  return data
}

export async function saveFirmBillingRates(payload: {
  roleRates: Array<{ role: string; hourlyRate: number | null }>
  memberRates: Array<{ firmMemberId: string; hourlyRate: number | null }>
}): Promise<void> {
  await api.put('/v1/firm-dashboard/billing-rates', payload)
}

export async function getFirmTimeEntries(filters: FirmTimeFilters): Promise<FirmTimeResponse> {
  const { data } = await api.get('/v1/firm-dashboard/time-entries', { params: filters })
  return data
}

export async function updateFirmTimeEntry(id: string, status: TimeEntryStatus): Promise<void> {
  await api.patch(`/v1/firm-dashboard/time-entries/${id}`, { status })
}

export async function exportFirmTimeCsv(filters: FirmTimeFilters): Promise<string> {
  const { data } = await api.get('/v1/firm-dashboard/time-entries/export.csv', { params: filters, responseType: 'text' })
  return typeof data === 'string' ? data : String(data ?? '')
}
