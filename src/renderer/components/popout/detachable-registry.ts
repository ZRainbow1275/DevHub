import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import {
  isPopoutTargetCompatible,
  panelPopoutSurfaceSchema,
  parseAiTaskPopoutTarget,
  popoutTargetSchema,
  serializeAiTaskPopoutTarget,
  type PanelPopoutSurface,
  type PopoutHandoffState,
  type PopoutTarget
} from '@shared/schemas/r8-runtime'

/**
 * Renderer projection of the sender-bound `PopoutTarget` returned by
 * `r8.popout.getSelfContext()`. Legacy `kind:value` strings remain UI hints for
 * existing callers, never an authority source; a popout hydrates only after the
 * canonical Zod target has been read from its BrowserWindow record.
 */
export const DETACH_TARGET_KINDS = ['pid', 'port', 'hwnd', 'taskId', 'widgetId', 'contentId'] as const

export type DetachTargetKind = (typeof DETACH_TARGET_KINDS)[number]

export interface DetachTarget {
  kind: DetachTargetKind
  value: string
  taskStartedAt?: number
  targetIdentity?: PopoutTarget
}

const DETACH_TARGET_KIND_SET = new Set<string>(DETACH_TARGET_KINDS)

/**
 * Props every detachable full-view component accepts. The view re-fetches live
 * data through the normal IPC bridge; `initialTarget` is the validated
 * self-context projection used to select the exact item on mount.
 */
export interface DetachableViewProps {
  initialTarget?: DetachTarget | null
  initialHandoffState?: PopoutHandoffState | null
  onContentReady?: () => void
  onRequestClose?: () => void
}

export type DetachableComponent = LazyExoticComponent<ComponentType<DetachableViewProps>>

export interface DetachableDef {
  /**
   * 'panel' = whole tab-level view; 'detail' = item-scoped view needing a target;
   * 'widget' = a single dashboard widget.
   */
  kind: 'panel' | 'detail' | 'widget'
  /** Localized window / drawer title. */
  title: string
  /** Lazily loaded full React view rendered inside the popout / drawer. */
  component: DetachableComponent
  /** Default route hint persisted on the popout record. */
  route: string
  /** Whether the surface accepts an `initialTarget` for an exact initial selection. */
  needsTarget: boolean
}

function lazyView(
  loader: () => Promise<{ default: ComponentType<DetachableViewProps> }>
): DetachableComponent {
  return lazy(loader)
}

const ProcessView = lazyView(() => import('../monitor/ProcessView').then(m => ({ default: m.ProcessView })))
const ProcessDetailView = lazyView(() => import('../monitor/ProcessDetailPopoutView').then(m => ({ default: m.ProcessDetailPopoutView })))
const WindowView = lazyView(() => import('../monitor/WindowView').then(m => ({ default: m.WindowView })))
const PortView = lazyView(() => import('../monitor/PortView').then(m => ({ default: m.PortView })))
const R8OpsPanel = lazyView(() => import('../monitor/R8OpsPanel').then(m => ({ default: m.R8OpsPanel })))
const Dashboard = lazyView(() => import('../dashboard/Dashboard').then(m => ({ default: m.Dashboard })))
const FullScreenTopologyView = lazyView(() => import('../topology/FullScreenTopologyView').then(m => ({ default: m.FullScreenTopologyView })))
const PortDetailView = lazyView(() => import('../monitor/PortView').then(m => ({ default: m.PortDetailPopoutView })))
const AITaskView = lazyView(() => import('../monitor/AITaskView').then(m => ({ default: m.AITaskView })))
const WidgetDetachView = lazyView(() => import('../dashboard/WidgetDetachView').then(m => ({ default: m.WidgetDetachView })))
const MonitorPanel = lazyView(() => import('../monitor/MonitorPanel').then(m => ({ default: m.MonitorPanel })))
const DrawerPopoutView = lazyView(() => import('../drawer/DrawerPopoutView').then(m => ({ default: m.DrawerPopoutView })))

/**
 * Single source of truth mapping every detachable surface to its renderer. The
 * `Record<PanelPopoutSurface, ...>` typing forces exhaustiveness against the Zod
 * enum so adding a surface to the schema fails to compile until it is registered
 * here. Detail surfaces reuse the corresponding real detail component and hydrate
 * the focused item from `initialTarget`.
 */
