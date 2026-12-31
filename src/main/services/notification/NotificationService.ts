import { createHash, randomUUID } from 'node:crypto'
import { Notification, type BrowserWindow } from 'electron'
import { z } from 'zod'
import type { NotificationSettings } from '@shared/types'
import type { AITaskHistory } from '@shared/types-extended'
import { auditLogger } from '../AuditLogger'
import { NotificationAggregator } from './NotificationAggregator'
import { DesktopBellChannel } from './channels/DesktopBellChannel'
import { EmailChannel } from './channels/EmailChannel'
import { OsNotificationChannel } from './channels/OsNotificationChannel'
import { StatusbarChannel } from './channels/StatusbarChannel'
import { ToastChannel } from './channels/ToastChannel'
import { WebhookChannel } from './channels/WebhookChannel'
import { nativeNotificationsEnabledForLaunch } from './nativeNotificationPolicy'
import type { NotificationChannelAdapter, NotificationDeliveryContext, NotificationDeliveryResult } from './types'
import {
  aiTaskNotificationTargetSchema,
  channelConfigSchema,
  notificationAggregationConfigSchema,
  notificationChannelSchema,
  notificationContextSchema,
  notificationLevelSchema,
  notificationSchema,
  notificationSourceSchema,
  notifyEmitResponseSchema,
  type AITaskNotificationTarget,
  type ChannelConfig,
  type DevhubNotification,
  type NotificationAction,
  type NotificationAggregationConfig,
  type NotificationChannel,
  type NotificationContext,
  type NotificationLevel,
  type NotificationSource,
  type NotifyEmitResponse,
  type NotifyListRequest
} from '@shared/schemas/notification'

const MAX_HISTORY = 200
const RESIDENT_HANDOFF_TTL_MS = 30_000
const RESIDENT_HANDOFF_PATTERN = /^([0-9a-fA-F-]{36}):([1-9]\d{0,15})$/
const RESOURCE_OPEN_ACTION_ID = 'process-resource:open'
const LEGACY_AGGREGATED_BODY_PATTERN = /^[\s\S]*\n\n\d+ occurrences within \d+s window\. Latest: ([\s\S]*)$/

const windowsBodyActivationSchema = z.object({
  type: z.literal('click'),
  arguments: z.string().regex(/^type=click&tag=[0-9a-fA-F-]{36}$/)
    .refine(value => notificationSchema.shape.id.safeParse(value.slice('type=click&tag='.length)).success),
  userInputs: z.object({}).strict().optional()
}).strict()

type NotificationActionHandler = (notification: DevhubNotification, origin?: 'os-notification') => Promise<boolean | void> | boolean | void
type NotificationHistoryChangeHandler = (notifications: readonly DevhubNotification[]) => void
type OpenHeadlessNotifications = (receipt?: string) => Promise<boolean>
type RestoreResidentCompletion = (entry: AITaskHistory & { notificationEventId: string }) => void

export interface UnifiedNotificationServiceOptions {
  mainWindow?: BrowserWindow | null
  now?: () => number
  getNotificationSettings?: () => NotificationSettings
}

function cloneConfig(config: ChannelConfig): ChannelConfig {
  return channelConfigSchema.parse(config)
}

function defaultChannelConfigs(): Record<NotificationChannel, ChannelConfig> {
  return {
    toast: { channel: 'toast', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 60 },
    'os-notification': { channel: 'os-notification', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 20 },
    statusbar: { channel: 'statusbar', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 60 },
    email: { channel: 'email', enabled: false, minLevel: 'ERROR', rateLimitPerMinute: 6 },
    webhook: { channel: 'webhook', enabled: false, minLevel: 'ERROR', rateLimitPerMinute: 30 },
    'desktop-bell': { channel: 'desktop-bell', enabled: true, minLevel: 'FATAL', rateLimitPerMinute: 10 }
  }
}

