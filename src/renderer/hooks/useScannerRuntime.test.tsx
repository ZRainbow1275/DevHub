import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScannerCacheSnapshot, ScannerDiff, ServiceResult, WindowInfo, WindowScannerDiff, WindowScanResult } from '@shared/types-extended'
import { useScannerStore } from '../stores/scannerStore'
import { getLiveWindowSelection, useWindowStore } from '../stores/windowStore'
import { getWindowExactTargetLease } from '../utils/windowExactTarget'
import { useScannerRuntime } from './useScannerRuntime'
import { useWindows } from './useWindows'

const snapshot: ScannerCacheSnapshot = {
  processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
  ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
  windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
  aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
  systemSummary: { processCount: 7, activePortCount: 3, windowCount: 2, aiToolCount: 1, cpuTotal: 12, memoryUsedPercent: 34 }
}

const main: WindowInfo = {
  hwnd: 42, pid: 7, title: 'DevHub', processName: 'app.exe', className: 'App',
  rect: { x: 0, y: 0, width: 800, height: 600 }, isVisible: true, isMinimized: false,
  isSystemWindow: false, ownerProcessStartedAt: 1000, windowLeaseId: 1, fingerprintHash: 'trusted-fingerprint'
}
const popout = { ...main, hwnd: 43, title: 'Window panel', windowLeaseId: 2 }

function withWindows(data: WindowInfo[], lastUpdated = 1, error: string | null = null): ScannerCacheSnapshot {
  return { ...snapshot, windows: { data, lastUpdated, isScanning: false, error } }
}

function inventory(data: WindowInfo[], windowRevision: number, lastUpdated = 1, error: string | null = null) {
  const payload = withWindows(data, lastUpdated, error)
  payload.windows.windowRevision = windowRevision
  return payload
}

function windowRuntime(initial: Promise<ScannerCacheSnapshot | null> = Promise.resolve(snapshot)) {
  const scan = vi.fn<(includeSystemWindows?: boolean) => Promise<WindowScanResult>>()
  const onWindowsDiff = vi.fn((_: (diff: WindowScannerDiff) => void) => vi.fn())
  const onSnapshotPush = vi.fn((_: (payload: ScannerCacheSnapshot) => void) => vi.fn())
  const scanner = {
    subscribe: vi.fn(), getSnapshot: vi.fn(() => initial), onWindowsDiff, onSnapshotPush,
    onProcessesDiff: () => vi.fn(), onPortsDiff: () => vi.fn(),
    onAiTasksDiff: () => vi.fn(), onSummaryUpdate: () => vi.fn()
  }
  Object.defineProperty(window, 'devhub', { configurable: true, value: {
    scanner, windowManager: { scan }, aiAlias: { getAll: async () => [] }
  } })
  const view = renderHook(() => {
    useScannerRuntime()
    return useWindows()
  })
  const diff = (added: WindowInfo[], removed: WindowInfo[] = [], updated: ScannerDiff<WindowInfo>['updated'] = [], windowRevision?: number) =>
    act(() => onWindowsDiff.mock.calls[0][0]({ hasChanges: Boolean(added.length || removed.length || updated.length), added, removed, updated, windowRevision }))
  const push = (payload: ScannerCacheSnapshot) => act(() => onSnapshotPush.mock.calls[0][0](payload))
  return { ...view, diff, push, scan, scanner }
}

