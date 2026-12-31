import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessReport, ProcessDeepDetail, ProcessInfo, ProcessRelationship } from '@shared/types-extended'
import type { ProcessHistory, ProcessRelationshipResult } from '@shared/schemas/r8-runtime'
import { ProcessDetailDrawer } from './ProcessDetailDrawer'
import { __resetPanelPopoutListStoreForTests } from '../../stores/panelPopoutListStore'
import { useScannerStore } from '../../stores/scannerStore'
import { useProcessStore } from '../../stores/processStore'

const showToast = vi.fn()
const loadAttached = vi.hoisted(() => vi.fn())

vi.mock('../ui/Toast', () => ({
  useToast: () => ({ showToast })
}))

vi.mock('./attached/AttachedGraphView', () => {
  loadAttached('graph')
  return { AttachedGraphView: ({ scope }: { scope: { targetId: number } }) => <div data-testid="actual-attached-graph-stub" data-target-id={scope.targetId} /> }
})
vi.mock('./attached/AttachedFlowView', () => {
  loadAttached('flow')
  return { AttachedFlowView: ({ scope }: { scope: { targetId: number } }) => <div data-testid="actual-attached-flow-stub" data-target-id={scope.targetId} /> }
})

const baseProcessInfo: ProcessInfo = {
  pid: 9148,
  name: 'svchost.exe',
  command: 'C:/Windows/System32/svchost.exe -k netsvcs',
  cpu: 1.2,
  memory: 128,
  status: 'running',
  startTime: 1713830400000,
  startTimeReal: 1713830400000,
  type: 'other',
  workingDir: 'C:/Windows/System32'
}

const terminationTarget = {
  kind: 'process' as const,
  pid: baseProcessInfo.pid,
  processStartedAt: baseProcessInfo.startTimeReal!
}

const terminationFailure = {
  success: false as const,
  code: 'E_STALE' as const,
  retryable: false,
  reason: 'Process generation is stale or unavailable.',
  target: terminationTarget
}

const terminationSuccess = {
  success: true as const,
  code: 'OK' as const,
  retryable: false as const,
  reason: 'Process terminated.',
  target: terminationTarget
}

const shortHistory = (
  target = terminationTarget,
  cpuHistory: number[] = [],
  memoryHistory: number[] = [],
  revision = 0
) => ({ target, available: true as const, revision, cpuHistory, memoryHistory })

const accessDeniedReport: AccessReport = {
  pid: 9148,
  processStartedAt: 1713830400000,
  source: 'powershell',
  elevationRequired: true,
  scanAttempted: true,
  scanResult: 'access-denied',
  currentUser: 'HP/User',
  targetProcessUser: 'NT AUTHORITY/SYSTEM',
  suggestion: 'relaunch-as-admin',
  triedAt: 1713830400000
}

const processHistory24h: ProcessHistory = {
  key: 'history-key',
  exe: 'svchost.exe',
  cwd: 'C:/Windows/System32',
  windowMs: 86_400_000,
  points: [
    { ts: 1713830400000, cpu: 1.5, rssMb: 128, handles: 50, threads: 8, missing: false },
    { ts: 1713830460000, cpu: 2.5, rssMb: 144, handles: 52, threads: 9, missing: false },
  ],
}

const staleSystemDetail: ProcessDeepDetail = {
  pid: 4,
  availability: { state: 'available', source: 'powershell', unavailableFields: [], triedAt: 1713830400000 },
  name: 'System',
  executablePath: '',
  commandLine: 'System',
  workingDirectory: '',
  scriptPath: null,
  startTime: '2026-07-17T00:00:00.000Z',
  userName: 'SYSTEM',
  cpuPercent: 0,
  cpuHistory: [],
  memoryRSS: 0,
  memoryVMS: 0,
  threadCount: 1,
  handleCount: 1,
  ioReadBytes: 0,
  ioWriteBytes: 0,
  networkConnections: [],
  loadedModules: [],
  environmentVariables: {},
  ancestorChain: [],
  children: [],
  relatedProcesses: [],
}

function renderDrawer(overrides: Partial<ComponentProps<typeof ProcessDetailDrawer>> = {}) {
  const props: ComponentProps<typeof ProcessDetailDrawer> = {
    pid: baseProcessInfo.pid,
    target: { kind: 'process', pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal! },
    basicProcessInfo: baseProcessInfo,
    onClose: vi.fn(),
    fetchDeepDetail: vi.fn().mockResolvedValue(null),
    probeAccess: vi.fn().mockResolvedValue(accessDeniedReport),
    fetchConnections: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal, connections: [], available: true, source: 'powershell', triedAt: 1 }),
    fetchEnvironment: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal, variables: {}, available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
    fetchRelationship: vi.fn().mockResolvedValue({ target: terminationTarget, available: false, failure: { code: 'E_PERMISSION', retryable: true, reason: 'Relationship fixture is restricted.' } }),
    fetchHistory: vi.fn().mockResolvedValue(shortHistory()),
    fetchHistory24h: vi.fn().mockResolvedValue(processHistory24h),
    fetchModules: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal, modules: [], available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
    onRelaunchAsAdmin: vi.fn().mockResolvedValue({ ok: true }),
    onKillProcess: vi.fn().mockResolvedValue(terminationFailure),
    onKillTree: vi.fn().mockResolvedValue(terminationFailure),
    onSetPriority: vi.fn().mockResolvedValue(false),
    onOpenFileLocation: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }

  const rendered = render(<ProcessDetailDrawer {...props} />)
  return Object.assign(props, { rerender: rendered.rerender })
}

function relationshipFixture(): ProcessRelationship {
  const child = { ...baseProcessInfo, pid: 9200, name: 'child.exe', startTimeReal: 2000 }
  return {
    self: { ...baseProcessInfo, ppid: 1, childPids: [9200], siblingPids: [9300], threadCount: 8, handleCount: 50, ports: [8080], relatedWindowHwnds: [45], cpuHistory: [], memoryHistory: [], commandLine: baseProcessInfo.command },
    children: [child], descendants: [child],
    ancestors: [{ ...baseProcessInfo, pid: 1, name: 'ancestor.exe', startTimeReal: 500 }],
    siblings: [{ ...baseProcessInfo, pid: 9300, name: 'sibling.exe', startTimeReal: 3000 }],
    relatedPorts: [{ pid: baseProcessInfo.pid, processName: baseProcessInfo.name, port: 8080, protocol: 'TCP', state: 'LISTENING', localAddress: '127.0.0.1', foreignAddress: '0.0.0.0:0' }],
    relatedWindows: [{ hwnd: 45, pid: baseProcessInfo.pid, processName: baseProcessInfo.name, title: 'owned fixture window', className: 'Fixture', rect: { x: 0, y: 0, width: 300, height: 200 }, isVisible: true, isMinimized: false, isSystemWindow: false }],
  }
}

