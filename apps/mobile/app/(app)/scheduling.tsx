import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useFocusEffect } from 'expo-router'
import {
  connectZoom,
  createEventType,
  deleteEventType,
  disconnectZoom,
  getApiErrorMessage,
  getSchedulingSettings,
  getZoomAccount,
  updateEventType,
  updateSchedulingAvailability,
  updateSchedulingSettings,
  type BookingLocationType,
  type SchedulingEventType,
  type SchedulingSettings,
} from '../../src/lib/api'
import {
  COMMON_TIMEZONES,
  availabilityError,
  availabilityPayload,
  copyDayTo,
  formatDuration,
  nextSlot,
  normalizeDays,
  normalizeSlug,
  slugError,
  type EditableDay,
} from '../../src/lib/scheduling'
import { FormSheet, type FormField, type FormValues } from '../../src/components/FormSheet'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const LOCATION_LABEL: Record<BookingLocationType, string> = { video: 'Video call (Zoom)', phone: 'Phone call', in_person: 'In person' }

const EVENT_FIELDS: FormField[] = [
  { key: 'name', label: 'Name', kind: 'text', placeholder: 'e.g. 30-min case consultation' },
  { key: 'durationMinutes', label: 'Duration (minutes)', kind: 'number' },
  {
    key: 'locationType',
    label: 'Location',
    kind: 'select',
    options: (Object.keys(LOCATION_LABEL) as BookingLocationType[]).map((value) => ({ value, label: LOCATION_LABEL[value] })),
  },
  {
    key: 'location',
    label: 'Address or dial-in note',
    kind: 'text',
    visible: (v) => v.locationType !== 'video',
  },
  { key: 'description', label: 'Description (optional)', kind: 'multiline' },
  { key: 'bufferAfterMinutes', label: 'Buffer after (min)', kind: 'number' },
  { key: 'minNoticeMinutes', label: 'Minimum notice (min)', kind: 'number' },
  { key: 'isActive', label: 'Visible on booking page', kind: 'toggle' },
]

function eventInitial(et?: SchedulingEventType): FormValues {
  return {
    name: et?.name ?? '',
    durationMinutes: String(et?.durationMinutes ?? 30),
    locationType: et?.locationType ?? 'video',
    location: et?.location ?? '',
    description: et?.description ?? '',
    bufferAfterMinutes: String(et?.bufferAfterMinutes ?? 0),
    minNoticeMinutes: String(et?.minNoticeMinutes ?? 120),
    isActive: et?.isActive ?? true,
  }
}

function eventPayload(v: FormValues): Partial<SchedulingEventType> {
  return {
    name: String(v.name).trim(),
    description: String(v.description || '').trim() || undefined,
    durationMinutes: Number(v.durationMinutes) || 30,
    locationType: (v.locationType || 'video') as BookingLocationType,
    location: String(v.location || '').trim() || undefined,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: Number(v.bufferAfterMinutes) || 0,
    minNoticeMinutes: Number(v.minNoticeMinutes) || 0,
    isActive: v.isActive !== false,
  }
}

