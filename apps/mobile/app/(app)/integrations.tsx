import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Modal,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  approveReconciliationProposal,
  connectCmsProvider,
  createDataExport,
  createSyncKey,
  disconnectCmsConnection,
  getApiErrorMessage,
  getCmsConnectionLogs,
  getCmsConnections,
  getCmsProviders,
  getIntegrationAccess,
  listDataExports,
  listReconciliationProposals,
  listSyncKeys,
  rejectReconciliationProposal,
  revokeSyncKey,
  type CmsConnectionView,
  type CmsProviderMeta,
  type CmsSyncLogView,
  type DataExportView,
  type IntegrationAccess,
  type ReconciliationProposal,
  type SyncApiKeyView,
  type SyncApiScope,
} from '../../src/lib/api'
import { FormSheet, type FormField, type FormValues } from '../../src/components/FormSheet'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { webLink } from '../../src/lib/legalLinks'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const AUTH_LABEL: Record<string, string> = {
  oauth: 'OAuth',
  pat: 'Personal Access Token',
  partner: 'Partner API key',
  webhook: 'Webhook',
}

const SCOPES: Array<[SyncApiScope, string]> = [
  ['cases:read', 'Read canonical cases'],
  ['changes:read', 'Read the change feed'],
  ['proposals:write', 'Propose case-field changes'],
  ['export:read', 'Create and download firm exports'],
]

const KEY_FIELDS: FormField[] = [
  { key: 'name', label: 'Key name', kind: 'text', placeholder: 'e.g. Filevine production' },
  ...SCOPES.map(([scope, label]): FormField => ({ key: scope, label, kind: 'toggle', hint: scope })),
  {
    key: 'expiresInDays',
    label: 'Expires',
    kind: 'select',
    options: [
      { value: '30', label: '30 days' },
      { value: '90', label: '90 days' },
      { value: '180', label: '180 days' },
      { value: '365', label: '1 year' },
    ],
  },
]

function credentialFields(provider: CmsProviderMeta): FormField[] {
  if (provider.authType === 'pat') {
    return [{ key: 'pat', label: 'Personal Access Token', kind: 'text', placeholder: `Paste your ${provider.label} PAT` }]
  }
  if (provider.authType === 'partner') {
    return [
      { key: 'apiBaseUrl', label: 'API Base URL', kind: 'text', placeholder: 'https://your-firm.smartadvocate.com' },
      { key: 'apiKey', label: 'API Key', kind: 'text', placeholder: 'Partner-issued API key' },
    ]
  }
  return [{ key: 'webhookUrl', label: 'Webhook URL', kind: 'text', placeholder: 'https://hooks.zapier.com/...' }]
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '')

type Banner = { kind: 'success' | 'error'; text: string } | null

