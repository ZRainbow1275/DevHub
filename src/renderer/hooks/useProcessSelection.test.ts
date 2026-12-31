import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ProcessInfo } from '@shared/types-extended'
import { applyProcessSelectionGesture, useProcessSelection } from './useProcessSelection'

function row(processStartedAt: number): ProcessInfo {
  return {
    pid: 42,
    name: `process-${processStartedAt}.exe`,
    command: '',
    cpu: 0,
    memory: 0,
    status: 'running',
    startTime: processStartedAt,
    startTimeReal: processStartedAt,
    type: 'other'
  }
}

describe('R8.B process selection model', () => {
  it('single click replaces selection and stores anchor', () => {
    const result = applyProcessSelectionGesture(
      { selectedPids: new Set([11, 12]), anchorPid: 11 },
      21,
      [21, 22, 23]
    )

    expect([...result.selectedPids]).toEqual([21])
    expect(result.anchorPid).toBe(21)
  })

  it('ctrl click toggles membership without touching unrelated PIDs', () => {
    const added = applyProcessSelectionGesture(
      { selectedPids: new Set([31]), anchorPid: 31 },
      32,
      [31, 32, 33],
      { ctrlKey: true }
    )
    const removed = applyProcessSelectionGesture(
      { selectedPids: added.selectedPids, anchorPid: added.anchorPid },
      31,
      [31, 32, 33],
      { metaKey: true }
    )

    expect([...added.selectedPids]).toEqual([31, 32])
    expect([...removed.selectedPids]).toEqual([32])
    expect(removed.anchorPid).toBe(31)
  })

  it('shift click selects the visible PID range from the anchor', () => {
    const result = applyProcessSelectionGesture(
      { selectedPids: new Set([42]), anchorPid: 42 },
      45,
      [41, 42, 43, 44, 45, 46],
      { shiftKey: true }
    )

    expect([...result.selectedPids]).toEqual([42, 43, 44, 45])
    expect(result.anchorPid).toBe(42)
  })

  it('keeps the selected exact generation across PID reuse until explicit reselect', () => {
    const { result } = renderHook(() => useProcessSelection())

    act(() => result.current.selectPid(42, [row(1_000)]))
    act(() => result.current.pruneSelection([row(2_000)]))
    expect(result.current.selectedTargets).toEqual([{ kind: 'process', pid: 42, processStartedAt: 1_000 }])

    act(() => result.current.selectPid(42, [row(2_000)]))
    expect(result.current.selectedTargets).toEqual([{ kind: 'process', pid: 42, processStartedAt: 2_000 }])
  })
})
