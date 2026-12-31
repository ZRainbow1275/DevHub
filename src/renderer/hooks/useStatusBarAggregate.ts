import { useEffect, useMemo, useState } from 'react'
import {
  STATUSBAR_LIMITS,
  statusAggregateSchema,
  statusbarConfigSchema,
  type StatusAggregate,
  type StatusbarConfig,
  type StatusTile
} from '@shared/schemas/r8-runtime'
import type { CodingTool, Project } from '@shared/types'
import type { SystemMetrics } from '@shared/schemas/system-monitor'
import { buildSystemResourceStatusTiles } from '@shared/system-resource-metrics'
import {
  isAIWorkingTask,
  type AITask,
  type PortInfo,
  type SystemSummary
} from '@shared/types-extended'
import { useToolStatus } from './useToolStatus'
import { useSystemMetrics } from './useSystemMetrics'
import { getPaletteDisplayName } from '../theme/theme-language'
import { useProjectStore } from '../stores/projectStore'
import { useScannerStore } from '../stores/scannerStore'
import {
  createEmptyStatusAggregate,
  createStatusTile,
  STATUSBAR_CONFIG_CHANGE_EVENT,
  applyStatusbarConfig,
  mergeStatusTiles,
  splitStatusBarTiles
} from '../components/statusbar/statusbar-model'

interface StatusBarAggregateModel {
  aggregate: StatusAggregate
  visibleTiles: StatusTile[]
  overflowTiles: StatusTile[]
  error: string | null
}

function isPublicEndpoint(value: string | undefined): boolean {
  if (!value) return false
  if (value === '0.0.0.0' || value === '::') return true
  return !value.startsWith('127.') && value !== 'localhost' && value !== '::1'
}

function countPublicPorts(ports: readonly PortInfo[]): number {
  return ports.filter(port => isPublicEndpoint(port.localAddress)).length
}

function countListeningPorts(ports: readonly PortInfo[], summary: SystemSummary): number {
  if (ports.length === 0) return summary.activePortCount
  return ports.filter(port => port.state === 'LISTENING').length
}

function aiTaskState(task: AITask): string {
  return typeof task.status === 'string' ? task.status : task.status.state
}

function runningAiTasks(aiTasks: readonly AITask[], summary: SystemSummary): number {
  if (aiTasks.length === 0) return summary.aiToolCount
  return aiTasks.filter(isAIWorkingTask).length
}

function failedAiTasks(aiTasks: readonly AITask[]): number {
  return aiTasks.filter(task => ['failed', 'error'].includes(aiTaskState(task))).length
}

function currentTheme(): string {
  if (typeof document === 'undefined') return getPaletteDisplayName('constructivism')
  return getPaletteDisplayName(document.documentElement.dataset.theme)
}

