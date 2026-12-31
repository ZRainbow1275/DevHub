import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { ScannerAckRequest } from '@shared/types-extended'
import { resetRateLimits } from '../utils/rateLimiter'

const { ipcMainMock, invokeHandlers } = vi.hoisted(() => {
  type InvokeHandler = (event: { sender: unknown }, ...args: unknown[]) => unknown
  const invokeHandlers = new Map<string, InvokeHandler>()
  return {
    invokeHandlers,
    ipcMainMock: {
      handle: vi.fn().mockImplementation((channel: string, handler: InvokeHandler) => {
        if (invokeHandlers.has(channel)) throw new Error(`Handler already registered for '${channel}'`)
        invokeHandlers.set(channel, handler)
      }),
      on: vi.fn(),
      removeHandler: vi.fn((channel: string) => { invokeHandlers.delete(channel) }),
      removeAllListeners: vi.fn()
    }
  }
})

vi.mock('electron', () => ({
  ipcMain: ipcMainMock
}))

import { cleanupScannerHandlers, setupScannerHandlers } from './scannerHandlers'

describe('scannerHandlers', () => {
  beforeEach(() => {
    cleanupScannerHandlers()
    vi.clearAllMocks()
    resetRateLimits()
  })

  it('pushes snapshot payload with channel seq baselines on subscribe', () => {
    const snapshot = {
      processes: { data: [], lastUpdated: 0, isScanning: false, error: null },
      ports: { data: [], lastUpdated: 0, isScanning: false, error: null },
      windows: { data: [], lastUpdated: 0, isScanning: false, error: null },
      aiTasks: { data: [], lastUpdated: 0, isScanning: false, error: null },
      systemSummary: {
        processCount: 0,
        activePortCount: 0,
        windowCount: 0,
        aiToolCount: 0,
        cpuTotal: 0,
        memoryUsedPercent: 0
      }
    }
    const prepareChannelsForSnapshot = vi.fn()
    const manager = {
      getCache: () => ({ getSnapshot: () => snapshot }),
      getChannelSeqSnapshot: () => ({
        'scanner:processes:diff': 4
      }),
      prepareChannelsForSnapshot,
      ackChannelSeq: vi.fn(() => ({
        accepted: true,
        channel: 'scanner:processes:diff',
        ackedSeq: 4,
        lastSentSeq: 4,
        pendingSeq: null
      })),
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never

    const send = vi.fn()
    const sender = { isDestroyed: () => false, send, on: vi.fn() }
    setupScannerHandlers({ webContents: sender } as unknown as BrowserWindow, manager)

    const subscribeHandler = ipcMainMock.on.mock.calls.find(([channel]) => channel === 'scanner:subscribe')?.[1]
    expect(subscribeHandler).toBeTypeOf('function')
    subscribeHandler({ sender })

    expect(send).toHaveBeenCalledWith('scanner:snapshot:push', {
      snapshot,
      channelSeqs: {
        'scanner:processes:diff': 4
      }
    })
    expect(prepareChannelsForSnapshot).toHaveBeenCalledWith({
      'scanner:processes:diff': 4
    })
  })

  it('returns snapshot pull responses with the same channel seq baseline', () => {
    const snapshot = {
      processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
      ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
      windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
      aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
      systemSummary: {
        processCount: 0,
        activePortCount: 0,
        windowCount: 0,
        aiToolCount: 0,
        cpuTotal: 0,
        memoryUsedPercent: 0
      }
    }
    const prepareChannelsForSnapshot = vi.fn()
    const manager = {
      getCache: () => ({ getSnapshot: () => snapshot }),
      getChannelSeqSnapshot: () => ({ 'scanner:windows:diff': 9 }),
      prepareChannelsForSnapshot,
      ackChannelSeq: vi.fn(),
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never

    const sender = {}
    setupScannerHandlers({ webContents: sender } as unknown as BrowserWindow, manager)
    const snapshotHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'scanner:snapshot')?.[1]

    expect(snapshotHandler?.({ sender })).toEqual({
      snapshot,
      channelSeqs: { 'scanner:windows:diff': 9 }
    })
    expect(prepareChannelsForSnapshot).toHaveBeenCalledWith({ 'scanner:windows:diff': 9 })
  })

  it('handles ipc:request-resync by pushing a fresh snapshot', () => {
    const snapshot = {
      processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
      ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
      windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
      aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
      systemSummary: {
        processCount: 0,
        activePortCount: 0,
        windowCount: 0,
        aiToolCount: 0,
        cpuTotal: 0,
        memoryUsedPercent: 0
      }
    }
    const prepareChannelsForSnapshot = vi.fn()
    const manager = {
      getCache: () => ({ getSnapshot: () => snapshot }),
      getChannelSeqSnapshot: () => ({
        'scanner:processes:diff': 7
      }),
      prepareChannelsForSnapshot,
      ackChannelSeq: vi.fn(() => ({
        accepted: true,
        channel: 'scanner:processes:diff',
        ackedSeq: 7,
        lastSentSeq: 7,
        pendingSeq: null
      })),
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never

    const send = vi.fn()
    const sender = { isDestroyed: () => false, send }
    setupScannerHandlers({ webContents: sender } as unknown as BrowserWindow, manager)

    const requestResyncHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ipc:request-resync')?.[1]
    expect(requestResyncHandler).toBeTypeOf('function')
    const result = requestResyncHandler(
      { sender },
      'scanner:processes:diff'
    )

    expect(result).toEqual({
      accepted: true,
      channel: 'scanner:processes:diff',
      snapshotPushed: true
    })
    expect(send).toHaveBeenCalledWith('scanner:snapshot:push', {
      snapshot,
      channelSeqs: {
        'scanner:processes:diff': 7
      }
    })
    expect(prepareChannelsForSnapshot).toHaveBeenCalledWith({
      'scanner:processes:diff': 7
    })
  })

  it('handles ipc:ack-seq by delegating renderer acknowledgements to the scanner manager', () => {
    const ackChannelSeq = vi.fn(() => ({
      accepted: true,
      channel: 'scanner:processes:diff',
      ackedSeq: 11,
      lastSentSeq: 11,
      pendingSeq: null
    }))
    const manager = {
      getCache: () => ({ getSnapshot: () => null }),
      getChannelSeqSnapshot: () => ({}),
      prepareChannelsForSnapshot: vi.fn(),
      ackChannelSeq,
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never

    const sender = { isDestroyed: () => false }
    setupScannerHandlers({ webContents: sender } as unknown as BrowserWindow, manager)

    const ackHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ipc:ack-seq')?.[1]
    expect(ackHandler).toBeTypeOf('function')

    const result = ackHandler({ sender }, {
      channel: 'scanner:processes:diff',
      seq: 11,
      source: 'diff'
    })

    expect(ackChannelSeq).toHaveBeenCalledWith('scanner:processes:diff', 11)
    expect(result).toEqual({
      accepted: true,
      channel: 'scanner:processes:diff',
      ackedSeq: 11,
      lastSentSeq: 11,
      pendingSeq: null
    })
  })

  it('handles batched ipc:ack-seq requests with one handler invocation', () => {
    const ackChannelSeq = vi.fn((channel: string, seq: number) => ({
      accepted: true,
      channel,
      ackedSeq: seq,
      lastSentSeq: seq,
      pendingSeq: null
    }))
    const manager = {
      getCache: () => ({ getSnapshot: () => null }),
      getChannelSeqSnapshot: () => ({}),
      prepareChannelsForSnapshot: vi.fn(),
      ackChannelSeq,
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never

    const sender = { isDestroyed: () => false }
    setupScannerHandlers({ webContents: sender } as unknown as BrowserWindow, manager)

    const ackHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ipc:ack-seq')?.[1]
    expect(ackHandler).toBeTypeOf('function')

    const result = ackHandler({ sender }, [
      { channel: 'scanner:processes:diff', seq: 11, source: 'diff' },
      { channel: 'scanner:windows:diff', seq: 3, source: 'snapshot' }
    ])

    expect(ackChannelSeq).toHaveBeenCalledTimes(2)
    expect(ackChannelSeq).toHaveBeenNthCalledWith(1, 'scanner:processes:diff', 11)
    expect(ackChannelSeq).toHaveBeenNthCalledWith(2, 'scanner:windows:diff', 3)
    expect(result).toEqual([
      {
        accepted: true,
        channel: 'scanner:processes:diff',
        ackedSeq: 11,
        lastSentSeq: 11,
        pendingSeq: null
      },
      {
        accepted: true,
        channel: 'scanner:windows:diff',
        ackedSeq: 3,
        lastSentSeq: 3,
        pendingSeq: null
      }
    ])
  })

  it('does not let a secondary renderer reset or acknowledge the main diff channel', () => {
    const snapshot = {
      processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
      ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
      windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
      aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
      systemSummary: {
        processCount: 0,
        activePortCount: 0,
        windowCount: 0,
        aiToolCount: 0,
        cpuTotal: 0,
        memoryUsedPercent: 0
      }
    }
    const prepareChannelsForSnapshot = vi.fn()
    const ackChannelSeq = vi.fn()
    const manager = {
      getCache: () => ({ getSnapshot: () => snapshot }),
      getChannelSeqSnapshot: () => ({ 'scanner:ports:diff': 10 }),
      prepareChannelsForSnapshot,
      ackChannelSeq,
      retryScanner: vi.fn(),
      isActive: vi.fn(() => true)
    } as never
    const mainSender = { isDestroyed: () => false, send: vi.fn() }
    const secondarySend = vi.fn()
    const secondarySender = { isDestroyed: () => false, send: secondarySend }
    setupScannerHandlers({ webContents: mainSender } as unknown as BrowserWindow, manager)

    const subscribeHandler = ipcMainMock.on.mock.calls.find(([channel]) => channel === 'scanner:subscribe')?.[1]
    const snapshotHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'scanner:snapshot')?.[1]
    const resyncHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ipc:request-resync')?.[1]
    const ackHandler = ipcMainMock.handle.mock.calls.find(([channel]) => channel === 'ipc:ack-seq')?.[1]
    subscribeHandler({ sender: secondarySender })
    const pulled = snapshotHandler({ sender: secondarySender })
    resyncHandler({ sender: secondarySender }, 'scanner:ports:diff')
    const ack = ackHandler({ sender: secondarySender }, {
      channel: 'scanner:ports:diff',
      seq: 10,
      source: 'snapshot'
    })

    expect(secondarySend).toHaveBeenCalledWith('scanner:snapshot:push', {
      snapshot,
      channelSeqs: { 'scanner:ports:diff': 10 },
      ackRequired: false
    })
    expect(pulled).toEqual({
      snapshot,
      channelSeqs: { 'scanner:ports:diff': 10 },
      ackRequired: false
    })
    expect(prepareChannelsForSnapshot).not.toHaveBeenCalled()
    expect(ackChannelSeq).not.toHaveBeenCalled()
    expect(ack).toEqual({
      accepted: false,
      channel: 'scanner:ports:diff',
      ackedSeq: 10,
      lastSentSeq: null,
      pendingSeq: null
    })
  })

  it('rejects queued scanner ACKs after cleanup and rebinds ACK ownership on setup', async () => {
    vi.useFakeTimers()
    try {
      const ackChannelSeq = vi.fn((channel: string, seq: number) => ({
        accepted: true, channel, ackedSeq: seq, lastSentSeq: seq, pendingSeq: null
      }))
      const manager = { ackChannelSeq } as never
      const sender = { isDestroyed: () => false }
      let windowDestroyed = false
      const mainWindow = {
        get webContents() {
          if (windowDestroyed) throw new Error('Object has been destroyed')
          return sender
        }
      } as unknown as BrowserWindow
      setupScannerHandlers(mainWindow, manager)

      const requests: ScannerAckRequest[] = [
        { channel: 'scanner:processes:diff', seq: 11, source: 'diff' },
        { channel: 'scanner:windows:diff', seq: 3, source: 'snapshot' }
      ]
      const delivered = vi.fn()
      setTimeout(() => {
        const handler = invokeHandlers.get('ipc:ack-seq')
        if (!handler) throw new Error("No handler registered for 'ipc:ack-seq'")
        delivered(handler({ sender }, requests))
      }, 16)

      cleanupScannerHandlers()
      await vi.advanceTimersByTimeAsync(16)
      expect(delivered).toHaveBeenCalledWith(requests.map(request => ({
        accepted: false, channel: request.channel, ackedSeq: request.seq,
        lastSentSeq: null, pendingSeq: null
      })))
      expect(ackChannelSeq).not.toHaveBeenCalled()
      expect([...invokeHandlers.keys()]).toEqual(['ipc:ack-seq'])

      windowDestroyed = true
      cleanupScannerHandlers()
      const drainingHandler = invokeHandlers.get('ipc:ack-seq')
      expect(drainingHandler?.({ sender }, requests[0]))
        .toEqual({ accepted: false, channel: requests[0].channel, ackedSeq: 11, lastSentSeq: null, pendingSeq: null })

      const nextSender = { isDestroyed: () => false }
      setupScannerHandlers({ webContents: nextSender } as unknown as BrowserWindow, manager)
      const reboundHandler = invokeHandlers.get('ipc:ack-seq')
      expect(reboundHandler?.({ sender: nextSender }, requests[0]))
        .toEqual({ accepted: true, channel: requests[0].channel, ackedSeq: 11, lastSentSeq: 11, pendingSeq: null })
      expect(reboundHandler?.({ sender }, requests[0]))
        .toEqual({ accepted: false, channel: requests[0].channel, ackedSeq: 11, lastSentSeq: null, pendingSeq: null })
      expect(ackChannelSeq).toHaveBeenCalledTimes(1)
      expect(ackChannelSeq).toHaveBeenCalledWith(requests[0].channel, 11)
    } finally {
      cleanupScannerHandlers()
      vi.useRealTimers()
    }
  })
})
