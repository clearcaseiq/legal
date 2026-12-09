import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  createAdminFeatureToggle,
  disableAdminSignHipaa,
  enableAdminSignHipaa,
  enableAdminSignPilotFirm,
  enableAdminSignProduction,
  getAdminFeatureToggles,
  getAdminFirms,
  getAdminSignHipaaReadiness,
  getAdminSignOpsHealth,
  getAdminSignPilotReadiness,
  getAdminSignProductionReadiness,
  getAdminUsers,
  requeueAdminSignNotification,
  retryAdminSignFinalizationJob,
  updateAdminFeatureToggle,
  type SignHipaaReadinessReport,
  type SignOpsHealthReport,
  type SignPilotReadinessReport,
  type SignProductionReadinessReport,
} from '../lib/api'
import { getAdminLoginPath, isAdminAuthError } from '../lib/auth'
import {
  Badge,
  DataTable,
  PageHeader,
  SectionCard,
  type DataTableColumn,
} from '../features/shared/ui'

interface FeatureToggle {
  id: string
  key: string
  description?: string | null
  enabled: boolean
  scope: 'global' | 'firm' | 'user'
  lawFirmId?: string | null
  userId?: string | null
  createdAt?: string
}

interface FirmOption {
  id: string
  name: string
  slug?: string
}

interface UserOption {
  id: string
  email: string
  firstName?: string
  lastName?: string
}

function firmLabel(firm: FirmOption) {
  return firm.name || firm.slug || firm.id
}

function userLabel(user: UserOption) {
  const name = `${user.firstName || ''} ${user.lastName || ''}`.trim()
  return name ? `${name} (${user.email})` : user.email
}

