import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SystemMetrics } from '@shared/schemas/system-monitor'
import { useSystemMetrics } from './useSystemMetrics'

const metrics = {
  ts: 1,
  cpu: { totalPercent: 10, perCore: [], coreCount: 8, uptimeSec: 60, available: true, source: 'os' },
  mem: { totalBytes: 16, usedBytes: 8, availableBytes: 8, usedPercent: 50 },
  disk: { available: false },
  network: { available: false },
  gpu: { available: false },
  source: 'os',
  degraded: []
} satisfies SystemMetrics

function setVisibilityState(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value
  })
}

describe('useSystemMetrics', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setVisibilityState('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(window, 'devhub')
  })

  it('uses a conservative minimum cadence without overlapping requests', async () => {
    let resolveFirst: ((value: SystemMetrics) => void) | null = null
    const getSystemMetrics = vi.fn(() => new Promise<SystemMetrics>((resolve) => {
      resolveFirst = resolve
    }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { getSystemMetrics } }
    })

    renderHook(() => useSystemMetrics(100))
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst?.(metrics)
      await Promise.resolve()
    })
    await act(async () => {
      vi.advanceTimersByTime(1499)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
  })

  it('shares the summary but polls full metrics only while their resident view is active', async () => {
    const summary = { ...metrics, ts: 3 }
    const full = { ...metrics, ts: 4, gpu: { available: true, name: 'GPU' } } satisfies SystemMetrics
    const getSystemMetrics = vi.fn(async (scope?: string) => scope === 'summary' ? summary : full)
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics } } })

    const first = renderHook(() => useSystemMetrics(undefined, 'summary'))
    const second = renderHook(() => useSystemMetrics(undefined, 'summary'))
    const detail = renderHook(({ active }) => useSystemMetrics(undefined, 'full', active), { initialProps: { active: false } })
    await act(async () => { await Promise.resolve() })
    expect(getSystemMetrics.mock.calls).toEqual([['summary']])
    expect(first.result.current.metrics).toBe(summary)
    expect(second.result.current.metrics).toBe(summary)
    expect(detail.result.current.metrics).toBeNull()

    detail.rerender({ active: true })
    await act(async () => { await Promise.resolve() })
    expect(getSystemMetrics.mock.calls).toEqual([['summary'], []])
    expect(detail.result.current.metrics).toBe(full)

    getSystemMetrics.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(getSystemMetrics.mock.calls).toEqual([[]])

    getSystemMetrics.mockClear()
    detail.rerender({ active: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(1600) })
    expect(getSystemMetrics.mock.calls).toEqual([['summary']])
    expect(detail.result.current.metrics).toBe(full)
  })

  it('starts a remounted summary with the newer full snapshot, without another full request', async () => {
    const summary = { ...metrics, ts: 3 }
    const full = { ...metrics, ts: 4 }
    const getSystemMetrics = vi.fn(async (scope?: string) => scope === 'summary' ? summary : full)
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics } } })
    const brief = renderHook(() => useSystemMetrics(undefined, 'summary'))
    await act(async () => { await Promise.resolve() })
    brief.unmount()
    const detail = renderHook(() => useSystemMetrics())
    await act(async () => { await Promise.resolve() })
    detail.unmount()

    const returned = renderHook(() => useSystemMetrics(undefined, 'summary'))
    expect(returned.result.current.metrics).toBe(full)
    await act(async () => { await Promise.resolve() })
    expect(returned.result.current.metrics).toBe(full)
    expect(getSystemMetrics.mock.calls).toEqual([['summary'], []])
  })

  it('reuses a recent metrics snapshot across rapid view remounts', async () => {
    const getSystemMetrics = vi.fn(async () => metrics)
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { getSystemMetrics } }
    })

    const first = renderHook(() => useSystemMetrics())
    await act(async () => {
      await Promise.resolve()
    })
    first.unmount()

    const second = renderHook(() => useSystemMetrics())
    await act(async () => {
      await Promise.resolve()
    })

    expect(second.result.current.metrics).toEqual(metrics)
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)
  })

  it('does not refresh the displayed sample age when the backend returns its last snapshot', async () => {
    const getSystemMetrics = vi.fn(async () => metrics)
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics } } })
    const { result } = renderHook(() => useSystemMetrics())
    await act(async () => { await Promise.resolve() })
    const firstUpdatedAt = result.current.updatedAt
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
    expect(result.current.updatedAt).toBe(firstUpdatedAt)
    getSystemMetrics.mockResolvedValue({ ...metrics, ts: 2 })
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(result.current.updatedAt).toBeGreaterThan(firstUpdatedAt)
  })

  it('shares a pending metrics request across simultaneous consumers', async () => {
    let finish: (value: SystemMetrics) => void = () => { throw new Error('request not started') }
    const getSystemMetrics = vi.fn(() => new Promise<SystemMetrics>(resolve => { finish = resolve }))
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics } } })
    const first = renderHook(() => useSystemMetrics())
    const second = renderHook(() => useSystemMetrics())
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)
    await act(async () => { finish(metrics); await Promise.resolve() })
    expect(first.result.current.metrics).toEqual(metrics)
    expect(second.result.current.updatedAt).toBe(first.result.current.updatedAt)
  })

  it('drops a replaced source and ignores its late result', async () => {
    let finishOld: (value: SystemMetrics) => void = () => { throw new Error('old request not started') }
    const oldSource = { getSystemMetrics: vi.fn(() => new Promise<SystemMetrics>(resolve => { finishOld = resolve })) }
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: oldSource } })
    const { result, rerender } = renderHook(() => useSystemMetrics())
    const fresh = { ...metrics, ts: 2 }
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics: vi.fn(async () => fresh) } } })
    rerender()
    await act(async () => { await Promise.resolve(); finishOld(metrics); await Promise.resolve() })
    expect(result.current.metrics).toEqual(fresh)
    Reflect.deleteProperty(window, 'devhub')
    rerender()
    expect(result.current).toEqual({ metrics: null, updatedAt: 0, loading: false })
  })

  it('does not let an older pending response roll back another consumer after a forced refresh', async () => {
    const finish: Array<(value: SystemMetrics) => void> = []
    const getSystemMetrics = vi.fn(() => new Promise<SystemMetrics>(resolve => { finish.push(resolve) }))
    Object.defineProperty(window, 'devhub', { configurable: true, value: { systemProcess: { getSystemMetrics } } })
    const first = renderHook(({ interval }) => useSystemMetrics(interval), { initialProps: { interval: 1500 } })
    const second = renderHook(() => useSystemMetrics())
    first.rerender({ interval: 2000 })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
    const newer = { ...metrics, ts: 2 }
    await act(async () => { finish[1](newer); await Promise.resolve() })
    const updatedAt = first.result.current.updatedAt
    await act(async () => { vi.advanceTimersByTime(100); finish[0](metrics); await Promise.resolve() })
    expect(first.result.current.metrics).toEqual(newer)
    expect(second.result.current.metrics).toEqual(newer)
    expect(second.result.current.updatedAt).toBe(updatedAt)
  })

  it('does not let a replaced effect schedule a stale polling loop', async () => {
    const resolvers: Array<(value: SystemMetrics) => void> = []
    const getSystemMetrics = vi.fn(() => new Promise<SystemMetrics>((resolve) => {
      resolvers.push(resolve)
    }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { getSystemMetrics } }
    })

    const { rerender } = renderHook(
      ({ intervalMs }) => useSystemMetrics(intervalMs),
      { initialProps: { intervalMs: 1500 } }
    )
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    rerender({ intervalMs: 2000 })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolvers.forEach(resolve => resolve(metrics))
      await Promise.resolve()
    })
    await act(async () => {
      vi.advanceTimersByTime(1500)
    })

    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
  })

  it('backs off past the server retry window after rate limiting', async () => {
    const getSystemMetrics = vi.fn()
      .mockRejectedValueOnce(new Error('E_RATE_LIMITED; retry after 3000ms'))
      .mockResolvedValue(metrics)
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { getSystemMetrics } }
    })

    renderHook(() => useSystemMetrics())
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      vi.advanceTimersByTime(3249)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
  })

  it('pauses while hidden, resumes immediately, and cleans up on unmount', async () => {
    const getSystemMetrics = vi.fn(async () => metrics)
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { systemProcess: { getSystemMetrics } }
    })

    const { unmount } = renderHook(() => useSystemMetrics())
    await act(async () => {
      await Promise.resolve()
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    setVisibilityState('hidden')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(1)

    setVisibilityState('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)

    unmount()
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(getSystemMetrics).toHaveBeenCalledTimes(2)
  })
})
