import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { PortInfo, ProcessInfo } from '@shared/types-extended'
import { DEFAULT_SETTINGS } from '@shared/types'
import { processLoadDeepResultSchema } from '@shared/schemas/system-monitor'
import { ToastProvider } from '../ui/Toast'
import { CloseConfirmDialog } from '../ui/CloseConfirmDialog'
import { ProcessView } from './ProcessView'
import { PortView } from './PortView'
import i18n from '../../i18n'
import { useDrawerStore } from '../../stores/drawerStore'
import { useProcessStore } from '../../stores/processStore'
import { DEEP_LOAD_INTERVAL_MS, DEEP_LOAD_SETTLE_MS } from '../../hooks/useVisibleRowDeepLoad'
import { createDefaultDrawerStateMap } from '../drawer/drawer-model'
import type { ProcessShortHistoryResult } from '@shared/schemas/r8-runtime'

const useSystemProcessesMock = vi.hoisted(() => vi.fn())
const useProcessSelectionMock = vi.hoisted(() => vi.fn())
const useProcessTagRegistryMock = vi.hoisted(() => vi.fn())
const useProcessHistory24hMock = vi.hoisted(() => vi.fn())
const useProcessSettingsMock = vi.hoisted(() => vi.fn())
const usePortsMock = vi.hoisted(() => vi.fn())
const useBlocklistMock = vi.hoisted(() => vi.fn())

vi.mock('../../hooks/useSystemProcesses', () => ({
  useSystemProcesses: useSystemProcessesMock
}))

vi.mock('../../hooks/useProcessSelection', () => ({
  useProcessSelection: useProcessSelectionMock
}))

vi.mock('../../hooks/useProcessTag', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../hooks/useProcessTag')>(),
  useProcessTagRegistry: useProcessTagRegistryMock
}))

vi.mock('../../hooks/useProcessHistory', () => ({
  useProcessHistory24h: useProcessHistory24hMock
}))

vi.mock('../../hooks/useProcessSettings', () => ({
  useProcessSettings: useProcessSettingsMock
}))

vi.mock('../../hooks/usePorts', () => ({
  usePorts: usePortsMock
}))

vi.mock('../../hooks/useBlocklist', () => ({
  useBlocklist: useBlocklistMock
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({
    count,
    estimateSize,
    getItemKey
  }: {
    count: number
    estimateSize: (index: number) => number
    getItemKey?: (index: number) => string | number | bigint
  }) => ({
    getTotalSize: () => count * estimateSize(0),
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({
      key: getItemKey?.(index) ?? index,
      index,
      start: index * estimateSize(index),
      end: (index + 1) * estimateSize(index),
      size: estimateSize(index),
      lane: 0
    })),
    measureElement: vi.fn(),
    measure: vi.fn(),
    scrollToIndex: vi.fn()
  })
}))

vi.mock('./PortRelationshipGraph', () => ({
  PortRelationshipGraph: ({ focusPort }: { focusPort?: number | null }) => (
    <div data-testid="port-relationship-graph" data-focus-port={String(focusPort ?? '')} />
  )
}))

vi.mock('./PortFocusPanel', async (importOriginal) => ({
  ...await importOriginal<typeof import('./PortFocusPanel')>(),
  PortFocusPanel: ({ port }: { port: PortInfo }) => (
    <div data-testid="port-focus-panel" data-port={String(port.port)} />
  )
}))

vi.mock('./attached/AttachedGraphView', () => ({
  AttachedGraphView: ({ scope }: { scope: { targetId: number } }) => <div data-testid="process-route-attached-graph" data-target-id={scope.targetId} />
}))
vi.mock('./attached/AttachedFlowView', () => ({
  AttachedFlowView: ({ scope }: { scope: { targetId: number } }) => <div data-testid="process-route-attached-flow" data-target-id={scope.targetId} />
}))

const processInfo: ProcessInfo = {
  pid: 1234,
  name: 'node.exe',
  command: 'pnpm dev',
  cpu: 4,
  memory: 128,
  status: 'running',
  projectId: 'project-1',
  startTime: 1,
  startTimeReal: 1_000,
  type: 'dev-server',
  workingDir: 'D:/repo/devhub',
  port: 3000
}

const portInfo: PortInfo = {
  port: 3000,
  pid: 1234,
  processName: 'node.exe',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1',
  foreignAddress: '*:*'
}

