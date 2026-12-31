import { BrowserWindow, MessageChannelMain } from 'electron'
import { IPC_CHANNELS } from '@shared/types'

export interface WorkbenchRendererCheckout {
  isCurrent: () => boolean
  release: () => void
}

export async function checkoutWorkbenchRenderer(
  getWindow: () => BrowserWindow | null
): Promise<WorkbenchRendererCheckout | null> {
  const window = getWindow()
  if (!window || window.isDestroyed() || !window.isEnabled()) return null
  const contents = window.webContents
  if (contents.isDestroyed() || contents.isLoadingMainFrame()) return null
  const frame = contents.mainFrame
  if (frame.isDestroyed() || frame.detached) return null
  const { processId, routingId } = frame
  let stale = false
  let held = false
  let released = false
  const invalidate = () => { stale = true }
  const isCurrent = () => {
    if (stale || getWindow() !== window || window.isDestroyed() || contents.isDestroyed() ||
        contents.isLoadingMainFrame() || frame.isDestroyed() || frame.detached) return false
    const windows = BrowserWindow.getAllWindows()
    const mainFrame = contents.mainFrame
    return windows.length === 1 && windows[0] === window &&
      mainFrame.processId === processId && mainFrame.routingId === routingId
  }
  if (!isCurrent()) return null

  const { port1, port2 } = new MessageChannelMain()
  const release = () => {
    if (released) return
    released = true
    stale = true
    contents.off('did-start-navigation', invalidate)
    contents.off('render-process-gone', invalidate)
    contents.off('unresponsive', invalidate)
    if (!window.isDestroyed()) window.setEnabled(true)
  }
  contents.on('did-start-navigation', invalidate)
  contents.on('render-process-gone', invalidate)
  contents.on('unresponsive', invalidate)
  let transferred = false
  try {
    // Keep native input fenced between the renderer's snapshot and the quit decision.
    window.setEnabled(false)
    if (window.isEnabled() || !isCurrent()) return null
    const ready = await new Promise<boolean>(resolve => {
      const finish = (ready: boolean) => { clearTimeout(timer); resolve(ready) }
      const timer = setTimeout(() => finish(false), 1000)
      port1.once('message', ({ data }) => finish(data === true))
      port1.once('close', () => finish(false))
      try {
        port1.start()
        frame.postMessage(IPC_CHANNELS.WINDOW_WORKBENCH_CHECKOUT, null, [port2])
        transferred = true
      } catch {
        finish(false)
      }
    })
    if (!ready || !isCurrent() || window.isEnabled()) return null
    held = true
    return { isCurrent: () => isCurrent() && !window.isEnabled(), release }
  } finally {
    port1.close()
    if (!transferred) port2.close()
    if (!held) release()
  }
}
