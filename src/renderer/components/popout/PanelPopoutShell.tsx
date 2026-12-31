import { Suspense, useCallback, useEffect, useState } from 'react'
import {
  browserPopoutSchema,
  popoutHandoffStateSchema,
  type PanelPopoutSurface,
  type PopoutHandoffState
} from '@shared/schemas/r8-runtime'
import { ErrorBoundary } from '../ErrorBoundary'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { usePopoutThemeBridge } from '../../hooks/usePopoutThemeBridge'
import { useScannerRuntime } from '../../hooks/useScannerRuntime'
import { useT } from '../../hooks/useT'
import { useProjectStore } from '../../stores/projectStore'
import { schedulePopoutContentReadyAfterPaint } from '../../utils/popoutContentReady'
import { PanelPopoutTitleBar } from './PanelPopoutTitleBar'
import {
  DETACHABLE_REGISTRY,
  isPanelPopoutSurface,
  parseCanonicalDetachTarget,
  type DetachTarget
} from './detachable-registry'

export function readPanelPopoutSurface(): PanelPopoutSurface | null {
  const value = new URLSearchParams(window.location.search).get('r8PanelPopout')
  return isPanelPopoutSurface(value) ? value : null
}

export function readPanelPopoutTarget(surface = readPanelPopoutSurface()): DetachTarget | null {
  void surface
  return null
}

export function readPanelPopoutHandoffState(
  surface = readPanelPopoutSurface(),
  target = readPanelPopoutTarget(surface)
): PopoutHandoffState | null {
  void surface
  void target
  return null
}

function validateSelfHandoffState(
  surface: PanelPopoutSurface,
  target: DetachTarget | null,
  value: unknown
): PopoutHandoffState | null {
  const parsed = popoutHandoffStateSchema.safeParse(value)
  if (!parsed.success) return null
  if (surface === 'drawer' && target?.targetIdentity?.kind === 'drawer') {
    return parsed.data.kind === 'drawer'
      && parsed.data.state.contentId === target.targetIdentity.contentId
      && parsed.data.state.slot !== 'floating'
      ? parsed.data
      : null
  }
  return null
}

export function panelPopoutUsesScanner(
  surface: PanelPopoutSurface,
  target: DetachTarget | null = null
): boolean {
  if (surface === 'drawer') {
    const contentId = target?.targetIdentity?.kind === 'drawer'
      ? target.targetIdentity.contentId
      : target?.kind === 'contentId' ? target.value : null
    return contentId === 'monitor.port-detail'
      || contentId === 'monitor.process-detail'
      || contentId === 'monitor.window-detail'
      || contentId === 'ai-task.detail'
  }
  return surface !== 'r8-ops'
    && surface !== 'ai-task-detail'
}

function PanelPopoutContentReady({ ready }: { ready: boolean }): null {
  useEffect(() => ready ? schedulePopoutContentReadyAfterPaint() : undefined, [ready])
  return null
}

