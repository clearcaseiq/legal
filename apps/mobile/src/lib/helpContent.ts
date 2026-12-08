/**
 * Help on the phone: the web guides (./attorneyGuides.ts) and the two
 * workspace tours. The web tours highlight sidebar elements; here each step is
 * a card that can open the matching screen. Step copy follows
 * attorneyTour.* in app/src/i18n/locales/en.json, reworded only where the web
 * copy points at the sidebar or top bar.
 */

/** Web guide links that have a screen in the app. Anything else opens on the web. */
const GUIDE_LINK_ROUTES: Record<string, string> = {
  '/attorney-dashboard/leadgen/matches': '/(app)/new-matches',
  '/attorney-dashboard/leadgen/intake': '/(app)/import-cases',
  '/attorney-dashboard/cases/active': '/(app)/(tabs)/inbox',
  '/attorney-dashboard/cases/tasks': '/(app)/tasks',
  '/attorney-dashboard/cases/messages': '/(app)/(tabs)/messages',
  '/attorney-dashboard/cases/calendar': '/(app)/(tabs)/calendar',
  '/attorney-dashboard/cases/billing': '/(app)/billing',
  '/attorney-dashboard/cases/documents': '/(app)/document-requests',
  '/attorney-dashboard/notifications': '/(app)/notifications',
  '/firm-dashboard': '/(app)/firm-dashboard',
}

export function mobileRouteForGuideLink(to: string): string | null {
  const path = to.split('?')[0].replace(/\/+$/, '')
  return GUIDE_LINK_ROUTES[path] ?? null
}

export type MobileTourId = 'workspace' | 'case_lifecycle'

export type MobileTourStep = {
  id: string
  title: string
  body: string
  /** In-app screen for "Show me". */
  route?: string
  /** Case tab for "Show me" on the case tour. */
  caseTab?: 'overview' | 'tasks' | 'documents' | 'claim' | 'resolution' | 'billing'
  /** Pages the app doesn't have open on the web. */
  webPath?: string
}

export type MobileTour = {
  id: MobileTourId
  name: string
  summary: string
  needsCase?: boolean
  steps: MobileTourStep[]
}

