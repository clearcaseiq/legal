import { useCallback, useState } from 'react'
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import * as ImagePicker from 'expo-image-picker'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  getApiErrorMessage,
  getAttorneyDashboard,
  getAttorneyProfilePerformance,
  getMyAttorneyProfile,
  toAbsoluteApiUrl,
  updateAttorneyProfile,
  uploadAttorneyProfilePhoto,
  type AttorneyPerformance,
} from '../../src/lib/api'
import {
  applyPerformance,
  formatCurrency,
  formatPercentage,
  normalizeAttorneyProfile,
  toProfileUpdatePayload,
  type AttorneyProfileModel,
} from '../../src/lib/attorneyProfile'
import { formatClaimType } from '../../src/lib/formatLead'
import { ProfileOverviewTab } from '../../src/components/profile/ProfileOverviewTab'
import { PracticeTab } from '../../src/components/profile/PracticeTab'
import { CasePreferencesTab } from '../../src/components/profile/CasePreferencesTab'
import { KeyValue, Notice, SegmentedTabs, SettingsCard, StatTile, settingsStyles } from '../../src/components/SettingsUi'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, space } from '../../src/theme/tokens'

/** `id` doubles as the web's `?tab=` value so deep links land on the same section. */
const PROFILE_TABS = [
  { id: 'profile', label: 'Profile' },
  { id: 'practice', label: 'Practice' },
  { id: 'preferences', label: 'Case Preferences' },
  { id: 'performance', label: 'Performance' },
] as const
type ProfileTabId = (typeof PROFILE_TABS)[number]['id']
const isProfileTab = (v: unknown): v is ProfileTabId => PROFILE_TABS.some((t) => t.id === v)

type DashboardSnapshot = {
  recentLeads?: Array<{ status?: string; submittedAt?: string }>
  activeCases?: { contacted?: number; consultScheduled?: number; retained?: number }
  dashboard?: { totalLeadsReceived?: number; feesCollectedFromPayments?: number }
}

