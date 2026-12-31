import i18n from '../i18n'

/**
 * Format duration in milliseconds to human readable string
 * Output format: "1h 30m", "5m 30s", "45s"
 */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)

  if (hours > 0) {
    return `${hours}h ${minutes % 60}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`
  }
  return `${seconds}s`
}

/**
 * Format duration with Chinese locale
 * Output format: "1小时30分", "5分30秒", "45秒"
 */
export function formatDurationCN(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)

  if (hours > 0) {
    return String(i18n.t('common.duration.hoursMinutes', {
      lng: 'zh-CN',
      hours,
      minutes: minutes % 60,
    }))
  }
  if (minutes > 0) {
    return String(i18n.t('common.duration.minutesSeconds', {
      lng: 'zh-CN',
      minutes,
      seconds: seconds % 60,
    }))
  }
  return String(i18n.t('common.duration.seconds', { lng: 'zh-CN', seconds }))
}
