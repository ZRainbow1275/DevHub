import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { R8_IPC_CHANNELS } from '@shared/schemas/r8-runtime'
import { DEFAULT_SETTINGS } from '@shared/types'
import { ENVIRONMENT_UPDATE_CHANNELS } from '@shared/schemas/environment-update'
import { setupEnvironmentUpdateHandlers, cleanupEnvironmentUpdateHandlers } from './environmentUpdateHandlers'
import { listRateLimitChannelRegistrations, resetRateLimits } from '../utils/rateLimiter'

const { ipcMainMock, pdhSessionConstructorMock } = vi.hoisted(() => ({
  ipcMainMock: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  },
  pdhSessionConstructorMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => process.cwd())
  },
  ipcMain: ipcMainMock,
  nativeTheme: {
    shouldUseHighContrastColors: false
  },
  systemPreferences: {
    getAnimationSettings: vi.fn(() => ({ prefersReducedMotion: false }))
  }
}))

vi.mock('electron-store', () => {
  class MemoryStore<T extends Record<string, unknown>> {
    private data: T

    constructor(options: { defaults?: T } = {}) {
      this.data = { ...(options.defaults ?? {}) } as T
    }

    get<K extends keyof T>(key: K, fallback?: T[K]): T[K] {
      return this.data[key] ?? (fallback as T[K])
    }

    set<K extends keyof T>(key: K, value: T[K]): void {
      this.data[key] = value
    }
  }

  return { default: MemoryStore }
})

vi.mock('../services/monitor/PdhSession', () => ({
  PdhSession: class {
    constructor(options: unknown) {
      pdhSessionConstructorMock(options)
    }

    start(): void {}
    dispose(): void {}
    requestSystemCpuTotal(): boolean { return false }
    getSystemCpuTotal(): { available: boolean } { return { available: false } }
    getSystemRates(): { availability: { disk: boolean; network: boolean; gpu: boolean } } {
      return { availability: { disk: false, network: false, gpu: false } }
    }
  }
}))

vi.mock('../services/SystemProcessScanner', () => ({
  SystemProcessScanner: class {
    onUpdate(): void {}
    onZombieDetected(): void {}
    startAutoRefresh(): void {}
    stopAutoRefresh(): void {}
    setRefreshInterval(): void {}
    setZombieThreshold(): void {}
    setProcessNamePolicies(): void {}
    setHistoryRetentionDays(): void {}
    setScanMode(): void {}
    getScanMode(): 'dev' { return 'dev' }
    setDeepRowFields(): void {}
    setPerProcRates(): void {}
    setRateProvider(): void {}
    getRateDegraded(): never[] { return [] }
    getProcessHistoryBatch(): never[] { return [] }
  }
}))

import { cleanupA11yHandlers, setupA11yHandlers } from './a11yHandlers'
import { cleanupProcessHandlers, setupProcessHandlers } from './processHandlers'
import { cleanupR8RuntimeHandlers, setupR8RuntimeHandlers } from './r8RuntimeHandlers'
import { cleanupWindowHandlers, setupWindowHandlers } from './windowHandlers'

function makeContractOnlyService() {
  return {
    invokeContractOnlyChannel: vi.fn(input => ({
      success: false,
      status: 'contract-only',
      code: 'E_R8_CONTRACT_ONLY',
      channel: input.channel,
      executable: false,
      checkedAt: 1,
      message: 'contract-only'
    }))
  }
}

function makeA11yService() {
  return {
    getPrefs: vi.fn(() => ({})),
    setPrefs: vi.fn((input: unknown) => input),
    getOsPrefs: vi.fn(() => ({ reducedMotion: false, highContrast: false, forcedColors: false })),
    runSelfCheck: vi.fn(() => ({
      ts: 1,
      axeExecuted: false,
      axeTarget: null,
      axeViolations: [],
      contrastFailures: [],
      keyboardUnreachable: [],
      warnings: [],
      passed: false
    }))
  }
}

function makeProcessScanner() {
  return {
    onUpdate: vi.fn(),
    onZombieDetected: vi.fn(),
    startAutoRefresh: vi.fn(),
    stopAutoRefresh: vi.fn(),
    setRefreshInterval: vi.fn(),
    setZombieThreshold: vi.fn(),
    setProcessNamePolicies: vi.fn(),
    setHistoryRetentionDays: vi.fn(),
    // source: 02-spec §5 — F2 scan-mode + deep-field + per-proc-rate setters on the real scanner.
    setScanMode: vi.fn(),
    getScanMode: vi.fn(() => 'dev'),
    setDeepRowFields: vi.fn(),
    setPerProcRates: vi.fn(),
    // source: 02-spec §5.4/§5.5 — resident PDH rate provider wiring + degraded report.
    setRateProvider: vi.fn(),
    getRateDegraded: vi.fn(() => []),
    getProcessHistoryBatch: vi.fn(() => [])
  }
}

function makeAppStore() {
  return {
    getProjects: vi.fn(() => []),
    getSettings: vi.fn(() => DEFAULT_SETTINGS)
  }
}

function makeMainWindow() {
  return {
    isDestroyed: vi.fn(() => false),
    webContents: { send: vi.fn() }
  }
}

function makeWindowRuntime() {
  return {
    windowManager: {
      scanWindows: vi.fn().mockResolvedValue({ success: true, data: [] }),
      focusWindow: vi.fn(),
      minimizeWindow: vi.fn(),
      restoreWindow: vi.fn(),
      closeWindow: vi.fn(),
      setWindowTopmost: vi.fn(),
      screenshotWindow: vi.fn(),
      setWindowTitle: vi.fn(),
      sendKeysToWindow: vi.fn(),
      sendTextToWindow: vi.fn()
    }
  }
}

function registerAllR8IpcOwners(): void {
  setupR8RuntimeHandlers(makeContractOnlyService() as never)
  setupA11yHandlers(makeA11yService() as never)
  setupProcessHandlers(
    { webContents: { send: vi.fn() } } as never,
    makeAppStore() as never,
    { processScanner: makeProcessScanner(), portScanner: {} } as never
  )
  setupWindowHandlers(makeMainWindow() as never, makeWindowRuntime() as never)
  setupEnvironmentUpdateHandlers({} as never, { authorizeSender: () => true })
}

