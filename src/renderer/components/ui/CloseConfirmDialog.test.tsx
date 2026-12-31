import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { WindowCloseRequest } from '@shared/schemas/window-close'
import { CloseConfirmDialog } from './CloseConfirmDialog'

vi.mock('../../hooks/useT', () => ({ useT: () => ({ t: (key: string) => key }) }))
const preference: WindowCloseRequest = { requestId: 'b95510a2-cf50-4b85-b8d7-93a7eb822e3c', kind: 'preference', origin: 'close', work: [] }
function install(resolveClose: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'devhub', { configurable: true, value: { window: { resolveClose } } })
}

describe('main-owned close dialog', () => {
  it('uses the shared modal tier above drawer overlays and their launcher', () => {
    install(vi.fn())
    render(<CloseConfirmDialog isOpen request={preference} onClose={vi.fn()} />)
    // The unit DOM has no global token stylesheet; assert the token reference, not its computed value.
    expect(screen.getByRole('dialog').parentElement?.style.zIndex).toBe('var(--z-tier-modal)')
  })

  it('cancels through the main request, traps focus, and restores the trigger on unmount', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const resolve = vi.fn().mockResolvedValue({ status: 'cancelled', request: null })
    install(resolve)
    const close = vi.fn()
    const view = render(<CloseConfirmDialog isOpen request={preference} onClose={close} />)
    const cancel = screen.getByRole('button', { name: 'common.cancel' })
    expect(cancel).toHaveFocus()
    fireEvent.keyDown(cancel, { key: 'Tab' })
    expect(screen.getByTestId('close-choose-tray')).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId('close-choose-tray'), { key: 'Tab', shiftKey: true })
    expect(cancel).toHaveFocus()
    fireEvent.keyDown(cancel, { key: 'Escape' })
    await waitFor(() => expect(resolve).toHaveBeenCalledWith({ requestId: preference.requestId, choice: 'cancel', confirmOwned: false }))
    expect(close).toHaveBeenCalledOnce()
    view.unmount()
    expect(trigger).toHaveFocus()
    trigger.remove()
  })

  it('keeps failed preference writes visible and prevents duplicate pending choices', async () => {
    let release!: (value: unknown) => void
    const resolve = vi.fn(() => new Promise(value => { release = value }))
    install(resolve)
    const close = vi.fn()
    render(<CloseConfirmDialog isOpen request={preference} onClose={close} />)
    const quit = screen.getByTestId('close-choose-quit')
    fireEvent.click(quit)
    fireEvent.click(quit)
    expect(resolve).toHaveBeenCalledOnce()
    expect(quit).toBeDisabled()
    release({ status: 'failed', request: preference, error: 'E_SETTINGS_WRITE:close preference' })
    expect(await screen.findByRole('alert')).toHaveTextContent('closeDialog.saveFailed')
    expect(close).not.toHaveBeenCalled()
    expect(quit).not.toBeDisabled()
  })

  it('refocuses the owned-work confirmation after the first choice completes, so Escape cancels the new request', async () => {
    const owned: WindowCloseRequest = { ...preference, requestId: '1d6d1994-c99b-45d7-876c-8baf2e9dbec3', kind: 'owned-work', work: [
      { id: 'pty-1', title: 'Owned shell', state: 'active', evidence: 'pty-lifecycle', startedAt: 12 }
    ] }
    let release!: (value: unknown) => void
    const resolve = vi.fn()
      .mockImplementationOnce(() => new Promise(value => { release = value }))
      .mockResolvedValue({ status: 'cancelled', request: null })
    install(resolve)
    const close = vi.fn()
    const view = render(<CloseConfirmDialog isOpen request={preference} onClose={close} />)
    const quit = screen.getByTestId('close-choose-quit')
    quit.focus()
    fireEvent.click(quit)
    view.rerender(<CloseConfirmDialog isOpen request={owned} onClose={close} />)
    release({ status: 'confirmation', request: owned })
    const cancel = screen.getByRole('button', { name: 'common.cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())
    fireEvent.keyDown(cancel, { key: 'Escape' })
    await waitFor(() => expect(resolve).toHaveBeenLastCalledWith({ requestId: owned.requestId, choice: 'cancel', confirmOwned: false }))
    expect(close).toHaveBeenCalledOnce()
  })

  it('lists actual owned work, preserves unknown, and independently confirms full quit', async () => {
    const request: WindowCloseRequest = { ...preference, kind: 'owned-work', work: [
      { id: 'pty-1', title: 'Owned shell', state: 'unknown', evidence: 'pty-activity-unavailable', startedAt: 12 }
    ] }
    const resolve = vi.fn().mockResolvedValue({ status: 'confirmation', request })
    install(resolve)
    const close = vi.fn()
    render(<CloseConfirmDialog isOpen request={request} onClose={close} />)
    expect(screen.queryByTestId('close-choose-tray')).not.toBeInTheDocument()
    expect(screen.getByTestId('close-owned-work')).toHaveTextContent('closeDialog.activityUnknown')
    fireEvent.click(screen.getByTestId('close-choose-quit'))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith({ requestId: request.requestId, choice: 'quit', confirmOwned: true }))
    expect(close).not.toHaveBeenCalled()
  })
})
