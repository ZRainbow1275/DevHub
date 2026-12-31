import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as containerSizeHook from '../../hooks/useContainerSize'
import { PANEL_SPLITTER_SIZE_PX, PanelSplitter } from './PanelSplitter'

describe('PanelSplitter', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    [683, 280, 400, 'stacked'],
    [684, 280, 400, 'split'],
    [744, 280, 400, 'split'],
    [853, 350, 500, 'stacked'],
    [854, 350, 500, 'split']
  ] as const)('uses the real minimum-fit boundary at width %i with %i/%i pixel panes', (width, left, right, mode) => {
    vi.spyOn(containerSizeHook, 'useContainerSize').mockReturnValue(containerSizeHook.getContainerSize(width, 500))
    render(
      <PanelSplitter
        direction="horizontal"
        defaultSizes={[25, 75]}
        minSizes={[left, right]}
        stackBelow={left + right + PANEL_SPLITTER_SIZE_PX}
      >
        <div>projects</div>
        <div>workspace</div>
      </PanelSplitter>
    )

    expect(screen.getByTestId('panel-splitter-root')).toHaveAttribute('data-panel-mode', mode)
    expect(screen.getByRole('separator')).toHaveAttribute('aria-orientation', mode === 'split' ? 'vertical' : 'horizontal')
  })

  it('subtracts the rendered splitter from a two-pane percentage layout', () => {
    render(
      <PanelSplitter direction="horizontal" defaultSizes={[40, 60]} minSizes={[0, 0]}>
        <div>left</div>
        <div>right</div>
      </PanelSplitter>
    )

    const panes = screen.getByTestId('panel-splitter-root').querySelectorAll<HTMLElement>('.panel-splitter-pane')
    expect(panes).toHaveLength(2)
    expect(panes[0].style.flexBasis).toBe('calc(40% - 1.6px)')
    expect(panes[1].style.flexBasis).toBe('calc(60% - 2.4px)')
  })

  it('distributes every splitter thickness across three panes without changing their ratio', () => {
    render(
      <PanelSplitter direction="vertical" defaultSizes={[25, 35, 40]} minSizes={[0, 0, 0]}>
        <div>first</div>
        <div>second</div>
        <div>third</div>
      </PanelSplitter>
    )

    const panes = screen.getByTestId('panel-splitter-root').querySelectorAll<HTMLElement>('.panel-splitter-pane')
    expect(panes).toHaveLength(3)
    expect(panes[0].style.flexBasis).toBe('calc(25% - 2px)')
    expect(panes[1].style.flexBasis).toBe('calc(35% - 2.8px)')
    expect(panes[2].style.flexBasis).toBe('calc(40% - 3.2px)')
  })

  it('collapses one pane into a fixed focus rail without overwriting the regular split', () => {
    const { rerender } = render(
      <PanelSplitter
        direction="horizontal"
        defaultSizes={[25, 75]}
        minSizes={[0, 0]}
        collapsedPane={0}
        collapsedSize={48}
      >
        <div>projects</div>
        <div>workspace</div>
      </PanelSplitter>
    )

    const root = screen.getByTestId('panel-splitter-root')
    const panes = root.querySelectorAll<HTMLElement>('.panel-splitter-pane')
    expect(root).toHaveAttribute('data-panel-mode', 'focus')
    expect(root).toHaveAttribute('data-collapsed-pane', '0')
    expect(panes[0]).toHaveAttribute('data-panel-collapsed', 'true')
    expect(panes[0].style.flexBasis).toBe('48px')
    expect(panes[1].style.flexBasis).toBe('0px')
    expect(panes[1].style.flexGrow).toBe('1')
    expect(screen.queryByTestId('panel-splitter-handle-0')).not.toBeInTheDocument()

    rerender(
      <PanelSplitter direction="horizontal" defaultSizes={[25, 75]} minSizes={[0, 0]}>
        <div>projects</div>
        <div>workspace</div>
      </PanelSplitter>
    )

    expect(root).toHaveAttribute('data-panel-mode', 'split')
    expect(panes[0].style.flexBasis).toBe('calc(25% - 1px)')
    expect(panes[1].style.flexBasis).toBe('calc(75% - 3px)')
  })
})
