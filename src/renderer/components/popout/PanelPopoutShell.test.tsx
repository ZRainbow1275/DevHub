import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PopoutHandoffState } from '@shared/schemas/r8-runtime'
import { DEFAULT_PORT_POPOUT_SYNC_POLICY } from '@shared/types'
import {
  PanelPopoutShell,
  panelPopoutUsesScanner,
  readPanelPopoutHandoffState,
  readPanelPopoutSurface,
  readPanelPopoutTarget
} from './PanelPopoutShell'

vi.mock('../../hooks/usePopoutThemeBridge', () => ({ usePopoutThemeBridge: () => undefined }))
vi.mock('../../hooks/useScannerRuntime', () => ({ useScannerRuntime: () => undefined }))
vi.mock('./PanelPopoutTitleBar', () => ({
  PanelPopoutTitleBar: ({ onReturnToMain }: { onReturnToMain?: () => Promise<void> }) => onReturnToMain
    ? <button type="button" data-testid="mock-return-to-main" onClick={() => void onReturnToMain()}>return</button>
    : null
}))
vi.mock('../monitor/PortView', () => ({
  PortView: ({ onContentReady }: { onContentReady?: () => void }) => (
    <button type="button" data-testid="hydrate-port-full" onClick={onContentReady}>hydrate whole port</button>
  ),
  PortDetailPopoutView: ({
    initialTarget,
    onContentReady
  }: {
    initialTarget?: { targetIdentity?: { kind?: string } } | null
    onContentReady?: () => void
  }) => (
    <div data-testid="mock-port-detail" data-target-kind={initialTarget?.targetIdentity?.kind ?? ''}>
      <button type="button" data-testid="hydrate-port-detail" onClick={onContentReady}>hydrate</button>
    </div>
  )
}))
vi.mock('../monitor/ProcessView', () => ({
  ProcessView: ({ initialTarget }: { initialTarget?: { targetIdentity?: { kind?: string } } | null }) => (
    <div data-testid="mock-process-view" data-target-kind={initialTarget?.targetIdentity?.kind ?? ''} />
  )
}))
vi.mock('../monitor/ProcessDetailPopoutView', () => ({
  ProcessDetailPopoutView: ({ initialTarget }: { initialTarget?: { targetIdentity?: { kind?: string; pid?: number } } | null }) => (
    <div
      data-testid="mock-process-detail"
      data-target-kind={initialTarget?.targetIdentity?.kind ?? ''}
      data-target-pid={initialTarget?.targetIdentity?.kind === 'process' ? initialTarget.targetIdentity.pid : ''}
    />
  )
}))
vi.mock('../drawer/DrawerPopoutView', () => ({
  DrawerPopoutView: ({
    initialHandoffState,
    onContentReady
  }: {
    initialHandoffState?: PopoutHandoffState | null
    onContentReady?: () => void
  }) => (
    <div
      data-testid="mock-drawer-popout"
      data-session-id={initialHandoffState?.kind === 'drawer'
        && initialHandoffState.terminalSelection
        && 'kind' in initialHandoffState.terminalSelection
        && initialHandoffState.terminalSelection.kind === 'managed-shell'
        ? initialHandoffState.terminalSelection.managedSessionId ?? ''
        : ''}
    >
      <button type="button" data-testid="hydrate-drawer-content" onClick={onContentReady}>hydrate</button>
    </div>
  )
}))
vi.mock('../dashboard/WidgetDetachView', () => ({
  WidgetDetachView: ({ onContentReady }: { onContentReady?: () => void }) => (
    <button type="button" data-testid="hydrate-widget-content" onClick={onContentReady}>hydrate</button>
  )
}))

function setSearch(search: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { search } as Location
  })
}

