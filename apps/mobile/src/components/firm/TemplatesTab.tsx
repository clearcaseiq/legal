import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as DocumentPicker from 'expo-document-picker'
import {
  createFirmDemandStyle,
  createFirmTemplate,
  deleteFirmDemandStyle,
  deleteFirmTemplate,
  getFirmDemandStyles,
  getFirmTemplates,
  previewFirmTemplate,
  removeFirmTemplateFile,
  seedRecommendedFirmTemplates,
  sendFirmTemplateForSignature,
  updateFirmDemandStyle,
  updateFirmTemplate,
  uploadFirmTemplateFile,
  type DemandStyle,
  type DemandStyleConfig,
  type DemandStylesResponse,
  type FirmTemplate,
  type FirmTemplatesResponse,
  type LetterUse,
  getTemplateTokenCatalog,
  type TemplateTokenCatalog,
} from '../../lib/firmApi'
import { insertToken, replaceToken, tokenScope, unknownTokens } from '../../lib/templateTokens'
import { FilledPreview, TemplateHistorySheet, TokenPalette, UnknownTokensNotice, WordFileCheck, isWordFile } from './TemplateEditorParts'
import { getApiErrorMessage, getEsignProviders } from '../../lib/api'
import { formatClaimType } from '../../lib/formatLead'
import { webLink } from '../../lib/legalLinks'
import {
  BASE_TEMPLATE_TOKENS,
  clampResponseDays,
  DEMAND_TONES,
  demandStyleSummary,
  DOCUMENT_TYPE_OPTIONS,
  formatBytes,
  importKind,
  LETTER_USE_OPTIONS,
  letterTokenNote,
  letterTokens,
  moveItem,
  splitDemandSections,
  templateBlockedReason,
  withDemandSections,
} from '../../lib/firmWorkflows'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { LabeledInput, Notice, Pill, PrimaryButton, SettingsCard } from '../SettingsUi'
import { FirmSheet, GroupLabel, IconAction, TextAction, ToggleRow, firmStyles } from './FirmUi'
import { colors, radii, space } from '../../theme/tokens'

const IMPORT_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
]
const SOURCE_TYPES = IMPORT_TYPES.slice(0, 3)

type PickedFile = { uri: string; name: string; mimeType?: string | null }

async function importOne(file: PickedFile): Promise<FirmTemplate> {
  const { baseName, isText } = importKind(file.name, file.mimeType)
  if (isText) {
    const text = await (await fetch(file.uri)).text()
    // Imported text is kept as written; the editor flags its unknown merge fields.
    return createFirmTemplate({ name: baseName, category: 'other', body: text, allowUnknownTokens: true })
  }
  const created = await createFirmTemplate({ name: baseName, category: 'other' })
  return uploadFirmTemplateFile(created.id, { uri: file.uri, name: file.name, mimeType: file.mimeType || undefined })
}

