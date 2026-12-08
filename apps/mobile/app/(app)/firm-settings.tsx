import { useCallback, useMemo, useState } from 'react'
import { Image, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import { router, useFocusEffect } from 'expo-router'
import { getApiErrorMessage, toAbsoluteApiUrl } from '../../src/lib/api'
import {
  createFirmTemplate,
  getFirmDashboard,
  getFirmIntakeSettings,
  getFirmTemplates,
  removeFirmLogo,
  updateFirm,
  updateFirmIntakeSettings,
  uploadFirmLogo,
  uploadFirmTemplateFile,
  type FirmDashboardData,
  type FirmIntakeSettings,
  type FirmTemplate,
  type WelcomePacketContents,
} from '../../src/lib/firmApi'
import {
  EMPTY_FIRM_FORM,
  canEditFirm,
  firmFormError,
  firmFormPayload,
  packetCount,
  parseDefaultFee,
  sendableTemplates,
  withWebsiteProtocol,
  type FirmForm,
} from '../../src/lib/firmSettings'
import { phoneError } from '../../src/lib/attorneyProfile'
import { US_STATES } from '../../src/lib/usLocations'
import { OptionPickerSheet, PickerField } from '../../src/components/OptionPickerSheet'
import { LabeledInput, Notice, PrimaryButton, SettingsCard, settingsStyles } from '../../src/components/SettingsUi'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, space } from '../../src/theme/tokens'

const STATE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))
const LOGO_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml']

