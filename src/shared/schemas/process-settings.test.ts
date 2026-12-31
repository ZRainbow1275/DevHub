import { describe, expect, it } from 'vitest'

import { DEFAULT_SETTINGS, PROCESS_COLUMN_VALUES } from '../types'
import { processSettingsSchema, processSettingsUpdateSchema } from './process-settings'

describe('process settings schema', () => {
  it('accepts the complete default contract and every configurable column', () => {
    expect(processSettingsSchema.parse(DEFAULT_SETTINGS.process).visibleColumns).toEqual([...PROCESS_COLUMN_VALUES])
  })

  it('accepts bounded partial updates and rejects decorative or unsafe fields', () => {
    expect(processSettingsUpdateSchema.parse({
      defaultView: 'tree',
      density: 'compact',
      visibleColumns: ['pid', 'cpu'],
      alertDurationSeconds: 30,
      alertCooldownMinutes: 5,
    })).toEqual({
      defaultView: 'tree',
      density: 'compact',
      visibleColumns: ['pid', 'cpu'],
      alertDurationSeconds: 30,
      alertCooldownMinutes: 5,
    })

    expect(() => processSettingsUpdateSchema.parse({ unusedControl: true })).toThrow()
    expect(() => processSettingsUpdateSchema.parse({ historyRetentionDays: 31 })).toThrow()
    expect(() => processSettingsUpdateSchema.parse({ whitelist: ['bad\0name'] })).toThrow()
  })
})