export function TemplatesTab() {
  const [data, setData] = useState<FirmTemplatesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<FirmTemplate | 'new' | null>(null)
  const [sending, setSending] = useState<FirmTemplate | null>(null)
  const [seeding, setSeeding] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [esignConfigured, setEsignConfigured] = useState<boolean | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    getEsignProviders()
      .then((providers) => setEsignConfigured(providers.some((p) => p.configured)))
      .catch(() => setEsignConfigured(true))
  }, [])

  const load = useCallback(() => {
    setLoading(true)
    getFirmTemplates()
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const canManage = data?.canManage ?? false
  const categories = data?.categories ?? []
  const hasRecipients = (data?.recipients?.length ?? 0) > 0

  const grouped = useMemo(() => {
    const templates = data?.templates ?? []
    return categories.map((c) => ({ ...c, items: templates.filter((t) => t.category === c.key) })).filter((g) => g.items.length > 0)
  }, [data, categories])

  const seed = async () => {
    setSeeding(true)
    try {
      const res = await seedRecommendedFirmTemplates()
      setData((prev) => (prev ? { ...prev, templates: res.templates } : prev))
    } catch (err) {
      setImportError(getApiErrorMessage(err) || 'Failed to add the recommended templates.')
    } finally {
      setSeeding(false)
    }
  }

  const onImport = async () => {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: IMPORT_TYPES })
    if (res.canceled || !res.assets?.length) return
    const files = res.assets
    setImporting(true)
    setImportError(null)
    let last: FirmTemplate | null = null
    let ok = 0
    const failed: string[] = []
    for (let i = 0; i < files.length; i++) {
      setImportStatus(`Importing ${i + 1} of ${files.length}…`)
      try {
        last = await importOne(files[i])
        ok += 1
      } catch {
        failed.push(files[i].name)
      }
    }
    setImporting(false)
    setImportStatus(null)
    if (failed.length) setImportError(`Imported ${ok} of ${files.length}. Couldn't import: ${failed.join(', ')}. Use PDF, Word, or .txt/.md files.`)
    load()
    if (ok === 1 && files.length === 1 && last) setEditing(last)
  }

  const confirmDelete = (t: FirmTemplate) =>
    Alert.alert('Delete this template?', `“${t.name}” will be removed for everyone at your firm. This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete template',
        style: 'destructive',
        onPress: () => {
          setBusyId(t.id)
          deleteFirmTemplate(t.id)
            .then(load)
            .catch((err) => setImportError(getApiErrorMessage(err) || 'Failed to delete template.'))
            .finally(() => setBusyId(null))
        },
      },
    ])

  return (
    <View>
      <SettingsCard icon="document-text-outline" title="Firm templates">
        <Text style={firmStyles.muted}>
          Reusable firm documents: retainers, HIPAA authorizations, intake packages, and more. Import files, or start from the recommended set. Attach a PDF to send it for
          signature.
        </Text>
        {canManage ? (
          <View style={firmStyles.wrap}>
            <PrimaryButton label="New template" icon="add" onPress={() => setEditing('new')} />
            <PrimaryButton tone="secondary" label={importing ? importStatus || 'Importing…' : 'Import'} icon="cloud-upload-outline" busy={importing} onPress={() => void onImport()} />
            <PrimaryButton tone="secondary" label={seeding ? 'Adding…' : 'Add recommended'} icon="sparkles-outline" busy={seeding} onPress={() => void seed()} />
          </View>
        ) : null}
        {importError ? <Notice tone="danger" text={importError} /> : null}
        {loading ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: space.lg }} />
        ) : !data || data.templates.length === 0 ? (
          <Text style={firmStyles.muted}>No templates yet. Add the recommended starter set or create your own.</Text>
        ) : (
          grouped.map((group) => (
            <View key={group.key}>
              <GroupLabel>{group.label}</GroupLabel>
              {group.items.map((t) => {
                const blocked = templateBlockedReason(t, esignConfigured, hasRecipients)
                return (
                  <View key={t.id} style={styles.templateRow}>
                    <View style={firmStyles.wrap}>
                      <Ionicons name="document-text-outline" size={16} color={colors.primary} />
                      <Text style={[firmStyles.strong, firmStyles.flex]}>{t.name}</Text>
                      {!t.isActive ? <Pill label="Inactive" /> : null}
                      {t.hasFile ? <Pill label={t.isPdf ? 'PDF' : 'DOCX'} tone={t.isPdf ? 'success' : 'brand'} /> : <Pill label="Text only" />}
                    </View>
                    {t.description ? <Text style={firmStyles.small}>{t.description}</Text> : null}
                    {t.fileName ? (
                      <Text style={firmStyles.small}>
                        📎 {t.fileName}
                        {t.fileSize ? ` · ${formatBytes(t.fileSize)}` : ''}
                      </Text>
                    ) : null}
                    {canManage ? (
                      <View style={styles.rowActions}>
                        <PrimaryButton tone="secondary" label="Send for signature" icon="send-outline" disabled={!!blocked} onPress={() => setSending(t)} />
                        <View style={firmStyles.flex} />
                        <IconAction icon="create-outline" label="Edit" onPress={() => setEditing(t)} />
                        <IconAction icon="trash-outline" label="Delete" tone="danger" disabled={busyId === t.id} onPress={() => confirmDelete(t)} />
                      </View>
                    ) : null}
                    {blocked && canManage ? <Text style={firmStyles.small}>{blocked}</Text> : null}
                  </View>
                )
              })}
            </View>
          ))
        )}
      </SettingsCard>

      <DemandStylesCard />

      {editing && data ? (
        <TemplateFormSheet
          value={editing === 'new' ? null : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
          }}
          onUpdated={load}
        />
      ) : null}
      {sending && data ? <SendSignatureSheet template={sending} recipients={data.recipients} providers={data.providers} onClose={() => setSending(null)} /> : null}
    </View>
  )
}

type PickerKind = 'category' | 'documentType' | 'letterUse' | null

function TemplateFormSheet({
  value,
  categories,
  onClose,
  onSaved,
  onUpdated,
}: {
  value: FirmTemplate | null
  categories: Array<{ key: string; label: string }>
  onClose: () => void
  onSaved: () => void
  onUpdated: () => void
}) {
  const [name, setName] = useState(value?.name ?? '')
  const [category, setCategory] = useState(value?.category ?? 'other')
  const [description, setDescription] = useState(value?.description ?? '')
  const [body, setBody] = useState(value?.body ?? '')
  const [isActive, setIsActive] = useState(value?.isActive ?? true)
  const [documentType, setDocumentType] = useState(value?.documentType ?? '')
  const [letterUse, setLetterUse] = useState<LetterUse | ''>(value?.letterUse ?? '')
  const [letterDefault, setLetterDefault] = useState(value?.letterDefault ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [latest, setLatest] = useState<FirmTemplate | null>(value)
  const [fileBusy, setFileBusy] = useState(false)
  const [picker, setPicker] = useState<PickerKind>(null)
  const [allowUnknown, setAllowUnknown] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const placedCount = latest?.signatureFields?.length ?? 0
  const canPlaceFields = Boolean(latest?.hasFile && latest?.isPdf)

  const [catalog, setCatalog] = useState<TemplateTokenCatalog | null>(null)
  useEffect(() => {
    getTemplateTokenCatalog()
      .then(setCatalog)
      .catch(() => setCatalog(null))
  }, [])
  const scope = useMemo(() => tokenScope(catalog, documentType, letterUse), [catalog, documentType, letterUse])
  const unknown = useMemo(() => unknownTokens(body, scope), [body, scope])
  useEffect(() => {
    if (unknown.length === 0) setAllowUnknown(false)
  }, [unknown.length])

  const [baseline, setBaseline] = useState(() => JSON.stringify([value?.name ?? '', value?.category ?? 'other', value?.description ?? '', value?.body ?? '', value?.isActive ?? true, value?.documentType ?? '', value?.letterUse ?? '', value?.letterDefault ?? false]))
  const dirty = JSON.stringify([name, category, description, body, isActive, documentType, letterUse, letterDefault]) !== baseline

  const close = () => {
    if (!dirty) return onClose()
    Alert.alert('Discard your changes?', 'Your edits to this template have not been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard changes', style: 'destructive', onPress: onClose },
    ])
  }

  const insert = (key: string) => {
    const next = insertToken(body, key, selection)
    setBody(next.text)
    setSelection({ start: next.cursor, end: next.cursor })
  }

  const save = async () => {
    if (!name.trim()) return setError('A template name is required')
    if (unknown.length && !allowUnknown) return setError('Fix the unrecognized merge fields, or turn on "Save anyway" to send them as blanks.')
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: name.trim(),
        category,
        description: description.trim() || null,
        body: body || null,
        isActive,
        documentType: documentType || null,
        letterUse: letterUse || null,
        letterDefault: Boolean(letterUse) && letterDefault,
        allowUnknownTokens: allowUnknown,
      }
      if (value) await updateFirmTemplate(value.id, payload)
      else await createFirmTemplate(payload)
      onSaved()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to save template')
      setSaving(false)
    }
  }

  const pickFile = async () => {
    if (!value) return
    const res = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true, type: SOURCE_TYPES })
    const asset = res.canceled ? null : res.assets?.[0]
    if (!asset) return
    setFileBusy(true)
    setError(null)
    try {
      setLatest(await uploadFirmTemplateFile(value.id, { uri: asset.uri, name: asset.name, mimeType: asset.mimeType || undefined }))
      onUpdated()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to upload file')
    } finally {
      setFileBusy(false)
    }
  }

  const clearFile = async () => {
    if (!value) return
    setFileBusy(true)
    try {
      setLatest(await removeFirmTemplateFile(value.id))
      onUpdated()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to remove file')
    } finally {
      setFileBusy(false)
    }
  }

  return (
    <FirmSheet
      visible
      title={value ? 'Edit template' : 'New template'}
      onClose={close}
      footer={
        <PrimaryButton
          label={saving ? 'Saving…' : value ? 'Save changes' : 'Create template'}
          onPress={() => void save()}
          busy={saving}
          disabled={unknown.length > 0 && !allowUnknown}
        />
      }
    >
      {error ? <Notice tone="danger" text={error} /> : null}
      {value ? (
        <View style={styles.historyRow}>
          <TextAction label="History" onPress={() => setHistoryOpen(true)} />
        </View>
      ) : null}
      <LabeledInput label="Name" value={name} onChangeText={setName} placeholder="e.g. Contingency Fee Agreement" />
      <PickerField label="Category" value={categories.find((c) => c.key === category)?.label || category} onPress={() => setPicker('category')} />
      <PickerField label="Signs as" value={DOCUMENT_TYPE_OPTIONS.find((o) => o.value === documentType)?.label || 'General document'} onPress={() => setPicker('documentType')} />
      {documentType ? <Text style={firmStyles.small}>On a case, the essential fields are prefilled from intake and can be edited before sending.</Text> : null}
      <PickerField label="Use for" value={LETTER_USE_OPTIONS.find((o) => o.value === letterUse)?.label || 'Not a case letter'} onPress={() => setPicker('letterUse')} />
      <Text style={firmStyles.small}>
        {letterUse ? 'Offered under "Start from" when an attorney writes this letter on a case. Needs body text.' : 'Pick a letter to offer this template as a starting point for it.'}
      </Text>
      {letterUse ? <ToggleRow label="Open with this template by default" value={letterDefault} onChange={setLetterDefault} /> : null}
      <ToggleRow label="Active" value={isActive} onChange={setIsActive} />
      <LabeledInput label="Description" value={description} onChangeText={setDescription} placeholder="Short summary of when to use this template" />
      <LabeledInput
        label="Body (supports {{merge_fields}})"
        value={body}
        onChangeText={setBody}
        onSelectionChange={(e) => setSelection(e.nativeEvent.selection)}
        multiline
        style={[firmStyles.mono, { minHeight: 220, textAlignVertical: 'top' }]}
        placeholder="Template text. Use fields like {{client_name}}, {{firm_name}}, {{date}}…"
      />
      {scope ? (
        <TokenPalette scope={scope} onInsert={insert} />
      ) : (
        <Text style={firmStyles.small}>
          Available fields: <Text style={firmStyles.mono}>{BASE_TEMPLATE_TOKENS}</Text>
          {letterUse ? (
            <>
              {'. Letter fields: '}
              <Text style={firmStyles.mono}>{letterTokens(letterUse)}</Text>
            </>
          ) : null}
          .
        </Text>
      )}
      {letterUse && letterTokenNote(letterUse) ? <Text style={firmStyles.small}>{letterTokenNote(letterUse)}</Text> : null}
      <UnknownTokensNotice
        unknown={unknown}
        scope={scope}
        intro={unknown.length === 1 ? 'This merge field is not recognized and would be sent as a blank' : 'These merge fields are not recognized and would be sent as blanks'}
        onReplace={(from, to) => setBody((b) => replaceToken(b, from, to))}
      />
      {unknown.length ? (
        <ToggleRow label={`Save anyway: send ${unknown.length === 1 ? 'this field' : 'these fields'} as a blank for the signer to fill in`} value={allowUnknown} onChange={setAllowUnknown} />
      ) : null}
      {body.trim() ? (
        <TextAction label={showPreview ? 'Hide preview' : 'Preview the filled document'} onPress={() => setShowPreview((v) => !v)} />
      ) : null}
      {showPreview && body.trim() ? <FilledPreview body={body} scope={scope} documentType={documentType || null} letterUse={letterUse || null} /> : null}

      <View style={styles.fileBox}>
        <Text style={styles.fileLabel}>SOURCE FILE (PDF OR WORD)</Text>
        {value ? (
          <>
            <View style={firmStyles.wrap}>
              <PrimaryButton tone="secondary" icon="cloud-upload-outline" label={latest?.hasFile ? 'Replace file' : 'Attach file'} busy={fileBusy} onPress={() => void pickFile()} />
              {latest?.hasFile ? <TextAction label="Remove" tone="danger" disabled={fileBusy} onPress={() => void clearFile()} /> : null}
            </View>
            {latest?.hasFile ? (
              <Text style={firmStyles.small}>
                {latest.fileName} {latest.fileSize ? `· ${formatBytes(latest.fileSize)}` : ''}
              </Text>
            ) : null}
            {latest?.hasFile && isWordFile(latest.fileName, latest.fileMime) ? (
              <WordFileCheck
                templateId={latest.id}
                fileKey={`${latest.fileName}|${latest.fileSize}|${latest.updatedAt}`}
                scope={scope}
                documentType={documentType || null}
                letterUse={letterUse || null}
              />
            ) : null}
            <Text style={firmStyles.small}>
              {documentType
                ? 'PDF or Word (.docx). Fillable PDF fields named like client_name or fee_percentage, and {{tokens}} in Word files, are filled from the case. A PDF without fillable fields gets a "Key terms" page in front, and your pages are kept unchanged.'
                : 'Only PDF files can be sent for e-signature.'}
            </Text>
            {canPlaceFields ? (
              <>
                <PrimaryButton
                  tone="secondary"
                  icon="open-outline"
                  label={placedCount ? `Edit signature fields (${placedCount}) on the web` : 'Place signature fields on the web'}
                  onPress={() => void Linking.openURL(webLink('/firm-dashboard?tab=templates'))}
                />
                {placedCount === 0 ? <Text style={[firmStyles.small, { color: colors.warning }]}>No fields placed yet, so signers get a separate signature page after your document.</Text> : null}
              </>
            ) : null}
          </>
        ) : (
          <Text style={firmStyles.small}>Save the template first, then re-open it to attach a PDF/Word file.</Text>
        )}
      </View>

      {historyOpen && latest ? (
        <TemplateHistorySheet
          template={latest}
          canRestore
          onClose={() => setHistoryOpen(false)}
          onRestored={(restored) => {
            setHistoryOpen(false)
            setLatest(restored)
            setName(restored.name)
            setCategory(restored.category)
            setDescription(restored.description ?? '')
            setBody(restored.body ?? '')
            setIsActive(restored.isActive)
            setDocumentType(restored.documentType ?? '')
            setLetterUse(restored.letterUse ?? '')
            setLetterDefault(restored.letterDefault ?? false)
            setBaseline(
              JSON.stringify([restored.name, restored.category, restored.description ?? '', restored.body ?? '', restored.isActive, restored.documentType ?? '', restored.letterUse ?? '', restored.letterDefault ?? false])
            )
            onUpdated()
          }}
        />
      ) : null}

      <OptionPickerSheet
        visible={picker !== null}
        title={picker === 'category' ? 'Category' : picker === 'documentType' ? 'Signs as' : 'Use for'}
        options={
          picker === 'category'
            ? categories.map((c) => ({ value: c.key, label: c.label }))
            : (picker === 'documentType' ? DOCUMENT_TYPE_OPTIONS : LETTER_USE_OPTIONS).filter((o) => o.value)
        }
        selected={[picker === 'category' ? category : picker === 'documentType' ? documentType : letterUse]}
        emptyLabel={picker === 'documentType' ? 'General document' : picker === 'letterUse' ? 'Not a case letter' : undefined}
        onChange={(v) => {
          const next = v[0] || ''
          if (picker === 'category') next && setCategory(next)
          else if (picker === 'documentType') setDocumentType(next)
          else setLetterUse(next as LetterUse | '')
        }}
        onClose={() => setPicker(null)}
      />
    </FirmSheet>
  )
}

function SendSignatureSheet({
  template,
  recipients,
  providers,
  onClose,
}: {
  template: FirmTemplate
  recipients: FirmTemplatesResponse['recipients']
  providers: FirmTemplatesResponse['providers']
  onClose: () => void
}) {
  const configured = providers.filter((p) => p.configured)
  const [leadId, setLeadId] = useState('')
  const [signerName, setSignerName] = useState('')
  const [signerEmail, setSignerEmail] = useState('')
  const [title, setTitle] = useState(template.name)
  const [provider, setProvider] = useState(configured[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [picker, setPicker] = useState<'recipient' | 'provider' | null>(null)
  const willRenderFromBody = !template.isPdf && Boolean(template.body && template.body.trim())
  const [preview, setPreview] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  useEffect(() => {
    if (!willRenderFromBody || !leadId) {
      setPreview(null)
      return
    }
    let cancelled = false
    setPreviewLoading(true)
    previewFirmTemplate(template.id, leadId)
      .then((r) => !cancelled && setPreview(r.body))
      .catch(() => !cancelled && setPreview(null))
      .finally(() => !cancelled && setPreviewLoading(false))
    return () => {
      cancelled = true
    }
  }, [willRenderFromBody, leadId, template.id])

  const recipientLabel = (r: (typeof recipients)[number]) => `${r.name}${r.claimType ? ` — ${formatClaimType(r.claimType)}` : ''}`
  const picked = recipients.find((r) => r.leadId === leadId)

  const send = async () => {
    if (!leadId || !signerName.trim() || !signerEmail.trim()) return setError('Choose a client and confirm their name and email')
    setBusy(true)
    setError(null)
    try {
      await sendFirmTemplateForSignature(template.id, {
        leadId,
        signerName: signerName.trim(),
        signerEmail: signerEmail.trim(),
        title: title.trim() || template.name,
        provider: provider || undefined,
      })
      setDone(true)
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to send for signature')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FirmSheet
      visible
      title="Send for signature"
      onClose={onClose}
      footer={
        done ? (
          <PrimaryButton label="Done" onPress={onClose} />
        ) : (
          <PrimaryButton label={busy ? 'Sending…' : 'Send for signature'} icon="send" busy={busy} disabled={configured.length === 0} onPress={() => void send()} />
        )
      }
    >
      {done ? (
        <Notice tone="success" text={`“${template.name}” was sent to ${signerEmail} for signature.`} />
      ) : (
        <>
          <Text style={firmStyles.muted}>
            Sending <Text style={firmStyles.strong}>{template.name}</Text>{' '}
            {willRenderFromBody ? '(generated from the template body with the client’s details filled in)' : '(attached PDF)'} to a client on one of your firm’s active cases.
          </Text>
          {error ? <Notice tone="danger" text={error} /> : null}
          <PickerField
            label="Client / case"
            value={picked ? recipientLabel(picked) : ''}
            placeholder={recipients.length === 0 ? 'No active cases to send to' : 'Select a client…'}
            disabled={recipients.length === 0}
            onPress={() => setPicker('recipient')}
          />
          {recipients.length === 0 ? <Text style={firmStyles.small}>Documents are sent against an accepted case. Accept a case first, then send it from here.</Text> : null}
          {willRenderFromBody && leadId ? (
            <View>
              <Text style={styles.fileLabel}>FILLED DOCUMENT PREVIEW</Text>
              <View style={styles.preview}>
                {previewLoading ? (
                  <Text style={firmStyles.small}>Building preview…</Text>
                ) : preview ? (
                  <Text style={styles.previewText}>{preview}</Text>
                ) : (
                  <Text style={firmStyles.small}>Preview unavailable.</Text>
                )}
              </View>
              <Text style={firmStyles.small}>Blanks (______) mark fields we couldn't fill automatically.</Text>
            </View>
          ) : null}
          <LabeledInput label="Signer name" value={signerName} onChangeText={setSignerName} />
          <LabeledInput label="Signer email" value={signerEmail} onChangeText={setSignerEmail} keyboardType="email-address" autoCapitalize="none" />
          <LabeledInput label="Document title" value={title} onChangeText={setTitle} />
          {configured.length > 0 ? (
            <PickerField label="E-signature provider" value={configured.find((p) => p.id === provider)?.label || ''} onPress={() => setPicker('provider')} />
          ) : (
            <Notice
              tone="warning"
              text="No e-signature provider is connected yet. Ask a firm admin to connect Dropbox Sign or Documenso under Firm Settings → Integrations, or download the document and send it manually."
            />
          )}
        </>
      )}
      <OptionPickerSheet
        visible={picker !== null}
        title={picker === 'recipient' ? 'Client / case' : 'E-signature provider'}
        searchable={picker === 'recipient'}
        options={picker === 'recipient' ? recipients.map((r) => ({ value: r.leadId, label: recipientLabel(r) })) : configured.map((p) => ({ value: p.id, label: p.label }))}
        selected={[picker === 'recipient' ? leadId : provider]}
        onChange={(v) => {
          const next = v[0]
          if (!next) return
          if (picker === 'provider') return setProvider(next)
          setLeadId(next)
          const r = recipients.find((x) => x.leadId === next)
          if (r) {
            setSignerName(r.name)
            setSignerEmail(r.email)
          }
        }}
        onClose={() => setPicker(null)}
      />
    </FirmSheet>
  )
}

function DemandStylesCard() {
  const [data, setData] = useState<DemandStylesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<DemandStyle | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    getFirmDemandStyles()
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const canManage = data?.canManage ?? false

  const run = async (fn: () => Promise<void>, fail: string) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      load()
    } catch (err) {
      setError(getApiErrorMessage(err) || fail)
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = (s: DemandStyle) =>
    Alert.alert(
      'Delete this demand template?',
      `“${s.name}” will be removed for everyone at your firm. Letters already drafted with it keep their text; redrafting them uses the ClearCaseIQ standard package unless the attorney picks another template.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete template', style: 'destructive', onPress: () => void run(() => deleteFirmDemandStyle(s.id), 'Could not delete the template.') },
      ]
    )

  return (
    <SettingsCard icon="reader-outline" title="Demand letter templates">
      <Text style={firmStyles.muted}>
        Your firm’s house style for Super Demand letters: letterhead, tone, section order and headings, standing opening and closing paragraphs, and the response window. The
        default template is used for every new demand unless the attorney picks another; figures always come from the case record.
      </Text>
      {canManage ? <PrimaryButton label="New demand template" icon="add" onPress={() => setEditing('new')} /> : null}
      {error ? <Notice tone="danger" text={error} /> : null}
      {loading ? (
        <ActivityIndicator color={colors.primary} style={{ marginVertical: space.lg }} />
      ) : !data || data.styles.length === 0 ? (
        <Text style={firmStyles.muted}>No demand templates yet. New demands use the ClearCaseIQ standard Super Demand package.</Text>
      ) : (
        data.styles.map((s) => (
          <View key={s.id} style={styles.templateRow}>
            <View style={firmStyles.wrap}>
              <Ionicons name="reader-outline" size={16} color={colors.primary} />
              <Text style={[firmStyles.strong, firmStyles.flex]}>{s.name}</Text>
              {s.isDefault ? <Pill label="Firm default" tone="success" /> : null}
            </View>
            <Text style={firmStyles.small}>{demandStyleSummary(s.config, s.updatedByName)}</Text>
            {canManage ? (
              <View style={styles.rowActions}>
                {!s.isDefault ? (
                  <TextAction label="Make default" disabled={busy} onPress={() => void run(() => updateFirmDemandStyle(s.id, { isDefault: true }), 'Could not set the default template.')} />
                ) : null}
                <View style={firmStyles.flex} />
                <IconAction icon="create-outline" label="Edit" onPress={() => setEditing(s)} />
                <IconAction icon="trash-outline" label="Delete" tone="danger" disabled={busy} onPress={() => confirmDelete(s)} />
              </View>
            ) : null}
          </View>
        ))
      )}
      {editing && data ? (
        <DemandStyleSheet
          value={editing === 'new' ? null : editing}
          meta={data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            load()
          }}
        />
      ) : null}
    </SettingsCard>
  )
}

