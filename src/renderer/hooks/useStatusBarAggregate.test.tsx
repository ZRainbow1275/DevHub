import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusAggregate } from '@shared/schemas/r8-runtime'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import type { AITask, SystemSummary } from '@shared/types-extended'

const useToolStatusMock = vi.hoisted(() => vi.fn(() => ({ tools: [] })))

vi.mock('./useToolStatus', () => ({
  useToolStatus: useToolStatusMock
}))

import { buildRendererStatusTiles, useStatusBarAggregate } from './useStatusBarAggregate'

const initialAggregate: StatusAggregate = {
  generatedAt: 1,
  tiles: [],
  badges: [],
  refreshIntervalMs: 1000
}

describe('useStatusBarAggregate shared runtime source', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shares one initial IPC read and one push subscription across multiple consumers', async () => {
    const aggregate = vi.fn().mockResolvedValue(initialAggregate)
    const unsubscribe = vi.fn()
    let publish: ((next: StatusAggregate) => void) | undefined
    const onAggregate = vi.fn((listener: (next: StatusAggregate) => void) => {
      publish = listener
      return unsubscribe
    })

    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        r8: {
          status: { aggregate, onAggregate }
        }
      }
    })

    const first = renderHook(() => useStatusBarAggregate())
    const second = renderHook(() => useStatusBarAggregate())

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(aggregate).toHaveBeenCalledTimes(1)
    expect(onAggregate).toHaveBeenCalledTimes(1)
    expect(first.result.current.aggregate.generatedAt).toBe(1)
    expect(second.result.current.aggregate.generatedAt).toBe(1)

    act(() => {
      publish?.({ ...initialAggregate, generatedAt: 2 })
      vi.advanceTimersByTime(5000)
    })

    expect(first.result.current.aggregate.generatedAt).toBe(2)
    expect(second.result.current.aggregate.generatedAt).toBe(2)
    expect(aggregate).toHaveBeenCalledTimes(1)

    first.unmount()
    expect(unsubscribe).not.toHaveBeenCalled()
    second.unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})

describe('buildRendererStatusTiles AI inventory', () => {
  it('uses true system percentages instead of the deprecated process sums', () => {
    const input = {
      projects: [],
      summary: { processCount: 0, activePortCount: 0, windowCount: 0, aiToolCount: 0, cpuTotal: 5, memoryUsedPercent: 10 },
      ports: [], aiTasks: [], tools: [], popoutsActive: 0, now: 5000,
      systemMetrics: {
        ts: 123,
        cpu: { totalPercent: 87.6, available: true, source: 'windows-taskmgr', perCore: [], coreCount: 8, uptimeSec: 60 },
        mem: { totalBytes: 100, usedBytes: 70, availableBytes: 30, usedPercent: 70 },
        disk: { available: false }, network: { available: false }, gpu: { available: false },
        source: 'mixed', degraded: []
      } satisfies SystemMetrics,
      systemMetricsUpdatedAt: 4000
    }
    const tiles = buildRendererStatusTiles(input)
    expect(tiles.find(tile => tile.id === 'cpu')).toMatchObject({
      value: 88, badgeValue: '88%', tone: 'warning', updatedAt: 4000, source: 'system-metrics:windows-taskmgr'
    })
    expect(tiles.find(tile => tile.id === 'mem')).toMatchObject({ value: 70, badgeValue: '70%', updatedAt: 4000 })
  })

  it('uses the canonical monitor state instead of excluding coding sessions', () => {
    const now = Date.now()
    const task = (id: string, monitorState: AITask['monitorState']): AITask => ({
      id,
      toolType: 'codex',
      pid: id === 'working' ? 1 : 2,
      startTime: now - 1000,
      status: {
        state: monitorState === 'coding' ? 'coding' : 'idle',
        lastActivity: now
      },
      monitorState,
      metrics: {
        cpuHistory: [0],
        outputLineCount: 0,
        lastOutputTime: now,
        idleDuration: 0
      }
    })
    const summary = {
      processCount: 0,
      activePortCount: 0,
      windowCount: 0,
      aiToolCount: 2,
      cpuTotal: 0,
      memoryUsedPercent: 0
    } as SystemSummary

    const tile = buildRendererStatusTiles({
      projects: [],
      summary,
      ports: [],
      aiTasks: [task('working', 'coding'), task('idle', 'idle')],
      tools: [],
      popoutsActive: 0,
      now
    }).find(candidate => candidate.id === 'ai-tasks')

    expect(tile).toMatchObject({ value: 1, badgeValue: 1 })
  })
})
