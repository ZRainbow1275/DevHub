import type { ReactNode } from 'react'

type SideDetailScaffoldProps = {
  children: ReactNode
  decoration?: ReactNode
  footer?: ReactNode
  header: ReactNode
  scrollClassName?: string
  scrollTestId?: string
  tabs: ReactNode
  tabsAriaLabel?: string
  tabsRole?: 'tablist'
}

export function SideDetailScaffold({
  children,
  decoration,
  footer,
  header,
  scrollClassName = '',
  scrollTestId = 'side-detail-scroll',
  tabs,
  tabsAriaLabel,
  tabsRole,
}: SideDetailScaffoldProps) {
  return (
    <div
      data-side-detail-shell
      data-testid="side-detail-shell"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {decoration}
      <div
        data-side-detail-header
        data-testid="side-detail-header"
        className={`relative z-10 flex min-w-0 flex-shrink-0 flex-nowrap items-center justify-between gap-2 border-b-2 border-surface-700 px-4 py-3 ${header == null ? 'hidden' : ''}`}
      >
        {header}
      </div>
      <div
        data-side-detail-tabs
        data-testid="side-detail-tabs"
        role={tabsRole}
        aria-label={tabsAriaLabel}
        className="relative z-10 flex min-w-0 flex-shrink-0 overflow-x-auto border-b border-surface-700 px-4"
      >
        {tabs}
      </div>
      <div
        data-side-detail-scroll
        data-testid={scrollTestId}
        className={`relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain ${scrollClassName}`}
      >
        {children}
      </div>
      <div
        data-side-detail-footer
        data-testid="side-detail-footer"
        className={`relative z-10 flex flex-shrink-0 flex-wrap items-center gap-2 border-t-2 border-surface-700 px-4 py-3 ${footer == null ? 'hidden' : ''}`}
      >
        {footer}
      </div>
    </div>
  )
}
