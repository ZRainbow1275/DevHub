import { useEffect, useMemo, useRef, useState } from 'react'
import type { WindowInfo } from '@shared/types-extended'
import type { ThumbnailWallEntry, ThumbnailWallViewport, WindowExactTarget } from '@shared/schemas/r8-runtime'
import { buildThumbnailWallEntries } from '../utils/windowGroupKey'
import { getWindowExactTargetLease } from '../utils/windowExactTarget'
import { resolveExactWindowTarget } from './useWindows'

interface UseWindowThumbnailsOptions {
  windows: readonly WindowInfo[]
  viewport: ThumbnailWallViewport
  thumbnailSize: { width: number; height: number }
  getDisplayName: (windowInfo: WindowInfo) => string
}

type ThumbnailBatchResult = Awaited<ReturnType<NonNullable<typeof window.devhub.windowManager.getThumbnailsBatch>>>

interface CapturedThumbnail {
  targetKey: string
  entry: ThumbnailWallEntry
}

interface ResolvedTargetBinding {
  target: WindowExactTarget
  targetKey: string
  windowInfo: WindowInfo
}

export interface WindowThumbnailState {
  entries: ThumbnailWallEntry[]
  unavailableReason: string | null
}

function targetKey(target: WindowExactTarget): string {
  return `${target.hwnd}:${target.ownerPid}:${target.ownerProcessStartedAt}:${target.fingerprintHash}:${target.windowLeaseId}`
}

function markStale(entries: Map<number, CapturedThumbnail>): Map<number, CapturedThumbnail> {
  if ([...entries.values()].every(item => item.entry.isStale)) return entries
  return new Map([...entries].map(([hwnd, item]) => [
    hwnd,
    { ...item, entry: { ...item.entry, isStale: true } }
  ]))
}

function unavailableReason(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'E_THUMBNAIL_CAPTURE_FAILED'
}

function mergeEntries(
  fallbackEntries: readonly ThumbnailWallEntry[],
  windows: readonly WindowInfo[],
  resolvedTargets: ReadonlyMap<number, ResolvedTargetBinding>,
  capturedEntries: ReadonlyMap<number, CapturedThumbnail>
): ThumbnailWallEntry[] {
  const windowsByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
  return fallbackEntries.map(entry => {
    const captured = capturedEntries.get(entry.hwnd)
    const currentWindow = windowsByHwnd.get(entry.hwnd)
    const resolved = resolvedTargets.get(entry.hwnd)
    const currentLease = currentWindow ? getWindowExactTargetLease(currentWindow) : null
    const isCurrentTarget = currentLease
      ? resolved?.targetKey === targetKey(currentLease)
      : resolved?.windowInfo === currentWindow
    return captured
      && currentWindow
      && resolved
      && isCurrentTarget
      && captured.targetKey === resolved.targetKey
      ? captured.entry
      : entry
  })
}

