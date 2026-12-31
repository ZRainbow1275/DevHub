import { useEffect, useRef } from 'react'

import type { ProcessLoadDeepResult, ProcessUnifiedViewModel, SystemMetricsDegraded } from '@shared/schemas/system-monitor'
import type { ProcessDeepFields } from '../stores/processStore'

// source: 02-spec §3.4/§5.4/§5.5 — bounded, throttled visible-row deep-load + unified merge. The base
// scan path (window.devhub.systemProcess.scan / onUpdated) is the source of the row set; this hook only
// ENRICHES the currently visible/virtualized PIDs with deep fields (threads/handles/priority/user/
// startTimeReal) and best-effort per-proc rates (disk/network/gpu). It NEVER blocks the base scan and
// NEVER fabricates values: a degraded rate family stays undefined so the cell renders "不可用".

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

// Hard cap on how many PIDs we deep-load per tick. The visible/virtualized window is already small, but
// this guards against an oversized overscan or a programmatic call with the whole list.
const MAX_DEEP_LOAD_PIDS = 60

// Throttle: deep-load the visible window at most this often. The shared base scanner currently runs
// roughly every 2s; this 4s enrichment cadence stays bounded and never starts a second per-PID probe.
export const DEEP_LOAD_INTERVAL_MS = 4000
export const DEEP_LOAD_SETTLE_MS = 250

type ProcessDeepLoadBridge = NonNullable<typeof window.devhub.systemProcess>

interface SharedDeepSnapshot {
  source: ProcessDeepLoadBridge
  key: string
  result: ProcessLoadDeepResult
  loadedAt: number
}

let sharedDeepSnapshot: SharedDeepSnapshot | null = null
let sharedDeepRequest: Promise<ProcessLoadDeepResult | null> | null = null

async function loadDeepShared(
  source: ProcessDeepLoadBridge,
  pids: number[],
  cacheTtlMs: number
): Promise<ProcessLoadDeepResult | null> {
  const key = pids.join(',')
  if (
    sharedDeepSnapshot?.source === source
    && sharedDeepSnapshot.key === key
    && Date.now() - sharedDeepSnapshot.loadedAt < cacheTtlMs
  ) {
    return sharedDeepSnapshot.result
  }

  // A renderer remount must not fan out a second PowerShell-heavy deep scan while the previous
  // one is still settling. A superseded view accepts that bounded result; the active view refreshes
  // its exact visible set on the next interval instead of replaying every transient request.
  if (sharedDeepRequest) {
    return sharedDeepRequest.catch(() => null)
  }

  const loadDeep = source.loadDeep
  if (typeof loadDeep !== 'function') return null
  const pending = loadDeep(pids)
  sharedDeepRequest = pending
  try {
    const result = await pending
    sharedDeepSnapshot = { source, key, result, loadedAt: Date.now() }
    return result
  } finally {
    if (sharedDeepRequest === pending) sharedDeepRequest = null
  }
}

// Rate families that, when listed in the unified payload's `degraded`, must NOT be merged as values —
// the corresponding cells stay "不可用" (honest unavailability, never a fabricated 0).
const RATE_FIELDS_BY_FAMILY: Record<Exclude<SystemMetricsDegraded, 'perProcDiskNetGpu'> | 'perProcDiskNetGpu', Array<keyof ProcessDeepFields>> = {
  disk: ['diskReadRate', 'diskWriteRate'],
  network: ['netRate'],
  gpu: ['gpuPercent'],
  perProcDiskNetGpu: ['diskReadRate', 'diskWriteRate', 'netRate', 'gpuPercent']
}

/**
 * Translate a unified VM row + the payload's degraded families into the additive deep-field patch that
 * mergeDeepFields consumes. Degraded rate families are stripped to undefined so they never overwrite an
 * existing value with a (possibly absent) one and never fabricate a number.
 */
export function unifiedRowToDeepFields(
  row: ProcessUnifiedViewModel,
  degraded: readonly SystemMetricsDegraded[] = []
): ProcessDeepFields {
  const suppressed = new Set<keyof ProcessDeepFields>()
  for (const family of degraded) {
    for (const field of RATE_FIELDS_BY_FAMILY[family] ?? []) {
      suppressed.add(field)
    }
  }

  const pick = <K extends keyof ProcessDeepFields>(key: K): ProcessDeepFields[K] => {
    if (suppressed.has(key)) return undefined
    return row[key]
  }

  return {
    threadCount: row.threadCount,
    handleCount: row.handleCount,
    priority: row.priority,
    userName: row.userName,
    startTimeReal: row.startTimeReal,
    diskReadRate: pick('diskReadRate'),
    diskWriteRate: pick('diskWriteRate'),
    netRate: pick('netRate'),
    gpuPercent: pick('gpuPercent'),
    isSuspended: row.isSuspended,
    elevatedFieldsAvailable: row.elevatedFieldsAvailable
  }
}

