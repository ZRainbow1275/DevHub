import type { TranslationKey } from '../../i18n/keys'

type Translate = (key: TranslationKey, fallback?: string) => string

const TASK_COMPLETED_PATTERN = /^(.+?)\s+任务完成$/u
const TASK_FINISHED_PATTERN = /^(.+?)\s*任务已完成$/u
const DURATION_MINUTES_PATTERN = /^([\s\S]*?\S)\s+持续时间[:：]\s*(\d+)分(\d+)秒$/u
const DURATION_SECONDS_PATTERN = /^([\s\S]*?\S)\s+持续时间[:：]\s*(\d+)秒$/u
const PROCESS_RESOURCE_PATTERN = /^(重点监控名单。)?(.+?)（PID (\d+)）(CPU|内存)为 ([^，]+)，阈值为 ([^。]+)。$/u

function fill(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replace(`{{${key}}}`, value),
    template
  )
}

/**
 * Localize the small set of structured legacy notification strings that the
 * main process persisted before notification content became locale-aware.
 * Arbitrary process, project, and user-authored text remains untouched.
 */
export function localizeNotificationText(value: string, t: Translate): string {
  if (value === '进程资源持续超限') {
    return t('notify.content.processResourceTitle')
  }

  const processResource = PROCESS_RESOURCE_PATTERN.exec(value)
  if (processResource) {
    return fill(t('notify.content.processResourceBody'), {
      priority: processResource[1] ? t('notify.content.processResourcePriority') : '',
      name: processResource[2],
      pid: processResource[3],
      metric: processResource[4] === '内存' ? t('dashboard.metrics.memory') : 'CPU',
      value: processResource[5],
      threshold: processResource[6]
    })
  }

  const completed = TASK_COMPLETED_PATTERN.exec(value)
  if (completed) {
    return fill(t('notify.content.taskCompleted'), { name: completed[1] })
  }

  const finished = TASK_FINISHED_PATTERN.exec(value)
  if (finished) {
    return fill(t('notify.content.taskFinished'), { name: finished[1] })
  }

  const durationMinutes = DURATION_MINUTES_PATTERN.exec(value)
  if (durationMinutes) {
    return fill(t('notify.content.duration'), {
      tool: durationMinutes[1],
      minutes: durationMinutes[2],
      seconds: durationMinutes[3]
    })
  }

  const durationSeconds = DURATION_SECONDS_PATTERN.exec(value)
  if (durationSeconds) {
    return fill(t('notify.content.durationSeconds'), {
      tool: durationSeconds[1],
      seconds: durationSeconds[2]
    })
  }

  return value
}
