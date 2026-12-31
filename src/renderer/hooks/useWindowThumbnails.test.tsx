import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ThumbnailBatchResponse,
  ThumbnailWallEntry,
  ThumbnailWallViewport,
  WindowExactTarget
} from '@shared/schemas/r8-runtime'
import type { WindowInfo } from '@shared/types-extended'

const resolveExactWindowTargetMock = vi.hoisted(() => vi.fn())

vi.mock('./useWindows', () => ({
  resolveExactWindowTarget: resolveExactWindowTargetMock
}))

import { useWindowThumbnails } from './useWindowThumbnails'

const viewport: ThumbnailWallViewport = {
  zoomLevel: 'md',
  filterText: '',
  groupBy: 'none',
  refreshIntervalMs: 5_000,
  showStaleAfterMs: 15_000
}
const thumbnailSize = { width: 240, height: 160 }
const getDisplayName = (row: WindowInfo) => row.title

function windowRow(overrides: Partial<WindowInfo> = {}): WindowInfo {
  return {
    hwnd: 501,
    title: 'DevHub',
    processName: 'DevHub.exe',
    pid: 9_001,
    className: 'Chrome_WidgetWin_1',
    rect: { x: 0, y: 0, width: 1_200, height: 800 },
    isVisible: true,
    isMinimized: false,
    isSystemWindow: false,
    ...overrides
  }
}

function exactTarget(overrides: Partial<WindowExactTarget> = {}): WindowExactTarget {
  return {
    kind: 'window',
    hwnd: 501,
    ownerPid: 9_001,
    ownerProcessStartedAt: 1_000,
    fingerprintHash: '0123456789abcdef',
    windowLeaseId: 7,
    ...overrides
  }
}

function capturedEntry(target: WindowExactTarget, data: string): ThumbnailWallEntry {
  return {
    hwnd: target.hwnd,
    fingerprintHash: `wg_${target.hwnd}`,
    thumbnailDataUrl: data,
    capturedAt: Date.now(),
    isStale: false,
    groupId: null,
    alias: null,
    pid: target.ownerPid,
    title: 'DevHub',
    exe: 'DevHub.exe',
    monitorId: 1,
    desktopId: null,
    isOnCurrentDesktop: false
  }
}