export class UnifiedNotificationService {
  private mainWindow: BrowserWindow | null
  private readonly now: () => number
  private readonly aggregator = new NotificationAggregator()
  private readonly history: DevhubNotification[] = []
  private readonly inFlightDeliveries = new Map<string, DevhubNotification>()
  private deliveryRevision = 0
  private readonly channels = new Map<NotificationChannel, NotificationChannelAdapter>()
  private readonly actionHandlers = new Map<string, NotificationActionHandler>()
  private readonly channelFailures = new Map<NotificationChannel, number>()
  private readonly liveOsNotificationIds = new Set<string>()
  private readonly hydratedNotificationIds = new Set<string>()
  private readonly activatedOsNotificationIds = new Set<string>()
  private openHeadlessNotifications?: OpenHeadlessNotifications
  private runtimeOverrides = false
  private rejectedOsActivationTurn = false
  private startupDrawer: 'inactive' | 'waiting' | 'queued' | 'ready' = 'inactive'
  private notificationSettingsReader?: () => NotificationSettings
  private historyChangeHandler: NotificationHistoryChangeHandler | null = null

  constructor(options: UnifiedNotificationServiceOptions = {}) {
    this.mainWindow = options.mainWindow ?? null
    this.now = options.now ?? (() => Date.now())
    this.notificationSettingsReader = options.getNotificationSettings
    const configs = defaultChannelConfigs()
    this.channels.set('toast', new ToastChannel(configs.toast, this.now))
    this.channels.set('statusbar', new StatusbarChannel(configs.statusbar, this.now))
    this.channels.set('desktop-bell', new DesktopBellChannel(configs['desktop-bell'], this.now))
    this.channels.set('os-notification', new OsNotificationChannel(configs['os-notification'], this.now))
    this.channels.set('email', new EmailChannel(configs.email, this.now))
    this.channels.set('webhook', new WebhookChannel(configs.webhook, this.now))
  }

  setMainWindow(mainWindow: BrowserWindow | null): void {
    if (this.mainWindow !== mainWindow) this.startupDrawer = 'inactive'
    this.mainWindow = mainWindow
  }

  markStartupRendererReady(window: BrowserWindow): void {
    if (this.mainWindow !== window || window.isDestroyed() || window.webContents.isDestroyed()) return
    const queued = this.startupDrawer === 'queued'
    this.startupDrawer = 'ready'
    if (queued) this.openNotificationDrawer()
  }

  /** A new delivery invalidates the observation even if it settles before the next check. */
  captureSettledDeliveryCheck(): (() => boolean) | null {
    if (this.inFlightDeliveries.size > 0) return null
    const revision = this.deliveryRevision
    return () => this.deliveryRevision === revision && this.inFlightDeliveries.size === 0
  }

  // Electron can replay a cold-start activation while the initialization screen still owns the window.
  installWindowsActivationHandler(
    isPackaged = false,
    openHeadlessNotifications?: OpenHeadlessNotifications,
    options: { waitForStartupRenderer?: boolean } = {}
  ): void {
    if (!nativeNotificationsEnabledForLaunch()) return
    this.openHeadlessNotifications = openHeadlessNotifications
    if (options.waitForStartupRenderer && this.mainWindow && this.startupDrawer === 'inactive') this.startupDrawer = 'waiting'
    Notification.handleActivation(details => {
      const parsed = windowsBodyActivationSchema.safeParse(details)
      if (!parsed.success) {
        // Electron dispatches global then instance events even for click args with extra
        // fields. Do not let that same native call bypass this trusted-schema boundary.
        if (!this.rejectedOsActivationTurn) {
          this.rejectedOsActivationTurn = true
          setImmediate(() => { this.rejectedOsActivationTurn = false }).unref()
        }
        return
      }
      const id = parsed.data.arguments.slice('type=click&tag='.length)
      void this.activateOsNotification(id).catch(error => {
        console.warn('OS notification activation failed:', error instanceof Error ? error.message : String(error))
      })
    })
    // handleActivation alone does not create the Windows presenter/COM class factory.
    // Only packaged DevHub warms it up: development PE identity is generic Electron.
    // This registers packaged activation identity, but never shows or replays a notification.
    if (isPackaged) Notification.isSupported()
  }

