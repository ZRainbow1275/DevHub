import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { createStartupProcessActivation, type StartupRendererReady } from './startupProcessActivation'

const target = { pid: 59164, processStartedAt: 1795841294559 }
const validArg = `--devhub-open-process=${target.pid}:${target.processStartedAt}`

function fixture(argv = [validArg], onRendererReady?: StartupRendererReady) {
  const frame = { processId: 91, routingId: 4 }
  const contents = { mainFrame: frame, isDestroyed: () => false }
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  const read = vi.fn<(pid: number) => Promise<number | null | undefined>>().mockResolvedValue(target.processStartedAt)
  const take = createStartupProcessActivation(argv, () => window, { readLiveStartedAt: read, onRendererReady })
  return { take, contents, event, read, window }
}

describe('consume the explicit cold workbench process target', () => {
  it('accepts only its current main frame and consumes once before awaiting the live lookup', async () => {
    const { take, event, read } = fixture(['DevHub.exe', validArg])
    await expect(take({ ...event, sender: {} as IpcMainInvokeEvent['sender'] })).resolves.toBeNull()
    await expect(take({ ...event, senderFrame: { processId: 91, routingId: 5 } as IpcMainInvokeEvent['senderFrame'] })).resolves.toBeNull()
    expect(read).not.toHaveBeenCalled()
    const taken = take(event)
    await expect(take(event)).resolves.toBeNull()
    await expect(taken).resolves.toEqual({ target })
    expect(read).toHaveBeenCalledExactlyOnceWith(target.pid)
  })

  it.each([null, undefined, target.processStartedAt + 1])('uses the process list when the live timestamp is %s', async (startedAt) => {
    const { take, event, read } = fixture()
    read.mockResolvedValue(startedAt)
    await expect(take(event)).resolves.toEqual({ target: null })
  })

  it('does not deliver a checked target to a replaced renderer frame', async () => {
    const { take, contents, event } = fixture()
    const taken = take(event)
    contents.mainFrame = { ...contents.mainFrame, routingId: 6 }
    await expect(taken).resolves.toBeNull()
  })

  it('returns a resident resource startup only once from its exact ready renderer frame', async () => {
    const ready = vi.fn<StartupRendererReady>().mockResolvedValue({ target: null })
    const { take, event, read, window } = fixture(['--devhub-open-notifications'], ready)
    await expect(take({ ...event, sender: {} as IpcMainInvokeEvent['sender'] })).resolves.toBeNull()
    await expect(take({ ...event, senderFrame: { processId: 91, routingId: 5 } as IpcMainInvokeEvent['senderFrame'] })).resolves.toBeNull()
    expect(ready).not.toHaveBeenCalled()
    const starting = take(event)
    await expect(take(event)).resolves.toBeNull()
    await expect(starting).resolves.toEqual({ target: null })
    expect(ready).toHaveBeenCalledExactlyOnceWith(window)
    expect(read).not.toHaveBeenCalled()
  })

  it('withholds the resident startup response if its frame is replaced during the ready action', async () => {
    const ready = vi.fn<StartupRendererReady>().mockResolvedValue({ target: null })
    const { take, contents, event } = fixture(['--devhub-open-notifications'], ready)
    const starting = take(event)
    contents.mainFrame = { ...contents.mainFrame, routingId: 6 }
    await expect(starting).resolves.toBeNull()
    await expect(take(event)).resolves.toBeNull()
    expect(ready).toHaveBeenCalledOnce()
  })

  it('signals startup readiness once only for the owning main frame, even without a navigation target', async () => {
    const { event, window, read } = fixture([])
    const onOwnedRendererReady = vi.fn()
    const take = createStartupProcessActivation([], () => window, { readLiveStartedAt: read, onOwnedRendererReady })
    await expect(take({ ...event, sender: {} as IpcMainInvokeEvent['sender'] })).resolves.toBeNull()
    await expect(take({ ...event, senderFrame: { processId: 91, routingId: 5 } as IpcMainInvokeEvent['senderFrame'] })).resolves.toBeNull()
    expect(onOwnedRendererReady).not.toHaveBeenCalled()
    await expect(take(event)).resolves.toBeNull()
    await expect(take(event)).resolves.toBeNull()
    expect(onOwnedRendererReady).toHaveBeenCalledExactlyOnceWith(window)
    expect(read).not.toHaveBeenCalled()
  })

  it('signals readiness and preserves the explicit process over a resident navigation callback', async () => {
    const ready = vi.fn<StartupRendererReady>().mockResolvedValue({ target: null })
    const { event, read, window } = fixture([validArg])
    const onOwnedRendererReady = vi.fn()
    const take = createStartupProcessActivation([validArg], () => window, { readLiveStartedAt: read, onRendererReady: ready, onOwnedRendererReady })
    await expect(take(event)).resolves.toEqual({ target })
    await expect(take(event)).resolves.toBeNull()
    expect(read).toHaveBeenCalledExactlyOnceWith(target.pid)
    expect(ready).not.toHaveBeenCalled()
    expect(onOwnedRendererReady).toHaveBeenCalledExactlyOnceWith(window)
  })

  it.each([[], ['devhub://process/59164'], [validArg, validArg], [validArg, '--devhub-open-process'],
    ['--devhub-open-process=042:1'], ['--devhub-open-process=4294967296:1'],
    ['--devhub-open-process=42:9007199254740992'], [validArg + '\n'],
    ['--devhub-open-process=42:1.2'], ['--devhub-open-process=42:2?host=other']].map(argv => ({ argv })))('does not look up absent or malformed arguments: $argv', async ({ argv }) => {
    const { take, event, read } = fixture(argv)
    await expect(take(event)).resolves.toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
})
