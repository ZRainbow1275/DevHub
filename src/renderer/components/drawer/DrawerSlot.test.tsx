import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STATUSBAR_LIMITS, type BrowserPopout, type DrawerState } from '@shared/schemas/r8-runtime'
import { DrawerProvider } from './DrawerProvider'
import { DrawerHeader } from './DrawerHeader'
import { DrawerSystemHost } from './DrawerSystemHost'
import { BUILTIN_DRAWER_CONTENTS, createDefaultDrawerStateMap } from './drawer-model'
import { useDrawerStore } from '../../stores/drawerStore'
import { useWindowStore } from '../../stores/windowStore'
import { createStatusTile } from '../statusbar/statusbar-model'
import i18n from '../../i18n'

describe('R8.B drawer host', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      width: 1600, height: 1000, x: 0, y: 0, top: 0, left: 0, right: 1600, bottom: 1000, toJSON: () => ({})
    }))
    delete (window.devhub as { r8?: unknown }).r8
    useDrawerStore.setState({
      states: createDefaultDrawerStateMap(1700000000000),
      hydrated: false,
      foregroundSlot: null,
      error: null
    })
  })

  it('renders only docked slots and never hosts the retired floating drawer', async () => {
    const now = Date.now()
    const cpu = createStatusTile('cpu', 25, now, { badgeType: 'number', badgeValue: '25%' })
    Object.assign(window.devhub, {
      r8: { status: { aggregate: vi.fn(async () => ({
        generatedAt: now, tiles: [cpu], badges: [cpu], refreshIntervalMs: STATUSBAR_LIMITS.REFRESH_INTERVAL_MS,
      })) } },
    })
    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    // DrawerLauncherRail was moved to Sidebar (S1); open drawers via store directly
    for (const slot of ['top', 'right', 'bottom', 'statusbar'] as const) {
      await act(async () => {
        await useDrawerStore.getState().setOpen(slot, true)
      })
    }

    expect(screen.getByTestId('drawer-top')).toBeInTheDocument()
    expect(screen.getByTestId('drawer-right')).toBeInTheDocument()
    expect(screen.getByTestId('drawer-bottom')).toBeInTheDocument()
    expect(screen.queryByTestId('drawer-floating')).not.toBeInTheDocument()
    expect(useDrawerStore.getState().states).not.toHaveProperty('floating')
    expect(screen.getByTestId('drawer-statusbar')).toBeInTheDocument()
    expect(screen.getByTestId('drawer-right')).toHaveAttribute('data-r8b-drawer-z-index', '2010')
    expect(screen.getByTestId('drawer-top')).toHaveStyle({ height: '160px' })
    expect(screen.getByTestId('drawer-top-header')).toHaveAttribute('data-drawer-header-layout', 'compact-axis')
    expect(screen.getByTestId('drawer-bottom-header')).toHaveAttribute('data-drawer-header-layout', 'compact-axis')
    expect(screen.getByTestId('drawer-right-header')).toHaveAttribute('data-drawer-header-layout', 'stacked')
    expect(screen.getByTestId('drawer-statusbar')).toHaveAttribute('data-r8b-drawer-chrome', 'compact')
    expect(screen.queryByTestId('drawer-statusbar-close')).not.toBeInTheDocument()
    expect(screen.getByTestId('drawer-statusbar-content')).toHaveClass('overflow-hidden')
    expect(screen.getByTestId('drawer-bottom-content')).toHaveClass('min-h-0', 'overflow-hidden')
    expect(screen.getByTestId('drawer-bottom-content')).not.toHaveClass('overflow-y-auto')
    expect(screen.getByTestId('drawer-top-content')).toHaveClass('min-h-0', 'overflow-y-auto')
    await waitFor(() => expect(screen.getByTestId('drawer-statusbar-content')).toHaveTextContent('CPU25'))
  })

  it('keeps the neutral detail selector detachable without an exact port target', async () => {
    const morphToPopout = vi.fn(async () => ({ popoutId: 'selection' }))
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout } } })
    await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT)
    render(<DrawerHeader slot="right" />)
    const button = screen.getByTestId('morph-to-popout')
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleName(String(i18n.t('drawer.morphToPopout')))
    const reason = String(i18n.t('monitor.port.detail.exactActionUnavailable'))
    expect(button).toHaveAttribute('title', reason)
    expect(button).toHaveAccessibleDescription(reason)

    await act(async () => { await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION) })
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('aria-description')
    await act(async () => { fireEvent.click(button) })
    expect(morphToPopout).toHaveBeenCalledWith('right', BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION, undefined)
  })

  it('keeps a resolved system window local even if the drawer bridge is called directly', async () => {
    const row = {
      hwnd: 4242, pid: 4321, ownerProcessStartedAt: 1000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3,
      title: 'Window S', className: 'Window', processName: 'App', isSystemWindow: true,
      isVisible: true, isMinimized: false, rect: { x: 0, y: 0, width: 640, height: 480 }
    }
    const morphToPopout = vi.fn(async () => ({ popoutId: 'window' }))
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout } } })
    await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW)
    const inventory = useWindowStore.getState()
    inventory.setWindows([row])
    inventory.selectWindow(row.hwnd)
    const view = render(<DrawerHeader slot="right" />)
    const button = screen.getByTestId('morph-to-popout')
    expect.soft(button).toBeDisabled()
    expect.soft(button).toHaveAccessibleDescription(/系统窗口仅/)
    await act(async () => { await useDrawerStore.getState().morphToPopout('right') })
    expect(morphToPopout).not.toHaveBeenCalled()
    view.unmount()
    useWindowStore.setState(useWindowStore.getInitialState())
  })

  it('blocks a retired window at both drawer entry points until a live lease is selected', async () => {
    const row = {
      hwnd: 4242, pid: 4321, ownerProcessStartedAt: 1000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3,
      title: 'Window A', className: 'Window', processName: 'App', isSystemWindow: false,
      isVisible: true, isMinimized: false, rect: { x: 0, y: 0, width: 640, height: 480 }
    }
    const morphToPopout = vi.fn(async () => ({ popoutId: 'window' }))
    Object.assign(window.devhub, { r8: { drawer: { morphToPopout } } })
    await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW)
    const inventory = useWindowStore.getState()
    inventory.setWindows([row])
    inventory.selectWindow(row.hwnd)
    const view = render(<DrawerHeader slot="right" />)
    const button = screen.getByTestId('morph-to-popout')
    expect(button).toBeEnabled()
    act(() => inventory.setWindows([]))
    expect.soft(button).toBeDisabled()
    act(() => inventory.setWindows([{ ...row, windowLeaseId: 4 }]))
    expect.soft(button).toBeDisabled()
    await act(async () => { await useDrawerStore.getState().morphToPopout('right') })
    expect(morphToPopout).not.toHaveBeenCalled()
    act(() => inventory.selectWindow(row.hwnd))
    expect(button).toBeEnabled()
    view.unmount()
    useWindowStore.setState(useWindowStore.getInitialState())
  })

  it('resizes and persists a right drawer through the renderer store bridge', async () => {
    const setState = vi.fn(async (state: unknown) => state)
    Object.assign(window.devhub, {
      r8: {
        drawer: {
          getState: vi.fn(async () => []),
          setState
        },
      command: {
        onEvent: vi.fn()
      },
      processViews: {
        treeChildren: vi.fn()
      }
    }
  })

    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    // DrawerLauncherRail was moved to Sidebar (S1); open drawer via store directly
    await act(async () => {
      await useDrawerStore.getState().setOpen('right', true)
    })
    const handle = screen.getByTestId('drawer-right-resize-handle')

    await act(async () => {
      fireEvent.pointerDown(handle, { clientX: 400, clientY: 10, pointerId: 1 })
    })
    await act(async () => {
      fireEvent.pointerMove(window, { clientX: 300, clientY: 10 })
      fireEvent.pointerUp(window)
    })

    await waitFor(() => expect(setState).toHaveBeenCalled())
    const lastCall = setState.mock.calls.at(-1)?.[0] as { width?: number; size?: number }
    expect(lastCall.size).toBe(460)
    expect(lastCall.width).toBe(460)
  })

  it('lazy loads registered drawer content from the runtime bridge', async () => {
    const listNotifications = vi.fn(async () => [{
      id: 'notification-real-1',
      level: 'INFO',
      source: 'runtime',
      title: '真实通知',
      body: '来自 devhub bridge 的通知记录'
    }])
    Object.assign(window.devhub, {
      r8: {
        drawer: {
          getState: vi.fn(async () => []),
          setState: vi.fn(async (state: unknown) => state)
        },
        notify: {
          list: listNotifications
        },
        command: {
          onEvent: vi.fn()
        },
        processViews: {
          treeChildren: vi.fn()
        }
      }
    })

    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    // DrawerLauncherRail was moved to Sidebar (S1); open drawer via store directly
    await act(async () => {
      await useDrawerStore.getState().setOpen('top', true)
    })

    expect(await screen.findByText('真实通知')).toBeInTheDocument()
    expect(listNotifications).toHaveBeenCalledTimes(1)
    expect(screen.getByText('来自 devhub bridge 的通知记录')).toBeInTheDocument()
    expect(screen.getByText('真实通知').closest('[data-r8b-drawer-lazy-content]')).toHaveAttribute(
      'data-r8b-drawer-lazy-content',
      BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS
    )
  })

  it('renders a neutral boundary for registered content without a dedicated renderer yet', async () => {
    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    // RIGHT detail surfaces now render real embedded views; the neutral boundary
    // only backs unknown / not-yet-bound contentIds (the registry fallback path).
    await act(async () => {
      await useDrawerStore.getState().setContent('right', 'unknown.contentId')
    })

    const unavailable = String(i18n.t('drawer.boundary.unavailable'))
    expect(await screen.findByText(unavailable)).toBeInTheDocument()
    const boundary = screen.getByText(unavailable).closest('[data-r8b-drawer-content-status]')
    expect(boundary).toHaveAttribute('data-r8b-drawer-content-status', 'registered-boundary')
    // And the dev-time placeholder phrasing is gone for good.
    expect(screen.queryByText(/该状态不会生成模拟数据/)).not.toBeInTheDocument()
    expect(screen.queryByText(/尚未暴露该内容源的专用渲染器/)).not.toBeInTheDocument()
  })

  it('embeds the real settings dialog (with theme switcher) in the right drawer', async () => {
    Object.assign(window.devhub, {
      settings: {
        get: vi.fn(async () => null)
      },
      system: {
        getDrives: vi.fn(async () => []),
        getVersion: vi.fn(async () => ({ name: 'DevHub', version: '0.0.0-test', electron: 'test' }))
      },
      r8: {
        drawer: {
          getState: vi.fn(async () => []),
          setState: vi.fn(async (state: unknown) => state)
        },
        statusbar: {
          getConfig: vi.fn(async () => null)
        },
        command: {
          onEvent: vi.fn()
        },
        processViews: {
          treeChildren: vi.fn()
        }
      }
    })

    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    await act(async () => {
      await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.RIGHT_SETTINGS)
    })

    expect(await screen.findByText('外观')).toBeInTheDocument()
    expect(screen.queryByText(/该内容暂不可用/)).not.toBeInTheDocument()
    const settingsDrawer = screen.getByTestId('drawer-right')
    expect(within(settingsDrawer).queryByTestId('settings-close-button')).not.toBeInTheDocument()
    expect(within(settingsDrawer).getAllByTestId('drawer-right-close')).toHaveLength(1)
  })

  it('returns an active BrowserWindow popout into a real drawer slot through the bridge', async () => {
    const now = 1700000000000
    const popout = {
      windowId: 'popout-drawer-return',
      surface: 'port',
      targetId: 'port:3000',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'ownerless' }
      },
      presentationKey: 'port@v1:test',
      targetState: 'resolved',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Port detail BrowserWindow',
      pinned: false,
      bounds: { x: 10, y: 20, width: 420, height: 320 },
      createdAt: now,
      lastInteractedAt: now,
      lastHeartbeatAt: now,
      bridgeState: 'connected'
    } satisfies BrowserPopout
    const drawerState = {
      slot: 'right',
      open: true,
      pinned: false,
      size: 360,
      width: 360,
      contentId: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT,
      scope: 'global',
      updatedAt: now + 1
    } satisfies DrawerState
    const listPopouts = vi.fn()
      .mockResolvedValueOnce([popout])
      .mockResolvedValueOnce([{ ...popout, bridgeState: 'closed' } satisfies BrowserPopout])
    const morphFromPopout = vi.fn(async () => ({ drawerState }))

    Object.assign(window.devhub, {
      r8: {
        drawer: {
          getState: vi.fn(async () => []),
          setState: vi.fn(async (state: unknown) => state),
          morphFromPopout
        },
        popout: {
          list: listPopouts
        },
        command: {
          onEvent: vi.fn()
        },
        processViews: {
          treeChildren: vi.fn()
        }
      }
    })

    render(
      <DrawerProvider>
        <DrawerSystemHost>
          <main data-testid="drawer-main">main</main>
        </DrawerSystemHost>
      </DrawerProvider>
    )

    // Popout Manager is docked in RIGHT; no in-main floating drawer host remains.
    await act(async () => {
      await useDrawerStore.getState().setContent('right', BUILTIN_DRAWER_CONTENTS.POPOUT_MANAGER)
    })

    expect(await screen.findByText('Port detail BrowserWindow')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByTestId('popout-return-drawer-popout-drawer-return'))
    })

    await waitFor(() => expect(morphFromPopout).toHaveBeenCalledWith('popout-drawer-return', 'right'))
    expect(await screen.findByTestId('drawer-right')).toBeInTheDocument()
    expect(screen.getAllByText('端口详情').length).toBeGreaterThan(0)
    expect(screen.queryByText('Port detail BrowserWindow')).not.toBeInTheDocument()
  })
})
