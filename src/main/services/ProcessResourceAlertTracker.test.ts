import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS } from '@shared/types'
import type { ProcessInfo } from '@shared/types-extended'
import { ProcessResourceAlertTracker } from './ProcessResourceAlertTracker'

const process = (overrides: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid: 42,
  name: 'node.exe',
  command: 'node server.js',
  cpu: 90,
  memory: 256,
  status: 'running',
  startTime: 1,
  type: 'dev-server',
  ...overrides,
})

describe('ProcessResourceAlertTracker', () => {
  it('consumes duration and cooldown without alerting transient spikes', () => {
    const tracker = new ProcessResourceAlertTracker()
    const settings = {
      ...DEFAULT_SETTINGS.process,
      cpuWarningThreshold: 80,
      memoryWarningThresholdMB: 1_024,
      alertDurationSeconds: 10,
      alertCooldownMinutes: 1,
    }

    expect(tracker.evaluate([process()], settings, 1_000)).toEqual([])
    expect(tracker.evaluate([process()], settings, 10_999)).toEqual([])
    expect(tracker.evaluate([process()], settings, 11_000)).toEqual([
      expect.objectContaining({ metric: 'cpu', pid: 42, blacklisted: false }),
    ])
    expect(tracker.evaluate([process()], settings, 20_000)).toEqual([])
    expect(tracker.evaluate([process()], settings, 71_000)).toHaveLength(1)
  })

  it('suppresses whitelist entries and marks blacklist alerts for priority handling', () => {
    const settings = {
      ...DEFAULT_SETTINGS.process,
      alertDurationSeconds: 0,
      whitelist: ['safe.exe'],
      blacklist: ['node.exe'],
    }
    const tracker = new ProcessResourceAlertTracker()

    expect(tracker.evaluate([process({ name: 'safe.exe' })], settings, 1)).toEqual([])
    expect(tracker.evaluate([process()], settings, 2)).toContainEqual(expect.objectContaining({
      metric: 'cpu',
      blacklisted: true,
    }))
  })

  it('does not inherit threshold duration or cooldown when the same PID is reused', () => {
    const tracker = new ProcessResourceAlertTracker()
    const settings = { ...DEFAULT_SETTINGS.process, alertDurationSeconds: 10 }
    expect(tracker.evaluate([process({ startTimeReal: 100 })], settings, 1_000)).toEqual([])
    expect(tracker.evaluate([process({ startTimeReal: 200 })], settings, 11_000)).toEqual([])
    expect(tracker.evaluate([process({ startTimeReal: 200 })], settings, 21_000)).toEqual([
      expect.objectContaining({ pid: 42, processStartedAt: 200, metric: 'cpu' }),
    ])
  })
})
