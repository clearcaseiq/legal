import { useCallback, useState } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Modal,
  ActivityIndicator,
  Linking,
  ScrollView,
  Image,
  Alert,
} from 'react-native'
import { useFocusEffect } from 'expo-router'
import { router } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import * as ImagePicker from 'expo-image-picker'
import { useAuth } from '../../../src/contexts/AuthContext'
import { BrandWordmark } from '../../../src/components/BrandWordmark'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { useNotifications } from '../../../src/contexts/NotificationContext'
import {
  deletePlaintiffAvatar,
  disconnectAttorneyCalendar,
  getApiErrorMessage,
  getAttorneyCalendarConnectUrl,
  getAttorneyCalendarHealth,
  syncAttorneyCalendar,
  toAbsoluteApiUrl,
  uploadPlaintiffAvatar,
  type AttorneyCalendarConnection,
} from '../../../src/lib/api'
import { brand, colors, radii, space, shadows } from '../../../src/theme/tokens'
import { LEGAL_LINKS, NOT_A_LAW_FIRM, NOT_A_LAW_FIRM_PLAINTIFF } from '../../../src/lib/legalLinks'
import { MOBILE_LANGUAGES, tMobile, type MobileLanguage } from '../../../src/i18n/messages'

export default function AccountScreen() {
  const {
    user,
    logout,
    hasBiometrics,
    startupError,
    retryAuthCheck,
    preferredLanguage,
    setPreferredLanguage,
    updateUser,
  } = useAuth()
  const isAttorney = user?.role !== 'plaintiff'
  const { expoPushToken, permissionStatus, setupIssue, isSettingUp, refreshPushSetup } = useNotifications()
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [calendarConnections, setCalendarConnections] = useState<AttorneyCalendarConnection[]>([])
  const [calendarLoading, setCalendarLoading] = useState(false)
  const [calendarActionProvider, setCalendarActionProvider] = useState<string | null>(null)
  const [calendarMessage, setCalendarMessage] = useState<string | null>(null)

  const loadCalendarHealth = useCallback(async () => {
    if (!isAttorney) return
    try {
      setCalendarLoading(true)
      const response = await getAttorneyCalendarHealth()
      setCalendarConnections(response.connections || [])
    } catch (error) {
      setCalendarMessage(getApiErrorMessage(error))
    } finally {
      setCalendarLoading(false)
    }
  }, [isAttorney])

  useFocusEffect(
    useCallback(() => {
      void loadCalendarHealth()
    }, [loadCalendarHealth])
  )

  async function handleLogout() {
    setLoggingOut(true)
    setLogoutError(null)
    try {
      await logout()
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {}
      router.replace('/(auth)/login')
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Unable to sign out right now.')
    } finally {
      setLoggingOut(false)
      setConfirmLogoutOpen(false)
    }
  }

  async function openLegalPage(url: string) {
    try {
      await Linking.openURL(url)
    } catch {
      setLogoutError('Unable to open that page. Visit clearcaseiq.com in your browser.')
    }
  }

  async function openNotificationSettings() {
    try {
      await Linking.openSettings()
    } catch {
      setLogoutError('Unable to open system settings on this device.')
    }
  }

  async function handleConnectCalendar(provider: 'google' | 'microsoft') {
    try {
      setCalendarMessage(null)
      setCalendarActionProvider(provider)
      const response = await getAttorneyCalendarConnectUrl(provider)
      await Linking.openURL(response.authorizeUrl)
      setCalendarMessage('Finish authorization in the browser, then return here and pull to refresh or tap Sync now.')
    } catch (error) {
      setCalendarMessage(getApiErrorMessage(error))
    } finally {
      setCalendarActionProvider(null)
    }
  }

  async function handleSyncCalendar(provider: 'google' | 'microsoft') {
    try {
      setCalendarMessage(null)
      setCalendarActionProvider(provider)
      const response = await syncAttorneyCalendar(provider)
      await loadCalendarHealth()
      setCalendarMessage(
        `Synced ${response.syncedBlocks} busy time block${response.syncedBlocks === 1 ? '' : 's'} from ${
          provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'
        }.`
      )
    } catch (error) {
      setCalendarMessage(getApiErrorMessage(error))
    } finally {
      setCalendarActionProvider(null)
    }
  }

  async function handleDisconnectCalendar(provider: 'google' | 'microsoft') {
    try {
      setCalendarMessage(null)
      setCalendarActionProvider(provider)
      await disconnectAttorneyCalendar(provider)
      await loadCalendarHealth()
      setCalendarMessage(`${provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'} disconnected.`)
    } catch (error) {
      setCalendarMessage(getApiErrorMessage(error))
    } finally {
      setCalendarActionProvider(null)
    }
  }

  async function pickAndUploadPhoto() {
    if (isAttorney || photoBusy) return
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
      if (!permission.granted) {
        setLogoutError('Photo library permission is required to upload a profile photo.')
        return
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
      })
      if (result.canceled || !result.assets?.[0]?.uri) return

      const asset = result.assets[0]
      setPhotoBusy(true)
      setLogoutError(null)
      const updated = await uploadPlaintiffAvatar(
        asset.uri,
        asset.fileName || `avatar-${Date.now()}.jpg`,
        asset.mimeType || 'image/jpeg'
      )
      updateUser({ avatar: updated?.avatar ?? null })
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {}
    } catch (error) {
      setLogoutError(getApiErrorMessage(error))
    } finally {
      setPhotoBusy(false)
    }
  }

  async function removePhoto() {
    if (isAttorney || photoBusy || !user?.avatar) return
    try {
      setPhotoBusy(true)
      setLogoutError(null)
      await deletePlaintiffAvatar()
      updateUser({ avatar: null })
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {}
    } catch (error) {
      setLogoutError(getApiErrorMessage(error))
    } finally {
      setPhotoBusy(false)
    }
  }

  function openPhotoOptions() {
    if (isAttorney) return
    const buttons: Array<{ text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }> = [
      {
        text: user?.avatar
          ? tMobile(preferredLanguage, 'changePhoto')
          : tMobile(preferredLanguage, 'uploadPhoto'),
        onPress: () => {
          void pickAndUploadPhoto()
        },
      },
    ]
    if (user?.avatar) {
      buttons.push({
        text: tMobile(preferredLanguage, 'removePhoto'),
        style: 'destructive',
        onPress: () => {
          void removePhoto()
        },
      })
    }
    buttons.push({ text: 'Cancel', style: 'cancel' })
    Alert.alert(tMobile(preferredLanguage, 'photoOptions'), undefined, buttons)
  }

  const avatarUri = !isAttorney && user?.avatar ? toAbsoluteApiUrl(user.avatar) : null

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
      <View style={styles.profileCard}>
        <View style={styles.brandRow}>
          <BrandWordmark variant="compact" />
        </View>
        <Text style={styles.profileHeading}>
          {isAttorney ? tMobile(preferredLanguage, 'myProfile') : 'My client account'}
        </Text>
        <TouchableOpacity
          style={styles.avatar}
          onPress={!isAttorney ? openPhotoOptions : undefined}
          disabled={isAttorney || photoBusy}
          accessibilityRole={!isAttorney ? 'button' : undefined}
          accessibilityLabel={!isAttorney ? tMobile(preferredLanguage, 'photoOptions') : undefined}
        >
          {photoBusy ? (
            <ActivityIndicator color="#fff" />
          ) : avatarUri ? (
            <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
          ) : (
            <Ionicons name="person" size={36} color="#fff" />
          )}
        </TouchableOpacity>
        {!isAttorney ? (
          <TouchableOpacity onPress={openPhotoOptions} disabled={photoBusy} style={styles.photoAction}>
            <Text style={styles.photoActionText}>
              {user?.avatar
                ? tMobile(preferredLanguage, 'changePhoto')
                : tMobile(preferredLanguage, 'uploadPhoto')}
            </Text>
          </TouchableOpacity>
        ) : null}
        <Text style={styles.name}>
          {user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || (isAttorney ? 'Attorney' : 'Client') : isAttorney ? 'Attorney' : 'Client'}
        </Text>
        <Text style={styles.email}>{user?.email || '—'}</Text>
      </View>

      <View style={styles.list}>
        <Text style={styles.section}>{tMobile(preferredLanguage, 'language')}</Text>
        <Text style={[styles.rowSub, styles.languageHint]}>{tMobile(preferredLanguage, 'languageHint')}</Text>
        <View style={styles.languageRow}>
          {MOBILE_LANGUAGES.map((lang) => {
            const active = preferredLanguage === lang.code
            return (
              <TouchableOpacity
                key={lang.code}
                style={[styles.languageChip, active && styles.languageChipActive]}
                onPress={() => { void setPreferredLanguage(lang.code as MobileLanguage) }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={lang.label}
              >
                <Text style={[styles.languageChipText, active && styles.languageChipTextActive]}>{lang.label}</Text>
              </TouchableOpacity>
            )
          })}
        </View>

        <Text style={[styles.section, styles.sectionSpacing]}>{tMobile(preferredLanguage, 'security')}</Text>
        {startupError ? (
          <InlineErrorBanner message={startupError} onAction={() => { void retryAuthCheck() }} />
        ) : null}
        {logoutError ? (
          <InlineErrorBanner message={logoutError} onAction={() => setLogoutError(null)} actionLabel="Dismiss" />
        ) : null}
        <View style={styles.row}>
          <Ionicons name="finger-print-outline" size={22} color={colors.textSecondary} />
          <View style={styles.rowText}>
            <Text style={styles.rowTitle}>Face ID / Touch ID</Text>
            <Text style={styles.rowSub}>
              {hasBiometrics
                ? 'Use biometrics to unlock after you have signed in once with password.'
                : 'Not available on this device.'}
            </Text>
          </View>
        </View>
        <View style={[styles.row, styles.rowSpacing]}>
          <Ionicons name="notifications-outline" size={22} color={colors.textSecondary} />
          <View style={styles.rowText}>
            <Text style={styles.rowTitle}>Push notifications</Text>
            <Text style={styles.rowStatus}>
              {isSettingUp
                ? 'Checking setup...'
                : expoPushToken
                  ? 'Ready'
                  : permissionStatus === 'granted'
                    ? 'Configuring'
                    : setupIssue
                      ? 'Action needed'
                      : 'Not enabled'}
            </Text>
            <Text style={styles.rowSub}>
              {setupIssue
                ? setupIssue
                : expoPushToken
                  ? isAttorney
                    ? 'Ready to receive case matches, chat alerts, and consult reminders.'
                    : 'Ready to receive case updates and reminders.'
                  : permissionStatus === 'granted'
                    ? 'Permission granted. Waiting for a device token.'
                    : 'Notifications are not enabled yet.'}
            </Text>
            <View style={styles.rowActions}>
              <TouchableOpacity
                style={[styles.inlineButton, isSettingUp && styles.inlineButtonDisabled]}
                onPress={() => { void refreshPushSetup() }}
                disabled={isSettingUp}
              >
                {isSettingUp ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={styles.inlineButtonText}>
                    {expoPushToken ? 'Refresh setup' : 'Retry setup'}
                  </Text>
                )}
              </TouchableOpacity>
              {setupIssue || permissionStatus !== 'granted' ? (
                <TouchableOpacity style={styles.inlineButton} onPress={() => { void openNotificationSettings() }}>
                  <Text style={styles.inlineButtonText}>Open settings</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </View>
        {isAttorney ? (
          <View style={[styles.row, styles.rowSpacing]}>
            <Ionicons name="calendar-outline" size={22} color={colors.textSecondary} />
            <View style={styles.rowText}>
              <Text style={styles.rowTitle}>Calendar sync</Text>
              <Text style={styles.rowSub}>
                Connect Google or Microsoft Calendar so consult scheduling can respect your current availability.
              </Text>
              <View style={styles.rowActions}>
                <TouchableOpacity style={styles.inlineButton} onPress={() => router.push('/(app)/scheduling')}>
                  <Text style={styles.inlineButtonText}>Booking link & Zoom</Text>
                </TouchableOpacity>
              </View>
              {calendarMessage ? (
                <Text style={[styles.rowSub, styles.calendarMessage]}>{calendarMessage}</Text>
              ) : null}
              {calendarLoading ? (
                <ActivityIndicator size="small" color={colors.primary} style={styles.calendarLoader} />
              ) : (
                <View style={styles.calendarCards}>
                  {(['google', 'microsoft'] as const).map((provider) => {
                    const connection = calendarConnections.find((item) => item.provider === provider)
                    const connected = !!connection?.connected
                    const label = provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'
                    const busyBlocks = connection?.health?.busyBlockCount ?? 0
                    const actionLoading = calendarActionProvider === provider
                    return (
                      <View key={provider} style={styles.calendarCard}>
                        <View style={styles.calendarCardTop}>
                          <Text style={styles.calendarTitle}>{label}</Text>
                          <Text style={[styles.calendarStatus, connected ? styles.calendarStatusConnected : styles.calendarStatusDisconnected]}>
                            {connected ? 'Connected' : 'Off'}
                          </Text>
                        </View>
                        <Text style={styles.calendarDetail}>
                          {connected
                            ? `${connection?.externalAccountEmail || connection?.calendarName || 'Connected'}${
                                connection?.lastSyncedAt ? ` · synced ${new Date(connection.lastSyncedAt).toLocaleDateString()}` : ''
                              }`
                            : 'Not connected'}
                        </Text>
                        {connected ? (
                          <Text style={styles.calendarDetail}>
                            {busyBlocks} busy block{busyBlocks === 1 ? '' : 's'} synced
                            {connection?.autoSyncEnabled ? ' · auto-sync active' : ''}
                          </Text>
                        ) : null}
                        {connection?.lastSyncError ? <Text style={styles.calendarError}>{connection.lastSyncError}</Text> : null}
                        <View style={styles.rowActions}>
                          <TouchableOpacity
                            style={[styles.inlineButton, actionLoading && styles.inlineButtonDisabled]}
                            onPress={() => { void handleConnectCalendar(provider) }}
                            disabled={actionLoading}
                          >
                            <Text style={styles.inlineButtonText}>{connected ? 'Reconnect' : 'Connect'}</Text>
                          </TouchableOpacity>
                          {connected ? (
                            <>
                              <TouchableOpacity
                                style={[styles.inlineButton, actionLoading && styles.inlineButtonDisabled]}
                                onPress={() => { void handleSyncCalendar(provider) }}
                                disabled={actionLoading}
                              >
                                <Text style={styles.inlineButtonText}>Sync now</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[styles.inlineButton, actionLoading && styles.inlineButtonDisabled]}
                                onPress={() => { void handleDisconnectCalendar(provider) }}
                                disabled={actionLoading}
                              >
                                <Text style={styles.inlineButtonText}>Disconnect</Text>
                              </TouchableOpacity>
                            </>
                          ) : null}
                        </View>
                      </View>
                    )
                  })}
                </View>
              )}
            </View>
          </View>
        ) : null}
      </View>

      {isAttorney ? (
        <View style={styles.list}>
          <Text style={styles.section}>Practice & firm</Text>
          {(
            [
              { key: 'profile', label: 'My Profile', sub: 'Profile, practice areas, case preferences, performance', icon: 'person-circle-outline', to: '/(app)/attorney-profile' },
              { key: 'firm-dashboard', label: 'Firm Dashboard', sub: 'Team & roles, templates, workflow, time', icon: 'business-outline', to: '/(app)/firm-dashboard' },
              { key: 'firm-settings', label: 'Firm Settings', sub: 'Logo, intake automation, welcome packet, details', icon: 'settings-outline', to: '/(app)/firm-settings' },
              { key: 'billing', label: 'Plan & payments', sub: 'Card, subscription, lead credits, payment history', icon: 'card-outline', to: '/(app)/attorney-billing' },
            ] as const
          ).map((item, i) => (
            <TouchableOpacity
              key={item.key}
              style={[styles.row, i > 0 && styles.rowSpacing, styles.rowCenter]}
              onPress={() => router.push(item.to)}
              activeOpacity={0.8}
              accessibilityRole="button"
            >
              <Ionicons name={item.icon} size={22} color={colors.textSecondary} />
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{item.label}</Text>
                <Text style={styles.rowSub}>{item.sub}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      {/* Legal. The store builds previously shipped with no Terms, no Privacy,
          and no statement of what ClearCaseIQ is — this is the app's equivalent
          of the web footer (T4). */}
      <View style={styles.list}>
        <Text style={styles.section}>Legal</Text>
        <View style={styles.row}>
          <Ionicons name="document-text-outline" size={22} color={colors.textSecondary} />
          <View style={styles.rowText}>
            <Text style={styles.rowTitle}>About ClearCaseIQ</Text>
            <Text style={styles.rowSub}>{isAttorney ? NOT_A_LAW_FIRM : NOT_A_LAW_FIRM_PLAINTIFF}</Text>
          </View>
        </View>
        {(
          [
            { key: 'terms', label: 'Terms of Service', url: LEGAL_LINKS.terms, icon: 'reader-outline' },
            { key: 'privacy', label: 'Privacy Policy', url: LEGAL_LINKS.privacy, icon: 'lock-closed-outline' },
            { key: 'disclosures', label: 'Disclosures', url: LEGAL_LINKS.disclosures, icon: 'information-circle-outline' },
            { key: 'ai', label: 'AI Disclosure', url: LEGAL_LINKS.aiDisclosure, icon: 'sparkles-outline' },
          ] as const
        ).map((item) => (
          <TouchableOpacity
            key={item.key}
            style={[styles.row, styles.rowSpacing, styles.rowCenter]}
            onPress={() => { void openLegalPage(item.url) }}
            activeOpacity={0.8}
            accessibilityRole="link"
            accessibilityLabel={`${item.label}, opens in your browser`}
          >
            <Ionicons name={item.icon} size={22} color={colors.textSecondary} />
            <View style={styles.rowText}>
              <Text style={styles.rowTitle}>{item.label}</Text>
            </View>
            <Ionicons name="open-outline" size={18} color={colors.muted} />
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity
        style={[styles.logout, loggingOut && styles.logoutDisabled]}
        onPress={() => {
          setLogoutError(null)
          setConfirmLogoutOpen(true)
        }}
        activeOpacity={0.9}
        disabled={loggingOut}
      >
        <Ionicons name="log-out-outline" size={22} color={colors.danger} />
        <Text style={styles.logoutText}>{tMobile(preferredLanguage, 'logout')}</Text>
      </TouchableOpacity>

      <Text style={styles.footer}>
        {isAttorney ? `${brand.displayNameAttorney} · Secure connection to your firm dashboard` : `${brand.displayName} · Secure connection to your case updates`}
      </Text>
      </ScrollView>

      <Modal visible={confirmLogoutOpen} animationType="fade" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Sign out</Text>
            <Text style={styles.modalText}>
              {isAttorney
                ? 'You will need to sign in again to review cases, messages, and reminders.'
                : 'You will need to sign in again to review your case updates and reminders.'}
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setConfirmLogoutOpen(false)}
                disabled={loggingOut}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalConfirm, loggingOut && styles.inlineButtonDisabled]}
                onPress={() => { void handleLogout() }}
                disabled={loggingOut}
              >
                {loggingOut ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.modalConfirmText}>Sign out</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  scrollContent: { padding: space.lg, paddingBottom: space.xxl },
  profileCard: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    padding: space.xl,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: space.xl,
    ...shadows.card,
  },
  brandRow: {
    marginBottom: space.md,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  profileHeading: {
    fontSize: 18,
    fontWeight: '800',
    color: colors.text,
    marginBottom: space.md,
    alignSelf: 'stretch',
    textAlign: 'center',
  },
  languageHint: { marginBottom: space.md, marginTop: -4 },
  languageRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  languageChip: {
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  languageChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primary + '14',
  },
  languageChipText: { fontSize: 14, fontWeight: '700', color: colors.text },
  languageChipTextActive: { color: colors.primaryDark },
  sectionSpacing: { marginTop: space.xl },
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.nav,
    borderWidth: 2,
    borderColor: colors.brandAccent + '55',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
    overflow: 'hidden',
  },
  avatarImage: { width: 72, height: 72 },
  photoAction: { marginBottom: space.md },
  photoActionText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  name: { fontSize: 22, fontWeight: '800', color: colors.text },
  email: { fontSize: 15, color: colors.textSecondary, marginTop: 4 },
  list: { marginBottom: space.xl },
  section: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, marginBottom: space.md, textTransform: 'uppercase' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, backgroundColor: colors.card, padding: space.lg, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border },
  rowSpacing: { marginTop: space.md },
  rowCenter: { alignItems: 'center' },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 16, fontWeight: '600', color: colors.text },
  rowStatus: { fontSize: 13, fontWeight: '700', color: colors.primary, marginTop: 6 },
  rowSub: { fontSize: 14, color: colors.textSecondary, marginTop: 4, lineHeight: 20 },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  calendarMessage: { color: colors.primary, fontWeight: '700' },
  calendarLoader: { alignSelf: 'flex-start', marginTop: space.md },
  calendarCards: { gap: space.md, marginTop: space.md },
  calendarCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    padding: space.md,
    backgroundColor: colors.surface,
  },
  calendarCardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  calendarTitle: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.text },
  calendarStatus: { fontSize: 12, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  calendarStatusConnected: { color: colors.success, backgroundColor: colors.successMuted },
  calendarStatusDisconnected: { color: colors.textSecondary, backgroundColor: colors.border },
  calendarDetail: { fontSize: 12, color: colors.textSecondary, marginTop: 6, lineHeight: 17 },
  calendarError: { fontSize: 12, color: colors.warning, marginTop: 6, lineHeight: 17 },
  inlineButton: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.primary + '55',
    backgroundColor: colors.primary + '10',
  },
  inlineButtonDisabled: { opacity: 0.6 },
  inlineButtonText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  logout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.dangerMuted,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  logoutDisabled: { opacity: 0.7 },
  logoutText: { fontSize: 17, fontWeight: '700', color: colors.danger },
  footer: { fontSize: 12, color: colors.muted, textAlign: 'center', marginTop: space.xl, lineHeight: 18 },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#00000066',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
  },
  modalCard: {
    width: '100%',
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    padding: space.xl,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.card,
  },
  modalTitle: { fontSize: 22, fontWeight: '800', color: colors.text },
  modalText: { fontSize: 14, lineHeight: 21, color: colors.textSecondary, marginTop: space.sm },
  modalActions: { flexDirection: 'row', gap: space.md, marginTop: space.xl },
  modalCancel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalCancelText: { fontSize: 16, fontWeight: '700', color: colors.textSecondary },
  modalConfirm: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space.md,
    borderRadius: radii.lg,
    backgroundColor: colors.danger,
  },
  modalConfirmText: { fontSize: 16, fontWeight: '800', color: '#fff' },
})
