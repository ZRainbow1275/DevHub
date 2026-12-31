import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPortDetailTargetKey, type AttachedTopologyRequest, type AttachedTopologyResult, type GraphSnapshot } from '@shared/schemas/r8-runtime'
import i18n from '../../../i18n'
import { useProcessStore } from '../../../stores/processStore'
import { AttachedGraphView } from './AttachedGraphView'

const evaluateLegacyGraph = vi.hoisted(() => vi.fn())

vi.mock('../topology/NeuralGraph', async importOriginal => {
  evaluateLegacyGraph()
  return importOriginal<typeof import('../topology/NeuralGraph')>()
})

const makeSnapshot = (depth: number, lazy: boolean): GraphSnapshot => ({
  snapshotId: '00000000-0000-4000-8000-000000000025',
  generatedAt: 1713830400000,
  slice: { scope: 'process', targetIds: [1234], graphKind: 'network-topology', depth, asOfTs: null, expandAll: false, layout: 'dagre' },
  nodes: [{ id: 'process-1234', kind: 'process', label: 'node.exe', meta: { pid: 1234 } }],
  edges: [],
  warnings: lazy ? [{ code: 'E_ATTACHED_LAZY_REQUIRED', message: 'lazy depth requires expansion' }] : [],
  degraded: lazy,
  source: 'scanner-cache'
})

function makeResult(input: Partial<AttachedTopologyRequest>): AttachedTopologyResult {
  const depth = input.depth ?? 3
  const lazy = depth >= 8 && (input.expandedNodeIds?.length ?? 0) === 0
  return {
    snapshot: makeSnapshot(depth, lazy),
    truncatedAtDepth: lazy ? 7 : null,
    expandableNodes: lazy ? ['process-1234'] : [],
    warnings: lazy ? ['lazy depth requires expansion'] : [],
    lazy,
    thumbnailRecommended: false
  }
}

