import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessConnectionsResult, ProcessEnvironmentResult, ProcessInfo } from '@shared/types-extended'
import type { ProcessRelationshipResult } from '@shared/schemas/r8-runtime'
import { ToastProvider } from '../ui/Toast'
import { ProcessDetailPanel } from './ProcessDetailPanel'

const basicProcessInfo: ProcessInfo = {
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
  workingDir: 'D:/repo/devhub'
}

const terminationSuccess = {
  success: true as const,
  code: 'OK' as const,
  retryable: false as const,
  reason: 'Process terminated.',
  target: { kind: 'process' as const, pid: basicProcessInfo.pid, processStartedAt: basicProcessInfo.startTimeReal! }
}

const shortHistory = {
  target: terminationSuccess.target,
  available: true as const,
  revision: 0,
  cpuHistory: [],
  memoryHistory: []
}

const relationshipUnavailable = {
  target: terminationSuccess.target,
  available: false as const,
  failure: {
    code: 'E_NOT_READY' as const,
    retryable: true,
    reason: 'Process relationship provider is not ready.'
  }
}

describe('ProcessDetailPanel global topology bridge', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  it('opens fullscreen topology with the current process node selected', async () => {
    const events: Array<Event> = []
    window.addEventListener('devhub:open-topology-global', event => events.push(event))

    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    await waitFor(() => expect(screen.getByTestId('process-global-topology-button')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '全局拓扑' })).toHaveAttribute('title', '打开全局拓扑')
    fireEvent.click(screen.getByTestId('process-global-topology-button'))

    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('process-1234')
    expect(events).toHaveLength(1)
  })

  it('switches from the header button to the attached topology tab', async () => {
    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    expect(screen.queryByTestId('attached-graph-view')).not.toBeInTheDocument()
    const lookAtGraphButton = await screen.findByTestId('process-attached-topology-button')
    expect(lookAtGraphButton).toHaveTextContent('看图')
    expect(lookAtGraphButton).toHaveAttribute('title', '查看进程关系视图')
    fireEvent.click(lookAtGraphButton)

    const attachedGraph = await screen.findByTestId('attached-graph-view')
    expect(attachedGraph).toHaveAttribute('data-root-kind', 'process')
    expect(attachedGraph).toHaveAttribute('data-root-id', '1234')
    expect(screen.getByTestId('attached-flow-view')).toHaveAttribute('data-root-kind', 'process')
    expect(screen.getByTestId('attached-flow-view')).toHaveAttribute('data-root-id', '1234')
  })

  it('exposes the required process detail tabs plus relationship entries', async () => {
    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    await screen.findByRole('button', { name: '基础' })

    for (const tabName of ['基础', '资源', '网络', '环境', '模块']) {
      expect(screen.getByRole('button', { name: tabName })).toBeInTheDocument()
    }

    expect(screen.getByRole('button', { name: '关联' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关系视图' })).toHaveAttribute('data-graph-entry', 'process-detail-tab')
    expect(screen.getByRole('button', { name: '关系视图' })).toHaveAttribute('data-graph-kind', 'attached')
  })

  it('does not cancel a lazy network probe when loading state changes', async () => {
    let resolveConnections!: (value: ProcessConnectionsResult) => void
    const getConnections = vi.fn((_request: unknown) => new Promise<ProcessConnectionsResult>((resolve) => {
      resolveConnections = resolve
    }))
    const cancelProbe = vi.fn().mockResolvedValue(true)
    Object.assign(window.devhub, { systemProcess: { getConnections, cancelProbe } })

    const { unmount } = render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '网络' }))
    await waitFor(() => expect(getConnections).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })

    expect(cancelProbe).not.toHaveBeenCalled()
    expect(getConnections.mock.calls[0]?.[0]).toMatchObject({
      pid: 1234,
      processStartedAt: 1_000,
      force: false
    })

    await act(async () => {
      resolveConnections({
        pid: 1234,
        processStartedAt: 1_000,
        connections: [],
        available: true,
        source: 'powershell',
        triedAt: Date.now()
      })
      await Promise.resolve()
    })
    unmount()
  })

  it('keeps structured environment diagnostics instead of collapsing them to a generic error', async () => {
    const environment: ProcessEnvironmentResult = {
      pid: 1234,
      processStartedAt: 1_000,
      variables: {},
      available: false,
      requiresElevation: false,
      source: 'snapshot',
      triedAt: 1_700_000_000_000,
      unavailableReason: 'provider-unsupported',
      retryable: false,
      recommendation: 'inspect-launch-configuration'
    }
    const getEnvironment = vi.fn().mockResolvedValue(environment)
    Object.assign(window.devhub, {
      systemProcess: {
        getEnvironment,
        cancelProbe: vi.fn().mockResolvedValue(true)
      }
    })

    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '环境' }))
    const notice = await screen.findByTestId('process-probe-notice')
    expect(notice).toHaveAttribute('data-probe-state', 'unavailable')
    expect(notice).toHaveAttribute('data-probe-reason', 'provider-unsupported')
    expect(notice).toHaveTextContent('snapshot')
    expect(notice).toHaveTextContent('1000')
  })

  it('rejects connection, environment, and module payloads from a different process generation', async () => {
    const staleStartedAt = basicProcessInfo.startTimeReal! + 1
    const getConnections = vi.fn().mockResolvedValue({
      pid: basicProcessInfo.pid,
      processStartedAt: staleStartedAt,
      connections: [],
      available: true,
      source: 'powershell',
      triedAt: 1,
    })
    const getEnvironment = vi.fn().mockResolvedValue({
      pid: basicProcessInfo.pid,
      processStartedAt: staleStartedAt,
      variables: { STALE: 'must-not-render' },
      available: true,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
    })
    const getModules = vi.fn().mockResolvedValue({
      pid: basicProcessInfo.pid,
      processStartedAt: staleStartedAt,
      modules: [{ name: 'stale.dll', path: 'D:/stale.dll', sizeKB: 1 }],
      available: true,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
    })
    Object.assign(window.devhub, {
      systemProcess: {
        getConnections,
        getEnvironment,
        getModules,
        cancelProbe: vi.fn().mockResolvedValue(true),
      },
    })
    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={basicProcessInfo.pid}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    for (const [tab, provider] of [
      ['网络', getConnections],
      ['环境', getEnvironment],
      ['模块', getModules],
    ] as const) {
      fireEvent.click(await screen.findByRole('button', { name: tab }))
      await waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
      const notice = await screen.findByTestId('process-probe-notice')
      expect(notice).toHaveAttribute('data-probe-state', 'error')
      expect(notice).toHaveTextContent('E_STALE')
    }
    expect(screen.queryByText('must-not-render')).not.toBeInTheDocument()
    expect(screen.queryByText('stale.dll')).not.toBeInTheDocument()
  })

  it('uses one neutral leaf animation, keeps the fixed-capable graph indicator-only, and preserves lifecycle', async () => {
    const getConnections = vi.fn().mockResolvedValue({
      pid: 1234,
      processStartedAt: 1_000,
      connections: [],
      available: true,
      source: 'powershell',
      triedAt: 1,
    })
    const getEnvironment = vi.fn().mockResolvedValue({
      pid: 1234,
      processStartedAt: 1_000,
      variables: {},
      available: true,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
    })
    const getModules = vi.fn().mockResolvedValue({
      pid: 1234,
      processStartedAt: 1_000,
      modules: [],
      available: true,
      requiresElevation: false,
      source: 'powershell',
      triedAt: 1,
    })
    Object.assign(window.devhub, {
      systemProcess: {
        getConnections,
        getEnvironment,
        getModules,
        cancelProbe: vi.fn().mockResolvedValue(true),
      },
    })
    const fetchRelationship = vi.fn(async () => relationshipUnavailable)
    const fetchHistory = vi.fn(async () => shortHistory)

    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={1234}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={fetchRelationship}
          fetchHistory={fetchHistory}
        />
      </ToastProvider>,
    )

    const infoTab = await screen.findByRole('button', { name: '基础' })
    const owner = infoTab.closest('[data-vm-pid="1234"]') as HTMLElement
    const assertLeaf = () => {
      expect(owner.querySelectorAll('.content-switch-enter')).toHaveLength(1)
      expect(owner.querySelector('.content-switch-enter')).not.toHaveClass('animate-fade-in')
    }
    const tabs = ['基础', '资源', '网络', '环境', '模块', '关联', '关系视图'] as const
    for (const tab of tabs) {
      expect(screen.getByRole('button', { name: tab })).toHaveClass('content-tab-transition')
    }
    assertLeaf()

    fireEvent.click(screen.getByRole('button', { name: '资源' }))
    assertLeaf()
    fireEvent.click(screen.getByRole('button', { name: '网络' }))
    await waitFor(() => expect(getConnections).toHaveBeenCalledTimes(1))
    assertLeaf()
    fireEvent.click(screen.getByRole('button', { name: '环境' }))
    await waitFor(() => expect(getEnvironment).toHaveBeenCalledTimes(1))
    assertLeaf()
    fireEvent.click(screen.getByRole('button', { name: '模块' }))
    await waitFor(() => expect(getModules).toHaveBeenCalledTimes(1))
    assertLeaf()
    fireEvent.click(screen.getByRole('button', { name: '关联' }))
    assertLeaf()
    fireEvent.click(screen.getByRole('button', { name: '关系视图' }))
    await screen.findByTestId('attached-graph-view')
    expect(owner.querySelectorAll('.content-switch-enter')).toHaveLength(0)

    expect(fetchRelationship).toHaveBeenCalledTimes(1)
    expect(fetchHistory).toHaveBeenCalledTimes(1)
    expect(fetchHistory).toHaveBeenCalledWith({
      kind: 'process',
      pid: 1234,
      processStartedAt: 1_000,
    })
  })

  it.each([
    ['结束进程', '终止进程'],
    ['结束进程树', '终止进程树'],
  ] as const)('does not rebind a frozen %s confirmation to a reused PID generation', async (actionLabel, dialogLabel) => {
    const generationA = { ...basicProcessInfo, name: 'worker-a.exe' }
    const generationB = { ...generationA, name: 'worker-b.exe', startTimeReal: generationA.startTimeReal! + 1_000 }
    let liveInfo = generationA
    const fetchRelationship = vi.fn(async (target: typeof terminationSuccess.target) => ({
      target,
      available: true as const,
      relationship: {
        ancestors: [],
        self: {
          ...liveInfo,
          ppid: 0,
          childPids: [4321],
          siblingPids: [],
          threadCount: 1,
          handleCount: 1,
          ports: [],
          relatedWindowHwnds: [],
          cpuHistory: [],
          memoryHistory: [],
          commandLine: liveInfo.command,
        },
        children: [{ ...liveInfo, pid: 4321, name: 'child.exe' }],
        descendants: [],
        siblings: [],
        relatedPorts: [],
        relatedWindows: [],
      }
    }))
    const fetchHistory = vi.fn(async (target: typeof terminationSuccess.target) => ({
      ...shortHistory,
      target,
      revision: target.processStartedAt,
    }))
    const onKillProcess = vi.fn(async (target: typeof terminationSuccess.target) => ({ ...terminationSuccess, target }))
    const onKillTree = vi.fn(async (target: typeof terminationSuccess.target) => ({ ...terminationSuccess, target }))
    const onClose = vi.fn()
    const { rerender } = render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={generationA.pid}
          basicProcessInfo={generationA}
          onClose={onClose}
          onKillProcess={onKillProcess}
          onKillTree={onKillTree}
          fetchRelationship={fetchRelationship}
          fetchHistory={fetchHistory}
        />
      </ToastProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: actionLabel }))
    expect(screen.getByRole('dialog', { name: dialogLabel })).toBeInTheDocument()

    liveInfo = generationB
    rerender(
      <ToastProvider>
        <ProcessDetailPanel
          pid={generationB.pid}
          basicProcessInfo={generationB}
          onClose={onClose}
          onKillProcess={onKillProcess}
          onKillTree={onKillTree}
          fetchRelationship={fetchRelationship}
          fetchHistory={fetchHistory}
        />
      </ToastProvider>
    )
    const reboundDialog = await screen.findByRole('dialog', { name: dialogLabel })
    const buttons = within(reboundDialog).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    await act(async () => { await Promise.resolve() })
    expect(onKillProcess).not.toHaveBeenCalled()
    expect(onKillTree).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps termination rejection handled and renders a typed failure toast', async () => {
    const onClose = vi.fn()
    const onKillProcess = vi.fn().mockRejectedValue(new Error('E_RATE_LIMITED: retry later'))
    render(
      <ToastProvider>
        <ProcessDetailPanel
          pid={basicProcessInfo.pid}
          basicProcessInfo={basicProcessInfo}
          onClose={onClose}
          onKillProcess={onKillProcess}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={vi.fn(async () => shortHistory)}
        />
      </ToastProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '结束进程' }))
    const buttons = within(screen.getByRole('dialog', { name: '终止进程' })).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    expect(await screen.findByText('E_FAILED: E_RATE_LIMITED: retry later')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps trusted short history visible while unavailable and retries to recovery', async () => {
    const fetchHistory = vi.fn().mockResolvedValue({
      ...shortHistory,
      revision: 1,
      cpuHistory: [4, 8],
      memoryHistory: [64, 128],
    })
    const retryFetchHistory = vi.fn()
      .mockResolvedValueOnce({
        ...shortHistory,
        available: false,
        revision: 2,
        cpuHistory: [],
        memoryHistory: [],
        unavailableReason: 'generation-not-sampled',
      })
      .mockResolvedValueOnce({
        ...shortHistory,
        revision: 3,
        cpuHistory: [8, 12],
        memoryHistory: [128, 192],
      })
    const renderPanel = (historyProvider: typeof fetchHistory) => (
      <ToastProvider>
        <ProcessDetailPanel
          pid={basicProcessInfo.pid}
          basicProcessInfo={basicProcessInfo}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={vi.fn(async () => relationshipUnavailable)}
          fetchHistory={historyProvider}
        />
      </ToastProvider>
    )
    const view = render(renderPanel(fetchHistory))

    fireEvent.click(await screen.findByRole('button', { name: '资源' }))
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(1))
    view.rerender(renderPanel(retryFetchHistory))

    const degraded = await screen.findByTestId('process-short-history-status')
    expect(degraded).toHaveAttribute('data-state', 'degraded')
    expect(degraded).toHaveAttribute('data-reason', 'generation-not-sampled')
    expect(within(degraded).getByText('generation-not-sampled')).toBeInTheDocument()
    expect(retryFetchHistory).toHaveBeenCalledTimes(1)

    fireEvent.click(within(degraded).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(retryFetchHistory).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('process-short-history-status')).not.toBeInTheDocument()
  })

  it('clears generation A relationship state and never commits its late response into generation B', async () => {
    const generationA = { ...basicProcessInfo, name: 'worker-a.exe' }
    const generationB = { ...generationA, name: 'worker-b.exe', startTimeReal: generationA.startTimeReal! + 1_000 }
    type Target = typeof terminationSuccess.target
    let resolveA!: (value: ProcessRelationshipResult) => void
    let resolveB!: (value: ProcessRelationshipResult) => void
    const relationshipFor = (info: ProcessInfo) => ({
      ancestors: [],
      self: {
        ...info,
        ppid: 0,
        childPids: [],
        siblingPids: [],
        threadCount: 1,
        handleCount: 1,
        ports: [],
        relatedWindowHwnds: [],
        cpuHistory: [],
        memoryHistory: [],
        commandLine: info.command,
      },
      children: [],
      descendants: [],
      siblings: [],
      relatedPorts: [],
      relatedWindows: [],
    })
    const fetchRelationship = vi.fn((target: Target) => new Promise<ProcessRelationshipResult>(resolve => {
      if (target.processStartedAt === generationA.startTimeReal) resolveA = resolve
      else resolveB = resolve
    }))
    const fetchHistory = vi.fn(async (target: Target) => ({ ...shortHistory, target }))
    const renderPanel = (info: ProcessInfo) => (
      <ToastProvider>
        <ProcessDetailPanel
          pid={info.pid}
          basicProcessInfo={info}
          onClose={vi.fn()}
          onKillProcess={vi.fn(async () => terminationSuccess)}
          onKillTree={vi.fn(async () => terminationSuccess)}
          fetchRelationship={fetchRelationship}
          fetchHistory={fetchHistory}
        />
      </ToastProvider>
    )
    const view = render(renderPanel(generationA))
    await waitFor(() => expect(fetchRelationship).toHaveBeenCalledWith({
      kind: 'process', pid: generationA.pid, processStartedAt: generationA.startTimeReal
    }))

    view.rerender(renderPanel(generationB))
    await waitFor(() => expect(fetchRelationship).toHaveBeenCalledWith({
      kind: 'process', pid: generationB.pid, processStartedAt: generationB.startTimeReal
    }))
    expect(screen.queryByText('worker-a.exe')).not.toBeInTheDocument()

    await act(async () => {
      resolveB({
        target: { kind: 'process', pid: generationB.pid, processStartedAt: generationB.startTimeReal },
        available: true,
        relationship: relationshipFor(generationB),
      })
      await Promise.resolve()
    })
    expect(await screen.findByText('worker-b.exe')).toBeInTheDocument()

    await act(async () => {
      resolveA({
        target: { kind: 'process', pid: generationA.pid, processStartedAt: generationA.startTimeReal! },
        available: true,
        relationship: relationshipFor(generationA),
      })
      await Promise.resolve()
    })
    expect(screen.queryByText('worker-a.exe')).not.toBeInTheDocument()
    expect(screen.getByText('worker-b.exe')).toBeInTheDocument()
  })
})
