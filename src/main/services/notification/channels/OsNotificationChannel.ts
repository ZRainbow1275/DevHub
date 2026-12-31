import { app, Notification } from 'electron'
import type { DevhubNotification } from '@shared/schemas/notification'
import { BaseNotificationChannel } from './BaseNotificationChannel'
import { nativeNotificationsEnabledForLaunch } from '../nativeNotificationPolicy'
import type { NotificationChannelAdapter, NotificationDeliveryContext, NotificationDeliveryResult } from '../types'

const OS_NOTIFICATION_DELIVERY_TIMEOUT_MS = 5_000

function escapeToastXml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!)
}

function windowsToastXml(notification: DevhubNotification): string {
  const critical = notification.level === 'FATAL'
  const dismiss = critical
    ? `<actions><action activationType="system" arguments="dismiss" content="${app.getLocale().startsWith('zh') ? '关闭' : 'Close'}"/></actions>` : ''
  // Native default body clicks have no launch arguments. Persist only the exact history id,
  // never a URL, command, PID, port or HWND; the service resolves it against current state.
  return `<toast launch="type=click&amp;tag=${notification.id}"${critical ? ' scenario="reminder"' : ''}>`
    + `<visual><binding template="ToastGeneric"><text>${escapeToastXml(notification.title)}</text><text>${escapeToastXml(notification.body)}</text></binding></visual>`
    + (critical ? '' : '<audio silent="true"/>') + dismiss + '</toast>'
}

export class OsNotificationChannel extends BaseNotificationChannel implements NotificationChannelAdapter {
  async deliver(notification: DevhubNotification, context: NotificationDeliveryContext): Promise<NotificationDeliveryResult> {
    if (!nativeNotificationsEnabledForLaunch()) return this.result(false, true, 'isolated-native-notifications-disabled')
    const gated = this.gate(notification)
    if (gated) return gated
    if (!Notification.isSupported()) return this.result(false, true, 'os-notification-unsupported')

    try {
      const osNotification = new Notification({
        id: notification.id,
        toastXml: windowsToastXml(notification),
        title: notification.title,
        body: notification.body,
        silent: notification.level !== 'FATAL',
        urgency: notification.level === 'FATAL' ? 'critical' : notification.level === 'WARN' ? 'normal' : 'low',
        timeoutType: notification.level === 'FATAL' ? 'never' : 'default'
      })
      const onClick = (): void => {
        void context.activateOsNotification(notification.id).catch(error => {
          console.warn('OS notification activation failed:', error instanceof Error ? error.message : String(error))
        })
      }
      osNotification.on('click', onClick)
      return await new Promise<NotificationDeliveryResult>((resolve) => {
        let settled = false
        const settle = (delivered: boolean, reason?: string): void => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          osNotification.removeListener('show', onShow)
          osNotification.removeListener('failed', onFailed)
          if (!delivered) {
            osNotification.removeListener('click', onClick)
            osNotification.close()
            context.sendToRenderer('notify:channel-failed', {
              id: notification.id,
              channel: this.channel,
              error: reason ?? 'os-notification-failed'
            })
          }
          resolve(this.result(delivered, !delivered, reason))
        }
        const onShow = (): void => settle(true)
        const onFailed = (_event: Electron.Event, error: string): void => {
          settle(false, error || 'os-notification-failed')
        }
        osNotification.on('show', onShow)
        osNotification.on('failed', onFailed)
        const timeout = setTimeout(() => settle(false, 'os-notification-timeout'), OS_NOTIFICATION_DELIVERY_TIMEOUT_MS)
        timeout.unref?.()
        try {
          osNotification.show()
        } catch (error) {
          settle(false, error instanceof Error ? error.message : 'os-notification-failed')
        }
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'os-notification-failed'
      context.sendToRenderer('notify:channel-failed', {
        id: notification.id,
        channel: this.channel,
        error: reason
      })
      return this.result(false, true, reason)
    }
  }
}
