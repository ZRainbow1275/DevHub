import { lazy, Suspense } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { DEFAULT_SETTINGS } from '@shared/types'
import {
  createPortDetailTargetKey,
  type PopoutBridgeMessage,
  type PortDetailTarget,
  type PortTargetResolutionRequest,
  type PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import type { PortInfo, PortPopoutViewSyncState } from '@shared/types-extended'
import { usePorts } from '../../hooks/usePorts'
import { usePortStore } from '../../stores/portStore'
import { useScannerStore } from '../../stores/scannerStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { createDefaultDrawerStateMap } from '../drawer/drawer-model'
import { PortDetailDrawerContent } from '../drawer/DrawerContentModules'
import { DrawerHeader } from '../drawer/DrawerHeader'
import {
  PortDetailPopoutView,
  PortView,
  PORT_VIEW_TRANSIENT_STATE_LIMIT,
  rememberBoundedPortViewState,
} from './PortView'
import i18n from '../../i18n'

vi.mock('../../hooks/usePorts', () => ({
  usePorts: vi.fn()
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({
    count,
    estimateSize,
    getItemKey
  }: {
    count: number
    estimateSize: (index: number) => number
    getItemKey: (index: number) => string | number | bigint
  }) => ({
    getTotalSize: () => count * estimateSize(0),
    getVirtualItems: () => Array.from({ length: Math.min(count, 4) }, (_, index) => ({
      key: getItemKey(index),
      index,
      start: index * estimateSize(index),
      end: (index + 1) * estimateSize(index),
      size: estimateSize(index),
      lane: 0
    })),
    measureElement: vi.fn()
  })
}))

vi.mock('./PortRelationshipGraph', () => ({
  PortRelationshipGraph: ({ onNodeClick }: {
    onNodeClick: (node: { type: string; port: number; pid: number; protocol: string; localAddress: string }) => void
  }) => (
    <button
      type="button"
      data-testid="relationship-graph"
      onClick={() => onNodeClick({
        type: 'port',
        port: portFixture.port,
        pid: portFixture.pid,
        protocol: portFixture.protocol,
        localAddress: portFixture.localAddress
      })}
    >
      relationship graph
    </button>
  )
}))

const portFixture: PortInfo = {
  port: 3000,
  pid: 4242,
  processName: 'vite',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1:3000',
  foreignAddress: '*:*'
}

const portTargetFixture: PortDetailTarget = {
  kind: 'port',
  protocol: portFixture.protocol,
  localAddress: portFixture.localAddress,
  port: portFixture.port,
  owner: { kind: 'process', pid: portFixture.pid, processStartedAt: 1_000 }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

const settingsGetMock = vi.fn(async () => DEFAULT_SETTINGS)
const popoutBridgeMessageMock = vi.fn(async (message: PopoutBridgeMessage) => ({ success: true, windowId: message.windowId }))
const popoutOnBridgeMessageMock = vi.fn((_callback: (message: PopoutBridgeMessage) => void) => vi.fn())
const panelOpenPopoutMock = vi.fn(async () => undefined)
const releasePortMock = vi.fn(async () => true)
const selectPortMock = vi.fn()
const selectPortTargetMock = vi.fn()
const resolvePortTargetMock = vi.fn(async (port: PortInfo, _expectedTarget?: PortDetailTarget): Promise<PortTargetResolutionResult> => ({
  requestId: crypto.randomUUID(),
  observedAt: Date.now(),
  status: port.pid > 0 ? 'resolved' : 'ownerless',
  target: {
    kind: 'port',
    protocol: port.protocol,
    localAddress: port.localAddress,
    port: port.port,
    owner: port.pid > 0
      ? { kind: 'process', pid: port.pid, processStartedAt: 1_000 }
      : { kind: 'ownerless' }
  },
  retryable: false
}))
const portResolveTargetBridgeMock = vi.fn(async (request: PortTargetResolutionRequest): Promise<PortTargetResolutionResult> => ({
  requestId: request.requestId,
  observedAt: Date.now(),
  status: request.port.pid > 0 ? 'resolved' : 'ownerless',
  target: {
    kind: 'port',
    protocol: request.port.protocol,
    localAddress: request.port.localAddress,
    port: request.port.port,
    owner: request.port.pid > 0
      ? { kind: 'process', pid: request.port.pid, processStartedAt: 1_000 }
      : { kind: 'ownerless' }
  },
  retryable: false
}))

function unavailablePortTarget(status: 'scanner-not-ready' | 'permission-denied' | 'owner-exited' | 'pid-reused' | 'timeout' | 'ambiguous'): PortTargetResolutionResult {
  return {
    requestId: crypto.randomUUID(),
    observedAt: Date.now(),
    status,
    target: null,
    retryable: status === 'scanner-not-ready' || status === 'permission-denied' || status === 'timeout'
  }
}

function PortViewTestHarness() {
  return (
    <I18nextProvider i18n={i18n}>
      <PortView />
    </I18nextProvider>
  )
}

function PortMainWithRightDrawerHarness() {
  const rightOpen = useDrawerStore(state => (
    state.states.right.open && state.states.right.contentId === 'monitor.port-detail'
  ))
  return (
    <I18nextProvider i18n={i18n}>
      <PortView />
      {rightOpen && <><DrawerHeader slot="right" /><PortDetailDrawerContent /></>}
    </I18nextProvider>
  )
}

function mockUsePorts(
  ports: PortInfo[] = [portFixture],
  selectedPort: number | null = null,
  selectedPortTargetOverride?: PortDetailTarget | null
) {
  const selectedPortInfo = selectedPort === null ? undefined : ports.find(port => port.port === selectedPort)
  const derivedSelectedPortTarget: PortDetailTarget | null = selectedPortInfo
    ? {
        kind: 'port',
        protocol: selectedPortInfo.protocol,
        localAddress: selectedPortInfo.localAddress,
        port: selectedPortInfo.port,
        owner: selectedPortInfo.pid > 0
          ? { kind: 'process', pid: selectedPortInfo.pid, processStartedAt: 1_000 }
          : { kind: 'ownerless' }
      }
    : null
  const selectedPortTarget = selectedPortTargetOverride === undefined
    ? derivedSelectedPortTarget
    : selectedPortTargetOverride
  vi.mocked(usePorts).mockReturnValue({
    ports,
    conflicts: [],
    isScanning: false,
    lastScanTime: new Date(1700000000000),
    selectedPort,
    selectedPortTarget,
    selectionRevision: 0,
    scan: vi.fn(async () => ports),
    scanCommon: vi.fn(async () => ports),
    checkPort: vi.fn(async () => null),
    resolvePortTarget: resolvePortTargetMock,
    releasePort: releasePortMock,
    findAvailable: vi.fn(async (port: number) => port),
    detectConflicts: vi.fn(async () => []),
    selectPort: selectPortMock,
    selectPortTarget: selectPortTargetMock,
    getPortByNumber: vi.fn(),
    getCommonPorts: vi.fn(),
    getActiveConflicts: vi.fn(() => []),
    isPortInUse: vi.fn(),
    getTopology: vi.fn(async () => ({ nodes: [], edges: [] })),
    getPortFocusData: vi.fn(async () => null),
    getPortDetailIncremental: vi.fn(async (request) => ({
      target: request.target,
      requestId: request.requestId,
      revision: 1,
      data: null,
      source: 'cache' as const,
      isStale: true
    })),
    cancelPortQuery: vi.fn(async () => true)
  })
}

function mockReactiveUsePorts(ports: PortInfo[] = [portFixture]) {
  const scan = vi.fn(async () => ports)
  const selectPortTarget = vi.fn((target: PortDetailTarget | null) => {
    usePortStore.getState().selectPortTarget(target)
  })
  vi.mocked(usePorts).mockImplementation(function useReactivePortsTestDouble() {
    const selectedPort = usePortStore(state => state.selectedPort)
    const selectedPortTarget = usePortStore(state => state.selectedPortTarget)
    const selectionRevision = usePortStore(state => state.selectionRevision)
    const selectPort = usePortStore(state => state.selectPort)
    return {
      ports,
      conflicts: [],
      isScanning: false,
      lastScanTime: new Date(1700000000000),
      selectedPort,
      selectedPortTarget,
      selectionRevision,
      scan,
      scanCommon: scan,
      checkPort: vi.fn(async () => null),
      resolvePortTarget: resolvePortTargetMock,
      releasePort: releasePortMock,
      findAvailable: vi.fn(async (port: number) => port),
      detectConflicts: vi.fn(async () => []),
      selectPort,
      selectPortTarget,
      getPortByNumber: vi.fn(),
      getCommonPorts: vi.fn(),
      getActiveConflicts: vi.fn(() => []),
      isPortInUse: vi.fn(),
      getTopology: vi.fn(async () => ({ nodes: [], edges: [] })),
      getPortFocusData: vi.fn(async () => null),
      getPortDetailIncremental: vi.fn(async (request) => ({
        target: request.target,
        requestId: request.requestId,
        revision: 1,
        data: null,
        source: 'cache' as const,
        isStale: true
      })),
      cancelPortQuery: vi.fn(async () => true)
    }
  })
  return { scan, selectPortTarget }
}

async function renderPortView() {
  const rendered = render(<PortViewTestHarness />)
  await act(async () => {
    await Promise.resolve()
  })
  return rendered
}

describe('PortView R8.B port popout triggers', () => {
  it('bounds resident exact-target state while retaining the newest identity', () => {
    let state = new Map<string, number>()
    for (let index = 0; index < PORT_VIEW_TRANSIENT_STATE_LIMIT + 36; index += 1) {
      state = rememberBoundedPortViewState(state, `target-${index}`, index)
    }

    expect(state.size).toBe(PORT_VIEW_TRANSIENT_STATE_LIMIT)
    expect(state.has('target-0')).toBe(false)
    expect(state.get(`target-${PORT_VIEW_TRANSIENT_STATE_LIMIT + 35}`)).toBe(PORT_VIEW_TRANSIENT_STATE_LIMIT + 35)
  })

  it('never evicts the active detail identity while bounding unrelated resolutions', () => {
    let state = new Map<string, number>([['active-target', 1]])
    for (let index = 0; index < PORT_VIEW_TRANSIENT_STATE_LIMIT + 20; index += 1) {
      state = rememberBoundedPortViewState(state, `other-${index}`, index, new Set(['active-target']))
    }

    expect(state.size).toBe(PORT_VIEW_TRANSIENT_STATE_LIMIT)
    expect(state.get('active-target')).toBe(1)
  })

  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    vi.useRealTimers()
    window.localStorage.clear()
    usePortStore.setState({ selectedPort: null, selectedPortTarget: null, selectedPortHint: null, selectionRevision: 0 })
    useDrawerStore.setState({ states: createDefaultDrawerStateMap() })
    useScannerStore.setState({
      processes: [{ pid: portFixture.pid, startTimeReal: 1_000 } as never],
      ports: [portFixture],
      scannerStatus: { ports: { ready: true } } as never
    })
    settingsGetMock.mockResolvedValue(DEFAULT_SETTINGS)
    panelOpenPopoutMock.mockClear()
    popoutBridgeMessageMock.mockReset()
    popoutBridgeMessageMock.mockImplementation(async (message: PopoutBridgeMessage) => ({ success: true, windowId: message.windowId }))
    popoutOnBridgeMessageMock.mockReset()
    popoutOnBridgeMessageMock.mockImplementation((_callback: (message: PopoutBridgeMessage) => void) => vi.fn())
    releasePortMock.mockReset()
    releasePortMock.mockResolvedValue(true)
    selectPortMock.mockReset()
    selectPortTargetMock.mockReset()
    resolvePortTargetMock.mockReset()
    resolvePortTargetMock.mockImplementation(async (port: PortInfo, _expectedTarget?: PortDetailTarget): Promise<PortTargetResolutionResult> => ({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: port.pid > 0 ? 'resolved' : 'ownerless',
      target: {
        kind: 'port',
        protocol: port.protocol,
        localAddress: port.localAddress,
        port: port.port,
        owner: port.pid > 0
          ? { kind: 'process', pid: port.pid, processStartedAt: 1_000 }
          : { kind: 'ownerless' }
      },
      retryable: false
    }))
    portResolveTargetBridgeMock.mockReset()
    portResolveTargetBridgeMock.mockImplementation(async (request: PortTargetResolutionRequest): Promise<PortTargetResolutionResult> => ({
      requestId: request.requestId,
      observedAt: Date.now(),
      status: request.port.pid > 0 ? 'resolved' : 'ownerless',
      target: {
        kind: 'port',
        protocol: request.port.protocol,
        localAddress: request.port.localAddress,
        port: request.port.port,
        owner: request.port.pid > 0
          ? { kind: 'process', pid: request.port.pid, processStartedAt: 1_000 }
          : { kind: 'ownerless' }
      },
      retryable: false
    }))
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        settings: {
          get: settingsGetMock,
          update: vi.fn(),
        },
        port: {
          resolveTarget: portResolveTargetBridgeMock,
        },
        r8: {
          popout: {
            bridgeMessage: popoutBridgeMessageMock,
            onBridgeMessage: popoutOnBridgeMessageMock,
          },
          panel: {
            openPopout: panelOpenPopoutMock,
            listPopouts: vi.fn(async () => [])
          }
        },
      },
    })
    mockUsePorts()
  })

  it('exposes a card edge topology badge that switches to the relationship graph', async () => {
    await renderPortView()

    const graphBadge = screen.getByTestId('port-card-graph-badge-3000-4242')
    expect(graphBadge).toHaveAttribute('data-graph-entry', 'port-card-attached-topology')
    expect(graphBadge).toHaveAttribute('data-graph-kind', 'attached')
    expect(graphBadge).toHaveAttribute('data-graph-scope', 'port')
    expect(graphBadge).toHaveAttribute('data-graph-target-id', '3000')

    fireEvent.click(graphBadge)

    expect(screen.getByTestId('port-view-root')).toHaveAttribute('data-port-view-mode', 'relationship')
    expect(screen.getByTestId('relationship-graph')).toBeInTheDocument()
    expect(screen.queryByTestId('port-attached-topology-section')).not.toBeInTheDocument()
  })

  it('keeps the conflict statistic aligned with protocol and bind-overlap badges', async () => {
    const conflicting = { ...portFixture, pid: 4343, processName: 'other-listener' }
    mockUsePorts([portFixture, conflicting])
    const view = await renderPortView()

    expect(screen.getByTestId('port-conflict-stat')).toHaveTextContent('2')
    expect(screen.getAllByText('冲突')).toHaveLength(2)

    mockUsePorts([portFixture, { ...conflicting, protocol: 'UDP' }])
    view.rerender(<PortViewTestHarness />)
    expect(screen.getByTestId('port-conflict-stat')).toHaveTextContent('0')
    expect(screen.queryByText('冲突')).not.toBeInTheDocument()

    act(() => {
      useScannerStore.setState({ scannerStatus: { ports: { ready: false, error: 'transient failure' } } as never })
    })
    for (const testId of ['port-active-stat', 'port-listening-stat', 'port-connected-stat', 'port-conflict-stat']) {
      expect(screen.getByTestId(testId)).toHaveAttribute('data-unavailable', 'true')
      expect(screen.getByTestId(testId)).not.toHaveTextContent('0')
    }

    act(() => {
      useScannerStore.setState({ scannerStatus: { ports: { ready: true, error: null } } as never })
    })
    expect(screen.getByTestId('port-conflict-stat')).toHaveAttribute('data-unavailable', 'false')
    expect(screen.getByTestId('port-conflict-stat')).toHaveTextContent('0')
  })

  it('returns from a port detail to the full port list and clears the selected port', async () => {
    await renderPortView()
    fireEvent.click(screen.getByTestId('port-module-tour-close'))

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))
    const detailDialog = await screen.findByRole('dialog', { name: '端口 3000 详情' })
    expect(screen.getByTestId('port-focus-panel')).toBeInTheDocument()
    expect(screen.getByTestId('port-detail-backdrop')).toBeInTheDocument()
    expect(screen.getByTestId('port-detail-resize-handle')).toBeInTheDocument()
    expect(screen.queryByTestId('panel-splitter')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '端口列表滚动区域' })).toBeInTheDocument()

    fireEvent.keyDown(detailDialog, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByTestId('port-focus-panel')).not.toBeInTheDocument())
    expect(screen.getByRole('region', { name: '端口列表滚动区域' })).toBeInTheDocument()
    expect(selectPortTargetMock).toHaveBeenLastCalledWith(null)
  })

  it('opens the same non-embedded detail host from list and relationship entries', async () => {
    await renderPortView()

    fireEvent.click(screen.getByTitle('列表'))
    fireEvent.click(screen.getByTestId('port-list-item-3000-4242'))
    expect(await screen.findByRole('dialog', { name: '端口 3000 详情' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('port-focus-close-button'))
    await waitFor(() => expect(screen.queryByTestId('port-detail-dialog')).not.toBeInTheDocument())

    fireEvent.click(screen.getByTitle('关系图'))
    fireEvent.click(screen.getByTestId('relationship-graph'))
    expect(await screen.findByRole('dialog', { name: '端口 3000 详情' })).toBeInTheDocument()
    expect(screen.getByTestId('port-detail-backdrop')).toBeInTheDocument()
  })

  it('keeps the outer detail host mounted while an exact target changes', async () => {
    const secondPort = {
      ...portFixture,
      port: 5432,
      pid: 4343,
      processName: 'postgres',
      localAddress: '127.0.0.1:5432'
    }
    mockUsePorts([portFixture, secondPort])
    useScannerStore.setState({
      processes: [
        { pid: portFixture.pid, startTimeReal: 1_000 },
        { pid: secondPort.pid, startTimeReal: 1_000 }
      ] as never[],
      ports: [portFixture, secondPort],
      scannerStatus: { ports: { ready: true } } as never
    })
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))
    const dialog = await screen.findByRole('dialog', { name: '端口 3000 详情' })

    fireEvent.click(screen.getByTestId('port-card-5432-4343'))

    await waitFor(() => expect(screen.getByRole('dialog', { name: '端口 5432 详情' })).toBe(dialog))
  })

  it('routes a port selection into an open RIGHT detail drawer without stacking the inline dialog', async () => {
    const states = createDefaultDrawerStateMap()
    useDrawerStore.setState({
      states: {
        ...states,
        right: { ...states.right, open: true, contentId: 'monitor.port-detail' }
      }
    })
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    expect(resolvePortTargetMock).not.toHaveBeenCalled()
    expect(selectPortTargetMock).not.toHaveBeenCalled()
    expect(usePortStore.getState()).toMatchObject({
      selectedPort: portFixture.port,
      selectedPortTarget: null,
      selectedPortHint: portFixture
    })
    expect(screen.queryByTestId('port-detail-dialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-detail-backdrop')).not.toBeInTheDocument()
  })

  it('keeps one exact basic RIGHT body through unavailable resolution and scanner recovery', async () => {
    const sameNumberFirst: PortInfo = {
      ...portFixture,
      pid: 1111,
      processName: 'wrong-first-owner',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000'
    }
    const clickedCandidate: PortInfo = {
      ...portFixture,
      pid: 5252,
      processName: 'exact-clicked-owner',
      protocol: 'UDP',
      localAddress: '0.0.0.0:3000'
    }
    const resolvedTarget: PortDetailTarget = {
      kind: 'port',
      protocol: clickedCandidate.protocol,
      localAddress: clickedCandidate.localAddress,
      port: clickedCandidate.port,
      owner: { kind: 'process', pid: clickedCandidate.pid, processStartedAt: 2_000 }
    }
    const states = createDefaultDrawerStateMap()
    useDrawerStore.setState({
      states: {
        ...states,
        right: { ...states.right, open: true, contentId: 'monitor.port-detail' }
      }
    })
    useScannerStore.setState({
      ports: [sameNumberFirst, clickedCandidate],
      processes: [],
      scannerStatus: { ports: { ready: false }, processes: { ready: false } } as never
    })
    mockReactiveUsePorts([sameNumberFirst, clickedCandidate])
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('scanner-not-ready'))
    render(
      <I18nextProvider i18n={i18n}>
        <PortView />
        <PortView detailOnly />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByTestId('port-card-3000-5252'))

    const warning = await screen.findByTestId('port-detail-target-warning')
    expect(useDrawerStore.getState().states.right.open).toBe(true)
    expect(screen.getAllByTestId('port-focus-panel')).toHaveLength(1)
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('0.0.0.0:3000')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('UDP')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('5252')
    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('exact-clicked-owner')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'scanner-not-ready'))
    expect(screen.getByTestId('port-detail-target-retry-button')).toBeInTheDocument()
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(1)
    expect(resolvePortTargetMock).toHaveBeenLastCalledWith(clickedCandidate)
    expect(screen.getByTestId('port-detail-dialog')).toHaveAttribute('data-detail-mode', 'embedded')
    expect(screen.queryByRole('dialog', { name: '端口 3000 详情' })).not.toBeInTheDocument()

    resolvePortTargetMock.mockResolvedValue({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: resolvedTarget,
      retryable: false
    })
    act(() => {
      useScannerStore.setState({
        processes: [{ pid: clickedCandidate.pid, startTimeReal: 2_000 } as never],
        scannerStatus: { ports: { ready: true }, processes: { ready: true } } as never
      })
    })

    await waitFor(() => expect(usePortStore.getState().selectedPortTarget).toEqual(resolvedTarget))
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(2)
    expect(screen.getAllByTestId('port-focus-panel')).toHaveLength(1)
    expect(screen.queryByTestId('port-detail-target-warning')).not.toBeInTheDocument()
  })

  it('unmounts the local host when RIGHT opens during an unavailable resolution', async () => {
    const pending = deferred<PortTargetResolutionResult>()
    resolvePortTargetMock.mockImplementationOnce(() => pending.promise)
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))
    expect(await screen.findByTestId('port-detail-dialog')).toBeInTheDocument()

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.port-detail' }
        }
      })
    })
    await waitFor(() => expect(screen.queryByTestId('port-detail-dialog')).not.toBeInTheDocument())

    await act(async () => {
      pending.resolve(unavailablePortTarget('scanner-not-ready'))
      await pending.promise
    })
    expect(screen.queryByTestId('port-detail-dialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-focus-panel')).not.toBeInTheDocument()
  })

  it('hands an in-flight main resolution to the real RIGHT drawer without a second physical resolver', async () => {
    const pending = deferred<PortTargetResolutionResult>()
    const { selectPortTarget } = mockReactiveUsePorts()
    resolvePortTargetMock.mockImplementation(() => pending.promise)
    render(<PortMainWithRightDrawerHarness />)

    fireEvent.click(await screen.findByTestId('port-card-3000-4242'))
    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledTimes(1))
    expect(await screen.findByTestId('port-detail-dialog')).toBeInTheDocument()

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.port-detail' }
        }
      })
    })
    expect(await screen.findByTestId('port-detail-drawer-view')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '端口 3000 详情' })).not.toBeInTheDocument())
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'false')
    expect(screen.getByTestId('morph-to-popout')).toBeDisabled()
    expect(screen.getByTestId('port-detail-release-button')).toBeDisabled()
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
    expect(screen.getByTestId('port-view-in-graph-button')).toBeDisabled()
    expect(usePortStore.getState().selectedPortTarget).toBeNull()

    await act(async () => {
      pending.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: portTargetFixture,
        retryable: false
      })
      await pending.promise
    })

    await waitFor(() => expect(usePortStore.getState().selectedPortTarget).toEqual(portTargetFixture))
    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'resolved'))
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(1)
    expect(selectPortTarget).toHaveBeenCalledTimes(1)
    expect(selectPortTarget).toHaveBeenCalledWith(portTargetFixture)
    expect(screen.getByTestId('morph-to-popout')).toBeEnabled()
    expect(screen.queryByTestId('port-detail-target-warning')).not.toBeInTheDocument()
  })

  it('hands an in-flight main failure to the real RIGHT drawer without stale main publication', async () => {
    const pending = deferred<PortTargetResolutionResult>()
    const { selectPortTarget } = mockReactiveUsePorts()
    resolvePortTargetMock.mockImplementation(() => pending.promise)
    render(<PortMainWithRightDrawerHarness />)

    fireEvent.click(await screen.findByTestId('port-card-3000-4242'))
    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledTimes(1))

    const states = createDefaultDrawerStateMap()
    act(() => {
      useDrawerStore.setState({
        states: {
          ...states,
          right: { ...states.right, open: true, contentId: 'monitor.port-detail' }
        }
      })
    })
    expect(await screen.findByTestId('port-detail-drawer-view')).toBeInTheDocument()

    await act(async () => {
      pending.resolve(unavailablePortTarget('permission-denied'))
      await pending.promise
    })

    const warning = await screen.findByTestId('port-detail-target-warning')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'permission-denied'))
    expect(warning).toHaveAttribute('data-target-resolution-retryable', 'true')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('127.0.0.1:3000')
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(1)
    expect(selectPortTarget).not.toHaveBeenCalled()
    expect(usePortStore.getState().selectedPortTarget).toBeNull()

    resolvePortTargetMock.mockResolvedValueOnce(unavailablePortTarget('timeout'))
    fireEvent.click(screen.getByTestId('port-detail-target-retry-button'))
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'timeout'))
    expect(screen.getByTestId('morph-to-popout')).toBeDisabled()
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('port-detail-release-button')).toBeDisabled()
    act(() => useDrawerStore.setState({ states }))
    expect(usePortStore.getState().selectedPortHint).toBeNull()
    act(() => useDrawerStore.setState({
      states: { ...states, right: { ...states.right, open: true, contentId: 'monitor.port-detail' } }
    }))
    expect(screen.getByTestId('detail-drawer-empty')).toBeInTheDocument()
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(2)
  })

  it.each(['failure', 'success'])('ignores a late A1 %s after A to B to A in an already open RIGHT drawer', async outcome => {
    const portB = { ...portFixture, port: 5432, localAddress: '127.0.0.1:5432' }
    const { selectPortTarget } = mockReactiveUsePorts([portFixture, portB])
    const firstA = deferred<PortTargetResolutionResult>()
    const secondA = deferred<PortTargetResolutionResult>()
    resolvePortTargetMock
      .mockImplementationOnce(() => firstA.promise)
      .mockResolvedValueOnce(unavailablePortTarget('timeout'))
      .mockImplementationOnce(() => secondA.promise)
    await useDrawerStore.getState().setContent('right', 'monitor.port-detail')
    render(<PortMainWithRightDrawerHarness />)
    const cardA = screen.getByTestId('port-card-3000-4242')
    fireEvent.click(cardA)
    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId('port-card-5432-4242'))
    fireEvent.click(cardA)

    await act(async () => {
      firstA.resolve(outcome === 'failure' ? unavailablePortTarget('permission-denied') : {
        requestId: crypto.randomUUID(), observedAt: Date.now(), status: 'resolved', retryable: false,
        target: { ...portTargetFixture, owner: { kind: 'process', pid: 4242, processStartedAt: 999 } }
      })
      await firstA.promise
    })
    expect.soft(selectPortTarget).not.toHaveBeenCalled()
    expect.soft(screen.queryByTestId('port-detail-target-warning')?.dataset.targetResolutionStatus).not.toBe('permission-denied')
    await act(async () => {
      secondA.resolve({
        requestId: crypto.randomUUID(), observedAt: Date.now(), status: 'resolved', retryable: false, target: portTargetFixture
      })
      await secondA.promise
    })
    expect(resolvePortTargetMock.mock.calls.map(([port]) => port.port)).toEqual([3000, 5432, 3000])
    expect(selectPortTarget).toHaveBeenCalledTimes(1)
    expect(selectPortTarget).toHaveBeenCalledWith(portTargetFixture)
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'true')
  })

  it('retains the clicked RIGHT connection when a listener has the same local tuple and PID', async () => {
    const connection: PortInfo = { ...portFixture, state: 'ESTABLISHED', foreignAddress: '10.0.0.5:5050' }
    mockReactiveUsePorts([portFixture, connection])
    useScannerStore.setState({ ports: [portFixture, connection] })
    await useDrawerStore.getState().setContent('right', 'monitor.port-detail')
    render(<PortMainWithRightDrawerHarness />)
    fireEvent.click(screen.getAllByTestId('port-card-3000-4242')[1])
    await waitFor(() => expect(usePortStore.getState().selectedPortTarget).toEqual(portTargetFixture))
    expect(resolvePortTargetMock).toHaveBeenCalledWith(connection)
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'true')
    expect(screen.getByTestId('port-detail-foreign-address')).toHaveTextContent(connection.foreignAddress)
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(1)
  })

  it('replays the latest A intent after an in-flight A to B to A selection sequence', async () => {
    const portB: PortInfo = {
      ...portFixture,
      port: 5432,
      pid: 4343,
      processName: 'postgres',
      localAddress: '127.0.0.1:5432'
    }
    const targetB: PortDetailTarget = {
      kind: 'port',
      protocol: portB.protocol,
      localAddress: portB.localAddress,
      port: portB.port,
      owner: { kind: 'process', pid: portB.pid, processStartedAt: 2_000 }
    }
    const firstA = deferred<PortTargetResolutionResult>()
    const firstB = deferred<PortTargetResolutionResult>()
    let aCalls = 0
    mockUsePorts([portFixture, portB], null, null)
    useScannerStore.setState({
      processes: [
        { pid: portFixture.pid, startTimeReal: 1_000 },
        { pid: portB.pid, startTimeReal: 2_000 }
      ] as never[],
      ports: [portFixture, portB],
      scannerStatus: { ports: { ready: true }, processes: { ready: true } } as never
    })
    resolvePortTargetMock.mockImplementation((port, expectedTarget) => {
      if (expectedTarget) {
        return Promise.resolve({
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'resolved' as const,
          target: expectedTarget,
          retryable: false as const
        })
      }
      if (port.pid === portFixture.pid) {
        aCalls += 1
        if (aCalls === 1) return firstA.promise
        return Promise.resolve({
          requestId: crypto.randomUUID(),
          observedAt: Date.now(),
          status: 'resolved' as const,
          target: portTargetFixture,
          retryable: false as const
        })
      }
      return firstB.promise
    })
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))
    fireEvent.click(screen.getByTestId('port-card-5432-4343'))
    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await act(async () => {
      firstB.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: targetB,
        retryable: false
      })
      await firstB.promise
    })
    await act(async () => {
      firstA.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: portTargetFixture,
        retryable: false
      })
      await firstA.promise
    })

    await waitFor(() => expect(aCalls).toBe(2))
    expect(screen.getByRole('dialog', { name: '端口 3000 详情' })).toBeInTheDocument()
    expect(selectPortTargetMock).toHaveBeenLastCalledWith(portTargetFixture)
    expect(selectPortTargetMock).not.toHaveBeenCalledWith(targetB)
  })

  it('retries the exact tuple when the process inventory becomes ready', async () => {
    useScannerStore.setState({
      processes: [],
      scannerStatus: { ports: { ready: true }, processes: { ready: false } } as never
    })
    resolvePortTargetMock
      .mockResolvedValueOnce(unavailablePortTarget('scanner-not-ready'))
      .mockResolvedValue({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: portTargetFixture,
        retryable: false
      })
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))
    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledTimes(1))
    act(() => {
      useScannerStore.setState({
        processes: [{ pid: portFixture.pid, startTimeReal: 1_000 } as never],
        scannerStatus: { ports: { ready: true }, processes: { ready: true } } as never
      })
    })

    await waitFor(() => expect(selectPortTargetMock).toHaveBeenCalledWith(portTargetFixture))
  })

  it('publishes a main-resolved system owner absent from the renderer-filtered process list', async () => {
    useScannerStore.setState({
      processes: [],
      scannerStatus: { ports: { ready: true }, processes: { ready: true } } as never
    })
    resolvePortTargetMock.mockResolvedValue({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: portTargetFixture,
      retryable: false
    })
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'resolved'))
    expect(screen.queryByTestId('port-detail-target-warning')).not.toBeInTheDocument()
  })

  it('never publishes a numeric-only selection while resolving same-number port tuples', async () => {
    const sibling: PortInfo = {
      ...portFixture,
      pid: 5252,
      processName: 'other-owner',
      protocol: 'UDP',
      localAddress: '0.0.0.0:3000'
    }
    const siblingTarget: PortDetailTarget = {
      kind: 'port',
      protocol: sibling.protocol,
      localAddress: sibling.localAddress,
      port: sibling.port,
      owner: { kind: 'process', pid: sibling.pid, processStartedAt: 2_000 }
    }
    mockUsePorts([portFixture, sibling], null, null)
    resolvePortTargetMock.mockImplementation(async port => ({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: port.pid === sibling.pid ? siblingTarget : portTargetFixture,
      retryable: false
    }))
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-5252'))

    expect(selectPortMock).toHaveBeenCalledWith(null)
    expect(selectPortMock).not.toHaveBeenCalledWith(3000)
    expect(resolvePortTargetMock).toHaveBeenCalledWith(sibling)
    await waitFor(() => expect(selectPortTargetMock).toHaveBeenCalledWith(siblingTarget))
    expect(selectPortTargetMock).not.toHaveBeenCalledWith(portTargetFixture)
  })

  it('renders only the selected port focus surface in right-drawer detail mode', async () => {
    mockUsePorts([portFixture], portFixture.port)
    render(<PortView detailOnly />)

    expect(await screen.findByTestId('port-detail-drawer-view')).toBeInTheDocument()
    expect(screen.getByTestId('port-focus-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('port-view-root')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '端口列表滚动区域' })).not.toBeInTheDocument()
  })

  it('uses the same focused detail-only surface in the registry BrowserWindow', async () => {
    mockUsePorts([portFixture], portFixture.port)
    render(<PortDetailPopoutView initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }} />)

    expect(await screen.findByTestId('port-detail-drawer-view')).toBeInTheDocument()
    expect(screen.getByTestId('port-focus-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('port-view-root')).not.toBeInTheDocument()
    expect(selectPortMock).not.toHaveBeenCalled()
  })

  it('shows a non-retryable PID-reuse reason on the focused detail surface', async () => {
    resolvePortTargetMock.mockImplementation(async (_port, expectedTarget) => (
      expectedTarget
        ? unavailablePortTarget('pid-reused')
        : {
            requestId: crypto.randomUUID(),
            observedAt: Date.now(),
            status: 'resolved',
            target: portTargetFixture,
            retryable: false
          }
    ))
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledWith(portFixture, portTargetFixture))
    const warning = await screen.findByTestId('port-detail-target-warning')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'pid-reused'))
    expect(warning).toHaveTextContent('该 PID 已属于另一进程代际')
    expect(warning).toHaveAttribute('data-target-resolution-retryable', 'false')
    expect(screen.queryByTestId('port-detail-target-retry-button')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '安全' }))
    expect(screen.getByTestId('port-detail-exact-target-state')).toHaveTextContent('该 PID 已属于另一进程代际')
  })

  it('binds a canonical port target to the exact protocol, address, owner, and process generation', async () => {
    const reusedTuple = { ...portFixture, pid: 9999, processName: 'replacement' }
    mockUsePorts([reusedTuple, portFixture], null)
    useScannerStore.setState({
      processes: [
        { pid: reusedTuple.pid, startTimeReal: 2_000 },
        { pid: portFixture.pid, startTimeReal: 1_000 }
      ] as never[]
    })

    render(
      <PortDetailPopoutView
        initialTarget={{
          kind: 'port',
          value: String(portFixture.port),
          targetIdentity: {
            kind: 'port',
            protocol: portFixture.protocol,
            localAddress: portFixture.localAddress,
            port: portFixture.port,
            owner: { kind: 'process', pid: portFixture.pid, processStartedAt: 1_000 }
          }
        }}
      />
    )

    expect(await screen.findByTestId('port-focus-panel')).toHaveTextContent('进程vite进程 ID4242')
    expect(selectPortTargetMock).toHaveBeenCalledWith(portTargetFixture)
  })

  it('keeps exact popout resolution across cloned scanner snapshots without reprobing', async () => {
    const initialTarget = {
      kind: 'port' as const,
      value: String(portFixture.port),
      targetIdentity: portTargetFixture,
    }
    const view = render(<PortDetailPopoutView initialTarget={initialTarget} />)

    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'resolved'))
    const callsAfterInitialResolution = resolvePortTargetMock.mock.calls.length
    expect(callsAfterInitialResolution).toBeGreaterThan(0)

    mockUsePorts([{ ...portFixture }], null, portTargetFixture)
    view.rerender(<PortDetailPopoutView initialTarget={initialTarget} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'resolved')
    expect(resolvePortTargetMock).toHaveBeenCalledTimes(callsAfterInitialResolution)
    view.unmount()
  })

  it('does not relabel a fresh strict target with a same-PID replacement row before generation verification', async () => {
    const replacement = { ...portFixture, processName: 'replacement-generation' }
    mockUsePorts([replacement], null)
    useScannerStore.setState({
      processes: [{ pid: replacement.pid, startTimeReal: 2_000 } as never]
    })
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('pid-reused'))

    render(
      <PortDetailPopoutView
        initialTarget={{
          kind: 'port',
          value: String(portTargetFixture.port),
          targetIdentity: portTargetFixture,
        }}
      />
    )

    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'stale'))
    expect(screen.queryByText('replacement-generation')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-detail-process')).not.toHaveTextContent('replacement-generation')
  })

  it('keeps the focused target generation fixed when the scanner observes PID reuse', async () => {
    await renderPortView()
    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'resolved'))
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('pid-reused'))
    resolvePortTargetMock.mockClear()

    act(() => {
      useScannerStore.setState({
        processes: [{ pid: portFixture.pid, startTimeReal: 2_000 } as never]
      })
    })

    const panel = screen.getByTestId('port-focus-panel')
    await waitFor(() => expect(panel).toHaveAttribute('data-port-detail-target-state', 'stale'))
    expect(panel).toHaveAttribute('data-port-detail-target-key', createPortDetailTargetKey(portTargetFixture))
    expect(panel).not.toHaveAttribute('data-port-detail-target-key', createPortDetailTargetKey({
      ...portTargetFixture,
      owner: { kind: 'process', pid: portFixture.pid, processStartedAt: 2_000 }
    }))
    expect(resolvePortTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({ pid: portFixture.pid }),
      portTargetFixture
    )
  })

  it('keeps the last verified RIGHT drawer basics when the owner exits', async () => {
    const oldPort = { ...portFixture, processName: 'old-vite' }
    mockUsePorts([oldPort], oldPort.port, portTargetFixture)
    const view = render(<PortView detailOnly />)

    expect(await screen.findByTestId('port-detail-process')).toHaveTextContent('old-vite')

    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('owner-exited'))
    mockUsePorts([], oldPort.port, portTargetFixture)
    act(() => {
      useScannerStore.setState({
        processes: [],
        scannerStatus: { ports: { ready: true } } as never
      })
    })
    view.rerender(<PortView detailOnly />)

    expect(screen.getByTestId('port-detail-drawer-view')).toBeInTheDocument()
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale')
    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('old-vite')
    const warning = await screen.findByTestId('port-detail-target-warning')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'owner-exited'))
    expect(warning).toHaveTextContent('端口所有者在身份验证前已退出')
    expect(screen.queryByTestId('port-detail-target-retry-button')).not.toBeInTheDocument()
  })

  it('marks a focused target stale as soon as its exact live socket disappears', async () => {
    mockUsePorts([portFixture], portFixture.port, portTargetFixture)
    const view = render(<PortView detailOnly />)
    expect(await screen.findByTestId('port-focus-panel')).toHaveAttribute(
      'data-port-detail-target-state',
      'resolved'
    )

    mockUsePorts([], portFixture.port, portTargetFixture)
    view.rerender(<PortView detailOnly />)

    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale')
    expect(screen.getByTestId('port-detail-release-button')).toBeDisabled()
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
  })

  it('does not replace verified RIGHT drawer basics with a same-PID newer generation', async () => {
    const oldPort = { ...portFixture, processName: 'old-vite' }
    mockUsePorts([oldPort], oldPort.port, portTargetFixture)
    const view = render(<PortView detailOnly />)
    expect(await screen.findByTestId('port-detail-process')).toHaveTextContent('old-vite')

    const replacement = { ...portFixture, processName: 'replacement-vite' }
    mockUsePorts([replacement], replacement.port, portTargetFixture)
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('pid-reused'))
    act(() => {
      useScannerStore.setState({ processes: [{ pid: replacement.pid, startTimeReal: 2_000 } as never] })
    })
    view.rerender(<PortView detailOnly />)

    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale'))
    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('old-vite')
    expect(screen.getByTestId('port-basic-information')).not.toHaveTextContent('replacement-vite')
  })

  it('does not replace verified RIGHT drawer basics when a reused port row arrives before the process generation diff', async () => {
    const oldPort = { ...portFixture, processName: 'old-vite' }
    mockUsePorts([oldPort], oldPort.port, portTargetFixture)
    const view = render(<PortView detailOnly />)
    expect(await screen.findByTestId('port-detail-process')).toHaveTextContent('old-vite')

    const replacement = { ...portFixture, processName: 'replacement-vite' }
    mockUsePorts([replacement], replacement.port, portTargetFixture)
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('pid-reused'))
    view.rerender(<PortView detailOnly />)

    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('old-vite')
    expect(screen.getByTestId('port-basic-information')).not.toHaveTextContent('replacement-vite')

    act(() => {
      useScannerStore.setState({ processes: [{ pid: replacement.pid, startTimeReal: 2_000 } as never] })
    })
    view.rerender(<PortView detailOnly />)

    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale'))
    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('old-vite')
  })

  it('keeps exact target basics visible without falling back to a reused numeric owner', async () => {
    mockUsePorts([{ ...portFixture, pid: 9999, processName: 'replacement' }], portFixture.port)
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('pid-reused'))
    useScannerStore.setState({
      processes: [{ pid: 9999, startTimeReal: 2_000 } as never]
    })

    render(
      <PortDetailPopoutView
        initialTarget={{
          kind: 'port',
          value: String(portFixture.port),
          targetIdentity: {
            kind: 'port',
            protocol: portFixture.protocol,
            localAddress: portFixture.localAddress,
            port: portFixture.port,
            owner: { kind: 'process', pid: portFixture.pid, processStartedAt: 1_000 }
          }
        }}
      />
    )

    const panel = await screen.findByTestId('port-focus-panel')
    expect(panel).toHaveAttribute('data-port-detail-target-state', 'stale')
    const warning = screen.getByTestId('port-detail-target-warning')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'pid-reused'))
    expect(warning).toHaveTextContent('该 PID 已属于另一进程代际')
    expect(screen.queryByTestId('port-detail-target-retry-button')).not.toBeInTheDocument()
    expect(resolvePortTargetMock).toHaveBeenCalledWith(expect.objectContaining({
      port: portTargetFixture.port,
      pid: portFixture.pid,
      processName: ''
    }), portTargetFixture)
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('3000')
    expect(screen.getByTestId('port-detail-header-status')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-status')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-process')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(selectPortMock).not.toHaveBeenCalledWith(portFixture.port)
  })

  it('retries scanner-not-ready exact resolution without a live port row', async () => {
    mockUsePorts([])
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('scanner-not-ready'))
    useScannerStore.setState({
      processes: [],
      ports: [],
      scannerStatus: { ports: { ready: false }, processes: { ready: false } } as never
    })

    render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
      />
    )

    const warning = await screen.findByTestId('port-detail-target-warning')
    await waitFor(() => expect(warning).toHaveAttribute('data-target-resolution-status', 'scanner-not-ready'))
    expect(warning).toHaveTextContent('扫描器尚未就绪')
    expect(resolvePortTargetMock).toHaveBeenCalledWith(expect.objectContaining({
      port: portTargetFixture.port,
      pid: portFixture.pid,
      processName: ''
    }), portTargetFixture)
    const callsBeforeRetry = resolvePortTargetMock.mock.calls.length

    fireEvent.click(screen.getByTestId('port-detail-target-retry-button'))

    await waitFor(() => expect(resolvePortTargetMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry))
  })

  it('keeps a typed main-detail failure with the basic port snapshot and retries exact resolution', async () => {
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('permission-denied'))
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await waitFor(() => expect(resolvePortTargetMock).toHaveBeenCalledTimes(3), { timeout: 2_000 })
    const warning = await screen.findByTestId('port-detail-target-warning')
    expect(warning).toHaveAttribute('data-target-resolution-status', 'permission-denied')
    expect(warning).toHaveAttribute('data-target-resolution-retryable', 'true')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('127.0.0.1:3000')
    expect(screen.getByTestId('port-detail-process')).toHaveTextContent('vite')
    expect(screen.getByTestId('port-detail-release-button')).toBeDisabled()
    expect(releasePortMock).not.toHaveBeenCalled()

    const callsBeforeRetry = resolvePortTargetMock.mock.calls.length
    resolvePortTargetMock.mockResolvedValue({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: portTargetFixture,
      retryable: false
    })
    fireEvent.click(screen.getByTestId('port-detail-target-retry-button'))

    await waitFor(() => expect(resolvePortTargetMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry))
    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute(
      'data-port-detail-target-state',
      'resolved'
    ))
    expect(screen.queryByTestId('port-detail-target-warning')).not.toBeInTheDocument()
  })

  it('keeps tuple basics without publishing an unverified process while exact identity is unresolved', async () => {
    mockUsePorts([portFixture], portFixture.port)
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('scanner-not-ready'))
    useScannerStore.setState({ processes: [], scannerStatus: { ports: { ready: false } } as never })
    const onContentReady = vi.fn()

    render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
        onContentReady={onContentReady}
      />
    )

    expect(await screen.findByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'unresolved')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('3000')
    expect(screen.getByTestId('port-detail-status')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-process')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-process')).not.toHaveTextContent('vite')
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'false')
    expect(screen.getByTestId('port-focus-panel')).not.toHaveAttribute('data-port-detail-basic-ready-at')
    expect(onContentReady).not.toHaveBeenCalled()
  })

  it('acknowledges a strict detail handoff once after exact Basic content resolves', async () => {
    const resolution = deferred<PortTargetResolutionResult>()
    resolvePortTargetMock.mockImplementationOnce(() => resolution.promise)
    mockUsePorts([portFixture], portFixture.port)
    const onContentReady = vi.fn()
    const view = render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
        onContentReady={onContentReady}
      />
    )

    expect(await screen.findByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'unresolved')
    expect(onContentReady).not.toHaveBeenCalled()

    await act(async () => {
      resolution.resolve({
        requestId: crypto.randomUUID(),
        observedAt: Date.now(),
        status: 'resolved',
        target: portTargetFixture,
        retryable: false
      })
      await resolution.promise
    })
    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'true'))
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready-at')
    expect(onContentReady).toHaveBeenCalledOnce()

    const replacementCallback = vi.fn()
    view.rerender(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
        onContentReady={replacementCallback}
      />
    )
    expect(onContentReady).toHaveBeenCalledOnce()
    expect(replacementCallback).not.toHaveBeenCalled()
  })

  it('isolates a strict detail target from incoming selection sync', async () => {
    let bridgeCallback: ((message: PopoutBridgeMessage) => void) | null = null
    const replacement = { ...portFixture, pid: 9999, processName: 'replacement' }
    const replacementTarget: PortDetailTarget = {
      ...portTargetFixture,
      owner: { kind: 'process', pid: replacement.pid, processStartedAt: 2_000 }
    }
    mockUsePorts([portFixture, replacement], portFixture.port)
    useScannerStore.setState({
      processes: [
        { pid: portFixture.pid, startTimeReal: 1_000 },
        { pid: replacement.pid, startTimeReal: 2_000 }
      ] as never[]
    })
    popoutOnBridgeMessageMock.mockImplementation((callback: (message: PopoutBridgeMessage) => void) => {
      bridgeCallback = callback
      return vi.fn()
    })
    window.history.replaceState(null, '', '/?r8Popout=strict-port')

    render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
      />
    )
    expect(await screen.findByTestId('port-focus-panel')).toBeInTheDocument()
    selectPortTargetMock.mockClear()

    act(() => {
      bridgeCallback?.({
        windowId: 'main:port-view',
        type: 'sync',
        key: 'port-view-state',
        value: {
          selectedPortTarget: replacementTarget,
          selectionRevision: 9,
          filter: 'all',
          searchPort: '',
          viewMode: 'cards'
        }
      })
    })

    expect(selectPortTargetMock).not.toHaveBeenCalledWith(replacementTarget)
    window.history.replaceState(null, '', '/')
  })

  it('does not hydrate or acknowledge a numeric-only detail target', async () => {
    const onContentReady = vi.fn()
    mockUsePorts([portFixture], null)

    render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port) }}
        onContentReady={onContentReady}
      />
    )

    expect(await screen.findByTestId('port-detail-drawer-empty')).toBeInTheDocument()
    expect(selectPortMock).not.toHaveBeenCalled()
    expect(onContentReady).not.toHaveBeenCalled()
  })

  it('asks the detached detail source to close without clearing the main port selection', async () => {
    const onRequestClose = vi.fn()
    mockUsePorts([portFixture], portFixture.port)
    render(
      <PortDetailPopoutView
        initialTarget={{ kind: 'port', value: String(portFixture.port), targetIdentity: portTargetFixture }}
        onRequestClose={onRequestClose}
      />
    )

    fireEvent.click(await screen.findByTestId('port-focus-close-button'))

    expect(onRequestClose).toHaveBeenCalledTimes(1)
    expect(selectPortTargetMock).not.toHaveBeenCalledWith(null)
  })

  it('shows an actionable neutral state instead of squeezing the full port monitor into an empty right drawer', async () => {
    mockUsePorts([portFixture], null)
    render(<PortView detailOnly />)

    expect(await screen.findByTestId('port-detail-drawer-empty')).toHaveTextContent('尚未选择端口')
    expect(screen.queryByTestId('port-view-root')).not.toBeInTheDocument()
  })

  it('exposes the required port card fields with security tier evidence', async () => {
    mockUsePorts([{ ...portFixture, projectId: 'project-alpha', source: 'netstat' }])
    await renderPortView()

    const card = screen.getByTestId('port-card-3000-4242')
    expect(card).toHaveAttribute('data-r8a-fields', 'port,protocol,pid,state,securityTier')

    expect(card.querySelector('[data-port-field="port"]')).toHaveTextContent(':3000')
    expect(card.querySelector('[data-port-field="protocol"]')).toHaveTextContent('TCP')
    expect(card.querySelector('[data-port-field="pid"]')).toHaveTextContent('PID: 4242')
    expect(card.querySelector('[data-port-field="state"]')).toHaveTextContent('监听中')
    expect(card.querySelector('[data-port-field="securityTier"]')).toBeInTheDocument()
    expect(card.querySelector('[data-port-field="project"]')).toHaveTextContent('project-alpha')
    expect(card.querySelector('[data-port-field="source"]')).toHaveTextContent('netstat')
    expect(within(card).getByTestId('security-tier-Local')).toBeInTheDocument()
  })

  it('keeps card actions visible and opens exact details from click or keyboard without a local popout trigger', async () => {
    await renderPortView()
    const card = screen.getByTestId('port-card-3000-4242')
    const actions = within(card).getByTestId('port-card-actions-3000-4242')

    expect(card).toHaveAttribute('role', 'button')
    expect(card).toHaveAttribute('tabindex', '0')
    expect(actions).not.toHaveClass('opacity-0')

    fireEvent.click(card)
    await waitFor(() => expect(selectPortTargetMock).toHaveBeenCalledWith(portTargetFixture))
    selectPortTargetMock.mockClear()

    const selectedCard = screen.getByTestId('port-card-3000-4242')
    fireEvent.keyDown(selectedCard, { key: 'Enter' })
    await waitFor(() => expect(selectPortTargetMock).toHaveBeenCalledWith(portTargetFixture))
    selectPortTargetMock.mockClear()

    expect(within(selectedCard).queryByTestId('port-popout-click-3000-4242')).not.toBeInTheDocument()
    expect(document.querySelector('[data-testid^="port-popout-card-"]')).toBeNull()
  })

  it('shows and disables a card release action after exact identity resolution fails', async () => {
    resolvePortTargetMock.mockResolvedValue(unavailablePortTarget('permission-denied'))
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-card-release-3000-4242'))

    const status = await screen.findByTestId('port-card-action-status-3000-4242')
    expect(status).toHaveTextContent(/权限|permission/i)
    expect(screen.getByTestId('port-card-release-3000-4242')).toBeDisabled()
    expect(screen.queryByRole('dialog', { name: '释放端口' })).not.toBeInTheDocument()
    expect(releasePortMock).not.toHaveBeenCalled()
  })

  it('keeps port cards above the R8 breathing-room minimum height', async () => {
    await renderPortView()

    const card = screen.getByTestId('port-card-3000-4242')
    expect(card).toHaveAttribute('data-r8a-density', 'breathing-room')
    expect(card).toHaveAttribute('data-r8a-min-height', '96')
    expect(card.getAttribute('style') ?? '').toContain('min-height: var(--r8a-port-card-min-height, 96px)')
  })

  it('reserves the first port tour until the suspended monitor commits', async () => {
    const pending = deferred<{ default: () => null }>()
    const OtherTab = lazy(() => pending.promise)
    render(
      <Suspense fallback="loading tabs">
        <PortViewTestHarness />
        <OtherTab />
      </Suspense>
    )
    expect(screen.getByText('loading tabs')).toBeInTheDocument()
    expect.soft(window.localStorage.getItem('devhub:port-module-tour:v1')).toBeNull()

    await act(async () => pending.resolve({ default: () => null }))
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBe('auto-shown')
    expect(screen.queryByTestId('port-module-tour')).toBeInTheDocument()
  })

  it('reserves the first port tour for the main window, not a targeted or detached panel', async () => {
    const targeted = render(<PortView initialTarget={{ kind: 'port', value: String(portFixture.port) }} />)
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBeNull()
    targeted.unmount()
    window.history.replaceState(null, '', '/?r8PanelPopout=port-full')
    try {
      await renderPortView()
      expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBeNull()
      expect(screen.queryByTestId('port-module-tour')).not.toBeInTheDocument()
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('defers the port tour until the resident monitor becomes active', async () => {
    const { MonitorPanel } = await import('./MonitorPanel')
    const view = render(<MonitorPanel initialTab="port" active={false} />)
    const port = await screen.findByTestId('port-view-root')
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBeNull()
    expect(screen.queryByTestId('port-module-tour')).not.toBeInTheDocument()
    view.rerender(<MonitorPanel initialTab="port" active />)
    expect(screen.getByTestId('port-module-tour')).toBeInTheDocument()
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBe('auto-shown')
    fireEvent.click(screen.getByTestId('port-module-tour-next'))
    view.rerender(<MonitorPanel initialTab="port" active={false} />)
    expect(screen.queryByTestId('port-module-tour')).not.toBeInTheDocument()
    view.rerender(<MonitorPanel initialTab="port" active />)
    expect(screen.getByTestId('port-view-root')).toBe(port)
    expect(screen.getByTestId('port-module-tour')).toHaveAttribute('data-tour-step-id', 'security')
  })

  it('exposes a persisted three-step port module tour', async () => {
    await renderPortView()

    const tour = screen.getByTestId('port-module-tour')
    expect(tour).toHaveAttribute('role', 'dialog')
    expect(tour).toHaveAttribute('aria-modal', 'true')
    expect(tour).toHaveClass('fixed', 'z-[90]')
    const backdrop = tour.previousElementSibling
    expect(backdrop).toHaveClass('fixed', 'inset-0', 'z-[90]', 'pointer-events-none', 'bg-black/[0.55]')
    expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    expect(tour.className).not.toContain('100vmax')
    expect(tour).toHaveAttribute('data-tour-total-steps', '3')
    expect(tour).toHaveAttribute('data-tour-step-id', 'popout')
    expect(tour).toHaveAttribute('data-tour-real-port-count', '1')
    expect(tour).toHaveTextContent(':3000 / PID 4242 / vite')

    fireEvent.click(screen.getByTestId('port-module-tour-next'))
    expect(screen.getByTestId('port-module-tour')).toHaveAttribute('data-tour-step-id', 'security')
    expect(screen.getByTestId('port-module-tour-security-summary')).toHaveTextContent('本机')
    expect(screen.getByTestId('port-module-tour-security-summary')).toHaveTextContent('1')

    fireEvent.click(screen.getByTestId('port-module-tour-next'))
    expect(screen.getByTestId('port-module-tour')).toHaveAttribute('data-tour-step-id', 'relationship')

    fireEvent.click(screen.getByTestId('port-module-tour-done'))
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBe('dismissed')
    expect(screen.queryByTestId('port-module-tour')).not.toBeInTheDocument()
    expect(backdrop).not.toBeInTheDocument()

    expect(screen.queryByTestId('port-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('records the automatic port tour before remount without a manual reopen entry', async () => {
    const first = await renderPortView()
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBe('auto-shown')
    expect(screen.getByTestId('port-module-tour')).toBeInTheDocument()

    first.unmount()
    await renderPortView()
    expect(screen.queryByTestId('port-module-tour')).not.toBeInTheDocument()

    expect(screen.queryByTestId('port-module-tour-open-button')).not.toBeInTheDocument()
  })

  it('runs tour actions against the current real port instead of mock examples', async () => {
    await renderPortView()

    fireEvent.click(screen.getByTestId('port-module-tour-action-popout'))
    await waitFor(() => expect(panelOpenPopoutMock).toHaveBeenCalledWith(
      'port-detail',
      'port:3000:pid:4242',
      portTargetFixture
    ))
    expect(document.querySelector('[data-testid^="port-popout-card-"]')).toBeNull()

    fireEvent.click(screen.getByTestId('port-module-tour-next'))
    fireEvent.click(screen.getByTestId('port-module-tour-action-security'))
    expect(screen.getByTestId('port-view-root')).toHaveAttribute('data-port-view-mode', 'cards')
    expect(screen.getByTestId('port-card-3000-4242')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('port-module-tour-next'))
    fireEvent.click(screen.getByTestId('port-module-tour-action-relationship'))
    await waitFor(() => expect(screen.getByTestId('port-view-root')).toHaveAttribute('data-port-view-mode', 'relationship'))
    expect(screen.getByTestId('relationship-graph')).toBeInTheDocument()
  })

  it('keeps tour actions disabled when no real ports are scanned', async () => {
    mockUsePorts([])
    await renderPortView()

    const action = screen.getByTestId('port-module-tour-action-popout')
    expect(action).toBeDisabled()
    fireEvent.click(action)

    expect(screen.getByTestId('port-module-tour')).toHaveAttribute('data-tour-real-port-count', '0')
    expect(screen.getByTestId('port-module-tour-no-port')).toHaveTextContent('不创建示例端口')
    expect(document.querySelector('[data-testid^="port-popout-card-"]')).toBeNull()
    expect(panelOpenPopoutMock).not.toHaveBeenCalled()
  })

  it('switches across the three port view modes and persists the choice', async () => {
    await renderPortView()

    const root = screen.getByTestId('port-view-root')
    expect(root).toHaveAttribute('data-port-view-modes', 'cards,list,relationship')
    expect(root).toHaveAttribute('data-port-view-mode', 'cards')
    expect(screen.getByTestId('port-card-3000-4242')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('列表'))
    expect(root).toHaveAttribute('data-port-view-mode', 'list')
    expect(window.localStorage.getItem('devhub:port-view-mode')).toBe('list')
    expect(screen.getByTestId('port-list-item-3000-4242')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('关系图'))
    expect(root).toHaveAttribute('data-port-view-mode', 'relationship')
    expect(window.localStorage.getItem('devhub:port-view-mode')).toBe('relationship')
    expect(screen.getByTestId('relationship-graph')).toBeInTheDocument()
  })

  it('renders only virtual rows when the scanner contains hundreds of ports', async () => {
    mockUsePorts(Array.from({ length: 300 }, (_, index) => ({
      ...portFixture,
      port: 10_000 + index,
      pid: 20_000 + index,
      localAddress: `127.0.0.1:${10_000 + index}`
    })))

    await renderPortView()

    expect(screen.getByTestId('port-virtual-canvas')).toHaveAttribute('data-total-port-count', '300')
    expect(document.querySelectorAll('[data-r8a-port-card="true"]')).toHaveLength(4)
    expect(screen.queryByTestId('port-card-10299-20299')).not.toBeInTheDocument()
  })

  it('searches ports by number, protocol, state, process, PID, address and service label without input overlap', async () => {
    mockUsePorts([
      portFixture,
      {
        ...portFixture,
        port: 5432,
        pid: 9000,
        processName: 'postgres',
        state: 'ESTABLISHED',
        protocol: 'UDP',
        localAddress: '127.0.0.1:5432',
        foreignAddress: '10.0.0.5:443'
      }
    ])
    await renderPortView()
    const search = screen.getByRole('searchbox', { name: '搜索端口' })
    expect(search).toHaveClass('port-search-field__input')
    expect(search.closest('.port-search-field')).not.toBeNull()
    expect(search.previousElementSibling).toHaveAttribute('data-port-search-slot', 'icon')

    for (const query of ['5432', 'udp', 'established', 'postgres', '9000', '10.0.0.5', 'postgresql']) {
      fireEvent.change(search, { target: { value: query } })
      expect(screen.getByTestId('port-card-5432-9000')).toBeInTheDocument()
      expect(screen.queryByTestId('port-card-3000-4242')).not.toBeInTheDocument()
    }

    fireEvent.click(screen.getByRole('button', { name: '清除端口搜索' }))
    expect(screen.getByTestId('port-card-3000-4242')).toBeInTheDocument()
  })

  it('exposes exactly one canonical whole-Port BrowserWindow action without reinterpreting port-detail', async () => {
    await renderPortView()

    const buttons = screen.getAllByTestId('port-full-independent-window')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toHaveAttribute('data-r8c-panel-detach', 'port-full')
    expect(document.querySelector('[data-r8c-panel-detach="port-detail"]')).toBeNull()

    fireEvent.click(buttons[0])
    await waitFor(() => expect(panelOpenPopoutMock).toHaveBeenCalledWith(
      'port-full',
      'r8-panel-port-full',
      { kind: 'singleton', surface: 'port-full' }
    ))
  })

  it('does not expose the whole-Port BrowserWindow action in detail-only mode', async () => {
    mockUsePorts([portFixture], portFixture.port)
    render(<PortView detailOnly />)

    expect(await screen.findByTestId('port-detail-drawer-view')).toBeInTheDocument()
    expect(screen.getByTestId('port-detail-dialog')).toHaveAttribute('data-detail-mode', 'embedded')
    expect(screen.getByTestId('port-detail-dialog')).not.toHaveAttribute('aria-modal')
    expect(screen.queryByTestId('port-detail-backdrop')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-detail-resize-handle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-full-independent-window')).toBeNull()
    expect(window.localStorage.getItem('devhub:port-module-tour:v1')).toBeNull()
  })

  it('restores the persisted port view mode on mount', async () => {
    window.localStorage.setItem('devhub:port-view-mode', 'list')

    await renderPortView()

    expect(screen.getByTestId('port-view-root')).toHaveAttribute('data-port-view-mode', 'list')
    expect(screen.getByTestId('port-list-item-3000-4242')).toBeInTheDocument()
  })

  it('requires confirmation before releasing a port from the card', async () => {
    await renderPortView()

    fireEvent.click(screen.getByRole('button', { name: '释放端口' }))

    expect(releasePortMock).not.toHaveBeenCalled()
    expect(await screen.findByRole('dialog', { name: '释放端口' })).toBeInTheDocument()
    expect(screen.getByText('确定要释放端口 3000 吗？这将终止进程 "vite" (PID: 4242)。')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(releasePortMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '释放端口' }))
    expect(await screen.findByRole('dialog', { name: '释放端口' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '释放' }))

    expect(releasePortMock).toHaveBeenCalledTimes(1)
    expect(releasePortMock).toHaveBeenCalledWith({
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1:3000',
        port: 3000,
        owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
      },
      requestId: expect.any(String),
      confirmedBy: 'port-release-confirm-dialog'
    })
  })

  it('disables card release for privileged ports without opening confirmation', async () => {
    const privilegedPort = { ...portFixture, port: 80, localAddress: '0.0.0.0:80' }
    mockUsePorts([privilegedPort])
    await renderPortView()

    const releaseButton = screen.getByTestId('port-card-release-80-4242')
    expect(releaseButton).toBeDisabled()
    expect(releaseButton).toHaveAttribute('title', expect.stringContaining('端口号小于 1024'))
    fireEvent.click(releaseButton)

    expect(screen.queryByRole('dialog', { name: '释放端口' })).not.toBeInTheDocument()
    expect(resolvePortTargetMock).not.toHaveBeenCalled()
    expect(releasePortMock).not.toHaveBeenCalled()
  })

  it('clears a stale release failure after the same tuple is explicitly rebound to a new generation', async () => {
    releasePortMock.mockRejectedValueOnce(new Error('E_STALE:C:/internal/private-path'))
    await renderPortView()
    fireEvent.click(screen.getByRole('button', { name: '释放端口' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '释放端口' })).getByRole('button', { name: '释放' }))

    const status = await screen.findByTestId('port-card-action-status-3000-4242')
    expect(status).toHaveTextContent('该 PID 已属于另一进程代际')
    expect(status).not.toHaveTextContent('C:/internal/private-path')
    expect(screen.getByTestId('port-card-release-3000-4242')).toBeDisabled()

    const replacementTarget: PortDetailTarget = {
      ...portTargetFixture,
      owner: { kind: 'process', pid: portFixture.pid, processStartedAt: 2_000 }
    }
    resolvePortTargetMock.mockResolvedValueOnce({
      requestId: crypto.randomUUID(),
      observedAt: Date.now(),
      status: 'resolved',
      target: replacementTarget,
      retryable: false
    })
    fireEvent.click(screen.getByTestId('port-card-3000-4242'))

    await waitFor(() => expect(selectPortTargetMock).toHaveBeenCalledWith(replacementTarget))
    expect(screen.queryByTestId('port-card-action-status-3000-4242')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-card-release-3000-4242')).toBeEnabled()
  })

  it('does not trust renderer process rows to rewrite a card release generation', async () => {
    await renderPortView()
    fireEvent.click(screen.getByRole('button', { name: '释放端口' }))
    expect(await screen.findByRole('dialog', { name: '释放端口' })).toBeInTheDocument()

    act(() => {
      useScannerStore.setState({ processes: [{ pid: portFixture.pid, startTimeReal: 2_000 } as never] })
    })

    expect(screen.getByRole('dialog', { name: '释放端口' })).toBeInTheDocument()
    expect(releasePortMock).not.toHaveBeenCalled()
  })

  it('does not trust renderer process rows to rewrite a list release generation', async () => {
    await renderPortView()
    fireEvent.click(screen.getByTitle('列表'))
    fireEvent.click(screen.getByTitle('释放端口'))
    expect(await screen.findByRole('dialog', { name: '释放端口' })).toBeInTheDocument()

    act(() => {
      useScannerStore.setState({ processes: [{ pid: portFixture.pid, startTimeReal: 2_000 } as never] })
    })

    expect(screen.getByRole('dialog', { name: '释放端口' })).toBeInTheDocument()
    expect(releasePortMock).not.toHaveBeenCalled()
  })

  it('syncs port view state through the real popout bridge key with debounce', async () => {
    vi.useFakeTimers()
    let bridgeCallback: ((message: PopoutBridgeMessage) => void) | null = null
    popoutOnBridgeMessageMock.mockImplementation((callback: (message: PopoutBridgeMessage) => void) => {
      bridgeCallback = callback
      return vi.fn()
    })

    try {
      await renderPortView()

      fireEvent.change(screen.getByRole('searchbox', { name: '搜索端口' }), { target: { value: '3000' } })
      fireEvent.click(screen.getByTitle('列表'))

      act(() => {
        vi.advanceTimersByTime(130)
      })

      const lastCall = popoutBridgeMessageMock.mock.calls.at(-1)?.[0]
      expect(lastCall).toMatchObject({
        type: 'sync',
        key: 'port-view-state',
        value: expect.objectContaining({
          selectedPortTarget: null,
          selectionRevision: 0,
          filter: 'all',
          searchPort: '3000',
          viewMode: 'list'
        })
      })

      act(() => {
        bridgeCallback?.({
          windowId: 'browser-popout-1',
          type: 'sync',
          key: 'port-view-state',
          value: {
            selectedPortTarget: portTargetFixture,
            selectionRevision: 1,
            filter: 'exposed',
            searchPort: '42',
            viewMode: 'relationship'
          } satisfies PortPopoutViewSyncState
        })
      })

      expect(screen.getByTestId('port-view-root')).toHaveAttribute('data-port-view-mode', 'relationship')
      expect(screen.getByRole('searchbox', { name: '搜索端口' })).toHaveValue('42')
      expect(usePortStore.getState()).toMatchObject({
        selectedPort: portTargetFixture.port,
        selectedPortTarget: portTargetFixture,
        selectionRevision: 1
      })
    } finally {
      vi.useRealTimers()
    }
  })

})
