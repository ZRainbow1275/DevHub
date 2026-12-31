import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ResizableDetailSurface } from './ResizableDetailSurface'

describe('ResizableDetailSurface', () => {
  it('keeps detail content docked and non-modal', () => {
    render(
      <ResizableDetailSurface surface="window-detail" testId="window-detail-surface">
        <button type="button">详情操作</button>
      </ResizableDetailSurface>
    )

    const surface = screen.getByTestId('window-detail-surface')
    expect(surface).toHaveAttribute('data-detail-presentation', 'docked')
    expect(surface).not.toHaveAttribute('aria-modal')
    expect(screen.getByTestId('window-detail-stable-detail-content')).toContainElement(
      screen.getByRole('button', { name: '详情操作' })
    )
  })

  it('preserves contents layout for an embedded docked surface', () => {
    render(
      <ResizableDetailSurface surface="dashboard" dockedContents>
        <div data-testid="dashboard-content">仪表盘</div>
      </ResizableDetailSurface>
    )

    expect(screen.getByTestId('dashboard-detail-surface')).toHaveClass('contents')
    expect(screen.getByTestId('dashboard-stable-detail-content')).toHaveClass('contents')
    expect(screen.getByTestId('dashboard-content')).toBeInTheDocument()
  })
})
