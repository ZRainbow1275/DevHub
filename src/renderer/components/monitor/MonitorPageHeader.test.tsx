import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MonitorPageHeader } from './MonitorPageHeader'

describe('MonitorPageHeader', () => {
  it('keeps a fixed nameplate row and a horizontally accessible tool band', () => {
    render(
      <MonitorPageHeader
        icon={<svg data-testid="module-icon" />}
        title="进程监控"
        metadata={<span>12 个进程</span>}
        actions={<button type="button">刷新</button>}
        tools={<button type="button">列表</button>}
      />
    )

    const header = screen.getByTestId('monitor-page-header')
    const nameplate = within(header).getByTestId('monitor-page-nameplate')
    const toolBand = within(header).getByTestId('monitor-page-toolband')

    expect(nameplate).toHaveClass('flex-nowrap')
    expect(within(nameplate).getByRole('heading', { name: '进程监控' })).toBeInTheDocument()
    expect(within(nameplate).getByTestId('monitor-page-icon')).toContainElement(screen.getByTestId('module-icon'))
    expect(within(nameplate).getByTestId('monitor-page-actions')).toContainElement(screen.getByRole('button', { name: '刷新' }))
    expect(toolBand).toHaveClass('overflow-x-auto')
    expect(within(toolBand).getByRole('button', { name: '列表' })).toBeInTheDocument()
    expect(header.compareDocumentPosition(toolBand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
