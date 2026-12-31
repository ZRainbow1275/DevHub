import type { DrawerSlot, DrawerState } from '@shared/schemas/r8-runtime'
import { DEFAULT_TRANSLATION_RESOURCE, type TranslationKey } from '../../i18n/keys'

// `floating` remains parseable only in the shared schema. Renderer state and
// presentation are limited to these four docked slots.
export const DRAWER_SLOTS = ['top', 'right', 'bottom', 'statusbar'] as const satisfies readonly DrawerSlot[]
export type ActiveDrawerSlot = (typeof DRAWER_SLOTS)[number]

export function isActiveDrawerSlot(value: unknown): value is ActiveDrawerSlot {
  return typeof value === 'string' && (DRAWER_SLOTS as readonly string[]).includes(value)
}

export const DRAWER_LIMITS: Record<DrawerSlot, { min: number; max: number; defaultSize: number; zIndex: number }> = {
  top: { min: 120, max: 320, defaultSize: 160, zIndex: 2000 },
  right: { min: 280, max: 800, defaultSize: 360, zIndex: 2010 },
  bottom: { min: 120, max: 600, defaultSize: 360, zIndex: 2020 },
  floating: { min: 240, max: 640, defaultSize: 320, zIndex: 4000 },
  statusbar: { min: 28, max: 96, defaultSize: 28, zIndex: 1500 }
}

export const BUILTIN_DRAWER_CONTENTS = {
  TOP_NOTIFICATIONS: 'notifications.top',
  TOP_VERSION_BANNER: 'system.version-banner',
  RIGHT_DETAIL_PORT: 'monitor.port-detail',
  RIGHT_DETAIL_PROCESS: 'monitor.process-detail',
  RIGHT_DETAIL_WINDOW: 'monitor.window-detail',
  RIGHT_DETAIL_SELECTION: 'monitor.detail-selection',
  RIGHT_AI_TASK_DETAIL: 'ai-task.detail',
  RIGHT_INJECT_WHITELIST: 'inject.whitelist',
  RIGHT_SETTINGS: 'settings',
  BOTTOM_TERMINAL: 'terminal',
  BOTTOM_OBSERVABILITY: 'observability',
  BOTTOM_LOGS: 'logs',
  POPOUT_MANAGER: 'popout.manager',
  STATUSBAR_AGGREGATE: 'statusbar.aggregate'
} as const

export type BuiltinDrawerContentId = typeof BUILTIN_DRAWER_CONTENTS[keyof typeof BUILTIN_DRAWER_CONTENTS]

export interface DrawerContentDefinition {
  id: BuiltinDrawerContentId
  title: string
  titleKey?: TranslationKey
  description: string
  descriptionKey?: TranslationKey
  defaultSlot: ActiveDrawerSlot
  allowedSlots: ActiveDrawerSlot[]
  scope: DrawerState['scope']
  initialSize: number
  minSize: number
  maxSize: number
  iconToken?: string
}