function response(entry: ThumbnailWallEntry): ThumbnailBatchResponse {
  return {
    entries: [entry],
    captured: 1,
    cacheHits: 0,
    failed: 0,
    generatedAt: Date.now(),
    source: 'win32-printwindow'
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(next => { resolve = next })
  return { promise, resolve }
}

describe('useWindowThumbnails exact identity continuity', () => {
  const originalWindowManager = window.devhub.windowManager

  afterEach(() => {
    vi.useRealTimers()
    Object.assign(window.devhub, { windowManager: originalWindowManager })
    resolveExactWindowTargetMock.mockReset()
  })

  function renderThumbnails(
    windows: readonly WindowInfo[],
    getThumbnailsBatch: typeof window.devhub.windowManager.getThumbnailsBatch
  ) {
    Object.assign(window.devhub, {
      windowManager: { ...originalWindowManager, getThumbnailsBatch }
    })
    return renderHook(
      ({ rows, currentViewport }) => useWindowThumbnails({
        windows: rows,
        viewport: currentViewport,
        thumbnailSize,
        getDisplayName
      }),
      { initialProps: { rows: windows, currentViewport: viewport } }
    )
  }

  it('does not merge a prior exact target thumbnail into a reused HWND', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const replacementCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(capturedEntry(firstTarget, 'data:image/png;base64,first')))
      .mockReturnValueOnce(replacementCapture.promise)
    const firstWindow = windowRow()
    const { result, rerender } = renderThumbnails([firstWindow], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('first'))

    rerender({
      rows: [windowRow({ pid: replacementTarget.ownerPid, processName: 'Replacement.exe', title: 'Replacement' })],
      currentViewport: viewport
    })
    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull())

    await act(async () => {
      replacementCapture.resolve(response(capturedEntry(replacementTarget, 'data:image/png;base64,replacement')))
      await replacementCapture.promise
    })
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('replacement'))
  })

  it('preserves a trusted same-identity thumbnail as stale when refresh fails', async () => {
    const target = exactTarget()
    resolveExactWindowTargetMock.mockResolvedValue(target)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(capturedEntry(target, 'data:image/png;base64,trusted')))
      .mockRejectedValueOnce(new Error('E_TIMEOUT'))
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('trusted'))
    rerender({ rows: [row], currentViewport: { ...viewport, refreshIntervalMs: 6_000 } })

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entries[0]).toMatchObject({
      thumbnailDataUrl: 'data:image/png;base64,trusted',
      isStale: true
    }))
  })

  it('drops a prior exact thumbnail once a replacement target resolves before capture fails', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(capturedEntry(firstTarget, 'data:image/png;base64,first')))
      .mockRejectedValueOnce(new Error('E_TIMEOUT'))
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('first'))
    rerender({ rows: [row], currentViewport: { ...viewport, refreshIntervalMs: 6_000 } })

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull())
  })

  it('re-resolves a coarse-identical replacement while the prior exact capture is pending', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const firstCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn().mockImplementation(({ targets }: { targets: WindowExactTarget[] }) => (
      targets[0]?.ownerProcessStartedAt === firstTarget.ownerProcessStartedAt
        ? firstCapture.promise
        : Promise.reject(new Error('E_TIMEOUT'))
    ))
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    rerender({
      rows: [{ ...row, rect: { ...row.rect, x: row.rect.x + 1 } }],
      currentViewport: viewport
    })

    await waitFor(() => expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull())

    await act(async () => {
      firstCapture.resolve(response(capturedEntry(firstTarget, 'data:image/png;base64,late-first')))
      await firstCapture.promise
    })
    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()
  })

  it('does not reuse a pending coarse target resolution for a replacement generation', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const firstResolution = deferred<WindowExactTarget | null>()
    resolveExactWindowTargetMock
      .mockReturnValueOnce(firstResolution.promise)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn().mockRejectedValue(new Error('E_TIMEOUT'))
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(1))
    rerender({
      rows: [{ ...row, rect: { ...row.rect, x: row.rect.x + 1 } }],
      currentViewport: viewport
    })

    await waitFor(() => expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()

    await act(async () => {
      firstResolution.resolve(firstTarget)
      await firstResolution.promise
    })
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(1)
    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()
  })

  it('keeps resolved windows available when a sibling exact target is unavailable', async () => {
    const unavailableRow = windowRow()
    const availableTarget = exactTarget({
      hwnd: 502,
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const availableRow = windowRow({
      hwnd: availableTarget.hwnd,
      pid: availableTarget.ownerPid,
      processName: 'Available.exe',
      title: 'Available'
    })
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(availableTarget)
    const availableEntry = capturedEntry(availableTarget, 'data:image/png;base64,available')
    const getThumbnailsBatch = vi.fn().mockResolvedValue({
      entries: [availableEntry],
      captured: 1,
      cacheHits: 0,
      failed: 0,
      generatedAt: Date.now(),
      source: 'win32-printwindow'
    })
    const { result } = renderThumbnails([unavailableRow, availableRow], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries.find(entry => entry.hwnd === availableTarget.hwnd)?.thumbnailDataUrl)
      .toBe('data:image/png;base64,available'))
    expect(result.current.entries.find(entry => entry.hwnd === unavailableRow.hwnd)?.thumbnailDataUrl).toBeNull()
    expect(result.current.unavailableReason).toBe('E_EXACT_TARGET_UNAVAILABLE')
    expect(getThumbnailsBatch).toHaveBeenCalledWith(expect.objectContaining({
      hwnds: [availableTarget.hwnd],
      targets: [availableTarget]
    }))
  })

  it('ignores a late thumbnail response from a superseded identity', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const firstCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn()
      .mockReturnValueOnce(firstCapture.promise)
      .mockResolvedValueOnce(response(capturedEntry(replacementTarget, 'data:image/png;base64,replacement')))
    const { result, rerender } = renderThumbnails([windowRow()], getThumbnailsBatch)

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    rerender({
      rows: [windowRow({ pid: replacementTarget.ownerPid, processName: 'Replacement.exe' })],
      currentViewport: viewport
    })
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('replacement'))

    await act(async () => {
      firstCapture.resolve(response(capturedEntry(firstTarget, 'data:image/png;base64,late-first')))
      await firstCapture.promise
    })
    expect(result.current.entries[0]?.thumbnailDataUrl).toBe('data:image/png;base64,replacement')
  })

  it('keeps a trusted exact thumbnail visible across rect-only row replacement', async () => {
    const target = exactTarget()
    resolveExactWindowTargetMock.mockResolvedValue(target)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(capturedEntry(target, 'data:image/png;base64,trusted')))
      .mockRejectedValueOnce(new Error('E_TIMEOUT'))
    const row = {
      ...windowRow(),
      ownerProcessStartedAt: target.ownerProcessStartedAt,
      fingerprintHash: target.fingerprintHash,
      windowLeaseId: target.windowLeaseId
    } as WindowInfo
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('trusted'))
    rerender({
      rows: [{ ...row, rect: { ...row.rect, x: 40 } }],
      currentViewport: viewport
    })

    expect(result.current.entries[0]).toMatchObject({
      thumbnailDataUrl: 'data:image/png;base64,trusted',
      isStale: true
    })
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.entries[0]).toMatchObject({
      thumbnailDataUrl: 'data:image/png;base64,trusted',
      isStale: true
    }))
    expect(resolveExactWindowTargetMock).not.toHaveBeenCalled()
  })

  it('never displays a prior generation thumbnail after a coarse-identical leased replacement', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(capturedEntry(firstTarget, 'data:image/png;base64,first')))
      .mockRejectedValueOnce(new Error('E_TIMEOUT'))
    const firstRow = {
      ...windowRow(),
      ownerProcessStartedAt: firstTarget.ownerProcessStartedAt,
      fingerprintHash: firstTarget.fingerprintHash,
      windowLeaseId: firstTarget.windowLeaseId
    } as WindowInfo
    const replacementRow = {
      ...windowRow(),
      ownerProcessStartedAt: replacementTarget.ownerProcessStartedAt,
      fingerprintHash: replacementTarget.fingerprintHash,
      windowLeaseId: replacementTarget.windowLeaseId
    } as WindowInfo
    const { result, rerender } = renderThumbnails([firstRow], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('first'))
    rerender({ rows: [replacementRow], currentViewport: viewport })

    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    expect(result.current.entries[0]?.thumbnailDataUrl).toBeNull()
    expect(resolveExactWindowTargetMock).not.toHaveBeenCalled()
  })

  it('reuses a pending exact capture across a same-target effect restart', async () => {
    const target = exactTarget()
    const pendingCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock.mockResolvedValue(target)
    const getThumbnailsBatch = vi.fn().mockReturnValue(pendingCapture.promise)
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    rerender({
      rows: [{ ...row, rect: { ...row.rect, width: 1_240 } }],
      currentViewport: viewport
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(2)
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(1)

    await act(async () => {
      pendingCapture.resolve(response(capturedEntry(target, 'data:image/png;base64,current')))
      await pendingCapture.promise
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('current'))
  })

  it('coalesces interval refreshes while the current exact capture is still pending', async () => {
    vi.useFakeTimers()
    const target = exactTarget()
    const pendingCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock.mockResolvedValue(target)
    const getThumbnailsBatch = vi.fn().mockReturnValue(pendingCapture.promise)
    const { unmount } = renderThumbnails([windowRow()], getThumbnailsBatch)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(1)
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(viewport.refreshIntervalMs * 3)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(1)
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(1)

    await act(async () => {
      pendingCapture.resolve(response(capturedEntry(target, 'data:image/png;base64,current')))
      await pendingCapture.promise
      await Promise.resolve()
    })
    await act(async () => {
      vi.advanceTimersByTime(viewport.refreshIntervalMs)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(2)
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('reuses the original keyed flight when selection changes A to B to A', async () => {
    const targetA = exactTarget()
    const targetB = exactTarget({
      hwnd: 502,
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const captureA = deferred<ThumbnailBatchResponse>()
    const captureB = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock.mockImplementation(async (row: WindowInfo) => (
      row.hwnd === targetA.hwnd ? targetA : targetB
    ))
    const getThumbnailsBatch = vi.fn().mockImplementation(({ targets }: { targets: WindowExactTarget[] }) => (
      targets[0]?.hwnd === targetA.hwnd ? captureA.promise : captureB.promise
    ))
    const rowA = windowRow()
    const rowB = windowRow({
      hwnd: targetB.hwnd,
      pid: targetB.ownerPid,
      processName: 'Replacement.exe',
      title: 'Replacement'
    })
    const { result, rerender } = renderThumbnails([rowA], getThumbnailsBatch)

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    rerender({ rows: [rowB], currentViewport: viewport })
    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(2))
    rerender({ rows: [rowA], currentViewport: viewport })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(resolveExactWindowTargetMock).toHaveBeenCalledTimes(3)
    expect(getThumbnailsBatch).toHaveBeenCalledTimes(2)

    await act(async () => {
      captureA.resolve(response(capturedEntry(targetA, 'data:image/png;base64,current-a')))
      await captureA.promise
    })
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toContain('current-a'))

    await act(async () => {
      captureB.resolve(response(capturedEntry(targetB, 'data:image/png;base64,late-b')))
      await captureB.promise
    })
    expect(result.current.entries[0]?.thumbnailDataUrl).toBe('data:image/png;base64,current-a')
  })

  it('does not retain a thumbnail after its window leaves the active source set', async () => {
    const targetA = exactTarget()
    const targetB = exactTarget({
      hwnd: 502,
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const rowA = windowRow()
    const rowB = windowRow({
      hwnd: targetB.hwnd,
      pid: targetB.ownerPid,
      processName: 'Replacement.exe',
      title: 'Replacement'
    })
    resolveExactWindowTargetMock.mockImplementation(async (row: WindowInfo) => (
      row.hwnd === targetA.hwnd ? targetA : targetB
    ))
    const getThumbnailsBatch = vi.fn().mockResolvedValue({
      entries: [
        capturedEntry(targetA, 'data:image/png;base64,a'),
        capturedEntry(targetB, 'data:image/png;base64,b')
      ],
      captured: 2,
      cacheHits: 0,
      failed: 0,
      generatedAt: Date.now(),
      source: 'win32-printwindow'
    })
    const { result, rerender } = renderThumbnails([rowA, rowB], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBe('data:image/png;base64,a'))
    Object.assign(window.devhub, {
      windowManager: { ...originalWindowManager, getThumbnailsBatch: undefined }
    })
    rerender({ rows: [rowB], currentViewport: viewport })
    rerender({ rows: [rowA, rowB], currentViewport: viewport })

    expect(result.current.entries.find(entry => entry.hwnd === targetA.hwnd)?.thumbnailDataUrl).toBeNull()
  })

  it('keeps trusted pixels while exposing a typed degraded reason', async () => {
    const target = exactTarget()
    const trusted = capturedEntry(target, 'data:image/png;base64,trusted')
    resolveExactWindowTargetMock.mockResolvedValue(target)
    const getThumbnailsBatch = vi.fn()
      .mockResolvedValueOnce(response(trusted))
      .mockResolvedValueOnce({
        ...response({ ...trusted, isStale: true }),
        unavailableReason: 'E_TIMEOUT:virtual desktop provider'
      })
    const row = windowRow()
    const { result, rerender } = renderThumbnails([row], getThumbnailsBatch)

    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBe('data:image/png;base64,trusted'))
    rerender({ rows: [row], currentViewport: { ...viewport, refreshIntervalMs: 6_000 } })

    await waitFor(() => expect(result.current.unavailableReason).toBe('E_TIMEOUT:virtual desktop provider'))
    expect(result.current.entries[0]).toMatchObject({
      thumbnailDataUrl: 'data:image/png;base64,trusted',
      isStale: true
    })
  })

  it('does not let a late degraded response overwrite a newer successful identity', async () => {
    const firstTarget = exactTarget()
    const replacementTarget = exactTarget({
      ownerPid: 9_002,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    const firstCapture = deferred<ThumbnailBatchResponse>()
    resolveExactWindowTargetMock
      .mockResolvedValueOnce(firstTarget)
      .mockResolvedValueOnce(replacementTarget)
    const getThumbnailsBatch = vi.fn()
      .mockReturnValueOnce(firstCapture.promise)
      .mockResolvedValueOnce(response(capturedEntry(replacementTarget, 'data:image/png;base64,replacement')))
    const { result, rerender } = renderThumbnails([windowRow()], getThumbnailsBatch)

    await waitFor(() => expect(getThumbnailsBatch).toHaveBeenCalledTimes(1))
    rerender({
      rows: [windowRow({ pid: replacementTarget.ownerPid, processName: 'Replacement.exe' })],
      currentViewport: viewport
    })
    await waitFor(() => expect(result.current.entries[0]?.thumbnailDataUrl).toBe('data:image/png;base64,replacement'))

    await act(async () => {
      firstCapture.resolve({
        ...response(capturedEntry(firstTarget, 'data:image/png;base64,late-first')),
        unavailableReason: 'E_TIMEOUT:late-first'
      })
      await firstCapture.promise
    })
    expect(result.current.unavailableReason).toBeNull()
  })
})
