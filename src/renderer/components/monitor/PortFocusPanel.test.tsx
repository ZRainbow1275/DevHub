import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { PortDetailIncrementalResult, PortFocusData, PortInfo } from '@shared/types-extended'
import {
  createPortDetailTargetKey,
  type PortDetailRequest,
  type PortDetailTarget,
  type PortReleaseRequest,
} from '@shared/schemas/r8-runtime'
import { getConflictingListenerProcesses, PortFocusPanel } from './PortFocusPanel'
import i18n from '../../i18n'
import { __resetPanelPopoutListStoreForTests } from '../../stores/panelPopoutListStore'
import { useScannerStore } from '../../stores/scannerStore'
import { usePortStore } from '../../stores/portStore'

const basePort: PortInfo = {
  port: 3000,
  pid: 4242,
  processName: 'vite',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1',
  foreignAddress: '*:*',
  projectId: 'project-alpha',
  source: 'netstat'
}

const siblingPort: PortInfo = {
  port: 5173,
  pid: 4242,
  processName: 'vite',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1',
  foreignAddress: '*:*'
}

const conflictingListener: PortInfo = {
  ...basePort,
  pid: 4343,
  processName: 'other-listener'
}

const connectionFixture: PortFocusData['connections'][number] = {
  localAddress: '127.0.0.1:3000',
  foreignAddress: '10.0.0.5:443',
  state: 'ESTABLISHED',
  direction: 'outbound',
  foreignProcessName: 'remote-api'
}

const processChildFixture: PortFocusData['processChildren'][number] = {
  pid: 4300,
  name: 'vite-worker',
  cpu: 0.7,
  memory: 24
}

const baseTarget: PortDetailTarget = {
  kind: 'port',
  protocol: basePort.protocol,
  localAddress: basePort.localAddress,
  port: basePort.port,
  owner: { kind: 'process', pid: basePort.pid, processStartedAt: 1_000 }
}

const completeFocusData: PortFocusData = {
  port: basePort,
  process: {
    pid: 4242,
    name: 'vite',
    cpu: 2.5,
    memory: 128,
    threadCount: 8,
    handleCount: 64,
    userName: 'developer',
    commandLine: 'vite --host'
  } as never,
  siblingPorts: [siblingPort],
  connections: [],
  processChildren: [],
  availability: {
    process: { state: 'ready', provenance: 'process-scanner', observedAt: 1, retryable: false },
    siblingPorts: { state: 'ready', provenance: 'scanner-cache', observedAt: 1, retryable: false },
    connections: { state: 'empty', provenance: 'scanner-cache', observedAt: 1, retryable: false },
    processChildren: { state: 'empty', provenance: 'process-scanner', observedAt: 1, retryable: false }
  }
}

const groupedFocusData: PortFocusData = {
  ...completeFocusData,
  connections: [connectionFixture],
  processChildren: [processChildFixture],
  availability: {
    ...completeFocusData.availability,
    connections: { state: 'ready', provenance: 'scanner-cache', observedAt: 1, retryable: false },
    processChildren: { state: 'ready', provenance: 'process-scanner', observedAt: 1, retryable: false }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

function renderPanel(
  result: Omit<PortDetailIncrementalResult, 'target' | 'requestId' | 'revision'> & { revision?: number },
  lastScanTime = new Date(Date.now() - 5000),
  presentation: 'focus' | 'embedded' = 'focus',
  allPorts: PortInfo[] = [basePort, siblingPort]
) {
  const getPortFocusData = vi.fn().mockResolvedValue(null)
  const getPortDetailIncremental = vi.fn(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
    ...result,
    target: request.target,
    requestId: request.requestId,
    revision: result.revision ?? 1
  }))
  const cancelPortQuery = vi.fn().mockResolvedValue(true)
  const releasePort = vi.fn(async (_request: PortReleaseRequest) => true)
  const onClose = vi.fn()
  const onFocusProcess = vi.fn()

  render(
    <I18nextProvider i18n={i18n}>
      <PortFocusPanel
        port={basePort}
        target={baseTarget}
        presentation={presentation}
        onClose={onClose}
        getPortFocusData={getPortFocusData}
        getPortDetailIncremental={getPortDetailIncremental}
        cancelPortQuery={cancelPortQuery}
        releasePort={releasePort}
        allPorts={allPorts}
        lastScanTime={lastScanTime}
        onFocusProcess={onFocusProcess}
      />
    </I18nextProvider>
  )

  return {
    getPortFocusData,
    getPortDetailIncremental,
    cancelPortQuery,
    releasePort,
    onClose,
    onFocusProcess
  }
}