describe('r8RuntimeHandlers', () => {
  beforeEach(async () => {
    cleanupEnvironmentUpdateHandlers()
    cleanupA11yHandlers()
    cleanupProcessHandlers()
    cleanupWindowHandlers()
    await cleanupR8RuntimeHandlers()
    vi.clearAllMocks()
    resetRateLimits()
  })

  it('registers a handler for every R8 IPC contract channel', () => {
    registerAllR8IpcOwners()

    const expected = R8_IPC_CHANNELS.map(definition => definition.channel)
    const expectedSet = new Set(expected)
    const r8Registrations = ipcMainMock.handle.mock.calls
      .map(([channel]) => String(channel))
      .filter(channel => expectedSet.has(channel))
    const registered = new Set(r8Registrations)
    const missing = expected.filter(channel => !registered.has(channel))
    const duplicates = r8Registrations.filter((channel, index) => r8Registrations.indexOf(channel) !== index)

    expect(missing).toEqual([])
    expect(duplicates).toEqual([])
    expect(r8Registrations).toHaveLength(expected.length)
  })

  it('registers console IPC without eagerly starting the console bridge', async () => {
    const startConsoleBridge = vi.fn()
    const result = { available: true, koffiLoaded: true, bridgeMode: 'resident', checkedAt: 1 }
    const consoleProbe = vi.fn(() => Promise.resolve(result))
    setupR8RuntimeHandlers({ ...makeContractOnlyService(), startConsoleBridge, consoleProbe } as never)

    expect(startConsoleBridge).not.toHaveBeenCalled()
    expect(consoleProbe).not.toHaveBeenCalled()
    const handler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'console:probe')?.[1]
    if (typeof handler !== 'function') throw new Error('Missing console:probe handler')

    await expect(handler({})).resolves.toEqual(result)
    expect(consoleProbe).toHaveBeenCalledOnce()
  })

  it('does not register or remove another module owned update handler in the R8 lifecycle', async () => {
    setupR8RuntimeHandlers(makeContractOnlyService() as never)
    const registered = ipcMainMock.handle.mock.calls.map(([name]) => name)
    expect(registered).not.toEqual(expect.arrayContaining(Object.values(ENVIRONMENT_UPDATE_CHANNELS)))
    expect(Object.values(ENVIRONMENT_UPDATE_CHANNELS).some(name => registered.includes(name))).toBe(false)
    ipcMainMock.removeHandler.mockClear()
    await cleanupR8RuntimeHandlers()
    expect(Object.values(ENVIRONMENT_UPDATE_CHANNELS).some(name => ipcMainMock.removeHandler.mock.calls.some(([removed]) => removed === name))).toBe(false)
  })

  it('retries a synchronous runtime cleanup failure inside the production shutdown call', async () => {
    const dispose = vi.fn()
      .mockImplementationOnce(() => { throw new Error('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED') })
      .mockResolvedValue(undefined)
    setupR8RuntimeHandlers({
      ...makeContractOnlyService(),
      dispose
    } as never)

    await expect(cleanupR8RuntimeHandlers()).resolves.toBeUndefined()
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('bounds runtime cleanup retries and retains an unresolved service for a later shutdown pass', async () => {
    const dispose = vi.fn()
      .mockRejectedValueOnce(new Error('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED'))
      .mockRejectedValueOnce(new Error('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED'))
      .mockResolvedValue(undefined)
    setupR8RuntimeHandlers({
      ...makeContractOnlyService(),
      dispose
    } as never)

    await expect(cleanupR8RuntimeHandlers()).rejects.toThrow('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
    expect(dispose).toHaveBeenCalledTimes(2)
    await expect(cleanupR8RuntimeHandlers()).resolves.toBeUndefined()
    expect(dispose).toHaveBeenCalledTimes(3)
  })

  it('normalizes renderer identity pairs to persisted history hashes in one batch handler call', async () => {
    const scanner = makeProcessScanner()
    setupProcessHandlers(
      makeMainWindow() as never,
      makeAppStore() as never,
      { processScanner: scanner, portScanner: {} } as never
    )
    const handler = ipcMainMock.handle.mock.calls
      .find(([channel]) => channel === 'process:history-batch')?.[1]
    expect(handler).toBeTypeOf('function')

    await handler({}, {
      keys: ['node.exe|d:/repo', 'A'.repeat(64)]
    })

    expect(scanner.getProcessHistoryBatch).toHaveBeenCalledWith([
      createHash('sha256').update('node.exe|d:/repo').digest('hex'),
      'a'.repeat(64)
    ], [
      'node.exe|d:/repo',
      'A'.repeat(64)
    ])
  })

  // Regression for finding #24: tab:recover was registered as an explicit handler but absent
  // from the R8_IPC_CHANNELS contract, so cleanup never removed it and a re-init would throw a
  // duplicate-registration error. Assert handler->contract coverage (no R8 handler escapes the
  // contract) so the asymmetry is caught.
  it('keeps every explicitly-registered tab handler inside the R8 IPC contract (handler->contract)', () => {
    setupR8RuntimeHandlers(makeContractOnlyService() as never)

    const contractChannels = new Set(R8_IPC_CHANNELS.map(definition => definition.channel))
    const registeredTabChannels = ipcMainMock.handle.mock.calls
      .map(([channel]) => String(channel))
      .filter(channel => channel.startsWith('tab:'))
    const escaped = registeredTabChannels.filter(channel => !contractChannels.has(channel))

    expect(registeredTabChannels).toContain('tab:recover')
    expect(escaped).toEqual([])
  })

  // Regression for finding #24: a re-init (setupR8RuntimeHandlers called twice) must NOT leave a
  // stale tab:recover handler behind. Use a throw-on-double-register ipcMain to surface the real
  // Electron 'Attempted to register a second handler' crash the production mock masks.
  it('does not throw on tab:recover when handlers are torn down and re-registered', () => {
    const live = new Map<string, unknown>()
    ipcMainMock.handle.mockImplementation((channel: string, handler: unknown) => {
      if (live.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      live.set(channel, handler)
    })
    ipcMainMock.removeHandler.mockImplementation((channel: string) => {
      live.delete(channel)
    })

    expect(() => {
      setupR8RuntimeHandlers(makeContractOnlyService() as never)
      setupR8RuntimeHandlers(makeContractOnlyService() as never)
    }).not.toThrow()

    expect(live.has('tab:recover')).toBe(true)
  })

  // U6 single-ownership of process:* lifecycle. The four F2 process channels live in the R8 contract
  // list (so the preload contract + feature-flags whitelist recognise them) and in
  // SPECIFIC_R8_RUNTIME_CHANNELS (so registerContractOnlyHandlers skips them), but their handler is owned
  // by processHandlers. cleanupR8RuntimeHandlers must NOT removeHandler them; cleanupProcessHandlers must.
  // Assert each is removed EXACTLY ONCE (by processHandlers) when both cleanups run.
  it('removes process:* F2 channels exactly once (owned by processHandlers, not r8 cleanup)', () => {
    const processOwned = ['process:set-mode', 'process:get-system-metrics', 'process:get-unified', 'process:load-deep']
    registerAllR8IpcOwners()
    ipcMainMock.removeHandler.mockClear()

    // Both cleanups run during teardown order; r8 must not touch the process channels.
    cleanupR8RuntimeHandlers()
    const removedByR8 = ipcMainMock.removeHandler.mock.calls.map(([channel]) => String(channel))
    for (const channel of processOwned) {
      expect(removedByR8).not.toContain(channel)
    }

    cleanupProcessHandlers()
    const allRemoved = ipcMainMock.removeHandler.mock.calls.map(([channel]) => String(channel))
    for (const channel of processOwned) {
      // removed exactly once across the full teardown (by processHandlers only).
      expect(allRemoved.filter(c => c === channel)).toHaveLength(1)
    }
  })

  it('isolates system-metrics polling by renderer sender', () => {
    registerAllR8IpcOwners()

    expect(listRateLimitChannelRegistrations().find(
      registration => registration.channel === 'process:get-system-metrics'
    )).toMatchObject({
      rateClass: 'medium_query',
      perSenderBucket: true
    })
  })

  it('isolates popout bridge heartbeats by renderer sender', () => {
    setupR8RuntimeHandlers(makeContractOnlyService() as never)

    expect(listRateLimitChannelRegistrations().find(
      registration => registration.channel === 'popout:bridge-message'
    )).toMatchObject({
      rateClass: 'high_freq_scan',
      perSenderBucket: true
    })
  })

  it('keeps managed terminal unsubscribe outside the shared burst quota', async () => {
    const unsubscribeManagedTerminal = vi.fn(() => ({ ok: true }))
    setupR8RuntimeHandlers({ unsubscribeManagedTerminal } as never)
    const handler = ipcMainMock.handle.mock.calls.find(
      ([channel]) => channel === 'terminal:managed-unsubscribe'
    )?.[1]
    const event = { sender: { id: 1703 } }
    const input = { sessionId: '11111111-1111-4111-8111-111111111111' }

    for (let index = 0; index < 10; index += 1) {
      await handler?.(event, input)
    }

    expect(unsubscribeManagedTerminal).toHaveBeenCalledTimes(10)
  })

  it.skipIf(process.platform !== 'win32')('starts an owned PDH wildcard loop only when per-process rates are enabled', () => {
    const setupOwnedScanner = (enabled: boolean): void => {
      setupProcessHandlers(
        makeMainWindow() as never,
        makeAppStore() as never,
        undefined,
        {
          getFeatureFlag: vi.fn((flag: string) => flag === 'R9.F2.perProcDiskNetGpu' ? enabled : true)
        } as never
      )
    }

    setupOwnedScanner(false)
    expect(pdhSessionConstructorMock).not.toHaveBeenCalled()

    cleanupProcessHandlers()
    setupOwnedScanner(true)
    expect(pdhSessionConstructorMock).toHaveBeenLastCalledWith({ sampleIntervalMs: 2000 })

    cleanupProcessHandlers()
    pdhSessionConstructorMock.mockClear()
    setupProcessHandlers(
      makeMainWindow() as never,
      makeAppStore() as never,
      { processScanner: makeProcessScanner(), portScanner: {} } as never,
      {
        getFeatureFlag: vi.fn((flag: string) => flag === 'R9.F2.perProcDiskNetGpu')
      } as never
    )
    expect(pdhSessionConstructorMock).not.toHaveBeenCalled()
  })

  // U6 re-init safety: a throw-on-double-register ipcMain proves the single-ownership cleanup leaves the
  // process channels registered by processHandlers cleanly removable and re-registrable without the
  // Electron "second handler" crash, across a full r8 + process teardown/re-init cycle.
  it('does not throw on process:* channels across r8 + process teardown and re-init', () => {
    const live = new Map<string, unknown>()
    ipcMainMock.handle.mockImplementation((channel: string, handler: unknown) => {
      if (live.has(channel)) {
        throw new Error(`Attempted to register a second handler for '${channel}'`)
      }
      live.set(channel, handler)
    })
    ipcMainMock.removeHandler.mockImplementation((channel: string) => {
      live.delete(channel)
    })

    // Scope to the relevant ownership pair (r8 + process). Before the U6 fix, cleanupR8RuntimeHandlers
    // removed the process:* channels then cleanupProcessHandlers removed them again (harmless), but the
    // real risk is the inverse — if r8 ever registered them they would double-register. This asserts the
    // clean teardown/re-init cycle for the process channels never throws.
    const setupPair = (): void => {
      setupR8RuntimeHandlers(makeContractOnlyService() as never)
      setupProcessHandlers(
        { webContents: { send: vi.fn() } } as never,
        makeAppStore() as never,
        { processScanner: makeProcessScanner(), portScanner: {} } as never
      )
    }

    expect(() => {
      setupPair()
      cleanupR8RuntimeHandlers()
      cleanupProcessHandlers()
      setupPair()
    }).not.toThrow()

    // the process channels are alive again after re-init (processHandlers re-registered them).
    expect(live.has('process:set-mode')).toBe(true)
    expect(live.has('process:get-unified')).toBe(true)
  })

  it('routes contract-only fallback channels through the runtime service', () => {
    const invokeContractOnlyChannel = vi.fn(input => ({ success: false, status: 'contract-only', code: 'E_R8_CONTRACT_ONLY', channel: input.channel, executable: false, checkedAt: 1, message: 'contract-only' }))
    const service = { invokeContractOnlyChannel } as never

    setupR8RuntimeHandlers(service)

    const handler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'audit:query')?.[1]
    expect(handler).toBeTypeOf('function')

    handler({}, { confirmedBy: 'vitest', token: 'secret-value' })

    expect(invokeContractOnlyChannel).toHaveBeenCalledWith({
      channel: 'audit:query',
      payload: { confirmedBy: 'vitest', token: 'secret-value' },
      confirmedBy: 'vitest'
    })
  })

  it('routes statusbar config channels through executable handlers before contract-only fallback', async () => {
    const invokeContractOnlyChannel = vi.fn()
    const statusAggregate = vi.fn(() => ({ generatedAt: 1, tiles: [], badges: [], refreshIntervalMs: 1000 }))
    const getStatusbarConfig = vi.fn(() => ({ tiles: [], updatedAt: 1 }))
    const setStatusbarConfig = vi.fn((input: unknown) => input)
    const resetStatusbarConfig = vi.fn(() => ({ tiles: [], updatedAt: 2 }))
    const startTopologySnapshotter = vi.fn()
    const service = {
      invokeContractOnlyChannel,
      statusAggregate,
      getStatusbarConfig,
      setStatusbarConfig,
      resetStatusbarConfig,
      startStatusAggregator: vi.fn(),
      startTopologySnapshotter,
      dispose: vi.fn()
    } as never

    setupR8RuntimeHandlers(service)

    const handlerFor = (channel: string) => {
      const handler = ipcMainMock.handle.mock.calls.find(([candidate]) => candidate === channel)?.[1]
      if (typeof handler !== 'function') throw new Error(`Missing handler for ${channel}`)
      return handler
    }
    const statusHandler = handlerFor('status:aggregate')
    const getConfigHandler = handlerFor('statusbar:get-config')
    const setConfigHandler = handlerFor('statusbar:set-config')
    const resetHandler = handlerFor('statusbar:reset')

    expect(statusHandler).toBeTypeOf('function')
    expect(getConfigHandler).toBeTypeOf('function')
    expect(setConfigHandler).toBeTypeOf('function')
    expect(resetHandler).toBeTypeOf('function')

    await statusHandler({}, undefined)
    await getConfigHandler({}, undefined)
    await setConfigHandler({}, {
      tiles: [{
        id: 'cpu',
        label: 'CPU',
        value: 1,
        tone: 'neutral',
        source: 'vitest',
        updatedAt: 1,
        visible: true,
        order: 0,
        align: 'left'
      }],
      updatedAt: 1
    })
    await resetHandler({}, { confirmedBy: 'vitest' })

    expect(statusAggregate).toHaveBeenCalledTimes(1)
    expect(getStatusbarConfig).toHaveBeenCalledTimes(1)
    expect(setStatusbarConfig).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: 1 }))
    expect(resetStatusbarConfig).toHaveBeenCalledWith({ confirmedBy: 'vitest' })
    expect(startTopologySnapshotter).toHaveBeenCalledTimes(1)
    expect(invokeContractOnlyChannel).not.toHaveBeenCalled()
  })

  it('routes theme decoration custom SVG and sound channels through executable handlers', async () => {
    const invokeContractOnlyChannel = vi.fn()
    const listThemeDecorations = vi.fn(() => ({ kinds: ['none'], customSvgs: [] }))
    const setThemeDecorationConfig = vi.fn((input: unknown) => input)
    const uploadCustomSvg = vi.fn((input: unknown) => ({ id: '7b83d3ab-a9f0-4d96-95f6-2b1548ebd52a', sanitizedContent: '<svg></svg>', entry: { id: '7b83d3ab-a9f0-4d96-95f6-2b1548ebd52a', name: 'safe.svg', sanitizedContent: '<svg></svg>', uploadedAt: 1, size: 11, hash: 'a'.repeat(64) }, input }))
    const listCustomSvgs = vi.fn(() => ({ items: [] }))
    const removeCustomSvg = vi.fn((input: unknown) => ({ success: true, removed: 1, remaining: 0, input }))
    const setThemeSoundConfig = vi.fn((input: unknown) => ({ success: true, config: input }))
    const getThemeSoundConfig = vi.fn((input: { themeId: string }) => ({ themeId: input.themeId, enabled: false, volume: 0.3, events: {} }))
    const service = {
      invokeContractOnlyChannel,
      listThemeDecorations,
      setThemeDecorationConfig,
      uploadCustomSvg,
      listCustomSvgs,
      removeCustomSvg,
      setThemeSoundConfig,
      getThemeSoundConfig
    } as never

    setupR8RuntimeHandlers(service)

    const handlerFor = (channel: string) => {
      const handler = ipcMainMock.handle.mock.calls.find(([candidate]) => candidate === channel)?.[1]
      if (typeof handler !== 'function') throw new Error(`Missing handler for ${channel}`)
      return handler
    }

    await handlerFor('theme:decoration-list')({}, undefined)
    await handlerFor('theme:decoration-set')({}, { kind: 'grid', opacity: 0.2, positions: ['global-background'], blendMode: 'normal', scale: 1, motionRespect: true })
    await handlerFor('theme:custom-svg-upload')({}, { name: 'safe.svg', content: '<svg></svg>', confirmedBy: 'vitest' })
    await handlerFor('theme:custom-svg-list')({}, undefined)
    await handlerFor('theme:custom-svg-remove')({}, { id: '7b83d3ab-a9f0-4d96-95f6-2b1548ebd52a', confirmedBy: 'vitest' })
    await handlerFor('theme:sound-config')({}, { themeId: 'cyberpunk', enabled: true, volume: 0.3, events: { hover: 'file:///hover.mp3' } })
    await handlerFor('theme:sound-config-get')({}, { themeId: 'cyberpunk' })

    expect(listThemeDecorations).toHaveBeenCalledTimes(1)
    expect(setThemeDecorationConfig).toHaveBeenCalledWith(expect.objectContaining({ kind: 'grid' }))
    expect(uploadCustomSvg).toHaveBeenCalledWith(expect.objectContaining({ name: 'safe.svg' }))
    expect(listCustomSvgs).toHaveBeenCalledTimes(1)
    expect(removeCustomSvg).toHaveBeenCalledWith(expect.objectContaining({ confirmedBy: 'vitest' }))
    expect(setThemeSoundConfig).toHaveBeenCalledWith(expect.objectContaining({ themeId: 'cyberpunk' }))
    expect(getThemeSoundConfig).toHaveBeenCalledWith({ themeId: 'cyberpunk' })
    expect(invokeContractOnlyChannel).not.toHaveBeenCalled()
  })

  it('routes R8.B drawer channels through executable handlers', async () => {
    const getDrawerState = vi.fn(() => [])
    const setDrawerState = vi.fn((input: unknown) => input)
    const saveDrawerLayout = vi.fn((input: { name: string }) => ({ name: input.name, states: [], savedAt: 1 }))
    const loadDrawerLayout = vi.fn((input: { name: string }) => ({ name: input.name, states: [], savedAt: 1 }))
    const listDrawerLayouts = vi.fn(() => [])
    const morphDrawerToPopout = vi.fn(async () => ({ popoutId: 'popout-drawer' }))
    const morphPopoutToDrawer = vi.fn(() => ({ drawerState: { slot: 'bottom', open: true, contentId: 'observability', updatedAt: 1 } }))
    const isTrustedRendererSender = vi.fn(() => true)
    const isPopoutMutationSender = vi.fn(() => true)
    const service = {
      getDrawerState,
      setDrawerState,
      saveDrawerLayout,
      loadDrawerLayout,
      listDrawerLayouts,
      morphDrawerToPopout,
      morphPopoutToDrawer,
      isTrustedRendererSender,
      isPopoutMutationSender
    } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const event = { sender: { id: 1701 } }
    handler('drawer:get-state')?.(event)
    handler('drawer:set-state')?.(event, { slot: 'right', open: true })
    handler('drawer:save-layout')?.(event, { name: 'debug' })
    handler('drawer:load-layout')?.(event, { name: 'debug' })
    handler('drawer:list-layouts')?.(event)
    await handler('drawer:morph-to-popout')?.(event, { slot: 'right', contentId: 'monitor.port-detail' })
    handler('drawer:morph-from-popout')?.(event, { popoutId: 'popout-drawer', slot: 'bottom' })

    expect(getDrawerState).toHaveBeenCalledTimes(1)
    expect(setDrawerState).toHaveBeenCalledWith({ slot: 'right', open: true })
    expect(saveDrawerLayout).toHaveBeenCalledWith({ name: 'debug' })
    expect(loadDrawerLayout).toHaveBeenCalledWith({ name: 'debug' })
    expect(listDrawerLayouts).toHaveBeenCalledTimes(1)
    expect(morphDrawerToPopout).toHaveBeenCalledWith({ slot: 'right', contentId: 'monitor.port-detail' })
    expect(morphPopoutToDrawer).toHaveBeenCalledWith({ popoutId: 'popout-drawer', slot: 'bottom' })
    expect(isTrustedRendererSender).toHaveBeenCalledWith(1701)
    expect(isPopoutMutationSender).toHaveBeenCalledWith('popout-drawer', 1701)
  })

  it('rejects exact drawer detail handoff from a foreign popout before mutation', () => {
    const morphDrawerToPopout = vi.fn()
    setupR8RuntimeHandlers({ isTrustedRendererSender: () => true, isMainRendererSender: () => false, morphDrawerToPopout } as never)
    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'drawer:morph-to-popout')?.[1]
    expect(() => handler({ sender: { id: 1705 } }, {
      slot: 'right', contentId: 'monitor.process-detail', detailSelection: { target: { kind: 'process', pid: 4242, processStartedAt: 1_000 }, selectionRevision: 10 }
    })).toThrow('E_FORBIDDEN')
    expect(morphDrawerToPopout).not.toHaveBeenCalled()
  })

  it('rejects legacy port popout resolution from a non-main renderer', () => {
    const openPortPopout = vi.fn()
    setupR8RuntimeHandlers({
      isTrustedRendererSender: vi.fn(() => true),
      isMainRendererSender: vi.fn(() => false),
      openPortPopout
    } as never)
    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'port:popout-open')?.[1]

    expect(() => handler?.(
      { sender: { id: 1705 } },
      { port: 3000, pid: 1234, trigger: 'click', mode: 'floating' }
    )).toThrow('E_FORBIDDEN:port popout sender')
    expect(openPortPopout).not.toHaveBeenCalled()
  })

  it.each([
    'E_VALIDATION:drawer popout is missing canonical handoff state',
    'E_VALIDATION:drawer slot does not match original handoff slot',
    'E_VALIDATION:drawer target does not match canonical handoff content'
  ])('propagates drawer return trust-boundary rejection without a fallback mutation: %s', async expectedError => {
    const morphPopoutToDrawer = vi.fn().mockRejectedValue(new Error(expectedError))
    const isPopoutMutationSender = vi.fn(() => true)
    setupR8RuntimeHandlers({ morphPopoutToDrawer, isPopoutMutationSender } as never)
    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'drawer:morph-from-popout')?.[1]
    const input = { popoutId: 'popout-drawer', slot: 'bottom' }

    await expect(handler({ sender: { id: 1701 } }, input)).rejects.toThrow(expectedError)

    expect(isPopoutMutationSender).toHaveBeenCalledWith(input.popoutId, 1701)
    expect(morphPopoutToDrawer).toHaveBeenCalledOnce()
    expect(morphPopoutToDrawer).toHaveBeenCalledWith(input)
  })

  it('routes command URI resolution through an executable handler', () => {
    const resolveCommandUri = vi.fn((input: unknown) => ({ resolved: input }))
    const service = { resolveCommandUri } as never

    setupR8RuntimeHandlers(service)

    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'command:resolve-uri')?.[1]
    handler?.({}, { uri: 'devhub://port/3000' })

    expect(resolveCommandUri).toHaveBeenCalledWith({ uri: 'devhub://port/3000' })
  })

  it('routes OS protocol registration through an executable command handler', () => {
    const registerOsProtocol = vi.fn((input: unknown) => ({ success: true, registered: true, input }))
    const service = { registerOsProtocol } as never

    setupR8RuntimeHandlers(service)

    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'command:register-os-protocol')?.[1]
    handler?.({}, { register: true, confirmedBy: 'vitest' })

    expect(registerOsProtocol).toHaveBeenCalledWith({ register: true, confirmedBy: 'vitest' })
  })

  it('routes dashboard layout and widget morph channels through executable handlers', () => {
    const getDashboardLayout = vi.fn((input: unknown) => ({ layout: input }))
    const saveDashboardLayout = vi.fn((input: unknown) => ({ success: true, layout: input }))
    const listDashboardPresets = vi.fn(() => ({ names: ['default'] }))
    const deleteDashboardPreset = vi.fn((input: unknown) => ({ success: true, input }))
    const resetDashboardLayout = vi.fn((input: unknown) => ({ layout: input }))
    const morphDashboardWidgetToDrawer = vi.fn((input: unknown) => ({ drawerState: {}, layout: input }))
    const service = {
      getDashboardLayout,
      saveDashboardLayout,
      listDashboardPresets,
      deleteDashboardPreset,
      resetDashboardLayout,
      morphDashboardWidgetToDrawer
    } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    handler('dashboard:get-layout')?.({}, { name: 'default' })
    handler('dashboard:save-layout')?.({}, { name: 'default', layouts: { xs: [], sm: [], md: [], lg: [], xl: [] } })
    handler('dashboard:list-presets')?.({})
    handler('dashboard:delete-preset')?.({}, { name: 'debug', confirmedBy: 'vitest' })
    handler('dashboard:reset')?.({}, { preset: 'minimal', confirmedBy: 'vitest' })
    handler('dashboard:morph-widget-to-drawer')?.({}, { widgetInstanceId: 'widget-process-summary', slot: 'right' })

    expect(getDashboardLayout).toHaveBeenCalledWith({ name: 'default' })
    expect(saveDashboardLayout).toHaveBeenCalledWith({ name: 'default', layouts: { xs: [], sm: [], md: [], lg: [], xl: [] } })
    expect(listDashboardPresets).toHaveBeenCalledTimes(1)
    expect(deleteDashboardPreset).toHaveBeenCalledWith({ name: 'debug', confirmedBy: 'vitest' })
    expect(resetDashboardLayout).toHaveBeenCalledWith({ preset: 'minimal', confirmedBy: 'vitest' })
    expect(morphDashboardWidgetToDrawer).toHaveBeenCalledWith({ widgetInstanceId: 'widget-process-summary', slot: 'right' })
  })

  it('routes process tree and treemap channels through executable handlers', () => {
    const processTree = vi.fn((input: unknown) => ({ tree: input }))
    const processTreeChildren = vi.fn((input: unknown) => ({ children: [input] }))
    const processTreemapData = vi.fn((input: unknown) => ({ nodes: [], totalRss: 0, width: 960, height: 540, groupBy: 'parent', colorBy: 'exe', input }))
    const setProcessViewMode = vi.fn((input: unknown) => ({ success: true, input }))
    const service = { processTree, processTreeChildren, processTreemapData, setProcessViewMode } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    handler('process:tree')?.({}, { maxDepth: 3 })
    handler('process:tree-children')?.({}, { pid: 100 })
    handler('process:treemap-data')?.({}, { groupBy: 'parent', colorBy: 'rss', width: 800, height: 400 })
    handler('process:view-mode-set')?.({}, { mode: 'treemap' })

    expect(processTree).toHaveBeenCalledWith({ maxDepth: 3 })
    expect(processTreeChildren).toHaveBeenCalledWith({ pid: 100 })
    expect(processTreemapData).toHaveBeenCalledWith({ groupBy: 'parent', colorBy: 'rss', width: 800, height: 400 })
    expect(setProcessViewMode).toHaveBeenCalledWith({ mode: 'treemap' })
  })

  it('routes DAG build, cycle, export, layer, and ready channels through executable handlers', () => {
    const buildDag = vi.fn(() => ({ sessionId: 'dag-ipc', layers: [['A']] }))
    const detectDagCycle = vi.fn(() => ({ hasCycle: false, cycles: [] }))
    const exportDag = vi.fn(() => ({ content: 'graph TD', mimeType: 'text/vnd.mermaid' }))
    const dagLayer = vi.fn(() => ({ taskIds: ['A'] }))
    const checkDagReady = vi.fn(() => ({ ready: true, blockers: [] }))
    const service = { buildDag, detectDagCycle, exportDag, dagLayer, checkDagReady } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    handler('dag:build')?.({}, { rows: [{ taskId: 'A' }] })
    handler('dag:detect-cycle')?.({}, { rows: [{ taskId: 'A' }] })
    handler('dag:export')?.({}, { sessionId: 'dag-ipc', format: 'mermaid' })
    handler('dag:layer')?.({}, { sessionId: 'dag-ipc', layerIndex: 0 })
    handler('dag:check-ready')?.({}, { sessionId: 'dag-ipc', taskId: 'A' })

    expect(buildDag).toHaveBeenCalledWith({ rows: [{ taskId: 'A' }] })
    expect(detectDagCycle).toHaveBeenCalledWith({ rows: [{ taskId: 'A' }] })
    expect(exportDag).toHaveBeenCalledWith({ sessionId: 'dag-ipc', format: 'mermaid' })
    expect(dagLayer).toHaveBeenCalledWith({ sessionId: 'dag-ipc', layerIndex: 0 })
    expect(checkDagReady).toHaveBeenCalledWith({ sessionId: 'dag-ipc', taskId: 'A' })
  })


  it('routes R8.C spec-36..39 resilience channels through executable handlers', async () => {
    const previewDiagnosticPack = vi.fn(async () => ({ sections: [], totalEstimatedSize: 0 }))
    const listDiagnosticRedactionRules = vi.fn(() => ({ defaults: [], custom: [] }))
    const captureDiagnosticScreenshot = vi.fn(async () => ({ success: false, mode: 'main-window', sizeBytes: 0, warning: 'no window', capturedAt: 1 }))
    const listDiagnosticPacks = vi.fn(() => ({ packs: [] }))
    const requestPermission = vi.fn(() => ({ grantId: '11111111-1111-4111-8111-111111111111' }))
    const checkPermission = vi.fn(() => ({ granted: true, reason: 'active' }))
    const revokePermissionGrant = vi.fn(() => ({ success: true, revokedCount: 1 }))
    const revokeAllPermissionGrants = vi.fn(() => ({ success: true, revokedCount: 1 }))
    const listActivePermissionGrants = vi.fn(() => [])
    const configurePermissionPolicy = vi.fn(() => ({ success: true }))
    const permissionExpiryStreamPayload = vi.fn(() => ({ grants: [], emittedAt: 1 }))
    const cloudSyncStatus = vi.fn(() => ({ enabled: false, errorCode: 'E_FEATURE_DEFERRED' }))
    const triggerCloudSync = vi.fn(() => ({ success: false, errorCode: 'E_FEATURE_DEFERRED', scheduledRelease: 'R9', enabled: false }))
    const listRemoteCloudSkills = vi.fn(() => ({ skills: [], notice: 'feature deferred to R9' }))
    const ocrCapabilities = vi.fn(() => ({ enabled: false, reason: 'NO-OCR-INTEGRATION constraint', futureRelease: null }))
    const recognizeOcr = vi.fn(() => ({ success: false, code: 'E_OCR_DISABLED', errorCode: 'E_OCR_DISABLED', blocks: [] }))
    const listOcrSupportedLanguages = vi.fn(() => ({ languages: [], notice: 'OCR disabled', enabled: false }))
    const service = {
      previewDiagnosticPack,
      listDiagnosticRedactionRules,
      captureDiagnosticScreenshot,
      listDiagnosticPacks,
      requestPermission,
      checkPermission,
      revokePermissionGrant,
      revokeAllPermissionGrants,
      listActivePermissionGrants,
      configurePermissionPolicy,
      permissionExpiryStreamPayload,
      cloudSyncStatus,
      triggerCloudSync,
      listRemoteCloudSkills,
      ocrCapabilities,
      recognizeOcr,
      listOcrSupportedLanguages
    } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    await handler('diagnostic:preview')?.({}, { sectionsIncluded: ['system-info'], includeScreenshots: false })
    await handler('diagnostic:list-redaction-rules')?.({})
    await handler('diagnostic:capture-screenshot')?.({}, { mode: 'main-window' })
    await handler('diagnostic:list-packs')?.({})
    await handler('permission:request')?.({}, { op: 'inject', scope: {}, confirmedBy: 'vitest' })
    await handler('permission:check')?.({}, { op: 'inject', scope: {} })
    await handler('permission:revoke')?.({}, { grantId: '11111111-1111-4111-8111-111111111111', confirmedBy: 'vitest' })
    await handler('permission:revoke-all')?.({}, { confirmedBy: 'vitest' })
    await handler('permission:list-active')?.({})
    await handler('permission:configure-policy')?.({}, { op: 'inject', confirmedBy: 'vitest' })
    await handler('permission:expiry-stream')?.({})
    await handler('skill:cloud-sync-status')?.({})
    await handler('skill:cloud-sync-trigger')?.({}, { direction: 'push', conflictPolicy: 'local-wins' })
    await handler('skill:cloud-sync-list-remote')?.({})
    await handler('ocr:capabilities')?.({})
    await handler('ocr:recognize')?.({}, { imageBase64: 'abc', languages: ['eng'] })
    await handler('ocr:list-supported-languages')?.({})

    expect(previewDiagnosticPack).toHaveBeenCalledWith({ sectionsIncluded: ['system-info'], includeScreenshots: false, screenshotMode: 'main-window', redactionLevel: 'aggressive', customRedactionRules: [] })
    expect(requestPermission).toHaveBeenCalledWith({ op: 'inject', scope: {}, confirmedBy: 'vitest' })
    expect(triggerCloudSync).toHaveBeenCalledWith({ direction: 'push', conflictPolicy: 'local-wins' })
    expect(recognizeOcr).toHaveBeenCalledWith({ imageBase64: 'abc', languages: ['eng'], rotateAuto: true })
  })


  it('routes recording engine channels through executable handlers', async () => {
    const startRecording = vi.fn(async () => ({ recordingId: '11111111-1111-4111-8111-111111111111' }))
    const stopRecording = vi.fn(async () => ({ status: 'stopped' }))
    const listRecordings = vi.fn(async () => [])
    const getRecordingManifest = vi.fn(async () => ({ success: true, manifest: null }))
    const getRecordingEvents = vi.fn(async () => [])
    const getRecordingReplayState = vi.fn(async () => ({ recordingId }))
    const getRecordingEventsWindow = vi.fn(async () => [])
    const getRecordingCast = vi.fn(async () => ({ cast: { version: 2, width: 120, height: 40, timestamp: 1, events: [] } }))
    const listRecordingAnchors = vi.fn(async () => ({ anchors: [] }))
    const getRecordingScreenshot = vi.fn(async () => ({ filePath: 'shot.png', width: 1, height: 1, eventTs: 1, sizeBytes: 67 }))
    const getRecordingFsSnapshotAt = vi.fn(async () => ({ recordingId, cursorTs: 1, tree: [] }))
    const exportRecordingAsciinema = vi.fn(async () => ({ filePath: 'recording.cast' }))
    const exportRecordingZip = vi.fn(async () => ({ filePath: 'recording.zip' }))
    const deleteRecording = vi.fn(async () => ({ deleted: true }))
    const service = { startRecording, stopRecording, listRecordings, getRecordingManifest, getRecordingEvents, getRecordingReplayState, getRecordingEventsWindow, getRecordingCast, listRecordingAnchors, getRecordingScreenshot, getRecordingFsSnapshotAt, exportRecordingAsciinema, exportRecordingZip, deleteRecording } as never
    const recordingId = '11111111-1111-4111-8111-111111111111'
    const sessionId = '22222222-2222-4222-8222-222222222222'

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    await handler('recording:start')?.({}, { sessionId, taskId: 'task-1', cwd: 'C:/repo', enabledStreams: ['stdout'], confirmedBy: 'vitest' })
    await handler('recording:stop')?.({}, { recordingId, confirmedBy: 'vitest' })
    await handler('recording:list')?.({}, { sessionId })
    await handler('recording:get-manifest')?.({}, { recordingId })
    await handler('recording:get-events')?.({}, { recordingId, kind: 'stdout' })
    await handler('recording:get-replay-state')?.({}, { recordingId, speed: 2 })
    await handler('recording:get-events-window')?.({}, { recordingId, sinceTs: 1, untilTs: 2, kinds: ['stdout'] })
    await handler('recording:get-cast')?.({}, { recordingId })
    await handler('recording:list-anchors')?.({}, { recordingId })
    await handler('recording:get-screenshot')?.({}, { recordingId, ts: 1 })
    await handler('recording:get-fs-snapshot-at')?.({}, { recordingId, ts: 1 })
    await handler('recording:export-asciinema')?.({}, { recordingId, outPath: 'recording.cast' })
    await handler('recording:export-zip')?.({}, { recordingId, outPath: 'recording.zip', redact: true })
    await handler('recording:delete')?.({}, { recordingId, confirmedBy: 'vitest' })

    expect(startRecording).toHaveBeenCalledWith({ sessionId, taskId: 'task-1', cwd: 'C:/repo', enabledStreams: ['stdout'], confirmedBy: 'vitest' })
    expect(stopRecording).toHaveBeenCalledWith({ recordingId, confirmedBy: 'vitest' })
    expect(listRecordings).toHaveBeenCalledWith({ sessionId })
    expect(getRecordingManifest).toHaveBeenCalledWith({ recordingId })
    expect(getRecordingEvents).toHaveBeenCalledWith({ recordingId, kind: 'stdout' })
    expect(getRecordingReplayState).toHaveBeenCalledWith({ recordingId, speed: 2 })
    expect(getRecordingEventsWindow).toHaveBeenCalledWith({ recordingId, sinceTs: 1, untilTs: 2, kinds: ['stdout'] })
    expect(getRecordingCast).toHaveBeenCalledWith({ recordingId })
    expect(listRecordingAnchors).toHaveBeenCalledWith({ recordingId })
    expect(getRecordingScreenshot).toHaveBeenCalledWith({ recordingId, ts: 1 })
    expect(getRecordingFsSnapshotAt).toHaveBeenCalledWith({ recordingId, ts: 1 })
    expect(exportRecordingAsciinema).toHaveBeenCalledWith({ recordingId, outPath: 'recording.cast' })
    expect(exportRecordingZip).toHaveBeenCalledWith({ recordingId, outPath: 'recording.zip', redact: true })
    expect(deleteRecording).toHaveBeenCalledWith({ recordingId, confirmedBy: 'vitest' })
  })

  it('routes spec-24 topology graph channels through executable handlers', async () => {
    const buildGlobalTopology = vi.fn(async () => ({ snapshotId: '11111111-1111-4111-8111-111111111111' }))
    const getNetworkTopology = vi.fn(async () => ({ slice: { graphKind: 'network-topology' } }))
    const getNeuralTopology = vi.fn(async () => ({ slice: { graphKind: 'neural-relationship' } }))
    const saveTopologySnapshot = vi.fn(async () => ({ saved: true, path: 'topology-snapshots/a.json' }))
    const listTopologySnapshots = vi.fn(async () => [])
    const exportTopology = vi.fn(async () => ({ content: 'graph TD', mimeType: 'text/plain', encoding: 'utf8' }))
    const warmTopologyScopes = vi.fn(async () => ({ warmed: 1 }))
    const topologyFullscreen = vi.fn(async () => ({ slice: { scope: 'global' } }))
    const auditAttachedTopologyFavoriteChange = vi.fn(async (input: unknown) => ({ success: true, input }))
    const service = { buildGlobalTopology, getNetworkTopology, getNeuralTopology, saveTopologySnapshot, listTopologySnapshots, exportTopology, warmTopologyScopes, topologyFullscreen, auditAttachedTopologyFavoriteChange } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    await handler('topology:global:get-fullscreen')?.({}, { scope: 'global' })
    await handler('topology:build-global-graph')?.({}, { graphKind: 'flow' })
    await handler('topology:network')?.({}, { scope: 'process', targetIds: [1234] })
    await handler('topology:neural')?.({}, { scope: 'process', targetIds: [1234] })
    await handler('topology:save-snapshot')?.({}, { snapshotId: '11111111-1111-4111-8111-111111111111', label: 'x', confirmedBy: 'vitest' })
    await handler('topology:list-snapshots')?.({})
    await handler('topology:export')?.({}, { snapshotId: '11111111-1111-4111-8111-111111111111', format: 'mermaid' })
    await handler('topology:warm-scope-global')?.({}, { scopes: [{ graphKind: 'network-topology' }] })
    await handler('topology:attached:favorite-change')?.({}, {
      action: 'pin',
      favorite: { label: 'process:1234', scope: 'process', targetId: 1234, graphKind: 'network-topology', pinnedAt: 1713830400000 },
      previousFavoriteCount: 0,
      nextFavoriteCount: 1,
      selectedNodeId: 'process-1234'
    })

    expect(topologyFullscreen).toHaveBeenCalledWith({ scope: 'global' })
    expect(buildGlobalTopology).toHaveBeenCalledWith({ graphKind: 'flow' })
    expect(getNetworkTopology).toHaveBeenCalledWith({ scope: 'process', targetIds: [1234] })
    expect(getNeuralTopology).toHaveBeenCalledWith({ scope: 'process', targetIds: [1234] })
    expect(saveTopologySnapshot).toHaveBeenCalledWith({ snapshotId: '11111111-1111-4111-8111-111111111111', label: 'x', confirmedBy: 'vitest' })
    expect(listTopologySnapshots).toHaveBeenCalledTimes(1)
    expect(exportTopology).toHaveBeenCalledWith({ snapshotId: '11111111-1111-4111-8111-111111111111', format: 'mermaid' })
    expect(warmTopologyScopes).toHaveBeenCalledWith({ scopes: [{ graphKind: 'network-topology' }] })
    expect(auditAttachedTopologyFavoriteChange).toHaveBeenCalledWith({
      action: 'pin',
      favorite: { label: 'process:1234', scope: 'process', targetId: 1234, graphKind: 'network-topology', pinnedAt: 1713830400000 },
      previousFavoriteCount: 0,
      nextFavoriteCount: 1,
      selectedNodeId: 'process-1234'
    })
  })

  it('routes CSV lock, save, and template editor channels through executable handlers', async () => {
    const listCsvTemplates = vi.fn(() => [])
    const saveCsvTemplate = vi.fn(() => ({ template: { id: 'tpl-1', name: 'block' } }))
    const deleteCsvTemplate = vi.fn(() => ({ success: true, deleted: 1, id: 'tpl-1' }))
    const lockCsv = vi.fn(() => ({ acquired: true, csvPath: 'tasks.csv' }))
    const unlockCsv = vi.fn(() => ({ released: true, csvPath: 'tasks.csv' }))
    const saveCsv = vi.fn(() => ({ success: true, cycleDetected: false, rowCount: 1, csvPath: 'tasks.csv' }))
    const csvLockStatus = vi.fn(() => ({ locked: true, csvPath: 'tasks.csv' }))
    const service = { listCsvTemplates, saveCsvTemplate, deleteCsvTemplate, lockCsv, unlockCsv, saveCsv, csvLockStatus } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    handler('csv:list-templates')?.({}, { source: 'user' })
    handler('csv:save-template')?.({}, { name: 'block', rowTemplate: { taskId: 'A' }, confirmedBy: 'vitest' })
    handler('csv:delete-template')?.({}, { id: 'tpl-1', confirmedBy: 'vitest' })
    await handler('csv:lock')?.({}, { csvPath: 'tasks.csv', confirmedBy: 'vitest' })
    await handler('csv:unlock')?.({}, { csvPath: 'tasks.csv', confirmedBy: 'vitest' })
    await handler('csv:save')?.({}, { csvPath: 'tasks.csv', rows: [], confirmedBy: 'vitest' })
    await handler('csv:lock-status-stream')?.({}, { csvPath: 'tasks.csv' })

    expect(listCsvTemplates).toHaveBeenCalledWith({ source: 'user' })
    expect(saveCsvTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: 'block', rowTemplate: expect.objectContaining({ taskId: 'A' }), confirmedBy: 'vitest' }))
    expect(deleteCsvTemplate).toHaveBeenCalledWith({ id: 'tpl-1', confirmedBy: 'vitest' })
    expect(lockCsv).toHaveBeenCalledWith({ csvPath: 'tasks.csv', confirmedBy: 'vitest' })
    expect(unlockCsv).toHaveBeenCalledWith({ csvPath: 'tasks.csv', confirmedBy: 'vitest' })
    expect(saveCsv).toHaveBeenCalledWith({ csvPath: 'tasks.csv', rows: [], confirmedBy: 'vitest' })
    expect(csvLockStatus).toHaveBeenCalledWith({ csvPath: 'tasks.csv' })
  })

  it('routes CSV launch runner and session controls through executable handlers', async () => {
    const getCsvRunnerInfo = vi.fn(() => ({ available: true, version: '1.0.0', details: {} }))
    const launchCsv = vi.fn(() => ({ success: true }))
    const pauseCsvSessionForSender = vi.fn(() => ({ success: true }))
    const resumeCsvSessionForSender = vi.fn(() => ({ success: true }))
    const abortCsvSessionForSender = vi.fn(() => ({ success: true }))
    const listCsvSessionsForSender = vi.fn(() => [])
    const service = { getCsvRunnerInfo, launchCsv, pauseCsvSessionForSender, resumeCsvSessionForSender, abortCsvSessionForSender, listCsvSessionsForSender } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const event = { sender: { id: 1701 } }
    await handler('csv:get-runner-info')?.({}, { kind: 'python' })
    await handler('csv:launch')?.({}, { csvPath: 'tasks.csv', runner: 'devhub', confirmedBy: 'vitest' })
    await handler('csv:pause')?.(event, { sessionId: 'session-1', confirmedBy: 'vitest' })
    await handler('csv:resume')?.(event, { sessionId: 'session-1', confirmedBy: 'vitest' })
    await handler('csv:abort')?.(event, { sessionId: 'session-1', confirmedBy: 'vitest' })
    await handler('csv:list-sessions')?.(event)

    expect(getCsvRunnerInfo).toHaveBeenCalledWith({ kind: 'python' })
    expect(launchCsv).toHaveBeenCalledWith({ csvPath: 'tasks.csv', runner: 'devhub', confirmedBy: 'vitest' })
    expect(pauseCsvSessionForSender).toHaveBeenCalledWith(1701, { sessionId: 'session-1', confirmedBy: 'vitest' })
    expect(resumeCsvSessionForSender).toHaveBeenCalledWith(1701, { sessionId: 'session-1', confirmedBy: 'vitest' })
    expect(abortCsvSessionForSender).toHaveBeenCalledWith(1701, { sessionId: 'session-1', confirmedBy: 'vitest' })
    expect(listCsvSessionsForSender).toHaveBeenCalledWith(1701)
  })

  it('routes Gemini parser stat and rule reload channels through executable handlers', () => {
    const getGeminiPatternStat = vi.fn(() => ({ totalLines: 0, unmatchedRatio: 0 }))
    const reloadGeminiRules = vi.fn(() => ({ success: true, applied: 1 }))
    const service = { getGeminiPatternStat, reloadGeminiRules } as never

    setupR8RuntimeHandlers(service)

    const statHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ai:gemini-pattern-stat')?.[1]
    const reloadHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ai:gemini-rule-reload')?.[1]

    expect(statHandler).toBeTypeOf('function')
    expect(reloadHandler).toBeTypeOf('function')
    statHandler({}, { instanceId: 'gemini-ipc' })
    reloadHandler({}, { rules: [{ kind: 'thinking', regex: 'Waiting', confidence: 0.7 }], confirmedBy: 'vitest' })

    expect(getGeminiPatternStat).toHaveBeenCalledWith({ instanceId: 'gemini-ipc' })
    expect(reloadGeminiRules).toHaveBeenCalledWith({ rules: [{ kind: 'thinking', regex: 'Waiting', flags: 'i', confidence: 0.7, ansiStrip: true }], confirmedBy: 'vitest' })
  })

  it('routes Claude cost summary through a concrete executable handler', () => {
    const getClaudeCostSummary = vi.fn(() => ({ totalInputTokens: 10, totalOutputTokens: 8, totalCostUsd: 0.001, durationMs: 1200 }))
    const service = { getClaudeCostSummary } as never

    setupR8RuntimeHandlers(service)

    const handler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ai:claude-cost-summary')?.[1]

    expect(handler).toBeTypeOf('function')
    expect(handler({}, { instanceId: 'claude-ipc' })).toEqual({ totalInputTokens: 10, totalOutputTokens: 8, totalCostUsd: 0.001, durationMs: 1200 })
    expect(getClaudeCostSummary).toHaveBeenCalledWith({ instanceId: 'claude-ipc' })
  })

  it('routes monitor window and popout channels through executable handlers', async () => {
    const openMonitorWindow = vi.fn(async () => ({ success: true, windowId: 'monitor-1' }))
    const closeMonitorWindow = vi.fn(() => ({ success: true }))
    const monitorSnapshot = vi.fn(() => ({ cards: [], collectedAt: 1 }))
    const setMonitorWindowPrefs = vi.fn(() => ({ success: true }))
    const focusMonitorInstance = vi.fn(() => ({ success: true }))
    const openMonitorPopout = vi.fn(async () => ({ success: true, popoutId: 'popout-1' }))
    const closeMonitorPopout = vi.fn(() => ({ success: true }))
    const listMonitorPopouts = vi.fn(() => [])
    const returnMonitorPopoutToMain = vi.fn(() => ({ success: true }))
    const setMonitorPopoutLayoutPreference = vi.fn(() => ({ success: true }))
    const isTrustedRendererSender = vi.fn(() => true)
    const isPopoutMutationSender = vi.fn(() => true)
    const service = {
      openMonitorWindow,
      closeMonitorWindow,
      monitorSnapshot,
      setMonitorWindowPrefs,
      focusMonitorInstance,
      openMonitorPopout,
      closeMonitorPopout,
      listMonitorPopouts,
      returnMonitorPopoutToMain,
      setMonitorPopoutLayoutPreference,
      isTrustedRendererSender,
      isPopoutMutationSender
    } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const trustedEvent = { sender: { id: 7 } }
    await handler('monitor:open')?.(trustedEvent)
    handler('monitor:snapshot')?.({})
    handler('monitor:set-window-prefs')?.(trustedEvent, { alwaysOnTop: true, opacity: 0.7, bounds: { x: 1, y: 2, w: 320, h: 220 }, confirmedBy: 'vitest' })
    handler('monitor:focus-instance')?.(trustedEvent, { tool: 'claude', instanceId: 'claude-ipc' })
    await handler('monitor:popout-open')?.(trustedEvent, { tool: 'claude', layout: 'compact' })
    handler('monitor:popout-close')?.(trustedEvent, { popoutId: 'popout-1' })
    handler('monitor:popout-list')?.({})
    handler('monitor:popout-return-to-main')?.(trustedEvent, { popoutId: 'popout-1' })
    handler('monitor:popout-set-layout')?.(trustedEvent, { popoutId: 'popout-1', layout: 'events-only' })
    handler('monitor:close')?.(trustedEvent)

    expect(openMonitorWindow).toHaveBeenCalledTimes(1)
    expect(monitorSnapshot).toHaveBeenCalledTimes(1)
    expect(setMonitorWindowPrefs).toHaveBeenCalledWith({ alwaysOnTop: true, opacity: 0.7, bounds: { x: 1, y: 2, w: 320, h: 220 }, confirmedBy: 'vitest' })
    expect(focusMonitorInstance).toHaveBeenCalledWith({ tool: 'claude', instanceId: 'claude-ipc' })
    expect(openMonitorPopout).toHaveBeenCalledWith({ tool: 'claude', layout: 'compact' })
    expect(closeMonitorPopout).toHaveBeenCalledWith({ popoutId: 'popout-1' })
    expect(listMonitorPopouts).toHaveBeenCalledTimes(1)
    expect(returnMonitorPopoutToMain).toHaveBeenCalledWith({ popoutId: 'popout-1' })
    expect(setMonitorPopoutLayoutPreference).toHaveBeenCalledWith({ popoutId: 'popout-1', layout: 'events-only' })
    expect(isPopoutMutationSender).toHaveBeenCalledTimes(3)
    expect(isPopoutMutationSender).toHaveBeenNthCalledWith(1, 'popout-1', 7)
    expect(isTrustedRendererSender).toHaveBeenCalledTimes(5)
    expect(isTrustedRendererSender).toHaveBeenCalledWith(7)
    expect(closeMonitorWindow).toHaveBeenCalledTimes(1)
  })

  it('rejects untrusted renderer monitor window mutations before invoking runtime actions', () => {
    const service = {
      isTrustedRendererSender: vi.fn(() => false),
      openMonitorWindow: vi.fn(),
      closeMonitorWindow: vi.fn(),
      setMonitorWindowPrefs: vi.fn(),
      focusMonitorInstance: vi.fn(),
      openMonitorPopout: vi.fn()
    }
    setupR8RuntimeHandlers(service as never)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const foreignEvent = { sender: { id: 88 } }
    const cases = [
      ['monitor:open', undefined],
      ['monitor:close', undefined],
      ['monitor:set-window-prefs', { alwaysOnTop: true, confirmedBy: 'vitest' }],
      ['monitor:focus-instance', { tool: 'codex', instanceId: 'codex-1' }],
      ['monitor:popout-open', { tool: 'codex', layout: 'compact' }]
    ] as const

    for (const [channel, input] of cases) {
      expect(() => handler(channel)?.(foreignEvent, input)).toThrow('E_FORBIDDEN:popout renderer sender')
    }
    expect(service.openMonitorWindow).not.toHaveBeenCalled()
    expect(service.closeMonitorWindow).not.toHaveBeenCalled()
    expect(service.setMonitorWindowPrefs).not.toHaveBeenCalled()
    expect(service.focusMonitorInstance).not.toHaveBeenCalled()
    expect(service.openMonitorPopout).not.toHaveBeenCalled()
  })

  it('rejects sibling monitor popout mutation senders before invoking the target action', () => {
    const closeMonitorPopout = vi.fn()
    const returnMonitorPopoutToMain = vi.fn()
    const setMonitorPopoutLayoutPreference = vi.fn()
    const service = {
      isPopoutMutationSender: vi.fn(() => false),
      closeMonitorPopout,
      returnMonitorPopoutToMain,
      setMonitorPopoutLayoutPreference
    } as never
    setupR8RuntimeHandlers(service)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]

    expect(() => handler('monitor:popout-close')?.({ sender: { id: 88 } }, { popoutId: 'popout-victim' }))
      .toThrow('E_FORBIDDEN:popout mutation sender')
    expect(() => handler('monitor:popout-return-to-main')?.({ sender: { id: 88 } }, { popoutId: 'popout-victim' }))
      .toThrow('E_FORBIDDEN:popout mutation sender')
    expect(() => handler('monitor:popout-set-layout')?.({ sender: { id: 88 } }, { popoutId: 'popout-victim', layout: 'events-only' }))
      .toThrow('E_FORBIDDEN:popout mutation sender')
    expect(closeMonitorPopout).not.toHaveBeenCalled()
    expect(returnMonitorPopoutToMain).not.toHaveBeenCalled()
    expect(setMonitorPopoutLayoutPreference).not.toHaveBeenCalled()
  })

  it('routes BrowserWindow popout lifecycle channels through executable handlers', async () => {
    const createPopout = vi.fn(async () => ({ windowId: 'popout-1' }))
    const closePopout = vi.fn(() => ({ success: true }))
    const listPopoutsForSender = vi.fn(() => [])
    const getPopoutSelfContext = vi.fn((senderId: number) => ({ windowId: 'popout-1', senderId }))
    const openPortPopout = vi.fn(async () => ({ success: true, popoutId: 'popout-port-1' }))
    const closePortPopout = vi.fn(() => ({ success: true, popoutId: 'popout-port-1' }))
    const listPortPopoutsForSender = vi.fn(() => ({ success: true, popouts: [] }))
    const getPortPopoutPosition = vi.fn(() => ({ success: true, port: 3000, position: { x: 24, y: 48 }, size: { width: 320, height: 240 }, updatedAt: 1 }))
    const savePortPopoutPosition = vi.fn(() => ({ success: true, port: 3000, position: { x: 24, y: 48 }, size: { width: 320, height: 240 }, updatedAt: 1 }))
    const pinPortPopout = vi.fn(() => ({ success: true, popoutId: 'popout-port-1', pinned: true }))
    const batchPortPopouts = vi.fn(() => ({ success: true, results: [] }))
    const syncPortPopout = vi.fn(() => ({ success: true, popoutId: 'popout-port-1', key: 'selection', sentWindowIds: [] }))
    const pinPopout = vi.fn(() => ({ windowId: 'popout-1', pinned: true }))
    const controlPopoutWindow = vi.fn(() => ({ success: true, windowId: 'popout-1', action: 'minimize', maximized: false }))
    const isTrustedRendererSender = vi.fn(() => true)
    const isMainRendererSender = vi.fn(() => true)
    const isPopoutMutationSender = vi.fn(() => true)
    const isPopoutBridgeSender = vi.fn(() => true)
    const isPopoutContentReadySender = vi.fn(() => true)
    const handlePopoutBridgeMessage = vi.fn(() => ({ success: true, windowId: 'popout-1', heartbeatAt: 1000, bridgeState: 'connected' }))
    const savePopoutBounds = vi.fn(() => ({ success: true }))
    const movePopoutToMonitor = vi.fn(() => ({ success: true }))
    const service = {
      createPopout,
      closePopout,
      listPopoutsForSender,
      getPopoutSelfContext,
      openPortPopout,
      closePortPopout,
      listPortPopoutsForSender,
      getPortPopoutPosition,
      savePortPopoutPosition,
      pinPortPopout,
      batchPortPopouts,
      syncPortPopout,
      isTrustedRendererSender,
      isMainRendererSender,
      isPopoutMutationSender,
      isPopoutBridgeSender,
      isPopoutContentReadySender,
      handlePopoutBridgeMessage,
      controlPopoutWindow,
      pinPopout,
      savePopoutBounds,
      movePopoutToMonitor
    } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const event = { sender: { id: 1701 } }
    await handler('popout:create')?.(event, { surface: 'port', targetId: 3000, mode: 'browserwindow' })
    handler('popout:close')?.(event, { windowId: 'popout-1' })
    handler('popout:window-control')?.(event, { windowId: 'popout-1', action: 'minimize' })
    handler('popout:list')?.(event)
    handler('popout:get-self-context')?.(event, { popoutId: 'untrusted-sibling-id' })
    await handler('port:popout-open')?.(event, { port: 3000, pid: 1234, trigger: 'click', mode: 'browserwindow' })
    handler('port:popout-close')?.(event, { popoutId: 'popout-port-1', reason: 'user' })
    handler('port:popout-list')?.(event)
    handler('port:popout-position-get')?.({}, { port: 3000 })
    handler('port:popout-position-save')?.(event, { port: 3000, position: { x: 24, y: 48 }, size: { width: 320, height: 240 } })
    handler('port:popout-pin')?.(event, { popoutId: 'popout-port-1', pinned: true })
    handler('port:popout-batch')?.(event, { confirmedBy: 'vitest', operations: [{ popoutId: 'popout-port-1', action: 'pin' }] })
    handler('port:popout-sync')?.(event, { popoutId: 'popout-port-1', key: 'selection', value: { port: 3000 } })
    handler('popout:bridge-message')?.(event, { windowId: 'popout-1', type: 'heartbeat', at: 1000 })
    handler('popout:pin')?.(event, { windowId: 'popout-1', pinned: true })
    handler('popout:save-bounds')?.(event, { windowId: 'popout-1', bounds: { x: 1, y: 2, width: 320, height: 240 } })
    handler('popout:move-to-monitor')?.(event, { windowId: 'popout-1', monitorIndex: 1 })

    expect(createPopout).toHaveBeenCalledWith({
      surface: 'port',
      targetId: 3000,
      mode: 'browserwindow',
      route: '/monitor',
      awaitContentReady: false
    }, 1701, true)
    expect(closePopout).toHaveBeenCalledWith({ windowId: 'popout-1' })
    expect(controlPopoutWindow).toHaveBeenCalledWith({ windowId: 'popout-1', action: 'minimize' })
    expect(listPopoutsForSender).toHaveBeenCalledWith(1701)
    expect(getPopoutSelfContext).toHaveBeenCalledWith(1701)
    expect(openPortPopout).toHaveBeenCalledWith({ port: 3000, pid: 1234, trigger: 'click', mode: 'browserwindow' })
    expect(closePortPopout).toHaveBeenCalledWith({ popoutId: 'popout-port-1', reason: 'user' })
    expect(listPortPopoutsForSender).toHaveBeenCalledWith(1701)
    expect(getPortPopoutPosition).toHaveBeenCalledWith({ port: 3000 })
    expect(savePortPopoutPosition).toHaveBeenCalledWith({ port: 3000, position: { x: 24, y: 48 }, size: { width: 320, height: 240 } })
    expect(pinPortPopout).toHaveBeenCalledWith({ popoutId: 'popout-port-1', pinned: true })
    expect(batchPortPopouts).toHaveBeenCalledWith({ confirmedBy: 'vitest', operations: [{ popoutId: 'popout-port-1', action: 'pin' }] })
    expect(syncPortPopout).toHaveBeenCalledWith({ popoutId: 'popout-port-1', key: 'selection', value: { port: 3000 } })
    expect(isTrustedRendererSender).toHaveBeenCalledWith(1701)
    expect(isMainRendererSender).toHaveBeenCalledWith(1701)
    expect(isPopoutMutationSender).toHaveBeenCalledWith('popout-1', 1701)
    expect(isPopoutBridgeSender).toHaveBeenCalledWith('popout-1', 1701)
    expect(handlePopoutBridgeMessage).toHaveBeenCalledWith({ windowId: 'popout-1', type: 'heartbeat', at: 1000 }, 1701)
    expect(pinPopout).toHaveBeenCalledWith({ windowId: 'popout-1', pinned: true })
    expect(savePopoutBounds).toHaveBeenCalledWith({ windowId: 'popout-1', bounds: { x: 1, y: 2, width: 320, height: 240 } })
    expect(movePopoutToMonitor).toHaveBeenCalledWith({ windowId: 'popout-1', monitorIndex: 1 })
  })

  it('rejects retired local floating requests and does not register demotion channels', () => {
    const createPopout = vi.fn()
    const openPortPopout = vi.fn()
    const setDrawerState = vi.fn()
    setupR8RuntimeHandlers({
      createPopout,
      openPortPopout,
      setDrawerState,
      isTrustedRendererSender: vi.fn(() => true),
      isMainRendererSender: vi.fn(() => true)
    } as never)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === channel)?.[1]
    const event = { sender: { id: 1701 } }

    expect(() => handler('popout:create')?.(event, {
      surface: 'port',
      targetId: 3000,
      mode: 'floating'
    })).toThrow('E_FEATURE_RETIRED:local floating popouts')
    expect(() => handler('port:popout-open')?.(event, {
      port: 3000,
      pid: 1234,
      trigger: 'api',
      mode: 'floating'
    })).toThrow('E_FEATURE_RETIRED:local floating popouts')
    expect(() => handler('popout:create')?.(event, {
      surface: 'port',
      targetId: 'port:3000',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'ownerless' }
      },
      mode: 'browserwindow',
      handoffState: {
        schemaVersion: 1,
        kind: 'port-floating',
        trigger: 'api',
        minimized: false,
        themeIsolated: false,
        syncPolicy: { direction: 'both' }
      }
    })).toThrow('port-floating handoff is retired')
    expect(() => handler('drawer:set-state')?.(event, {
      slot: 'floating',
      open: true,
      contentId: 'monitor.port-detail'
    })).toThrow('E_FEATURE_RETIRED:floating drawer slot')

    expect(createPopout).not.toHaveBeenCalled()
    expect(openPortPopout).not.toHaveBeenCalled()
    expect(setDrawerState).not.toHaveBeenCalled()
    expect(handler('port:popout-demote')).toBeUndefined()
    expect(handler('popout:promote-from-floating')).toBeUndefined()
    expect(handler('popout:demote')).toBeUndefined()
  })

  it.each([
    { label: 'heartbeat', message: { windowId: 'popout-1', type: 'heartbeat', at: 1000 } },
    {
      label: 'content-ready',
      message: {
        windowId: 'popout-1',
        type: 'content-ready',
        transactionId: '11111111-1111-4111-8111-111111111111',
        nonce: '22222222-2222-4222-8222-222222222222',
        handoffRevision: 1,
        handoffHash: 'a'.repeat(64),
        paintedAt: 1000
      }
    }
  ])('rejects a foreign popout $label from a different renderer sender', ({ message }) => {
    const isPopoutBridgeSender = vi.fn(() => false)
    const isPopoutContentReadySender = vi.fn(() => false)
    const handlePopoutBridgeMessage = vi.fn()
    setupR8RuntimeHandlers({ isPopoutBridgeSender, isPopoutContentReadySender, handlePopoutBridgeMessage } as never)

    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'popout:bridge-message')?.[1]

    expect(() => handler({ sender: { id: 1702 } }, message))
      .toThrow('E_FORBIDDEN:popout bridge sender')
    if (message.type === 'content-ready') {
      expect(isPopoutContentReadySender).toHaveBeenCalledWith('popout-1', 1702)
      expect(isPopoutBridgeSender).not.toHaveBeenCalled()
    } else {
      expect(isPopoutBridgeSender).toHaveBeenCalledWith('popout-1', 1702)
      expect(isPopoutContentReadySender).not.toHaveBeenCalled()
    }
    expect(handlePopoutBridgeMessage).not.toHaveBeenCalled()
  })

  it('rejects main-only handoff coordination messages from every renderer sender', () => {
    const handlePopoutBridgeMessage = vi.fn()
    setupR8RuntimeHandlers({ handlePopoutBridgeMessage } as never)
    const handler = ipcMainMock.handle.mock.calls.find(([registered]) => registered === 'popout:bridge-message')?.[1]
    const base = {
      windowId: 'popout-1',
      transactionId: '11111111-1111-4111-8111-111111111111',
      nonce: '22222222-2222-4222-8222-222222222222',
      handoffRevision: 1,
      handoffHash: 'a'.repeat(64)
    }

    for (const message of [
      { ...base, type: 'handoff-rollback' },
      { ...base, type: 'handoff-commit' },
      {
        ...base,
        type: 'handoff-prepare',
        target: {
          kind: 'port',
          protocol: 'TCP',
          localAddress: '127.0.0.1',
          port: 3000,
          owner: { kind: 'ownerless' }
        },
        handoffState: {
          schemaVersion: 1,
          kind: 'port-floating',
          trigger: 'api',
          minimized: false,
          themeIsolated: false,
          syncPolicy: { direction: 'both' }
        },
        bounds: null,
        pinned: false
      }
    ]) {
      expect(() => handler({ sender: { id: 1702 } }, message))
        .toThrow('E_FORBIDDEN:main-only popout bridge message')
    }
    expect(handlePopoutBridgeMessage).not.toHaveBeenCalled()
  })

  it('rejects foreign renderer mutations before any popout or drawer state changes', () => {
    const isTrustedRendererSender = vi.fn(() => false)
    const isMainRendererSender = vi.fn(() => false)
    const isPopoutMutationSender = vi.fn(() => false)
    const isPopoutBridgeSender = vi.fn(() => false)
    const closePopout = vi.fn()
    const controlPopoutWindow = vi.fn()
    const pinPopout = vi.fn()
    const savePopoutBounds = vi.fn()
    const movePopoutToMonitor = vi.fn()
    const morphPopoutToDrawer = vi.fn()
    const handlePopoutBridgeMessage = vi.fn()
    const createPopout = vi.fn()
    setupR8RuntimeHandlers({
      isTrustedRendererSender,
      isMainRendererSender,
      isPopoutMutationSender,
      isPopoutBridgeSender,
      closePopout,
      controlPopoutWindow,
      pinPopout,
      savePopoutBounds,
      movePopoutToMonitor,
      morphPopoutToDrawer,
      handlePopoutBridgeMessage,
      createPopout
    } as never)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === channel)?.[1]
    const foreignEvent = { sender: { id: 1702 } }

    expect(() => handler('popout:create')?.(foreignEvent, {
      surface: 'monitor',
      targetId: 'r8-monitor',
      mode: 'browserwindow'
    })).toThrow('E_FORBIDDEN:popout renderer sender')

    const mutationCases = [
      ['popout:close', { windowId: 'popout-1' }],
      ['popout:window-control', { windowId: 'popout-1', action: 'minimize' }],
      ['popout:save-bounds', { windowId: 'popout-1', bounds: { x: 1, y: 2, width: 320, height: 240 } }],
      ['popout:move-to-monitor', { windowId: 'popout-1', monitorIndex: 0 }],
      ['drawer:morph-from-popout', { popoutId: 'popout-1', slot: 'right' }]
    ] as const
    for (const [channel, input] of mutationCases) {
      expect(() => handler(channel)?.(foreignEvent, input))
        .toThrow('E_FORBIDDEN:popout mutation sender')
    }

    for (const [channel, input] of [
      ['popout:pin', { windowId: 'popout-1', pinned: true }],
      ['popout:bridge-message', { windowId: 'popout-1', type: 'close-request' }]
    ] as const) {
      expect(() => handler(channel)?.(foreignEvent, input))
        .toThrow('E_FORBIDDEN:popout owner sender')
    }

    expect(createPopout).not.toHaveBeenCalled()
    expect(closePopout).not.toHaveBeenCalled()
    expect(controlPopoutWindow).not.toHaveBeenCalled()
    expect(pinPopout).not.toHaveBeenCalled()
    expect(savePopoutBounds).not.toHaveBeenCalled()
    expect(movePopoutToMonitor).not.toHaveBeenCalled()
    expect(morphPopoutToDrawer).not.toHaveBeenCalled()
    expect(handlePopoutBridgeMessage).not.toHaveBeenCalled()
  })

  it('rejects state-bearing mutations from a trusted sibling popout', () => {
    const isTrustedRendererSender = vi.fn(() => true)
    const isMainRendererSender = vi.fn(() => false)
    const isPopoutMutationSender = vi.fn(() => true)
    const isPopoutBridgeSender = vi.fn(() => false)
    const batchPortPopouts = vi.fn()
    const pinPortPopout = vi.fn()
    const syncPortPopout = vi.fn()
    const pinPopout = vi.fn()
    const handlePopoutBridgeMessage = vi.fn()
    setupR8RuntimeHandlers({
      isTrustedRendererSender,
      isMainRendererSender,
      isPopoutMutationSender,
      isPopoutBridgeSender,
      batchPortPopouts,
      pinPortPopout,
      syncPortPopout,
      pinPopout,
      handlePopoutBridgeMessage
    } as never)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === channel)?.[1]
    const siblingEvent = { sender: { id: 1704 } }

    expect(() => handler('port:popout-batch')?.(siblingEvent, {
      confirmedBy: 'vitest',
      operations: [{ popoutId: 'popout-1', action: 'pin' }]
    })).toThrow('E_FORBIDDEN:main renderer sender')

    for (const [channel, input] of [
      ['port:popout-pin', { popoutId: 'popout-1', pinned: true }],
      ['port:popout-sync', { popoutId: 'popout-1', key: 'selection', value: { port: 3000 } }],
      ['popout:pin', { windowId: 'popout-1', pinned: true }],
      ['popout:bridge-message', { windowId: 'popout-1', type: 'sync', key: 'selection', value: { port: 3000 } }]
    ] as const) {
      expect(() => handler(channel)?.(siblingEvent, input))
        .toThrow('E_FORBIDDEN:popout owner sender')
    }

    expect(batchPortPopouts).not.toHaveBeenCalled()
    expect(pinPortPopout).not.toHaveBeenCalled()
    expect(syncPortPopout).not.toHaveBeenCalled()
    expect(pinPopout).not.toHaveBeenCalled()
    expect(handlePopoutBridgeMessage).not.toHaveBeenCalled()
  })

  it('scopes managed terminal list, resume, and session operations to the invoking renderer', async () => {
    const assertManagedTerminalSender = vi.fn()
    const listManagedTerminalsForSender = vi.fn(() => ({ sessions: [], listedAt: 1 }))
    const createManagedTerminalForSender = vi.fn(async () => ({ ok: true, available: true }))
    const resumeCodexManagedTerminal = vi.fn(async () => ({ ok: true, available: true }))
    const readManagedTerminal = vi.fn(() => ({ ok: true }))
    setupR8RuntimeHandlers({
      assertManagedTerminalSender,
      listManagedTerminalsForSender,
      createManagedTerminalForSender,
      resumeCodexManagedTerminal,
      readManagedTerminal
    } as never)
    const handler = (channel: string) => ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === channel)?.[1]
    const event = { sender: { id: 1703 } }
    const ownerTaskId = 'task-codex-owner'
    const sessionId = '11111111-1111-4111-8111-111111111111'

    await handler('terminal:managed-list')?.(event)
    await handler('terminal:managed-create')?.(event, {
      cwd: 'D:/work',
      ownerTaskId,
      toolType: 'codex',
      shell: 'default',
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })
    await handler('terminal:managed-resume-codex')?.(event, {
      ownerTaskId,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest'
    })
    await handler('terminal:managed-read')?.(event, { sessionId, maxChars: 1000 })

    expect(listManagedTerminalsForSender).toHaveBeenCalledWith(1703)
    expect(createManagedTerminalForSender).toHaveBeenCalledWith(1703, expect.objectContaining({
      ownerTaskId,
      cwd: 'D:/work'
    }))
    expect(assertManagedTerminalSender).toHaveBeenNthCalledWith(1, 1703, { ownerTaskId })
    expect(assertManagedTerminalSender).toHaveBeenNthCalledWith(2, 1703, { sessionId })
    expect(resumeCodexManagedTerminal).toHaveBeenCalledWith(expect.objectContaining({ ownerTaskId }))
    expect(readManagedTerminal).toHaveBeenCalledWith({ sessionId, maxChars: 1000 })
  })

  it('passes console tail reads through the invoking renderer scope', async () => {
    const consoleReadTailForSender = vi.fn(async () => ({ ok: true, pid: 4242, text: '' }))
    setupR8RuntimeHandlers({ consoleReadTailForSender } as never)
    const handler = ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === 'console:read-tail')?.[1]

    await handler?.({ sender: { id: 1703 } }, { pid: 4242, lines: 40, maxChars: 10_000 })

    expect(consoleReadTailForSender).toHaveBeenCalledWith(1703, {
      pid: 4242,
      lines: 40,
      maxChars: 10_000
    })
  })

  it('passes CLI session reads through the invoking renderer scope', async () => {
    const listCliSessionsForSender = vi.fn(() => [])
    setupR8RuntimeHandlers({ listCliSessionsForSender } as never)
    const handler = ipcMainMock.handle.mock.calls
      .find(([registered]) => registered === 'cli:get-sessions')?.[1]

    await handler?.({ sender: { id: 1703 } })

    expect(listCliSessionsForSender).toHaveBeenCalledWith(1703)
  })

  it('routes skill library, builtin, and editor channels through executable handlers', async () => {
    const validateSkillYaml = vi.fn(() => ({ success: true }))
    const validateSkillEditor = vi.fn(() => ({ valid: true, yamlErrors: [], schemaErrors: [] }))
    const listBuiltinSkills = vi.fn(() => ({ names: ['code-review'], skills: [] }))
    const forkBuiltinSkill = vi.fn(async () => ({ success: true, newSkillPath: 'skills/my-review' }))
    const builtinReadme = vi.fn(() => ({ success: true, markdown: '# README' }))
    const getSkill = vi.fn(async () => ({ success: true, skill: null }))
    const writeSkill = vi.fn(async () => ({ success: true }))
    const deleteSkill = vi.fn(async () => ({ success: true }))
    const createSkillFromTemplate = vi.fn(async () => ({ filePath: 'skills/my-skill/SKILL.md', skill: null }))
    const installSkillFromPath = vi.fn(async () => ({ success: true }))
    const uninstallSkill = vi.fn(async () => ({ success: true }))
    const reloadSkills = vi.fn(async () => ({ success: true, count: 1 }))
    const listSkills = vi.fn(async () => ({ skills: [], errors: [] }))
    const service = { validateSkillYaml, validateSkillEditor, listBuiltinSkills, forkBuiltinSkill, builtinReadme, getSkill, writeSkill, deleteSkill, createSkillFromTemplate, installSkillFromPath, uninstallSkill, reloadSkills, listSkills } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const skillYaml = ['---', 'name: code-review', '---'].join(String.fromCharCode(10))

    handler('skill:validate-yaml')?.({}, { yaml: skillYaml })
    handler('skill:validate')?.({}, { yaml: skillYaml, body: '', script: '' })
    handler('skill:builtin-list')?.({})
    await handler('skill:builtin-fork')?.({}, { name: 'code-review', targetName: 'my-review', confirmedBy: 'vitest' })
    handler('skill:builtin-readme')?.({}, { name: 'code-review' })
    await handler('skill:get')?.({}, { name: 'code-review' })
    await handler('skill:write')?.({}, { name: 'code-review', text: skillYaml, confirmedBy: 'vitest' })
    await handler('skill:delete')?.({}, { name: 'code-review', confirmedBy: 'vitest' })
    await handler('skill:create-from-template')?.({}, { templateId: 'full', name: 'my-skill', displayName: 'My Skill', confirmedBy: 'vitest' })
    await handler('skill:install-from-path')?.({}, { sourcePath: 'C:/skills/code-review', confirmedBy: 'vitest' })
    await handler('skill:uninstall')?.({}, { name: 'code-review', confirmedBy: 'vitest' })
    await handler('skill:reload')?.({}, { force: true, watch: true })
    await handler('skill:list')?.({})

    expect(validateSkillYaml).toHaveBeenCalledTimes(1)
    expect(validateSkillEditor).toHaveBeenCalledWith({ yaml: skillYaml, body: '', script: '' })
    expect(listBuiltinSkills).toHaveBeenCalledTimes(1)
    expect(forkBuiltinSkill).toHaveBeenCalledWith({ name: 'code-review', targetName: 'my-review', confirmedBy: 'vitest' })
    expect(builtinReadme).toHaveBeenCalledWith({ name: 'code-review' })
    expect(getSkill).toHaveBeenCalledWith({ name: 'code-review' })
    expect(writeSkill).toHaveBeenCalledWith({ name: 'code-review', text: skillYaml, confirmedBy: 'vitest' })
    expect(deleteSkill).toHaveBeenCalledWith({ name: 'code-review', confirmedBy: 'vitest' })
    expect(createSkillFromTemplate).toHaveBeenCalledWith({ templateId: 'full', name: 'my-skill', displayName: 'My Skill', confirmedBy: 'vitest' })
    expect(installSkillFromPath).toHaveBeenCalledWith({ sourcePath: 'C:/skills/code-review', confirmedBy: 'vitest' })
    expect(uninstallSkill).toHaveBeenCalledWith({ name: 'code-review', confirmedBy: 'vitest' })
    expect(reloadSkills).toHaveBeenCalledWith({ force: true, watch: true })
    expect(listSkills).toHaveBeenCalledTimes(1)
  })


  it('routes watchdog supervisor control channels through executable handlers', () => {
    const watchdogSupervisorStatus = vi.fn(() => ({ status: 'not-started' }))
    const watchdogSupervisorRespawn = vi.fn(() => ({ success: false, code: 'E_SPAWN_FAILED' }))
    const watchdogSupervisorInstallService = vi.fn(() => ({ success: false, requiresElevation: true }))
    const watchdogSupervisorUninstallService = vi.fn(() => ({ success: false, requiresElevation: true }))
    const service = { watchdogSupervisorStatus, watchdogSupervisorRespawn, watchdogSupervisorInstallService, watchdogSupervisorUninstallService } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    handler('watchdog-supervisor:status')?.({})
    handler('watchdog-supervisor:respawn')?.({}, { reason: 'manual', confirmedBy: 'vitest' })
    handler('watchdog-supervisor:install-service')?.({}, { confirmAdmin: true, confirmedBy: 'vitest' })
    handler('watchdog-supervisor:uninstall-service')?.({}, { confirmAdmin: true, confirmedBy: 'vitest' })

    expect(watchdogSupervisorStatus).toHaveBeenCalledTimes(1)
    expect(watchdogSupervisorRespawn).toHaveBeenCalledWith({ reason: 'manual', confirmedBy: 'vitest' })
    expect(watchdogSupervisorInstallService).toHaveBeenCalledWith({ confirmAdmin: true, confirmedBy: 'vitest' })
    expect(watchdogSupervisorUninstallService).toHaveBeenCalledWith({ confirmAdmin: true, confirmedBy: 'vitest' })
  })

  it('routes spec-26 attached flow channels through executable handlers', async () => {
    const getAttachedFlow = vi.fn(async () => ({ snapshotId: '11111111-1111-4111-8111-111111111111', nodes: [], edges: [], stats: { totalEvents: 0, failCount: 0, retryCount: 0, avgDurationMs: 0, p95DurationMs: 0 } }))
    const filterAttachedFlow = vi.fn(async () => ({ snapshotId: '22222222-2222-4222-8222-222222222222', nodes: [], edges: [], stats: { totalEvents: 0, failCount: 0, retryCount: 0, avgDurationMs: 0, p95DurationMs: 0 } }))
    const flowScopedStats = vi.fn(async () => ({ totalEvents: 0, failCount: 0, retryCount: 0, avgDurationMs: 0, p95DurationMs: 0 }))
    const exportFlowTimeline = vi.fn(async () => ({ content: 'sequenceDiagram', mimeType: 'text/vnd.mermaid', encoding: 'utf8' }))
    const subscribeFlowEventStream = vi.fn(() => ({ success: true, subscriberId: 'flow-vitest' }))
    const unsubscribeFlowEventStream = vi.fn(() => ({ success: true, subscriberId: 'flow-vitest' }))
    const service = { getAttachedFlow, filterAttachedFlow, flowScopedStats, exportFlowTimeline, subscribeFlowEventStream, unsubscribeFlowEventStream } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    const sender = { id: 26026 }
    await handler('flow:get-attached')?.({}, { scope: 'runtime', windowMs: 1800000 })
    await handler('flow:filter-edges')?.({}, { scope: 'runtime', filter: { kinds: ['task-fail'] } })
    await handler('flow:scoped-stats')?.({}, { scope: 'runtime' })
    await handler('flow:export-timeline')?.({}, { scope: 'runtime', format: 'mermaid-sequence' })
    await handler('flow:event-stream')?.({ sender }, { subscriberId: 'flow-vitest', request: { scope: 'runtime' }, intervalMs: 500 })
    await handler('flow:event-stream:unsubscribe')?.({}, { subscriberId: 'flow-vitest' })

    expect(getAttachedFlow).toHaveBeenCalledWith(expect.objectContaining({ scope: 'runtime', windowMs: 1800000 }))
    expect(filterAttachedFlow).toHaveBeenCalledWith(expect.objectContaining({ filter: { kinds: ['task-fail'] } }))
    expect(flowScopedStats).toHaveBeenCalledWith(expect.objectContaining({ scope: 'runtime' }))
    expect(exportFlowTimeline).toHaveBeenCalledWith(expect.objectContaining({ format: 'mermaid-sequence' }))
    expect(subscribeFlowEventStream).toHaveBeenCalledWith(sender, expect.objectContaining({ subscriberId: 'flow-vitest', intervalMs: 500 }))
    expect(unsubscribeFlowEventStream).toHaveBeenCalledWith({ subscriberId: 'flow-vitest' })
  })


  it('routes spec-27 signal fusion channels through executable handlers', async () => {
    const getSignalContributions = vi.fn(() => ({ instanceId: 'ai-1', contributions: {}, fusedAt: 1 }))
    const getInstanceState = vi.fn(() => ({ instanceId: 'ai-1', state: 'working' }))
    const listWeightProfiles = vi.fn(() => [])
    const fusionConfig = vi.fn(() => ({ algorithm: 'weighted-mean' }))
    const setWeightProfile = vi.fn(() => ({ success: true, normalizedWeights: { cli_parse: 1 } }))
    const listStateRules = vi.fn(() => [])
    const overrideStateRule = vi.fn(() => ({ success: true }))
    const service = { getSignalContributions, getInstanceState, listWeightProfiles, fusionConfig, setWeightProfile, listStateRules, overrideStateRule } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    await handler('ai:get-signal-contributions')?.({}, { instanceId: 'ai-1' })
    await handler('ai:get-instance-state')?.({}, { instanceId: 'ai-1' })
    await handler('ai:list-weight-profiles')?.({})
    await handler('ai:fusion-config')?.({}, { decayEnabled: true, minSourcesForFusion: 2 })
    await handler('ai:set-weight-profile')?.({}, { profileId: 'user-custom', weights: { cli_parse: 0.5, window_title: 0.5 }, confirmedBy: 'vitest' })
    await handler('ai:list-state-rules')?.({})
    await handler('ai:override-rule')?.({}, { ruleId: 'system-dead-implies-task-error', enabled: false, confirmedBy: 'vitest' })

    expect(getSignalContributions).toHaveBeenCalledWith({ instanceId: 'ai-1' })
    expect(getInstanceState).toHaveBeenCalledWith({ instanceId: 'ai-1' })
    expect(listWeightProfiles).toHaveBeenCalledTimes(1)
    expect(fusionConfig).toHaveBeenCalledWith(expect.objectContaining({ decayEnabled: true, minSourcesForFusion: 2 }))
    expect(setWeightProfile).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'user-custom', weights: { cli_parse: 0.5, window_title: 0.5 }, confirmedBy: 'vitest' }))
    expect(listStateRules).toHaveBeenCalledTimes(1)
    expect(overrideStateRule).toHaveBeenCalledWith({ ruleId: 'system-dead-implies-task-error', enabled: false, confirmedBy: 'vitest' })
  })


  it('routes spec-29 feedback loop channels through executable handlers', async () => {
    const reportMisreport = vi.fn(() => ({ id: '00000000-0000-4000-8000-000000000004', weightAdjustments: [] }))
    const listMisreports = vi.fn(() => [])
    const diagnosticExplain = vi.fn(() => ({ instanceId: 'ai-1', currentTaskState: 'idle', topReasons: [], recentTransitions: [], suggestedAction: 'report-misreport' }))
    const resetLearnedWeights = vi.fn(() => ({ success: true, profileResetTo: 'default' }))
    const service = { reportMisreport, listMisreports, diagnosticExplain, resetLearnedWeights } as never

    setupR8RuntimeHandlers(service)

    const handler = (channel: string) => ipcMainMock.handle.mock.calls.find(([registered]) => registered === channel)?.[1]
    await handler('ai:report-misreport')?.({}, { instanceId: 'ai-1', kind: 'false-idle', expectedTaskState: 'running' })
    await handler('ai:list-misreports')?.({}, { since: 1 })
    await handler('ai:get-diagnostic-explain')?.({}, { instanceId: 'ai-1' })
    await handler('ai:reset-learned-weights')?.({}, { confirmedBy: 'vitest' })

    expect(reportMisreport).toHaveBeenCalledWith({ instanceId: 'ai-1', kind: 'false-idle', expectedTaskState: 'running' })
    expect(listMisreports).toHaveBeenCalledWith({ since: 1 })
    expect(diagnosticExplain).toHaveBeenCalledWith({ instanceId: 'ai-1' })
    expect(resetLearnedWeights).toHaveBeenCalledWith({ confirmedBy: 'vitest' })
  })

  it('routes title rule reload through executable handler', () => {
    const reloadTitleRules = vi.fn(() => ({ success: true, applied: 1 }))
    const service = { reloadTitleRules } as never

    setupR8RuntimeHandlers(service)

    const handler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'cli:title-rule-reload')?.[1]
    expect(handler).toBeTypeOf('function')
    handler({}, { rules: [{ tool: 'cursor', regex: 'Cursor Waiting', phase: 'thinking', confidence: 0.6 }], confirmedBy: 'vitest' })

    expect(reloadTitleRules).toHaveBeenCalledWith({ rules: [{ tool: 'cursor', regex: 'Cursor Waiting', flags: 'i', phase: 'thinking', confidence: 0.6 }], confirmedBy: 'vitest' })
  })
})
