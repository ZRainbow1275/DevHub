import { lazy, Suspense, useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createPortDetailTargetKey } from '@shared/schemas/r8-runtime'
import type {
  AppVersionInfo,
  BrowserPopout,
  CliOutputEvent,
  DrawerTerminalSelection,
  ManagedTerminalExitEvent,
  ManagedTerminalProfile,
  ManagedTerminalSession,
  ManagedTerminalShell,
  ObservabilityMetricSample,
  ObservabilitySnapshot,
  PopoutHandoffState
} from '@shared/schemas/r8-runtime'
import { AlertIcon, BellIcon, InfoIcon, LogIcon, MonitorIcon, PackageIcon, PopoutIcon, TerminalIcon, WindowIcon } from '../icons'
import {
  DRAWER_CONTENT_REGISTRY,
  getDrawerContentDefinition,
  type ActiveDrawerSlot,
  type DrawerContentDefinition
} from './drawer-model'
import { useDrawerStore } from '../../stores/drawerStore'
import { usePortStore } from '../../stores/portStore'
import { useWindowStore } from '../../stores/windowStore'
import { useProjectStore } from '../../stores/projectStore'
import { InjectWhitelistDrawer } from '../inject/InjectWhitelistDrawer'
import { SettingsDialog } from '../settings/SettingsDialog'
import { ObservabilityPanel } from '../../views/observability/ObservabilityPanel'
import { LogPanel } from '../log/LogPanel'
import { useT } from '../../hooks/useT'
import { Icon } from '../icon'
import type { ManagedTerminalPanelControls } from '../monitor/AITerminalPanel'
import { DetailDrawerFrame, DetailSelectionEmpty } from './DetailDrawerFrame'

const LazyAITerminalPanel = lazy(async () => {
  const module = await import('../monitor/AITerminalPanel')
  return { default: module.AITerminalPanel }
})

const PortView = lazy(() => import('../monitor/PortView').then(module => ({ default: module.PortView })))
const WindowView = lazy(() => import('../monitor/WindowView').then(module => ({ default: module.WindowView })))
const AITaskView = lazy(() => import('../monitor/AITaskView').then(module => ({ default: module.AITaskView })))

export interface DrawerContentModuleProps {
  slot: ActiveDrawerSlot
  contentId: string | null
  definition: DrawerContentDefinition | null
  handoffState?: PopoutHandoffState | null
  onReady?: () => void
}

interface NotificationLike {
  id: string
  level: string
  source: string
  title: string
  body: string
}

function normalizeNotification(value: unknown): NotificationLike | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.title !== 'string') return null
  return {
    id: record.id,
    level: typeof record.level === 'string' ? record.level : 'INFO',
    source: typeof record.source === 'string' ? record.source : 'system',
    title: record.title,
    body: typeof record.body === 'string' ? record.body : ''
  }
}

export function RegistryCatalogContent() {
  const { t } = useT()
  return (
    <div className="space-y-3" data-r8b-drawer-lazy-content="registry">
      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary">
        <InfoIcon size={15} className="shrink-0 text-accent" />
        <span className="truncate">{t('drawer.registry.title')}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {DRAWER_CONTENT_REGISTRY.map(definition => (
          <article key={definition.id} className="border-l-2 border-surface-600 bg-surface-950 p-3 radius-sm">
            <div className="text-[10px] uppercase tracking-wider text-text-muted">{definition.defaultSlot}</div>
            <h3 className="text-sm font-bold text-text-primary">
              {definition.titleKey ? t(definition.titleKey) : definition.title}
            </h3>
            <p className="mt-1 text-xs leading-5 text-text-secondary">
              {definition.descriptionKey ? t(definition.descriptionKey) : definition.description}
            </p>
          </article>
        ))}
      </div>
    </div>
  )
}