function installSelfContext(input: {
  windowId: string
  surface: 'port' | 'port-full' | 'drawer' | 'dashboard-widget' | 'process' | 'process-detail'
  target: unknown
  handoffState?: PopoutHandoffState
}) {
  const getSelfContext = vi.fn(async () => ({
    windowId: input.windowId,
    surface: input.surface,
    targetId: `runtime:${input.windowId}`,
    target: input.target,
    targetState: 'resolved',
    handoffState: input.handoffState,
    mode: 'browserwindow' as const,
    route: '/panel',
    title: 'Detached panel',
    pinned: false,
    bounds: null,
    createdAt: 1,
    bridgeState: 'pending' as const
  }))
  const currentR8 = window.devhub.r8
  Object.assign(window.devhub, {
    r8: {
      ...(currentR8 ?? {}),
      popout: { ...(currentR8?.popout ?? {}), getSelfContext }
    }
  })
  return getSelfContext
}

function setTerminalDrawerPopoutSearch() {
  const popoutId = 'popout-drawer-return'
  const target = { kind: 'drawer' as const, contentId: 'terminal' as const }
  const handoffState = {
    schemaVersion: 1 as const,
    kind: 'drawer' as const,
    state: {
      slot: 'bottom' as const,
      open: true,
      pinned: false,
      contentId: 'terminal' as const,
      scope: 'project' as const,
      updatedAt: 123
    }
  }
  setSearch(`?${new URLSearchParams({
    r8PanelPopout: 'drawer',
    r8Popout: popoutId,
    surface: 'drawer'
  }).toString()}`)
  installSelfContext({ windowId: popoutId, surface: 'drawer', target, handoffState })
  return { handoffState, popoutId, target }
}

