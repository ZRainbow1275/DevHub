import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { APP_SETTINGS_CHANGE_EVENT, DEFAULT_SETTINGS } from '@shared/types'
import { resolveProcessSettings, useProcessSettings } from './useProcessSettings'

describe('useProcessSettings', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: {
        settings: {
          get: vi.fn().mockResolvedValue({
            ...DEFAULT_SETTINGS,
            process: { ...DEFAULT_SETTINGS.process, density: 'compact', scanInterval: 2_000 },
          }),
        },
      },
    })
  })

  it('loads persisted settings and follows the shared settings change event', async () => {
    const { result } = renderHook(() => useProcessSettings())
    await waitFor(() => expect(result.current.density).toBe('compact'))

    act(() => {
      window.dispatchEvent(new CustomEvent(APP_SETTINGS_CHANGE_EVENT, {
        detail: {
          ...DEFAULT_SETTINGS,
          process: { ...DEFAULT_SETTINGS.process, defaultView: 'tree', loadDeepFields: false },
        },
      }))
    })

    expect(result.current.defaultView).toBe('tree')
    expect(result.current.loadDeepFields).toBe(false)
  })

  it('falls back to defaults when persisted data does not satisfy the strict contract', () => {
    expect(resolveProcessSettings({
      ...DEFAULT_SETTINGS,
      process: { ...DEFAULT_SETTINGS.process, historyRetentionDays: 99 },
    })).toEqual(DEFAULT_SETTINGS.process)
  })
})
