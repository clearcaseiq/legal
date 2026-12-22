import { StyleSheet, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  LEGAL_VERIFICATION_UNAVAILABLE,
  PLAINTIFF_VERIFICATION_NOTICE,
  type LegalVerification,
} from '../lib/legalVerification'
import { colors, radii, space } from '../theme/tokens'

/**
 * The only filing-deadline verification warning in the mobile app. Render it once
 * per screen. A missing `verification` is treated as unverified.
 */
export function LegalVerificationNotice({
  verification,
  audience,
}: {
  verification: LegalVerification | null | undefined
  audience: 'plaintiff' | 'attorney'
}) {
  const { required, plaintiffNotice, reasons } = verification ?? LEGAL_VERIFICATION_UNAVAILABLE
  if (!required) return null

  return (
    <View style={styles.box} accessibilityRole="alert">
      <Ionicons name="warning-outline" size={16} color={colors.warning} />
      <View style={{ flex: 1 }}>
        {audience === 'plaintiff' ? (
          <Text style={styles.title}>{plaintiffNotice || PLAINTIFF_VERIFICATION_NOTICE}</Text>
        ) : (
          <>
            <Text style={styles.title}>Attorney must verify this filing deadline</Text>
            {reasons.map((reason) => (
              <Text key={reason.code} style={styles.reason}>• {reason.text}</Text>
            ))}
          </>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  box: {
    marginTop: space.sm,
    marginBottom: space.sm,
    flexDirection: 'row',
    gap: space.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.warning + '55',
    backgroundColor: colors.warningMuted,
    padding: space.md,
  },
  title: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: colors.text },
  reason: { marginTop: 2, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
})