describe('PanelPopoutShell query-param reading', () => {
  const originalLocation = window.location
  const originalR8 = window.devhub.r8

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    Object.assign(window.devhub, { r8: originalR8 })
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  })

  it('reads registered panel + detail surfaces from r8PanelPopout', () => {
    setSearch('?r8PanelPopout=process')
    expect(readPanelPopoutSurface()).toBe('process')

    setSearch('?r8PanelPopout=process-detail')
    expect(readPanelPopoutSurface()).toBe('process-detail')

    setSearch('?r8PanelPopout=port-full')
    expect(readPanelPopoutSurface()).toBe('port-full')

    setSearch('?r8PanelPopout=monitor-full')
    expect(readPanelPopoutSurface()).toBe('monitor-full')

    setSearch('?r8PanelPopout=port-detail&target=port:8080')
    expect(readPanelPopoutSurface()).toBe('port-detail')
  })

  it('reads PR3 surfaces without trusting target identity from the URL', () => {
    setSearch('?r8PanelPopout=dashboard-widget&target=widgetId:widget-process-summary')
    expect(readPanelPopoutSurface()).toBe('dashboard-widget')
    expect(readPanelPopoutTarget()).toBeNull()

    setSearch('?r8PanelPopout=monitor-toolbar&target=toolbarId:monitor-quick')
    expect(readPanelPopoutSurface()).toBeNull()
    expect(readPanelPopoutTarget()).toBeNull()
  })

  it('returns null for unregistered surfaces', () => {
    setSearch('?r8PanelPopout=port')
    expect(readPanelPopoutSurface()).toBeNull()

    setSearch('')
    expect(readPanelPopoutSurface()).toBeNull()
  })

  it('never parses detach identity from the target query param', () => {
    setSearch('?r8PanelPopout=process-detail&target=pid:1234')
    expect(readPanelPopoutTarget()).toBeNull()

    setSearch('?r8PanelPopout=process')
    expect(readPanelPopoutTarget()).toBeNull()
  })

  it('hydrates a whole-process singleton from sender-bound self context without requiring a detail target', async () => {
    setSearch('?r8PanelPopout=process&r8Popout=popout-process-whole&surface=process')
    installSelfContext({
      windowId: 'popout-process-whole',
      surface: 'process',
      target: { kind: 'singleton', surface: 'process' }
    })

    render(<PanelPopoutShell surface="process" />)

    expect(await screen.findByTestId('mock-process-view')).toHaveAttribute('data-target-kind', '')
    expect(screen.queryByText('正在验证独立窗上下文…')).not.toBeInTheDocument()
  })

  it('hydrates whole Port only from its sender-bound port-full singleton context', async () => {
    setSearch('?r8PanelPopout=port-full&r8Popout=popout-port-whole&surface=port-full&target=port:6110')
    installSelfContext({
      windowId: 'popout-port-whole',
      surface: 'port-full',
      target: { kind: 'singleton', surface: 'port-full' }
    })

    render(<PanelPopoutShell surface="port-full" />)

    fireEvent.click(await screen.findByTestId('hydrate-port-full'))
    expect(await screen.findByTestId('panel-popout-content-ready'))
      .toHaveAttribute('data-r8-content-surface', 'port-full')
    expect(readPanelPopoutTarget()).toBeNull()
  })

  it('hydrates an exact process detail target on the process-detail surface', async () => {
    setSearch('?r8PanelPopout=process-detail&r8Popout=popout-process-detail&surface=process-detail')
    installSelfContext({
      windowId: 'popout-process-detail',
      surface: 'process-detail',
      target: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
    })

    render(<PanelPopoutShell surface="process-detail" />)

    expect(await screen.findByTestId('mock-process-detail'))
      .toHaveAttribute('data-target-kind', 'process')
    expect(screen.getByTestId('mock-process-detail')).toHaveAttribute('data-target-pid', '4242')
  })

  it('ignores both canonical and legacy target bodies in the URL', () => {
    const target = {
      kind: 'process',
      pid: 1234,
      processStartedAt: 1_700_000_000_000
    }
    setSearch(`?r8PanelPopout=process-detail&target=pid:9999&r8PopoutTarget=${encodeURIComponent(JSON.stringify(target))}`)
    expect(readPanelPopoutTarget()).toBeNull()

    setSearch('?r8PanelPopout=process-detail&target=pid:9999&r8PopoutTarget=%7Bbad-json')
    expect(readPanelPopoutTarget()).toBeNull()
  })

  it('hydrates scanner data for live detail drawers and not utility drawers', () => {
    expect(panelPopoutUsesScanner('monitor-full')).toBe(true)
    expect(panelPopoutUsesScanner('port-full')).toBe(true)
    expect(panelPopoutUsesScanner('dashboard')).toBe(true)
    expect(panelPopoutUsesScanner('dashboard-widget')).toBe(true)
    expect(panelPopoutUsesScanner('ai-task-detail')).toBe(false)
    expect(panelPopoutUsesScanner('drawer')).toBe(false)
    for (const contentId of [
      'monitor.port-detail',
      'monitor.process-detail',
      'monitor.window-detail',
      'ai-task.detail'
    ] as const) {
      expect(panelPopoutUsesScanner('drawer', {
        kind: 'contentId',
        value: contentId,
        targetIdentity: { kind: 'drawer', contentId }
      })).toBe(true)
    }
    expect(panelPopoutUsesScanner('drawer', {
      kind: 'contentId',
      value: 'terminal',
      targetIdentity: { kind: 'drawer', contentId: 'terminal' }
    })).toBe(false)
  })

  it('never hydrates drawer handoff state from the URL', () => {
    const target = { kind: 'drawer' as const, contentId: 'notifications.top' as const }
    const handoffState = {
      schemaVersion: 1 as const,
      kind: 'drawer' as const,
      state: {
        slot: 'floating' as const,
        open: true,
        pinned: true,
        contentId: 'notifications.top' as const,
        scope: 'global' as const,
        size: 320,
        width: 320,
        zIndex: 4000,
        updatedAt: 123
      }
    }
    setSearch(`?r8PanelPopout=drawer&r8PopoutTarget=${encodeURIComponent(JSON.stringify(target))}&r8PopoutHandoffState=${encodeURIComponent(JSON.stringify(handoffState))}`)
    expect(readPanelPopoutHandoffState()).toBeNull()

    setSearch(`?r8PanelPopout=drawer&r8PopoutTarget=${encodeURIComponent(JSON.stringify(target))}&r8PopoutHandoffState=${encodeURIComponent(JSON.stringify({
      ...handoffState,
      state: { ...handoffState.state, contentId: 'terminal' }
    }))}`)
    expect(readPanelPopoutHandoffState()).toBeNull()

    setSearch('?r8PanelPopout=drawer&target=contentId:notifications.top&r8PopoutHandoffState=%7Bbad-json')
    expect(readPanelPopoutHandoffState()).toBeNull()
  })

  it('never hydrates promoted port handoff state from the URL', () => {
    const target = {
      kind: 'port' as const,
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1',
      port: 6101,
      owner: { kind: 'process' as const, pid: 2101, processStartedAt: 12_345 }
    }
    const handoffState = {
      schemaVersion: 1 as const,
      kind: 'port-floating' as const,
      trigger: 'click' as const,
      minimized: false,
      themeIsolated: true,
      syncPolicy: DEFAULT_PORT_POPOUT_SYNC_POLICY
    }
    setSearch(`?${new URLSearchParams({
      r8PanelPopout: 'port-detail',
      r8PopoutTarget: JSON.stringify(target),
      r8PopoutHandoffState: JSON.stringify(handoffState)
    }).toString()}`)
    expect(readPanelPopoutHandoffState()).toBeNull()

    setSearch(`?${new URLSearchParams({
      r8PanelPopout: 'process-detail',
      r8PopoutTarget: JSON.stringify({ kind: 'process', pid: 2101, processStartedAt: 12_345 }),
      r8PopoutHandoffState: JSON.stringify(handoffState)
    }).toString()}`)
    expect(readPanelPopoutHandoffState()).toBeNull()
  })

  it('rejects a legacy port-floating self context instead of hydrating it in the canonical port detail', async () => {
    const target = {
      kind: 'port' as const,
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1',
      port: 6101,
      owner: { kind: 'process' as const, pid: 2101, processStartedAt: 12_345 }
    }
    const handoffState = {
      schemaVersion: 1 as const,
      kind: 'port-floating' as const,
      trigger: 'click' as const,
      minimized: false,
      themeIsolated: false,
      syncPolicy: DEFAULT_PORT_POPOUT_SYNC_POLICY
    }
    setSearch(`?${new URLSearchParams({
      r8PanelPopout: 'port-detail',
      surface: 'port',
      r8Popout: 'popout-port-1'
    }).toString()}`)
    installSelfContext({
      windowId: 'popout-port-1',
      surface: 'port',
      target,
      handoffState
    })
    render(<PanelPopoutShell surface="port-detail" />)

    await waitFor(() => expect(
      screen.getAllByRole('status').some(element => element.textContent?.includes('E_VALIDATION:popout handoff context'))
    ).toBe(true))
    expect(screen.queryByTestId('mock-port-detail')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mock-return-to-main')).not.toBeInTheDocument()
  })

  it('returns a detached drawer to its exact popout id and original slot', async () => {
    const { handoffState, popoutId } = setTerminalDrawerPopoutSearch()
    const morphFromPopout = vi.fn(async () => ({ drawerState: handoffState.state }))
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: {
        ...(currentR8 ?? {}),
        drawer: { ...(currentR8?.drawer ?? {}), morphFromPopout }
      }
    })

    render(<PanelPopoutShell surface="drawer" />)
    fireEvent.click(await screen.findByTestId('mock-return-to-main'))

    await waitFor(() => expect(morphFromPopout).toHaveBeenCalledWith(popoutId, 'bottom'))
  })

  it('rejects a legacy floating drawer handoff instead of reopening it or returning it to a docked slot', async () => {
    const popoutId = 'popout-drawer-legacy-floating'
    setSearch(`?r8PanelPopout=drawer&r8Popout=${popoutId}&surface=drawer`)
    installSelfContext({
      windowId: popoutId,
      surface: 'drawer',
      target: { kind: 'drawer', contentId: 'notifications.top' },
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'floating',
          open: true,
          pinned: true,
          contentId: 'notifications.top',
          scope: 'global',
          size: 320,
          width: 320,
          zIndex: 4000,
          updatedAt: 123
        }
      }
    })
    const morphFromPopout = vi.fn()
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: { ...(currentR8 ?? {}), drawer: { ...(currentR8?.drawer ?? {}), morphFromPopout } }
    })

    render(<PanelPopoutShell surface="drawer" />)

    await waitFor(() => expect(
      screen.getAllByRole('status').some(element => element.textContent?.includes('E_VALIDATION:popout handoff context'))
    ).toBe(true))
    expect(screen.queryByTestId('mock-drawer-popout')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mock-return-to-main')).not.toBeInTheDocument()
    expect(morphFromPopout).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'is unavailable', getSelfContext: undefined, error: /无法安全识别目标|target identity could not be verified/ },
    {
      name: 'rejects the sender',
      getSelfContext: vi.fn(async () => { throw new Error('E_FORBIDDEN:popout self context sender') }),
      error: 'E_FORBIDDEN:popout self context sender'
    }
  ])('surfaces the existing handoff error when sender-bound self context $name', async ({ getSelfContext, error }) => {
    setSearch('?r8PanelPopout=drawer&r8Popout=untrusted-query-id&surface=drawer')
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: {
        ...(currentR8 ?? {}),
        popout: { ...(currentR8?.popout ?? {}), getSelfContext }
      }
    })

    render(<PanelPopoutShell surface="drawer" />)

    expect(await screen.findByText(error)).toBeInTheDocument()
    expect(screen.queryByTestId('mock-drawer-popout')).not.toBeInTheDocument()
  })

  it('shows the existing handoff error when the drawer return API is unavailable', async () => {
    const { popoutId } = setTerminalDrawerPopoutSearch()
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: { ...(currentR8 ?? {}), drawer: undefined }
    })

    render(<PanelPopoutShell surface="drawer" />)
    fireEvent.click(await screen.findByTestId('mock-return-to-main'))

    expect(await screen.findByRole('status')).toHaveTextContent(popoutId)
  })

  it('shows the existing handoff error when the drawer return transaction fails', async () => {
    setTerminalDrawerPopoutSearch()
    const morphFromPopout = vi.fn(async () => {
      throw new Error('drawer return failed')
    })
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: {
        ...(currentR8 ?? {}),
        drawer: { ...(currentR8?.drawer ?? {}), morphFromPopout }
      }
    })

    render(<PanelPopoutShell surface="drawer" />)
    fireEvent.click(await screen.findByTestId('mock-return-to-main'))

    expect(await screen.findByRole('status')).toHaveTextContent('drawer return failed')
  })

  it('snapshots the initial drawer handoff across parent rerenders', async () => {
    const target = { kind: 'drawer' as const, contentId: 'terminal' as const }
    const buildHandoff = (managedSessionId: string) => {
      const handoffState = {
        schemaVersion: 1 as const,
        kind: 'drawer' as const,
        state: {
          slot: 'bottom' as const,
          open: true,
          pinned: false,
          contentId: 'terminal' as const,
          scope: 'project' as const,
          updatedAt: 123
        },
        terminalSelection: {
          kind: 'managed-shell' as const,
          managedSessionId,
          cwd: 'D:/project',
          cwdSource: 'explicit' as const,
          shell: 'default' as const,
          view: 'terminal' as const
        }
      }
      return handoffState
    }
    const firstSessionId = '11111111-1111-4111-8111-111111111111'
    const popoutId = 'popout-drawer-snapshot'
    setSearch(`?${new URLSearchParams({ r8PanelPopout: 'drawer', r8Popout: popoutId, surface: 'drawer' }).toString()}`)
    const getSelfContext = installSelfContext({
      windowId: popoutId,
      surface: 'drawer',
      target,
      handoffState: buildHandoff(firstSessionId)
    })
    const view = render(<PanelPopoutShell surface="drawer" />)
    expect(await screen.findByTestId('mock-drawer-popout')).toHaveAttribute('data-session-id', firstSessionId)

    const firstContext = await getSelfContext.mock.results[0]!.value as Awaited<ReturnType<typeof getSelfContext>>
    getSelfContext.mockResolvedValue({
      ...firstContext,
      handoffState: buildHandoff('22222222-2222-4222-8222-222222222222')
    })
    view.rerender(<PanelPopoutShell surface="drawer" />)

    expect(screen.getByTestId('mock-drawer-popout')).toHaveAttribute('data-session-id', firstSessionId)
    expect(getSelfContext).toHaveBeenCalledOnce()
  })

  it('acknowledges a drawer transaction only after matching content hydration and two paints', async () => {
    const target = { kind: 'drawer' as const, contentId: 'notifications.top' as const }
    const handoffState = {
      schemaVersion: 1 as const,
      kind: 'drawer' as const,
      state: {
        slot: 'top' as const,
        open: true,
        pinned: false,
        contentId: 'notifications.top' as const,
        scope: 'global' as const,
        updatedAt: 123
      }
    }
    const params = new URLSearchParams({
      r8PanelPopout: 'drawer',
      r8Popout: 'popout-drawer-1',
      surface: 'drawer',
      r8HandoffTransaction: '11111111-1111-4111-8111-111111111111',
      r8HandoffNonce: '22222222-2222-4222-8222-222222222222',
      r8HandoffRevision: '7',
      r8HandoffHash: 'a'.repeat(64)
    })
    setSearch(`?${params.toString()}`)
    const bridgeMessage = vi.fn(async () => ({ success: true }))
    installSelfContext({
      windowId: 'popout-drawer-1',
      surface: 'drawer',
      target,
      handoffState
    })
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: {
        ...(currentR8 ?? {}),
        popout: { ...(currentR8?.popout ?? {}), bridgeMessage }
      }
    })
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.push(callback)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)

    render(<PanelPopoutShell surface="drawer" />)
    expect(screen.queryByTestId('panel-popout-content-ready')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByTestId('hydrate-drawer-content'))
    expect(await screen.findByTestId('panel-popout-content-ready'))
      .toHaveAttribute('data-r8-content-surface', 'drawer')
    await waitFor(() => expect(frames).toHaveLength(1))
    expect(bridgeMessage).not.toHaveBeenCalled()

    act(() => frames.shift()?.(10))
    expect(frames).toHaveLength(1)
    act(() => frames.shift()?.(20))
    await waitFor(() => expect(bridgeMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'content-ready',
      windowId: 'popout-drawer-1',
      handoffRevision: 7,
      handoffHash: 'a'.repeat(64)
    })))
  })

  it('never acknowledges a non-drawer transaction before its real content reports ready', async () => {
    const params = new URLSearchParams({
      r8PanelPopout: 'dashboard-widget',
      r8Popout: 'popout-widget-1',
      surface: 'dashboard-widget',
      r8HandoffTransaction: '33333333-3333-4333-8333-333333333333',
      r8HandoffNonce: '44444444-4444-4444-8444-444444444444',
      r8HandoffRevision: '3',
      r8HandoffHash: 'b'.repeat(64)
    })
    setSearch(`?${params.toString()}`)
    const bridgeMessage = vi.fn(async () => ({ success: true }))
    installSelfContext({
      windowId: 'popout-widget-1',
      surface: 'dashboard-widget',
      target: { kind: 'dashboard-widget', instanceId: 'widget-process-summary', widgetId: 'process-summary' }
    })
    const currentR8 = window.devhub.r8
    Object.assign(window.devhub, {
      r8: {
        ...(currentR8 ?? {}),
        popout: { ...(currentR8?.popout ?? {}), bridgeMessage }
      }
    })
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.push(callback)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)

    render(<PanelPopoutShell surface="dashboard-widget" />)
    await screen.findByTestId('hydrate-widget-content')
    expect(screen.queryByTestId('panel-popout-content-ready')).not.toBeInTheDocument()
    expect(frames).toHaveLength(0)
    expect(bridgeMessage).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('hydrate-widget-content'))
    expect(await screen.findByTestId('panel-popout-content-ready'))
      .toHaveAttribute('data-r8-content-surface', 'dashboard-widget')
    await waitFor(() => expect(frames).toHaveLength(1))
    act(() => frames.shift()?.(10))
    act(() => frames.shift()?.(20))
    await waitFor(() => expect(bridgeMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'content-ready',
      windowId: 'popout-widget-1',
      handoffRevision: 3,
      handoffHash: 'b'.repeat(64)
    })))
  })
})