export function useWindowThumbnails({
  windows,
  viewport,
  thumbnailSize,
  getDisplayName
}: UseWindowThumbnailsOptions): WindowThumbnailState {
  const fallbackEntries = useMemo(
    () => buildThumbnailWallEntries(windows, { getDisplayName }),
    [getDisplayName, windows]
  )
  const [resolvedTargets, setResolvedTargets] = useState<Map<number, ResolvedTargetBinding>>(() => new Map())
  const [captureState, setCaptureState] = useState<{
    entries: Map<number, CapturedThumbnail>
    unavailableReason: string | null
  }>(() => ({ entries: new Map(), unavailableReason: null }))
  const resolvedTargetsRef = useRef(new Map<number, ResolvedTargetBinding>())
  const captureFlightsRef = useRef(new Map<string, Promise<ThumbnailBatchResult>>())

  useEffect(() => {
    const bridge = window.devhub?.windowManager?.getThumbnailsBatch
    const hwnds = fallbackEntries.map(entry => entry.hwnd)
    if (hwnds.length === 0) {
      resolvedTargetsRef.current = new Map()
      setResolvedTargets(new Map())
      setCaptureState({ entries: new Map(), unavailableReason: null })
      return undefined
    }
    const activeHwnds = new Set(hwnds)
    const activeResolvedTargets = new Map(
      [...resolvedTargetsRef.current].filter(([hwnd]) => activeHwnds.has(hwnd))
    )
    resolvedTargetsRef.current = activeResolvedTargets
    setResolvedTargets(activeResolvedTargets)
    setCaptureState(previous => ({
      entries: markStale(new Map(
        [...previous.entries].filter(([hwnd]) => activeHwnds.has(hwnd))
      )),
      unavailableReason: previous.unavailableReason
    }))
    if (!bridge) {
      setCaptureState(previous => ({ ...previous, unavailableReason: 'E_BRIDGE_UNAVAILABLE' }))
      return undefined
    }

    let disposed = false
    let loadInFlight = false
    const windowsByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const sourceWindows = hwnds.map(hwnd => windowsByHwnd.get(hwnd))
    const getOrCaptureTargets = (targets: WindowExactTarget[]) => {
      const captureKey = JSON.stringify({
        targets: targets.map(targetKey),
        width: thumbnailSize.width,
        height: thumbnailSize.height,
        maxAgeMs: viewport.refreshIntervalMs
      })
      const current = captureFlightsRef.current.get(captureKey)
      if (current) return current
      const promise = bridge({
        hwnds: targets.map(target => target.hwnd),
        targets,
        maxAgeMs: viewport.refreshIntervalMs,
        thumbnailSize
      })
      captureFlightsRef.current.set(captureKey, promise)
      const clear = () => {
        if (captureFlightsRef.current.get(captureKey) === promise) {
          captureFlightsRef.current.delete(captureKey)
        }
      }
      void promise.then(clear, clear)
      return promise
    }
    const commitCapture = (
      targets: WindowExactTarget[],
      response?: ThumbnailBatchResult,
      reason: string | null = response?.unavailableReason ?? null
    ) => {
      const currentWindowsByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
      const fallbackByHwnd = new Map(fallbackEntries.map(entry => [entry.hwnd, entry]))
      const responseByHwnd = new Map(response?.entries.map(entry => [entry.hwnd, entry]) ?? [])
      setCaptureState(previousState => {
        const previous = previousState.entries
        const activeHwnds = new Set(fallbackByHwnd.keys())
        const next = new Map([...previous].filter(([hwnd]) => activeHwnds.has(hwnd)))
        for (const target of targets) {
          const hwnd = target.hwnd
          const currentWindow = currentWindowsByHwnd.get(hwnd)
          const nextEntry = responseByHwnd.get(hwnd)
          if (currentWindow && nextEntry) {
            next.set(hwnd, {
              targetKey: targetKey(target),
              entry: nextEntry
            })
            continue
          }
          const trusted = previous.get(hwnd)
          if (trusted?.targetKey === targetKey(target)) {
            next.set(hwnd, { ...trusted, entry: { ...trusted.entry, isStale: true } })
            continue
          }
          const fallback = fallbackByHwnd.get(hwnd)
          if (fallback) next.set(hwnd, { targetKey: targetKey(target), entry: fallback })
        }
        return { entries: next, unavailableReason: reason }
      })
    }
    const load = async () => {
      if (loadInFlight) return
      loadInFlight = true
      let targets: WindowExactTarget[] = []
      let resolutionUnavailableReason: string | null = null
      try {
        const targetResults = await Promise.all(sourceWindows.map(async windowInfo => {
          if (!windowInfo) return null
          const leasedTarget = getWindowExactTargetLease(windowInfo)
          if (leasedTarget) return leasedTarget
          const previous = resolvedTargetsRef.current.get(windowInfo.hwnd)
          try {
            return await resolveExactWindowTarget(
              windowInfo,
              previous?.windowInfo === windowInfo ? previous.target : null
            )
          } catch (error) {
            resolutionUnavailableReason ??= unavailableReason(error)
            return null
          }
        }))
        if (targetResults.some(target => target === null)) {
          resolutionUnavailableReason ??= 'E_EXACT_TARGET_UNAVAILABLE'
        }
        if (disposed) return
        const nextResolvedTargets = new Map(resolvedTargetsRef.current)
        targetResults.forEach((target, index) => {
          const windowInfo = sourceWindows[index]
          const hwnd = hwnds[index]
          if (target && windowInfo) {
            nextResolvedTargets.set(hwnd, { target, targetKey: targetKey(target), windowInfo })
          } else {
            nextResolvedTargets.delete(hwnd)
          }
        })
        resolvedTargetsRef.current = nextResolvedTargets
        setResolvedTargets(nextResolvedTargets)
        targets = targetResults.filter((target): target is WindowExactTarget => target !== null)
        if (targets.length === 0) {
          setCaptureState(previous => ({
            ...previous,
            unavailableReason: resolutionUnavailableReason ?? 'E_EXACT_TARGET_UNAVAILABLE'
          }))
          return
        }
        const result = await getOrCaptureTargets(targets)
        if (!disposed) commitCapture(targets, result, result.unavailableReason ?? resolutionUnavailableReason)
      } catch (error) {
        if (disposed) return
        if (targets.length > 0) commitCapture(targets, undefined, unavailableReason(error))
      } finally {
        loadInFlight = false
      }
    }

    void load()
    const interval = window.setInterval(() => { void load() }, viewport.refreshIntervalMs)
    return () => {
      disposed = true
      window.clearInterval(interval)
    }
  }, [fallbackEntries, thumbnailSize, viewport.refreshIntervalMs, windows])

  return useMemo(() => ({
    entries: mergeEntries(fallbackEntries, windows, resolvedTargets, captureState.entries),
    unavailableReason: captureState.unavailableReason
  }), [captureState, fallbackEntries, resolvedTargets, windows])
}
