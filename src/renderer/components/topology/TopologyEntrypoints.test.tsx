import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../layout/Sidebar'
import { StatusBar } from '../layout/StatusBar'
import { ToastProvider } from '../ui/Toast'

describe('global topology redundant entrypoints', () => {
  it('keeps the redundant global topology entry out of the project sidebar', async () => {
    render(
      <ToastProvider>
        <Sidebar onSettingsClick={vi.fn()} />
      </ToastProvider>
    )

    await act(async () => {
      await Promise.resolve()
    })

    const entry = document.querySelector('[data-activity-bar-icon="topology-global"]')
    expect(entry).toBeNull()
  })

  it('exposes a status bar topology badge without emoji assets', () => {
    const onTopologyClick = vi.fn()
    render(<StatusBar onTopologyClick={onTopologyClick} />)

    fireEvent.click(screen.getByTestId('topology-status-badge'))
    expect(onTopologyClick).toHaveBeenCalledTimes(1)
  })

  it('uses a controlled icon rail during workspace focus without persisting over the regular sidebar', async () => {
    const onFocusExpandedChange = vi.fn()
    localStorage.removeItem('devhub:sidebar-collapsed')

    render(
      <ToastProvider>
        <Sidebar
          onSettingsClick={vi.fn()}
          focusMode
          focusExpanded={false}
          onFocusExpandedChange={onFocusExpandedChange}
        />
      </ToastProvider>
    )

    await act(async () => {
      await Promise.resolve()
    })

    const sidebar = screen.getByTestId('project-sidebar')
    expect(sidebar).toHaveStyle({ width: '56px', minWidth: '56px' })
    expect(sidebar).toHaveAttribute('data-collapse-origin', 'workspace-focus')

    fireEvent.click(screen.getByTestId('sidebar-collapse-toggle'))
    expect(onFocusExpandedChange).toHaveBeenCalledWith(true)
    expect(localStorage.getItem('devhub:sidebar-collapsed')).toBeNull()
  })
})