describe('AttachedGraphView spec-25 controls', () => {
  const attachedDeep10 = vi.fn(async (input?: Partial<AttachedTopologyRequest>) => makeResult(input ?? {}))
  const favoriteChange = vi.fn(async () => ({ success: true, action: 'pin' as const, favorite: { label: 'process:1234', scope: 'process' as const, targetId: 1234, graphKind: 'network-topology' as const, pinnedAt: 1713830400000 }, auditedAt: 1713830400000 }))
  const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
  const originalResizeObserver = globalThis.ResizeObserver

  beforeEach(() => {
    attachedDeep10.mockClear()
    favoriteChange.mockClear()
    window.localStorage.clear()
    window.sessionStorage.clear()
    HTMLElement.prototype.getBoundingClientRect = vi.fn(() => ({
      x: 0,
      y: 0,
      width: 640,
      height: 360,
      top: 0,
      right: 640,
      bottom: 360,
      left: 0,
      toJSON: () => ({})
    }))
    globalThis.ResizeObserver = originalResizeObserver
    Object.assign(window.devhub, {
      r8: {
        topology: { attachedDeep10, favoriteChange }
      }
    })
  })

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
    globalThis.ResizeObserver = originalResizeObserver
  })

  it('loads the legacy graph module only after opening without the attached bridge', async () => {
    const scope = { kind: 'process', targetId: 1234, depth: 3 } as const
    const modern = render(<AttachedGraphView scope={scope} />)
    expect(await screen.findByRole('button', { name: /node\.exe.*process-1234/ })).toBeEnabled()
    modern.unmount()
    expect(evaluateLegacyGraph).not.toHaveBeenCalled()

    const { r8, topology } = window.devhub
    const processState = useProcessStore.getState()
    Object.assign(window.devhub, { r8: undefined, topology: undefined })
    processState.setProcesses([{
      pid: 1234, name: 'legacy.exe', command: 'legacy.exe', cpu: 0, memory: 35,
      status: 'running', startTime: 1, type: 'other'
    }])
    const legacy = render(<AttachedGraphView scope={scope} />)
    try {
      const loading = screen.getByRole('status')
      const frame = loading.parentElement
      expect(frame).toHaveStyle({ height: '274px', minHeight: '260px' })

      expect(await screen.findByText('SCOPED GRAPH')).toBeVisible()
      expect(await screen.findByTestId('graph-node')).toHaveTextContent('legacy.exe')
      expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-source', 'renderer-store')
      expect(frame).toContainElement(screen.getByPlaceholderText('搜索节点...'))
      expect(loading).not.toBeInTheDocument()
      expect(screen.queryByTestId('graph-cytoscape-canvas')).not.toBeInTheDocument()
      expect(evaluateLegacyGraph).toHaveBeenCalledTimes(1)
      expect(attachedDeep10).toHaveBeenCalledTimes(1)
    } finally {
      legacy.unmount()
      Object.assign(window.devhub, { r8, topology })
      useProcessStore.setState(processState, true)
    }
  })

  it('defers the canvas until the provider confirms an empty topology', async () => {
    let resolve!: (result: AttachedTopologyResult) => void
    attachedDeep10.mockReturnValueOnce(new Promise(next => { resolve = next }))
    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} />)

    expect(attachedDeep10).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('graph-cytoscape-canvas')).not.toBeInTheDocument()
    const loading = screen.getByRole('status')
    const frame = loading.parentElement
    expect(frame).toHaveStyle({ height: '280px', minHeight: '280px' })

    const result = makeResult({ depth: 3 })
    result.snapshot.nodes = []
    await act(async () => { resolve(result) })

    expect(loading).not.toBeInTheDocument()
    expect(screen.getByTestId('graph-canvas').parentElement).toBe(frame)
    expect(screen.getByTestId('graph-cytoscape-canvas')).toHaveAttribute('data-node-count', '0')
    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-source', 'scanner-cache')
  })

  it('keeps the canvas unmounted on initial failure and restores graph controls on retry', async () => {
    const failure = 'E_TOPOLOGY_UNAVAILABLE: could not read the graph'
    attachedDeep10.mockRejectedValueOnce(new Error(failure))
    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} />)

    expect(await screen.findByText(failure)).toBeVisible()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByTestId('graph-cytoscape-canvas')).not.toBeInTheDocument()
    const refresh = screen.getByTitle(String(i18n.t('monitor.attached.refresh')))
    expect(refresh).toBeEnabled()

    fireEvent.click(refresh)

    expect(await screen.findByRole('button', { name: /node\.exe.*process-1234/ })).toBeEnabled()
    expect(attachedDeep10).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(failure)).not.toBeInTheDocument()
  })

  it('loads real attached topology bridge with depth 10 lazy mode and pinning', async () => {
    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} minHeight={320} />)

    await waitFor(() => expect(attachedDeep10).toHaveBeenCalledWith(expect.objectContaining({ scope: 'process', targetId: 1234, depth: 3 })))

    fireEvent.change(screen.getByTestId('attached-depth-slider'), { target: { value: '10' } })

    await waitFor(() => expect(attachedDeep10).toHaveBeenLastCalledWith(expect.objectContaining({ depth: 10 })))
    expect(screen.getByTestId('attached-lazy-banner')).toBeInTheDocument()
    expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-lazy', 'true')
    expect(screen.getByTestId('attached-lazy-expander')).toHaveTextContent('+1')
    expect(screen.getByTestId('attached-lazy-placeholder')).toHaveTextContent('process-1234')

    fireEvent.doubleClick(screen.getByTestId('attached-lazy-placeholder'))
    await waitFor(() => expect(attachedDeep10).toHaveBeenLastCalledWith(expect.objectContaining({
      depth: 10,
      expandedNodeIds: ['process-1234'],
      selectedNodeId: 'process-1234'
    })))
    await waitFor(() => expect(screen.getByTestId('attached-graph-view')).toHaveAttribute('data-lazy', 'false'))
    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('process-1234')

    fireEvent.click(screen.getByTestId('attached-favorite-button'))
    expect(window.localStorage.getItem('devhub:attached-topology:favorites')).toContain('process:1234')
    expect(screen.getByTestId('attached-favorites-menu')).toHaveTextContent('process:1234')
    await waitFor(() => expect(favoriteChange).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pin',
      previousFavoriteCount: 0,
      nextFavoriteCount: 1,
      selectedNodeId: 'process-1234',
      favorite: expect.objectContaining({ scope: 'process', targetId: 1234, graphKind: 'network-topology', label: 'process:1234' })
    })))

    fireEvent.click(screen.getByTestId('attached-favorite-button'))
    await waitFor(() => expect(favoriteChange).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'unpin',
      previousFavoriteCount: 1,
      nextFavoriteCount: 0,
      selectedNodeId: 'process-1234',
      favorite: expect.objectContaining({ scope: 'process', targetId: 1234, graphKind: 'network-topology', label: 'process:1234' })
    })))
  })

  it.each(['127.0.0.1:5173', '[::1]:5173'])('shows the port endpoint %s without replacing its exact graph or favorite identity', async localAddress => {
    const targetId = createPortDetailTargetKey({
      kind: 'port', protocol: 'TCP', localAddress, port: 5173,
      owner: { kind: 'process', pid: 1234, processStartedAt: 1713830400000 }
    })
    const stored = JSON.stringify([
      { scope: 'port', targetId, label: 'port:' + targetId, graphKind: 'network-topology', pinnedAt: 1713830400000 },
      { scope: 'port', targetId, label: 'Local development', graphKind: 'neural-relationship', pinnedAt: 1713830400000 }
    ])
    const key = 'devhub:attached-topology:favorites'
    window.localStorage.setItem(key, stored)
    render(<AttachedGraphView scope={{ kind: 'port', targetId, depth: 3 }} />)

    await waitFor(() => expect(attachedDeep10).toHaveBeenCalledWith(expect.objectContaining({ scope: 'port', targetId })))
    const graph = screen.getByTestId('attached-graph-view')
    const endpoint = 'TCP ' + localAddress
    expect(graph).toHaveAttribute('data-root-id', targetId)
    expect(screen.getByTitle(endpoint)).toHaveTextContent(endpoint)
    expect(graph).not.toHaveTextContent('processStartedAt')
    const favorites = screen.getByTestId('attached-favorites-menu')
    expect(favorites).toHaveTextContent(endpoint)
    expect(favorites).toHaveTextContent('Local development')
    expect(window.localStorage.getItem(key)).toBe(stored)
  })

  it('syncs selected attached nodes with global topology navigation', async () => {
    const openGlobal = vi.fn()
    window.addEventListener('devhub:open-topology-global', openGlobal)
    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} minHeight={320} />)

    await waitFor(() => expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-node-count', '1'))
    const attachedNode = await screen.findByRole('button', { name: /node\.exe.*process-1234/ })

    const globalButton = screen.getByTestId('attached-open-global-button')
    expect(globalButton).toBeDisabled()

    fireEvent.click(attachedNode)

    await waitFor(() => expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('process-1234'))
    await waitFor(() => expect(attachedDeep10).toHaveBeenLastCalledWith(expect.objectContaining({
      selectedNodeId: 'process-1234',
      expandedNodeIds: ['process-1234']
    })))
    expect(globalButton).toBeEnabled()

    fireEvent.click(globalButton)
    expect(openGlobal).toHaveBeenCalledTimes(1)
    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBe('process-1234')
    expect(JSON.parse(window.sessionStorage.getItem('devhub:topology:global:scope-intent') ?? 'null')).toEqual({
      scope: 'process',
      targetIds: [1234]
    })
    window.removeEventListener('devhub:open-topology-global', openGlobal)
  })

  it('collapses to a mini thumbnail card when the attached panel is narrow', async () => {
    class NarrowResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        this.callback([{
          target,
          contentRect: {
            x: 0,
            y: 0,
            width: 420,
            height: 320,
            top: 0,
            right: 420,
            bottom: 320,
            left: 0,
            toJSON: () => ({})
          } as DOMRectReadOnly,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: []
        }], this as unknown as ResizeObserver)
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = NarrowResizeObserver as unknown as typeof ResizeObserver

    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} minHeight={320} />)

    expect(screen.queryByTestId('attached-mini-thumbnail')).not.toBeInTheDocument()
    expect(screen.getByTestId('attached-depth-control')).toHaveClass('min-w-0', 'basis-full')
    expect(screen.getByTestId('attached-depth-slider')).toHaveClass('min-w-0')
    expect(screen.queryByTestId('attached-mini-expanded-card')).not.toBeInTheDocument()
    expect(screen.queryByTestId('attached-mini-popout-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('attached-mini-floating-card')).not.toBeInTheDocument()
    await waitFor(() => expect(attachedDeep10).toHaveBeenLastCalledWith(expect.objectContaining({ thumbnailMode: true })))
  })
  it.each([320, 360, 420])('fills the allocated attached graph frame without the global 520px minimum (minHeight=%s)', async minHeight => {
    render(<AttachedGraphView scope={{ kind: 'process', targetId: 1234, depth: 3 }} minHeight={minHeight} />)
    const canvas = await screen.findByTestId('graph-canvas')
    await waitFor(() => expect(canvas).toHaveAttribute('data-node-count', '1'))
    const renderer = screen.getByTestId('graph-cytoscape-canvas')

    expect(canvas.parentElement).toHaveStyle({ height: `${Math.max(minHeight - 124, 280)}px`, minHeight: '280px' })
    expect.soft(canvas).toHaveClass('h-full', 'min-h-0')
    expect.soft(renderer).toHaveClass('h-full', 'min-h-0', 'w-full')
    expect(renderer.parentElement).toHaveClass('h-full', 'min-h-0')
    expect(screen.getByTestId('attached-graph-view')).toHaveClass('overflow-hidden')
    expect(screen.getByRole('button', { name: /node\.exe.*process-1234/ })).toBeEnabled()
  })

})
