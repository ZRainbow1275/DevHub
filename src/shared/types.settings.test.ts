import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, migrateSettings } from './types'

describe('migrateSettings process policy compatibility', () => {
  it('maps the legacy auto-clean switch to the bounded auto-safe policy', () => {
    const migrated = migrateSettings({
      process: {
        autoCleanZombies: true,
      },
    })

    expect(migrated.process.zombiePolicy).toBe('auto-safe')
    expect(migrated.process.visibleColumns).toEqual(DEFAULT_SETTINGS.process.visibleColumns)
  })

  it('preserves an explicit modern zombie policy', () => {
    const migrated = migrateSettings({
      process: {
        autoCleanZombies: true,
        zombiePolicy: 'report-only',
      },
    })

    expect(migrated.process.zombiePolicy).toBe('report-only')
  })
})

it('keeps low-memory rendering off for missing or malformed saved settings', () => {
  expect(migrateSettings({}).advanced.lowMemoryRendering).toBe(false)
  expect(migrateSettings({ advanced: { lowMemoryRendering: 'true', minimizeToTray: true } }).advanced)
    .toMatchObject({ lowMemoryRendering: false, minimizeToTray: true })
  expect(migrateSettings({ advanced: { lowMemoryRendering: true } }).advanced.lowMemoryRendering).toBe(true)
})
