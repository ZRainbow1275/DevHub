import { create } from 'zustand'
import type {
  TabSession,
  TabGroup,
  TabBatchEstimate,
  TabBatchRelaunchRequest,
  TabBatchRelaunchResult,
  TabRecoverableResponse,
  TabCaptureCurrentRequest
} from '@shared/schemas/tab-session'

// source: 0602/05-spec §5.2 — F4 Tab persistence renderer store. COPIES the drawerStore contract:
// hydrate() pulls window.devhub.r8.tab.list() into memory on startup; every mutation is OPTIMISTIC and
// write-through via the bridge (upsert/delete/reorder), reconciling from the authoritative main-process
// response (or rolling back) on failure. NO localStorage / NO zustand persist — all state round-trips
// through the main process (research/06 §5: every renderer store hydrates from main, never the browser).

interface TabSessionStore {
  sessions: TabSession[]
  groups: TabGroup[]
  hydrated: boolean
  error: string | null
  hydrate: () => Promise<void>
  upsert: (session: TabSession) => Promise<TabSession | null>
  remove: (id: string) => Promise<boolean>
  reorder: (order: Array<{ id: string; sortIndex: number }>) => Promise<boolean>
  captureCurrent: (input: TabCaptureCurrentRequest) => Promise<TabSession | null>
  estimate: (request: TabBatchRelaunchRequest) => Promise<TabBatchEstimate | null>
  batchRelaunch: (request: TabBatchRelaunchRequest) => Promise<TabBatchRelaunchResult | null>
  relaunchOne: (id: string, confirmedBy: string, reattachIfRunning?: boolean) => Promise<TabBatchRelaunchResult | null>
  listRecoverable: () => Promise<TabRecoverableResponse | null>
  recover: (request: TabBatchRelaunchRequest) => Promise<TabBatchRelaunchResult | null>
  upsertGroup: (group: TabGroup) => Promise<TabGroup | null>
  removeGroup: (id: string) => Promise<boolean>
}

