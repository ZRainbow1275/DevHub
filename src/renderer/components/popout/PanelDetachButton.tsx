import { useCallback, useMemo, useState } from 'react'
import {
  createPopoutPresentationKey,
  isPopoutTargetCompatible,
  popoutSingletonSurfaceSchema,
  popoutTargetSchema,
  serializePopoutLegacyTargetId,
  type BrowserPopout,
  type PanelPopoutSurface,
  type PopoutTarget
} from '@shared/schemas/r8-runtime'
import { ExternalLinkIcon } from '../icons'
import { useT } from '../../hooks/useT'
import i18n from '../../i18n'
import { refreshPanelPopoutListAfterMutation, usePanelPopoutList } from '../../stores/panelPopoutListStore'

interface PanelDetachButtonProps {
  surface: PanelPopoutSurface
  target?: string | null
  testId?: string
  className?: string
  label?: string
  ariaLabel?: string
  title?: string
  activeMode?: 'close' | 'activate'
  activeLabel?: string
  activeTitle?: string
  targetIdentity?: PopoutTarget
  disabled?: boolean
}

type IndependentAction = 'open' | 'focus' | 'close'

function hasDeterministicLegacyIdentity(target: PopoutTarget): boolean {
  return target.kind === 'singleton'
    || target.kind === 'monitor-main'
    || target.kind === 'monitor-tool'
    || target.kind === 'drawer'
}

function resolveTargetIdentity(surface: PanelPopoutSurface, input?: unknown): PopoutTarget | null {
  const singletonSurface = popoutSingletonSurfaceSchema.options.some(candidate => candidate === surface)
  const parsed = popoutTargetSchema.safeParse(input ?? (singletonSurface ? { kind: 'singleton', surface } : undefined))
  return parsed.success && isPopoutTargetCompatible(surface, parsed.data) ? parsed.data : null
}

function reportIndependentActionFailure(
  surface: PanelPopoutSurface,
  target: string | null | undefined,
  action: IndependentAction,
  error: unknown
): void {
  console.error(`[panel-independent] ${action} failed`, { surface, target: target ?? null }, error)
  const message = error instanceof Error ? error.message : String(error)
  const bodyKey = action === 'close'
    ? 'popout.independentCloseFailedBody'
    : action === 'focus'
      ? 'popout.independentFocusFailedBody'
      : 'popout.independentOpenFailedBody'
  try {
    void window.devhub?.r8?.notify?.emit?.({
      level: 'ERROR',
      source: 'system',
      title: String(i18n.t('popout.independentActionFailed')),
      body: String(i18n.t(bodyKey, {
        surface,
        target: target ? ` (${target})` : '',
        message
      }))
    })?.catch?.(() => undefined)
  } catch {
    // The console error above remains the fallback when the notification bridge
    // is unavailable during renderer teardown.
  }
}

function isLiveIndependentPopout(popout: BrowserPopout, surface: PanelPopoutSurface): boolean {
  return popout.mode === 'browserwindow'
    && popout.surface === surface
    && popout.bridgeState !== 'closed'
}

function findIndependentPopout(
  popouts: readonly BrowserPopout[],
  surface: PanelPopoutSurface,
  target: string | null | undefined,
  targetIdentity: PopoutTarget | undefined
): BrowserPopout | null {
  const live = popouts.filter(popout => isLiveIndependentPopout(popout, surface))
  if (live.length === 0) return null
  if (targetIdentity) {
    const presentationKey = createPopoutPresentationKey(surface, targetIdentity)
    const legacyTargetId = serializePopoutLegacyTargetId(targetIdentity)
    return live.find(popout => popout.presentationKey === presentationKey)
      ?? live.find(popout => (
        popout.target !== undefined
        && isPopoutTargetCompatible(surface, popout.target)
        && createPopoutPresentationKey(surface, popout.target) === presentationKey
      ))
      ?? (hasDeterministicLegacyIdentity(targetIdentity)
        ? live.find(popout => String(popout.targetId) === legacyTargetId)
        : null)
      ?? null
  }
  if (target) return live.find(popout => String(popout.targetId) === target) ?? null
  return live.find(popout => String(popout.targetId) === `r8-panel-${surface}`) ?? live[0]
}