function numericTileValue(tile: StatusTile | undefined): number {
  if (typeof tile?.value === 'number' && Number.isFinite(tile.value)) return tile.value
  if (typeof tile?.badgeValue === 'number' && Number.isFinite(tile.badgeValue)) return tile.badgeValue
  if (typeof tile?.badgeValue === 'string') {
    const parsed = Number(tile.badgeValue)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function buildRendererStatusTiles(input: {
  projects: readonly Project[]
  summary: SystemSummary
  ports: readonly PortInfo[]
  aiTasks: readonly AITask[]
  tools: readonly CodingTool[]
  popoutsActive: number
  now: number
  systemMetrics?: SystemMetrics | null
  systemMetricsUpdatedAt?: number
}): StatusTile[] {
  const projectsCount = input.projects.filter(project => project.status === 'running').length
  const aiTasksRunning = runningAiTasks(input.aiTasks, input.summary)
  const aiTasksFailed = failedAiTasks(input.aiTasks)
  const publicPortsCount = countPublicPorts(input.ports)
  const listeningPortsCount = countListeningPorts(input.ports, input.summary)
  const runningTools = input.tools.filter(tool => tool.status === 'running').length

  return [
    ...buildSystemResourceStatusTiles(input.systemMetrics, input.systemMetricsUpdatedAt),
    createStatusTile('net', 0, input.now, {
      badgeType: 'experimental',
      badgeValue: 'EXP',
      iconToken: 'NetworkIcon',
      tooltip: '网络速率聚合待 R8.C observability 接入',
      clickAction: { type: 'open-drawer', args: { slot: 'bottom', contentId: 'observability' } }
    }),
    createStatusTile('battery', 'N/A', input.now, {
      visible: false,
      iconToken: 'LightningIcon',
      tooltip: '电池信息不可用时自动隐藏'
    }),
    createStatusTile('projects', projectsCount, input.now, {
      tone: projectsCount > 0 ? 'success' : 'neutral',
      badgeType: 'number',
      badgeValue: projectsCount,
      iconToken: 'FolderIcon',
      tooltip: '运行中的项目数',
      clickAction: { type: 'navigate', args: { route: 'projects' } }
    }),
    createStatusTile('ai-tasks', aiTasksRunning, input.now, {
      tone: aiTasksFailed > 0 ? 'danger' : aiTasksRunning + runningTools > 0 ? 'accent' : 'neutral',
      badgeType: aiTasksFailed > 0 ? 'error' : 'number',
      badgeValue: aiTasksFailed > 0 ? aiTasksFailed : aiTasksRunning + runningTools,
      iconToken: 'AIIcon',
      tooltip: 'AI 任务运行数',
      clickAction: { type: 'navigate', args: { route: 'monitor', tab: 'ai-task' } }
    }),
    createStatusTile('public-ports', publicPortsCount, input.now, {
      tone: publicPortsCount > 0 ? 'warning' : 'success',
      badgeType: publicPortsCount > 0 ? 'warning' : 'number',
      badgeValue: publicPortsCount,
      iconToken: 'GlobeIcon',
      tooltip: '疑似公网监听端口',
      clickAction: { type: 'navigate', args: { route: 'monitor', tab: 'port' } }
    }),
    createStatusTile('listening-ports', listeningPortsCount, input.now, {
      tone: listeningPortsCount > 0 ? 'accent' : 'neutral',
      badgeType: 'number',
      badgeValue: listeningPortsCount,
      iconToken: 'PortIcon',
      tooltip: '监听端口数量',
      clickAction: { type: 'navigate', args: { route: 'monitor', tab: 'port' } }
    }),
    createStatusTile('notifications', 0, input.now, {
      badgeType: 'unread',
      badgeValue: 0,
      iconToken: 'BellIcon',
      tooltip: '通知中心未处理事件',
      clickAction: { type: 'open-drawer', args: { slot: 'top', contentId: 'notifications.top' } }
    }),
    createStatusTile('popouts', input.popoutsActive, input.now, {
      tone: input.popoutsActive > 0 ? 'accent' : 'neutral',
      badgeType: 'number',
      badgeValue: input.popoutsActive,
      iconToken: 'WindowIcon',
      tooltip: '当前独立窗口数量',
      clickAction: { type: 'open-drawer', args: { slot: 'right', contentId: 'popout.manager' } }
    }),
    createStatusTile('theme', currentTheme(), input.now, {
      tone: 'accent',
      iconToken: 'PaletteIcon',
      tooltip: '当前主题与装饰轴',
      clickAction: { type: 'open-drawer', args: { slot: 'right', contentId: 'settings' } }
    }),
    createStatusTile('cmdk', 'Ctrl+K', input.now, {
      tone: 'success',
      badgeType: 'experimental',
      badgeValue: 'CMD',
      iconToken: 'SearchIcon',
      tooltip: '打开命令面板',
      clickAction: { type: 'open-cmdk', args: {} }
    })
  ]
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface RuntimeAggregateSnapshot {
  aggregate: StatusAggregate | null
  error: string | null
}

type RuntimeAggregateListener = (snapshot: RuntimeAggregateSnapshot) => void

// StatusBar and the compact status drawer consume the same runtime aggregate.
// Keep one renderer-side source so multiple mounted consumers do not each poll
// `status:aggregate` once per second and exceed the channel's 60 RPM budget.
const runtimeAggregateListeners = new Set<RuntimeAggregateListener>()
let runtimeAggregateSnapshot: RuntimeAggregateSnapshot = { aggregate: null, error: null }
let runtimeAggregateReceivedAt = 0
let runtimeAggregateRequest: Promise<void> | null = null
let runtimeAggregateSourceActive = false
let runtimeAggregatePushUnsubscribe: (() => void) | undefined
let runtimeAggregateFallbackTimer: number | null = null

function emitRuntimeAggregate(): void {
  for (const listener of runtimeAggregateListeners) listener(runtimeAggregateSnapshot)
}

function acceptRuntimeAggregate(value: unknown): void {
  try {
    const aggregate = statusAggregateSchema.parse(value)
    if (!runtimeAggregateSnapshot.aggregate || aggregate.generatedAt >= runtimeAggregateSnapshot.aggregate.generatedAt) {
      runtimeAggregateSnapshot = { aggregate, error: null }
    } else {
      runtimeAggregateSnapshot = { ...runtimeAggregateSnapshot, error: null }
    }
    runtimeAggregateReceivedAt = Date.now()
  } catch (reason) {
    runtimeAggregateSnapshot = { ...runtimeAggregateSnapshot, error: toErrorMessage(reason) }
  }
  emitRuntimeAggregate()
}

function requestRuntimeAggregate(force = false): Promise<void> {
  if (runtimeAggregateRequest) return runtimeAggregateRequest
  if (!force && runtimeAggregateReceivedAt > 0 && Date.now() - runtimeAggregateReceivedAt < STATUSBAR_LIMITS.REFRESH_INTERVAL_MS) {
    return Promise.resolve()
  }
  const aggregate = window.devhub?.r8?.status?.aggregate
  if (!aggregate) return Promise.resolve()

  runtimeAggregateRequest = aggregate()
    .then(acceptRuntimeAggregate)
    .catch(reason => {
      runtimeAggregateSnapshot = { ...runtimeAggregateSnapshot, error: toErrorMessage(reason) }
      emitRuntimeAggregate()
    })
    .finally(() => {
      runtimeAggregateRequest = null
    })
  return runtimeAggregateRequest
}

function stopRuntimeAggregateSource(): void {
  runtimeAggregatePushUnsubscribe?.()
  runtimeAggregatePushUnsubscribe = undefined
  if (runtimeAggregateFallbackTimer !== null) window.clearInterval(runtimeAggregateFallbackTimer)
  runtimeAggregateFallbackTimer = null
  runtimeAggregateSourceActive = false
}

function startRuntimeAggregateSource(): void {
  if (runtimeAggregateSourceActive) return
  const status = window.devhub?.r8?.status
  if (!status?.aggregate) return

  runtimeAggregateSourceActive = true
  try {
    runtimeAggregatePushUnsubscribe = status.onAggregate?.(acceptRuntimeAggregate)
  } catch (reason) {
    runtimeAggregateSnapshot = { ...runtimeAggregateSnapshot, error: toErrorMessage(reason) }
    emitRuntimeAggregate()
  }

  // Current runtimes publish the aggregate stream every second. Poll only as a
  // compatibility fallback when that stream is not exposed.
  if (!runtimeAggregatePushUnsubscribe) {
    runtimeAggregateFallbackTimer = window.setInterval(
      () => { void requestRuntimeAggregate(true) },
      STATUSBAR_LIMITS.REFRESH_INTERVAL_MS
    )
  }
  void requestRuntimeAggregate()
}

function subscribeRuntimeAggregate(listener: RuntimeAggregateListener): () => void {
  runtimeAggregateListeners.add(listener)
  listener(runtimeAggregateSnapshot)
  startRuntimeAggregateSource()
  return () => {
    runtimeAggregateListeners.delete(listener)
    if (runtimeAggregateListeners.size === 0) stopRuntimeAggregateSource()
  }
}

export function useStatusBarAggregate(): StatusBarAggregateModel {
  const { tools } = useToolStatus()
  const { metrics: systemMetrics, updatedAt: systemMetricsUpdatedAt } = useSystemMetrics(undefined, 'summary')
  const projects = useProjectStore(state => state.projects)
  const summary = useScannerStore(state => state.summary)
  const ports = useScannerStore(state => state.ports)
  const aiTasks = useScannerStore(state => state.aiTasks)
  const [runtimeAggregate, setRuntimeAggregate] = useState<StatusAggregate | null>(() => runtimeAggregateSnapshot.aggregate)
  const [statusbarConfig, setStatusbarConfig] = useState<StatusbarConfig | null>(null)
  const [error, setError] = useState<string | null>(() => runtimeAggregateSnapshot.error)

  useEffect(() => {
    return subscribeRuntimeAggregate(snapshot => {
      setRuntimeAggregate(snapshot.aggregate)
      setError(snapshot.error)
    })
  }, [])

  useEffect(() => {
    let disposed = false
    const getConfig = window.devhub?.r8?.statusbar?.getConfig
    if (!getConfig) return () => {
      disposed = true
    }
    void getConfig()
      .then(result => {
        if (disposed) return
        setStatusbarConfig(statusbarConfigSchema.parse(result))
      })
      .catch(reason => {
        if (!disposed) setError(toErrorMessage(reason))
      })
    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    const handleConfigChanged = (event: Event) => {
      try {
        const detail = (event as CustomEvent<unknown>).detail
        setStatusbarConfig(statusbarConfigSchema.parse(detail))
      } catch (reason) {
        setError(toErrorMessage(reason))
      }
    }
    window.addEventListener(STATUSBAR_CONFIG_CHANGE_EVENT, handleConfigChanged)
    return () => window.removeEventListener(STATUSBAR_CONFIG_CHANGE_EVENT, handleConfigChanged)
  }, [])

  const aggregate = useMemo(() => {
    const now = Date.now()
    const rendererAggregate = createEmptyStatusAggregate(now)
    const runtimeTiles = runtimeAggregate?.tiles ?? []
    const runtimePopouts = numericTileValue(runtimeTiles.find(tile => tile.id === 'popouts'))
    const rendererTiles = buildRendererStatusTiles({
      projects,
      summary,
      ports,
      aiTasks,
      tools,
      systemMetrics,
      systemMetricsUpdatedAt,
      popoutsActive: runtimePopouts,
      now
    })
    const mergedTiles = mergeStatusTiles(runtimeTiles, rendererTiles)
    const tiles = applyStatusbarConfig(mergedTiles, statusbarConfig)
    return statusAggregateSchema.parse({
      generatedAt: runtimeAggregate?.generatedAt ?? now,
      tiles,
      badges: tiles.filter(tile => tile.visible && tile.badgeType !== undefined).slice(0, 6),
      refreshIntervalMs: runtimeAggregate?.refreshIntervalMs ?? rendererAggregate.refreshIntervalMs
    })
  }, [aiTasks, ports, projects, runtimeAggregate, statusbarConfig, summary, tools, systemMetrics, systemMetricsUpdatedAt])

  const { visibleTiles, overflowTiles } = useMemo(() => splitStatusBarTiles(aggregate.tiles), [aggregate.tiles])

  return { aggregate, visibleTiles, overflowTiles, error }
}
