import { useCallback, useEffect, useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import { Ionicons } from '@expo/vector-icons'
import {
  getApiErrorMessage,
  getAttorneyLicenseStatus,
  lookupStateBarLicense,
  uploadAttorneyLicense,
  type AttorneyLicenseStatus,
  type LicenseDocumentCheck,
} from '../../lib/api'
import { licenseUploadOutcome } from '../../lib/attorneyProfile'
import { US_STATES, stateName } from '../../lib/usLocations'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { KeyValue, LabeledInput, Notice, Pill, PrimaryButton, SettingsCard, settingsStyles } from '../SettingsUi'
import { colors, radii, space } from '../../theme/tokens'

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'application/pdf']
const MAX_BYTES = 10 * 1024 * 1024
const STATE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: s.name }))

type PickedFile = { uri: string; name: string; mimeType?: string | null; size?: number | null }

/** Bar-license verification. Writes the attorney record directly, not through PUT /profile. */
export function LicenseCard({ onVerified }: { onVerified?: () => void | Promise<void> }) {
  const [status, setStatus] = useState<AttorneyLicenseStatus | null>(null)
  const [method, setMethod] = useState<'state_bar_lookup' | 'manual_upload'>('state_bar_lookup')
  const [licenseNumber, setLicenseNumber] = useState('')
  const [licenseState, setLicenseState] = useState('')
  const [file, setFile] = useState<PickedFile | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [documentCheck, setDocumentCheck] = useState<LicenseDocumentCheck | null>(null)
  const [stateOpen, setStateOpen] = useState(false)

  const loadStatus = useCallback(async () => {
    try {
      const next = await getAttorneyLicenseStatus()
      setStatus(next)
      if (next?.licenseNumber) setLicenseNumber(next.licenseNumber)
      if (next?.licenseState) setLicenseState(next.licenseState)
    } catch {
      // Status is advisory; the forms below still work without it.
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const lookup = async () => {
    if (!licenseNumber || !licenseState) {
      setError('Please enter both license number and state')
      return
    }
    setLoading(true)
    setError(null)
    setSuccess(false)
    try {
      const res = await lookupStateBarLicense(licenseNumber, licenseState)
      setSuccess(true)
      if (res?.profile) setStatus(res.profile)
      await loadStatus()
      await onVerified?.()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to verify license via state bar lookup')
    } finally {
      setLoading(false)
    }
  }

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true, type: ALLOWED_TYPES })
    if (res.canceled || !res.assets?.[0]) return
    const asset = res.assets[0]
    const type = asset.mimeType || ''
    if (type && !ALLOWED_TYPES.includes(type)) {
      setError('Please upload a PDF or image file (JPEG, PNG, GIF)')
      return
    }
    if ((asset.size ?? 0) > MAX_BYTES) {
      setError('File size must be less than 10MB')
      return
    }
    setFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size })
    setError(null)
  }

  const upload = async () => {
    if (!file) {
      setError('Please select a license file to upload')
      return
    }
    setLoading(true)
    setError(null)
    setSuccess(false)
    try {
      const res = await uploadAttorneyLicense(file, { licenseNumber: licenseNumber || undefined, licenseState: licenseState || undefined })
      setSuccess(true)
      if (res?.profile) setStatus(res.profile)
      setFile(null)
      setDocumentCheck(res?.documentCheck ?? null)
      // A typed number is still checkable, and is the only thing here that can verify;
      // run it after the upload so the method isn't attributed to the document.
      if (licenseNumber && licenseState) {
        try {
          await lookupStateBarLicense(licenseNumber, licenseState)
        } catch (err) {
          setError(getApiErrorMessage(err) || null)
        }
      }
      await loadStatus()
      await onVerified?.()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to upload license file')
    } finally {
      setLoading(false)
    }
  }

  const badge = status?.licenseVerified ? (
    <Pill label="License Verified" tone="success" icon="shield-checkmark" />
  ) : status?.hasLicense ? (
    <Pill label="Pending Verification" tone="warning" icon="alert-circle" />
  ) : (
    <Pill label="License not verified" tone="danger" icon="shield-outline" />
  )
  const outcome = licenseUploadOutcome(documentCheck)

  return (
    <SettingsCard icon="ribbon-outline" title="Attorney License" subtitle="Upload and verify your state bar license">
      <View style={styles.badgeRow}>{badge}</View>

      {status?.licenseVerified ? (
        status.networkVerified ? (
          <Notice tone="success" text="Your profile is live. Claimants in your practice areas can see you and send you cases." />
        ) : (
          <Notice
            tone="warning"
            text="Pending network review. Your license checks out, but claimants cannot see you or send you cases until our team approves your profile. Nothing further is needed from you."
          />
        )
      ) : null}

      {!status?.licenseVerified && status?.licenseNameMatch === 'mismatch' ? (
        <Notice
          tone="warning"
          text={`Under review. The State Bar lists license ${status.licenseNumber} under ${status.licenseRecordName || 'another name'}, which does not match the name on your account. Our team is reviewing it. If the number is wrong, you can correct it below.`}
        />
      ) : null}

      {status?.hasLicense ? (
        <View style={styles.current}>
          <Text style={styles.currentTitle}>Current License</Text>
          {status.licenseNumber ? <KeyValue label="License Number" value={status.licenseNumber} /> : null}
          {status.licenseState ? <KeyValue label="State" value={stateName(status.licenseState)} /> : null}
          {status.licenseStatus ? <KeyValue label="Bar Status" value={status.licenseStatus} /> : null}
          {status.licenseRecordName ? <KeyValue label="Name on record" value={status.licenseRecordName} /> : null}
          {status.licenseVerificationMethod ? <KeyValue label="Method" value={status.licenseVerificationMethod.replace(/_/g, ' ')} /> : null}
          {status.licenseVerifiedAt ? <KeyValue label="Verified" value={new Date(status.licenseVerifiedAt).toLocaleDateString()} /> : null}
        </View>
      ) : null}

      {success ? (
        method === 'state_bar_lookup' ? (
          <Notice tone="success" text="License verified successfully via state bar lookup!" />
        ) : (
          <Notice tone={outcome.tone} text={`${outcome.title}. ${outcome.body}`} />
        )
      ) : null}
      {error ? <Notice tone="danger" text={error} /> : null}

      <Text style={styles.label}>Verification Method</Text>
      <View style={styles.methods}>
        {(
          [
            { id: 'state_bar_lookup', title: 'State Bar Lookup', sub: 'Automatically verify active California State Bar licenses' },
            { id: 'manual_upload', title: 'Manual Upload', sub: 'Upload a copy of your license document' },
          ] as const
        ).map((m) => (
          <TouchableOpacity key={m.id} style={[styles.method, method === m.id && styles.methodOn]} onPress={() => setMethod(m.id)}>
            <Text style={styles.methodTitle}>{m.title}</Text>
            <Text style={settingsStyles.muted}>{m.sub}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {method === 'manual_upload' ? (
        <TouchableOpacity style={styles.drop} onPress={() => void pickFile()}>
          <Ionicons name="cloud-upload-outline" size={32} color={colors.muted} />
          <Text style={settingsStyles.link}>Upload a file</Text>
          <Text style={settingsStyles.muted}>PDF, PNG, JPG, GIF up to 10MB</Text>
          {file ? <Text style={styles.selected}>Selected: {file.name}</Text> : null}
        </TouchableOpacity>
      ) : null}

      <LabeledInput
        label={method === 'state_bar_lookup' ? 'License Number *' : 'License Number (Optional)'}
        value={licenseNumber}
        onChangeText={setLicenseNumber}
        placeholder={method === 'state_bar_lookup' ? 'Enter your state bar license number' : 'Enter your license number if known'}
        maxLength={40}
        autoCapitalize="characters"
        hint={
          method === 'manual_upload'
            ? 'Add your number and state and we will check them against the State Bar as soon as you upload, so you do not have to wait on a review.'
            : undefined
        }
      />
      <PickerField
        label={method === 'state_bar_lookup' ? 'State *' : 'State (Optional)'}
        value={licenseState ? stateName(licenseState) : ''}
        placeholder="Select a state"
        onPress={() => setStateOpen(true)}
      />

      {method === 'state_bar_lookup' ? (
        <PrimaryButton label={loading ? 'Verifying...' : 'Verify License'} onPress={() => void lookup()} busy={loading} />
      ) : (
        <PrimaryButton label={loading ? 'Uploading...' : 'Upload License'} onPress={() => void upload()} busy={loading} disabled={!file} />
      )}

      <OptionPickerSheet
        visible={stateOpen}
        title="License state"
        options={STATE_OPTIONS}
        selected={[licenseState]}
        emptyLabel="Select a state"
        onChange={([s]) => setLicenseState(s || '')}
        onClose={() => setStateOpen(false)}
      />
    </SettingsCard>
  )
}

const styles = StyleSheet.create({
  badgeRow: { flexDirection: 'row', marginBottom: space.md },
  current: { backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, marginBottom: space.md },
  currentTitle: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: 4 },
  label: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginBottom: 8 },
  methods: { gap: space.sm, marginBottom: space.md },
  method: { borderWidth: 2, borderColor: colors.border, borderRadius: radii.md, padding: space.md, gap: 2 },
  methodOn: { borderColor: colors.primary, backgroundColor: '#eef2ff' },
  methodTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  drop: { alignItems: 'center', gap: 4, borderWidth: 2, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.md, padding: space.lg, marginBottom: space.md },
  selected: { fontSize: 13, color: colors.text, marginTop: 4 },
})
