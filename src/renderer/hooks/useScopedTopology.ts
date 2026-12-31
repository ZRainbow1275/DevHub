import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildScopedFlow, buildScopedTopologyGraph, type ScopedFlow, type ScopedTopologyGraph, type TopologyScope } from '@shared/topology/scope'
import { usePortStore } from '../stores/portStore'
import { useProcessStore } from '../stores/processStore'
import { useWindowStore } from '../stores/windowStore'
import { useProjectStore } from '../stores/projectStore'

interface UseScopedTopologyResult {
  graph: ScopedTopologyGraph | null
  flow: ScopedFlow | null
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
const REMOTE_TOPOLOGY_CACHE_TTL_MS = 1_000
const REMOTE_TOPOLOGY_CACHE_LIMIT = 32
type RemoteTopology = { graph: ScopedTopologyGraph; flow: ScopedFlow }
const remoteTopologyCache = new Map<string, { source: unknown; expiresAt: number; value: RemoteTopology }>()
const remoteTopologyRequests = new Map<string, { source: unknown; promise: Promise<RemoteTopology> }>()

async function loadRemoteTopology(scope: TopologyScope, force: boolean): Promise<RemoteTopology | null> {
  if (!isElectron) return null
  const source = window.devhub.topology
  if (!source?.buildScopedGraph || !source.buildScopedFlow) return null
  const key = JSON.stringify(scope)
  const cached = remoteTopologyCache.get(key)
  if (!force && cached?.source === source && cached.expiresAt > Date.now()) return cached.value
  const current = remoteTopologyRequests.get(key)
  if (current?.source === source) return current.promise

  const promise = Promise.all([
    source.buildScopedGraph(scope),
    source.buildScopedFlow(scope),
  ]).then(([graph, flow]) => ({ graph, flow }))
  const request = { source, promise }
  remoteTopologyRequests.set(key, request)
  try {
    const value = await promise
    if (remoteTopologyRequests.get(key) === request) {
      remoteTopologyCache.set(key, { source, expiresAt: Date.now() + REMOTE_TOPOLOGY_CACHE_TTL_MS, value })
      if (remoteTopologyCache.size > REMOTE_TOPOLOGY_CACHE_LIMIT) {
        const oldestKey = remoteTopologyCache.keys().next().value
        if (oldestKey !== undefined) remoteTopologyCache.delete(oldestKey)
      }
    }
    return value
  } finally {
    if (remoteTopologyRequests.get(key) === request) remoteTopologyRequests.delete(key)
  }
}

export function useScopedTopology(scope: TopologyScope): UseScopedTopologyResult {
  const processes = useProcessStore((state) => state.processes)
  const ports = usePortStore((state) => state.ports)
  const windows = useWindowStore((state) => state.windows)
  const projects = useProjectStore((state) => state.projects)
  const [graph, setGraph] = useState<ScopedTopologyGraph | null>(null)
  const [flow, setFlow] = useState<ScopedFlow | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestVersionRef = useRef(0)

  const stableScope = useMemo(() => ({ kind: scope.kind, targetId: scope.targetId, depth: scope.depth }), [scope.depth, scope.kind, scope.targetId])
  const localSnapshot = useMemo(() => ({ projects, processes, ports, windows }), [ports, processes, projects, windows])

  const buildFromRendererStore = useCallback(() => {
    const localGraph = buildScopedTopologyGraph(stableScope, localSnapshot, 'renderer-store')
    return { graph: localGraph, flow: buildScopedFlow(localGraph) }
  }, [localSnapshot, stableScope])

  const load = useCallback(async (force: boolean) => {
    const requestVersion = requestVersionRef.current + 1
    requestVersionRef.current = requestVersion
    setLoading(true)
    setError(null)

    try {
      const remote = await loadRemoteTopology(stableScope, force)
      if (requestVersionRef.current !== requestVersion) return
      if (remote && (remote.graph.nodes.length > 0 || remote.flow.steps.length > 0)) {
        setGraph(remote.graph)
        setFlow(remote.flow)
        return
      }

      const local = buildFromRendererStore()
      setGraph(local.graph)
      setFlow(local.flow)
    } catch (err) {
      if (requestVersionRef.current !== requestVersion) return
      const local = buildFromRendererStore()
      setGraph(local.graph)
      setFlow(local.flow)
      setError(err instanceof Error ? err.message : '关系视图构建失败，已使用渲染层快照降级')
    } finally {
      if (requestVersionRef.current === requestVersion) setLoading(false)
    }
  }, [buildFromRendererStore, stableScope])

  const refresh = useCallback(() => load(true), [load])

  useEffect(() => {
    void load(false)
    return () => { requestVersionRef.current += 1 }
  }, [load])

  return { graph, flow, loading, error, refresh }
}
