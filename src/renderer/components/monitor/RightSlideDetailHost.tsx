import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'

const MIN_DETAIL_WIDTH = 360
const MAX_DETAIL_WIDTH = 800
const DETAIL_WIDTH_STEP = 32

type RightSlideDetailHostProps = {
  ariaBusy?: boolean
  children: ReactNode
  detailMode?: string
  embedded?: boolean
  label: string
  onClose: () => void
  resizeLabel?: string
  testId?: string
}

function getAvailableDetailWidth(): number {
  if (typeof window === 'undefined') return MAX_DETAIL_WIDTH
  return Math.max(0, window.innerWidth)
}

function getDetailWidthBounds(availableWidth: number) {
  const max = Math.min(MAX_DETAIL_WIDTH, Math.max(0, availableWidth))
  return { min: Math.min(MIN_DETAIL_WIDTH, max), max }
}

function clampDetailWidth(width: number, availableWidth = getAvailableDetailWidth()): number {
  const bounds = getDetailWidthBounds(availableWidth)
  return Math.max(bounds.min, Math.min(bounds.max, width))
}

export function isHiddenDetailHost(element: HTMLElement): boolean {
  let current: HTMLElement | null = element
  while (current) {
    if (
      current.hidden
      || current.getAttribute('aria-hidden') === 'true'
      || current.hasAttribute('inert')
    ) return true
    const style = window.getComputedStyle(current)
    if (style.display === 'none' || style.visibility === 'hidden') return true
    current = current.parentElement
  }
  return false
}

export function RightSlideDetailHost({
  ariaBusy,
  children,
  detailMode,
  embedded = false,
  label,
  onClose,
  resizeLabel,
  testId = 'right-slide-detail',
}: RightSlideDetailHostProps) {
  const [availableWidth, setAvailableWidth] = useState(getAvailableDetailWidth)
  const [width, setWidth] = useState(() => clampDetailWidth(480))
  const dialogRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const dragRef = useRef<{ clientX: number; pointerId: number; width: number } | null>(null)

  useEffect(() => {
    if (embedded) return
    restoreFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    if (dialogRef.current && !isHiddenDetailHost(dialogRef.current)) dialogRef.current.focus()
    return () => restoreFocusRef.current?.focus()
  }, [embedded])

  useEffect(() => {
    if (embedded) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current
      if (!dialog || isHiddenDetailHost(dialog)) return
      const blockingModal = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      ).find((modal) => {
        if (modal === dialog || isHiddenDetailHost(modal)) return false
        return true
      })
      if (blockingModal) return
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>([
        'a[href]',
        'button:not([disabled])',
        'input:not([disabled])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])',
      ].join(','))).filter((element) => {
        const style = window.getComputedStyle(element)
        return !element.closest('[aria-hidden="true"], [hidden], [inert]')
          && style.display !== 'none'
          && style.visibility !== 'hidden'
      })
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const activeElement = document.activeElement
      const focusIsOutside = !(activeElement instanceof Node) || !dialog.contains(activeElement)
      if (event.shiftKey && (activeElement === first || activeElement === dialog || focusIsOutside)) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && (activeElement === last || activeElement === dialog || focusIsOutside)) {
        event.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [embedded, onClose])

  useEffect(() => {
    if (embedded) return
    const handleResize = () => {
      const nextAvailableWidth = getAvailableDetailWidth()
      setAvailableWidth(nextAvailableWidth)
      setWidth(current => clampDetailWidth(current, nextAvailableWidth))
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [embedded])

  useEffect(() => {
    if (embedded) return
    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const nextAvailableWidth = getAvailableDetailWidth()
      setAvailableWidth(nextAvailableWidth)
      setWidth(clampDetailWidth(drag.width + drag.clientX - event.clientX, nextAvailableWidth))
    }
    const handlePointerUp = (event: PointerEvent) => {
      if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
    }
    document.addEventListener('pointermove', handlePointerMove)
    document.addEventListener('pointerup', handlePointerUp)
    document.addEventListener('pointercancel', handlePointerUp)
    return () => {
      document.removeEventListener('pointermove', handlePointerMove)
      document.removeEventListener('pointerup', handlePointerUp)
      document.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [embedded])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    dragRef.current = { clientX: event.clientX, pointerId: event.pointerId, width }
  }, [width])
  const widthBounds = getDetailWidthBounds(availableWidth)

  return (
    <>
      {!embedded && (
        <div
          aria-hidden="true"
          className="visible pointer-events-auto fixed inset-0 z-40 bg-black/20"
          data-testid={`${testId}-backdrop`}
          onClick={onClose}
        />
      )}
      <div
        ref={dialogRef}
        role={embedded ? 'region' : 'dialog'}
        aria-busy={ariaBusy}
        aria-label={embedded ? undefined : label}
        aria-modal={embedded ? undefined : true}
        data-detail-mode={detailMode ?? (embedded ? 'embedded' : 'right-slide')}
        data-right-slide-detail-host
        data-testid={`${testId}-dialog`}
        tabIndex={embedded ? undefined : -1}
        className={`${embedded
          ? 'relative h-full w-full'
          : 'visible pointer-events-auto fixed right-0 top-0 z-50 h-full max-w-[100vw] animate-slide-in-right shadow-elevated'
        } flex min-h-0 flex-col border-l-2 border-surface-600 bg-surface-900`}
        style={embedded ? undefined : { width: `${width}px` }}
      >
        {!embedded && (
          <button
            type="button"
            role="separator"
            aria-label={resizeLabel ?? label}
            aria-orientation="vertical"
            aria-valuemax={widthBounds.max}
            aria-valuemin={widthBounds.min}
            aria-valuenow={width}
            className="absolute bottom-0 left-0 top-0 z-20 w-2 cursor-col-resize bg-transparent p-0 transition-colors hover:bg-accent/30 focus:bg-accent/30 focus:outline-none"
            data-testid={`${testId}-resize-handle`}
            onPointerDown={handlePointerDown}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') {
                event.preventDefault()
                setWidth(current => clampDetailWidth(current + DETAIL_WIDTH_STEP, availableWidth))
              } else if (event.key === 'ArrowRight') {
                event.preventDefault()
                setWidth(current => clampDetailWidth(current - DETAIL_WIDTH_STEP, availableWidth))
              } else if (event.key === 'Home') {
                event.preventDefault()
                setWidth(widthBounds.min)
              } else if (event.key === 'End') {
                event.preventDefault()
                setWidth(widthBounds.max)
              }
            }}
          />
        )}
        {children}
      </div>
      {!embedded && (
        <style>{`
          @keyframes slide-in-right {
            from { transform: translateX(100%); }
            to { transform: translateX(0); }
          }
          .animate-slide-in-right {
            animation: slide-in-right 200ms cubic-bezier(0.4, 0, 0.2, 1);
          }
          html[data-motion-level="reduced"] .animate-slide-in-right,
          html[data-motion-reduced="true"] .animate-slide-in-right,
          html[data-a11y-reduced-motion="true"] .animate-slide-in-right {
            animation: none;
          }
          @media (prefers-reduced-motion: reduce) {
            .animate-slide-in-right { animation: none; }
          }
        `}</style>
      )}
    </>
  )
}
