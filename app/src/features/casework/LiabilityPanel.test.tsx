import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

const getLeadLiability = vi.fn()
vi.mock('../../lib/api', () => ({
  getLeadLiability: (...a: unknown[]) => getLeadLiability(...a),
  updateLeadLiability: vi.fn(),
}))
vi.mock('./LiabilityLists', () => ({ DefendantList: () => null, EvidenceList: () => null }))
vi.mock('./DocumentFindingsPanel', () => ({ default: () => null }))

let onCaseChanged: (() => void) | null = null
vi.mock('../../lib/realtime', () => ({
  useCaseChanged: (_leadId: string, cb: () => void) => {
    onCaseChanged = cb
  },
}))

import LiabilityPanel from './LiabilityPanel'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const record = (over: Record<string, unknown> = {}) => ({
  liability: {
    id: 'lr-1',
    faultTheory: 'Rear-end collision at a red light',
    faultPosture: 'clear',
    defendantFaultPct: 100,
    comparativeNegPct: 0,
    policeReportStatus: 'none',
    policeReportNumber: null,
    citationIssuedTo: null,
    hasWitnesses: false,
    witnessCount: 0,
    hasPhotos: false,
    hasVideo: false,
    defendantName: null,
    defendantInsurer: null,
    strengthOverride: null,
    notes: null,
    strength: 67,
    strengthBasis: [],
    updatedAt: null,
    ...over,
  },
  defendants: [],
  evidence: [],
  policies: [],
  documents: [],
})

let container: HTMLDivElement
let root: Root | null = null

beforeEach(() => {
  vi.clearAllMocks()
  onCaseChanged = null
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  container.remove()
})

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const textarea = (placeholderStart: string) =>
  [...container.querySelectorAll('textarea')].find((t) => t.placeholder.startsWith(placeholderStart))!

function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function mount() {
  root = createRoot(container)
  act(() => root!.render(<LiabilityPanel leadId="lead-1" />))
  await flush()
}

describe('LiabilityPanel', () => {
  it('shows a save made in another tab without a reload', async () => {
    getLeadLiability.mockResolvedValueOnce(record())
    await mount()
    expect(textarea('Open questions').value).toBe('')

    getLeadLiability.mockResolvedValueOnce(record({ notes: 'Witness statement requested' }))
    await act(async () => onCaseChanged!())
    await flush()

    expect(textarea('Open questions').value).toBe('Witness statement requested')
  })

  it('keeps unsaved edits here while taking the other fields from the server', async () => {
    getLeadLiability.mockResolvedValueOnce(record())
    await mount()
    type(textarea('Open questions'), 'My draft note')

    getLeadLiability.mockResolvedValueOnce(record({ faultTheory: 'Updated by a teammate' }))
    await act(async () => onCaseChanged!())
    await flush()

    expect(textarea('Open questions').value).toBe('My draft note')
    expect(textarea('e.g. Defendant').value).toBe('Updated by a teammate')
  })
})
