/**
 * Pieces of the firm template editor on the phone: the merge-field palette,
 * warnings for fields that would be sent as blanks, the filled preview (sample
 * data or a real case), the attached Word file's check, and the change history.
 */
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  getFirmTemplateVersions,
  getFirmTemplateWordText,
  getTemplateCaseValues,
  getTemplatePreviewCases,
  restoreFirmTemplateVersion,
  type FirmTemplate,
  type FirmTemplateVersion,
  type TemplatePreviewCase,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { formatClaimType } from '../../lib/formatLead'
import { fillTemplate, suggestToken, tokenGroups, unknownTokens, usedTokens, type TokenScope } from '../../lib/templateTokens'
import { Notice, PrimaryButton } from '../SettingsUi'
import { FirmSheet, TextAction, firmStyles } from './FirmUi'
import { colors, radii, space } from '../../theme/tokens'

export function isWordFile(fileName: string | null | undefined, fileMime: string | null | undefined): boolean {
  return fileMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || /\.docx$/i.test(fileName || '')
}

/** Tap a field to insert it at the cursor in the body. */
export function TokenPalette({ scope, onInsert }: { scope: TokenScope | null; onInsert: (key: string) => void }) {
  const [open, setOpen] = useState(false)
  const groups = useMemo(() => tokenGroups(scope), [scope])
  if (!scope) return null
  return (
    <View style={styles.box}>
      <TouchableOpacity style={firmStyles.rowBetween} onPress={() => setOpen((v) => !v)} accessibilityRole="button">
        <Text style={styles.label}>INSERT A MERGE FIELD</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} />
      </TouchableOpacity>
      {open
        ? groups.map(({ group, tokens }) => (
            <View key={group} style={{ gap: space.xs }}>
              <Text style={firmStyles.small}>{group}</Text>
              <View style={firmStyles.wrap}>
                {tokens.map((t) => (
                  <TouchableOpacity key={t.key} style={styles.chip} onPress={() => onInsert(t.key)} accessibilityLabel={`Insert ${t.label}`}>
                    <Text style={styles.chipText}>{t.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ))
        : null}
    </View>
  )
}

/** Fields that would be sent as a blank, each with a one-tap fix when one is close. */
export function UnknownTokensNotice({
  unknown,
  scope,
  intro,
  onReplace,
  footer,
}: {
  unknown: string[]
  scope: TokenScope | null
  intro: string
  onReplace?: (from: string, to: string) => void
  footer?: string
}) {
  if (!unknown.length) return null
  return (
    <View style={styles.warn}>
      <View style={firmStyles.wrap}>
        <Ionicons name="warning-outline" size={16} color={colors.warning} />
        <Text style={[styles.warnText, styles.bold, firmStyles.flex]}>{intro}</Text>
      </View>
      {unknown.map((token) => {
        const suggestion = scope ? suggestToken(token, scope.tokens) : null
        return (
          <View key={token} style={firmStyles.wrap}>
            <Text style={[firmStyles.mono, styles.warnText]}>{`{{${token}}}`}</Text>
            {suggestion ? (
              onReplace ? (
                <TextAction label={`Change to {{${suggestion}}}`} onPress={() => onReplace(token, suggestion)} />
              ) : (
                <Text style={styles.warnText}>did you mean {`{{${suggestion}}}`}?</Text>
              )
            ) : null}
          </View>
        )
      })}
      {footer ? <Text style={styles.warnText}>{footer}</Text> : null}
    </View>
  )
}

/** Choose sample data or one of the firm's cases, searching the server by client name or email. */
function CaseSearch({ picked, onPick }: { picked: TemplatePreviewCase | null; onPick: (c: TemplatePreviewCase | null) => void }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TemplatePreviewCase[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const t = setTimeout(
      () => {
        getTemplatePreviewCases(query.trim() || undefined)
          .then((cases) => {
            if (!cancelled) {
              setResults(cases)
              setFailed(false)
            }
          })
          .catch(() => !cancelled && setFailed(true))
      },
      query ? 300 : 0
    )
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [open, query])

  if (!open) {
    return (
      <TouchableOpacity style={styles.picker} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Preview with">
        <Ionicons name="person-outline" size={16} color={colors.textSecondary} />
        <Text style={[styles.pickerText, firmStyles.flex]} numberOfLines={1}>
          {picked ? picked.name : 'Sample client'}
        </Text>
        <Text style={styles.link}>Change</Text>
      </TouchableOpacity>
    )
  }
  return (
    <View style={styles.searchBox}>
      <View style={styles.searchRow}>
        <Ionicons name="search" size={16} color={colors.muted} />
        <TextInput
          autoFocus
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search clients by name or email"
          placeholderTextColor={colors.muted}
          autoCorrect={false}
        />
        <TextAction label="Cancel" onPress={() => setOpen(false)} />
      </View>
      <TouchableOpacity
        style={styles.result}
        onPress={() => {
          onPick(null)
          setOpen(false)
        }}
      >
        <Text style={[styles.resultText, !picked && styles.bold]}>Sample client</Text>
      </TouchableOpacity>
      {failed ? <Text style={[firmStyles.small, styles.pad]}>Cases could not be loaded.</Text> : null}
      {!failed && results === null ? <ActivityIndicator color={colors.primary} style={styles.pad} /> : null}
      {!failed && results?.length === 0 ? (
        <Text style={[firmStyles.small, styles.pad]}>{query.trim() ? `No client matches “${query.trim()}”.` : 'No cases to preview with.'}</Text>
      ) : null}
      {results?.slice(0, 25).map((c) => (
        <TouchableOpacity
          key={c.leadId}
          style={styles.result}
          onPress={() => {
            onPick(c)
            setOpen(false)
          }}
        >
          <Text style={[styles.resultText, picked?.leadId === c.leadId && styles.bold]} numberOfLines={1}>
            {c.name}
            {c.claimType ? <Text style={firmStyles.small}>{` · ${formatClaimType(c.claimType)}`}</Text> : null}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  )
}

/** The body filled with sample data or a chosen case's values. */
export function FilledPreview({
  body,
  scope,
  documentType,
  letterUse,
}: {
  body: string
  scope: TokenScope | null
  documentType: string | null
  letterUse: string | null
}) {
  const [picked, setPicked] = useState<TemplatePreviewCase | null>(null)
  const [values, setValues] = useState<Record<string, string> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!picked) {
      setValues(null)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    getTemplateCaseValues({ leadId: picked.leadId, documentType, letterUse })
      .then((v) => !cancelled && setValues(v))
      .catch(() => {
        if (!cancelled) {
          setValues(null)
          setError('This case’s details could not be loaded.')
        }
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [picked, documentType, letterUse])

  const parts = useMemo(() => fillTemplate(body, scope, picked ? values : null), [body, scope, picked, values])

  return (
    <View style={styles.box}>
      <Text style={styles.label}>{picked ? 'PREVIEW WITH THIS CASE' : 'PREVIEW WITH SAMPLE CLIENT DATA'}</Text>
      <CaseSearch picked={picked} onPick={setPicked} />
      {error ? <Notice tone="danger" text={error} /> : null}
      {picked && values ? <Text style={firmStyles.small}>[Bracketed] fields have no value on this case yet. Letter recipient fields are filled when the letter is written.</Text> : null}
      <View style={styles.page}>
        {loading ? (
          <ActivityIndicator color={colors.primary} />
        ) : body.trim() ? (
          <Text style={styles.pageText}>
            {parts.map((p, i) => (
              <Text
                key={i}
                style={p.kind === 'value' ? styles.filled : p.kind === 'missing' ? styles.missing : p.kind === 'blank' ? styles.blank : undefined}
              >
                {p.text}
              </Text>
            ))}
          </Text>
        ) : (
          <Text style={firmStyles.small}>The filled document appears here.</Text>
        )}
      </View>
    </View>
  )
}

/** The attached Word file read as it is when sent: its merge fields checked, and a filled preview. */
export function WordFileCheck({
  templateId,
  fileKey,
  scope,
  documentType,
  letterUse,
}: {
  templateId: string
  fileKey: string
  scope: TokenScope | null
  documentType: string | null
  letterUse: string | null
}) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showPreview, setShowPreview] = useState(false)

  useEffect(() => {
    let cancelled = false
    setText(null)
    setError(null)
    getFirmTemplateWordText(templateId)
      .then((t) => !cancelled && setText(t))
      .catch((err) => !cancelled && setError(getApiErrorMessage(err) || 'The Word file could not be read.'))
    return () => {
      cancelled = true
    }
  }, [templateId, fileKey])

  const unknown = useMemo(() => (text ? unknownTokens(text, scope) : []), [text, scope])
  const used = useMemo(() => (text ? usedTokens(text) : []), [text])

  if (error) return <Notice tone="danger" text={error} />
  if (text === null) return <ActivityIndicator color={colors.primary} />
  return (
    <View style={{ gap: space.sm }}>
      {unknown.length ? (
        <UnknownTokensNotice
          unknown={unknown}
          scope={scope}
          intro={`The Word file has ${unknown.length === 1 ? 'a merge field' : 'merge fields'} that would be sent as a blank`}
          footer={`Correct ${unknown.length === 1 ? 'it' : 'them'} in Word, then use Replace file to upload it again.`}
        />
      ) : used.length ? (
        <Text style={[firmStyles.small, { color: colors.success }]}>
          All {used.length} merge field{used.length === 1 ? '' : 's'} in the Word file are recognized.
        </Text>
      ) : (
        <Text style={firmStyles.small}>
          No merge fields found in the Word file.{documentType ? ' A "Key terms" page with the case details goes in front of it when sent.' : ''}
        </Text>
      )}
      <TextAction label={showPreview ? 'Hide the Word file preview' : 'Preview the Word file as it will be sent'} onPress={() => setShowPreview((v) => !v)} />
      {showPreview ? <FilledPreview body={text} scope={scope} documentType={documentType} letterUse={letterUse} /> : null}
    </View>
  )
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Who changed the template and when, how often each version was sent, and restoring one. */
export function TemplateHistorySheet({
  template,
  canRestore,
  onClose,
  onRestored,
}: {
  template: FirmTemplate
  canRestore: boolean
  onClose: () => void
  onRestored: (template: FirmTemplate) => void
}) {
  const [versions, setVersions] = useState<FirmTemplateVersion[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)

  useEffect(() => {
    getFirmTemplateVersions(template.id)
      .then(setVersions)
      .catch(() => setError('The history could not be loaded.'))
  }, [template.id])

  const restore = (v: FirmTemplateVersion) =>
    Alert.alert(
      `Restore version ${v.version}?`,
      'The template’s wording and settings go back to this version. The current version stays in the history, so this can be undone. The attached file is not changed.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          onPress: () => {
            setRestoring(true)
            restoreFirmTemplateVersion(template.id, v.id)
              .then(onRestored)
              .catch((err) => {
                setError(getApiErrorMessage(err) || 'The version could not be restored.')
                setRestoring(false)
              })
          },
        },
      ]
    )

  return (
    <FirmSheet visible title="History" subtitle={template.name} onClose={onClose}>
      {error ? <Notice tone="danger" text={error} /> : null}
      {!versions && !error ? <ActivityIndicator color={colors.primary} /> : null}
      {versions?.length === 0 ? <Text style={firmStyles.muted}>No changes recorded yet. History starts with the next save.</Text> : null}
      {versions?.map((v, i) => {
        const expanded = openId === v.id
        return (
          <View key={v.id} style={styles.version}>
            <TouchableOpacity onPress={() => setOpenId(expanded ? null : v.id)} accessibilityRole="button">
              <View style={firmStyles.rowBetween}>
                <Text style={firmStyles.strong}>Version {v.version}</Text>
                <View style={firmStyles.wrap}>
                  {i === 0 ? <Text style={styles.current}>Current</Text> : null}
                  <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} />
                </View>
              </View>
              <Text style={firmStyles.muted}>{v.summary}</Text>
              <Text style={firmStyles.small}>
                {v.createdByName ? `${v.createdByName} · ` : ''}
                {when(v.createdAt)}
              </Text>
              {v.sentCount > 0 ? (
                <Text style={[firmStyles.small, styles.sent]}>
                  Sent for signature {v.sentCount} time{v.sentCount === 1 ? '' : 's'}
                </Text>
              ) : null}
            </TouchableOpacity>
            {expanded ? (
              <View style={{ gap: space.sm }}>
                <View style={styles.page}>
                  <Text style={[firmStyles.mono, styles.pageText]}>{v.body || '(No body text)'}</Text>
                </View>
                {canRestore && i > 0 ? (
                  <PrimaryButton tone="secondary" icon="refresh-outline" label={`Restore version ${v.version}`} busy={restoring} onPress={() => restore(v)} />
                ) : null}
              </View>
            ) : null}
          </View>
        )
      })}
    </FirmSheet>
  )
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, gap: space.sm, backgroundColor: colors.card },
  label: { fontSize: 11, fontWeight: '800', color: colors.muted, letterSpacing: 0.6 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: space.sm, paddingVertical: 6, backgroundColor: colors.surface },
  chipText: { fontSize: 13, color: colors.text },
  warn: { borderRadius: radii.md, padding: space.md, gap: space.xs, backgroundColor: colors.warningMuted, borderWidth: 1, borderColor: colors.warning },
  warnText: { fontSize: 12, color: colors.text },
  bold: { fontWeight: '700' },
  picker: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, paddingHorizontal: space.md, paddingVertical: 10 },
  pickerText: { fontSize: 14, color: colors.text },
  link: { fontSize: 13, fontWeight: '600', color: colors.primary },
  searchBox: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, overflow: 'hidden' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, backgroundColor: colors.surface },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 14, color: colors.text },
  result: { paddingHorizontal: space.md, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  resultText: { fontSize: 14, color: colors.text },
  pad: { padding: space.md },
  page: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, padding: space.md, backgroundColor: colors.surface },
  pageText: { fontSize: 13, lineHeight: 19, color: colors.text },
  filled: { color: colors.primaryDark, fontWeight: '600' },
  missing: { color: colors.warning, fontWeight: '600' },
  blank: { color: colors.warning },
  version: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, gap: space.xs, backgroundColor: colors.card },
  current: { fontSize: 11, fontWeight: '700', color: colors.success },
  sent: { color: colors.primaryDark, fontWeight: '600' },
})
