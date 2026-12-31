import { beforeEach, describe, expect, it, vi } from 'vitest'

const watchMock = vi.hoisted(() => vi.fn())
const detectProjectTypesMock = vi.hoisted(() => vi.fn())
const watcherHandlers = new Map<string, (...args: unknown[]) => void>()
const closeMock = vi.fn().mockResolvedValue(undefined)

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((next) => { resolve = next })
  return { promise, resolve }
}

function watcherMock(close: () => Promise<void>) {
  return {
    close,
    on(event: string, handler: (...args: unknown[]) => void) {
      watcherHandlers.set(event, handler)
      return this
    }
  }
}

vi.mock('chokidar', () => ({ watch: watchMock }))
vi.mock('./projectDetectors', () => ({
  PROJECT_MARKER_FILES: ['package.json'],
  detectProjectTypes: detectProjectTypesMock,
}))

import { ProjectWatcher } from './ProjectWatcher'

describe('ProjectWatcher', () => {
  beforeEach(() => {
    watchMock.mockReset()
    watcherHandlers.clear()
    closeMock.mockClear()
    detectProjectTypesMock.mockReset().mockResolvedValue([])
    watchMock.mockReturnValue(watcherMock(closeMock))
  })

  it('watches bounded directories instead of unsupported glob strings', async () => {
    const watcher = new ProjectWatcher({ watchDepth: 2 })
    await watcher.start(['D:/projects', 'D:/projects'])

    expect(watchMock).toHaveBeenCalledTimes(1)
    const [roots, options] = watchMock.mock.calls[0]
    expect(roots).toEqual(['D:\\projects'])
    expect(String(roots)).not.toContain('*')
    expect(options).toEqual(expect.objectContaining({ depth: 2, ignoreInitial: true, usePolling: false }))
    expect(options.ignored('D:\\projects\\node_modules')).toBe(true)
    expect(options.ignored('D:\\projects\\.git\\config')).toBe(true)
    expect(options.ignored('D:\\projects\\app\\package.json', { isFile: () => true })).toBe(false)
    expect(options.ignored('D:\\projects\\app\\readme.md', { isFile: () => true })).toBe(true)
  })

  it('stops and emits a typed degraded event when the native watcher fails', async () => {
    const watcher = new ProjectWatcher()
    const onChange = vi.fn()
    watcher.onChange(onChange)
    await watcher.start(['D:/projects'])

    watcherHandlers.get('error')?.(new Error('provider secret'))
    await vi.waitFor(() => expect(closeMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith([{
      type: 'error',
      dirPath: '',
      detections: [],
      unavailableReason: 'project-watcher-unavailable',
    }]))
    expect(watcher.isRunning).toBe(false)
  })

  it('emits a typed config failure when a changed project cannot be inspected', async () => {
    detectProjectTypesMock.mockRejectedValue(new Error('permission denied'))
    const watcher = new ProjectWatcher({ debounceMs: 0 })
    const onChange = vi.fn()
    watcher.onChange(onChange)
    await watcher.start(['D:/projects'])

    watcherHandlers.get('change')?.('D:\\projects\\demo\\package.json')
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith([{
      type: 'error',
      dirPath: 'D:\\projects\\demo',
      detections: [],
      unavailableReason: 'project-config-unavailable',
    }]))
  })

  it('serializes a deferred path update with a later stop without orphaning the replacement watcher', async () => {
    const firstClose = deferred()
    const closeFirst = vi.fn(() => firstClose.promise)
    const closeReplacement = vi.fn().mockResolvedValue(undefined)
    watchMock
      .mockReturnValueOnce(watcherMock(closeFirst))
      .mockReturnValueOnce(watcherMock(closeReplacement))
    const watcher = new ProjectWatcher()
    await watcher.start(['D:/projects-a'])

    const update = watcher.updatePaths(['D:/projects-b'])
    const stop = watcher.stop()
    await vi.waitFor(() => expect(closeFirst).toHaveBeenCalledOnce())
    firstClose.resolve()
    await Promise.all([update, stop])

    expect(watchMock).toHaveBeenCalledTimes(2)
    expect(closeReplacement).toHaveBeenCalledOnce()
    expect(watcher.isRunning).toBe(false)
  })
})
