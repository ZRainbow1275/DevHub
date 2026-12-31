import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS_EXT } from '@shared/types-extended'
import { PROCESS_BATCH_LIMITS } from '@shared/schemas/r8-runtime'
import { DEFAULT_SETTINGS } from '@shared/types'
import { cleanupProcessHandlers, setupProcessHandlers } from './processHandlers'
import type { SharedMonitorRuntime } from './runtimeBundle'
import { SystemMetricsCollector } from '../services/monitor/SystemMetricsCollector'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handlers,
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel))
  }
})

const batchExecutorMock = vi.hoisted(() => ({
  run: vi.fn((_request: unknown) => ({ jobId: '11111111-1111-4111-8111-111111111111' })),
  getProgress: vi.fn((_jobId: string) => ({
    jobId: '11111111-1111-4111-8111-111111111111',
    total: 1,
    completed: 0,
    failed: 0,
    results: [],
    state: 'running'
  })),
  ownerPublisher: undefined as undefined | ((progress: unknown) => void),
  fallbackPublisher: undefined as undefined | ((progress: unknown) => void),
  cancel: vi.fn((_input: unknown) => ({ jobId: '11111111-1111-4111-8111-111111111111', cancelled: true, skipped: 1 }))
}))

vi.mock('electron', () => ({
  BrowserWindow: class BrowserWindow {},
  ipcMain: { handle: electronMock.handle, removeHandler: electronMock.removeHandler },
  shell: { showItemInFolder: vi.fn() }
}))

vi.mock('../utils/rateLimiter', () => ({
  RATE_LIMITS: { SCAN: 1, QUERY: 1, ACTION: 1, DESTRUCTIVE: 1 },
  withRateLimit: (_channel: string, _limit: number, handler: (...args: unknown[]) => unknown) => handler
}))

vi.mock('../services/runtime/ScannerRegistry', () => ({
  ScannerRegistry: { getInstance: vi.fn(() => null) }
}))

vi.mock('../services/ProcessTagStore', () => ({ ProcessTagStore: class ProcessTagStore {} }))
vi.mock('../services/ProcessBatchExecutor', () => ({
  ProcessBatchExecutor: class ProcessBatchExecutor {
    constructor(_scanner: unknown, publish: (progress: unknown) => void) {
      batchExecutorMock.fallbackPublisher = publish
    }
    run(request: unknown, publish?: (progress: unknown) => void) {
      batchExecutorMock.ownerPublisher = publish
      return batchExecutorMock.run(request)
    }
    getProgress(jobId: string) { return batchExecutorMock.getProgress(jobId) }
    cancel(input: unknown) { return batchExecutorMock.cancel(input) }
    async undo() { return { jobId: '11111111-1111-4111-8111-111111111111', undone: 0, results: [] } }
    dispose() {}
  }
}))
const resourceAlertMock = vi.hoisted(() => ({ evaluate: vi.fn((..._args: unknown[]): unknown[] => []) }))
vi.mock('../services/ProcessResourceAlertTracker', () => ({
  ProcessResourceAlertTracker: class ProcessResourceAlertTracker {
    reset() {}
    evaluate(...args: unknown[]) { return resourceAlertMock.evaluate(...args) }
  }
}))
vi.mock('../services/elevation/AdminRelaunch', () => ({
  AdminRelaunch: { relaunch: vi.fn(async () => ({ ok: false })) }
}))
vi.mock('../services/AuditLogger', () => ({ auditLogger: { log: vi.fn() } }))

function sender(id: number) {
  const listeners = new Map<string, Set<() => void>>()
  return {
    id,
    send: vi.fn(),
    isDestroyed: vi.fn(() => false),
    once: vi.fn((name: string, listener: () => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
    }),
    removeListener: vi.fn((name: string, listener: () => void) => listeners.get(name)?.delete(listener)),
    emit: (name: string) => listeners.get(name)?.forEach(listener => listener())
  }
}

