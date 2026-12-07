/**
 * Bulk case import, mirroring the web Intake > Import cases flow: pick CSV,
 * Excel or JSON exports, check the column mapping against the server's read
 * of the file, preview what the import would do, then commit.
 */
import { useState } from 'react'
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import * as DocumentPicker from 'expo-document-picker'
import {
  commitCaseImport,
  getApiErrorMessage,
  parseImportPreview,
  previewCaseImport,
  type ImportFileAsset,
  type ImportFilePreview,
  type ImportOptions,
  type ImportPreview,
} from '../../src/lib/api'
import { useAttorneyDashboardData } from '../../src/contexts/AttorneyDashboardContext'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { IMPORT_MIME_TYPES, IMPORT_SOURCES, INCLUDE_OPTIONS, MAP_FIELDS, describeImportResult, guessMapping } from '../../src/lib/intake'
import { webLink } from '../../src/lib/legalLinks'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

type IncludeKey = (typeof INCLUDE_OPTIONS)[number]['key']

export default function ImportCasesScreen() {
  const { data, refresh } = useAttorneyDashboardData()
  const imported = ((data || {}) as Record<string, any>).importedCaseManagement as
    | { importedCases?: number; pendingImports?: number; latestImportAt?: string | null; bySource?: Record<string, number> }
    | undefined

  const [files, setFiles] = useState<ImportFileAsset[]>([])
  const [source, setSource] = useState<string>('spreadsheet')
  const [include, setInclude] = useState<Record<IncludeKey, boolean>>({ includeHistory: true, includeTasks: true, includeMedical: true })
  const [sendInvites, setSendInvites] = useState(false)
  const [notes, setNotes] = useState('')
  const [parsed, setParsed] = useState<ImportFilePreview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [editingField, setEditingField] = useState<string | null>(null)
  const [busy, setBusy] = useState<'pick' | 'preview' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [plan, setPlan] = useState<ImportPreview | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const sourceLabel = IMPORT_SOURCES.find((s) => s.value === source)?.label ?? source

  const options = (): ImportOptions => {
    const clean = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v))
    return { source, ...include, notes: notes.trim() || undefined, mapping: Object.keys(clean).length ? clean : undefined, sendInvites }
  }

  async function readFiles(next: ImportFileAsset[]) {
    setFiles(next)
    setPlan(null)
    setResult(null)
    if (next.length === 0) {
      setParsed(null)
      setMapping({})
      return
    }
    setBusy('pick')
    try {
      const p = await parseImportPreview(next)
      setParsed(p)
      setMapping(p.headers.length ? guessMapping(p.headers) : {})
    } catch (err) {
      setParsed({ fileName: next[0].name, headers: [], rows: [], unsupported: getApiErrorMessage(err), isMatterPackage: false })
      setMapping({})
    } finally {
      setBusy(null)
    }
  }

  async function pick() {
    setError(null)
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: IMPORT_MIME_TYPES })
    if (res.canceled || !res.assets?.length) return
    const seen = new Set(files.map((f) => f.name))
    const added = res.assets.filter((a) => !seen.has(a.name)).map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType }))
    await readFiles([...files, ...added])
  }

  async function preview() {
    if (files.length === 0) return setError('Add at least one file to import.')
    setBusy('preview')
    setError(null)
    setPlan(null)
    setResult(null)
    try {
      setPlan(await previewCaseImport(files, options()))
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function commit() {
    setBusy('import')
    setError(null)
    try {
      const data = await commitCaseImport(files, options())
      setResult(describeImportResult(data, sourceLabel))
      setPlan(null)
      setFiles([])
      setParsed(null)
      setMapping({})
      void refresh({ force: true, silent: true })
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Import cases</Text>
      <Text style={styles.subtitle}>Bring cases over from your case management system. Nothing is created until you confirm the preview.</Text>

      {imported && (imported.importedCases || imported.pendingImports) ? (
        <View style={styles.card}>
          <Text style={styles.label}>Imported so far</Text>
          <Text style={styles.stat}>
            {imported.importedCases ?? 0} case{imported.importedCases === 1 ? '' : 's'}
            {imported.pendingImports ? ` · ${imported.pendingImports} pending` : ''}
          </Text>
          {imported.bySource && Object.keys(imported.bySource).length ? (
            <Text style={styles.helper}>
              {Object.entries(imported.bySource)
                .map(([k, v]) => `${IMPORT_SOURCES.find((s) => s.value === k)?.label ?? k}: ${v}`)
                .join(' · ')}
            </Text>
          ) : null}
          {imported.latestImportAt ? <Text style={styles.helper}>Last import {new Date(imported.latestImportAt).toLocaleDateString()}</Text> : null}
        </View>
      ) : null}

      {error ? <InlineErrorBanner message={error} onAction={() => setError(null)} actionLabel="Dismiss" /> : null}
      {result ? (
        <View style={styles.success}>
          <Ionicons name="checkmark-circle-outline" size={18} color={colors.success} />
          <Text style={styles.successText}>{result}</Text>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.label}>Source</Text>
        <View style={styles.pills}>
          {IMPORT_SOURCES.map((s) => (
            <TouchableOpacity key={s.value} style={[styles.pill, source === s.value && styles.pillOn]} onPress={() => setSource(s.value)} accessibilityRole="button">
              <Text style={[styles.pillText, source === s.value && styles.pillTextOn]}>{s.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={[styles.label, styles.gap]}>Files</Text>
        <Text style={styles.helper}>CSV, Excel or JSON, one row per case. Related CMS exports can be added together.</Text>
        {files.map((f, i) => (
          <View key={f.name} style={styles.fileRow}>
            <Ionicons name="document-text-outline" size={18} color={colors.textSecondary} />
            <Text style={styles.fileName} numberOfLines={1}>
              {f.name}
            </Text>
            <TouchableOpacity onPress={() => void readFiles(files.filter((_, j) => j !== i))} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityLabel={`Remove ${f.name}`}>
              <Ionicons name="close-circle" size={20} color={colors.muted} />
            </TouchableOpacity>
          </View>
        ))}
        <TouchableOpacity style={styles.secondary} onPress={() => void pick()} disabled={busy !== null} accessibilityRole="button">
          {busy === 'pick' ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.secondaryText}>{files.length ? 'Add more files' : 'Choose files'}</Text>}
        </TouchableOpacity>
        {parsed?.unsupported ? <Text style={styles.warn}>{parsed.unsupported}</Text> : null}
        {parsed?.isMatterPackage ? (
          <Text style={styles.helper}>
            These look like a full matter export (related tables). The phone imports the case rows; for a complete matter migration with history and documents, use the web.
          </Text>
        ) : null}
      </View>

      {parsed && parsed.headers.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.label}>Column mapping</Text>
          <Text style={styles.helper}>
            Read {parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'} from {parsed.fileName}. Tap a field to change which column fills it.
          </Text>
          {MAP_FIELDS.map((field) => (
            <View key={field.key}>
              <TouchableOpacity style={styles.mapRow} onPress={() => setEditingField(editingField === field.key ? null : field.key)} accessibilityRole="button">
                <Text style={styles.mapField}>{field.label}</Text>
                <Text style={[styles.mapValue, !mapping[field.key] && styles.mapUnset]} numberOfLines={1}>
                  {mapping[field.key] || 'Auto-detect'}
                </Text>
                <Ionicons name={editingField === field.key ? 'chevron-down' : 'chevron-forward'} size={16} color={colors.muted} />
              </TouchableOpacity>
              {editingField === field.key ? (
                <View style={[styles.pills, styles.mapChoices]}>
                  {['', ...parsed.headers].map((h) => {
                    const on = (mapping[field.key] || '') === h
                    return (
                      <TouchableOpacity
                        key={h || 'auto'}
                        style={[styles.pill, on && styles.pillOn]}
                        onPress={() => {
                          setMapping((m) => ({ ...m, [field.key]: h }))
                          setEditingField(null)
                          setPlan(null)
                        }}
                      >
                        <Text style={[styles.pillText, on && styles.pillTextOn]}>{h || 'Auto-detect'}</Text>
                      </TouchableOpacity>
                    )
                  })}
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.label}>Include</Text>
        {INCLUDE_OPTIONS.map((o) => (
          <View key={o.key} style={styles.toggleRow}>
            <View style={styles.flex}>
              <Text style={styles.toggleLabel}>{o.label}</Text>
              <Text style={styles.helper}>{o.desc}</Text>
            </View>
            <Switch value={include[o.key]} onValueChange={(v) => setInclude((x) => ({ ...x, [o.key]: v }))} />
          </View>
        ))}
        <View style={styles.toggleRow}>
          <View style={styles.flex}>
            <Text style={styles.toggleLabel}>Invite clients to their portal</Text>
            <Text style={styles.helper}>Email each imported client a link that activates their case portal.</Text>
          </View>
          <Switch value={sendInvites} onValueChange={setSendInvites} />
        </View>
        <Text style={[styles.label, styles.gap]}>Notes (optional)</Text>
        <TextInput style={styles.input} value={notes} onChangeText={setNotes} placeholder="e.g. Q4 Clio migration" placeholderTextColor={colors.muted} />
      </View>

      {plan ? (
        <View style={styles.card}>
          <Text style={styles.label}>Preview</Text>
          <Text style={styles.stat}>
            {plan.willCreateCount} case{plan.willCreateCount === 1 ? '' : 's'} will be created
          </Text>
          {plan.duplicateCount ? <Text style={styles.helper}>{plan.duplicateCount} already on file and will be skipped.</Text> : null}
          {plan.secondMatterCount ? <Text style={styles.helper}>{plan.secondMatterCount} returning client{plan.secondMatterCount === 1 ? '' : 's'} with a new date of loss, imported as separate matters.</Text> : null}
          {plan.skippedCount ? <Text style={styles.warn}>{plan.skippedCount} row{plan.skippedCount === 1 ? '' : 's'} can't be imported.</Text> : null}
          {plan.noEmailCount ? <Text style={styles.warn}>{plan.noEmailCount} row{plan.noEmailCount === 1 ? ' has' : 's have'} no email, so the client can't claim the case.</Text> : null}
          {plan.ambiguousDateCount ? (
            <Text style={styles.warn}>
              {plan.ambiguousDateCount} date{plan.ambiguousDateCount === 1 ? '' : 's'} could be read either way (read month-first). Check them: filing deadlines run from these dates.
            </Text>
          ) : null}
          {plan.unsupportedFiles.map((f) => (
            <Text key={f.name} style={styles.warn}>
              {f.name}: {f.reason || 'not a supported file'}
            </Text>
          ))}
          {plan.preview.slice(0, 8).map((row, i) => (
            <View key={`${row.fileName}:${row.externalId ?? i}`} style={styles.planRow}>
              <Text style={styles.planTitle}>{row.plaintiffName || 'Unnamed client'}</Text>
              <Text style={styles.helper}>{[row.claimType, row.venueState, row.incidentDate, row.externalId ? `#${row.externalId}` : null].filter(Boolean).join(' · ')}</Text>
            </View>
          ))}
          {plan.preview.length > 8 ? <Text style={styles.helper}>and {plan.preview.length - 8} more.</Text> : null}
          {plan.skippedRows.slice(0, 5).map((r, i) => (
            <Text key={`skip-${i}`} style={styles.helper}>
              Skipped {r.externalId ? `#${r.externalId}` : `row in ${r.fileName}`}: {r.reason}
            </Text>
          ))}
          <TouchableOpacity
            style={[styles.primary, (busy !== null || plan.willCreateCount === 0) && styles.disabled]}
            onPress={() => void commit()}
            disabled={busy !== null || plan.willCreateCount === 0}
            accessibilityRole="button"
          >
            {busy === 'import' ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Import {plan.willCreateCount} case{plan.willCreateCount === 1 ? '' : 's'}</Text>}
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={[styles.primary, (busy !== null || files.length === 0) && styles.disabled]} onPress={() => void preview()} disabled={busy !== null || files.length === 0} accessibilityRole="button">
          {busy === 'preview' ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Preview import</Text>}
        </TouchableOpacity>
      )}

      <TouchableOpacity style={styles.secondary} onPress={() => router.push('/(app)/manual-case')} accessibilityRole="button">
        <Text style={styles.secondaryText}>Add one case by hand</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.webLink} onPress={() => void Linking.openURL(webLink('/attorney-dashboard/leadgen/intake'))} accessibilityRole="link">
        <Ionicons name="open-outline" size={14} color={colors.primary} />
        <Text style={styles.webLinkText}>Caseload sync and matter migration on the web</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl * 2, gap: space.md },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  card: { backgroundColor: colors.card, borderRadius: radii.xl, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm, ...shadows.card },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  gap: { marginTop: space.sm },
  helper: { fontSize: 13, lineHeight: 18, color: colors.textSecondary },
  warn: { fontSize: 13, lineHeight: 18, color: '#a16207', fontWeight: '600' },
  stat: { fontSize: 20, fontWeight: '800', color: colors.text },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: { paddingHorizontal: space.md, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { fontSize: 13, fontWeight: '700', color: colors.text },
  pillTextOn: { color: '#fff' },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6 },
  fileName: { flex: 1, fontSize: 14, color: colors.text },
  mapRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.border },
  mapField: { width: 110, fontSize: 14, fontWeight: '700', color: colors.text },
  mapValue: { flex: 1, fontSize: 14, color: colors.text },
  mapUnset: { color: colors.muted },
  mapChoices: { paddingVertical: space.sm },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 6 },
  toggleLabel: { fontSize: 15, fontWeight: '700', color: colors.text },
  flex: { flex: 1 },
  input: { minHeight: 46, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, paddingHorizontal: space.md, color: colors.text, fontSize: 15, backgroundColor: colors.surface },
  planRow: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6 },
  planTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  primary: { minHeight: 54, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.55 },
  secondary: { minHeight: 48, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: colors.text, fontSize: 15, fontWeight: '800' },
  success: { flexDirection: 'row', gap: space.sm, padding: space.md, borderRadius: radii.md, backgroundColor: colors.successMuted },
  successText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 4, justifyContent: 'center', minHeight: 44 },
  webLinkText: { fontSize: 13, fontWeight: '700', color: colors.primary },
})
