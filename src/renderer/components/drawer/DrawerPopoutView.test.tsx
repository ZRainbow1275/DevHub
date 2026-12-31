import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import i18n from '../../i18n'
import { DrawerPopoutView } from './DrawerPopoutView'
import { BUILTIN_DRAWER_CONTENTS, getDrawerContentDefinition } from './drawer-model'

// DrawerContentRegistry resolves its renderers via dynamic import() of the heavy
// DrawerContentModules chunk. Under full-suite transform contention that first
// import can balloon past testing-library's wait window, leaving the assertion
// racing a cold module transform rather than the behavior under test. Warm the
// module into vitest's cache up front so React.lazy resolves from cache and this
// test deterministically exercises real content rendering (not a blank window).
beforeAll(async () => {
  await import('./DrawerContentModules')
})

describe('DrawerPopoutView', () => {
  afterEach(() => {
    delete (window.devhub as { r8?: unknown }).r8
  })

  it('renders the morphed drawer content (notifications) keyed by a contentId target', async () => {
    const list = vi.fn(async () => [{
      id: 'notification-popout-1',
      level: 'INFO',
      source: 'runtime',
      title: '浮窗通知',
      body: '在抽屉浮窗里渲染的真实通知'
    }])
    Object.assign(window.devhub, {
      r8: {
        notify: { list, onStream: () => () => undefined, onStatusbar: () => () => undefined }
      }
    })

    render(
      <DrawerPopoutView
        initialTarget={{ kind: 'contentId', value: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS }}
      />
    )

    // The title from the drawer content definition shows in the popout header.
    expect(await screen.findByText('通知中心')).toBeInTheDocument()
    // And the real content (the notifications list) renders through the lazily
    // loaded DrawerContentRegistry, not a blank window. The module is pre-warmed in
    // beforeAll so React.lazy resolves from cache; this timeout only needs to cover
    // the async notify list() round-trip plus a state flush.
    expect(await screen.findByText('浮窗通知', undefined, { timeout: 10000 })).toBeInTheDocument()
    expect(list).toHaveBeenCalled()
    expect(screen.getByTestId('drawer-popout-scroll-owner')).toHaveClass('min-h-0', 'overflow-y-auto', 'overscroll-contain')
    expect(screen.getByTestId('drawer-popout-content-frame')).toHaveClass('min-h-full', 'max-w-4xl')
  })

  it('gives the terminal popout the full remaining viewport instead of clipping it in a document wrapper', async () => {
    const { container } = render(
      <DrawerPopoutView
        initialTarget={{ kind: 'contentId', value: BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL }}
      />
    )

    expect(container.querySelector('[data-r8c-drawer-popout]')).toHaveClass('h-full', 'w-full')
    expect(screen.getByTestId('drawer-popout-scroll-owner')).toHaveClass('min-h-0', 'overflow-hidden')
    expect(screen.getByTestId('drawer-popout-content-frame')).toHaveClass('h-full', 'min-h-0')
    expect(await screen.findByTestId('drawer-terminal-tab', undefined, { timeout: 10000 })).toHaveTextContent('Terminal')
    expect(screen.getByTestId('drawer-terminal-create')).toBeDisabled()
    expect(screen.queryByText(/Codex/i)).not.toBeInTheDocument()
  })

  it('degrades to a content-missing notice when no target is provided', () => {
    render(<DrawerPopoutView initialTarget={null} />)
    expect(screen.getByText('缺少内容标识')).toBeInTheDocument()
    expect(screen.getByText('未知抽屉内容；关此窗，从主窗重新拆出')).toBeInTheDocument()
  })

  it('opens a monitor tab from the neutral detached chooser without changing the docked drawer', async () => {
    const contentId = BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION
    expect(getDrawerContentDefinition(contentId)).toMatchObject({
      title: '详情',
      description: '尚未选择具体目标',
      defaultSlot: 'right',
    })
    const previousUrl = window.location.href
    const previousLocale = i18n.language
    const onContentReady = vi.fn()
    const invoke = vi.fn(async () => undefined)
    const setState = vi.fn(async () => undefined)
    Object.assign(window.devhub, { r8: { command: { invoke }, drawer: { setState } } })
    window.history.replaceState(null, '', '?r8PanelPopout=drawer')
    try {
      render(<DrawerPopoutView
        initialTarget={{ kind: 'contentId', value: contentId }}
        onContentReady={onContentReady}
      />)
      expect(await screen.findByRole('heading', { name: '详情' })).toBeInTheDocument()
      expect(screen.getByText('尚未选择具体目标')).toBeInTheDocument()
      expect(screen.getByTestId('drawer-select-process')).toBeInTheDocument()
      expect(screen.getByTestId('drawer-select-port')).toBeInTheDocument()
      await waitFor(() => expect(onContentReady).toHaveBeenCalledOnce())

      await act(async () => { await i18n.changeLanguage('en-US') })
      expect(screen.getByRole('heading', { name: 'Details' })).toBeInTheDocument()
      expect(screen.getByText('No specific target selected')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('drawer-select-window'))
      expect(invoke).toHaveBeenCalledExactlyOnceWith('monitor.window')
      expect(setState).not.toHaveBeenCalled()
    } finally {
      await act(async () => { await i18n.changeLanguage(previousLocale) })
      window.history.replaceState(null, '', previousUrl)
    }
  })

  it('hydrates the exact morphed slot and reports ready only after the real content module mounts', async () => {
    const onContentReady = vi.fn()
    const { container } = render(
      <DrawerPopoutView
        initialTarget={{ kind: 'contentId', value: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS }}
        initialHandoffState={{
          schemaVersion: 1,
          kind: 'drawer',
          state: {
            slot: 'top',
            open: true,
            pinned: true,
            contentId: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS,
            scope: 'global',
            size: 80,
            height: 80,
            zIndex: 2000,
            updatedAt: 123
          }
        }}
        onContentReady={onContentReady}
      />
    )

    const root = container.querySelector('[data-r8c-drawer-popout]')
    expect(root).toHaveAttribute('data-r8c-drawer-popout-slot', 'top')
    expect(root).toHaveAttribute('data-r8c-drawer-popout-pinned', 'true')
    expect(root).toHaveAttribute('data-r8c-drawer-popout-scope', 'global')
    await waitFor(() => expect(onContentReady).toHaveBeenCalledTimes(1))
    expect(container.querySelector('[data-r8b-drawer-ready-content="notifications.top"]')).toBeInTheDocument()
  })

  it('ignores a legacy floating handoff when the view is called directly', () => {
    const { container } = render(
      <DrawerPopoutView
        initialTarget={{ kind: 'contentId', value: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS }}
        initialHandoffState={{
          schemaVersion: 1,
          kind: 'drawer',
          state: {
            slot: 'floating',
            open: true,
            pinned: true,
            contentId: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS,
            scope: 'global',
            updatedAt: 123
          }
        }}
      />
    )

    const root = container.querySelector('[data-r8c-drawer-popout]')
    expect(root).toHaveAttribute('data-r8c-drawer-popout-slot', 'top')
    expect(root).toHaveAttribute('data-r8c-drawer-popout-pinned', 'false')
  })
})