export default function FirmSettingsScreen() {
  const [data, setData] = useState<FirmDashboardData | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [form, setForm] = useState<FirmForm>(EMPTY_FIRM_FORM)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [statePicker, setStatePicker] = useState(false)
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)

  const [intake, setIntake] = useState<FirmIntakeSettings | null>(null)
  const [intakeSaving, setIntakeSaving] = useState(false)
  const [intakeMsg, setIntakeMsg] = useState<string | null>(null)
  const [defaultFee, setDefaultFee] = useState('')
  const [feeSaving, setFeeSaving] = useState(false)
  const [feeMsg, setFeeMsg] = useState<string | null>(null)
  const [packetSaving, setPacketSaving] = useState(false)
  const [packetMsg, setPacketMsg] = useState<string | null>(null)
  const [templates, setTemplates] = useState<FirmTemplate[]>([])

  const load = useCallback(async (initial: boolean) => {
    if (initial) setLoading(true)
    else setRefreshing(true)
    try {
      const summary = await getFirmDashboard()
      setData(summary)
      setLoadError(null)
      const f = summary.firm
      setForm({
        name: f.name || '',
        primaryEmail: f.primaryEmail || '',
        phone: f.phone || '',
        website: f.website || '',
        address: f.address || '',
        city: f.city || '',
        state: f.state || '',
        zip: f.zip || '',
      })
      const [settings, tpl] = await Promise.all([getFirmIntakeSettings().catch(() => null), getFirmTemplates().catch(() => null)])
      setIntake(settings)
      setDefaultFee(settings?.defaultContingencyPercent != null ? String(settings.defaultContingencyPercent) : '')
      setTemplates(tpl?.templates || [])
    } catch (err) {
      setLoadError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load(data === null)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load])
  )

  const canEdit = canEditFirm(data?.workspace?.currentRole, data?.workspace?.permissions)
  const sendable = useMemo(() => sendableTemplates(templates), [templates])
  const packet: WelcomePacketContents = intake?.welcomePacket ?? { retainer: true, hipaa: true, templateIds: [] }
  const count = packetCount(packet, sendable)

  const update = (key: keyof FirmForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }))
    setSaveSuccess(false)
  }

  const saveIntake = async (patch: Partial<FirmIntakeSettings>, ok: string, fail: string, setMsg: (m: string | null) => void, setBusy: (b: boolean) => void) => {
    const previous = intake
    if (intake) setIntake({ ...intake, ...patch })
    setMsg(null)
    setBusy(true)
    try {
      const res = await updateFirmIntakeSettings(patch)
      setIntake(res)
      setMsg(ok)
      return res
    } catch (err) {
      setIntake(previous)
      setMsg(getApiErrorMessage(err) || fail)
      return null
    } finally {
      setBusy(false)
    }
  }

  const savePacket = (next: WelcomePacketContents, message = 'Welcome packet saved.') =>
    saveIntake({ welcomePacket: next }, message, 'Failed to save the welcome packet.', setPacketMsg, setPacketSaving)

  const uploadPacketDocument = async () => {
    const res = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true, type: ['application/pdf'] })
    if (res.canceled || !res.assets?.[0]) return
    const asset = res.assets[0]
    if (asset.mimeType && asset.mimeType !== 'application/pdf') {
      setPacketMsg('Upload a PDF so it can be sent for e-signature.')
      return
    }
    setPacketMsg(null)
    setPacketSaving(true)
    try {
      const name = asset.name.replace(/\.pdf$/i, '').trim() || 'Welcome packet document'
      const created = await createFirmTemplate({ name, category: 'onboarding' })
      const withFile = await uploadFirmTemplateFile(created.id, { uri: asset.uri, name: asset.name, mimeType: asset.mimeType })
      setTemplates((prev) => [...prev, withFile])
      await savePacket({ ...packet, templateIds: [...packet.templateIds, withFile.id] }, `Added "${withFile.name}" to the welcome packet and to Templates.`)
    } catch (err) {
      setPacketMsg(getApiErrorMessage(err) || 'Failed to upload the document.')
    } finally {
      setPacketSaving(false)
    }
  }

  const changeLogo = async (action: 'upload' | 'remove') => {
    setLogoError(null)
    let file: { uri: string; name: string; mimeType?: string | null } | null = null
    if (action === 'upload') {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
      if (!permission.granted) {
        setLogoError('Photo library permission is required to upload a logo.')
        return
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, quality: 0.9 })
      if (result.canceled || !result.assets?.[0]) return
      const asset = result.assets[0]
      if (asset.mimeType && !LOGO_TYPES.includes(asset.mimeType)) {
        setLogoError('Logo must be a JPEG, PNG, GIF, WebP, or SVG image.')
        return
      }
      if ((asset.fileSize ?? 0) > 5 * 1024 * 1024) {
        setLogoError('Logo must be 5MB or smaller.')
        return
      }
      file = { uri: asset.uri, name: asset.fileName || `logo-${Date.now()}.png`, mimeType: asset.mimeType }
    }
    setLogoBusy(true)
    try {
      if (file) await uploadFirmLogo(file)
      else await removeFirmLogo()
      await load(false)
    } catch (err) {
      setLogoError(getApiErrorMessage(err) || 'Failed to update the firm logo.')
    } finally {
      setLogoBusy(false)
    }
  }

  const submit = async () => {
    setSaveError(null)
    setSaveSuccess(false)
    const err = firmFormError(form)
    if (err) {
      setSaveError(err)
      return
    }
    setSaving(true)
    try {
      await updateFirm(firmFormPayload(form))
      await load(false)
      setSaveSuccess(true)
    } catch (e) {
      setSaveError(getApiErrorMessage(e) || 'Failed to save firm settings.')
    } finally {
      setSaving(false)
    }
  }

  if (loading && !data) return <ScreenState title="Loading firm settings..." loading />
  if (!data) {
    return (
      <ScreenState
        icon="business-outline"
        title="Firm settings are not available yet"
        message={
          loadError === 'No law firm associated with this attorney'
            ? 'This attorney account is not linked to a law firm, so firm settings are unavailable.'
            : 'We could not load your firm details. Please try again.'
        }
        actionLabel="Back to Attorney Dashboard"
        onAction={() => router.replace('/(app)/(tabs)')}
      />
    )
  }

  const logoUrl = data.firm.logoUrl ? toAbsoluteApiUrl(data.firm.logoUrl) : null

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(false)} />}
      >
        <Text style={styles.subtitle}>Manage your firm’s public profile and contact details.</Text>
        {!canEdit ? <Notice tone="info" text="You have read-only access to firm settings. Ask a firm admin to make changes." /> : null}

        <SettingsCard icon="image-outline" title="Firm logo" subtitle="Shown on your firm’s public profile and in the attorney marketplace listing.">
          <View style={styles.logoRow}>
            {logoUrl ? (
              <Image source={{ uri: logoUrl }} style={styles.logo} resizeMode="contain" />
            ) : (
              <View style={[styles.logo, styles.logoEmpty]}>
                <Ionicons name="business-outline" size={30} color={colors.muted} />
              </View>
            )}
            {canEdit ? (
              <View style={styles.logoActions}>
                <PrimaryButton
                  tone="secondary"
                  icon="cloud-upload-outline"
                  label={logoUrl ? 'Replace logo' : 'Upload logo'}
                  onPress={() => void changeLogo('upload')}
                  busy={logoBusy}
                />
                {data.firm.logoUrl ? (
                  <TouchableOpacity onPress={() => void changeLogo('remove')} disabled={logoBusy} style={styles.remove}>
                    <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    <Text style={styles.removeText}>Remove</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : null}
          </View>
          <Text style={[settingsStyles.muted, styles.gapTop]}>JPEG, PNG, GIF, WebP, or SVG, up to 5MB.</Text>
          {logoError ? <Text style={styles.error}>{logoError}</Text> : null}
        </SettingsCard>

        <SettingsCard
          icon="flash-outline"
          title="Intake automation"
          subtitle="After a case is purchased, automatically send the contingency-fee retainer for e-signature (Dropbox Sign / your connected provider). When off, attorneys get a “Send retainer to client” task instead."
        >
          <ToggleRow
            title="Auto-send retainer on acquire"
            hint="Requires a connected e-signature provider and client email."
            value={Boolean(intake?.autoSendRetainerOnAcquire)}
            disabled={!canEdit || intakeSaving || !intake}
            onChange={(next) => void saveIntake({ autoSendRetainerOnAcquire: next }, 'Intake setting saved.', 'Failed to save intake setting.', setIntakeMsg, setIntakeSaving)}
          />
          {intakeMsg ? <Text style={settingsStyles.muted}>{intakeMsg}</Text> : null}

          <View style={styles.divider} />
          <Text style={styles.subHeading}>Default contingency fee</Text>
          <Text style={settingsStyles.muted}>
            Prefilled as the fee percentage on retainer agreements. Attorneys can change it on each case before sending. Leave blank to use 33.33%.
          </Text>
          <View style={[settingsStyles.row, styles.feeRow]}>
            <View style={styles.feeInput}>
              <LabeledInput label="Fee (%)" keyboardType="decimal-pad" value={defaultFee} onChangeText={setDefaultFee} placeholder="33.33" editable={canEdit && !feeSaving} />
            </View>
            {canEdit ? (
              <View style={styles.feeButton}>
                <PrimaryButton
                  label={feeSaving ? 'Saving…' : 'Save'}
                  busy={feeSaving}
                  onPress={async () => {
                    const parsed = parseDefaultFee(defaultFee)
                    if (!parsed.ok) {
                      setFeeMsg(parsed.error)
                      return
                    }
                    const res = await saveIntake({ defaultContingencyPercent: parsed.value }, 'Default fee saved.', 'Failed to save the default fee.', setFeeMsg, setFeeSaving)
                    if (res) setDefaultFee(res.defaultContingencyPercent != null ? String(res.defaultContingencyPercent) : '')
                  }}
                />
              </View>
            ) : null}
          </View>
          {feeMsg ? <Text style={settingsStyles.muted}>{feeMsg}</Text> : null}

          <View style={styles.divider} />
          <View style={styles.packetHead}>
            <View style={settingsStyles.flex}>
              <Text style={styles.subHeading}>Welcome packet</Text>
              <Text style={settingsStyles.muted}>
                Choose the documents emailed to the client for e-signature. Every new case gets a “Send client welcome packet” task listing these documents.
              </Text>
            </View>
          </View>
          {canEdit ? (
            <View style={styles.gapTop}>
              <PrimaryButton tone="secondary" icon="cloud-upload-outline" label="Upload document" onPress={() => void uploadPacketDocument()} busy={packetSaving} />
            </View>
          ) : null}
          <ToggleRow
            title="Send the welcome packet when a case is purchased"
            hint="The client gets the signing link by email, text and on their dashboard. If it can’t be sent (no client email or signature tool), the task stays open for your team."
            value={intake?.autoSendWelcomePacketOnAcquire !== false}
            disabled={!canEdit || packetSaving || !intake}
            onChange={(next) =>
              void saveIntake({ autoSendWelcomePacketOnAcquire: next }, 'Welcome packet setting saved.', 'Failed to save the welcome packet setting.', setPacketMsg, setPacketSaving)
            }
          />
          <ToggleRow
            title="Send the retainer and HIPAA authorization to imported cases"
            hint="Applies to cases imported from a file, a matter export, or a connected CMS. Each document is skipped if it was already sent, signed, uploaded, listed in the export, or the case is already in negotiation. A connected CMS sync brings no documents across, so a retainer signed there can’t be detected and would be sent again."
            value={Boolean(intake?.autoSendOnboardingOnImport)}
            disabled={!canEdit || packetSaving || !intake}
            onChange={(next) =>
              void saveIntake({ autoSendOnboardingOnImport: next }, 'Imported-case setting saved.', 'Failed to save the imported-case setting.', setPacketMsg, setPacketSaving)
            }
          />

          <View style={styles.packetList}>
            {[
              { key: 'retainer' as const, label: 'Retainer agreement', hint: 'Built-in contingency-fee agreement' },
              { key: 'hipaa' as const, label: 'HIPAA authorization', hint: 'Built-in; requires a HIPAA-capable signature tool' },
            ].map((item) => (
              <CheckRow
                key={item.key}
                label={item.label}
                hint={item.hint}
                checked={packet[item.key]}
                disabled={!canEdit || packetSaving}
                onPress={() => void savePacket({ ...packet, [item.key]: !packet[item.key] })}
              />
            ))}
            {sendable.map((t) => (
              <CheckRow
                key={t.id}
                label={t.name}
                hint={`From Templates${t.isPdf ? ' · PDF' : ' · text template'}`}
                checked={packet.templateIds.includes(t.id)}
                disabled={!canEdit || packetSaving}
                onPress={() =>
                  void savePacket({
                    ...packet,
                    templateIds: packet.templateIds.includes(t.id) ? packet.templateIds.filter((x) => x !== t.id) : [...packet.templateIds, t.id],
                  })
                }
              />
            ))}
          </View>
          {sendable.length === 0 ? <Text style={settingsStyles.muted}>Add documents from Firm Dashboard → Templates, or upload a PDF here.</Text> : null}
          <Text style={[settingsStyles.muted, styles.gapTop]}>
            {count === 0 ? 'No documents selected — the welcome packet task will not be created.' : `${count} document${count === 1 ? '' : 's'} in the packet.`}
          </Text>
          {packetMsg ? <Text style={settingsStyles.muted}>{packetMsg}</Text> : null}
        </SettingsCard>

        <SettingsCard icon="business-outline" title="Firm Details">
          {saveError ? <Notice tone="danger" text={saveError} /> : null}
          {saveSuccess ? <Notice tone="success" text="Firm settings saved." /> : null}
          <LabeledInput label="Firm Name *" value={form.name} onChangeText={(v) => update('name', v)} editable={canEdit} placeholder="Enter firm name" />
          <LabeledInput
            label="Primary Email"
            value={form.primaryEmail}
            onChangeText={(v) => update('primaryEmail', v)}
            editable={canEdit}
            placeholder="contact@firm.com"
            keyboardType="email-address"
            autoCapitalize="none"
          />
          <LabeledInput label="Phone" value={form.phone} onChangeText={(v) => update('phone', v)} editable={canEdit} keyboardType="phone-pad" error={phoneError(form.phone)} />
          <LabeledInput
            label="Website"
            value={form.website}
            onChangeText={(v) => update('website', v)}
            onFocus={() => !form.website.trim() && update('website', 'https://')}
            onBlur={() => {
              const next = withWebsiteProtocol(form.website)
              if (next !== form.website) update('website', next)
            }}
            editable={canEdit}
            placeholder="https://www.firm.com"
            keyboardType="url"
            autoCapitalize="none"
          />
          <Text style={styles.subHeading}>Address</Text>
          <LabeledInput label="Street Address" value={form.address} onChangeText={(v) => update('address', v)} editable={canEdit} placeholder="123 Main St, Suite 400" />
          <LabeledInput label="City" value={form.city} onChangeText={(v) => update('city', v)} editable={canEdit} placeholder="City" />
          <View style={settingsStyles.row}>
            <View style={settingsStyles.flex}>
              <PickerField label="State" value={form.state} placeholder="—" onPress={() => setStatePicker(true)} disabled={!canEdit} />
            </View>
            <View style={settingsStyles.flex}>
              <LabeledInput label="ZIP" value={form.zip} onChangeText={(v) => update('zip', v)} editable={canEdit} placeholder="ZIP" keyboardType="number-pad" />
            </View>
          </View>
          {canEdit ? <PrimaryButton icon="checkmark-circle-outline" label={saving ? 'Saving...' : 'Save Changes'} onPress={() => void submit()} busy={saving} /> : null}
        </SettingsCard>
      </ScrollView>

      <OptionPickerSheet
        visible={statePicker}
        title="State"
        options={STATE_OPTIONS}
        selected={[form.state]}
        emptyLabel="—"
        onChange={([s]) => update('state', s || '')}
        onClose={() => setStatePicker(false)}
      />
    </KeyboardAvoidingView>
  )
}

function ToggleRow({ title, hint, value, disabled, onChange }: { title: string; hint: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.toggleRow}>
      <View style={settingsStyles.flex}>
        <Text style={styles.toggleTitle}>{title}</Text>
        <Text style={settingsStyles.muted}>{hint}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} />
    </View>
  )
}

function CheckRow({ label, hint, checked, disabled, onPress }: { label: string; hint: string; checked: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.checkRow} onPress={onPress} disabled={disabled}>
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={22} color={checked ? colors.primary : colors.muted} />
      <View style={settingsStyles.flex}>
        <Text style={styles.toggleTitle}>{label}</Text>
        <Text style={settingsStyles.muted}>{hint}</Text>
      </View>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl * 2 },
  subtitle: { fontSize: 14, color: colors.textSecondary, marginBottom: space.md },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  logo: { width: 80, height: 80, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  logoEmpty: { alignItems: 'center', justifyContent: 'center', borderStyle: 'dashed', backgroundColor: colors.surface },
  logoActions: { flex: 1, gap: space.sm },
  remove: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', paddingVertical: 6 },
  removeText: { color: colors.danger, fontWeight: '600', fontSize: 14 },
  gapTop: { marginTop: space.sm },
  error: { color: colors.danger, fontSize: 12, marginTop: 4 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: space.lg },
  subHeading: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 4 },
  feeRow: { alignItems: 'flex-end', marginTop: space.sm },
  feeInput: { width: 120 },
  feeButton: { marginBottom: space.md },
  packetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  toggleTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  packetList: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, marginTop: space.md },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, padding: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
})
