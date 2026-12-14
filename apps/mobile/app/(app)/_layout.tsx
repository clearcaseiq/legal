import { Redirect, Stack, router, useSegments } from 'expo-router'
import { Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, space } from '../../src/theme/tokens'
import { PushNavigationHandler } from '../../src/components/PushNavigationHandler'
import { AttorneyDashboardProvider } from '../../src/contexts/AttorneyDashboardContext'
import { useAuth } from '../../src/contexts/AuthContext'
import { canRoleOpenRoute, routeFromSegments } from '../../src/lib/routeGuards'

function DashboardHeaderButton() {
  const { user } = useAuth()
  const label = user?.role === 'plaintiff' ? 'Home' : 'Dashboard'
  return (
    <TouchableOpacity
      onPress={() => router.replace('/(app)/(tabs)')}
      accessibilityRole="button"
      accessibilityLabel={`Back to ${label.toLowerCase()}`}
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      style={{ paddingHorizontal: space.sm, flexDirection: 'row', alignItems: 'center', gap: 4 }}
    >
      <Ionicons name="home-outline" size={22} color="#fff" />
      <Text style={{ color: '#fff', fontSize: 13, fontWeight: '700' }}>{label}</Text>
    </TouchableOpacity>
  )
}

export default function AppLayout() {
  const { user } = useAuth()
  const segments = useSegments()
  const role = user?.role
  const currentRoute = routeFromSegments(segments)

  if (role && !canRoleOpenRoute(role, currentRoute)) {
    return <Redirect href="/(app)/(tabs)" />
  }

  return (
    <AttorneyDashboardProvider>
      <View style={{ flex: 1 }}>
        <PushNavigationHandler />
        <Stack
          screenOptions={{
            headerShown: false,
            headerLeft: () => <DashboardHeaderButton />,
            contentStyle: { backgroundColor: colors.surface },
          }}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="lead/[id]"
            options={{
              headerShown: true,
              title: 'Case review',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="chat/[roomId]"
            options={{
              headerShown: true,
              title: 'Conversation',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="offers"
            options={{
              headerShown: true,
              title: 'Offers',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="offer/[eventId]"
            options={{
              headerShown: true,
              title: 'Offer details',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="intake"
            options={{
              headerShown: true,
              title: 'Intake',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="tasks"
            options={{
              headerShown: true,
              title: 'Tasks',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="contacts"
            options={{
              headerShown: true,
              title: 'Contacts',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="search"
            options={{
              headerShown: true,
              title: 'Search',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="new-matches"
            options={{
              headerShown: true,
              title: 'New Matches',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="match-quality"
            options={{
              headerShown: true,
              title: 'Match Quality',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="marketplace"
            options={{
              headerShown: true,
              title: 'Marketplace Performance',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="notifications"
            options={{
              headerShown: true,
              title: 'Notifications',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="notes"
            options={{
              headerShown: true,
              title: 'Notes',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="billing"
            options={{
              headerShown: true,
              title: 'Billing',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="case-ai"
            options={{
              headerShown: true,
              title: 'Case AI',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="files"
            options={{
              headerShown: true,
              title: 'Files',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="document-requests"
            options={{
              headerShown: true,
              title: 'Document requests',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="manual-case"
            options={{
              headerShown: true,
              title: 'Add manual case',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="schedule-consult"
            options={{
              headerShown: true,
              title: 'Create calendar event',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          <Stack.Screen
            name="request-docs"
            options={{
              headerShown: true,
              title: 'Request documents',
              headerStyle: { backgroundColor: colors.nav },
              headerTintColor: '#fff',
              headerBackTitle: 'Back',
            }}
          />
          {[
            { name: 'team/[userId]', title: 'Team chat' },
            { name: 'signatures', title: 'Signatures' },
            { name: 'sign-session', title: 'Sign document' },
            { name: 'send-signature', title: 'Send for signature' },
            { name: 'letter', title: 'Letter' },
            { name: 'deadlines', title: 'Deadlines' },
            { name: 'scheduling', title: 'Booking link' },
            { name: 'attorney-profile', title: 'My Profile' },
            { name: 'firm-settings', title: 'Firm Settings' },
            { name: 'attorney-billing', title: 'Plan & payments' },
            { name: 'firm-dashboard', title: 'Firm Dashboard' },
            { name: 'firm', title: 'Overview & analytics' },
            { name: 'task/[taskId]', title: 'Task' },
            { name: 'import-cases', title: 'Import cases' },
            { name: 'help', title: 'Help' },
            { name: 'guide/[slug]', title: 'Guide' },
            { name: 'tour/[id]', title: 'Tour' },
            { name: 'integrations', title: 'Integrations & exports' },
          ].map((screen) => (
            <Stack.Screen
              key={screen.name}
              name={screen.name}
              options={{
                headerShown: true,
                title: screen.title,
                headerStyle: { backgroundColor: colors.nav },
                headerTintColor: '#fff',
                headerBackTitle: 'Back',
              }}
            />
          ))}
        </Stack>
      </View>
    </AttorneyDashboardProvider>
  )
}
