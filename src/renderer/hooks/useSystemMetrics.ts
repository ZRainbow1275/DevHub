import { useEffect, useRef, useState } from 'react'

import type { SystemMetrics, SystemMetricsScope } from '@shared/schemas/system-monitor'

const MIN_POLL_INTERVAL_MS = 1500
const RATE_LIMIT_SAFETY_MARGIN_MS = 250
const MAX_RATE_LIMIT_BACKOFF_MS = 60_000
type SystemMetricsBridge = NonNullable<typeof window.devhub.systemProcess>

function emptyCache() {
  return {
    metrics: null as SystemMetrics | null,
    updatedAt: 0,
    readAt: 0,
    request: null as Promise<SystemMetrics | null> | null
  }
}

let systemMetricsSource: SystemMetricsBridge | null = null
let cache = { summary: emptyCache(), full: emptyCache() }
let fullReaders = 0

function displayCache(scope: SystemMetricsScope) {
  const { full, summary } = cache
  if (scope === 'summary' && full.metrics && (!summary.metrics || full.metrics.ts >= summary.metrics.ts)) return full
  return cache[scope]
}

function ensureSystemMetricsSource(source: SystemMetricsBridge | null): void {
  if (systemMetricsSource === source) return
  systemMetricsSource = source
  cache = { summary: emptyCache(), full: emptyCache() }
}

async function readSystemMetrics(source: SystemMetricsBridge, scope: SystemMetricsScope, force: boolean): Promise<SystemMetrics | null> {
  if (systemMetricsSource !== source) return null
  const entry = cache[scope]
  if (!force && entry.metrics && performance.now() - entry.readAt < MIN_POLL_INTERVAL_MS) {
    return entry.metrics
  }
  if (!force && entry.request) return entry.request

  const request = scope === 'full' ? source.getSystemMetrics?.() : source.getSystemMetrics?.(scope)
  const pending = Promise.resolve(request ?? null).then(next => {
    if (cache[scope] !== entry) return null
    if (next) {
      if (entry.metrics && next.ts < entry.metrics.ts) return entry.metrics
      if (!entry.metrics || next.ts !== entry.metrics.ts) entry.updatedAt = Date.now()
      entry.metrics = next
      entry.readAt = performance.now()
    }
    return next
  })
  entry.request = pending
  const clear = () => { if (entry.request === pending) entry.request = null }
  void pending.then(
    clear, clear
  )
  return pending
}

function retryAfterMsFromError(error: unknown): number {
  if (typeof error === 'object' && error !== null) {
    const retryAfterMs = (error as { retryAfterMs?: unknown }).retryAfterMs
    if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      return Math.min(Math.ceil(retryAfterMs), MAX_RATE_LIMIT_BACKOFF_MS)
    }
  }

  const message = error instanceof Error ? error.message : String(error)
  const match = message.match(/retry after (\d+)ms/i)
  return match ? Math.min(Number(match[1]), MAX_RATE_LIMIT_BACKOFF_MS) : 0
}

// source: 02-spec §5.2/§6 — poll the true system metrics on an independent cadence and
// expose them for the header card. Best-effort metrics whose `available` is false surface as
// "unavailable" in the UI rather than fabricated zeros. The faux dev-sum summary is untouched.
export interface UseSystemMetricsResult {
  metrics: SystemMetrics | null
  updatedAt: number
  loading: boolean
}

export function useSystemMetrics(
  intervalMs = MIN_POLL_INTERVAL_MS,
  scope: SystemMetricsScope = 'full',
  enabled = true
): UseSystemMetricsResult {
  const sourceAtRender = window.devhub?.systemProcess ?? null
  ensureSystemMetricsSource(sourceAtRender)
  const initial = displayCache(scope)
  const [snapshot, setSnapshot] = useState(() => ({
    source: sourceAtRender, scope, metrics: initial.metrics, updatedAt: initial.updatedAt
  }))
  const [loading, setLoading] = useState(enabled && initial.metrics === null)
  const previousIntervalMs = useRef(intervalMs)

  useEffect(() => {
    // This flag must belong to this exact effect run. A shared ref can be reset
    // by the replacement effect while the previous IPC request is still
    // settling, allowing the stale run to schedule another permanent poll loop.
    let cancelled = false
    const initial = displayCache(scope)
    setSnapshot({ source: sourceAtRender, scope, metrics: initial.metrics, updatedAt: initial.updatedAt })
    setLoading(enabled && initial.metrics === null)
    if (!enabled) return
    if (scope === 'full') fullReaders += 1
    const pollIntervalMs = Math.max(intervalMs, MIN_POLL_INTERVAL_MS)
    let forceNextTick = previousIntervalMs.current !== intervalMs
    previousIntervalMs.current = intervalMs
    let timer: ReturnType<typeof setTimeout> | null = null
    let inFlight = false

    const clearTimer = () => {
      if (!timer) return
      clearTimeout(timer)
      timer = null
    }

    const schedule = (delayMs: number) => {
      clearTimer()
      if (cancelled || document.visibilityState === 'hidden') return
      timer = setTimeout(() => void tick(), delayMs)
    }

    const tick = async () => {
      if (cancelled || inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      let nextDelayMs = pollIntervalMs

      try {
        // Full readers also supply status tiles, so two scopes keep one IPC polling cadence.
        const requestScope = fullReaders > 0 ? 'full' : scope
        const next = sourceAtRender ? await readSystemMetrics(sourceAtRender, requestScope, forceNextTick) : null
        forceNextTick = false
        if (!cancelled && next) {
          const display = displayCache(scope)
          setSnapshot({ source: sourceAtRender, scope, metrics: display.metrics, updatedAt: display.updatedAt })
        }
      } catch (error) {
        const retryAfterMs = retryAfterMsFromError(error)
        if (retryAfterMs > 0) {
          nextDelayMs = Math.max(pollIntervalMs, retryAfterMs + RATE_LIMIT_SAFETY_MARGIN_MS)
        }
        // leave the last good metrics in place; never blank the header on a transient error.
      } finally {
        inFlight = false
        if (!cancelled) {
          setLoading(false)
          schedule(nextDelayMs)
        }
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        clearTimer()
        return
      }
      clearTimer()
      void tick()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    if (document.visibilityState !== 'hidden') void tick()

    return () => {
      cancelled = true
      if (scope === 'full') fullReaders -= 1
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      clearTimer()
    }
  }, [intervalMs, scope, enabled, sourceAtRender])

  return snapshot.source === sourceAtRender && snapshot.scope === scope
    ? { metrics: snapshot.metrics, updatedAt: snapshot.updatedAt, loading }
    : { metrics: null, updatedAt: 0, loading: true }
}