export default function IntegrationsScreen() {
  const [access, setAccess] = useState<IntegrationAccess | null>(null)
  const [providers, setProviders] = useState<CmsProviderMeta[]>([])
  const [connections, setConnections] = useState<CmsConnectionView[]>([])
  const [proposals, setProposals] = useState<ReconciliationProposal[]>([])
  const [exports, setExports] = useState<DataExportView[]>([])
  const [syncKeys, setSyncKeys] = useState<SyncApiKeyView[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [banner, setBanner] = useState<Banner>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [cursor, setCursor] = useState('')
  const [credFor, setCredFor] = useState<CmsProviderMeta | null>(null)
  const [newKeyOpen, setNewKeyOpen] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [logs, setLogs] = useState<CmsSyncLogView[] | null>(null)

  const canManage = access?.canManageIntegrations === true

  const refresh = useCallback(async () => {
    try {
      const resolved = await getIntegrationAccess()
      setAccess(resolved)
      const [p, c, pr, k, ex] = await Promise.all([
        getCmsProviders(),
        getCmsConnections(),
        listReconciliationProposals().catch(() => []),
        resolved.canManageIntegrations ? listSyncKeys() : Promise.resolve([]),
        resolved.canManageIntegrations ? listDataExports() : Promise.resolve([]),
      ])
      setProviders(p)
      setConnections(c)
      setProposals(pr)
      setSyncKeys(k)
      setExports(ex)
    } catch (err) {
      setBanner({ kind: 'error', text: getApiErrorMessage(err) || 'Failed to load integrations.' })
    } finally {
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh])
  )

  // OAuth connects finish in the browser; pick up the new connection on return.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh()
    })
    return () => sub.remove()
  }, [refresh])

  useEffect(() => {
    if (!canManage || !exports.some((run) => run.status === 'queued' || run.status === 'building')) return
    const timer = setInterval(() => {
      void listDataExports().then(setExports).catch(() => undefined)
    }, 3000)
    return () => clearInterval(timer)
  }, [canManage, exports])

  useEffect(() => {
    if (cursor) return
    const latest = exports.find((run) => run.cutoff_cursor != null)?.cutoff_cursor
    if (latest != null) setCursor(String(latest))
  }, [exports, cursor])

  const connectedByProvider = useMemo(() => {
    const map: Record<string, CmsConnectionView | undefined> = {}
    for (const c of connections) if (c.status === 'connected') map[c.provider] = c
    return map
  }, [connections])

  const connect = async (provider: CmsProviderMeta) => {
    if (provider.authType !== 'oauth') {
      setCredFor(provider)
      return
    }
    try {
      const res = await connectCmsProvider(provider.id)
      if (res.mode === 'oauth' && res.authorizeUrl) await Linking.openURL(res.authorizeUrl)
    } catch (err) {
      setBanner({ kind: 'error', text: getApiErrorMessage(err) || `Could not start ${provider.label} connection.` })
    }
  }

  const disconnect = (conn: CmsConnectionView) => {
    Alert.alert('Disconnect this CMS?', 'Existing exports are not removed from the CMS.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: async () => {
          try {
            await disconnectCmsConnection(conn.id)
            await refresh()
          } catch {
            setBanner({ kind: 'error', text: 'Failed to disconnect.' })
          }
        },
      },
    ])
  }

  const openLogs = async (id: string) => {
    try {
      setLogs(await getCmsConnectionLogs(id))
    } catch {
      setBanner({ kind: 'error', text: 'Failed to load sync log.' })
    }
  }

  const decide = async (id: string, approve: boolean) => {
    setBusy(id)
    try {
      if (approve) await approveReconciliationProposal(id)
      else await rejectReconciliationProposal(id)
      setProposals((prev) => prev.filter((p) => p.id !== id))
      setBanner({ kind: 'success', text: approve ? 'External change approved and applied.' : 'External change rejected.' })
    } catch (err) {
      setBanner({ kind: 'error', text: getApiErrorMessage(err) || `Failed to ${approve ? 'approve' : 'reject'} change.` })
    } finally {
      setBusy(null)
    }
  }

  const startExport = async (type: 'snapshot' | 'incremental') => {
    const since = Number(cursor)
    if (type === 'incremental' && (!Number.isInteger(since) || since < 0)) {
      setBanner({ kind: 'error', text: 'Enter a valid non-negative change cursor.' })
      return
    }
    setBusy(type)
    try {
      await createDataExport(type, type === 'incremental' ? since : undefined)
      setExports(await listDataExports())
      setBanner({ kind: 'success', text: `${type === 'snapshot' ? 'Full' : 'Incremental'} export queued.` })
    } catch (err) {
      setBanner({ kind: 'error', text: getApiErrorMessage(err) || 'Could not start the export.' })
    } finally {
      setBusy(null)
    }
  }

  const revoke = (key: SyncApiKeyView) => {
    Alert.alert('Revoke this key?', 'Systems using it will lose access immediately.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke',
        style: 'destructive',
        onPress: async () => {
          try {
            await revokeSyncKey(key.id)
            await refresh()
          } catch {
            setBanner({ kind: 'error', text: 'Failed to revoke key.' })
          }
        },
      },
    ])
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    )
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={styles.root}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true)
              void refresh().finally(() => setRefreshing(false))
            }}
          />
        }
      >
        <Text style={styles.intro}>
          Connect your firm's case management system to auto-send accepted cases, contacts, and documents. No double entry.
        </Text>

        {access && !canManage ? (
          <View style={styles.note}>
            <Text style={styles.noteText}>
              Integration settings and firm exports are managed by a firm administrator. You can still review connection
              status and reconciliation items available to you.
            </Text>
          </View>
        ) : null}

        {banner ? (
          banner.kind === 'error' ? (
            <InlineErrorBanner message={banner.text} actionLabel="Dismiss" onAction={() => setBanner(null)} />
          ) : (
            <TouchableOpacity style={styles.success} onPress={() => setBanner(null)} accessibilityLabel="Dismiss">
              <Ionicons name="checkmark-circle" size={16} color={colors.success} />
              <Text style={styles.successText}>{banner.text}</Text>
            </TouchableOpacity>
          )
        ) : null}

        <Text style={styles.sectionTitle}>Case management systems</Text>
        {providers.map((p) => {
          const conn = connectedByProvider[p.id]
          return (
            <View key={p.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>{p.label}</Text>
                {conn ? (
                  <Text style={[styles.pill, styles.pillGreen]}>Connected</Text>
                ) : (
                  <Text style={styles.pill}>{AUTH_LABEL[p.authType] ?? p.authType}</Text>
                )}
              </View>
              {p.notes ? <Text style={styles.muted}>{p.notes}</Text> : null}
              {conn?.lastError ? <Text style={styles.errorText}>Last error: {conn.lastError}</Text> : null}
              {conn?.lastSyncedAt ? <Text style={styles.small}>Last synced {when(conn.lastSyncedAt)}</Text> : null}
              <View style={styles.actions}>
                {conn ? (
                  <>
                    <TouchableOpacity style={styles.outlineBtn} onPress={() => void openLogs(conn.id)}>
                      <Text style={styles.outlineText}>Sync log</Text>
                    </TouchableOpacity>
                    {canManage ? (
                      <TouchableOpacity style={[styles.outlineBtn, styles.dangerBtn]} onPress={() => disconnect(conn)}>
                        <Text style={styles.dangerText}>Disconnect</Text>
                      </TouchableOpacity>
                    ) : null}
                  </>
                ) : canManage ? (
                  <TouchableOpacity
                    style={[styles.primaryBtn, !p.configured && p.authType === 'oauth' && styles.disabled]}
                    disabled={!p.configured && p.authType === 'oauth'}
                    onPress={() => void connect(p)}
                  >
                    <Text style={styles.primaryText}>Connect</Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.small}>Firm admin required</Text>
                )}
                {p.docsUrl ? (
                  <TouchableOpacity style={styles.docs} onPress={() => void Linking.openURL(p.docsUrl!)}>
                    <Text style={styles.small}>Docs</Text>
                    <Ionicons name="open-outline" size={12} color={colors.muted} />
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          )
        })}

        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Reconciliation inbox</Text>
          {proposals.length ? <Text style={[styles.pill, styles.pillAmber]}>{proposals.length} pending</Text> : null}
        </View>
        <Text style={styles.sectionHint}>
          ClearCaseIQ is the system of record. When a connected system writes back a field we own, the change is held here
          for your review — nothing is overwritten until you approve it.
        </Text>
        <View style={styles.card}>
          {proposals.length === 0 ? (
            <Text style={styles.muted}>No pending changes. Everything is in sync.</Text>
          ) : (
            proposals.map((p, i) => (
              <View key={p.id} style={[styles.listItem, i > 0 && styles.divider]}>
                <View style={styles.rowWrap}>
                  <Text style={styles.code}>{p.field}</Text>
                  <Text style={styles.small}>
                    via {p.provider || p.source} · {when(p.createdAt)}
                  </Text>
                </View>
                <Text style={styles.change}>
                  <Text style={styles.strike}>{p.currentValue || '—'}</Text>
                  {'  →  '}
                  <Text style={styles.bold}>{p.proposedValue || '—'}</Text>
                </Text>
                <Text style={styles.small}>Case {p.assessmentId}</Text>
                <View style={styles.actions}>
                  <TouchableOpacity
                    style={[styles.primaryBtn, styles.approveBtn, busy === p.id && styles.disabled]}
                    disabled={busy === p.id}
                    onPress={() => void decide(p.id, true)}
                  >
                    <Text style={styles.primaryText}>Approve</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.outlineBtn, busy === p.id && styles.disabled]}
                    disabled={busy === p.id}
                    onPress={() => void decide(p.id, false)}
                  >
                    <Text style={styles.outlineText}>Reject</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}
        </View>

        {canManage ? (
          <>
            <Text style={styles.sectionTitle}>Export firm data</Text>
            <Text style={styles.sectionHint}>
              Build a ZIP stored encrypted at rest with case records, evidence, checksums, and reconciliation details.
              Downloads expire after seven days.
            </Text>
            <View style={styles.card}>
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.primaryBtn, busy !== null && styles.disabled]}
                  disabled={busy !== null}
                  onPress={() => void startExport('snapshot')}
                >
                  <Text style={styles.primaryText}>{busy === 'snapshot' ? 'Queuing…' : 'Full snapshot'}</Text>
                </TouchableOpacity>
                <TextInput
                  value={cursor}
                  onChangeText={setCursor}
                  placeholder="Change cursor"
                  placeholderTextColor={colors.muted}
                  keyboardType="number-pad"
                  accessibilityLabel="Incremental export change cursor"
                  style={styles.cursorInput}
                />
                <TouchableOpacity
                  style={[styles.outlineBtn, (busy !== null || cursor === '') && styles.disabled]}
                  disabled={busy !== null || cursor === ''}
                  onPress={() => void startExport('incremental')}
                >
                  <Text style={styles.outlineText}>{busy === 'incremental' ? 'Queuing…' : 'Incremental'}</Text>
                </TouchableOpacity>
              </View>
              {exports.length === 0 ? (
                <Text style={[styles.muted, { marginTop: space.md }]}>No exports yet.</Text>
              ) : (
                exports.map((run) => (
                  <View key={run.id} style={[styles.listItem, styles.divider]}>
                    <View style={styles.rowWrap}>
                      <Text style={styles.bold}>{run.kind === 'snapshot' ? 'Snapshot' : 'Incremental'}</Text>
                      <ExportStatus status={run.status} />
                    </View>
                    <Text style={styles.small}>
                      Requested {when(run.created_at)}
                      {run.cutoff_cursor != null ? ` · cursor ${run.cutoff_cursor}` : ''}
                      {run.file_size ? ` · ${formatBytes(run.file_size)}` : ''}
                    </Text>
                    {run.expires_at && run.status === 'ready' ? (
                      <Text style={styles.small}>Expires {when(run.expires_at)}</Text>
                    ) : null}
                    {run.error ? <Text style={styles.errorText}>{run.error}</Text> : null}
                    {run.status === 'ready' ? (
                      <TouchableOpacity style={styles.webLink} onPress={() => void Linking.openURL(webLink('/integrations'))}>
                        <Ionicons name="open-outline" size={14} color={colors.primaryDark} />
                        <Text style={styles.webLinkText}>Download on the web</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ))
              )}
            </View>

            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>Sync API keys</Text>
              <TouchableOpacity style={styles.primaryBtn} onPress={() => setNewKeyOpen(true)}>
                <Text style={styles.primaryText}>New key</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.sectionHint}>
              Issue read keys so external systems can pull your firm's canonical case records and change feed from the Sync
              API. Each key sees only your firm's cases.
            </Text>
            <View style={styles.card}>
              {syncKeys.length === 0 ? (
                <Text style={styles.muted}>No keys yet. Create one to let an external system read from ClearCaseIQ.</Text>
              ) : (
                syncKeys.map((k, i) => (
                  <View key={k.id} style={[styles.listItem, i > 0 && styles.divider]}>
                    <View style={styles.rowWrap}>
                      <Text style={styles.bold}>{k.name}</Text>
                      {k.revokedAt ? (
                        <Text style={[styles.pill, styles.pillRed]}>Revoked</Text>
                      ) : k.expired ? (
                        <Text style={[styles.pill, styles.pillAmber]}>Expired</Text>
                      ) : (
                        <Text style={[styles.pill, styles.pillGreen]}>Active</Text>
                      )}
                    </View>
                    <Text style={styles.mono}>{k.prefix}…</Text>
                    <Text style={styles.small}>
                      Created {new Date(k.createdAt).toLocaleDateString()}
                      {k.lastUsedAt ? ` · last used ${when(k.lastUsedAt)}` : ' · never used'}
                      {k.expiresAt ? ` · expires ${new Date(k.expiresAt).toLocaleDateString()}` : ''}
                    </Text>
                    <Text style={styles.small}>{k.scopes.join(' · ')}</Text>
                    {!k.revokedAt ? (
                      <TouchableOpacity style={[styles.outlineBtn, styles.dangerBtn, styles.selfStart]} onPress={() => revoke(k)}>
                        <Text style={styles.dangerText}>Revoke</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ))
              )}
            </View>
          </>
        ) : null}
      </ScrollView>

      {credFor ? (
        <FormSheet
          visible
          title={`Connect ${credFor.label}`}
          fields={credentialFields(credFor)}
          initial={{ pat: '', apiBaseUrl: '', apiKey: '', webhookUrl: '' }}
          submitLabel="Connect"
          onSubmit={async (v: FormValues) => {
            const text = (key: string) => String(v[key] ?? '').trim() || undefined
            await connectCmsProvider(credFor.id, {
              apiBaseUrl: text('apiBaseUrl'),
              apiKey: text('apiKey'),
              pat: text('pat'),
              webhookUrl: text('webhookUrl'),
            })
            setBanner({ kind: 'success', text: `${credFor.label} connected.` })
            await refresh()
          }}
          onClose={() => setCredFor(null)}
        />
      ) : null}

      <FormSheet
        visible={newKeyOpen}
        title="New sync API key"
        fields={KEY_FIELDS}
        initial={{ name: '', 'cases:read': true, 'changes:read': true, 'proposals:write': false, 'export:read': false, expiresInDays: '90' }}
        submitLabel="Create key"
        validate={(v) => {
          if (!String(v.name ?? '').trim()) return 'Give the key a name.'
          if (!SCOPES.some(([scope]) => v[scope] === true)) return 'Select at least one permission.'
          return null
        }}
        onSubmit={async (v) => {
          const scopes = SCOPES.map(([scope]) => scope).filter((scope) => v[scope] === true)
          const res = await createSyncKey(String(v.name).trim(), scopes, Number(v.expiresInDays) || 90)
          setToken(res.token)
          await refresh()
        }}
        onClose={() => setNewKeyOpen(false)}
      />

      <Modal visible={token !== null} transparent animationType="fade" onRequestClose={() => setToken(null)}>
        <View style={styles.backdrop}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Key created</Text>
            <View style={styles.warn}>
              <Text style={styles.warnText}>Copy this token now — it is shown only once and cannot be recovered.</Text>
            </View>
            <Text selectable style={styles.token}>
              {token}
            </Text>
            <View style={[styles.actions, { justifyContent: 'flex-end' }]}>
              <TouchableOpacity
                style={styles.outlineBtn}
                onPress={() => token && void Share.share({ message: token }).catch(() => undefined)}
              >
                <Text style={styles.outlineText}>Copy or share</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.primaryBtn} onPress={() => setToken(null)}>
                <Text style={styles.primaryText}>Done</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={logs !== null} transparent animationType="fade" onRequestClose={() => setLogs(null)}>
        <View style={styles.backdrop}>
          <View style={[styles.modal, { maxHeight: '75%' }]}>
            <View style={styles.rowBetween}>
              <Text style={styles.modalTitle}>Sync log</Text>
              <TouchableOpacity onPress={() => setLogs(null)} accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.muted} />
              </TouchableOpacity>
            </View>
            <ScrollView>
              {logs?.length === 0 ? <Text style={styles.muted}>No sync activity yet.</Text> : null}
              {logs?.map((l) => (
                <View key={l.id} style={styles.logRow}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.bold}>{l.operation}</Text>
                    <Text
                      style={[
                        styles.pill,
                        l.status === 'success' ? styles.pillGreen : l.status === 'skipped' ? styles.pillAmber : styles.pillRed,
                      ]}
                    >
                      {l.status}
                    </Text>
                  </View>
                  {l.message ? <Text style={styles.muted}>{l.message}</Text> : null}
                  <Text style={styles.small}>{when(l.createdAt)}</Text>
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  )
}

function ExportStatus({ status }: { status: DataExportView['status'] }) {
  const tone =
    status === 'ready' ? styles.pillGreen : status === 'failed' ? styles.pillRed : status === 'expired' ? null : styles.pillBlue
  return <Text style={[styles.pill, tone]}>{status.charAt(0).toUpperCase() + status.slice(1)}</Text>
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl, gap: space.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  intro: { fontSize: 14, color: colors.textSecondary, lineHeight: 20 },
  note: { backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, borderRadius: radii.md, padding: space.md },
  noteText: { fontSize: 13, color: '#1e40af', lineHeight: 18 },
  success: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.successMuted,
    borderRadius: radii.md,
    padding: space.md,
  },
  successText: { flex: 1, fontSize: 13, color: colors.success, fontWeight: '600' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg },
  sectionTitle: { fontSize: 17, fontWeight: '800', color: colors.text, marginTop: space.lg },
  sectionHint: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    ...shadows.card,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  rowWrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  muted: { fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 18 },
  small: { fontSize: 12, color: colors.muted, marginTop: 2 },
  errorText: { fontSize: 12, color: colors.danger, marginTop: 4 },
  bold: { fontSize: 14, fontWeight: '700', color: colors.text },
  mono: { fontSize: 12, fontFamily: 'Courier', color: colors.textSecondary, marginTop: 2 },
  code: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.text,
    backgroundColor: colors.surface,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  change: { fontSize: 14, color: colors.text, marginTop: 4 },
  strike: { color: colors.muted, textDecorationLine: 'line-through' },
  pill: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textSecondary,
    backgroundColor: colors.surface,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  pillGreen: { color: colors.success, backgroundColor: colors.successMuted },
  pillAmber: { color: colors.warning, backgroundColor: colors.warningMuted },
  pillRed: { color: colors.danger, backgroundColor: colors.dangerMuted },
  pillBlue: { color: '#1d4ed8', backgroundColor: '#dbeafe' },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  primaryBtn: { backgroundColor: colors.primary, paddingVertical: 8, paddingHorizontal: space.md, borderRadius: radii.md },
  primaryText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  approveBtn: { backgroundColor: colors.success },
  outlineBtn: {
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    paddingHorizontal: space.md,
    borderRadius: radii.md,
  },
  outlineText: { color: colors.text, fontWeight: '600', fontSize: 14 },
  dangerBtn: { borderColor: '#fecaca' },
  dangerText: { color: colors.danger, fontWeight: '600', fontSize: 14 },
  selfStart: { alignSelf: 'flex-start', marginTop: space.sm },
  disabled: { opacity: 0.5 },
  docs: { flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 'auto' },
  cursorInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: space.md,
    paddingVertical: 8,
    minWidth: 120,
    color: colors.text,
    fontSize: 14,
  },
  listItem: { paddingVertical: space.md },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.sm },
  webLinkText: { fontSize: 13, fontWeight: '700', color: colors.primaryDark },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', padding: space.lg },
  modal: { backgroundColor: colors.card, borderRadius: radii.xl, padding: space.xl, gap: space.md },
  modalTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  warn: { backgroundColor: colors.warningMuted, borderRadius: radii.md, padding: space.md },
  warnText: { fontSize: 13, color: colors.warning, lineHeight: 18 },
  token: {
    fontFamily: 'Courier',
    fontSize: 13,
    color: colors.text,
    backgroundColor: colors.surface,
    padding: space.md,
    borderRadius: radii.md,
  },
  logRow: { backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, marginTop: space.sm },
})
