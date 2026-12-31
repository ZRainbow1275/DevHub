import { lazy, Suspense, useEffect, useRef, type ComponentType } from 'react'
import type { PopoutHandoffState } from '@shared/schemas/r8-runtime'
import {
  BUILTIN_DRAWER_CONTENTS,
  type ActiveDrawerSlot,
  type BuiltinDrawerContentId,
  getDrawerContentDefinition
} from './drawer-model'
import type { DrawerContentModuleProps } from './DrawerContentModules'
import { DetailSelectionEmpty } from './DetailDrawerFrame'
import { AlertIcon } from '../icons'
import { useStatusBarAggregate } from '../../hooks/useStatusBarAggregate'

interface DrawerContentRegistryProps {
  slot: ActiveDrawerSlot
  contentId: string | null
  handoffState?: PopoutHandoffState | null
  onReady?: () => void
}

type DrawerContentModule = typeof import('./DrawerContentModules')

function lazyDrawerContent(select: (module: DrawerContentModule) => ComponentType<DrawerContentModuleProps>) {
  return lazy(async () => {
    const module = await import('./DrawerContentModules')
    return { default: select(module) }
  })
}

const LazyRegistryCatalog = lazyDrawerContent(module => module.RegistryCatalogContent)
const LazyNotifications = lazyDrawerContent(module => module.NotificationsDrawerContent)
const LazyPopoutManager = lazyDrawerContent(module => module.PopoutManagerDrawerContent)
const LazyInjectWhitelist = lazyDrawerContent(module => module.InjectWhitelistDrawerContent)
const LazySettings = lazyDrawerContent(module => module.SettingsDrawerContent)
const LazyObservability = lazyDrawerContent(module => module.ObservabilityDrawerContent)
const LazyLogs = lazyDrawerContent(module => module.LogsDrawerContent)
const LazyTerminal = lazyDrawerContent(module => module.TerminalDrawerContent)
const LazyVersionBanner = lazyDrawerContent(module => module.VersionBannerDrawerContent)
const LazyPortDetail = lazyDrawerContent(module => module.PortDetailDrawerContent)
const LazyProcessDetail = lazy(() => import('./ProcessDetailDrawerContent').then(module => ({ default: module.ProcessDetailDrawerContent })))
const LazyWindowDetail = lazyDrawerContent(module => module.WindowDetailDrawerContent)
const LazyAITaskDetail = lazyDrawerContent(module => module.AITaskDetailDrawerContent)
const LazyRegisteredBoundary = lazyDrawerContent(module => module.RegisteredBoundaryDrawerContent)

function StatusAggregateContent() {
  const { aggregate, error } = useStatusBarAggregate()

  return (
    <div className="flex h-full flex-nowrap items-center gap-2 overflow-x-auto" data-r8b-drawer-lazy-content="statusbar.aggregate">
      {error && (
        <span className="inline-flex shrink-0 text-warning" title={error}>
          <AlertIcon size={14} />
        </span>
      )}
      {aggregate.badges.map(badge => (
        <span key={badge.id} className="inline-flex h-5 shrink-0 items-center whitespace-nowrap border-l-2 border-accent bg-surface-950 px-2 text-[10px] text-text-secondary radius-sm">
          <span className="uppercase tracking-wider text-text-muted">{badge.label}</span>
          <span className="ml-2 font-mono text-text-primary">{String(badge.value)}</span>
        </span>
      ))}
    </div>
  )
}

const LAZY_DRAWER_CONTENTS: Record<BuiltinDrawerContentId, ComponentType<DrawerContentModuleProps>> = {
  [BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS]: LazyNotifications,
  [BUILTIN_DRAWER_CONTENTS.TOP_VERSION_BANNER]: LazyVersionBanner,
  // Detail drawer IDs keep their original embedded Monitor views. They are
  // separate presentations of the same live stores, not navigation shortcuts.
  [BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT]: LazyPortDetail,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS]: LazyProcessDetail,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW]: LazyWindowDetail,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION]: () => <DetailSelectionEmpty />,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_AI_TASK_DETAIL]: LazyAITaskDetail,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_INJECT_WHITELIST]: LazyInjectWhitelist,
  [BUILTIN_DRAWER_CONTENTS.RIGHT_SETTINGS]: LazySettings,
  [BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL]: LazyTerminal,
  [BUILTIN_DRAWER_CONTENTS.BOTTOM_OBSERVABILITY]: LazyObservability,
  [BUILTIN_DRAWER_CONTENTS.BOTTOM_LOGS]: LazyLogs,
  [BUILTIN_DRAWER_CONTENTS.POPOUT_MANAGER]: LazyPopoutManager,
  [BUILTIN_DRAWER_CONTENTS.STATUSBAR_AGGREGATE]: StatusAggregateContent
}

function isBuiltinDrawerContentId(contentId: string): contentId is BuiltinDrawerContentId {
  return Object.values(BUILTIN_DRAWER_CONTENTS).includes(contentId as BuiltinDrawerContentId)
}

function DrawerContentLoading({ contentId }: { contentId: string | null }) {
  return (
    <div className="text-xs text-text-muted" data-testid="drawer-content-loading" data-r8b-drawer-loading-content={contentId ?? 'registry'}>
      正在加载 Drawer 内容。
    </div>
  )
}

function DrawerContentReady({ contentId, onReady }: { contentId: string | null; onReady?: () => void }) {
  const markerRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!onReady) return
    // Exact details acknowledge from their canonical hydrated body, never an empty frame.
    if (contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS || contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW) return
    if (contentId !== BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT) {
      onReady()
      return
    }
    const root = markerRef.current?.parentElement
    if (!root) return
    const ready = () => root.querySelector('[data-port-detail-basic-ready="true"]') !== null
    if (ready()) {
      onReady()
      return
    }
    const observer = new MutationObserver(() => {
      if (!ready()) return
      observer.disconnect()
      onReady()
    })
    observer.observe(root, { childList: true, subtree: true, attributes: true })
    return () => observer.disconnect()
  }, [contentId, onReady])
  return <span ref={markerRef} hidden data-r8b-drawer-ready-content={contentId ?? 'registry'} />
}

export function DrawerContentRegistry({ slot, contentId, handoffState, onReady }: DrawerContentRegistryProps) {
  const definition = getDrawerContentDefinition(contentId)
  const ContentComponent = !contentId
    ? LazyRegistryCatalog
    : isBuiltinDrawerContentId(contentId)
      ? LAZY_DRAWER_CONTENTS[contentId]
      : LazyRegisteredBoundary

  return (
    <Suspense fallback={<DrawerContentLoading contentId={contentId} />}>
      <ContentComponent slot={slot} contentId={contentId} definition={definition} handoffState={handoffState} onReady={onReady} />
      <DrawerContentReady contentId={contentId} onReady={onReady} />
    </Suspense>
  )
}
