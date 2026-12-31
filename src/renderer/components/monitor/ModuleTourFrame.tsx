import type { ReactNode } from 'react'

type ModuleTourFrameProps = {
  children: ReactNode
  onDismiss: () => void
  'aria-label': string
  'data-testid': string
  [attribute: `data-tour-${string}`]: string | number
}

export function ModuleTourFrame({ children, onDismiss, ...attributes }: ModuleTourFrameProps) {
  return (
    <>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[90] bg-black/[0.55]" />
      <section
        {...attributes}
        role="dialog"
        aria-modal="true"
        aria-live="polite"
        tabIndex={-1}
        autoFocus
        className="fixed left-1/2 top-1/2 z-[90] max-h-[calc(100vh-2rem)] w-[min(46rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto border-2 border-surface-600 border-l-4 border-l-accent bg-surface-950 px-4 py-3 text-sm text-text-primary radius-md"
        onKeyDown={event => {
          if (event.key === 'Escape') onDismiss()
        }}
      >
        {children}
      </section>
    </>
  )
}
