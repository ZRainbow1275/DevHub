import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useProcessStore } from '../stores/processStore'
import { useScanModeStore } from '../stores/scanModeStore'
import { ScannerCache } from '../../main/services/ScannerCache'
import { useScannerStore } from '../stores/scannerStore'
import { useSystemProcesses } from './useSystemProcesses'
import type { ProcessInfo } from '@shared/types-extended'

describe('useSystemProcesses detail request reuse', () => {
  beforeEach(() => {
    useProcessStore.getState().setProcesses([])
    useScannerStore.setState(state => ({
      processes: [],
      scannerStatus: {
        ...state.scannerStatus,
        processes: { ready: false, count: 0, error: null }
      }
    }))
    useScanModeStore.getState().resetForTests()
    Object.assign(window.devhub.scanner, {
      retryScanner: vi.fn(),
      getSnapshot: vi.fn()
    })
    Object.assign(window.devhub, {
      systemProcess: {
        getDeepDetail: vi.fn(),
        cancelProbe: vi.fn().mockResolvedValue(true),
        onUpdated: vi.fn(() => undefined),
        onZombieDetected: vi.fn(() => undefined),
      },
    })
  })

  it('deduplicates concurrent detail IPC, reuses the short cache, and lets explicit refresh bypass it', async () => {
    let resolveFirst!: (value: null) => void
    const first = new Promise<null>((resolve) => { resolveFirst = resolve })
    const getDeepDetail = vi.fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValue(null)
    Object.assign(window.devhub.systemProcess!, { getDeepDetail })
    const { result } = renderHook(() => useSystemProcesses())

    const firstRead = result.current.getDeepDetail(42, false, 1_000)
    const duplicateRead = result.current.getDeepDetail(42, false, 1_000)
    expect(getDeepDetail).toHaveBeenCalledTimes(1)

    resolveFirst(null)
    await expect(Promise.all([firstRead, duplicateRead])).resolves.toEqual([null, null])
    await expect(result.current.getDeepDetail(42, false, 1_000)).resolves.toBeNull()
    expect(getDeepDetail).toHaveBeenCalledTimes(1)

    await expect(result.current.getDeepDetail(42, true, 1_000)).resolves.toBeNull()
    expect(getDeepDetail).toHaveBeenCalledTimes(2)
  })

  it('does not cache detail reads until an exact process generation is known', async () => {
    const getDeepDetail = vi.fn().mockResolvedValue(null)
    Object.assign(window.devhub.systemProcess!, { getDeepDetail })
    const { result } = renderHook(() => useSystemProcesses())

    await result.current.getDeepDetail(43)
    await result.current.getDeepDetail(43)

    expect(getDeepDetail).toHaveBeenCalledTimes(2)
    expect(getDeepDetail.mock.calls.map(([request]) => request.processStartedAt)).toEqual([undefined, undefined])
  })

  it('surfaces an unavailable short-history provider instead of fabricating an empty curve', async () => {
    Object.assign(window.devhub.systemProcess!, { getProcessHistory: undefined })
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.getProcessHistory({
      kind: 'process',
      pid: 4242,
      processStartedAt: 1_000
    })).rejects.toMatchObject({ code: 'E_NOT_READY' })
  })

  it('rejects a legacy empty short-history payload at the renderer trust boundary', async () => {
    Object.assign(window.devhub.systemProcess!, {
      getProcessHistory: vi.fn().mockResolvedValue({ cpuHistory: [], memoryHistory: [] })
    })
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.getProcessHistory({
      kind: 'process',
      pid: 4242,
      processStartedAt: 1_000
    })).rejects.toThrow()
  })

  it('forwards an exact full-relationship target and rejects malformed bridge results', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const unavailable = {
      target,
      available: false as const,
      failure: { code: 'E_STALE' as const, retryable: false, reason: 'Process generation changed.' }
    }
    const getFullRelationship = vi.fn()
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce({ ...unavailable, unexpected: true })
    Object.assign(window.devhub.systemProcess!, { getFullRelationship })
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.getFullRelationship(target)).resolves.toEqual(unavailable)
    expect(getFullRelationship).toHaveBeenCalledWith(target)
    await expect(result.current.getFullRelationship(target)).rejects.toThrow()
  })

  it('preserves typed stale and timeout termination results across the renderer bridge', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const stale = {
      success: false as const,
      code: 'E_STALE' as const,
      retryable: false,
      reason: 'Process generation is stale or unavailable.',
      target
    }
    const timeout = {
      success: false as const,
      code: 'E_TIMEOUT' as const,
      retryable: true,
      reason: 'Exact process termination timed out.',
      target
    }
    const success = {
      success: true as const,
      code: 'OK' as const,
      retryable: false,
      reason: 'Process terminated.',
      target
    }
    const kill = vi.fn()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(success)
    const killTree = vi.fn().mockResolvedValue(timeout)
    Object.assign(window.devhub.systemProcess!, { kill, killTree })
    useProcessStore.getState().setProcesses([{
      pid: target.pid,
      name: 'node.exe',
      command: 'node',
      cpu: 1,
      memory: 10,
      startTimeReal: target.processStartedAt
    } as never])
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.killProcess(target)).resolves.toEqual(stale)
    await expect(result.current.killProcessTree(target)).resolves.toEqual(timeout)
    expect(useProcessStore.getState().processes).toHaveLength(1)

    await act(async () => {
      await expect(result.current.killProcess(target)).resolves.toEqual(success)
    })
    expect(useProcessStore.getState().processes).toEqual([])
  })

  it('maps rejected or invalid termination bridge payloads to strict failures', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const timeout = Object.assign(new Error('E_TIMEOUT: destructive IPC timed out'), { code: 'E_TIMEOUT' })
    const kill = vi.fn().mockRejectedValue(timeout)
    const killTree = vi.fn().mockResolvedValue({ success: false, error: 'legacy boolean transport' })
    Object.assign(window.devhub.systemProcess!, { kill, killTree })
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.killProcess(target)).resolves.toEqual({
      success: false,
      code: 'E_TIMEOUT',
      retryable: true,
      reason: 'E_TIMEOUT: destructive IPC timed out',
      target,
    })
    await expect(result.current.killProcessTree(target)).resolves.toMatchObject({
      success: false,
      code: 'E_FAILED',
      retryable: true,
      target,
    })
  })

  it('submits a confirmed exact zombie snapshot and rejects it after same-PID reuse', async () => {
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const zombie: ProcessInfo = {
      pid: target.pid,
      name: 'node.exe',
      command: 'node dev-server.js',
      cpu: 0,
      memory: 1,
      status: 'running',
      startTime: target.processStartedAt,
      startTimeReal: target.processStartedAt,
      type: 'dev-server',
    }
    const cleanupZombies = vi.fn().mockResolvedValue({ cleaned: 0, failures: [] })
    useProcessStore.getState().setZombies([zombie])
    Object.assign(window.devhub.systemProcess!, { cleanupZombies })
    const { result } = renderHook(() => useSystemProcesses())

    await expect(result.current.cleanupZombies([target])).resolves.toEqual({ cleaned: 0, failures: [] })
    expect(cleanupZombies).toHaveBeenCalledExactlyOnceWith({
      targets: [target],
      confirmedBy: 'process-zombie-cleanup-dialog',
    })

    act(() => {
      useProcessStore.getState().setZombies([{ ...zombie, startTimeReal: 2_000 }])
    })
    await expect(result.current.cleanupZombies([target])).resolves.toEqual({
      cleaned: 0,
      failures: [{
        target,
        code: 'E_STALE',
        reason: 'The confirmed zombie process generation is stale or no longer eligible.',
      }],
    })
    expect(cleanupZombies).toHaveBeenCalledTimes(1)
  })

  it('subscribes to live process rows only while its resident view is active', () => {
    const unsubscribeUpdated = vi.fn()
    const unsubscribeZombies = vi.fn()
    const onUpdated = vi.fn(() => unsubscribeUpdated)
    const onZombieDetected = vi.fn(() => unsubscribeZombies)
    Object.assign(window.devhub.systemProcess!, { onUpdated, onZombieDetected })

    const { rerender, unmount } = renderHook(
      ({ enabled }) => useSystemProcesses(enabled),
      { initialProps: { enabled: false } }
    )
    expect(onUpdated).not.toHaveBeenCalled()
    expect(onZombieDetected).not.toHaveBeenCalled()

    rerender({ enabled: true })
    expect(onUpdated).toHaveBeenCalledTimes(1)
    expect(onZombieDetected).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    expect(unsubscribeUpdated).toHaveBeenCalledTimes(1)
    expect(unsubscribeZombies).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('keys detail reuse by process generation and forwards abort to the main probe owner', async () => {
    let resolveOld!: (value: null) => void
    const getDeepDetail = vi.fn()
      .mockImplementationOnce(() => new Promise<null>((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce(null)
    const cancelProbe = vi.fn().mockResolvedValue(true)
    Object.assign(window.devhub.systemProcess!, { getDeepDetail, cancelProbe })
    const { result } = renderHook(() => useSystemProcesses())
    const controller = new AbortController()

    const oldGeneration = result.current.getDeepDetail(42, false, 1_000, controller.signal)
    const newGeneration = result.current.getDeepDetail(42, false, 2_000)
    expect(getDeepDetail).toHaveBeenCalledTimes(2)
    const oldRequestId = getDeepDetail.mock.calls[0]![0].requestId

    controller.abort()
    resolveOld(null)
    await Promise.all([oldGeneration, newGeneration])

    expect(cancelProbe).toHaveBeenCalledWith(oldRequestId)
    expect(getDeepDetail.mock.calls.map(([request]) => request.processStartedAt)).toEqual([1_000, 2_000])
  })

  it('forwards generation and abort for environment and module probes', async () => {
    let resolveEnvironment!: (value: unknown) => void
    let resolveModules!: (value: unknown) => void
    const getEnvironment = vi.fn((_request: unknown) => new Promise(resolve => { resolveEnvironment = resolve }))
    const getModules = vi.fn((_request: unknown) => new Promise(resolve => { resolveModules = resolve }))
    const cancelProbe = vi.fn().mockResolvedValue(true)
    Object.assign(window.devhub.systemProcess!, { getEnvironment, getModules, cancelProbe })
    const { result } = renderHook(() => useSystemProcesses())
    const environmentController = new AbortController()
    const modulesController = new AbortController()

    const environment = result.current.getEnvironment(42, 1_000, environmentController.signal)
    const modules = result.current.getModules(42, 1_000, modulesController.signal)
    const environmentRequest = getEnvironment.mock.calls[0]![0] as { requestId: string; pid: number; processStartedAt?: number; force: boolean }
    const modulesRequest = getModules.mock.calls[0]![0] as { requestId: string; pid: number; processStartedAt?: number; force: boolean }
    environmentController.abort()
    modulesController.abort()
    resolveEnvironment({ pid: 42, processStartedAt: 1_000, variables: {}, available: true, requiresElevation: false, source: 'powershell', triedAt: 1 })
    resolveModules({ pid: 42, processStartedAt: 1_000, modules: [], available: true, requiresElevation: false, source: 'powershell', triedAt: 1 })
    await Promise.all([environment, modules])

    expect(environmentRequest).toMatchObject({ pid: 42, processStartedAt: 1_000, force: false })
    expect(modulesRequest).toMatchObject({ pid: 42, processStartedAt: 1_000, force: false })
    expect(cancelProbe).toHaveBeenCalledWith(environmentRequest.requestId)
    expect(cancelProbe).toHaveBeenCalledWith(modulesRequest.requestId)
  })

  it('rejects pre-aborted probes before creating IPC work or cancellation traffic', async () => {
    const getDeepDetail = vi.fn()
    const probeAccess = vi.fn()
    const getConnections = vi.fn()
    const getEnvironment = vi.fn()
    const getModules = vi.fn()
    const cancelProbe = vi.fn()
    Object.assign(window.devhub.systemProcess!, {
      getDeepDetail,
      probeAccess,
      getConnections,
      getEnvironment,
      getModules,
      cancelProbe
    })
    const { result } = renderHook(() => useSystemProcesses())
    const controller = new AbortController()
    controller.abort()

    await Promise.all([
      expect(result.current.getDeepDetail(42, false, 1_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' }),
      expect(result.current.probeAccess(42, 1_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' }),
      expect(result.current.getConnections(42, 1_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' }),
      expect(result.current.getEnvironment(42, 1_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' }),
      expect(result.current.getModules(42, 1_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    ])

    expect(getDeepDetail).not.toHaveBeenCalled()
    expect(probeAccess).not.toHaveBeenCalled()
    expect(getConnections).not.toHaveBeenCalled()
    expect(getEnvironment).not.toHaveBeenCalled()
    expect(getModules).not.toHaveBeenCalled()
    expect(cancelProbe).not.toHaveBeenCalled()
  })

  it('preserves the last trusted rows when the central scan manager reports a soft failure', async () => {
    const trusted = { pid: 88, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as never
    useProcessStore.getState().setProcesses([trusted])
    Object.assign(window.devhub.systemProcess!, {
      scan: vi.fn()
    })
    Object.assign(window.devhub.scanner, {
      retryScanner: vi.fn().mockResolvedValue({ success: false, error: 'provider unavailable' })
    })
    const { result } = renderHook(() => useSystemProcesses())

    let rows: unknown
    await act(async () => {
      rows = await result.current.scan()
    })
    expect(rows).toEqual([trusted])
    expect(useProcessStore.getState().processes).toEqual([trusted])
    expect(window.devhub.systemProcess?.scan).not.toHaveBeenCalled()
    expect(window.devhub.scanner.retryScanner).toHaveBeenCalledWith('processes')
  })

  it('does not commit a central snapshot from an older mode revision', async () => {
    const trusted = { pid: 89, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as never
    useProcessStore.getState().setProcesses([trusted])
    useScannerStore.setState({ processes: [trusted] })
    useScanModeStore.getState().hydrate({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'all',
      revision: 4,
      scanRevision: 4,
      pending: false,
      stale: false,
      retryable: false
    })
    const oldCache = new ScannerCache()
    oldCache.updateProcesses([{ pid: 90, name: 'old.exe', command: 'old', cpu: 1, memory: 10 } as never], {
      inventoryMode: 'all',
      scanRevision: 3
    })
    Object.assign(window.devhub.scanner, {
      retryScanner: vi.fn().mockResolvedValue({ success: true }),
      getSnapshot: vi.fn().mockResolvedValue(oldCache.getSnapshot())
    })
    const { result } = renderHook(() => useSystemProcesses())

    await act(async () => {
      await expect(result.current.scan()).resolves.toEqual([trusted])
    })

    expect(useProcessStore.getState().processes).toEqual([trusted])
    expect(window.devhub.scanner.getSnapshot).not.toHaveBeenCalled()
  })

  it('uses the canonical scanner stream after refresh without replaying a cloned snapshot', async () => {
    const trusted = { pid: 91, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as never
    useProcessStore.getState().setProcesses([trusted])
    useScannerStore.setState({ processes: [trusted] })
    const retryScanner = vi.fn().mockResolvedValue({ success: true })
    const getSnapshot = vi.fn().mockRejectedValue(new Error('legacy snapshot path must not run'))
    Object.assign(window.devhub.scanner, { retryScanner, getSnapshot })
    const { result } = renderHook(() => useSystemProcesses())

    await act(async () => {
      await expect(result.current.scan()).resolves.toEqual([trusted])
    })

    expect(useProcessStore.getState().processes).toEqual([trusted])
    expect(getSnapshot).not.toHaveBeenCalled()
  })

  it('preserves trusted rows when the central retry bridge rejects', async () => {
    const trusted = { pid: 92, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as never
    useProcessStore.getState().setProcesses([trusted])
    const getSnapshot = vi.fn()
    Object.assign(window.devhub.scanner, {
      retryScanner: vi.fn().mockRejectedValue(new Error('E_TIMEOUT')),
      getSnapshot
    })
    const { result } = renderHook(() => useSystemProcesses())

    await act(async () => {
      await expect(result.current.scan()).resolves.toEqual([trusted])
    })

    expect(useProcessStore.getState().processes).toEqual([trusted])
    expect(getSnapshot).not.toHaveBeenCalled()
  })

  it('waits for the canonical broadcast instead of clearing trusted rows after retry success', async () => {
    const trusted = { pid: 93, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as never
    useProcessStore.getState().setProcesses([trusted])
    const getSnapshot = vi.fn()
    Object.assign(window.devhub.scanner, {
      retryScanner: vi.fn().mockResolvedValue({ success: true }),
      getSnapshot
    })
    const { result } = renderHook(() => useSystemProcesses())

    await act(async () => {
      await expect(result.current.scan()).resolves.toEqual([trusted])
    })

    expect(useProcessStore.getState().processes).toEqual([trusted])
    expect(getSnapshot).not.toHaveBeenCalled()
  })
})
