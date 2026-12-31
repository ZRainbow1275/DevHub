import { create } from 'zustand'
import type {
  DrawerLayoutRecord,
  DrawerState,
  ManagedTerminalShell
} from '@shared/schemas/r8-runtime'
import {
  BUILTIN_DRAWER_CONTENTS,
  createDefaultDrawerStateMap,
  DRAWER_SLOTS,
  drawerStatesToMap,
  isActiveDrawerSlot,
  migrateLegacyDetailDrawerStates,
  normalizeDrawerState,
  updateDrawerOpen,
  updateDrawerSize,
  type ActiveDrawerSlot
} from '../components/drawer/drawer-model'
import { usePortStore } from './portStore'
import { useProcessStore } from './processStore'
import { getLiveWindowSelection, useWindowStore } from './windowStore'
import type { PopoutBridgeMessage, DrawerDetailSelection } from '@shared/schemas/r8-runtime'

export type DrawerHandoffPrepare = Extract<PopoutBridgeMessage, { type: 'handoff-prepare' }>

export type DrawerTerminalView = 'terminal' | 'task-output'
export type DrawerTerminalCwdSource = 'project' | 'explicit'

interface DrawerStore {
  states: Record<ActiveDrawerSlot, DrawerState>
  hydrated: boolean
  foregroundSlot: ActiveDrawerSlot | null
  focusSlot: (slot: ActiveDrawerSlot) => void
  error: string | null
  terminalView: DrawerTerminalView
  terminalSessionId: string | null
  terminalCwd: string | null
  terminalCwdSource: DrawerTerminalCwdSource
  terminalShell: ManagedTerminalShell
  terminalMorphPending: boolean
  handoff: DrawerHandoffPrepare | null
  handoffReady: boolean
  setTerminalView: (view: DrawerTerminalView) => void
  setTerminalSessionId: (sessionId: string | null) => void
  setTerminalCwd: (cwd: string | null, source?: DrawerTerminalCwdSource) => void
  setTerminalShell: (shell: ManagedTerminalShell) => void
  hydrate: () => Promise<void>
  setDrawerState: (state: DrawerState) => Promise<DrawerState>
  setOpen: (slot: ActiveDrawerSlot, open: boolean) => Promise<DrawerState>
  setContent: (slot: ActiveDrawerSlot, contentId: string) => Promise<DrawerState>
  setPinned: (slot: ActiveDrawerSlot, pinned: boolean) => Promise<DrawerState>
  setSize: (slot: ActiveDrawerSlot, size: number) => Promise<DrawerState>
  saveLayout: (name: string) => Promise<DrawerLayoutRecord | null>
  loadLayout: (name: string) => Promise<DrawerLayoutRecord | null>
  morphToPopout: (slot: ActiveDrawerSlot) => Promise<{ popoutId: string } | null>
  morphFromPopout: (popoutId: string, slot: ActiveDrawerSlot) => Promise<{ drawerState: DrawerState } | null>
}

