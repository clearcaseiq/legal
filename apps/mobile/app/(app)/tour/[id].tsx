import { useEffect, useMemo, useState } from 'react'
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { getMobileTour, type MobileTourStep } from '../../../src/lib/helpContent'
import { saveTourProgress, type TourStatus } from '../../../src/lib/api'
import { useAttorneyDashboardData } from '../../../src/contexts/AttorneyDashboardContext'
import { webLink } from '../../../src/lib/legalLinks'
import { ScreenState } from '../../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../../src/theme/tokens'

/** Same statuses the web case tour accepts (TourProvider ACCEPTED_STATUSES). */
const ACCEPTED_STATUSES = ['contacted', 'consulted', 'retained']

export default function TourScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const tour = id ? getMobileTour(String(id)) : undefined
  const { data, loading } = useAttorneyDashboardData()
  const [index, setIndex] = useState(0)

  const leadId = useMemo(() => {
    const leads: Array<{ id: string; status?: string }> = (data as any)?.recentLeads || []
    return leads.find((lead) => ACCEPTED_STATUSES.includes(lead?.status || ''))?.id ?? null
  }, [data])

  const save = (status: TourStatus, step: number) => {
    if (tour) saveTourProgress(tour.id, status, step).catch(() => undefined)
  }

  useEffect(() => {
    if (!tour || (tour.needsCase && !leadId)) return
    save('started', 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour?.id, Boolean(leadId)])

  if (!tour) {
    return (
      <ScreenState
        title="Tour not found"
        message="Open Help to see the available tours."
        icon="compass-outline"
        actionLabel="Open Help"
        onAction={() => router.replace('/(app)/help')}
      />
    )
  }

  if (tour.needsCase && !leadId) {
    return (
      <ScreenState
        title={loading ? 'Finding a case…' : 'You need a case first'}
        message={
          loading
            ? 'Looking for one of your cases to walk through.'
            : 'The case tour walks through a real case file. Accept a match, or create or import a case in Intake, then start it again from Help → Tours.'
        }
        icon="briefcase-outline"
        loading={loading}
        actionLabel={loading ? undefined : 'Go to Intake'}
        onAction={loading ? undefined : () => router.replace('/(app)/import-cases')}
      />
    )
  }

  const steps = tour.steps
  const step = steps[index]
  const isLast = index === steps.length - 1

  const goTo = (next: number) => {
    setIndex(next)
    save('started', next)
  }

  const finish = () => {
    save('completed', index)
    router.back()
  }

  const skip = () => {
    save('dismissed', index)
    router.back()
  }

  const showMe = (s: MobileTourStep) => {
    if (s.caseTab && leadId) {
      router.push({ pathname: '/(app)/lead/[id]', params: { id: leadId, tab: s.caseTab } })
    } else if (s.route) {
      router.push(s.route as any)
    } else if (s.webPath) {
      void Linking.openURL(webLink(s.webPath))
    }
  }
  const canShow = Boolean((step.caseTab && leadId) || step.route || step.webPath)

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: tour.name }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.progress}>
          Step {index + 1} of {steps.length}
        </Text>
        <View style={styles.dots}>
          {steps.map((s, i) => (
            <TouchableOpacity
              key={s.id}
              onPress={() => goTo(i)}
              accessibilityRole="button"
              accessibilityLabel={`Go to step ${i + 1}`}
              hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
              style={[styles.dot, i <= index && styles.dotOn]}
            />
          ))}
        </View>
        <View style={styles.card}>
          <Text style={styles.title}>{step.title}</Text>
          <Text style={styles.body}>{step.body}</Text>
          {canShow ? (
            <TouchableOpacity style={styles.showMe} onPress={() => showMe(step)} accessibilityRole="button">
              <Ionicons name={step.webPath && !step.route ? 'open-outline' : 'eye-outline'} size={18} color={colors.primaryDark} />
              <Text style={styles.showMeText}>{step.webPath && !step.route ? 'Show me on the web' : 'Show me'}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </ScrollView>
      <View style={styles.footer}>
        <TouchableOpacity onPress={skip} accessibilityRole="button" style={styles.skip}>
          <Text style={styles.skipText}>{isLast ? 'Close' : 'Skip tour'}</Text>
        </TouchableOpacity>
        <View style={styles.footerNav}>
          <TouchableOpacity
            disabled={index === 0}
            onPress={() => goTo(index - 1)}
            accessibilityRole="button"
            style={[styles.secondary, index === 0 && styles.disabled]}
          >
            <Text style={styles.secondaryText}>Back</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={isLast ? finish : () => goTo(index + 1)} accessibilityRole="button" style={styles.primary}>
            <Text style={styles.primaryText}>{isLast ? 'Done' : 'Next'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  progress: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  dots: { flexDirection: 'row', gap: 4, marginTop: space.sm, marginBottom: space.lg },
  dot: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.border },
  dotOn: { backgroundColor: colors.primary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.xl,
    ...shadows.card,
  },
  title: { fontSize: 20, fontWeight: '800', color: colors.text },
  body: { fontSize: 15, color: colors.text, lineHeight: 22, marginTop: space.md },
  showMe: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    marginTop: space.lg,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  showMeText: { fontSize: 14, fontWeight: '700', color: colors.primaryDark },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: space.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  skip: { paddingVertical: space.sm },
  skipText: { fontSize: 14, color: colors.textSecondary, fontWeight: '600' },
  footerNav: { flexDirection: 'row', gap: space.sm },
  secondary: {
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryText: { fontSize: 15, fontWeight: '700', color: colors.text },
  primary: { paddingVertical: space.sm, paddingHorizontal: space.xl, borderRadius: radii.md, backgroundColor: colors.primary },
  primaryText: { fontSize: 15, fontWeight: '700', color: '#fff' },
  disabled: { opacity: 0.4 },
})
