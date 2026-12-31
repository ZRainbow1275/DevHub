import { lazy, Suspense } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { AITask, WindowInfo } from '@shared/types-extended'
import { WINDOW_OPERATION_CATALOG } from '@shared/window-operations-catalog'
import type { WindowExactOperationRequest, WindowTargetResolutionResult } from '@shared/schemas/r8-runtime'
import { ToastProvider } from '../ui/Toast'
import { WindowView } from './WindowView'
import i18n from '../../i18n'
import { __resetPanelPopoutListStoreForTests } from '../../stores/panelPopoutListStore'
import { useScannerStore } from '../../stores/scannerStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { createDefaultDrawerStateMap } from '../drawer/drawer-model'

const useWindowsMock = vi.hoisted(() => vi.fn())
const useAITasksMock = vi.hoisted(() => vi.fn())
const useAliasStoreMock = vi.hoisted(() => vi.fn())
const resolveExactWindowTargetMock = vi.hoisted(() => vi.fn())

vi.mock('../../hooks/useWindows', () => ({
  resolveExactWindowTarget: resolveExactWindowTargetMock,
  useWindows: useWindowsMock
}))

vi.mock('../../hooks/useAITasks', () => ({
  useAITasks: useAITasksMock
}))

vi.mock('../../stores/aliasStore', () => ({
  useAliasStore: useAliasStoreMock
}))

vi.mock('../../stores/portStore', () => {
  const state = {
    ports: [],
    popouts: [],
    setPopouts: vi.fn(),
    resetPopoutSlice: vi.fn()
  }
  return {
    usePortStore: Object.assign(
      (selector: (current: typeof state) => unknown) => selector(state),
      { getState: () => state }
    )
  }
})

vi.mock('./attached/AttachedGraphView', () => ({
  AttachedGraphView: ({ scope }: { scope: { kind: string; targetId: string | number } }) => (
    <div data-testid="attached-graph-view" data-root-kind={scope.kind} data-root-id={String(scope.targetId)} />
  )
}))

vi.mock('./attached/AttachedFlowView', () => ({
  AttachedFlowView: ({ scope }: { scope: { kind: string; targetId: string | number } }) => (
    <div data-testid="attached-flow-view" data-root-kind={scope.kind} data-root-id={String(scope.targetId)} />
  )
}))

const selectedWindow: WindowInfo = {
  hwnd: 9001,
  title: 'DevHub',
  processName: 'devhub.exe',
  pid: 1234,
  ownerProcessStartedAt: 1_000,
  fingerprintHash: 'trusted-fingerprint',
  windowLeaseId: 7,
  className: 'Chrome_WidgetWin_1',
  rect: { x: 0, y: 0, width: 1024, height: 768 },
  isVisible: true,
  isMinimized: false,
  isSystemWindow: false
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

function configureHooks(windowRows: WindowInfo[] = [selectedWindow], options: {
  sendKeysResult?: boolean
  topmostHwnds?: number[]
  selectedHwnd?: number | null
  selectedWindowSnapshot?: WindowInfo | null
  selectionRevision?: number
  resolvedProcessStartedAt?: number
} = {}) {
  const selectWindow = vi.fn()
  const focusWindow = vi.fn().mockResolvedValue(true)
  const setWindowTopmost = vi.fn().mockResolvedValue(true)
  const sendKeysToWindow = vi.fn().mockResolvedValue(options.sendKeysResult ?? true)
  const closeWindow = vi.fn().mockResolvedValue(true)
  const moveWindow = vi.fn().mockResolvedValue(true)
  const minimizeWindow = vi.fn().mockResolvedValue(true)
  const maximizeWindow = vi.fn().mockResolvedValue(true)
  const setWindowOpacity = vi.fn().mockResolvedValue(true)
  const scan = vi.fn().mockResolvedValue(windowRows)
  const loadInitialWindows = vi.fn().mockResolvedValue(windowRows)
  const fetchGroups = vi.fn().mockResolvedValue([])
  const fetchLayouts = vi.fn().mockResolvedValue([])
  const getFavoriteWindows = vi.fn().mockResolvedValue([])
  const listTopmostWindows = vi.fn().mockResolvedValue(new Map(
    (options.topmostHwnds ?? []).flatMap(hwnd => {
      const windowInfo = windowRows.find(candidate => candidate.hwnd === hwnd)
      return windowInfo?.windowLeaseId ? [[hwnd, windowInfo.windowLeaseId] as const] : []
    })
  ))
  const fetchAliases = vi.fn().mockResolvedValue(undefined)
  const executeExactWindowOperation = vi.fn(async (request: WindowExactOperationRequest) => ({
    success: request.operation === 'send-safe-keys' ? options.sendKeysResult ?? true : true
  }))
  const resolvedProcessStartedAt = options.resolvedProcessStartedAt ?? 1_000
  resolveExactWindowTargetMock.mockReset()
  resolveExactWindowTargetMock.mockImplementation(async (
    windowInfo: WindowInfo,
    expectedTarget?: {
      hwnd: number
      ownerPid: number
      ownerProcessStartedAt: number
      fingerprintHash: string
      windowLeaseId: number
    } | null
  ) => {
    if (
      !Number.isSafeInteger(windowInfo.ownerProcessStartedAt)
      || Number(windowInfo.ownerProcessStartedAt) <= 0
      || !windowInfo.fingerprintHash
      || !Number.isSafeInteger(windowInfo.windowLeaseId)
      || Number(windowInfo.windowLeaseId) <= 0
      || resolvedProcessStartedAt !== windowInfo.ownerProcessStartedAt
    ) return null
    const target = {
      kind: 'window' as const,
      hwnd: windowInfo.hwnd,
      ownerPid: windowInfo.pid,
      ownerProcessStartedAt: windowInfo.ownerProcessStartedAt,
      fingerprintHash: windowInfo.fingerprintHash,
      windowLeaseId: windowInfo.windowLeaseId
    }
    return expectedTarget && (
      target.hwnd !== expectedTarget.hwnd
      || target.ownerPid !== expectedTarget.ownerPid
      || target.ownerProcessStartedAt !== expectedTarget.ownerProcessStartedAt
      || target.fingerprintHash !== expectedTarget.fingerprintHash
      || target.windowLeaseId !== expectedTarget.windowLeaseId
    ) ? null : target
  })
  const resolveWindowTarget = vi.fn(async (
    windowInfo: WindowInfo,
    expectedTarget?: { ownerProcessStartedAt?: number }
  ): Promise<WindowTargetResolutionResult> => expectedTarget?.ownerProcessStartedAt !== undefined
    && expectedTarget.ownerProcessStartedAt !== resolvedProcessStartedAt
      ? {
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'pid-reused' as const,
          target: null,
          retryable: false
        }
      : {
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'resolved' as const,
          target: {
            kind: 'window' as const,
            hwnd: windowInfo.hwnd,
            ownerPid: windowInfo.pid,
            ownerProcessStartedAt: resolvedProcessStartedAt,
            fingerprintHash: windowInfo.fingerprintHash ?? 'trusted-fingerprint',
            windowLeaseId: windowInfo.windowLeaseId ?? 7
          },
          retryable: false
        })
  const hookValue = {
    windows: windowRows,
    groups: [],
    layouts: [],
    isScanning: false,
    refreshState: { revision: 0, pending: false, stale: false, retryable: false },
    selectedHwnd: Object.prototype.hasOwnProperty.call(options, 'selectedHwnd')
      ? options.selectedHwnd ?? null
      : windowRows[0]?.hwnd ?? null,
    selectedWindowSnapshot: Object.prototype.hasOwnProperty.call(options, 'selectedWindowSnapshot')
      ? options.selectedWindowSnapshot ?? null
      : windowRows[0] ?? null,
    selectionRevision: options.selectionRevision ?? 1,
    rejectWindow: vi.fn(),
    selectedGroupId: null,
    scan,
    resolveWindowTarget,
    executeExactWindowOperation,
    loadInitialWindows,
    focusWindow,
    focusGroup: vi.fn().mockResolvedValue(true),
    createGroup: vi.fn().mockResolvedValue(null),
    fetchGroups,
    removeGroup: vi.fn().mockResolvedValue(true),
    renameGroup: vi.fn().mockResolvedValue(true),
    minimizeGroup: vi.fn().mockResolvedValue(true),
    closeGroup: vi.fn().mockResolvedValue(true),
    saveLayout: vi.fn().mockResolvedValue(null),
    saveSnapshot: vi.fn().mockResolvedValue(null),
    restoreLayout: vi.fn().mockResolvedValue(true),
    fetchLayouts,
    removeLayout: vi.fn().mockResolvedValue(true),
    restorePreviousLayout: vi.fn().mockResolvedValue(true),
    screenshotWindow: vi.fn().mockResolvedValue({ success: true }),
    toggleFavoriteWindow: vi.fn().mockResolvedValue({ success: true }),
    getFavoriteWindows,
    openWorkingDir: vi.fn().mockResolvedValue({ success: true }),
    selectWindow,
    selectGroup: vi.fn(),
    moveWindow,
    minimizeWindow,
    maximizeWindow,
    restoreWindow: vi.fn().mockResolvedValue(true),
    closeWindow,
    setWindowTopmost,
    listTopmostWindows,
    setWindowOpacity,
    setWindowTitle: vi.fn().mockResolvedValue(true),
    sendKeysToWindow,
    tileWindows: vi.fn().mockResolvedValue({ ok: true }),
    cascadeWindows: vi.fn().mockResolvedValue({ ok: true }),
    stackWindows: vi.fn().mockResolvedValue({ ok: true })
  }
  useWindowsMock.mockReturnValue(hookValue)

  useAITasksMock.mockReturnValue({
    activeTasks: []
  })

  const renameAndApply = vi.fn().mockResolvedValue({ success: true, titleApplied: false })
  useAliasStoreMock.mockReturnValue({
    aliases: [],
    fetchAliases,
    renameAndApply
  })

  return {
    selectWindow,
    resolveWindowTarget,
    resolveExactWindowTarget: resolveExactWindowTargetMock,
    executeExactWindowOperation,
    focusWindow,
    setWindowTopmost,
    sendKeysToWindow,
    closeWindow,
    moveWindow,
    minimizeWindow,
    maximizeWindow,
    setWindowOpacity,
    scan,
    loadInitialWindows,
    fetchGroups,
    fetchLayouts,
    getFavoriteWindows,
    listTopmostWindows,
    fetchAliases,
    renameAndApply,
    hookValue,
  }
}

function setElementRect(element: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      toJSON: () => ({})
    })
  })
}