export const DRAWER_CONTENT_REGISTRY: DrawerContentDefinition[] = [
  {
    id: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS,
    title: '通知中心',
    titleKey: 'drawer.content.notifications.title',
    description: '实时通知、错误和桌面铃铛事件',
    descriptionKey: 'drawer.content.notifications.description',
    defaultSlot: 'top',
    allowedSlots: ['top'],
    scope: 'global',
    initialSize: 160,
    minSize: 120,
    maxSize: 320,
    iconToken: 'BellIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.TOP_VERSION_BANNER,
    title: '版本横幅',
    titleKey: 'drawer.content.versionBanner.title',
    description: '版本更新与发布提示',
    descriptionKey: 'drawer.content.versionBanner.description',
    defaultSlot: 'top',
    allowedSlots: ['top'],
    scope: 'global',
    initialSize: 160,
    minSize: 120,
    maxSize: 320
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT,
    title: '端口详情',
    titleKey: 'drawer.content.portDetail.title',
    description: '监听端口与进程关系详情',
    descriptionKey: 'drawer.content.portDetail.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'monitor',
    initialSize: 360,
    minSize: 280,
    maxSize: 800,
    iconToken: 'PortIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS,
    title: '进程详情',
    titleKey: 'drawer.content.processDetail.title',
    description: '系统进程详情面板',
    descriptionKey: 'drawer.content.processDetail.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'monitor',
    initialSize: 360,
    minSize: 280,
    maxSize: 800,
    iconToken: 'ProcessIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW,
    title: '窗口详情',
    titleKey: 'drawer.content.windowDetail.title',
    description: '窗口管理详情面板',
    descriptionKey: 'drawer.content.windowDetail.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'monitor',
    initialSize: 360,
    minSize: 280,
    maxSize: 800,
    iconToken: 'WindowIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION,
    title: DEFAULT_TRANSLATION_RESOURCE.monitor.aiTask.view.detail,
    titleKey: 'monitor.aiTask.view.detail',
    description: DEFAULT_TRANSLATION_RESOURCE.drawer.detail.noSelection,
    descriptionKey: 'drawer.detail.noSelection',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'monitor',
    initialSize: 360,
    minSize: 280,
    maxSize: 800
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_AI_TASK_DETAIL,
    title: 'AI 任务详情',
    titleKey: 'drawer.content.aiTaskDetail.title',
    description: 'AI 任务状态与回放入口',
    descriptionKey: 'drawer.content.aiTaskDetail.description',
    defaultSlot: 'right',
    allowedSlots: ['right', 'bottom'],
    scope: 'ai-task',
    initialSize: 360,
    minSize: 280,
    maxSize: 800,
    iconToken: 'AIIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_INJECT_WHITELIST,
    title: '注入白名单',
    titleKey: 'drawer.content.injectWhitelist.title',
    description: 'R8.C 注入目标授权、过期与删除管理',
    descriptionKey: 'drawer.content.injectWhitelist.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'global',
    initialSize: 420,
    minSize: 320,
    maxSize: 800,
    iconToken: 'TerminalIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.RIGHT_SETTINGS,
    title: '设置',
    titleKey: 'drawer.content.settings.title',
    description: '应用设置入口',
    descriptionKey: 'drawer.content.settings.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'global',
    initialSize: 360,
    minSize: 280,
    maxSize: 800
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL,
    title: 'Terminal',
    titleKey: 'drawer.content.output.title',
    description: 'Project shell and read-only task output',
    descriptionKey: 'drawer.content.output.description',
    defaultSlot: 'bottom',
    allowedSlots: ['bottom'],
    scope: 'project',
    initialSize: 360,
    minSize: 120,
    maxSize: 600,
    iconToken: 'TerminalIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.BOTTOM_OBSERVABILITY,
    title: '可观测面板',
    titleKey: 'drawer.content.observability.title',
    description: '运行时指标、IPC 与诊断快照',
    descriptionKey: 'drawer.content.observability.description',
    defaultSlot: 'bottom',
    allowedSlots: ['bottom'],
    scope: 'global',
    initialSize: 240,
    minSize: 120,
    maxSize: 600
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.BOTTOM_LOGS,
    title: '日志',
    titleKey: 'drawer.content.logs.title',
    description: '项目日志与系统事件',
    descriptionKey: 'drawer.content.logs.description',
    defaultSlot: 'bottom',
    allowedSlots: ['bottom'],
    scope: 'project',
    initialSize: 240,
    minSize: 120,
    maxSize: 600,
    iconToken: 'LogIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.POPOUT_MANAGER,
    title: '独立窗口管理',
    titleKey: 'drawer.content.popoutManager.title',
    description: '当前独立窗口状态',
    descriptionKey: 'drawer.content.popoutManager.description',
    defaultSlot: 'right',
    allowedSlots: ['right'],
    scope: 'global',
    initialSize: 320,
    minSize: 240,
    maxSize: 640,
    iconToken: 'WindowIcon'
  },
  {
    id: BUILTIN_DRAWER_CONTENTS.STATUSBAR_AGGREGATE,
    title: '状态栏聚合',
    titleKey: 'drawer.content.statusbarAggregate.title',
    description: 'R8 状态徽章与实时聚合值',
    descriptionKey: 'drawer.content.statusbarAggregate.description',
    defaultSlot: 'statusbar',
    allowedSlots: ['statusbar', 'top'],
    scope: 'global',
    initialSize: 28,
    minSize: 28,
    maxSize: 96
  }
]

