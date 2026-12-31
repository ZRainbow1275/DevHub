import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { normalizeGlobalShortcut, useGlobalShortcuts, type GlobalShortcutRegistration } from './useGlobalShortcuts'

function ShortcutHarness({ shortcuts }: { shortcuts: GlobalShortcutRegistration[] }) {
  useGlobalShortcuts(shortcuts)
  return <input aria-label="editor" />
}

describe('useGlobalShortcuts', () => {
  it('normalizes shortcut aliases deterministically', () => {
    expect(normalizeGlobalShortcut('Cmd + Shift + K')).toBe('meta+shift+k')
    expect(normalizeGlobalShortcut('Control+Alt+Escape')).toBe('ctrl+alt+escape')
  })

  it('dispatches matching global shortcuts and prevents default browser handling', () => {
    const onCommand = vi.fn()
    render(<ShortcutHarness shortcuts={[{ id: 'command.palette', keys: ['Ctrl+K', 'Meta+K'], handler: onCommand }]} />)

    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      key: 'k'
    })
    window.dispatchEvent(event)

    expect(onCommand).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('does not trigger shortcuts from editable targets unless explicitly allowed', () => {
    const blocked = vi.fn()
    const allowed = vi.fn()
    render(
      <ShortcutHarness
        shortcuts={[
          { id: 'blocked.command', keys: ['Ctrl+K'], handler: blocked },
          { id: 'allowed.topology', keys: ['Ctrl+T'], handler: allowed, allowInEditable: true }
        ]}
      />
    )

    const input = screen.getByLabelText('editor')
    fireEvent.keyDown(input, { ctrlKey: true, key: 'k' })
    fireEvent.keyDown(input, { ctrlKey: true, key: 't' })

    expect(blocked).not.toHaveBeenCalled()
    expect(allowed).toHaveBeenCalledTimes(1)
  })

  it('ignores disabled registrations', () => {
    const handler = vi.fn()
    render(<ShortcutHarness shortcuts={[{ id: 'disabled.command', keys: ['Ctrl+K'], handler, enabled: false }]} />)

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ctrlKey: true, key: 'k' }))

    expect(handler).not.toHaveBeenCalled()
  })

  it('gives a duplicate shortcut id exactly one renderer owner and promotes the fallback on unmount', () => {
    const first = vi.fn()
    const second = vi.fn()
    const firstView = render(
      <ShortcutHarness shortcuts={[{ id: 'process-module-help-f1', keys: ['F1'], handler: first }]} />
    )
    render(
      <ShortcutHarness shortcuts={[{ id: 'process-module-help-f1', keys: ['F1'], handler: second }]} />
    )

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F1' }))
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()

    firstView.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F1' }))
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('gives an active high-priority owner control and restores the fallback when it becomes inactive', () => {
    const drawer = vi.fn()
    const main = vi.fn()
    render(
      <ShortcutHarness shortcuts={[{
        id: 'process-module-help-f1',
        keys: ['F1'],
        handler: drawer,
        priority: 10
      }]} />
    )
    const mainView = render(
      <ShortcutHarness shortcuts={[{
        id: 'process-module-help-f1',
        keys: ['F1'],
        handler: main,
        priority: 100
      }]} />
    )

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F1' }))
    expect(main).toHaveBeenCalledTimes(1)
    expect(drawer).not.toHaveBeenCalled()

    mainView.rerender(
      <ShortcutHarness shortcuts={[{
        id: 'process-module-help-f1',
        keys: ['F1'],
        handler: main,
        enabled: false,
        priority: 100
      }]} />
    )
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F1' }))
    expect(drawer).toHaveBeenCalledTimes(1)
  })
})
