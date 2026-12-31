import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScopedFlow, ScopedTopologyGraph, TopologyScope } from '@shared/topology/scope'
import { useScopedTopology } from './useScopedTopology'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => { resolve = next })
  return { promise, resolve }
}

function createGraph(scope: TopologyScope): ScopedTopologyGraph {
  return {
    scope,
    nodes: [{ id: `process-${scope.targetId}`, kind: 'process', label: String(scope.targetId), depth: 0, root: true, metadata: {} }],
    edges: [],
    generatedAt: Date.now(),
    source: 'cache',
  }
}

function createFlow(scope: TopologyScope): ScopedFlow {
  return {
    scope,
    steps: [{ id: `step-${scope.targetId}`, label: String(scope.targetId), kind: 'process', depth: 0, nodeId: `process-${scope.targetId}` }],
    links: [],
    generatedAt: Date.now(),
    source: 'cache',
  }
}

describe('useScopedTopology request coordination', () => {
  beforeEach(() => {
    Object.assign(window.devhub, {
      topology: {
        buildScopedGraph: vi.fn(),
        buildScopedFlow: vi.fn(),
      },
    })
  })

  it('shares one in-flight topology request across graph and flow consumers', async () => {
    const scope: TopologyScope = { kind: 'process', targetId: 42, depth: 2 }
    const graph = createDeferred<ScopedTopologyGraph>()
    const flow = createDeferred<ScopedFlow>()
    const buildScopedGraph = vi.fn(() => graph.promise)
    const buildScopedFlow = vi.fn(() => flow.promise)
    Object.assign(window.devhub.topology!, { buildScopedGraph, buildScopedFlow })

    const first = renderHook(() => useScopedTopology(scope))
    const second = renderHook(() => useScopedTopology(scope))
    expect(buildScopedGraph).toHaveBeenCalledTimes(1)
    expect(buildScopedFlow).toHaveBeenCalledTimes(1)

    await act(async () => {
      graph.resolve(createGraph(scope))
      flow.resolve(createFlow(scope))
      await Promise.all([graph.promise, flow.promise])
    })
    await waitFor(() => expect(first.result.current.graph?.scope).toEqual(scope))
    expect(second.result.current.flow?.scope).toEqual(scope)
  })

  it('ignores an older entity response after the selected scope changes', async () => {
    const pendingGraphs = new Map<number, ReturnType<typeof createDeferred<ScopedTopologyGraph>>>()
    const pendingFlows = new Map<number, ReturnType<typeof createDeferred<ScopedFlow>>>()
    Object.assign(window.devhub.topology!, {
      buildScopedGraph: vi.fn((scope: TopologyScope) => {
        const deferred = createDeferred<ScopedTopologyGraph>()
        pendingGraphs.set(Number(scope.targetId), deferred)
        return deferred.promise
      }),
      buildScopedFlow: vi.fn((scope: TopologyScope) => {
        const deferred = createDeferred<ScopedFlow>()
        pendingFlows.set(Number(scope.targetId), deferred)
        return deferred.promise
      }),
    })
    const { result, rerender } = renderHook(
      ({ targetId }) => useScopedTopology({ kind: 'process', targetId, depth: 2 }),
      { initialProps: { targetId: 1 } },
    )

    rerender({ targetId: 2 })
    const currentScope: TopologyScope = { kind: 'process', targetId: 2, depth: 2 }
    await act(async () => {
      pendingGraphs.get(2)!.resolve(createGraph(currentScope))
      pendingFlows.get(2)!.resolve(createFlow(currentScope))
      await Promise.all([pendingGraphs.get(2)!.promise, pendingFlows.get(2)!.promise])
    })
    await waitFor(() => expect(result.current.graph?.scope.targetId).toBe(2))

    const oldScope: TopologyScope = { kind: 'process', targetId: 1, depth: 2 }
    await act(async () => {
      pendingGraphs.get(1)!.resolve(createGraph(oldScope))
      pendingFlows.get(1)!.resolve(createFlow(oldScope))
      await Promise.all([pendingGraphs.get(1)!.promise, pendingFlows.get(1)!.promise])
    })
    expect(result.current.graph?.scope.targetId).toBe(2)
  })
})
