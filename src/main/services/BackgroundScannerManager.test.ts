import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import type { AITask, IPCEnvelope, PortInfo, ProcessInfo, ScannerDiff, WindowInfo } from '@shared/types-extended'
import { BackgroundScannerManager } from './BackgroundScannerManager'
import { ScannerCache } from './ScannerCache'
import type { AITaskTracker } from './AITaskTracker'
import type { SystemProcessScanner } from './SystemProcessScanner'
import type { WindowManager } from './WindowManager'

const PROCESS_DIFF_CHANNEL = 'scanner:processes:diff' as const
const PORT_DIFF_CHANNEL = 'scanner:ports:diff' as const

interface BackgroundScannerManagerInternals {
  dispatchDiffEnvelope: (
    channel: typeof PROCESS_DIFF_CHANNEL,
    envelope: IPCEnvelope<ScannerDiff<ProcessInfo>>
  ) => void
  scanProcesses: () => Promise<void>
  scanAITasks: () => Promise<void>
  queueBackgroundScan: (type: 'processes' | 'ports' | 'windows' | 'aiTasks') => Promise<void>
  setupCacheEventForwarding: () => void
}

function createManagerHarness() {
  const cache = new ScannerCache()
  const manager = new BackgroundScannerManager(cache)
  const send = vi.fn()
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: { send }
  } as unknown as BrowserWindow

  manager.setMainWindowGetter(() => fakeWindow)
  ;(manager as unknown as BackgroundScannerManagerInternals).setupCacheEventForwarding()

  return {
    cache,
    manager,
    send,
    internals: manager as unknown as BackgroundScannerManagerInternals
  }
}