function getBridge() {
  // tab bridge is a DIRECT sibling under window.devhub.r8.* (NOT nested under r8.r8).
  return typeof window === 'undefined' ? undefined : window.devhub?.r8?.tab
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Keep the in-memory list deterministically ordered by sortIndex (matches the main-process listSessions
// sort) so the optimistic snapshot and the reconciled snapshot agree on row order.
function sortBySortIndex(sessions: TabSession[]): TabSession[] {
  return [...sessions].sort((left, right) => left.sortIndex - right.sortIndex)
}

function sortGroups(groups: TabGroup[]): TabGroup[] {
  return [...groups].sort((left, right) => left.sortIndex - right.sortIndex)
}

export const useTabSessionStore = create<TabSessionStore>((set, get) => ({
  sessions: [],
  groups: [],
  hydrated: false,
  error: null,

  hydrate: async () => {
    const bridge = getBridge()
    if (!bridge?.list) {
      set({ hydrated: true, error: null })
      return
    }
    try {
      const [sessions, groups] = await Promise.all([
        bridge.list(),
        bridge.groupList ? bridge.groupList() : Promise.resolve([])
      ])
      set({
        sessions: sortBySortIndex(sessions),
        groups: sortGroups(groups),
        hydrated: true,
        error: null
      })
    } catch (error) {
      // graceful degradation: a disabled feature flag / missing bridge must not break the panel.
      set({ hydrated: true, error: toErrorMessage(error) })
    }
  },

  upsert: async (session) => {
    const bridge = getBridge()
    const previous = get().sessions
    // optimistic: replace-or-append the session in memory immediately.
    const optimistic = sortBySortIndex([...previous.filter(item => item.id !== session.id), session])
    set({ sessions: optimistic, error: null })
    if (!bridge?.upsert) return session
    try {
      const saved = await bridge.upsert(session)
      // reconcile from the authoritative main-process response (stamps updatedAt / normalizes).
      set(state => ({
        sessions: sortBySortIndex([...state.sessions.filter(item => item.id !== saved.id), saved]),
        error: null
      }))
      return saved
    } catch (error) {
      // reconcile-on-failure: roll back to the pre-mutation snapshot, surface the error.
      set({ sessions: previous, error: toErrorMessage(error) })
      return null
    }
  },

  remove: async (id) => {
    const bridge = getBridge()
    const previous = get().sessions
    const previousGroups = get().groups
    set({
      sessions: previous.filter(item => item.id !== id),
      groups: previousGroups.map(group => ({ ...group, tabIds: group.tabIds.filter(tabId => tabId !== id) })),
      error: null
    })
    if (!bridge?.delete) return true
    try {
      const result = await bridge.delete(id)
      if (!result.deleted) {
        // main reports nothing deleted -> reconcile back to the authoritative list.
        set({ sessions: previous, groups: previousGroups })
      }
      return result.deleted
    } catch (error) {
      set({ sessions: previous, groups: previousGroups, error: toErrorMessage(error) })
      return false
    }
  },

  reorder: async (order) => {
    const bridge = getBridge()
    const previous = get().sessions
    const indexById = new Map(order.map(entry => [entry.id, entry.sortIndex]))
    const optimistic = sortBySortIndex(previous.map(session => {
      const sortIndex = indexById.get(session.id)
      return sortIndex === undefined ? session : { ...session, sortIndex }
    }))
    set({ sessions: optimistic, error: null })
    if (!bridge?.reorder) return true
    try {
      const reconciled = await bridge.reorder(order)
      set({ sessions: sortBySortIndex(reconciled), error: null })
      return true
    } catch (error) {
      set({ sessions: previous, error: toErrorMessage(error) })
      return false
    }
  },

  captureCurrent: async (input) => {
    const bridge = getBridge()
    if (!bridge?.captureCurrent) return null
    try {
      const session = await bridge.captureCurrent(input)
      set(state => ({
        sessions: sortBySortIndex([...state.sessions.filter(item => item.id !== session.id), session]),
        error: null
      }))
      return session
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  estimate: async (request) => {
    const bridge = getBridge()
    if (!bridge?.batchEstimate) return null
    try {
      return await bridge.batchEstimate(request)
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  batchRelaunch: async (request) => {
    const bridge = getBridge()
    if (!bridge?.batchRelaunch) return null
    try {
      const result = await bridge.batchRelaunch(request)
      // refresh the list so the post-relaunch statuses (running/failed) are reflected.
      await get().hydrate()
      return result
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  relaunchOne: async (id, confirmedBy, reattachIfRunning = true) => {
    const bridge = getBridge()
    if (!bridge?.relaunch) return null
    try {
      const result = await bridge.relaunch({ id, confirmedBy, reattachIfRunning })
      await get().hydrate()
      return result
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  listRecoverable: async () => {
    const bridge = getBridge()
    if (!bridge?.listRecoverable) return null
    try {
      return await bridge.listRecoverable()
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  // recover = pre-recovery snapshot + reattach-first batch relaunch (05-spec §5.5). Falls back to a plain
  // batchRelaunch when the recover bridge is unavailable (older preload), so recovery still works.
  recover: async (request) => {
    const bridge = getBridge()
    if (!bridge?.recover) return await get().batchRelaunch(request)
    try {
      const result = await bridge.recover(request)
      await get().hydrate()
      return result
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  upsertGroup: async (group) => {
    const bridge = getBridge()
    const previousSessions = get().sessions
    const previousGroups = get().groups
    const selectedIds = new Set(group.tabIds)
    const optimisticGroups = sortGroups([
      ...previousGroups
        .filter(candidate => candidate.id !== group.id)
        .map(candidate => ({ ...candidate, tabIds: candidate.tabIds.filter(tabId => !selectedIds.has(tabId)) })),
      group
    ])
    const optimisticSessions = previousSessions.map(session => ({
      ...session,
      groupId: selectedIds.has(session.id)
        ? group.id
        : session.groupId === group.id
          ? undefined
          : session.groupId
    }))
    set({ sessions: optimisticSessions, groups: optimisticGroups, error: null })
    if (!bridge?.groupUpsert) return group

    try {
      const saved = await bridge.groupUpsert(group)
      const [sessions, groups] = await Promise.all([
        bridge.list(),
        bridge.groupList ? bridge.groupList() : Promise.resolve(optimisticGroups)
      ])
      set({ sessions: sortBySortIndex(sessions), groups: sortGroups(groups), error: null })
      return saved
    } catch (error) {
      set({ sessions: previousSessions, groups: previousGroups, error: toErrorMessage(error) })
      return null
    }
  },

  removeGroup: async (id) => {
    const bridge = getBridge()
    const previousSessions = get().sessions
    const previousGroups = get().groups
    set({
      sessions: previousSessions.map(session => session.groupId === id ? { ...session, groupId: undefined } : session),
      groups: previousGroups.filter(group => group.id !== id),
      error: null
    })
    if (!bridge?.groupDelete) return true

    try {
      const result = await bridge.groupDelete(id)
      if (!result.deleted) {
        set({ sessions: previousSessions, groups: previousGroups })
        return false
      }
      const [sessions, groups] = await Promise.all([
        bridge.list(),
        bridge.groupList ? bridge.groupList() : Promise.resolve(get().groups)
      ])
      set({ sessions: sortBySortIndex(sessions), groups: sortGroups(groups), error: null })
      return true
    } catch (error) {
      set({ sessions: previousSessions, groups: previousGroups, error: toErrorMessage(error) })
      return false
    }
  }
}))
