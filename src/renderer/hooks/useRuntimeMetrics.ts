import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ExportDiagnosticBundleRequest,
  ExportDiagnosticBundleResponse,
  IpcThrottleReport,
  ReactCommitReport,
  ResetRuntimeMetricsResponse,
  RuntimeMetricsResetScope,
  RuntimeMetricsSnapshot
} from '@shared/observability'
import { DEV_OBS_CHANNELS } from '@shared/observability'
import type {
  ObservabilityExportSnapshotResponse,
  ObservabilityMetricSample,
  ObservabilitySnapshot
} from '@shared/schemas/r8-runtime'

interface UseRuntimeMetricsOptions {
  enabled: boolean
  getReactCommitReport: () => ReactCommitReport
  pollIntervalMs?: number
  resetReactCommitReport: () => void
}

interface UseRuntimeMetricsResult {
  error: string | null
  exportBundle: (request?: Omit<ExportDiagnosticBundleRequest, 'reactCommits'>) => Promise<ExportDiagnosticBundleResponse>
  exportSnapshot: (format: 'json' | 'csv') => Promise<ObservabilityExportSnapshotResponse>
  isRefreshing: boolean
  observabilitySnapshot: ObservabilitySnapshot | null
  refresh: () => Promise<RuntimeMetricsSnapshot | null>
  resetMetrics: (scopes?: readonly RuntimeMetricsResetScope[]) => Promise<ResetRuntimeMetricsResponse>
  snapshot: RuntimeMetricsSnapshot | null
  subscribeObservability: (listener: (samples: ObservabilityMetricSample[]) => void) => () => void
  throttleReport: IpcThrottleReport | null
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '获取运行时指标失败'
}

export function useRuntimeMetrics({
  enabled,
  getReactCommitReport,
  pollIntervalMs = 1000,
  resetReactCommitReport
}: UseRuntimeMetricsOptions): UseRuntimeMetricsResult {
  const [snapshot, setSnapshot] = useState<RuntimeMetricsSnapshot | null>(null)
  const [observabilitySnapshot, setObservabilitySnapshot] = useState<ObservabilitySnapshot | null>(null)
  const [throttleReport, setThrottleReport] = useState<IpcThrottleReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const refreshGeneration = useRef(0)
  const inFlightRefresh = useRef<Promise<RuntimeMetricsSnapshot | null> | null>(null)

  const mergeSnapshot = useCallback((mainSnapshot: RuntimeMetricsSnapshot): RuntimeMetricsSnapshot => ({
    ...mainSnapshot,
    reactCommits: getReactCommitReport()
  }), [getReactCommitReport])

  const refresh = useCallback((): Promise<RuntimeMetricsSnapshot | null> => {
    const generation = refreshGeneration.current
    if (!enabled || (!window.devhub?.devObs && !window.devhub?.r8?.obs)) {
      setSnapshot(null)
      setObservabilitySnapshot(null)
      setThrottleReport(null)
      setError(null)
      setIsRefreshing(false)
      return Promise.resolve(null)
    }

    // A slow sample is shared by interval and manual refreshes, never superseded by another poll.
    if (inFlightRefresh.current) return inFlightRefresh.current

    setIsRefreshing(true)
    const pending = (async (): Promise<RuntimeMetricsSnapshot | null> => {
      try {
        const results = await Promise.allSettled([
          Promise.resolve().then(() => window.devhub.devObs?.getRuntimeMetrics() ?? null),
          Promise.resolve().then(() => window.devhub.devObs?.getThrottleReport() ?? null),
          Promise.resolve().then(() => window.devhub.r8?.obs?.getSnapshot() ?? null)
        ])
        if (generation !== refreshGeneration.current) return null

        const [mainResult, throttleResult, observabilityResult] = results
        if (throttleResult.status === 'fulfilled') setThrottleReport(throttleResult.value)
        if (observabilityResult.status === 'fulfilled') setObservabilitySnapshot(observabilityResult.value)
        const merged = mainResult.status === 'fulfilled' && mainResult.value
          ? mergeSnapshot(mainResult.value)
          : null
        if (mainResult.status === 'fulfilled') setSnapshot(merged)
        const channels = [DEV_OBS_CHANNELS.GET_RUNTIME_METRICS, DEV_OBS_CHANNELS.GET_THROTTLE_REPORT, 'obs:get-snapshot']
        const failures = results.flatMap((result, index) => result.status === 'rejected'
          ? [`${channels[index]}: ${getErrorMessage(result.reason)}`]
          : [])
        setError(failures.length > 0 ? failures.join('\n') : null)
        return merged
      } catch (refreshError) {
        if (generation === refreshGeneration.current) setError(getErrorMessage(refreshError))
        return null
      } finally {
        if (generation === refreshGeneration.current) {
          inFlightRefresh.current = null
          setIsRefreshing(false)
        }
      }
    })()
    inFlightRefresh.current = pending
    return pending
  }, [enabled, mergeSnapshot])

  useEffect(() => {
    void refresh()
    if (!enabled) return

    const timer = window.setInterval(() => {
      void refresh()
    }, pollIntervalMs)

    return () => {
      refreshGeneration.current += 1
      inFlightRefresh.current = null
      window.clearInterval(timer)
    }
  }, [enabled, pollIntervalMs, refresh])

  const resetMetrics = useCallback(async (
    scopes?: readonly RuntimeMetricsResetScope[]
  ): Promise<ResetRuntimeMetricsResponse> => {
    if (!enabled || !window.devhub?.devObs) {
      throw new Error('DEV_OBS_DISABLED')
    }

    const generation = refreshGeneration.current
    const response = await window.devhub.devObs.resetMetrics(scopes)
    if (generation !== refreshGeneration.current) return response
    if (!scopes || scopes.length === 0 || scopes.includes('all')) {
      resetReactCommitReport()
    }

    // A pre-reset sample must not serve as the post-reset refresh.
    await inFlightRefresh.current
    if (generation !== refreshGeneration.current) return response
    await refresh()
    return response
  }, [enabled, refresh, resetReactCommitReport])

  const exportBundle = useCallback(async (
    request?: Omit<ExportDiagnosticBundleRequest, 'reactCommits'>
  ): Promise<ExportDiagnosticBundleResponse> => {
    if (!enabled || !window.devhub?.devObs) {
      throw new Error('DEV_OBS_DISABLED')
    }

    return window.devhub.devObs.exportDiagnosticBundle({
      ...request,
      reactCommits: getReactCommitReport()
    })
  }, [enabled, getReactCommitReport])

  const exportSnapshot = useCallback(async (
    format: 'json' | 'csv'
  ): Promise<ObservabilityExportSnapshotResponse> => {
    if (!enabled || !window.devhub?.r8?.obs) {
      throw new Error('OBS_DISABLED')
    }

    return window.devhub.r8.obs.exportSnapshot({ format })
  }, [enabled])

  const subscribeObservability = useCallback((
    listener: (samples: ObservabilityMetricSample[]) => void
  ): (() => void) => {
    if (!enabled || !window.devhub?.r8?.obs) {
      return () => undefined
    }

    return window.devhub.r8.obs.subscribe(listener)
  }, [enabled])

  return {
    error,
    exportBundle,
    exportSnapshot,
    isRefreshing,
    observabilitySnapshot,
    refresh,
    resetMetrics,
    snapshot,
    subscribeObservability,
    throttleReport
  }
}
