import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProcessHistory } from '@shared/schemas/r8-runtime'
import { useProcessHistory24h } from './useProcessHistory'

const history = (key: string, cpu: number): ProcessHistory => ({
  key,
  exe: '',
  windowMs: 86_400_000,
  points: [{
    ts: 1_700_000_000_000,
    cpu,
    rssMb: 64,
    handles: 10,
    missing: false
  }]
})

const historyResult = (
  target: string,
  cpu: number,
  revision: number,
  available = true
) => ({
  target,
  available,
  revision,
  history: available ? history(`hash-${target}`, cpu) : history(`hash-${target}`, 0),
  ...(available ? {} : { unavailableReason: 'history-not-sampled' as const })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(next => { resolve = next })
  return { promise, resolve }
}

describe('useProcessHistory24h', () => {
  const getProcessHistory24h = vi.fn()
  const getProcessHistoryBatch = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        systemProcess: {
          getProcessHistory24h,
          getProcessHistoryBatch
        }
      }
    })
  })

  it('loads visible histories through one deduplicated batch IPC call', async () => {
    getProcessHistoryBatch.mockResolvedValue({
      histories: [
        historyResult('node.exe|d:/repo', 12, 1),
        historyResult('codex.exe|d:/work', 24, 1)
      ]
    })
    const { result } = renderHook(() => useProcessHistory24h())

    await act(async () => {
      const loaded = await result.current.loadHistories([
        { name: 'Node.exe', workingDir: String.raw`D:\Repo` },
        { name: 'node.exe', workingDir: 'd:/repo' },
        { name: 'codex.exe', workingDir: 'D:/Work' }
      ])
      expect(loaded).toHaveLength(2)
    })

    expect(getProcessHistoryBatch).toHaveBeenCalledTimes(1)
    expect(getProcessHistoryBatch).toHaveBeenCalledWith([
      'node.exe|d:/repo',
      'codex.exe|d:/work'
    ])
    expect(getProcessHistory24h).not.toHaveBeenCalled()
    expect(result.current.getHistory({ name: 'NODE.EXE', workingDir: 'D:/Repo' })?.points[0]?.cpu).toBe(12)
    expect(result.current.getHistory({ name: 'codex.exe', workingDir: 'd:/work' })?.points[0]?.cpu).toBe(24)
  })

  it('does not issue IPC for an empty visible set and rejects an invalid batch response', async () => {
    getProcessHistoryBatch.mockResolvedValue({ histories: [{ invalid: true }] })
    const { result } = renderHook(() => useProcessHistory24h())

    await expect(result.current.loadHistories([])).resolves.toEqual([])
    expect(getProcessHistoryBatch).not.toHaveBeenCalled()

    await expect(result.current.loadHistories([
      { name: 'node.exe', workingDir: 'D:/Repo' }
    ])).rejects.toMatchObject({ code: 'E_HISTORY_UNAVAILABLE' })
    expect(getProcessHistoryBatch).toHaveBeenCalledTimes(1)
    expect(result.current.getHistory({ name: 'node.exe', workingDir: 'D:/Repo' })).toBeUndefined()
  })

  it('retains the last trusted curve when a later 24h response is unavailable', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-28T00:00:00.000Z'))
    getProcessHistory24h
      .mockResolvedValueOnce(historyResult('node.exe|d:/repo', 12, 2))
      .mockResolvedValueOnce(historyResult('node.exe|d:/repo', 0, 0, false))
    const { result } = renderHook(() => useProcessHistory24h())
    const identity = { name: 'node.exe', workingDir: 'D:/Repo' }

    try {
      await act(async () => {
        await result.current.loadHistory(identity)
      })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(12)

      vi.advanceTimersByTime(31_000)
      await act(async () => {
        await expect(result.current.loadHistory(identity)).rejects.toMatchObject({ code: 'E_HISTORY_UNAVAILABLE' })
      })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(12)
      expect(result.current.getHistoryStatus(identity)).toEqual({
        state: 'degraded',
        reason: 'history-not-sampled'
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('shares one direct request and publishes the same revision to every hook consumer', async () => {
    const pending = deferred<ReturnType<typeof historyResult>>()
    getProcessHistory24h.mockReturnValue(pending.promise)
    const first = renderHook(() => useProcessHistory24h())
    const second = renderHook(() => useProcessHistory24h())
    const identity = { name: 'node.exe', workingDir: 'D:/Repo' }

    const firstRequest = first.result.current.loadHistory(identity)
    const secondRequest = second.result.current.loadHistory(identity)
    expect(getProcessHistory24h).toHaveBeenCalledTimes(1)
    await act(async () => {
      pending.resolve(historyResult('node.exe|d:/repo', 24, 4))
      await Promise.all([firstRequest, secondRequest])
    })

    expect(first.result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)
    expect(second.result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)
    expect(first.result.current.getHistoryStatus(identity)).toEqual({ state: 'available' })
    expect(second.result.current.getHistoryStatus(identity)).toEqual({ state: 'available' })
  })

  it('shares one exact identity flight across direct and batch consumers', async () => {
    const pendingNode = deferred<ReturnType<typeof historyResult>>()
    getProcessHistory24h.mockReturnValue(pendingNode.promise)
    getProcessHistoryBatch.mockResolvedValue({
      histories: [historyResult('codex.exe|d:/work', 10, 1)]
    })
    const direct = renderHook(() => useProcessHistory24h())
    const batch = renderHook(() => useProcessHistory24h())
    const node = { name: 'node.exe', workingDir: 'D:/Repo' }
    const codex = { name: 'codex.exe', workingDir: 'D:/Work' }

    const directRequest = direct.result.current.loadHistory(node)
    const batchRequest = batch.result.current.loadHistories([node, codex])
    expect(getProcessHistory24h).toHaveBeenCalledTimes(1)
    expect(getProcessHistoryBatch).toHaveBeenCalledWith(['codex.exe|d:/work'])

    await act(async () => {
      pendingNode.resolve(historyResult('node.exe|d:/repo', 24, 4))
      await Promise.all([directRequest, batchRequest])
    })

    expect(direct.result.current.getHistory(node)?.points[0]?.cpu).toBe(24)
    expect(batch.result.current.getHistory(node)?.points[0]?.cpu).toBe(24)
    expect(batch.result.current.getHistory(codex)?.points[0]?.cpu).toBe(10)
    expect(direct.result.current.getHistoryStatus(node)).toEqual({ state: 'available' })
    expect(batch.result.current.getHistoryStatus(node)).toEqual({ state: 'available' })
  })

  it('bounds the shared trusted history cache', async () => {
    const processes = Array.from({ length: 260 }, (_, index) => ({
      name: `tool-${index}.exe`,
      workingDir: `D:/Repo/${index}`
    }))
    const identities = processes.map(process => `${process.name}|${process.workingDir.toLowerCase()}`)
    getProcessHistoryBatch.mockResolvedValue({
      histories: identities.map((identity, index) => historyResult(identity, index, 1))
    })
    const { result } = renderHook(() => useProcessHistory24h())

    await act(async () => { await result.current.loadHistories(processes) })

    expect(result.current.knownKeys.size).toBeLessThanOrEqual(256)
    expect(result.current.getHistory(processes[0]!)).toBeUndefined()
    expect(result.current.getHistory(processes.at(-1)!)).toBeDefined()
  })

  it('joins an overlapping batch request for the same exact identity', async () => {
    type BatchResponse = { histories: Array<ReturnType<typeof historyResult>> }
    let resolveShared!: (value: BatchResponse) => void
    getProcessHistoryBatch.mockImplementationOnce(() => new Promise<BatchResponse>(resolve => { resolveShared = resolve }))
    const { result } = renderHook(() => useProcessHistory24h())
    const node = { name: 'node.exe', workingDir: 'D:/Repo' }
    const codex = { name: 'codex.exe', workingDir: 'D:/Work' }

    const fullRequest = result.current.loadHistories([node, codex])
    const nodeRequest = result.current.loadHistories([node])
    expect(getProcessHistoryBatch).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolveShared({ histories: [
        historyResult('node.exe|d:/repo', 24, 4),
        historyResult('codex.exe|d:/work', 10, 1)
      ] })
      await Promise.all([fullRequest, nodeRequest])
    })

    expect(result.current.getHistory(node)?.points[0]?.cpu).toBe(24)
    expect(result.current.getHistory(codex)?.points[0]?.cpu).toBe(10)
  })

  it('retains the newest trusted batch curve when a later key is missing or older', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-28T00:00:00.000Z'))
    const identity = { name: 'node.exe', workingDir: 'D:/Repo' }
    getProcessHistoryBatch
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 24, 4)] })
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 0, 5, false)] })
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 5, 3)] })
    const { result } = renderHook(() => useProcessHistory24h())

    try {
      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)

      vi.advanceTimersByTime(31_000)
      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)

      vi.advanceTimersByTime(31_000)
      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes batch degraded state without replacing a trusted curve and clears it on recovery', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-28T00:00:00.000Z'))
    const identity = { name: 'node.exe', workingDir: 'D:/Repo' }
    getProcessHistoryBatch
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 24, 1)] })
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 0, 2, false)] })
      .mockResolvedValueOnce({ histories: [historyResult('node.exe|d:/repo', 36, 3)] })
    const { result } = renderHook(() => useProcessHistory24h())

    try {
      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)
      expect(result.current.getHistoryStatus(identity)).toMatchObject({ state: 'available' })

      vi.advanceTimersByTime(31_000)
      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(24)
      expect(result.current.getHistoryStatus(identity)).toEqual({
        state: 'degraded',
        reason: 'history-not-sampled',
      })

      await act(async () => { await result.current.loadHistories([identity]) })
      expect(result.current.getHistory(identity)?.points[0]?.cpu).toBe(36)
      expect(result.current.getHistoryStatus(identity)).toMatchObject({ state: 'available' })
    } finally {
      vi.useRealTimers()
    }
  })
})