export const MOBILE_TOURS: MobileTour[] = [
  {
    id: 'workspace',
    name: 'Workspace overview',
    summary:
      "Every area of the workspace, in the order you'll use them: from new matches and intake to tasks, documents, messages, billing and firm settings.",
    steps: [
      {
        id: 'welcome',
        title: 'Welcome to your workspace',
        body:
          "Everything starts on Home. Lead Generation is how cases reach you; Case Management is where you work them. The tabs along the bottom take you to your cases, messages, calendar and account. Let's go through it in order.",
        route: '/(app)/(tabs)',
      },
      {
        id: 'notifications',
        title: 'Notifications',
        body:
          "New matches, approaching deadlines, client replies and signed documents land here. The red badge shows how many you haven't read.",
        route: '/(app)/notifications',
      },
      {
        id: 'matches',
        title: 'New Matches',
        body:
          'Cases matched to your practice areas and venue. Open one to see the assessment, evidence and estimated value, then accept or decline before the timer runs out.',
        route: '/(app)/new-matches',
      },
      {
        id: 'intake',
        title: 'Intake: bring your own cases',
        body:
          'Create a case by hand, or import from your old system. Basic import reads one row per case; Complete matter migration (on the web) brings in contacts, treatment, bills, insurance, tasks and notes together.',
        route: '/(app)/import-cases',
      },
      {
        id: 'activeCases',
        title: 'Active Cases',
        body:
          'Your caseload. Tap any case to open its case file.',
        route: '/(app)/(tabs)/inbox',
      },
      {
        id: 'tasks',
        title: 'Tasks across every case',
        body:
          'One queue for all your cases. Tasks marked Auto are created and closed by the system as work happens; buttons like Run and Send do the work in one tap.',
        route: '/(app)/tasks',
      },
      {
        id: 'documents',
        title: 'Documents & E-sign',
        body:
          "Every document request and signature in one place: what the client has sent, what's still outstanding, and which retainers and HIPAA authorizations are signed.",
        route: '/(app)/document-requests',
      },
      {
        id: 'messages',
        title: 'Messages',
        body:
          'Client conversations, team chat and @mentions. Clients see your replies in their portal and by text or email.',
        route: '/(app)/(tabs)/messages',
      },
      {
        id: 'calendar',
        title: 'Calendar & Consults',
        body: 'Upcoming consults and meetings, plus your booking link so clients can schedule time with you.',
        route: '/(app)/(tabs)/calendar',
      },
      {
        id: 'video',
        title: 'Connect Zoom for video calls',
        body:
          'Connect your Zoom account once. Every video consult then gets its own meeting automatically, clients see a Join button in their portal, and you can start a call from any case.',
        webPath: '/attorney-dashboard/cases/calendar?tab=booking',
      },
      {
        id: 'billing',
        title: 'Billing',
        body: 'Time, costs, invoices and settlement disbursements across your cases.',
        route: '/(app)/billing',
      },
      {
        id: 'firm',
        title: 'Your firm',
        body:
          'Firm Dashboard shows your caseload, conversion, revenue and return on routing spend. Integrations & exports connects your case management system and exports your data.',
        route: '/(app)/firm',
      },
      {
        id: 'firmSettings',
        title: 'Firm settings: what clients receive',
        body:
          'As firm admin you choose the welcome packet (retainer, HIPAA and your own documents), whether it goes out automatically, and whether imported cases get it too.',
        route: '/(app)/firm-settings',
      },
      {
        id: 'help',
        title: 'Help is always here',
        body:
          'Guides explain each area in depth, and Tours lets you replay this walkthrough or take the case tour any time. Both are under Help on Home.',
        route: '/(app)/help',
      },
    ],
  },
  {
    id: 'case_lifecycle',
    name: 'Case lifecycle',
    summary:
      'Follow one of your cases from opening through evidence, demand and negotiation to settlement, section by section.',
    needsCase: true,
    steps: [
      {
        id: 'tabs',
        title: 'The case file',
        body:
          'Each case has these tabs, roughly in the order a case moves: overview, tasks, documents, the claim (including medical), resolution and billing.',
        caseTab: 'overview',
      },
      {
        id: 'overview',
        title: '1. Overview',
        body:
          'Where the case stands: its stage, key dates including the statute of limitations, the client, and what needs attention next.',
        caseTab: 'overview',
      },
      {
        id: 'tasks',
        title: '2. Tasks',
        body:
          "The case's work queue, grouped by stage. Opening tasks such as the conflict check and retainer come first; Rose, the AI case manager, suggests more as the case develops, and you approve them.",
        caseTab: 'tasks',
      },
      {
        id: 'documents',
        title: '3. Documents & signatures',
        body:
          'Send the retainer and HIPAA authorization for e-signature, request records from the client, and review everything uploaded to the case.',
        caseTab: 'documents',
      },
      {
        id: 'medical',
        title: '4. Medical',
        body:
          'The treatment timeline built from the records, under the Claim tab. Check each extracted visit against the page before accepting it; bills and providers feed the damages.',
        caseTab: 'claim',
      },
      {
        id: 'demand',
        title: '5. Demand',
        body:
          'Draft the demand letter from the case record, run the quality audit, approve the amount, then finalize and mark it sent. It lives under the Resolution tab.',
        caseTab: 'resolution',
      },
      {
        id: 'negotiation',
        title: '6. Negotiation',
        body:
          "Log offers and counteroffers. When an offer needs the client's decision, they can accept or reject it from their portal and you see it live.",
        caseTab: 'resolution',
      },
      {
        id: 'settlement',
        title: '7. Settlement',
        body: "Record the settlement, liens and fees so the client's net is clear before you close the case.",
        caseTab: 'resolution',
      },
      {
        id: 'billing',
        title: '8. Billing',
        body: 'Time, costs and invoices for this case, ready for the settlement statement.',
        caseTab: 'billing',
      },
    ],
  },
]

export function getMobileTour(id: string): MobileTour | undefined {
  return MOBILE_TOURS.find((tour) => tour.id === id)
}