export default function SchedulingScreen() {
  const [settings, setSettings] = useState<SchedulingSettings | null>(null)
  const [attorneyId, setAttorneyId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [days, setDays] = useState<EditableDay[]>([])
  const [savingHours, setSavingHours] = useState(false)
  const [hoursMsg, setHoursMsg] = useState<string | null>(null)
  const [copyFrom, setCopyFrom] = useState<number | null>(null)
  const [copyTargets, setCopyTargets] = useState<number[]>([])
  const [slugEdit, setSlugEdit] = useState<string | null>(null)
  const [slugErr, setSlugErr] = useState<string | null>(null)
  const [savingSlug, setSavingSlug] = useState(false)
  const [tzOpen, setTzOpen] = useState(false)
  const [editing, setEditing] = useState<SchedulingEventType | 'new' | null>(null)
  const [zoom, setZoom] = useState<{ configured: boolean; connected: boolean; email?: string | null } | null>(null)
  const [zoomBusy, setZoomBusy] = useState(false)

  const load = useCallback(
    async (target: string | null = attorneyId) => {
      try {
        const [data, z] = await Promise.all([getSchedulingSettings(target), getZoomAccount().catch(() => null)])
        setSettings(data)
        if (data.manageableAttorneys?.length) setAttorneyId(data.attorney.id)
        setDays(normalizeDays(data.availability))
        setZoom(z)
        setError(null)
      } catch (err) {
        setError(getApiErrorMessage(err))
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [attorneyId]
  )

  useFocusEffect(
    useCallback(() => {
      void load()
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  )

  useEffect(() => setHoursMsg(null), [days])

  if (loading) return <ScreenState title="Loading scheduling" message="Fetching your booking link and hours." loading />
  if (!settings) {
    return <ScreenState icon="calendar-outline" title="Scheduling unavailable" message={error || 'No scheduling settings found.'} actionLabel="Try again" onAction={() => { setLoading(true); void load() }} />
  }

  const isScheduler = (settings.manageableAttorneys?.length ?? 0) > 0
  const linkPrefix = settings.attorney.publicUrl.slice(0, settings.attorney.publicUrl.lastIndexOf('/') + 1)

  const mutateDay = (dow: number, fn: (d: EditableDay) => EditableDay) => setDays((prev) => prev.map((d) => (d.dayOfWeek === dow ? fn(d) : d)))

  async function saveSlug() {
    if (slugEdit === null) return
    const err = slugError(slugEdit)
    if (err) return setSlugErr(err)
    if (slugEdit.trim() === settings!.attorney.bookingSlug) return setSlugEdit(null)
    setSavingSlug(true)
    setSlugErr(null)
    try {
      await updateSchedulingSettings({ bookingSlug: slugEdit.trim() }, attorneyId)
      setSlugEdit(null)
      await load()
    } catch (e) {
      setSlugErr(getApiErrorMessage(e))
    } finally {
      setSavingSlug(false)
    }
  }

  async function saveTimezone(tz: string) {
    setTzOpen(false)
    try {
      await updateSchedulingSettings({ timezone: tz }, attorneyId)
      await load()
    } catch (e) {
      Alert.alert('Could not change the time zone', getApiErrorMessage(e))
    }
  }

  async function saveHours() {
    const err = availabilityError(days)
    if (err) return setHoursMsg(err)
    setSavingHours(true)
    try {
      await updateSchedulingAvailability(availabilityPayload(days), attorneyId)
      await load()
      setHoursMsg('Hours saved.')
    } catch (e) {
      setHoursMsg(getApiErrorMessage(e))
    } finally {
      setSavingHours(false)
    }
  }

  async function toggleZoom() {
    setZoomBusy(true)
    try {
      if (zoom?.connected) {
        await disconnectZoom()
      } else {
        const url = await connectZoom()
        if (url) await Linking.openURL(url)
        Alert.alert('Finish in the browser', 'Authorize Zoom, then come back and pull to refresh.')
      }
      setZoom(await getZoomAccount().catch(() => null))
    } catch (e) {
      Alert.alert('Zoom', getApiErrorMessage(e))
    } finally {
      setZoomBusy(false)
    }
  }

  function confirmDelete(et: SchedulingEventType) {
    Alert.alert('Delete meeting type?', `“${et.name}” will no longer be bookable from your scheduling link.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void deleteEventType(et.id, attorneyId)
            .then(() => load())
            .catch((e) => Alert.alert('Could not delete', getApiErrorMessage(e))),
      },
    ])
  }

  const tzOptions = COMMON_TIMEZONES.includes(settings.attorney.timezone) ? COMMON_TIMEZONES : [settings.attorney.timezone, ...COMMON_TIMEZONES]

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      >
        <Text style={styles.title}>Scheduling</Text>
        <Text style={styles.subtitle}>
          {isScheduler
            ? "Manage a firm attorney's booking link, open times and consultation types."
            : 'Share one link and let clients book consultations on your open times. Bookings sync to your calendar and create a Zoom link automatically.'}
        </Text>
        {error ? <InlineErrorBanner message={error} actionLabel="Dismiss" onAction={() => setError(null)} /> : null}

        {isScheduler ? (
          <View style={styles.card}>
            <Text style={styles.label}>Attorney</Text>
            <View style={styles.chipWrap}>
              {settings.manageableAttorneys!.map((a) => {
                const on = a.id === settings.attorney.id
                return (
                  <TouchableOpacity key={a.id} style={[styles.chip, on && styles.chipOn]} onPress={() => { setAttorneyId(a.id); void load(a.id) }}>
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{a.name}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Your booking link</Text>
          {slugEdit !== null ? (
            <>
              <Text style={styles.helper}>{linkPrefix}</Text>
              <TextInput
                style={styles.input}
                value={slugEdit}
                onChangeText={(v) => setSlugEdit(normalizeSlug(v))}
                autoCapitalize="none"
                autoFocus
                accessibilityLabel="Booking link name"
              />
              {slugErr ? <Text style={styles.error}>{slugErr}</Text> : null}
              <View style={styles.row}>
                <TouchableOpacity style={styles.primarySmall} onPress={() => void saveSlug()} disabled={savingSlug}>
                  {savingSlug ? <ActivityIndicator color="#fff" /> : <Text style={styles.primarySmallText}>Save</Text>}
                </TouchableOpacity>
                <TouchableOpacity style={styles.ghostSmall} onPress={() => setSlugEdit(null)}>
                  <Text style={styles.ghostSmallText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <Text style={styles.link} selectable>{settings.attorney.publicUrl}</Text>
              <View style={styles.row}>
                <TouchableOpacity style={styles.primarySmall} onPress={() => void Share.share({ message: settings.attorney.publicUrl })}>
                  <Text style={styles.primarySmallText}>Share</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.ghostSmall} onPress={() => { setSlugErr(null); setSlugEdit(settings.attorney.bookingSlug) }}>
                  <Text style={styles.ghostSmallText}>Edit</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.ghostSmall} onPress={() => void Linking.openURL(settings.attorney.publicUrl)}>
                  <Text style={styles.ghostSmallText}>Preview</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
          <Text style={[styles.label, styles.gap]}>Time zone</Text>
          <TouchableOpacity style={styles.selector} onPress={() => setTzOpen((v) => !v)}>
            <Text style={styles.selectorText}>{settings.attorney.timezone.replace(/_/g, ' ')}</Text>
            <Ionicons name={tzOpen ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          {tzOpen
            ? tzOptions.map((tz) => (
                <TouchableOpacity key={tz} style={styles.option} onPress={() => void saveTimezone(tz)}>
                  <Text style={[styles.optionText, tz === settings.attorney.timezone && styles.optionOn]}>{tz.replace(/_/g, ' ')}</Text>
                </TouchableOpacity>
              ))
            : null}
          <Text style={styles.helper}>Your weekly hours below are in this time zone.</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Weekly hours</Text>
          <Text style={styles.helper}>Add one or more windows per day, in 24-hour time. Use Copy to apply a day’s hours to other days.</Text>
          {days.map((d) => (
            <View key={d.dayOfWeek} style={styles.day}>
              <View style={styles.dayHead}>
                <Switch
                  value={d.isAvailable}
                  onValueChange={(on) =>
                    mutateDay(d.dayOfWeek, (x) => ({ ...x, isAvailable: on, slots: on && !x.slots.length ? [{ startTime: '09:00', endTime: '17:00' }] : x.slots }))
                  }
                />
                <Text style={[styles.dayLabel, !d.isAvailable && styles.muted]}>{d.label}</Text>
                <TouchableOpacity onPress={() => { setCopyFrom(copyFrom === d.dayOfWeek ? null : d.dayOfWeek); setCopyTargets([]) }}>
                  <Text style={styles.linkSmall}>Copy</Text>
                </TouchableOpacity>
              </View>
              {copyFrom === d.dayOfWeek ? (
                <View style={styles.copyBox}>
                  <View style={styles.chipWrap}>
                    {days
                      .filter((x) => x.dayOfWeek !== d.dayOfWeek)
                      .map((x) => {
                        const on = copyTargets.includes(x.dayOfWeek)
                        return (
                          <TouchableOpacity
                            key={x.dayOfWeek}
                            style={[styles.chip, on && styles.chipOn]}
                            onPress={() => setCopyTargets((t) => (on ? t.filter((y) => y !== x.dayOfWeek) : [...t, x.dayOfWeek]))}
                          >
                            <Text style={[styles.chipText, on && styles.chipTextOn]}>{x.label.slice(0, 3)}</Text>
                          </TouchableOpacity>
                        )
                      })}
                  </View>
                  <TouchableOpacity
                    style={[styles.primarySmall, { alignSelf: 'flex-start', marginTop: space.sm }]}
                    disabled={!copyTargets.length}
                    onPress={() => { setDays((prev) => copyDayTo(prev, d.dayOfWeek, copyTargets)); setCopyFrom(null) }}
                  >
                    <Text style={styles.primarySmallText}>Apply</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              {d.isAvailable
                ? d.slots.map((s, i) => (
                    <View key={i} style={styles.slot}>
                      <TextInput
                        style={styles.timeInput}
                        value={s.startTime}
                        onChangeText={(v) => mutateDay(d.dayOfWeek, (x) => ({ ...x, slots: x.slots.map((y, j) => (j === i ? { ...y, startTime: v } : y)) }))}
                        placeholder="09:00"
                        placeholderTextColor={colors.muted}
                        keyboardType="numbers-and-punctuation"
                        accessibilityLabel={`${d.label} window ${i + 1} start`}
                      />
                      <Text style={styles.muted}>to</Text>
                      <TextInput
                        style={styles.timeInput}
                        value={s.endTime}
                        onChangeText={(v) => mutateDay(d.dayOfWeek, (x) => ({ ...x, slots: x.slots.map((y, j) => (j === i ? { ...y, endTime: v } : y)) }))}
                        placeholder="17:00"
                        placeholderTextColor={colors.muted}
                        keyboardType="numbers-and-punctuation"
                        accessibilityLabel={`${d.label} window ${i + 1} end`}
                      />
                      <TouchableOpacity
                        onPress={() =>
                          mutateDay(d.dayOfWeek, (x) => {
                            const slots = x.slots.filter((_, j) => j !== i)
                            return { ...x, slots, isAvailable: slots.length > 0 && x.isAvailable }
                          })
                        }
                        accessibilityLabel="Remove time window"
                      >
                        <Ionicons name="trash-outline" size={18} color={colors.danger} />
                      </TouchableOpacity>
                    </View>
                  ))
                : <Text style={styles.muted}>Unavailable</Text>}
              {d.isAvailable ? (
                <TouchableOpacity onPress={() => mutateDay(d.dayOfWeek, (x) => ({ ...x, slots: [...x.slots, nextSlot(x)] }))}>
                  <Text style={styles.linkSmall}>+ Add time window</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
          {hoursMsg ? <Text style={hoursMsg === 'Hours saved.' ? styles.ok : styles.error}>{hoursMsg}</Text> : null}
          <TouchableOpacity style={[styles.primary, savingHours && styles.disabled]} onPress={() => void saveHours()} disabled={savingHours}>
            {savingHours ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Save hours</Text>}
          </TouchableOpacity>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Text style={styles.cardTitle}>Meeting types</Text>
            <TouchableOpacity onPress={() => setEditing('new')}>
              <Text style={styles.linkSmall}>+ Add type</Text>
            </TouchableOpacity>
          </View>
          {settings.eventTypes.length === 0 ? (
            <Text style={styles.helper}>No meeting types yet. Add one (e.g. “15-min intro call”) so clients can book you.</Text>
          ) : null}
          {settings.eventTypes.map((et) => (
            <View key={et.id} style={styles.eventRow}>
              <TouchableOpacity style={{ flex: 1 }} onPress={() => setEditing(et)}>
                <Text style={styles.eventName}>
                  {et.name}
                  {!et.isActive ? '  · Hidden' : ''}
                </Text>
                <Text style={styles.helper}>
                  {formatDuration(et.durationMinutes)} · {LOCATION_LABEL[et.locationType]}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => confirmDelete(et)} accessibilityLabel={`Delete ${et.name}`}>
                <Ionicons name="trash-outline" size={18} color={colors.danger} />
              </TouchableOpacity>
            </View>
          ))}
        </View>

        {!isScheduler && zoom?.configured ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Zoom</Text>
            <Text style={styles.helper}>
              {zoom.connected
                ? `Connected${zoom.email ? ` as ${zoom.email}` : ''}. Video consultations get a Zoom link automatically.`
                : 'Connect Zoom so video consultations get a real meeting link automatically.'}
            </Text>
            <TouchableOpacity style={[zoom.connected ? styles.ghost : styles.primary, zoomBusy && styles.disabled]} onPress={() => void toggleZoom()} disabled={zoomBusy}>
              {zoomBusy ? (
                <ActivityIndicator color={zoom.connected ? colors.primary : '#fff'} />
              ) : (
                <Text style={zoom.connected ? styles.ghostText : styles.primaryText}>{zoom.connected ? 'Disconnect Zoom' : 'Connect Zoom'}</Text>
              )}
            </TouchableOpacity>
            <Text style={styles.helper}>Calendar sync (Google or Outlook) is under Account → Calendar sync.</Text>
          </View>
        ) : null}
      </ScrollView>

      <FormSheet
        visible={editing !== null}
        title={editing === 'new' ? 'New meeting type' : 'Edit meeting type'}
        fields={EVENT_FIELDS}
        initial={eventInitial(editing && editing !== 'new' ? editing : undefined)}
        submitLabel={editing === 'new' ? 'Create' : 'Save changes'}
        validate={(v) => (String(v.name || '').trim() ? null : 'Give this meeting type a name.')}
        onSubmit={async (v) => {
          if (editing && editing !== 'new') await updateEventType(editing.id, eventPayload(v), attorneyId)
          else await createEventType(eventPayload(v), attorneyId)
          setEditing(null)
          await load()
        }}
        onClose={() => setEditing(null)}
      />
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { marginTop: 6, marginBottom: space.lg, fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    marginBottom: space.lg,
    ...shadows.card,
  },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  gap: { marginTop: space.lg },
  helper: { marginTop: space.xs, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  link: { marginTop: space.sm, fontSize: 15, fontWeight: '700', color: colors.primaryDark },
  linkSmall: { fontSize: 13, fontWeight: '800', color: colors.primary, marginTop: space.xs },
  error: { marginTop: space.sm, fontSize: 13, color: colors.danger, fontWeight: '600' },
  ok: { marginTop: space.sm, fontSize: 13, color: colors.success, fontWeight: '700' },
  muted: { color: colors.textSecondary, fontSize: 13 },
  input: {
    marginTop: space.sm,
    minHeight: 46,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
  },
  row: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  selector: {
    marginTop: space.sm,
    minHeight: 46,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
  },
  selectorText: { fontSize: 15, color: colors.text, fontWeight: '600' },
  option: { paddingVertical: 10, paddingHorizontal: space.md },
  optionText: { fontSize: 15, color: colors.text },
  optionOn: { color: colors.primaryDark, fontWeight: '800' },
  chipWrap: { marginTop: space.sm, flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: colors.surface },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary + '14' },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.primaryDark, fontWeight: '800' },
  day: { marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.border, gap: space.xs },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dayLabel: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  copyBox: { padding: space.sm, borderRadius: radii.md, backgroundColor: colors.surface },
  slot: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  timeInput: {
    width: 84,
    minHeight: 40,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.sm,
    color: colors.text,
    fontSize: 15,
    textAlign: 'center',
    backgroundColor: colors.surface,
  },
  eventRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.border },
  eventName: { fontSize: 15, fontWeight: '800', color: colors.text },
  primary: { marginTop: space.md, minHeight: 50, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  ghost: { marginTop: space.md, minHeight: 50, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  ghostText: { color: colors.text, fontSize: 15, fontWeight: '800' },
  disabled: { opacity: 0.55 },
  primarySmall: { minHeight: 40, paddingHorizontal: space.lg, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primarySmallText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  ghostSmall: { minHeight: 40, paddingHorizontal: space.lg, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  ghostSmallText: { color: colors.text, fontSize: 14, fontWeight: '800' },
})
