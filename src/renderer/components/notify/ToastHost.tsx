import { useLayoutEffect, useRef, useState } from 'react'
import type { DevhubNotification, NotificationLevel } from '@shared/schemas/notification'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'
import { AlertIcon, CloseIcon, InfoIcon, LightningIcon } from '../icons'
import { localizeNotificationText } from './localizeNotificationText'

const MAX_TOASTS = 5

function levelClass(level: NotificationLevel): string {
  if (level === 'FATAL') return 'border-l-error bg-error/10 text-error'
  if (level === 'ERROR') return 'border-l-error bg-surface-900 text-text-primary'
  if (level === 'WARN') return 'border-l-warning bg-surface-900 text-text-primary'
  return 'border-l-info bg-surface-900 text-text-primary'
}

function levelIcon(level: NotificationLevel) {
  if (level === 'FATAL') return <LightningIcon size={16} className="text-error" />
  if (level === 'ERROR') return <CloseIcon size={16} className="text-error" />
  if (level === 'WARN') return <AlertIcon size={16} className="text-warning" />
  return <InfoIcon size={16} className="text-info" />
}

function playDesktopBell(): void {
  const AudioContextCtor = window.AudioContext
  if (!AudioContextCtor) return
  const context = new AudioContextCtor()
  const oscillator = context.createOscillator()
  const gain = context.createGain()
  oscillator.type = 'square'
  oscillator.frequency.value = 880
  gain.gain.value = 0.04
  oscillator.connect(gain)
  gain.connect(context.destination)
  oscillator.start()
  oscillator.stop(context.currentTime + 0.16)
  oscillator.addEventListener('ended', () => { void context.close() })
}

export function ToastHost() {
  const { t } = useT()
  const [toasts, setToasts] = useState<DevhubNotification[]>([])
  const timers = useRef<Map<string, number>>(new Map())
  const mountedAt = useRef(Date.now())

  useLayoutEffect(() => {
    const timerMap = timers.current
    let disposed = false
    const showToast = (notification: DevhubNotification) => {
      if (disposed || notification.dismissedAt !== null || !notification.channels.includes('toast')) return
      setToasts(current => [notification, ...current.filter(item => item.id !== notification.id)].slice(0, MAX_TOASTS))
      const previousTimer = timerMap.get(notification.id)
      if (previousTimer !== undefined) window.clearTimeout(previousTimer)
      const timer = window.setTimeout(() => {
        setToasts(current => current.filter(item => item.id !== notification.id))
        timerMap.delete(notification.id)
      }, notification.level === 'FATAL' ? 10000 : 6000)
      timerMap.set(notification.id, timer)
    }
    const notify = window.devhub?.r8?.notify
    const unsubscribeStream = notify?.onStream?.(showToast)
    const unsubscribeBell = window.devhub?.r8?.notify?.onDesktopBell?.(() => playDesktopBell())
    void notify?.list?.({ since: mountedAt.current }).then((notifications) => {
      if (disposed) return
      for (const notification of [...notifications].reverse()) showToast(notification)
    }).catch(() => undefined)
    return () => {
      disposed = true
      unsubscribeStream?.()
      unsubscribeBell?.()
      timerMap.forEach(timer => window.clearTimeout(timer))
      timerMap.clear()
    }
  }, [])

  const dismiss = (id: string) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) window.clearTimeout(timer)
    timers.current.delete(id)
    setToasts(current => current.filter(item => item.id !== id))
    void window.devhub?.r8?.notify?.dismiss?.(id).catch(() => undefined)
  }

  if (toasts.length === 0) return null

  return (
    // Toasts must sit above every drawer slot (drawer tier = 2000-2020) so an open
    // TOP/RIGHT/BOTTOM drawer never buries an ERROR/SYSTEM toast. The toast z-tier
    // (5000) is above drawers yet below the command palette (6000).
    <section
      aria-label={t('notify.hostAria', 'R8 notifications')}
      className="fixed bottom-12 right-6 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-3"
      data-testid="r8-toast-host"
      style={{ zIndex: 'var(--z-tier-toast, 5000)' }}
    >
      {toasts.map((toast) => {
        const localizedTitle = localizeNotificationText(toast.title, t)
        const localizedBody = localizeNotificationText(toast.body, t)
        return (
        <article key={toast.id} className={`relative overflow-hidden border-2 border-surface-600 border-l-4 shadow-elevated radius-sm ${levelClass(toast.level)}`}>
          <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />
          <div className="relative z-10 flex gap-3 p-3">
            <div className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center border-l-2 border-current bg-surface-800 radius-sm">
              {levelIcon(toast.level)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-text-muted">
                  {t(`notify.level.${toast.level.toLowerCase()}` as TranslationKey, toast.level)}
                </span>
                {toast.occurrenceCount > 1 && (
                  <span className="text-[10px] text-warning">
                    {toast.occurrenceCount} {t('notify.occurrences', 'occurrences')}
                  </span>
                )}
              </div>
              <h3 className="truncate text-sm font-semibold text-text-primary">{localizedTitle}</h3>
              {localizedBody && <p className="mt-1 line-clamp-3 text-xs leading-5 text-text-secondary">{localizedBody}</p>}
              {toast.actions.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {toast.actions.map(action => (
                    <button
                      key={action.actionId}
                      className="border border-surface-500 px-2 py-1 text-[10px] uppercase tracking-wide text-text-secondary hover:border-accent hover:text-accent radius-sm"
                      onClick={() => { void window.devhub?.r8?.notify?.invokeAction?.({ id: toast.id, actionId: action.actionId }) }}
                    >
                      {action.actionId.startsWith('legacy-focus:')
                        ? t('notify.action.open', action.label)
                        : action.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button aria-label={t('notify.dismiss', 'Dismiss notification')} className="flex h-7 w-7 shrink-0 items-center justify-center text-text-muted hover:bg-surface-800 hover:text-text-primary radius-sm" onClick={() => dismiss(toast.id)}>
              <CloseIcon size={16} />
            </button>
          </div>
        </article>
        )
      })}
    </section>
  )
}