export function PanelDetachButton({
  surface,
  target,
  targetIdentity,
  disabled = false,
  testId,
  className,
  label,
  ariaLabel,
  title,
  activeMode = 'activate',
  activeLabel,
  activeTitle
}: PanelDetachButtonProps): React.JSX.Element {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const [identityError, setIdentityError] = useState(false)
  const resolvedTargetIdentity = useMemo(
    () => resolveTargetIdentity(surface, targetIdentity),
    [surface, targetIdentity]
  )
  const strictTargetIdentity = resolvedTargetIdentity
    && serializePopoutLegacyTargetId(resolvedTargetIdentity) === (target ?? `r8-panel-${surface}`)
    ? resolvedTargetIdentity
    : null
  const { popouts } = usePanelPopoutList()
  const activePopout = useMemo(
    () => strictTargetIdentity
      ? findIndependentPopout(popouts, surface, target, strictTargetIdentity)
      : null,
    [popouts, strictTargetIdentity, surface, target]
  )
  const handleClick = useCallback(() => {
    if (busy || disabled) return
    if (!strictTargetIdentity) {
      setIdentityError(true)
      return
    }
    setIdentityError(false)
    const bridge = window.devhub?.r8?.panel
    const shouldClose = activeMode === 'close' && activePopout !== null
    const shouldActivate = activeMode === 'activate' && activePopout !== null
    const controlWindow = window.devhub?.r8?.popout?.controlWindow
    const actionKind: IndependentAction = shouldClose ? 'close' : shouldActivate ? 'focus' : 'open'
    if (
      (shouldClose && !bridge?.closePopout)
      || (shouldActivate && !controlWindow)
      || (!shouldClose && !shouldActivate && !bridge?.openPopout)
    ) {
      reportIndependentActionFailure(surface, target, actionKind, new Error('panel popout bridge unavailable'))
      return
    }
    setBusy(true)
    const action = shouldClose
      ? bridge.closePopout!(activePopout.windowId)
      : shouldActivate
        ? controlWindow!(activePopout.windowId, 'focus')
        : bridge.openPopout!(surface, serializePopoutLegacyTargetId(strictTargetIdentity), strictTargetIdentity)
    action
      .then(() => refreshPanelPopoutListAfterMutation())
      .catch(error => reportIndependentActionFailure(surface, target, actionKind, error))
      .finally(() => setBusy(false))
  }, [activeMode, activePopout, busy, disabled, strictTargetIdentity, surface, target])

  const independentLabel = t('popout.independentWindow', '独立窗口')
  const activeIndependentLabel = activeLabel ?? (activeMode === 'activate'
    ? t('popout.bringIndependentToFront', '置前独立窗口')
    : t('popout.closeIndependentWindow', '关闭独立窗口'))
  const activeIndependentTitle = activeTitle ?? (activeMode === 'activate'
    ? t('popout.bringIndependentToFrontTitle', 'Bring the open independent window to front')
    : t('popout.closeIndependentWindowTitle', '只关闭这个独立窗口，不停止其内容或任务。'))
  const showActiveLabel = Boolean(label || activeLabel)
  const visibleLabel = identityError
    ? t('popout.identityRequiredShort', '身份待确认')
    : activePopout
      ? showActiveLabel ? activeIndependentLabel : undefined
      : label
  const accessibleLabel = identityError
    ? t('popout.identityRequired', '无法安全识别目标，已保留原路径。')
    : activePopout
      ? activeIndependentLabel
      : ariaLabel ?? label ?? independentLabel
  return (
    <button
      type="button"
      data-testid={testId ?? `${surface}-independent-window`}
      data-r8c-panel-detach={surface}
      data-r8c-panel-detach-state={activePopout ? 'active' : 'idle'}
      data-local-presentation="independent"
      data-float-process-model="browserwindow"
      onClick={handleClick}
      disabled={busy || disabled}
      title={identityError
        ? accessibleLabel
        : activePopout
          ? activeIndependentTitle
          : title ?? accessibleLabel}
      aria-label={accessibleLabel}
      className={className ?? (activePopout
        ? 'btn-icon flex-shrink-0 border border-accent/50 bg-accent/10 text-accent hover:bg-accent/15 disabled:opacity-60'
        : 'btn-icon flex-shrink-0 bg-surface-800 border border-surface-700 hover:bg-surface-700 hover:border-surface-600 disabled:opacity-60')}
    >
      <ExternalLinkIcon size={14} className={activePopout ? 'text-accent' : 'text-text-secondary'} />
      {visibleLabel ? <span className="ml-1 whitespace-nowrap text-xs">{visibleLabel}</span> : null}
    </button>
  )
}
