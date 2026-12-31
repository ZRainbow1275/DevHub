import { useCallback, useEffect, useState } from 'react'
import type {
  RequestContinueArmEntry,
  RequestContinueArmState,
  RequestContinueConfig,
  RequestContinueSchedulerStreamPayload
} from '@shared/schemas/inject'

// source: 0602/01-spec §3.8 / §5 — shared request-continue state hook for the arm/disarm controls.
// SAFETY-FIRST: config is OFF by default; this hook never auto-arms. The first-time consent modal is
// surfaced by the caller (REUSE InjectFirstTimeModal) before arm() is invoked.

export const REQUEST_CONTINUE_CONFIRMED_BY = 'request-continue-control'
const REQUEST_CONTINUE_CACHE_TTL_MS = 30_000

type RequestContinueBridge = NonNullable<NonNullable<NonNullable<typeof window.devhub.r8>['inject']>['requestContinue']>

interface RequestContinueSnapshot {
  bridge: RequestContinueBridge
  config: RequestContinueConfig
  entries: RequestContinueArmEntry[]
  loadedAt: number
}

let sharedSnapshot: RequestContinueSnapshot | null = null
let sharedRefresh: Promise<RequestContinueSnapshot> | null = null
let sharedRefreshBridge: RequestContinueBridge | null = null

async function loadRequestContinueSnapshot(bridge: RequestContinueBridge): Promise<RequestContinueSnapshot> {
  if (
    sharedSnapshot?.bridge === bridge
    && Date.now() - sharedSnapshot.loadedAt < REQUEST_CONTINUE_CACHE_TTL_MS
  ) {
    return sharedSnapshot
  }

  if (!sharedRefresh || sharedRefreshBridge !== bridge) {
    const pending = Promise.all([bridge.getConfig(), bridge.list()]).then(([config, list]) => ({
      bridge,
      config,
      entries: list.entries,
      loadedAt: Date.now()
    }))
    sharedRefresh = pending
    sharedRefreshBridge = bridge
    void pending.then(
      () => {
        if (sharedRefresh === pending) {
          sharedRefresh = null
          sharedRefreshBridge = null
        }
      },
      () => {
        if (sharedRefresh === pending) {
          sharedRefresh = null
          sharedRefreshBridge = null
        }
      }
    )
  }

  const snapshot = await sharedRefresh
  sharedSnapshot = snapshot
  return snapshot
}

function updateSharedSnapshot(
  bridge: RequestContinueBridge,
  update: (snapshot: RequestContinueSnapshot) => RequestContinueSnapshot
): void {
  if (sharedSnapshot?.bridge === bridge) sharedSnapshot = update(sharedSnapshot)
}

function getRejectedArmReason(transition: unknown): string | null {
  if (!transition || typeof transition !== 'object') return null
  const candidate = transition as { kind?: unknown; reason?: unknown }
  if (candidate.kind !== 'rejected') return null
  return typeof candidate.reason === 'string' && candidate.reason.trim().length > 0
    ? candidate.reason
    : '请继续布防被拒绝'
}

export interface UseRequestContinueResult {
  config: RequestContinueConfig | null
  entries: RequestContinueArmEntry[]
  // arm-state snapshot per taskKey (driven by the scheduler-state stream).
  streamByTask: Record<string, RequestContinueSchedulerStreamPayload>
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  setConfig: (patch: Partial<RequestContinueConfig>) => Promise<RequestContinueConfig | null>
  arm: (taskKey: string, armState?: RequestContinueArmState) => Promise<boolean>
  disarm: (taskKey: string) => Promise<boolean>
}

export function useRequestContinue(): UseRequestContinueResult {
  const bridgeAtRender = window.devhub?.r8?.inject?.requestContinue
  const cachedAtRender = sharedSnapshot?.bridge === bridgeAtRender ? sharedSnapshot : null
  const [config, setConfigState] = useState<RequestContinueConfig | null>(cachedAtRender?.config ?? null)
  const [entries, setEntries] = useState<RequestContinueArmEntry[]>(cachedAtRender?.entries ?? [])
  const [streamByTask, setStreamByTask] = useState<Record<string, RequestContinueSchedulerStreamPayload>>({})
  const [loading, setLoading] = useState(cachedAtRender === null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const snapshot = await loadRequestContinueSnapshot(bridge)
      setConfigState(snapshot.config)
      setEntries(snapshot.entries)
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge?.onSchedulerEvent) return
    return bridge.onSchedulerEvent((payload) => {
      setStreamByTask(prev => ({ ...prev, [payload.taskKey]: payload }))
    })
  }, [])

  const setConfig = useCallback(async (patch: Partial<RequestContinueConfig>) => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge?.setConfig) return null
    setError(null)
    try {
      const result = await bridge.setConfig({ ...patch, confirmedBy: REQUEST_CONTINUE_CONFIRMED_BY })
      setConfigState(result.config)
      updateSharedSnapshot(bridge, snapshot => ({ ...snapshot, config: result.config, loadedAt: Date.now() }))
      return result.config
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return null
    }
  }, [])

  const arm = useCallback(async (taskKey: string, armState: RequestContinueArmState = 'stalled') => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge?.arm) return false
    setError(null)
    try {
      const result = await bridge.arm({ taskKey, armState, confirmedBy: REQUEST_CONTINUE_CONFIRMED_BY, reason: 'user-arm-request' })
      const rejectedReason = getRejectedArmReason(result.transition)
      if (rejectedReason) {
        setError(rejectedReason)
        return false
      }
      if (result.entry) {
        const entry = result.entry as RequestContinueArmEntry
        setEntries(prev => [...prev.filter(e => e.taskKey !== taskKey), entry])
        updateSharedSnapshot(bridge, snapshot => ({
          ...snapshot,
          entries: [...snapshot.entries.filter(e => e.taskKey !== taskKey), entry],
          loadedAt: Date.now()
        }))
      }
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    }
  }, [])

  const disarm = useCallback(async (taskKey: string) => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge?.disarm) return false
    setError(null)
    try {
      await bridge.disarm({ taskKey, confirmedBy: REQUEST_CONTINUE_CONFIRMED_BY, reason: 'user-disarm-request' })
      setEntries(prev => prev.filter(e => e.taskKey !== taskKey))
      updateSharedSnapshot(bridge, snapshot => ({
        ...snapshot,
        entries: snapshot.entries.filter(e => e.taskKey !== taskKey),
        loadedAt: Date.now()
      }))
      setStreamByTask(prev => {
        const next = { ...prev }
        delete next[taskKey]
        return next
      })
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    }
  }, [])

  return { config, entries, streamByTask, loading, error, refresh, setConfig, arm, disarm }
}
