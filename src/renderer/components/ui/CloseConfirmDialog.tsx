import { useEffect, useRef, useState } from 'react'
import { CLOSE_PREFERENCE_WRITE_ERROR, type WindowCloseRequest, type WindowCloseResolve } from '@shared/schemas/window-close'
import { AlertIcon, ChevronIcon, CloseIcon } from '../icons'
import { useT } from '../../hooks/useT'

interface CloseConfirmDialogProps {
  isOpen: boolean
  request: WindowCloseRequest | null
  onClose: () => void
}

export function CloseConfirmDialog({ isOpen, request, onClose }: CloseConfirmDialogProps) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isOpen) return
    const previous = document.activeElement
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [isOpen])
  useEffect(() => {
    if (isOpen && !busy) cancelRef.current?.focus()
  }, [isOpen, request?.requestId, busy])
  useEffect(() => { setError(null) }, [request?.requestId])

  const resolve = async (choice: WindowCloseResolve['choice']): Promise<void> => {
    if (!request || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const api = window.devhub?.window?.resolveClose
      if (!api) throw new Error('E_WINDOW_CLOSE_BRIDGE_UNAVAILABLE')
      const result = await api({ requestId: request.requestId, choice, confirmOwned: request.kind === 'owned-work' && choice === 'quit' })
      if (result.status === 'failed') {
        setError(result.error === CLOSE_PREFERENCE_WRITE_ERROR ? t('closeDialog.saveFailed') : result.error ?? 'E_WINDOW_CLOSE_FAILED')
      } else if (result.status !== 'confirmation') onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (!isOpen || !request) return null
  const choosing = request.kind === 'preference'

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center animate-fade-in" style={{ zIndex: 'var(--z-tier-modal)' }}>
      <div
        role="dialog" aria-modal="true" aria-labelledby="close-confirm-dialog-title"
        aria-describedby="close-confirm-dialog-description" aria-busy={busy}
        className="bg-surface-900 border-2 border-surface-600 w-full max-w-md mx-4 shadow-elevated radius-md"
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void resolve('cancel') }
          if (event.key !== 'Tab') return
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }}
      >
        <div className="flex items-center gap-3 px-6 py-4 border-b-2 border-surface-700">
          <AlertIcon size={20} className="text-accent" />
          <h2 id="close-confirm-dialog-title" className="text-text-primary font-semibold">
            {t(choosing ? 'closeDialog.chooseTitle' : 'closeDialog.impactTitle')}
          </h2>
        </div>
        <div className="p-6 space-y-4">
          <p id="close-confirm-dialog-description" className="text-text-secondary text-sm">
            {t(choosing ? 'closeDialog.rememberDescription' : 'closeDialog.impactDescription')}
          </p>
          {!choosing && (
            <ul className="max-h-56 overflow-y-auto space-y-2 text-sm" data-testid="close-owned-work">
              {request.work.map(work => (
                <li key={work.id} className="p-3 bg-surface-800 border-l-2 border-warning break-words">
                  <div>{work.title}</div>
                  <div className="text-xs text-text-muted">{t(work.state === 'unknown' ? 'closeDialog.activityUnknown' : 'closeDialog.ownedActive')}</div>
                </li>
              ))}
            </ul>
          )}
          {choosing && (
            <button type="button" disabled={busy} data-testid="close-choose-tray" onClick={() => { void resolve('tray') }}
              className="w-full flex items-center gap-3 p-4 bg-surface-800 hover:bg-surface-700 border-l-3 border-info text-left disabled:opacity-60 radius-sm">
              <ChevronIcon size={20} className="text-info rotate-90" />
              <span><strong className="block">{t('closeDialog.tray')}</strong><span className="text-xs text-text-muted">{t('closeDialog.trayDescription')}</span></span>
            </button>
          )}
          <button type="button" disabled={busy} data-testid="close-choose-quit" onClick={() => { void resolve('quit') }}
            className="w-full flex items-center gap-3 p-4 bg-surface-800 hover:bg-surface-700 border-l-3 border-error text-left disabled:opacity-60 radius-sm">
            <CloseIcon size={20} className="text-error" />
            <span><strong className="block">{t('closeDialog.quit')}</strong><span className="text-xs text-text-muted">{t('closeDialog.quitDescription')}</span></span>
          </button>
          {error && <p role="alert" className="text-error text-sm break-words">{error}</p>}
        </div>
        <div className="flex justify-end px-6 py-4 border-t-2 border-surface-700">
          <button ref={cancelRef} type="button" disabled={busy} onClick={() => { void resolve('cancel') }}
            className="px-4 py-2 text-text-secondary hover:bg-surface-800 disabled:opacity-60 radius-sm">{t('common.cancel')}</button>
        </div>
      </div>
    </div>
  )
}
