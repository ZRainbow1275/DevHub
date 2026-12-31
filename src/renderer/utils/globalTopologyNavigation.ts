import { graphKindSchema, type GraphKind, type GraphSlice, type PortDetailTarget } from '@shared/schemas/r8-runtime'
import { createPortTopologyNodeId, createPortTopologyScopeTargetId } from '@shared/topology/scope'
import type { PortInfo } from '@shared/types-extended'

export const SELECTED_GLOBAL_TOPOLOGY_NODE_KEY = 'devhub:topology:global:selected-node'
export const GLOBAL_TOPOLOGY_GRAPH_KIND_KEY = 'devhub:topology:global:graph-kind'
export const GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY = 'devhub:topology:global:scope-intent'
export const OPEN_GLOBAL_TOPOLOGY_EVENT = 'devhub:open-topology-global'

export interface GlobalTopologyScopeIntent {
  scope: GraphSlice['scope']
  targetIds: GraphSlice['targetIds']
}

interface PortTopologyNodeRef {
  port: number
  pid: number
  protocol: PortInfo['protocol']
  localAddress: string
}

export function toProcessTopologyNodeId(pid: number): string {
  return `process-${pid}`
}

export function toPortTopologyNodeId(port: PortTopologyNodeRef): string {
  return createPortTopologyNodeId(port)
}

export function toWindowTopologyNodeId(hwnd: number): string {
  return `window-${hwnd}`
}

export function toProjectTopologyNodeId(projectId: string): string {
  return `project-${projectId}`
}

export function parseGlobalTopologyGraphKind(value: unknown): GraphKind | null {
  const parsed = graphKindSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function readPendingGlobalTopologyGraphKind(): GraphKind | null {
  if (typeof window === 'undefined') return null
  const storedGraphKind = window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)
  if (storedGraphKind !== null) window.sessionStorage.removeItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)
  return parseGlobalTopologyGraphKind(storedGraphKind)
}

export function readPendingGlobalTopologyNodeId(): string | null {
  if (typeof window === 'undefined') return null
  const storedNodeId = window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)
  if (storedNodeId) window.sessionStorage.removeItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)
  return storedNodeId || null
}

export function readPendingGlobalTopologyScopeIntent(): GlobalTopologyScopeIntent | null {
  if (typeof window === 'undefined') return null
  const stored = window.sessionStorage.getItem(GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY)
  if (stored !== null) window.sessionStorage.removeItem(GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY)
  if (!stored) return null
  try {
    const parsed = JSON.parse(stored) as Partial<GlobalTopologyScopeIntent>
    const validScope = ['process', 'port', 'window', 'project', 'global'].includes(String(parsed.scope))
    const validTargets = Array.isArray(parsed.targetIds)
      && parsed.targetIds.length <= 32
      && parsed.targetIds.every(target => (
        (typeof target === 'string' && target.length > 0 && target.length <= 512)
        || (typeof target === 'number' && Number.isSafeInteger(target))
      ))
    return validScope && validTargets
      ? { scope: parsed.scope as GraphSlice['scope'], targetIds: parsed.targetIds as GraphSlice['targetIds'] }
      : null
  } catch {
    return null
  }
}

export function openGlobalTopologyKind(graphKind: GraphKind): void {
  if (typeof window === 'undefined') return

  window.sessionStorage.setItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY, graphKind)
  window.dispatchEvent(new CustomEvent(OPEN_GLOBAL_TOPOLOGY_EVENT, { detail: { graphKind } }))
}

export function openGlobalTopologyNode(nodeId: string, scopeIntent?: GlobalTopologyScopeIntent): void {
  if (typeof window === 'undefined') return

  const openLocally = () => {
    window.sessionStorage.setItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY, nodeId)
    if (scopeIntent) window.sessionStorage.setItem(GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY, JSON.stringify(scopeIntent))
    window.dispatchEvent(new CustomEvent(OPEN_GLOBAL_TOPOLOGY_EVENT, { detail: scopeIntent }))
  }
  const detached = new URLSearchParams(window.location.search).has('r8PanelPopout')
  const invoke = window.devhub?.r8?.command?.invoke
  if (detached && invoke) {
    void invoke('topology.global', { selectedNodeId: nodeId, ...scopeIntent }).catch(openLocally)
    return
  }
  openLocally()
}

export function openProcessInGlobalTopology(pid: number): void {
  openGlobalTopologyNode(toProcessTopologyNodeId(pid))
}

export function openPortInGlobalTopology(port: PortTopologyNodeRef, target?: PortDetailTarget): void {
  openGlobalTopologyNode(toPortTopologyNodeId(port), target ? {
    scope: 'port',
    targetIds: [createPortTopologyScopeTargetId(target)]
  } : undefined)
}

export function openWindowInGlobalTopology(hwnd: number): void {
  openGlobalTopologyNode(toWindowTopologyNodeId(hwnd))
}

export function openProjectInGlobalTopology(projectId: string): void {
  openGlobalTopologyNode(toProjectTopologyNodeId(projectId))
}