function getDrawerBridge() {
  return typeof window === 'undefined' ? undefined : window.devhub?.r8?.drawer
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function persistState(state: DrawerState): Promise<DrawerState> {
  const bridge = getDrawerBridge()
  if (!bridge?.setState) return state
  return bridge.setState(state)
}

export const useDrawerStore = create<DrawerStore>((set, get) => ({
  states: createDefaultDrawerStateMap(),
  hydrated: false,
  foregroundSlot: null,
  focusSlot: foregroundSlot => { if (get().states[foregroundSlot].open) set({ foregroundSlot }) },
  error: null,
  terminalView: 'terminal',
  terminalSessionId: null,
  terminalCwd: null,
  terminalCwdSource: 'project',
  terminalShell: 'default',
  terminalMorphPending: false,
  handoff: null,
  handoffReady: false,

  setTerminalView: terminalView => { if (!get().terminalMorphPending) set({ terminalView }) },
  setTerminalSessionId: terminalSessionId => { if (!get().terminalMorphPending) set({ terminalSessionId }) },
  setTerminalCwd: (terminalCwd, terminalCwdSource = 'explicit') => { if (!get().terminalMorphPending) set({ terminalCwd, terminalCwdSource }) },
  setTerminalShell: terminalShell => { if (!get().terminalMorphPending) set({ terminalShell }) },

  hydrate: async () => {
    const bridge = getDrawerBridge()
    if (!bridge?.getState) {
      set({ hydrated: true, error: null })
      return
    }
    const before = get().states
    try {
      const states = await bridge.getState()
      const migratedStates = migrateLegacyDetailDrawerStates(states)
      const mapped = drawerStatesToMap(migratedStates)
      // A pending boot/handoff read cannot erase a newer explicit local action.
      const current = get().states
      for (const slot of DRAWER_SLOTS) if (current[slot] !== before[slot]) mapped[slot] = current[slot]
      set({ states: mapped, hydrated: true, error: null })
      if (bridge.setState) {
        const changedStates = migratedStates.filter((state, index) => state.open !== states[index]?.open)
        await Promise.allSettled(changedStates.map(state => bridge.setState(state)))
      }
    } catch (error) {
      set({ hydrated: true, error: toErrorMessage(error) })
    }
  },

  setDrawerState: async (state) => {
    if (!isActiveDrawerSlot(state.slot)) {
      return normalizeDrawerState({ ...state, open: false, pinned: false, updatedAt: Date.now() })
    }
    const current = get().states
    const optimistic = drawerStatesToMap([{ ...current[state.slot], ...state }])
    set({ states: { ...current, [state.slot]: optimistic[state.slot] }, error: null })
    try {
      const saved = await persistState(optimistic[state.slot])
      const savedSlot = saved.slot
      if (isActiveDrawerSlot(savedSlot) && get().states[savedSlot] === optimistic[state.slot]) {
        set(existing => ({ states: { ...existing.states, [savedSlot]: drawerStatesToMap([saved])[savedSlot] }, error: null }))
      }
      return saved
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return optimistic[state.slot]
    }
  },

  setOpen: async (slot, open) => {
    if (open) set({ foregroundSlot: slot })
    const state = updateDrawerOpen(get().states[slot], open)
    return get().setDrawerState(state)
  },

  setContent: async (slot, contentId) => {
    set({ foregroundSlot: slot })
    const state = updateDrawerOpen(get().states[slot], true, contentId)
    return get().setDrawerState(state)
  },

  setPinned: async (slot, pinned) => {
    const state = { ...get().states[slot], pinned, updatedAt: Date.now() }
    return get().setDrawerState(state)
  },

  setSize: async (slot, size) => {
    const state = updateDrawerSize(get().states[slot], size)
    return get().setDrawerState(state)
  },

  saveLayout: async (name) => {
    const bridge = getDrawerBridge()
    if (!bridge?.saveLayout) return null
    try {
      return await bridge.saveLayout(name, get().states)
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  loadLayout: async (name) => {
    const bridge = getDrawerBridge()
    if (!bridge?.loadLayout) return null
    try {
      const record = await bridge.loadLayout(name)
      set({ states: drawerStatesToMap(migrateLegacyDetailDrawerStates(record.states)), error: null })
      return record
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  },

  morphToPopout: async (slot) => {
    const state = get().states[slot]
    const bridge = getDrawerBridge()
    if (!bridge?.morphToPopout || !state.contentId) return null
    const freezesTerminalSelection = state.contentId === 'terminal'
    if (freezesTerminalSelection && get().terminalMorphPending) return null
    if (freezesTerminalSelection) set({ terminalMorphPending: true })
    let unsubscribeSelection: () => void = () => undefined
    try {
      const terminalSelection = freezesTerminalSelection
        ? {
            kind: 'managed-shell' as const,
            managedSessionId: get().terminalSessionId,
            cwd: get().terminalCwd,
            cwdSource: get().terminalCwdSource,
            shell: get().terminalShell,
            view: get().terminalView
          }
        : undefined
      const portSelection = state.contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT
        ? usePortStore.getState()
        : null
      const capturedPortTarget = portSelection?.selectedPortTarget ?? null
      if (portSelection && !capturedPortTarget) {
        set({ error: 'E_NOT_READY:drawer exact detail selection' })
        return null
      }
      const capturedPortRevision = capturedPortTarget ? portSelection?.selectionRevision : undefined
      const processSelection = state.contentId === 'monitor.process-detail' ? useProcessStore.getState() : null
      const windowSelection = state.contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW ? useWindowStore.getState() : null
      const target = processSelection?.selectedProcessTarget
        ?? (windowSelection ? getLiveWindowSelection(windowSelection) : null)
      if (windowSelection && !target) {
        set({ error: 'E_NOT_READY:drawer exact detail selection' })
        return null
      }
      if (processSelection && !target) throw new Error('E_NOT_READY:drawer exact detail selection')
      const detailSelection: DrawerDetailSelection | undefined = target ? {
        target, selectionRevision: (processSelection ?? windowSelection)!.selectionRevision
      } : undefined
      const selectionStore = capturedPortTarget ? usePortStore : processSelection ? useProcessStore : windowSelection ? useWindowStore : null
      const capturedRevision = capturedPortRevision ?? detailSelection?.selectionRevision
      const selectionKind = capturedPortTarget ? 'port' : target?.kind
      const selectionChanged = selectionStore && capturedRevision !== undefined
        ? new Promise<never>((_resolve, reject) => {
            unsubscribeSelection = selectionStore.subscribe(current => {
              if (current.selectionRevision === capturedRevision && (!windowSelection || getLiveWindowSelection(useWindowStore.getState()))) return
              unsubscribeSelection()
              const currentDrawer = get().states[slot]
              void bridge.setState({
                ...currentDrawer,
                updatedAt: Math.max(Date.now(), currentDrawer.updatedAt + 1)
              }).then(
                () => reject(new Error(`E_STALE:${selectionKind} selection changed during drawer handoff`)),
                reject
              )
            })
          })
        : null
      const morph = detailSelection
        ? bridge.morphToPopout(slot, state.contentId, terminalSelection, undefined, undefined, detailSelection)
        : capturedPortTarget && capturedPortRevision !== undefined
        ? bridge.morphToPopout(
            slot,
            state.contentId,
            terminalSelection,
            capturedPortTarget,
            capturedPortRevision
          )
        : bridge.morphToPopout(slot, state.contentId, terminalSelection)
      const result = await (selectionChanged ? Promise.race([morph, selectionChanged]) : morph)
      unsubscribeSelection()
      await get().hydrate()
      return result
    } catch (error) {
      await get().hydrate()
      set({ error: toErrorMessage(error) })
      return null
    } finally {
      unsubscribeSelection()
      if (freezesTerminalSelection) set({ terminalMorphPending: false })
    }
  },

  morphFromPopout: async (popoutId, slot) => {
    const bridge = getDrawerBridge()
    if (!bridge?.morphFromPopout) return null
    const before = get().states[slot]
    try {
      const result = await bridge.morphFromPopout(popoutId, slot)
      const current = get().states[slot]
      if (isActiveDrawerSlot(result.drawerState.slot) && (current === before || JSON.stringify(current) === JSON.stringify(result.drawerState))) {
        set(existing => ({ states: { ...existing.states, [slot]: drawerStatesToMap([result.drawerState])[slot] }, error: null }))
      }
      return result
    } catch (error) {
      set({ error: toErrorMessage(error) })
      return null
    }
  }
}))
