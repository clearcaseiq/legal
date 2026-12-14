import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import * as DocumentPicker from 'expo-document-picker'
import {
  getPlaintiffNegotiations,
  submitPlaintiffNegotiationDecision,
  toAbsoluteApiUrl,
  uploadEvidenceFile,
  type PlaintiffNegotiationEntry,
} from '../../../src/lib/api'
import { isOfferDecisionAllowed, offerDecisionState, offerExpiryLabel } from '../../../src/lib/plaintiffOffers'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { ScreenState } from '../../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../../src/theme/tokens'

export default function PlaintiffOfferDetailScreen() {
  const params = useLocalSearchParams<{ eventId?: string; caseId?: string }>()
  const eventId = typeof params.eventId === 'string' ? params.eventId : ''
  const caseId = typeof params.caseId === 'string' ? params.caseId : ''
  const [entry, setEntry] = useState<PlaintiffNegotiationEntry | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!caseId || !eventId) return
    try {
      setError(null)
      const entries = await getPlaintiffNegotiations(caseId)
      const found = entries.find((item) => item.id === eventId) || null
      setEntry(found)
      if (!found) setError('This offer is no longer available.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load this offer.')
    }
  }, [caseId, eventId])

  useEffect(() => {
    void load()
  }, [load])

  async function decide(decision: 'accepted' | 'declined') {
    if (!entry || !isOfferDecisionAllowed(entry) || busy) return
    Alert.alert(
      decision === 'accepted' ? 'Accept this offer?' : 'Decline this offer?',
      'Your response is final and will be sent to your case team.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: decision === 'accepted' ? 'Accept' : 'Decline',
          style: decision === 'declined' ? 'destructive' : 'default',
          onPress: () => {
            setBusy(true)
            setError(null)
            void submitPlaintiffNegotiationDecision(caseId, entry.id, decision, note)
              .then(setEntry)
              .catch((err) => setError(err?.response?.data?.error || 'Unable to save your decision.'))
              .finally(() => setBusy(false))
          },
        },
      ]
    )
  }

  async function uploadSupportingProof() {
    if (!entry || uploading) return
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'image/*'],
        copyToCacheDirectory: true,
      })
      if (result.canceled || !result.assets[0]) return
      const asset = result.assets[0]
      const form = new FormData()
      form.append('file', {
        uri: asset.uri,
        name: asset.name,
        type: asset.mimeType || 'application/octet-stream',
      } as any)
      form.append('assessmentId', caseId)
      form.append('category', 'settlement')
      form.append('subcategory', 'client_offer_response')
      form.append('description', `Supporting document for ${entry.eventType} ${entry.id}`)
      setUploading(true)
      setError(null)
      await uploadEvidenceFile(form)
      Alert.alert('Document uploaded', 'Your case team can now review this supporting document.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload that document.')
    } finally {
      setUploading(false)
    }
  }

  if (!entry && !error) {
    return <ScreenState title="Loading offer" message="Retrieving the latest terms." loading />
  }

  if (!entry) {
    return <ScreenState icon="alert-circle-outline" title="Offer unavailable" message={error || 'This offer could not be found.'} />
  }

  const state = offerDecisionState(entry)
  const expiry = offerExpiryLabel(entry.expiresAt)
  const canDecide = isOfferDecisionAllowed(entry)

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}
      <View style={styles.card}>
        <Text style={styles.kind}>{entry.eventType.replace(/_/g, ' ')}</Text>
        <Text style={styles.amount}>
          {typeof entry.amount === 'number'
            ? entry.amount.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
            : 'Terms update'}
        </Text>
        <Text style={styles.meta}>
          {entry.insurerName || (entry.counterpartyType === 'claimant' ? 'Your case team' : 'Carrier')} ·{' '}
          {new Date(entry.eventDate).toLocaleDateString()}
        </Text>
        {expiry ? <Text style={[styles.expiry, state === 'expired' && styles.expired]}>{expiry}</Text> : null}
        {entry.terms ? (
          <View style={styles.section}>
            <Text style={styles.label}>Terms</Text>
            <Text style={styles.body}>{entry.terms}</Text>
          </View>
        ) : null}
        <View style={styles.section}>
          <Text style={styles.label}>Proof and supporting documents</Text>
          {entry.proofFiles.length === 0 ? <Text style={styles.body}>No carrier documents were attached.</Text> : null}
          {entry.proofFiles.map((file) => (
            <TouchableOpacity
              key={file.id}
              style={styles.file}
              disabled={!file.fileUrl}
              onPress={() => file.fileUrl && void Linking.openURL(toAbsoluteApiUrl(file.fileUrl))}
            >
              <Ionicons name="document-attach-outline" size={20} color={colors.primary} />
              <Text style={styles.fileName} numberOfLines={1}>{file.originalName}</Text>
              <Ionicons name="open-outline" size={17} color={colors.muted} />
            </TouchableOpacity>
          ))}
          <TouchableOpacity style={styles.upload} onPress={() => void uploadSupportingProof()} disabled={uploading}>
            <Ionicons name="cloud-upload-outline" size={19} color={colors.primary} />
            <Text style={styles.uploadText}>{uploading ? 'Uploading…' : 'Upload supporting proof'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      {canDecide ? (
        <View style={styles.card}>
          <Text style={styles.label}>Optional note to your case team</Text>
          <TextInput
            style={styles.input}
            multiline
            maxLength={2000}
            value={note}
            onChangeText={setNote}
            placeholder="Questions or instructions about your decision"
            placeholderTextColor={colors.muted}
          />
          <View style={styles.actions}>
            <TouchableOpacity style={[styles.action, styles.accept]} disabled={busy} onPress={() => void decide('accepted')}>
              <Text style={styles.acceptText}>{busy ? 'Saving…' : 'Accept'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.action, styles.decline]} disabled={busy} onPress={() => void decide('declined')}>
              <Text style={styles.declineText}>Decline</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={styles.status}>
          <Ionicons name={state === 'accepted' ? 'checkmark-circle' : 'information-circle'} size={22} color={colors.primary} />
          <Text style={styles.statusText}>
            {state === 'expired' ? 'This offer has expired and can no longer be changed.' : `Decision: ${state}`}
          </Text>
        </View>
      )}
      <TouchableOpacity style={styles.back} onPress={() => router.back()}>
        <Text style={styles.backText}>Back to offers</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.xl,
    marginBottom: space.lg,
    ...shadows.card,
  },
  kind: { fontSize: 13, fontWeight: '800', textTransform: 'uppercase', color: colors.textSecondary },
  amount: { fontSize: 30, fontWeight: '800', color: colors.text, marginTop: 5 },
  meta: { fontSize: 14, color: colors.textSecondary, marginTop: 5 },
  expiry: { fontSize: 13, fontWeight: '800', color: colors.warning, marginTop: space.sm },
  expired: { color: colors.danger },
  section: { marginTop: space.xl },
  label: { fontSize: 13, fontWeight: '800', color: colors.text, marginBottom: space.sm },
  body: { fontSize: 14, lineHeight: 21, color: colors.textSecondary },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
    marginTop: space.sm,
  },
  fileName: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.text },
  upload: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.md },
  uploadText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  input: {
    minHeight: 96,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
    color: colors.text,
    textAlignVertical: 'top',
  },
  actions: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
  action: { flex: 1, alignItems: 'center', paddingVertical: space.md, borderRadius: radii.md },
  accept: { backgroundColor: colors.success },
  decline: { borderWidth: 1, borderColor: colors.danger },
  acceptText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  declineText: { color: colors.danger, fontSize: 15, fontWeight: '800' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
  statusText: { flex: 1, color: colors.textSecondary, fontSize: 14, textTransform: 'capitalize' },
  back: { alignItems: 'center', padding: space.md },
  backText: { fontSize: 14, fontWeight: '700', color: colors.primary },
})
