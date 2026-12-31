import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from './ConfirmDialog'

describe('ConfirmDialog', () => {
  it('portals above transformed and clipped presentation surfaces', () => {
    render(
      <div style={{ overflow: 'hidden', transform: 'translate3d(10px, 10px, 0)' }}>
        <ConfirmDialog
          isOpen
          title="Release port"
          message="Confirm"
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </div>
    )

    const dialog = screen.getByRole('dialog', { name: 'Release port' })
    expect(dialog.parentElement?.parentElement).toBe(document.body)
    expect(dialog.parentElement).toHaveClass('z-[10000]')
  })

  it('traps focus, blocks portal event bubbling, and restores the previous focus target', () => {
    const onCancel = vi.fn()
    const parentClick = vi.fn()
    const parentKeyDown = vi.fn()
    const previous = document.createElement('button')
    previous.textContent = 'previous focus'
    document.body.appendChild(previous)
    previous.focus()

    const view = render(
      <div onClick={parentClick} onKeyDown={parentKeyDown}>
        <ConfirmDialog
          isOpen
          title="Release port"
          message="Confirm"
          onConfirm={vi.fn()}
          onCancel={onCancel}
        />
      </div>
    )

    const cancel = screen.getByRole('button', { name: '取消' })
    const confirm = screen.getByRole('button', { name: '确认' })
    expect(cancel).toHaveFocus()
    expect(previous).toHaveProperty('inert', true)
    fireEvent.click(screen.getByRole('dialog'))
    expect(parentClick).not.toHaveBeenCalled()

    confirm.focus()
    fireEvent.keyDown(confirm, { key: 'Tab' })
    expect(cancel).toHaveFocus()
    fireEvent.keyDown(cancel, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledOnce()
    expect(parentKeyDown).not.toHaveBeenCalled()

    view.unmount()
    expect(previous).toHaveFocus()
    expect(previous).toHaveProperty('inert', false)
    previous.remove()
  })
})
