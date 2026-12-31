import { createHash, randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import {
  NotificationType,
  NotificationConfig,
  AppNotification,
  IPC_CHANNELS_EXT,
  type AIToolType
} from '@shared/types-extended'
import { getUnifiedNotificationService } from './notification'
import {
  aiTaskNotificationTargetSchema,
  notificationNavigationAckActionId,
  type AITaskNotificationTarget,
  type DevhubNotification,
  type NotificationLevel,
  type NotificationNavigationOutcome,
  type NotificationSource,
  type NotifyEmitResponse
} from '@shared/schemas/notification'

function buildAliasNotificationDisplayName(toolName: string, alias?: string): string {
  if (!alias) return toolName
  return alias.startsWith(`${toolName}-`) ? alias : `${toolName}-${alias}`
}

type UnifiedNotificationEmitter = (input: unknown) => Promise<NotifyEmitResponse>

const DEFAULT_NAVIGATION_QUEUE_LIMIT = 16
const DEFAULT_NAVIGATION_INTENT_TTL_MS = 30_000
const DEFAULT_NAVIGATION_RETRY_MS = 250
const NAVIGATION_ACK_OUTCOMES = ['selected', 'duplicate', 'stale', 'missing'] as const satisfies readonly NotificationNavigationOutcome[]

interface CompletionNotificationIdentity {
  transitionId: string
  taskStartedAt: number
  toolType: AIToolType
}

interface PendingNavigationIntent {
  target: AITaskNotificationTarget
  expiresAt: number
}

interface NotificationServiceOptions {
  navigationQueueLimit?: number
  navigationIntentTtlMs?: number
  navigationRetryMs?: number
  now?: () => number
  getLocale?: () => 'zh-CN' | 'en-US'
}

export function notificationEventId(eventKey: string): string {
  const digest = createHash('sha256').update(eventKey).digest('hex')
  const variant = ((Number.parseInt(digest[16], 16) & 0x3) | 0x8).toString(16)
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

export class NotificationService {
  private config: NotificationConfig = {
    enabled: true,
    types: {
      'task-complete': true,
      'task-error': true,
      'port-conflict': true,
      'zombie-process': true,
      'high-resource': true,
      'project-error': true
    },
    sound: true,
    persistent: false
  }
  private mainWindow: BrowserWindow | null = null
  private readonly emitUnified: UnifiedNotificationEmitter
  private readonly navigationQueueLimit: number
  private readonly navigationIntentTtlMs: number
  private readonly navigationRetryMs: number
  private readonly now: () => number
  private readonly getLocale: () => 'zh-CN' | 'en-US'
  private pendingNavigationIntents: PendingNavigationIntent[] = []
  private navigationRetryTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    mainWindow?: BrowserWindow,
    emitUnified?: UnifiedNotificationEmitter,
    options: NotificationServiceOptions = {}
  ) {
    this.mainWindow = mainWindow || null
    this.emitUnified = emitUnified ?? (input => getUnifiedNotificationService(this.mainWindow).emit(input))
    this.navigationQueueLimit = Math.max(1, Math.trunc(options.navigationQueueLimit ?? DEFAULT_NAVIGATION_QUEUE_LIMIT))
    this.navigationIntentTtlMs = Math.max(1, Math.trunc(options.navigationIntentTtlMs ?? DEFAULT_NAVIGATION_INTENT_TTL_MS))
    this.navigationRetryMs = Math.max(10, Math.trunc(options.navigationRetryMs ?? DEFAULT_NAVIGATION_RETRY_MS))
    this.now = options.now ?? (() => Date.now())
    this.getLocale = options.getLocale ?? (() => 'zh-CN')
    this.restorePersistedActions()
  }

  setMainWindow(window: BrowserWindow): void {
    this.mainWindow = window
    this.flushPendingNavigation()
  }

  setConfig(config: Partial<NotificationConfig>): void {
    this.config = { ...this.config, ...config }
  }

  getConfig(): NotificationConfig {
    return { ...this.config }
  }

  isTypeEnabled(type: NotificationType): boolean {
    return this.config.enabled && this.config.types[type]
  }

  private toUnifiedLevel(type: NotificationType): NotificationLevel {
    if (type === 'task-complete') return 'INFO'
    if (type === 'task-error' || type === 'project-error') return 'ERROR'
    return 'WARN'
  }

  private toUnifiedSource(type: NotificationType): NotificationSource {
    return type === 'task-complete' || type === 'task-error' ? 'ai-task' : 'system'
  }

  async notify(
    type: NotificationType,
    title: string,
    body: string,
    options?: {
      icon?: string
      actions?: { label: string; action: string }[]
      dedupKey?: string
      eventId?: string
      metadata?: Record<string, unknown>  // arbitrary metadata for click-to-navigate etc.
      navigationTarget?: Omit<AITaskNotificationTarget, 'eventId'>
      taskCompletedAt?: number
    }
  ): Promise<void> {
    if (!this.isTypeEnabled(type)) return

    const notificationId = options?.eventId
      ? notificationEventId(options.eventId)
      : randomUUID()
    const navigationTarget = options?.navigationTarget
      ? aiTaskNotificationTargetSchema.parse({ ...options.navigationTarget, eventId: notificationId })
      : null
    const focusActionId = this.registerNotificationActions(
      notificationId,
      navigationTarget,
      typeof options?.metadata?.windowHwnd === 'number' ? options.metadata.windowHwnd : undefined
    )
    const aggregationSeed = options?.eventId ?? options?.dedupKey ?? `${type}:${notificationId}`
    const context = this.buildContext(type, options?.metadata, navigationTarget)
    await this.emitUnified({
      id: notificationId,
      level: this.toUnifiedLevel(type),
      source: this.toUnifiedSource(type),
      instanceId: typeof options?.metadata?.taskId === 'string' ? options.metadata.taskId : undefined,
      title,
      body,
      channels: type === 'task-complete' ? ['os-notification', 'statusbar'] : undefined,
      aggregationKey: createHash('sha256').update(aggregationSeed).digest('hex'),
      context,
      ...(options?.taskCompletedAt !== undefined ? { taskCompletedAt: options.taskCompletedAt } : {}),
      actions: [
        { label: this.getLocale() === 'en-US' ? 'Open' : '打开', actionId: focusActionId },
        ...(options?.actions?.map(action => ({ label: action.label, actionId: action.action })) ?? [])
      ].slice(0, 3),
      signalContributions: undefined
    })
  }

  notifyTaskComplete(
    toolName: string,
    duration: number,
    alias?: string,
    taskId?: string,
    windowHwnd?: number,
    pid?: number,
    completionIdentity?: string | CompletionNotificationIdentity
  ): Promise<void> {
    const isEnglish = this.getLocale() === 'en-US'
    const displayName = buildAliasNotificationDisplayName(toolName, alias)
    const durationSec = Math.round(duration / 1000)
    const durationMin = Math.floor(durationSec / 60)
    const durationRemSec = durationSec % 60
    const durationStr = durationMin > 0
      ? isEnglish ? `${durationMin}m ${durationRemSec}s` : `${durationMin}分${durationRemSec}秒`
      : isEnglish ? `${durationSec}s` : `${durationSec}秒`

    const title = isEnglish ? `[${displayName}] task completed` : `[${displayName}] 任务完成`
    const bodyParts = [`${toolName}`]
    if (pid) bodyParts[0] += ` (PID:${pid})`
    bodyParts.push(isEnglish ? `Duration: ${durationStr}` : `持续时间: ${durationStr}`)
    const transitionId = typeof completionIdentity === 'string'
      ? completionIdentity
      : completionIdentity?.transitionId
    const navigationTarget = taskId && typeof completionIdentity === 'object'
      ? {
          taskId,
          taskStartedAt: completionIdentity.taskStartedAt,
          toolType: completionIdentity.toolType
        }
      : undefined
    const taskCompletedAt = navigationTarget && Number.isSafeInteger(duration) && duration >= 0
      ? navigationTarget.taskStartedAt + duration
      : undefined

    return this.notify(
      'task-complete',
      title,
      bodyParts.join('\n'),
      {
        eventId: transitionId,
        dedupKey: `task-complete:${toolName}:${taskId ?? ''}`,
        metadata: {
          taskId,
          windowHwnd,
          aliasOrToolName: alias ?? toolName,
          displayName
        },
        navigationTarget,
        taskCompletedAt: Number.isSafeInteger(taskCompletedAt) ? taskCompletedAt : undefined
      }
    )
  }

  /** Notify about an AI task error */
  notifyTaskError(
    toolName: string,
    alias?: string,
    taskId?: string,
    windowHwnd?: number,
    pid?: number
  ): Promise<void> {
    const isEnglish = this.getLocale() === 'en-US'
    const displayName = buildAliasNotificationDisplayName(toolName, alias)
    return this.notify(
      'task-error',
      isEnglish ? `[${displayName}] error detected` : `[${displayName}] 检测到错误`,
      `${toolName}${pid ? ` (PID:${pid})` : ''}`,
      {
        dedupKey: `task-error:${taskId ?? toolName}`,
        metadata: {
          taskId,
          windowHwnd,
          aliasOrToolName: alias ?? toolName,
          displayName
        }
      }
    )
  }

  notifyPortConflict(port: number, processName: string): Promise<void> {
    const isEnglish = this.getLocale() === 'en-US'
    return this.notify(
      'port-conflict',
      isEnglish ? 'Port conflict detected' : '端口冲突检测',
      isEnglish ? `Port ${port} is in use by ${processName}` : `端口 ${port} 被 ${processName} 占用`,
      {
        actions: [
          { label: isEnglish ? 'Release port' : '释放端口', action: `release-port:${port}` }
        ]
      }
    )
  }

  notifyZombieProcess(count: number): Promise<void> {
    const isEnglish = this.getLocale() === 'en-US'
    return this.notify(
      'zombie-process',
      isEnglish ? 'Zombie processes detected' : '僵尸进程检测',
      isEnglish ? `Detected ${count} possible zombie processes` : `检测到 ${count} 个可能的僵尸进程`,
      {
        actions: [
          { label: isEnglish ? 'Clean up' : '清理', action: 'cleanup-zombies' }
        ]
      }
    )
  }

  notifyHighResource(processName: string, cpu: number, memory: number): Promise<void> {
    const isEnglish = this.getLocale() === 'en-US'
    const issues: string[] = []
    if (cpu > 80) issues.push(`CPU: ${cpu.toFixed(1)}%`)
    if (memory > 1000) issues.push(`${isEnglish ? 'Memory' : '内存'}: ${memory}MB`)

    return this.notify(
      'high-resource',
      isEnglish ? 'High resource usage' : '资源使用警告',
      isEnglish
        ? `${processName} is using too many resources (${issues.join(', ')})`
        : `${processName} 资源占用过高 (${issues.join(', ')})`
    )
  }

  notifyProjectError(projectName: string, error: string): Promise<void> {
    return this.notify(
      'project-error',
      this.getLocale() === 'en-US' ? `Project error: ${projectName}` : `项目错误: ${projectName}`,
      error.length > 100 ? error.slice(0, 100) + '...' : error
    )
  }

  getHistory(limit?: number): AppNotification[] {
    const history = getUnifiedNotificationService(this.mainWindow)
      .list({ includeDismissed: true })
      .map(notification => this.toLegacyNotification(notification))
    return limit ? history.slice(0, limit) : history
  }

  markAsRead(notificationId: string): void {
    getUnifiedNotificationService(this.mainWindow).dismiss({ notificationId })
  }

  markAllAsRead(): void {
    getUnifiedNotificationService(this.mainWindow).dismissAll()
  }

  clearHistory(): void {
    getUnifiedNotificationService(this.mainWindow).clear()
  }

  getUnreadCount(): number {
    return getUnifiedNotificationService(this.mainWindow).list().length
  }

  destroy(): void {
    this.stopNavigationRetryTimer()
    this.pendingNavigationIntents = []
    this.mainWindow = null
  }

  private registerNotificationActions(
    notificationId: string,
    navigationTarget: AITaskNotificationTarget | null,
    windowHwnd?: number
  ): string {
    const focusActionId = `legacy-focus:${notificationId}`
    const unifiedService = getUnifiedNotificationService(this.mainWindow)
    unifiedService.registerAction(focusActionId, (_notification, origin) => {
      const navigationExpiresAt = navigationTarget ? this.enqueueNavigation(navigationTarget) : null
      if (navigationTarget && navigationExpiresAt !== null) {
        unifiedService.updateContext(notificationId, {
          navigationRequestedAt: this.now(),
          navigationExpiresAt
        })
        this.flushPendingNavigation()
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.show()
        this.mainWindow.focus()
        if (origin !== 'os-notification' && typeof windowHwnd === 'number') {
          this.mainWindow.webContents.send('notification:focus-window', windowHwnd)
        }
      }
      return navigationExpiresAt === null ? undefined : false
    })
    if (navigationTarget) {
      for (const outcome of NAVIGATION_ACK_OUTCOMES) {
        unifiedService.registerAction(
          notificationNavigationAckActionId(notificationId, outcome),
          notification => {
            this.acknowledgeNavigation(notification.id)
            unifiedService.updateContext(notification.id, {
              navigationRequestedAt: undefined,
              navigationExpiresAt: undefined
            })
          }
        )
      }
    }
    return focusActionId
  }

  private restorePersistedActions(): void {
    const unifiedService = getUnifiedNotificationService(this.mainWindow)
    let restoredNavigation = false
    for (const notification of unifiedService.list()) {
      if (!notification.actions.some(action => action.actionId === `legacy-focus:${notification.id}`)) continue
      const context = notification.context
      const parsedTarget = aiTaskNotificationTargetSchema.safeParse({
        taskId: context?.taskId,
        taskStartedAt: context?.taskStartedAt,
        toolType: context?.toolType,
        eventId: context?.eventId
      })
      const navigationTarget = parsedTarget.success && parsedTarget.data.eventId === notification.id
        ? parsedTarget.data
        : null
      this.registerNotificationActions(notification.id, navigationTarget, context?.windowHwnd)
      if (!navigationTarget || context?.navigationRequestedAt === undefined || context.navigationExpiresAt === undefined) continue
      if (context.navigationExpiresAt <= this.now()) {
        this.reportNavigationFailure(navigationTarget, 'expired')
        continue
      }
      restoredNavigation = this.enqueueNavigation(navigationTarget, context.navigationExpiresAt) !== null || restoredNavigation
    }
    if (restoredNavigation) this.flushPendingNavigation()
  }

  private enqueueNavigation(target: AITaskNotificationTarget, expiresAt = this.now() + this.navigationIntentTtlMs): number | null {
    const parsedTarget = aiTaskNotificationTargetSchema.parse(target)
    const existing = this.pendingNavigationIntents.find(intent => intent.target.eventId === parsedTarget.eventId)
    if (existing) return existing.expiresAt
    if (this.pendingNavigationIntents.length >= this.navigationQueueLimit) {
      this.reportNavigationFailure(parsedTarget, 'overflow')
      return null
    }

    const normalizedExpiresAt = Math.trunc(expiresAt)
    if (normalizedExpiresAt <= this.now()) {
      this.reportNavigationFailure(parsedTarget, 'expired')
      return null
    }
    this.pendingNavigationIntents.push({
      target: parsedTarget,
      expiresAt: normalizedExpiresAt
    })
    this.startNavigationRetryTimer()
    return normalizedExpiresAt
  }

  private acknowledgeNavigation(eventId: string): void {
    const index = this.pendingNavigationIntents.findIndex(intent => intent.target.eventId === eventId)
    if (index < 0) return
    this.pendingNavigationIntents.splice(index, 1)
    if (this.pendingNavigationIntents.length === 0) {
      this.stopNavigationRetryTimer()
      return
    }
    if (index === 0) this.flushPendingNavigation()
  }

  private flushPendingNavigation(): void {
    const now = this.now()
    const active: PendingNavigationIntent[] = []
    for (const intent of this.pendingNavigationIntents) {
      if (intent.expiresAt <= now) this.reportNavigationFailure(intent.target, 'expired')
      else active.push(intent)
    }
    this.pendingNavigationIntents = active
    if (active.length === 0) {
      this.stopNavigationRetryTimer()
      return
    }

    const mainWindow = this.mainWindow
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
    mainWindow.webContents.send(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, active[0]!.target)
  }

  private startNavigationRetryTimer(): void {
    if (this.navigationRetryTimer) return
    this.navigationRetryTimer = setInterval(() => this.flushPendingNavigation(), this.navigationRetryMs)
    this.navigationRetryTimer.unref?.()
  }

  private stopNavigationRetryTimer(): void {
    if (!this.navigationRetryTimer) return
    clearInterval(this.navigationRetryTimer)
    this.navigationRetryTimer = null
  }

  private reportNavigationFailure(
    target: AITaskNotificationTarget,
    reason: 'overflow' | 'expired'
  ): void {
    getUnifiedNotificationService(this.mainWindow).dismiss({ notificationId: target.eventId })
    const isEnglish = this.getLocale() === 'en-US'
    const title = reason === 'overflow'
      ? isEnglish ? 'AI task navigation queue is full' : 'AI 任务导航队列已满'
      : isEnglish ? 'AI task navigation expired' : 'AI 任务导航已过期'
    const body = reason === 'overflow'
      ? isEnglish
        ? 'The completion target could not be queued. Open the AI workspace and select the current session.'
        : '无法加入任务完成目标。请打开 AI 工作区并选择当前会话。'
      : isEnglish
        ? 'The completion target was not acknowledged in time. Open the AI workspace and select the current session.'
        : '任务完成目标未在规定时间内确认。请打开 AI 工作区并选择当前会话。'
    const id = notificationEventId(`ai-task-navigation:${target.eventId}:${reason}`)
    void this.emitUnified({
      id,
      level: 'WARN',
      source: 'ai-task',
      title,
      body,
      channels: ['toast', 'statusbar'],
      aggregationKey: createHash('sha256').update(`ai-task-navigation:${target.eventId}:${reason}`).digest('hex'),
      context: {
        taskId: target.taskId,
        taskStartedAt: target.taskStartedAt,
        toolType: target.toolType,
        eventId: target.eventId
      },
      actions: []
    }).catch(error => {
      console.error(`Failed to emit AI task navigation ${reason} feedback:`, error)
    })
  }

  private buildContext(
    type: NotificationType,
    metadata?: Record<string, unknown>,
    navigationTarget?: AITaskNotificationTarget | null
  ): DevhubNotification['context'] {
    const context: NonNullable<DevhubNotification['context']> = { legacyType: type }
    if (navigationTarget) {
      context.taskId = navigationTarget.taskId
      context.taskStartedAt = navigationTarget.taskStartedAt
      context.toolType = navigationTarget.toolType
      context.eventId = navigationTarget.eventId
    } else if (typeof metadata?.taskId === 'string' && metadata.taskId.trim()) {
      context.taskId = metadata.taskId
    }
    if (typeof metadata?.windowHwnd === 'number' && Number.isInteger(metadata.windowHwnd) && metadata.windowHwnd > 0) {
      context.windowHwnd = metadata.windowHwnd
    }
    if (typeof metadata?.aliasOrToolName === 'string' && metadata.aliasOrToolName.trim()) {
      context.aliasOrToolName = metadata.aliasOrToolName
    }
    if (typeof metadata?.displayName === 'string' && metadata.displayName.trim()) {
      context.displayName = metadata.displayName
    }
    return context
  }

  private toLegacyNotification(notification: DevhubNotification): AppNotification {
    const context = notification.context
    const type = context?.legacyType ?? this.inferLegacyType(notification)
    return {
      id: notification.id,
      type,
      title: notification.title,
      body: notification.body,
      actions: notification.actions.map(action => ({ label: action.label, action: action.actionId })),
      createdAt: notification.ts,
      read: notification.dismissedAt !== null,
      metadata: context ? { ...context } : undefined
    }
  }

  private inferLegacyType(notification: DevhubNotification): NotificationType {
    if (notification.source === 'ai-task') {
      return notification.level === 'ERROR' || notification.level === 'FATAL'
        ? 'task-error'
        : 'task-complete'
    }
    if (notification.level === 'ERROR' || notification.level === 'FATAL') return 'project-error'
    return notification.level === 'WARN' ? 'high-resource' : 'project-error'
  }
}

let notificationService: NotificationService | null = null

export function getNotificationService(): NotificationService {
  if (!notificationService) {
    notificationService = new NotificationService()
  }
  return notificationService
}

export function initNotificationService(
  mainWindow: BrowserWindow,
  emitUnified?: UnifiedNotificationEmitter,
  options: NotificationServiceOptions = {}
): NotificationService {
  if (notificationService) {
    notificationService.destroy()
  }
  notificationService = new NotificationService(mainWindow, emitUnified, options)
  return notificationService
}
