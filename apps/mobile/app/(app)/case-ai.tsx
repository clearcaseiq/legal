/**
 * Standalone per-case AI screen (deep links / shortcuts). The in-case Tasks
 * tab embeds the same panes under Ask Copilot and Rose.
 */
import { useState } from 'react'
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { CopilotPane, RosePane } from '../../src/components/casework/CaseAiPanes'
import { colors, radii, space } from '../../src/theme/tokens'

export default function CaseAiScreen() {
  const { leadId, tab } = useLocalSearchParams<{ leadId?: string; tab?: string }>()
  const [mode, setMode] = useState<'copilot' | 'rose'>(tab === 'rose' ? 'rose' : 'copilot')

  if (!leadId) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Open this from a case.</Text>
      </View>
    )
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <View style={styles.segment}>
        {(['copilot', 'rose'] as const).map((id) => (
          <TouchableOpacity key={id} style={[styles.segmentItem, mode === id && styles.segmentOn]} onPress={() => setMode(id)}>
            <Ionicons name={id === 'copilot' ? 'sparkles-outline' : 'hardware-chip-outline'} size={15} color={mode === id ? '#fff' : colors.text} />
            <Text style={[styles.segmentText, mode === id && styles.segmentTextOn]}>{id === 'copilot' ? 'AI Copilot' : 'Rose'}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {mode === 'copilot' ? <CopilotPane leadId={leadId} /> : <RosePane leadId={leadId} />}
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { fontSize: 13, color: colors.textSecondary },
  segment: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.md },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  segmentOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  segmentText: { fontSize: 14, fontWeight: '700', color: colors.text },
  segmentTextOn: { color: '#fff' },
})