export function NotificationsDrawerContent() {
  const { t } = useT()
  const [items, setItems] = useState<NotificationLike[]>([])
  const [error, setError] = useState<string | null>(null)

  useNotificationsEffect(setItems, setError)

  if (error) {
    return (
      <div className="flex min-w-0 items-start gap-2 py-1 text-xs text-text-muted" data-r8b-drawer-lazy-content="notifications.top">
        <AlertIcon size={20} className="shrink-0 text-text-muted opacity-60" />
        <span className="min-w-0 break-words leading-5">{error}</span>
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className="flex min-w-0 items-start gap-2 py-1" data-r8b-drawer-lazy-content="notifications.top">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center bg-surface-800 radius-sm">
          <BellIcon size={20} className="text-text-muted" />
        </div>
        <div className="min-w-0 break-words">
          <div className="text-sm font-semibold leading-5 text-text-primary">{t('drawer.notifications.emptyTitle')}</div>
          <p className="mt-0.5 text-xs leading-4 text-text-muted">{t('drawer.notifications.emptyDescription')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="grid gap-2" data-r8b-drawer-lazy-content="notifications.top">
      {items.map(item => (
        <article key={item.id} className="border-l-2 border-accent/70 bg-surface-950 p-3 radius-sm">
          <div className="flex min-w-0 items-center gap-2 text-[10px] uppercase tracking-wider text-text-muted">
            <BellIcon size={16} className="shrink-0 text-accent" />
            <span className="truncate">{item.level}</span>
            <span className="truncate">{item.source}</span>
          </div>
          <h3 className="mt-1 text-sm font-semibold text-text-primary">{item.title}</h3>
          {item.body && <p className="mt-1 text-xs leading-5 text-text-secondary">{item.body}</p>}
        </article>
      ))}
    </div>
  )
}

// A single row model lists real BrowserWindow panel/detail/widget popouts with
// consistent focus / recall / close actions.
type UnifiedPopoutKind = 'browser-window'

interface UnifiedPopoutRow {
  key: string
  /** Stable suffix for action test ids (windowId for browser/morph, card id for cards). */
  testIdSuffix: string
  kind: UnifiedPopoutKind
  kindLabel: string
  title: string
  detail: string
  status: string
  /** Bring the popout to front. */
  onFocus?: () => void
  /** Recall the popout back into a drawer (BrowserWindow / morph records). */
  onRecall?: () => void
  /** Close / dismiss the popout. */
  onClose?: () => void
  busy: boolean
}

const UNIFIED_POPOUT_KIND_KEYS = {
  'browser-window': 'drawer.popoutManager.kind.browserWindow'
} as const

const POPOUT_STATE_KEYS: Record<string, 'drawer.popoutManager.state.connecting' | 'drawer.popoutManager.state.connected' | 'drawer.popoutManager.state.closed' | 'drawer.popoutManager.state.error'> = {
  connecting: 'drawer.popoutManager.state.connecting',
  connected: 'drawer.popoutManager.state.connected',
  closed: 'drawer.popoutManager.state.closed',
  error: 'drawer.popoutManager.state.error'
}

export function PopoutManagerDrawerContent() {
  const { t } = useT()
  const [popouts, setPopouts] = useState<BrowserPopout[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const morphFromPopout = useDrawerStore(store => store.morphFromPopout)

  useBrowserPopoutsEffect(setPopouts, setError)

  const refreshBrowserPopouts = async () => {
    const next = await window.devhub?.r8?.popout?.list?.()
    setPopouts(next ?? [])
  }

  // Focus the exact live BrowserWindow by its owned windowId. This does not
  // re-resolve or rebind an entity, so unresolved legacy records can still be
  // brought forward safely while recall-to-main remains strict-target-only.
  const focusBrowserPopout = async (popout: BrowserPopout) => {
    const controlWindow = window.devhub?.r8?.popout?.controlWindow
    setBusyId(popout.windowId)
    setError(null)
    try {
      if (!controlWindow) throw new Error('E_UNAVAILABLE:popout window control')
      await controlWindow(popout.windowId, 'focus')
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(t('drawer.popoutManager.focusFailed').replace('{{id}}', popout.windowId).replace('{{message}}', message))
    } finally {
      setBusyId(null)
    }
  }

  const recallBrowserPopout = async (popout: BrowserPopout) => {
    const slot = drawerSlotForPopout(popout)
    setBusyId(popout.windowId)
    setError(null)
    try {
      const result = await morphFromPopout(popout.windowId, slot)
      if (!result) {
        setError(t('drawer.popoutManager.recallFailed').replace('{{id}}', popout.windowId))
        return
      }
      await refreshBrowserPopouts()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyId(null)
    }
  }

  const closeBrowserPopout = async (popout: BrowserPopout) => {
    setBusyId(popout.windowId)
    setError(null)
    try {
      await window.devhub?.r8?.popout?.close?.(popout.windowId)
      await refreshBrowserPopouts()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyId(null)
    }
  }

  const rows: UnifiedPopoutRow[] = [
    ...popouts.filter(isActivePopout).map<UnifiedPopoutRow>(popout => {
      const hasResolvedTarget = Boolean(popout.target && popout.targetState === 'resolved')
      const canFocus = popout.bridgeState === 'connected'
      return {
        key: `popout:${popout.windowId}`,
        testIdSuffix: popout.windowId,
        kind: 'browser-window',
        kindLabel: t(UNIFIED_POPOUT_KIND_KEYS['browser-window']),
        title: popout.title,
        detail: `${popout.surface} / ${String(popout.targetId)}`,
        status: t(POPOUT_STATE_KEYS[popout.bridgeState] ?? 'drawer.popoutManager.state.unknown'),
        onFocus: canFocus ? () => { void focusBrowserPopout(popout) } : undefined,
        onRecall: hasResolvedTarget ? () => { void recallBrowserPopout(popout) } : undefined,
        onClose: () => { void closeBrowserPopout(popout) },
        busy: busyId === popout.windowId
      }
    })
  ]

  if (rows.length === 0) {
    if (error) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-muted" data-r8b-drawer-lazy-content="popout.manager">
          <AlertIcon size={20} className="text-text-muted opacity-60" />
          <span>{error}</span>
        </div>
      )
    }
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-muted" data-r8b-drawer-lazy-content="popout.manager">
        <PopoutIcon size={20} className="text-text-muted opacity-60" />
        <span>{t('drawer.popoutManager.empty')}</span>
      </div>
    )
  }

  return (
    <div className="grid gap-2" data-r8b-drawer-lazy-content="popout.manager">
      {error ? (
        <div className="border-l-2 border-warning bg-warning/10 px-3 py-2 text-xs text-warning" role="status">
          {error}
        </div>
      ) : null}
      {rows.map(row => (
        <article key={row.key} className="border-l-2 border-surface-600 bg-surface-950 p-3 radius-sm" data-r8c-popout-kind={row.kind}>
          <div className="flex min-w-0 items-center gap-2 text-[10px] uppercase tracking-wider text-text-muted">
            <WindowIcon size={12} className="shrink-0 text-accent" />
            <span className="truncate">{row.kindLabel}</span>
            <span className="truncate">{row.status}</span>
          </div>
          <h3 className="mt-1 text-sm font-semibold text-text-primary">{row.title}</h3>
          <p className="mt-1 break-all text-xs text-text-secondary">{row.detail}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {row.onFocus ? (
              <button
                type="button"
                className="whitespace-nowrap rounded border border-surface-600 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-text-secondary hover:border-accent hover:text-accent disabled:opacity-60"
                data-testid={`popout-focus-${row.testIdSuffix}`}
                disabled={row.busy}
                onClick={row.onFocus}
              >
                {t('drawer.popoutManager.action.focus')}
              </button>
            ) : null}
            {row.onRecall ? (
              <button
                type="button"
                className="whitespace-nowrap rounded border border-surface-600 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-text-secondary hover:border-accent hover:text-accent disabled:opacity-60"
                data-testid={`popout-return-drawer-${row.testIdSuffix}`}
                disabled={row.busy}
                onClick={row.onRecall}
              >
                {t('drawer.popoutManager.action.recall')}
              </button>
            ) : null}
            {row.onClose ? (
              <button
                type="button"
                className="whitespace-nowrap rounded border border-surface-600 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-text-secondary hover:border-warning hover:text-warning disabled:opacity-60"
                data-testid={`popout-close-${row.testIdSuffix}`}
                disabled={row.busy}
                onClick={row.onClose}
              >
                {t('drawer.popoutManager.action.close')}
              </button>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  )
}

export function InjectWhitelistDrawerContent() {
  return <InjectWhitelistDrawer />
}

export function PortDetailDrawerContent({ handoffState }: Pick<DrawerContentModuleProps, 'handoffState'> = {}) {
  const selectedPortTarget = usePortStore(state => state.selectedPortTarget)
  const selectedPortHint = usePortStore(state => state.selectedPortHint)
  const selectionRevision = usePortStore(state => state.selectionRevision)
  const portDetailTarget = handoffState?.kind === 'drawer'
    ? handoffState.portDetailTarget
    : undefined
  const portSelectionRevision = handoffState?.kind === 'drawer'
    ? handoffState.portSelectionRevision
    : undefined
  const acceptedPortDetailTarget = portDetailTarget && selectedPortTarget
    && selectionRevision === portSelectionRevision
    && createPortDetailTargetKey(selectedPortTarget) === createPortDetailTargetKey(portDetailTarget)
    ? portDetailTarget
    : undefined

  useEffect(() => {
    if (portDetailTarget && portSelectionRevision !== undefined) {
      usePortStore.getState().applySelectionSnapshot(portDetailTarget, portSelectionRevision)
    }
  }, [portDetailTarget, portSelectionRevision])

  // A pending tuple belongs to this open drawer, not to a later visit or a newer selection.
  useEffect(() => {
    if (!selectedPortHint) return
    return () => {
      const { right } = useDrawerStore.getState().states
      if (right.open && right.contentId === 'monitor.port-detail') return
      const current = usePortStore.getState()
      if (current.selectedPortHint === selectedPortHint) current.selectPortHint(null)
    }
  }, [selectedPortHint])

  return (
    <DetailDrawerFrame contentId="monitor.port-detail">
      {selectedPortTarget || selectedPortHint ? <PortView
        detailOnly
        initialTarget={acceptedPortDetailTarget
          ? {
              kind: 'port',
              value: String(acceptedPortDetailTarget.port),
              targetIdentity: acceptedPortDetailTarget
            }
          : undefined}
      /> : <DetailSelectionEmpty />}
    </DetailDrawerFrame>
  )
}

export function WindowDetailDrawerContent({ handoffState, onReady }: Pick<DrawerContentModuleProps, 'handoffState' | 'onReady'> = {}) {
  const selection = useWindowStore(state => state.selectedWindowSnapshot)
  const selectedTarget = useWindowStore(state => state.selectedWindowTarget)
  const selectionRevision = useWindowStore(state => state.selectionRevision)
  const handedSelection = handoffState?.kind === 'drawer' && handoffState.detailSelection?.target.kind === 'window'
    ? handoffState.detailSelection : undefined
  const handedTarget = handedSelection?.target.kind === 'window' ? handedSelection.target : undefined
  useEffect(() => {
    if (handedSelection?.target.kind === 'window') useWindowStore.getState().applySelectionSnapshot(handedSelection.target, handedSelection.selectionRevision)
  }, [handedSelection])
  const accepted = handedTarget && selectionRevision === handedSelection?.selectionRevision
    && JSON.stringify(selectedTarget) === JSON.stringify(handedTarget)
  const contentReady = useCallback(() => { if (!handedSelection || accepted) onReady?.() }, [accepted, handedSelection, onReady])
  return <DetailDrawerFrame contentId="monitor.window-detail">{selection || accepted ? <WindowView
    detailOnly
    initialTarget={accepted ? { kind: 'hwnd', value: String(handedTarget.hwnd), targetIdentity: handedTarget } : undefined}
    onContentReady={contentReady}
  /> : <DetailSelectionEmpty />}</DetailDrawerFrame>
}

export function AITaskDetailDrawerContent() {
  return <DetailDrawerFrame contentId="ai-task.detail"><AITaskView /></DetailDrawerFrame>
}

// Embeds the real SettingsDialog (non-modal variant) so the right drawer and the
// status-bar "theme" tile both open the live 7-palette switcher. Closing simply
// closes the host drawer slot.
export function SettingsDrawerContent({ slot }: DrawerContentModuleProps) {
  const setOpen = useDrawerStore(store => store.setOpen)
  const closeDrawer = useCallback(() => {
    void setOpen(slot, false)
  }, [setOpen, slot])

  return (
    <div className="h-full" data-r8b-drawer-lazy-content="settings">
      <SettingsDialog embedded isOpen onClose={closeDrawer} />
    </div>
  )
}

// Embeds the lean inner ObservabilityPanel. It owns an independent obs snapshot +
// subscription (preload allows up to 3 local subscribers; App's DevObservability
// panel is the only other one) and tears the subscription down on unmount.
export function ObservabilityDrawerContent() {
  const { t } = useT()
  const [snapshot, setSnapshot] = useState<ObservabilitySnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    const obs = window.devhub?.r8?.obs
    if (!obs?.getSnapshot) {
      setError(t('drawer.observability.unavailable'))
      return
    }

    void obs.getSnapshot()
      .then(next => {
        if (!disposed) {
          setSnapshot(next)
          setError(null)
        }
      })
      .catch(reason => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
      })

    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = obs.subscribe?.((samples: ObservabilityMetricSample[]) => {
        if (disposed || samples.length === 0) return
        // Refresh the snapshot so charts reflect newly streamed samples.
        void obs.getSnapshot?.()
          .then(next => { if (!disposed) setSnapshot(next) })
          .catch(() => undefined)
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }

    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [t])

  const exportObservation = useCallback((format: 'json' | 'csv') => {
    void window.devhub?.r8?.obs?.exportSnapshot?.({ format }).catch(() => undefined)
  }, [])

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-muted" data-r8b-drawer-lazy-content="observability">
        <MonitorIcon size={20} className="text-text-muted opacity-60" />
        <span>{error}</span>
      </div>
    )
  }

  return (
    <div data-r8b-drawer-lazy-content="observability">
      <ObservabilityPanel
        snapshot={snapshot}
        subscribe={() => () => undefined}
        onExportCsv={() => exportObservation('csv')}
        onExportJson={() => exportObservation('json')}
      />
    </div>
  )
}

// Project logs keyed off the globally selected project (App's projectStore).
export function LogsDrawerContent() {
  const { t } = useT()
  const selectedProjectId = useProjectStore(state => state.selectedProjectId)
  const projects = useProjectStore(state => state.projects)
  const project = projects.find(item => item.id === selectedProjectId)

  if (!selectedProjectId) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-text-muted" data-r8b-drawer-lazy-content="logs">
        <LogIcon size={20} className="text-text-muted opacity-60" />
        <span>{t('drawer.logs.selectProject')}</span>
      </div>
    )
  }

  return (
    <div className="h-full min-h-[12rem]" data-r8b-drawer-lazy-content="logs">
      <LogPanel projectId={selectedProjectId} projectName={project?.name ?? selectedProjectId} />
    </div>
  )
}

