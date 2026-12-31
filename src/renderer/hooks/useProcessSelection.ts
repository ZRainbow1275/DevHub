import { useCallback, useMemo, useState } from 'react'
import { normalizeBatchPids } from '../components/monitor/process/processBatchModel'
import type { ProcessInfo } from '@shared/types-extended'
import type { PopoutTarget } from '@shared/schemas/r8-runtime'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

interface FrozenProcessSelectionState extends ProcessSelectionState {
  targetsByPid: Map<number, ProcessTarget>
}

function targetForProcess(process: ProcessInfo | undefined): ProcessTarget | null {
  const processStartedAt = process?.startTimeReal
  return process && Number.isSafeInteger(processStartedAt) && Number(processStartedAt) > 0
    ? { kind: 'process', pid: process.pid, processStartedAt: Number(processStartedAt) }
    : null
}

export interface ProcessSelectionGesture {
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}

export interface ProcessSelectionState {
  selectedPids: Set<number>
  anchorPid: number | null
}

export interface ProcessSelectionUpdate {
  selectedPids: Set<number>
  anchorPid: number | null
}

function selectRange(orderedPids: readonly number[], anchorPid: number | null, targetPid: number): number[] {
  const normalized = normalizeBatchPids(orderedPids)
  const targetIndex = normalized.indexOf(targetPid)
  if (targetIndex < 0) return [targetPid]
  const anchorIndex = anchorPid === null ? targetIndex : normalized.indexOf(anchorPid)
  const start = Math.min(anchorIndex < 0 ? targetIndex : anchorIndex, targetIndex)
  const end = Math.max(anchorIndex < 0 ? targetIndex : anchorIndex, targetIndex)
  return normalized.slice(start, end + 1)
}

export function applyProcessSelectionGesture(
  current: ProcessSelectionState,
  pid: number,
  orderedPids: readonly number[],
  gesture: ProcessSelectionGesture = {}
): ProcessSelectionUpdate {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { selectedPids: new Set(current.selectedPids), anchorPid: current.anchorPid }
  }

  if (gesture.shiftKey) {
    const next = new Set(current.selectedPids)
    for (const rangePid of selectRange(orderedPids, current.anchorPid, pid)) {
      next.add(rangePid)
    }
    return { selectedPids: next, anchorPid: current.anchorPid ?? pid }
  }

  if (gesture.ctrlKey || gesture.metaKey) {
    const next = new Set(current.selectedPids)
    if (next.has(pid)) {
      next.delete(pid)
    } else {
      next.add(pid)
    }
    return { selectedPids: next, anchorPid: pid }
  }

  return { selectedPids: new Set([pid]), anchorPid: pid }
}

export function useProcessSelection() {
  const [selection, setSelection] = useState<FrozenProcessSelectionState>({
    selectedPids: new Set(),
    anchorPid: null,
    targetsByPid: new Map()
  })

  const selectedPidList = useMemo(() => [...selection.selectedPids], [selection.selectedPids])

  const clearSelection = useCallback(() => {
    setSelection({ selectedPids: new Set(), anchorPid: null, targetsByPid: new Map() })
  }, [])

  const selectAll = useCallback((orderedProcesses: readonly ProcessInfo[]) => {
    const byPid = new Map(orderedProcesses.map(process => [process.pid, process]))
    const pids = normalizeBatchPids(orderedProcesses.map(process => process.pid))
    const targetsByPid = new Map<number, ProcessTarget>()
    for (const pid of pids) {
      const target = targetForProcess(byPid.get(pid))
      if (target) targetsByPid.set(pid, target)
    }
    setSelection({
      selectedPids: new Set(pids),
      anchorPid: pids[0] ?? null,
      targetsByPid
    })
  }, [])

  const pruneSelection = useCallback((availableProcesses: readonly ProcessInfo[]) => {
    const available = new Set(normalizeBatchPids(availableProcesses.map(process => process.pid)))
    setSelection((current) => {
      const selectedPids = new Set([...current.selectedPids].filter(pid => available.has(pid)))
      const anchorPid = current.anchorPid !== null && available.has(current.anchorPid) ? current.anchorPid : selectedPids.values().next().value ?? null
      if (selectedPids.size === current.selectedPids.size && anchorPid === current.anchorPid) return current
      return {
        selectedPids,
        anchorPid,
        targetsByPid: new Map([...current.targetsByPid].filter(([pid]) => selectedPids.has(pid)))
      }
    })
  }, [])

  const selectPid = useCallback((pid: number, orderedProcesses: readonly ProcessInfo[], gesture: ProcessSelectionGesture = {}) => {
    const orderedPids = orderedProcesses.map(process => process.pid)
    const byPid = new Map(orderedProcesses.map(process => [process.pid, process]))
    setSelection(current => {
      const next = applyProcessSelectionGesture(current, pid, orderedPids, gesture)
      const targetsByPid = new Map([...current.targetsByPid].filter(([selectedPid]) => next.selectedPids.has(selectedPid)))
      for (const selectedPid of next.selectedPids) {
        if (targetsByPid.has(selectedPid) && selectedPid !== pid) continue
        const target = targetForProcess(byPid.get(selectedPid))
        if (target) targetsByPid.set(selectedPid, target)
      }
      return { ...next, targetsByPid }
    })
  }, [])

  const selectedTargets = useMemo(
    () => selectedPidList.flatMap(pid => {
      const target = selection.targetsByPid.get(pid)
      return target ? [target] : []
    }),
    [selectedPidList, selection.targetsByPid]
  )

  return {
    selectedPids: selection.selectedPids,
    selectedPidList,
    selectedTargets,
    anchorPid: selection.anchorPid,
    selectedCount: selection.selectedPids.size,
    clearSelection,
    pruneSelection,
    selectAll,
    selectPid
  }
}
