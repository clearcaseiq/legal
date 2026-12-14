import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { webLink } from '../../src/lib/legalLinks'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const INTAKE_URL = webLink('/intake')

export default function PlaintiffIntakeScreen() {
  return (
    <View style={styles.screen}>
      <View style={styles.card}>
        <View style={styles.icon}>
          <Ionicons name="clipboard-outline" size={30} color={colors.primary} />
        </View>
        <Text style={styles.title}>Start or update your intake</Text>
        <Text style={styles.body}>
          Continue in ClearCaseIQ’s secure, mobile-friendly intake. Your answers use the same validation and consent flow as the website.
        </Text>
        <TouchableOpacity
          style={styles.button}
          accessibilityRole="link"
          onPress={() => void Linking.openURL(INTAKE_URL)}
        >
          <Text style={styles.buttonText}>Open secure intake</Text>
          <Ionicons name="open-outline" size={18} color="#fff" />
        </TouchableOpacity>
        <Text style={styles.note}>The intake opens in your browser so sensitive form logic is maintained in one secure place.</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface, padding: space.lg, justifyContent: 'center' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.xl,
    alignItems: 'center',
    ...shadows.card,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primary + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, textAlign: 'center', marginTop: space.lg },
  body: { fontSize: 15, lineHeight: 22, color: colors.textSecondary, textAlign: 'center', marginTop: space.md },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.primary,
    borderRadius: radii.lg,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
    marginTop: space.xl,
  },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  note: { fontSize: 12, lineHeight: 18, color: colors.muted, textAlign: 'center', marginTop: space.md },
})