describe('useScannerRuntime', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'devhub')
    window.localStorage.removeItem('devhub:window-module-tour:v1')
    act(() => {
      useWindowStore.setState(useWindowStore.getInitialState())
      useScannerStore.setState({
        scannerStatus: useScannerStore.getInitialState().scannerStatus,
        processes: [], ports: [], windows: [], aiTasks: [],
        summary: { processCount: 0, activePortCount: 0, windowCount: 0, aiToolCount: 0, cpuTotal: 0, memoryUsedPercent: 0 },
        initStatus: 'loading'
      })
    })
  })

  it('projects live windows from empty to added, updated and removed without another listener or scan', async () => {
    const { result, diff, push, scanner, scan, unmount } = windowRuntime()
    await act(async () => { await Promise.resolve() })
    const detail = renderHook(() => useWindows())
    await act(async () => { await detail.result.current.loadInitialWindows() })
    expect(result.current.windows).toEqual([])
    diff([main])
    expect(result.current.windows).toEqual([main])
    const original = result.current.windows[0]
    act(() => result.current.selectWindow(main.hwnd))
    diff([popout])
    expect(detail.result.current.windows).toEqual([main, popout])
    expect(result.current.windows[0]).toBe(original)
    detail.unmount()
    diff([], [], [{ id: '43', changes: { title: 'Updated' } }])
    expect(result.current.windows[1].title).toBe('Updated')
    push(withWindows([{ ...main, ownerProcessStartedAt: 2000, windowLeaseId: 3 }], 2))
    expect(result.current.windows[0].windowLeaseId).toBe(3)
    expect(result.current.selectedWindowSnapshot).toBe(original)
    diff([], [main])
    expect(result.current.windows).toEqual([])
    expect(result.current.selectedWindowSnapshot).toBe(original)
    expect(scanner.onWindowsDiff).toHaveBeenCalledTimes(1)
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(1)
    expect(scan).not.toHaveBeenCalled()
    unmount()
    useScannerStore.getState().applyWindowsDiff({ hasChanges: true, added: [main], removed: [], updated: [] })
    expect(useWindowStore.getState().windows).toEqual([])
  })

  it('keeps trusted live windows on errors and unready snapshots but accepts a real empty result', async () => {
    const { result, push, diff } = windowRuntime(Promise.resolve(withWindows([main])))
    await act(async () => { await Promise.resolve(); await result.current.loadInitialWindows() })
    const rows = result.current.windows
    push(withWindows([], 2, 'E_TIMEOUT'))
    expect(result.current.windows).toBe(rows)
    push(withWindows([], 0))
    expect(result.current.windows).toBe(rows)
    diff([])
    expect(result.current.windows).toBe(rows)
    push(withWindows([], 3))
    expect(result.current.windows).toEqual([])
    expect(result.current.refreshState.retryable).toBe(false)
  })

  it('keeps the real resident window cards live across a hidden open and a visible close', async () => {
    const { diff, push, scanner, scan } = windowRuntime(Promise.resolve(withWindows([main])))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    const panel = (active: boolean) => <ToastProvider><WindowView active={active} /></ToastProvider>
    const view = render(panel(false))
    const mainCard = await screen.findByTestId('window-card-42')
    diff([popout])
    const added = screen.getByTestId('window-card-43')
    push(withWindows([main])) // A different scanner pushed the old window baseline again.
    view.rerender(panel(true))
    expect(screen.getByTestId('window-card-43')).toBe(added)
    diff([], [popout])
    expect(screen.queryByTestId('window-card-43')).not.toBeInTheDocument()
    expect(screen.getByTestId('window-card-42')).toBe(mainCard)
    expect(scanner.onWindowsDiff).toHaveBeenCalledTimes(1)
    expect(scan).not.toHaveBeenCalled()
  })

  it('does not let late startup pulls replace a newer live window or start a fallback scan', async () => {
    let settle: (value: ScannerCacheSnapshot) => void = () => undefined
    const pull = new Promise<ScannerCacheSnapshot>(resolve => { settle = resolve })
    const { result, diff, scan } = windowRuntime(pull)
    const hydration = result.current.loadInitialWindows()
    diff([popout])
    await act(async () => { settle(withWindows([main])); await hydration })
    expect(result.current.windows).toEqual([popout])
    expect(useScannerStore.getState().windows).toEqual([popout])
    expect(scan).not.toHaveBeenCalled()
  })

  it('retains explicitly requested system rows while a newer live generation wins over a manual scan', async () => {
    const system = { ...main, hwnd: 99, isSystemWindow: true }
    const replacement = { ...main, ownerProcessStartedAt: 2000, windowLeaseId: 3 }
    const { result, scan, push, diff } = windowRuntime(Promise.resolve(withWindows([main])))
    await act(async () => { await Promise.resolve(); await result.current.loadInitialWindows() })
    let settle: (result: ServiceResult<WindowInfo[]>) => void = () => undefined
    scan.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
    let pending: Promise<WindowInfo[]> = Promise.resolve([])
    act(() => { pending = result.current.scan(true) })
    push(withWindows([replacement], 2))
    await act(async () => { settle({ success: true, data: [main, system] }); await pending })
    expect(result.current.windows).toEqual([replacement, system])
    expect(result.current.isScanning).toBe(false)
    diff([popout])
    expect(result.current.windows).toEqual([replacement, popout, system])
    await act(async () => { await result.current.loadInitialWindows() })
    expect(result.current.windows).toEqual([replacement, popout, system])
    diff([{ ...popout, hwnd: 99, windowLeaseId: 4 }])
    expect(result.current.windows.filter(row => row.hwnd === 99)).toEqual([expect.objectContaining({ windowLeaseId: 4 })])
    scan.mockResolvedValueOnce({ success: true, data: [replacement] })
    await act(async () => { await result.current.scan(false) })
    expect(result.current.windows).toEqual([replacement])
    expect(scan.mock.calls).toEqual([[true], [false]])
  })

  it('ignores an older window batch after a successful empty manual inventory and accepts the next diff', async () => {
    const { result, scan, diff, push, scanner } = windowRuntime(Promise.resolve(inventory([], 1)))
    await act(async () => { await Promise.resolve() })
    scan.mockResolvedValueOnce({ success: true, data: [], windowRevision: 3 })
    await act(async () => { await result.current.scan(false) })
    diff([main], [], [], 2)
    expect.soft(result.current.windows).toEqual([])
    push(inventory([main], 2, 8000))
    expect.soft(result.current.windows).toEqual([])
    diff([], [main], [], 3)
    diff([popout], [], [], 4)
    expect(result.current.windows).toEqual([popout])
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(1)
  })

  it('keeps manual rows across an unrelated full snapshot and hides system rows even with an unchanged scan', async () => {
    const { result, scan, diff, push } = windowRuntime(Promise.resolve(inventory([], 1)))
    const system = { ...main, hwnd: 99, isSystemWindow: true }
    await act(async () => { await Promise.resolve() })
    diff([main], [], [], 2)
    scan.mockResolvedValueOnce({ success: true, data: [main, popout, system], windowRevision: 3 })
    await act(async () => { await result.current.scan(true) })
    push(inventory([main], 2, 200))
    expect.soft(result.current.windows).toEqual([main, popout, system])
    expect.soft(useScannerStore.getState().windows).toEqual([main, popout])
    scan.mockResolvedValueOnce({ success: true, data: [main, popout], windowRevision: 4 })
    await act(async () => { await result.current.scan(false) })
    diff([], [], [], 4)
    diff([], [main], [], 5)
    expect(result.current.windows).toEqual([popout])
    push(inventory([main], 9, 1))
    expect(result.current.windows).toEqual([main])
  })

  it('honors the later window scan regardless of which IPC reply completes first', async () => {
    const { result, scan, push } = windowRuntime(Promise.resolve(inventory([], 1)))
    await act(async () => { await Promise.resolve() })
    let settle!: (result: WindowScanResult) => void
    let pending!: Promise<WindowInfo[]>
    for (const manualRevision of [3, 4]) {
      scan.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
      act(() => { pending = result.current.scan(false) })
      push(inventory([main], manualRevision === 3 ? 2 : 5, manualRevision))
      await act(async () => { settle({ success: true, data: [popout], windowRevision: manualRevision }); await pending })
      expect.soft(result.current.windows).toEqual(manualRevision === 3 ? [popout] : [main])
    }
  })

  it('recovers a window revision gap from one complete cache snapshot, never a partial patch', async () => {
    const { result, diff, scanner, scan } = windowRuntime(Promise.resolve(inventory([main], 1)))
    await act(async () => { await Promise.resolve() })
    scanner.getSnapshot.mockResolvedValueOnce(inventory([popout], 5))
    diff([popout], [], [], 4)
    expect.soft(result.current.windows).toEqual([main])
    await act(async () => { await Promise.resolve() })
    expect(result.current.windows).toEqual([popout])
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(2)
    expect(scan).not.toHaveBeenCalled()
  })

  it.each(['removed', 'replacement', 'system'] as const)('projects a newer secondary inventory before its error (%s)', async change => {
    const { result, scan, push, diff } = windowRuntime(Promise.resolve(inventory([main], 1)))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    const target = getWindowExactTargetLease(main)!
    const resolveTarget = vi.fn(async ({ requestId }: { requestId: string }) => ({
      requestId, observedAt: 1, status: 'resolved', target, retryable: false
    }))
    Object.assign(window.devhub.windowManager, { resolveTarget })
    const system = { ...main, hwnd: 99, isSystemWindow: true }
    if (change === 'system') {
      scan.mockResolvedValueOnce({ success: true, data: [main, system], windowRevision: 2 })
      await act(async () => { await result.current.scan(true) })
    }
    act(() => result.current.selectWindow(main.hwnd))
    render(<ToastProvider><WindowView initialTarget={{ kind: 'hwnd', value: String(main.hwnd), targetIdentity: target }} /></ToastProvider>)
    const status = screen.getByTestId('window-detail-resolution-status')
    await waitFor(() => expect(status).toHaveAttribute('data-resolution-status', 'resolved'))
    const revision = change === 'system' ? 3 : 2
    const rows = change === 'replacement' ? [{ ...main, title: 'B', windowLeaseId: 3 }] : []
    push(inventory(rows, revision, 2, 'E_TIMEOUT'))
    diff([main], [], [], revision)
    expect.soft(result.current.windows).toEqual(change === 'system' ? [system] : rows)
    expect.soft(result.current.refreshState).toMatchObject({ stale: change !== 'removed', code: 'E_TIMEOUT' })
    expect.soft(status).toHaveAttribute('data-resolution-status', change === 'replacement' ? 'pid-reused' : 'window-missing')
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(main.title)
    expect(screen.getByTestId('window-detail-independent-window')).toBeDisabled()
    expect(resolveTarget).toHaveBeenCalledTimes(1)
  })

  it.each(['owner-exited', 'pid-reused', 'process-generation'] as const)('blocks a terminal window still present in the inventory (%s)', async reason => {
    const { result } = windowRuntime(Promise.resolve(inventory([main], 1)))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    const target = getWindowExactTargetLease(main)!
    const resolveTarget = vi.fn(async ({ requestId }: { requestId: string }) => ({
      requestId, observedAt: 1, retryable: false,
      ...(reason === 'process-generation' ? { status: 'resolved', target } : { status: reason, target: null })
    }))
    Object.assign(window.devhub.windowManager, { resolveTarget })
    act(() => result.current.selectWindow(main.hwnd))
    render(<ToastProvider><WindowView /></ToastProvider>)
    const status = screen.getByTestId('window-detail-resolution-status')
    if (reason === 'process-generation') {
      await waitFor(() => expect(status).toHaveAttribute('data-resolution-status', 'resolved'))
      act(() => useScannerStore.setState({ processes: [{ pid: main.pid, startTimeReal: 2_000 } as never] }))
    }
    await waitFor(() => expect(status).toHaveAttribute('data-resolution-status', reason === 'owner-exited' ? reason : 'pid-reused'))
    expect(result.current.windows).toEqual([main])
    expect.soft(getLiveWindowSelection(useWindowStore.getState())).toBeNull()
    expect.soft(screen.getByTestId('window-module-tour-action-identity')).toBeDisabled()
    expect(screen.getByTestId('window-detail-independent-window')).toBeDisabled()
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(main.title)
  })

  it('shows only the committed system filter after failed toggles and later ordinary diffs', async () => {
    const { scan, diff } = windowRuntime(Promise.resolve(inventory([main], 1)))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    const system = { ...main, hwnd: 99, isSystemWindow: true }
    scan.mockResolvedValueOnce({ success: false, error: 'E_TIMEOUT' })
      .mockResolvedValueOnce({ success: true, data: [main, system], windowRevision: 3 })
      .mockResolvedValueOnce({ success: false, error: 'E_TIMEOUT' })
    render(<ToastProvider><WindowView /></ToastProvider>)
    const button = screen.getByTitle('显示系统窗口')
    await act(async () => { fireEvent.click(button) })
    diff([popout], [], [], 2)
    expect.soft(button).toHaveAttribute('title', '显示系统窗口')
    expect(screen.queryByTestId('window-card-99')).not.toBeInTheDocument()
    await act(async () => { fireEvent.click(button) })
    expect.soft(button).toHaveAttribute('title', '隐藏系统窗口')
    await act(async () => { fireEvent.click(button) })
    diff([popout], [], [], 4)
    expect(button).toHaveAttribute('title', '隐藏系统窗口')
    expect(screen.getByTestId('window-card-99')).toBeInTheDocument()
    expect(scan.mock.calls).toEqual([[true], [true], [false]])
  })

  it('coalesces the highest gap target and retries a null pull once', async () => {
    const { scanner, result, diff } = windowRuntime(Promise.resolve(inventory([main], 1)))
    await act(async () => { await Promise.resolve() })
    scanner.getSnapshot.mockResolvedValueOnce(null).mockResolvedValueOnce(inventory([popout], 8))
    await act(async () => { diff([], [main], [], 8); diff([], [main], [], 6) })
    expect(result.current.windows).toEqual([popout])
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(3)
    expect(result.current.refreshState.retryable).toBe(false)
  })

  it.each(['null', 'rejected', 'behind'] as const)('marks a missed gap retry stale without polling (%s)', async outcome => {
    const { scanner, result, diff, push } = windowRuntime(Promise.resolve(inventory([main], 1)))
    await act(async () => { await Promise.resolve() })
    if (outcome === 'rejected') scanner.getSnapshot.mockRejectedValue(new Error('unavailable'))
    else scanner.getSnapshot.mockResolvedValue(outcome === 'null' ? null : inventory([main], 3))
    await act(async () => { diff([], [main], [], 7) })
    expect.soft(scanner.getSnapshot).toHaveBeenCalledTimes(3)
    expect(result.current.windows).toEqual([main])
    expect(result.current.refreshState).toMatchObject({ stale: true, retryable: true })
    push(inventory([], 7))
    expect(result.current.windows).toEqual([])
    expect(result.current.refreshState.retryable).toBe(false)
  })

  it('skips a gap retry when a concurrent full inventory already caught up', async () => {
    const { scanner, result, diff, push } = windowRuntime(Promise.resolve(inventory([main], 1)))
    await act(async () => { await Promise.resolve() })
    scanner.getSnapshot.mockResolvedValueOnce(null)
    await act(async () => { diff([], [main], [], 7); push(inventory([], 8)) })
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(2)
    expect(result.current.windows).toEqual([])
    expect(result.current.refreshState.retryable).toBe(false)
  })

  it('keeps the last successful rows when a newer scanner error races the manual reply', async () => {
    const { result, scan, push, diff } = windowRuntime(Promise.resolve(inventory([main], 1)))
    await act(async () => { await Promise.resolve() })
    let settle!: (result: WindowScanResult) => void
    scan.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
    let pending!: Promise<WindowInfo[]>
    act(() => { pending = result.current.scan(false) })
    push(inventory([popout], 3))
    push(inventory([], 3, 1, 'E_TIMEOUT'))
    await act(async () => { settle({ success: true, data: [main], windowRevision: 2 }); await pending })
    expect.soft(result.current.windows).toEqual([popout])
    expect.soft(result.current.refreshState).toMatchObject({ stale: true, pending: false, retryable: true, code: 'E_TIMEOUT' })
    diff([], [], [], 4)
    expect(result.current.windows).toEqual([popout])
    expect(result.current.refreshState.retryable).toBe(false)
  })

  it('waits for the initial window pull without masking an already confirmed empty inventory', async () => {
    let settle!: (value: ScannerCacheSnapshot) => void
    const { scan, push } = windowRuntime(new Promise(resolve => { settle = resolve }))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    render(<ToastProvider><WindowView /></ToastProvider>)
    expect.soft(screen.queryByText('未找到窗口')).not.toBeInTheDocument()
    expect.soft(screen.queryByRole('status')).toHaveTextContent(/加载/)
    push(inventory([], 2))
    expect(screen.getByText('未找到窗口')).toBeInTheDocument()
    await act(async () => { settle(inventory([main], 1)) })
    expect(screen.getByText('未找到窗口')).toBeInTheDocument()
    expect(scan).not.toHaveBeenCalled()
  })

  it('distinguishes a first window failure, a failed refresh with retained rows, and a recovered empty list', async () => {
    const { scan, push } = windowRuntime(Promise.resolve(withWindows([], 0, 'E_TIMEOUT')))
    const { WindowView } = await import('../components/monitor/WindowView')
    const { ToastProvider } = await import('../components/ui/Toast')
    scan.mockResolvedValue({ success: false, error: 'E_TIMEOUT' })
    render(<ToastProvider><WindowView /></ToastProvider>)
    await act(async () => { await Promise.resolve() })
    expect.soft(screen.queryByText('未找到窗口')).not.toBeInTheDocument()
    expect.soft(screen.queryByRole('status')).toHaveTextContent('E_TIMEOUT')
    push(inventory([main], 1))
    const card = screen.getByTestId('window-card-42')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    push(inventory([main], 1, 1, 'E_NOT_READY'))
    expect(screen.getByTestId('window-card-42')).toBe(card)
    expect.soft(screen.queryByRole('status')).toHaveTextContent('E_NOT_READY')
    expect.soft(screen.getByTestId('window-monitor-root')).toHaveAttribute('data-window-refresh-stale', 'true')
    push(inventory([], 2))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByText('未找到窗口')).toBeInTheDocument()
  })

  it('hydrates a renderer from the real scanner snapshot and releases every diff listener', async () => {
    const unsubscribers = Array.from({ length: 6 }, () => vi.fn())
    const scanner = {
      subscribe: vi.fn(),
      getSnapshot: vi.fn(async () => snapshot),
      onProcessesDiff: vi.fn(() => unsubscribers[0]),
      onPortsDiff: vi.fn(() => unsubscribers[1]),
      onWindowsDiff: vi.fn(() => unsubscribers[2]),
      onAiTasksDiff: vi.fn(() => unsubscribers[3]),
      onSummaryUpdate: vi.fn(() => unsubscribers[4]),
      onSnapshotPush: vi.fn(() => unsubscribers[5])
    }
    Object.defineProperty(window, 'devhub', { configurable: true, value: { scanner } })

    const { result, unmount } = renderHook(() => useScannerRuntime())

    await waitFor(() => expect(result.current).toBe('ready'))
    expect(scanner.subscribe).toHaveBeenCalledTimes(1)
    expect(scanner.getSnapshot).toHaveBeenCalledTimes(1)
    expect(useScannerStore.getState().summary.processCount).toBe(7)

    unmount()
    for (const unsubscribe of unsubscribers) expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('keeps newer renderer state when a stale pull snapshot is rejected', async () => {
    const scanner = {
      subscribe: vi.fn(),
      getSnapshot: vi.fn(async () => null),
      onProcessesDiff: vi.fn(() => vi.fn()),
      onPortsDiff: vi.fn(() => vi.fn()),
      onWindowsDiff: vi.fn(() => vi.fn()),
      onAiTasksDiff: vi.fn(() => vi.fn()),
      onSummaryUpdate: vi.fn(() => vi.fn()),
      onSnapshotPush: vi.fn(() => vi.fn())
    }
    Object.defineProperty(window, 'devhub', { configurable: true, value: { scanner } })
    act(() => {
      useScannerStore.setState({
        windows: [{
          hwnd: 42,
          pid: 7,
          title: 'current',
          processName: 'app.exe',
          className: 'App',
          rect: { x: 0, y: 0, width: 800, height: 600 },
          isVisible: true,
          isMinimized: false,
          isSystemWindow: false
        }],
        initStatus: 'partial'
      })
    })

    const { result } = renderHook(() => useScannerRuntime())
    await act(async () => { await Promise.resolve() })

    expect(result.current).toBe('partial')
    expect(useScannerStore.getState().windows[0]?.title).toBe('current')
  })
})
