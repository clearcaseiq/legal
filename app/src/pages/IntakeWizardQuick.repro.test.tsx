/**
 * Walks the three-screen intake end to end: a dog bite with its date, ZIP and
 * contact on the first screen, then the injuries screen's required questions,
 * then the review. The original repro was a mobile white screen on reaching the
 * injuries screen, so every render also fails the test on a thrown error.
 */
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { ensureAppMessages } from '../i18n'
import en from '../i18n/locales/en-app.json'
import IntakeWizardQuick from './IntakeWizardQuick'
import { checkContactDuplicates, createAssessment } from '../lib/api-plaintiff'

/**
 * Labels are read from the dictionary the wizard renders from rather than
 * repeated as copy, so rewording an option does not fail a test about flow.
 */
const TREATMENT_ANSWER = en.intake.treatment_er

vi.mock('../lib/api-plaintiff', () => ({
  createAssessment: vi.fn(async () => 'a1'),
  // Requested when the claimant reaches the consent step. Rejecting is the
  // realistic offline case, and the wizard must show no figure rather than
  // computing one, so this also covers that path if a test walks that far.
  previewAssessmentValuation: vi.fn(async () => {
    throw new Error('offline')
  }),
  predict: vi.fn(async () => ({})),
  checkContactDuplicates: vi.fn(async () => ({ email: null, phone: null })),
  uploadEvidenceFile: vi.fn(async () => ({})),
  processEvidenceFile: vi.fn(async () => ({})),
  extractEvidenceData: vi.fn(async () => ({})),
  analyzeCaseWithChatGPT: vi.fn(async () => ({})),
  calculateSOL: vi.fn(async () => ({
    statuteOfLimitations: { years: 2 },
    expiresAt: '2028-08-06T00:00:00.000Z',
    daysRemaining: 730,
    status: 'ok',
  })),
  createIntakeLead: vi.fn(async () => ({ id: 'l1' })),
  updateIntakeLead: vi.fn(async () => ({})),
  getIntakeLead: vi.fn(async () => ({})),
  getEvidenceFiles: vi.fn(async () => []),
  lookupZipCounties: vi.fn(async (zip: string) => ({
    zip,
    state: 'CA',
    counties: [{ state: 'CA', county: 'Contra Costa' }],
  })),
}))
vi.mock('../lib/api', () => ({
  deleteEvidenceFile: vi.fn(async () => ({})),
  extractIncidentDetails: vi.fn(async () => ({})),
  getEvidenceNotes: vi.fn(async () => []),
}))
vi.mock('../lib/api-consent', () => ({
  createConsent: vi.fn(async () => ({})),
  fetchPublicConsentTemplate: vi.fn(async () => ({
    version: '1.1',
    documentId: 'hipaa-v1.1',
    plainLanguageSummary: '',
    content: '',
  })),
}))
vi.mock('../components/InlineEvidenceUpload', () => ({
  default: () => null,
}))

let container: HTMLDivElement
let root: Root | null = null
let uncaught: unknown[] = []

beforeEach(async () => {
  // The wizard's own strings ship separately from the rest of the dictionary and
  // are normally awaited by its route's lazy loader. Mounting the component
  // directly skips that, so without this its labels render as raw key paths.
  await ensureAppMessages()
  // jsdom does not implement scrolling; the wizard calls these on step change.
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  Element.prototype.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  window.history.replaceState(null, '', '/assess')
  localStorage.clear()
  vi.mocked(createAssessment).mockClear()
  vi.mocked(checkContactDuplicates).mockClear()
  uncaught = []
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  container.remove()
})

function ResultsStub() {
  const { assessmentId } = useParams()
  return <div data-testid="intake-results">{assessmentId}</div>
}

async function mount() {
  await act(async () => {
    root = createRoot(container, { onUncaughtError: (e) => uncaught.push(e) })
    root.render(
      <MemoryRouter initialEntries={['/assess']}>
        <Routes>
          <Route path="/assess" element={<IntakeWizardQuick />} />
          <Route path="/results/:assessmentId" element={<ResultsStub />} />
        </Routes>
      </MemoryRouter>
    )
  })
}

async function flush(ms = 50) {
  await act(async () => { await new Promise((r) => setTimeout(r, ms)) })
}

/**
 * Prefers an exact label, and only falls back to a substring when exactly one
 * button contains it.
 *
 * A plain substring search picked the wrong button here for a long time:
 * choosing a place of care reveals the care-timing options, one of which is
 * "Next day", and it sits above the footer in the DOM. So "Next" stopped
 * meaning the Next button the moment the step was half filled in, the wizard
 * never advanced, and the failure surfaced as step 3 not rendering.
 */
