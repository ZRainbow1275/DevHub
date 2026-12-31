import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultDrawerStateMap } from '../components/drawer/drawer-model'
import { useDrawerStore } from './drawerStore'
import { usePortStore } from './portStore'
import { useProcessStore } from './processStore'
import { useWindowStore } from './windowStore'
import type { DrawerState, PortDetailTarget } from '@shared/schemas/r8-runtime'

describe('drawerStore transactional morph', () => {
  const originalR8 = window.devhub.r8

  beforeEach(() => {
    useDrawerStore.setState({
      states: createDefaultDrawerStateMap(100),
      hydrated: false,
      foregroundSlot: null,
      error: null,
      terminalView: 'terminal',
      terminalSessionId: null,
      terminalCwd: null,
      terminalCwdSource: 'project',
      terminalShell: 'default',
      terminalMorphPending: false
    })
    usePortStore.setState({ selectedPort: null, selectedPortTarget: null, selectedPortHint: null, selectionRevision: 0 })
  })

  it('keeps foreground transient and rejects a late open receipt after an explicit close', async () => {
    let resolveOpen: (state: DrawerState) => void = () => undefined
    let openingState: DrawerState | undefined
    const setState = vi.fn((state: DrawerState) => {
      if (!state.open) return Promise.resolve(state)
      openingState = state
      return new Promise<DrawerState>(resolve => { resolveOpen = resolve })
    })
    Object.assign(window.devhub, { r8: { drawer: { setState } } })
    const opening = useDrawerStore.getState().setOpen('bottom', true)
    expect(useDrawerStore.getState().foregroundSlot).toBe('bottom')
    await useDrawerStore.getState().setOpen('bottom', false)
    if (!openingState) throw new Error('missing opening receipt')
    resolveOpen(openingState)
    await opening
    expect(useDrawerStore.getState().states.bottom.open).toBe(false)
    expect(setState.mock.calls.every(([state]) => !('foregroundSlot' in state))).toBe(true)
  })

  it('does not let a delayed hydration read erase an explicitly opened drawer', async () => {
    let finishHydration: (states: DrawerState[]) => void = () => undefined
    Object.assign(window.devhub, { r8: { drawer: {
      getState: () => new Promise<DrawerState[]>(resolve => { finishHydration = resolve }),
      setState: async (state: DrawerState) => state
    } } })
    const hydration = useDrawerStore.getState().hydrate()
    await useDrawerStore.getState().setOpen('top', true)
    finishHydration(Object.values(createDefaultDrawerStateMap(1)))
    await hydration
    expect(useDrawerStore.getState().states.top.open).toBe(true)
  })

  afterEach(() => {
    Object.assign(window.devhub, { r8: originalR8 })
  })

  it('hydrates the main-authoritative closed state without issuing a second stale close write', async () => {
    const source = {
      ...createDefaultDrawerStateMap(100).right,
      open: true,
      pinned: true,
      contentId: 'settings',
      size: 480,
      width: 480,
      updatedAt: 101
    }
    const canonicalStates = Object.values({
      ...createDefaultDrawerStateMap(200),
      right: { ...source, open: false, updatedAt: 200 }
    })
    let completeMorph: () => void = () => {}
    const morphToPopout = vi.fn(() => new Promise<{ popoutId: string }>(resolve => {
      completeMorph = () => resolve({ popoutId: 'popout-drawer-1' })
    }))
    const getState = vi.fn(async () => canonicalStates)
    const setState = vi.fn(async (state: typeof source) => state)
    Object.assign(window.devhub, {
      r8: {
        ...(originalR8 ?? {}),
        drawer: { ...(originalR8?.drawer ?? {}), morphToPopout, getState, setState }
      }
    })
    useDrawerStore.setState(existing => ({
      states: { ...existing.states, right: source }
    }))

    const morphPromise = useDrawerStore.getState().morphToPopout('right')
    expect(useDrawerStore.getState().states.right.open).toBe(true)
    completeMorph()
    await expect(morphPromise)
      .resolves.toEqual({ popoutId: 'popout-drawer-1' })

    expect(morphToPopout).toHaveBeenCalledWith('right', 'settings', undefined)
    expect(getState).toHaveBeenCalledTimes(1)
    expect(setState).not.toHaveBeenCalled()
    expect(useDrawerStore.getState().states.right).toMatchObject({
      open: false,
      pinned: true,
      contentId: 'settings',
      size: 480,
      updatedAt: 200
    })
  })

  it('keeps the source drawer open when destination readiness fails', async () => {
    const source = {
      ...createDefaultDrawerStateMap(100).right,
      open: true,
      contentId: 'settings',
      updatedAt: 101
    }
    let failMorph: () => void = () => {}
    const morphToPopout = vi.fn(() => new Promise<{ popoutId: string }>((_resolve, reject) => {
      failMorph = () => reject(new Error('content-ready timeout'))
    }))
    Object.assign(window.devhub, {
      r8: {
        ...(originalR8 ?? {}),
        drawer: {
          ...(originalR8?.drawer ?? {}),
          morphToPopout,
          getState: vi.fn(async () => Object.values({
            ...createDefaultDrawerStateMap(100),
            right: source
          }))
        }
      }
    })
    useDrawerStore.setState(existing => ({
      states: { ...existing.states, right: source }
    }))

    const morphPromise = useDrawerStore.getState().morphToPopout('right')
    expect(useDrawerStore.getState().states.right.open).toBe(true)
    failMorph()

    await expect(morphPromise).resolves.toBeNull()
    expect(useDrawerStore.getState().states.right.open).toBe(true)
    expect(useDrawerStore.getState().error).toBe('content-ready timeout')
  })

  it('hands the current generic shell selection to the popout without persisting it in drawer layout', async () => {
    const source = {
      ...createDefaultDrawerStateMap(100).bottom,
      open: true,
      contentId: 'terminal',
      updatedAt: 101
    }
    const canonicalStates = Object.values({
      ...createDefaultDrawerStateMap(200),
      bottom: { ...source, open: false, updatedAt: 200 }
    })
    const morphToPopout = vi.fn(async () => ({ popoutId: 'popout-terminal' }))
    Object.assign(window.devhub, {
      r8: {
        ...(originalR8 ?? {}),
        drawer: {
          ...(originalR8?.drawer ?? {}),
          morphToPopout,
          getState: vi.fn(async () => canonicalStates),
          setState: vi.fn(async (state: typeof source) => state)
        }
      }
    })
    useDrawerStore.setState(existing => ({
      states: { ...existing.states, bottom: source },
      terminalView: 'task-output',
      terminalSessionId: '22222222-2222-4222-8222-222222222222',
      terminalCwd: 'D:/project',
      terminalCwdSource: 'project',
      terminalShell: 'pwsh'
    }))

    await useDrawerStore.getState().morphToPopout('bottom')

    expect(morphToPopout).toHaveBeenCalledWith('bottom', 'terminal', {
      kind: 'managed-shell',
      managedSessionId: '22222222-2222-4222-8222-222222222222',
      cwd: 'D:/project',
      cwdSource: 'project',
      shell: 'pwsh',
      view: 'task-output'
    })
  })

  it('freezes the terminal selection while the destination is pending', async () => {
    const source = {
      ...createDefaultDrawerStateMap(100).bottom,
      open: true,
      contentId: 'terminal',
      updatedAt: 101
    }
    let completeMorph: () => void = () => {}
    const morphToPopout = vi.fn(() => new Promise<{ popoutId: string }>(resolve => {
      completeMorph = () => resolve({ popoutId: 'popout-terminal-pending' })
    }))
    Object.assign(window.devhub, {
      r8: {
        ...(originalR8 ?? {}),
        drawer: {
          ...(originalR8?.drawer ?? {}),
          morphToPopout,
          getState: vi.fn(async () => Object.values({
            ...createDefaultDrawerStateMap(200),
            bottom: { ...source, open: false, updatedAt: 200 }
          }))
        }
      }
    })
    useDrawerStore.setState(existing => ({
      states: { ...existing.states, bottom: source },
      terminalView: 'terminal',
      terminalSessionId: '11111111-1111-4111-8111-111111111111',
      terminalCwd: 'D:/project-a',
      terminalCwdSource: 'project',
      terminalShell: 'pwsh'
    }))

    const morphPromise = useDrawerStore.getState().morphToPopout('bottom')
    expect(useDrawerStore.getState().terminalMorphPending).toBe(true)
    useDrawerStore.getState().setTerminalSessionId('22222222-2222-4222-8222-222222222222')
    useDrawerStore.getState().setTerminalCwd('D:/project-b', 'project')
    useDrawerStore.getState().setTerminalShell('cmd')
    useDrawerStore.getState().setTerminalView('task-output')

    expect(useDrawerStore.getState()).toMatchObject({
      terminalSessionId: '11111111-1111-4111-8111-111111111111',
      terminalCwd: 'D:/project-a',
      terminalCwdSource: 'project',
      terminalShell: 'pwsh',
      terminalView: 'terminal'
    })
    completeMorph()
    await expect(morphPromise).resolves.toEqual({ popoutId: 'popout-terminal-pending' })
    expect(useDrawerStore.getState().terminalMorphPending).toBe(false)
    expect(morphToPopout).toHaveBeenCalledWith('bottom', 'terminal', expect.objectContaining({
      managedSessionId: '11111111-1111-4111-8111-111111111111',
      cwd: 'D:/project-a',
      shell: 'pwsh',
      view: 'terminal'
    }))
  })

  it('refuses a pending port hint before morph IPC or drawer hydration', async () => {
    const morphToPopout = vi.fn(async () => ({ popoutId: 'unexpected' }))
    const getState = vi.fn(async () => [])
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout, getState } } })
    await useDrawerStore.getState().setContent('right', 'monitor.port-detail')
    const source = useDrawerStore.getState().states.right
    usePortStore.getState().selectPortHint({
      port: 3000, pid: 4242, processName: 'node', protocol: 'TCP', state: 'LISTENING',
      localAddress: '127.0.0.1:3000', foreignAddress: '*:*'
    })
    await expect(useDrawerStore.getState().morphToPopout('right')).resolves.toBeNull()
    expect(morphToPopout).not.toHaveBeenCalled()
    expect(getState).not.toHaveBeenCalled()
    expect(useDrawerStore.getState().states.right).toBe(source)
    expect(useDrawerStore.getState().error).toBe('E_NOT_READY:drawer exact detail selection')
  })

  it('carries the exact port selection and cancels a pending morph when its revision changes', async () => {
    const source = {
      ...createDefaultDrawerStateMap(100).right,
      open: true,
      contentId: 'monitor.port-detail',
      updatedAt: 101
    }
    const first: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
    }
    const second: PortDetailTarget = {
      ...first,
      protocol: 'UDP',
      owner: { kind: 'ownerless' }
    }
    const morphToPopout = vi.fn(() => new Promise<{ popoutId: string }>(() => undefined))
    const setState = vi.fn(async (state: typeof source) => state)
    Object.assign(window.devhub, {
      r8: {
        ...(originalR8 ?? {}),
        drawer: {
          ...(originalR8?.drawer ?? {}),
          morphToPopout,
          setState,
          getState: vi.fn(async () => Object.values({
            ...createDefaultDrawerStateMap(100),
            right: source
          }))
        }
      }
    })
    useDrawerStore.setState(existing => ({ states: { ...existing.states, right: source } }))
    usePortStore.getState().selectPortTarget(first)
    const capturedRevision = usePortStore.getState().selectionRevision

    const morphPromise = useDrawerStore.getState().morphToPopout('right')
    expect(morphToPopout).toHaveBeenCalledWith(
      'right',
      'monitor.port-detail',
      undefined,
      first,
      capturedRevision
    )

    usePortStore.getState().selectPortTarget(second)

    await expect(morphPromise).resolves.toBeNull()
    expect(setState).toHaveBeenCalledWith(expect.objectContaining({
      slot: 'right',
      contentId: 'monitor.port-detail',
      updatedAt: expect.any(Number)
    }))
    expect(useDrawerStore.getState().error).toBe('E_STALE:port selection changed during drawer handoff')
    expect(usePortStore.getState().selectedPortTarget).toEqual(second)
  })

  const windowRow = {
    hwnd: 4242, pid: 4321, ownerProcessStartedAt: 1_000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3,
    title: 'Original', processName: 'App', className: 'Window', rect: { x: 0, y: 0, width: 640, height: 480 },
    isVisible: true, isMinimized: false, isSystemWindow: false
  }

  it('cancels a pending handoff when the live window vanishes without a selection revision change', async () => {
    const source = { ...createDefaultDrawerStateMap(100).right, open: true, contentId: 'monitor.window-detail' }
    useDrawerStore.setState(state => ({ states: { ...state.states, right: source } }))
    const inventory = useWindowStore.getState()
    inventory.setWindows([windowRow])
    inventory.selectWindow(windowRow.hwnd)
    const revision = useWindowStore.getState().selectionRevision
    const morphToPopout = vi.fn(() => new Promise(() => undefined))
    const setState = vi.fn(async (state: DrawerState) => state)
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout, setState, getState: async () => [source] } } })
    const pending = useDrawerStore.getState().morphToPopout('right')
    inventory.setWindows([{ ...windowRow, title: 'Updated' }])
    expect(setState).not.toHaveBeenCalled()
    inventory.setWindows([])
    expect(useWindowStore.getState().selectionRevision).toBe(revision)
    await expect(pending).resolves.toBeNull()
    expect(setState).toHaveBeenCalledTimes(1)
    expect(useDrawerStore.getState().error).toBe('E_STALE:window selection changed during drawer handoff')
  })

  it.each(['process', 'window'] as const)('carries exact %s selection and invalidates A to B to A handoff intent', async kind => {
    const target = kind === 'process'
      ? { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
      : { kind: 'window' as const, hwnd: 4242, ownerPid: 4321, ownerProcessStartedAt: 1_000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3 }
    const source = { ...createDefaultDrawerStateMap(100).right, open: true, contentId: `monitor.${kind}-detail` }
    useDrawerStore.setState(existing => ({ states: { ...existing.states, right: source } }))
    useProcessStore.setState({ selectedPid: 4242, selectedProcessTarget: kind === 'process' ? target as never : null, selectionRevision: 10 })
    useWindowStore.setState({ windows: kind === 'window' ? [windowRow] : [], selectedHwnd: 4242,
      selectedWindowSnapshot: kind === 'window' ? windowRow : null, selectionRevision: 10 })
    const morphToPopout = vi.fn(() => new Promise<{ popoutId: string }>(() => undefined))
    const setState = vi.fn(async (state: DrawerState) => state)
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout, setState, getState: async () => [source] } } })
    const morph = useDrawerStore.getState().morphToPopout('right')
    expect(morphToPopout).toHaveBeenCalledWith('right', source.contentId, undefined, undefined, undefined, { target, selectionRevision: 10 })
    if (kind === 'process') {
      useProcessStore.getState().selectProcess(null)
      useProcessStore.setState({ selectedPid: 4242, selectedProcessTarget: target as never, selectionRevision: 12 })
    } else {
      useWindowStore.getState().selectWindow(null)
      useWindowStore.setState({ selectedHwnd: 4242, selectionRevision: 12 })
    }
    await expect(morph).resolves.toBeNull()
    expect(setState).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: expect.any(Number) }))
    expect(useDrawerStore.getState().error).toBe(`E_STALE:${kind} selection changed during drawer handoff`)
  })

  it('does not let a delayed successful return receipt overwrite a newer main drawer intent', async () => {
    let finish: (result: { drawerState: DrawerState }) => void = () => undefined
    const prepared = { ...createDefaultDrawerStateMap(200).right, open: true, contentId: 'monitor.process-detail' }
    Object.assign(window.devhub, { r8: { drawer: {
      morphFromPopout: () => new Promise<{ drawerState: DrawerState }>(resolve => { finish = resolve }),
      setState: async (state: DrawerState) => state
    } } })
    const returning = useDrawerStore.getState().morphFromPopout('popout-process', 'right')
    useDrawerStore.setState(state => ({ states: { ...state.states, right: prepared } }))
    await useDrawerStore.getState().setContent('right', 'settings')
    finish({ drawerState: prepared })
    await returning
    expect(useDrawerStore.getState().states.right.contentId).toBe('settings')
  })
})
