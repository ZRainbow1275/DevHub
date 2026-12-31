import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildEmptyReactCommitReport, type ResetRuntimeMetricsResponse, type RuntimeMetricsSnapshot } from '@shared/observability'
import type { ObservabilitySnapshot } from '@shared/schemas/r8-runtime'
import { useRuntimeMetrics } from './useRuntimeMetrics'

const originalDevObs = window.devhub.devObs
const originalR8 = window.devhub.r8

afterEach(() => {
  vi.useRealTimers()
  Object.assign(window.devhub, { devObs: originalDevObs, r8: originalR8 })
})

function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error('Missing pending source') }
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

function localSnapshot(collectedAt = 100): ObservabilitySnapshot {
  return {
    collectedAt, windowStart: 0, windowEnd: collectedAt,
    metrics: [{ kind: 'memory-rss', ts: collectedAt, value: 42 }],
    globalCounters: { totalIpcRequests: 7, totalRateLimited: 0, totalNotifications: 0, totalAssertionViolations: 0, activeInstances: 1 },
    health: { overall: 'healthy', issues: [] }
  }
}

function developerSnapshot(sampledAt = 100): RuntimeMetricsSnapshot {
  const series = { capacity: 10, size: 1, items: [{ ts: sampledAt, v: 42 }], wrapped: false }
  return {
    schemaVersion: 1, sampledAt, mainRss: series, rendererRss: series, cpuSeries: series,
    psChildCount: 1, psChildPids: [4242], cpuNow: 12, cpu5mAvg: 10,
    ipcRpm: { generatedAt: sampledAt, windowMs: 60_000, top: [], truncated: false },
    reactCommits: buildEmptyReactCommitReport(),
    extended: {
      scannerHealth: [], scannerBackpressure: [], recentErrors: [], cacheSizes: [],
      disposalPending: 0, lastDisposalReport: null,
      psPoolStats: { workers: 1, idle: 1, busy: 0, queued: 0, completedTotal: 1, failedTotal: 0, timedOutTotal: 0, abortedTotal: 0, maxObservedQueue: 0, runningPids: [] }
    }
  }
}

function installBridges(developer = true) {
  const devObs = {
    getRuntimeMetrics: vi.fn().mockResolvedValue(developerSnapshot()),
    getThrottleReport: vi.fn().mockResolvedValue({ generatedAt: 100, channels: {} }),
    resetMetrics: vi.fn().mockResolvedValue({ cleared: ['all'] }),
    exportDiagnosticBundle: vi.fn().mockResolvedValue({ path: 'local-bundle.json', bytes: 100 })
  }
  const obs = {
    getSnapshot: vi.fn().mockResolvedValue(localSnapshot()),
    exportSnapshot: vi.fn().mockResolvedValue({ success: true, sizeBytes: 100, filePath: 'local-snapshot.json' }),
    subscribe: vi.fn(() => vi.fn())
  }
  Object.assign(window.devhub, { devObs: developer ? devObs : undefined, r8: { ...originalR8, obs } })
  const options = { enabled: true, pollIntervalMs: 60_000, getReactCommitReport: vi.fn(buildEmptyReactCommitReport), resetReactCommitReport: vi.fn() }
  return { devObs, obs, options }
}

