import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { getAttorneyGuide, type AttorneyGuideSection } from '../../../src/lib/attorneyGuides'
import { mobileRouteForGuideLink } from '../../../src/lib/helpContent'
import { webLink } from '../../../src/lib/legalLinks'
import { ScreenState } from '../../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../../src/theme/tokens'

function GuideLink({ link }: { link: NonNullable<AttorneyGuideSection['appLink']> }) {
  const route = mobileRouteForGuideLink(link.to)
  return (
    <TouchableOpacity
      style={styles.appLink}
      onPress={() => (route ? router.push(route as any) : void Linking.openURL(webLink(link.to)))}
      accessibilityRole="link"
    >
      <Ionicons name={route ? 'arrow-forward-circle-outline' : 'open-outline'} size={16} color={colors.primaryDark} />
      <Text style={styles.appLinkText}>{route ? link.label : `${link.label} (on the web)`}</Text>
    </TouchableOpacity>
  )
}

export default function GuideScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>()
  const guide = slug ? getAttorneyGuide(String(slug)) : undefined

  if (!guide) {
    return (
      <ScreenState
        title="Guide not found"
        message="This guide may have moved. Open Help to see every guide."
        icon="book-outline"
        actionLabel="Open Help"
        onAction={() => router.replace('/(app)/help')}
      />
    )
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: guide.title }} />
      <Text style={styles.title}>{guide.title}</Text>
      <Text style={styles.summary}>{guide.summary}</Text>
      <Text style={styles.meta}>
        {guide.readMinutes ? `${guide.readMinutes} min read · ` : ''}Updated {guide.updated}
      </Text>
      {guide.sections.map((section, i) => (
        <View key={`${section.heading}-${i}`} style={styles.section}>
          <Text style={styles.heading}>{section.heading}</Text>
          {section.body ? <Text style={styles.body}>{section.body}</Text> : null}
          {section.steps?.map((step, n) => (
            <View key={n} style={styles.listRow}>
              <Text style={styles.stepNum}>{n + 1}.</Text>
              <Text style={styles.listText}>{step}</Text>
            </View>
          ))}
          {section.tips?.length ? (
            <View style={styles.tips}>
              {section.tips.map((tip, n) => (
                <View key={n} style={styles.listRow}>
                  <Ionicons name="bulb-outline" size={14} color={colors.warning} style={{ marginTop: 2 }} />
                  <Text style={styles.listText}>{tip}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {section.appLink ? <GuideLink link={section.appLink} /> : null}
        </View>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 22, fontWeight: '800', color: colors.text },
  summary: { fontSize: 15, color: colors.textSecondary, marginTop: space.sm, lineHeight: 21 },
  meta: { fontSize: 12, color: colors.muted, marginTop: space.sm, marginBottom: space.md },
  section: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    marginTop: space.md,
    ...shadows.card,
  },
  heading: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: space.sm },
  body: { fontSize: 14, color: colors.text, lineHeight: 21, marginBottom: space.sm },
  listRow: { flexDirection: 'row', gap: space.sm, marginBottom: space.sm },
  stepNum: { fontSize: 14, fontWeight: '700', color: colors.primaryDark, minWidth: 18 },
  listText: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  tips: { backgroundColor: colors.warningMuted, borderRadius: radii.md, padding: space.md, marginTop: space.xs },
  appLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.sm },
  appLinkText: { fontSize: 14, fontWeight: '700', color: colors.primaryDark },
})