export const DETACHABLE_REGISTRY: Record<PanelPopoutSurface, DetachableDef> = {
  process: { kind: 'panel', title: '系统进程', component: ProcessView, route: '/panel/process', needsTarget: false },
  window: { kind: 'panel', title: '系统窗口', component: WindowView, route: '/panel/window', needsTarget: false },
  'port-full': { kind: 'panel', title: '端口', component: PortView, route: '/panel/port-full', needsTarget: false },
  dashboard: { kind: 'panel', title: '仪表盘', component: Dashboard, route: '/panel/dashboard', needsTarget: false },
  topology: { kind: 'panel', title: '拓扑', component: FullScreenTopologyView, route: '/panel/topology', needsTarget: false },
  'r8-ops': { kind: 'panel', title: 'R8 Ops', component: R8OpsPanel, route: '/panel/r8-ops', needsTarget: false },
  'process-detail': { kind: 'detail', title: '进程详情', component: ProcessDetailView, route: '/panel/process-detail', needsTarget: true },
  'window-detail': { kind: 'detail', title: '窗口详情', component: WindowView, route: '/panel/window-detail', needsTarget: true },
  'port-detail': { kind: 'detail', title: '端口详情', component: PortDetailView, route: '/panel/port-detail', needsTarget: true },
  'ai-task-detail': { kind: 'detail', title: 'AI 任务详情', component: AITaskView, route: '/panel/ai-task-detail', needsTarget: true },
  'dashboard-widget': { kind: 'widget', title: '仪表盘组件', component: WidgetDetachView, route: '/panel/dashboard-widget', needsTarget: true },
  'monitor-full': { kind: 'panel', title: '系统监控', component: MonitorPanel, route: '/panel/monitor-full', needsTarget: false },
  drawer: { kind: 'detail', title: '抽屉独立窗口', component: DrawerPopoutView, route: '/panel/drawer', needsTarget: true }
}

const PANEL_POPOUT_SURFACE_SET = new Set<string>(panelPopoutSurfaceSchema.options)

export function isPanelPopoutSurface(value: string | null | undefined): value is PanelPopoutSurface {
  return typeof value === 'string' && PANEL_POPOUT_SURFACE_SET.has(value)
}

export function getDetachableDef(surface: PanelPopoutSurface): DetachableDef {
  return DETACHABLE_REGISTRY[surface]
}

/**
 * Parses a legacy UI target hint of the form `kind:value`. This helper does not
 * authorize popout hydration; BrowserWindow renderers use
 * {@link parseCanonicalDetachTarget} on sender-bound self context instead.
 */
export function parseDetachTarget(raw: string | null | undefined): DetachTarget | null {
  if (!raw) return null
  const separatorIndex = raw.indexOf(':')
  if (separatorIndex <= 0) return null
  const kind = raw.slice(0, separatorIndex)
  const value = raw.slice(separatorIndex + 1)
  if (!value) return null
  if (kind === 'taskId') {
    const target = parseAiTaskPopoutTarget(raw)
    if (!target) return null
    return {
      kind,
      value: target.taskId,
      ...(target.taskStartedAt === null ? {} : { taskStartedAt: target.taskStartedAt })
    }
  }
  if (DETACH_TARGET_KIND_SET.has(kind)) {
    return { kind: kind as DetachTargetKind, value }
  }
  return null
}

export function detachTargetFromIdentity(targetIdentity: PopoutTarget): DetachTarget | null {
  switch (targetIdentity.kind) {
    case 'process': return { kind: 'pid', value: String(targetIdentity.pid), targetIdentity }
    case 'window': return { kind: 'hwnd', value: String(targetIdentity.hwnd), targetIdentity }
    case 'port': return { kind: 'port', value: String(targetIdentity.port), targetIdentity }
    case 'ai-task': return {
      kind: 'taskId',
      value: targetIdentity.taskId,
      taskStartedAt: targetIdentity.taskStartedAt,
      targetIdentity
    }
    case 'dashboard-widget': return { kind: 'widgetId', value: targetIdentity.instanceId, targetIdentity }
    case 'drawer': return { kind: 'contentId', value: targetIdentity.contentId, targetIdentity }
    case 'monitor-main':
    case 'monitor-tool':
    case 'singleton':
      return null
  }
}

export function parseCanonicalDetachTarget(
  raw: string | null | undefined,
  surface: PanelPopoutSurface
): DetachTarget | null {
  if (!raw) return null
  try {
    const parsed = popoutTargetSchema.safeParse(JSON.parse(raw))
    if (!parsed.success || !isPopoutTargetCompatible(surface, parsed.data)) return null
    return detachTargetFromIdentity(parsed.data)
  } catch {
    return null
  }
}

/** Serializes a {@link DetachTarget} into the legacy UI hint form. */
export function serializeDetachTarget(target: DetachTarget): string {
  if (target.kind === 'taskId' && target.taskStartedAt !== undefined) {
    return serializeAiTaskPopoutTarget(target.value, target.taskStartedAt)
  }
  return `${target.kind}:${target.value}`
}
