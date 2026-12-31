import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { DrawerSystemHost } from './DrawerSystemHost'
import { createDefaultDrawerStateMap } from './drawer-model'
import { useDrawerStore } from '../../stores/drawerStore'
import { SettingsDialog } from '../settings/SettingsDialog'
import { AnnouncementProvider } from '../a11y/AnnouncementProvider'
import { LocaleProvider } from '../i18n/LocaleProvider'

const owners = vi.hoisted(() => ({ mounts: vi.fn(), unmounts: vi.fn() }))
vi.mock('./DrawerContentRegistry', async () => {
  const { useEffect } = await import('react')
  return { DrawerContentRegistry: ({ slot }: { slot: string }) => {
    useEffect(() => {
      owners.mounts(slot)
      return () => owners.unmounts(slot)
    }, [slot])
    return <input aria-label={`${slot} resident input`} defaultValue="retained" />
  } }
})

let resize: (() => void) | undefined
let width = 1600
let height = 1000

beforeEach(() => {
  width = 1600
  height = 1000
  resize = undefined
  owners.mounts.mockClear()
  owners.unmounts.mockClear()
  delete (window.devhub as { r8?: unknown }).r8
  useDrawerStore.setState({ states: createDefaultDrawerStateMap(1), foregroundSlot: null })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({})
  }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
})

async function openDrawers() {
  await act(async () => {
    const store = useDrawerStore.getState()
    await store.setOpen('top', true)
    await store.setOpen('right', true)
    await store.setOpen('bottom', true)
  })
}