  private async activateOsNotification(id: string): Promise<void> {
    if (!notificationSchema.shape.id.safeParse(id).success || this.activatedOsNotificationIds.has(id)) return
    const mainWindow = this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null
    if (!mainWindow && !this.openHeadlessNotifications) return
    // The global callback and instance event may both fire for one activation.
    // Mark before awaiting the existing handler, and bound tombstones like history.
    this.activatedOsNotificationIds.add(id)
    while (this.activatedOsNotificationIds.size > MAX_HISTORY) {
      const oldestId = this.activatedOsNotificationIds.values().next().value
      if (oldestId !== undefined) this.activatedOsNotificationIds.delete(oldestId)
      else break
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    const notification = this.liveOsNotificationIds.has(id) ? this.history.find(item => item.id === id) : undefined
    if (!mainWindow) {
      const now = this.now()
      const route = notification && this.safeOsNavigationAction(notification, now)
      // The process monitor handler only exists in the successor workbench.
      const receipt = notification && route && (route.actionId === RESOURCE_OPEN_ACTION_ID || this.actionHandlers.has(route.actionId))
        ? `${id}:${Math.min(now + RESIDENT_HANDOFF_TTL_MS, notification.context?.navigationExpiresAt ?? Infinity)}`
        : undefined
      let opened = false
      try { opened = await this.openHeadlessNotifications?.(receipt) === true } finally {
        if (!opened) this.activatedOsNotificationIds.delete(id)
      }
      return
    }
    await this.routeOsActivation(notification)
  }

  async resumeResidentNotificationActivation(
    receipt: string | undefined,
    restoreCompletion?: RestoreResidentCompletion
  ): Promise<{ target: null } | null> {
    const now = this.now()
    const wire = receipt && receipt.length <= 53 && nativeNotificationsEnabledForLaunch()
      ? RESIDENT_HANDOFF_PATTERN.exec(receipt) : null
    let notification: DevhubNotification | undefined
    if (wire && wire[0] === receipt && notificationSchema.shape.id.safeParse(wire[1]).success) {
      const id = wire[1], expiresAt = Number(wire[2])
      if (Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= now + RESIDENT_HANDOFF_TTL_MS
          && this.hydratedNotificationIds.has(id)) {
        notification = this.history.find(item => item.id === id && item.deliveryState === 'settled'
          && item.channels.includes('os-notification') && expiresAt <= (item.context?.navigationExpiresAt ?? Infinity))
      }
    }
    return this.routeOsActivation(notification, true, restoreCompletion)
  }

  private safeOsNavigationAction(
    notification: DevhubNotification,
    now: number
  ): { actionId: string; aiTask?: AITaskNotificationTarget } | undefined {
    const action = notification.actions[0]
    const target = notification.context
    if (!action || notification.dismissedAt !== null || (target?.navigationExpiresAt ?? Infinity) <= now) return
    if (action.actionId === RESOURCE_OPEN_ACTION_ID) return { actionId: action.actionId }
    if (action.actionId !== `legacy-focus:${notification.id}` || !target) return
    const taskGeneration = aiTaskNotificationTargetSchema.safeParse({
      taskId: target.taskId, taskStartedAt: target.taskStartedAt, toolType: target.toolType, eventId: target.eventId
    })
    return taskGeneration.success && taskGeneration.data.eventId === notification.id
      ? { actionId: action.actionId, aiTask: taskGeneration.data }
      : undefined
  }

  private async routeOsActivation(
    notification: DevhubNotification | undefined,
    startup = false,
    restoreCompletion?: RestoreResidentCompletion
  ): Promise<{ target: null } | null> {
    const route = notification && this.safeOsNavigationAction(notification, this.now())
    if (notification && route && this.actionHandlers.has(route.actionId)) {
      // The new renderer pulls a neutral process route; no lazy subscription or old selection is needed.
      if (startup && route.actionId === RESOURCE_OPEN_ACTION_ID) return { target: null }
      try {
        const task = route.aiTask
        const endTime = notification.taskCompletedAt
        if (restoreCompletion && task && notification.source === 'ai-task'
            && notification.context?.legacyType === 'task-complete' && endTime !== undefined
            && endTime >= task.taskStartedAt) {
          // Restore the terminal record before the renderer looks it up; never restore process/window authority.
          restoreCompletion({
            id: task.taskId, toolType: task.toolType, notificationEventId: task.eventId,
            startTime: task.taskStartedAt, endTime, duration: endTime - task.taskStartedAt, status: 'completed'
          })
        }
        // Only existing guarded navigation is eligible. Native payloads never choose an action.
        await this.invokeAction({ id: notification.id, actionId: route.actionId }, 'os-notification')
        return null
      } catch (error) {
        console.warn('OS notification navigation failed:', error instanceof Error ? error.message : String(error))
      }
    }
    this.openNotificationDrawer()
    return null
  }

  private openNotificationDrawer(): void {
    if (this.startupDrawer === 'waiting' || this.startupDrawer === 'queued') {
      this.startupDrawer = 'queued'
      return
    }
    this.sendToRenderer('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
  }

  setNotificationSettingsReader(reader: () => NotificationSettings): () => void {
    this.notificationSettingsReader = reader
    return () => {
      if (this.notificationSettingsReader === reader) this.notificationSettingsReader = undefined
    }
  }

  setHistoryChangeHandler(handler: NotificationHistoryChangeHandler): () => void {
    this.historyChangeHandler = handler
    return () => {
      if (this.historyChangeHandler === handler) this.historyChangeHandler = null
    }
  }

  getChannelConfigs(): ChannelConfig[] {
    return Array.from(this.channels.values()).map(channel => cloneConfig(channel.getConfig()))
  }

  get hasRuntimeOverrides(): boolean {
    return this.runtimeOverrides
  }

  configureAggregation(input: NotificationAggregationConfig): NotificationAggregationConfig {
    const config = this.aggregator.configure(notificationAggregationConfigSchema.parse(input))
    this.runtimeOverrides = true
    auditLogger.log('notify:configure-aggregation', { windowMs: config.windowMs, perLevel: config.perLevel ?? null }, 'success')
    return config
  }

  configureChannel(input: ChannelConfig): ChannelConfig {
    const config = channelConfigSchema.parse(input)
    const channel = this.channels.get(config.channel)
    if (!channel) throw new Error(`E_VALIDATION:unknown notification channel ${config.channel}`)
    channel.configure(config)
    this.runtimeOverrides = true
    auditLogger.log('notify:configure-channel', { channel: config.channel, enabled: config.enabled, minLevel: config.minLevel }, 'success')
    return cloneConfig(channel.getConfig())
  }

  registerAction(actionId: string, handler: NotificationActionHandler): void {
    if (!actionId.trim()) throw new Error('E_VALIDATION:actionId required')
    this.actionHandlers.set(actionId, handler)
  }

  async invokeAction(input: { id: string; actionId: string }, origin?: 'os-notification'): Promise<{ success: boolean; id: string; actionId: string }> {
    const notification = this.history.find(item => item.id === input.id)
    if (!notification) throw new Error('E_NOT_FOUND:notification')
    if (input.actionId === 'dismiss') {
      this.dismiss({ notificationId: input.id })
      return { success: true, id: input.id, actionId: input.actionId }
    }
    const handler = this.actionHandlers.get(input.actionId)
    if (!handler) throw new Error(`E_NOT_FOUND:notification action ${input.actionId}`)
    const shouldDismiss = await (origin ? handler(notification, origin) : handler(notification))
    if (shouldDismiss !== false) this.dismiss({ notificationId: input.id })
    return { success: true, id: input.id, actionId: input.actionId }
  }

  updateContext(id: string, patch: Partial<NotificationContext>): DevhubNotification {
    const notification = this.history.find(item => item.id === id)
    if (!notification) throw new Error('E_NOT_FOUND:notification')
    notification.context = notificationContextSchema.parse({ ...notification.context, ...patch })
    this.persistHistory()
    return notificationSchema.parse(notification)
  }

  async emit(input: unknown): Promise<NotifyEmitResponse> {
    const normalized = this.normalizeInput(input)
    const inFlight = this.inFlightDeliveries.get(normalized.id)
    const existing = this.history.find(item => item.id === (inFlight?.id ?? normalized.id)) ?? inFlight
    if (existing) {
      // Another original can own the current pending row through aggregation.
      if (existing.deliveryState === 'pending' && !inFlight && ![...this.inFlightDeliveries.values()].includes(existing)) {
        const deliveries = await this.deliverAndSettle(existing)
        const response = notifyEmitResponseSchema.parse({
          id: existing.id,
          suppressed: deliveries.some(item => item.suppressed),
          aggregated: false,
          occurrenceCount: existing.occurrenceCount,
          deliveries
        })
        auditLogger.log('notify:emit-pending-retry', { id: response.id, source: existing.source }, 'success')
        return response
      }
      const response = notifyEmitResponseSchema.parse({
        id: existing.id,
        suppressed: true,
        aggregated: false,
        occurrenceCount: existing.occurrenceCount,
        deliveries: []
      })
      auditLogger.log('notify:emit-idempotent', { id: response.id, source: existing.source }, 'success')
      return response
    }

    const aggregation = this.aggregator.evaluate(normalized)
    if (aggregation.isNew) {
      this.history.unshift(aggregation.notification)
      if (this.history.length > MAX_HISTORY) {
        const removed = this.history.splice(MAX_HISTORY)
        for (const notification of removed) this.dropActionHandlers(notification)
      }
    } else {
      const index = this.history.findIndex(item => item.id === aggregation.notification.id)
      if (index >= 0) this.history[index] = aggregation.notification
      else this.history.unshift(aggregation.notification)
    }

    aggregation.notification.deliveryState = 'pending'
    const deliveries = await this.deliverAndSettle(aggregation.notification, normalized.id, true)
    const response = notifyEmitResponseSchema.parse({
      id: aggregation.notification.id,
      suppressed: deliveries.some(item => item.suppressed),
      aggregated: aggregation.aggregated,
      occurrenceCount: aggregation.notification.occurrenceCount,
      deliveries
    })
    auditLogger.log('notify:emit', { id: response.id, level: aggregation.notification.level, source: aggregation.notification.source, aggregated: response.aggregated }, 'success')
    return response
  }

  list(input: Partial<NotifyListRequest> = {}): DevhubNotification[] {
    const since = input.since
    return this.history
      .filter(item => input.includeDismissed || item.dismissedAt === null)
      .filter(item => input.level ? item.level === input.level : true)
      .filter(item => typeof since === 'number' ? item.ts >= since : true)
      .map(item => notificationSchema.parse(item))
  }

  hydrate(notifications: readonly DevhubNotification[]): void {
    this.liveOsNotificationIds.clear()
    this.hydratedNotificationIds.clear()
    this.aggregator.reset()
    this.history.splice(0, this.history.length)
    const seenIds = new Set<string>()
    for (const item of notifications) {
      const parsed = notificationSchema.parse(item)
      const notification = parsed.deliveryState
        ? parsed
        : notificationSchema.parse({ ...parsed, deliveryState: 'settled' })
      if (seenIds.has(notification.id)) continue
      seenIds.add(notification.id)
      this.hydratedNotificationIds.add(notification.id)
      const latestBody = notification.occurrenceCount > 1
        ? LEGACY_AGGREGATED_BODY_PATTERN.exec(notification.body)?.[1]
        : undefined
      this.history.push(latestBody === undefined
        ? notification
        : notificationSchema.parse({ ...notification, body: latestBody }))
      if (this.history.length >= MAX_HISTORY) break
    }
  }

  dismiss(input: { notificationId?: string; id?: string }): { success: boolean; notificationId: string } {
    const notificationId = input.notificationId ?? input.id
    if (!notificationId) throw new Error('E_VALIDATION:notificationId required')
    const notification = this.history.find(item => item.id === notificationId)
    if (notification) {
      notification.dismissedAt = this.now()
      this.persistHistory()
    }
    auditLogger.log('notify:dismiss', { notificationId }, 'success')
    return { success: true, notificationId }
  }

  dismissAll(): void {
    const dismissedAt = this.now()
    for (const notification of this.history) {
      if (notification.dismissedAt === null) notification.dismissedAt = dismissedAt
    }
    this.persistHistory()
  }

  clear(): void {
    this.liveOsNotificationIds.clear()
    this.hydratedNotificationIds.clear()
    this.history.splice(0, this.history.length)
    this.actionHandlers.clear()
    this.aggregator.reset()
    this.persistHistory()
  }

  private persistHistory(): void {
    this.historyChangeHandler?.(this.list({ includeDismissed: true }))
  }

  private async deliverAndSettle(
    notification: DevhubNotification,
    originalId = notification.id,
    persistPending = false
  ): Promise<NotificationDeliveryResult[]> {
    this.deliveryRevision++
    this.inFlightDeliveries.set(originalId, notification)
    try {
      if (persistPending) this.persistHistory()
      const deliveries = await this.deliver(notification)
      notification.deliveryState = 'settled'
      this.persistHistory()
      return deliveries
    } finally {
      this.inFlightDeliveries.delete(originalId)
    }
  }

  private notificationSuppressionReason(): string | null {
    const settings = this.notificationSettingsReader?.()
    if (settings?.enabled === false) return 'global-disabled'
    if (!settings?.quietHoursEnabled) return null
    const minutes = (time: string) => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
      ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : NaN
    const start = minutes(settings.quietHoursStart), end = minutes(settings.quietHoursEnd)
    const date = new Date(this.now()), current = date.getHours() * 60 + date.getMinutes()
    if (![start, end, current].every(Number.isFinite)) return 'quiet-hours-invalid'
    return (start <= end ? current >= start && current < end : current >= start || current < end)
      ? 'quiet-hours' : null
  }

  private async deliver(notification: DevhubNotification): Promise<NotificationDeliveryResult[]> {
    const context: NotificationDeliveryContext = {
      mainWindow: this.mainWindow,
      sendToRenderer: (channel, payload) => this.sendToRenderer(channel, payload),
      invokeAction: (notificationId, actionId) => this.invokeAction({ id: notificationId, actionId }).then(() => undefined),
      activateOsNotification: notificationId => this.rejectedOsActivationTurn
        ? Promise.resolve() : this.activateOsNotification(notificationId)
    }
    const results: NotificationDeliveryResult[] = []
    for (const channelName of notification.channels) {
      const channel = this.channels.get(channelName)
      if (!channel) continue
      const reason = this.notificationSuppressionReason()
      if (reason) {
        results.push({ channel: channelName, delivered: false, suppressed: true, reason })
        continue
      }
      try {
        const result = await channel.deliver(notification, context)
        // Retrying an interrupted persisted delivery must not authorize its old target.
        if (channelName === 'os-notification' && result.delivered && !this.hydratedNotificationIds.has(notification.id)) {
          this.liveOsNotificationIds.add(notification.id)
          for (const id of this.liveOsNotificationIds) {
            if (!this.history.some(item => item.id === id)) this.liveOsNotificationIds.delete(id)
          }
        }
        results.push(result)
        await this.handleDeliveryFallback(notification, channelName, result, context, results)
      } catch (error) {
        const result = { channel: channelName, delivered: false, suppressed: true, reason: error instanceof Error ? error.message : 'channel-error' }
        results.push(result)
        await this.handleDeliveryFallback(notification, channelName, result, context, results)
      }
    }
    return results
  }

  private async handleDeliveryFallback(
    notification: DevhubNotification,
    channelName: NotificationChannel,
    result: NotificationDeliveryResult,
    context: NotificationDeliveryContext,
    results: NotificationDeliveryResult[]
  ): Promise<void> {
    if (result.delivered) {
      this.channelFailures.delete(channelName)
      return
    }

    if (channelName === 'webhook' || channelName === 'email') {
      const failures = (this.channelFailures.get(channelName) ?? 0) + 1
      this.channelFailures.set(channelName, failures)
      if (failures >= 5 || channelName === 'email') {
        const adapter = this.channels.get(channelName)
        const currentConfig = adapter?.getConfig()
        if (adapter && currentConfig?.enabled) {
          adapter.configure({ ...currentConfig, enabled: false })
          auditLogger.log('notify:channel-suspended', { channel: channelName, failures, reason: result.reason ?? null }, 'error')
        }
      }
    }

    if ((channelName === 'os-notification' || channelName === 'webhook' || channelName === 'email') && !notification.channels.includes('toast')) {
      const toast = this.channels.get('toast')
      if (toast) {
        const reason = this.notificationSuppressionReason()
        results.push(reason
          ? { channel: 'toast', delivered: false, suppressed: true, reason }
          : await toast.deliver(notificationSchema.parse({ ...notification, channels: ['toast'] }), context))
      }
    }
  }

  private sendToRenderer(channel: string, payload: unknown): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, payload)
    }
  }

  private normalizeInput(input: unknown): DevhubNotification {
    const record = this.objectRecord(input)
    const level = this.normalizeLevel(record.level)
    const source = this.normalizeSource(record.source)
    const ts = this.normalizeTimestamp(record.ts ?? record.createdAt)
    const instanceId = typeof record.instanceId === 'string' && record.instanceId.trim() ? record.instanceId.trim() : undefined
    const title = this.truncate(String(record.title ?? 'Notification'), 120)
    const body = this.truncate(String(record.body ?? ''), 2000)
    const channels = this.normalizeChannels(record.channels, level)
    const actions = this.normalizeActions(record.actions)
    const aggregationKey = typeof record.aggregationKey === 'string' && record.aggregationKey.trim()
      ? record.aggregationKey.trim()
      : this.buildAggregationKey(level, source, instanceId)

    return notificationSchema.parse({
      id: typeof record.id === 'string' ? record.id : randomUUID(),
      level,
      ts,
      source,
      instanceId,
      title,
      body,
      channels,
      aggregationKey,
      context: record.context,
      taskCompletedAt: record.taskCompletedAt,
      signalContributions: this.objectNumberRecord(record.signalContributions),
      actions,
      occurrenceCount: 1,
      dismissedAt: null,
      deliveryState: 'pending'
    })
  }

  private normalizeLevel(value: unknown): NotificationLevel {
    if (typeof value === 'string') {
      const upper = value.toUpperCase()
      if (upper === 'WARNING') return 'WARN'
      if (upper === 'SUCCESS') return 'INFO'
      const parsed = notificationLevelSchema.safeParse(upper)
      if (parsed.success) return parsed.data
    }
    throw new Error('E_VALIDATION:invalid notification level')
  }

  private normalizeSource(value: unknown): NotificationSource {
    const parsed = notificationSourceSchema.safeParse(value)
    if (parsed.success) return parsed.data
    throw new Error('E_VALIDATION:invalid notification source')
  }

  private normalizeTimestamp(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : this.now()
  }

  private normalizeChannels(value: unknown, level: NotificationLevel): NotificationChannel[] {
    if (Array.isArray(value)) {
      const channels = value
        .map(item => notificationChannelSchema.safeParse(item))
        .filter((item): item is { success: true; data: NotificationChannel } => item.success)
        .map(item => item.data)
      if (channels.length > 0) return Array.from(new Set(channels))
    }
    if (level === 'FATAL') return ['toast', 'statusbar', 'os-notification', 'desktop-bell']
    if (level === 'ERROR') return ['toast', 'statusbar', 'os-notification']
    return ['toast', 'statusbar']
  }

  private normalizeActions(value: unknown): NotificationAction[] {
    if (!Array.isArray(value)) return []
    return value.slice(0, 3).map(item => {
      const actionRecord = this.objectRecord(item)
      const legacyAction = typeof actionRecord.action === 'string' ? actionRecord.action : undefined
      return {
        label: String(actionRecord.label ?? actionRecord.actionId ?? legacyAction ?? 'Action').slice(0, 60),
        actionId: String(actionRecord.actionId ?? legacyAction ?? '').slice(0, 160)
      }
    }).filter(action => action.actionId.length > 0)
  }

  private objectRecord(input: unknown): Record<string, unknown> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('E_VALIDATION:object expected')
    return input as Record<string, unknown>
  }

  private objectNumberRecord(input: unknown): Record<string, number> | undefined {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined
    const output: Record<string, number> = {}
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === 'number' && Number.isFinite(value)) output[key] = value
    }
    return Object.keys(output).length > 0 ? output : undefined
  }

  private buildAggregationKey(level: NotificationLevel, source: NotificationSource, instanceId?: string): string {
    return createHash('sha256').update(`${level}:${source}:${instanceId ?? ''}`).digest('hex')
  }

  private truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 3)}...` : value
  }

  private dropActionHandlers(notification: DevhubNotification): void {
    for (const action of notification.actions) {
      if (!this.history.some(item => item.actions.some(retained => retained.actionId === action.actionId))) this.actionHandlers.delete(action.actionId)
    }
  }
}

let unifiedNotificationService: UnifiedNotificationService | null = null

export function getUnifiedNotificationService(mainWindow?: BrowserWindow | null): UnifiedNotificationService {
  if (!unifiedNotificationService) unifiedNotificationService = new UnifiedNotificationService({ mainWindow })
  if (mainWindow !== undefined) unifiedNotificationService.setMainWindow(mainWindow)
  return unifiedNotificationService
}

export function resetUnifiedNotificationService(): void {
  unifiedNotificationService = null
}
