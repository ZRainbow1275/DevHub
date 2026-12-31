import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, Menu, nativeImage, Tray } from 'electron'
import Store from 'electron-store'
import { resolveFeatureFlagDefault, type FeatureFlagName } from '@shared/feature-flags'
import { notificationSchema, type DevhubNotification, type NotifyEmitResponse } from '@shared/schemas/notification'
import { backupScheduleSchema } from '@shared/schemas/r8-runtime'
import { AIAliasManager } from './services/AIAliasManager'
import { AITaskTracker, toolTypeToCliParserTool } from './services/AITaskTracker'
import { auditLogger } from './services/AuditLogger'
import { BackgroundScannerManager } from './services/BackgroundScannerManager'
import { LocaleStore } from './services/LocaleStore'
import { NotificationService, notificationEventId } from './services/NotificationService'
import { PortScanner } from './services/PortScanner'
import { ScannerCache } from './services/ScannerCache'
import { SystemProcessScanner } from './services/SystemProcessScanner'
import { WindowManager } from './services/WindowManager'
import { CLIOutputParser } from './services/cli-parser/CLIOutputParser'
import { prepareResidentOpen, type ResidentOpenTarget } from './services/integrations/Win32ResidentOpen'
import { connectWin32ResidentSeat, NATIVE_RESIDENT_ENV } from './services/integrations/Win32ResidentSeat'
import { attachAiTaskNotificationEvents, createProcessResourceNotificationUpdater } from './services/monitor/MonitorNotifications'
import { createResidentConsoleReader } from './services/monitor/ResidentConsoleReader'
import { configureProcessScanner, requiresFullMonitor } from './services/monitor/ResidentMonitorSettings'
import { holdMonitorForPark } from './services/monitor/holdMonitorForPark'
import { getUnifiedNotificationService } from './services/notification/NotificationService'
import { PowerShellGateway } from './services/runtime/PowerShellGateway'
import { AppStore } from './store/AppStore'
import { DEVHUB_APP_ID, DEVHUB_TOAST_ACTIVATOR_CLSID, resolveDevhubIconPath } from './utils/appIcon'
import { installSafeConsole } from './utils/safeConsole'
import { RESIDENT_MONITOR_ARG, RESIDENT_NOTIFICATIONS_ARG, takeResidentNotificationHandoff } from './residentEntryArgs'

interface ResidentProfile {
  notifications?: unknown[]
  featureOverrides?: Record<string, unknown>
  backupSchedule?: unknown
  watchdogConfig?: { enabled?: boolean }
  watchdogInstances?: unknown[]
}

installSafeConsole()
const claim = process.env[NATIVE_RESIDENT_ENV]
delete process.env[NATIVE_RESIDENT_ENV]
takeResidentNotificationHandoff(process.env)