export function getDrawerContentDefinition(contentId: string | null | undefined): DrawerContentDefinition | null {
  if (!contentId) return null
  return DRAWER_CONTENT_REGISTRY.find(definition => definition.id === contentId) ?? null
}

export function clampDrawerSize(slot: DrawerSlot, size: number): number {
  const limits = DRAWER_LIMITS[slot]
  return Math.max(limits.min, Math.min(limits.max, Math.round(size)))
}

export function getDrawerDefaultState(slot: DrawerSlot, now = Date.now()): DrawerState {
  const limits = DRAWER_LIMITS[slot]
  const content = DRAWER_CONTENT_REGISTRY.find(definition => definition.defaultSlot === slot)
  const defaultSize = clampDrawerSize(slot, content?.initialSize ?? limits.defaultSize)
  const base = {
    slot,
    open: false,
    pinned: false,
    contentId: content?.id ?? null,
    scope: content?.scope ?? 'global',
    size: defaultSize,
    zIndex: limits.zIndex,
    updatedAt: now
  }
  if (slot === 'right' || slot === 'floating') return { ...base, width: defaultSize }
  return { ...base, height: defaultSize }
}

export function createDefaultDrawerStateMap(now = Date.now()): Record<ActiveDrawerSlot, DrawerState> {
  return DRAWER_SLOTS.reduce<Record<ActiveDrawerSlot, DrawerState>>((states, slot) => {
    states[slot] = getDrawerDefaultState(slot, now)
    return states
  }, {} as Record<ActiveDrawerSlot, DrawerState>)
}

export function normalizeDrawerState(input: DrawerState): DrawerState {
  const content = getDrawerContentDefinition(input.contentId)
  const slotSize = clampDrawerSize(input.slot, input.size ?? input.width ?? input.height ?? DRAWER_LIMITS[input.slot].defaultSize)
  const nextSize = content
    ? Math.max(content.minSize, Math.min(content.maxSize, slotSize))
    : slotSize
  return {
    ...input,
    scope: input.scope ?? content?.scope ?? 'global',
    open: input.slot === 'floating' ? false : input.open,
    pinned: input.slot === 'floating' ? false : Boolean(input.pinned),
    size: nextSize,
    width: input.slot === 'right' || input.slot === 'floating' ? nextSize : undefined,
    height: input.slot === 'top' || input.slot === 'bottom' || input.slot === 'statusbar' ? nextSize : undefined,
    zIndex: input.zIndex ?? DRAWER_LIMITS[input.slot].zIndex
  }
}

export function drawerStatesToMap(states: DrawerState[], now = Date.now()): Record<ActiveDrawerSlot, DrawerState> {
  const defaults = createDefaultDrawerStateMap(now)
  for (const state of states) {
    if (!isActiveDrawerSlot(state.slot)) continue
    defaults[state.slot] = normalizeDrawerState({ ...defaults[state.slot], ...state })
  }
  return defaults
}

/** Drop the retired floating slot while preserving every docked drawer record. */
export function migrateLegacyDetailDrawerStates(states: DrawerState[]): DrawerState[] {
  return states.filter(state => isActiveDrawerSlot(state.slot)).map(normalizeDrawerState)
}

