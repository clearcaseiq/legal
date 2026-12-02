import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { getApiErrorMessage, getDirectMessages, sendDirectMessage, type DirectMessage } from '../../../src/lib/api'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { ScreenState } from '../../../src/components/ScreenState'
import { colors, radii, space } from '../../../src/theme/tokens'

const POLL_INTERVAL_MS = 5000
const MAX_LENGTH = 5000

export default function TeamThreadScreen() {
  const { userId, name } = useLocalSearchParams<{ userId: string; name?: string }>()
  const insets = useSafeAreaInsets()
  const [title, setTitle] = useState(name || 'Team chat')
  const [messages, setMessages] = useState<DirectMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const listRef = useRef<FlatList<DirectMessage>>(null)

  const load = useCallback(async () => {
    if (!userId) return
    try {
      const data = await getDirectMessages(userId)
      if (data.colleague?.name) setTitle(data.colleague.name)
      setMessages((prev) => [...data.messages, ...prev.filter((m) => m.pending)])
      setError(null)
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [userId])

  useFocusEffect(
    useCallback(() => {
      void load()
      const timer = setInterval(() => void load(), POLL_INTERVAL_MS)
      return () => clearInterval(timer)
    }, [load])
  )

  useEffect(() => {
    if (messages.length) requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }))
  }, [messages.length])

  async function send() {
    const body = draft.trim()
    if (!body || !userId || sending) return
    const temp: DirectMessage = { id: `temp-${Date.now()}`, body, at: new Date().toISOString(), fromMe: true, pending: true }
    setMessages((prev) => [...prev, temp])
    setDraft('')
    setSending(true)
    try {
      const saved = await sendDirectMessage(userId, body)
      setMessages((prev) => prev.map((m) => (m.id === temp.id ? saved || { ...temp, pending: false } : m)))
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== temp.id))
      setDraft(body)
      setError(getApiErrorMessage(err))
    } finally {
      setSending(false)
    }
  }

  if (loading) return <ScreenState title="Loading conversation" message="Fetching your messages." loading />

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <Stack.Screen options={{ title }} />
      {error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(m) => m.id}
        contentContainerStyle={[styles.list, messages.length === 0 && styles.listEmpty]}
        ListEmptyComponent={<Text style={styles.empty}>No messages yet. Say hello to {title}.</Text>}
        renderItem={({ item }) => (
          <View style={[styles.bubbleRow, item.fromMe && styles.bubbleRowMine]}>
            <View style={[styles.bubble, item.fromMe ? styles.bubbleMine : styles.bubbleTheirs, item.pending && styles.bubblePending]}>
              <Text style={[styles.bubbleText, item.fromMe && styles.bubbleTextMine]}>{item.body}</Text>
              <Text style={[styles.bubbleTime, item.fromMe && styles.bubbleTimeMine]}>
                {item.pending ? 'Sending…' : new Date(item.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
              </Text>
            </View>
          </View>
        )}
      />
      <View style={[styles.composer, { paddingBottom: space.md + insets.bottom }]}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Message"
          placeholderTextColor={colors.muted}
          multiline
          maxLength={MAX_LENGTH}
        />
        <TouchableOpacity
          style={[styles.send, (!draft.trim() || sending) && styles.sendDisabled]}
          onPress={() => void send()}
          disabled={!draft.trim() || sending}
          accessibilityLabel="Send message"
        >
          {sending ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={18} color="#fff" />}
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  list: { padding: space.lg, gap: space.sm },
  listEmpty: { flexGrow: 1, justifyContent: 'center' },
  empty: { textAlign: 'center', color: colors.textSecondary, fontSize: 14 },
  bubbleRow: { flexDirection: 'row' },
  bubbleRowMine: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '80%', borderRadius: radii.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  bubbleMine: { backgroundColor: colors.primary },
  bubbleTheirs: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  bubblePending: { opacity: 0.6 },
  bubbleText: { fontSize: 15, lineHeight: 21, color: colors.text },
  bubbleTextMine: { color: '#fff' },
  bubbleTime: { marginTop: 2, fontSize: 11, color: colors.textSecondary },
  bubbleTimeMine: { color: 'rgba(255,255,255,0.8)' },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  send: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { opacity: 0.5 },
})
