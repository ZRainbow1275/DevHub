import { useCallback, useState } from 'react'
import type { PopoutWindowControlRequest } from '@shared/schemas/r8-runtime'
import { ChevronLeftIcon, CloseIcon, MaximizeIcon, MinimizeIcon, PinIcon } from '../icons'
import { DevHubBrandMark } from '../brand/DevHubBrandMark'
import { useT } from '../../hooks/useT'
import { usePopoutHeartbeat } from '../../hooks/usePopoutHeartbeat'

export function readPopoutWindowId(): string | null {
  return new URLSearchParams(window.location.search).get('r8Popout')
}

export function readPopoutAlwaysOnTop(): boolean {
  return new URLSearchParams(window.location.search).get('r8PopoutAlwaysOnTop') === 'true'
}

export function PanelPopoutTitleBar({
  title,
  onReturnToMain
}: {
  title: string
  onReturnToMain?: () => Promise<void>
}): React.JSX.Element {
  const { t } = useT()
  const windowId = readPopoutWindowId()
  const [alwaysOnTop, setAlwaysOnTop] = useState(readPopoutAlwaysOnTop)
  const [pinBusy, setPinBusy] = useState(false)
  const [returnBusy, setReturnBusy] = useState(false)
  usePopoutHeartbeat(windowId)

  const controlWindow = useCallback((action: PopoutWindowControlRequest['action']) => {
    const control = window.devhub?.r8?.popout?.controlWindow
    if (!windowId || !control) return
    void control(windowId, action).catch(error => {
      console.error('[panel-popout] window control failed', { windowId, action }, error)
    })
  }, [windowId])

  const toggleAlwaysOnTop = useCallback(() => {
    const pin = window.devhub?.r8?.popout?.pin
    if (!windowId || !pin || pinBusy) return
    const next = !alwaysOnTop
    setPinBusy(true)
    void pin(windowId, next)
      .then(popout => setAlwaysOnTop(popout?.alwaysOnTop ?? popout?.pinned ?? next))
      .catch(error => console.error('[panel-popout] pin control failed', { windowId, pinned: next }, error))
      .finally(() => setPinBusy(false))
  }, [alwaysOnTop, pinBusy, windowId])

  const pinLabel = alwaysOnTop
    ? t('popout.unpin', '取消置顶独立窗口')
    : t('popout.pin', '置顶独立窗口')

  const returnToMain = useCallback(() => {
    if (!onReturnToMain || returnBusy) return
    setReturnBusy(true)
    void onReturnToMain().finally(() => setReturnBusy(false))
  }, [onReturnToMain, returnBusy])

  return (
    <header
      className="drag-region relative flex h-11 flex-shrink-0 items-center justify-between overflow-hidden border-b border-surface-700 bg-surface-950"
      data-testid="panel-popout-titlebar"
    >
      <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-15" />
      <div className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-1/3 -skew-x-12 bg-accent" />
      <div className="pointer-events-none absolute bottom-0 left-1/3 h-0.5 w-16 -skew-x-12 bg-gold" />

      <div className="relative z-10 flex min-w-0 items-center gap-3 px-3">
        <DevHubBrandMark size={28} className="h-7 w-7 flex-shrink-0" />
        <div className="min-w-0">
          <div className="truncate text-[10px] font-bold uppercase tracking-[0.18em] text-accent">DEVHUB</div>
          <div className="truncate text-xs font-semibold text-text-primary">{title}</div>
        </div>
      </div>

      <div className="no-drag relative z-10 flex flex-shrink-0 items-stretch self-stretch" data-testid="panel-popout-window-controls">
        {onReturnToMain ? (
          <button
            type="button"
            data-testid="panel-popout-return-to-main"
            onClick={returnToMain}
            disabled={returnBusy}
            className="flex w-10 items-center justify-center text-text-muted transition-colors hover:bg-surface-800 hover:text-accent disabled:opacity-50"
            title={t('popout.returnToMain', 'Return to main window')}
            aria-label={t('popout.returnToMain', 'Return to main window')}
          >
            <ChevronLeftIcon size={13} />
          </button>
        ) : null}
        <button
          type="button"
          onClick={toggleAlwaysOnTop}
          disabled={pinBusy || !windowId || !window.devhub?.r8?.popout?.pin}
          className={`flex w-10 items-center justify-center transition-colors hover:bg-surface-800 disabled:opacity-50 ${alwaysOnTop ? 'text-accent' : 'text-text-muted hover:text-text-primary'}`}
          title={pinLabel}
          aria-label={pinLabel}
          aria-pressed={alwaysOnTop}
        >
          <PinIcon size={13} />
        </button>
        <button
          type="button"
          onClick={() => controlWindow('minimize')}
          className="flex w-10 items-center justify-center text-text-muted transition-colors hover:bg-surface-800 hover:text-text-primary"
          title={t('titlebar.window.minimize', '最小化')}
          aria-label={t('titlebar.window.minimize', '最小化')}
        >
          <MinimizeIcon size={13} />
        </button>
        <button
          type="button"
          onClick={() => controlWindow('toggle-maximize')}
          className="flex w-10 items-center justify-center text-text-muted transition-colors hover:bg-surface-800 hover:text-text-primary"
          title={t('titlebar.window.maximize', '最大化')}
          aria-label={t('titlebar.window.maximize', '最大化')}
        >
          <MaximizeIcon size={13} />
        </button>
        <button
          type="button"
          onClick={() => controlWindow('close')}
          className="flex w-10 items-center justify-center text-text-muted transition-colors hover:bg-accent hover:text-white"
          title={t('titlebar.window.close', '关闭')}
          aria-label={t('titlebar.window.close', '关闭')}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    </header>
  )
}
