import { Suspense, type ReactNode } from 'react'
import type { PanelPopoutSurface } from '@shared/schemas/r8-runtime'

interface ResizableDetailSurfaceProps {
  surface: PanelPopoutSurface
  children: ReactNode
  testId?: string
  dockedContents?: boolean
}

export function ResizableDetailSurface({
  surface,
  children,
  testId = `${surface}-detail-surface`,
  dockedContents = false
}: ResizableDetailSurfaceProps): React.JSX.Element {
  return (
    <div className="contents" data-testid={testId} data-detail-presentation="docked">
      <div className={dockedContents ? 'contents' : 'flex h-full min-h-0 min-w-0 flex-col'}>
        <div
          data-testid={`${surface}-stable-detail-content`}
          className={dockedContents ? 'contents' : 'h-full min-h-0 min-w-0'}
        >
          <Suspense fallback={<div className="h-full bg-surface-950" />}>
            {children}
          </Suspense>
        </div>
      </div>
    </div>
  )
}