describe('ProcessDetailDrawer', () => {
  beforeEach(() => {
    showToast.mockReset()
    __resetPanelPopoutListStoreForTests()
    useProcessStore.setState({ detailNavigation: null, selectionRevision: 0 })
    useScannerStore.setState(state => ({
      processes: [],
      processGenerations: null,
      scannerStatus: {
        ...state.scannerStatus,
        processes: { ready: false, count: 0, error: null }
      }
    }))
  })

  it('restores seven reachable tabs and uses the actual attached graph and flow without replacing the owner', async () => {
    const fetchRelationship = vi.fn().mockResolvedValue({ target: terminationTarget, available: true, relationship: relationshipFixture() })
    renderDrawer({ fetchRelationship })
    const owner = await screen.findByTestId('process-detail-business-body')
    expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('data-process-detail-tab'))).toEqual(['overview', 'resource', 'network', 'env', 'modules', 'relations', 'relation-view'])
    expect(fetchRelationship).not.toHaveBeenCalled()
    expect(loadAttached).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByTestId('side-detail-header')).getByRole('button', { name: /关系/ }))
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByTestId('actual-attached-graph-stub')).toHaveAttribute('data-target-id', String(baseProcessInfo.pid))
    expect(await screen.findByTestId('actual-attached-flow-stub')).toHaveAttribute('data-target-id', String(baseProcessInfo.pid))
    expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
    expect(screen.getByTestId('process-attached-relationship-view')).not.toHaveClass('content-switch-enter')
    fireEvent.click(screen.getByRole('tab', { name: '关联' }))
    expect(await screen.findByText('child.exe')).toBeInTheDocument()
    expect(fetchRelationship).toHaveBeenCalledWith(terminationTarget)
    for (const section of ['ports', 'children', 'ancestors', 'siblings', 'windows']) expect(screen.getByTestId(`process-relationship-${section}`)).toBeInTheDocument()
    expect(screen.getByText('owned fixture window')).toBeInTheDocument()
    expect(screen.queryByTestId('actual-attached-graph-stub')).not.toBeInTheDocument()
  })

  it('opens a related process through the existing generation-bearing navigation and keeps unavailable generations disabled', async () => {
    const relationship = relationshipFixture()
    relationship.siblings[0] = { ...relationship.siblings[0], startTimeReal: undefined }
    const events = vi.fn()
    window.addEventListener('devhub:monitor-navigate', events)
    try {
      renderDrawer({ fetchRelationship: vi.fn().mockResolvedValue({ target: terminationTarget, available: true, relationship }) })
      fireEvent.click(screen.getByRole('tab', { name: '关联' }))
      fireEvent.click(await screen.findByRole('button', { name: /9200 child.exe/ }))
      expect(events).toHaveBeenCalledWith(expect.objectContaining({ detail: { tab: 'process', pid: 9200, processStartedAt: 2000 } }))
      expect(screen.getByRole('button', { name: /9300 sibling.exe/ })).toBeDisabled()
    } finally { window.removeEventListener('devhub:monitor-navigate', events) }
  })

  it.each(['normal', 'reduced'])('retained relationship refresh does not insert a loading row or move trusted content in %s motion', async motion => {
    const previousMotion = document.documentElement.getAttribute('data-motion-level')
    document.documentElement.setAttribute('data-motion-level', motion)
    let finishRelationship: (result: ProcessRelationshipResult) => void = () => { throw new Error('relationship request missing') }
    const fetchRelationship = vi.fn(() => new Promise<ProcessRelationshipResult>(resolve => { finishRelationship = resolve }))
    try {
      renderDrawer({ fetchRelationship })
      fireEvent.click(screen.getByRole('tab', { name: '关联' }))
      const body = screen.getByTestId('process-relations-body')
      expect(within(body).getByRole('status')).not.toHaveClass('sr-only')
      await act(async () => { finishRelationship({ target: terminationTarget, available: true, relationship: relationshipFixture() }) })
      const trusted = await screen.findByTestId('process-relationships')
      const retainedChildren = Array.from(body.children)
      const refresh = screen.getByTestId('process-detail-refresh')
      expect(refresh).toHaveAttribute('aria-busy', 'false')
      expect(within(body).queryByRole('status')).not.toBeInTheDocument()

      fireEvent.click(refresh)
      await waitFor(() => expect(fetchRelationship).toHaveBeenCalledTimes(2))
      expect(body).toHaveAttribute('aria-busy', 'true')
      expect(Array.from(body.children)).toEqual(retainedChildren)
      expect(screen.getByTestId('process-relationships')).toBe(trusted)
      expect(within(body).queryByRole('status')).not.toBeInTheDocument()
      expect(screen.getByRole('status', { name: /正在加载进程详情/ })).toHaveClass('sr-only')
      expect(refresh).toHaveAttribute('aria-busy', 'true')
      expect(refresh).toHaveClass('bg-surface-700', 'text-accent')

      await act(async () => { finishRelationship({ target: terminationTarget, available: false, failure: { code: 'E_TIMEOUT', retryable: true, reason: 'fixture deadline' } }) })
      expect(screen.getByTestId('process-relationships')).toBe(trusted)
      expect(screen.getByTestId('process-relationship-unavailable')).toHaveAttribute('data-code', 'E_TIMEOUT')
      expect(screen.getByText('child.exe')).toBeInTheDocument()
      expect(refresh).toHaveAttribute('aria-busy', 'false')
    } finally {
      if (previousMotion === null) document.documentElement.removeAttribute('data-motion-level')
      else document.documentElement.setAttribute('data-motion-level', previousMotion)
    }
  })

  it('retains same-target relationships with a typed failed-refresh notice and rejects late data from a different target', async () => {
    let resolveOld: (result: ProcessRelationshipResult) => void = () => { throw new Error('relationship request missing') }
    const fetchRelationship = vi.fn()
      .mockResolvedValueOnce({ target: terminationTarget, available: true, relationship: relationshipFixture() })
      .mockResolvedValueOnce({ target: terminationTarget, available: false, failure: { code: 'E_TIMEOUT', retryable: true, reason: 'fixture deadline' } })
      .mockImplementationOnce(() => new Promise<ProcessRelationshipResult>(resolve => { resolveOld = resolve }))
    const props = renderDrawer({ fetchRelationship })
    fireEvent.click(screen.getByRole('tab', { name: '关联' }))
    expect(await screen.findByText('child.exe')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('process-detail-refresh'))
    expect(await screen.findByTestId('process-relationship-unavailable')).toHaveAttribute('data-code', 'E_TIMEOUT')
    expect(screen.getByText('child.exe')).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('process-relationship-unavailable')).getByRole('button', { name: '重试' }))
    const next = { ...baseProcessInfo, pid: 9400, name: 'next.exe', startTimeReal: 4000 }
    props.rerender(<ProcessDetailDrawer {...props} pid={next.pid} target={{ kind: 'process', pid: next.pid, processStartedAt: 4000 }} basicProcessInfo={next} />)
    await act(async () => { resolveOld({ target: terminationTarget, available: true, relationship: relationshipFixture() }) })
    expect(screen.queryByText('child.exe')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '基础' })).toHaveAttribute('aria-selected', 'true')
  })

  it.each([false, true])('consumes an exact selection-revision tab intent on embedded=%s and clears only that intent on close', async embedded => {
    useProcessStore.getState().setProcesses([baseProcessInfo])
    useProcessStore.getState().navigateToDetail(baseProcessInfo, 'relation-view', useProcessStore.getState().selectionRevision)
    const props = renderDrawer({ embedded })
    expect(await screen.findByTestId('process-attached-relationship-view')).toBeInTheDocument()
    const owner = screen.getByTestId('process-detail-business-body')
    fireEvent.click(screen.getByRole('tab', { name: '基础' }))
    await act(async () => {
      useProcessStore.getState().navigateToDetail(baseProcessInfo, 'relations', useProcessStore.getState().selectionRevision)
    })
    expect(screen.getByRole('tab', { name: '关联' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(useProcessStore.getState().detailNavigation).toBeNull()
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it.each([false, true])('retains the local relationship tab when a scan clears the overview intent on embedded=%s', async embedded => {
    useScannerStore.setState(state => ({ processes: [baseProcessInfo], scannerStatus: { ...state.scannerStatus, processes: { ready: true, count: 1, error: null } } }))
    useProcessStore.getState().setProcesses([baseProcessInfo])
    useProcessStore.getState().navigateToDetail(baseProcessInfo, 'overview', useProcessStore.getState().selectionRevision)
    renderDrawer({ embedded })
    const owner = await screen.findByTestId('process-detail-business-body')
    fireEvent.click(within(screen.getByTestId('side-detail-header')).getByRole('button', { name: /关系/ }))
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    const beforeScan = useProcessStore.getState()
    expect(beforeScan.detailNavigation?.tab).toBe('overview')

    await act(async () => { useProcessStore.getState().setProcesses([]) })
    const afterScan = useProcessStore.getState()
    expect(afterScan.detailNavigation).toBeNull()
    expect(afterScan.selectionRevision).toBe(beforeScan.selectionRevision + 1)
    expect(afterScan.selectedProcessTarget).toBe(beforeScan.selectedProcessTarget)
    expect(afterScan.selectedProcessSnapshot).toBe(baseProcessInfo)
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('actual-attached-graph-stub')).toBeInTheDocument()
    expect(screen.getByTestId('actual-attached-flow-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('process-relationship-identity-stale')).not.toBeInTheDocument()

    await act(async () => { useProcessStore.getState().setProcesses([baseProcessInfo]) })
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
  })

  it.each([9400, baseProcessInfo.pid])('preserves the local tab and a newer nonmatching intent on close for pid=%s', async pid => {
    useProcessStore.getState().setProcesses([baseProcessInfo])
    useProcessStore.getState().navigateToDetail(baseProcessInfo, 'overview', useProcessStore.getState().selectionRevision)
    const props = renderDrawer()
    await screen.findByTestId('process-detail-business-body')
    fireEvent.click(screen.getByRole('tab', { name: '关系视图' }))
    const next = { ...baseProcessInfo, pid, startTimeReal: 4000 }
    await act(async () => {
      useProcessStore.getState().setProcesses([next])
      useProcessStore.getState().navigateToDetail(next, 'relations', useProcessStore.getState().selectionRevision)
    })
    const newerIntent = useProcessStore.getState().detailNavigation
    expect(newerIntent?.target).toEqual({ kind: 'process', pid, processStartedAt: 4000 })
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(useProcessStore.getState().detailNavigation).toBe(newerIntent)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it.each([9400, baseProcessInfo.pid])('resets local tabs for a new exact target with pid=%s and applies its next valid intent', async pid => {
    const props = renderDrawer()
    const owner = await screen.findByTestId('process-detail-business-body')
    fireEvent.click(screen.getByRole('tab', { name: '关系视图' }))
    const next = { ...baseProcessInfo, pid, startTimeReal: 4000 }
    props.rerender(<ProcessDetailDrawer {...props} pid={pid} target={{ kind: 'process', pid, processStartedAt: 4000 }} basicProcessInfo={next} />)
    expect(screen.getByRole('tab', { name: '基础' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('actual-attached-graph-stub')).not.toBeInTheDocument()
    expect(screen.getByTestId('process-detail-business-body')).toBe(owner)

    await act(async () => {
      useProcessStore.getState().setProcesses([next])
      useProcessStore.getState().navigateToDetail(next, 'relation-view', useProcessStore.getState().selectionRevision)
    })
    expect(screen.getByRole('tab', { name: '关系视图' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('actual-attached-graph-stub')).toHaveAttribute('data-target-id', String(pid))
  })

  it.each([false, true])('keeps filtered-but-live graph and flow from the full inventory on embedded=%s', async embedded => {
    useScannerStore.setState(state => ({
      processes: [],
      processGenerations: [{ pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal! }],
      scannerStatus: { ...state.scannerStatus, processes: { ready: true, count: 0, error: null } }
    }))
    renderDrawer({ embedded })
    fireEvent.click(screen.getByRole('tab', { name: '关系视图' }))
    expect(await screen.findByTestId('actual-attached-graph-stub')).toBeInTheDocument()
    expect(screen.getByTestId('actual-attached-flow-stub')).toBeInTheDocument()
    expect(screen.queryByTestId('process-relationship-identity-stale')).not.toBeInTheDocument()
    expect(useScannerStore.getState().processes).toEqual([])
  })

  it.each([
    { processGenerations: [] },
    { processGenerations: [{ pid: baseProcessInfo.pid, processStartedAt: 9999 }] }
  ])('withdraws graph and flow on complete-inventory exit or reuse, including scanner failure: %j', async ({ processGenerations }) => {
    useScannerStore.setState(state => ({
      processes: [baseProcessInfo],
      processGenerations: [{ pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal! }],
      scannerStatus: { ...state.scannerStatus, processes: { ready: true, count: 1, error: null } }
    }))
    renderDrawer()
    fireEvent.click(screen.getByRole('tab', { name: '关系视图' }))
    expect(await screen.findByTestId('actual-attached-graph-stub')).toBeInTheDocument()
    await act(async () => { useScannerStore.setState({ processGenerations }) })
    expect(screen.queryByTestId('actual-attached-graph-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('actual-attached-flow-stub')).not.toBeInTheDocument()
    expect(screen.getByTestId('process-relationship-identity-stale')).toHaveAttribute('data-code', 'E_STALE')
    await act(async () => { useScannerStore.getState().setScannerTypeError('processes', 'provider unavailable') })
    expect(useScannerStore.getState().processGenerations).toEqual(processGenerations)
    expect(useScannerStore.getState().scannerStatus.processes.ready).toBe(false)
    expect(screen.queryByTestId('actual-attached-graph-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('actual-attached-flow-stub')).not.toBeInTheDocument()
    expect(screen.getByTestId('process-relationship-identity-stale')).toHaveAttribute('data-code', 'E_STALE')
  })

  it('supports seven-tab keyboard navigation and unmounts graph/flow immediately on PID reuse', async () => {
    useScannerStore.setState(state => ({ processes: [baseProcessInfo], scannerStatus: { ...state.scannerStatus, processes: { ready: true, count: 1, error: null } } }))
    renderDrawer()
    const overview = screen.getByRole('tab', { name: '基础' })
    overview.focus()
    fireEvent.keyDown(overview, { key: 'End' })
    const graphTab = screen.getByRole('tab', { name: '关系视图' })
    expect(graphTab).toHaveFocus()
    expect(graphTab).toHaveAttribute('aria-selected', 'true')
    await act(async () => { useScannerStore.setState({ processes: [{ ...baseProcessInfo, startTimeReal: 9999 }] }) })
    expect(screen.queryByTestId('actual-attached-graph-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('actual-attached-flow-stub')).not.toBeInTheDocument()
    expect(screen.getByTestId('process-relationship-identity-stale')).toHaveAttribute('data-code', 'E_STALE')
    fireEvent.keyDown(graphTab, { key: 'Home' })
    expect(overview).toHaveFocus()
    expect(overview).toHaveAttribute('aria-selected', 'true')
  })

  it.each(['normal', 'reduced'])('announces loading without shifting retained detail in %s motion', async motion => {
    const previousMotion = document.documentElement.getAttribute('data-motion-level')
    await act(async () => { document.documentElement.setAttribute('data-motion-level', motion) })
    try {
      const trustedDetail: ProcessDeepDetail = {
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        name: baseProcessInfo.name,
        commandLine: baseProcessInfo.command,
        processStartedAt: baseProcessInfo.startTimeReal
      }
      let finishDetail: (value: ProcessDeepDetail) => void = () => {
        throw new Error('Pending detail request has not started')
      }
      const pendingDetail = () => new Promise<ProcessDeepDetail>(resolve => {
        finishDetail = resolve
      })
      const fetchDeepDetail = vi.fn().mockImplementationOnce(pendingDetail).mockResolvedValue(trustedDetail)
      renderDrawer({ fetchDeepDetail })

      const body = screen.getByTestId('process-detail-panel')
      const refresh = screen.getByTitle('刷新')
      const expectLoading = () => {
        expect(screen.getByRole('status', { name: /正在加载进程详情/ })).toHaveClass('sr-only')
        expect(refresh).toHaveAttribute('aria-busy', 'true')
        expect(refresh).toHaveClass('bg-surface-700', 'text-accent', 'hover:text-accent')
        expect(refresh.querySelector('[data-icon-token]')).toHaveClass('animate-spin', 'motion-reduce:animate-none')
        expect(screen.getByTestId('process-detail-panel')).toBe(body)
        expect(screen.getByTestId('detail-field-pid')).toHaveTextContent(String(baseProcessInfo.pid))
      }
      expectLoading()
      await act(async () => { finishDetail(trustedDetail) })
      await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'))
      expect(refresh).not.toHaveClass('bg-surface-700')
      expect(screen.queryByRole('status', { name: /正在加载进程详情/ })).not.toBeInTheDocument()
      expect(refresh.querySelector('[data-icon-token]')).not.toHaveClass('animate-spin')

      fetchDeepDetail.mockImplementationOnce(pendingDetail)
      fireEvent.click(refresh)
      expectLoading()
      expect(screen.getByTestId('detail-field-name')).toHaveTextContent(baseProcessInfo.name)
      await act(async () => { finishDetail(trustedDetail) })
      await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'))
      expect(refresh).not.toHaveClass('bg-surface-700')
      expect(screen.getByTestId('process-detail-panel')).toBe(body)
    } finally {
      await act(async () => {
        if (previousMotion === null) document.documentElement.removeAttribute('data-motion-level')
        else document.documentElement.setAttribute('data-motion-level', previousMotion)
      })
    }
  })

  it('PID reuse keeps the requested body read-only and closes a pending termination confirmation', async () => {
    const generationA = { ...baseProcessInfo, name: 'worker-a.exe' }
    const trustedDetail: ProcessDeepDetail = {
      ...staleSystemDetail,
      pid: generationA.pid,
      name: generationA.name,
      commandLine: generationA.command,
      processStartedAt: generationA.startTimeReal
    }
    useScannerStore.setState(state => ({
      processes: [generationA],
      scannerStatus: {
        ...state.scannerStatus,
        processes: { ready: true, count: 1, error: null }
      }
    }))
    const onKillProcess = vi.fn().mockResolvedValue(terminationSuccess)
    const fetchHistory = vi.fn().mockResolvedValue(shortHistory(
      { kind: 'process', pid: generationA.pid, processStartedAt: generationA.startTimeReal! },
      [1],
      [2],
      1
    ))
    renderDrawer({
      target: { kind: 'process', pid: generationA.pid, processStartedAt: generationA.startTimeReal! },
      basicProcessInfo: generationA,
      fetchDeepDetail: vi.fn().mockResolvedValue(trustedDetail),
      fetchHistory,
      onKillProcess
    })

    expect(await screen.findByRole('heading', { name: 'worker-a.exe' })).toBeInTheDocument()
    expect(fetchHistory).toHaveBeenCalledWith({
      kind: 'process',
      pid: generationA.pid,
      processStartedAt: generationA.startTimeReal
    })
    fireEvent.click(await screen.findByRole('button', { name: '结束进程' }))
    expect(screen.getByRole('dialog', { name: '终止进程' })).toBeInTheDocument()

    act(() => {
      useScannerStore.setState(state => ({
        processes: [{ ...generationA, name: 'worker-b.exe', startTimeReal: generationA.startTimeReal! + 1_000 }],
        scannerStatus: {
          ...state.scannerStatus,
          processes: { ready: true, count: 1, error: null }
        }
      }))
    })

    expect(screen.queryByRole('dialog', { name: '终止进程' })).not.toBeInTheDocument()
    expect(screen.getByTestId('process-detail-identity-stale')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'worker-a.exe' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'worker-b.exe' })).not.toBeInTheDocument()
    expect(onKillProcess).not.toHaveBeenCalled()
  })

  it.each([
    ['结束进程', '终止进程'],
    ['结束进程树', '终止进程树'],
  ] as const)('does not rebind a frozen %s confirmation when props switch to a reused PID generation', async (actionLabel, dialogLabel) => {
    const generationA = { ...baseProcessInfo, name: 'worker-a.exe' }
    const generationB = { ...generationA, name: 'worker-b.exe', startTimeReal: generationA.startTimeReal! + 1_000 }
    const fetchDeepDetail = vi.fn(async (_pid: number, _force?: boolean, processStartedAt?: number): Promise<ProcessDeepDetail> => ({
      ...staleSystemDetail,
      pid: generationA.pid,
      name: processStartedAt === generationA.startTimeReal ? generationA.name : generationB.name,
      commandLine: processStartedAt === generationA.startTimeReal ? generationA.command : generationB.command,
      processStartedAt,
      children: [{ pid: 4321, name: 'child.exe', cpuPercent: 0, memoryMB: 1 }],
      requiresElevation: false,
    }))
    const fetchHistory = vi.fn(async (target: typeof terminationTarget) => shortHistory(target, [], [], target.processStartedAt))
    const onKillProcess = vi.fn(async (target: typeof terminationTarget) => ({ ...terminationSuccess, target }))
    const onKillTree = vi.fn(async (target: typeof terminationTarget) => ({ ...terminationSuccess, target }))
    const props = renderDrawer({
      target: { kind: 'process', pid: generationA.pid, processStartedAt: generationA.startTimeReal! },
      basicProcessInfo: generationA,
      fetchDeepDetail,
      fetchHistory,
      onKillProcess,
      onKillTree,
    })

    fireEvent.click(await screen.findByRole('button', { name: actionLabel }))
    expect(screen.getByRole('dialog', { name: dialogLabel })).toBeInTheDocument()

    props.rerender(<ProcessDetailDrawer
      {...props}
      target={{ kind: 'process', pid: generationB.pid, processStartedAt: generationB.startTimeReal! }}
      basicProcessInfo={generationB}
    />)
    const reboundDialog = await screen.findByRole('dialog', { name: dialogLabel })
    const buttons = within(reboundDialog).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    await act(async () => { await Promise.resolve() })
    expect(onKillProcess).not.toHaveBeenCalled()
    expect(onKillTree).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('surfaces a typed stale termination result instead of collapsing it to a generic failure', async () => {
    const process = { ...baseProcessInfo, name: 'worker.exe' }
    useScannerStore.setState(state => ({
      processes: [process],
      scannerStatus: {
        ...state.scannerStatus,
        processes: { ready: true, count: 1, error: null }
      }
    }))
    const onKillProcess = vi.fn().mockResolvedValue({
      ...terminationFailure,
      target: { kind: 'process', pid: process.pid, processStartedAt: process.startTimeReal! }
    })
    renderDrawer({
      basicProcessInfo: process,
      target: { kind: 'process', pid: process.pid, processStartedAt: process.startTimeReal! },
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: process.pid,
        name: process.name,
        processStartedAt: process.startTimeReal,
        requiresElevation: false
      }),
      onKillProcess
    })

    fireEvent.click(await screen.findByRole('button', { name: '结束进程' }))
    const confirm = screen.getByRole('dialog', { name: '终止进程' })
    const buttons = within(confirm).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'error',
      'E_STALE: Process generation is stale or unavailable.'
    ))
  })

  it('在 deep detail 不可用时仍渲染基础信息与权限提示', async () => {
    const props = renderDrawer()

    expect(await screen.findByTestId('process-detail-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-error-only')).not.toBeInTheDocument()
    expect(screen.getByTestId('detail-field-name')).toHaveTextContent('svchost.exe')
    expect(screen.getByTestId('detail-field-pid')).toHaveTextContent('9148')
    expect(screen.getByTestId('permission-notice')).toBeInTheDocument()

    expect(props.fetchDeepDetail).toHaveBeenCalledTimes(1)
    expect(props.fetchDeepDetail).toHaveBeenCalledWith(baseProcessInfo.pid, false, baseProcessInfo.startTimeReal, expect.any(AbortSignal))
    expect(props.probeAccess).toHaveBeenCalledTimes(1)
  })

  it('权限探针未结算时也会让历史不可用终态退出全局忙碌', async () => {
    const probeAccess = vi.fn(() => new Promise<AccessReport>(() => undefined))
    const fetchDeepDetail = vi.fn().mockResolvedValue({
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      name: baseProcessInfo.name,
      commandLine: baseProcessInfo.command,
      processStartedAt: baseProcessInfo.startTimeReal,
      cpuPercent: 12.5,
      memoryRSS: 256,
      memoryVMS: 512,
      threadCount: 8,
      handleCount: 90,
      ioReadBytes: 1_024,
      ioWriteBytes: 2_048,
      requiresElevation: true,
    })
    const fetchHistory = vi.fn().mockResolvedValue({
      target: terminationTarget,
      available: false,
      revision: 0,
      cpuHistory: [],
      memoryHistory: [],
      unavailableReason: 'generation-not-sampled',
    })
    renderDrawer({
      fetchDeepDetail,
      fetchHistory,
      probeAccess,
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    await waitFor(() => expect(probeAccess).toHaveBeenCalledTimes(1))

    expect(screen.getAllByText('12.5%').length).toBeGreaterThan(0)
    expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('aria-busy', 'false')
    const terminalNotice = screen.getByTestId('process-detail-refresh-degraded')
    expect(terminalNotice).toHaveAttribute('data-code', 'E_HISTORY_UNAVAILABLE')
    expect(terminalNotice).toHaveTextContent('暂无历史样本')
    expect(terminalNotice).not.toHaveTextContent('目标进程数据不可用')
    expect(screen.queryByText('正在刷新，暂时保留已有探针结果')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchDeepDetail).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(probeAccess).toHaveBeenCalledTimes(2))

    expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('aria-busy', 'false')
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveTextContent('暂无历史样本')
    expect(screen.queryByText('正在刷新，暂时保留已有探针结果')).not.toBeInTheDocument()
  })

  it('同一进程代际的空刷新保留可信详情并显示 typed degraded', async () => {
    const trustedDetail: ProcessDeepDetail = {
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      name: 'trusted-detail.exe',
      commandLine: 'trusted-detail.exe --serve',
      processStartedAt: baseProcessInfo.startTimeReal
    }
    const fetchDeepDetail = vi.fn()
      .mockResolvedValueOnce(trustedDetail)
      .mockResolvedValueOnce(null)
    renderDrawer({ fetchDeepDetail })

    expect(await screen.findByRole('heading', { name: 'trusted-detail.exe' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))

    const degraded = await screen.findByTestId('process-detail-refresh-degraded')
    expect(degraded).toHaveAttribute('data-code', 'E_REFRESH_DEGRADED')
    expect(screen.getByRole('heading', { name: 'trusted-detail.exe' })).toBeInTheDocument()
    expect(fetchDeepDetail).toHaveBeenNthCalledWith(
      2,
      baseProcessInfo.pid,
      true,
      baseProcessInfo.startTimeReal,
      expect.any(AbortSignal)
    )
  })

  it('同一进程代际的拒绝刷新保留可信详情并显示 provider code', async () => {
    const trustedDetail: ProcessDeepDetail = {
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      name: 'trusted-detail.exe',
      commandLine: 'trusted-detail.exe --serve',
      processStartedAt: baseProcessInfo.startTimeReal
    }
    const fetchDeepDetail = vi.fn()
      .mockResolvedValueOnce(trustedDetail)
      .mockRejectedValueOnce(new Error('E_PROVIDER_TIMEOUT: deep detail unavailable'))
    renderDrawer({ fetchDeepDetail })

    expect(await screen.findByRole('heading', { name: 'trusted-detail.exe' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))

    const degraded = await screen.findByTestId('process-detail-refresh-degraded')
    expect(degraded).toHaveAttribute('data-code', 'E_PROVIDER_TIMEOUT')
    expect(screen.getByRole('heading', { name: 'trusted-detail.exe' })).toBeInTheDocument()
  })

  it('同一进程代际的连接探针降级保留上一份可信连接正文', async () => {
    const trustedConnection = {
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1',
      localPort: 3100,
      remoteAddress: '127.0.0.1',
      remotePort: 4100,
      state: 'Established'
    }
    const fetchConnections = vi.fn()
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        connections: [trustedConnection],
        available: true,
        source: 'powershell',
        triedAt: 1
      })
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        connections: [],
        available: false,
        source: 'powershell',
        triedAt: 2,
        unavailableReason: 'timeout'
      })
    renderDrawer({ fetchConnections })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(await screen.findByText(/3100/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))

    expect(screen.getByText(/3100/)).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_CONNECTIONS_UNAVAILABLE')
  })

  it('同一进程代际的模块探针降级保留上一份可信模块正文', async () => {
    const fetchModules = vi.fn()
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        modules: [{ name: 'trusted.dll', path: 'C:/trusted.dll', sizeKB: 64 }],
        available: true,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 1
      })
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        modules: [],
        available: false,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 2,
        unavailableReason: 'timeout'
      })
    renderDrawer({ fetchModules })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '模块' }))
    expect(await screen.findByText('trusted.dll')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchModules).toHaveBeenCalledTimes(2))

    expect(screen.getByText('trusted.dll')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_MODULES_UNAVAILABLE')
  })

  it('同一进程代际的权限探针拒绝保留上一份可信权限元数据', async () => {
    const probeAccess = vi.fn()
      .mockResolvedValueOnce(accessDeniedReport)
      .mockRejectedValueOnce(new Error('E_ACCESS_PROBE_FAILED: provider unavailable'))
    renderDrawer({ probeAccess })
    expect(await screen.findByTestId('permission-notice')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(probeAccess).toHaveBeenCalledTimes(2))

    expect(screen.getByTestId('permission-notice')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_ACCESS_PROBE_FAILED')
  })

  it('同一进程代际的24h历史拒绝保留上一份可信历史正文', async () => {
    const firstFetch = vi.fn().mockResolvedValue(processHistory24h)
    const props = renderDrawer({ fetchHistory24h: firstFetch })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    const panel = await screen.findByTestId('process-detail-history-24h')
    expect(within(panel).getByText('采样点 2')).toBeInTheDocument()

    const rejectedFetch = vi.fn().mockRejectedValue(new Error('E_HISTORY_UNAVAILABLE: provider unavailable'))
    props.rerender(<ProcessDetailDrawer {...props} fetchHistory24h={rejectedFetch} />)
    await waitFor(() => expect(rejectedFetch).toHaveBeenCalledTimes(1))

    expect(within(panel).getByText('采样点 2')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_HISTORY_UNAVAILABLE')
  })

  it('短历史缺失或旧 revision 不覆盖同代际可信曲线', async () => {
    const fetchHistory = vi.fn()
      .mockResolvedValueOnce({
        target: terminationTarget,
        available: true,
        revision: 2,
        cpuHistory: [10, 20],
        memoryHistory: [100, 120]
      })
      .mockResolvedValueOnce({
        target: terminationTarget,
        available: false,
        revision: 3,
        cpuHistory: [],
        memoryHistory: [],
        unavailableReason: 'generation-not-sampled'
      })
      .mockResolvedValueOnce({
        target: terminationTarget,
        available: true,
        revision: 1,
        cpuHistory: [1, 5],
        memoryHistory: [10, 20]
      })
    renderDrawer({ fetchHistory })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    expect(await screen.findByText('20.0%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(2))
    expect(screen.getByText('20.0%')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_HISTORY_UNAVAILABLE')

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(3))
    expect(screen.getByText('20.0%')).toBeInTheDocument()
    expect(screen.queryByText('5.0%')).not.toBeInTheDocument()
  })

  it('以同代际基础快照回填不可用的 CPU、RSS、线程和句柄，不伪造其他字段', async () => {
    const snapshot: ProcessInfo = {
      ...baseProcessInfo,
      threadCount: 9,
      handleCount: 78
    }
    renderDrawer({
      basicProcessInfo: snapshot,
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        availability: {
          state: 'partial',
          source: 'powershell',
          unavailableFields: ['cpuPercent', 'memoryRSS', 'memoryVMS', 'threadCount', 'handleCount', 'ioReadBytes'],
          triedAt: 1
        }
      })
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))

    const panel = await screen.findByTestId('process-detail-history-24h')
    expect(within(panel).getByRole('button', { name: /^CPU 1\.2%$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^RSS 128 MB$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^句柄 78$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^线程 9$/ })).toBeInTheDocument()
    expect(screen.getAllByText('不可用').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('0.0%')).not.toBeInTheDocument()
  })

  it('does not promote cold basic CPU and RSS zeros into observed metrics', async () => {
    renderDrawer({
      basicProcessInfo: { ...baseProcessInfo, cpu: 0, memory: 0 },
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        availability: { state: 'partial', source: 'powershell', unavailableFields: ['cpuPercent', 'memoryRSS'], triedAt: 1 }
      })
    })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    const panel = await screen.findByTestId('process-detail-history-24h')
    expect(within(panel).getByRole('button', { name: 'CPU 不可用' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'RSS 不可用' })).toBeInTheDocument()
  })

  it('preserves an observed deep CPU zero', async () => {
    renderDrawer({ fetchDeepDetail: vi.fn().mockResolvedValue({
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      processStartedAt: baseProcessInfo.startTimeReal,
      cpuPercent: 0,
      availability: { state: 'partial', source: 'powershell', unavailableFields: ['memoryVMS'], triedAt: 1 }
    }) })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    expect(within(await screen.findByTestId('process-detail-history-24h')).getByRole('button', { name: 'CPU 0.0%' })).toBeInTheDocument()
  })

  it('不使用已退出进程的基础快照回填当前资源值', async () => {
    const staleSnapshot: ProcessInfo = {
      ...baseProcessInfo,
      threadCount: 9,
      handleCount: 78
    }
    useScannerStore.setState(state => ({
      processes: [{ ...staleSnapshot, startTimeReal: staleSnapshot.startTimeReal! + 1_000 }],
      scannerStatus: {
        ...state.scannerStatus,
        processes: { ready: true, count: 1, error: null }
      }
    }))
    renderDrawer({ basicProcessInfo: staleSnapshot })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    const panel = await screen.findByTestId('process-detail-history-24h')

    expect(within(panel).getByRole('button', { name: /^CPU 不可用$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^RSS 不可用$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^句柄 不可用$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^线程 不可用$/ })).toBeInTheDocument()
  })

  it('不把 RSS 基础快照冒充为 VMS', async () => {
    renderDrawer()

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))

    const vmsField = screen.getByText('内存（VMS）').closest('div')
    expect(vmsField).toHaveTextContent('不可用')
    expect(vmsField).not.toHaveTextContent('128 MB')
  })

  it('将探针不可用与管理员权限不足分别显示', async () => {
    const fetchEnvironment = vi.fn().mockResolvedValue({
      pid: baseProcessInfo.pid,
      variables: {},
      available: false,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
      unavailableReason: 'timeout',
      retryable: true,
      recommendation: 'refresh-processes',
      processStartedAt: baseProcessInfo.startTimeReal
    })
    const fetchModules = vi.fn().mockResolvedValue({
      pid: baseProcessInfo.pid,
      modules: [],
      available: false,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
      unavailableReason: 'timeout'
    })
    renderDrawer({
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        name: baseProcessInfo.name,
        commandLine: baseProcessInfo.command
      }),
      fetchEnvironment,
      fetchModules
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    await waitFor(() => expect(fetchEnvironment).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('需要管理员权限才能查看该进程的环境变量，当前显示的是当前用户环境变量')).not.toBeInTheDocument()
    const environmentNotice = screen.getByTestId('process-probe-notice')
    expect(environmentNotice).toHaveAttribute('data-probe-state', 'unavailable')
    expect(environmentNotice).toHaveAttribute('data-probe-reason', 'timeout')
    expect(environmentNotice).toHaveTextContent('powershell')
    expect(environmentNotice).toHaveTextContent(String(baseProcessInfo.startTimeReal))

    fireEvent.click(screen.getByRole('tab', { name: '模块' }))
    await waitFor(() => expect(fetchModules).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('需要管理员权限才能查看该进程的已加载模块')).not.toBeInTheDocument()
    expect(screen.getByText('不可用')).toBeInTheDocument()
  })

  it('将 provider-unsupported 环境终态显示为非忙碌且不重复全局降级', async () => {
    const fetchEnvironment = vi.fn().mockResolvedValue({
      pid: baseProcessInfo.pid,
      processStartedAt: baseProcessInfo.startTimeReal,
      variables: {},
      available: false,
      requiresElevation: false,
      source: 'snapshot',
      triedAt: 1,
      unavailableReason: 'provider-unsupported',
      retryable: false,
      recommendation: 'inspect-launch-configuration'
    })
    renderDrawer({ fetchEnvironment })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    await waitFor(() => expect(fetchEnvironment).toHaveBeenCalledTimes(1))

    const notice = await screen.findByTestId('process-probe-notice')
    expect(notice).toHaveAttribute('data-probe-state', 'unavailable')
    expect(notice).toHaveAttribute('data-probe-reason', 'provider-unsupported')
    expect(notice).toHaveAttribute('aria-busy', 'false')
    expect(notice).toHaveTextContent('E_ENVIRONMENT_UNAVAILABLE · provider-unsupported')
    expect(notice).toHaveTextContent('请检查启动命令或项目配置，也可在终端中检查目标环境。')
    expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('aria-busy', 'false')
    expect(within(notice).queryByRole('status', { name: '加载中' })).not.toBeInTheDocument()
    expect(within(notice).queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('process-detail-refresh-degraded')).not.toBeInTheDocument()
    expect(screen.queryByText('正在刷新，暂时保留已有探针结果')).not.toBeInTheDocument()
  })

  it('环境刷新 provider-unsupported 终态保留同代际可信正文并退出全局忙碌', async () => {
    const fetchEnvironment = vi.fn()
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        variables: { TRUSTED_ENV: 'kept' },
        available: true,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 1
      })
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        variables: {},
        available: false,
        requiresElevation: false,
        source: 'snapshot',
        triedAt: 2,
        unavailableReason: 'provider-unsupported',
        retryable: false,
        recommendation: 'inspect-launch-configuration'
      })
    const fetchDeepDetail = vi.fn().mockResolvedValue({
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      processStartedAt: baseProcessInfo.startTimeReal,
      name: baseProcessInfo.name,
      commandLine: baseProcessInfo.command,
      requiresElevation: false
    })
    renderDrawer({ fetchEnvironment, fetchDeepDetail })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    expect(await screen.findByText('TRUSTED_ENV')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchEnvironment).toHaveBeenCalledTimes(2))

    expect(screen.getByText('TRUSTED_ENV')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('aria-busy', 'false')
    const terminalNotice = screen.getByTestId('process-probe-notice')
    expect(terminalNotice).toHaveAttribute('data-probe-reason', 'provider-unsupported')
    expect(terminalNotice).toHaveAttribute('aria-busy', 'false')
    expect(terminalNotice).toHaveTextContent('E_ENVIRONMENT_UNAVAILABLE · provider-unsupported')
    expect(terminalNotice).toHaveTextContent('请检查启动命令或项目配置，也可在终端中检查目标环境。')
    expect(screen.getByTestId('process-environment-retained-snapshot')).toHaveTextContent(
      '显示上次可信快照；本次刷新失败。'
    )
    expect(screen.queryByTestId('process-detail-refresh-degraded')).not.toBeInTheDocument()
    expect(screen.queryByText('正在刷新，暂时保留已有探针结果')).not.toBeInTheDocument()
  })

  it('环境刷新超时保留可信正文但不误称提供程序不支持', async () => {
    const fetchEnvironment = vi.fn()
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        variables: { TRUSTED_ENV: 'kept' },
        available: true,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 1
      })
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        variables: {},
        available: false,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 2,
        unavailableReason: 'timeout',
        retryable: true,
        recommendation: 'refresh-processes'
      })
    renderDrawer({ fetchEnvironment })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    expect(await screen.findByText('TRUSTED_ENV')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchEnvironment).toHaveBeenCalledTimes(2))

    expect(screen.getByText('TRUSTED_ENV')).toBeInTheDocument()
    expect(screen.getByTestId('process-probe-notice')).toHaveAttribute('data-probe-reason', 'timeout')
    const retained = screen.getByTestId('process-environment-retained-snapshot')
    expect(retained).toHaveTextContent('本次刷新失败')
    expect(retained).not.toHaveTextContent('提供程序不支持')
  })

  it('环境探针未结算时手动刷新也会在核心详情结算后退出全局忙碌', async () => {
    const fetchEnvironment = vi.fn()
      .mockResolvedValueOnce({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        variables: { TRUSTED_ENV: 'kept' },
        available: true,
        requiresElevation: false,
        source: 'powershell',
        triedAt: 1
      })
      .mockImplementationOnce(() => new Promise<never>(() => undefined))
    const fetchDeepDetail = vi.fn().mockResolvedValue({
      ...staleSystemDetail,
      pid: baseProcessInfo.pid,
      name: baseProcessInfo.name,
      commandLine: baseProcessInfo.command,
      processStartedAt: baseProcessInfo.startTimeReal,
      requiresElevation: false,
    })
    renderDrawer({ fetchDeepDetail, fetchEnvironment })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    expect(await screen.findByText('TRUSTED_ENV')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchDeepDetail).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(fetchEnvironment).toHaveBeenCalledTimes(2))

    expect(screen.getByText('TRUSTED_ENV')).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-dialog')).toHaveAttribute('aria-busy', 'false')
    expect(screen.getByTestId('process-probe-notice')).toHaveAttribute('aria-busy', 'true')
  })

  it('真实连接结果不会被深层详情的空占位覆盖', async () => {
    const fetchConnections = vi.fn().mockResolvedValue({
      pid: baseProcessInfo.pid,
      processStartedAt: baseProcessInfo.startTimeReal,
      connections: [{
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        localPort: 3000,
        remoteAddress: '127.0.0.1',
        remotePort: 50000,
        state: 'Established'
      }],
      available: true,
      source: 'powershell',
      triedAt: 1
    })
    renderDrawer({
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        name: baseProcessInfo.name,
        commandLine: baseProcessInfo.command,
        networkConnections: []
      }),
      fetchConnections
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('tab', { name: '网络 (1)' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '基础' }))
    expect(screen.getAllByText('1 个网络连接')).toHaveLength(2)
  })

  it('使用当前进程代际打开原有独立详情窗口', async () => {
    const openPopout = vi.fn(async () => undefined)
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, listPopouts: vi.fn(async () => []) } }
    })
    renderDrawer()

    await screen.findByTestId('process-detail-panel')
    expect(screen.queryByTestId('process-detail-detach-popout')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('process-detail-independent-window'))

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith(
      'process-detail',
      `pid:${baseProcessInfo.pid}`,
      {
        kind: 'process',
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal
      }
    ))
  })

  it('支持从权限提示中重试和请求管理员重启', async () => {
    const props = renderDrawer()

    await screen.findByTestId('permission-notice')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await waitFor(() => {
      expect(props.fetchDeepDetail).toHaveBeenCalledTimes(2)
      expect(props.fetchDeepDetail).toHaveBeenLastCalledWith(baseProcessInfo.pid, true, baseProcessInfo.startTimeReal, expect.any(AbortSignal))
      expect(props.probeAccess).toHaveBeenCalledTimes(2)
    })

    fireEvent.click(screen.getByRole('button', { name: '以管理员身份重启' }))

    await waitFor(() => {
      expect(props.onRelaunchAsAdmin).toHaveBeenCalledTimes(1)
    })
  })

  it('在资源页加载真实 24h 历史并支持指标切换', async () => {
    const fetchHistory24h = vi.fn().mockResolvedValue(processHistory24h)
    const props = renderDrawer({ fetchHistory24h })

    expect(await screen.findByTestId('process-detail-panel')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '资源' }))

    await waitFor(() => {
      expect(props.fetchHistory24h).toHaveBeenCalledWith({
        name: 'svchost.exe',
        workingDir: 'C:/Windows/System32',
      })
    })

    const panel = await screen.findByTestId('process-detail-history-24h')
    expect(within(panel).getByText('24 小时趋势')).toBeInTheDocument()
    expect(within(panel).getByText('采样点 2')).toBeInTheDocument()
    expect(within(panel).getByTestId('process-detail-history-24h-chart')).toHaveAttribute('data-latest', '2.5')

    fireEvent.click(within(panel).getByRole('button', { name: /^RSS 128 MB$/ }))
    expect(within(panel).getByTestId('process-detail-history-24h-chart')).toHaveAttribute('data-latest', '144')

    fireEvent.click(within(panel).getByRole('button', { name: /^句柄 不可用$/ }))
    expect(within(panel).getByTestId('process-detail-history-24h-chart')).toHaveAttribute('data-latest', '52')
  })

  it.each(['data', 'empty', 'error'] as const)('keeps the history state frame while the initial request settles as %s', async outcome => {
    let resolveHistory!: (history: ProcessHistory) => void
    let rejectHistory!: (error: Error) => void
    const fetchHistory24h = vi.fn(() => new Promise<ProcessHistory>((resolve, reject) => {
      resolveHistory = resolve
      rejectHistory = reject
    }))
    renderDrawer({ fetchHistory24h })
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    await waitFor(() => expect(fetchHistory24h).toHaveBeenCalledOnce())
    const state = screen.getByTestId('process-detail-history-24h-state')
    const initialClasses = state.className
    expect(state).toHaveClass('h-[108px]', 'min-h-[108px]', 'max-h-[108px]', 'overflow-y-auto', '[scrollbar-gutter:stable]')
    expect(state).toHaveAttribute('role', 'region')
    expect(state).toHaveAttribute('tabindex', '0')
    expect(within(state).getByText('正在加载 24 小时趋势...')).toBeInTheDocument()
    expect(within(state).queryByTestId('process-detail-history-24h-chart')).not.toBeInTheDocument()

    const failure = `E_HISTORY_UNAVAILABLE: ${'provider detail '.repeat(80)}`.trim()
    await act(async () => {
      if (outcome === 'error') rejectHistory(new Error(failure))
      else resolveHistory(outcome === 'empty' ? { ...processHistory24h, points: [] } : processHistory24h)
    })

    expect(screen.getByTestId('process-detail-history-24h-state')).toBe(state)
    expect(state.className).toBe(initialClasses)
    expect(state).not.toHaveAttribute('style')
    expect(within(state).queryByText('正在加载 24 小时趋势...')).not.toBeInTheDocument()
    if (outcome === 'error') {
      expect(state).toHaveTextContent(failure)
      expect(within(state).queryByTestId('process-detail-history-24h-chart')).not.toBeInTheDocument()
    } else {
      const chart = within(state).getByTestId('process-detail-history-24h-chart')
      expect(chart).toHaveAttribute('height', '108')
      if (outcome === 'empty') expect(chart).toHaveAttribute('aria-label', '24小时历史不可用')
      else expect(chart).toHaveAttribute('data-latest', '2.5')
    }
    state.focus()
    expect(state).toHaveFocus()
  })

  it.each(['data', 'empty', 'error'] as const)('retains the history chart and fixed frame through a delayed %s refresh', async outcome => {
    const props = renderDrawer()
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    await screen.findByText('采样点 2')
    const state = screen.getByTestId('process-detail-history-24h-state')
    const chart = within(state).getByTestId('process-detail-history-24h-chart')
    const initialClasses = state.className
    let resolveHistory!: (history: ProcessHistory) => void
    let rejectHistory!: (error: Error) => void
    const fetchHistory24h = vi.fn(() => new Promise<ProcessHistory>((resolve, reject) => {
      resolveHistory = resolve
      rejectHistory = reject
    }))
    props.rerender(<ProcessDetailDrawer {...props} fetchHistory24h={fetchHistory24h} />)
    await waitFor(() => expect(fetchHistory24h).toHaveBeenCalledOnce())
    expect(within(state).getByTestId('process-detail-history-24h-chart')).toBe(chart)
    expect(chart).toHaveAttribute('data-latest', '2.5')
    expect(within(state).queryByText('正在加载 24 小时趋势...')).not.toBeInTheDocument()

    const failure = 'E_HISTORY_UNAVAILABLE: refresh denied'
    await act(async () => {
      if (outcome === 'error') rejectHistory(new Error(failure))
      else resolveHistory(outcome === 'empty' ? { ...processHistory24h, points: [] } : processHistory24h)
    })
    expect(screen.getByTestId('process-detail-history-24h-state')).toBe(state)
    expect(state.className).toBe(initialClasses)
    expect(state).not.toHaveAttribute('style')
    expect(within(state).getByTestId('process-detail-history-24h-chart')).toBe(chart)
    if (outcome === 'error') {
      expect(state).toHaveTextContent(failure)
      expect(chart).toHaveAttribute('data-latest', '2.5')
      expect(screen.getByText('采样点 2')).toBeInTheDocument()
    } else if (outcome === 'empty') {
      expect(chart).toHaveAttribute('aria-label', '24小时历史不可用')
    } else {
      expect(chart).toHaveAttribute('data-latest', '2.5')
    }
  })

  it('keeps long history identity and changing metrics in separate fixed scroll rows without changing the privacy selector', async () => {
    const props = renderDrawer()
    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    const panel = await screen.findByTestId('process-detail-history-24h')
    const header = panel.firstElementChild
    const identitySelector = ':scope > div:first-child > div:first-child > span:last-child'
    const identity = panel.querySelector<HTMLSpanElement>(identitySelector)
    if (!identity) throw new Error('history privacy identity selector missing')
    expect(panel.querySelectorAll(identitySelector)).toHaveLength(1)
    expect(identity).toHaveClass('block', 'h-8', 'min-w-0', 'max-w-full', 'overflow-x-auto', 'whitespace-nowrap')
    expect(identity).not.toHaveClass('break-all')
    expect(header).toHaveClass('grid', 'min-w-0')
    const metricGroup = within(panel).getByRole('group', { name: '选择 24 小时趋势指标' })
    expect(metricGroup).toHaveClass('h-10', 'min-w-0', 'max-w-full', 'flex-nowrap', 'overflow-x-auto')

    const snapshot: ProcessInfo = {
      ...baseProcessInfo,
      name: `${'long-process-name-'.repeat(20)}.exe`,
      workingDir: `D:/${'complete-directory/'.repeat(30)}`,
      cpu: 100000,
      memory: 999999999,
      handleCount: 999999999,
      threadCount: 999999999
    }
    props.rerender(<ProcessDetailDrawer {...props} basicProcessInfo={snapshot} />)
    expect(panel.querySelector(identitySelector)).toBe(identity)
    expect(identity.textContent).toBe(`${snapshot.name} · ${snapshot.workingDir}`)
    expect(panel.firstElementChild).toBe(header)
    identity.focus()
    expect(identity).toHaveFocus()
    const buttons = within(metricGroup).getAllByRole('button')
    expect(buttons).toHaveLength(4)
    for (const button of buttons) {
      expect(button).toHaveClass('shrink-0', 'whitespace-nowrap')
      button.focus()
      expect(button).toHaveFocus()
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-pressed', 'true')
    }
    expect(buttons.map(button => button.textContent)).toEqual([
      'CPU100000.0%', 'RSS999999999 MB', '句柄999999999', '线程999999999'
    ])
  })

  it('24h 历史使用扫描器工作目录而不是可执行文件父目录', async () => {
    const fetchHistory24h = vi.fn().mockResolvedValue(processHistory24h)
    renderDrawer({
      basicProcessInfo: { ...baseProcessInfo, workingDir: 'D:/sampler-key' },
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        name: baseProcessInfo.name,
        workingDirectory: 'C:/exe-parent'
      }),
      fetchHistory24h
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))

    await waitFor(() => expect(fetchHistory24h).toHaveBeenCalledWith({
      name: baseProcessInfo.name,
      workingDir: 'D:/sampler-key'
    }))
    expect(fetchHistory24h).not.toHaveBeenCalledWith(expect.objectContaining({
      workingDir: 'C:/exe-parent'
    }))
  })

  it('无历史采样时四个指标选择器仍显示当前精确快照值', async () => {
    const snapshot: ProcessInfo = {
      ...baseProcessInfo,
      cpu: 12.3,
      memory: 456,
      handleCount: 78,
      threadCount: 9
    }
    renderDrawer({
      basicProcessInfo: snapshot,
      fetchHistory24h: vi.fn().mockResolvedValue({ ...processHistory24h, points: [] })
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    const panel = await screen.findByTestId('process-detail-history-24h')
    await waitFor(() => expect(within(panel).getByTestId('process-detail-history-24h-chart')).toHaveAttribute('aria-label', '24小时历史不可用'))

    expect(within(panel).getByRole('button', { name: /^CPU 12\.3%$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^RSS 456 MB$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^句柄 78$/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /^线程 9$/ })).toBeInTheDocument()
  })

  it('切换 PID 时在新请求完成前清除上一进程的深层详情', async () => {
    const nextProcess: ProcessInfo = {
      ...baseProcessInfo,
      pid: 57076,
      name: 'electron.exe',
      command: 'electron out/main/index.js --remote-debugging-port=9223',
    }
    const fetchDeepDetail = vi.fn()
      .mockImplementationOnce(async () => staleSystemDetail)
      .mockImplementationOnce(() => new Promise<ProcessDeepDetail | null>(() => undefined))
    const fetchHistory = vi.fn()
      .mockImplementationOnce(async () => shortHistory({
        kind: 'process',
        pid: 4,
        processStartedAt: baseProcessInfo.startTimeReal!,
      }))
      .mockImplementationOnce(() => new Promise<ReturnType<typeof shortHistory>>(() => undefined))
    const props: ComponentProps<typeof ProcessDetailDrawer> = {
      pid: 4,
      target: { kind: 'process', pid: 4, processStartedAt: baseProcessInfo.startTimeReal! },
      basicProcessInfo: { ...baseProcessInfo, pid: 4, name: 'System', command: 'System' },
      onClose: vi.fn(),
      fetchDeepDetail,
      probeAccess: vi.fn().mockResolvedValue(accessDeniedReport),
      fetchConnections: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, connections: [], available: true, source: 'powershell', triedAt: 1 }),
      fetchEnvironment: vi.fn().mockResolvedValue({ pid: 4, variables: {}, available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      fetchRelationship: vi.fn().mockResolvedValue({ target: { ...terminationTarget, pid: 4 }, available: false, failure: { code: 'E_PERMISSION', retryable: false, reason: 'Relationship fixture is restricted.' } }),
      fetchHistory,
      fetchHistory24h: vi.fn().mockResolvedValue(processHistory24h),
      fetchModules: vi.fn().mockResolvedValue({ pid: 4, modules: [], available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      onRelaunchAsAdmin: vi.fn().mockResolvedValue({ ok: true }),
      onKillProcess: vi.fn().mockResolvedValue(terminationFailure),
      onKillTree: vi.fn().mockResolvedValue(terminationFailure),
      onSetPriority: vi.fn().mockResolvedValue(false),
      onOpenFileLocation: vi.fn().mockResolvedValue(undefined),
    }
    const { rerender } = render(<ProcessDetailDrawer {...props} />)

    await waitFor(() => expect(screen.getByTestId('detail-field-name')).toHaveTextContent('System'))
    act(() => {
      rerender(<ProcessDetailDrawer
        {...props}
        pid={nextProcess.pid}
        target={{ kind: 'process', pid: nextProcess.pid, processStartedAt: nextProcess.startTimeReal! }}
        basicProcessInfo={nextProcess}
      />)
    })

    const nextPanel = document.querySelector('[data-vm-surface="detail-drawer"]')
    expect(nextPanel).toBeInstanceOf(HTMLElement)
    expect(nextPanel).toHaveAttribute('data-vm-pid', '57076')
    expect(screen.getByRole('heading', { name: 'electron.exe' })).toBeInTheDocument()
    expect(screen.getByText('PID: 57076')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: /正在加载进程详情/ })).toBeInTheDocument()
    expect(screen.getByTestId('process-detail-refresh')).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText('System', { exact: true })).not.toBeInTheDocument()
  })

  it('同一 PID 代际变化时取消旧请求并拒绝旧详情回写', async () => {
    let resolveOld!: (value: ProcessDeepDetail) => void
    const fetchDeepDetail = vi.fn()
      .mockImplementationOnce((_pid, _force, _generation, signal: AbortSignal) => new Promise<ProcessDeepDetail>((resolve, reject) => {
        resolveOld = resolve
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      }))
      .mockImplementationOnce(() => new Promise<ProcessDeepDetail | null>(() => undefined))
    const props: ComponentProps<typeof ProcessDetailDrawer> = {
      pid: baseProcessInfo.pid,
      target: { kind: 'process', pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal! },
      basicProcessInfo: baseProcessInfo,
      onClose: vi.fn(),
      fetchDeepDetail,
      probeAccess: vi.fn().mockResolvedValue(accessDeniedReport),
      fetchConnections: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, connections: [], available: true, source: 'powershell', triedAt: 1 }),
      fetchEnvironment: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, variables: {}, available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      fetchRelationship: vi.fn().mockResolvedValue({ target: terminationTarget, available: false, failure: { code: 'E_PERMISSION', retryable: false, reason: 'Relationship fixture is restricted.' } }),
      fetchHistory: vi.fn().mockResolvedValue(shortHistory()),
      fetchHistory24h: vi.fn().mockResolvedValue(processHistory24h),
      fetchModules: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, modules: [], available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      onRelaunchAsAdmin: vi.fn().mockResolvedValue({ ok: true }),
      onKillProcess: vi.fn().mockResolvedValue(terminationFailure),
      onKillTree: vi.fn().mockResolvedValue(terminationFailure),
      onSetPriority: vi.fn().mockResolvedValue(false),
      onOpenFileLocation: vi.fn().mockResolvedValue(undefined),
    }
    const { rerender } = render(<ProcessDetailDrawer {...props} />)

    await waitFor(() => expect(fetchDeepDetail).toHaveBeenCalledTimes(1))
    const oldSignal = fetchDeepDetail.mock.calls[0]![3] as AbortSignal
    const nextGeneration = baseProcessInfo.startTimeReal! + 1_000
    act(() => {
      rerender(<ProcessDetailDrawer
        {...props}
        target={{ kind: 'process', pid: baseProcessInfo.pid, processStartedAt: nextGeneration }}
        basicProcessInfo={{ ...baseProcessInfo, startTimeReal: nextGeneration }}
      />)
    })

    expect(oldSignal.aborted).toBe(true)
    await act(async () => {
      resolveOld({ ...staleSystemDetail, pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal })
    })
    expect(screen.queryByText('System', { exact: true })).not.toBeInTheDocument()
  })

  it('关闭详情时取消手动刷新触发的全部进程探针', async () => {
    const seenSignals: AbortSignal[] = []
    const pending = (...args: unknown[]) => {
      const signal = args.find((arg): arg is AbortSignal => arg instanceof AbortSignal)
      if (!signal) throw new Error('missing AbortSignal')
      seenSignals.push(signal)
      return new Promise<never>(() => undefined)
    }
    const props = renderDrawer({
      fetchDeepDetail: vi.fn().mockResolvedValue(null),
      fetchConnections: vi.fn(pending),
    })
    await screen.findByTestId('permission-notice')
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(props.fetchConnections).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(props.fetchConnections).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    expect(seenSignals).toHaveLength(2)
    expect(seenSignals[0]?.aborted).toBe(false)
    expect(seenSignals[1]?.aborted).toBe(true)
  })

  it('手动刷新期间切换进程代际会取消旧刷新并拒绝旧结果回写', async () => {
    let resolveOldRefresh!: (value: ProcessDeepDetail) => void
    const fetchDeepDetail = vi.fn()
      .mockResolvedValueOnce(null)
      .mockImplementationOnce((_pid, _force, _generation, signal: AbortSignal) => new Promise<ProcessDeepDetail>((resolve) => {
        resolveOldRefresh = resolve
        // Deliberately ignore abort to prove the component rejects a late provider result.
        void signal
      }))
      .mockImplementationOnce(() => new Promise<ProcessDeepDetail | null>(() => undefined))
    const props: ComponentProps<typeof ProcessDetailDrawer> = {
      pid: baseProcessInfo.pid,
      target: { kind: 'process', pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal! },
      basicProcessInfo: baseProcessInfo,
      onClose: vi.fn(),
      fetchDeepDetail,
      probeAccess: vi.fn().mockResolvedValue(accessDeniedReport),
      fetchConnections: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, connections: [], available: true, source: 'powershell', triedAt: 1 }),
      fetchEnvironment: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, variables: {}, available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      fetchRelationship: vi.fn().mockResolvedValue({ target: terminationTarget, available: false, failure: { code: 'E_PERMISSION', retryable: false, reason: 'Relationship fixture is restricted.' } }),
      fetchHistory: vi.fn().mockResolvedValue(shortHistory()),
      fetchHistory24h: vi.fn().mockResolvedValue(processHistory24h),
      fetchModules: vi.fn().mockResolvedValue({ pid: baseProcessInfo.pid, modules: [], available: true, requiresElevation: false, source: 'powershell', triedAt: 1 }),
      onRelaunchAsAdmin: vi.fn().mockResolvedValue({ ok: true }),
      onKillProcess: vi.fn().mockResolvedValue(terminationFailure),
      onKillTree: vi.fn().mockResolvedValue(terminationFailure),
      onSetPriority: vi.fn().mockResolvedValue(false),
      onOpenFileLocation: vi.fn().mockResolvedValue(undefined),
    }
    const { rerender } = render(<ProcessDetailDrawer {...props} />)

    await screen.findByTestId('permission-notice')
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(fetchDeepDetail).toHaveBeenCalledTimes(2))
    const refreshSignal = fetchDeepDetail.mock.calls[1]![3] as AbortSignal
    const nextGeneration = baseProcessInfo.startTimeReal! + 1_000
    rerender(<ProcessDetailDrawer
      {...props}
      target={{ kind: 'process', pid: baseProcessInfo.pid, processStartedAt: nextGeneration }}
      basicProcessInfo={{ ...baseProcessInfo, name: 'next.exe', startTimeReal: nextGeneration }}
    />)

    expect(refreshSignal.aborted).toBe(true)
    await act(async () => {
      resolveOldRefresh({ ...staleSystemDetail, pid: baseProcessInfo.pid, processStartedAt: baseProcessInfo.startTimeReal })
    })
    expect(screen.getByRole('heading', { name: 'next.exe' })).toBeInTheDocument()
    expect(screen.queryByText('System', { exact: true })).not.toBeInTheDocument()
  })

  it('支持键盘调整详情宽度并限制在既有范围内', async () => {
    renderDrawer()
    const drawer = await screen.findByRole('dialog', { name: '进程详情' })
    const handle = screen.getByTestId('process-detail-resize-handle')

    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(drawer).toHaveStyle({ width: '512px' })
    fireEvent.keyDown(handle, { key: 'End' })
    expect(drawer).toHaveStyle({ width: '800px' })
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(drawer).toHaveStyle({ width: '360px' })
  })

  it('在真实 BrowserWindow 浮窗中复用详情内容而不嵌套第二层抽屉', async () => {
    renderDrawer({ embedded: true })

    const detail = await screen.findByTestId('process-detail-dialog')
    const businessBody = screen.getByTestId('process-detail-business-body')
    const shell = screen.getByTestId('side-detail-shell')
    const scroll = screen.getByTestId('side-detail-scroll')
    const footer = screen.getByTestId('side-detail-footer')
    expect(detail).toHaveAttribute('role', 'region')
    expect(detail).not.toHaveAttribute('aria-label')
    expect(detail).not.toHaveAttribute('aria-modal')
    expect(detail).not.toHaveAttribute('data-vm-pid')
    expect(detail).not.toHaveAttribute('data-vm-fields')
    expect(businessBody).toHaveAttribute('data-vm-pid', '9148')
    expect(businessBody).toHaveAttribute('data-vm-fields', expect.stringContaining('pid'))
    expect(detail).toHaveAttribute('data-detail-mode', 'popout')
    expect(detail).toHaveClass('relative', 'h-full', 'w-full')
    expect(detail).toContainElement(shell)
    expect(screen.getByTestId('side-detail-header')).toHaveClass('flex-nowrap')
    expect(screen.getByTestId('side-detail-tabs')).toHaveClass('overflow-x-auto')
    expect(detail.querySelectorAll('[data-side-detail-scroll]')).toHaveLength(1)
    expect(scroll).not.toContainElement(footer)
    expect(detail).not.toHaveAttribute('style')
    expect(screen.queryByTestId('process-detail-backdrop')).not.toBeInTheDocument()
    expect(screen.queryByTestId('process-detail-resize-handle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('process-detail-detach-popout')).not.toBeInTheDocument()
  })

  it('uses one neutral leaf animation and preserves lazy probe counts', async () => {
    const props = renderDrawer()
    const panel = await screen.findByTestId('process-detail-panel')
    const tabNames = ['基础', '资源', '网络', '环境', '模块'] as const

    for (const tabName of tabNames) {
      expect(screen.getByRole('tab', { name: tabName })).toHaveClass('content-tab-transition')
    }
    expect(panel.querySelectorAll('.content-switch-enter')).toHaveLength(1)
    expect(panel.querySelector('.content-switch-enter')).not.toHaveClass('animate-fade-in')

    fireEvent.click(screen.getByRole('tab', { name: '资源' }))
    await waitFor(() => expect(props.fetchHistory24h).toHaveBeenCalledTimes(1))
    expect(panel.querySelectorAll('.content-switch-enter')).toHaveLength(1)

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(props.fetchConnections).toHaveBeenCalledTimes(1))
    expect(panel.querySelectorAll('.content-switch-enter')).toHaveLength(1)

    fireEvent.click(screen.getByRole('tab', { name: '环境' }))
    await waitFor(() => expect(props.fetchEnvironment).toHaveBeenCalledTimes(1))
    expect(panel.querySelectorAll('.content-switch-enter')).toHaveLength(1)

    fireEvent.click(screen.getByRole('tab', { name: '模块' }))
    await waitFor(() => expect(props.fetchModules).toHaveBeenCalledTimes(1))
    expect(panel.querySelectorAll('.content-switch-enter')).toHaveLength(1)
    expect(panel.querySelector('.content-switch-enter')).not.toHaveClass('animate-fade-in')
  })

  it('handles a rejected tree termination callback without an unhandled rejection', async () => {
    const onClose = vi.fn()
    const onKillTree = vi.fn().mockRejectedValue(new Error('E_TRANSPORT: bridge disconnected'))
    renderDrawer({
      onClose,
      onKillTree,
      basicProcessInfo: { ...baseProcessInfo, name: 'worker.exe' },
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        name: 'worker.exe',
        commandLine: baseProcessInfo.command,
        children: [{ pid: 9200, name: 'child.exe', cpuPercent: 0, memoryMB: 1 }],
      }),
    })

    await screen.findByTestId('process-detail-panel')
    fireEvent.click(screen.getByRole('button', { name: '结束进程树' }))
    const buttons = within(screen.getByRole('dialog', { name: '终止进程树' })).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'error',
      'E_FAILED: E_TRANSPORT: bridge disconnected',
    ))
    expect(onClose).not.toHaveBeenCalled()
  })
  it.each([false, true])('keeps the Process outer scrollbar gutter stable through the rapid tab order (embedded=%s)', async embedded => {
    const historyFailure = 'E_HISTORY_UNAVAILABLE: retained history provider failure remains visible'
    renderDrawer({
      embedded,
      fetchDeepDetail: vi.fn().mockResolvedValue({
        ...staleSystemDetail,
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        name: baseProcessInfo.name,
        commandLine: baseProcessInfo.command,
      }),
      fetchHistory24h: vi.fn().mockRejectedValue(new Error(historyFailure)),
      fetchEnvironment: vi.fn().mockResolvedValue({
        pid: baseProcessInfo.pid,
        processStartedAt: baseProcessInfo.startTimeReal,
        available: false,
        variables: {},
        requiresElevation: false,
        source: 'powershell',
        triedAt: 1,
        unavailableReason: 'provider-unsupported',
        retryable: false,
      }),
    })
    await screen.findByTestId('process-detail-panel')
    const owner = screen.getByTestId('process-detail-business-body')
    const scroll = screen.getByTestId('side-detail-scroll')
    const tabs = screen.getAllByRole('tab')
    expect(scroll).toHaveClass('overflow-y-auto', '[scrollbar-gutter:stable]')
    expect(screen.getByTestId('process-detail-dialog').querySelectorAll('[data-side-detail-scroll]')).toHaveLength(1)

    // This is the actual R33 rapid window's semantic order, not a geometry fixture.
    for (const index of [1, 2, 3, 4, 5, 6, 0, 1, 2, 3]) {
      tabs[index].focus()
      fireEvent.click(tabs[index])
      await act(async () => undefined)
      expect(tabs[index]).toHaveAttribute('aria-selected', 'true')
      expect(tabs[index]).toHaveFocus()
      expect(screen.getByTestId('side-detail-scroll')).toBe(scroll)
      expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
      expect(scroll).toHaveClass('overflow-y-auto', '[scrollbar-gutter:stable]')
      if (index === 1) {
        expect(screen.getByTestId('process-detail-history-24h-state')).toHaveTextContent(historyFailure)
        expect(screen.getByTestId('process-detail-refresh-degraded')).toHaveAttribute('data-code', 'E_HISTORY_UNAVAILABLE')
      }
      if (index === 3) {
        expect(screen.getByTestId('process-probe-notice')).toHaveAttribute('data-probe-state', 'unavailable')
        expect(screen.getByTestId('process-probe-notice')).toHaveAttribute('data-probe-reason', 'provider-unsupported')
      }
    }
  })

  it.each([
    { embedded: false, motion: 'balanced' },
    { embedded: true, motion: 'balanced' },
    { embedded: false, motion: 'reduced' },
    { embedded: true, motion: 'reduced' },
  ])('isolates changing refresh-failure fields in stable readable rows (embedded=$embedded, motion=$motion)', async ({ embedded, motion }) => {
    const previousMotion = document.documentElement.getAttribute('data-motion-level')
    document.documentElement.setAttribute('data-motion-level', motion)
    const historyReason = `E_HISTORY_UNAVAILABLE: ${'history result unavailable '.repeat(12)}\n${'unbroken-history-token'.repeat(30)}`
    const connectionReason = 'E_CONNECTIONS_UNAVAILABLE: restricted'
    const moduleReason = `E_MODULES_UNAVAILABLE: ${'module result unavailable '.repeat(20)}`
    let finishRelationship: (result: ProcessRelationshipResult) => void = () => { throw new Error('relationship request missing') }
    const fetchRelationship = vi.fn(() => new Promise<ProcessRelationshipResult>(resolve => { finishRelationship = resolve }))
    try {
      const props = renderDrawer({
        embedded,
        fetchDeepDetail: vi.fn().mockResolvedValue({
          ...staleSystemDetail,
          pid: baseProcessInfo.pid,
          processStartedAt: baseProcessInfo.startTimeReal,
          name: baseProcessInfo.name,
          commandLine: baseProcessInfo.command,
        }),
        fetchHistory24h: vi.fn().mockRejectedValue(new Error(historyReason)),
        fetchConnections: vi.fn().mockRejectedValue(new Error(connectionReason)),
        fetchModules: vi.fn().mockRejectedValue(new Error(moduleReason)),
        fetchEnvironment: vi.fn().mockResolvedValue({
          pid: baseProcessInfo.pid,
          processStartedAt: baseProcessInfo.startTimeReal,
          available: false,
          variables: {},
          requiresElevation: false,
          source: 'powershell',
          triedAt: 1,
          unavailableReason: 'provider-unsupported',
          retryable: false,
        }),
        fetchRelationship,
      })
      await screen.findByTestId('process-detail-panel')
      const owner = screen.getByTestId('process-detail-business-body')
      const scroll = screen.getByTestId('side-detail-scroll')
      const tabs = screen.getAllByRole('tab')
      let fields: Element[] | undefined
      for (const index of [1, 2, 3, 4, 5, 6, 0, 1, 2, 3]) {
        tabs[index].focus()
        fireEvent.click(tabs[index])
        await act(async () => undefined)
        const notice = screen.getByTestId('process-detail-refresh-degraded')
        const nextFields = Array.from(notice.children)
        expect(nextFields).toHaveLength(3)
        if (fields) nextFields.forEach((field, fieldIndex) => expect(field).toBe(fields?.[fieldIndex]))
        fields = nextFields
        const [status, code, reason] = nextFields
        expect(status).toHaveClass('block', 'h-8')
        expect(code).toHaveClass('block', 'h-4')
        expect(reason).toHaveClass('block', 'h-8', 'overflow-y-auto', 'whitespace-pre-wrap', 'break-words', '[scrollbar-gutter:stable]')
        expect(reason).toHaveAttribute('role', 'region')
        expect(reason).toHaveAttribute('tabindex', '0')
        expect(reason).toHaveAttribute('aria-labelledby', code.id)
        const expectedReason = index === 1 ? historyReason : [2, 3].includes(index) ? connectionReason : moduleReason
        expect(reason.textContent).toBe(expectedReason)
        expect(code.textContent?.trim()).toBe(notice.getAttribute('data-code'))
        expect(reason.childNodes).toHaveLength(1)
        expect(reason.childNodes[0].nodeType).toBe(Node.TEXT_NODE)
        expect(screen.getByTestId('process-detail-business-body')).toBe(owner)
        expect(screen.getByTestId('side-detail-scroll')).toBe(scroll)
        expect(scroll).toHaveClass('overflow-y-auto', '[scrollbar-gutter:stable]')
        expect(tabs[index]).toHaveFocus()
        expect(tabs[index]).toHaveAttribute('aria-selected', 'true')
        if (index === 1) expect(screen.getByTestId('process-detail-history-24h-state')).toHaveTextContent('history result unavailable')
        if (index === 3) expect(screen.getByTestId('process-probe-notice')).toHaveAttribute('data-probe-reason', 'provider-unsupported')
        if (index === 5) {
          expect(status).toHaveTextContent('正在刷新，暂时保留已有探针结果')
          await act(async () => finishRelationship({ target: terminationTarget, available: true, relationship: relationshipFixture() }))
          expect(status).toHaveTextContent('目标进程数据不可用')
          expect(Array.from(notice.children)).toEqual(fields)
        }
      }
      const reason = screen.getByRole('region', { name: 'E_CONNECTIONS_UNAVAILABLE' })
      reason.focus()
      expect(reason).toHaveFocus()
      expect(props.fetchHistory24h).toHaveBeenCalledTimes(2)
      expect(props.fetchConnections).toHaveBeenCalledTimes(2)
      expect(props.fetchEnvironment).toHaveBeenCalledTimes(2)
      expect(props.fetchModules).toHaveBeenCalledOnce()
      expect(fetchRelationship).toHaveBeenCalledOnce()
    } finally {
      if (previousMotion === null) document.documentElement.removeAttribute('data-motion-level')
      else document.documentElement.setAttribute('data-motion-level', previousMotion)
    }
  })

})