export default function AttorneyProfileScreen() {
  const params = useLocalSearchParams<{ tab?: string }>()
  const [tab, setTab] = useState<ProfileTabId>(isProfileTab(params.tab) ? params.tab : 'profile')
  const [profile, setProfile] = useState<AttorneyProfileModel | null>(null)
  const [performance, setPerformance] = useState<AttorneyPerformance | null>(null)
  const [dashboard, setDashboard] = useState<DashboardSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)

  const load = useCallback(async (initial: boolean) => {
    if (initial) setLoading(true)
    else setRefreshing(true)
    try {
      const [raw, perf, dash] = await Promise.all([
        getMyAttorneyProfile(),
        getAttorneyProfilePerformance('monthly').catch(() => null),
        getAttorneyDashboard().catch(() => null),
      ])
      setProfile(applyPerformance(normalizeAttorneyProfile(raw), perf))
      setPerformance(perf)
      setDashboard(dash as unknown as DashboardSnapshot | null)
      setError(null)
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to load your attorney profile.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      if (!saving) void load(profile === null)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load])
  )

  /** Always sends the whole profile with the patch applied, so one tab never clears another's fields. */
  const saveProfile = useCallback(
    async (patch: Partial<AttorneyProfileModel>): Promise<boolean> => {
      if (!profile) return false
      const next = { ...profile, ...patch }
      setSaving(true)
      setError(null)
      setSaved(false)
      try {
        const updated = await updateAttorneyProfile(toProfileUpdatePayload(next))
        setProfile(applyPerformance(normalizeAttorneyProfile(updated), performance))
        setSaved(true)
        setTimeout(() => setSaved(false), 3000)
        return true
      } catch (err) {
        setError(getApiErrorMessage(err) || 'Failed to save profile changes.')
        return false
      } finally {
        setSaving(false)
      }
    },
    [profile, performance]
  )

  const changePhoto = async () => {
    if (!profile || uploadingPhoto) return
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!permission.granted) {
      setError('Photo library permission is required to change your profile photo.')
      return
    }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: true, aspect: [1, 1], quality: 0.85 })
    if (result.canceled || !result.assets?.[0]?.uri) return
    const asset = result.assets[0]
    if ((asset.fileSize ?? 0) > 5 * 1024 * 1024) {
      setError('Profile photo must be 5MB or smaller.')
      return
    }
    setUploadingPhoto(true)
    setError(null)
    try {
      const updated = await uploadAttorneyProfilePhoto({ uri: asset.uri, name: asset.fileName || `photo-${Date.now()}.jpg`, mimeType: asset.mimeType })
      // The /photo endpoint returns only the profile row; merge the URL so name/bio survive.
      setProfile((prev) => (prev ? { ...prev, photoUrl: updated?.photoUrl ?? prev.photoUrl } : prev))
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to upload profile photo.')
    } finally {
      setUploadingPhoto(false)
    }
  }

  if (loading && !profile) return <ScreenState title="Loading your profile..." loading />
  if (!profile) {
    return (
      <ScreenState
        title="Profile Not Found"
        message={error || 'Unable to load your attorney profile.'}
        actionLabel="Try again"
        onAction={() => void load(true)}
      />
    )
  }

  const name = profile.attorney?.name || 'Your Profile'
  const photo = profile.photoUrl ? toAbsoluteApiUrl(profile.photoUrl) : null

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(false)} />}
      >
        {error ? <InlineErrorBanner message={error} onAction={() => setError(null)} actionLabel="Dismiss" /> : null}
        {saved ? <Notice tone="success" text="Profile saved." /> : null}

        <View style={styles.header}>
          <View>
            {photo ? (
              <Image source={{ uri: photo }} style={styles.photo} />
            ) : (
              <View style={[styles.photo, styles.photoFallback]}>
                <Ionicons name="person" size={36} color="#fff" />
              </View>
            )}
            <TouchableOpacity style={styles.photoButton} onPress={() => void changePhoto()} disabled={uploadingPhoto}>
              {uploadingPhoto ? <ActivityIndicator size="small" color={colors.primary} /> : <Text style={styles.photoButtonText}>Change Photo</Text>}
            </TouchableOpacity>
          </View>
          <View style={styles.headerText}>
            <Text style={styles.name}>{name}</Text>
            <View style={styles.rating}>
              <Text style={styles.ratingValue}>{profile.averageRating}</Text>
              {[0, 1, 2, 3, 4].map((i) => (
                <Ionicons key={i} name={i < Math.floor(profile.averageRating) ? 'star' : 'star-outline'} size={14} color={i < Math.floor(profile.averageRating) ? '#facc15' : colors.muted} />
              ))}
              <Text style={settingsStyles.muted}> {profile.totalReviews} reviews</Text>
            </View>
            <View style={styles.specialties}>
              {profile.specialties.map((s) => (
                <View key={s} style={styles.specialty}>
                  <Text style={styles.specialtyText}>{formatClaimType(s)}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
        {profile.bio ? <Text style={styles.bio}>{profile.bio}</Text> : null}

        <SegmentedTabs tabs={PROFILE_TABS} value={tab} onChange={(id) => {
          setTab(id)
          router.setParams({ tab: id })
        }} />

        {tab === 'profile' ? <ProfileOverviewTab profile={profile} onSave={saveProfile} /> : null}
        {tab === 'practice' ? <PracticeTab profile={profile} saving={saving} onSave={saveProfile} onProfileChanged={() => load(false)} /> : null}
        {tab === 'preferences' ? <CasePreferencesTab profile={profile} saving={saving} onSave={saveProfile} /> : null}
        {tab === 'performance' ? <PerformanceTab profile={profile} performance={performance} dashboard={dashboard} /> : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function PerformanceTab({ profile, performance, dashboard }: { profile: AttorneyProfileModel; performance: AttorneyPerformance | null; dashboard: DashboardSnapshot | null }) {
  const year = new Date().getFullYear()
  const recent = dashboard?.recentLeads || []
  const totalCases = dashboard?.dashboard?.totalLeadsReceived ?? performance?.leadMetrics?.totalLeads ?? profile.totalCases ?? 0
  const casesThisYear = recent.length
    ? recent.filter((l) => {
        const d = l.submittedAt ? new Date(l.submittedAt) : null
        return d && !Number.isNaN(d.getTime()) && d.getFullYear() === year
      }).length
    : null
  const activeCases =
    recent.filter((l) => ['contacted', 'consulted', 'retained'].includes(l.status || '')).length ||
    (dashboard?.activeCases?.contacted ?? 0) + (dashboard?.activeCases?.consultScheduled ?? 0) + (dashboard?.activeCases?.retained ?? 0)
  const totalSettlements = performance?.financialMetrics?.feesCollectedFromPayments ?? dashboard?.dashboard?.feesCollectedFromPayments ?? profile.totalSettlements ?? 0
  const averageSettlement = performance?.financialMetrics?.averageFee ?? profile.averageSettlement ?? 0
  const largestSettlement = profile.verifiedVerdicts.reduce((max, v) => Math.max(max, Number(v?.settlementAmount || 0)), 0) || averageSettlement
  const successRate = performance?.leadMetrics?.conversionRate ?? profile.successRate ?? 0
  const satisfaction = profile.averageRating ?? 0
  const repeatRate = performance?.leadMetrics?.acceptanceRate ?? 0

  return (
    <View>
      <SettingsCard title="Quick Stats">
        <View style={settingsStyles.wrap}>
          <StatTile label="Total Cases" value={String(totalCases)} tone={colors.primary} />
          <StatTile label="Success Rate" value={formatPercentage(successRate)} tone={colors.success} />
          <StatTile label="Avg Settlement" value={formatCurrency(averageSettlement)} tone="#7c3aed" />
          <StatTile label="Total Settlements" value={formatCurrency(totalSettlements)} tone="#ca8a04" />
        </View>
      </SettingsCard>
      <SettingsCard title="Case Volume">
        <KeyValue label="Total Cases" value={String(totalCases)} />
        <KeyValue label="Cases This Year" value={casesThisYear === null ? '—' : String(casesThisYear)} />
        <KeyValue label="Active Cases" value={String(activeCases)} />
      </SettingsCard>
      <SettingsCard title="Financial Performance">
        <KeyValue label="Total Settlements" value={formatCurrency(totalSettlements)} />
        <KeyValue label="Average Settlement" value={formatCurrency(averageSettlement)} />
        <KeyValue label="Largest Settlement" value={formatCurrency(largestSettlement)} />
      </SettingsCard>
      <SettingsCard title="Success Metrics">
        <KeyValue label="Success Rate" value={formatPercentage(successRate)} />
        <KeyValue label="Client Satisfaction" value={`${satisfaction.toFixed(1)}/5.0`} />
        <KeyValue label="Repeat Clients" value={formatPercentage(repeatRate)} />
      </SettingsCard>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl * 2 },
  header: { flexDirection: 'row', gap: space.lg, marginBottom: space.md },
  photo: { width: 88, height: 88, borderRadius: 44 },
  photoFallback: { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  photoButton: { marginTop: space.sm, alignItems: 'center', paddingVertical: 6, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  photoButtonText: { fontSize: 12, fontWeight: '600', color: colors.primary },
  headerText: { flex: 1 },
  name: { fontSize: 20, fontWeight: '800', color: colors.text },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 4 },
  ratingValue: { fontSize: 15, fontWeight: '700', color: colors.primary, marginRight: 4 },
  specialties: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: space.sm },
  specialty: { backgroundColor: '#dbeafe', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  specialtyText: { fontSize: 11, fontWeight: '600', color: '#1e40af' },
  bio: { fontSize: 14, color: colors.textSecondary, lineHeight: 20, marginBottom: space.md },
})
