/**
 * In-app ClearCaseIQ Sign session. Loads the same /sign/session/:token page the
 * web uses so countersign / preview stay inside the attorney app instead of
 * bouncing to Safari/Chrome.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview'
import { Ionicons } from '@expo/vector-icons'
import { signSessionWebUrl } from '../../src/lib/signSessionUrl'
import { colors, radii, space } from '../../src/theme/tokens'

const DONE_TITLES = new Set([
  'Signature submitted',
  'Decline recorded',
  'Agreement voided',
  'Link expired',
  'Link revoked',
])

/** Watches the Sign page for the terminal headline and posts it to React Native. */
const COMPLETION_WATCHER = `
(function () {
  if (window.__cciqSignWatch) return;
  window.__cciqSignWatch = true;
  var DONE = ${JSON.stringify([...DONE_TITLES])};
  function check() {
    var h1 = document.querySelector('h1');
    var title = h1 && h1.textContent ? h1.textContent.trim() : '';
    if (DONE.indexOf(title) !== -1) {
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
        JSON.stringify({ type: 'sign_terminal', title: title })
      );
      return true;
    }
    return false;
  }
  if (check()) return;
  var obs = new MutationObserver(function () { if (check()) obs.disconnect(); });
  obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
})();
true;
`

export default function SignSessionScreen() {
  const params = useLocalSearchParams<{ token?: string; url?: string; title?: string }>()
  const token = typeof params.token === 'string' ? params.token : Array.isArray(params.token) ? params.token[0] : ''
  const overrideUrl = typeof params.url === 'string' ? params.url : Array.isArray(params.url) ? params.url[0] : ''
  const docTitle =
    typeof params.title === 'string' ? params.title : Array.isArray(params.title) ? params.title[0] : ''

  const uri = useMemo(() => {
    if (overrideUrl && /\/sign\/session\//i.test(overrideUrl)) return overrideUrl
    if (token) return signSessionWebUrl(token)
    return ''
  }, [overrideUrl, token])

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const finished = useRef(false)

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back()
    else router.replace('/(app)/signatures')
  }, [])

  const onFinished = useCallback(
    (headline?: string) => {
      if (finished.current) return
      finished.current = true
      const success = !headline || headline === 'Signature submitted'
      Alert.alert(
        success ? 'Signature recorded' : headline || 'Signing finished',
        success
          ? 'You can return to Signatures. The envelope will update once sealing finishes.'
          : 'You can close this screen.',
        [{ text: 'Done', onPress: leave }]
      )
    },
    [leave]
  )

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const data = JSON.parse(event.nativeEvent.data) as { type?: string; title?: string }
        if (data?.type === 'sign_back') {
          leave()
          return
        }
        if (data?.type === 'sign_terminal') onFinished(data.title)
      } catch {
        /* ignore non-JSON */
      }
    },
    [leave, onFinished]
  )

  const onNavChange = useCallback((nav: WebViewNavigation) => {
    // Keep attorneys inside the Sign session; open outbound hosts externally.
    if (!nav.url) return true
    if (/\/sign\/session\//i.test(nav.url)) return true
    if (nav.url.startsWith('about:') || nav.url.startsWith('blob:')) return true
    void Linking.openURL(nav.url).catch(() => undefined)
    return false
  }, [])

  if (!uri) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: docTitle || 'Sign' }} />
        <Text style={styles.errorTitle}>Missing signing link</Text>
        <TouchableOpacity style={styles.primary} onPress={leave}>
          <Text style={styles.primaryText}>Go back</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{
          title: docTitle || 'Sign document',
          headerRight: () => (
            <TouchableOpacity
              onPress={leave}
              accessibilityRole="button"
              accessibilityLabel="Close signing"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnText}>Done</Text>
            </TouchableOpacity>
          ),
        }}
      />

      {loading ? (
        <View style={styles.loadingBanner} pointerEvents="none">
          <ActivityIndicator color={colors.primaryDark} />
          <Text style={styles.loadingText}>Loading agreement…</Text>
        </View>
      ) : null}

      {loadError ? (
        <View style={styles.centered}>
          <Ionicons name="alert-circle-outline" size={36} color={colors.danger} />
          <Text style={styles.errorTitle}>Could not open signing</Text>
          <Text style={styles.errorBody}>{loadError}</Text>
          <TouchableOpacity
            style={styles.primary}
            onPress={() => {
              setLoadError(null)
              setLoading(true)
            }}
          >
            <Text style={styles.primaryText}>Retry</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.ghost} onPress={() => void Linking.openURL(uri)}>
            <Text style={styles.ghostText}>Open in browser</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <WebView
          source={{ uri }}
          style={styles.webview}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => {
            setLoading(false)
            setLoadError('The signing page failed to load. Check your connection and try again.')
          }}
          onHttpError={(e) => {
            if (e.nativeEvent.statusCode >= 400) {
              setLoading(false)
              setLoadError(`Signing page returned ${e.nativeEvent.statusCode}.`)
            }
          }}
          onMessage={onMessage}
          injectedJavaScript={COMPLETION_WATCHER}
          onShouldStartLoadWithRequest={onNavChange}
          setSupportMultipleWindows={false}
          startInLoadingState
          allowsBackForwardNavigationGestures
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          javaScriptEnabled
          domStorageEnabled
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  webview: { flex: 1, backgroundColor: colors.surface },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.md,
    backgroundColor: colors.surface,
  },
  loadingBanner: {
    position: 'absolute',
    top: space.md,
    alignSelf: 'center',
    zIndex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.card,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  loadingText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  errorTitle: { fontSize: 17, fontWeight: '700', color: colors.text, textAlign: 'center' },
  errorBody: { fontSize: 14, color: colors.muted, textAlign: 'center', lineHeight: 20 },
  primary: {
    marginTop: space.sm,
    backgroundColor: colors.primaryDark,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radii.md,
  },
  primaryText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  ghost: { paddingVertical: space.sm, paddingHorizontal: space.md },
  ghostText: { color: colors.primaryDark, fontWeight: '700', fontSize: 14 },
  headerBtn: { paddingHorizontal: space.sm },
  headerBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
})
