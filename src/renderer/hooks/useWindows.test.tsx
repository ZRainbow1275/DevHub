import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServiceResult, WindowInfo } from '@shared/types-extended'
import { useWindowStore } from '../stores/windowStore'
import { executeExactWindowOperationForInfo, resolveExactWindowTarget, useWindows } from './useWindows'

function windowRow(overrides: Partial<WindowInfo> = {}): WindowInfo {
  return {
    hwnd: 1001,
    title: 'DevHub',
    processName: 'devhub.exe',
    pid: 4242,
    className: 'Chrome_WidgetWin_1',
    rect: { x: 10, y: 20, width: 900, height: 700 },
    isVisible: true,
    isMinimized: false,
    isSystemWindow: false,
    ...overrides
  }
}

describe('useWindows refresh continuity', () => {
  const originalWindowManager = window.devhub.windowManager

  function installWindowScan(scan: typeof window.devhub.windowManager.scan): void {
    Object.assign(window.devhub, {
      windowManager: {
        ...window.devhub.windowManager,
        scan
      }
    })
  }

  afterEach(() => {
    if (originalWindowManager) {
      Object.assign(window.devhub, { windowManager: originalWindowManager })
    } else {
      Reflect.deleteProperty(window.devhub, 'windowManager')
    }
    act(() => {
      useWindowStore.setState({
        windows: [],
        isScanning: false,
        selectedHwnd: null,
        selectedWindowSnapshot: null,
        selectionRevision: 0,
        refreshState: {
          revision: 0,
          pending: false,
          stale: false,
          retryable: false
        }
      })
    })
  })

  it('preserves trusted rows and publishes typed retry state when a scan fails', async () => {
    const trusted = windowRow()
    act(() => useWindowStore.setState({ windows: [trusted], selectedHwnd: trusted.hwnd }))
    const scan = vi.fn().mockResolvedValue({
      success: false,
      data: [],
      error: 'E_TIMEOUT: window provider did not respond'
    } satisfies ServiceResult<WindowInfo[]>)
    installWindowScan(scan)
    const { result } = renderHook(() => useWindows())

    await act(async () => {
      await expect(result.current.scan(false)).resolves.toEqual([trusted])
    })

    expect(result.current.windows).toEqual([trusted])
    expect(result.current.selectedHwnd).toBe(trusted.hwnd)
    expect(result.current.refreshState).toMatchObject({
      pending: false,
      stale: true,
      retryable: true,
      code: 'E_TIMEOUT'
    })
  })

  it('revalidates a leased row against its exact target without leaking lease fields into the strict window payload', async () => {
    const target = {
      kind: 'window' as const,
      hwnd: 1001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_713_830_400_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const leasedRow = {
      ...windowRow(),
      ownerProcessStartedAt: target.ownerProcessStartedAt,
      fingerprintHash: target.fingerprintHash,
      windowLeaseId: target.windowLeaseId
    } as WindowInfo
    const resolveTarget = vi.fn(async (request: { requestId: string }) => ({
      requestId: request.requestId,
      status: 'resolved' as const,
      target
    }))
    Object.assign(window.devhub, {
      windowManager: { ...originalWindowManager, resolveTarget }
    })

    await expect(resolveExactWindowTarget(leasedRow, target)).resolves.toEqual(target)
    expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
      expectedTarget: target,
      window: expect.not.objectContaining({
        ownerProcessStartedAt: expect.anything(),
        fingerprintHash: expect.anything()
      })
    }))
  })

  it('does not bootstrap an action-grade target from an unleased window row', async () => {
    const target = {
      kind: 'window' as const,
      hwnd: 1001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_713_830_400_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const resolveTarget = vi.fn(async (request: { requestId: string }) => ({
      requestId: request.requestId,
      status: 'resolved' as const,
      target
    }))
    const executeExact = vi.fn()
    Object.assign(window.devhub, {
      windowManager: { ...originalWindowManager, resolveTarget, executeExact }
    })
    const unleasedRow = windowRow()

    await expect(resolveExactWindowTarget(unleasedRow)).resolves.toBeNull()
    await expect(executeExactWindowOperationForInfo(unleasedRow, {
      operation: 'focus',
      confirmedBy: 'vitest'
    })).resolves.toEqual({ success: false, error: 'E_NOT_READY:window exact lease is unavailable' })
    expect(resolveTarget).not.toHaveBeenCalled()
    expect(executeExact).not.toHaveBeenCalled()
  })

  it('keeps a batch layout bound to the exact windows selected before preview resolves', async () => {
    const originalTarget = {
      kind: 'window' as const,
      hwnd: 1001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const replacementTarget = {
      ...originalTarget,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    }
    const original = windowRow({
      ownerProcessStartedAt: originalTarget.ownerProcessStartedAt,
      fingerprintHash: originalTarget.fingerprintHash,
      windowLeaseId: originalTarget.windowLeaseId
    })
    const replacement = windowRow({
      ownerProcessStartedAt: replacementTarget.ownerProcessStartedAt,
      fingerprintHash: replacementTarget.fingerprintHash,
      windowLeaseId: replacementTarget.windowLeaseId
    })
    let finishPreview!: (rects: WindowInfo['rect'][]) => void
    const previewLayout = vi.fn(() => new Promise<WindowInfo['rect'][]>(resolve => {
      finishPreview = resolve
    }))
    const resolveTarget = vi.fn(async (request: { requestId: string; expectedTarget: typeof originalTarget }) => ({
      requestId: request.requestId,
      status: 'resolved' as const,
      target: request.expectedTarget
    }))
    const executeExact = vi.fn(async (request: { target: typeof originalTarget }) => (
      request.target.windowLeaseId === originalTarget.windowLeaseId
        ? { success: false, error: 'E_STALE:window incarnation changed' }
        : { success: true }
    ))
    const saveSnapshot = vi.fn().mockResolvedValue({ success: true, data: { id: 'restore-1' } })
    Object.assign(window.devhub, {
      windowManager: {
        ...originalWindowManager,
        previewLayout,
        resolveTarget,
        executeExact,
        saveSnapshot
      }
    })
    act(() => useWindowStore.setState({ windows: [original] }))
    const { result } = renderHook(() => useWindows())

    let pending!: Promise<boolean>
    act(() => {
      pending = result.current.tileWindows([original.hwnd])
    })
    await vi.waitFor(() => expect(previewLayout).toHaveBeenCalledOnce())
    act(() => useWindowStore.setState({ windows: [replacement] }))
    finishPreview([{ x: 0, y: 0, width: 800, height: 600 }])

    await expect(pending).resolves.toBe(false)
    expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({ expectedTarget: originalTarget }))
    expect(saveSnapshot).toHaveBeenCalledWith(
      expect.any(String),
      'Exact layout restore point',
      [originalTarget]
    )
    expect(executeExact).toHaveBeenCalledWith(expect.objectContaining({ target: originalTarget }))
    expect(executeExact).not.toHaveBeenCalledWith(expect.objectContaining({ target: replacementTarget }))
  })

  it('uses the same strict exact request for the hook-level target resolver', async () => {
    const target = {
      kind: 'window' as const,
      hwnd: 1001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_713_830_400_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const leasedRow = {
      ...windowRow(),
      ownerProcessStartedAt: target.ownerProcessStartedAt,
      fingerprintHash: target.fingerprintHash,
      windowLeaseId: target.windowLeaseId
    } as WindowInfo
    const resolveTarget = vi.fn(async (request: { requestId: string }) => ({
      requestId: request.requestId,
      observedAt: Date.now(),
      status: 'resolved' as const,
      target,
      retryable: false as const
    }))
    Object.assign(window.devhub, {
      windowManager: { ...originalWindowManager, resolveTarget }
    })
    const { result } = renderHook(() => useWindows())

    await act(async () => {
      await expect(result.current.resolveWindowTarget(leasedRow)).resolves.toMatchObject({ target })
    })
    expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
      expectedTarget: target,
      window: expect.not.objectContaining({
        ownerProcessStartedAt: expect.anything(),
        fingerprintHash: expect.anything()
      })
    }))
  })

  it('rejects a late older scan instead of overwriting the latest rows', async () => {
    const older = windowRow({ title: 'older' })
    const latest = windowRow({ title: 'latest' })
    let resolveOlder!: (value: ServiceResult<WindowInfo[]>) => void
    const olderRequest = new Promise<ServiceResult<WindowInfo[]>>(resolve => {
      resolveOlder = resolve
    })
    const scan = vi.fn()
      .mockReturnValueOnce(olderRequest)
      .mockResolvedValueOnce({ success: true, data: [latest] } satisfies ServiceResult<WindowInfo[]>)
    installWindowScan(scan)
    act(() => useWindowStore.setState({ windows: [older], selectedHwnd: older.hwnd }))
    const { result } = renderHook(() => useWindows())

    let first!: Promise<WindowInfo[]>
    let second!: Promise<WindowInfo[]>
    act(() => {
      first = result.current.scan(false)
      second = result.current.scan(false)
    })
    await act(async () => {
      await second
    })
    await act(async () => {
      resolveOlder({ success: true, data: [older] })
      await first
    })

    expect(result.current.windows).toEqual([latest])
    expect(result.current.selectedHwnd).toBe(latest.hwnd)
  })

  it('keeps the row and array references stable for semantically identical scans', async () => {
    const trusted = windowRow()
    act(() => useWindowStore.setState({ windows: [trusted] }))
    const before = useWindowStore.getState().windows
    const scan = vi.fn().mockResolvedValue({
      success: true,
      data: [{ ...trusted, rect: { ...trusted.rect } }]
    } satisfies ServiceResult<WindowInfo[]>)
    installWindowScan(scan)
    const { result } = renderHook(() => useWindows())

    await act(async () => {
      await result.current.scan(false)
    })

    expect(useWindowStore.getState().windows).toBe(before)
    expect(useWindowStore.getState().windows[0]).toBe(trusted)
  })

  it('replaces a live row when its exact owner lease changes under the same HWND and PID', () => {
    const original = {
      ...windowRow(),
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef'
    } as WindowInfo
    const replacement = {
      ...original,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210'
    } as WindowInfo
    act(() => useWindowStore.getState().setWindows([original]))

    act(() => useWindowStore.getState().setWindows([replacement]))

    expect(useWindowStore.getState().windows[0]).toBe(replacement)
  })

  it('preserves trusted rows when a successful scan omits its required window payload', async () => {
    const trusted = windowRow()
    act(() => useWindowStore.setState({ windows: [trusted], selectedHwnd: trusted.hwnd }))
    installWindowScan(vi.fn().mockResolvedValue({ success: true } as ServiceResult<WindowInfo[]>))
    const { result } = renderHook(() => useWindows())

    await act(async () => {
      await expect(result.current.scan(false)).resolves.toEqual([trusted])
    })

    expect(result.current.windows).toEqual([trusted])
    expect(result.current.refreshState).toMatchObject({
      pending: false,
      stale: true,
      retryable: true,
      code: 'E_INVALID_RESPONSE'
    })
  })

  it('preserves row identity without suppressing an authoritative window reorder', () => {
    const first = windowRow({ hwnd: 1001, title: 'first' })
    const second = windowRow({ hwnd: 1002, title: 'second' })
    act(() => useWindowStore.getState().setWindows([first, second]))

    act(() => useWindowStore.getState().setWindows([
      { ...second, rect: { ...second.rect } },
      { ...first, rect: { ...first.rect } }
    ]))

    expect(useWindowStore.getState().windows).toEqual([second, first])
    expect(useWindowStore.getState().windows[0]).toBe(second)
    expect(useWindowStore.getState().windows[1]).toBe(first)
  })

  it('keeps an HWND replacement fail-closed until the user explicitly reselects it', () => {
    const original = windowRow({ hwnd: 1001, pid: 4242, title: 'original' })
    const replacement = windowRow({ hwnd: 1001, pid: 5252, title: 'replacement' })
    act(() => {
      useWindowStore.getState().setWindows([original])
      useWindowStore.getState().selectWindow(original.hwnd)
    })
    const selectedRevision = useWindowStore.getState().selectionRevision

    act(() => useWindowStore.getState().setWindows([replacement]))

    expect(useWindowStore.getState()).toMatchObject({
      selectedHwnd: original.hwnd,
      selectedWindowSnapshot: original,
      selectionRevision: selectedRevision
    })

    act(() => useWindowStore.getState().selectWindow(replacement.hwnd))

    expect(useWindowStore.getState()).toMatchObject({
      selectedHwnd: replacement.hwnd,
      selectedWindowSnapshot: replacement,
      selectionRevision: selectedRevision + 1
    })
  })

  it('keeps the selected snapshot when an HWND and numeric PID are both reused', () => {
    const original = windowRow({ hwnd: 1001, pid: 4242, title: 'original' })
    const replacement = windowRow({ hwnd: 1001, pid: 4242, title: 'replacement' })
    act(() => {
      useWindowStore.getState().setWindows([original])
      useWindowStore.getState().selectWindow(original.hwnd)
    })
    const selectedRevision = useWindowStore.getState().selectionRevision

    act(() => useWindowStore.getState().setWindows([replacement]))

    expect(useWindowStore.getState()).toMatchObject({
      selectedHwnd: original.hwnd,
      selectedWindowSnapshot: original,
      selectionRevision: selectedRevision
    })
  })
})
