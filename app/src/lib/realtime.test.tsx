import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const realtimeSource = readFileSync(join(__dirname, 'realtime.ts'), 'utf8')

/** A socket.io client stand-in: one per io() call, like one per browser tab. */
type FakeSocket = {
  connected: boolean
  handlers: Map<string, Set<(...a: any[]) => void>>
  on: (e: string, h: (...a: any[]) => void) => void
  off: (e: string, h: (...a: any[]) => void) => void
  disconnect: () => void
  fire: (e: string, payload?: unknown) => void
}
const sockets: FakeSocket[] = []
vi.mock('socket.io-client', () => ({
  io: () => {
    const s: FakeSocket = {
      connected: false,
      handlers: new Map(),
      on(e, h) {
        if (!this.handlers.has(e)) this.handlers.set(e, new Set())
        this.handlers.get(e)!.add(h)
      },
      off(e, h) {
        this.handlers.get(e)?.delete(h)
      },
      disconnect() {
        this.connected = false
      },
      fire(e, payload) {
        if (e === 'connect') this.connected = true
        if (e === 'disconnect') this.connected = false
        for (const h of [...(this.handlers.get(e) || [])]) h(payload)
      },
    }
    sockets.push(s)
    return s
  },
}))
vi.mock('./runtimeEnv', () => ({ getApiOrigin: () => 'http://api.test' }))

const TOKEN = 'a.b.c'

async function loadTab() {
  vi.resetModules()
  return import('./realtime')
}

function mount(node: React.ReactElement): Root {
  const el = document.createElement('div')
  const root = createRoot(el)
  act(() => root.render(node))
  return root
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))

beforeEach(() => {
  sockets.length = 0
  localStorage.setItem('auth_token', TOKEN)
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('realtime task updates', { timeout: 30_000 }, () => {
  it('a missed event is recovered on reconnect, once, without polling', async () => {
    const rt = await loadTab()
    const onEvent = vi.fn()
    const onReconnect = vi.fn()
    function Tasks() {
      rt.useRealtimeEvent('tasks:updated', onEvent, onReconnect)
      return null
    }
    const root = mount(<Tasks />)
    const s = sockets[0]

    s.fire('connect') // the first connect is not a reconnect
    expect(onReconnect).not.toHaveBeenCalled()

    // Drop; an update happens while offline (never delivered); then reconnect.
    s.fire('disconnect')
    s.fire('connect')
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(onEvent).not.toHaveBeenCalled()

    s.fire('tasks:updated', { assessmentId: 'a1', leadId: 'lead-1' })
    expect(onEvent).toHaveBeenCalledWith({ assessmentId: 'a1', leadId: 'lead-1' })
    // Recovery is event-driven: the realtime layer has no timers of its own.
    expect(realtimeSource).not.toMatch(/setInterval|setTimeout/)
    act(() => root.unmount())
    // Unsubscribed on unmount: no leaks across case switches.
    s.fire('tasks:updated', { assessmentId: 'a1', leadId: 'lead-1' })
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('independent tabs have independent sockets; one dropping does not touch the other', async () => {
    const tab1 = await loadTab()
    const r1 = vi.fn()
    function A() {
      tab1.useRealtimeEvent('tasks:updated', () => undefined, r1)
      return null
    }
    mount(<A />)
    const tab2 = await loadTab()
    const r2 = vi.fn()
    function B() {
      tab2.useRealtimeEvent('tasks:updated', () => undefined, r2)
      return null
    }
    mount(<B />)
    expect(sockets).toHaveLength(2)
    sockets.forEach((s) => s.fire('connect'))
    sockets[0].fire('disconnect')
    sockets[0].fire('connect')
    expect(r1).toHaveBeenCalledTimes(1)
    expect(r2).not.toHaveBeenCalled()
  })

  it('switching cases ignores the previous case and refetches the new one after a drop', async () => {
    const rt = await loadTab()
    const refetch = vi.fn(async (_leadId: string) => undefined)
    let setLead: (id: string) => void = () => undefined
    function Workspace() {
      const [lead, set] = useState('lead-1')
      setLead = set
      rt.useCaseChanged(lead, () => refetch(lead), { cooldownMs: 0 })
      return null
    }
    mount(<Workspace />)
    const s = sockets[0]
    s.fire('connect')
    act(() => setLead('lead-2'))
    s.fire('case:changed', { assessmentId: 'a1', leadId: 'lead-1', kinds: ['CaseTask'] })
    await flush()
    expect(refetch).not.toHaveBeenCalled()
    s.fire('case:changed', { assessmentId: 'a2', leadId: 'lead-2', kinds: ['CaseTask'] })
    await flush()
    expect(refetch).toHaveBeenLastCalledWith('lead-2')
    refetch.mockClear()
    s.fire('disconnect')
    s.fire('connect')
    await flush()
    expect(refetch).toHaveBeenCalledWith('lead-2')
  })

  it('a burst of simultaneous updates becomes one refetch plus at most one more', async () => {
    const { createEchoSafeRefetch } = await import('./echoSafeRefetch')
    let calls = 0
    let release: () => void = () => undefined
    const run = createEchoSafeRefetch(
      () =>
        new Promise<void>((r) => {
          calls += 1
          release = r
        }),
      0,
    )
    for (let i = 0; i < 20; i++) void run()
    release()
    await new Promise((r) => setTimeout(r, 10))
    release()
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toBeLessThanOrEqual(2)
  })
})
