import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '@shared/types'
import { checkoutWorkbenchRenderer } from './workbenchRendererCheckout'

const electron = vi.hoisted(() => ({ getAllWindows: vi.fn(), channel: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: electron.getAllWindows },
  MessageChannelMain: function () { return electron.channel() }
}))

function fixture() {
  const port1 = Object.assign(new EventEmitter(), { start: vi.fn(), close: vi.fn() })
  const port2 = { close: vi.fn() }
  electron.channel.mockReturnValue({ port1, port2 })
  const frame = { processId: 8, routingId: 2, detached: false, isDestroyed: () => false, postMessage: vi.fn() }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame, isDestroyed: () => false, isLoadingMainFrame: () => false
  })
  let enabled = true
  const window = { webContents: contents, isDestroyed: () => false, isEnabled: () => enabled, setEnabled: vi.fn((value: boolean) => { enabled = value }) }
  electron.getAllWindows.mockReturnValue([window])
  return { port1, port2, frame, contents, window, getWindow: () => window as unknown as BrowserWindow }
}

describe('workbench renderer checkout', () => {
  afterEach(() => vi.useRealTimers())

  it('takes one boolean on the exact frame port and keeps native input fenced until release', async () => {
    const f = fixture()
    const decision = checkoutWorkbenchRenderer(f.getWindow)
    expect(f.frame.postMessage).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.WINDOW_WORKBENCH_CHECKOUT, null, [f.port2])
    expect(f.window.isEnabled()).toBe(false)
    f.port1.emit('message', { data: true })
    const checkout = await decision
    expect(checkout?.isCurrent()).toBe(true)
    expect(f.window.isEnabled()).toBe(false)
    expect(f.port1.close).toHaveBeenCalledOnce()
    checkout?.release()
    checkout?.release()
    expect(checkout?.isCurrent()).toBe(false)
    expect(f.window.setEnabled.mock.calls).toEqual([[false], [true]])
    expect(f.contents.listenerCount('did-start-navigation')).toBe(0)
  })

  it.each(['navigation', 'replacement', 'popout', 'render-process-gone', 'unresponsive'] as const)('rejects a ready reply after %s and restores input', async (change) => {
    const f = fixture()
    const decision = checkoutWorkbenchRenderer(f.getWindow)
    if (change === 'navigation') f.contents.emit('did-start-navigation')
    if (change === 'replacement') f.contents.mainFrame = { ...f.frame, routingId: 7 }
    if (change === 'popout') electron.getAllWindows.mockReturnValue([f.window, {}])
    if (change === 'render-process-gone' || change === 'unresponsive') f.contents.emit(change)
    f.port1.emit('message', { data: true })
    expect(await decision).toBeNull()
    expect(f.window.isEnabled()).toBe(true)
    expect(f.contents.listenerCount('did-start-navigation')).toBe(0)
  })

  it('rejects a missing, malformed or negative reply without retaining input', async () => {
    vi.useFakeTimers()
    for (const data of [undefined, { ready: true }, false]) {
      const f = fixture()
      const decision = checkoutWorkbenchRenderer(f.getWindow)
      if (data === undefined) await vi.advanceTimersByTimeAsync(1000)
      else f.port1.emit('message', { data })
      expect(await decision).toBeNull()
      expect(f.window.isEnabled()).toBe(true)
      expect(f.port1.close).toHaveBeenCalledOnce()
    }
  })

  it('does not disable an owner if it already has a second window', async () => {
    const f = fixture()
    electron.getAllWindows.mockReturnValue([f.window, {}])
    expect(await checkoutWorkbenchRenderer(f.getWindow)).toBeNull()
    expect(f.window.setEnabled).not.toHaveBeenCalled()
    expect(f.frame.postMessage).not.toHaveBeenCalled()
  })
})
