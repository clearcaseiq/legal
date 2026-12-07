import { useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { CalendarDatePicker, formatDateKeyLong, toDateKey } from './CalendarDatePicker'
import { getApiErrorMessage } from '../lib/api'
import { colors, radii, space } from '../theme/tokens'

import type { FormOption, FormValues } from '../lib/claimForms'

export type { FormOption, FormValues }

export type FormField = {
  key: string
  label: string
  kind: 'text' | 'multiline' | 'number' | 'money' | 'percent' | 'date' | 'select' | 'toggle' | 'email' | 'phone'
  options?: FormOption[]
  placeholder?: string
  hint?: string
  /** Hide the field unless this returns true for the current values. */
  visible?: (values: FormValues) => boolean
}

/**
 * Bottom-sheet style editor used by the case Claim and Resolution cards: one
 * list of fields in, plain string/boolean values out. Callers convert the
 * strings to numbers or nulls for their endpoint, so an empty box always means
 * "clear it" rather than zero.
 */
export function FormSheet({
  visible,
  title,
  fields,
  initial,
  submitLabel = 'Save',
  validate,
  onSubmit,
  onDelete,
  deleteLabel = 'Delete',
  onClose,
}: {
  visible: boolean
  title: string
  fields: FormField[]
  initial: FormValues
  submitLabel?: string
  validate?: (values: FormValues) => string | null
  onSubmit: (values: FormValues) => Promise<void>
  onDelete?: () => Promise<void>
  deleteLabel?: string
  onClose: () => void
}) {
  const [values, setValues] = useState<FormValues>(initial)
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dateField, setDateField] = useState<string | null>(null)

  useEffect(() => {
    if (visible) {
      setValues(initial)
      setError(null)
      setBusy(null)
    }
    // `initial` is rebuilt by callers on each render; only reset when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const set = (key: string, value: string | boolean) => setValues((v) => ({ ...v, [key]: value }))

  async function submit() {
    const problem = validate?.(values) ?? null
    if (problem) {
      setError(problem)
      return
    }
    setBusy('save')
    setError(null)
    try {
      await onSubmit(values)
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  function confirmDelete() {
    if (!onDelete) return
    Alert.alert(`${deleteLabel}?`, "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: deleteLabel,
        style: 'destructive',
        onPress: async () => {
          setBusy('delete')
          setError(null)
          try {
            await onDelete()
            onClose()
          } catch (err) {
            setError(getApiErrorMessage(err))
          } finally {
            setBusy(null)
          }
        },
      },
    ])
  }

  const activeDate = dateField ? String(values[dateField] || '') : ''

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          <TouchableOpacity style={styles.close} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {error ? (
            <View style={styles.error}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {fields
            .filter((f) => !f.visible || f.visible(values))
            .map((f) => (
              <View key={f.key} style={styles.field}>
                {f.kind === 'toggle' ? (
                  <View style={styles.toggleRow}>
                    <Text style={styles.toggleLabel}>{f.label}</Text>
                    <Switch value={Boolean(values[f.key])} onValueChange={(v) => set(f.key, v)} />
                  </View>
                ) : (
                  <Text style={styles.label}>{f.label}</Text>
                )}
                {f.kind === 'select' ? (
                  <View style={styles.pills}>
                    {(f.options || []).map((o) => {
                      const on = String(values[f.key] ?? '') === o.value
                      return (
                        <TouchableOpacity
                          key={o.value || 'none'}
                          style={[styles.pill, on && styles.pillOn]}
                          onPress={() => set(f.key, o.value)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: on }}
                        >
                          <Text style={[styles.pillText, on && styles.pillTextOn]}>{o.label}</Text>
                        </TouchableOpacity>
                      )
                    })}
                  </View>
                ) : f.kind === 'date' ? (
                  <View style={styles.dateRow}>
                    <TouchableOpacity style={[styles.input, styles.dateInput]} onPress={() => setDateField(f.key)} accessibilityRole="button">
                      <Text style={values[f.key] ? styles.inputText : styles.placeholder}>
                        {values[f.key] ? formatDateKeyLong(String(values[f.key])) || String(values[f.key]) : f.placeholder || 'Pick a date'}
                      </Text>
                      <Ionicons name="calendar-outline" size={18} color={colors.primary} />
                    </TouchableOpacity>
                    {values[f.key] ? (
                      <TouchableOpacity onPress={() => set(f.key, '')} accessibilityRole="button" accessibilityLabel={`Clear ${f.label}`}>
                        <Text style={styles.clear}>Clear</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : f.kind !== 'toggle' ? (
                  <View style={styles.inputWrap}>
                    {f.kind === 'money' ? <Text style={styles.affix}>$</Text> : null}
                    <TextInput
                      style={[styles.input, styles.flex, f.kind === 'multiline' && styles.multiline]}
                      value={String(values[f.key] ?? '')}
                      onChangeText={(v) => set(f.key, v)}
                      placeholder={f.placeholder}
                      placeholderTextColor={colors.muted}
                      multiline={f.kind === 'multiline'}
                      keyboardType={
                        f.kind === 'number' || f.kind === 'percent'
                          ? 'number-pad'
                          : f.kind === 'money'
                            ? 'decimal-pad'
                            : f.kind === 'email'
                              ? 'email-address'
                              : f.kind === 'phone'
                                ? 'phone-pad'
                                : 'default'
                      }
                      autoCapitalize={f.kind === 'email' ? 'none' : 'sentences'}
                      accessibilityLabel={f.label}
                    />
                    {f.kind === 'percent' ? <Text style={styles.affix}>%</Text> : null}
                  </View>
                ) : null}
                {f.hint ? <Text style={styles.hint}>{f.hint}</Text> : null}
              </View>
            ))}

          <TouchableOpacity style={[styles.submit, busy !== null && styles.disabled]} onPress={() => void submit()} disabled={busy !== null} accessibilityRole="button">
            {busy === 'save' ? <ActivityIndicator color="#fff" /> : <Text style={styles.submitText}>{submitLabel}</Text>}
          </TouchableOpacity>
          {onDelete ? (
            <TouchableOpacity style={styles.delete} onPress={confirmDelete} disabled={busy !== null} accessibilityRole="button">
              {busy === 'delete' ? <ActivityIndicator color={colors.danger} /> : <Text style={styles.deleteText}>{deleteLabel}</Text>}
            </TouchableOpacity>
          ) : null}
        </ScrollView>
        <CalendarDatePicker
          visible={dateField !== null}
          value={activeDate || toDateKey(new Date())}
          onSelect={(key) => dateField && set(dateField, key)}
          onClose={() => setDateField(null)}
          title={fields.find((f) => f.key === dateField)?.label}
        />
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  header: {
    padding: space.lg,
    paddingTop: space.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.text },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.lg, paddingBottom: space.xxl, gap: space.md },
  error: { borderRadius: radii.md, backgroundColor: colors.dangerMuted, padding: space.md },
  errorText: { color: colors.danger, fontSize: 14, fontWeight: '700' },
  field: { gap: space.xs },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  hint: { fontSize: 12, color: colors.textSecondary },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
  affix: { fontSize: 16, fontWeight: '700', color: colors.textSecondary },
  input: {
    minHeight: 48,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.card,
  },
  inputText: { fontSize: 15, color: colors.text },
  placeholder: { fontSize: 15, color: colors.muted },
  multiline: { minHeight: 96, paddingTop: space.md, textAlignVertical: 'top' },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  dateInput: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  clear: { fontSize: 14, fontWeight: '800', color: colors.danger },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: { paddingHorizontal: space.md, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { fontSize: 13, fontWeight: '700', color: colors.text },
  pillTextOn: { color: '#fff' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  toggleLabel: { flex: 1, fontSize: 15, fontWeight: '700', color: colors.text },
  submit: { marginTop: space.md, minHeight: 52, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  submitText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.6 },
  delete: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  deleteText: { color: colors.danger, fontSize: 15, fontWeight: '800' },
})