export default function AdminFeatureToggles() {
  const navigate = useNavigate()
  const [toggles, setToggles] = useState<FeatureToggle[]>([])
  const [firms, setFirms] = useState<FirmOption[]>([])
  const [users, setUsers] = useState<UserOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({
    key: '',
    description: '',
    enabled: false,
    scope: 'global' as 'global' | 'firm' | 'user',
    lawFirmId: '',
    userId: '',
  })
  const [pilotFirmId, setPilotFirmId] = useState('')
  const [pilotIncludeHipaa, setPilotIncludeHipaa] = useState(false)
  const [pilotReport, setPilotReport] = useState<SignPilotReadinessReport | null>(null)
  const [prodReport, setProdReport] = useState<SignProductionReadinessReport | null>(null)
  const [hipaaReport, setHipaaReport] = useState<SignHipaaReadinessReport | null>(null)
  const [opsHealth, setOpsHealth] = useState<SignOpsHealthReport | null>(null)
  const [pilotBusy, setPilotBusy] = useState(false)

  const redirectOnAuthError = (err: unknown) => {
    if (isAdminAuthError(err)) {
      navigate(getAdminLoginPath('/admin/feature-toggles'), { replace: true })
      return true
    }
    return false
  }

  const loadToggles = async () => {
    try {
      setLoading(true)
      setError(null)
      const [toggleData, firmData, userData] = await Promise.all([
        getAdminFeatureToggles(),
        getAdminFirms().catch(() => ({ data: [] })),
        getAdminUsers({ limit: 200 }).catch(() => ({ data: [] })),
      ])
      setToggles(toggleData.data || [])
      setFirms(Array.isArray(firmData?.data) ? firmData.data : [])
      setUsers(Array.isArray(userData?.data) ? userData.data : [])
    } catch (err: any) {
      if (redirectOnAuthError(err)) return
      setError(err.response?.data?.error || 'Failed to load feature toggles')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadToggles()
  }, [])

  const loadPilot = async (lawFirmId?: string) => {
    try {
      const [pilot, prod, hipaa, ops] = await Promise.all([
        getAdminSignPilotReadiness(lawFirmId || undefined),
        getAdminSignProductionReadiness(lawFirmId || undefined),
        getAdminSignHipaaReadiness(lawFirmId || undefined),
        getAdminSignOpsHealth().catch(() => null),
      ])
      setPilotReport(pilot)
      setProdReport(prod)
      setHipaaReport(hipaa)
      setOpsHealth(ops)
    } catch (err: any) {
      if (redirectOnAuthError(err)) return
      setPilotReport(null)
      setProdReport(null)
      setHipaaReport(null)
      setOpsHealth(null)
    }
  }

  useEffect(() => {
    void loadPilot()
  }, [])

  const resolveTargetLabel = (toggle: FeatureToggle) => {
    if (toggle.scope === 'firm') {
      const firm = firms.find((item) => item.id === toggle.lawFirmId)
      return firm ? firmLabel(firm) : toggle.lawFirmId || '—'
    }
    if (toggle.scope === 'user') {
      const user = users.find((item) => item.id === toggle.userId)
      return user ? userLabel(user) : toggle.userId || '—'
    }
    return '—'
  }

  const handleCreate = async () => {
    try {
      setError(null)
      if (!form.key.trim()) {
        setError('Key is required')
        return
      }
      if (form.scope === 'firm' && !form.lawFirmId) {
        setError('Select a law firm for firm-scoped toggles')
        return
      }
      if (form.scope === 'user' && !form.userId) {
        setError('Select a user for user-scoped toggles')
        return
      }
      const payload = {
        key: form.key.trim(),
        description: form.description.trim() || undefined,
        enabled: form.enabled,
        scope: form.scope,
        lawFirmId: form.scope === 'firm' ? form.lawFirmId || undefined : undefined,
        userId: form.scope === 'user' ? form.userId || undefined : undefined,
      }
      const created = await createAdminFeatureToggle(payload)
      setToggles((prev) => [created.data, ...prev])
      setForm({
        key: '',
        description: '',
        enabled: false,
        scope: 'global',
        lawFirmId: '',
        userId: '',
      })
    } catch (err: any) {
      if (redirectOnAuthError(err)) return
      setError(err.response?.data?.error || 'Failed to create feature toggle')
    }
  }

  const handleToggle = async (toggle: FeatureToggle) => {
    try {
      const updated = await updateAdminFeatureToggle(toggle.id, {
        enabled: !toggle.enabled,
      })
      setToggles((prev) => prev.map((item) => (item.id === toggle.id ? updated.data : item)))
    } catch (err: any) {
      if (redirectOnAuthError(err)) return
      setError(err.response?.data?.error || 'Failed to update feature toggle')
    }
  }

  const columns: DataTableColumn<FeatureToggle>[] = [
    {
      key: 'key',
      header: 'Key',
      cell: (toggle) => (
        <div className="min-w-0">
          <p className="font-mono text-[13px] font-medium text-slate-900 dark:text-slate-100">{toggle.key}</p>
          {toggle.description && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{toggle.description}</p>
          )}
        </div>
      ),
    },
    {
      key: 'scope',
      header: 'Scope',
      cell: (toggle) => <Badge tone={toggle.scope === 'global' ? 'blue' : 'neutral'}>{toggle.scope}</Badge>,
    },
    {
      key: 'target',
      header: 'Target',
      cell: (toggle) => (
        <span className="text-xs text-slate-600 dark:text-slate-300" title={toggle.lawFirmId || toggle.userId || undefined}>
          {resolveTargetLabel(toggle)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      align: 'right',
      cell: (toggle) => (
        <button
          type="button"
          onClick={() => handleToggle(toggle)}
          aria-pressed={toggle.enabled}
          className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          title={toggle.enabled ? 'Click to disable' : 'Click to enable'}
        >
          <Badge tone={toggle.enabled ? 'success' : 'neutral'}>
            {toggle.enabled ? 'Enabled' : 'Disabled'}
          </Badge>
        </button>
      ),
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Feature toggles"
        description="Flags that gate platform behavior globally, per firm, or per user."
        actions={
          <button type="button" onClick={() => navigate('/admin')} className="btn-outline text-ui-sm">
            Back to dashboard
          </button>
        }
      />

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <SectionCard title="Create a toggle">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <input
            className="input"
            placeholder="Toggle key"
            aria-label="Toggle key"
            value={form.key}
            onChange={(e) => setForm({ ...form, key: e.target.value })}
          />
          <input
            className="input"
            placeholder="Description"
            aria-label="Description"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
          <select
            className="input"
            aria-label="Scope"
            value={form.scope}
            onChange={(e) =>
              setForm({
                ...form,
                scope: e.target.value as 'global' | 'firm' | 'user',
                lawFirmId: '',
                userId: '',
              })
            }
          >
            <option value="global">Global</option>
            <option value="firm">Firm</option>
            <option value="user">User</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            Enabled on create
          </label>
        </div>

        {form.scope === 'firm' && (
          <select
            className="input mt-3"
            aria-label="Law firm"
            value={form.lawFirmId}
            onChange={(e) => setForm({ ...form, lawFirmId: e.target.value })}
          >
            <option value="">Select a law firm…</option>
            {firms.map((firm) => (
              <option key={firm.id} value={firm.id}>
                {firmLabel(firm)}
              </option>
            ))}
          </select>
        )}
        {form.scope === 'user' && (
          <select
            className="input mt-3"
            aria-label="User"
            value={form.userId}
            onChange={(e) => setForm({ ...form, userId: e.target.value })}
          >
            <option value="">Select a user…</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {userLabel(user)}
              </option>
            ))}
          </select>
        )}

        <div className="mt-4">
          <button type="button" onClick={handleCreate} className="btn-primary text-ui-sm">
            Create toggle
          </button>
        </div>
      </SectionCard>

      <SectionCard title="ClearCaseIQ Sign — QA pilot (A19)">
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
          Engineering readiness for an internal/QA pilot. A20 production cutover is engineering-complete;
          use the controls below to enable globals when host env allows. Counsel must still approve consent
          copy ({pilotReport?.consent.version || '…'}) before external signers. Workstream B legal/BAA (B5) stays advisory.
        </p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="min-w-[14rem] flex-1 text-xs font-medium text-slate-600 dark:text-slate-300">
            Pilot firm
            <select
              className="input mt-1"
              value={pilotFirmId}
              onChange={(e) => {
                setPilotFirmId(e.target.value)
                void loadPilot(e.target.value || undefined)
              }}
            >
              <option value="">Global / no firm</option>
              {firms.map((firm) => (
                <option key={firm.id} value={firm.id}>
                  {firmLabel(firm)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              className="rounded border-slate-300"
              checked={pilotIncludeHipaa}
              onChange={(e) => setPilotIncludeHipaa(e.target.checked)}
            />
            Include HIPAA (Workstream B)
          </label>
          <button
            type="button"
            className="btn-outline text-ui-sm"
            disabled={!pilotFirmId || pilotBusy}
            onClick={async () => {
              if (!pilotFirmId) return
              setPilotBusy(true)
              try {
                const result = await enableAdminSignPilotFirm(pilotFirmId, {
                  includeHipaa: pilotIncludeHipaa,
                })
                setPilotReport(result.readiness)
                await loadToggles()
                await loadPilot(pilotFirmId)
              } catch (err: any) {
                if (redirectOnAuthError(err)) return
                setError(err.response?.data?.error || 'Failed to enable pilot firm')
              } finally {
                setPilotBusy(false)
              }
            }}
          >
            {pilotBusy ? 'Enabling…' : 'Enable firm pilot flags'}
          </button>
          <button type="button" className="btn-outline text-ui-sm" onClick={() => void loadPilot(pilotFirmId || undefined)}>
            Refresh readiness
          </button>
        </div>
        {pilotReport ? (
          <ul className="space-y-2">
            <li className="text-sm">
              <Badge tone={pilotReport.readyForInternalPilot ? 'success' : 'danger'}>
                {pilotReport.readyForInternalPilot ? 'Ready for internal pilot' : 'Not ready'}
              </Badge>{' '}
              <Badge tone={pilotReport.productionBlocked ? 'warning' : 'danger'}>
                {pilotReport.productionBlocked ? 'Production blocked' : 'Production unlocked'}
              </Badge>
            </li>
            {pilotReport.checks.map((check) => (
              <li key={check.id} className="rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      check.status === 'pass'
                        ? 'success'
                        : check.status === 'fail'
                          ? 'danger'
                          : check.status === 'warn'
                            ? 'warning'
                            : 'neutral'
                    }
                  >
                    {check.status}
                  </Badge>
                  <span className="font-medium text-slate-800 dark:text-slate-100">{check.label}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">{check.detail}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">Pilot readiness unavailable.</p>
        )}

        {prodReport ? (
          <div
            className={`mt-4 rounded-lg border p-3 ${
              prodReport.productionApproved
                ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/20'
                : 'border-amber-200 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20'
            }`}
          >
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">A20 production cutover</p>
            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
              productionApproved={String(prodReport.productionApproved)} · canEnableProduction=
              {String(prodReport.canEnableProduction)} · consent {prodReport.consentVersion}
            </p>
            {prodReport.blockers.length > 0 ? (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-rose-800 dark:text-rose-200">
                {prodReport.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-emerald-800 dark:text-emerald-200">No hard blockers. Host env still needed: CLEARCASEIQ_SIGN_CONFIGURED=true</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-primary text-ui-sm"
                disabled={!prodReport.canEnableProduction || pilotBusy}
                onClick={async () => {
                  const ok = window.confirm(
                    'Enable ClearCaseIQ Sign retainer FeatureToggles in this environment? HIPAA stays off until enabled separately.',
                  )
                  if (!ok) return
                  setPilotBusy(true)
                  try {
                    const result = await enableAdminSignProduction()
                    setProdReport(result.readiness)
                    await loadToggles()
                  } catch (err: any) {
                    if (redirectOnAuthError(err)) return
                    setError(err.response?.data?.error || 'Failed to enable production flags')
                  } finally {
                    setPilotBusy(false)
                  }
                }}
              >
                Enable production globals
              </button>
              {hipaaReport ? (
                <Badge tone={hipaaReport.hipaaToggleEnabled ? 'success' : 'neutral'}>
                  HIPAA {hipaaReport.hipaaToggleEnabled ? 'ON' : 'OFF'}
                </Badge>
              ) : null}
              {hipaaReport?.hipaaToggleEnabled ? (
                <button
                  type="button"
                  className="btn-outline text-ui-sm"
                  disabled={pilotBusy}
                  onClick={async () => {
                    const ok = window.confirm(
                      'Disable ClearCaseIQ Sign HIPAA? New HIPAA / police authorizations will use Dropbox Sign or Documenso. Retainers stay on ClearCaseIQ Sign.',
                    )
                    if (!ok) return
                    setPilotBusy(true)
                    try {
                      const result = await disableAdminSignHipaa()
                      setProdReport(result.readiness)
                      if (result.hipaaReadiness) setHipaaReport(result.hipaaReadiness)
                      else await loadPilot(pilotFirmId || undefined)
                      await loadToggles()
                    } catch (err: any) {
                      if (redirectOnAuthError(err)) return
                      setError(err.response?.data?.error || 'Failed to disable HIPAA flags')
                    } finally {
                      setPilotBusy(false)
                    }
                  }}
                >
                  Disable HIPAA
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-outline text-ui-sm"
                  disabled={
                    !prodReport.productionApproved ||
                    pilotBusy ||
                    !(hipaaReport?.engineeringReady && hipaaReport?.hipaaCapableEnv)
                  }
                  title={
                    !hipaaReport?.hipaaCapableEnv
                      ? 'Set CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true on API hosts first'
                      : !hipaaReport?.engineeringReady
                        ? 'Engineering readiness checks must pass first'
                        : undefined
                  }
                  onClick={async () => {
                    const ok = window.confirm(
                      'Enable ClearCaseIQ Sign HIPAA (Workstream B)? PHI will be processed on-platform. B5 legal/BAA remains a separate counsel gate.',
                    )
                    if (!ok) return
                    setPilotBusy(true)
                    try {
                      const result = await enableAdminSignHipaa()
                      setProdReport(result.readiness)
                      if (result.hipaaReadiness) setHipaaReport(result.hipaaReadiness)
                      else await loadPilot(pilotFirmId || undefined)
                      await loadToggles()
                    } catch (err: any) {
                      if (redirectOnAuthError(err)) return
                      setError(err.response?.data?.error || 'Failed to enable HIPAA flags')
                    } finally {
                      setPilotBusy(false)
                    }
                  }}
                >
                  Enable HIPAA (Workstream B)
                </button>
              )}
            </div>
            <p className="mt-2 text-xs font-medium text-slate-800 dark:text-slate-200">Rollback</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-600 dark:text-slate-300">
              {prodReport.rollback.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {hipaaReport ? (
          <div
            className={`mt-4 rounded-lg border p-3 ${
              hipaaReport.legalCleared
                ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/20'
                : 'border-amber-200 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20'
            }`}
          >
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">B5 HIPAA / BAA readiness</p>
            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
              legalCleared={String(hipaaReport.legalCleared)} · engineeringReady=
              {String(hipaaReport.engineeringReady)} · canTreatAsProductionCleared=
              {String(hipaaReport.canTreatAsProductionCleared)} · b5={hipaaReport.b5Status}
            </p>
            <ul className="mt-3 space-y-2">
              {hipaaReport.checks.map((check) => (
                <li key={check.id} className="rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      tone={
                        check.status === 'pass'
                          ? 'success'
                          : check.status === 'fail'
                            ? 'danger'
                            : check.status === 'warn'
                              ? 'warning'
                              : 'neutral'
                      }
                    >
                      {check.status}
                    </Badge>
                    <span className="font-medium text-slate-800 dark:text-slate-100">{check.label}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{check.detail}</p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium text-slate-800 dark:text-slate-200">Counsel checklist</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-600 dark:text-slate-300">
              {hipaaReport.counselChecklist.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium text-slate-800 dark:text-slate-200">HIPAA rollback</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-600 dark:text-slate-300">
              {hipaaReport.rollback.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {opsHealth ? (
          <div
            className={`mt-4 rounded-lg border p-3 ${
              opsHealth.summary.deadJobs > 0 || opsHealth.summary.failedNotifications > 0
                ? 'border-rose-200 bg-rose-50/60 dark:border-rose-900/50 dark:bg-rose-950/20'
                : opsHealth.summary.failedJobs > 0 || opsHealth.summary.queuedNotifications > 0
                  ? 'border-amber-200 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/20'
                  : 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/20'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sign ops health</p>
              <button
                type="button"
                className="btn-outline text-ui-sm"
                disabled={pilotBusy}
                onClick={() => void loadPilot(pilotFirmId || undefined)}
              >
                Refresh
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
              dead seals={opsHealth.summary.deadJobs} · failed seals={opsHealth.summary.failedJobs} · failed
              outbox={opsHealth.summary.failedNotifications} · queued outbox=
              {opsHealth.summary.queuedNotifications}
            </p>
            {opsHealth.deadJobs.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {opsHealth.deadJobs.slice(0, 8).map((job) => (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <span>
                      <span className="font-semibold text-rose-800 dark:text-rose-200">DEAD</span>{' '}
                      {job.title || job.envelopeId} · attempts {job.attemptCount}
                      {job.lastError ? ` · ${job.lastError.slice(0, 120)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn-outline text-ui-sm"
                      disabled={pilotBusy}
                      onClick={async () => {
                        setPilotBusy(true)
                        try {
                          const result = await retryAdminSignFinalizationJob(job.id)
                          if (result.health) setOpsHealth(result.health)
                          else await loadPilot(pilotFirmId || undefined)
                        } catch (err: any) {
                          if (redirectOnAuthError(err)) return
                          setError(err.response?.data?.error || 'Failed to retry seal job')
                        } finally {
                          setPilotBusy(false)
                        }
                      }}
                    >
                      Retry seal
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {opsHealth.failedJobs.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {opsHealth.failedJobs.slice(0, 8).map((job) => (
                  <li
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <span>
                      <span className="font-semibold text-amber-800 dark:text-amber-200">FAILED</span>{' '}
                      {job.title || job.envelopeId} · attempts {job.attemptCount}
                      {job.lastError ? ` · ${job.lastError.slice(0, 120)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn-outline text-ui-sm"
                      disabled={pilotBusy}
                      onClick={async () => {
                        setPilotBusy(true)
                        try {
                          const result = await retryAdminSignFinalizationJob(job.id)
                          if (result.health) setOpsHealth(result.health)
                          else await loadPilot(pilotFirmId || undefined)
                        } catch (err: any) {
                          if (redirectOnAuthError(err)) return
                          setError(err.response?.data?.error || 'Failed to retry seal job')
                        } finally {
                          setPilotBusy(false)
                        }
                      }}
                    >
                      Retry seal
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {opsHealth.failedNotifications.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {opsHealth.failedNotifications.slice(0, 8).map((n) => (
                  <li
                    key={n.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800"
                  >
                    <span>
                      <span className="font-semibold text-rose-800 dark:text-rose-200">OUTBOX</span> {n.kind}/
                      {n.channel} · {n.title || n.envelopeId}
                      {n.error ? ` · ${n.error.slice(0, 120)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn-outline text-ui-sm"
                      disabled={pilotBusy}
                      onClick={async () => {
                        setPilotBusy(true)
                        try {
                          const result = await requeueAdminSignNotification(n.id)
                          if (result.health) setOpsHealth(result.health)
                          else await loadPilot(pilotFirmId || undefined)
                        } catch (err: any) {
                          if (redirectOnAuthError(err)) return
                          setError(err.response?.data?.error || 'Failed to requeue notification')
                        } finally {
                          setPilotBusy(false)
                        }
                      }}
                    >
                      Requeue
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {opsHealth.summary.deadJobs === 0 &&
            opsHealth.summary.failedJobs === 0 &&
            opsHealth.summary.failedNotifications === 0 ? (
              <p className="mt-2 text-xs text-emerald-800 dark:text-emerald-200">
                No dead seals or failed outbox rows right now.
              </p>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard title="All toggles">
        <DataTable
          columns={columns}
          rows={toggles}
          rowKey={(toggle) => toggle.id}
          loading={loading}
          loadingMessage="Loading toggles…"
          emptyMessage="No feature toggles yet."
        />
      </SectionCard>
    </div>
  )
}