export function updateDrawerOpen(state: DrawerState, open: boolean, contentId = state.contentId): DrawerState {
  const content = getDrawerContentDefinition(contentId)
  return normalizeDrawerState({
    ...state,
    open,
    contentId,
    scope: content?.scope ?? state.scope,
    updatedAt: Date.now()
  })
}

export function updateDrawerSize(state: DrawerState, size: number): DrawerState {
  return normalizeDrawerState({
    ...state,
    size,
    updatedAt: Date.now()
  })
}

export type DrawerPresentation = {
  mode: 'docked' | 'overlay'
  size: number
  top?: number
  bottom?: number
  zIndex: number
  interactive: boolean
}

/** Presentation only: never write a viewport clamp back into requested size/pin. */
export function computeDrawerLayout(
  states: Record<ActiveDrawerSlot, DrawerState>,
  frame: { width: number; height: number },
  foregroundSlot: ActiveDrawerSlot | null
) {
  const width = Math.max(0, frame.width)
  const height = Math.max(0, frame.height)
  let verticalBudget = height - Math.min(360, height)
  const horizontalBudget = width - Math.min(640, width)
  const slots = {} as Record<ActiveDrawerSlot, DrawerPresentation>
  const verticalSlots = (['top', 'bottom', 'statusbar'] as const).slice().sort((a, b) =>
    Number(states[b].pinned) - Number(states[a].pinned)
    || Number(b === foregroundSlot) - Number(a === foregroundSlot)
    || states[b].updatedAt - states[a].updatedAt
  )
  for (const slot of [...verticalSlots, 'right'] as const) {
    const state = states[slot]
    const definition = getDrawerContentDefinition(state.contentId)
    const minimum = Math.max(DRAWER_LIMITS[slot].min, definition?.minSize ?? 0)
    const requested = clampDrawerSize(slot, state.size ?? state.width ?? state.height ?? DRAWER_LIMITS[slot].defaultSize)
    const budget = slot === 'right' ? horizontalBudget : verticalBudget
    const docked = state.open && budget >= minimum
    const size = state.open ? Math.min(requested, docked ? budget : slot === 'right' ? width : height) : 0
    slots[slot] = {
      mode: docked ? 'docked' : 'overlay',
      size,
      zIndex: state.zIndex ?? DRAWER_LIMITS[slot].zIndex,
      interactive: true
    }
    if (docked && slot !== 'right') verticalBudget -= size
  }
  const overlays = DRAWER_SLOTS.filter(slot => states[slot].open && slots[slot].mode === 'overlay')
  const foregroundOverlay = overlays.length > 0 && foregroundSlot && states[foregroundSlot].open
    ? foregroundSlot
    : overlays.sort((a, b) => states[b].updatedAt - states[a].updatedAt)[0] ?? null
  // A selected docked item must also be reachable when another overlay covers it.
  if (foregroundOverlay) {
    const state = states[foregroundOverlay]
    slots[foregroundOverlay].mode = 'overlay'
    slots[foregroundOverlay].size = Math.min(
      state.size ?? state.width ?? state.height ?? DRAWER_LIMITS[foregroundOverlay].defaultSize,
      foregroundOverlay === 'right' ? width : height
    )
  }
  const occupied = (slot: ActiveDrawerSlot) => slots[slot].mode === 'docked' ? slots[slot].size : 0
  const docked = { top: occupied('top'), right: occupied('right'), bottom: occupied('bottom') + occupied('statusbar') }
  if (slots.right.mode === 'docked') {
    slots.right.top = docked.top
    slots.right.bottom = docked.bottom
  }
  if (slots.bottom.mode === 'docked') slots.bottom.bottom = occupied('statusbar')
  for (const slot of DRAWER_SLOTS) {
    slots[slot].interactive = !foregroundOverlay || slot === foregroundOverlay
    if (slots[slot].mode === 'overlay') slots[slot].zIndex = slot === foregroundOverlay ? 2100 : 2030
  }
  return { slots, docked, foregroundOverlay }
}
