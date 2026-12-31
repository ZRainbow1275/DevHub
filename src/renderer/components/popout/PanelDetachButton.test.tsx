import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createPopoutPresentationKey, type BrowserPopout, type PopoutTarget } from '@shared/schemas/r8-runtime'
import { PanelDetachButton } from './PanelDetachButton'
import i18n from '../../i18n'
import { __resetPanelPopoutListStoreForTests } from '../../stores/panelPopoutListStore'

function renderDetachButton(ui: Parameters<typeof render>[0]) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>)
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

describe('PanelDetachButton', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    __resetPanelPopoutListStoreForTests()
  })

  afterEach(() => {
    act(() => {
      __resetPanelPopoutListStoreForTests()
    })
  })

  it('keeps the explicit independent-window action and reuses its strict canonical key', async () => {
    const identity: PopoutTarget = {
      kind: 'window',
      hwnd: 4321,
      ownerPid: 200,
      ownerProcessStartedAt: 1_700_000_000_000
    }
    const now = 1_700_000_001_000
    const record: BrowserPopout = {
      windowId: 'window-detail-4321',
      surface: 'window-detail',
      targetId: 'hwnd:4321',
      target: identity,
      presentationKey: createPopoutPresentationKey('window-detail', identity),
      mode: 'browserwindow',
      route: '/panel/window-detail',
      title: 'DevHub window detail',
      pinned: false,
      bounds: null,
      createdAt: now,
      lastInteractedAt: now,
      lastHeartbeatAt: now,
      bridgeState: 'connected'
    }
    const initialList = deferred<BrowserPopout[]>()
    const firstRefresh = deferred<BrowserPopout[]>()
    const secondRefresh = deferred<BrowserPopout[]>()
    const firstOpen = deferred<BrowserPopout>()
    const listPopouts = vi.fn()
      .mockReturnValueOnce(initialList.promise)
      .mockReturnValueOnce(firstRefresh.promise)
      .mockReturnValueOnce(secondRefresh.promise)
    const openPopout = vi.fn()
      .mockReturnValueOnce(firstOpen.promise)
    const controlWindow = vi.fn(async (windowId: string, action: 'focus') => ({
      success: true as const,
      windowId,
      action,
      maximized: false
    }))
    Object.assign(window.devhub, {
      r8: {
        panel: { openPopout, listPopouts },
        popout: { controlWindow }
      }
    })

    renderDetachButton(
      <PanelDetachButton
        surface="window-detail"
        target="hwnd:4321"
        targetIdentity={identity}
      />
    )
    await act(async () => {
      initialList.resolve([])
      await initialList.promise
    })
    expect(listPopouts).toHaveBeenCalled()

    await act(async () => {
      screen.getByRole('button', { name: '独立窗口' }).click()
      firstOpen.resolve(record)
      await firstOpen.promise
      await Promise.resolve()
      firstRefresh.resolve([record])
      await firstRefresh.promise
      await Promise.resolve()
    })
    expect(openPopout).toHaveBeenCalledWith('window-detail', 'hwnd:4321', identity)
    expect(screen.getByRole('button', { name: '置前独立窗口' })).toHaveAttribute('data-float-process-model', 'browserwindow')

    await act(async () => {
      screen.getByRole('button', { name: '置前独立窗口' }).click()
      await Promise.resolve()
      secondRefresh.resolve([record])
      await secondRefresh.promise
      await Promise.resolve()
    })
    expect(controlWindow).toHaveBeenCalledWith(record.windowId, 'focus')
    expect(openPopout).toHaveBeenCalledTimes(1)
  })

  it('opens the canonical targetless whole Port surface with its singleton identity', async () => {
    const openPopout = vi.fn(async () => ({}) as BrowserPopout)
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, listPopouts: vi.fn(async () => []) } }
    })

    renderDetachButton(
      <PanelDetachButton
        surface="port-full"
        testId="port-full-independent-window"
      />
    )

    fireEvent.click(await screen.findByTestId('port-full-independent-window'))

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith(
      'port-full',
      'r8-panel-port-full',
      { kind: 'singleton', surface: 'port-full' }
    ))
  })

  it('preserves the source-side independent-window close action with a truthful label', async () => {
    const identity: PopoutTarget = {
      kind: 'window',
      hwnd: 4321,
      ownerPid: 200,
      ownerProcessStartedAt: 1_700_000_000_000
    }
    const now = 1_700_000_001_000
    const record: BrowserPopout = {
      windowId: 'window-detail-4321',
      surface: 'window-detail',
      targetId: 'hwnd:4321',
      target: identity,
      presentationKey: createPopoutPresentationKey('window-detail', identity),
      mode: 'browserwindow',
      route: '/panel/window-detail',
      title: 'DevHub window detail',
      pinned: false,
      bounds: null,
      createdAt: now,
      lastInteractedAt: now,
      lastHeartbeatAt: now,
      bridgeState: 'connected'
    }
    const openPopout = vi.fn()
    const closePopout = vi.fn(async () => ({ success: true, windowId: record.windowId }))
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, closePopout, listPopouts: vi.fn(async () => [record]) } }
    })

    renderDetachButton(
      <PanelDetachButton
        surface="window-detail"
        target="hwnd:4321"
        targetIdentity={identity}
        activeMode="close"
      />
    )

    const closeButton = await screen.findByRole('button', { name: '关闭独立窗口' })
    expect(closeButton).toHaveAttribute('title', '只关闭这个独立窗口，不停止其内容或任务。')
    expect(closeButton).not.toHaveTextContent('关闭独立窗口')
    fireEvent.click(closeButton)

    await waitFor(() => expect(closePopout).toHaveBeenCalledWith(record.windowId))
    expect(openPopout).not.toHaveBeenCalled()
  })

  it('reports an unavailable independent-window bridge in the active locale without changing presentation state', async () => {
    await i18n.changeLanguage('en-US')
    const emit = vi.fn(async () => ({ success: true, id: 'n1', deduped: false, occurrenceCount: 1 }))
    Object.assign(window.devhub, { r8: { notify: { emit } } })
    const identity: PopoutTarget = {
      kind: 'window',
      hwnd: 4321,
      ownerPid: 200,
      ownerProcessStartedAt: 1_700_000_000_000
    }

    renderDetachButton(
      <PanelDetachButton
        surface="window-detail"
        target="hwnd:4321"
        targetIdentity={identity}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Independent window' }))

    await waitFor(() => expect(emit).toHaveBeenCalledWith({
      level: 'ERROR',
      source: 'system',
      title: 'Independent window action failed',
      body: 'Panel window-detail (hwnd:4321) could not open the independent window: panel popout bridge unavailable'
    }))
  })

  it('does not bind a weak legacy PID record to a current generation-safe process target', async () => {
    const identity: PopoutTarget = {
      kind: 'process',
      pid: 4321,
      processStartedAt: 1_700_000_000_000
    }
    const now = 1_700_000_001_000
    const legacyRecord: BrowserPopout = {
      windowId: 'legacy-process-4321',
      surface: 'process',
      targetId: 'pid:4321',
      targetState: 'unresolved',
      mode: 'browserwindow',
      route: '/monitor',
      title: 'Legacy process 4321',
      pinned: false,
      bounds: null,
      createdAt: now,
      lastInteractedAt: now,
      lastHeartbeatAt: now,
      bridgeState: 'connected'
    }
    const openPopout = vi.fn(async () => legacyRecord)
    const closePopout = vi.fn(async () => ({ success: true, windowId: legacyRecord.windowId }))
    Object.assign(window.devhub, {
      r8: { panel: { openPopout, closePopout, listPopouts: vi.fn(async () => [legacyRecord]) } }
    })

    renderDetachButton(
      <PanelDetachButton
        surface="process"
        target="pid:4321"
        targetIdentity={identity}
        activeMode="close"
      />
    )

    const openButton = await screen.findByRole('button', { name: '独立窗口' })
    expect(openButton).toHaveAttribute('data-r8c-panel-detach-state', 'idle')
    fireEvent.click(openButton)

    await waitFor(() => expect(openPopout).toHaveBeenCalledWith('process', 'pid:4321', identity))
    expect(closePopout).not.toHaveBeenCalled()
  })

  it('keeps a weak independent target on the existing path instead of opening a BrowserWindow', () => {
    const openPopout = vi.fn()
    Object.assign(window.devhub, { r8: { panel: { openPopout } } })

    renderDetachButton(
      <PanelDetachButton
        surface="window-detail"
        target="hwnd:4321"
      />
    )
    act(() => fireEvent.click(screen.getByRole('button', { name: '独立窗口' })))

    expect(openPopout).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '无法安全识别目标，已保留原路径。' })).toHaveTextContent('身份待确认')
  })
})
