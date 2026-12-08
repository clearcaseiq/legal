import { useEffect, useMemo, useState } from 'react'
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, space } from '../theme/tokens'

export type PickerOption = { value: string; label: string; hint?: string }

/**
 * Searchable list picker for the long web <select>s (states, counties, hours).
 * Single mode commits on tap; multiple mode commits on Done so Cancel discards.
 */
export function OptionPickerSheet({
  visible,
  title,
  options,
  selected,
  multiple = false,
  searchable,
  emptyLabel,
  onChange,
  onClose,
}: {
  visible: boolean
  title: string
  options: PickerOption[]
  selected: string[]
  multiple?: boolean
  searchable?: boolean
  /** Shown as a first row that clears the selection (single mode). */
  emptyLabel?: string
  onChange: (values: string[]) => void
  onClose: () => void
}) {
  const insets = useSafeAreaInsets()
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<string[]>(selected)

  useEffect(() => {
    if (visible) {
      setDraft(selected)
      setQuery('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const showSearch = searchable ?? options.length > 12
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q))
  }, [options, query])

  const tap = (value: string) => {
    if (!multiple) {
      onChange(value ? [value] : [])
      onClose()
      return
    }
    setDraft((cur) => (cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]))
  }

  const rows: PickerOption[] = !multiple && emptyLabel ? [{ value: '', label: emptyLabel }, ...filtered] : filtered

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + space.sm }]}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Text style={styles.headerAction}>Cancel</Text>
          </TouchableOpacity>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          {multiple ? (
            <TouchableOpacity
              onPress={() => {
                onChange(draft)
                onClose()
              }}
              hitSlop={10}
            >
              <Text style={[styles.headerAction, styles.headerDone]}>Done</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.headerSpacer} />
          )}
        </View>
        {showSearch ? (
          <View style={styles.searchRow}>
            <Ionicons name="search" size={16} color={colors.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search"
              placeholderTextColor={colors.muted}
              style={styles.search}
              autoCorrect={false}
            />
          </View>
        ) : null}
        {multiple ? (
          <View style={styles.bulkRow}>
            <Text style={styles.bulkCount}>{draft.length} selected</Text>
            <TouchableOpacity onPress={() => setDraft(Array.from(new Set([...draft, ...filtered.map((o) => o.value)])))}>
              <Text style={styles.bulkAction}>Select {query ? 'shown' : 'all'}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setDraft(query ? draft.filter((v) => !filtered.some((o) => o.value === v)) : [])}>
              <Text style={styles.bulkAction}>Clear</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        <FlatList
          data={rows}
          keyExtractor={(item) => item.value || '__empty'}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={30}
          renderItem={({ item }) => {
            const on = multiple ? draft.includes(item.value) : (selected[0] ?? '') === item.value
            return (
              <TouchableOpacity style={styles.row} onPress={() => tap(item.value)}>
                <View style={styles.rowText}>
                  <Text style={[styles.rowLabel, on && styles.rowLabelOn]}>{item.label}</Text>
                  {item.hint ? <Text style={styles.rowHint}>{item.hint}</Text> : null}
                </View>
                {multiple ? (
                  <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.primary : colors.muted} />
                ) : on ? (
                  <Ionicons name="checkmark" size={20} color={colors.primary} />
                ) : null}
              </TouchableOpacity>
            )
          }}
          ListEmptyComponent={<Text style={styles.empty}>No matches</Text>}
        />
      </View>
    </Modal>
  )
}

/** A field-looking button that opens a picker. */
export function PickerField({
  label,
  value,
  placeholder = 'Select',
  onPress,
  disabled,
}: {
  label?: string
  value: string
  placeholder?: string
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <View style={styles.fieldWrap}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <TouchableOpacity style={[styles.field, disabled && styles.fieldDisabled]} onPress={onPress} disabled={disabled}>
        <Text style={[styles.fieldValue, !value && styles.fieldPlaceholder]} numberOfLines={2}>
          {value || placeholder}
        </Text>
        <Ionicons name="chevron-down" size={16} color={colors.muted} />
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.35)' },
  sheet: {
    maxHeight: '80%',
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  title: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700', color: colors.text, marginHorizontal: space.sm },
  headerAction: { fontSize: 15, color: colors.primary },
  headerDone: { fontWeight: '700' },
  headerSpacer: { width: 50 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingHorizontal: space.md,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  search: { flex: 1, paddingVertical: 10, fontSize: 15, color: colors.text },
  bulkRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, paddingTop: space.md },
  bulkCount: { flex: 1, fontSize: 13, color: colors.textSecondary },
  bulkAction: { fontSize: 13, fontWeight: '600', color: colors.primary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 15, color: colors.text },
  rowLabelOn: { fontWeight: '600', color: colors.primaryDark },
  rowHint: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  empty: { textAlign: 'center', color: colors.muted, padding: space.xl },
  fieldWrap: { marginBottom: space.md },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginBottom: 6 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: space.md,
    paddingVertical: 11,
    backgroundColor: colors.card,
  },
  fieldDisabled: { opacity: 0.5 },
  fieldValue: { flex: 1, fontSize: 15, color: colors.text },
  fieldPlaceholder: { color: colors.muted },
})
