import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { processGenerationSchema, type ProcessGeneration, type StartupProcessActivation } from '@shared/schemas/system-monitor'
import { readWin32ProcessStartedAt } from '../services/integrations/Win32ProcessTime'

const ARGUMENT = '--devhub-open-process'
export type StartupRendererReady = (window: BrowserWindow) => Promise<{ target: null } | null>

function parseTarget(argv: readonly string[]): ProcessGeneration | null {
  const args = argv.filter(arg => arg === ARGUMENT || arg.startsWith(`${ARGUMENT}=`))
  if (args.length !== 1) return null
  const value = args[0].slice(ARGUMENT.length + 1)
  const parts = /^([1-9]\d{0,9}):([1-9]\d{0,15})$/.exec(value)
  if (!parts || parts[0] !== value) return null
  const target = processGenerationSchema.safeParse({ pid: Number(parts[1]), processStartedAt: Number(parts[2]) })
  return target.success ? target.data : null
}

export function createStartupProcessActivation(
  argv: readonly string[],
  getMainWindow: () => BrowserWindow | null,
  options: {
    readLiveStartedAt?: typeof readWin32ProcessStartedAt
    onRendererReady?: StartupRendererReady
    onOwnedRendererReady?: (window: BrowserWindow) => void
  } = {}
) {
  let pending = parseTarget(argv)
  let onRendererReady = pending ? undefined : options.onRendererReady
  let onOwnedRendererReady = options.onOwnedRendererReady
  const readLiveStartedAt = options.readLiveStartedAt ?? ((pid: number) => readWin32ProcessStartedAt(pid, true))
  return async (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): Promise<StartupProcessActivation> => {
    if (!pending && !onRendererReady && !onOwnedRendererReady) return null
    const owner = getMainWindow()
    const frame = event.senderFrame
    if (!owner || owner.isDestroyed() || !frame || owner.webContents !== event.sender) return null
    const { processId, routingId } = frame
    const isOwnerFrame = () => {
      if (getMainWindow() !== owner || owner.isDestroyed() || owner.webContents.isDestroyed()) return false
      const mainFrame = owner.webContents.mainFrame
      return mainFrame.processId === processId && mainFrame.routingId === routingId
    }
    if (!isOwnerFrame()) return null

    const markReady = onOwnedRendererReady
    onOwnedRendererReady = undefined
    markReady?.(owner)
    if (!pending) {
      const resume = onRendererReady
      onRendererReady = undefined
      const activation = await resume?.(owner) ?? null
      return isOwnerFrame() ? activation : null
    }
    const target = pending
    pending = null
    const startedAt = await readLiveStartedAt(target.pid).catch(() => null)
    return isOwnerFrame() ? { target: startedAt === target.processStartedAt ? target : null } : null
  }
}
