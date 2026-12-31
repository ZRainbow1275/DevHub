import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tabGroupSchema, tabSessionSchema, type TabGroup, type TabSession } from '@shared/schemas/tab-session'
import { useTabSessionStore } from './tabSessionStore'

// source: 0602/05-spec §9 — REAL fixtures (no fabricated stand-ins): every TabSession is produced by the
// authoritative tabSessionSchema so the store round-trips the same shape the main process persists. The
// bridge is a real in-memory implementation of window.devhub.r8.tab (NOT a mock of business logic): it
// stores/returns sessions exactly as the main-process store would, so hydrate + optimistic write-through
// + reconcile-on-failure exercise the real store code paths.

let seq = 0
function makeSession(overrides: Partial<TabSession> = {}): TabSession {
  seq += 1
  const id = overrides.id ?? `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`
  return tabSessionSchema.parse({
    id,
    label: overrides.label ?? `Claude · proj-${seq}`,
    toolType: overrides.toolType ?? 'claude-code',
    cwd: overrides.cwd ?? `C:/work/proj-${seq}`,
    terminalKind: overrides.terminalKind ?? 'wt',
    status: overrides.status ?? 'saved',
    sortIndex: overrides.sortIndex ?? seq - 1,
    stableKey: overrides.stableKey ?? `stable-${seq}`,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  })
}

function makeGroup(tabIds: string[], overrides: Partial<TabGroup> = {}): TabGroup {
  return tabGroupSchema.parse({
    id: overrides.id ?? `10000000-0000-4000-8000-${String(seq + 1).padStart(12, '0')}`,
    name: overrides.name ?? 'Release checks',
    tabIds,
    sortIndex: overrides.sortIndex ?? 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  })
}

// A real in-memory backing store + the bridge surface the store talks to.
function makeBridge(initial: TabSession[] = [], initialGroups: TabGroup[] = []) {
  const backing = new Map<string, TabSession>(initial.map(session => [session.id, session]))
  const groupBacking = new Map<string, TabGroup>(initialGroups.map(group => [group.id, group]))
  return {
    failUpsert: false,
    failReorder: false,
    list: vi.fn(async () => [...backing.values()].sort((a, b) => a.sortIndex - b.sortIndex)),
    get: vi.fn(async (id: string) => backing.get(id) ?? null),
    upsert: vi.fn(async function (this: ReturnType<typeof makeBridge>, session: TabSession) {
      if (this.failUpsert) throw new Error('E_PERSIST:upsert failed')
      const saved = tabSessionSchema.parse({ ...session, updatedAt: 1_700_000_001_000 })
      backing.set(saved.id, saved)
      return saved
    }),
    delete: vi.fn(async (id: string) => ({ deleted: backing.delete(id) })),
    reorder: vi.fn(async function (this: ReturnType<typeof makeBridge>, order: Array<{ id: string; sortIndex: number }>) {
      if (this.failReorder) throw new Error('E_PERSIST:reorder failed')
      for (const entry of order) {
        const existing = backing.get(entry.id)
        if (existing) backing.set(entry.id, { ...existing, sortIndex: entry.sortIndex })
      }
      return [...backing.values()].sort((a, b) => a.sortIndex - b.sortIndex)
    }),
    groupList: vi.fn(async () => [...groupBacking.values()].sort((a, b) => a.sortIndex - b.sortIndex)),
    groupUpsert: vi.fn(async (group: TabGroup) => {
      const saved = tabGroupSchema.parse({ ...group, updatedAt: 1_700_000_001_000 })
      const selected = new Set(saved.tabIds)
      for (const [id, existing] of groupBacking.entries()) {
        if (id === saved.id) continue
        groupBacking.set(id, { ...existing, tabIds: existing.tabIds.filter(tabId => !selected.has(tabId)) })
      }
      for (const [id, session] of backing.entries()) {
        backing.set(id, {
          ...session,
          groupId: selected.has(id) ? saved.id : session.groupId === saved.id ? undefined : session.groupId
        })
      }
      groupBacking.set(saved.id, saved)
      return saved
    }),
    groupDelete: vi.fn(async (id: string) => {
      const deleted = groupBacking.delete(id)
      for (const [sessionId, session] of backing.entries()) {
        if (session.groupId === id) backing.set(sessionId, { ...session, groupId: undefined })
      }
      return { deleted }
    }),
    captureCurrent: vi.fn(),
    relaunch: vi.fn(),
    batchEstimate: vi.fn(),
    batchRelaunch: vi.fn(),
    listRecoverable: vi.fn(async () => ({ dirty: false, sessions: [] })),
    onBatchProgress: vi.fn(() => () => undefined),
    _backing: backing,
    _groupBacking: groupBacking
  }
}