export function PanelPopoutShell({
  surface,
  initialTarget
}: {
  surface: PanelPopoutSurface
  initialTarget?: DetachTarget | null
}): React.JSX.Element {
  const { t } = useT()
  const definition = DETACHABLE_REGISTRY[surface]
  const setProjects = useProjectStore(state => state.setProjects)
  const popoutWindowId = new URLSearchParams(window.location.search).get('r8Popout')
  const [resolvedInitialTarget, setResolvedInitialTarget] = useState<DetachTarget | null>(() => (
    definition.needsTarget ? initialTarget ?? null : null
  ))
  const [initialHandoffState, setInitialHandoffState] = useState<PopoutHandoffState | null>(null)
  const [selfContextReady, setSelfContextReady] = useState(popoutWindowId === null)
  const [contentReady, setContentReady] = useState(false)
  const [handoffError, setHandoffError] = useState<string | null>(null)
  const acknowledgeContentReady = useCallback(() => setContentReady(true), [])
  useScannerRuntime(panelPopoutUsesScanner(surface, resolvedInitialTarget))

  // Detached panel popouts are full index.html instances that boot theme on load
  // but otherwise miss live theme switches in the main window. Subscribe to the
  // theme bridge so the open popout re-skins in real time (R3.4).
  usePopoutThemeBridge(true)

  const drawerReturnSlot = surface === 'drawer' && initialHandoffState?.kind === 'drawer'
    ? initialHandoffState.state.slot
    : null

  useEffect(() => {
    if (!popoutWindowId) return
    const getSelfContext = window.devhub?.r8?.popout?.getSelfContext
    if (!getSelfContext) {
      setHandoffError(t('popout.identityRequired', 'The target identity could not be verified; the existing path was preserved.'))
      return
    }
    let cancelled = false
    void getSelfContext()
      .then(value => {
        if (cancelled) return
        const record = browserPopoutSchema.parse(value)
        const matchesSurface = surface === 'port-detail'
          ? record.surface === 'port' || record.surface === 'port-detail'
          : record.surface === surface
        if (record.windowId !== popoutWindowId || !matchesSurface) {
          throw new Error('E_FORBIDDEN:popout self context mismatch')
        }
        const target = definition.needsTarget && record.target
          ? parseCanonicalDetachTarget(JSON.stringify(record.target), surface)
          : null
        if (definition.needsTarget && !target) throw new Error('E_UNRESOLVED:popout target context')
        const handoffState = validateSelfHandoffState(surface, target, record.handoffState)
        if ((surface === 'drawer' || record.handoffState) && !handoffState) {
          throw new Error('E_VALIDATION:popout handoff context')
        }
        setResolvedInitialTarget(target)
        setInitialHandoffState(handoffState)
        setHandoffError(null)
        setSelfContextReady(true)
      })
      .catch(error => {
        if (!cancelled) setHandoffError(error instanceof Error ? error.message : String(error))
      })
    return () => { cancelled = true }
  }, [definition.needsTarget, popoutWindowId, surface, t])

  const returnDrawerToMain = useCallback(async () => {
    if (!popoutWindowId || !drawerReturnSlot) return
    const morphFromPopout = window.devhub?.r8?.drawer?.morphFromPopout
    if (!morphFromPopout) {
      setHandoffError(
        t('drawer.popoutManager.recallFailed', 'Could not return detached window {{id}} to the drawer')
          .replace('{{id}}', popoutWindowId)
      )
      return
    }
    setHandoffError(null)
    try {
      await morphFromPopout(popoutWindowId, drawerReturnSlot)
    } catch (error) {
      setHandoffError(error instanceof Error ? error.message : String(error))
    }
  }, [drawerReturnSlot, popoutWindowId, t])

  useEffect(() => {
    document.title = t('popout.panelTitle', 'DevHub - {{title}}').replace('{{title}}', definition.title)
  }, [definition.title, t])

  useEffect(() => {
    if (surface !== 'dashboard') return
    void window.devhub?.projects?.list?.()
      .then(setProjects)
      .catch(error => console.warn('Failed to load projects in dashboard popout:', error))
  }, [setProjects, surface])

  useEffect(() => {
    const htmlBackground = document.documentElement.style.backgroundColor
    const bodyBackground = document.body.style.backgroundColor
    document.documentElement.style.backgroundColor = 'transparent'
    document.body.style.backgroundColor = 'transparent'
    return () => {
      document.documentElement.style.backgroundColor = htmlBackground
      document.body.style.backgroundColor = bodyBackground
    }
  }, [])

  const Content = definition.component
  const surfaceContentReady = selfContextReady
    && contentReady
    && (surface !== 'drawer' || initialHandoffState?.kind === 'drawer')

  return (
    <ErrorBoundary
      fallback={
        <div className="flex h-screen items-center justify-center p-8">
          <div className="max-w-sm border-l-2 border-error bg-surface-950 p-4 radius-sm">
            <div className="text-[10px] uppercase tracking-wider text-text-muted">独立窗</div>
            <div className="mt-1 text-sm font-bold text-text-primary">面板加载失败</div>
            <p className="mt-2 text-xs leading-5 text-text-secondary">无法在此独立窗中渲染该面板,可关闭此窗重新从主窗摘出。</p>
          </div>
        </div>
      }
    >
      <Suspense
        fallback={
          <div className="flex h-screen items-center justify-center gap-3 text-sm text-text-muted">
            <LoadingSpinner size="sm" />
            <span>正在加载面板…</span>
          </div>
        }
      >
        <div
          className="h-screen w-screen overflow-hidden bg-transparent p-2"
          data-r8c-panel-popout={surface}
          data-r8-content-ready={surfaceContentReady ? 'true' : 'false'}
          data-r8-content-surface={surface}
        >
          <div className="flex h-full min-h-0 flex-col overflow-hidden border border-surface-600 bg-surface-900 shadow-elevated radius-lg">
            <PanelPopoutTitleBar
              title={definition.title}
              onReturnToMain={popoutWindowId && drawerReturnSlot ? returnDrawerToMain : undefined}
            />
            <div className="relative min-h-0 flex-1 overflow-hidden" style={{ contain: 'layout paint' }}>
              {handoffError ? (
                <div className="absolute left-3 right-3 top-3 z-40 border-l-2 border-error bg-surface-950 px-3 py-2 text-xs text-error" role="status">
                  {handoffError}
                </div>
              ) : null}
              {selfContextReady ? (
                <Content
                  initialTarget={resolvedInitialTarget}
                  initialHandoffState={initialHandoffState}
                  onContentReady={acknowledgeContentReady}
                  onRequestClose={() => window.close()}
                />
              ) : handoffError ? null : (
                <div className="flex h-full items-center justify-center gap-3 text-sm text-text-muted">
                  <LoadingSpinner size="sm" />
                  <span>{t('popout.verifyingContext', 'Verifying independent window context…')}</span>
                </div>
              )}
              {surfaceContentReady ? (
                <span
                  hidden
                  data-testid="panel-popout-content-ready"
                  data-r8-content-surface={surface}
                />
              ) : null}
              <PanelPopoutContentReady
                ready={surfaceContentReady}
              />
            </div>
          </div>
        </div>
      </Suspense>
    </ErrorBoundary>
  )
}