describe('PortFocusPanel', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    delete document.documentElement.dataset.motionLevel
    delete document.documentElement.dataset.a11yReducedMotion
    window.sessionStorage.clear()
    __resetPanelPopoutListStoreForTests()
    useScannerStore.setState({
      processes: [{ pid: basePort.pid, startTimeReal: 1_000 } as never]
    })
    usePortStore.setState({ portDetails: new Map() })
  })

  it('reports conflicts only for overlapping listeners of the same protocol', () => {
    const wildcard = { ...basePort, localAddress: '0.0.0.0:3000' }
    const concrete = { ...conflictingListener, localAddress: '127.0.0.1:3000' }
    const udp = { ...conflictingListener, protocol: 'UDP' as const, localAddress: '0.0.0.0:3000' }
    const distinctAddress = { ...conflictingListener, localAddress: '192.168.1.20:3000' }

    expect(getConflictingListenerProcesses(wildcard, [wildcard, concrete, udp]).map(port => port.pid))
      .toEqual([wildcard.pid, concrete.pid])
    expect(getConflictingListenerProcesses(concrete, [concrete, udp])).toHaveLength(1)
    expect(getConflictingListenerProcesses(concrete, [concrete, distinctAddress])).toHaveLength(1)
  })

  it('使用完整端口元组和当前 owner 代际打开原有独立详情窗口', async () => {
    const openPopout = vi.fn(async () => undefined)
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, listPopouts: vi.fn(async () => []) } }
    })
    renderPanel({ data: null, source: 'cache', isStale: false })

    expect(await screen.findByTestId('port-focus-panel')).toHaveAttribute(
      'data-detach-capability',
      'browserwindow-independent'
    )
    expect(screen.queryByTestId('port-focus-detach-popout-button')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('port-focus-independent-window'))

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith(
      'port-detail',
      'port:3000:pid:4242',
      {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
      }
    ))
  })

  it('renders basic data immediately and requests detail with an exact UUID lease', async () => {
    const { getPortDetailIncremental } = renderPanel({ data: null, source: 'cache', isStale: false })

    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'true')
    expect(screen.getByTestId('port-basic-information')).toHaveTextContent('3000')
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledOnce())
    expect(getPortDetailIncremental.mock.calls[0]?.[0]).toMatchObject({
      target: baseTarget,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/)
    })
    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    expect(await screen.findByTestId('port-process-availability')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-process-availability')).not.toHaveTextContent('详情增强仍在进行')
  })

  it('does not restart exact enrichment when the same target receives a newer scanner snapshot', async () => {
    const pending = deferred<PortDetailIncrementalResult>()
    const getPortDetailIncremental = vi.fn((_request: PortDetailRequest) => pending.promise)
    const cancelPortQuery = vi.fn().mockResolvedValue(true)
    const onClose = vi.fn()
    const renderPanelAt = (port: PortInfo, lastScanTime: Date) => (
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={port}
          target={baseTarget}
          onClose={onClose}
          getPortDetailIncremental={getPortDetailIncremental}
          cancelPortQuery={cancelPortQuery}
          allPorts={[port]}
          lastScanTime={lastScanTime}
        />
      </I18nextProvider>
    )
    const view = render(renderPanelAt(basePort, new Date(1_000)))

    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledOnce())
    view.rerender(renderPanelAt({ ...basePort }, new Date(2_000)))
    await act(async () => { await Promise.resolve() })

    expect(getPortDetailIncremental).toHaveBeenCalledOnce()
    expect(cancelPortQuery).not.toHaveBeenCalled()

    const request = getPortDetailIncremental.mock.calls[0]?.[0]
    await act(async () => {
      pending.resolve({
        data: completeFocusData,
        source: 'incremental',
        isStale: false,
        target: request.target,
        requestId: request.requestId,
        revision: 1
      })
      await pending.promise
    })

    await waitFor(() => expect(screen.queryByTestId('port-detail-refreshing')).not.toBeInTheDocument())
    expect(getPortDetailIncremental).toHaveBeenCalledOnce()
  })

  it('does not publish a green no-conflict result from an unresolved stale inventory', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          targetState="unresolved"
          basicSnapshotAvailable
          allPorts={[basePort]}
          onClose={vi.fn()}
        />
      </I18nextProvider>
    )

    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-basic-ready', 'false')
    fireEvent.click(screen.getByRole('tab', { name: '安全' }))
    expect(screen.getByTestId('port-detail-conflict-state')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-conflict-state')).not.toHaveTextContent('未检测到冲突监听器')
  })

  it('marks a retained positive conflict as stale while exact inventory is unavailable', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          targetState="unresolved"
          basicSnapshotAvailable
          allPorts={[basePort, conflictingListener]}
          onClose={vi.fn()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '安全' }))
    expect(screen.getByTestId('port-detail-conflict-state')).toHaveAttribute('data-availability-state', 'stale')
    expect(screen.getByTestId('port-detail-conflict-state')).toHaveTextContent('2')
  })

  it('renders a typed stale reason instead of collapsing identity loss into provider error', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 1)
    const { getPortDetailIncremental } = renderPanel({
      data: null,
      source: 'cache',
      isStale: true,
      revision: 2,
      failure: {
        code: 'E_STALE',
        unavailableReason: 'port-target-reused',
        message: 'The exact port target changed',
        retryable: true,
      },
    })

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    const availability = await screen.findByTestId('port-connections-availability')
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(getPortDetailIncremental).toHaveBeenCalledOnce()
    expect(availability).toHaveAttribute('data-availability-state', 'stale')
    expect(availability).toHaveAttribute('data-unavailable-reason', 'port-target-reused')
    expect(availability).toHaveTextContent('E_STALE')
    expect(availability).toHaveTextContent('该 PID 已属于另一进程代际')
    expect(availability).not.toHaveTextContent('The exact port target changed')
    expect(screen.getByTestId('port-sibling-ports-availability')).toHaveAttribute('data-availability-state', 'stale')
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data).toMatchObject({
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: []
    })
    expect(screen.queryByText(/10\.0\.0\.5:443/)).not.toBeInTheDocument()
    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale')
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
    expect(screen.getByTestId('port-view-in-graph-button')).toBeDisabled()
    expect(screen.getByTestId('port-global-topology-action-button')).toBeDisabled()
    expect(screen.queryByTestId('port-focus-process-button')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '关系' })).toBeDisabled()
    fireEvent.click(screen.getByRole('tab', { name: '安全' }))
    expect(screen.getByTestId('port-detail-exact-target-state')).not.toHaveTextContent('已验证')
  })

  it('keeps a remounted exact target stale until a fresh probe succeeds', async () => {
    const targetKey = createPortDetailTargetKey(baseTarget)
    const staleAvailability = {
      state: 'stale' as const,
      provenance: 'none' as const,
      observedAt: 2,
      reason: 'E_STALE: target changed',
      unavailableReason: 'port-target-reused' as const,
      retryable: true,
    }
    usePortStore.setState({
      portDetails: new Map([[targetKey, {
        revision: 2,
        data: {
          ...completeFocusData,
          process: null,
          siblingPorts: [],
          connections: [],
          processChildren: [],
          availability: {
            process: staleAvailability,
            siblingPorts: staleAvailability,
            connections: staleAvailability,
            processChildren: staleAvailability,
          },
        },
      }]]),
    })
    const next = deferred<PortDetailIncrementalResult>()
    const getPortDetailIncremental = vi.fn((_request: PortDetailRequest) => next.promise)
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          targetState="resolved"
          onClose={vi.fn()}
          getPortDetailIncremental={getPortDetailIncremental}
          releasePort={vi.fn()}
          allPorts={[basePort]}
        />
      </I18nextProvider>
    )

    expect(screen.getByTestId('port-focus-panel')).toHaveAttribute('data-port-detail-target-state', 'stale')
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
    expect(screen.getByTestId('port-view-in-graph-button')).toBeDisabled()
    expect(screen.getByTestId('port-global-topology-action-button')).toBeDisabled()

    await act(async () => {
      next.resolve({
        target: baseTarget,
        requestId: getPortDetailIncremental.mock.calls[0]?.[0].requestId ?? '',
        revision: 3,
        data: completeFocusData,
        source: 'incremental',
        isStale: false,
      })
      await next.promise
    })

    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute(
      'data-port-detail-target-state',
      'resolved'
    ))
  })

  it('revalidates the same exact key after an explicit refresh from typed stale state', async () => {
    const { getPortDetailIncremental } = renderPanel({
      data: null,
      source: 'cache',
      isStale: true,
      revision: 1,
      failure: {
        code: 'E_STALE',
        unavailableReason: 'port-target-missing',
        message: 'The exact port target is temporarily missing',
        retryable: true,
      },
    })
    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'stale'))

    const retry = deferred<PortDetailIncrementalResult>()
    getPortDetailIncremental.mockImplementationOnce(() => retry.promise)
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))

    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledTimes(2))
    const status = screen.getByTestId('port-detail-header-status')
    expect(status).toHaveAttribute('data-availability-state', 'stale')
    expect(status).not.toHaveTextContent('监听中')
    const retryRequest = getPortDetailIncremental.mock.calls[1]?.[0] as PortDetailRequest
    await act(async () => retry.resolve({
      target: retryRequest.target,
      requestId: retryRequest.requestId,
      data: completeFocusData,
      source: 'incremental',
      isStale: false,
      revision: 2,
    }))
    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'resolved'))
    expect(screen.getByTestId('port-view-in-graph-button')).toBeEnabled()
    expect(screen.getByRole('tab', { name: '关系' })).toBeEnabled()
  })

  it('keeps exact actions stale when a retry cannot revalidate the invalidated identity', async () => {
    const { getPortDetailIncremental } = renderPanel({
      data: null,
      source: 'cache',
      isStale: true,
      revision: 1,
      failure: {
        code: 'E_STALE',
        unavailableReason: 'port-target-reused',
        message: 'target changed',
        retryable: true,
      },
    })
    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'stale'))

    getPortDetailIncremental.mockImplementationOnce(async (request) => ({
      target: request.target,
      requestId: request.requestId,
      data: null,
      source: 'timeout',
      isStale: true,
      revision: 2,
      failure: {
        code: 'E_NOT_READY',
        unavailableReason: 'scanner-unavailable',
        message: 'scanner unavailable',
        retryable: true,
      },
    }))
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))

    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('port-focus-panel'))
      .toHaveAttribute('data-port-detail-target-state', 'stale'))
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
    expect(screen.getByTestId('port-view-in-graph-button')).toBeDisabled()
    expect(screen.getByTestId('port-global-topology-action-button')).toBeDisabled()
    expect(screen.queryByTestId('port-focus-process-button')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '关系' })).toBeDisabled()
  })

  it('keeps exact trusted rows while publishing terminal unavailable availability', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 1)
    renderPanel({ data: null, source: 'timeout', isStale: true })

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(await screen.findByText(/10\.0\.0\.5:443/)).toBeInTheDocument()
    expect(screen.getByTestId('port-connections-availability')).toHaveAttribute(
      'data-availability-state',
      'unavailable'
    )
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('unavailable')
  })

  it('publishes pending and terminal availability to the exact cache without clearing trusted rows', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 1)
    const pending = deferred<PortDetailIncrementalResult>()
    const getPortDetailIncremental = vi.fn((_request: PortDetailRequest): Promise<PortDetailIncrementalResult> => pending.promise)

    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          allPorts={[basePort, siblingPort]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledOnce())
    expect(screen.getByTestId('port-detail-refreshing')).toBeInTheDocument()
    expect(screen.getByText(/10\.0\.0\.5:443/)).toBeInTheDocument()
    expect(screen.getByTestId('port-connections-availability')).toHaveAttribute('data-availability-state', 'partial')
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('ready')

    const request = getPortDetailIncremental.mock.calls[0]?.[0]
    if (!request) throw new Error('Expected one exact request')
    await act(async () => {
      pending.resolve({
        target: request.target,
        requestId: request.requestId,
        revision: 2,
        data: null,
        source: 'timeout',
        isStale: true,
      })
      await pending.promise
    })
    await waitFor(() => expect(screen.getByTestId('port-connections-availability')).toHaveAttribute('data-availability-state', 'unavailable'))
    expect(screen.getByText(/10\.0\.0\.5:443/)).toBeInTheDocument()
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('unavailable')
  })

  it('replaces local pending availability with a successful provider result', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 1)
    const pending = deferred<PortDetailIncrementalResult>()
    const getPortDetailIncremental = vi.fn((_request: PortDetailRequest): Promise<PortDetailIncrementalResult> => pending.promise)

    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          allPorts={[basePort, siblingPort]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(screen.getByTestId('port-connections-availability')).toHaveAttribute('data-availability-state', 'partial'))
    const request = getPortDetailIncremental.mock.calls[0]?.[0]
    if (!request) throw new Error('Expected one exact request')

    const success: PortFocusData = {
      ...groupedFocusData,
      availability: {
        ...groupedFocusData.availability,
        connections: { state: 'ready', provenance: 'scanner-cache', observedAt: 2, retryable: false },
      },
    }
    await act(async () => {
      pending.resolve({
        target: request.target,
        requestId: request.requestId,
        revision: 2,
        data: success,
        source: 'incremental',
        isStale: false,
      })
      await pending.promise
    })

    await waitFor(() => expect(screen.queryByTestId('port-connections-availability')).not.toBeInTheDocument())
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('ready')
  })

  it('keeps transport failure local and recovers canonical availability on retry', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 1)
    const success: PortFocusData = {
      ...groupedFocusData,
      availability: {
        ...groupedFocusData.availability,
        connections: { state: 'ready', provenance: 'scanner-cache', observedAt: 2, retryable: false },
      },
    }
    const getPortDetailIncremental = vi.fn()
      .mockRejectedValueOnce(new Error('E_BUSY'))
      .mockImplementationOnce(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
        target: request.target,
        requestId: request.requestId,
        revision: 2,
        data: success,
        source: 'incremental',
        isStale: false,
      }))

    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          allPorts={[basePort, siblingPort]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(await screen.findByText('端口详情加载失败')).toBeInTheDocument()
    expect(screen.queryByText('E_BUSY')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-connections-availability')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('ready')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('端口详情加载失败')).not.toBeInTheDocument())
    expect(screen.queryByTestId('port-connections-availability')).not.toBeInTheDocument()
    expect(screen.getByText(/10\.0\.0\.5:443/)).toBeInTheDocument()
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('ready')
  })

  it('does not let an older terminal result overwrite a newer presentation', async () => {
    usePortStore.getState().updatePortDetail(baseTarget, groupedFocusData, 3)
    renderPanel({ data: null, source: 'timeout', isStale: true, revision: 2 })

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(screen.getByText(/10\.0\.0\.5:443/)).toBeInTheDocument())
    expect(screen.queryByTestId('port-connections-availability')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-stale-warning')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-detail-header-status')).toHaveAttribute('data-availability-state', 'ready')
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.revision).toBe(3)
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(baseTarget))?.data.availability.connections.state)
      .toBe('ready')
  })

  it('does not render unverified zero counts for sibling ports or child processes', async () => {
    renderPanel({
      data: {
        ...completeFocusData,
        siblingPorts: [],
        processChildren: [],
        availability: {
          ...completeFocusData.availability,
          siblingPorts: { state: 'stale', provenance: 'scanner-cache', observedAt: 2, retryable: true },
          processChildren: { state: 'unavailable', provenance: 'process-scanner', observedAt: 2, retryable: true },
        },
      },
      source: 'incremental',
      isStale: true,
    }, new Date(), 'focus', [basePort])

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await screen.findByTestId('port-sibling-ports-availability')
    expect(screen.getByRole('tabpanel', { name: '网络' })).toHaveTextContent('关联端口')
    expect(screen.getByRole('tabpanel', { name: '网络' })).not.toHaveTextContent('关联端口（0）')

    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    await screen.findByTestId('port-process-children-availability')
    expect(screen.getByRole('tabpanel', { name: '进程' })).toHaveTextContent('子进程')
    expect(screen.getByRole('tabpanel', { name: '进程' })).not.toHaveTextContent('子进程（0）')
  })

  it('does not relabel a reused PID generation as the stale target sibling set', async () => {
    const getPortDetailIncremental = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          targetState="stale"
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          allPorts={[basePort, siblingPort]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    const availability = await screen.findByTestId('port-sibling-ports-availability')
    expect(availability).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.queryByText(':3001')).not.toBeInTheDocument()
    expect(screen.getByRole('tabpanel', { name: '网络' })).not.toHaveTextContent('关联端口（0）')
    expect(getPortDetailIncremental).not.toHaveBeenCalled()
  })

  it('marks a trusted basic snapshot stale when the exact target generation is stale', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          targetState="stale"
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={vi.fn()}
          allPorts={[basePort]}
          basicSnapshotAvailable
        />
      </I18nextProvider>
    )

    const status = screen.getByTestId('port-detail-header-status')
    expect(status).toHaveAttribute('data-availability-state', 'stale')
    expect(status).toHaveTextContent('显示缓存数据')
    expect(status).not.toHaveTextContent('监听中')
  })

  it('does not derive sibling rows from a generation-less scanner snapshot while exact detail is pending', async () => {
    const pending = deferred<PortDetailIncrementalResult>()
    const getPortDetailIncremental = vi.fn(() => pending.promise)
    const view = render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          allPorts={[basePort, siblingPort]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledOnce())
    expect(screen.getByTestId('port-sibling-ports-availability')).toHaveAttribute('data-availability-state', 'partial')
    expect(screen.queryByText(':5173')).not.toBeInTheDocument()
    view.unmount()
  })

  it('distinguishes a terminal unavailable connection probe from a confirmed empty result', async () => {
    const first = renderPanel({ data: null, source: 'incremental', isStale: false })
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))

    const unavailable = await screen.findByTestId('port-connections-availability')
    expect(unavailable).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByRole('tabpanel', { name: '网络' })).toHaveTextContent('网络连接')
    expect(screen.getByRole('tabpanel', { name: '网络' })).not.toHaveTextContent('网络连接（0）')
    expect(unavailable).not.toHaveTextContent('详情增强仍在进行')

    first.onClose.mockClear()
  })

  it('shows a zero count only when the provider explicitly confirms an empty connection set', async () => {
    renderPanel({ data: completeFocusData, source: 'incremental', isStale: false })
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))

    const availability = await screen.findByTestId('port-connections-availability')
    expect(availability).toHaveAttribute('data-availability-state', 'empty')
    expect(availability).toHaveTextContent('已确认无活动连接')
    expect(screen.getByRole('tabpanel', { name: '网络' })).toHaveTextContent('网络连接（0）')
  })

  it('shows section-level provenance when non-null process details are partial', async () => {
    renderPanel({
      data: {
        ...completeFocusData,
        availability: {
          ...completeFocusData.availability,
          process: {
            state: 'partial',
            provenance: 'process-scanner',
            observedAt: 2,
            reason: 'access denied for command line',
            unavailableReason: 'permission-denied',
            retryable: true
          }
        }
      },
      source: 'incremental',
      isStale: false
    })

    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    const notice = await screen.findByTestId('port-process-availability')
    expect(notice).toHaveAttribute('data-availability-state', 'partial')
    expect(notice).toHaveAttribute('data-availability-provenance', 'process-scanner')
    expect(notice).toHaveTextContent('部分可用')
    expect(notice).toHaveTextContent('验证精确端口目标时权限不足')
    expect(notice).not.toHaveTextContent('access denied for command line')
  })

  it('localizes a detail load failure without exposing provider error text', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={vi.fn().mockRejectedValue(new Error('provider failed with internal path'))}
          allPorts={[basePort, siblingPort]}
        />
      </I18nextProvider>
    )

    expect(await screen.findByText('端口详情加载失败')).toBeInTheDocument()
    expect(screen.queryByText(/provider failed with internal path/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(await screen.findByTestId('port-sibling-ports-availability'))
      .toHaveAttribute('data-availability-state', 'unavailable')
  })

  it('keeps canonical user and command rows visible when a permission-limited probe cannot read them', async () => {
    renderPanel({
      data: {
        ...completeFocusData,
        process: {
          ...completeFocusData.process,
          userName: undefined,
          commandLine: '',
          unavailableFields: ['userName', 'commandLine']
        } as never,
        availability: {
          ...completeFocusData.availability,
          process: {
            state: 'partial',
            provenance: 'process-scanner',
            observedAt: 2,
            reason: 'permission-denied',
            unavailableReason: 'permission-denied',
            requiresElevation: true,
            retryable: true
          }
        }
      },
      source: 'incremental',
      isStale: false
    })

    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    expect(await screen.findByTestId('port-process-availability')).toHaveAttribute('data-unavailable-reason', 'permission-denied')
    expect(screen.getByTestId('port-process-availability')).toHaveAttribute('data-requires-elevation', 'true')
    expect(screen.getByTestId('port-detail-process-user')).toHaveAttribute('data-availability-state', 'unavailable')
    expect(screen.getByTestId('port-detail-process-command')).toHaveAttribute('data-availability-state', 'unavailable')
  })

  it('keeps exact-only process and topology actions unavailable without an owner generation', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          targetState="unresolved"
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={vi.fn()}
          releasePort={vi.fn()}
          onFocusProcess={vi.fn()}
        />
      </I18nextProvider>
    )

    expect(await screen.findByTestId('port-view-in-graph-button')).toBeDisabled()
    expect(screen.getByTestId('port-global-topology-action-button')).toBeDisabled()
    expect(screen.queryByTestId('port-attached-topology-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-global-topology-button')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-focus-independent-window')).toBeDisabled()
    expect(screen.getByTestId('port-focus-independent-window')).toHaveAttribute('data-exact-action-state', 'unavailable')
    expect(screen.getByTestId('port-view-in-graph-button')).toHaveAccessibleDescription(/精确|exact/i)
    expect(screen.getByTestId('port-detail-release-button')).toHaveAccessibleDescription(/精确|exact/i)
    expect(screen.getByRole('tab', { name: '关系' })).toBeDisabled()
    const networkTab = screen.getByRole('tab', { name: '网络' })
    networkTab.focus()
    fireEvent.keyDown(networkTab, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: '安全' })).toHaveFocus()
    expect(screen.getByTestId('port-detail-exact-target-state')).toHaveTextContent(/无法确认|unavailable/i)
    expect(screen.getByTestId('port-detail-release-state')).toHaveTextContent(/精确|exact/i)
    expect(screen.queryByTestId('port-focus-process-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-attached-topology-section')).not.toBeInTheDocument()
  })

  it('forwards the exact process generation from the port owner action', () => {
    const { onFocusProcess } = renderPanel({ data: null, source: 'cache', isStale: false })

    fireEvent.click(screen.getByRole('button', { name: '聚焦进程' }))

    expect(onFocusProcess).toHaveBeenCalledWith(4242, 1_000)
  })

  it('keeps every canonical basic field visible with typed availability', async () => {
    renderPanel({ data: null, source: 'cache', isStale: false })

    expect(screen.getByTestId('port-detail-foreign-address')).toHaveAttribute('data-availability-state', 'ready')
    expect(screen.getByTestId('port-detail-foreign-address')).toHaveTextContent('*:*')
    expect(screen.getByTestId('port-detail-project-id')).toHaveAttribute('data-availability-state', 'ready')
    expect(screen.getByTestId('port-detail-project-id')).toHaveTextContent('project-alpha')
    expect(screen.getByTestId('port-detail-source')).toHaveAttribute('data-availability-state', 'ready')
    expect(screen.getByTestId('port-detail-source')).toHaveTextContent('netstat')
    expect(screen.getByTestId('port-detail-service')).toHaveAttribute('data-availability-state', 'ready')
    expect(screen.getByTestId('port-detail-service')).toHaveTextContent(/开发服务/)
  })

  it('shows real service identity plus parent and executable path from process enrichment', async () => {
    renderPanel({
      data: {
        ...completeFocusData,
        process: {
          ...completeFocusData.process,
          ppid: 1080,
          parentName: 'services.exe',
          executablePath: 'C:/Program Files/VMware/vmware-authd.exe',
          services: [{
            name: 'VMAuthdService',
            displayName: 'VMware Authorization Service',
            state: 'Running',
            startMode: 'Auto',
            pathName: 'C:/Program Files/VMware/vmware-authd.exe'
          }]
        } as never
      },
      source: 'incremental',
      isStale: false
    })

    await waitFor(() => expect(screen.getByTestId('port-detail-service')).toHaveTextContent(
      'VMware Authorization Service (VMAuthdService) · Running · Auto'
    ))
    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    expect(screen.getByTestId('port-detail-process-parent')).toHaveTextContent('services.exe (1080)')
    expect(screen.getByTestId('port-detail-process-executable')).toHaveTextContent(
      'C:/Program Files/VMware/vmware-authd.exe'
    )
  })

  it('keeps service configuration separate from unavailable runtime command and owner', async () => {
    const process = completeFocusData.process
    if (!process) throw new Error('Expected the complete process fixture')
    renderPanel({
      data: {
        ...completeFocusData,
        process: {
          ...process,
          commandLine: '',
          userName: undefined,
          executablePath: undefined,
          unavailableFields: ['commandLine', 'executablePath', 'userName'],
          services: [{
            name: 'TestService', displayName: 'Test service', state: 'Running', startMode: 'Auto',
            pathName: 'C:/Configured/next.exe --service', startName: 'OtherAccount'
          }]
        },
        availability: {
          ...completeFocusData.availability,
          process: { state: 'partial', provenance: 'process-scanner', observedAt: 2, unavailableReason: 'permission-denied', retryable: true }
        }
      },
      source: 'incremental', isStale: false
    })
    await waitFor(() => expect(screen.getByTestId('port-detail-service')).toHaveTextContent('Test service'))
    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    const config = screen.getByTestId('port-detail-service-configuration')
    expect(config).toHaveAttribute('data-source', 'service-configuration')
    expect(config).toHaveTextContent('服务 / 配置')
    expect(config).toHaveTextContent('C:/Configured/next.exe --service')
    expect(config).toHaveTextContent('OtherAccount')
    for (const field of ['command', 'user', 'executable']) {
      expect(screen.getByTestId(`port-detail-process-${field}`)).toHaveTextContent('不可用')
    }
  })

  it('does not invent missing optional basic fields', async () => {
    const unavailablePort: PortInfo = {
      port: 43123,
      pid: 4242,
      processName: 'vite',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1',
      foreignAddress: ''
    }
    const unavailableTarget: PortDetailTarget = {
      kind: 'port',
      protocol: unavailablePort.protocol,
      localAddress: unavailablePort.localAddress,
      port: unavailablePort.port,
      owner: { kind: 'process', pid: unavailablePort.pid, processStartedAt: 1_000 }
    }
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={unavailablePort}
          target={unavailableTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={vi.fn(async (request: PortDetailRequest) => ({
            data: null,
            source: 'cache' as const,
            isStale: false,
            target: request.target,
            requestId: request.requestId,
            revision: 1
          }))}
        />
      </I18nextProvider>
    )

    for (const testId of [
      'port-detail-foreign-address',
      'port-detail-project-id',
      'port-detail-source',
      'port-detail-service'
    ]) {
      const row = screen.getByTestId(testId)
      expect(row).toHaveAttribute('data-availability-state', 'unavailable')
      expect(row).toHaveTextContent('不可用')
    }
  })

  it('releases only the validated exact target after explicit confirmation', async () => {
    const { releasePort, onClose } = renderPanel({
      data: completeFocusData,
      source: 'incremental',
      isStale: false
    })

    const releaseButton = screen.getByTestId('port-detail-release-button')
    await waitFor(() => expect(releaseButton).toBeEnabled())
    const bubbledPointerDown = vi.fn()
    document.body.addEventListener('pointerdown', bubbledPointerDown)
    fireEvent.pointerDown(releaseButton)
    expect(bubbledPointerDown).not.toHaveBeenCalled()
    document.body.removeEventListener('pointerdown', bubbledPointerDown)
    fireEvent.click(releaseButton)

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('PID: 4242')
    fireEvent.click(within(dialog).getByRole('button', { name: '释放' }))

    await waitFor(() => expect(releasePort).toHaveBeenCalledOnce())
    expect(releasePort).toHaveBeenCalledWith({
      target: baseTarget,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      confirmedBy: 'port-detail-release-confirm-dialog'
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('localizes release failures without exposing internal error details', async () => {
    const { releasePort } = renderPanel({
      data: completeFocusData,
      source: 'incremental',
      isStale: false
    })
    releasePort.mockRejectedValueOnce(new Error('C:/internal/private-path'))

    const releaseButton = screen.getByTestId('port-detail-release-button')
    await waitFor(() => expect(releaseButton).toBeEnabled())
    fireEvent.click(releaseButton)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '释放' }))

    expect(await screen.findByTestId('port-detail-release-error')).toHaveTextContent('端口未能释放')
    expect(screen.queryByText(/C:\/internal\/private-path/)).not.toBeInTheDocument()
  })

  it('cancels a pending release confirmation when the exact target changes', async () => {
    const nextPort: PortInfo = {
      ...basePort,
      port: 3001,
      localAddress: '127.0.0.1:3001',
      pid: 4343,
      processName: 'next-vite'
    }
    const nextTarget: PortDetailTarget = {
      kind: 'port',
      protocol: nextPort.protocol,
      localAddress: nextPort.localAddress,
      port: nextPort.port,
      owner: { kind: 'process', pid: nextPort.pid, processStartedAt: 2_000 }
    }
    const releasePort = vi.fn(async (_request: PortReleaseRequest) => true)
    const getPortDetailIncremental = vi.fn(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
      data: { ...completeFocusData, port: request.target.port === nextTarget.port ? nextPort : basePort },
      source: 'incremental',
      isStale: false,
      target: request.target,
      requestId: request.requestId,
      revision: 1
    }))
    const renderPanelFor = (port: PortInfo, target: PortDetailTarget) => (
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={port}
          target={target}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          releasePort={releasePort}
          allPorts={[port]}
          lastScanTime={new Date()}
        />
      </I18nextProvider>
    )
    const view = render(renderPanelFor(basePort, baseTarget))

    await waitFor(() => expect(screen.getByTestId('port-detail-release-button')).toBeEnabled())
    fireEvent.click(screen.getByTestId('port-detail-release-button'))
    expect(screen.getByRole('dialog')).toHaveTextContent('PID: 4242')

    view.rerender(renderPanelFor(nextPort, nextTarget))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(releasePort).not.toHaveBeenCalled()
  })

  it.each([true, false])('ignores a settled release attempt after the panel target changes (%s)', async (released) => {
    const nextPort: PortInfo = {
      ...basePort,
      port: 3001,
      localAddress: '127.0.0.1:3001',
      pid: 4343,
      processName: 'next-vite'
    }
    const nextTarget: PortDetailTarget = {
      kind: 'port',
      protocol: nextPort.protocol,
      localAddress: nextPort.localAddress,
      port: nextPort.port,
      owner: { kind: 'process', pid: nextPort.pid, processStartedAt: 2_000 }
    }
    let settleRelease: ((value: boolean) => void) | undefined
    const releasePort = vi.fn(() => new Promise<boolean>((resolve) => {
      settleRelease = resolve
    }))
    const onClose = vi.fn()
    const lastScanTime = new Date()
    const getPortDetailIncremental = vi.fn(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
      data: {
        ...completeFocusData,
        port: request.target.port === nextTarget.port ? nextPort : basePort
      },
      source: 'incremental',
      isStale: false,
      target: request.target,
      requestId: request.requestId,
      revision: 1
    }))
    const renderPanelFor = (port: PortInfo, target: PortDetailTarget) => (
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={port}
          target={target}
          onClose={onClose}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
          releasePort={releasePort}
          allPorts={[port]}
          lastScanTime={lastScanTime}
        />
      </I18nextProvider>
    )
    const view = render(renderPanelFor(basePort, baseTarget))

    await waitFor(() => expect(screen.getByTestId('port-detail-release-button')).toBeEnabled())
    fireEvent.click(screen.getByTestId('port-detail-release-button'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '释放' }))
    await waitFor(() => expect(releasePort).toHaveBeenCalledOnce())

    view.rerender(renderPanelFor(nextPort, nextTarget))
    await waitFor(() => expect(screen.getByTestId('port-focus-panel')).toHaveAttribute(
      'data-port-detail-target-key',
      createPortDetailTargetKey(nextTarget)
    ))

    await act(async () => {
      settleRelease?.(released)
      await Promise.resolve()
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByTestId('port-detail-release-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('port-detail-release-button')).not.toHaveTextContent('正在释放')
  })

  it('keeps release disabled when the exact detail result is stale', async () => {
    const { getPortDetailIncremental, releasePort } = renderPanel({
      data: completeFocusData,
      source: 'cache',
      isStale: true
    })

    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledOnce())
    expect(screen.getByTestId('port-detail-release-button')).toBeDisabled()
    expect(releasePort).not.toHaveBeenCalled()
  })

  it('超时时显示完整降级文案，并允许重试', async () => {
    const { getPortDetailIncremental } = renderPanel({
      data: null,
      source: 'timeout',
      isStale: true
    })

    expect(await screen.findByText(/查询超时/)).toBeInTheDocument()
    expect(screen.getByTestId('port-timeout-retry-button')).toHaveAccessibleName('重试')
    expect(screen.getByRole('checkbox')).not.toBeChecked()

    fireEvent.click(screen.getByTestId('port-timeout-retry-button'))

    await waitFor(() => {
      expect(getPortDetailIncremental).toHaveBeenCalledTimes(2)
    })
  })

  it('does not describe a current monitor snapshot as zero-second-old cached detail', async () => {
    renderPanel({
      data: null,
      source: 'timeout',
      isStale: true
    }, new Date())

    const banner = await screen.findByTestId('port-timeout-banner')
    expect(banner).toHaveTextContent('查询超时 - 当前显示缓存数据')
    expect(banner).not.toHaveTextContent('0 秒前')
  })

  it('切换轻量模式后显示轻量模式提示并保留快照数据', async () => {
    renderPanel({
      data: null,
      source: 'timeout',
      isStale: true
    })

    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)

    expect(await screen.findByText(/轻量模式：显示最近扫描/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox')).toBeChecked()
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(screen.getByText(/关联端口/)).toBeInTheDocument()
    const connectionsAvailability = screen.getByTestId('port-connections-availability')
    expect(connectionsAvailability).toHaveAttribute('data-availability-state', 'unavailable')
    expect(connectionsAvailability).not.toHaveTextContent('部分可用')
    expect(connectionsAvailability).not.toHaveTextContent('详情增强仍在进行')
  })

  it('缓存优先返回 stale 数据时顶部显示 warning 且不空白', async () => {
    renderPanel({
      data: null,
      source: 'cache',
      isStale: true
    })

    const staleWarning = await screen.findByTestId('port-stale-warning')
    expect(staleWarning).toHaveAttribute('data-stale-source', 'cache')
    expect(staleWarning).toHaveAttribute('data-stale-position', 'top')
    expect(staleWarning).toHaveTextContent('显示缓存数据')
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(screen.getByText(/关联端口/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '关系' }))
    expect(screen.getByTestId('port-attached-topology-section')).toBeInTheDocument()
  })

  it('organizes the canonical detail owner into five accessible tabs without restarting its request', async () => {
    const { getPortDetailIncremental } = renderPanel({
      data: groupedFocusData,
      source: 'incremental',
      isStale: false
    }, new Date(Date.now() - 5000), 'focus', [basePort, siblingPort, conflictingListener])

    const panel = await screen.findByTestId('port-focus-panel')
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledTimes(1))
    const targetKey = panel.getAttribute('data-port-detail-target-key')
    const tablist = screen.getByRole('tablist', { name: '端口详情分区' })
    const tabs = within(tablist).getAllByRole('tab')

    expect(tabs.map(tab => tab.textContent)).toEqual(['基础', '进程', '网络', '关系', '安全'])
    const basicTab = screen.getByRole('tab', { name: '基础' })
    const processTab = screen.getByRole('tab', { name: '进程' })
    const securityTab = screen.getByRole('tab', { name: '安全' })
    expect(basicTab).toHaveAttribute('aria-selected', 'true')
    expect(basicTab).toHaveAttribute('tabindex', '0')
    expect(tabs.slice(1).every(tab => tab.getAttribute('tabindex') === '-1')).toBe(true)
    expect(screen.getByRole('tabpanel', { name: '基础' })).toContainElement(screen.getByTestId('port-basic-information'))
    expect(screen.queryByTestId('port-detail-process-command')).not.toBeInTheDocument()

    basicTab.focus()
    fireEvent.keyDown(basicTab, { key: 'ArrowRight' })
    expect(processTab).toHaveFocus()
    expect(processTab).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(processTab, { key: 'End' })
    expect(securityTab).toHaveFocus()
    fireEvent.keyDown(securityTab, { key: 'Home' })
    expect(basicTab).toHaveFocus()
    fireEvent.keyDown(basicTab, { key: 'ArrowLeft' })
    expect(securityTab).toHaveFocus()
    fireEvent.keyDown(securityTab, { key: 'ArrowRight' })
    expect(basicTab).toHaveFocus()

    fireEvent.click(processTab)
    const processPanel = screen.getByRole('tabpanel', { name: '进程' })
    expect(processPanel).toContainElement(screen.getByTestId('port-detail-process-command'))
    expect(processPanel).toHaveTextContent('子进程（1）')
    expect(processPanel).toHaveTextContent('vite-worker')
    expect(screen.queryByTestId('port-basic-information')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    const networkPanel = screen.getByRole('tabpanel', { name: '网络' })
    expect(networkPanel).toHaveTextContent('关联端口（1）')
    expect(networkPanel).toHaveTextContent('网络连接（1）')
    expect(networkPanel).toHaveTextContent('10.0.0.5:443')
    expect(networkPanel).toHaveTextContent('冲突进程（2）')
    expect(networkPanel).toHaveTextContent('other-listener')

    fireEvent.click(screen.getByRole('tab', { name: '关系' }))
    expect(screen.getByRole('tabpanel', { name: '关系' })).toContainElement(screen.getByTestId('port-attached-topology-section'))

    fireEvent.click(screen.getByRole('tab', { name: '安全' }))
    expect(screen.getByRole('tabpanel', { name: '安全' })).toContainElement(screen.getByTestId('port-security-details'))
    expect(screen.getByTestId('port-detail-release-button')).toBeEnabled()

    expect(screen.getByTestId('port-focus-panel')).toBe(panel)
    expect(panel).toHaveAttribute('data-port-detail-target-key', targetKey)
    expect(getPortDetailIncremental).toHaveBeenCalledTimes(1)
  })

  it('keeps concurrent canonical presentations linked to their own tabpanel', async () => {
    const getPortDetailIncremental = vi.fn(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
      target: request.target,
      requestId: request.requestId,
      revision: 1,
      data: null,
      source: 'incremental',
      isStale: false
    }))
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
        />
        <PortFocusPanel
          port={basePort}
          target={baseTarget}
          presentation="embedded"
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={getPortDetailIncremental}
        />
      </I18nextProvider>
    )

    const panels = await screen.findAllByTestId('port-focus-panel')
    const [firstPanel, secondPanel] = panels
    if (!firstPanel || !secondPanel) throw new Error('Expected two canonical port detail panels')
    const firstTab = within(firstPanel).getByRole('tab', { name: '基础' })
    const secondTab = within(secondPanel).getByRole('tab', { name: '基础' })
    const firstTabPanel = within(firstPanel).getByRole('tabpanel', { name: '基础' })
    const secondTabPanel = within(secondPanel).getByRole('tabpanel', { name: '基础' })

    expect(firstTab.id).not.toBe(secondTab.id)
    expect(firstTabPanel.id).not.toBe(secondTabPanel.id)
    expect(firstTab).toHaveAttribute('aria-controls', firstTabPanel.id)
    expect(secondTab).toHaveAttribute('aria-controls', secondTabPanel.id)
    expect(firstTabPanel).toHaveAttribute('aria-labelledby', firstTab.id)
    expect(secondTabPanel).toHaveAttribute('aria-labelledby', secondTab.id)
    await waitFor(() => expect(getPortDetailIncremental).toHaveBeenCalledTimes(2))
  })

  it('keeps privileged and blocklist rules visible on the security tab', async () => {
    const securityPort: PortInfo = {
      ...basePort,
      port: 80,
      localAddress: '0.0.0.0:80'
    }
    const securityTarget: PortDetailTarget = {
      ...baseTarget,
      port: securityPort.port,
      localAddress: securityPort.localAddress
    }
    const releasePort = vi.fn(async (_request: PortReleaseRequest) => true)
    render(
      <I18nextProvider i18n={i18n}>
        <PortFocusPanel
          port={securityPort}
          target={securityTarget}
          onClose={vi.fn()}
          getPortFocusData={vi.fn().mockResolvedValue(null)}
          getPortDetailIncremental={vi.fn(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => ({
            target: request.target,
            requestId: request.requestId,
            revision: 1,
            data: { ...completeFocusData, port: securityPort },
            source: 'incremental',
            isStale: false
          }))}
          releasePort={releasePort}
          blocklistEntries={[{
            id: 'review-blocklist-port-80',
            port: 80,
            reason: 'review fixture',
            source: 'user',
            addedAt: 1,
            createdAt: 1
          }]}
        />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('tab', { name: '安全' }))

    expect(screen.getByText(/外部可访问端口/)).toBeInTheDocument()
    expect(screen.getByTestId('port-detail-privileged-state')).toHaveTextContent('端口号小于 1024')
    expect(screen.getByTestId('port-detail-blocklist-state')).toHaveTextContent('命中端口安全阻止规则')
    const releaseButton = screen.getByTestId('port-detail-release-button')
    expect(releaseButton).toBeDisabled()
    expect(releaseButton).toHaveAttribute('title', expect.stringContaining('端口号小于 1024'))
    fireEvent.click(releaseButton)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(releasePort).not.toHaveBeenCalled()
  })

  it('keeps an explicit back action and one bounded scroll body at narrow widths', async () => {
    const { onClose } = renderPanel({
      data: null,
      source: 'incremental',
      isStale: false
    })

    const panel = await screen.findByTestId('port-focus-panel')
    const scrollBody = screen.getByTestId('port-focus-scroll-body')
    const header = screen.getByTestId('side-detail-header')
    const footer = screen.getByTestId('side-detail-footer')
    const back = screen.getByRole('button', { name: '关闭端口详情' })

    expect(panel).toHaveClass('port-detail-responsive', 'flex-col', 'overflow-hidden', 'min-h-0')
    expect(panel.querySelector('[data-side-detail-shell]')).toBeInTheDocument()
    expect(header).toHaveClass('flex-nowrap')
    expect(header).not.toHaveClass('flex-wrap')
    expect(within(header).getByTestId('port-detail-header-identity')).toHaveClass('min-w-0', 'flex-1')
    expect(within(header).getByTestId('port-detail-header-actions')).toHaveClass('flex-shrink-0')
    expect(within(header).queryByTestId('port-attached-topology-button')).not.toBeInTheDocument()
    expect(within(header).queryByTestId('port-global-topology-button')).not.toBeInTheDocument()
    expect(within(header).queryAllByTestId(/^security-tier-/)).toHaveLength(1)
    expect(within(header).getByTestId('port-detail-header-identity').querySelector('.port-detail-header-decorative-icon')).toBeInTheDocument()
    expect(within(footer).getByTestId('port-view-in-graph-button')).toBeInTheDocument()
    expect(within(footer).getByTestId('port-global-topology-action-button')).toBeInTheDocument()
    expect(screen.getByTestId('side-detail-tabs')).toHaveClass('overflow-x-auto')
    expect(panel.querySelectorAll('[data-side-detail-scroll]')).toHaveLength(1)
    expect(scrollBody).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain')
    expect(scrollBody).toHaveAttribute('data-side-detail-scroll')
    expect(scrollBody).not.toContainElement(footer)
    expect(scrollBody.contains(back)).toBe(false)
    expect(back).toHaveAttribute('title', '返回')
    expect(back).toHaveTextContent('返回')
    expect(within(back).getByText('返回')).toHaveClass('port-detail-header-back-label')
    for (const button of within(panel).getAllByRole('button')) {
      expect(button).toHaveAttribute('type', 'button')
    }

    fireEvent.click(back)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the attached graph action in the stable footer and focuses the real relation section', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    })
    document.documentElement.dataset.motionLevel = 'reduced'

    renderPanel({
      data: null,
      source: 'incremental',
      isStale: false
    })

    fireEvent.click(await screen.findByTestId('port-view-in-graph-button'))

    const relationSection = screen.getByTestId('port-attached-topology-section')
    expect(screen.getByRole('tab', { name: '关系' })).toHaveAttribute('aria-selected', 'true')
    expect(relationSection).toHaveAttribute('data-graph-entry', 'port-focus-attached-panel')
    expect(relationSection).toHaveAttribute('data-graph-kind', 'attached')
    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-root-kind', 'port')
    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-root-id', createPortDetailTargetKey(baseTarget))
    expect(screen.getByTestId('attached-flow-view')).toHaveAttribute('data-root-kind', 'port')
    expect(screen.getByTestId('attached-flow-view')).toHaveAttribute('data-root-id', createPortDetailTargetKey(baseTarget))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' })
    expect(relationSection).toHaveFocus()
  })

  it('opens the global topology with the selected real port node id', async () => {
    const events: Event[] = []
    const openGlobal = (event: Event) => events.push(event)
    window.addEventListener('devhub:open-topology-global', openGlobal)

    renderPanel({
      data: null,
      source: 'incremental',
      isStale: false
    })

    fireEvent.click(await screen.findByTestId('port-global-topology-action-button'))

    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('port-3000-4242-TCP-127.0.0.1')
    expect(events).toHaveLength(1)

    window.removeEventListener('devhub:open-topology-global', openGlobal)
  })

  it('reuses the canonical fields in embedded cards without duplicating the card titlebar actions', async () => {
    renderPanel({
      data: completeFocusData,
      source: 'incremental',
      isStale: false
    }, new Date(), 'embedded')

    const panel = await screen.findByTestId('port-focus-panel')
    expect(panel).toHaveAttribute('data-port-focus-presentation', 'embedded')
    expect(screen.queryByTestId('port-focus-close-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('port-focus-independent-window')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '进程' }))
    expect(screen.getByText('vite --host')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '网络' }))
    expect(screen.getByText(/关联端口/)).toBeInTheDocument()
    expect(screen.queryByTestId('port-attached-topology-section')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '在图中查看' }))
    expect(screen.getByTestId('port-attached-topology-section')).toBeInTheDocument()
  })

})