function configureProcessView(
  processRows: ProcessInfo[] = [processInfo],
  options: {
    resolveHistory?: boolean
    zombies?: ProcessInfo[]
    cleanupZombies?: ReturnType<typeof vi.fn>
  } = {}
) {
  useProcessStore.getState().setProcesses(processRows)
  const selectProcess = vi.fn((pid: number) => useProcessStore.getState().selectProcess(pid))
  const scan = vi.fn().mockResolvedValue(processRows)
  const loadInitialProcesses = vi.fn().mockResolvedValue(processRows)
  const getGroups = vi.fn().mockResolvedValue([])
  const processTarget = {
    kind: 'process' as const,
    pid: processInfo.pid,
    processStartedAt: processInfo.startTimeReal!
  }
  const pendingHistory = new Promise<ProcessShortHistoryResult>(() => undefined)
  window.localStorage.setItem('devhub:process-view-mode', 'card')
  const cleanupZombies = options.cleanupZombies ?? vi.fn().mockResolvedValue({ cleaned: 0, failures: [] })
  useSystemProcessesMock.mockReturnValue({
    processes: processRows,
    groups: [],
    zombies: options.zombies ?? [],
    isScanning: false,
    lastScanTime: new Date(1),
    selectedPid: null,
    sortConfigs: [],
    searchQuery: '',
    statusFilters: new Set<string>(),
    typeFilters: new Set<string>(),
    scan,
    loadInitialProcesses,
    getGroups,
    killProcess: vi.fn().mockResolvedValue(true),
    cleanupZombies,
    selectProcess,
    getTotalResources: vi.fn(() => ({ cpu: 4, memory: 128 })),
    getFullRelationship: vi.fn().mockResolvedValue({ target: processTarget, available: false, failure: { code: 'E_PERMISSION', retryable: false, reason: 'Relationship source fixture is restricted.' } }),
    getProcessHistory: options.resolveHistory
      ? vi.fn().mockResolvedValue({
          target: processTarget,
          available: true,
          revision: 1,
          cpuHistory: [],
          memoryHistory: []
        })
      : vi.fn(() => pendingHistory),
    getBasicInfo: vi.fn().mockResolvedValue(processInfo),
    getDeepDetail: vi.fn().mockResolvedValue(null),
    probeAccess: vi.fn().mockResolvedValue(null),
    getConnections: vi.fn().mockResolvedValue([]),
    getEnvironment: vi.fn().mockResolvedValue({ variables: {}, requiresElevation: false }),
    killProcessTree: vi.fn().mockResolvedValue(true),
    setProcessPriority: vi.fn().mockResolvedValue(true),
    openFileLocation: vi.fn().mockResolvedValue(true),
    getModules: vi.fn().mockResolvedValue({ modules: [], requiresElevation: false }),
    relaunchAsAdmin: vi.fn().mockResolvedValue({ ok: true }),
    toggleSort: vi.fn(),
    clearSort: vi.fn(),
    setSearchQuery: vi.fn(),
    toggleStatusFilter: vi.fn(),
    toggleTypeFilter: vi.fn(),
    clearFilters: vi.fn(),
    getFilteredAndSortedProcesses: vi.fn(() => processRows)
  })
  useProcessSelectionMock.mockReturnValue({
    selectedPids: new Set<number>(),
    selectedPidList: [],
    selectedCount: 0,
    clearSelection: vi.fn(),
    pruneSelection: vi.fn(),
    selectAll: vi.fn(),
    selectPid: vi.fn()
  })
  useProcessTagRegistryMock.mockReturnValue({
    getTag: vi.fn(() => undefined),
    setTag: vi.fn().mockResolvedValue(undefined),
    removeTag: vi.fn().mockResolvedValue(undefined)
  })
  useProcessHistory24hMock.mockReturnValue({
    getHistory: vi.fn(() => undefined),
    getHistoryStatus: vi.fn(() => ({ state: 'idle' })),
    loadHistories: vi.fn().mockResolvedValue(undefined)
  })

  return { selectProcess, scan, loadInitialProcesses, getGroups, cleanupZombies }
}

function configurePortView() {
  const selectPort = vi.fn()
  const selectPortTarget = vi.fn()
  usePortsMock.mockReturnValue({
    ports: [portInfo],
    conflicts: [],
    isScanning: false,
    lastScanTime: new Date(1),
    selectedPort: null,
    scan: vi.fn().mockResolvedValue([portInfo]),
    releasePort: vi.fn().mockResolvedValue(true),
    selectPort,
    selectPortTarget,
    resolvePortTarget: vi.fn(async () => ({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: {
        kind: 'port',
        protocol: portInfo.protocol,
        localAddress: portInfo.localAddress,
        port: portInfo.port,
        owner: { kind: 'process', pid: portInfo.pid, processStartedAt: 1_000 }
      },
      retryable: false
    })),
    getActiveConflicts: vi.fn(() => []),
    getPortFocusData: vi.fn().mockResolvedValue(null),
    getPortDetailIncremental: vi.fn().mockResolvedValue({ data: null, source: 'cache', isStale: true }),
    cancelPortQuery: vi.fn().mockResolvedValue(true)
  })
  useBlocklistMock.mockReturnValue({
    entries: [],
    isLoading: false,
    error: null,
    reload: vi.fn().mockResolvedValue(undefined),
    addEntry: vi.fn(),
    removeEntry: vi.fn(),
    resetDefaults: vi.fn()
  })
  return { selectPort, selectPortTarget }
}

