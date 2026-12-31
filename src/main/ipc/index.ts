import { randomUUID } from 'crypto'
import { ipcMain, BrowserWindow, dialog, shell, app } from 'electron'
import type { WebContents } from 'electron'
import {
  IPC_CHANNELS,
  LAYOUT_MODE_VALUES,
  ProjectOpenTarget,
  type ProjectScanProgress,
  type ProjectScanReport,
  type ProjectWatcherEvent,
} from '@shared/types'
import { projectScanCancelRequestSchema, projectScanStartRequestSchema } from '@shared/schemas/project-scan'
import type { ProjectDetailQueryOptions } from '@shared/types-extended'
import { processSettingsUpdateSchema } from '@shared/schemas/process-settings'
import { themeDecorationConfigSchema } from '@shared/schemas/r8-runtime'
import { buildProjectWatchPaths, ProjectWatcher } from '../services/ProjectWatcher'
import { AppStore } from '../store/AppStore'
import { ProcessManager } from '../services/ProcessManager'
import { ToolMonitor } from '../services/ToolMonitor'
import { ProjectScanner } from '../services/ProjectScanner'
import { validatePath, parseProjectConfig } from '../utils/security'
import { guardProtoPollution, validateTagOrGroup, trimTagOrGroup } from '../utils/validation'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import { applyProcessSettings, requestProcessScanMode, setupProcessHandlers, cleanupProcessHandlers } from './processHandlers'
import { setupPortHandlers, cleanupPortHandlers } from './portHandlers'
import { setupWindowHandlers, cleanupWindowHandlers } from './windowHandlers'
import { setupAITaskHandlers, cleanupAITaskHandlers } from './aiTaskHandlers'
import { setupNotificationHandlers, cleanupNotificationHandlers } from './notificationHandlers'
import { setupTaskHistoryHandlers, cleanupTaskHistoryHandlers } from './taskHistoryHandlers'
import { setupScannerHandlers, cleanupScannerHandlers } from './scannerHandlers'
import { setupDevObservabilityHandlers, cleanupDevObservabilityHandlers } from './devObservabilityHandlers'
import { setupTopologyHandlers, cleanupTopologyHandlers } from './topologyHandlers'
import { setupR8RuntimeHandlers, cleanupR8RuntimeHandlers } from './r8RuntimeHandlers'
import { setupI18nHandlers, cleanupI18nHandlers } from './i18nHandlers'
import { setupA11yHandlers, cleanupA11yHandlers } from './a11yHandlers'
import { setupIconHandlers, cleanupIconHandlers } from './iconHandlers'
import { BackgroundScannerManager } from '../services/BackgroundScannerManager'
import { R8RuntimeService } from '../services/R8RuntimeService'
import type { SharedMonitorRuntime } from './runtimeBundle'
import { openProjectInTarget } from '../utils/projectLauncher'
import { applyAutoStartSetting } from '../utils/autoStart'
import { allSettledBounded, parseProjectUpdate, parseRegisteredProjectPathBatch, requireRegisteredProjectPath } from './projectDetailAccess'
import { redactLogEntry } from '@shared/utils/logRedactor'
import { CLOSE_PREFERENCE_WRITE_ERROR, closePreferenceSchema, windowCloseResolveSchema } from '@shared/schemas/window-close'
import type { MainWindowClosePolicy } from '../services/MainWindowClosePolicy'
import { homedir } from 'node:os'
import { EnvironmentUpdateService } from '../services/update/EnvironmentUpdateService'
import { setupEnvironmentUpdateHandlers, cleanupEnvironmentUpdateHandlers } from './environmentUpdateHandlers'
import { createStartupProcessActivation, type StartupRendererReady } from './startupProcessActivation'
import { getUnifiedNotificationService } from '../services/notification/NotificationService'

const projectScanner = new ProjectScanner()
const projectWatcher = new ProjectWatcher()
const MAX_PROJECT_WATCH_PATHS = 128
const PROJECT_GIT_BATCH_CONCURRENCY = 8
let activeR8RuntimeService: R8RuntimeService | null = null
let environmentUpdateService: EnvironmentUpdateService | null = null
let residentWorkbenchHeld = false
let disposeProjectWatcherRuntime: (() => Promise<void>) | null = null

interface ActiveProjectScanJob {
  controller: AbortController
  sender: WebContents
  progress: ProjectScanProgress
}

const activeProjectScanJobs = new Map<string, ActiveProjectScanJob>()
let latestProjectScanReport: ProjectScanReport | null = null
const activeLogSubscriptions = new Map<WebContents, Map<string, () => void>>()

function clearLogSubscriptionsForSender(sender: WebContents): void {
  const subscriptions = activeLogSubscriptions.get(sender)
  if (!subscriptions) return
  for (const unsubscribe of subscriptions.values()) unsubscribe()
  activeLogSubscriptions.delete(sender)
}

function clearAllLogSubscriptions(): void {
  for (const sender of activeLogSubscriptions.keys()) clearLogSubscriptionsForSender(sender)
}

function sendProjectScanEvent(sender: WebContents, channel: string, payload: unknown): void {
  if (!sender.isDestroyed()) sender.send(channel, payload)
}

function parseProjectDetailQueryOptions(value: unknown): ProjectDetailQueryOptions {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Project detail options must be an object')
  }
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((key) => key !== 'force') || (record.force !== undefined && typeof record.force !== 'boolean')) {
    throw new Error('Project detail options are invalid')
  }
  return record.force === undefined ? {} : { force: record.force }
}

export function getR8RuntimeServiceForTests(): R8RuntimeService | null {
  return activeR8RuntimeService
}

export function getOwnedRuntimeWork(): import('@shared/schemas/window-close').OwnedWork[] {
  const updates = (environmentUpdateService?.getOwnedWork() ?? []).map(({ id, title, evidence, startedAt }) => ({ id, title, evidence, startedAt, state: 'active' as const }))
  return [...(activeR8RuntimeService?.getOwnedWork() ?? []), ...updates]
}

export function holdDrainedWorkbenchOwners(projects: ProcessManager): (() => void) | null {
  const runtime = activeR8RuntimeService
  const updates = environmentUpdateService
  if (!runtime || !updates || residentWorkbenchHeld || activeProjectScanJobs.size > 0) return null

  const releases: Array<() => void> = []
  let released = false
  const release = () => {
    if (released) return
    released = true
    for (const unlock of releases.splice(0).reverse()) unlock()
    residentWorkbenchHeld = false
  }
  try {
    for (const hold of [() => projects.holdDrainedProjects(), () => runtime.holdDrainedRuntime(), () => updates.holdDrainedUpdates()]) {
      const unlock = hold()
      if (!unlock) return null
      releases.push(unlock)
    }
    residentWorkbenchHeld = true
    return release
  } finally {
    if (!residentWorkbenchHeld) release()
  }
}

export async function restorePinnedPopoutsAfterScannerHydration(): Promise<void> {
  if (!activeR8RuntimeService) throw new Error('R8 runtime unavailable after scanner hydration')
  await activeR8RuntimeService.restorePinnedPopouts()
}

