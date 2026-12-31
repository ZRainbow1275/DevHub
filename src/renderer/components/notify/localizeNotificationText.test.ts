import { describe, expect, it } from 'vitest'
import type { TranslationKey } from '../../i18n/keys'
import { localizeNotificationText } from './localizeNotificationText'

const english = {
  'notify.content.taskCompleted': '{{name}} task completed',
  'notify.content.taskFinished': '{{name}} task finished',
  'notify.content.duration': '{{tool}} duration: {{minutes}}m {{seconds}}s',
  'notify.content.durationSeconds': '{{tool}} duration: {{seconds}}s',
  'notify.content.processResourceTitle': 'Process resource threshold sustained',
  'notify.content.processResourceBody': '{{priority}}{{name}} (PID {{pid}}) {{metric}} is {{value}}; threshold {{threshold}}.',
  'notify.content.processResourcePriority': 'Priority watchlist. ',
  'dashboard.metrics.memory': 'Memory'
} as const

const t = (key: TranslationKey): string => english[key as keyof typeof english] ?? key

describe('localizeNotificationText', () => {
  it('localizes persisted task completion titles', () => {
    expect(localizeNotificationText('[Codex CLI-1] 任务完成', t))
      .toBe('[Codex CLI-1] task completed')
    expect(localizeNotificationText('测试任务已完成', t))
      .toBe('测试 task finished')
  })

  it('localizes minute and second duration bodies across newlines', () => {
    expect(localizeNotificationText('Codex CLI (PID:42)\n持续时间: 2195分1秒', t))
      .toBe('Codex CLI (PID:42) duration: 2195m 1s')
    expect(localizeNotificationText('Gemini CLI\n持续时间：42秒', t))
      .toBe('Gemini CLI duration: 42s')
  })

  it('localizes persisted process resource alerts', () => {
    expect(localizeNotificationText('进程资源持续超限', t))
      .toBe('Process resource threshold sustained')
    expect(localizeNotificationText('node.exe（PID 47928）内存为 1428 MB，阈值为 1024 MB。', t))
      .toBe('node.exe (PID 47928) Memory is 1428 MB; threshold 1024 MB.')
    expect(localizeNotificationText('重点监控名单。node.exe（PID 42）CPU为 92.1%，阈值为 80%。', t))
      .toBe('Priority watchlist. node.exe (PID 42) CPU is 92.1%; threshold 80%.')
  })

  it('leaves arbitrary notification content unchanged', () => {
    expect(localizeNotificationText('用户项目：任务完成说明', t))
      .toBe('用户项目：任务完成说明')
  })
})