describe('useRuntimeMetrics independent source availability', () => {
  it('keeps packaged-default public snapshot/export/stream available without developer calls', async () => {
    const { devObs, obs, options } = installBridges(false)
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.observabilitySnapshot).toEqual(localSnapshot()))
    expect(result.current.snapshot).toBeNull()
    expect(result.current.throttleReport).toBeNull()
    expect(result.current.error).toBeNull()
    expect(devObs.getRuntimeMetrics).not.toHaveBeenCalled()
    expect(options.getReactCommitReport).not.toHaveBeenCalled()
    await expect(result.current.exportSnapshot('json')).resolves.toMatchObject({ success: true })
    expect(obs.exportSnapshot).toHaveBeenCalledWith({ format: 'json' })
    const listener = vi.fn()
    const unsubscribe = result.current.subscribeObservability(listener)
    expect(obs.subscribe).toHaveBeenCalledWith(listener)
    unsubscribe()
    await expect(result.current.resetMetrics()).rejects.toThrow('DEV_OBS_DISABLED')
    await expect(result.current.exportBundle()).rejects.toThrow('DEV_OBS_DISABLED')
    expect(options.resetReactCommitReport).not.toHaveBeenCalled()
  })

  it('publishes public data and throttle when developer metrics rejects, retaining its real reason', async () => {
    const { devObs, options } = installBridges()
    devObs.getRuntimeMetrics.mockRejectedValue(new Error('DEV_OBS_DISABLED'))
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.isRefreshing).toBe(false))
    await waitFor(() => expect(result.current.error).toContain('dev:get-runtime-metrics: DEV_OBS_DISABLED'))
    expect(result.current.observabilitySnapshot).toEqual(localSnapshot())
    expect(result.current.throttleReport).toEqual({ generatedAt: 100, channels: {} })
    expect(result.current.snapshot).toBeNull()
  })

  it('publishes developer metrics when the public source rejects, and retains the trusted public snapshot', async () => {
    const { devObs, obs, options } = installBridges()
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.observabilitySnapshot).toEqual(localSnapshot()))
    const trusted = result.current.observabilitySnapshot
    devObs.getRuntimeMetrics.mockResolvedValue(developerSnapshot(200))
    obs.getSnapshot.mockRejectedValue(new Error('E_OBS_PROVIDER_UNAVAILABLE'))
    await act(async () => { await result.current.refresh() })
    expect(result.current.snapshot?.sampledAt).toBe(200)
    expect(result.current.observabilitySnapshot).toBe(trusted)
    expect(result.current.error).toContain('obs:get-snapshot: E_OBS_PROVIDER_UNAVAILABLE')
  })

  it('retains each failed developer source while publishing a fresh public result, then clears recovered errors', async () => {
    const { devObs, obs, options } = installBridges()
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    const trustedMetrics = result.current.snapshot
    const trustedThrottle = result.current.throttleReport
    devObs.getRuntimeMetrics.mockRejectedValue(new Error('E_METRICS_UNAVAILABLE'))
    devObs.getThrottleReport.mockRejectedValue(new Error('E_THROTTLE_UNAVAILABLE'))
    obs.getSnapshot.mockResolvedValue(localSnapshot(200))
    await act(async () => { await result.current.refresh() })
    expect(result.current.snapshot).toBe(trustedMetrics)
    expect(result.current.throttleReport).toBe(trustedThrottle)
    expect(result.current.observabilitySnapshot?.collectedAt).toBe(200)
    expect(result.current.error).toContain('dev:get-runtime-metrics: E_METRICS_UNAVAILABLE')
    expect(result.current.error).toContain('dev:get-throttle-report: E_THROTTLE_UNAVAILABLE')
    devObs.getRuntimeMetrics.mockResolvedValue(developerSnapshot(300))
    devObs.getThrottleReport.mockResolvedValue({ generatedAt: 300, channels: {} })
    await act(async () => { await result.current.refresh() })
    expect(result.current.snapshot?.sampledAt).toBe(300)
    expect(result.current.error).toBeNull()
  })

  it('isolates a synchronous source throw and does not republish a closed polling generation', async () => {
    const { devObs, obs, options } = installBridges()
    devObs.getThrottleReport.mockImplementation(() => { throw new Error('E_SYNC_THROTTLE') })
    const { result, rerender } = renderHook(({ enabled }) => useRuntimeMetrics({ ...options, enabled }), { initialProps: { enabled: true } })
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    expect(result.current.error).toContain('dev:get-throttle-report: E_SYNC_THROTTLE')
    let resolveSnapshot: (value: ObservabilitySnapshot) => void = () => { throw new Error('Missing pending source') }
    obs.getSnapshot.mockImplementation(() => new Promise(resolve => { resolveSnapshot = resolve }))
    let pending: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    act(() => { pending = result.current.refresh() })
    await act(async () => { await Promise.resolve() })
    rerender({ enabled: false })
    await act(async () => { resolveSnapshot(localSnapshot(400)); await pending })
    expect(result.current.observabilitySnapshot).toBeNull()
    expect(result.current.snapshot).toBeNull()
    expect(result.current.throttleReport).toBeNull()
    expect(result.current.error).toBeNull()
    expect(result.current.isRefreshing).toBe(false)
  })

  it('coalesces interval and manual refreshes so reverse-order responses cannot overwrite a newer cycle', async () => {
    vi.useFakeTimers()
    const { devObs, obs, options } = installBridges()
    const observedSampleTimes: number[] = []
    const { result } = renderHook(() => {
      const metrics = useRuntimeMetrics({ ...options, pollIntervalMs: 1000 })
      const sampledAt = metrics.observabilitySnapshot?.collectedAt
      if (sampledAt !== undefined && sampledAt !== observedSampleTimes.at(-1)) observedSampleTimes.push(sampledAt)
      return metrics
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.snapshot?.sampledAt).toBe(100)

    const older = deferred<ObservabilitySnapshot>()
    const newer = deferred<ObservabilitySnapshot>()
    obs.getSnapshot.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    devObs.getRuntimeMetrics.mockRejectedValueOnce(new Error('E_OLDER_METRICS')).mockResolvedValueOnce(developerSnapshot(300))
    let first: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    let manual: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    act(() => {
      first = result.current.refresh()
      manual = result.current.refresh()
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(3500) })
    await act(async () => {
      newer.resolve(localSnapshot(300))
      await vi.advanceTimersByTimeAsync(0)
      older.resolve(localSnapshot(200))
      await Promise.all([first, manual])
    })

    expect(observedSampleTimes, 'reverse-order completion must not roll back the displayed snapshot').toEqual([...observedSampleTimes].sort((left, right) => left - right))
    expect(obs.getSnapshot, 'interval and manual refresh must reuse the one in-flight source request').toHaveBeenCalledTimes(2)
    expect(manual).toBe(first)
    expect(result.current.observabilitySnapshot?.collectedAt).toBe(200)
    expect(result.current.snapshot?.sampledAt).toBe(100)
    expect(result.current.error).toContain('dev:get-runtime-metrics: E_OLDER_METRICS')
    expect(result.current.isRefreshing).toBe(false)

    await act(async () => { await result.current.refresh() })
    expect(obs.getSnapshot).toHaveBeenCalledTimes(3)
    expect(result.current.observabilitySnapshot?.collectedAt).toBe(300)
    expect(result.current.snapshot?.sampledAt).toBe(300)
    expect(result.current.error).toBeNull()
  })

  it('starts a fresh request after reopening without an old completion clearing the active flight', async () => {
    const { devObs, obs, options } = installBridges()
    const { result, rerender } = renderHook(({ enabled }) => useRuntimeMetrics({ ...options, enabled }), { initialProps: { enabled: true } })
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    const older = deferred<ObservabilitySnapshot>()
    const active = deferred<ObservabilitySnapshot>()
    obs.getSnapshot.mockReturnValueOnce(older.promise).mockReturnValueOnce(active.promise)
    let abandoned: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    act(() => { abandoned = result.current.refresh() })
    await act(async () => { await Promise.resolve() })
    rerender({ enabled: false })
    devObs.getRuntimeMetrics.mockResolvedValue(developerSnapshot(300))
    rerender({ enabled: true })
    await act(async () => { await Promise.resolve() })
    await act(async () => { older.resolve(localSnapshot(200)); await abandoned })
    expect(result.current.observabilitySnapshot).toBeNull()
    expect(result.current.snapshot).toBeNull()
    expect(result.current.isRefreshing).toBe(true)
    let joined: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    act(() => { joined = result.current.refresh() })
    expect(obs.getSnapshot).toHaveBeenCalledTimes(3)
    await act(async () => { active.resolve(localSnapshot(400)); await joined })
    expect(result.current.observabilitySnapshot?.collectedAt).toBe(400)
    expect(result.current.snapshot?.sampledAt).toBe(300)
    expect(result.current.error).toBeNull()
    expect(result.current.isRefreshing).toBe(false)
  })

  it('refreshes after reset rather than reusing a snapshot request started before the reset', async () => {
    const { devObs, obs, options } = installBridges()
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    const beforeReset = deferred<ObservabilitySnapshot>()
    obs.getSnapshot.mockReturnValueOnce(beforeReset.promise).mockResolvedValue(localSnapshot(300))
    devObs.getRuntimeMetrics.mockResolvedValueOnce(developerSnapshot(200)).mockResolvedValue(developerSnapshot(300))
    let pending: Promise<RuntimeMetricsSnapshot | null> = Promise.resolve(null)
    let reset: Promise<unknown> = Promise.resolve(null)
    act(() => {
      pending = result.current.refresh()
      reset = result.current.resetMetrics(['rss'])
    })
    await act(async () => { await Promise.resolve() })
    expect(devObs.resetMetrics).toHaveBeenCalledWith(['rss'])
    expect(obs.getSnapshot).toHaveBeenCalledTimes(2)
    await act(async () => { beforeReset.resolve(localSnapshot(200)); await Promise.all([pending, reset]) })
    expect(obs.getSnapshot).toHaveBeenCalledTimes(3)
    expect(result.current.observabilitySnapshot?.collectedAt).toBe(300)
    expect(result.current.snapshot?.sampledAt).toBe(300)
  })

  it('does not resume a reset from a closed lifecycle even after reopening', async () => {
    const { devObs, obs, options } = installBridges()
    const { result, rerender } = renderHook(({ enabled }) => useRuntimeMetrics({ ...options, enabled }), { initialProps: { enabled: true } })
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    for (const reopenBeforeResetSettles of [false, true]) {
      const backendReset = deferred<ResetRuntimeMetricsResponse>()
      devObs.resetMetrics.mockReturnValueOnce(backendReset.promise)
      let pending: Promise<ResetRuntimeMetricsResponse> = Promise.resolve({ cleared: [] })
      act(() => { pending = result.current.resetMetrics(['all']) })
      rerender({ enabled: false })
      if (reopenBeforeResetSettles) {
        rerender({ enabled: true })
        await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
      }
      const sourceCalls = obs.getSnapshot.mock.calls.length
      await act(async () => {
        backendReset.resolve({ cleared: ['all'] })
        await expect(pending).resolves.toEqual({ cleared: ['all'] })
      })
      expect(obs.getSnapshot, 'closed reset must not start another source sample').toHaveBeenCalledTimes(sourceCalls)
      expect(devObs.getRuntimeMetrics).toHaveBeenCalledTimes(sourceCalls)
      expect(options.resetReactCommitReport).not.toHaveBeenCalled()
      expect(result.current.snapshot?.sampledAt ?? null).toBe(reopenBeforeResetSettles ? 100 : null)
      expect(result.current.observabilitySnapshot?.collectedAt ?? null).toBe(reopenBeforeResetSettles ? 100 : null)
      expect(result.current.error).toBeNull()
      expect(result.current.isRefreshing).toBe(false)
      if (!reopenBeforeResetSettles) {
        rerender({ enabled: true })
        await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
      }
    }
  })

  it('preserves enabled reset/export entry points and passes the actual commit report', async () => {
    const { devObs, options } = installBridges()
    const { result } = renderHook(() => useRuntimeMetrics(options))
    await waitFor(() => expect(result.current.snapshot?.sampledAt).toBe(100))
    await act(async () => { await result.current.resetMetrics(['rss']) })
    expect(devObs.resetMetrics).toHaveBeenCalledWith(['rss'])
    expect(options.resetReactCommitReport).not.toHaveBeenCalled()
    await act(async () => { await result.current.resetMetrics(['all']) })
    expect(options.resetReactCommitReport).toHaveBeenCalledOnce()
    await result.current.exportBundle({ includeLogs: false })
    expect(devObs.exportDiagnosticBundle).toHaveBeenCalledWith({ includeLogs: false, reactCommits: expect.objectContaining({ top: [] }) })
  })
})
