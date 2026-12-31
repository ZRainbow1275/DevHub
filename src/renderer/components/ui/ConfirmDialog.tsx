import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AlertIcon, CheckIcon, CloseIcon } from '../icons'

interface ConfirmDialogProps {
  isOpen: boolean
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  variant?: 'danger' | 'warning' | 'default'
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmText = '确认',
  cancelText = '取消',
  variant = 'default',
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const messageId = useId()

  useEffect(() => {
    if (!isOpen) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const background = Array.from(document.body.children)
      .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== overlayRef.current)
      .map(element => ({
        element,
        inert: element.inert,
        ariaHidden: element.getAttribute('aria-hidden')
      }))
    for (const { element } of background) {
      element.inert = true
      element.setAttribute('aria-hidden', 'true')
    }
    cancelRef.current?.focus()

    return () => {
      for (const { element, inert, ariaHidden } of background) {
        element.inert = inert
        if (ariaHidden === null) element.removeAttribute('aria-hidden')
        else element.setAttribute('aria-hidden', ariaHidden)
      }
      previousFocus?.focus()
    }
  }, [isOpen, onCancel])

  if (!isOpen) return null

  const variantConfig = {
    danger: {
      icon: <CloseIcon size={20} className="text-error" />,
      iconBg: 'bg-error/20',
      iconBorder: 'border-error',
      buttonClass: 'bg-error hover:bg-red-500 border-l-2 border-error'
    },
    warning: {
      icon: <AlertIcon size={20} className="text-warning" />,
      iconBg: 'bg-warning/20',
      iconBorder: 'border-warning',
      buttonClass: 'bg-warning hover:bg-amber-400 text-surface-900 border-l-2 border-warning'
    },
    default: {
      icon: <CheckIcon size={20} className="text-accent" />,
      iconBg: 'bg-accent/20',
      iconBorder: 'border-accent',
      buttonClass: 'bg-accent hover:bg-accent-600 border-l-2 border-accent'
    }
  }

  const config = variantConfig[variant]

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
      return
    }
    if (event.key !== 'Tab') return
    event.stopPropagation()
    const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? [])
    if (focusable.length === 0) {
      event.preventDefault()
      dialogRef.current?.focus()
      return
    }
    const first = focusable[0]
    const last = focusable.at(-1) ?? first
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    }
  }

  return createPortal(
    <div
      ref={overlayRef}
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-[10000] animate-fade-in"
      onClick={(event) => event.stopPropagation()}
      onKeyDownCapture={handleKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        tabIndex={-1}
        className="bg-surface-900 border-2 border-surface-600 w-full max-w-md mx-4 shadow-elevated relative radius-md"
      >
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none radius-md" />

        {/* Header */}
        <div className="flex items-center gap-3 px-6 py-4 border-b-2 border-surface-700 relative z-10">
          <div
            className={`w-10 h-10 ${config.iconBg} flex items-center justify-center border-l-3 ${config.iconBorder} radius-sm`}
          >
            {config.icon}
          </div>
          <h2
            id={titleId}
            className="text-gold font-bold uppercase tracking-wider"
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: '14px',
              transform: 'rotate(var(--deco-title-rotation, 0deg))',
              transformOrigin: 'left center'
            }}
          >
            {title}
          </h2>
        </div>

        {/* Content */}
        <div className="p-6 relative z-10">
          <p id={messageId} className="text-text-secondary leading-relaxed">{message}</p>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-4 border-t-2 border-surface-700 relative z-10">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 text-text-secondary hover:bg-surface-800 transition-colors font-medium radius-sm"
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-2.5 text-white font-medium transition-all duration-200 ${config.buttonClass} radius-sm`}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