describe('process probe IPC ownership', () => {
  beforeEach(() => {
    electronMock.handlers.clear()
    batchExecutorMock.run.mockClear()
    batchExecutorMock.getProgress.mockClear()
    batchExecutorMock.cancel.mockClear()
    batchExecutorMock.ownerPublisher = undefined
    batchExecutorMock.fallbackPublisher = undefined
    resourceAlertMock.evaluate.mockReset().mockReturnValue([])
  })
  afterEach(() => cleanupProcessHandlers())

  it('detaches the process-handler-owned system collector immediately and returns its drain', async () => {
    const scanner = {
      setPerProcRates: vi.fn(), setRateProvider: vi.fn(), onUpdate: vi.fn(),
      onZombieDetected: vi.fn(), setRefreshInterval: vi.fn(), setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(), setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(), setScanMode: vi.fn()
    }
    const runtime: SharedMonitorRuntime = { processScanner: scanner as never }
    setupProcessHandlers(
      { webContents: { send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: () => DEFAULT_SETTINGS } as never,
      runtime
    )
    const collector = runtime.systemMetricsCollector
    if (!collector) throw new Error('System metrics collector missing')
    expect(collector.getLast()).toBeNull()
    expect(collector.getLastUpdatedAt()).toBe(0)
    const drain = Promise.resolve()
    const dispose = vi.spyOn(SystemMetricsCollector.prototype, 'dispose').mockImplementation(() => drain)
    try {
      const cleanup = cleanupProcessHandlers()
      expect(runtime.systemMetricsCollector).toBeUndefined()
      expect(electronMock.handlers.has('process:get-system-metrics')).toBe(false)
      expect(cleanup).toBe(drain)
      await cleanup
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      dispose.mockRestore()
    }
  })

  it('routes sustained resource WARN events to the OS channel and stops the retired owner', () => {
    const onUpdate = vi.fn()
    const scanner = {
      setPerProcRates: vi.fn(), setRateProvider: vi.fn(), onUpdate,
      onZombieDetected: vi.fn(), setRefreshInterval: vi.fn(), setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(), setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(), setScanMode: vi.fn(),
    }
    const emitNotification = vi.fn().mockResolvedValue({})
    resourceAlertMock.evaluate.mockReturnValue([{
      pid: 42, name: 'node.exe', processStartedAt: 100,
      metric: 'memory', value: 1200, threshold: 1024, blacklisted: false,
    }])
    setupProcessHandlers(
      { webContents: { id: 7, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: () => DEFAULT_SETTINGS } as never,
      { processScanner: scanner } as never,
      { emitNotification } as never,
    )
    onUpdate.mock.calls[0][0]([])
    expect(emitNotification).toHaveBeenCalledWith(expect.objectContaining({
      level: 'WARN', channels: ['toast', 'statusbar', 'os-notification'],
    }))
    cleanupProcessHandlers()
    onUpdate.mock.calls[0][0]([])
    expect(emitNotification).toHaveBeenCalledOnce()
  })

  it('only lets the owning renderer cancel a request and aborts it when that renderer is destroyed', async () => {
    let signal!: AbortSignal
    const getProcessDeepDetail = vi.fn((_pid: number, options: { signal: AbortSignal }) => {
      signal = options.signal
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))
    })
    const scanner = {
      getProcessDeepDetail,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 7, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const probe = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL)!
    const cancel = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_CANCEL_PROBE)!
    const owner = sender(7)
    const stranger = sender(8)
    const requestId = '22222222-2222-4222-8222-222222222222'
    const pending = probe({ sender: owner }, { pid: 42, requestId, force: false })
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))

    await expect(cancel({ sender: stranger }, { requestId })).resolves.toBe(false)
    expect(signal.aborted).toBe(false)
    owner.emit('destroyed')

    await assertion
    expect(signal.aborted).toBe(true)
  })

  it('rejects an invalid access probe payload instead of fabricating a not-found result', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )

    const probe = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_PROBE_ACCESS)!
    await expect(probe({ sender: sender(7) }, { pid: 0, requestId: 'invalid' })).rejects.toThrow()
  })

  it('requires an authorized exact process generation for probes from a secondary renderer', async () => {
    const getProcessDeepDetail = vi.fn().mockResolvedValue(null)
    const scanner = {
      getProcessDeepDetail,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const probe = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL)!
    const exactRequest = { pid: 42, processStartedAt: 1_000, force: false }

    await expect(probe({ sender: sender(8) }, exactRequest)).rejects.toThrow(/E_PERMISSION/)
    await expect(probe({ sender: sender(7) }, { pid: 42, force: false })).rejects.toThrow(/exact generation/)
    await expect(probe({ sender: sender(7) }, exactRequest)).resolves.toBeNull()
    expect(isProcessOperationSender).toHaveBeenCalledWith(7, {
      kind: 'process',
      pid: 42,
      processStartedAt: 1_000
    })
    expect(getProcessDeepDetail).toHaveBeenCalledExactlyOnceWith(42, expect.objectContaining({
      processStartedAt: 1_000
    }))
  })

  it('requires an authorized sender, confirmation, and the exact process generation for termination', async () => {
    const killExactProcess = vi.fn().mockResolvedValue(true)
    const scanner = {
      getCachedInventorySnapshot: vi.fn(() => [{
        pid: 4242,
        name: 'node.exe',
        startTime: 1_000,
        startTimeReal: 1_000
      }]),
      killExactProcess,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const terminate = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_KILL)!
    const terminateTree = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_KILL_TREE)!
    const request = {
      target: { kind: 'process', pid: 4242, processStartedAt: 1_000 },
      confirmedBy: 'process-terminate-confirm-dialog'
    }

    await expect(terminate({ sender: sender(8) }, request)).rejects.toThrow(/E_PERMISSION/)
    await expect(terminate({ sender: sender(7) }, 4242)).rejects.toThrow()
    await expect(terminate({ sender: sender(7) }, request)).resolves.toEqual({
      success: true,
      code: 'OK',
      retryable: false,
      reason: 'Process terminated.',
      target: request.target
    })
    expect(killExactProcess).toHaveBeenNthCalledWith(1, request.target, { force: false })
    killExactProcess.mockRejectedValueOnce(Object.assign(
      new Error('Exact process-tree termination requires durable process lineage.'),
      { name: 'ProcessTerminationError', code: 'E_NOT_READY', pid: 4242 }
    ))
    await expect(terminateTree({ sender: sender(7) }, {
      ...request,
      confirmedBy: 'process-tree-terminate-confirm-dialog'
    })).resolves.toEqual({
      success: false,
      code: 'E_NOT_READY',
      retryable: false,
      reason: 'Exact process-tree termination requires durable process lineage.',
      target: request.target
    })
    expect(killExactProcess).toHaveBeenNthCalledWith(2, request.target, { force: true, tree: true })

    killExactProcess.mockRejectedValueOnce(Object.assign(
      new Error('Exact process termination timed out for PID 4242.'),
      { name: 'ProcessTerminationError', code: 'E_TIMEOUT', pid: 4242 }
    ))
    await expect(terminate({ sender: sender(7) }, request)).resolves.toMatchObject({
      success: false,
      code: 'E_TIMEOUT',
      retryable: true,
      target: request.target
    })
    killExactProcess.mockRejectedValueOnce(Object.assign(
      new Error('An exact-generation process remained after termination (PID 4343).'),
      { name: 'ProcessTerminationError', code: 'E_REMAINING', pid: 4343 }
    ))
    await expect(terminateTree({ sender: sender(7) }, {
      ...request,
      confirmedBy: 'process-tree-terminate-confirm-dialog'
    })).resolves.toMatchObject({
      success: false,
      code: 'E_REMAINING',
      retryable: true,
      target: request.target
    })

    killExactProcess.mockRejectedValueOnce(Object.assign(
      new Error('Process generation ended before termination.'),
      { name: 'ProcessGenerationMissingError', code: 'PROCESS_GENERATION_MISSING', pid: 4242 }
    ))
    await expect(terminate({ sender: sender(7) }, request)).resolves.toEqual({
      success: false,
      code: 'E_STALE',
      retryable: false,
      reason: 'Process generation ended before termination.',
      target: request.target
    })

    scanner.getCachedInventorySnapshot.mockReturnValueOnce([{ ...scanner.getCachedInventorySnapshot()[0], startTimeReal: 2_000 }])
    await expect(terminate({ sender: sender(7) }, request)).resolves.toEqual({
      success: false,
      code: 'E_STALE',
      retryable: false,
      reason: 'Process generation is stale or unavailable.',
      target: request.target
    })
    expect(killExactProcess).toHaveBeenCalledTimes(5)
  })

  it('reads short history only through an authorized exact process target', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const getProcessHistory = vi.fn()
      .mockReturnValueOnce({
        target,
        available: true,
        revision: 7,
        cpuHistory: [1],
        memoryHistory: [2]
      })
      .mockReturnValueOnce({ cpuHistory: [], memoryHistory: [] })
    const scanner = {
      getProcessHistory,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const getHistory = electronMock.handlers.get('process:get-history')!
    await expect(getHistory({ sender: sender(8) }, target)).rejects.toThrow(/E_PERMISSION/)
    await expect(getHistory({ sender: sender(7) }, 4242)).rejects.toThrow()
    await expect(getHistory({ sender: sender(7) }, target)).resolves.toEqual({
      target,
      available: true,
      revision: 7,
      cpuHistory: [1],
      memoryHistory: [2]
    })
    await expect(getHistory({ sender: sender(7) }, target)).rejects.toThrow()
    expect(isProcessOperationSender).toHaveBeenCalledWith(7, target)
    expect(getProcessHistory).toHaveBeenCalledWith(target)
  })

  it('reads full relationships only through an authorized exact target and preserves typed availability', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const unavailable = {
      target,
      available: false as const,
      failure: {
        code: 'E_TIMEOUT' as const,
        retryable: true,
        reason: 'The full relationship provider timed out.'
      }
    }
    const getFullRelationship = vi.fn()
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce({ ...unavailable, unexpected: true })
    const scanner = {
      getFullRelationship,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const getRelationship = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP)!

    await expect(getRelationship({ sender: sender(8) }, target)).rejects.toThrow(/E_PERMISSION/)
    await expect(getRelationship({ sender: sender(7) }, target.pid)).rejects.toThrow()
    await expect(getRelationship({ sender: sender(7) }, target)).resolves.toEqual(unavailable)
    await expect(getRelationship({ sender: sender(7) }, target)).rejects.toThrow()
    expect(isProcessOperationSender).toHaveBeenCalledWith(7, target)
    expect(getFullRelationship).toHaveBeenCalledWith(target)
  })

  it('surfaces scanner unavailability instead of returning fake empty process history', async () => {
    const scanner = {
      getProcessHistory: vi.fn(),
      getProcessHistory24h: vi.fn(),
      getProcessHistoryBatch: vi.fn(),
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender: vi.fn(() => true) } as never
    )
    const getShortHistory = electronMock.handlers.get('process:get-history')!
    const getHistory24h = electronMock.handlers.get('process:history-24h')!
    const getHistoryBatch = electronMock.handlers.get('process:history-batch')!
    cleanupProcessHandlers()

    await expect(getShortHistory({ sender: sender(1) }, {
      kind: 'process', pid: 4242, processStartedAt: 1_000
    })).rejects.toMatchObject({ code: 'E_NOT_READY' })
    await expect(getHistory24h({ sender: sender(1) }, {
      exe: 'node.exe', cwd: 'D:/repo'
    })).rejects.toMatchObject({ code: 'E_NOT_READY' })
    await expect(getHistoryBatch({ sender: sender(1) }, {
      keys: ['node.exe|d:/repo']
    })).rejects.toMatchObject({ code: 'E_NOT_READY' })
  })

  it('sets priority only for an authorized, confirmed exact process generation', async () => {
    const setProcessPriority = vi.fn().mockResolvedValue(true)
    const inventory = [{
      pid: 4242,
      name: 'node.exe',
      startTime: 1_000,
      startTimeReal: 1_000
    }]
    const scanner = {
      getCachedInventorySnapshot: vi.fn(() => inventory),
      setProcessPriority,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const setPriority = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_SET_PRIORITY)!
    const request = {
      target: { kind: 'process', pid: 4242, processStartedAt: 1_000 },
      priority: 'RealTime',
      confirmedBy: 'process-priority-menu'
    }

    await expect(setPriority({ sender: sender(8) }, request)).rejects.toThrow(/E_PERMISSION/)
    await expect(setPriority({ sender: sender(7) }, { ...request, confirmedBy: undefined })).rejects.toThrow()
    await expect(setPriority({ sender: sender(7) }, 4242, 'High')).rejects.toThrow()
    await expect(setPriority({ sender: sender(7) }, request)).resolves.toBe(true)
    expect(setProcessPriority).toHaveBeenCalledWith(request.target, 'RealTime')

    inventory[0] = { ...inventory[0], startTimeReal: 2_000 }
    await expect(setPriority({ sender: sender(7) }, request)).resolves.toBe(false)
    expect(setProcessPriority).toHaveBeenCalledTimes(1)

    inventory[0] = { ...inventory[0], name: 'System', startTimeReal: 1_000 }
    await expect(setPriority({ sender: sender(7) }, request)).resolves.toBe(false)
    expect(setProcessPriority).toHaveBeenCalledTimes(1)
  })

  it('requires sender authorization and confirmation for exact manual zombie cleanup', async () => {
    const cleanupResult = {
      cleaned: 0,
      failures: [{
        target: { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 },
        code: 'E_STALE' as const,
        reason: 'generation changed'
      }]
    }
    const cleanupZombies = vi.fn().mockResolvedValue(cleanupResult)
    const scanner = {
      cleanupZombies,
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const cleanup = electronMock.handlers.get(IPC_CHANNELS_EXT.PROCESS_CLEANUP_ZOMBIES)!
    const request = {
      targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
      confirmedBy: 'process-zombie-cleanup-dialog'
    }

    await expect(cleanup({ sender: sender(8) }, request)).rejects.toThrow(/E_PERMISSION/)
    await expect(cleanup({ sender: sender(7) }, { ...request, confirmedBy: undefined })).rejects.toThrow()
    await expect(cleanup({ sender: sender(7) }, request)).resolves.toEqual(cleanupResult)
    expect(cleanupZombies).toHaveBeenCalledWith(request.targets)
  })

  it('rejects renderer batch focus and text injection before the HWND-only executor can run', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const batch = electronMock.handlers.get('process:batch-op')!

    await expect(batch({ sender: sender(1) }, {
      action: 'focus',
      pids: [4242],
      targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
      args: {},
      confirmed: true,
      confirmedBy: 'process-batch-window-focus'
    })).rejects.toThrow(/E_EXACT_RENDERER_PATH_REQUIRED/)
    await expect(batch({ sender: sender(1) }, {
      action: 'inject-text',
      pids: [4242],
      targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
      args: { text: 'must not reach raw HWND executor' },
      confirmed: true,
      confirmedBy: 'process-batch-confirm-dialog'
    })).rejects.toThrow(/E_EXACT_RENDERER_PATH_REQUIRED/)
  })

  it('requires the process-operation sender for confirmed exact watchdog batches', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const isProcessOperationSender = vi.fn((senderId: number) => senderId === 7)
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never,
      { isProcessOperationSender } as never
    )
    const batch = electronMock.handlers.get('process:batch-op')!
    await expect(batch({ sender: sender(8) }, {
      action: 'add-watchdog',
      pids: [4242],
      targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
      args: { tool: 'codex' },
      confirmed: true,
      confirmedBy: 'process-batch-watchdog-confirm-dialog'
    })).rejects.toThrow(/E_PERMISSION/)
    expect(isProcessOperationSender).toHaveBeenCalledWith(8, expect.objectContaining({
      kind: 'process',
      pid: 4242,
      processStartedAt: 1_000
    }))
  })

  it('routes batch progress only to the WebContents that started the job', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    const mainSend = vi.fn()
    setupProcessHandlers(
      { webContents: { id: 1, send: mainSend }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const batch = electronMock.handlers.get('process:batch-op')!
    const owner = sender(7)
    const response = await batch({ sender: owner }, {
      action: 'tag',
      pids: [4242],
      args: { tag: 'owner-bound' },
      confirmed: false,
      dryRun: true
    }) as { jobId: string }

    expect(response.jobId).toBe('11111111-1111-4111-8111-111111111111')
    expect(batchExecutorMock.ownerPublisher).toBeTypeOf('function')
    batchExecutorMock.ownerPublisher?.({ jobId: response.jobId, state: 'running' })
    expect(owner.send).toHaveBeenCalledWith('process:batch-progress', expect.objectContaining({ jobId: response.jobId }))
    expect(mainSend).not.toHaveBeenCalledWith('process:batch-progress', expect.anything())
  })

  it('cancels a batch and removes its owner listener when the owning renderer is destroyed', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const owner = sender(7)
    const batch = electronMock.handlers.get('process:batch-op')!
    const response = await batch({ sender: owner }, {
      action: 'tag',
      pids: [4242],
      args: { tag: 'owner-lifecycle' },
      confirmed: false,
      dryRun: true
    }) as { jobId: string }

    owner.emit('destroyed')

    expect(batchExecutorMock.cancel).toHaveBeenCalledWith({ jobId: response.jobId })
    expect(owner.removeListener).toHaveBeenCalledWith('destroyed', expect.any(Function))
    const status = electronMock.handlers.get('process:batch-status')!
    await expect(status({ sender: owner }, { jobId: response.jobId })).rejects.toThrow(/E_PERMISSION/)
  })

  it('removes a terminal batch owner listener after the status handshake retention grace', async () => {
    vi.useFakeTimers()
    try {
      const scanner = {
        setPerProcRates: vi.fn(),
        setRateProvider: vi.fn(),
        onUpdate: vi.fn(),
        onZombieDetected: vi.fn(),
        setRefreshInterval: vi.fn(),
        setZombieThreshold: vi.fn(),
        setProcessNamePolicies: vi.fn(),
        setHistoryRetentionDays: vi.fn(),
        setDeepRowFields: vi.fn(),
        setScanMode: vi.fn()
      }
      setupProcessHandlers(
        { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
        { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
        { processScanner: scanner } as never
      )
      const owner = sender(7)
      const batch = electronMock.handlers.get('process:batch-op')!
      const response = await batch({ sender: owner }, {
        action: 'tag',
        pids: [4242],
        args: { tag: 'terminal-owner' },
        confirmed: false,
        dryRun: true
      }) as { jobId: string }

      batchExecutorMock.ownerPublisher?.({
        jobId: response.jobId,
        total: 1,
        completed: 1,
        failed: 0,
        results: [{ pid: 4242, status: 'skipped' }],
        state: 'completed'
      })
      expect(owner.removeListener).not.toHaveBeenCalledWith('destroyed', expect.any(Function))

      vi.advanceTimersByTime(PROCESS_BATCH_LIMITS.JOB_RETENTION_MS)

      expect(owner.removeListener).toHaveBeenCalledWith('destroyed', expect.any(Function))
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects duplicate PID and mismatched-target batches before executor start or owner registration', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const batch = electronMock.handlers.get('process:batch-op')!

    await expect(batch({ sender: sender(7) }, {
      action: 'tag',
      pids: [4242, 4242],
      args: { tag: 'duplicate-pid' },
      confirmed: false,
      dryRun: true
    })).rejects.toThrow(/unique/)
    expect(batchExecutorMock.run).not.toHaveBeenCalled()

    await expect(batch({ sender: sender(7) }, {
      action: 'kill',
      pids: [4242, 4243],
      targets: [
        { kind: 'process', pid: 4242, processStartedAt: 1_000 },
        { kind: 'process', pid: 4244, processStartedAt: 1_000 }
      ],
      args: {},
      confirmed: true,
      confirmedBy: 'process-batch-kill-confirm-dialog'
    })).rejects.toThrow(/unique PID set/)
    expect(batchExecutorMock.run).not.toHaveBeenCalled()
  })

  it('exposes a sender-owned status handshake so a fast job cannot finish before start response', async () => {
    const scanner = {
      setPerProcRates: vi.fn(),
      setRateProvider: vi.fn(),
      onUpdate: vi.fn(),
      onZombieDetected: vi.fn(),
      setRefreshInterval: vi.fn(),
      setZombieThreshold: vi.fn(),
      setProcessNamePolicies: vi.fn(),
      setHistoryRetentionDays: vi.fn(),
      setDeepRowFields: vi.fn(),
      setScanMode: vi.fn()
    }
    setupProcessHandlers(
      { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false } as never,
      { getSettings: vi.fn(() => ({ process: { enabled: false, scanInterval: 5000, zombieThresholdMinutes: 60, whitelist: [], blacklist: [], historyRetentionDays: 7, loadDeepFields: true, showSystemProcesses: false } })) } as never,
      { processScanner: scanner } as never
    )
    const owner = sender(7)
    const stranger = sender(8)
    const batch = electronMock.handlers.get('process:batch-op')!
    const response = await batch({ sender: owner }, {
      action: 'tag',
      pids: [4242],
      args: { tag: 'handshake' },
      confirmed: false,
      dryRun: true
    }) as { jobId: string }
    const status = electronMock.handlers.get('process:batch-status')!

    expect(status).toBeTypeOf('function')
    await expect(status({ sender: stranger }, { jobId: response.jobId })).rejects.toThrow(/E_PERMISSION/)
    await expect(status({ sender: owner }, { jobId: response.jobId })).resolves.toMatchObject({
      jobId: response.jobId,
      state: 'running'
    })
  })
})