/** Build the by-PID deep-field map from a unified payload (rows + degraded families). */
export function buildDeepFieldsByPid(
  rows: readonly ProcessUnifiedViewModel[],
  degraded: readonly SystemMetricsDegraded[] = []
): Map<number, ProcessDeepFields> {
  const byPid = new Map<number, ProcessDeepFields>()
  for (const row of rows) {
    byPid.set(row.pid, unifiedRowToDeepFields(row, degraded))
  }
  return byPid
}

export interface UseVisibleRowDeepLoadOptions {
  /** PIDs currently rendered by the virtualized list (visible window + overscan). */
  visiblePids: number[]
  /** Additive store merge action (mergeDeepFields). */
  mergeDeepFields: (byPid: Map<number, ProcessDeepFields>) => void
  /** Disable when the list view is not active (card/tree/treemap/grouped) to avoid needless polling. */
  enabled?: boolean
  intervalMs?: number
  /** source: 02-spec §3.3/§5.4 — surface the per-proc rate families that are unavailable (disk/net/gpu
   * counters missing, or R9.F2.perProcDiskNetGpu OFF) so the headers/cells show "不可用", not 0. */
  onDegraded?: (degraded: SystemMetricsDegraded[]) => void
}

/**
 * Bounded + throttled deep-load for the visible rows. On each tick (and whenever the visible PID set
 * changes) it asks main for the deep fields/rates of just those PIDs via process:load-deep and merges
 * the result by PID. Failures are swallowed (the base scan keeps the list working). The poll is cleaned
 * up when disabled/unmounted so it never leaks or competes with the base scan cadence.
 */
export function useVisibleRowDeepLoad({
  visiblePids,
  mergeDeepFields,
  enabled = true,
  intervalMs = DEEP_LOAD_INTERVAL_MS,
  onDegraded
}: UseVisibleRowDeepLoadOptions): void {
  // Keep the latest visible set in a ref so the interval reads fresh PIDs without re-arming on scroll.
  const visibleRef = useRef<number[]>(visiblePids)
  visibleRef.current = visiblePids

  const mergeRef = useRef(mergeDeepFields)
  mergeRef.current = mergeDeepFields

  const onDegradedRef = useRef(onDegraded)
  onDegradedRef.current = onDegraded

  const inFlightRef = useRef(false)
  const rerunRequestedRef = useRef(false)
  const currentRunnerRef = useRef<((queueLatest: boolean) => Promise<void>) | null>(null)

  // Stable signature of the visible window so scrolling into new rows triggers an immediate load,
  // while jitter within the same set does not re-arm the interval.
  const visibleKey = visiblePids.join(',')

  useEffect(() => {
    if (!enabled || !isElectron) return

    let cancelled = false

    const loadVisible = async (queueLatest: boolean): Promise<void> => {
      if (inFlightRef.current) {
        if (queueLatest) rerunRequestedRef.current = true
        return
      }
      const pids = visibleRef.current.slice(0, MAX_DEEP_LOAD_PIDS)
      if (pids.length === 0) return
      const source = window.devhub.systemProcess
      if (!source) return

      inFlightRef.current = true
      rerunRequestedRef.current = false
      try {
        const result = await loadDeepShared(source, pids, Math.max(intervalMs, DEEP_LOAD_SETTLE_MS))
        if (cancelled || !result) return
        const degraded = result.degraded ?? []
        onDegradedRef.current?.(degraded)
        const byPid = buildDeepFieldsByPid(result.rows ?? [], degraded)
        if (byPid.size > 0) mergeRef.current(byPid)
      } catch {
        // Best-effort: ignore transient failures; the base scan keeps the rows usable.
      } finally {
        inFlightRef.current = false
        const currentRunner = currentRunnerRef.current
        if (rerunRequestedRef.current && currentRunner) {
          rerunRequestedRef.current = false
          void currentRunner(false)
        }
      }
    }

    currentRunnerRef.current = loadVisible
    // Brief tab visits should render the cached base rows only; expensive PowerShell enrichment starts
    // after the user actually settles on Process. This timer is cancelled on tab unmount.
    const settleTimer = setTimeout(() => { void loadVisible(true) }, DEEP_LOAD_SETTLE_MS)
    const timer = setInterval(() => { void loadVisible(false) }, intervalMs)

    return () => {
      cancelled = true
      if (currentRunnerRef.current === loadVisible) {
        currentRunnerRef.current = null
      }
      clearTimeout(settleTimer)
      clearInterval(timer)
    }
    // visibleKey re-arms the poll (and fires an immediate load) when the visible window changes.
  }, [enabled, intervalMs, visibleKey])
}
