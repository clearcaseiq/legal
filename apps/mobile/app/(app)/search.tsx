import { useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { globalSearch, type GlobalSearchHit, type GlobalSearchResult } from '../../src/lib/api'
import { openWebLinkInApp } from '../../src/lib/attorneyQueueNav'
import { colors, radii, space, shadows } from '../../src/theme/tokens'

/** Same groups and order as the web's global search (features/shared/GlobalSearch.tsx). */
const GROUPS: Array<{ key: 'cases' | 'contacts' | 'documents'; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
  { key: 'cases', label: 'Cases', icon: 'folder-open-outline' },
  { key: 'contacts', label: 'Contacts', icon: 'people-outline' },
  { key: 'documents', label: 'Documents & E-sign', icon: 'document-text-outline' },
]

export default function SearchScreen() {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<GlobalSearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setResult(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    const t = setTimeout(() => {
      globalSearch(q, controller.signal)
        .then((r) => {
          setResult(r)
          setFailed(false)
        })
        .catch((err) => {
          if (err?.code !== 'ERR_CANCELED' && err?.name !== 'CanceledError') {
            setResult(null)
            setFailed(true)
          }
        })
        .finally(() => setLoading(false))
    }, 220)
    return () => {
      controller.abort()
      clearTimeout(t)
    }
  }, [query])

  const hasQuery = query.trim().length >= 2
  const totalShown = result ? GROUPS.reduce((n, g) => n + (result[g.key]?.length ?? 0), 0) : 0

  return (
    <View style={styles.screen}>
      <View style={styles.searchCard}>
        <Ionicons name="search-outline" size={18} color={colors.muted} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search cases, contacts, documents…"
          placeholderTextColor={colors.muted}
          autoFocus
          autoCorrect={false}
          returnKeyType="search"
        />
        {loading ? <ActivityIndicator size="small" color={colors.primary} /> : null}
      </View>

      <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        {!hasQuery ? (
          <View style={styles.empty}>
            <Ionicons name="search-outline" size={44} color={colors.muted} />
            <Text style={styles.emptyTitle}>Search your workspace</Text>
            <Text style={styles.emptySub}>Find cases, people, and documents in one place. Type at least 2 characters to begin.</Text>
          </View>
        ) : failed ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Search isn't available right now</Text>
            <Text style={styles.emptySub}>Check your connection and try again.</Text>
          </View>
        ) : totalShown === 0 && !loading && result ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No results found</Text>
            <Text style={styles.emptySub}>
              Nothing matched “{query.trim()}”. Try a client name, claim type, or document title.
            </Text>
          </View>
        ) : (
          GROUPS.map((g) => {
            const hits: GlobalSearchHit[] = result?.[g.key] ?? []
            if (!hits.length) return null
            const total = result?.totals?.[g.key] ?? hits.length
            return (
              <View key={g.key} style={styles.group}>
                <Text style={styles.groupTitle}>
                  {g.label} <Text style={styles.groupCount}>{total > hits.length ? `${hits.length} of ${total}` : total}</Text>
                </Text>
                {hits.map((hit) => (
                  <TouchableOpacity
                    key={hit.id}
                    style={styles.card}
                    onPress={() => openWebLinkInApp(hit.href)}
                    activeOpacity={0.88}
                    accessibilityRole="button"
                  >
                    <View style={styles.iconWrap}>
                      <Ionicons name={g.icon} size={18} color={colors.primaryDark} />
                    </View>
                    <View style={styles.cardBody}>
                      <Text style={styles.title} numberOfLines={1}>
                        {hit.title}
                      </Text>
                      {hit.subtitle ? (
                        <Text style={styles.detail} numberOfLines={2}>
                          {hit.subtitle}
                        </Text>
                      ) : null}
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.primary} />
                  </TouchableOpacity>
                ))}
              </View>
            )
          })
        )}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  searchCard: {
    margin: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    minHeight: 48,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    ...shadows.soft,
  },
  searchInput: { flex: 1, fontSize: 16, color: colors.text, paddingVertical: 12 },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  group: { marginTop: space.md },
  groupTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: space.sm,
  },
  groupCount: { fontWeight: '500', textTransform: 'none' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.md,
    marginBottom: space.sm,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: { flex: 1 },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  detail: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 18 },
  empty: { alignItems: 'center', paddingVertical: 56, paddingHorizontal: space.lg },
  emptyTitle: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: space.md, textAlign: 'center' },
  emptySub: { fontSize: 14, color: colors.textSecondary, marginTop: 8, textAlign: 'center', lineHeight: 21 },
})