function renderWindowView(props: NonNullable<Parameters<typeof WindowView>[0]> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ToastProvider>
        <WindowView {...props} />
      </ToastProvider>
    </I18nextProvider>
  )
}

async function waitForResolvedWindowDetail() {
  await waitFor(() => expect(screen.getByTestId('window-relationship-panel')).toHaveAttribute(
    'data-window-exact-target-state',
    'resolved'
  ))
}

describe('WindowView attached topology header button', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    configureHooks()
    __resetPanelPopoutListStoreForTests()
    useScannerStore.setState({ processes: [] })
    useDrawerStore.setState({ states: createDefaultDrawerStateMap() })
    window.sessionStorage.clear()
    window.localStorage.clear()
  })

  it('hydrates the startup scanner snapshot instead of rescanning on every mount', async () => {
    const { loadInitialWindows, scan } = configureHooks()

    renderWindowView()
    await act(async () => {
      await Promise.resolve()
    })

    expect(loadInitialWindows).toHaveBeenCalledTimes(1)
    expect(scan).not.toHaveBeenCalled()
  })

  it('keeps the whole monitor scanner surface with four view modes, three tabs, and batch capabilities', () => {
    configureHooks([selectedWindow], { selectedHwnd: null })
    renderWindowView()

    const monitor = screen.getByTestId('window-monitor-root')
    expect(monitor).toHaveAttribute(
      'data-window-monitor-capabilities',
      'cards,list,process,wall,groups,layouts,batch,scanner-live'
    )
    expect(monitor.querySelectorAll('[data-view-mode]')).toHaveLength(4)
    expect(monitor.querySelectorAll('[data-window-tab]')).toHaveLength(3)
    const refreshButton = within(screen.getByTestId('window-view-header')).getByTitle('刷新')
    expect(refreshButton).toHaveClass(
      'btn-icon',
      'border',
      'border-surface-700',
      'hover:bg-surface-700',
      'hover:border-surface-600'
    )
    expect(refreshButton.querySelector('svg')).toHaveAttribute('width', '18')
  })

  it('exposes a typed stale refresh failure without replacing the trusted window rows', () => {
    const { hookValue } = configureHooks([selectedWindow], { selectedHwnd: null })
    useWindowsMock.mockReturnValue({
      ...hookValue,
      refreshState: {
        revision: 7,
        pending: false,
        stale: true,
        retryable: true,
        code: 'E_TIMEOUT',
        reason: 'E_TIMEOUT: provider did not respond'
      }
    })

    renderWindowView()

    const monitor = screen.getByTestId('window-monitor-root')
    expect(monitor).toHaveAttribute('data-window-refresh-revision', '7')
    expect(monitor).toHaveAttribute('data-window-refresh-stale', 'true')
    expect(monitor).toHaveAttribute('data-window-refresh-code', 'E_TIMEOUT')
    expect(screen.getByRole('status')).toHaveTextContent('E_TIMEOUT')
    expect(screen.getByTestId(`window-card-${selectedWindow.hwnd}`)).toBeInTheDocument()
  })

  it('lets one live RIGHT detail own exact resolution without duplicating whole-monitor hydration', async () => {
    const {
      resolveWindowTarget,
      loadInitialWindows,
      fetchGroups,
      fetchLayouts,
      getFavoriteWindows,
      listTopmostWindows,
      fetchAliases,
    } = configureHooks()
    const states = createDefaultDrawerStateMap()
    useDrawerStore.setState({
      states: {
        ...states,
        right: { ...states.right, open: true, contentId: 'monitor.window-detail' }
      }
    })

    render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider>
          <WindowView />
          <WindowView detailOnly />
        </ToastProvider>
      </I18nextProvider>
    )

    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))
    expect(screen.getAllByTestId('window-detail-content')).toHaveLength(1)
    expect(loadInitialWindows).toHaveBeenCalledTimes(1)
    expect(fetchGroups).toHaveBeenCalledTimes(1)
    expect(fetchLayouts).toHaveBeenCalledTimes(1)
    expect(fetchAliases).toHaveBeenCalledTimes(1)
    expect(getFavoriteWindows).toHaveBeenCalledTimes(1)
    expect(listTopmostWindows).toHaveBeenCalledTimes(1)
  })

  it('reuses the in-flight main resolver when RIGHT opens for the same exact window', async () => {
    const pending = deferred<WindowTargetResolutionResult>()
    const { resolveWindowTarget } = configureHooks()
    resolveWindowTarget.mockImplementation(() => pending.promise)

    function WindowRightHarness() {
      const rightOpen = useDrawerStore(state => (
        state.states.right.open && state.states.right.contentId === 'monitor.window-detail'
      ))
      return (
        <>
          <WindowView />
          {rightOpen && <WindowView detailOnly />}
        </>
      )
    }

    render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowRightHarness /></ToastProvider>
      </I18nextProvider>
    )
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.window-detail' }
        }
      })
    })

    await waitFor(() => expect(screen.getAllByTestId('window-detail-content')).toHaveLength(1))
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: { kind: 'window', hwnd: selectedWindow.hwnd, ownerPid: selectedWindow.pid, ownerProcessStartedAt: 1_000, fingerprintHash: 'trusted-fingerprint', windowLeaseId: 7 },
        retryable: false
      })
      await pending.promise
    })
    await waitForResolvedWindowDetail()
  })

  it('commits one pending exact resolver flight across same-incarnation popout row refreshes', async () => {
    const pending = deferred<WindowTargetResolutionResult>()
    const { hookValue, resolveWindowTarget } = configureHooks()
    resolveWindowTarget.mockReturnValue(pending.promise)
    const props = {
      detailOnly: true,
      initialTarget: {
        kind: 'hwnd' as const,
        value: String(selectedWindow.hwnd),
        targetIdentity: {
          kind: 'window' as const,
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        }
      }
    }
    const view = renderWindowView(props)
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))

    hookValue.windows = [{
      ...selectedWindow,
      rect: { ...selectedWindow.rect, x: selectedWindow.rect.x + 1 }
    }]
    useWindowsMock.mockReturnValue(hookValue)
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView {...props} /></ToastProvider>
      </I18nextProvider>
    )

    await act(async () => {
      pending.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: props.initialTarget.targetIdentity,
        retryable: false
      })
      await pending.promise
    })
    await waitForResolvedWindowDetail()
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)
  })

  it('keeps one physical resolver flight when selection changes A to B to A', async () => {
    const siblingWindow: WindowInfo = {
      ...selectedWindow,
      hwnd: selectedWindow.hwnd + 1,
      pid: selectedWindow.pid + 1,
      title: 'Sibling window',
      processName: 'sibling.exe',
      fingerprintHash: 'sibling-fingerprint',
      windowLeaseId: 8
    }
    const pendingA = deferred<WindowTargetResolutionResult>()
    const pendingB = deferred<WindowTargetResolutionResult>()
    const { hookValue, resolveWindowTarget } = configureHooks([selectedWindow, siblingWindow], {
      selectedWindowSnapshot: selectedWindow,
      selectionRevision: 1
    })
    resolveWindowTarget.mockImplementation(windowInfo => (
      windowInfo.hwnd === selectedWindow.hwnd ? pendingA.promise : pendingB.promise
    ))

    const view = renderWindowView()
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))

    hookValue.selectedHwnd = siblingWindow.hwnd
    hookValue.selectedWindowSnapshot = siblingWindow
    hookValue.selectionRevision = 2
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView /></ToastProvider>
      </I18nextProvider>
    )
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(2))

    hookValue.selectedHwnd = selectedWindow.hwnd
    hookValue.selectedWindowSnapshot = selectedWindow
    hookValue.selectionRevision = 3
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView /></ToastProvider>
      </I18nextProvider>
    )

    await act(async () => { await Promise.resolve() })
    expect(resolveWindowTarget).toHaveBeenCalledTimes(2)
    expect(resolveWindowTarget.mock.calls.filter(([windowInfo]) => windowInfo.hwnd === selectedWindow.hwnd)).toHaveLength(1)

    await act(async () => {
      pendingA.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: { kind: 'window', hwnd: selectedWindow.hwnd, ownerPid: selectedWindow.pid, ownerProcessStartedAt: 1_000, fingerprintHash: 'trusted-fingerprint', windowLeaseId: 7 },
        retryable: false
      })
      pendingB.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: { kind: 'window', hwnd: siblingWindow.hwnd, ownerPid: siblingWindow.pid, ownerProcessStartedAt: 1_000, fingerprintHash: 'sibling-fingerprint', windowLeaseId: 8 },
        retryable: false
      })
      await Promise.all([pendingA.promise, pendingB.promise])
    })
    await waitForResolvedWindowDetail()
  })

  it('shares one not-ready snapshot and scan owner between main and detail-only hydration', async () => {
    const { loadInitialWindows, scan } = configureHooks([], { selectedHwnd: null })
    const getSnapshot = vi.fn().mockResolvedValue(null)
    loadInitialWindows.mockImplementation(async () => {
      const snapshot = await getSnapshot()
      if (snapshot) return []
      return scan(false)
    })
    useScannerStore.setState({
      windows: [],
      scannerStatus: { windows: { ready: false } } as never
    })

    render(
      <I18nextProvider i18n={i18n}>
        <ToastProvider>
          <WindowView />
          <WindowView detailOnly />
        </ToastProvider>
      </I18nextProvider>
    )

    await waitFor(() => expect(scan).toHaveBeenCalledTimes(1))
    expect(loadInitialWindows).toHaveBeenCalledTimes(1)
    expect(getSnapshot).toHaveBeenCalledTimes(1)
  })

  it('switches semantic window sections without changing scanner ownership', async () => {
    const { loadInitialWindows, scan } = configureHooks([selectedWindow], { selectedHwnd: null })
    renderWindowView()
    const owner = screen.getByTestId('window-monitor-root')
    const scroller = screen.getByTestId('window-lasso-region')
    const tabs = Array.from(owner.querySelectorAll<HTMLButtonElement>('[data-window-tab]'))

    expect(tabs).toHaveLength(3)
    expect(tabs.every(tab => tab.classList.contains('content-tab-transition'))).toBe(true)
    expect(owner).not.toHaveClass('content-switch-enter')
    expect(scroller).not.toHaveClass('content-switch-enter')

    let previousCue = screen.getByTestId('window-view-switch-cue')
    for (const tab of [...tabs.slice(1), tabs[0]]) {
      tab.focus()
      fireEvent.click(tab)
      expect(screen.getByTestId('window-monitor-root')).toBe(owner)
      expect(screen.getByTestId('window-lasso-region')).toBe(scroller)
      expect(tab).toHaveFocus()
      expect(tab).toHaveAttribute('aria-pressed', 'true')
      expect(tabs.filter(candidate => candidate.getAttribute('aria-pressed') === 'true')).toEqual([tab])
      const cue = screen.getByTestId('window-view-switch-cue')
      expect(cue).not.toBe(previousCue)
      expect(cue).toHaveAttribute('data-active-view', tab.dataset.windowTab)
      expect(cue).toHaveAttribute('aria-hidden', 'true')
      expect(cue).toHaveClass('resident-switch-cue', 'pointer-events-none')
      expect(scroller).not.toContainElement(cue)
      previousCue = cue
    }
    fireEvent.click(tabs[0])
    expect(screen.getByTestId('window-view-switch-cue')).toBe(previousCue)

    await waitFor(() => expect(loadInitialWindows).toHaveBeenCalledTimes(1))
    expect(scan).not.toHaveBeenCalled()
  })

  it('matches distinct Windows Terminal tabs by HWND even when they share one host PID', async () => {
    const sharedHostWindows = [
      { ...selectedWindow, hwnd: 9101, pid: 28004, title: 'CREATOR ONE' },
      { ...selectedWindow, hwnd: 9102, pid: 28004, title: 'CREATOR FOUR' }
    ]
    const tasks = [
      {
        id: 'codex-1',
        toolType: 'codex',
        pid: 101,
        windowHwnd: 9101,
        startTime: 1,
        status: { state: 'idle', lastActivity: 1 },
        monitorState: 'idle',
        metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: 1, idleDuration: 0 }
      },
      {
        id: 'codex-2',
        toolType: 'codex',
        pid: 102,
        windowHwnd: 9102,
        startTime: 1,
        status: { state: 'idle', lastActivity: 1 },
        monitorState: 'idle',
        metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: 1, idleDuration: 0 }
      }
    ] satisfies AITask[]
    configureHooks(sharedHostWindows)
    useAITasksMock.mockReturnValue({ activeTasks: tasks })

    renderWindowView()

    expect(await screen.findByText(/AI 工具 \(2\)/)).toBeInTheDocument()
    expect(screen.getByTestId('window-card-9101')).toBeInTheDocument()
    expect(screen.getByTestId('window-card-9102')).toBeInTheDocument()
    expect(screen.getByTestId('window-card-content-9101')).toHaveClass('ml-6')
    expect(screen.getByTestId('window-card-checkbox-9101')).toHaveClass('absolute')
  })

  it('opens the selected window in the shared right-slide detail host', async () => {
    renderWindowView()

    const relationPanel = await screen.findByTestId('window-relationship-panel')
    await waitForResolvedWindowDetail()

    expect(screen.getByRole('dialog', { name: '窗口详情' })).toBe(screen.getByTestId('window-detail-dialog'))
    expect(screen.getByTestId('window-detail-dialog')).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByTestId('window-detail-backdrop')).toBeInTheDocument()
    expect(screen.getByTestId('window-detail-resize-handle')).toBeInTheDocument()
    expect(screen.queryByTestId('window-detail-surface')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-detach-popout')).not.toBeInTheDocument()
    expect(screen.getByTestId('window-independent-window')).toHaveAttribute('data-local-presentation', 'independent')
    expect(relationPanel).toHaveAttribute('data-graph-entry', 'window-detail-panel')
    expect(relationPanel).toHaveAttribute('data-graph-kind', 'attached')
    expect(screen.queryByTestId('attached-graph-view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('attached-flow-view')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('window-detail-tab-relationships'))

    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-root-id', String(selectedWindow.hwnd))
    expect(screen.getByTestId('attached-flow-view')).toHaveAttribute('data-root-id', String(selectedWindow.hwnd))
  })

  it('unmounts the main window slide while the live RIGHT window detail owns presentation', async () => {
    renderWindowView()
    await waitForResolvedWindowDetail()
    expect(screen.getByTestId('window-detail-dialog')).toBeInTheDocument()

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.window-detail' }
        }
      })
    })

    await waitFor(() => expect(screen.queryByTestId('window-detail-dialog')).not.toBeInTheDocument())
  })

  it('composes the canonical window detail from identity, properties, operations, and topology', async () => {
    configureHooks([selectedWindow])
    renderWindowView({ detailOnly: true })

    const detail = await screen.findByTestId('window-detail-content')
    await waitForResolvedWindowDetail()

    expect(detail).toHaveAttribute(
      'data-window-detail-capabilities',
      'identity,properties,operations,attachedGraph,attachedFlow,globalTopology'
    )
    expect(within(detail).getByTestId('window-detail-field-title')).toHaveTextContent('DevHub')
    expect(within(detail).getByTestId('window-detail-field-process')).toHaveTextContent('devhub.exe')
    expect(within(detail).getByTestId('window-detail-field-pid')).toHaveTextContent('1234')
    expect(within(detail).getByTestId('window-detail-field-hwnd')).toHaveTextContent('9001')
    expect(within(detail).getByTestId('window-detail-field-class')).toHaveTextContent('Chrome_WidgetWin_1')
    expect(within(detail).getByTestId('window-detail-field-rect')).toHaveTextContent('0, 0')
    expect(within(detail).getByTestId('window-detail-field-rect')).toHaveTextContent('1024 × 768')
    expect(within(detail).getByTestId('window-detail-field-visible')).toHaveTextContent('是')
    expect(within(detail).getByTestId('window-detail-field-minimized')).toHaveTextContent('否')
    expect(within(detail).getByTestId('window-detail-field-system')).toHaveTextContent('否')
    expect(within(detail).getByTestId('window-detail-field-topmost')).toHaveTextContent('不可用')
    expect(within(detail).getAllByRole('tab')).toHaveLength(3)
    expect(within(detail).queryByTestId('window-detail-operation-panel-9001')).not.toBeInTheDocument()
    expect(within(detail).queryByTestId('attached-graph-view')).not.toBeInTheDocument()

    fireEvent.click(within(detail).getByTestId('window-detail-tab-operations'))
    expect(within(detail).getAllByTestId(/^window-detail-op-/)).toHaveLength(WINDOW_OPERATION_CATALOG.length)

    fireEvent.click(within(detail).getByTestId('window-detail-tab-relationships'))
    expect(within(detail).getByTestId('attached-graph-view')).toHaveAttribute('data-root-id', '9001')
    expect(within(detail).getByTestId('attached-flow-view')).toHaveAttribute('data-root-id', '9001')
    expect(within(detail).getByTestId('window-detail-global-topology-button')).toBeEnabled()
  })

  it('uses the same canonical detail surface for RIGHT and independent presentations without mounting the whole monitor', async () => {
    const right = renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    expect(screen.getByTestId('window-detail-content')).toHaveAttribute('data-window-detail-kind', 'canonical')
    expect(screen.getByTestId('window-detail-dialog')).toHaveAttribute('data-detail-mode', 'embedded')
    expect(screen.getByTestId('window-detail-dialog')).not.toHaveAttribute('aria-modal')
    expect(screen.queryByTestId('window-detail-backdrop')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-detail-resize-handle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-monitor-root')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBeNull()
    right.unmount()

    configureHooks([selectedWindow], { selectedHwnd: null })
    renderWindowView({
      initialTarget: {
        kind: 'hwnd',
        value: String(selectedWindow.hwnd),
        targetIdentity: {
          kind: 'window',
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        }
      }
    })
    await waitForResolvedWindowDetail()
    expect(screen.getByTestId('window-detail-content')).toHaveAttribute('data-window-detail-kind', 'canonical')
    expect(screen.getByTestId('window-detail-dialog')).toHaveAttribute('data-detail-mode', 'embedded')
    expect(screen.queryByTestId('window-detail-backdrop')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-detail-resize-handle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('window-monitor-root')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBeNull()
  })

  it('keeps basic window properties while showing a typed resolver failure and disabling native actions', async () => {
    const { resolveWindowTarget, executeExactWindowOperation, focusWindow, closeWindow } = configureHooks()
    resolveWindowTarget.mockResolvedValue({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'permission-denied',
      target: null,
      retryable: true
    })

    renderWindowView({ detailOnly: true })

    const status = await screen.findByTestId('window-detail-resolution-status')
    expect(status).toHaveTextContent(/权限/)
    expect(screen.getByTestId('window-detail-field-hwnd')).toHaveTextContent('9001')
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-close')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-kill-process')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-send-safe-keys')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-close')).toHaveAttribute('data-exact-action-state', 'unavailable')
    expect(screen.getByTestId('window-detail-op-focus')).toHaveAttribute('data-exact-action-state', 'unavailable')
    fireEvent.click(screen.getByTestId('window-detail-op-focus'))
    fireEvent.click(screen.getByTestId('window-detail-op-close'))
    expect(executeExactWindowOperation).not.toHaveBeenCalled()
    expect(focusWindow).not.toHaveBeenCalled()
    expect(closeWindow).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('window-detail-resolution-retry'))
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(2))
  })

  it('refreshes exact detail without triggering a full window inventory scan', async () => {
    const { resolveWindowTarget, scan } = configureHooks()
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    resolveWindowTarget.mockClear()
    scan.mockClear()

    fireEvent.click(screen.getByTestId('window-detail-refresh'))

    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))
    expect(scan).not.toHaveBeenCalled()
  })

  it('does not re-resolve a selected window for unrelated process snapshot publications', async () => {
    const { resolveWindowTarget } = configureHooks()
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    resolveWindowTarget.mockClear()

    await act(async () => {
      useScannerStore.setState({
        processes: [{ pid: selectedWindow.pid + 1, startTimeReal: 2_000 } as never]
      })
      await Promise.resolve()
    })
    await act(async () => {
      useScannerStore.setState({
        processes: [{ pid: selectedWindow.pid + 2, startTimeReal: 3_000 } as never]
      })
      await Promise.resolve()
    })

    expect(resolveWindowTarget).not.toHaveBeenCalled()
    expect(screen.getByTestId('window-relationship-panel')).toHaveAttribute('data-window-exact-target-state', 'resolved')
    expect(screen.getByTestId('window-detail-global-topology-button')).toBeEnabled()
  })

  it.each([undefined, 0])('keeps the confirmed window lease usable when process generation is %s', async startTimeReal => {
    const { resolveWindowTarget } = configureHooks()
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    resolveWindowTarget.mockClear()

    await act(async () => {
      useScannerStore.setState({
        processes: [{ pid: selectedWindow.pid, startTime: 9_000, startTimeReal } as never]
      })
      await Promise.resolve()
    })

    expect(resolveWindowTarget).not.toHaveBeenCalled()
    expect(screen.getByTestId('window-relationship-panel')).toHaveAttribute('data-window-exact-target-state', 'resolved')
    expect(screen.getByTestId('window-detail-global-topology-button')).toBeEnabled()
  })

  it('coalesces a second same-key detail retry while the resolver is still in flight', async () => {
    const { resolveWindowTarget } = configureHooks()
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    resolveWindowTarget.mockClear()

    const pending = deferred<WindowTargetResolutionResult>()
    resolveWindowTarget.mockImplementation(() => pending.promise)
    const refresh = screen.getByTestId('window-detail-refresh')
    fireEvent.click(refresh)
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(1))
    fireEvent.click(refresh)

    await act(async () => {
      pending.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: {
          kind: 'window',
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        },
        retryable: false
      })
      await pending.promise
    })
    await waitForResolvedWindowDetail()
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['owner PID', { pid: 4321 }],
    ['owner birth', { ownerProcessStartedAt: 2_000 }],
    ['window lease', { windowLeaseId: 8 }]
  ] as const)('locks every tour action and invalidates the resolved detail after reuse of the %s', async (_, changes) => {
    const { hookValue, selectWindow, executeExactWindowOperation, resolveExactWindowTarget } = configureHooks()
    const view = renderWindowView()
    await waitForResolvedWindowDetail()
    const replacement = { ...selectedWindow, ...changes, title: 'Replacement' }
    hookValue.windows = [{ ...selectedWindow, hwnd: 123 }, replacement]
    view.rerender(<I18nextProvider i18n={i18n}><ToastProvider><WindowView /></ToastProvider></I18nextProvider>)

    expect.soft(screen.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'pid-reused')
    for (const step of ['identity', 'operations', 'topmost']) {
      const action = screen.getByTestId(`window-module-tour-action-${step}`)
      expect.soft(action).toBeDisabled()
      await act(async () => { fireEvent.click(action) })
      if (step !== 'topmost') fireEvent.click(screen.getByTestId('window-module-tour-next'))
    }
    expect.soft(selectWindow).not.toHaveBeenCalled()
    expect.soft(resolveExactWindowTarget).not.toHaveBeenCalled()
    expect.soft(executeExactWindowOperation).not.toHaveBeenCalled()
    expect(screen.getByTestId('window-module-tour')).toHaveTextContent(/已被复用.*只读快照/)
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(selectedWindow.title)
  })

  it.each([false, true])('marks the last detail as a snapshot after the selected window disappears (direct RIGHT: %s)', async detailOnly => {
    const { hookValue, selectWindow, resolveWindowTarget } = configureHooks()
    const view = renderWindowView({ detailOnly })
    await waitForResolvedWindowDetail()
    hookValue.windows = [{ ...selectedWindow, hwnd: 9002, title: 'Other' }]
    view.rerender(
      <I18nextProvider i18n={i18n}><ToastProvider><WindowView detailOnly={detailOnly} /></ToastProvider></I18nextProvider>
    )
    const status = screen.getByTestId('window-detail-resolution-status')
    expect(status).toHaveAttribute('data-resolution-status', 'window-missing')
    expect(status).toHaveTextContent(/已关闭.*只读快照/)
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(selectedWindow.title)
    expect(screen.getByTestId('window-detail-field-visible')).not.toHaveTextContent('是')
    expect(screen.getByTestId('window-detail-independent-window')).toBeDisabled()
    if (!detailOnly) expect(screen.getByTestId('window-module-tour-action-identity')).toBeDisabled()
    expect(selectWindow).not.toHaveBeenCalled()
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)
  })

  it('keeps a resolved system window local and explains the disabled detail detach button', async () => {
    configureHooks([{ ...selectedWindow, isSystemWindow: true }])
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()
    const detach = screen.getByTestId('window-detail-independent-window')
    expect(detach).toBeDisabled()
    expect(detach).toHaveAccessibleName(/系统窗口仅/)
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeEnabled()
  })

  it('retains only the previously verified strict window as a read-only snapshot on removal or replacement', async () => {
    const { hookValue, selectWindow, executeExactWindowOperation } = configureHooks()
    const onContentReady = vi.fn()
    const props = {
      initialTarget: { kind: 'hwnd' as const, value: '9001', targetIdentity: {
        kind: 'window' as const, hwnd: 9001, ownerPid: 1234, ownerProcessStartedAt: 1_000,
        fingerprintHash: 'trusted-fingerprint', windowLeaseId: 7
      } },
      onContentReady
    }
    const view = renderWindowView(props)
    await waitForResolvedWindowDetail()
    await waitFor(() => expect(onContentReady).toHaveBeenCalled())
    onContentReady.mockClear()
    hookValue.windows = []
    const renderDetail = () => view.rerender(
      <I18nextProvider i18n={i18n}><ToastProvider><WindowView {...props} /></ToastProvider></I18nextProvider>
    )
    renderDetail()
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(selectedWindow.title)
    expect(screen.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'window-missing')
    expect(screen.getByTestId('window-detail-global-topology-button')).toBeDisabled()
    expect(screen.getByTestId('window-detail-independent-window')).toBeDisabled()
    expect(screen.getByTestId('window-detail-resolution-status')).toHaveTextContent('快照')
    expect(screen.getByTestId('window-detail-field-visible')).not.toHaveTextContent('是')
    hookValue.windows = [{ ...selectedWindow, windowLeaseId: 8, title: 'Replacement' }]
    renderDetail()
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(selectedWindow.title)
    expect(screen.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'pid-reused')
    expect(screen.getByTestId('window-detail-independent-window')).toBeDisabled()
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-jump-process')).toBeDisabled()
    expect(screen.getByTestId('window-detail-op-copy-title')).toBeEnabled()
    expect(selectWindow).not.toHaveBeenCalled()
    expect(executeExactWindowOperation).not.toHaveBeenCalled()
    expect(onContentReady).not.toHaveBeenCalled()
  })

  it('never acknowledges a stale strict snapshot for an unmatched first or changed handoff', async () => {
    const { hookValue } = configureHooks([])
    const onContentReady = vi.fn()
    const detail = (windowLeaseId: number) => (
      <ToastProvider><WindowView detailOnly initialTarget={{
        kind: 'hwnd', value: '9001', targetIdentity: {
          kind: 'window', hwnd: 9001, ownerPid: 1234, ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint', windowLeaseId
        }
      }} onContentReady={onContentReady} /></ToastProvider>
    )
    const view = render(detail(7))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('window-detail-empty')).toBeInTheDocument()
    expect(onContentReady).not.toHaveBeenCalled()
    hookValue.windows = [selectedWindow]
    view.rerender(detail(7))
    await waitForResolvedWindowDetail()
    expect(onContentReady).toHaveBeenCalled()
    onContentReady.mockClear()
    view.rerender(detail(8))
    expect(screen.getByTestId('window-detail-empty')).toBeInTheDocument()
    hookValue.windows = []
    view.rerender(detail(7))
    expect(screen.getByTestId('window-detail-empty')).toBeInTheDocument()
    expect(onContentReady).not.toHaveBeenCalled()
  })

  it('locks a selected snapshot when its paired Window lease changes before the process scanner catches up', async () => {
    const original = {
      ...selectedWindow,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef'
    } as WindowInfo
    const replacement = {
      ...original,
      title: 'Replacement',
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    } as WindowInfo
    useScannerStore.setState({
      processes: [{ pid: original.pid, startTimeReal: 1_000 } as never]
    })
    const { hookValue } = configureHooks([original], {
      selectedWindowSnapshot: original,
      selectionRevision: 1
    })
    const view = renderWindowView()
    await waitForResolvedWindowDetail()

    act(() => {
      useWindowsMock.mockReturnValue({
        ...hookValue,
        windows: [replacement],
        selectedWindowSnapshot: original,
        selectionRevision: 1
      })
    })
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView /></ToastProvider>
      </I18nextProvider>
    )

    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(original.title)
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeDisabled()
  })

  it('keeps a reused HWND generation fail-closed until the replacement is explicitly reselected', async () => {
    useScannerStore.setState({
      processes: [{ pid: selectedWindow.pid, startTimeReal: 1_000 } as never]
    })
    const { resolveWindowTarget, hookValue } = configureHooks([selectedWindow], {
      selectedWindowSnapshot: selectedWindow,
      selectionRevision: 1,
      resolvedProcessStartedAt: 1_000
    })
    const view = renderWindowView()
    await waitForResolvedWindowDetail()
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)

    const replacement = {
      ...selectedWindow,
      title: 'Replacement',
      processName: 'replacement.exe',
      pid: selectedWindow.pid,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'replacement-fingerprint',
      windowLeaseId: 8
    }
    resolveWindowTarget.mockImplementation(async (windowInfo, expectedTarget) => expectedTarget
      && expectedTarget.ownerProcessStartedAt !== windowInfo.ownerProcessStartedAt
      ? {
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'pid-reused',
          target: null,
          retryable: false
        }
      : {
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'resolved',
          target: {
            kind: 'window',
            hwnd: windowInfo.hwnd,
            ownerPid: windowInfo.pid,
            ownerProcessStartedAt: windowInfo.ownerProcessStartedAt!,
            fingerprintHash: windowInfo.fingerprintHash ?? 'trusted-fingerprint',
            windowLeaseId: windowInfo.windowLeaseId ?? 7
          },
          retryable: false
        })
    act(() => {
      useScannerStore.setState({
        processes: [{ pid: replacement.pid, startTimeReal: 2_000 } as never]
      })
      useWindowsMock.mockReturnValue({
        ...hookValue,
        windows: [replacement],
        selectedWindowSnapshot: selectedWindow,
        selectionRevision: 1
      })
    })
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView /></ToastProvider>
      </I18nextProvider>
    )

    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('window-detail-resolution-status')).toHaveAttribute(
      'data-resolution-status',
      'pid-reused'
    ))
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(selectedWindow.title)
    expect(screen.getByTestId('window-detail-field-pid')).toHaveTextContent(String(selectedWindow.pid))
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeDisabled()

    act(() => {
      useWindowsMock.mockReturnValue({
        ...hookValue,
        windows: [replacement],
        selectedWindowSnapshot: replacement,
        selectionRevision: 2
      })
    })
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ToastProvider><WindowView /></ToastProvider>
      </I18nextProvider>
    )

    await waitForResolvedWindowDetail()
    fireEvent.click(screen.getByTestId('window-detail-tab-basic'))
    expect(screen.getByTestId('window-detail-field-title')).toHaveTextContent(replacement.title)
    expect(screen.getByTestId('window-detail-field-pid')).toHaveTextContent(String(replacement.pid))
  })

  it('drops a persisted batch selection when the HWND owner generation changes', async () => {
    useScannerStore.setState({
      processes: [{ pid: selectedWindow.pid, startTimeReal: 1_000 } as never]
    })
    configureHooks([selectedWindow], {
      selectedHwnd: null,
      selectedWindowSnapshot: null
    })
    renderWindowView()

    fireEvent.click(await screen.findByTestId(`window-card-checkbox-${selectedWindow.hwnd}`))
    expect(screen.getByTestId('window-batch-action-close')).toBeInTheDocument()

    act(() => {
      useScannerStore.setState({
        processes: [{ pid: selectedWindow.pid, startTimeReal: 2_000 } as never]
      })
    })

    await waitFor(() => expect(screen.queryByTestId('window-batch-action-close')).not.toBeInTheDocument())
  })

  it('drops a persisted batch selection when its trusted owner generation disappears', async () => {
    useScannerStore.setState({
      processes: [{ pid: selectedWindow.pid, startTimeReal: 1_000 } as never]
    })
    configureHooks([selectedWindow], {
      selectedHwnd: null,
      selectedWindowSnapshot: null
    })
    renderWindowView()

    fireEvent.click(await screen.findByTestId(`window-card-checkbox-${selectedWindow.hwnd}`))
    expect(screen.getByTestId('window-batch-action-close')).toBeInTheDocument()

    act(() => {
      useScannerStore.setState({ processes: [] })
    })

    await waitFor(() => expect(screen.queryByTestId('window-batch-action-close')).not.toBeInTheDocument())
  })

  it('confirms and delegates a dangerous detail action to the exact main-process operation', async () => {
    const { resolveWindowTarget, executeExactWindowOperation, closeWindow } = configureHooks()
    renderWindowView({ detailOnly: true })
    await waitForResolvedWindowDetail()

    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    fireEvent.click(screen.getByTestId('window-detail-op-close'))
    const dialog = await screen.findByRole('dialog', { name: '确认关闭窗口' })
    expect(closeWindow).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认关闭' }))

    await waitFor(() => expect(executeExactWindowOperation).toHaveBeenCalledWith({
      target: expect.objectContaining({
        kind: 'window',
        hwnd: selectedWindow.hwnd,
        ownerPid: selectedWindow.pid,
        ownerProcessStartedAt: 1_000
      }),
      operation: 'close',
      confirmedBy: 'window-operation-confirm-dialog'
    }))
    expect(resolveWindowTarget).toHaveBeenCalledTimes(1)
    expect(closeWindow).not.toHaveBeenCalled()
  })

  it('使用 HWND、owner PID 和当前进程代际打开原有独立详情窗口', async () => {
    const openPopout = vi.fn(async () => undefined)
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, listPopouts: vi.fn(async () => []) } }
    })
    renderWindowView()

    await waitForResolvedWindowDetail()
    expect(screen.queryByTestId('window-detail-detach-popout')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('window-detail-independent-window'))

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith(
      'window-detail',
      `hwnd:${selectedWindow.hwnd}`,
      {
        kind: 'window',
        hwnd: selectedWindow.hwnd,
        ownerPid: selectedWindow.pid,
        ownerProcessStartedAt: 1_000,
        fingerprintHash: 'trusted-fingerprint',
        windowLeaseId: 7
      }
    ))
  })

  it('asks a detached detail source to close without clearing the main window selection', async () => {
    const { selectWindow } = configureHooks()
    const onRequestClose = vi.fn()
    renderWindowView({
      initialTarget: { kind: 'hwnd', value: String(selectedWindow.hwnd) },
      onRequestClose
    })

    await waitForResolvedWindowDetail()
    fireEvent.click(await screen.findByTestId('window-detail-close'))

    expect(onRequestClose).toHaveBeenCalledTimes(1)
    expect(selectWindow).not.toHaveBeenCalledWith(null)
  })

  it('shows the basic snapshot and resolves the canonical window target in main', async () => {
    const { resolveWindowTarget, selectWindow } = configureHooks([selectedWindow], { selectedHwnd: null })

    renderWindowView({
      initialTarget: {
        kind: 'hwnd',
        value: String(selectedWindow.hwnd),
        targetIdentity: {
          kind: 'window',
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        }
      }
    })

    await waitFor(() => expect(selectWindow).toHaveBeenCalledWith(selectedWindow.hwnd))
    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalledWith(
      selectedWindow,
      expect.objectContaining({
        kind: 'window',
        hwnd: selectedWindow.hwnd,
        ownerPid: selectedWindow.pid,
        ownerProcessStartedAt: 1_000
      })
    ))
  })

  it('keeps basic detail but rejects exact actions for a reused HWND generation', async () => {
    const openPopout = vi.fn(async () => undefined)
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, listPopouts: vi.fn(async () => []) } }
    })
    const { resolveWindowTarget } = configureHooks([selectedWindow], { resolvedProcessStartedAt: 2_000 })

    renderWindowView({
      initialTarget: {
        kind: 'hwnd',
        value: String(selectedWindow.hwnd),
        targetIdentity: {
          kind: 'window',
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        }
      }
    })

    await waitFor(() => expect(resolveWindowTarget).toHaveBeenCalled())
    expect(screen.getByTestId('window-relationship-panel')).toBeInTheDocument()
    expect(screen.getByTestId('window-relationship-panel')).toHaveAttribute('data-window-exact-target-state', 'unresolved')
    fireEvent.click(screen.getByTestId('window-detail-independent-window'))
    expect(openPopout).not.toHaveBeenCalled()
    expect(screen.getByTestId('window-detail-independent-window')).toHaveAttribute('aria-label', '无法安全识别目标，已保留原路径。')
  })

  it('does not accept a same-generation resolver result with a different exact fingerprint', async () => {
    const { resolveWindowTarget } = configureHooks([selectedWindow])
    resolveWindowTarget.mockResolvedValue({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: {
        kind: 'window',
        hwnd: selectedWindow.hwnd,
        ownerPid: selectedWindow.pid,
        ownerProcessStartedAt: 1_000,
        fingerprintHash: 'replacement-fingerprint',
        windowLeaseId: 7
      },
      retryable: false
    })

    renderWindowView({
      initialTarget: {
        kind: 'hwnd',
        value: String(selectedWindow.hwnd),
        targetIdentity: {
          kind: 'window',
          hwnd: selectedWindow.hwnd,
          ownerPid: selectedWindow.pid,
          ownerProcessStartedAt: 1_000,
          fingerprintHash: 'trusted-fingerprint',
          windowLeaseId: 7
        }
      }
    })

    await waitFor(() => expect(screen.getByTestId('window-detail-resolution-status')).toHaveAttribute(
      'data-resolution-status',
      'pid-reused'
    ))
    fireEvent.click(screen.getByTestId('window-detail-tab-operations'))
    expect(screen.getByTestId('window-detail-op-focus')).toBeDisabled()
  })

  it('opens the global topology with the selected window node id', async () => {
    const events: Event[] = []
    const openGlobal = (event: Event) => events.push(event)
    window.addEventListener('devhub:open-topology-global', openGlobal)

    renderWindowView()

    await waitForResolvedWindowDetail()
    fireEvent.click(await screen.findByTestId('window-detail-global-topology-button'))

    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe(`window-${selectedWindow.hwnd}`)
    expect(events).toHaveLength(1)

    window.removeEventListener('devhub:open-topology-global', openGlobal)
  })

  it('exposes a card edge graph badge that focuses the real relationship panel', async () => {
    const { selectWindow } = configureHooks()
    const scrollIntoView = vi.fn()
    document.documentElement.dataset.motionReduced = 'true'
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    })

    renderWindowView()

    const relationPanel = await screen.findByTestId('window-relationship-panel')
    await waitForResolvedWindowDetail()
    const badge = await screen.findByTestId(`window-card-graph-badge-${selectedWindow.hwnd}`)

    expect(badge).toHaveAttribute('title', '查看关系图')
    expect(badge).toHaveAttribute('data-graph-entry', 'window-card-attached-topology')
    expect(badge).toHaveAttribute('data-graph-kind', 'attached')

    fireEvent.click(badge)

    expect(selectWindow).toHaveBeenCalledWith(selectedWindow.hwnd)
    await vi.waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' })
    })
    expect(relationPanel).toHaveFocus()
    expect(relationPanel).toHaveAttribute('data-window-detail-active-tab', 'relationships')
    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-root-id', String(selectedWindow.hwnd))
    delete document.documentElement.dataset.motionReduced
  })

  it('routes card focus quick action through visible success feedback', async () => {
    const { executeExactWindowOperation, focusWindow } = configureHooks()

    renderWindowView()
    await waitForResolvedWindowDetail()

    const focusButtons = await screen.findAllByTitle('聚焦窗口')
    await act(async () => {
      fireEvent.click(focusButtons[0])
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({ operation: 'focus' }))
    expect(focusWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口已前置')).toBeInTheDocument()
  })

  it('routes a card close through shared confirmation and the exact generation-safe handler', async () => {
    const { closeWindow, executeExactWindowOperation } = configureHooks()
    renderWindowView()
    await waitForResolvedWindowDetail()

    fireEvent.click(screen.getByTestId('window-op-close'))
    expect(await screen.findByTestId('window-batch-confirm-dialog')).toHaveTextContent('确认关闭窗口')
    expect(closeWindow).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('window-batch-confirm-ok'))

    await waitFor(() => expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'close',
      confirmedBy: 'window-operation-confirm-dialog',
      target: expect.objectContaining({ hwnd: selectedWindow.hwnd, ownerPid: selectedWindow.pid })
    })))
    expect(closeWindow).not.toHaveBeenCalled()
  })

  it('routes a list kill through shared confirmation without the weak pid-only API', async () => {
    const weakKill = vi.fn().mockResolvedValue(true)
    Object.assign(window.devhub, { systemProcess: { kill: weakKill } })
    const { executeExactWindowOperation } = configureHooks()
    renderWindowView()
    await waitForResolvedWindowDetail()

    fireEvent.click(screen.getByTitle('列表视图'))
    fireEvent.click(await screen.findByTestId('window-op-kill-process'))
    expect(await screen.findByTestId('window-batch-confirm-dialog')).toHaveTextContent('确认结束进程')
    fireEvent.click(screen.getByTestId('window-batch-confirm-ok'))

    await waitFor(() => expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'kill-process',
      confirmedBy: 'window-operation-confirm-dialog',
      target: expect.objectContaining({ hwnd: selectedWindow.hwnd, ownerPid: selectedWindow.pid })
    })))
    expect(weakKill).not.toHaveBeenCalled()
  })

  it('keeps save-layout header and actions visible around one bounded preview scroller', async () => {
    renderWindowView()

    fireEvent.click(await screen.findByRole('button', { name: '保存布局' }))

    const dialog = screen.getByTestId('save-window-layout-dialog')
    const scrollBody = screen.getByTestId('save-window-layout-scroll-body')
    const close = screen.getByRole('button', { name: '关闭保存窗口布局' })
    const save = screen.getAllByRole('button', { name: '保存布局' }).at(-1)

    expect(dialog).toHaveClass('flex', 'flex-col', 'overflow-hidden', 'max-h-[calc(100vh-2rem)]')
    expect(scrollBody).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain')
    expect(screen.getByTestId('window-layout-preview-map')).toBeInTheDocument()
    expect(scrollBody.contains(close)).toBe(false)
    expect(save).toBeDefined()
    expect(scrollBody.contains(save!)).toBe(false)

    fireEvent.click(close)
    expect(screen.queryByTestId('save-window-layout-dialog')).not.toBeInTheDocument()
  })

  it('reserves the first window tour until the suspended monitor commits', async () => {
    const pending = deferred<{ default: () => null }>()
    const OtherTab = lazy(() => pending.promise)
    render(
      <ToastProvider>
        <Suspense fallback="loading tabs">
          <WindowView />
          <OtherTab />
        </Suspense>
      </ToastProvider>
    )
    expect(screen.getByText('loading tabs')).toBeInTheDocument()
    expect.soft(window.localStorage.getItem('devhub:window-module-tour:v1')).toBeNull()

    await act(async () => pending.resolve({ default: () => null }))
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBe('auto-shown')
    expect(screen.queryByTestId('window-module-tour')).toBeInTheDocument()
  })

  it('reserves the first window tour for the main window, not a detached panel', () => {
    window.history.replaceState(null, '', '/?r8PanelPopout=window')
    try {
      renderWindowView()
      expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBeNull()
      expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('preserves the window tour step and dismissal across resident tab switches', () => {
    const tab = (active: boolean) => <ToastProvider><WindowView active={active} /></ToastProvider>
    const view = render(tab(false))
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBeNull()
    expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()

    view.rerender(tab(true))
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBe('auto-shown')
    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    view.rerender(tab(false))
    expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()
    view.rerender(tab(true))
    expect(screen.getByTestId('window-module-tour')).toHaveAttribute('data-tour-step-id', 'operations')
    fireEvent.keyDown(screen.getByTestId('window-module-tour'), { key: 'Escape' })
    view.rerender(tab(false))
    view.rerender(tab(true))
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBe('dismissed')
    expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()
  })

  it('exposes a persisted three-step window module tour', async () => {
    renderWindowView()

    const tour = await screen.findByTestId('window-module-tour')
    expect(tour).toHaveAttribute('role', 'dialog')
    expect(tour).toHaveAttribute('aria-modal', 'true')
    expect(tour).toHaveClass('fixed', 'z-[90]')
    const backdrop = tour.previousElementSibling
    expect(backdrop).toHaveClass('fixed', 'inset-0', 'z-[90]', 'pointer-events-none', 'bg-black/[0.55]')
    expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    expect(tour.className).not.toContain('100vmax')
    expect(tour).toHaveAttribute('data-tour-total-steps', '3')
    expect(tour).toHaveAttribute('data-tour-step-id', 'identity')
    expect(tour).toHaveAttribute('data-tour-real-window-count', '1')
    expect(tour).toHaveTextContent('HWND 9001 / PID 1234 / devhub.exe')

    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    expect(screen.getByTestId('window-module-tour')).toHaveAttribute('data-tour-step-id', 'operations')
    expect(Number(screen.getByTestId('window-module-tour').getAttribute('data-tour-operation-count'))).toBeGreaterThan(0)

    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    expect(screen.getByTestId('window-module-tour')).toHaveAttribute('data-tour-step-id', 'topmost')

    fireEvent.click(screen.getByTestId('window-module-tour-done'))
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBe('dismissed')
    expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()
    expect(backdrop).not.toBeInTheDocument()

    expect(screen.queryByTestId('window-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('records the automatic window tour before remount without a manual reopen entry', async () => {
    const first = renderWindowView()
    expect(window.localStorage.getItem('devhub:window-module-tour:v1')).toBe('auto-shown')
    expect(await screen.findByTestId('window-module-tour')).toBeInTheDocument()

    first.unmount()
    renderWindowView()
    expect(screen.queryByTestId('window-module-tour')).not.toBeInTheDocument()

    expect(screen.queryByTestId('window-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('runs window tour actions through the selected real window paths', async () => {
    const { executeExactWindowOperation, selectWindow, setWindowTopmost } = configureHooks()
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    })

    renderWindowView()

    const relationPanel = await screen.findByTestId('window-relationship-panel')
    await waitForResolvedWindowDetail()
    fireEvent.click(screen.getByTestId('window-module-tour-action-identity'))

    expect(selectWindow).toHaveBeenCalledWith(selectedWindow.hwnd)
    await vi.waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })
    })
    expect(relationPanel).toHaveFocus()

    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    fireEvent.click(screen.getByTestId('window-module-tour-action-operations'))
    expect(screen.getByTestId(`window-operation-panel-${selectedWindow.hwnd}`)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    await act(async () => {
      fireEvent.click(screen.getByTestId('window-module-tour-action-topmost'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'toggle-always-on-top',
        target: expect.objectContaining({ hwnd: selectedWindow.hwnd }),
        topmost: true
      }))
    })
    expect(setWindowTopmost).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口已置顶')).toBeInTheDocument()
  })

  it('never bootstraps an action lease or rename from an unleased scanned row', async () => {
    const unleasedWindow: WindowInfo = {
      ...selectedWindow,
      ownerProcessStartedAt: undefined,
      fingerprintHash: undefined,
      windowLeaseId: undefined
    }
    const {
      resolveWindowTarget,
      executeExactWindowOperation,
      renameAndApply
    } = configureHooks([unleasedWindow])
    useAITasksMock.mockReturnValue({
      activeTasks: [{
        id: 'codex-unleased',
        toolType: 'codex',
        pid: unleasedWindow.pid,
        windowHwnd: unleasedWindow.hwnd,
        startTime: 1,
        status: { state: 'idle', lastActivity: 1 },
        monitorState: 'idle',
        metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: 1, idleDuration: 0 }
      } satisfies AITask]
    })

    renderWindowView()
    await screen.findByTestId(`window-card-${unleasedWindow.hwnd}`)

    fireEvent.click(screen.getByTestId('ai-alias-rename-btn'))
    fireEvent.change(screen.getByTestId('ai-alias-input'), { target: { value: 'Replacement' } })
    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-alias-confirm-btn'))
      await Promise.resolve()
    })

    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    fireEvent.click(screen.getByTestId('window-module-tour-next'))
    await act(async () => {
      fireEvent.click(screen.getByTestId('window-module-tour-action-topmost'))
      await Promise.resolve()
    })

    expect(resolveWindowTarget).not.toHaveBeenCalled()
    expect(executeExactWindowOperation).not.toHaveBeenCalled()
    expect(renameAndApply).not.toHaveBeenCalled()
  })

  it('keeps window tour actions disabled when no real windows are scanned', async () => {
    configureHooks([])

    renderWindowView()

    const action = await screen.findByTestId('window-module-tour-action-identity')
    expect(action).toBeDisabled()
    fireEvent.click(action)

    expect(screen.getByTestId('window-module-tour')).toHaveAttribute('data-tour-real-window-count', '0')
    expect(screen.getByTestId('window-module-tour-no-window')).toHaveTextContent('不创建示例窗口')
    expect(screen.queryByTestId(`window-operation-panel-${selectedWindow.hwnd}`)).not.toBeInTheDocument()
  })

  it('shows hwnd, process identity, pid, and always-on-top state on cards and list rows', async () => {
    configureHooks([selectedWindow], { topmostHwnds: [selectedWindow.hwnd] })

    renderWindowView()

    const card = await screen.findByTestId(`window-card-${selectedWindow.hwnd}`)
    expect(card).toHaveAttribute('data-window-instance-key', 'devhub.exe:1234:9001')
    expect(card).toHaveTextContent('DevHub')
    expect(card).toHaveTextContent('devhub.exe')
    expect(card).toHaveTextContent('PID: 1234')
    expect(card).toHaveTextContent('HWND: 9001')

    await vi.waitFor(() => {
      expect(screen.getByTestId(`window-card-topmost-${selectedWindow.hwnd}`)).toHaveAttribute('data-window-topmost', 'true')
    })
    expect(screen.getByTestId(`window-card-topmost-${selectedWindow.hwnd}`)).toHaveTextContent('置顶')

    fireEvent.click(document.querySelector('[data-view-mode="list"]') as HTMLElement)

    const row = await screen.findByTestId(`window-list-row-${selectedWindow.hwnd}`)
    expect(row).toHaveAttribute('data-window-instance-key', 'devhub.exe:1234:9001')
    expect(row).toHaveTextContent('devhub.exe')
    expect(row).toHaveTextContent('PID: 1234')
    expect(row).toHaveTextContent('HWND: 9001')
    expect(screen.getByTestId(`window-list-topmost-${selectedWindow.hwnd}`)).toHaveTextContent('置顶')
  })

  it('does not carry renderer topmost state across an HWND incarnation change', async () => {
    const { hookValue } = configureHooks([selectedWindow], { topmostHwnds: [selectedWindow.hwnd] })
    const view = renderWindowView()
    await waitFor(() => expect(screen.getByTestId(`window-card-topmost-${selectedWindow.hwnd}`))
      .toHaveAttribute('data-window-topmost', 'true'))

    const replacement = {
      ...selectedWindow,
      ownerProcessStartedAt: 2_000,
      windowLeaseId: 8
    }
    useWindowsMock.mockReturnValue({
      ...hookValue,
      windows: [replacement],
      selectedWindowSnapshot: replacement
    })
    await act(async () => {
      view.rerender(
        <I18nextProvider i18n={i18n}>
          <ToastProvider>
            <WindowView />
          </ToastProvider>
        </I18nextProvider>
      )
    })

    expect(screen.getByTestId(`window-card-topmost-${replacement.hwnd}`))
      .toHaveAttribute('data-window-topmost', 'false')
  })

  it('redacts sensitive values from rendered window titles', async () => {
    const sensitiveWindow: WindowInfo = {
      ...selectedWindow,
      title: 'DevHub token=tok-secret123456 api_key=sk-live123456789',
    }
    configureHooks([sensitiveWindow])

    renderWindowView()

    const card = await screen.findByTestId(`window-card-${sensitiveWindow.hwnd}`)
    expect(card).toHaveTextContent('DevHub token=[REDACTED]')
    expect(card).toHaveTextContent('api_key=[REDACTE')
    expect(card).not.toHaveTextContent('tok-secret123456')
    expect(card).not.toHaveTextContent('sk-live123456789')

    fireEvent.click(document.querySelector('[data-view-mode="list"]') as HTMLElement)

    const row = await screen.findByTestId(`window-list-row-${sensitiveWindow.hwnd}`)
    expect(row).toHaveTextContent('DevHub token=[REDACTED]')
    expect(row).toHaveTextContent('api_key=[REDACTE')
    expect(row).not.toHaveTextContent('tok-secret123456')
    expect(row).not.toHaveTextContent('sk-live123456789')
  })

  it('focuses only the current filtered windows from the command palette event', async () => {
    const otherWindow: WindowInfo = {
      ...selectedWindow,
      hwnd: 9002,
      title: 'Terminal',
      processName: 'WindowsTerminal.exe',
      pid: 2234
    }
    const { executeExactWindowOperation, focusWindow } = configureHooks([selectedWindow, otherWindow])

    renderWindowView()

    fireEvent.change(await screen.findByPlaceholderText('搜索窗口...'), { target: { value: 'DevHub' } })
    expect(await screen.findByTestId(`window-card-${selectedWindow.hwnd}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`window-card-${otherWindow.hwnd}`)).not.toBeInTheDocument()

    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:window-batch-focus-filtered'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'focus',
        target: expect.objectContaining({ hwnd: selectedWindow.hwnd })
      }))
    })
    expect(executeExactWindowOperation).not.toHaveBeenCalledWith(expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: otherWindow.hwnd })
    }))
    expect(focusWindow).not.toHaveBeenCalled()
  })

  it('selects only current filtered windows with Ctrl+A before batch focus', async () => {
    const otherWindow: WindowInfo = {
      ...selectedWindow,
      hwnd: 9002,
      title: 'Terminal',
      processName: 'WindowsTerminal.exe',
      pid: 2234
    }
    const { executeExactWindowOperation, focusWindow } = configureHooks([selectedWindow, otherWindow])

    renderWindowView()

    fireEvent.change(await screen.findByPlaceholderText('搜索窗口...'), { target: { value: 'DevHub' } })
    expect(await screen.findByTestId(`window-card-${selectedWindow.hwnd}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`window-card-${otherWindow.hwnd}`)).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ctrlKey: true })
      await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-batch-action-focus'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'focus',
        target: expect.objectContaining({ hwnd: selectedWindow.hwnd })
      }))
    })
    expect(executeExactWindowOperation).not.toHaveBeenCalledWith(expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: otherWindow.hwnd })
    }))
    expect(focusWindow).not.toHaveBeenCalled()
  })

  it('lasso-selects real rendered window cards and executes batch focus for the hit HWNDs', async () => {
    const windowRows = Array.from({ length: 3 }, (_, index): WindowInfo => ({
      ...selectedWindow,
      hwnd: 9201 + index,
      title: `DevHub ${index + 1}`,
      pid: 3201 + index
    }))
    const { executeExactWindowOperation, focusWindow } = configureHooks(windowRows)

    renderWindowView()

    setElementRect(await screen.findByTestId('window-card-9201'), { left: 20, top: 20, width: 120, height: 80 })
    setElementRect(await screen.findByTestId('window-card-9202'), { left: 160, top: 20, width: 120, height: 80 })
    setElementRect(await screen.findByTestId('window-card-9203'), { left: 320, top: 20, width: 120, height: 80 })

    const lassoRegion = await screen.findByTestId('window-lasso-region')
    await act(async () => {
      fireEvent.pointerDown(lassoRegion, { button: 0, clientX: 0, clientY: 0 })
      await Promise.resolve()
    })
    await act(async () => {
      fireEvent.pointerMove(window, { clientX: 290, clientY: 130 })
      fireEvent.pointerUp(window, { clientX: 290, clientY: 130 })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-batch-action-focus'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'focus',
        target: expect.objectContaining({ hwnd: 9201 })
      }))
      expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'focus',
        target: expect.objectContaining({ hwnd: 9202 })
      }))
    })
    expect(executeExactWindowOperation).not.toHaveBeenCalledWith(expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: 9203 })
    }))
    expect(focusWindow).not.toHaveBeenCalled()
  })

  it('retries only failed HWNDs from the last completed window batch', async () => {
    const failedWindow: WindowInfo = {
      ...selectedWindow,
      hwnd: 9002,
      title: 'Terminal',
      processName: 'WindowsTerminal.exe',
      pid: 2234
    }
    const { executeExactWindowOperation, focusWindow } = configureHooks([selectedWindow, failedWindow])
    let failedOnce = false
    executeExactWindowOperation.mockImplementation(async (request: WindowExactOperationRequest) => {
      if (request.target.hwnd === failedWindow.hwnd && request.operation === 'focus' && !failedOnce) {
        failedOnce = true
        return { success: false }
      }
      return { success: true }
    })

    renderWindowView()

    fireEvent.click(await screen.findByTestId(`window-card-checkbox-${selectedWindow.hwnd}`))
    fireEvent.click(await screen.findByTestId(`window-card-checkbox-${failedWindow.hwnd}`))

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-batch-action-focus'))
      await Promise.resolve()
    })

    expect(await screen.findByTestId(`window-batch-result-${failedWindow.hwnd}`)).toHaveTextContent('operation returned false')

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-batch-progress-retry-failed'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledTimes(3)
    })
    expect(executeExactWindowOperation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: selectedWindow.hwnd })
    }))
    expect(executeExactWindowOperation).toHaveBeenNthCalledWith(2, expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: failedWindow.hwnd })
    }))
    expect(executeExactWindowOperation).toHaveBeenNthCalledWith(3, expect.objectContaining({
      operation: 'focus',
      target: expect.objectContaining({ hwnd: failedWindow.hwnd })
    }))
    expect(focusWindow).not.toHaveBeenCalled()
  })

  it('confirms the target window before sending safe keyboard events', async () => {
    const { executeExactWindowOperation, sendKeysToWindow } = configureHooks()
    const promptSpy = vi.fn(() => 'Escape')
    const confirmSpy = vi.fn(() => true)
    Object.defineProperty(window, 'prompt', { configurable: true, value: promptSpy })
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmSpy })

    renderWindowView()
    await waitForResolvedWindowDetail()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-send-safe-keys'))
      await Promise.resolve()
    })

    expect(promptSpy).toHaveBeenCalledWith('输入要发送的安全按键（Ctrl+C、Ctrl+D、Ctrl+Z、Enter、Escape）', 'Escape')
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(await screen.findByTestId('window-batch-confirm-dialog')).toHaveTextContent('确认键盘注入')
    expect(screen.getByTestId('window-batch-confirm-dialog')).toHaveTextContent('HWND 9001 / DevHub / Escape')

    await act(async () => {
      fireEvent.click(screen.getByTestId('window-batch-confirm-ok'))
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'send-safe-keys',
      keys: 'Escape',
      confirmedBy: 'window-operation-confirm-dialog'
    }))
    expect(sendKeysToWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('将向窗口 HWND 9001 / DevHub 发送键盘事件：Escape')).toBeInTheDocument()
    expect(await screen.findByText('键盘事件已发送到窗口 HWND 9001 / DevHub：Escape')).toBeInTheDocument()
  })

  it('shows a concrete failure message when safe keyboard injection fails', async () => {
    const { executeExactWindowOperation, sendKeysToWindow } = configureHooks([selectedWindow], { sendKeysResult: false })
    const promptSpy = vi.fn(() => 'Ctrl+D')
    const confirmSpy = vi.fn(() => true)
    Object.defineProperty(window, 'prompt', { configurable: true, value: promptSpy })
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmSpy })

    renderWindowView()
    await waitForResolvedWindowDetail()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-send-safe-keys'))
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-batch-confirm-ok'))
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'send-safe-keys',
      keys: 'Ctrl+D'
    }))
    expect(sendKeysToWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('键盘事件注入失败：窗口 HWND 9001 / DevHub / Ctrl+D')).toBeInTheDocument()
  })

  it('uses the custom batch confirm dialog before closing more than five selected windows', async () => {
    const windowRows = Array.from({ length: 6 }, (_, index): WindowInfo => ({
      ...selectedWindow,
      hwnd: 9101 + index,
      title: `DevHub ${index + 1}`,
      pid: 2000 + index
    }))
    const { closeWindow, executeExactWindowOperation } = configureHooks(windowRows)
    const confirmSpy = vi.fn(() => true)
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmSpy })

    renderWindowView()

    for (const windowInfo of windowRows) {
      fireEvent.click(await screen.findByTestId(`window-card-checkbox-${windowInfo.hwnd}`))
    }

    fireEvent.click(await screen.findByTestId('window-batch-action-close'))

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(await screen.findByTestId('window-batch-confirm-dialog')).toHaveTextContent('确认批量关闭')
    expect(screen.getByTestId('window-batch-confirm-dialog')).toHaveTextContent('目标 HWND：9101, 9102, 9103, 9104, 9105, 9106')

    await act(async () => {
      fireEvent.click(screen.getByTestId('window-batch-confirm-ok'))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(executeExactWindowOperation).toHaveBeenCalledTimes(6)
    })
    expect(executeExactWindowOperation).toHaveBeenNthCalledWith(1, expect.objectContaining({
      operation: 'close',
      confirmedBy: 'window-batch-confirm-dialog',
      target: expect.objectContaining({ hwnd: 9101, ownerPid: 2000 })
    }))
    expect(executeExactWindowOperation).toHaveBeenNthCalledWith(6, expect.objectContaining({
      operation: 'close',
      confirmedBy: 'window-batch-confirm-dialog',
      target: expect.objectContaining({ hwnd: 9106, ownerPid: 2005 })
    }))
    expect(closeWindow).not.toHaveBeenCalled()
  })

  it('requires exact resolution and confirmation before closing even one selected window', async () => {
    const { closeWindow, executeExactWindowOperation, resolveWindowTarget } = configureHooks()
    renderWindowView()

    fireEvent.click(await screen.findByTestId(`window-card-checkbox-${selectedWindow.hwnd}`))
    fireEvent.click(await screen.findByTestId('window-batch-action-close'))

    expect(await screen.findByTestId('window-batch-confirm-dialog')).toHaveTextContent('确认批量关闭')
    expect(resolveWindowTarget).toHaveBeenCalled()
    expect(executeExactWindowOperation).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('window-batch-confirm-ok'))

    await waitFor(() => expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'close',
      confirmedBy: 'window-batch-confirm-dialog',
      target: expect.objectContaining({ hwnd: selectedWindow.hwnd, ownerPid: selectedWindow.pid })
    })))
    expect(closeWindow).not.toHaveBeenCalled()
  })

  it('runs move and opacity operations through real window hooks', async () => {
    const { executeExactWindowOperation, moveWindow, setWindowOpacity } = configureHooks()
    const promptSpy = vi.fn()
      .mockReturnValueOnce('10,20,800,600')
      .mockReturnValueOnce('85')
    const confirmSpy = vi.fn(() => true)
    Object.defineProperty(window, 'prompt', { configurable: true, value: promptSpy })
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirmSpy })

    renderWindowView()
    await waitForResolvedWindowDetail()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-move-resize'))
      await Promise.resolve()
    })

    expect(promptSpy).toHaveBeenCalledWith('输入窗口位置和大小：x,y,width,height', '0,0,1024,768')
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('将移动窗口 HWND 9001 / DevHub 到 x=10、y=20、宽度=800、高度=600'))
    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'move-resize',
      rect: { x: 10, y: 20, width: 800, height: 600 }
    }))
    expect(moveWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口已移动：HWND 9001 / DevHub')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-set-opacity'))
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'set-opacity',
      opacity: 85
    }))
    expect(setWindowOpacity).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口透明度已设置为 85%')).toBeInTheDocument()
  })

  it('runs minimize and maximize operations through real window hooks with visible feedback', async () => {
    const { executeExactWindowOperation, minimizeWindow, maximizeWindow } = configureHooks()

    renderWindowView()
    await waitForResolvedWindowDetail()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-minimize'))
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({ operation: 'minimize' }))
    expect(minimizeWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口已最小化')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(await screen.findByTestId('window-op-maximize'))
      await Promise.resolve()
    })

    expect(executeExactWindowOperation).toHaveBeenCalledWith(expect.objectContaining({ operation: 'maximize' }))
    expect(maximizeWindow).not.toHaveBeenCalled()
    expect(await screen.findByText('窗口已最大化')).toBeInTheDocument()
  })
})