type ManagedShellDrawerSelection = Extract<DrawerTerminalSelection, { kind: 'managed-shell' }>

const TERMINAL_SHELLS: readonly ManagedTerminalShell[] = ['default', 'pwsh', 'powershell', 'cmd', 'bash']

function isManagedShellDrawerSelection(
  selection: DrawerTerminalSelection | undefined
): selection is ManagedShellDrawerSelection {
  return Boolean(selection && 'kind' in selection && selection.kind === 'managed-shell')
}

function isGenericShellSession(session: ManagedTerminalSession): boolean {
  return session.launchMode === 'shell' && session.toolType === null && session.ownerTaskId === null
}

function TaskOutputDrawerView() {
  const { t } = useT()
  const [events, setEvents] = useState<CliOutputEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const api = window.devhub?.r8?.cli
    if (!api?.getProgress || !api.onEvent) {
      setLoading(false)
      setError(t('drawer.output.taskOutput.unavailable'))
      return
    }
    let disposed = false
    let hydrated = false
    let running = false
    let dirty = false
    let retryAttempts = 0
    let lastStartedAt = 0
    let reconcileTimer: ReturnType<typeof setTimeout> | null = null
    let liveDuringRead: CliOutputEvent[] = []
    const mergeLive = (history: CliOutputEvent[], live: CliOutputEvent[]) => {
      const remaining = new Map<string, number>()
      for (const event of history) {
        const key = JSON.stringify(event)
        remaining.set(key, (remaining.get(key) ?? 0) + 1)
      }
      return [...history, ...live.filter(event => {
        const key = JSON.stringify(event)
        const count = remaining.get(key) ?? 0
        if (count === 0) return true
        remaining.set(key, count - 1)
        return false
      })].slice(-200)
    }
    const scheduleReconcile = (minimumDelayMs = 0) => {
      dirty = true
      if (running || reconcileTimer !== null) return
      const delay = Math.max(minimumDelayMs, 0, 1_100 - (Date.now() - lastStartedAt))
      reconcileTimer = setTimeout(() => {
        reconcileTimer = null
        void reconcile()
      }, delay)
    }
    const reconcile = async () => {
      if (disposed || running) return
      running = true
      dirty = false
      lastStartedAt = Date.now()
      liveDuringRead = []
      try {
        const result = await api.getProgress({ limit: 200 })
        if (disposed) return
        setEvents(mergeLive(result.events, liveDuringRead))
        setError(null)
        retryAttempts = 0
      } catch (reason) {
        if (disposed) return
        if (!hydrated && liveDuringRead.length > 0) setEvents(liveDuringRead.slice(-200))
        if (!hydrated && liveDuringRead.length === 0) {
          setError(reason instanceof Error ? reason.message : String(reason))
        }
        if (retryAttempts < 3) {
          retryAttempts += 1
          dirty = true
        }
      } finally {
        if (!disposed) {
          hydrated = true
          running = false
          setLoading(false)
          if (dirty) scheduleReconcile(retryAttempts > 0 ? Math.min(1_100 * (2 ** retryAttempts), 8_800) : 0)
        }
      }
    }
    // Subscribe before the initial authoritative read so events emitted during
    // hydration cannot leave the read-only history stale.
    const unsubscribe = api.onEvent(event => {
      if (disposed) return
      liveDuringRead.push(event)
      if (hydrated) setEvents(current => [...current, event].slice(-200))
      setError(null)
      scheduleReconcile()
    })
    void reconcile()
    return () => {
      disposed = true
      if (reconcileTimer !== null) clearTimeout(reconcileTimer)
      unsubscribe()
    }
  }, [t])

  useEffect(() => {
    if (containerRef.current) containerRef.current.scrollTop = containerRef.current.scrollHeight
  }, [events])

  return (
    <div
      aria-label={t('drawer.output.taskOutput.title')}
      className="flex min-h-0 flex-1 flex-col content-switch-enter"
      data-testid="drawer-task-output"
    >
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-xs text-text-muted" role="status">
          {t('common.loading')}
        </div>
      ) : error ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-warning" role="status">
          {error}
        </div>
      ) : events.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-text-muted">
          {t('drawer.output.taskOutput.empty')}
        </div>
      ) : (
        <div ref={containerRef} className="min-h-0 flex-1 overflow-auto bg-surface-950 p-3 font-mono text-[11px]" role="log">
          {events.map((event, index) => (
            <div
              className={`grid grid-cols-[auto_auto_1fr] gap-2 border-b border-surface-800 py-1 ${event.stream === 'stderr' ? 'text-error' : 'text-text-secondary'}`}
              key={`${event.observedAt}:${event.instanceId ?? ''}:${index}`}
            >
              <span className="text-text-muted">{new Date(event.observedAt).toLocaleTimeString()}</span>
              <span className={`uppercase ${event.stream === 'stderr' ? 'text-error' : 'text-accent'}`}>{event.tool}/{event.stream}</span>
              <span className="min-w-0 whitespace-pre-wrap break-words">{event.line}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// The bottom drawer is a project shell selector around the canonical managed
// PTY panel. It lists only ownerless shell sessions; task output stays a
// separate read-only view and is never presented as a terminal.
export function TerminalDrawerContent({ handoffState }: DrawerContentModuleProps) {
  const { t } = useT()
  const selectedProjectId = useProjectStore(state => state.selectedProjectId)
  const projects = useProjectStore(state => state.projects)
  const project = projects.find(item => item.id === selectedProjectId) ?? null
  const terminalView = useDrawerStore(store => store.terminalView)
  const terminalSessionId = useDrawerStore(store => store.terminalSessionId)
  const terminalCwd = useDrawerStore(store => store.terminalCwd)
  const terminalCwdSource = useDrawerStore(store => store.terminalCwdSource)
  const terminalShell = useDrawerStore(store => store.terminalShell)
  const terminalMorphPending = useDrawerStore(store => store.terminalMorphPending)
  const setTerminalView = useDrawerStore(store => store.setTerminalView)
  const setTerminalSessionId = useDrawerStore(store => store.setTerminalSessionId)
  const setTerminalCwd = useDrawerStore(store => store.setTerminalCwd)
  const setTerminalShell = useDrawerStore(store => store.setTerminalShell)
  const [sessions, setSessions] = useState<ManagedTerminalSession[]>([])
  const [profiles, setProfiles] = useState<ManagedTerminalProfile[]>([])
  const [loadingSessions, setLoadingSessions] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const skipNextPopoutSync = useRef(false)
  const appliedHandoffSelection = useRef(false)
  const mountedRef = useRef(true)
  const sessionListRevisionRef = useRef(0)
  const terminalControlsRef = useRef<ManagedTerminalPanelControls | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      sessionListRevisionRef.current += 1
    }
  }, [])

  const handedOffSelection = handoffState?.kind === 'drawer'
    ? handoffState.terminalSelection
    : undefined

  useEffect(() => {
    if (!isManagedShellDrawerSelection(handedOffSelection) || appliedHandoffSelection.current) return
    appliedHandoffSelection.current = true
    skipNextPopoutSync.current = true
    useDrawerStore.setState({
      terminalView: handedOffSelection.view,
      terminalSessionId: handedOffSelection.managedSessionId,
      terminalCwd: handedOffSelection.cwd,
      terminalCwdSource: handedOffSelection.cwdSource,
      terminalShell: handedOffSelection.shell
    })
  }, [handedOffSelection])

  useEffect(() => {
    if (isManagedShellDrawerSelection(handedOffSelection) || terminalCwdSource !== 'project') return
    setTerminalCwd(project?.path ?? null, 'project')
  }, [handedOffSelection, project?.path, setTerminalCwd, terminalCwdSource])

  const refreshSessions = useCallback(async () => {
    const api = window.devhub?.r8?.terminal?.managed
    if (!api?.list) {
      setLoadingSessions(false)
      setError(t('drawer.output.unavailable'))
      return
    }
    const revision = ++sessionListRevisionRef.current
    setLoadingSessions(true)
    try {
      const capabilitiesPromise = api.capabilities
        ? api.capabilities().catch(() => null)
        : Promise.resolve(null)
      const [result, capabilities] = await Promise.all([api.list(), capabilitiesPromise])
      if (!mountedRef.current || revision !== sessionListRevisionRef.current) return
      const nextSessions = result.sessions.filter(isGenericShellSession)
      setSessions(nextSessions)
      setProfiles(capabilities?.profiles ?? [])
      const currentSessionId = useDrawerStore.getState().terminalSessionId
      if (currentSessionId && !nextSessions.some(session => session.id === currentSessionId)) {
        setTerminalSessionId(null)
      }
      setError(null)
    } catch (reason) {
      if (mountedRef.current && revision === sessionListRevisionRef.current) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
    } finally {
      if (mountedRef.current && revision === sessionListRevisionRef.current) setLoadingSessions(false)
    }
  }, [setTerminalSessionId, t])

  useEffect(() => {
    void refreshSessions()
  }, [refreshSessions])

  useEffect(() => {
    const onExit = window.devhub?.r8?.terminal?.managed?.onExit
    if (!onExit) return
    return onExit((event: ManagedTerminalExitEvent) => {
      setSessions(current => current.map(session => session.id === event.sessionId
        ? {
            ...session,
            status: 'exited',
            exitedAt: event.exitedAt,
            exitCode: event.exitCode,
            signal: event.signal
          }
        : session))
    })
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const popoutId = params.get('r8PanelPopout') === 'drawer' ? params.get('r8Popout') : null
    const bridgeMessage = window.devhub?.r8?.popout?.bridgeMessage
    if (!popoutId || !bridgeMessage) return
    if (skipNextPopoutSync.current) {
      skipNextPopoutSync.current = false
      return
    }
    void bridgeMessage({
      windowId: popoutId,
      type: 'drawer-terminal-selection',
      terminalSelection: {
        kind: 'managed-shell',
        managedSessionId: terminalSessionId,
        cwd: terminalCwd,
        cwdSource: terminalCwdSource,
        shell: terminalShell,
        view: terminalView
      }
    }).catch(reason => console.error('[drawer] terminal selection handoff failed', reason))
  }, [terminalCwd, terminalCwdSource, terminalSessionId, terminalShell, terminalView])

  const chooseDirectory = useCallback(async (): Promise<string | null> => {
    const openDirectory = window.devhub?.dialog?.openDirectory
    if (!openDirectory) {
      setError(t('drawer.output.directoryUnavailable'))
      return null
    }
    try {
      const selected = await openDirectory()
      if (selected) setTerminalCwd(selected)
      return selected ?? null
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return null
    }
  }, [setTerminalCwd, t])

  const createTerminal = useCallback(async (shell: ManagedTerminalShell = terminalShell) => {
    const api = window.devhub?.r8?.terminal?.managed
    if (!api?.create || creating || terminalMorphPending) return
    setCreating(true)
    setError(null)
    try {
      const cwd = terminalCwd ?? await chooseDirectory()
      if (!cwd || !mountedRef.current || useDrawerStore.getState().terminalMorphPending) return
      const cwdSource = terminalCwd ? terminalCwdSource : 'explicit'
      sessionListRevisionRef.current += 1
      setLoadingSessions(false)
      const result = await api.create({
        cwd,
        shell,
        cols: 100,
        rows: 30,
        confirmedBy: 'terminal-drawer-create'
      })
      if (!mountedRef.current) return
      if (!result.ok || !result.session) {
        setError(result.error ?? t('drawer.output.createFailed'))
        return
      }
      if (!isGenericShellSession(result.session)) {
        setError(t('drawer.output.invalidSession'))
        return
      }
      setSessions(current => [result.session!, ...current.filter(session => session.id !== result.session!.id)])
      setTerminalSessionId(result.session.id)
      setTerminalCwd(result.session.cwd, cwdSource)
      setTerminalShell(result.session.shell)
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (mountedRef.current) setCreating(false)
    }
  }, [chooseDirectory, creating, setTerminalCwd, setTerminalSessionId, setTerminalShell, t, terminalCwd, terminalCwdSource, terminalMorphPending, terminalShell])

  const selectSession = useCallback((sessionId: string) => {
    const session = sessions.find(candidate => candidate.id === sessionId)
    setTerminalSessionId(session?.id ?? null)
    if (session) {
      const projectCwd = project?.path
      const cwdSource = projectCwd && session.cwd.toLocaleLowerCase() === projectCwd.toLocaleLowerCase()
        ? 'project'
        : 'explicit'
      setTerminalCwd(session.cwd, cwdSource)
      setTerminalShell(session.shell)
    } else {
      setTerminalCwd(project?.path ?? null, 'project')
    }
  }, [project?.path, sessions, setTerminalCwd, setTerminalSessionId, setTerminalShell])

  const closeSelectedTerminal = useCallback(async () => {
    const session = sessions.find(candidate => candidate.id === useDrawerStore.getState().terminalSessionId)
    const close = window.devhub?.r8?.terminal?.managed?.close
    if (!session || session.status !== 'running' || !close || terminalMorphPending) return
    setError(null)
    try {
      const result = await close({
        sessionId: session.id,
        confirmedBy: 'terminal-drawer-stop'
      })
      if (!result.ok) {
        setError(result.error ?? t('drawer.output.panel.stopFailed'))
        return
      }
      await refreshSessions()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [refreshSessions, sessions, t, terminalMorphPending])

  const selectedSession = sessions.find(session => session.id === terminalSessionId) ?? null
  const selectedProfile = profiles.find(profile => profile.shell === terminalShell) ?? null

  return (
    <div aria-busy={terminalMorphPending} className="terminal-drawer-container flex h-full min-h-0 flex-col overflow-hidden" data-r8b-drawer-lazy-content="terminal">
      <div
        className="relative flex h-9 min-w-0 shrink-0 items-center gap-1 overflow-visible border-b border-surface-700 bg-surface-900 px-2"
        data-testid="drawer-terminal-toolbar"
      >
        <TerminalIcon size={15} className="shrink-0 text-accent" />
        <button
          type="button"
          className={`h-7 px-2 text-[11px] font-semibold content-tab-transition ${terminalView === 'terminal' ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary'}`}
          data-testid="drawer-terminal-tab"
          aria-pressed={terminalView === 'terminal'}
          disabled={terminalMorphPending}
          onClick={() => setTerminalView('terminal')}
        >
          {t('drawer.output.tabs.terminal')}
        </button>
        <button
          type="button"
          className={`h-7 px-2 text-[11px] font-semibold content-tab-transition ${terminalView === 'task-output' ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary'}`}
          data-testid="drawer-task-output-tab"
          aria-pressed={terminalView === 'task-output'}
          disabled={terminalMorphPending}
          onClick={() => setTerminalView('task-output')}
        >
          {t('drawer.output.tabs.taskOutput')}
        </button>
        {terminalView === 'task-output' ? (
          <span className="ml-auto text-[10px] uppercase tracking-wider text-text-muted">
            {t('drawer.output.taskOutput.readOnly')}
          </span>
        ) : (
          <>
            <div
              aria-label={t('drawer.output.sessions')}
              className="flex min-w-0 flex-1 items-center gap-px overflow-x-auto"
              role="tablist"
            >
              {sessions.map(session => (
                <button
                  aria-selected={session.id === selectedSession?.id}
                  className={`h-7 max-w-40 shrink-0 truncate border-l-2 px-2 text-[11px] ${
                    session.id === selectedSession?.id
                      ? 'border-accent bg-surface-950 text-text-primary'
                      : 'border-transparent text-text-muted hover:bg-surface-800 hover:text-text-primary'
                  }`}
                  data-testid={`drawer-terminal-session-tab-${session.id}`}
                  disabled={loadingSessions || terminalMorphPending}
                  key={session.id}
                  onClick={() => selectSession(session.id)}
                  role="tab"
                  title={`${session.title} · PID ${session.pid} · ${t('drawer.output.managedBackend', 'ConPTY / node-pty')} · ${session.displayLabel ?? session.shell} · ${session.status} · ${session.cwd}`}
                  type="button"
                >
                  {session.title}
                </button>
              ))}
            </div>
            <div className="flex shrink-0 items-center">
              <button
                aria-label={t('drawer.output.create')}
                className="btn-icon h-7 w-7 shrink-0"
                data-testid="drawer-terminal-create"
                disabled={!selectedProfile?.available || creating || loadingSessions || terminalMorphPending}
                onClick={() => { void createTerminal() }}
                title={selectedProfile?.available
                  ? `${t('drawer.output.create')} · ${selectedProfile.displayLabel}`
                  : (selectedProfile?.reason ?? t('drawer.output.unavailable'))}
                type="button"
              >
                <Icon token="lucide:Plus" decorative size={14} />
              </button>
              <details className="group relative shrink-0" data-testid="drawer-terminal-profile-menu">
                <summary
                  aria-disabled={creating || loadingSessions || terminalMorphPending}
                  aria-label={t('drawer.output.shell')}
                  className="flex h-7 w-5 cursor-pointer list-none items-center justify-center text-text-muted hover:bg-surface-800 hover:text-text-primary"
                  onClick={event => { if (creating || loadingSessions || terminalMorphPending) event.preventDefault() }}
                  title={selectedProfile?.displayLabel ?? t('drawer.output.shell')}
                >
                  <Icon token="lucide:ChevronDown" decorative size={11} />
                </summary>
                <div className="absolute right-0 top-8 z-30 grid min-w-44 gap-1 border border-surface-700 bg-surface-950 p-1.5 shadow-lg">
                  {TERMINAL_SHELLS.map(shell => {
                    const profile = profiles.find(candidate => candidate.shell === shell)
                    return (
                      <button
                        className="h-7 truncate px-2 text-left text-[11px] text-text-secondary hover:bg-surface-800 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
                        data-testid={`drawer-terminal-profile-${shell}`}
                        disabled={!profile?.available || creating || loadingSessions || terminalMorphPending}
                        key={shell}
                        onClick={event => {
                          event.currentTarget.closest('details')?.removeAttribute('open')
                          setTerminalShell(shell)
                          void createTerminal(shell)
                        }}
                        title={profile?.reason ?? profile?.displayLabel}
                        type="button"
                      >
                        {profile?.displayLabel ?? (shell === 'default' ? t('drawer.output.systemDefaultShell') : shell)}
                      </button>
                    )
                  })}
                  <button
                    className="h-7 border-t border-surface-800 px-2 text-left text-[11px] text-text-secondary hover:bg-surface-800 hover:text-text-primary"
                    disabled={terminalMorphPending}
                    onClick={event => {
                      event.currentTarget.closest('details')?.removeAttribute('open')
                      void chooseDirectory()
                    }}
                    type="button"
                  >
                    {t('drawer.output.chooseDirectory')}
                  </button>
                </div>
              </details>
            </div>
            {selectedSession ? <button
              aria-label={t('drawer.output.panel.stop')}
              className="terminal-drawer-primary-action btn-icon h-7 w-7 shrink-0 text-danger"
              data-testid="drawer-terminal-kill"
              disabled={selectedSession.status !== 'running' || terminalMorphPending}
              onClick={() => { void closeSelectedTerminal() }}
              title={t('drawer.output.panel.stop')}
              type="button"
            >
              <Icon token="lucide:Trash2" decorative size={13} />
            </button> : null}
            {selectedSession ? <details className="group relative shrink-0">
              <summary
                aria-label={t('statusbar.state.more')}
                className="btn-icon flex h-7 w-7 cursor-pointer list-none items-center justify-center"
                data-testid="drawer-terminal-overflow"
                title={t('statusbar.state.more')}
              >
                <Icon token="lucide:Ellipsis" decorative size={14} />
              </summary>
              <div className="terminal-drawer-overflow-menu absolute right-0 top-8 z-30 grid gap-1 border border-surface-700 bg-surface-950 p-2 shadow-lg">
                <span className="truncate px-2 py-1 font-mono text-[10px] text-text-muted" title={terminalCwd ?? undefined}>
                  {terminalCwd ?? t('drawer.output.noProject')}
                </span>
                <button
                  className="btn-secondary h-7 justify-start px-2 text-[11px]"
                  disabled={terminalMorphPending}
                  onClick={() => { void chooseDirectory() }}
                  type="button"
                >
                  {t('drawer.output.chooseDirectory')}
                </button>
                <button
                  className="btn-secondary h-7 justify-start px-2 text-[11px] text-danger"
                  data-testid="drawer-terminal-overflow-kill"
                  disabled={!selectedSession || selectedSession.status !== 'running' || terminalMorphPending}
                  onClick={() => { void closeSelectedTerminal() }}
                  type="button"
                >
                  {t('drawer.output.panel.stop')}
                </button>
                <button
                  className="btn-secondary h-7 justify-start px-2 text-[11px]"
                  disabled={loadingSessions || creating || terminalMorphPending}
                  onClick={() => { void refreshSessions() }}
                  type="button"
                >
                  {t('drawer.output.refreshSessions')}
                </button>
                <button
                  className="btn-secondary h-7 justify-start px-2 text-[11px]"
                  disabled={!selectedSession || terminalMorphPending}
                  onClick={() => { void terminalControlsRef.current?.resync() }}
                  type="button"
                >
                  {t('drawer.output.panel.refresh')}
                </button>
                <button
                  className="btn-secondary h-7 justify-start px-2 text-[11px]"
                  disabled={!selectedSession || terminalMorphPending}
                  onClick={() => { void terminalControlsRef.current?.copyOutput() }}
                  type="button"
                >
                  {t('drawer.output.panel.copy')}
                </button>
                {error ? <p className="px-2 py-1 text-[10px] text-warning" role="status">{error}</p> : null}
              </div>
            </details> : null}
          </>
        )}
      </div>
      {terminalView === 'task-output' ? <TaskOutputDrawerView /> : (
        <div className="relative flex min-h-0 flex-1 flex-col" data-testid="drawer-terminal-content">
          <div
            data-testid="drawer-terminal-switch-cue"
            className="resident-switch-cue pointer-events-none"
            aria-hidden="true"
          />
          {error ? <p className="absolute right-3 top-2 z-20 max-w-[70%] truncate bg-surface-950/90 px-2 py-1 text-[10px] text-warning" role="status">{error}</p> : null}
          {selectedSession ? (
            <div className="min-h-0 flex-1" data-testid="drawer-terminal-host">
              <Suspense fallback={(
                <div className="flex h-full items-center justify-center text-xs text-text-muted" role="status">
                  {t('common.loading')}
                </div>
              )}>
                <LazyAITerminalPanel
                  active
                  controlsRef={terminalControlsRef}
                  cwd={selectedSession.cwd}
                  managedSessionId={selectedSession.id}
                  presentation="managed-shell"
                />
              </Suspense>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto px-4 py-3 text-center text-xs text-text-muted">
              <TerminalIcon size={20} className="opacity-60" />
              <span>{terminalCwd ? t('drawer.output.noSessions') : t('drawer.output.noProject')}</span>
              {terminalCwd && <span className="max-w-full truncate font-mono text-[11px]" title={terminalCwd}>{terminalCwd}</span>}
              <div className="flex max-w-full shrink-0 gap-2 overflow-x-auto">
                <button type="button" className="btn-secondary shrink-0 whitespace-nowrap px-3 py-1" disabled={terminalMorphPending || creating} data-testid="drawer-terminal-empty-directory" onClick={() => { void chooseDirectory() }}>
                  {t('drawer.output.chooseDirectory')}
                </button>
                <button type="button" className="btn-primary shrink-0 whitespace-nowrap px-3 py-1" disabled={!selectedProfile?.available || creating || loadingSessions || terminalMorphPending} data-testid="drawer-terminal-empty-create" onClick={() => { void createTerminal() }}>
                  {t('drawer.output.create')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// App identity / version banner. Reads system.getVersion (degrades to 'unknown').
export function VersionBannerDrawerContent() {
  const { t } = useT()
  const [info, setInfo] = useState<AppVersionInfo | null>(null)

  useEffect(() => {
    let disposed = false
    const getVersion = window.devhub?.system?.getVersion
    if (!getVersion) {
      setInfo({ name: 'DevHub', version: 'unknown', electron: 'unknown' })
      return
    }
    void getVersion()
      .then(next => { if (!disposed) setInfo(next) })
      .catch(() => { if (!disposed) setInfo({ name: 'DevHub', version: 'unknown', electron: 'unknown' }) })
    return () => { disposed = true }
  }, [])

  return (
    <div className="border-l-2 border-accent/70 bg-surface-950 p-3 radius-sm" data-r8b-drawer-lazy-content="system.version-banner">
      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary">
        <PackageIcon size={15} className="shrink-0 text-accent" />
        <span className="truncate">{info?.name ?? 'DevHub'}</span>
      </div>
      <p className="mt-2 text-xs leading-5 text-text-secondary">
        {t('drawer.version.label')} <span className="font-mono text-text-primary">{info?.version ?? '...'}</span>
        {info?.electron ? <> · Electron <span className="font-mono text-text-primary">{info.electron}</span></> : null}
      </p>
      <p className="mt-1 text-[10px] uppercase tracking-wider text-text-muted">{t('drawer.version.installed')}</p>
    </div>
  )
}

// Neutral fallback for any contentId without a dedicated renderer yet (e.g. the
// detail drawers landing in a later PR, or an unknown id). Intentionally avoids
// dev-time placeholder phrasing while still being honest that no view is bound.
export function RegisteredBoundaryDrawerContent({ slot, contentId, definition }: DrawerContentModuleProps) {
  const { t } = useT()
  const title = definition
    ? t(definition.titleKey ?? 'drawer.content.unknown.title', definition.title)
    : contentId
  return (
    <div
      className="border-l-2 border-surface-600 bg-surface-950 p-3 radius-sm"
      data-r8b-drawer-content-status="registered-boundary"
      data-r8b-drawer-lazy-content={contentId ?? 'registered-boundary'}
    >
      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text-primary">
        <InfoIcon size={15} className="shrink-0 text-text-muted" />
        <span className="truncate">{title}</span>
      </div>
      <p className="mt-2 break-words text-xs leading-5 text-text-secondary">
        {t('drawer.boundary.unavailable')}
      </p>
      <div className="mt-3 text-[10px] uppercase tracking-wider text-text-muted">slot: {slot}</div>
    </div>
  )
}

function useNotificationsEffect(
  setItems: Dispatch<SetStateAction<NotificationLike[]>>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  useEffect(() => {
    let disposed = false

    const refresh = () => {
      const list = window.devhub?.r8?.notify?.list?.()
      if (!list) return
      void list
        .then(notifications => {
          if (!disposed) {
            setItems(notifications.map(normalizeNotification).filter((item): item is NotificationLike => item !== null))
            setError(null)
          }
        })
        .catch(reason => {
          if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
        })
    }

    // Initial fetch of the canonical notification list.
    refresh()

    // Re-fetch the canonical list on BOTH the toast stream and the statusbar
    // stream. The statusbar tile count is driven by the statusbar channel
    // (delivered for every notification at/above its min level), whereas
    // `notify:stream` only fires for the toast channel and is throttled — so a
    // notification could bump the tile count without ever firing onStream,
    // leaving the drawer stale ("count 1 but drawer empty"). Listening to both
    // keeps the drawer in lockstep with whatever the count reflects.
    const unsubscribeStream = window.devhub?.r8?.notify?.onStream?.(() => {
      if (!disposed) refresh()
    })
    const unsubscribeStatusbar = window.devhub?.r8?.notify?.onStatusbar?.(() => {
      if (!disposed) refresh()
    })

    return () => {
      disposed = true
      unsubscribeStream?.()
      unsubscribeStatusbar?.()
    }
  }, [setError, setItems])
}

function useBrowserPopoutsEffect(
  setPopouts: Dispatch<SetStateAction<BrowserPopout[]>>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  useEffect(() => {
    let disposed = false
    void window.devhub?.r8?.popout?.list?.()
      .then(nextPopouts => {
        if (!disposed) {
          setPopouts(nextPopouts)
          setError(null)
        }
      })
      .catch(reason => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      disposed = true
    }
  }, [setError, setPopouts])
}

function isActivePopout(popout: BrowserPopout): boolean {
  const handoffState = popout.handoffState
  return popout.mode === 'browserwindow'
    && popout.bridgeState !== 'closed'
    && handoffState?.kind !== 'port-floating'
    && !(handoffState?.kind === 'drawer' && handoffState.state.slot === 'floating')
}

function drawerSlotForPopout(popout: BrowserPopout): ActiveDrawerSlot {
  if (popout.surface === 'monitor') return 'bottom'
  // A morphed-drawer popout encodes its content as `contentId:<id>`; recall it to
  // the content's home slot (e.g. notifications.top -> top) instead of defaulting
  // to the right slot.
  if (popout.surface === 'drawer') {
    if (popout.handoffState?.kind === 'drawer') {
      const state = popout.handoffState.state
      if (state.slot === 'floating') throw new Error('E_FEATURE_RETIRED:floating drawer handoff')
      return state.slot
    }
    const rawTarget = String(popout.targetId)
    const contentId = rawTarget.startsWith('contentId:') ? rawTarget.slice('contentId:'.length) : rawTarget
    return getDrawerContentDefinition(contentId)?.defaultSlot ?? 'right'
  }
  return 'right'
}