describe('R36.1 joint drawer presentation', () => {
  it('keeps the main floor and protects shared corners using the uncompressed business frame', async () => {
    render(<DrawerSystemHost><main>business pane</main></DrawerSystemHost>)
    await openDrawers()
    await act(async () => { await useDrawerStore.getState().setPinned('top', true) })
    width = 1000
    height = 650
    act(() => resize?.())

    const host = screen.getByTestId('drawer-system-host')
    expect(host.style.getPropertyValue('--drawer-right')).toBe('360px')
    expect(host.style.getPropertyValue('--drawer-top')).toBe('160px')
    expect(host.style.getPropertyValue('--drawer-bottom')).toBe('130px')
    expect(screen.getByTestId('drawer-right')).toHaveStyle({ top: '160px', bottom: '130px' })
    expect(useDrawerStore.getState().states.bottom.size).toBe(360)
    expect(useDrawerStore.getState().states.top.pinned).toBe(true)
  })

  it('overlays without consuming the small pane, switches front, preserves owners and restores focus', async () => {
    const result = render(<><button type="button">launcher</button><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    screen.getByRole('button', { name: 'launcher' }).focus()
    await openDrawers()
    const input = screen.getByRole('textbox', { name: 'bottom resident input' })
    fireEvent.change(input, { target: { value: 'live terminal input' } })
    width = 500
    height = 330
    act(() => resize?.())

    const host = screen.getByTestId('drawer-system-host')
    expect(host.style.getPropertyValue('--drawer-right')).toBe('0px')
    expect(host.style.getPropertyValue('--drawer-top')).toBe('0px')
    expect(host.style.getPropertyValue('--drawer-bottom')).toBe('0px')
    expect(screen.getByTestId('drawer-bottom')).toHaveAttribute('data-drawer-presentation', 'overlay')
    expect(screen.getByTestId('drawer-top')).toHaveAttribute('inert')
    expect(screen.getByTestId('drawer-bottom-close')).toHaveFocus()

    act(() => useDrawerStore.getState().focusSlot('top'))
    expect(screen.getByTestId('drawer-top-close')).toHaveFocus()
    expect(screen.getByTestId('drawer-bottom')).toHaveAttribute('inert')
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(useDrawerStore.getState().states.top.open).toBe(false)
    const foreground = result.container.querySelector('[data-drawer-presentation="overlay"]:not([inert])')
    expect(foreground?.querySelector('[data-testid$="-close"]')).toHaveFocus()
    await act(async () => {
      await useDrawerStore.getState().setOpen('right', false)
      await useDrawerStore.getState().setOpen('bottom', false)
    })
    expect(screen.getByRole('button', { name: 'launcher' })).toHaveFocus()
    expect(owners.mounts.mock.calls).toEqual([['top'], ['right'], ['bottom']])
    expect(owners.unmounts.mock.calls).toHaveLength(3)
    result.unmount()
  })

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])('retries foreground focus (first frame still hidden: %s, new external focus: %s)', async (hiddenFirstFrame, externalFocus) => {
    width = 500
    height = 330
    render(<><button type="button">launcher</button><button type="button">settings</button><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    const launcher = screen.getByRole('button', { name: 'launcher' })
    const settings = screen.getByRole('button', { name: 'settings' })
    launcher.focus()
    await openDrawers()
    const close = screen.getByTestId('drawer-right-close')
    const drawer = screen.getByTestId('drawer-right')
    expect(drawer).toHaveAttribute('inert')

    const focus = vi.spyOn(close, 'focus').mockImplementationOnce(() => undefined)
    const schedule = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(17)
    try {
      launcher.focus()
      act(() => useDrawerStore.getState().focusSlot('right'))
      expect(drawer).not.toHaveAttribute('inert')
      expect(focus).toHaveBeenCalledTimes(1)
      expect(launcher).toHaveFocus()
      expect(schedule).toHaveBeenCalledTimes(1)

      if (hiddenFirstFrame) drawer.style.visibility = 'hidden'
      if (externalFocus && !hiddenFirstFrame) settings.focus()
      act(() => schedule.mock.calls[0]?.[0](0))
      if (hiddenFirstFrame) {
        expect(launcher).toHaveFocus()
        expect(focus).toHaveBeenCalledTimes(1)
        expect(schedule).toHaveBeenCalledTimes(2)
        drawer.style.removeProperty('visibility')
        if (externalFocus) settings.focus()
        act(() => schedule.mock.calls[1]?.[0](0))
      }
      expect(externalFocus ? settings : close).toHaveFocus()
      expect(focus).toHaveBeenCalledTimes(externalFocus ? 1 : 2)
    } finally {
      schedule.mockRestore()
      focus.mockRestore()
    }
  })

  it.each([
    ['hidden', ''],
    ['aria-hidden', 'true'],
    ['inert', ''],
    ['style', 'display: none'],
    ['style', 'visibility: hidden'],
  ])('ignores a resident modal under %s=%s and restores focus on Escape', async (attribute, value) => {
    width = 500
    height = 330
    render(<><button type="button">launcher</button><div data-testid="resident-modal-container"><div role="dialog" aria-modal="true" data-testid="resident-modal"><input defaultValue="resident modal state" /></div></div><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    const resident = screen.getByTestId('resident-modal')
    screen.getByTestId('resident-modal-container').setAttribute(attribute, value)
    const input = resident.querySelector('input')
    if (!input) throw new Error('resident fixture input missing')
    input.value = 'kept while hidden'
    const launcher = screen.getByRole('button', { name: 'launcher' })
    launcher.focus()
    await act(async () => { await useDrawerStore.getState().setOpen('right', true) })
    const main = screen.getByTestId('drawer-system-host').querySelector('.r8-drawer-main')
    expect(main).toHaveAttribute('inert')
    expect(screen.getByTestId('drawer-right-close')).toHaveFocus()

    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })

    expect(useDrawerStore.getState().states.right.open).toBe(false)
    expect(main).not.toHaveAttribute('inert')
    expect(launcher).toHaveFocus()
    expect(screen.getByTestId('resident-modal')).toBe(resident)
    expect(resident.querySelector('input')).toBe(input)
    expect(input).toHaveValue('kept while hidden')
  })

  it('lets a visible modal own Escape even when an earlier resident modal is hidden', async () => {
    width = 500
    height = 330
    render(<><div hidden><div role="dialog" aria-modal="true">hidden resident</div></div><div role="dialog" aria-modal="true">visible modal</div><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    await act(async () => { await useDrawerStore.getState().setOpen('right', true) })
    expect(screen.getByTestId('drawer-right-close')).toHaveFocus()

    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })

    expect(useDrawerStore.getState().states.right.open).toBe(true)
    expect(screen.getByTestId('drawer-system-host').querySelector('.r8-drawer-main')).toHaveAttribute('inert')
    expect(screen.getByTestId('drawer-right-close')).toHaveFocus()
  })

  it('does not remount resident contents while narrowing and returning to docked presentation', async () => {
    render(<DrawerSystemHost><main>business pane</main></DrawerSystemHost>)
    await openDrawers()
    const input = screen.getByRole('textbox', { name: 'bottom resident input' })
    fireEvent.change(input, { target: { value: 'kept across resize' } })
    input.focus()
    width = 400
    height = 300
    act(() => resize?.())
    expect(input).toHaveFocus()
    width = 1600
    height = 1000
    act(() => resize?.())
    expect(screen.getByRole('textbox', { name: 'bottom resident input' })).toBe(input)
    expect(input).toHaveValue('kept across resize')
    expect(owners.mounts).toHaveBeenCalledTimes(3)
    expect(owners.unmounts).not.toHaveBeenCalled()
  })

  it.each(['button', 'Escape'])('keeps Settings returned sidebar focus when an overlay docks after %s dismissal', async (dismissal) => {
    Object.assign(window.devhub, {
      settings: { get: vi.fn(async () => structuredClone(DEFAULT_SETTINGS)) },
      system: { getDrives: vi.fn(async () => []) },
      i18n: {
        getLocale: vi.fn(async () => ({ locale: 'zh-CN' })),
        listLocales: vi.fn(async () => ({ manifest: [] })),
      },
    })
    const onClose = vi.fn()
    const view = (isOpen: boolean) => (
      <LocaleProvider><AnnouncementProvider>
        <button type="button" data-testid="sidebar-settings-button">Settings</button>
        <DrawerSystemHost><main>business pane</main></DrawerSystemHost>
        <SettingsDialog isOpen={isOpen} onClose={onClose} />
      </AnnouncementProvider></LocaleProvider>
    )
    const { rerender } = render(view(false))
    await act(async () => { await useDrawerStore.getState().setOpen('top', true) })
    const handle = screen.getByTestId('drawer-top-resize-handle')
    handle.focus()
    width = 500
    height = 330
    act(() => resize?.())
    expect(handle).toHaveFocus()
    expect(screen.getByTestId('drawer-top')).toHaveAttribute('data-drawer-presentation', 'overlay')

    const sidebar = screen.getByTestId('sidebar-settings-button')
    sidebar.focus()
    rerender(view(true))
    await screen.findByTestId('design-language-grid')
    const close = screen.getByTestId('settings-close-button')
    close.focus()
    if (dismissal === 'button') fireEvent.click(close)
    else fireEvent.keyDown(close, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(useDrawerStore.getState().states.top.open).toBe(true)
    rerender(view(false))
    expect(sidebar).toHaveFocus()

    width = 1600
    height = 1000
    act(() => resize?.())
    expect(screen.getByTestId('drawer-top')).toHaveAttribute('data-drawer-presentation', 'docked')
    expect(sidebar).toHaveFocus()
    expect(screen.getByTestId('drawer-top-resize-handle')).toBe(handle)
    expect(owners.unmounts).not.toHaveBeenCalled()
  })

  it('returns focus to the captured launcher when the overlay still owns focus on docking', async () => {
    render(<><button type="button">launcher</button><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    const launcher = screen.getByRole('button', { name: 'launcher' })
    launcher.focus()
    await openDrawers()
    width = 500
    height = 330
    act(() => resize?.())
    expect(screen.getByTestId('drawer-bottom-close')).toHaveFocus()
    width = 1600
    height = 1000
    act(() => resize?.())
    expect(launcher).toHaveFocus()
  })

  it.each([
    ['hidden', ''],
    ['aria-hidden', 'true'],
    ['inert', ''],
    ['disabled', ''],
    ['style', 'display: none'],
    ['style', 'visibility: hidden'],
  ])('does not restore an unavailable launcher under %s=%s', async (attribute, value) => {
    width = 500
    height = 330
    render(<><button type="button">launcher</button><DrawerSystemHost><main>business pane</main></DrawerSystemHost></>)
    const launcher = screen.getByRole('button', { name: 'launcher' })
    launcher.focus()
    await act(async () => { await useDrawerStore.getState().setOpen('top', true) })
    expect(screen.getByTestId('drawer-top-close')).toHaveFocus()
    launcher.setAttribute(attribute, value)
    const restore = vi.spyOn(launcher, 'focus')

    await act(async () => { await useDrawerStore.getState().setOpen('top', false) })

    expect(restore).not.toHaveBeenCalled()
    expect(launcher).not.toHaveFocus()
  })
})
