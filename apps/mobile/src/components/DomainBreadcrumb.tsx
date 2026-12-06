import { View, Text, StyleSheet, TouchableOpacity, type ViewStyle } from 'react-native'
import { router, type Href } from 'expo-router'
import { colors, space, domains, type DomainId } from '../theme/tokens'

const HOME_ROUTE: Href = '/(app)/(tabs)'

/** Where each domain crumb leads: the screen that domain's work starts from. */
const DOMAIN_ROUTES: Record<DomainId, Href> = {
  leadgen: '/(app)/new-matches',
  casework: '/(app)/(tabs)/inbox',
}

/**
 * Shared workspace header — mirrors the attorney web redesign's two colour-coded
 * domains (Lead Generation = blue, Case Management = emerald). Renders a
 * `ClearCaseIQ / <domain>` breadcrumb tinted with the domain accent, plus an
 * optional screen title and subtitle. Use at the top of every domain screen so
 * both areas feel like one system.
 *
 * Both crumbs are links: the brand goes to the Home dashboard and the domain
 * goes to that domain's landing screen.
 */
export function DomainBreadcrumb({
  domain,
  title,
  subtitle,
  style,
}: {
  domain: DomainId
  title?: string
  subtitle?: string
  style?: ViewStyle
}) {
  const d = domains[domain]
  return (
    <View style={style}>
      <View style={styles.crumb}>
        <TouchableOpacity
          onPress={() => router.navigate(HOME_ROUTE)}
          hitSlop={crumbHitSlop}
          activeOpacity={0.6}
          accessibilityRole="link"
          accessibilityLabel="Go to Home"
        >
          <Text style={styles.brand}>ClearCaseIQ</Text>
        </TouchableOpacity>
        <Text style={styles.sep}>/</Text>
        <TouchableOpacity
          onPress={() => router.navigate(DOMAIN_ROUTES[domain])}
          hitSlop={crumbHitSlop}
          activeOpacity={0.6}
          accessibilityRole="link"
          accessibilityLabel={`Go to ${d.label}`}
        >
          <Text style={[styles.leaf, { color: d.accent }]}>{d.label}</Text>
        </TouchableOpacity>
      </View>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  )
}

// The crumbs are 12pt text; pad the touch area so they are hittable on a phone.
const crumbHitSlop = { top: 12, bottom: 12, left: 6, right: 6 }

const styles = StyleSheet.create({
  crumb: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  brand: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
  sep: { fontSize: 12, color: colors.muted },
  leaf: { fontSize: 12, fontWeight: '700' },
  title: { fontSize: 26, fontWeight: '800', color: colors.text, marginTop: space.sm },
  subtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 2 },
})