function DemandStyleSheet({ value, meta, onClose, onSaved }: { value: DemandStyle | null; meta: DemandStylesResponse; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(value?.name ?? '')
  const [isDefault, setIsDefault] = useState(value?.isDefault ?? meta.styles.length === 0)
  const [config, setConfig] = useState<DemandStyleConfig>(() => JSON.parse(JSON.stringify(value?.config ?? meta.defaults)))
  const [daysText, setDaysText] = useState(String((value?.config ?? meta.defaults).responseDays))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [picker, setPicker] = useState<'letterhead' | 'tone' | null>(null)

  const set = <K extends keyof DemandStyleConfig>(key: K, v: DemandStyleConfig[K]) => setConfig((c) => ({ ...c, [key]: v }))
  const { movable, enclosures } = splitDemandSections(config.sections)
  const updateSections = (next: DemandStyleConfig['sections']) => setConfig((c) => withDemandSections(c, next))
  const patchSection = (index: number, patch: Partial<DemandStyleConfig['sections'][number]>) => updateSections(movable.map((s, i) => (i === index ? { ...s, ...patch } : s)))

  const save = async () => {
    if (!name.trim()) return setError('Give the template a name.')
    setSaving(true)
    setError(null)
    try {
      const body = { name: name.trim(), config: { ...config, responseDays: clampResponseDays(daysText) }, isDefault }
      if (value) await updateFirmDemandStyle(value.id, body)
      else await createFirmDemandStyle(body)
      onSaved()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Could not save the template.')
      setSaving(false)
    }
  }

  const tokenList = meta.mergeTokens.map((t) => `{{${t}}}`).join('  ')
  const letterheadPreview = [meta.letterhead.name, meta.letterhead.address, meta.letterhead.phone].filter(Boolean).join(' · ')
  const tone = DEMAND_TONES.find((t) => t.value === config.tone)

  return (
    <FirmSheet
      visible
      title={value ? 'Edit demand template' : 'New demand template'}
      onClose={onClose}
      footer={<PrimaryButton label={saving ? 'Saving…' : value ? 'Save template' : 'Create template'} onPress={() => void save()} busy={saving} />}
    >
      {error ? <Notice tone="danger" text={error} /> : null}
      <LabeledInput label="Template name" value={name} onChangeText={setName} placeholder="e.g. Standard auto demand" maxLength={80} />
      <ToggleRow label="Use as the firm default for new demands" value={isDefault} onChange={setIsDefault} />
      <PickerField label="Letterhead" value={config.letterhead === 'firm' ? 'Firm letterhead' : 'ClearCaseIQ Super Demand heading'} onPress={() => setPicker('letterhead')} />
      {config.letterhead === 'firm' ? <Text style={firmStyles.small}>{letterheadPreview || 'Add your firm name, address, and phone under Firm Settings.'}</Text> : null}
      <PickerField label="Tone" value={tone?.label || config.tone} onPress={() => setPicker('tone')} />
      {tone ? <Text style={firmStyles.small}>{tone.hint}</Text> : null}
      <LabeledInput
        label="Response window (days)"
        keyboardType="number-pad"
        value={daysText}
        onChangeText={(v) => setDaysText(v.replace(/[^\d]/g, ''))}
        onBlur={() => setDaysText(String(clampResponseDays(daysText)))}
        hint="Sets the good-faith settlement deadline (10–90 days)."
      />
      <LabeledInput label="Subtitle (optional)" value={config.subtitle ?? ''} onChangeText={(v) => set('subtitle', v || null)} placeholder="e.g. Policy Limits Demand" maxLength={120} />
      <ToggleRow
        label="Include the settlement-communication confidentiality notice (Fed. R. Evid. 408; Cal. Evid. Code §§ 1152, 1154)"
        value={config.confidentiality}
        onChange={(v) => set('confidentiality', v)}
      />

      <Text style={styles.fileLabel}>SECTIONS</Text>
      <Text style={firmStyles.small}>
        Reorder, rename, or switch off optional sections. Roman numerals are assigned automatically, and sections marked “when claimed” only appear if the case has those damages.
      </Text>
      {movable.map((s, i) => {
        const optional = meta.optionalSections.includes(s.key)
        const conditional = meta.shownWhenClaimed.includes(s.key)
        return (
          <View key={s.key} style={[styles.section, !s.include && styles.sectionOff]}>
            <View style={styles.sectionMove}>
              <TouchableOpacity disabled={i === 0} onPress={() => updateSections(moveItem(movable, i, -1))} accessibilityLabel="Move up" hitSlop={4}>
                <Ionicons name="chevron-up" size={18} color={i === 0 ? colors.border : colors.muted} />
              </TouchableOpacity>
              <TouchableOpacity disabled={i === movable.length - 1} onPress={() => updateSections(moveItem(movable, i, 1))} accessibilityLabel="Move down" hitSlop={4}>
                <Ionicons name="chevron-down" size={18} color={i === movable.length - 1 ? colors.border : colors.muted} />
              </TouchableOpacity>
            </View>
            <View style={firmStyles.flex}>
              <LabeledInput
                label={meta.sectionTitles[s.key] || s.key}
                value={s.heading}
                maxLength={80}
                onChangeText={(v) => patchSection(i, { heading: v })}
                onBlur={() => {
                  if (!s.heading.trim()) patchSection(i, { heading: meta.sectionTitles[s.key] })
                }}
              />
              <View style={firmStyles.wrap}>
                {conditional ? <Pill label="When claimed" /> : null}
                {optional ? (
                  <TouchableOpacity style={firmStyles.wrap} onPress={() => patchSection(i, { include: !s.include })} accessibilityRole="checkbox" accessibilityState={{ checked: s.include }}>
                    <Ionicons name={s.include ? 'checkbox' : 'square-outline'} size={18} color={s.include ? colors.primary : colors.muted} />
                    <Text style={firmStyles.small}>Include</Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={firmStyles.small}>Required</Text>
                )}
              </View>
            </View>
          </View>
        )
      })}
      {enclosures ? (
        <View style={[styles.section, styles.sectionOff]}>
          <Text style={[firmStyles.muted, firmStyles.flex]}>{enclosures.heading}</Text>
          <Text style={firmStyles.small}>Always last</Text>
        </View>
      ) : null}

      <LabeledInput
        label="Opening paragraph (optional)"
        multiline
        value={config.openingText ?? ''}
        onChangeText={(v) => set('openingText', v || null)}
        placeholder="As you know, this firm represents {{client_name}} for injuries sustained on {{date_of_loss}}…"
        maxLength={2000}
      />
      <LabeledInput
        label="Closing paragraph (optional)"
        multiline
        value={config.closingText ?? ''}
        onChangeText={(v) => set('closingText', v || null)}
        placeholder="Please respond within {{response_days}} days. — {{attorney_name}}, {{firm_name}}"
        maxLength={2000}
      />
      <Text style={firmStyles.small}>
        Merge fields: <Text style={firmStyles.mono}>{tokenList}</Text>
      </Text>
      <LabeledInput
        label="House style notes for the drafter (optional)"
        multiline
        value={config.houseStyle ?? ''}
        onChangeText={(v) => set('houseStyle', v || null)}
        placeholder="e.g. Refer to our client as Ms./Mr. surname. Avoid the word 'accident'; say 'collision'."
        maxLength={1000}
      />

      <OptionPickerSheet
        visible={picker !== null}
        title={picker === 'letterhead' ? 'Letterhead' : 'Tone'}
        options={
          picker === 'letterhead'
            ? [
                { value: 'firm', label: 'Firm letterhead' },
                { value: 'clearcaseiq', label: 'ClearCaseIQ Super Demand heading' },
              ]
            : DEMAND_TONES.map((t) => ({ value: t.value, label: t.label }))
        }
        selected={[picker === 'letterhead' ? config.letterhead : config.tone]}
        onChange={(v) => {
          const next = v[0]
          if (!next) return
          if (picker === 'letterhead') set('letterhead', next as DemandStyleConfig['letterhead'])
          else set('tone', next as DemandStyleConfig['tone'])
        }}
        onClose={() => setPicker(null)}
      />
    </FirmSheet>
  )
}

const styles = StyleSheet.create({
  templateRow: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginTop: space.sm, gap: space.xs },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  historyRow: { flexDirection: 'row', justifyContent: 'flex-end' },
  fileBox: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.md, padding: space.md, gap: space.sm, backgroundColor: colors.card },
  fileLabel: { fontSize: 11, fontWeight: '800', color: colors.muted, letterSpacing: 0.6 },
  preview: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.sm, backgroundColor: colors.surface, marginVertical: space.xs },
  previewText: { fontSize: 12, color: colors.textSecondary, lineHeight: 18 },
  section: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.sm, backgroundColor: colors.card },
  sectionOff: { borderStyle: 'dashed', backgroundColor: colors.surface },
  sectionMove: { gap: space.xs },
})
