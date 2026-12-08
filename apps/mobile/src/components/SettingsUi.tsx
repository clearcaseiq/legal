import type { ComponentProps, ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View, type TextInputProps } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, shadows, space } from '../theme/tokens'

type IconName = ComponentProps<typeof Ionicons>['name']

/** Building blocks shared by the account settings screens (profile, firm, billing). */

export function SettingsCard({
  icon,
  title,
  subtitle,
  right,
  children,
}: {
  icon?: IconName
  title: string
  subtitle?: string
  right?: ReactNode
  children?: ReactNode
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        {icon ? (
          <View style={styles.cardIcon}>
            <Ionicons name={icon} size={18} color={colors.primary} />
          </View>
        ) : null}
        <View style={styles.cardHeadText}>
          <Text style={styles.cardTitle}>{title}</Text>
          {subtitle ? <Text style={styles.cardSub}>{subtitle}</Text> : null}
        </View>
        {right}
      </View>
      {children ? <View style={styles.cardBody}>{children}</View> : null}
    </View>
  )
}

export function LabeledInput({ label, hint, error, ...input }: TextInputProps & { label: string; hint?: string; error?: string | null }) {
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.muted}
        {...input}
        style={[styles.input, input.multiline && styles.inputMultiline, error ? styles.inputError : null, input.style]}
      />
      {error ? <Text style={styles.errorText}>{error}</Text> : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  )
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>
}

export function ReadOnlyField({ label, value, badge }: { label: string; value: string; badge?: ReactNode }) {
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.readOnlyRow}>
        <Text style={styles.readOnly}>{value}</Text>
        {badge}
      </View>
    </View>
  )
}

export function Pill({ label, tone = 'neutral', icon }: { label: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'brand'; icon?: IconName }) {
  const palette = {
    neutral: { bg: colors.surface, fg: colors.textSecondary },
    success: { bg: colors.successMuted, fg: colors.success },
    warning: { bg: colors.warningMuted, fg: colors.warning },
    danger: { bg: colors.dangerMuted, fg: colors.danger },
    brand: { bg: '#eef2ff', fg: colors.primary },
  }[tone]
  return (
    <View style={[styles.pill, { backgroundColor: palette.bg }]}>
      {icon ? <Ionicons name={icon} size={12} color={palette.fg} /> : null}
      <Text style={[styles.pillText, { color: palette.fg }]}>{label}</Text>
    </View>
  )
}

export function Chip({ label, selected, onPress, onRemove, icon }: { label: string; selected?: boolean; onPress?: () => void; onRemove?: () => void; icon?: IconName }) {
  return (
    <TouchableOpacity style={[styles.chip, selected && styles.chipOn]} onPress={onPress} disabled={!onPress && !onRemove} activeOpacity={onPress ? 0.7 : 1}>
      {icon ? <Ionicons name={icon} size={14} color={selected ? colors.primary : colors.textSecondary} /> : null}
      <Text style={[styles.chipText, selected && styles.chipTextOn]}>{label}</Text>
      {onRemove ? (
        <TouchableOpacity onPress={onRemove} hitSlop={8} accessibilityLabel={`Remove ${label}`}>
          <Ionicons name="close" size={14} color={colors.muted} />
        </TouchableOpacity>
      ) : null}
    </TouchableOpacity>
  )
}

export function AddChip({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.addChip} onPress={onPress}>
      <Ionicons name="add" size={14} color={colors.textSecondary} />
      <Text style={styles.chipText}>{label}</Text>
    </TouchableOpacity>
  )
}

export function PrimaryButton({
  label,
  onPress,
  disabled,
  busy,
  tone = 'primary',
  icon,
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  tone?: 'primary' | 'secondary' | 'danger'
  icon?: IconName
}) {
  const secondary = tone === 'secondary'
  return (
    <TouchableOpacity
      style={[styles.button, secondary && styles.buttonSecondary, tone === 'danger' && styles.buttonDanger, (disabled || busy) && styles.buttonDisabled]}
      onPress={onPress}
      disabled={disabled || busy}
    >
      {busy ? (
        <ActivityIndicator size="small" color={secondary ? colors.primary : '#fff'} />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={16} color={secondary ? colors.primary : '#fff'} /> : null}
          <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{label}</Text>
        </>
      )}
    </TouchableOpacity>
  )
}