export function registerIpcHandlers(
  appStore: AppStore,
  processManager: ProcessManager,
  toolMonitor: ToolMonitor,
  getMainWindow: () => BrowserWindow | null,
  scannerManager?: BackgroundScannerManager,
  runtime?: SharedMonitorRuntime,
  closePolicy?: MainWindowClosePolicy,
  onStartupRendererReady?: StartupRendererReady
): void {
  let r8RuntimeService: R8RuntimeService | null = null
  const configuredProjectWatchPaths = (): string[] => {
    const settings = appStore.getSettings()
    return buildProjectWatchPaths(
      settings.scan.scanRoots,
      appStore.getProjects().map(project => project.path)
    )
  }
  let projectWatcherDesired = projectWatcher.isRunning
  let watcherReconfiguration = Promise.resolve()
  const reconfigureProjectWatcher = (): Promise<void> => {
    watcherReconfiguration = watcherReconfiguration.catch(() => undefined)
      .then(async () => {
        if (!projectWatcherDesired) return
        const paths = configuredProjectWatchPaths()
        if (projectWatcher.isRunning) await projectWatcher.updatePaths(paths)
        else if (paths.length > 0) await projectWatcher.start(paths)
      })
      .catch(() => {
        const mainWin = getMainWindow()
        if (mainWin && !mainWin.isDestroyed()) {
          mainWin.webContents.send(IPC_CHANNELS.PROJECTS_WATCHER_DETECTED, [{
            type: 'error',
            dirPath: '',
            detections: [],
            unavailableReason: 'project-watcher-unavailable',
          } satisfies ProjectWatcherEvent])
        }
      })
    return watcherReconfiguration
  }
  disposeProjectWatcherRuntime = async () => {
    projectWatcherDesired = false
    await watcherReconfiguration.catch(() => undefined)
    await projectWatcher.stop()
  }

  // ==================== Project Handlers ====================

  ipcMain.handle(IPC_CHANNELS.PROJECTS_LIST, withRateLimit(
    IPC_CHANNELS.PROJECTS_LIST, RATE_LIMITS.QUERY,
    () => {
      return appStore.getProjects()
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_GET, withRateLimit(
    IPC_CHANNELS.PROJECTS_GET, RATE_LIMITS.QUERY,
    (_, id: string) => {
      return appStore.getProject(id)
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_ADD, withRateLimit(
    IPC_CHANNELS.PROJECTS_ADD, RATE_LIMITS.ACTION,
    async (_, inputPath: string) => {
      // Validate path security
      const settings = appStore.getSettings()
      const validation = validatePath(inputPath, settings.scan.allowedPaths)

      if (!validation.valid) {
        throw new Error(validation.error)
      }

      // Parse project configuration (multi-ecosystem support)
      const pkgInfo = parseProjectConfig(validation.normalized!)

      if (!pkgInfo.valid) {
        throw new Error(pkgInfo.error)
      }

      // Check for duplicates
      const existing = appStore.getProjects()
      if (existing.some((p) => p.path.toLowerCase() === validation.normalized!.toLowerCase())) {
        throw new Error('Project already exists')
      }

      // Determine default script based on project type
      const scripts = pkgInfo.scripts || []
      let defaultScript = scripts[0] || 'start'
      if (pkgInfo.projectType === 'npm' || pkgInfo.projectType === 'pnpm' || pkgInfo.projectType === 'yarn') {
        defaultScript = scripts.includes('dev') ? 'dev' : scripts[0] || 'start'
      } else if (pkgInfo.projectType === 'rust') {
        defaultScript = 'run'
      } else if (pkgInfo.projectType === 'go') {
        defaultScript = 'run'
      } else if (pkgInfo.projectType === 'java-maven' || pkgInfo.projectType === 'java-gradle') {
        defaultScript = scripts.includes('build') ? 'build' : scripts[0] || 'build'
      }

      // Add project
      const project = appStore.addProject({
        name: pkgInfo.name!,
        path: validation.normalized!,
        projectType: pkgInfo.projectType || 'unknown',
        scripts,
        defaultScript,
        tags: [],
        status: 'stopped'
      })

      await reconfigureProjectWatcher()
      return project
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_REMOVE, withRateLimit(
    IPC_CHANNELS.PROJECTS_REMOVE, RATE_LIMITS.ACTION,
    async (_, id: string) => {
      // Stop if running
      if (processManager.isRunning(id)) {
        await processManager.stop(id)
      }

      const removed = appStore.removeProject(id)
      await reconfigureProjectWatcher()
      return removed
    }
  ))

  ipcMain.handle(
    IPC_CHANNELS.PROJECTS_UPDATE,
    withRateLimit(
      IPC_CHANNELS.PROJECTS_UPDATE, RATE_LIMITS.ACTION,
      (_, id: unknown, updates: unknown) => {
        if (typeof id !== 'string' || id.length === 0 || id.length > 128 || id.includes('\0')) {
          throw new Error('E_PROJECT_UPDATE_INVALID')
        }
        const project = appStore.getProject(id)
        if (!project) throw new Error('E_PROJECT_UPDATE_INVALID')
        const safeUpdates = parseProjectUpdate(updates)
        if (safeUpdates.defaultScript && !project.scripts.includes(safeUpdates.defaultScript)) {
          throw new Error('E_PROJECT_UPDATE_INVALID')
        }
        return appStore.updateProject(id, safeUpdates)
      }
    )
  )

  // ==================== Process Handlers ====================

  ipcMain.handle(
    IPC_CHANNELS.PROCESS_START,
    withRateLimit(
      IPC_CHANNELS.PROCESS_START, RATE_LIMITS.ACTION,
      async (_, projectId: string, script: string) => {
        const project = appStore.getProject(projectId)
        if (!project) {
          throw new Error('Project not found')
        }

        await processManager.start(project, script)

        // Update project status in store
        appStore.updateProject(projectId, { status: 'running' })

        return true
      }
    )
  )

  ipcMain.handle(IPC_CHANNELS.PROCESS_STOP, withRateLimit(
    IPC_CHANNELS.PROCESS_STOP, RATE_LIMITS.ACTION,
    async (_, projectId: string) => {
      await processManager.stop(projectId)
      appStore.updateProject(projectId, { status: 'stopped' })
      return true
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROCESS_STATUS, withRateLimit(
    IPC_CHANNELS.PROCESS_STATUS, RATE_LIMITS.QUERY,
    (_, projectId: string) => {
      return processManager.isRunning(projectId)
    }
  ))

  // Set up process manager callbacks
  processManager.setStatusCallback((projectId, status, pid) => {
    appStore.updateProject(projectId, { status, pid })
    getMainWindow()?.webContents.send('process:status-change', { projectId, status, pid })
  })

  // Forward logs to renderer. A sender may have several visible readers, while
  // each project still owns only one main-process subscription per sender.
  ipcMain.on('log:subscribe', (event, projectId: unknown) => {
    runtime?.metricsCollector?.trackIpcChannel('log:subscribe')

    if (typeof projectId !== 'string' || !appStore.getProject(projectId)) return

    let subscriptions = activeLogSubscriptions.get(event.sender)
    if (!subscriptions) {
      subscriptions = new Map()
      activeLogSubscriptions.set(event.sender, subscriptions)
      event.sender.once('destroyed', () => clearLogSubscriptionsForSender(event.sender))
    }
    if (subscriptions.has(projectId)) return

    const unsubscribe = processManager.onLog(projectId, (entry) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(IPC_CHANNELS.LOG_ENTRY, redactLogEntry(entry))
      }
    })

    subscriptions.set(projectId, unsubscribe)
  })

  ipcMain.on('log:unsubscribe', (event, projectId: unknown) => {
    runtime?.metricsCollector?.trackIpcChannel('log:unsubscribe')
    if (typeof projectId !== 'string') return
    const subscriptions = activeLogSubscriptions.get(event.sender)
    subscriptions?.get(projectId)?.()
    subscriptions?.delete(projectId)
  })

  ipcMain.on(IPC_CHANNELS.LOG_CLEAR, (_event, projectId: unknown) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.LOG_CLEAR)

    if (typeof projectId !== 'string') {
      return
    }

    // The visible log buffer is renderer-owned today. This receiver keeps the
    // public preload channel live and leaves room for future persisted sinks.
    void projectId
  })

  // ==================== Settings Handlers ====================

  // 允许更新的顶级设置分类白名单
  const ALLOWED_SETTINGS_CATEGORIES = [
    'appearance', 'scan', 'process', 'notification', 'window', 'advanced', 'firstLaunchDone'
  ] as const

  // 每个分类允许的字段白名单
  const ALLOWED_CATEGORY_FIELDS: Record<string, readonly string[]> = {
    appearance: ['theme', 'followSystemTheme', 'fontSize', 'sidebarPosition', 'compactMode', 'enableAnimations', 'holidayDecorationsEnabled', 'holidayAutoPromptEnabled', 'holidayFocusMode', 'layoutMode', 'informationDensity', 'radiusFamily', 'motionLevel', 'decoration'],
    scan: ['scanDrives', 'scanRoots', 'allowedPaths', 'excludePaths', 'checkInterval', 'maxScanDepth', 'fileTypeFilters'],
    process: [
      'enabled',
      'scanInterval',
      'defaultView',
      'density',
      'visibleColumns',
      'defaultSort',
      'defaultSortDirection',
      'groupBy',
      'loadDeepFields',
      'showSystemProcesses',
      'showProtectedProcesses',
      'historyRetentionDays',
      'autoCleanZombies',
      'zombiePolicy',
      'zombieThresholdMinutes',
      'cpuWarningThreshold',
      'memoryWarningThresholdMB',
      'alertDurationSeconds',
      'alertCooldownMinutes',
      'whitelist',
      'blacklist',
    ],
    notification: ['enabled', 'typeToggles', 'sound', 'persistent', 'quietHoursEnabled', 'quietHoursStart', 'quietHoursEnd'],
    window: ['enabled', 'autoGroupStrategy', 'saveLayoutOnExit', 'snapToEdges', 'portPopout'],
    advanced: ['autoStartOnBoot', 'minimizeToTray', 'lowMemoryRendering', 'dataStoragePath', 'logLevel', 'developerMode'],
  }

  function sanitizePortPopoutSettings(value: unknown): Record<string, unknown> | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    guardProtoPollution(value)

    const candidate = value as Record<string, unknown>
    const sanitized: Record<string, unknown> = {}
    const triggerEnabled = candidate.triggerEnabled
    if (typeof triggerEnabled === 'object' && triggerEnabled !== null && !Array.isArray(triggerEnabled)) {
      guardProtoPollution(triggerEnabled)
      const triggerCandidate = triggerEnabled as Record<string, unknown>
      const sanitizedTriggers: Record<string, boolean> = {}
      for (const key of ['hover', 'click', 'drag', 'contextMenu'] as const) {
        if (typeof triggerCandidate[key] === 'boolean') {
          sanitizedTriggers[key] = triggerCandidate[key] as boolean
        }
      }
      if (Object.keys(sanitizedTriggers).length > 0) {
        sanitized.triggerEnabled = sanitizedTriggers
      }
    }

    if (typeof candidate.hoverDelayMs === 'number') {
      sanitized.hoverDelayMs = candidate.hoverDelayMs
    }
    if (typeof candidate.dragThresholdPx === 'number') {
      sanitized.dragThresholdPx = candidate.dragThresholdPx
    }

    const syncPolicyDefault = candidate.syncPolicyDefault
    if (typeof syncPolicyDefault === 'object' && syncPolicyDefault !== null && !Array.isArray(syncPolicyDefault)) {
      guardProtoPollution(syncPolicyDefault)
      const syncPolicyCandidate = syncPolicyDefault as Record<string, unknown>
      const sanitizedSyncPolicy: Record<string, unknown> = {}
      for (const key of ['selection', 'filters', 'sort', 'search', 'theme', 'density', 'hover', 'scroll'] as const) {
        if (typeof syncPolicyCandidate[key] === 'boolean') {
          sanitizedSyncPolicy[key] = syncPolicyCandidate[key] as boolean
        }
      }
      if (typeof syncPolicyCandidate.direction === 'string') {
        sanitizedSyncPolicy.direction = syncPolicyCandidate.direction
      }
      if (Object.keys(sanitizedSyncPolicy).length > 0) {
        sanitized.syncPolicyDefault = sanitizedSyncPolicy
      }
    }

    return Object.keys(sanitized).length > 0 ? sanitized : null
  }

  /**
   * Recursively filter settings object through the whitelist.
   * Only allows known categories and known fields within each category.
   */
  function sanitizeSettingsUpdate(updates: Record<string, unknown>): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {}
    for (const key of Object.keys(updates)) {
      if (!ALLOWED_SETTINGS_CATEGORIES.includes(key as typeof ALLOWED_SETTINGS_CATEGORIES[number])) {
        continue
      }
      if (key === 'firstLaunchDone') {
        if (typeof updates[key] === 'boolean') {
          sanitized[key] = updates[key]
        }
        continue
      }
      const categoryValue = updates[key]
      if (typeof categoryValue !== 'object' || categoryValue === null || Array.isArray(categoryValue)) {
        continue
      }
      guardProtoPollution(categoryValue)
      const allowedFields = ALLOWED_CATEGORY_FIELDS[key]
      if (!allowedFields) continue
      const sanitizedCategory: Record<string, unknown> = {}
      for (const field of Object.keys(categoryValue as Record<string, unknown>)) {
        if (allowedFields.includes(field)) {
          const fieldValue = (categoryValue as Record<string, unknown>)[field]
          if (key === 'window' && field === 'portPopout') {
            const sanitizedPortPopout = sanitizePortPopoutSettings(fieldValue)
            if (sanitizedPortPopout) sanitizedCategory[field] = sanitizedPortPopout
            continue
          }
          sanitizedCategory[field] = fieldValue
        }
      }
      if (Object.keys(sanitizedCategory).length > 0) {
        sanitized[key] = sanitizedCategory
      }
    }
    return sanitized
  }

  /**
   * Validate specific field types within settings categories.
   */
  function validateSettingsFields(sanitized: Record<string, unknown>): void {
    const appearance = sanitized.appearance as Record<string, unknown> | undefined
    if (appearance) {
      if ('theme' in appearance && !['constructivism', 'modern-light', 'warm-light', 'cyberpunk', 'swiss', 'dark', 'light'].includes(appearance.theme as string)) {
        throw new Error('theme must be a valid theme name')
      }
      if ('fontSize' in appearance && !['small', 'medium', 'large'].includes(appearance.fontSize as string)) {
        throw new Error('fontSize must be small, medium, or large')
      }
      if ('sidebarPosition' in appearance && !['left', 'right'].includes(appearance.sidebarPosition as string)) {
        throw new Error('sidebarPosition must be left or right')
      }
      if ('layoutMode' in appearance && !LAYOUT_MODE_VALUES.includes(appearance.layoutMode as typeof LAYOUT_MODE_VALUES[number])) {
        throw new Error('layoutMode must be auto, split, or stacked')
      }
      if ('informationDensity' in appearance && !['compact', 'standard', 'comfortable'].includes(appearance.informationDensity as string)) {
        throw new Error('informationDensity must be compact, standard, or comfortable')
      }
      if ('radiusFamily' in appearance && !['sharp', 'soft', 'round'].includes(appearance.radiusFamily as string)) {
        throw new Error('radiusFamily must be sharp, soft, or round')
      }
      if ('motionLevel' in appearance && !['reduced', 'balanced', 'expressive'].includes(appearance.motionLevel as string)) {
        throw new Error('motionLevel must be reduced, balanced, or expressive')
      }
      for (const field of ['holidayDecorationsEnabled', 'holidayAutoPromptEnabled', 'holidayFocusMode'] as const) {
        if (field in appearance && typeof appearance[field] !== 'boolean') {
          throw new Error(`${field} must be a boolean`)
        }
      }
      if ('decoration' in appearance) {
        appearance.decoration = themeDecorationConfigSchema.strict().parse(appearance.decoration)
      }
    }
    const scan = sanitized.scan as Record<string, unknown> | undefined
    if (scan) {
      if ('checkInterval' in scan && (typeof scan.checkInterval !== 'number' || scan.checkInterval < 500 || scan.checkInterval > 60000)) {
        throw new Error('checkInterval must be a number between 500 and 60000')
      }
      if ('scanDrives' in scan && !Array.isArray(scan.scanDrives)) {
        throw new Error('scanDrives must be an array')
      }
      for (const field of ['scanDrives', 'scanRoots', 'allowedPaths', 'excludePaths', 'fileTypeFilters'] as const) {
        if (field in scan && (!Array.isArray(scan[field]) || !(scan[field] as unknown[]).every((entry) => typeof entry === 'string'))) {
          throw new Error(`${field} must be an array of strings`)
        }
        const entries = scan[field] as string[] | undefined
        if (entries && (entries.length > 128 || entries.some((entry) => entry.length > 1024 || entry.includes('\0')))) {
          throw new Error(`${field} exceeds its bounded input limits`)
        }
      }
      if ('scanDrives' in scan && (scan.scanDrives as string[]).some((drive) => !/^[A-Za-z]$/.test(drive))) {
        throw new Error('scanDrives entries must be single drive letters')
      }
      if ('maxScanDepth' in scan && (typeof scan.maxScanDepth !== 'number' || !Number.isInteger(scan.maxScanDepth) || scan.maxScanDepth < 1 || scan.maxScanDepth > 20)) {
        throw new Error('maxScanDepth must be a number between 1 and 20')
      }
    }
    const process = sanitized.process as Record<string, unknown> | undefined
    if (process) {
      processSettingsUpdateSchema.parse(process)
    }
    const advanced = sanitized.advanced as Record<string, unknown> | undefined
    if (advanced) {
      if ('lowMemoryRendering' in advanced && typeof advanced.lowMemoryRendering !== 'boolean') {
        throw new Error('advanced.lowMemoryRendering must be a boolean')
      }
      if ('logLevel' in advanced && !['debug', 'info', 'warn', 'error'].includes(advanced.logLevel as string)) {
        throw new Error('logLevel must be debug, info, warn, or error')
      }
    }
    const windowSettings = sanitized.window as Record<string, unknown> | undefined
    if (windowSettings) {
      if ('autoGroupStrategy' in windowSettings && !['none', 'by-project', 'by-type'].includes(windowSettings.autoGroupStrategy as string)) {
        throw new Error('autoGroupStrategy must be none, by-project, or by-type')
      }
      const portPopout = windowSettings.portPopout as Record<string, unknown> | undefined
      if (portPopout) {
        guardProtoPollution(portPopout)
        const triggerEnabled = portPopout.triggerEnabled as Record<string, unknown> | undefined
        if (triggerEnabled) {
          guardProtoPollution(triggerEnabled)
          for (const field of ['hover', 'click', 'drag', 'contextMenu'] as const) {
            if (field in triggerEnabled && typeof triggerEnabled[field] !== 'boolean') {
              throw new Error(`window.portPopout.triggerEnabled.${field} must be boolean`)
            }
          }
        }
        if ('hoverDelayMs' in portPopout && (typeof portPopout.hoverDelayMs !== 'number' || portPopout.hoverDelayMs < 200 || portPopout.hoverDelayMs > 3000)) {
          throw new Error('window.portPopout.hoverDelayMs must be a number between 200 and 3000')
        }
        if ('dragThresholdPx' in portPopout && (typeof portPopout.dragThresholdPx !== 'number' || portPopout.dragThresholdPx < 4 || portPopout.dragThresholdPx > 32)) {
          throw new Error('window.portPopout.dragThresholdPx must be a number between 4 and 32')
        }
        const syncPolicyDefault = portPopout.syncPolicyDefault as Record<string, unknown> | undefined
        if (syncPolicyDefault) {
          guardProtoPollution(syncPolicyDefault)
          for (const field of ['selection', 'filters', 'sort', 'search', 'theme', 'density', 'hover', 'scroll'] as const) {
            if (field in syncPolicyDefault && typeof syncPolicyDefault[field] !== 'boolean') {
              throw new Error(`window.portPopout.syncPolicyDefault.${field} must be boolean`)
            }
          }
          if (
            'direction' in syncPolicyDefault
            && !['both', 'main-to-popout', 'popout-to-main', 'isolated'].includes(syncPolicyDefault.direction as string)
          ) {
            throw new Error('window.portPopout.syncPolicyDefault.direction must be a valid sync direction')
          }
        }
      }
    }
  }

  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, withRateLimit(
    IPC_CHANNELS.SETTINGS_GET, RATE_LIMITS.QUERY,
    () => {
      return appStore.getSettings()
    }
  ))

  ipcMain.handle(IPC_CHANNELS.SETTINGS_UPDATE, withRateLimit(
    IPC_CHANNELS.SETTINGS_UPDATE, RATE_LIMITS.ACTION,
    async (_, updates: unknown) => {
      // 类型验证
      if (typeof updates !== 'object' || updates === null || Array.isArray(updates)) {
        throw new Error('Invalid settings format')
      }

      // 防止原型污染
      guardProtoPollution(updates)

      // 白名单过滤 + 字段验证
      if ('environmentUpdates' in updates) throw new Error('E_FORBIDDEN:use environment update consent API')
      const sanitized = sanitizeSettingsUpdate(updates as Record<string, unknown>)
      validateSettingsFields(sanitized)

      // `showSystemProcesses` is an intent transition, not a save-only field.
      // Persist every other sparse field first, then let the one main-global
      // coordinator persist/apply/scan/publish the mode exactly once.
      const processUpdate = sanitized.process as Record<string, unknown> | undefined
      const requestedProcessMode = typeof processUpdate?.showSystemProcesses === 'boolean'
        ? (processUpdate.showSystemProcesses ? 'all' : 'dev')
        : null
      let hasOtherProcessFields = false
      const settingsWithoutMode = { ...sanitized }
      if (processUpdate && requestedProcessMode) {
        const { showSystemProcesses: _modeIntent, ...otherProcessFields } = processUpdate
        if (Object.keys(otherProcessFields).length > 0) {
          hasOtherProcessFields = true
          settingsWithoutMode.process = otherProcessFields
        } else {
          delete settingsWithoutMode.process
        }
      }

      if (Object.keys(settingsWithoutMode).length > 0) {
        appStore.updateSettings(settingsWithoutMode)
      }
      let updatedSettings = appStore.getSettings()
      // Apply OS-level auto-start only when the advanced section actually carried
      // the toggle, so unrelated settings updates do not touch the login item.
      const advancedUpdate = sanitized.advanced as Record<string, unknown> | undefined
      if (advancedUpdate && 'autoStartOnBoot' in advancedUpdate) {
        applyAutoStartSetting(updatedSettings.advanced.autoStartOnBoot)
      }
      if (sanitized.process && (!requestedProcessMode || hasOtherProcessFields)) {
        applyProcessSettings(updatedSettings.process)
      }
      if (requestedProcessMode) {
        await requestProcessScanMode(requestedProcessMode)
        updatedSettings = appStore.getSettings()
      }
      try {
        r8RuntimeService?.broadcastPopoutThemeSettings(updatedSettings)
      } catch (error) {
        console.warn('Popout theme broadcast failed:', error instanceof Error ? error.message : error)
      }
      if (sanitized.scan) await reconfigureProjectWatcher()
      return updatedSettings
    }
  ))

  // ==================== Tool Handlers ====================

  ipcMain.handle(IPC_CHANNELS.TOOL_STATUS, withRateLimit(
    IPC_CHANNELS.TOOL_STATUS, RATE_LIMITS.QUERY,
    () => {
      return toolMonitor.getAllToolStatus()
    }
  ))

  // ==================== Window Controls ====================

  ipcMain.handle(IPC_CHANNELS.WINDOW_TAKE_STARTUP_PROCESS, withRateLimit(
    IPC_CHANNELS.WINDOW_TAKE_STARTUP_PROCESS, RATE_LIMITS.QUERY,
    createStartupProcessActivation(process.platform === 'win32' ? process.argv : [], getMainWindow, {
      onRendererReady: onStartupRendererReady,
      // App pulls after its initialization screen, once the main DrawerProvider has mounted.
      onOwnedRendererReady: process.platform === 'win32'
        ? window => getUnifiedNotificationService(window).markStartupRendererReady(window)
        : undefined
    })
  ))

  ipcMain.on(IPC_CHANNELS.WINDOW_MINIMIZE, (event) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.WINDOW_MINIMIZE)
    ;(BrowserWindow.fromWebContents(event.sender) ?? getMainWindow())?.minimize()
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_MAXIMIZE, (event) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.WINDOW_MAXIMIZE)
    const win = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow()
    if (win?.isMaximized()) {
      win.unmaximize()
    } else {
      win?.maximize()
    }
  })

  const requireMainCloseSender = (sender: WebContents): MainWindowClosePolicy => {
    const win = getMainWindow()
    if (!win || win.isDestroyed() || sender !== win.webContents) throw new Error('E_FORBIDDEN:main window close sender')
    if (!closePolicy) throw new Error('E_UNAVAILABLE:main window close policy')
    return closePolicy
  }
  const requestMainClose = (sender: WebContents, origin: 'close' | 'quit'): void => {
    try {
      const policy = requireMainCloseSender(sender)
      void policy.request(origin).then(result => {
        if (result.status === 'failed' && !sender.isDestroyed()) sender.send(IPC_CHANNELS.WINDOW_CLOSE_RESULT, result)
      })
    } catch (error) { console.warn('Main window close refused:', error instanceof Error ? error.message : error) }
  }

  ipcMain.on(IPC_CHANNELS.WINDOW_CLOSE, (event) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.WINDOW_CLOSE)
    const mainWindow = getMainWindow()
    const targetWindow = BrowserWindow.fromWebContents(event.sender)
    if (!targetWindow) return
    if (targetWindow !== mainWindow) {
      targetWindow.close()
      return
    }
    requestMainClose(event.sender, 'close')
  })

  // Legacy channels use the same policy rather than bypassing persisted choice or owned-work checks.
  ipcMain.on(IPC_CHANNELS.WINDOW_HIDE_TO_TRAY, (event) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.WINDOW_HIDE_TO_TRAY)
    requestMainClose(event.sender, 'close')
  })

  ipcMain.on(IPC_CHANNELS.WINDOW_FORCE_CLOSE, (event) => {
    runtime?.metricsCollector?.trackIpcChannel(IPC_CHANNELS.WINDOW_FORCE_CLOSE)
    requestMainClose(event.sender, 'quit')
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_RESOLVE_CLOSE, withRateLimit(
    IPC_CHANNELS.WINDOW_RESOLVE_CLOSE, RATE_LIMITS.ACTION,
    (event, input: unknown) => {
      const policy = requireMainCloseSender(event.sender)
      return policy.resolve(windowCloseResolveSchema.parse(input))
    }
  ))
  ipcMain.handle(IPC_CHANNELS.WINDOW_SET_CLOSE_PREFERENCE, withRateLimit(
    IPC_CHANNELS.WINDOW_SET_CLOSE_PREFERENCE, RATE_LIMITS.ACTION,
    (event, input: unknown) => {
      requireMainCloseSender(event.sender)
      const preference = closePreferenceSchema.parse(input)
      appStore.updateSettings({ advanced: { ...appStore.getSettings().advanced, closePreference: preference } })
      const saved = appStore.getSettings()
      if (saved.advanced.closePreference !== preference) throw new Error(CLOSE_PREFERENCE_WRITE_ERROR)
      return saved
    }
  ))

  // ==================== Project Git & Dependency Handlers ====================

  ipcMain.handle('project:get-git-info', withRateLimit(
    'project:get-git-info', RATE_LIMITS.QUERY,
    async (_, projectPath: unknown, rawOptions: unknown) => {
      const registeredPath = requireRegisteredProjectPath(appStore.getProjects(), projectPath)
      const options = parseProjectDetailQueryOptions(rawOptions)
      return projectScanner.getGitInfo(registeredPath, options)
    }
  ))

  ipcMain.handle('project:get-git-info-batch', withRateLimit(
    'project:get-git-info-batch', RATE_LIMITS.QUERY,
    async (_, projectPaths: unknown) => {
      const uniquePaths = parseRegisteredProjectPathBatch(appStore.getProjects(), projectPaths)
      const settled = await allSettledBounded(
        uniquePaths,
        PROJECT_GIT_BATCH_CONCURRENCY,
        (projectPath) => projectScanner.getGitInfo(projectPath)
      )
      return settled.map((result, index) => {
        const projectPath = uniquePaths[index]
        if (result.status === 'fulfilled') {
          return { path: projectPath, ok: true as const, info: result.value }
        }
        const rawCode = result.reason instanceof Error
          ? result.reason.message
          : String((result.reason as { code?: unknown } | null)?.code ?? '')
        const error = /^E_[A-Z0-9_]+$/.test(rawCode) ? rawCode : 'E_GIT_INFO_UNAVAILABLE'
        return { path: projectPath, ok: false as const, error }
      })
    }
  ))

  ipcMain.handle('project:get-dependencies', withRateLimit(
    'project:get-dependencies', RATE_LIMITS.QUERY,
    async (_, projectPath: unknown, rawOptions: unknown) => {
      const registeredPath = requireRegisteredProjectPath(appStore.getProjects(), projectPath)
      const options = parseProjectDetailQueryOptions(rawOptions)
      return projectScanner.getDependencies(registeredPath, options)
    }
  ))

  // ==================== Dialog Handlers ====================

  ipcMain.handle('dialog:open-directory', withRateLimit(
    'dialog:open-directory', RATE_LIMITS.ACTION,
    async () => {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory']
      })

      if (result.canceled || !result.filePaths[0]) {
        return null
      }

      return result.filePaths[0]
    }
  ))

  // ==================== Tag/Group Handlers ====================

  ipcMain.handle('tags:list', withRateLimit(
    'tags:list', RATE_LIMITS.QUERY,
    () => appStore.getTags()
  ))

  ipcMain.handle('tags:add', withRateLimit(
    'tags:add', RATE_LIMITS.ACTION,
    (_, tag: unknown) => {
      validateTagOrGroup(tag)
      return appStore.addTag(trimTagOrGroup(tag))
    }
  ))

  ipcMain.handle('tags:remove', withRateLimit(
    'tags:remove', RATE_LIMITS.ACTION,
    (_, tag: unknown) => {
      validateTagOrGroup(tag)
      return appStore.removeTag(trimTagOrGroup(tag))
    }
  ))

  ipcMain.handle('groups:list', withRateLimit(
    'groups:list', RATE_LIMITS.QUERY,
    () => appStore.getGroups()
  ))

  ipcMain.handle('groups:add', withRateLimit(
    'groups:add', RATE_LIMITS.ACTION,
    (_, group: unknown) => {
      validateTagOrGroup(group)
      return appStore.addGroup(trimTagOrGroup(group))
    }
  ))

  ipcMain.handle('groups:remove', withRateLimit(
    'groups:remove', RATE_LIMITS.ACTION,
    (_, group: unknown) => {
      validateTagOrGroup(group)
      return appStore.removeGroup(trimTagOrGroup(group))
    }
  ))

  // ==================== Shell Handlers ====================

  ipcMain.handle('shell:open-path', withRateLimit(
    'shell:open-path', RATE_LIMITS.ACTION,
    async (_, inputPath: unknown) => {
      // 类型验证
      if (typeof inputPath !== 'string') {
        throw new Error('Path must be a string')
      }

      // 路径安全验证
      const settings = appStore.getSettings()
      const validation = validatePath(inputPath, settings.scan.allowedPaths)

      if (!validation.valid) {
        throw new Error(validation.error || 'Invalid path')
      }

      return shell.openPath(validation.normalized!)
    }
  ))

  ipcMain.handle('project:open-in-editor', withRateLimit(
    'project:open-in-editor', RATE_LIMITS.ACTION,
    async (_, request: unknown) => {
      if (!request || typeof request !== 'object') {
        throw new Error('Request must be an object')
      }

      const { projectPath, target } = request as {
        projectPath?: unknown
        target?: unknown
      }

      if (typeof projectPath !== 'string') {
        throw new Error('Project path must be a string')
      }

      const allowedTargets: ProjectOpenTarget[] = ['vscode', 'cursor', 'explorer', 'terminal']
      if (typeof target !== 'string' || !allowedTargets.includes(target as ProjectOpenTarget)) {
        throw new Error('Invalid open target')
      }

      const settings = appStore.getSettings()
      const validation = validatePath(projectPath, settings.scan.allowedPaths)

      if (!validation.valid) {
        throw new Error(validation.error || 'Invalid path')
      }

      await openProjectInTarget(target as ProjectOpenTarget, validation.normalized!)
      return true
    }
  ))

  // ==================== Project Scanning ====================

  ipcMain.handle(IPC_CHANNELS.PROJECTS_SCAN_START, withRateLimit(
    IPC_CHANNELS.PROJECTS_SCAN_START, RATE_LIMITS.SCAN,
    async (event, input: unknown) => {
      const parsed = projectScanStartRequestSchema.parse(input)
      if (residentWorkbenchHeld) throw new Error('E_WORKBENCH_RESIDENT_HANDOFF')
      const runningJob = [...activeProjectScanJobs.entries()][0]
      if (runningJob) {
        throw new Error(`E_PROJECT_SCAN_ALREADY_RUNNING:${runningJob[0]}`)
      }

      const settings = appStore.getSettings()
      let manualRoot: string | undefined
      if (parsed.mode === 'directory') {
        const validation = validatePath(parsed.rootPath!, settings.scan.allowedPaths)
        if (!validation.valid) throw new Error(validation.error || 'Invalid scan root')
        manualRoot = validation.normalized!
      }

      const jobId = randomUUID()
      const startedAt = Date.now()
      const controller = new AbortController()
      const initialProgress: ProjectScanProgress = {
        jobId,
        status: 'running',
        startedAt,
        updatedAt: startedAt,
        completedAt: null,
        lastScanAt: settings.scan.lastScanAt,
        currentSource: null,
        currentPath: null,
        scannedDirectories: 0,
        discoveredProjects: 0,
        errorCount: 0,
        elapsedMs: 0,
        timeoutMs: 45_000,
      }
      const sender = event.sender
      const job: ActiveProjectScanJob = { controller, sender, progress: initialProgress }
      activeProjectScanJobs.set(jobId, job)

      const abortOnDestroyed = (): void => controller.abort()
      sender.once('destroyed', abortOnDestroyed)

      void projectScanner.scanAssets({
        mode: parsed.mode,
        scanDrives: settings.scan.scanDrives,
        scanRoots: settings.scan.scanRoots,
        manualRoot,
        excludePaths: settings.scan.excludePaths,
        maxDepth: settings.scan.maxScanDepth,
        timeoutMs: 45_000,
        signal: controller.signal,
        jobId,
        lastScanAt: settings.scan.lastScanAt,
        onProgress: (progress) => {
          job.progress = progress
          sendProjectScanEvent(sender, IPC_CHANNELS.PROJECTS_SCAN_PROGRESS, progress)
        },
      }).then((report) => {
        latestProjectScanReport = report
        const currentSettings = appStore.getSettings()
        appStore.updateSettings({
          scan: { ...currentSettings.scan, lastScanAt: report.progress.completedAt },
        })
        sendProjectScanEvent(sender, IPC_CHANNELS.PROJECTS_SCAN_FINISHED, report)
      }).catch((error: unknown) => {
        const completedAt = Date.now()
        const progress: ProjectScanProgress = {
          ...job.progress,
          status: 'failed',
          currentSource: null,
          currentPath: null,
          updatedAt: completedAt,
          completedAt,
          lastScanAt: completedAt,
          elapsedMs: completedAt - startedAt,
          errorCount: job.progress.errorCount + 1,
        }
        const report: ProjectScanReport = {
          progress,
          results: [],
          errors: [{ path: null, source: null, message: error instanceof Error ? error.message : String(error) }],
        }
        latestProjectScanReport = report
        const currentSettings = appStore.getSettings()
        appStore.updateSettings({
          scan: { ...currentSettings.scan, lastScanAt: completedAt },
        })
        sendProjectScanEvent(sender, IPC_CHANNELS.PROJECTS_SCAN_FINISHED, report)
      }).finally(() => {
        sender.removeListener('destroyed', abortOnDestroyed)
        activeProjectScanJobs.delete(jobId)
      })

      return { jobId, startedAt }
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_SCAN_CANCEL, withRateLimit(
    IPC_CHANNELS.PROJECTS_SCAN_CANCEL, RATE_LIMITS.ACTION,
    async (event, input: unknown) => {
      const parsed = projectScanCancelRequestSchema.parse(input)
      const job = activeProjectScanJobs.get(parsed.jobId)
      if (!job || job.sender.id !== event.sender.id) return { cancelled: false }
      job.controller.abort()
      return { cancelled: true }
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_SCAN_STATUS, withRateLimit(
    IPC_CHANNELS.PROJECTS_SCAN_STATUS, RATE_LIMITS.QUERY,
    async (): Promise<ProjectScanProgress> => {
      const active = [...activeProjectScanJobs.values()][0]
      if (active) return { ...active.progress }
      if (latestProjectScanReport) return { ...latestProjectScanReport.progress }
      const now = Date.now()
      return {
        jobId: null,
        status: 'idle',
        startedAt: null,
        updatedAt: now,
        completedAt: null,
        lastScanAt: appStore.getSettings().scan.lastScanAt,
        currentSource: null,
        currentPath: null,
        scannedDirectories: 0,
        discoveredProjects: 0,
        errorCount: 0,
        elapsedMs: 0,
        timeoutMs: 45_000,
      }
    }
  ))

  ipcMain.handle('projects:scan', withRateLimit(
    'projects:scan', RATE_LIMITS.SCAN,
    async (_, scanPath?: unknown) => {
      const settings = appStore.getSettings()

      if (scanPath !== undefined) {
        // 验证扫描路径
        if (typeof scanPath !== 'string') {
          throw new Error('Scan path must be a string')
        }
        const validation = validatePath(scanPath, settings.scan.allowedPaths)
        if (!validation.valid) {
          throw new Error(validation.error || 'Invalid scan path')
        }
        const report = await projectScanner.scanAssets({
          mode: 'directory',
          manualRoot: validation.normalized!,
          excludePaths: settings.scan.excludePaths,
          maxDepth: settings.scan.maxScanDepth,
        })
        return report.results
      }

      const report = await projectScanner.scanAssets({
        mode: 'common',
        scanDrives: settings.scan.scanDrives,
        scanRoots: settings.scan.scanRoots,
        excludePaths: settings.scan.excludePaths,
        maxDepth: settings.scan.maxScanDepth,
      })
      return report.results
    }
  ))

  ipcMain.handle('projects:scan-directory', withRateLimit(
    'projects:scan-directory', RATE_LIMITS.SCAN,
    async (_, dirPath: unknown) => {
      if (typeof dirPath !== 'string') {
        throw new Error('Directory path must be a string')
      }

      const settings = appStore.getSettings()
      const validation = validatePath(dirPath, settings.scan.allowedPaths)

      if (!validation.valid) {
        throw new Error(validation.error || 'Invalid directory path')
      }

      const report = await projectScanner.scanAssets({
        mode: 'directory',
        manualRoot: validation.normalized!,
        excludePaths: settings.scan.excludePaths,
        maxDepth: settings.scan.maxScanDepth,
      })
      return report.results
    }
  ))

  // 智能项目发现
  ipcMain.handle('projects:discover', withRateLimit(
    'projects:discover', RATE_LIMITS.SCAN,
    async () => {
      const settings = appStore.getSettings()
      const report = await projectScanner.scanAssets({
        mode: 'smart',
        scanDrives: settings.scan.scanDrives,
        scanRoots: settings.scan.scanRoots,
        excludePaths: settings.scan.excludePaths,
        maxDepth: settings.scan.maxScanDepth,
      })
      return report.results
    }
  ))

  // 获取系统可用盘符
  ipcMain.handle('system:get-drives', withRateLimit(
    'system:get-drives', RATE_LIMITS.SCAN,
    async () => {
      return projectScanner.getAvailableDrives()
    }
  ))

  // App version / name banner. Lazily probes electron `app` so a missing or
  // mocked runtime degrades to a stable 'unknown' instead of throwing.
  ipcMain.handle('system:get-version', withRateLimit(
    'system:get-version', RATE_LIMITS.SCAN,
    async () => {
      const version = typeof app.getVersion === 'function' ? app.getVersion() : 'unknown'
      const name = typeof app.getName === 'function' ? app.getName() : 'DevHub'
      return { name, version, electron: process.versions.electron ?? 'unknown' }
    }
  ))

  // ==================== Project Watcher ====================

  const applyProjectWatcherEvents = (events: ProjectWatcherEvent[]): ProjectWatcherEvent[] => {
    const appliedEvents: ProjectWatcherEvent[] = []
    for (const event of events) {
      if (event.unavailableReason === 'project-watcher-unavailable') {
        appliedEvents.push(event)
        continue
      }
      let registeredPath: string
      try {
        registeredPath = requireRegisteredProjectPath(appStore.getProjects(), event.dirPath)
      } catch {
        continue
      }
      if (event.unavailableReason === 'project-config-unavailable') {
        appliedEvents.push({ ...event, dirPath: registeredPath })
        continue
      }
      const current = appStore.getProjects().find(project => project.path === registeredPath)
      const detected = parseProjectConfig(registeredPath)
      if (!current) continue
      if (!detected.valid) {
        appliedEvents.push({ ...event, unavailableReason: 'project-config-unavailable' })
        continue
      }
      const scripts = detected.scripts ?? []
      const name = detected.name ?? current.name
      const projectType = detected.projectType ?? current.projectType
      const defaultScript = scripts.includes(current.defaultScript)
        ? current.defaultScript
        : scripts[0] ?? current.defaultScript
      const changed = name !== current.name
        || projectType !== current.projectType
        || defaultScript !== current.defaultScript
        || scripts.length !== current.scripts.length
        || scripts.some((script, index) => script !== current.scripts[index])
      if (changed) appStore.updateProject(current.id, { name, projectType, scripts, defaultScript })
      appliedEvents.push(event)
    }
    return appliedEvents
  }

  // Set up watcher event forwarding to renderer
  projectWatcher.onChange((events) => {
    const appliedEvents = applyProjectWatcherEvents(events)
    if (appliedEvents.length === 0) return
    const mainWin = getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send(IPC_CHANNELS.PROJECTS_WATCHER_DETECTED, appliedEvents)
    }
  })

  ipcMain.handle(IPC_CHANNELS.PROJECTS_WATCHER_START, withRateLimit(
    IPC_CHANNELS.PROJECTS_WATCHER_START, RATE_LIMITS.ACTION,
    async (_, watchPaths?: unknown) => {
      const settings = appStore.getSettings()

      let paths: string[]
      if (watchPaths !== undefined) {
        // Validate user-supplied paths
        if (!Array.isArray(watchPaths)) {
          throw new Error('watchPaths must be an array')
        }
        if (watchPaths.length > MAX_PROJECT_WATCH_PATHS) {
          throw new Error('watchPaths exceeds its bounded input limit')
        }
        const validated = new Set<string>()
        for (const p of watchPaths) {
          if (typeof p !== 'string') {
            throw new Error('Each watchPath must be a string')
          }
          const result = validatePath(p, settings.scan.allowedPaths)
          if (!result.valid) {
            throw new Error(`Invalid watch path "${p}": ${result.error}`)
          }
          validated.add(result.normalized!)
        }
        paths = [...validated]
      } else {
        paths = configuredProjectWatchPaths()
      }

      projectWatcherDesired = true
      watcherReconfiguration = watcherReconfiguration.catch(() => undefined).then(async () => {
        if (projectWatcherDesired) await projectWatcher.start(paths)
      })
      await watcherReconfiguration
      return { running: projectWatcher.isRunning, idle: paths.length === 0 }
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_WATCHER_STOP, withRateLimit(
    IPC_CHANNELS.PROJECTS_WATCHER_STOP, RATE_LIMITS.ACTION,
    async () => {
      projectWatcherDesired = false
      watcherReconfiguration = watcherReconfiguration.catch(() => undefined).then(() => projectWatcher.stop())
      await watcherReconfiguration
      return { running: false }
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_WATCHER_STATUS, withRateLimit(
    IPC_CHANNELS.PROJECTS_WATCHER_STATUS, RATE_LIMITS.QUERY,
    () => {
      return {
        running: projectWatcher.isRunning,
        idle: projectWatcherDesired && configuredProjectWatchPaths().length === 0,
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS.PROJECTS_WATCHER_REVALIDATE, withRateLimit(
    IPC_CHANNELS.PROJECTS_WATCHER_REVALIDATE, RATE_LIMITS.SCAN,
    () => applyProjectWatcherEvents(appStore.getProjects().map(project => ({
      type: 'added',
      dirPath: project.path,
      detections: [],
    })))
  ))

  // ==================== Extended Handlers ====================
  // 扩展处理器初始化 - 使用重试机制代替固定延迟
  let extendedHandlersInitialized = false
  const MAX_INIT_RETRIES = 10
  const INIT_RETRY_DELAY = 50

  const initExtendedHandlers = (retryCount = 0): void => {
    if (extendedHandlersInitialized) return

    const mainWin = getMainWindow()
    if (mainWin) {
      try {
        r8RuntimeService = new R8RuntimeService(appStore, getMainWindow, runtime)
        const notificationRuntime = r8RuntimeService
        activeR8RuntimeService = r8RuntimeService
        setupR8RuntimeHandlers(r8RuntimeService)
        setupWindowHandlers(mainWin, runtime, r8RuntimeService)
        setupI18nHandlers()
        setupA11yHandlers()
        setupProcessHandlers(mainWin, appStore, runtime, r8RuntimeService)
        setupPortHandlers(
          mainWin,
          runtime?.portScanner,
          runtime?.scannerCache ?? scannerManager?.getCache(),
          runtime,
          r8RuntimeService
        )
        setupTopologyHandlers(appStore, runtime)
        setupAITaskHandlers(mainWin, runtime, r8RuntimeService)
        setupNotificationHandlers(mainWin, input => notificationRuntime.emitNotification(input))
        setupTaskHistoryHandlers(mainWin)
        setupDevObservabilityHandlers(runtime)
        setupIconHandlers()
        environmentUpdateService = new EnvironmentUpdateService({
          homePath: homedir(), userDataPath: app.getPath('userData'),
          getProjects: () => appStore.getProjects().map(({ id, path, name }) => ({ id, path, name })),
          getHostRoots: () => r8RuntimeService?.getEnvironmentUpdateHostRoots() ?? [],
          getPreferences: () => appStore.getSettings().environmentUpdates,
          savePreferences: environmentUpdates => { appStore.updateSettings({ environmentUpdates }) }
        })
        setupEnvironmentUpdateHandlers(environmentUpdateService, {
          authorizeSender: event => {
            const win = getMainWindow()
            return Boolean(win && !win.isDestroyed() && event.sender === win.webContents)
          }
        })
        environmentUpdateService.start()
        void r8RuntimeService.runStartupRecoveryProbe()
        setTimeout(() => {
          if (!r8RuntimeService?.getFeatureFlag('R8.C.cli.detect')) return
          void r8RuntimeService?.detectTools({ force: false }).catch(error => {
            console.warn('Startup CLI detection failed:', error instanceof Error ? error.message : error)
          })
        }, 1_500)
        if (scannerManager) {
          setupScannerHandlers(mainWin, scannerManager, runtime?.metricsCollector)
        }
        extendedHandlersInitialized = true
      } catch (error) {
        console.error('Failed to initialize extended handlers:', error)
      }
    } else if (retryCount < MAX_INIT_RETRIES) {
      // 使用指数退避重试
      const delay = INIT_RETRY_DELAY * Math.pow(2, retryCount)
      setTimeout(() => initExtendedHandlers(retryCount + 1), delay)
    } else {
      console.warn('Extended handlers initialization failed: window not available after max retries')
    }
  }

  // 立即尝试初始化
  initExtendedHandlers()
}

export async function cleanupIpcHandlers(): Promise<void> {
  for (const job of activeProjectScanJobs.values()) job.controller.abort()
  activeProjectScanJobs.clear()
  projectWatcher.clearChangeCallback()
  // Start native PTY tree cleanup before a slow chokidar close can consume the outer quit budget.
  const runtimeDisposal = cleanupR8RuntimeHandlers()
  const updateDisposal = environmentUpdateService?.dispose() ?? Promise.resolve()
  environmentUpdateService = null
  cleanupEnvironmentUpdateHandlers()
  const watcherDisposal = disposeProjectWatcherRuntime?.() ?? projectWatcher.stop()
  disposeProjectWatcherRuntime = null
  ipcMain.removeAllListeners('log:subscribe')
  ipcMain.removeAllListeners('log:unsubscribe')
  clearAllLogSubscriptions()
  const processDisposal = cleanupProcessHandlers()
  cleanupPortHandlers()
  cleanupWindowHandlers()
  cleanupTopologyHandlers()
  cleanupAITaskHandlers()
  cleanupNotificationHandlers()
  cleanupTaskHistoryHandlers()
  cleanupDevObservabilityHandlers()
  cleanupI18nHandlers()
  cleanupA11yHandlers()
  cleanupIconHandlers()
  ipcMain.removeHandler(IPC_CHANNELS.WINDOW_RESOLVE_CLOSE)
  ipcMain.removeHandler(IPC_CHANNELS.WINDOW_SET_CLOSE_PREFERENCE)
  ipcMain.removeHandler(IPC_CHANNELS.WINDOW_TAKE_STARTUP_PROCESS)
  // Native PDH callbacks must finish before Electron tears down the Node environment.
  await Promise.all([runtimeDisposal, watcherDisposal, updateDisposal, processDisposal])
    .finally(() => processDisposal)
  activeR8RuntimeService = null
  cleanupScannerHandlers()
}