async function startMonitor(): Promise<void> {
  const executable = join(process.resourcesPath, 'helpers', 'devhub-resident-win32-x64.exe')
  const seat = await connectWin32ResidentSeat(claim, process.ppid, executable, 'monitor')
  if (!seat) { app.exit(2); return }
  if (!app.requestSingleInstanceLock()) { seat.dispose(); app.exit(4); return }

  let pendingOpen: ResidentOpenTarget | undefined
  const queueOpen = (_event: Electron.Event, argv: string[]) => {
    if (!argv.includes(RESIDENT_MONITOR_ARG)) {
      pendingOpen = argv.includes(RESIDENT_NOTIFICATIONS_ARG) ? 'notifications' : 'workbench'
    }
  }
  app.on('second-instance', queueOpen)
  await app.whenReady()

  const appStore = new AppStore()
  const getSettings = () => appStore.getSettings()
  const store = new Store<ResidentProfile>({ name: 'devhub-r8-runtime' })
  const flag = (name: FeatureFlagName): boolean => {
    const override = store.get('featureOverrides')?.[name]
    return typeof override === 'boolean' ? override : resolveFeatureFlagDefault(name)
  }
  const watchdogInstances = store.get('watchdogInstances')
  const watchdogActive = store.get('watchdogConfig')?.enabled !== false && Array.isArray(watchdogInstances)
    && watchdogInstances.some(instance => instance && typeof instance === 'object' && 'state' in instance && instance.state !== 'dead')
  const backup = backupScheduleSchema.safeParse(store.get('backupSchedule', {}))
  if (requiresFullMonitor(getSettings(), flag) || watchdogActive || !backup.success || backup.data.enabled) {
    console.warn('Resident monitor needs the workbench to keep the configured services running')
    seat.dispose()
    app.exit(2)
    return
  }

  app.setAppUserModelId(DEVHUB_APP_ID)
  app.setToastActivatorCLSID(DEVHUB_TOAST_ACTIVATOR_CLSID)
  const locale = new LocaleStore()
  const getLocale = () => locale.getLocale()
  const english = getLocale() === 'en-US'
  const icon = nativeImage.createFromPath(resolveDevhubIconPath(__dirname))
  if (icon.isEmpty()) throw new Error('E_RESIDENT_TRAY_ICON')
  const tray = new Tray(icon)
  const tooltip = english ? 'DevHub · Background monitoring' : 'DevHub · 后台监测'
  tray.setToolTip(tooltip)

  const notifications = getUnifiedNotificationService()
  const existing = store.get('notifications')
  const history: DevhubNotification[] = []
  if (Array.isArray(existing)) {
    for (const row of existing) {
      const parsed = notificationSchema.safeParse(row)
      if (parsed.success) history.push(parsed.data)
    }
  }
  notifications.hydrate(history)
  const detachSettings = notifications.setNotificationSettingsReader(() => getSettings().notification)
  const detachHistory = notifications.setHistoryChangeHandler(rows => { store.set('notifications', [...rows]) })
  const emitNotification = async (input: unknown): Promise<NotifyEmitResponse> => flag('R8.C.notify.system')
    ? notifications.emit(input) : { id: randomUUID(), suppressed: true, aggregated: false, occurrenceCount: 1, deliveries: [] }
  const legacy = new NotificationService(undefined, emitNotification, { getLocale })
  const settings = getSettings()
  legacy.setConfig({
    enabled: settings.notification.enabled,
    types: { ...legacy.getConfig().types, ...settings.notification.typeToggles }
  })

  const cache = new ScannerCache()
  const gateway = new PowerShellGateway({ concurrency: 1 })
  const ports = new PortScanner(gateway)
  const processes = new SystemProcessScanner(ports, gateway)
  // The background has no table to enrich; raw inventory still carries the PID generation.
  configureProcessScanner(processes, settings.process, false, flag('R9.F2.allProcessMode'))
  const windows = new WindowManager(gateway)
  const tracker = new AITaskTracker(processes, new AIAliasManager())
  const manager = new BackgroundScannerManager(cache)
  manager.setScanners({ processScanner: processes, portScanner: ports, windowManager: windows, aiTaskTracker: tracker })

  let parser: CLIOutputParser | undefined
  const consoleReader = createResidentConsoleReader(gateway, () => flag('R9.console.bridge'))
  tracker.setDetectionDependencies({
    isFlagEnabled: flag,
    contentReader: consoleReader,
    titleReader: consoleReader,
    contentParser: {
      parseTail: (toolType, instanceId, chunk, observedAt) => (parser ??= new CLIOutputParser()).parseSnapshot({
        chunk, tool: toolTypeToCliParserTool(toolType), instanceId, stream: 'stdout', strategy: 'line', observedAt
      })
    },
    stateFlipLog: entry => auditLogger.log('ai:state-flip', entry, entry.terminationReason === 'error' ? 'error' : 'success')
  })
  const detachAi = attachAiTaskNotificationEvents(tracker, {
    getNotificationService: () => legacy, getToolDisplayName: AIAliasManager.getToolDisplayName, notificationEventId
  })
  const resource = createProcessResourceNotificationUpdater({ getSettings, getLocale, emitNotification })
  processes.onUpdate(rows => resource.onUpdate(rows))

  let starting = true
  let opening = false
  let stopping = false
  let quitRequested = false
  const shutdown = async (exitCode: number, isParkCurrent?: () => boolean) => {
    if (stopping) return
    stopping = true
    clearInterval(poll)
    const timeout = setTimeout(() => app.exit(1), 7_000)
    let quitLease: Awaited<ReturnType<typeof holdMonitorForPark>> = null
    try {
      if (exitCode === 0 && !isParkCurrent) {
        quitLease = await holdMonitorForPark(manager, notifications, gateway)
        isParkCurrent = quitLease?.isCurrent
        if (!quitLease) exitCode = 1
      }
      await manager.stopAll()
      detachAi()
      tracker.cleanup()
      windows.cleanup()
      const forced = await gateway.shutdown()
      if (forced > 0 || (isParkCurrent && !isParkCurrent())) exitCode = 1
    } catch (error) {
      console.warn('Resident monitor shutdown failed:', error)
      exitCode = 1
    } finally {
      clearTimeout(timeout)
      quitLease?.release()
      detachHistory()
      detachSettings()
      seat.dispose()
      tray.destroy()
      app.exit(exitCode)
    }
  }
  const quit = () => {
    quitRequested = true
    if (!opening && !starting) void shutdown(0)
  }
  const open = async (target: ResidentOpenTarget, receipt?: string): Promise<boolean> => {
    if (starting || opening || stopping || quitRequested) return false
    opening = true
    let lease: Awaited<ReturnType<typeof holdMonitorForPark>> = null
    let successor: Awaited<ReturnType<typeof prepareResidentOpen>> = null
    let committed = false
    try {
      lease = await holdMonitorForPark(manager, notifications, gateway)
      if (quitRequested || !lease?.isCurrent()) return false
      successor = await prepareResidentOpen(executable, app.getPath('userData'), target, receipt)
      if (quitRequested || !lease.isCurrent() || !successor?.commit()) return false
      committed = true
      void shutdown(0, lease.isCurrent)
      return true
    } catch (error) {
      console.warn('Resident workbench opening failed:', error)
      return false
    } finally {
      if (!committed) {
        try { successor?.cancel() } finally { lease?.release() }
        opening = false
        if (quitRequested) void shutdown(0)
        else tray.setToolTip(english ? 'DevHub · Try opening the workbench again' : 'DevHub · 请重试打开工作台')
      }
    }
  }

  const openWorkbench = () => { pendingOpen = 'workbench' }
  tray.on('click', openWorkbench)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: english ? 'Open DevHub' : '打开 DevHub', click: openWorkbench },
    { label: english ? 'Quit' : '退出', click: quit }
  ]))
  app.on('before-quit', event => { event.preventDefault(); quit() })
  const poll = setInterval(() => {
    if (starting) return
    if (seat.takeQuit()) quit()
    else if (seat.takeShow()) openWorkbench()
    if (!opening && !stopping && !quitRequested && pendingOpen) {
      const target = pendingOpen
      pendingOpen = undefined
      tray.setToolTip(tooltip)
      void open(target)
    }
  }, 200)
  await manager.startAll()
  const bounds = tray.getBounds()
  const scansReady = Object.values(cache.getScanStatus()).every(scan => scan.lastUpdated > 0 && scan.error === null)
  starting = false
  if (quitRequested || seat.takeQuit() || !scansReady || bounds.width <= 0 || bounds.height <= 0 || !seat.signalReady()) {
    await shutdown(1)
    return
  }
  notifications.installWindowsActivationHandler(app.isPackaged, receipt => open('notifications', receipt))
}

void startMonitor().catch(error => {
  console.error('Resident monitor startup failed:', error)
  app.exit(1)
})