type Bridge = ReturnType<typeof makeBridge>

function installBridge(bridge: Bridge | undefined) {
  ;(globalThis as unknown as { window: { devhub?: { r8?: { tab?: unknown } } } }).window = {
    devhub: bridge ? { r8: { tab: bridge } } : undefined
  }
}

function resetStore() {
  useTabSessionStore.setState({ sessions: [], groups: [], hydrated: false, error: null })
}

describe('tabSessionStore (05-spec §5.2 — drawerStore-style hydrate + write-through)', () => {
  beforeEach(() => {
    seq = 0
    resetStore()
  })
  afterEach(() => {
    installBridge(undefined)
  })

  it('hydrate() fills memory from window.devhub.r8.tab.list() on startup, sorted by sortIndex', async () => {
    const a = makeSession({ sortIndex: 2 })
    const b = makeSession({ sortIndex: 0 })
    const c = makeSession({ sortIndex: 1 })
    installBridge(makeBridge([a, b, c]))

    await useTabSessionStore.getState().hydrate()

    const state = useTabSessionStore.getState()
    expect(state.hydrated).toBe(true)
    expect(state.error).toBeNull()
    expect(state.sessions.map(session => session.id)).toEqual([b.id, c.id, a.id])
  })

  it('hydrate() degrades gracefully when the bridge is absent (no crash, hydrated=true)', async () => {
    installBridge(undefined)
    await useTabSessionStore.getState().hydrate()
    expect(useTabSessionStore.getState().hydrated).toBe(true)
    expect(useTabSessionStore.getState().sessions).toEqual([])
  })

  it('upsert() is optimistic then reconciles from the authoritative main-process response', async () => {
    const bridge = makeBridge()
    installBridge(bridge)
    const session = makeSession()

    const promise = useTabSessionStore.getState().upsert(session)
    // optimistic: the session is in memory before the bridge resolves.
    expect(useTabSessionStore.getState().sessions.map(s => s.id)).toContain(session.id)

    const saved = await promise
    expect(saved?.updatedAt).toBe(1_700_000_001_000) // reconciled stamp from the bridge
    expect(useTabSessionStore.getState().sessions.find(s => s.id === session.id)?.updatedAt).toBe(1_700_000_001_000)
    expect(bridge.upsert).toHaveBeenCalledTimes(1)
  })

  it('upsert() reconciles-on-failure by rolling back to the pre-mutation snapshot + surfacing error', async () => {
    const existing = makeSession()
    const bridge = makeBridge([existing])
    installBridge(bridge)
    await useTabSessionStore.getState().hydrate()
    bridge.failUpsert = true

    const newSession = makeSession()
    const result = await useTabSessionStore.getState().upsert(newSession)

    expect(result).toBeNull()
    // rolled back: the failed optimistic insert is gone, the prior session remains.
    expect(useTabSessionStore.getState().sessions.map(s => s.id)).toEqual([existing.id])
    expect(useTabSessionStore.getState().error).toContain('upsert failed')
  })

  it('remove() optimistically drops the row and confirms via the bridge', async () => {
    const a = makeSession()
    const b = makeSession()
    const bridge = makeBridge([a, b])
    installBridge(bridge)
    await useTabSessionStore.getState().hydrate()

    const ok = await useTabSessionStore.getState().remove(a.id)
    expect(ok).toBe(true)
    expect(useTabSessionStore.getState().sessions.map(s => s.id)).toEqual([b.id])
    expect(bridge.delete).toHaveBeenCalledWith(a.id)
  })

  it('reorder() writes new sortIndex through the bridge and reconciles the returned order', async () => {
    const a = makeSession({ sortIndex: 0 })
    const b = makeSession({ sortIndex: 1 })
    const bridge = makeBridge([a, b])
    installBridge(bridge)
    await useTabSessionStore.getState().hydrate()

    const ok = await useTabSessionStore.getState().reorder([
      { id: a.id, sortIndex: 1 },
      { id: b.id, sortIndex: 0 }
    ])
    expect(ok).toBe(true)
    expect(useTabSessionStore.getState().sessions.map(s => s.id)).toEqual([b.id, a.id])
  })

  it('reorder() rolls back on failure', async () => {
    const a = makeSession({ sortIndex: 0 })
    const b = makeSession({ sortIndex: 1 })
    const bridge = makeBridge([a, b])
    installBridge(bridge)
    await useTabSessionStore.getState().hydrate()
    bridge.failReorder = true

    const ok = await useTabSessionStore.getState().reorder([
      { id: a.id, sortIndex: 1 },
      { id: b.id, sortIndex: 0 }
    ])
    expect(ok).toBe(false)
    expect(useTabSessionStore.getState().sessions.map(s => s.id)).toEqual([a.id, b.id])
    expect(useTabSessionStore.getState().error).toContain('reorder failed')
  })

  it('hydrates saved worksets together with their sessions', async () => {
    const session = makeSession()
    const group = makeGroup([session.id], { id: '10000000-0000-4000-8000-000000000001' })
    installBridge(makeBridge([{ ...session, groupId: group.id }], [group]))

    await useTabSessionStore.getState().hydrate()

    expect(useTabSessionStore.getState().groups).toEqual([group])
    expect(useTabSessionStore.getState().sessions[0]?.groupId).toBe(group.id)
  })

  it('upsertGroup reconciles cross-group membership from the authoritative bridge', async () => {
    const a = makeSession({ id: '20000000-0000-4000-8000-000000000001' })
    const b = makeSession({ id: '20000000-0000-4000-8000-000000000002' })
    const first = makeGroup([a.id], { id: '30000000-0000-4000-8000-000000000001', name: 'First' })
    const second = makeGroup([b.id], { id: '30000000-0000-4000-8000-000000000002', name: 'Second', sortIndex: 1 })
    installBridge(makeBridge([{ ...a, groupId: first.id }, { ...b, groupId: second.id }], [first, second]))
    await useTabSessionStore.getState().hydrate()

    const saved = await useTabSessionStore.getState().upsertGroup({ ...second, tabIds: [a.id, b.id] })

    expect(saved?.id).toBe(second.id)
    expect(useTabSessionStore.getState().groups.find(group => group.id === first.id)?.tabIds).toEqual([])
    expect(useTabSessionStore.getState().sessions.map(session => session.groupId)).toEqual([second.id, second.id])
  })

  it('removeGroup keeps session records while clearing their group membership', async () => {
    const session = makeSession({ id: '40000000-0000-4000-8000-000000000001' })
    const group = makeGroup([session.id], { id: '50000000-0000-4000-8000-000000000001' })
    installBridge(makeBridge([{ ...session, groupId: group.id }], [group]))
    await useTabSessionStore.getState().hydrate()

    expect(await useTabSessionStore.getState().removeGroup(group.id)).toBe(true)
    expect(useTabSessionStore.getState().groups).toEqual([])
    expect(useTabSessionStore.getState().sessions).toHaveLength(1)
    expect(useTabSessionStore.getState().sessions[0]?.groupId).toBeUndefined()
  })
})
