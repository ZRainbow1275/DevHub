import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  processUnifiedViewModelSchema,
  type ProcessLoadDeepResult,
  type ProcessUnifiedViewModel
} from '@shared/schemas/system-monitor'
import {
  buildDeepFieldsByPid,
  DEEP_LOAD_SETTLE_MS,
  unifiedRowToDeepFields,
  useVisibleRowDeepLoad
} from './useVisibleRowDeepLoad'

// source: 02-spec §3.4/§5.4 — the unified-row -> deep-field translation feeding mergeDeepFields. Rows
// are parsed through the real Zod schema (single source of truth), not fabricated, to honor R7-NO-MOCK.
// A degraded rate family must be stripped to undefined so the cell stays "不可用", never a fabricated 0.

function unifiedRow(overrides: Partial<ProcessUnifiedViewModel>): ProcessUnifiedViewModel {
  return processUnifiedViewModelSchema.parse({
    pid: overrides.pid ?? 1,
    name: overrides.name ?? `p-${overrides.pid ?? 1}.exe`,
    ...overrides
  })
}

describe('unifiedRowToDeepFields', () => {
  it('maps deep fields and best-effort rates through when no family is degraded', () => {
    const fields = unifiedRowToDeepFields(unifiedRow({
      pid: 10,
      threadCount: 24,
      handleCount: 512,
      priority: 8,
      userName: 'alice',
      startTimeReal: 1700000000000,
      diskReadRate: 100,
      diskWriteRate: 50,
      netRate: 2048,
      gpuPercent: 0
    }))

    expect(fields.threadCount).toBe(24)
    expect(fields.handleCount).toBe(512)
    expect(fields.priority).toBe(8)
    expect(fields.userName).toBe('alice')
    expect(fields.startTimeReal).toBe(1700000000000)
    expect(fields.diskReadRate).toBe(100)
    expect(fields.diskWriteRate).toBe(50)
    expect(fields.netRate).toBe(2048)
    // a genuine 0 (counter present, value 0) passes through, distinct from undefined
    expect(fields.gpuPercent).toBe(0)
  })

  it('suppresses a degraded rate family to undefined (renders "不可用", never 0)', () => {
    const fields = unifiedRowToDeepFields(
      unifiedRow({ pid: 10, threadCount: 24, gpuPercent: 0, diskReadRate: 100, netRate: 2048 }),
      ['gpu', 'disk']
    )
    // deep (non-rate) field still merged
    expect(fields.threadCount).toBe(24)
    // degraded rate families dropped -> undefined -> "不可用" downstream
    expect(fields.gpuPercent).toBeUndefined()
    expect(fields.diskReadRate).toBeUndefined()
    expect(fields.diskWriteRate).toBeUndefined()
    // non-degraded rate family still merged
    expect(fields.netRate).toBe(2048)
  })

  it('perProcDiskNetGpu degradation suppresses all rate families (flag OFF case)', () => {
    const fields = unifiedRowToDeepFields(
      unifiedRow({ pid: 10, threadCount: 24, diskReadRate: 100, diskWriteRate: 50, netRate: 2048, gpuPercent: 60 }),
      ['perProcDiskNetGpu']
    )
    expect(fields.threadCount).toBe(24)
    expect(fields.diskReadRate).toBeUndefined()
    expect(fields.diskWriteRate).toBeUndefined()
    expect(fields.netRate).toBeUndefined()
    expect(fields.gpuPercent).toBeUndefined()
  })
})

describe('buildDeepFieldsByPid', () => {
  it('keys deep fields by PID for the visible rows', () => {
    const byPid = buildDeepFieldsByPid([
      unifiedRow({ pid: 10, threadCount: 24 }),
      unifiedRow({ pid: 20, handleCount: 99 })
    ])
    expect(byPid.size).toBe(2)
    expect(byPid.get(10)?.threadCount).toBe(24)
    expect(byPid.get(20)?.handleCount).toBe(99)
  })
})

describe('useVisibleRowDeepLoad', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('coalesces visible-window changes without overlapping deep-load IPC calls', async () => {
    let resolveFirst: ((value: ProcessLoadDeepResult) => void) | null = null
    const emptyResult: ProcessLoadDeepResult = {
      rows: [],
      loadedAt: 1700000000000,
      degraded: []
    }
    const loadDeep = vi.fn((pids: number[]) => {
      if (pids[0] === 10) {
        return new Promise<ProcessLoadDeepResult>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve(emptyResult)
    })
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { loadDeep } }
    })

    const mergeDeepFields = vi.fn()
    const { rerender } = renderHook(
      ({ visiblePids }) => useVisibleRowDeepLoad({
        visiblePids,
        mergeDeepFields,
        intervalMs: 100
      }),
      { initialProps: { visiblePids: [10] } }
    )

    expect(loadDeep).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEEP_LOAD_SETTLE_MS)
    })
    expect(loadDeep).toHaveBeenCalledTimes(1)
    expect(loadDeep).toHaveBeenLastCalledWith([10])

    rerender({ visiblePids: [20, 30] })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(loadDeep).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst?.(emptyResult)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(loadDeep).toHaveBeenCalledTimes(2)
    expect(loadDeep).toHaveBeenLastCalledWith([20, 30])
  })

  it('does not start PowerShell-heavy enrichment for a transient tab mount', async () => {
    const loadDeep = vi.fn(async (): Promise<ProcessLoadDeepResult> => ({
      rows: [],
      loadedAt: 1700000000000,
      degraded: []
    }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { loadDeep } }
    })

    const { unmount } = renderHook(() => useVisibleRowDeepLoad({
      visiblePids: [10, 20],
      mergeDeepFields: vi.fn()
    }))
    unmount()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEEP_LOAD_SETTLE_MS + 100)
    })
    expect(loadDeep).not.toHaveBeenCalled()
  })
})
