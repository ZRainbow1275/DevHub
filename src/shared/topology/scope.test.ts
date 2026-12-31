import { describe, expect, it } from 'vitest'
import {
  buildScopedFlow,
  buildScopedTopologyGraph,
  createPortTopologyScopeTargetId,
  topologyScopeSchema,
} from './scope'
import type { Project } from '../types'
import type { PortInfo, ProcessInfo, WindowInfo } from '../types-extended'
import type { PortDetailTarget } from '../schemas/r8-runtime'

const process: ProcessInfo = {
  pid: 4200,
  name: 'node.exe',
  command: 'pnpm dev',
  cpu: 4.2,
  memory: 256,
  status: 'running',
  startTime: 1713830400000,
  startTimeReal: 1713830400000,
  type: 'dev-server',
  projectId: 'devhub',
  workingDir: 'D:/Desktop/CREATOR ONE/devhub',
}

const port: PortInfo = {
  port: 5173,
  pid: 4200,
  processName: 'node.exe',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1:5173',
  foreignAddress: '*:*',
}

const windowInfo: WindowInfo = {
  hwnd: 10001,
  title: 'DevHub',
  processName: 'node.exe',
  pid: 4200,
  className: 'Chrome_WidgetWin_1',
  rect: { x: 0, y: 0, width: 1280, height: 720 },
  isVisible: true,
  isMinimized: false,
  isSystemWindow: false,
}

const project: Project = {
  id: 'devhub',
  name: 'DevHub',
  path: 'D:/Desktop/CREATOR ONE/devhub',
  scripts: ['dev'],
  defaultScript: 'dev',
  projectType: 'npm',
  tags: [],
  status: 'running',
  pid: 4200,
  port: 5173,
  createdAt: 1713830400000,
  updatedAt: 1713830400000,
}

describe('scoped topology builder', () => {
  it('validates scope defaults with zod', () => {
    expect(topologyScopeSchema.parse({ kind: 'process', targetId: 4200 })).toEqual({
      kind: 'process',
      targetId: 4200,
      depth: 2,
    })
  })

  it('builds a process scoped graph from real scan records', () => {
    const graph = buildScopedTopologyGraph(
      { kind: 'process', targetId: 4200, depth: 2 },
      { processes: [process], ports: [port], windows: [windowInfo] },
      'renderer-store'
    )

    expect(graph.nodes.map(node => node.id)).toEqual([
      'process-4200',
      'port-5173-4200-TCP-127.0.0.1%3A5173',
      'window-10001',
    ])
    expect(graph.edges).toHaveLength(2)
    expect(graph.nodes.find(node => node.id === 'process-4200')?.root).toBe(true)
  })

  it('builds a project scoped graph from real project and scan records', () => {
    const graph = buildScopedTopologyGraph(
      { kind: 'project', targetId: 'devhub', depth: 2 },
      { projects: [project], processes: [process], ports: [port], windows: [windowInfo] },
      'cache'
    )

    expect(graph.nodes.map(node => node.id)).toEqual([
      'project-devhub',
      'process-4200',
      'port-5173-4200-TCP-127.0.0.1%3A5173',
      'window-10001',
    ])
    expect(graph.edges.map(edge => edge.kind)).toContain('project-owns-process')
    expect(graph.nodes.find(node => node.id === 'project-devhub')?.root).toBe(true)
  })

  it('derives a flow from graph edges without synthetic placeholder steps', () => {
    const graph = buildScopedTopologyGraph(
      { kind: 'window', targetId: 10001, depth: 2 },
      { processes: [process], ports: [port], windows: [windowInfo] },
      'cache'
    )
    const flow = buildScopedFlow(graph)

    expect(flow.steps.some(step => step.nodeId === 'window-10001')).toBe(true)
    expect(flow.steps.some(step => step.nodeId === 'process-4200')).toBe(true)
    expect(flow.links.length).toBeGreaterThan(0)
  })

  it('uses the exact port tuple and current owner generation instead of the first matching number', () => {
    const target: PortDetailTarget = {
      kind: 'port',
      protocol: 'UDP',
      localAddress: '0.0.0.0:5173',
      port: 5173,
      owner: { kind: 'process', pid: 4300, processStartedAt: 1713830401000 }
    }
    const udpOwner = { ...process, pid: 4300, name: 'udp.exe', startTimeReal: 1713830401000 }
    const udpPort = { ...port, pid: 4300, processName: 'udp.exe', protocol: 'UDP' as const, localAddress: '0.0.0.0:5173' }
    const graph = buildScopedTopologyGraph(
      { kind: 'port', targetId: createPortTopologyScopeTargetId(target), depth: 2 },
      { processes: [process, udpOwner], ports: [port, udpPort], windows: [] },
      'renderer-store'
    )

    expect(graph.nodes.filter(node => node.root).map(node => node.id)).toEqual([
      'port-5173-4300-UDP-0.0.0.0%3A5173'
    ])
    expect(graph.nodes.map(node => node.id)).not.toContain('port-5173-4200-TCP-127.0.0.1%3A5173')
  })

  it('fails closed when an exact port owner generation is stale', () => {
    const target: PortDetailTarget = {
      kind: 'port',
      protocol: port.protocol,
      localAddress: port.localAddress,
      port: port.port,
      owner: { kind: 'process', pid: process.pid, processStartedAt: (process.startTimeReal ?? 0) - 1 }
    }
    const graph = buildScopedTopologyGraph(
      { kind: 'port', targetId: createPortTopologyScopeTargetId(target), depth: 2 },
      { processes: [process], ports: [port], windows: [windowInfo] },
      'renderer-store'
    )

    expect(graph.nodes).toEqual([])
    expect(graph.edges).toEqual([])
  })
})
