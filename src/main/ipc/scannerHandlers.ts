import { ipcMain, BrowserWindow } from 'electron'
import { BackgroundScannerManager } from '../services/BackgroundScannerManager'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import type { MetricsCollector } from '../services/observability/MetricsCollector'
import type {
  ScannerAckRequest,
  ScannerAckResponse,
  ScannerDiffChannel,
  ScannerResyncResponse,
  ScannerSnapshotPushPayload
} from '@shared/types-extended'

let scannerManager: BackgroundScannerManager | null = null
let subscribedSenders = new WeakSet<Electron.WebContents>()
const DIFF_CHANNELS: ReadonlySet<ScannerDiffChannel> = new Set([
  'scanner:processes:diff',
  'scanner:ports:diff',
  'scanner:windows:diff',
  'scanner:aiTasks:diff'
])

function buildSnapshotPushPayload(
  manager: BackgroundScannerManager,
  ackRequired: boolean
): ScannerSnapshotPushPayload {
  const channelSeqs = manager.getChannelSeqSnapshot()
  if (ackRequired) manager.prepareChannelsForSnapshot(channelSeqs)

  return {
    snapshot: manager.getCache().getSnapshot(),
    channelSeqs,
    ...(ackRequired ? {} : { ackRequired: false })
  }
}

function ackScannerRequest(request: ScannerAckRequest): ScannerAckResponse {
  const channel = request?.channel ?? ''
  if (!scannerManager || !DIFF_CHANNELS.has(channel as ScannerDiffChannel)) {
    return {
      accepted: false,
      channel,
      ackedSeq: request?.seq ?? -1,
      lastSentSeq: null,
      pendingSeq: null
    }
  }

  return scannerManager.ackChannelSeq(channel as ScannerDiffChannel, request.seq)
}

export function setupScannerHandlers(
  mainWindow: BrowserWindow,
  manager: BackgroundScannerManager,
  metricsCollector?: MetricsCollector
): void {
  scannerManager = manager

  // Renderer subscribes to cache updates.
  // The actual push happens via BackgroundScannerManager's event forwarding,
  // but this channel lets the renderer signal it's ready to receive.
  ipcMain.on('scanner:subscribe', (event) => {
    metricsCollector?.trackIpcChannel('scanner:subscribe')

    // Always send initial snapshot on subscribe, even for re-subscriptions (handles reconnection)
    subscribedSenders.add(event.sender)

    // Send current snapshot regardless of whether this is a new or re-subscription
    const managerInstance = scannerManager
    if (managerInstance) {
      if (!event.sender.isDestroyed()) {
        event.sender.send(
          'scanner:snapshot:push',
          buildSnapshotPushPayload(managerInstance, event.sender === mainWindow.webContents)
        )
      }
    }
  })

  // Renderer requests a full snapshot (invoke/handle pattern)
  ipcMain.handle('scanner:snapshot', withRateLimit(
    'scanner:snapshot', RATE_LIMITS.QUERY,
    (event) => {
      if (!scannerManager) return null
      return buildSnapshotPushPayload(scannerManager, event.sender === mainWindow.webContents)
    }
  ))

  // Renderer queries scanning status
  ipcMain.handle('scanner:status', withRateLimit(
    'scanner:status', RATE_LIMITS.QUERY,
    () => {
      if (!scannerManager) return null
      return {
        isActive: scannerManager.isActive(),
        scanStatus: scannerManager.getCache().getScanStatus()
      }
    }
  ))

  // Renderer requests manual retry for a failed scanner
  ipcMain.handle('scanner:retry', async (_event, type: string) => {
    metricsCollector?.trackIpcChannel('scanner:retry')
    if (!scannerManager) return { success: false, error: 'Scanner manager not available' }
    const validTypes = ['processes', 'ports', 'windows', 'aiTasks']
    if (!validTypes.includes(type)) return { success: false, error: 'Invalid scanner type' }
    return scannerManager.retryScanner(type as 'processes' | 'ports' | 'windows' | 'aiTasks')
  })

  ipcMain.handle('ipc:request-resync', withRateLimit(
    'ipc:request-resync', RATE_LIMITS.ACTION,
    (event, channel: string): ScannerResyncResponse => {
      if (!scannerManager || !DIFF_CHANNELS.has(channel as ScannerDiffChannel)) {
        return {
          accepted: false,
          channel,
          snapshotPushed: false
        }
      }

      if (!event.sender.isDestroyed()) {
        event.sender.send(
          'scanner:snapshot:push',
          buildSnapshotPushPayload(scannerManager, event.sender === mainWindow.webContents)
        )
      }

      return {
        accepted: true,
        channel,
        snapshotPushed: true
      }
    }
  ))

  ipcMain.removeHandler('ipc:ack-seq')
  ipcMain.handle('ipc:ack-seq', withRateLimit(
    'ipc:ack-seq', RATE_LIMITS.BURST,
    (event, request: ScannerAckRequest | ScannerAckRequest[]): ScannerAckResponse | ScannerAckResponse[] => {
      if (!scannerManager || event.sender !== mainWindow.webContents) {
        const reject = (item: ScannerAckRequest): ScannerAckResponse => ({
          accepted: false,
          channel: item?.channel ?? '',
          ackedSeq: item?.seq ?? -1,
          lastSentSeq: null,
          pendingSeq: null
        })
        return Array.isArray(request) ? request.map(reject) : reject(request)
      }
      if (Array.isArray(request)) {
        return request.map(ackScannerRequest)
      }

      return ackScannerRequest(request)
    }
  ))
}

export function cleanupScannerHandlers(): void {
  // Reject queued renderer ACK batches until app exit, after the scanners are gone.
  ipcMain.removeHandler('scanner:snapshot')
  ipcMain.removeHandler('scanner:status')
  ipcMain.removeHandler('scanner:retry')
  ipcMain.removeHandler('ipc:request-resync')
  ipcMain.removeAllListeners('scanner:subscribe')
  subscribedSenders = new WeakSet()
  scannerManager = null
}