describe('monitor card edge graph badges', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    vi.useRealTimers()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
    useDrawerStore.setState({ states: createDefaultDrawerStateMap() })
    useProcessStore.setState({ selectedPid: null, selectedProcessTarget: null, selectedProcessSnapshot: null, selectionRevision: 0, detailNavigation: null })
    useProcessSettingsMock.mockReturnValue({
      ...DEFAULT_SETTINGS.process,
      defaultView: 'card'
    })
    configureProcessView()
    configurePortView()
  })

  afterEach(() => {
    vi.useRealTimers()
    window.history.replaceState(null, '', '/')
  })

  it('hydrates the process view from the startup scanner without starting a duplicate scan loop', async () => {
    const { scan, loadInitialProcesses, getGroups } = configureProcessView()

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    await waitFor(() => {
      expect(loadInitialProcesses).toHaveBeenCalledTimes(1)
      expect(getGroups).toHaveBeenCalledTimes(1)
    })
    expect(scan).not.toHaveBeenCalled()
  })

  it('skips deep-row polling for a lookup-only PID and resumes on the scanner-published row', async () => {
    vi.useFakeTimers()
    configureProcessView([])
    window.localStorage.setItem('devhub:process-view-mode', 'list')

    const loadDeep = vi.fn().mockResolvedValue(processLoadDeepResultSchema.parse({
      rows: [{ pid: processInfo.pid, name: processInfo.name, startTimeReal: processInfo.startTimeReal, threadCount: 8 }],
      loadedAt: Date.now()
    }))
    const bridge = window.devhub.systemProcess
    Object.assign(window.devhub, { systemProcess: { ...bridge, loadDeep } })
    const inputs = {
      ...useSystemProcessesMock(),
      searchQuery: `pid:${processInfo.pid}`,
      mergeDeepFields: useProcessStore.getState().mergeDeepFields
    }
    useSystemProcessesMock.mockReturnValue(inputs)

    try {
      const view = render(<ToastProvider><ProcessView skipAutomaticTour /></ToastProvider>)
      await act(async () => { await Promise.resolve() })

      expect(inputs.getBasicInfo).toHaveBeenCalledExactlyOnceWith(processInfo.pid)
      expect(screen.getByTestId(`process-row-${processInfo.pid}`)).toBeVisible()
      expect(useProcessStore.getState().getProcessByPid(processInfo.pid)).toBeUndefined()
      await act(async () => { await vi.advanceTimersByTimeAsync(DEEP_LOAD_INTERVAL_MS + DEEP_LOAD_SETTLE_MS) })
      expect(loadDeep).not.toHaveBeenCalled()

      fireEvent.click(screen.getByTestId(`process-detail-button-${processInfo.pid}`))
      expect(inputs.getDeepDetail).toHaveBeenCalledExactlyOnceWith(processInfo.pid, false, processInfo.startTimeReal, expect.any(AbortSignal))
      fireEvent.keyDown(document, { key: 'Escape' })

      const publishedRows = [processInfo]
      useSystemProcessesMock.mockReturnValue({ ...inputs, processes: publishedRows, getFilteredAndSortedProcesses: () => publishedRows })
      act(() => { useProcessStore.getState().setProcesses(publishedRows) })
      view.rerender(<ToastProvider><ProcessView skipAutomaticTour /></ToastProvider>)
      await act(async () => { await vi.advanceTimersByTimeAsync(DEEP_LOAD_SETTLE_MS) })

      expect(loadDeep).toHaveBeenCalledExactlyOnceWith([processInfo.pid])
      expect(useProcessStore.getState().getProcessByPid(processInfo.pid)?.threadCount).toBe(8)
    } finally {
      Object.assign(window.devhub, { systemProcess: bridge })
    }
  })

  it('runs zombie cleanup only after confirming the frozen exact target snapshot', async () => {
    const zombie = { ...processInfo, cpu: 0, memory: 1 }
    const { cleanupZombies } = configureProcessView([zombie], { zombies: [zombie] })
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: '清理 1 个僵尸' }))
    expect(cleanupZombies).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    const buttons = within(dialog).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1]!)

    await waitFor(() => expect(cleanupZombies).toHaveBeenCalledExactlyOnceWith([{
      kind: 'process',
      pid: zombie.pid,
      processStartedAt: zombie.startTimeReal,
    }]))
  })

  it('refuses a frozen zombie cleanup snapshot after the PID is rebound', async () => {
    const zombie = { ...processInfo, cpu: 0, memory: 1 }
    const replacement = { ...zombie, startTimeReal: 2_000 }
    const cleanupZombies = vi.fn().mockResolvedValue({ cleaned: 0, failures: [] })
    configureProcessView([zombie], { zombies: [zombie], cleanupZombies })
    const view = render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: '清理 1 个僵尸' }))
    configureProcessView([replacement], { zombies: [replacement], cleanupZombies })
    view.rerender(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )
    const dialog = screen.getByRole('dialog')
    const buttons = within(dialog).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1]!)

    expect(cleanupZombies).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '清理 1 个僵尸' })).not.toBeInTheDocument()
  })

  it('keeps a scrollable process list region in height-constrained side-by-side windows', () => {
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    expect(screen.getByTestId('process-view')).toHaveClass('overflow-y-auto')
    expect(screen.getByTestId('process-content')).toHaveClass('min-h-[12rem]')
  })

  it('keeps process header actions in a container-aware width-safe layout', () => {
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    expect(screen.getByTestId('process-view')).toHaveClass(
      'process-view-container',
      'overflow-x-hidden',
      'overflow-y-auto'
    )
    expect(screen.getByTestId('process-view-header')).toHaveAttribute('data-monitor-page-header', 'true')
    expect(screen.getByTestId('monitor-page-nameplate')).toHaveClass('h-16', 'flex-nowrap')
    expect(screen.getByTestId('monitor-page-toolband')).toHaveClass('overflow-x-auto')
    expect(screen.getByTestId('process-view-header-controls')).toHaveClass('process-view-header-controls')
    expect(screen.getByTestId('process-view-header-primary')).toHaveClass('process-view-header-primary')

    const secondaryActions = screen.getByTestId('process-view-header-secondary')
    expect(secondaryActions).toHaveClass('process-view-header-secondary')
    expect(secondaryActions).toContainElement(screen.getByTestId('process-refresh-button'))
    expect(screen.queryByTestId('process-module-help-open-button')).not.toBeInTheDocument()
    expect(secondaryActions.querySelector('.process-view-header-divider')).toBeNull()
    expect(screen.queryByTestId('process-module-help-menu-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('process-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('dispatches a real process topology navigation event from the process card badge', () => {
    const events: Array<CustomEvent> = []
    const listener = (event: Event) => events.push(event as CustomEvent)
    window.addEventListener('devhub:monitor-navigate', listener)

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    const badge = screen.getByTestId('process-card-graph-badge-1234')
    expect(badge).toHaveAttribute('title', '查看关系图')
    expect(badge).toHaveAttribute('data-graph-entry', 'process-card-attached-topology')
    expect(badge).toHaveAttribute('data-graph-kind', 'attached')

    fireEvent.click(badge)

    expect(events).toHaveLength(1)
    expect(events[0].detail).toEqual({
      tab: 'process',
      pid: 1234,
      processStartedAt: 1000,
      scope: { kind: 'process', targetId: 1234, depth: 2 }
    })

    window.removeEventListener('devhub:monitor-navigate', listener)
  })

  it('opens the exact process drawer when a detached port detail focuses its owner', async () => {
    configureProcessView()
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', {
      detail: { tab: 'process', pid: 1234, processStartedAt: 1_000 }
    }))

    await waitFor(() => {
      expect(useProcessStore.getState().selectedProcessTarget).toEqual({ kind: 'process', pid: 1234, processStartedAt: 1000 })
      expect(useProcessStore.getState().detailNavigation?.tab).toBe('overview')
      expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('data-detail-mode', 'drawer')
      expect(screen.getByTestId('process-detail-dialog')).not.toHaveAttribute('data-vm-pid')
      expect(screen.getByTestId('process-detail-business-body')).toHaveAttribute('data-vm-pid', '1234')
    })
  })

  it('routes a process-scope badge into canonical attached graph/flow and retains that same detail owner on repeated navigation', async () => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    render(<ToastProvider><ProcessView /></ToastProvider>)
    fireEvent.click(screen.getByTestId('process-card-graph-badge-1234'))
    const owner = await screen.findByTestId('process-detail-business-body')
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('process-route-attached-graph')).toHaveAttribute('data-target-id', '1234')
    expect(screen.getByTestId('process-route-attached-flow')).toHaveAttribute('data-target-id', '1234')
    fireEvent.click(screen.getByRole('tab', { name: '基础' }))
    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process', scope: { kind: 'process', targetId: 1234, depth: 2 } } }))
    })
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
    fireEvent.click(within(screen.getByTestId('side-detail-header')).getByRole('button', { name: '关闭' }))
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    expect(screen.queryByTestId('process-detail-dialog')).not.toBeInTheDocument()
  })

  it('mounts the Process presentation only on its first visible visit and retains it afterwards', () => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    const view = render(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    expect(screen.queryByTestId('process-view')).not.toBeInTheDocument()

    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    const presentation = screen.getByTestId('process-view')
    const card = screen.getByTestId('process-card-1234')
    expect(presentation).toHaveAttribute('data-process-active', 'true')

    view.rerender(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    expect(screen.getByTestId('process-view')).toBe(presentation)
    expect(presentation).toHaveAttribute('data-process-active', 'false')

    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    expect(screen.getByTestId('process-view')).toBe(presentation)
    expect(screen.getByTestId('process-card-1234')).toBe(card)
  })

  it.each(['overview', 'relation-view'] as const)('once-only Process navigation preserves the exact %s intent while the resident view activates', async tab => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    const view = render(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    expect(screen.queryByTestId('process-view')).not.toBeInTheDocument()
    const eventSeen = vi.fn()
    window.addEventListener('devhub:monitor-navigate', eventSeen)
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', {
          detail: { tab: 'process', pid: 1234, processStartedAt: 1000, ...(tab === 'relation-view' ? { scope: { kind: 'process', targetId: 1234, depth: 2 } } : {}) }
        }))
      })
      view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
      expect(await screen.findByTestId('process-detail-business-body')).toHaveAttribute('data-vm-pid', '1234')
      expect(useProcessStore.getState().detailNavigation).toMatchObject({ target: { kind: 'process', pid: 1234, processStartedAt: 1000 }, tab })
      expect(screen.getAllByTestId('process-detail-dialog')).toHaveLength(1)
      expect(screen.getByRole('tab', { name: tab === 'overview' ? '基础' : '关系视图' })).toHaveAttribute('aria-selected', 'true')
      expect(eventSeen).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('devhub:monitor-navigate', eventSeen)
    }
  })

  it('once-only Process navigation keeps an exact lookup pending across inactive to active commit', async () => {
    configureProcessView([])
    const current = useSystemProcessesMock()
    let resolveLookup: (process: ProcessInfo) => void = () => { throw new Error('lookup request missing') }
    const getBasicInfo = vi.fn(() => new Promise<ProcessInfo>(resolve => { resolveLookup = resolve }))
    useSystemProcessesMock.mockReturnValue({ ...current, getBasicInfo })
    const view = render(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process', pid: 1234, processStartedAt: 1000, scope: { kind: 'process', targetId: 1234, depth: 2 } } }))
    })
    expect(getBasicInfo).toHaveBeenCalledExactlyOnceWith(1234)
    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    await act(async () => { resolveLookup(processInfo) })
    expect(await screen.findByTestId('process-detail-business-body')).toHaveAttribute('data-vm-pid', '1234')
    expect(useProcessStore.getState().detailNavigation).toMatchObject({ target: { kind: 'process', pid: 1234, processStartedAt: 1000 }, tab: 'relation-view' })
    expect(screen.getByTestId('process-route-attached-graph')).toHaveAttribute('data-target-id', '1234')
    expect(screen.getByTestId('process-route-attached-flow')).toHaveAttribute('data-target-id', '1234')
  })

  it.each(['deactivate', 'unmount'] as const)('once-only Process navigation still rejects a late lookup after %s', async transition => {
    configureProcessView([])
    const current = useSystemProcessesMock()
    let resolveLookup: (process: ProcessInfo) => void = () => { throw new Error('lookup request missing') }
    const getBasicInfo = vi.fn(() => new Promise<ProcessInfo>(resolve => { resolveLookup = resolve }))
    useSystemProcessesMock.mockReturnValue({ ...current, getBasicInfo })
    const view = render(<ToastProvider><ProcessView active /></ToastProvider>)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process', pid: 1234, processStartedAt: 1000 } }))
    })
    expect(getBasicInfo).toHaveBeenCalledExactlyOnceWith(1234)
    if (transition === 'deactivate') view.rerender(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    else view.unmount()
    await act(async () => { resolveLookup(processInfo) })
    expect(screen.queryByTestId('process-detail-dialog')).not.toBeInTheDocument()
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    expect(useProcessStore.getState().selectedProcessTarget).toBeNull()
  })

  it('discards a delayed navigation lookup after a newer selection', async () => {
    configureProcessView([])
    const current = useSystemProcessesMock()
    let resolveLookup: (process: ProcessInfo) => void = () => { throw new Error('lookup request missing') }
    const getBasicInfo = vi.fn(() => new Promise<ProcessInfo>(resolve => { resolveLookup = resolve }))
    useSystemProcessesMock.mockReturnValue({ ...current, getBasicInfo })
    render(<ToastProvider><ProcessView /></ToastProvider>)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process', pid: 1234, processStartedAt: 1000 } }))
    })
    expect(getBasicInfo).toHaveBeenCalledWith(1234)
    await act(async () => {
      useProcessStore.getState().setProcesses([{ ...processInfo, pid: 88, startTimeReal: 2000 }])
      useProcessStore.getState().selectProcess(88)
      resolveLookup(processInfo)
    })
    expect(screen.queryByTestId('process-detail-dialog')).not.toBeInTheDocument()
    expect(useProcessStore.getState().selectedPid).toBe(88)
  })

  it('unmounts the main process slide when the live RIGHT process detail owns presentation', async () => {
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', {
      detail: { tab: 'process', pid: 1234, processStartedAt: 1_000 }
    }))
    expect(await screen.findByTestId('process-detail-dialog')).toBeInTheDocument()

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.process-detail' }
        }
      })
    })

    await waitFor(() => expect(screen.queryByTestId('process-detail-dialog')).not.toBeInTheDocument())
  })

  it('refuses to focus a recycled PID from a stale port detail target', async () => {
    const { selectProcess } = configureProcessView()
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', {
      detail: { tab: 'process', pid: 1234, processStartedAt: 2_000 }
    }))

    await waitFor(() => expect(screen.getByText('该进程可能已退出，或当前无法读取其基础信息')).toBeInTheDocument())
    expect(selectProcess).not.toHaveBeenCalled()
    expect(screen.queryByTestId('process-detail-business-body')).not.toBeInTheDocument()
  })

  it('keeps an inactive resident process tour absent and unconsumed beside the owned close modal', () => {
    render(
      <ToastProvider>
        <div data-testid="main-view-monitor-layer" data-active="false" data-presentation-resident="true" className="invisible pointer-events-none absolute inset-0">
          <ProcessView active={false} />
        </div>
        <CloseConfirmDialog isOpen request={{
          requestId: '7c3d4386-2763-4c5a-8b1d-e9e381cd43f3', kind: 'owned-work', origin: 'close',
          work: [{ id: 'pty:owned:1', title: 'Phase36 owned PTY close protection', state: 'active', evidence: 'pty-lifecycle', startedAt: 1 }]
        }} onClose={vi.fn()} />
      </ToastProvider>
    )

    expect(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1)
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-labelledby', 'close-confirm-dialog-title')
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBeNull()
  })

  it('starts the deferred process tour on activation and retains its step across resident deactivation', () => {
    const view = render(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBeNull()

    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBe('auto-shown')
    fireEvent.click(screen.getByTestId('process-module-tour-next'))
    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-step-id', 'relationship')

    view.rerender(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-step-id', 'relationship')
    fireEvent.click(screen.getByTestId('process-module-tour-done'))
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBe('dismissed')
    view.rerender(<ToastProvider><ProcessView active={false} /></ToastProvider>)
    view.rerender(<ToastProvider><ProcessView active /></ToastProvider>)
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
  })

  it('keeps a restored process startup free of the automatic tour without consuming the first visit', () => {
    const restored = render(<ToastProvider><ProcessView skipAutomaticTour /></ToastProvider>)
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBeNull()
    restored.unmount()
    render(<ToastProvider><ProcessView /></ToastProvider>)
    expect(screen.getByTestId('process-module-tour')).toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBe('auto-shown')
  })

  it('exposes a persisted three-step process module tour', () => {
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    const tour = screen.getByTestId('process-module-tour')
    expect(tour).toHaveAttribute('role', 'dialog')
    expect(tour).toHaveAttribute('aria-modal', 'true')
    expect(tour).toHaveClass('fixed', 'z-[90]')
    const backdrop = tour.previousElementSibling
    expect(backdrop).toHaveClass('fixed', 'inset-0', 'z-[90]', 'pointer-events-none', 'bg-black/[0.55]')
    expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    expect(tour.className).not.toContain('100vmax')
    expect(tour).toHaveAttribute('data-tour-total-steps', '3')
    expect(tour).toHaveAttribute('data-tour-step-id', 'view-switch')
    expect(tour).toHaveAttribute('data-tour-real-process-count', '1')
    expect(tour).toHaveTextContent('PID 1234 / node.exe')

    fireEvent.click(screen.getByTestId('process-module-tour-next'))
    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-step-id', 'relationship')

    fireEvent.click(screen.getByTestId('process-module-tour-next'))
    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-step-id', 'operation-menu')

    fireEvent.click(screen.getByTestId('process-module-tour-done'))
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBe('dismissed')
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
    expect(backdrop).not.toBeInTheDocument()

    expect(screen.queryByTestId('process-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('records the automatic process tour before remount without a manual reopen entry', () => {
    const first = render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBe('auto-shown')
    expect(screen.getByTestId('process-module-tour')).toBeInTheDocument()

    first.unmount()
    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )
    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()

    expect(screen.queryByTestId('process-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('does not cover a detached monitor window with the automatic process tour', () => {
    window.history.replaceState(null, '', '/?r8PanelPopout=monitor-full')

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    expect(screen.queryByTestId('process-module-tour')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:process-module-tour:v1')).toBeNull()
    expect(screen.queryByTestId('process-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('runs process tour actions through real view, relationship, and menu paths', async () => {
    const { selectProcess } = configureProcessView()
    const events: Array<CustomEvent> = []
    const listener = (event: Event) => events.push(event as CustomEvent)
    window.addEventListener('devhub:monitor-navigate', listener)

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    fireEvent.click(screen.getByTestId('process-module-tour-action-view-switch'))
    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-current-view', 'list')
    expect(selectProcess).toHaveBeenCalledWith(1234)

    fireEvent.click(screen.getByTestId('process-module-tour-next'))
    fireEvent.click(screen.getByTestId('process-module-tour-action-relationship'))
    expect(selectProcess).toHaveBeenCalledWith(1234)
    expect(events).toContainEqual(expect.objectContaining({
      detail: {
        tab: 'process',
        pid: 1234,
        processStartedAt: 1000,
        scope: { kind: 'process', targetId: 1234, depth: 2 }
      }
    }))

    fireEvent.click(screen.getByTestId('process-module-tour-next'))
    fireEvent.click(screen.getByTestId('process-module-tour-action-operation-menu'))
    expect(await screen.findByTestId('process-card-1234')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '复制 PID' })).toBeInTheDocument()

    window.removeEventListener('devhub:monitor-navigate', listener)
  })

  it('keeps process tour actions disabled when no real processes are scanned', () => {
    configureProcessView([])

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    const action = screen.getByTestId('process-module-tour-action-view-switch')
    expect(action).toBeDisabled()
    fireEvent.click(action)

    expect(screen.getByTestId('process-module-tour')).toHaveAttribute('data-tour-real-process-count', '0')
    expect(screen.getByTestId('process-module-tour-no-process')).toHaveTextContent('不创建示例进程')
    expect(screen.queryByTestId('process-card-1234')).not.toBeInTheDocument()
  })

  it('shows the process module NEW badge only during the R8 thirty-day release window', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-20T00:00:00+08:00'))

    const activeRender = render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    const badge = screen.getByTestId('process-module-new-badge')
    expect(badge).toHaveTextContent('NEW')
    expect(badge).toHaveAttribute('data-r8-release-window-status', 'active')
    expect(badge).toHaveAttribute('data-release-window-days', '30')
    expect(Number(badge.getAttribute('data-release-window-remaining-days'))).toBeGreaterThan(0)

    activeRender.unmount()
    vi.setSystemTime(new Date('2026-06-20T00:00:00+08:00'))

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    expect(screen.queryByTestId('process-module-new-badge')).not.toBeInTheDocument()
  })

  it('opens one accessible process help from F1, ignores editors, and restores focus on close', () => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    render(
      <ToastProvider>
        <button type="button" data-testid="process-help-focus-origin">focus origin</button>
        <input aria-label="process help editor" />
        <ProcessView />
      </ToastProvider>
    )

    const view = screen.getByTestId('process-view')
    const descriptionId = view.getAttribute('aria-describedby')
    expect(view).toHaveAttribute('aria-keyshortcuts', 'F1')
    expect(descriptionId).toBeTruthy()
    expect(document.getElementById(descriptionId!)).toHaveClass('sr-only')
    expect(document.getElementById(descriptionId!)).toHaveTextContent('F1')
    expect(screen.queryByTestId('process-module-help-open-button')).not.toBeInTheDocument()

    const editor = screen.getByRole('textbox', { name: 'process help editor' })
    editor.focus()
    fireEvent.keyDown(editor, { key: 'F1' })
    expect(screen.queryByTestId('process-module-help-dialog')).not.toBeInTheDocument()

    const focusOrigin = screen.getByTestId('process-help-focus-origin')
    focusOrigin.focus()
    fireEvent.keyDown(focusOrigin, { key: 'F1' })

    const dialog = screen.getByTestId('process-module-help-dialog')
    expect(dialog).toHaveFocus()
    expect(dialog).toHaveAttribute('data-help-scope', 'process')
    expect(dialog).toHaveAttribute('data-help-shortcut', 'F1')
    expect(dialog).toHaveAttribute('data-real-process-count', '1')
    expect(dialog).toHaveAttribute('data-current-view', 'card')
    expect(dialog).toHaveTextContent('SystemProcessScanner')
    expect(dialog).toHaveTextContent('PID 1234 / node.exe')
    expect(dialog).toHaveTextContent('不会创建示例进程')

    fireEvent.keyDown(window, { key: 'F1' })
    expect(screen.getAllByTestId('process-module-help-dialog')).toHaveLength(1)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('process-module-help-dialog')).not.toBeInTheDocument()
    expect(focusOrigin).toHaveFocus()
  })

  it('arbitrates two live ProcessView instances to one F1 help owner in the renderer', () => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    render(
      <ToastProvider>
        <ProcessView />
        <ProcessView />
      </ToastProvider>
    )

    fireEvent.keyDown(window, { key: 'F1' })

    expect(screen.getAllByTestId('process-module-help-dialog')).toHaveLength(1)
  })

  it('closes help on deactivation, lets the fallback owner take F1, and returns focus to the visible owner', async () => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    const rendered = render(
      <ToastProvider>
        <ProcessView active helpShortcutPriority={100} />
        <ProcessView active helpShortcutPriority={10} />
      </ToastProvider>
    )

    const [primaryView, fallbackView] = screen.getAllByTestId('process-view')
    primaryView.focus()
    fireEvent.keyDown(window, { key: 'F1' })
    expect(screen.getByTestId('process-module-help-dialog')).toBeInTheDocument()

    rendered.rerender(
      <ToastProvider>
        <ProcessView active={false} helpShortcutPriority={100} />
        <ProcessView active helpShortcutPriority={10} />
      </ToastProvider>
    )

    await waitFor(() => expect(screen.queryByTestId('process-module-help-dialog')).not.toBeInTheDocument())
    expect(primaryView).not.toHaveFocus()
    expect(screen.getAllByTestId('process-view')[1]).toHaveFocus()

    fireEvent.keyDown(window, { key: 'F1' })
    expect(screen.getByTestId('process-module-help-dialog')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('process-module-help-dialog')).not.toBeInTheDocument()
    expect(fallbackView).toHaveFocus()
  })

  it('keeps process module help honest when no real processes exist', () => {
    configureProcessView([])

    render(
      <ToastProvider>
        <ProcessView />
      </ToastProvider>
    )

    fireEvent.keyDown(window, { key: 'F1' })

    const dialog = screen.getByTestId('process-module-help-dialog')
    expect(dialog).toHaveAttribute('data-real-process-count', '0')
    expect(dialog).toHaveTextContent('当前没有真实进程目标')
    expect(dialog).toHaveTextContent('不生成样例数据')
    expect(screen.queryByTestId('process-card-1234')).not.toBeInTheDocument()
  })

  it('opens the real port relationship surface from the port card badge', async () => {
    const { selectPortTarget } = configurePortView()
    render(
      <I18nextProvider i18n={i18n}>
        <PortView />
      </I18nextProvider>
    )

    const badge = screen.getByTestId('port-card-graph-badge-3000-1234')
    expect(badge).toHaveAttribute('title', '查看关系图')
    expect(badge).toHaveAttribute('data-graph-entry', 'port-card-attached-topology')
    expect(badge).toHaveAttribute('data-graph-kind', 'attached')

    fireEvent.click(badge)

    await waitFor(() => expect(selectPortTarget).toHaveBeenCalledWith({
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1',
      port: 3000,
      owner: { kind: 'process', pid: 1234, processStartedAt: 1_000 }
    }))
    expect(await screen.findByTestId('port-relationship-graph')).toBeInTheDocument()
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port', '3000')
  })
})
