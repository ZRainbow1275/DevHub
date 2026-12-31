import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GLOBAL_TOPOLOGY_GRAPH_KIND_KEY,
  GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY,
  OPEN_GLOBAL_TOPOLOGY_EVENT,
  SELECTED_GLOBAL_TOPOLOGY_NODE_KEY,
  openGlobalTopologyKind,
  openPortInGlobalTopology,
  openProjectInGlobalTopology,
  openWindowInGlobalTopology,
  parseGlobalTopologyGraphKind,
  readPendingGlobalTopologyGraphKind,
  readPendingGlobalTopologyNodeId,
  readPendingGlobalTopologyScopeIntent,
  toPortTopologyNodeId,
  toProjectTopologyNodeId,
  toWindowTopologyNodeId
} from './globalTopologyNavigation'

afterEach(() => {
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  delete (window as { devhub?: unknown }).devhub
})

describe('global topology navigation', () => {
  it('uses the full graph node id contract for ports, windows, and projects', () => {
    expect(toPortTopologyNodeId({ port: 5173, pid: 4200, protocol: 'TCP', localAddress: '127.0.0.1:5173' })).toBe('port-5173-4200-TCP-127.0.0.1%3A5173')
    expect(toWindowTopologyNodeId(10001)).toBe('window-10001')
    expect(toProjectTopologyNodeId('devhub')).toBe('project-devhub')
  })

  it('stores the selected port node and dispatches the global topology event', () => {
    const openGlobal = vi.fn()
    window.addEventListener(OPEN_GLOBAL_TOPOLOGY_EVENT, openGlobal)

    openPortInGlobalTopology({ port: 5173, pid: 4200, protocol: 'TCP', localAddress: '127.0.0.1:5173' })

    expect(window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)).toBe('port-5173-4200-TCP-127.0.0.1%3A5173')
    expect(openGlobal).toHaveBeenCalledTimes(1)

    window.removeEventListener(OPEN_GLOBAL_TOPOLOGY_EVENT, openGlobal)
  })

  it('carries an exact port target into the global graph slice', () => {
    const target = {
      kind: 'port' as const,
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1:5173',
      port: 5173,
      owner: { kind: 'process' as const, pid: 4200, processStartedAt: 1_713_830_400_000 }
    }

    openPortInGlobalTopology({ port: 5173, pid: 4200, protocol: 'TCP', localAddress: '127.0.0.1:5173' }, target)

    expect(readPendingGlobalTopologyScopeIntent()).toEqual({
      scope: 'port',
      targetIds: [JSON.stringify(target)]
    })
    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_SCOPE_INTENT_KEY)).toBeNull()
  })

  it('stores window and project selections through the same event bridge', () => {
    openWindowInGlobalTopology(10001)
    expect(window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)).toBe('window-10001')

    openProjectInGlobalTopology('devhub')
    expect(window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)).toBe('project-devhub')
  })

  it('routes a selected node through the main command bridge from a panel popout', () => {
    window.history.replaceState(null, '', '/?r8PanelPopout=port-detail')
    const invoke = vi.fn(async () => ({ success: true, commandId: 'topology.global' }))
    ;(window as { devhub?: unknown }).devhub = { r8: { command: { invoke } } }

    const target = {
      kind: 'port' as const,
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1:5173',
      port: 5173,
      owner: { kind: 'process' as const, pid: 4200, processStartedAt: 1_713_830_400_000 }
    }
    openPortInGlobalTopology({ port: 5173, pid: 4200, protocol: 'TCP', localAddress: '127.0.0.1:5173' }, target)

    expect(invoke).toHaveBeenCalledWith('topology.global', {
      selectedNodeId: 'port-5173-4200-TCP-127.0.0.1%3A5173',
      scope: 'port',
      targetIds: [JSON.stringify(target)]
    })
    expect(window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)).toBeNull()
  })

  it('stores a one-shot graph kind intent for direct flow navigation', () => {
    const openGlobal = vi.fn()
    window.addEventListener(OPEN_GLOBAL_TOPOLOGY_EVENT, openGlobal)

    openGlobalTopologyKind('flow')

    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)).toBe('flow')
    expect(openGlobal).toHaveBeenCalledTimes(1)
    const event = openGlobal.mock.calls[0]?.[0]
    expect(event).toBeInstanceOf(CustomEvent)
    expect(event instanceof CustomEvent ? event.detail : null).toEqual({ graphKind: 'flow' })
    expect(readPendingGlobalTopologyGraphKind()).toBe('flow')
    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)).toBeNull()

    window.removeEventListener(OPEN_GLOBAL_TOPOLOGY_EVENT, openGlobal)
  })

  it('consumes pending node and ignores invalid graph kinds without persisting stale values', () => {
    window.sessionStorage.setItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY, 'process-1234')
    window.sessionStorage.setItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY, 'invalid-kind')

    expect(readPendingGlobalTopologyNodeId()).toBe('process-1234')
    expect(readPendingGlobalTopologyGraphKind()).toBeNull()
    expect(parseGlobalTopologyGraphKind('neural-relationship')).toBe('neural-relationship')
    expect(parseGlobalTopologyGraphKind('invalid-kind')).toBeNull()
    expect(window.sessionStorage.getItem(SELECTED_GLOBAL_TOPOLOGY_NODE_KEY)).toBeNull()
    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)).toBeNull()
  })
})
