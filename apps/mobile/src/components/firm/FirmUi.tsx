import type { ComponentProps, ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, space } from '../../theme/tokens'

type IconName = ComponentProps<typeof Ionicons>['name']

/** Full-screen sheet used for the Firm Dashboard's dialogs (the website's modals). */
export function FirmSheet({
  visible,
  title,
  subtitle,
  onClose,
  footer,
  children,
}: {
  visible: boolean
  title: string
  subtitle?: string
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.header}>
          <View style={styles.flex}>
            <Text style={styles.title} numberOfLines={2}>
              {title}
            </Text>
            {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          </View>
          <TouchableOpacity style={styles.close} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer ? <View style={styles.footer}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </Modal>
  )
}

/** Tappable list row with a title, optional detail lines and trailing content. */
export function ListRow({
  title,
  detail,
  right,
  onPress,
  icon,
}: {
  title: string
  detail?: ReactNode
  right?: ReactNode
  onPress?: () => void
  icon?: IconName
}) {
  const body = (
    <View style={styles.row}>
      {icon ? <Ionicons name={icon} size={18} color={colors.primary} /> : null}
      <View style={styles.flex}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {title}
        </Text>
        {typeof detail === 'string' ? (
          detail ? (
            <Text style={styles.rowDetail} numberOfLines={3}>
              {detail}
            </Text>
          ) : null
        ) : (
          detail
        )}
      </View>
      {right}
      {onPress ? <Ionicons name="chevron-forward" size={16} color={colors.muted} /> : null}
    </View>
  )
  return onPress ? (
    <TouchableOpacity onPress={onPress} activeOpacity={0.7} accessibilityRole="button">
      {body}
    </TouchableOpacity>
  ) : (
    body
  )
}

export function CheckRow({
  label,
  detail,
  checked,
  disabled,
  badge,
  onToggle,
}: {
  label: string
  detail?: string
  checked: boolean
  disabled?: boolean
  badge?: ReactNode
  onToggle: () => void
}) {
  return (
    <TouchableOpacity
      style={[styles.check, checked && styles.checkOn, disabled && styles.dim]}
      onPress={onToggle}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
    >
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={20} color={checked ? colors.primary : colors.muted} />
      <View style={styles.flex}>
        <Text style={styles.checkLabel}>{label}</Text>
        {detail ? <Text style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      {badge}
    </TouchableOpacity>
  )
}

export function ToggleRow({ label, value, disabled, onChange }: { label: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={styles.toggle}>
      <Text style={[styles.checkLabel, styles.flex]}>{label}</Text>
      <Switch value={value} onValueChange={onChange} disabled={disabled} />
    </View>
  )
}

export function Meter({ percent, tone = colors.primary }: { percent: number; tone?: string }) {
  return (
    <View style={styles.meter}>
      <View style={[styles.meterFill, { width: `${Math.max(0, Math.min(100, percent))}%`, backgroundColor: tone }]} />
    </View>
  )
}

export function IconAction({ icon, label, onPress, tone, disabled }: { icon: IconName; label: string; onPress: () => void; tone?: 'danger' | 'success' | 'warning'; disabled?: boolean }) {
  const color = tone === 'danger' ? colors.danger : tone === 'success' ? colors.success : tone === 'warning' ? colors.warning : colors.textSecondary
  return (
    <TouchableOpacity style={[styles.iconAction, disabled && styles.dim]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}>
      <Ionicons name={icon} size={18} color={color} />
    </TouchableOpacity>
  )
}

export function TextAction({ label, onPress, tone, disabled }: { label: string; onPress: () => void; tone?: 'danger'; disabled?: boolean }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={6} style={disabled ? styles.dim : undefined}>
      <Text style={[styles.textAction, tone === 'danger' && { color: colors.danger }]}>{label}</Text>
    </TouchableOpacity>
  )
}

export function GroupLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.group}>{children}</Text>
}

export function Divider() {
  return <View style={styles.divider} />
}

export const firmStyles = StyleSheet.create({
  flex: { flex: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  muted: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  small: { fontSize: 12, color: colors.muted },
  strong: { fontSize: 14, fontWeight: '700', color: colors.text },
  error: { fontSize: 13, color: colors.danger, marginTop: space.xs },
  success: { fontSize: 13, color: colors.success, marginTop: space.xs },
  gap: { gap: space.sm },
  mono: { fontSize: 12, color: colors.textSecondary, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
})

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  header: {
    padding: space.lg,
    paddingTop: space.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  flex: { flex: 1 },
  title: { fontSize: 20, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.lg, paddingBottom: space.xxl, gap: space.md },
  footer: { padding: space.lg, gap: space.sm, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowDetail: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 17 },
  check: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, backgroundColor: colors.card },
  checkOn: { borderColor: colors.primary, backgroundColor: '#f0f9ff' },
  checkLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  dim: { opacity: 0.5 },
  meter: { height: 8, borderRadius: 4, backgroundColor: colors.surface, overflow: 'hidden', marginTop: 4 },
  meterFill: { height: '100%', borderRadius: 4 },
  iconAction: { width: 34, height: 34, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  textAction: { fontSize: 13, fontWeight: '700', color: colors.primary },
  group: { fontSize: 11, fontWeight: '800', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: space.sm },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: space.sm },
})
