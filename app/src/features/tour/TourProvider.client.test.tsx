import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/http', () => ({
  default: {
    get: vi.fn(async () => ({ data: { tours: [] } })),
    put: vi.fn(async () => ({ data: {} })),
  },
}))
vi.mock('../../lib/api', () => ({ getAttorneyDashboard: vi.fn(async () => ({})) }))
vi.mock('../../hooks/useFirmAccess', () => ({ useFirmAccess: () => ({ access: null }) }))
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars && 'current' in vars ? `${vars.current} of ${vars.total}` : key,
  }),
}))

import { TourProvider, useTours } from './TourProvider'

/** The claimant dashboard's tabs, as Dashboard.tsx shows them before and after an attorney accepts. */
function FakeDashboard({ matched }: { matched: boolean }) {
  const { search } = useLocation()
  const tabs = matched
    ? ['dashboard', 'tasks', 'documents', 'value', 'journal', 'cases']
    : ['dashboard', 'documents', 'profile']
  const { startTour } = useTours()
  return (
    <div>
      <div data-tour="client-progress">progress {search}</div>
      {matched ? <div data-tour="client-attorney">attorney</div> : null}
      <div data-tour="client-tabs">
        {tabs.map((id) => (
          <button key={id} data-tour={`client-tab-${id}`}>
            {id}
          </button>
        ))}
      </div>
      <button data-tour="client-tour-button" onClick={() => void startTour('client_portal')}>
        take tour
      </button>
    </div>
  )
}

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root | null = null

function renderPortal(matched = false) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <TourProvider scope="client" offer={false}>
          <Routes>
            <Route path="/dashboard" element={<FakeDashboard matched={matched} />} />
            <Route path="/messaging" element={<div data-tour="client-messages">messages</div>} />
          </Routes>
        </TourProvider>
      </MemoryRouter>,
    )
  })
}

async function waitFor(check: () => void, { timeout = 5000 } = {}) {
  const start = Date.now()
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (Date.now() - start > timeout) throw error
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25))
      })
    }
  }
}

const progressText = () => document.querySelector('.driver-popover-progress-text')?.textContent ?? ''
const titleText = () => document.querySelector('.driver-popover-title')?.textContent ?? ''
const click = (el: Element | null) => {
  act(() => {
    ;(el as HTMLElement).click()
  })
}

beforeAll(() => {
  // jsdom has no layout; the provider only highlights elements with client rects.
  Element.prototype.getClientRects = function () {
    return [{ width: 10, height: 10 }] as unknown as DOMRectList
  }
})
beforeEach(() => sessionStorage.clear())
afterEach(() => {
  act(() => root?.unmount())
  root = null
  container?.remove()
  document.querySelectorAll('.driver-popover, .driver-overlay, .driver-active-element').forEach((n) => n.remove())
})

const stepName = () => titleText().replace('clientTour.client_portal.', '').replace('.title', '')
const current = () => `${stepName()} ${progressText()}`

async function startTour() {
  click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'take tour')!)
  await waitFor(() => expect(stepName()).toBe('welcome'))
}

async function move(button: 'next' | 'prev') {
  const before = current()
  click(document.querySelector(`.driver-popover-${button}-btn`))
  await waitFor(() => expect(stepName() !== '' && current() !== before).toBe(true), { timeout: 8000 })
  return current()
}

describe('client portal tour', () => {
  it('before an attorney accepts, counts only the steps the claimant sees, and Back walks them in reverse', async () => {
    renderPortal(false)
    await startTour()
    const forward = [current()]
    for (let i = 0; i < 4; i++) forward.push(await move('next'))
    expect(forward).toEqual(['welcome 1 of 5', 'tabs 2 of 5', 'documents 3 of 5', 'messages 4 of 5', 'help 5 of 5'])

    const back = []
    for (let i = 0; i < 4; i++) back.push(await move('prev'))
    expect(back).toEqual(['messages 4 of 5', 'documents 3 of 5', 'tabs 2 of 5', 'welcome 1 of 5'])
  }, 60_000)

  it('once an attorney accepts, includes the attorney card and the case tabs', async () => {
    renderPortal(true)
    await startTour()
    const seen = [current()]
    for (let i = 0; i < 9; i++) seen.push(await move('next'))
    expect(seen).toEqual([
      'welcome 1 of 10',
      'attorney 2 of 10',
      'tabs 3 of 10',
      'tasks 4 of 10',
      'documents 5 of 10',
      'value 6 of 10',
      'journal 7 of 10',
      'cases 8 of 10',
      'messages 9 of 10',
      'help 10 of 10',
    ])
  }, 60_000)

  it('Back still steps over a skipped step after the page reloads mid-tour', async () => {
    // Saved before a reload: "attorney" was skipped on the way forward (no card on screen).
    sessionStorage.setItem(
      'cciq.tour.run',
      JSON.stringify({
        tourId: 'client_portal',
        stepIds: ['welcome', 'attorney', 'tabs', 'documents'],
        index: 2,
        leadId: null,
        direction: 1,
        skipped: [1],
      }),
    )
    renderPortal(false)
    await waitFor(() => expect(stepName()).toBe('tabs'))
    expect(await move('prev')).toBe('welcome 1 of 4')
  }, 30_000)
})
