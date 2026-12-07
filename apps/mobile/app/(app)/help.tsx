import { useCallback, useState } from 'react'
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { attorneyGuides } from '../../src/lib/attorneyGuides'
import { MOBILE_TOURS } from '../../src/lib/helpContent'
import { getTourProgress, type TourProgressRow } from '../../src/lib/api'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const STATUS_LABEL: Record<TourProgressRow['status'], string> = {
  started: 'In progress',
  completed: 'Completed',
  dismissed: 'Skipped',
}

export default function HelpScreen() {
  const [progress, setProgress] = useState<Record<string, TourProgressRow>>({})

  useFocusEffect(
    useCallback(() => {
      let cancelled = false
      getTourProgress()
        .then((rows) => {
          if (cancelled) return
          setProgress(Object.fromEntries(rows.map((row) => [row.tourId, row])))
        })
        .catch(() => undefined)
      return () => {
        cancelled = true
      }
    }, [])
  )

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Text style={styles.sectionTitle}>Tours</Text>
      <Text style={styles.sectionHint}>Step-by-step walkthroughs. Each step can open the screen it describes.</Text>
      {MOBILE_TOURS.map((tour) => {
        const row = progress[tour.id]
        return (
          <TouchableOpacity
            key={tour.id}
            style={styles.card}
            onPress={() => router.push({ pathname: '/(app)/tour/[id]', params: { id: tour.id } })}
            accessibilityRole="button"
            accessibilityLabel={`Start the ${tour.name} tour`}
          >
            <View style={styles.cardIcon}>
              <Ionicons name={tour.needsCase ? 'briefcase-outline' : 'compass-outline'} size={22} color={colors.primaryDark} />
            </View>
            <View style={styles.cardBody}>
              <View style={styles.cardTitleRow}>
                <Text style={styles.cardTitle}>{tour.name}</Text>
                {row ? (
                  <Text style={[styles.status, row.status === 'completed' && styles.statusDone]}>{STATUS_LABEL[row.status]}</Text>
                ) : null}
              </View>
              <Text style={styles.cardSummary}>{tour.summary}</Text>
              <Text style={styles.cardMeta}>{tour.steps.length} steps</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          </TouchableOpacity>
        )
      })}

      <Text style={[styles.sectionTitle, { marginTop: space.xl }]}>Guides</Text>
      <Text style={styles.sectionHint}>How each part of ClearCaseIQ works, in depth.</Text>
      {attorneyGuides.map((guide) => (
        <TouchableOpacity
          key={guide.slug}
          style={styles.card}
          onPress={() => router.push({ pathname: '/(app)/guide/[slug]', params: { slug: guide.slug } })}
          accessibilityRole="button"
          accessibilityLabel={`Open the ${guide.title} guide`}
        >
          <View style={styles.cardIcon}>
            <Ionicons name="book-outline" size={22} color={colors.primaryDark} />
          </View>
          <View style={styles.cardBody}>
            <Text style={styles.cardTitle}>{guide.title}</Text>
            <Text style={styles.cardSummary} numberOfLines={3}>
              {guide.summary}
            </Text>
            {guide.readMinutes ? <Text style={styles.cardMeta}>{guide.readMinutes} min read</Text> : null}
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </TouchableOpacity>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  sectionTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  sectionHint: { fontSize: 13, color: colors.textSecondary, marginTop: 2, marginBottom: space.md },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    marginBottom: space.sm,
    ...shadows.card,
  },
  cardIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  cardSummary: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 18 },
  cardMeta: { fontSize: 12, color: colors.muted, marginTop: 4 },
  status: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.warning,
    backgroundColor: colors.warningMuted,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  statusDone: { color: colors.success, backgroundColor: colors.successMuted },
})