function buttonWithText(text: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll('button'))
  const label = (b: Element) => (b.textContent || '').trim()

  const exact = buttons.filter((b) => label(b) === text)
  if (exact.length > 0) return exact[0] as HTMLButtonElement

  const partial = buttons.filter((b) => label(b).includes(text))
  // Naming what was on screen: a step that renders different options than the
  // test expects and a step that fails to render at all both read as "not
  // found", and they need different fixes.
  const onScreen = buttons.map((b) => JSON.stringify(label(b))).join(', ')
  if (partial.length === 0) throw new Error(`No button labelled ${text}\nButtons on screen: ${onScreen}`)
  if (partial.length > 1) {
    throw new Error(
      `${partial.length} buttons contain ${text}, so the intended one is ambiguous: ` +
        `${partial.map((b) => JSON.stringify(label(b))).join(', ')}`,
    )
  }
  return partial[0] as HTMLButtonElement
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement
      ? window.HTMLSelectElement.prototype
      : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  setter.call(el, value)
}

async function change(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    setNativeValue(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function localIsoToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function within(id: string): HTMLElement {
  const el = document.getElementById(id)
  if (!el) throw new Error(`#${id} is not on screen`)
  return el
}

function buttonIn(id: string, text: string): HTMLButtonElement {
  const match = Array.from(within(id).querySelectorAll('button')).find((b) => (b.textContent || '').includes(text))
  if (!match) throw new Error(`No button containing ${text} in #${id}`)
  return match as HTMLButtonElement
}

function expectNoCrash() {
  expect(uncaught, `render crashed: ${uncaught.map((e) => (e as Error)?.stack ?? String(e)).join('\n')}`).toEqual([])
}

it('three screens: what happened -> injuries & costs -> review', async () => {
  await mount()
  await flush(100)

  // Screen 1 holds the incident type and the date, ZIP and contact together.
  expect(document.body.textContent).toContain(en.intake.stepHeading_whatHappened)
  expect(document.body.textContent).toContain(en.intake.approvedIntake_promise)
  expect(document.querySelector('[data-intake-frame] > [data-intake-actions]')).toBeTruthy()
  expect(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('33')
  expect(document.getElementById('incident-exact-date')).toBeTruthy()
  expect(document.getElementById('intake-state')).toBeTruthy()
  expect(document.getElementById('intake-county')).toBeTruthy()
  expect(document.getElementById('injuredParty-when')).toBeTruthy()
  expect(document.getElementById('contact-email')).toBeNull()
  await click(buttonWithText(en.intake.approvedContact_saveTitle))
  expect(document.getElementById('contact-email')).toBeTruthy()
  await assertPhonePrivacy()

  const categories = withinPanel('incident').querySelector('[data-intake-categories]')!
  const categoryTiles = Array.from(categories.querySelectorAll('button'))
  expect(categoryTiles).toHaveLength(11)
  await click(buttonWithText(en.intake.injuryType_toxic))
  const subtype = document.getElementById('intake-subtype')!
  expect(subtype.previousElementSibling).toBe(categories)
  expect(subtype.textContent).toContain(en.intake.subtype_prompt_toxic)
  expect(categories.querySelectorAll('button')).toHaveLength(11)
  expect(document.getElementById('incident-exact-date')).toBeTruthy()
  await click(buttonWithText(en.intake.subtype_toxic_mold_short))
  expect(buttonWithText(en.intake.subtype_toxic_mold_short).getAttribute('aria-pressed')).toBe('true')

  await click(buttonWithText('Animal bite / attack'))
  expect(document.getElementById('intake-subtype')?.textContent).not.toContain(en.intake.subtype_prompt_toxic)
  expect(document.getElementById('intake-subtype')?.querySelector('[aria-pressed=true]')).toBeNull()
  await click(buttonWithText('Dog bite'))
  // The chosen subtype remains editable, and must not hide the rest of Screen 1.
  expect(buttonWithText('Dog bite').getAttribute('aria-pressed')).toBe('true')
  expect(document.body.textContent).toContain(en.intake.stepHeading_whatHappened)
  expect(document.body.textContent).not.toContain(en.intake.stepHeading_injuriesCosts)

  // Next with only the type answered stays put and names what is missing.
  await click(buttonWithText('Next'))
  await flush(100)
  expect(document.body.textContent).toContain(en.intake.error_enterDate)
  // Contact is optional on this screen; the results page asks for it if skipped.
  expect(document.body.textContent).not.toContain(en.intake.contact_required)

  await change(document.getElementById('incident-exact-date') as HTMLInputElement, localIsoToday())
  const month = localIsoToday().slice(0, 7)
  const monthInput = () => document.getElementById('incident-approximate-month') as HTMLSelectElement
  const yearInput = () => document.getElementById('incident-approximate-year') as HTMLSelectElement
  const approximateMode = buttonWithText(en.intake.approvedIncident_monthYearOnly)
  await click(approximateMode)
  expect(approximateMode.getAttribute('aria-pressed')).toBe('true')
  expect(monthInput().value).toBe(month.slice(5, 7))
  expect(yearInput().value).toBe(month.slice(0, 4))
  await click(buttonWithText(en.intake.approvedIncident_exactDate))
  expect((document.getElementById('incident-exact-date') as HTMLInputElement).value).toBe('')
  await click(approximateMode)
  await change(monthInput(), month.slice(5, 7))
  expect(yearInput().value).toBe('')
  await click(buttonWithText('Next'))
  expect(document.body.textContent).toContain(en.intake.error_enterDate)
  expect(monthInput().value).toBe(month.slice(5, 7))
  await change(yearInput(), month.slice(0, 4))
  await change(document.getElementById('intake-zip') as HTMLInputElement, '94520')
  await flush(50)
  expect((document.getElementById('intake-state') as HTMLSelectElement).value).toBe('CA')
  expect((document.getElementById('intake-county') as HTMLSelectElement).value).toBe('Contra Costa')
  await change(document.getElementById('contact-email') as HTMLInputElement, 'repro@example.com')
  await change(document.getElementById('contact-phone') as HTMLInputElement, '4155550123')
  await flush(50)

  // The story is optional and collapsed until asked for.
  expect(document.querySelector('textarea')).toBeNull()
  await click(buttonWithText(en.intake.optional_story_title))
  const narrative = document.querySelector('textarea') as HTMLTextAreaElement
  expect(narrative, 'narrative textarea not found').toBeTruthy()
  await change(narrative, 'Random description text for the dog attack repro.')

  await click(buttonWithText('Next'))
  await flush(500)
  expectNoCrash()

  // Screen 2: severity, treatment, medical bills, fault and lawyer are required; the rest is collapsed.
  expect(document.body.textContent).toContain(en.intake.stepHeading_injuriesCosts)
  expect(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('67')
  expect(buttonWithText(en.intake.approvedImpact_medical).getAttribute('aria-expanded')).toBe('false')
  expect(buttonWithText(en.intake.approvedImpact_costs).getAttribute('aria-expanded')).toBe('false')
  expect(document.getElementById('intake-medical-bills')).toBeTruthy()
  expect(document.body.textContent).not.toContain(en.intake.financial_outOfPocket)

  await click(buttonWithText(en.intake.cta_continueReview))
  await flush(100)
  expect(document.body.textContent).toContain(en.intake.treatment_required)
  expect(document.body.textContent).toContain(en.intake.financial_billsRequired)
  expect(document.body.textContent).toContain(en.intake.legal_faultRequired)
  expect(document.body.textContent).toContain(en.intake.legal_attorneyRequired)
  // Every unanswered required question's tag turns red...
  const requiredTag = (id: string) =>
    Array.from(within(id).querySelectorAll('span')).find((s) => s.textContent === en.intake.required_tag)!
  for (const id of ['intake-treatment', 'intake-medical-bills', 'intake-fault', 'intake-attorney-status']) {
    expect(requiredTag(id).className).toContain('text-red-600')
  }

  await click(within('intake-severity').querySelector('button')!)
  await click(buttonIn('intake-treatment', TREATMENT_ANSWER))
  // "Not sure" is a valid answer; the server estimates bills from severity.
  await click(buttonIn('intake-medical-bills', en.intake.optionNotSure))
  await click(buttonIn('intake-fault', en.intake.optionNotSure))
  await click(buttonIn('intake-attorney-status', en.intake.optionNo))
  await flush(20)
  // ...and goes back to gray once answered.
  expect(requiredTag('intake-fault').className).not.toContain('text-red-600')

  // Opening the optional group shows the money questions without making them required.
  await click(buttonWithText(en.intake.approvedImpact_costs))
  expect(document.body.textContent).toContain(en.intake.financial_outOfPocket)
  expect(buttonWithText(en.intake.approvedImpact_medical).getAttribute('aria-expanded')).toBe('false')
  // The case-specific group carries questions for dog bites, not other types.
  await click(buttonWithText(en.intake.incidentDetails_title))
  expect(document.body.textContent).toContain(en.intake.dog_priorAggressionQuestion)
  expect(document.body.textContent).not.toContain(en.intake.vehicle_crashQuestion)
  const aggressionHeading = Array.from(withinPanel('impact').querySelectorAll('h3'))
    .find(heading => heading.textContent === en.intake.dog_priorAggressionQuestion)
  const aggressionYes = aggressionHeading?.parentElement?.nextElementSibling?.querySelector('button')
  expect(aggressionYes).toBeTruthy()
  if (!aggressionYes) throw new Error('Dog bite history options were not rendered')
  await click(aggressionYes)
  expect(aggressionYes.getAttribute('aria-pressed')).toBe('true')

  await click(buttonWithText(en.intake.cta_continueReview))
  await flush(500)
  expectNoCrash()

  // Screen 3: the review, with the report button.
  expect(document.body.textContent).toContain(en.intake.stepHeading_review)
  expect(document.body.textContent).toContain(en.intake.cta_generateReport)
  expect(document.body.textContent).toContain(en.intake.step + ' 3 ' + en.intake.of + ' 3')
  expect(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('100')
  expect(withinPanel('review').textContent).toContain(`${month} · ${en.intake.approvedIncident_approximateDate}`)
  await assertPhonePrivacy()
  const phone = document.getElementById('contact-phone') as HTMLInputElement
  expect(phone.value.replace(/\D/g, '')).toBe('4155550123')
  const checks = Array.from(withinPanel('review').querySelectorAll('input[type=checkbox]')) as HTMLInputElement[]
  expect(checks).toHaveLength(3)
  await click(checks[0])
  expect(checks[1].checked).toBe(false)
  await click(checks[1])
  await click(checks[2])
  await change(phone, '415')
  await click(buttonWithText(en.intake.cta_generateReport))
  expect(createAssessment).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(en.intake.contact_phoneError)
  await change(phone, '4155550124')
  await click(buttonWithText(en.intake.cta_generateReport))
  await flush(1600)
  expect(checkContactDuplicates).toHaveBeenLastCalledWith({ email: 'repro@example.com', phone: phone.value })
  expect(createAssessment).toHaveBeenCalledTimes(1)
  expect(vi.mocked(createAssessment).mock.calls[0][0]).toMatchObject({
    consents: { tos: true, privacy: true, ml_use: true },
    intakeData: {
      incidentSubtype: 'dog_bite_attack',
      contact: { email: 'repro@example.com', phone: '(415) 555-0124' },
      incidentDateApproximate: true,
    },
  })
  expect(document.querySelector('[data-testid=intake-results]')?.textContent).toBe('a1')
}, 20000)

function withinPanel(name: string) {
  const panel = document.querySelector(`[data-intake-panel="${name}"]`)
  expect(panel).toBeTruthy()
  return panel!
}

async function assertPhonePrivacy() {
  const phone = document.getElementById('contact-phone') as HTMLInputElement
  const disclosure = document.getElementById(phone.getAttribute('aria-describedby')!)!
  const trigger = phone.labels![0].nextElementSibling!.querySelector('button')!
  const tip = document.getElementById(trigger.getAttribute('aria-controls')!)!
  expect(trigger.getAttribute('aria-label')).toBe(en.intake.approvedContact_privacyDetails)
  expect(disclosure.textContent).toContain(en.intake.contact_smsConsent)
  expect(Array.from(disclosure.querySelectorAll('a')).map(link => link.getAttribute('href'))).toEqual(['/terms-of-service', '/privacy-policy'])
  expect(tip.hidden).toBe(true)
  await click(trigger)
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toContain(en.intake.badge_private)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(tip.hidden).toBe(true)
}

it('resumes an old draft saved on a retired step onto the screen that now asks it', async () => {
  localStorage.setItem('intake_quick_draft_v2', JSON.stringify({
    formData: { injuryType: 'vehicle' },
    currentStep: 'financial_impact',
    furthestReachedStepIndex: 3,
  }))
  await mount()
  await flush(100)
  expectNoCrash()
  expect(document.body.textContent).toContain(en.intake.stepHeading_injuriesCosts)
}, 20000)

it('restores a saved approximate incident date without asking for an exact day', async () => {
  localStorage.setItem('intake_quick_draft_v2', JSON.stringify({
    formData: { injuryType: 'vehicle', incidentDatePreset: 'month_year', incidentDate: '2021-06-15' },
    currentStep: 'injury_type',
  }))
  await mount()
  await flush(100)
  expectNoCrash()
  expect(buttonWithText(en.intake.approvedIncident_monthYearOnly).getAttribute('aria-pressed')).toBe('true')
  expect((document.getElementById('incident-approximate-month') as HTMLSelectElement).value).toBe('06')
  expect((document.getElementById('incident-approximate-year') as HTMLSelectElement).value).toBe('2021')
  expect(document.getElementById('incident-exact-date')).toBeNull()
}, 20000)