export function Notice({ tone, text }: { tone: 'success' | 'warning' | 'danger' | 'info'; text: string }) {
  const palette = {
    success: { bg: colors.successMuted, fg: colors.success, icon: 'checkmark-circle' as IconName },
    warning: { bg: colors.warningMuted, fg: colors.warning, icon: 'alert-circle' as IconName },
    danger: { bg: colors.dangerMuted, fg: colors.danger, icon: 'alert-circle' as IconName },
    info: { bg: colors.surface, fg: colors.textSecondary, icon: 'information-circle' as IconName },
  }[tone]
  return (
    <View style={[styles.notice, { backgroundColor: palette.bg }]}>
      <Ionicons name={palette.icon} size={16} color={palette.fg} />
      <Text style={[styles.noticeText, { color: palette.fg }]}>{text}</Text>
    </View>
  )
}

export function StatTile({ label, value, tone = colors.primary }: { label: string; value: string; tone?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, { color: tone }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  )
}

export function KeyValue({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text style={styles.kvValue}>{value}</Text>
    </View>
  )
}

export function SegmentedTabs<T extends string>({ tabs, value, onChange }: { tabs: ReadonlyArray<{ id: T; label: string }>; value: T; onChange: (id: T) => void }) {
  return (
    <View style={styles.tabs}>
      {tabs.map((t) => (
        <TouchableOpacity key={t.id} style={[styles.tab, value === t.id && styles.tabOn]} onPress={() => onChange(t.id)}>
          <Text style={[styles.tabText, value === t.id && styles.tabTextOn]} numberOfLines={1}>
            {t.label}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  )
}

export const settingsStyles = StyleSheet.create({
  row: { flexDirection: 'row', gap: space.sm },
  flex: { flex: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  muted: { fontSize: 13, color: colors.textSecondary },
  link: { fontSize: 14, fontWeight: '600', color: colors.primary },
  sectionGap: { marginTop: space.md },
})

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, marginBottom: space.md, ...shadows.card },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  cardIcon: { width: 34, height: 34, borderRadius: radii.sm, backgroundColor: '#eef2ff', alignItems: 'center', justifyContent: 'center' },
  cardHeadText: { flex: 1 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  cardSub: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  cardBody: { marginTop: space.md },
  fieldWrap: { marginBottom: space.md },
  label: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, paddingHorizontal: space.md, paddingVertical: 10, fontSize: 15, color: colors.text, backgroundColor: colors.card },
  inputMultiline: { minHeight: 110, textAlignVertical: 'top' },
  inputError: { borderColor: colors.danger },
  errorText: { fontSize: 12, color: colors.danger, marginTop: 4 },
  hint: { fontSize: 12, color: colors.muted, marginTop: 4 },
  readOnlyRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  readOnly: { fontSize: 15, fontWeight: '600', color: colors.text },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' },
  pillText: { fontSize: 12, fontWeight: '600' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: radii.sm, paddingHorizontal: 10, paddingVertical: 7 },
  chipOn: { borderColor: colors.primary, backgroundColor: '#eef2ff' },
  chipText: { fontSize: 13, fontWeight: '500', color: colors.text },
  chipTextOn: { color: colors.primary, fontWeight: '600' },
  addChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: 10, paddingVertical: 7 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.primary, borderRadius: radii.md, paddingVertical: 12, paddingHorizontal: space.lg },
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.primary },
  buttonDanger: { backgroundColor: colors.danger },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  buttonTextSecondary: { color: colors.primary },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, borderRadius: radii.md, padding: space.md, marginBottom: space.md },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  stat: { flexBasis: '47%', flexGrow: 1, backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, alignItems: 'center' },
  statValue: { fontSize: 20, fontWeight: '800' },
  statLabel: { fontSize: 12, color: colors.textSecondary, marginTop: 2, textAlign: 'center' },
  kv: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
  kvLabel: { fontSize: 14, color: colors.textSecondary },
  kvValue: { fontSize: 14, fontWeight: '600', color: colors.text },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: space.md },
  tab: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  tabTextOn: { color: '#fff' },
})
