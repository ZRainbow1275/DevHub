import { beforeEach, describe, expect, it } from 'vitest'
import type { WindowInfo } from '@shared/types-extended'
import { getWindowExactTargetLease } from '../utils/windowExactTarget'
import { useWindowStore } from './windowStore'

const row: WindowInfo = { hwnd: 4242, pid: 4321, ownerProcessStartedAt: 1_000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3,
  title: 'Original', processName: 'fixture', className: 'fixture', rect: { x: 0, y: 0, width: 500, height: 300 }, isVisible: true, isMinimized: false, isSystemWindow: false }

describe('window selection exact drawer handoff', () => {
  beforeEach(() => useWindowStore.setState({ windows: [], selectedHwnd: null, selectedWindowSnapshot: null, selectedWindowTarget: null, selectionRevision: 0 }))
  it('does not adopt a reused HWND while hydrating and retains owner generation fingerprint and lease', () => {
    const target = getWindowExactTargetLease(row)!
    expect(useWindowStore.getState().applySelectionSnapshot(target, 10)).toBe(true)
    useWindowStore.getState().setWindows([{ ...row, windowLeaseId: 4 }])
    expect(useWindowStore.getState().selectedWindowSnapshot).toBeNull()
    useWindowStore.getState().setWindows([row])
    expect(useWindowStore.getState().selectedWindowSnapshot).toEqual(row)
    expect(useWindowStore.getState().selectionRevision).toBe(10)
  })
  it('rejects equal revision different identity and an old A to B to A receipt', () => {
    useWindowStore.getState().setWindows([row])
    useWindowStore.getState().selectWindow(row.hwnd)
    const revision = useWindowStore.getState().selectionRevision
    const target = getWindowExactTargetLease(row)!
    expect(useWindowStore.getState().applySelectionSnapshot({ ...target, windowLeaseId: 4 }, revision)).toBe(false)
    useWindowStore.getState().selectWindow(null)
    useWindowStore.getState().selectWindow(row.hwnd)
    expect(useWindowStore.getState().applySelectionSnapshot(target, revision)).toBe(false)
  })
})