function createProcessEnvelope(seq: number): IPCEnvelope<ScannerDiff<ProcessInfo>> {
  return {
    channel: PROCESS_DIFF_CHANNEL,
    seq,
    timestamp: seq * 1_000,
    batch: false,
    partial: true,
    payload: {
      hasChanges: true,
      added: [{ pid: seq, cpu: 1, memory: 10 } as ProcessInfo],
      removed: [],
      updated: []
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(finish => { resolve = finish })
  return { promise, resolve }
}

describe('BackgroundScannerManager', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('broadcasts full window updates to detached renderer windows', () => {
    const { cache, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })
    const windows = [{
      hwnd: 9001,
      pid: 4242,
      title: 'Codex',
      processName: 'WindowsTerminal',
      className: 'CASCADIA_HOSTING_WINDOW_CLASS',
      rect: { x: 0, y: 0, width: 900, height: 600 },
      isVisible: true,
      isMinimized: true,
      isSystemWindow: false
    }] as WindowInfo[]

    cache.updateWindows(windows)

    expect(send).toHaveBeenCalledWith('window:updated', windows)
    expect(popout.webContents.send).toHaveBeenCalledWith('window:updated', windows)
    popout.close()
  })

  it('publishes mode-only state and same-row background recovery to every renderer', () => {
    const { cache, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })

    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 1,
      scanRevision: 0,
      pending: false,
      stale: true,
      retryable: true,
      code: 'E_SCAN_FAILED',
      reason: 'provider unavailable'
    })

    expect(send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      snapshot: expect.objectContaining({
        processes: expect.objectContaining({
          processScanState: expect.objectContaining({ revision: 1, stale: true })
        })
      })
    }))
    expect(popout.webContents.send).toHaveBeenCalledWith('scanner:snapshot:push', expect.any(Object))

    send.mockClear()
    vi.mocked(popout.webContents.send).mockClear()
    cache.updateProcesses([], { inventoryMode: 'all', scanRevision: 1 })

    expect(send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      snapshot: expect.objectContaining({
        processes: expect.objectContaining({
          data: [],
          processScanState: expect.objectContaining({
            inventoryMode: 'all',
            scanRevision: 1,
            stale: false,
            code: undefined,
            reason: undefined
          })
        })
      })
    }))
    expect(popout.webContents.send).toHaveBeenCalledWith('scanner:snapshot:push', expect.any(Object))
    popout.close()
  })

  it('reports a manual process refresh as stale while a newer mode revision is pending', async () => {
    const { cache, manager } = createManagerHarness()
    const trusted = { pid: 10, name: 'trusted.exe', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([trusted], { inventoryMode: 'dev', scanRevision: 0 })
    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 1,
      scanRevision: 0,
      pending: true,
      pendingMode: 'all',
      stale: true,
      retryable: false
    })
    const processScanner = {
      getScanMode: vi.fn(() => 'dev'),
      scan: vi.fn().mockResolvedValue({ success: true, data: [{ pid: 11, name: 'new.exe', cpu: 1, memory: 10 }] }),
      getInventorySnapshot: vi.fn().mockResolvedValue([])
    } as unknown as SystemProcessScanner
    manager.setScanners({ processScanner })

    await expect(manager.retryScanner('processes')).resolves.toEqual({
      success: false,
      error: 'E_STALE_INTENT'
    })
    expect(cache.getProcesses()).toEqual([trusted])
    expect(processScanner.getInventorySnapshot).not.toHaveBeenCalled()
  })

  it('reuses the latest complete process snapshot for AI detection without forcing another OS scan', async () => {
    const { cache, manager, internals } = createManagerHarness()
    const staleProcess = { pid: 1, cpu: 1, memory: 10 } as ProcessInfo
    const freshProcess = {
      pid: 2,
      name: 'claude.exe',
      command: 'claude -p --name p4-active',
      cpu: 3,
      memory: 64,
      startTime: Date.now(),
      type: 'ai-tool',
      status: 'running',
      workingDir: 'D:/Desktop/CREATOR ONE/devhub'
    } as ProcessInfo
    const neutralLineageProcess = {
      pid: 3,
      ppid: freshProcess.pid,
      name: 'node_repl.exe',
      command: 'node_repl.exe',
      cpu: 0,
      memory: 20,
      startTime: freshProcess.startTime + 1,
      type: 'other',
      status: 'running'
    } as ProcessInfo
    const activeTask = {
      id: 'alias:p4-active',
      pid: freshProcess.pid,
      toolType: 'claude-code'
    } as AITask
    const processScanner = {
      scan: vi.fn().mockResolvedValue({ success: true, data: [freshProcess] }),
      getAll: vi.fn().mockResolvedValue([freshProcess]),
      getInventorySnapshot: vi.fn().mockResolvedValue([freshProcess, neutralLineageProcess]),
      getRawProcessEnumerationSnapshot: vi.fn().mockReturnValue({ capturedAt: 12_345 }),
      setRawProcessSnapshotTtlMs: vi.fn()
    } as unknown as SystemProcessScanner
    const aiTaskTracker = {
      scanForAITasks: vi.fn().mockResolvedValue([activeTask]),
      refreshTaskStatuses: vi.fn().mockResolvedValue(undefined),
      getAllTasks: vi.fn().mockReturnValue([activeTask])
    } as unknown as AITaskTracker

    cache.updateProcesses([staleProcess])
    manager.setScanners({ processScanner, aiTaskTracker })
    expect(processScanner.setRawProcessSnapshotTtlMs).not.toHaveBeenCalled()

    await internals.scanProcesses()
    await internals.scanAITasks()

    expect(processScanner.scan).toHaveBeenCalledWith({ portSnapshot: [] })
    expect(processScanner.getInventorySnapshot).toHaveBeenCalledTimes(1)
    expect((processScanner.getInventorySnapshot as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([])
    expect(processScanner.getAll).not.toHaveBeenCalled()
    expect(aiTaskTracker.scanForAITasks).toHaveBeenCalledWith([freshProcess, neutralLineageProcess], [])
    expect(aiTaskTracker.refreshTaskStatuses).toHaveBeenCalledWith([freshProcess, neutralLineageProcess], 12_345)
    expect(cache.getProcesses()).toEqual([freshProcess])
    expect(cache.getAITasks()).toEqual([activeTask])
  })

  it('broadcasts complete same-scan identities while keeping the dev display list empty', async () => {
    const { cache, manager, internals, send } = createManagerHarness()
    const hidden = { pid: 4242, name: 'DevHub.exe', startTime: 500, startTimeReal: 1000 } as ProcessInfo
    const processScanner = {
      scan: vi.fn().mockResolvedValue({ success: true, data: [] }),
      getInventorySnapshot: vi.fn().mockResolvedValue([hidden]),
      getScanMode: vi.fn().mockReturnValue('dev')
    } as unknown as SystemProcessScanner
    manager.setScanners({ processScanner })
    await internals.scanProcesses()
    await vi.advanceTimersByTimeAsync(200)

    expect(cache.getProcesses()).toEqual([])
    expect(cache.getSnapshot().processes.processGenerations).toEqual([{ pid: 4242, processStartedAt: 1000 }])
    expect(send).toHaveBeenCalledWith(PROCESS_DIFF_CHANNEL, expect.objectContaining({
      batch: false,
      payload: expect.objectContaining({ hasChanges: false, processGenerations: [{ pid: 4242, processStartedAt: 1000 }] })
    }))
    expect(processScanner.scan).toHaveBeenCalledTimes(1)
    expect(processScanner.getInventorySnapshot).toHaveBeenCalledTimes(1)
  })

  it('flushes pending window changes before an oversized window inventory reaches both renderers', async () => {
    const { cache, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })
    const row: WindowInfo = {
      hwnd: 42, pid: 7, title: 'A', processName: 'app.exe', className: 'App',
      rect: { x: 0, y: 0, width: 800, height: 600 }, isVisible: true, isMinimized: false, isSystemWindow: false
    }
    cache.updateWindows([row])
    const rows = Array.from({ length: 1200 }, (_, i) => ({ ...row, hwnd: i + 100, title: 'large'.repeat(20) }))
    const diff = cache.updateWindows(rows)
    expect(Buffer.byteLength(JSON.stringify(diff), 'utf8')).toBeGreaterThan(256 * 1024)
    const first = send.mock.calls.findIndex(([channel]) => channel === 'scanner:windows:diff')
    const full = send.mock.calls.findIndex(([channel]) => channel === 'scanner:snapshot:push')
    expect(first).toBeGreaterThanOrEqual(0)
    expect(full).toBeGreaterThan(first)
    expect(send.mock.calls[first][1]).toMatchObject({ seq: 1, payload: { windowRevision: 1 } })
    for (const target of [send, vi.mocked(popout.webContents.send)]) {
      expect(target).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
        channelSeqs: { 'scanner:windows:diff': 1 },
        snapshot: expect.objectContaining({ windows: expect.objectContaining({ data: rows, windowRevision: 2 }) })
      }))
    }
    await vi.advanceTimersByTimeAsync(150)
    expect(send.mock.calls.filter(([channel]) => channel === 'scanner:windows:diff')).toHaveLength(1)
    popout.close()
  })

  it('publishes oversized process identities atomically without dropping exit or reuse updates', async () => {
    const { cache, manager, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })
    const inventory = Array.from({ length: 6000 }, (_, index) => ({
      pid: index + 1,
      startTimeReal: 1_700_000_000_000 + index
    } as ProcessInfo))
    cache.updateProcesses([], undefined, inventory.slice(0, 1))
    expect(send).not.toHaveBeenCalledWith(PROCESS_DIFF_CHANNEL, expect.any(Object))

    const largeDiff = cache.updateProcesses([], undefined, inventory)
    expect(largeDiff.hasChanges).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(largeDiff), 'utf8')).toBeGreaterThan(256 * 1024)
    const flushed = send.mock.calls.find(([channel]) => channel === PROCESS_DIFF_CHANNEL)
    expect(flushed?.[1]).toMatchObject({ seq: 1, payload: { processGenerations: [{ pid: 1, processStartedAt: inventory[0].startTimeReal }] } })
    const snapshots = send.mock.calls.filter(([channel]) => channel === 'scanner:snapshot:push')
    const latestSnapshot = snapshots[snapshots.length - 1]
    expect(latestSnapshot?.[1]).toMatchObject({
      channelSeqs: { [PROCESS_DIFF_CHANNEL]: 1 },
      snapshot: { processes: { data: [], processGenerations: largeDiff.processGenerations } }
    })
    expect(send.mock.invocationCallOrder[send.mock.calls.indexOf(flushed!)]).toBeLessThan(
      send.mock.invocationCallOrder[send.mock.calls.indexOf(latestSnapshot!)]
    )
    expect(popout.webContents.send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      ackRequired: false,
      snapshot: expect.objectContaining({ processes: expect.objectContaining({ processGenerations: largeDiff.processGenerations }) })
    }))
    manager.ackChannelSeq(PROCESS_DIFF_CHANNEL, 1)
    send.mockClear()
    vi.mocked(popout.webContents.send).mockClear()

    const nextInventory = inventory.slice(1).map((process, index) => index === 0
      ? { ...process, startTimeReal: process.startTimeReal! + 1 }
      : process)
    const nextDiff = cache.updateProcesses([], undefined, nextInventory)
    expect(Buffer.byteLength(JSON.stringify(nextDiff), 'utf8')).toBeGreaterThan(256 * 1024)
    for (const target of [send, vi.mocked(popout.webContents.send)]) {
      expect(target).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
        channelSeqs: { [PROCESS_DIFF_CHANNEL]: 1 },
        snapshot: expect.objectContaining({ processes: expect.objectContaining({ data: [], processGenerations: nextDiff.processGenerations }) })
      }))
    }
    expect(nextDiff.processGenerations?.some(process => process.pid === 1)).toBe(false)
    expect(nextDiff.processGenerations?.find(process => process.pid === 2)?.processStartedAt).toBe(nextInventory[0].startTimeReal)
    await vi.advanceTimersByTimeAsync(200)
    expect(send).not.toHaveBeenCalledWith(PROCESS_DIFF_CHANNEL, expect.any(Object))

    cache.updateProcesses([], undefined, [])
    await vi.advanceTimersByTimeAsync(200)
    expect(send).toHaveBeenCalledWith(PROCESS_DIFF_CHANNEL, expect.objectContaining({ seq: 2, payload: expect.objectContaining({ processGenerations: [] }) }))
    expect(cache.getProcesses()).toEqual([])
    await manager.stopAll()
    popout.close()
  })

  it('starts the resident scanner graph once across concurrent and repeated startup calls', async () => {
    const { manager } = createManagerHarness()
    let release!: () => void
    const scan = vi.fn(() => new Promise<{ success: true; data: ProcessInfo[] }>(resolve => {
      release = () => resolve({ success: true, data: [] })
    }))
    const processScanner = {
      scan,
      getInventorySnapshot: vi.fn().mockResolvedValue([]),
      setRawProcessSnapshotTtlMs: vi.fn(),
      cleanup: vi.fn()
    } as unknown as SystemProcessScanner
    manager.setScanners({ processScanner })

    const first = manager.startAll()
    const second = manager.startAll()
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1))
    release()
    await Promise.all([first, second])
    await manager.startAll()

    expect(scan).toHaveBeenCalledTimes(1)
    const timerKeys = [...(manager as unknown as { timers: Map<string, NodeJS.Timeout> }).timers.keys()]
    expect(timerKeys.filter(key => key === 'processes')).toHaveLength(1)
    expect(new Set(timerKeys).size).toBe(timerKeys.length)
    await manager.stopAll()
  })

  it('propagates process soft failures from central retry and preserves trusted rows', async () => {
    const { cache, manager } = createManagerHarness()
    const trusted = { pid: 10, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([trusted], { inventoryMode: 'dev', scanRevision: 0 })
    manager.setScanners({
      processScanner: {
        scan: vi.fn().mockResolvedValue({ success: false, error: 'providers unavailable' }),
        getScanMode: vi.fn().mockReturnValue('all')
      } as unknown as SystemProcessScanner
    })

    const result = await manager.retryScanner('processes', {
      processScan: { inventoryMode: 'all', scanRevision: 1, shouldCommit: () => true }
    })

    expect(result).toEqual({ success: false, error: 'providers unavailable' })
    expect(cache.getProcesses()).toEqual([trusted])
    expect(cache.getProcessScanState().inventoryMode).toBe('dev')
  })

  it('reports a missing registered process scanner instead of treating no work as success', async () => {
    const { manager } = createManagerHarness()
    await expect(manager.retryScanner('processes', {
      processScan: { inventoryMode: 'all', scanRevision: 1, shouldCommit: () => true }
    })).resolves.toEqual({ success: false, error: 'E_NOT_READY' })
  })

  it.each(['ports', 'windows', 'aiTasks'] as const)(
    'reports a missing registered %s scanner instead of treating no work as success',
    async (type) => {
      const { manager } = createManagerHarness()
      await expect(manager.retryScanner(type)).resolves.toEqual({
        success: false,
        error: 'E_NOT_READY'
      })
    }
  )

  it('propagates a soft window provider failure from central retry', async () => {
    const { manager } = createManagerHarness()
    manager.setScanners({
      windowManager: {
        scanWindows: vi.fn().mockResolvedValue({ success: false, error: 'E_TIMEOUT' })
      } as unknown as WindowManager
    })

    await expect(manager.retryScanner('windows')).resolves.toEqual({
      success: false,
      error: 'E_TIMEOUT'
    })
  })

  it('coalesces concurrent manual retries for the same global port inventory', async () => {
    const { manager } = createManagerHarness()
    let release!: (ports: PortInfo[]) => void
    const scanAll = vi.fn()
      .mockImplementationOnce(() => new Promise<PortInfo[]>(resolve => {
        release = resolve
      }))
      .mockResolvedValue([])
    manager.setScanners({ portScanner: { scanAll } as never })

    const first = manager.retryScanner('ports')
    const duplicate = manager.retryScanner('ports')
    await vi.waitFor(() => expect(scanAll).toHaveBeenCalledTimes(1))
    release([])

    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      { success: true },
      { success: true }
    ])
    expect(scanAll).toHaveBeenCalledTimes(1)
  })

  it('publishes a new mode revision even when the visible row set is unchanged', async () => {
    const { cache, manager } = createManagerHarness()
    const row = { pid: 10, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([row], { inventoryMode: 'dev', scanRevision: 0 })
    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 1,
      scanRevision: 0,
      pending: true,
      pendingMode: 'all',
      stale: true,
      retryable: false
    })
    const updated = vi.fn()
    cache.on('processes:updated', updated)
    manager.setScanners({
      processScanner: {
        scan: vi.fn().mockResolvedValue({ success: true, data: [row] }),
        getScanMode: vi.fn().mockReturnValue('all'),
        getInventorySnapshot: vi.fn().mockResolvedValue([row])
      } as unknown as SystemProcessScanner
    })

    await expect(manager.retryScanner('processes', {
      processScan: { inventoryMode: 'all', scanRevision: 1, shouldCommit: () => true }
    })).resolves.toEqual({ success: true })

    expect(cache.getProcessScanState()).toMatchObject({
      inventoryMode: 'all',
      revision: 1,
      scanRevision: 1,
      pending: false,
      stale: false
    })
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({
      hasChanges: false,
      processScanState: expect.objectContaining({ inventoryMode: 'all', scanRevision: 1 })
    }))
  })

  it('queues the latest mode retry behind a busy process scan instead of dropping it', async () => {
    const { cache, manager, internals } = createManagerHarness()
    const devRow = { pid: 10, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
    const allRow = { pid: 11, name: 'system.exe', command: 'system', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([devRow], { inventoryMode: 'dev', scanRevision: 0 })

    let releaseBusy!: () => void
    const scan = vi.fn()
      .mockImplementationOnce(() => new Promise<{ success: true; data: ProcessInfo[] }>(resolve => {
        releaseBusy = () => resolve({ success: true, data: [devRow] })
      }))
      .mockResolvedValueOnce({ success: true, data: [devRow, allRow] })
    manager.setScanners({
      processScanner: {
        scan,
        getScanMode: vi.fn().mockReturnValue('all'),
        getInventorySnapshot: vi.fn().mockResolvedValue([devRow, allRow])
      } as unknown as SystemProcessScanner
    })
    ;(manager as unknown as { isRunning: boolean }).isRunning = true

    const busy = internals.queueBackgroundScan('processes')
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1))
    cache.updateProcessScanState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 1,
      scanRevision: 0,
      pending: true,
      pendingMode: 'all',
      stale: true,
      retryable: false
    })
    const latest = manager.retryScanner('processes', {
      processScan: { inventoryMode: 'all', scanRevision: 1, shouldCommit: () => true }
    })
    await Promise.resolve()
    expect(scan).toHaveBeenCalledTimes(1)

    releaseBusy()
    await expect(busy).resolves.toBeUndefined()
    await expect(latest).resolves.toEqual({ success: true })
    expect(scan).toHaveBeenCalledTimes(2)
    expect(cache.getProcesses()).toEqual([devRow, allRow])
    expect(cache.getProcessScanState()).toMatchObject({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'all',
      revision: 1,
      scanRevision: 1,
      pending: false,
      stale: false
    })
  })

  it('settles scanner activity without poisoning trusted cache state when a mode intent turns stale', async () => {
    const { cache, manager } = createManagerHarness()
    const trusted = { pid: 10, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([trusted], { inventoryMode: 'dev', scanRevision: 0 })
    manager.setScanners({
      processScanner: {
        scan: vi.fn().mockResolvedValue({ success: true, data: [trusted] }),
        getScanMode: vi.fn().mockReturnValue('all'),
        getInventorySnapshot: vi.fn().mockResolvedValue([trusted])
      } as unknown as SystemProcessScanner
    })

    await expect(manager.retryScanner('processes', {
      processScan: { inventoryMode: 'all', scanRevision: 1, shouldCommit: () => false }
    })).resolves.toEqual({ success: false, error: 'E_STALE_INTENT' })

    expect(cache.getSnapshot().processes).toMatchObject({
      data: [trusted],
      isScanning: false,
      error: null,
      processScanState: expect.objectContaining({ inventoryMode: 'dev', scanRevision: 0 })
    })
  })

  it('does not resurrect scanner intervals when stopped during the initial scan', async () => {
    const { manager } = createManagerHarness()
    let release!: () => void
    const scan = vi.fn(() => new Promise<{ success: true; data: ProcessInfo[] }>(resolve => {
      release = () => resolve({ success: true, data: [] })
    }))
    const processScanner = {
      scan,
      getInventorySnapshot: vi.fn().mockResolvedValue([]),
      setRawProcessSnapshotTtlMs: vi.fn(),
      cleanup: vi.fn()
    } as unknown as SystemProcessScanner
    const scanAll = vi.fn().mockResolvedValue([])
    const scanWindows = vi.fn().mockResolvedValue({ success: true, data: [] })
    const scanForAITasks = vi.fn().mockResolvedValue([])
    manager.setScanners({
      processScanner,
      portScanner: { scanAll } as never,
      windowManager: { scanWindows } as unknown as WindowManager,
      aiTaskTracker: {
        scanForAITasks,
        refreshTaskStatuses: vi.fn().mockResolvedValue(undefined),
        getAllTasks: vi.fn().mockReturnValue([]),
        stopTracking: vi.fn()
      } as unknown as AITaskTracker
    })

    const startup = manager.startAll()
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1))
    const stopping = manager.stopAll()
    release()
    await Promise.all([startup, stopping])

    expect(manager.isActive()).toBe(false)
    expect((manager as unknown as { timers: Map<string, NodeJS.Timeout> }).timers.size).toBe(0)
    expect(scanAll).not.toHaveBeenCalled()
    expect(scanWindows).not.toHaveBeenCalled()
    expect(scanForAITasks).not.toHaveBeenCalled()
    expect(processScanner.cleanup).toHaveBeenCalledTimes(1)
  })


  it('serializes periodic scanner work while preserving every queued scanner', async () => {
    const { manager, internals } = createManagerHarness()
    const order: string[] = []
    let releaseProcess!: () => void
    const processScan = vi.fn(async () => {
      order.push('process:start')
      await new Promise<void>((resolve) => { releaseProcess = resolve })
      order.push('process:end')
      return { success: true as const, data: [] as ProcessInfo[] }
    })
    const portScan = vi.fn(async () => {
      order.push('ports')
      return []
    })
    manager.setScanners({
      processScanner: {
        scan: processScan,
        getInventorySnapshot: vi.fn().mockResolvedValue([]),
        setRawProcessSnapshotTtlMs: vi.fn(),
        cleanup: vi.fn()
      } as unknown as SystemProcessScanner,
      portScanner: { scanAll: portScan } as never
    })
    ;(manager as unknown as { isRunning: boolean }).isRunning = true

    const processRun = internals.queueBackgroundScan('processes')
    await vi.waitFor(() => expect(processScan).toHaveBeenCalledTimes(1))
    const portRun = internals.queueBackgroundScan('ports')
    await Promise.resolve()
    expect(portScan).not.toHaveBeenCalled()

    releaseProcess()
    await Promise.all([processRun, portRun])

    expect(order).toEqual(['process:start', 'process:end', 'ports'])
    await manager.stopAll()
  })

  it('refreshes AI state without waiting behind a slow OS-backed scan', async () => {
    const { manager, internals } = createManagerHarness()
    let releasePort!: () => void
    const scanAll = vi.fn(() => new Promise<[]>(resolve => {
      releasePort = () => resolve([])
    }))
    const scanForAITasks = vi.fn().mockResolvedValue([])
    const refreshTaskStatuses = vi.fn().mockResolvedValue(undefined)
    manager.setScanners({
      portScanner: { scanAll } as never,
      aiTaskTracker: {
        scanForAITasks,
        refreshTaskStatuses,
        getAllTasks: vi.fn().mockReturnValue([]),
        stopTracking: vi.fn()
      } as unknown as AITaskTracker
    })
    ;(manager as unknown as { isRunning: boolean }).isRunning = true

    const portRun = internals.queueBackgroundScan('ports')
    await vi.waitFor(() => expect(scanAll).toHaveBeenCalledOnce())
    const aiRun = internals.queueBackgroundScan('aiTasks')

    await aiRun
    expect(scanForAITasks).toHaveBeenCalledWith([], [])
    expect(refreshTaskStatuses).toHaveBeenCalledWith([])

    releasePort()
    await portRun
    await manager.stopAll()
  })

  it('drains an accepted OS queue and independent AI work before holding scanner admission', async () => {
    const { cache, manager, internals } = createManagerHarness()
    const ports = deferred<PortInfo[]>()
    const ai = deferred<void>()
    const scanAll = vi.fn().mockResolvedValue([])
    const scanWindows = vi.fn().mockResolvedValue({ success: true, data: [] })
    const refreshTaskStatuses = vi.fn().mockResolvedValue(undefined)
    manager.setScanners({
      portScanner: { scanAll } as never,
      windowManager: { scanWindows } as never,
      aiTaskTracker: {
        scanForAITasks: vi.fn().mockResolvedValue([]), refreshTaskStatuses, getAllTasks: () => [], stopTracking: vi.fn(),
      } as never,
    })
    await manager.startAll()
    scanAll.mockReturnValueOnce(ports.promise)
    refreshTaskStatuses.mockReturnValueOnce(ai.promise)
    const runningOs = internals.queueBackgroundScan('ports')
    const acceptedManual = manager.retryScanner('windows')
    const runningAi = internals.queueBackgroundScan('aiTasks')
    await vi.advanceTimersByTimeAsync(0)
    expect(scanWindows).toHaveBeenCalledTimes(1)
    expect(refreshTaskStatuses).toHaveBeenCalledTimes(2)

    const acquisition = manager.holdDrainedScans(20_000)
    const acquired = vi.fn()
    void acquisition.then(acquired)
    await expect(manager.holdDrainedScans(100)).resolves.toBeNull()
    await expect(manager.retryScanner('ports')).resolves.toEqual({ success: false, error: 'E_WORKBENCH_RESIDENT_HANDOFF' })
    expect(manager.retryScanner('windows')).toBe(acceptedManual)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scanAll).toHaveBeenCalledTimes(2)
    expect(scanWindows).toHaveBeenCalledTimes(1)
    expect(refreshTaskStatuses).toHaveBeenCalledTimes(2)
    expect(acquired).not.toHaveBeenCalled()

    ports.resolve([])
    await runningOs
    await expect(acceptedManual).resolves.toEqual({ success: true })
    expect(scanWindows).toHaveBeenCalledTimes(2)
    expect(cache.getScanStatus().windows.isScanning).toBe(false)
    expect(acquired).not.toHaveBeenCalled()
    ai.resolve(undefined)
    await runningAi
    const release = await acquisition
    expect(release).toBeTypeOf('function')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(manager.isActive()).toBe(true)
    expect(scanAll).toHaveBeenCalledTimes(2)
    expect(refreshTaskStatuses).toHaveBeenCalledTimes(2)
    release!()
    const nextRelease = await manager.holdDrainedScans(100)
    expect(nextRelease).toBeTypeOf('function')
    release!()
    await expect(manager.holdDrainedScans(100)).resolves.toBeNull()
    nextRelease!()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scanAll).toHaveBeenCalledTimes(3)
    expect(refreshTaskStatuses.mock.calls.length).toBeGreaterThan(2)
    await manager.stopAll()
  })

  it('defers a due scanner retry without dropping it or shifting healthy polling', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cache, manager } = createManagerHarness()
    const scanAll = vi.fn().mockRejectedValueOnce(new Error('port provider unavailable')).mockResolvedValue([])
    manager.setScanners({ portScanner: { scanAll } as never })
    await manager.startAll()
    expect(cache.getScanStatus().ports.error).toBe('port provider unavailable')

    const release = await manager.holdDrainedScans(1_000)
    expect(release).toBeTypeOf('function')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scanAll).toHaveBeenCalledOnce()
    release!()
    await vi.advanceTimersByTimeAsync(0)
    expect(scanAll).toHaveBeenCalledTimes(2)
    expect(cache.getScanStatus().ports.error).toBeNull()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(scanAll).toHaveBeenCalledTimes(3)
    await manager.stopAll()
  })

  it('refuses uninitialized or expired scanner handoff and leaves accepted manual work usable', async () => {
    const { manager } = createManagerHarness()
    const initial = deferred<PortInfo[]>()
    const manual = deferred<PortInfo[]>()
    const scanAll = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(manual.promise)
    const scanWindows = vi.fn().mockResolvedValue({ success: true, data: [] })
    manager.setScanners({ portScanner: { scanAll } as never, windowManager: { scanWindows } as never })
    await expect(manager.holdDrainedScans(25)).resolves.toBeNull()
    const startup = manager.startAll()
    await vi.advanceTimersByTimeAsync(0)
    expect(scanAll).toHaveBeenCalledOnce()
    await expect(manager.holdDrainedScans(25)).resolves.toBeNull()
    initial.resolve([])
    await startup

    const accepted = manager.retryScanner('ports')
    const acquisition = manager.holdDrainedScans(25)
    await vi.advanceTimersByTimeAsync(25)
    await expect(acquisition).resolves.toBeNull()
    const afterTimeout = manager.retryScanner('windows')
    manual.resolve([])
    await expect(accepted).resolves.toEqual({ success: true })
    await expect(afterTimeout).resolves.toEqual({ success: true })
    expect(scanWindows).toHaveBeenCalledTimes(2)
    const release = await manager.holdDrainedScans(25)
    expect(release).toBeTypeOf('function')
    release!()
    await manager.stopAll()
  })

  it('invalidates a scanner acquisition on stop without waiting for a blocked old AI scan', async () => {
    const { manager, internals } = createManagerHarness()
    const ai = deferred<void>()
    const refreshTaskStatuses = vi.fn().mockResolvedValue(undefined)
    manager.setScanners({ aiTaskTracker: {
      scanForAITasks: vi.fn().mockResolvedValue([]), refreshTaskStatuses, getAllTasks: () => [], stopTracking: vi.fn(),
    } as never })
    await manager.startAll()
    refreshTaskStatuses.mockReturnValueOnce(ai.promise)
    const oldWork = internals.queueBackgroundScan('aiTasks')
    const oldAcquisition = manager.holdDrainedScans(10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(refreshTaskStatuses).toHaveBeenCalledTimes(2)
    await manager.stopAll()
    await expect(oldAcquisition).resolves.toBeNull()
    await expect(manager.holdDrainedScans(100)).resolves.toBeNull()

    await manager.startAll()
    const current = manager.holdDrainedScans(1_000)
    const acquired = vi.fn()
    void current.then(acquired)
    await vi.advanceTimersByTimeAsync(0)
    expect(acquired).not.toHaveBeenCalled()
    ai.resolve(undefined)
    await oldWork
    const release = await current
    expect(release).toBeTypeOf('function')
    release!()
    await manager.stopAll()
  })

  it('hydrates the initial window snapshot before the first AI reconciliation', async () => {
    const { manager } = createManagerHarness()
    const process = {
      pid: 42,
      name: 'codex.exe',
      command: 'codex',
      cpu: 1,
      memory: 64,
      startTime: Date.now(),
      type: 'ai-tool',
      status: 'running'
    } as ProcessInfo
    const window = {
      hwnd: 9001,
      pid: process.pid,
      title: 'Codex',
      processName: 'WindowsTerminal',
      className: 'CASCADIA_HOSTING_WINDOW_CLASS',
      rect: { x: 0, y: 0, width: 900, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    } as WindowInfo
    let releaseWindow!: () => void
    const processScanner = {
      scan: vi.fn().mockResolvedValue({ success: true, data: [process] }),
      getInventorySnapshot: vi.fn().mockResolvedValue([process]),
      setRawProcessSnapshotTtlMs: vi.fn(),
      cleanup: vi.fn()
    } as unknown as SystemProcessScanner
    const windowManager = {
      scanWindows: vi.fn(() => new Promise(resolve => {
        releaseWindow = () => resolve({ success: true, data: [window] })
      }))
    } as unknown as WindowManager
    const aiTaskTracker = {
      scanForAITasks: vi.fn().mockResolvedValue([]),
      refreshTaskStatuses: vi.fn().mockResolvedValue(undefined),
      getAllTasks: vi.fn().mockReturnValue([]),
      stopTracking: vi.fn()
    } as unknown as AITaskTracker
    manager.setScanners({ processScanner, windowManager, aiTaskTracker })

    const startup = manager.startAll()
    await vi.waitFor(() => expect(windowManager.scanWindows).toHaveBeenCalledTimes(1))
    expect(aiTaskTracker.scanForAITasks).not.toHaveBeenCalled()
    releaseWindow()
    await startup

    expect(aiTaskTracker.scanForAITasks).toHaveBeenCalledWith([process], [window])
    await manager.stopAll()
  })

  it('does not fall back to display firstSeen rows when exact process identity is unavailable', async () => {
    const { cache, manager, internals } = createManagerHarness()
    const displayOnly = {
      pid: 4242,
      name: 'node.exe',
      command: 'codex',
      cpu: 0,
      memory: 64,
      startTime: Date.now(),
      type: 'ai-tool',
      status: 'running'
    } as ProcessInfo
    const processScanner = {
      scan: vi.fn().mockResolvedValue({ success: true, data: [displayOnly] }),
      getInventorySnapshot: vi.fn().mockResolvedValue([])
    } as unknown as SystemProcessScanner
    const aiTaskTracker = {
      scanForAITasks: vi.fn().mockResolvedValue([]),
      refreshTaskStatuses: vi.fn().mockResolvedValue(undefined),
      getAllTasks: vi.fn().mockReturnValue([])
    } as unknown as AITaskTracker

    cache.updateProcesses([displayOnly])
    manager.setScanners({ processScanner, aiTaskTracker })
    await internals.scanProcesses()
    await internals.scanAITasks()

    expect(aiTaskTracker.scanForAITasks).toHaveBeenCalledWith([], [])
    expect(aiTaskTracker.refreshTaskStatuses).toHaveBeenCalledWith([])
  })

  it('preserves the last trusted AI inventory on provider failure while accepting a later successful empty scan', async () => {
    const { cache, manager, send, internals } = createManagerHarness()
    const baseTime = Date.now()
    vi.setSystemTime(baseTime)
    const exactProcess = {
      pid: 4242,
      ppid: 1,
      name: 'node.exe',
      startTime: Date.now()
    } as ProcessInfo
    const trustedTask = {
      id: 'trusted-task',
      pid: exactProcess.pid,
      toolType: 'codex',
      startTime: exactProcess.startTime,
      status: { state: 'running', lastActivity: baseTime },
      monitorState: 'coding',
      metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: baseTime, idleDuration: 0 }
    } as AITask
    const processScanner = {
      scan: vi.fn()
        .mockResolvedValueOnce({ success: true, data: [exactProcess] })
        .mockResolvedValueOnce({ success: false, data: [], error: 'providers unavailable' })
        .mockResolvedValueOnce({ success: true, data: [] }),
      getInventorySnapshot: vi.fn()
        .mockResolvedValueOnce([exactProcess])
        .mockResolvedValueOnce([])
    } as unknown as SystemProcessScanner
    const aiTaskTracker = {
      scanForAITasks: vi.fn().mockResolvedValue([]),
      refreshTaskStatuses: vi.fn().mockResolvedValue(undefined),
      getAllTasks: vi.fn()
        .mockReturnValueOnce([trustedTask])
        .mockReturnValueOnce([])
    } as unknown as AITaskTracker

    manager.setScanners({ processScanner, aiTaskTracker })
    await internals.scanProcesses()
    await internals.scanAITasks()
    expect(aiTaskTracker.scanForAITasks).toHaveBeenLastCalledWith([exactProcess], [])
    const trustedSnapshot = cache.getSnapshot().aiTasks
    expect(trustedSnapshot.data).toEqual([trustedTask])
    expect(trustedSnapshot.error).toBeNull()

    vi.setSystemTime(baseTime + 1_000)
    await internals.scanProcesses()
    await internals.scanAITasks()
    expect(processScanner.getInventorySnapshot).toHaveBeenCalledTimes(1)
    expect(aiTaskTracker.scanForAITasks).toHaveBeenCalledTimes(1)
    expect(aiTaskTracker.refreshTaskStatuses).toHaveBeenCalledTimes(1)
    expect(cache.getSnapshot().aiTasks).toEqual({
      ...trustedSnapshot,
      error: 'Process inventory unavailable; preserving last trusted AI snapshot'
    })
    expect(send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      snapshot: expect.objectContaining({
        aiTasks: expect.objectContaining({
          data: [trustedTask],
          lastUpdated: trustedSnapshot.lastUpdated,
          error: 'Process inventory unavailable; preserving last trusted AI snapshot'
        })
      })
    }))

    vi.setSystemTime(baseTime + 2_000)
    await internals.scanProcesses()
    await internals.scanAITasks()
    expect(processScanner.getInventorySnapshot).toHaveBeenCalledTimes(2)
    expect(aiTaskTracker.scanForAITasks).toHaveBeenLastCalledWith([], [])
    expect(aiTaskTracker.refreshTaskStatuses).toHaveBeenLastCalledWith([])
    expect(cache.getSnapshot().aiTasks).toMatchObject({
      data: [],
      lastUpdated: baseTime + 2_000,
      error: null
    })
    expect(send).toHaveBeenLastCalledWith('scanner:snapshot:push', expect.objectContaining({
      snapshot: expect.objectContaining({
        aiTasks: expect.objectContaining({ data: [], error: null })
      })
    }))
  })

  it('batches process diff broadcasts before sending them to the renderer', async () => {
    const { cache, manager, send } = createManagerHarness()

    cache.updateProcesses([{ pid: 1, cpu: 1, memory: 10 } as ProcessInfo])
    cache.updateProcesses([{ pid: 1, cpu: 2, memory: 10 } as ProcessInfo])

    const processDiffCallsBeforeFlush = send.mock.calls.filter(
      (call) => call[0] === PROCESS_DIFF_CHANNEL
    )
    expect(processDiffCallsBeforeFlush).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(200)

    const processDiffCalls = send.mock.calls.filter(
      (call) => call[0] === PROCESS_DIFF_CHANNEL
    )
    expect(processDiffCalls).toHaveLength(1)

    const envelope = processDiffCalls[0][1] as IPCEnvelope<ScannerDiff<ProcessInfo>[]>
    expect(envelope.channel).toBe(PROCESS_DIFF_CHANNEL)
    expect(envelope.batch).toBe(true)
    expect(envelope.partial).toBe(true)
    expect(Array.isArray(envelope.payload)).toBe(true)
    expect(envelope.payload).toHaveLength(2)
    expect(manager.getChannelSeqSnapshot()).toEqual({
      [PROCESS_DIFF_CHANNEL]: 1
    })
  })

  it('keeps detached renderers current with an atomic snapshot after a normal diff', async () => {
    const { cache, manager, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })
    const listener = {
      port: 3000,
      pid: 4242,
      processName: 'node',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      foreignAddress: '*:*'
    } as PortInfo

    cache.updatePorts([listener])
    await vi.advanceTimersByTimeAsync(300)

    expect(send).toHaveBeenCalledWith(PORT_DIFF_CHANNEL, expect.any(Object))
    expect(popout.webContents.send).not.toHaveBeenCalledWith(PORT_DIFF_CHANNEL, expect.any(Object))
    expect(popout.webContents.send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      ackRequired: false,
      channelSeqs: { [PORT_DIFF_CHANNEL]: 1 },
      snapshot: expect.objectContaining({
        ports: expect.objectContaining({ data: [listener], error: null })
      })
    }))
    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({ channel: PORT_DIFF_CHANNEL, pendingSeq: 1, queuedEnvelopes: 0 })
    ])
    popout.close()
  })

  it('flushes queued successful diffs before publishing a newer scanner error snapshot', async () => {
    const { cache, manager, send } = createManagerHarness()
    cache.updatePorts([{
      port: 3000,
      pid: 4242,
      processName: 'node',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      foreignAddress: '*:*'
    } as PortInfo])

    expect(send.mock.calls.filter(([channel]) => channel === PORT_DIFF_CHANNEL)).toHaveLength(0)
    cache.setError('ports', 'provider unavailable')

    const diffCall = send.mock.calls.find(([channel]) => channel === PORT_DIFF_CHANNEL)
    const snapshotCalls = send.mock.calls.filter(([channel]) => channel === 'scanner:snapshot:push')
    const snapshotCall = snapshotCalls[snapshotCalls.length - 1]
    expect(diffCall).toBeDefined()
    expect(snapshotCall?.[1]).toMatchObject({
      channelSeqs: { [PORT_DIFF_CHANNEL]: 1 },
      snapshot: { ports: { error: 'provider unavailable' } }
    })
    expect(send.mock.invocationCallOrder[send.mock.calls.indexOf(diffCall!)]).toBeLessThan(
      send.mock.invocationCallOrder[send.mock.calls.indexOf(snapshotCall!)]
    )
    expect(manager.getChannelSeqSnapshot()).toMatchObject({ [PORT_DIFF_CHANNEL]: 1 })

    await vi.advanceTimersByTimeAsync(300)
    expect(send.mock.calls.filter(([channel]) => channel === PORT_DIFF_CHANNEL)).toHaveLength(1)
  })

  it('publishes same-row process, port, and window recovery snapshots to detached renderers', () => {
    const { cache, send } = createManagerHarness()
    const popout = new BrowserWindow({ show: false })
    const port = {
      port: 3000,
      pid: 4242,
      processName: 'node',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      foreignAddress: '*:*'
    } as PortInfo
    const window = {
      hwnd: 9001,
      pid: 4242,
      title: 'DevHub',
      processName: 'devhub.exe',
      className: 'Chrome_WidgetWin_1',
      rect: { x: 0, y: 0, width: 900, height: 700 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    } as WindowInfo
    const process = { pid: 4242, name: 'node', cpu: 1, memory: 10 } as ProcessInfo
    cache.updateProcesses([process])
    cache.updatePorts([port])
    cache.updateWindows([window])
    cache.setError('processes', 'process provider unavailable')
    cache.setError('ports', 'port provider unavailable')
    cache.setError('windows', 'window provider unavailable')
    send.mockClear()
    vi.mocked(popout.webContents.send).mockClear()

    cache.updateProcesses([process])
    cache.updatePorts([port])
    cache.updateWindows([{ ...window, rect: { ...window.rect } }])

    for (const target of [send, vi.mocked(popout.webContents.send)]) {
      expect(target).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
        snapshot: expect.objectContaining({
          processes: expect.objectContaining({ error: null }),
          ports: expect.objectContaining({ error: null }),
          windows: expect.objectContaining({ error: null })
        })
      }))
    }
    expect(popout.webContents.send).toHaveBeenCalledWith('scanner:snapshot:push', expect.objectContaining({
      ackRequired: false
    }))
    popout.close()
  })

  it('uses the canonical AI task diff channel without duplicating each task on the legacy event', async () => {
    const { cache, send } = createManagerHarness()
    cache.updateAITasks([{
      id: 'task-diff-only',
      pid: 4040,
      toolType: 'codex'
    } as AITask])

    await vi.advanceTimersByTimeAsync(500)

    expect(send.mock.calls.some(([channel]) => channel === 'scanner:aiTasks:diff')).toBe(true)
    expect(send.mock.calls.some(([channel]) => channel === 'ai-task:updated')).toBe(false)
  })

  it('tracks renderer acknowledgements for diff envelopes', async () => {
    const { cache, manager } = createManagerHarness()

    cache.updateProcesses([{ pid: 1, cpu: 1, memory: 10 } as ProcessInfo])
    await vi.advanceTimersByTimeAsync(200)

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        droppedEnvelopes: 0,
        lastSentSeq: 1,
        lastAckedSeq: null,
        pendingSeq: 1,
        queuedEnvelopes: 0,
        suspended: false,
        timedOut: false,
        timeoutCount: 0
      })
    ])

    expect(manager.ackChannelSeq(PROCESS_DIFF_CHANNEL, 1)).toEqual({
      accepted: true,
      channel: PROCESS_DIFF_CHANNEL,
      ackedSeq: 1,
      lastSentSeq: 1,
      pendingSeq: null
    })

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        lastSentSeq: 1,
        lastAckedSeq: 1,
        pendingSeq: null,
        queuedEnvelopes: 0,
        timedOut: false
      })
    ])
  })

  it('marks scanner diff channels as timed out when renderer acks do not arrive', async () => {
    const { cache, manager } = createManagerHarness()

    cache.updateProcesses([{ pid: 1, cpu: 1, memory: 10 } as ProcessInfo])
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 1,
        queuedEnvelopes: 0,
        suspended: false,
        timedOut: true,
        timeoutCount: 1
      })
    ])
  })

  it('queues newer envelopes behind the current pending ack without postponing timeout', async () => {
    const { cache, manager, send } = createManagerHarness()

    cache.updateProcesses([{ pid: 1, cpu: 1, memory: 10 } as ProcessInfo])
    await vi.advanceTimersByTimeAsync(200)

    await vi.advanceTimersByTimeAsync(9_000)
    cache.updateProcesses([{ pid: 2, cpu: 1, memory: 10 } as ProcessInfo])
    await vi.advanceTimersByTimeAsync(200)

    await vi.advanceTimersByTimeAsync(800)

    const processDiffCalls = send.mock.calls.filter(
      (call) => call[0] === PROCESS_DIFF_CHANNEL
    )
    expect(processDiffCalls).toHaveLength(1)

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 1,
        lastSentSeq: 1,
        queuedEnvelopes: 1,
        timedOut: true,
        timeoutCount: 1
      })
    ])
  })

  it('drops the oldest queued envelope once the diff queue reaches capacity and marks the next delivery as truncated', () => {
    const { manager, send, internals } = createManagerHarness()

    internals.dispatchDiffEnvelope(PROCESS_DIFF_CHANNEL, createProcessEnvelope(1))
    for (let seq = 2; seq <= 258; seq += 1) {
      internals.dispatchDiffEnvelope(PROCESS_DIFF_CHANNEL, createProcessEnvelope(seq))
    }

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 1,
        queuedEnvelopes: 256,
        droppedEnvelopes: 1
      })
    ])

    expect(send.mock.calls.filter((call) => call[0] === PROCESS_DIFF_CHANNEL)).toHaveLength(1)

    expect(manager.ackChannelSeq(PROCESS_DIFF_CHANNEL, 1)).toEqual({
      accepted: true,
      channel: PROCESS_DIFF_CHANNEL,
      ackedSeq: 1,
      lastSentSeq: 3,
      pendingSeq: 3
    })

    const processDiffCalls = send.mock.calls.filter(
      (call) => call[0] === PROCESS_DIFF_CHANNEL
    )
    expect(processDiffCalls).toHaveLength(2)

    const flushedEnvelope = processDiffCalls[1][1] as IPCEnvelope<ScannerDiff<ProcessInfo>>
    expect(flushedEnvelope.seq).toBe(3)
    expect(flushedEnvelope.meta).toEqual({
      causedBy: 'backpressure-drop-oldest',
      truncated: true
    })
  })

  it('suspends a channel after three consecutive ack timeouts and resets it through snapshot preparation', async () => {
    const { manager, send, internals } = createManagerHarness()

    internals.dispatchDiffEnvelope(PROCESS_DIFF_CHANNEL, createProcessEnvelope(1))
    internals.dispatchDiffEnvelope(PROCESS_DIFF_CHANNEL, createProcessEnvelope(2))

    await vi.advanceTimersByTimeAsync(30_000)

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 1,
        queuedEnvelopes: 1,
        suspended: true,
        timeoutCount: 3
      })
    ])

    manager.prepareChannelsForSnapshot({
      [PROCESS_DIFF_CHANNEL]: 1
    })

    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 1,
        queuedEnvelopes: 0,
        suspended: false,
        timedOut: false
      })
    ])

    expect(manager.ackChannelSeq(PROCESS_DIFF_CHANNEL, 1)).toEqual({
      accepted: true,
      channel: PROCESS_DIFF_CHANNEL,
      ackedSeq: 1,
      lastSentSeq: 1,
      pendingSeq: null
    })

    internals.dispatchDiffEnvelope(PROCESS_DIFF_CHANNEL, createProcessEnvelope(3))

    const processDiffCalls = send.mock.calls.filter(
      (call) => call[0] === PROCESS_DIFF_CHANNEL
    )
    expect(processDiffCalls).toHaveLength(2)

    const resumedEnvelope = processDiffCalls[1][1] as IPCEnvelope<ScannerDiff<ProcessInfo>>
    expect(resumedEnvelope.seq).toBe(3)
    expect(manager.getChannelAckSnapshot()).toEqual([
      expect.objectContaining({
        channel: PROCESS_DIFF_CHANNEL,
        pendingSeq: 3,
        queuedEnvelopes: 0,
        suspended: false
      })
    ])
  })

  it('keeps a failed scanner alive and recovers after the bounded retry budget', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cache, manager } = createManagerHarness()
    const scan = vi.fn()
    for (let attempt = 0; attempt < 6; attempt += 1) {
      scan.mockRejectedValueOnce(new Error('transient scanner failure'))
    }
    scan.mockResolvedValue({ success: true, data: [] })
    const processScanner = {
      scan,
      getInventorySnapshot: vi.fn().mockResolvedValue([]),
      setRawProcessSnapshotTtlMs: vi.fn(),
      cleanup: vi.fn()
    } as unknown as SystemProcessScanner
    manager.setScanners({ processScanner })

    await manager.startAll()
    expect((manager as unknown as { retryTimers: Map<string, NodeJS.Timeout> }).retryTimers.has('processes')).toBe(true)
    for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      await vi.advanceTimersByTimeAsync(delay)
    }

    expect(scan.mock.calls.length).toBeGreaterThanOrEqual(7)
    expect(cache.getScanStatus().processes).toMatchObject({
      error: null,
      isScanning: false
    })
    expect(cache.getScanStatus().processes.lastUpdated).toBeGreaterThan(0)
    expect((manager as unknown as { timers: Map<string, NodeJS.Timeout> }).timers.has('processes')).toBe(true)

    await manager.stopAll()
  })
})
