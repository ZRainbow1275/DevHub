import type { SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isResidentNotificationsLaunch,
  RESIDENT_NOTIFICATION_HANDOFF_ENV,
  RESIDENT_NOTIFICATIONS_ARG,
  takeResidentNotificationHandoff
} from '../../residentEntryArgs'
import { prepareResidentOpen } from './Win32ResidentOpen'

const { spawn, loadNative } = vi.hoisted(() => ({
  spawn: vi.fn<(executable: string, args: string[], options: SpawnOptions) => object>(),
  loadNative: vi.fn()
}))
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, default: { ...actual, spawn }, spawn }
})
vi.mock('./Win32ProcessTime', () => ({ readWin32ProcessStartedAt: () => Promise.resolve(1_000_000) }))
vi.mock('./nativeImport', async importOriginal => ({
  ...await importOriginal<typeof import('./nativeImport')>(), importOptionalNativeModule: loadNative
}))

const executable = 'E:/candidate/resources/helpers/devhub-resident-win32-x64.exe'
const profile = 'E:/isolated-profile'
const receipt = '02d5b6be-d1ad-49e5-920a-67983d5afbd8:1030000'

describe('resident notification handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spawn.mockReturnValue({ once: vi.fn(), pid: 10, exitCode: null, signalCode: null })
    const api = {
      CloseHandle: () => 1,
      CreateEventW: (_security: null, _reset: number, _state: number, name: string) => name,
      SetEvent: () => 1,
      WaitForSingleObject: () => 0
    }
    loadNative.mockResolvedValue({ load: () => ({ func: (_abi: string, name: keyof typeof api) => api[name] }) })
  })

  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ['workbench', receipt, undefined],
    ['notifications', undefined, undefined],
    ['notifications', receipt, receipt]
  ] as const)('starts the existing %s broker with only the current eligible receipt (%s)', async (target, fresh, expected) => {
    vi.stubEnv(RESIDENT_NOTIFICATION_HANDOFF_ENV, 'inherited-old-receipt')
    const prepared = await prepareResidentOpen(executable, profile, target, fresh)
    expect(prepared?.commit()).toBe(true)
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      executable, [expect.stringMatching(new RegExp(`^--monitor-open=${process.pid}:1000000:[a-f0-9]{32}:${target}$`))],
      expect.objectContaining({ detached: true, windowsHide: true, env: expect.objectContaining({ DEVHUB_USER_DATA_DIR: profile }) })
    )
    expect(spawn.mock.lastCall?.[2].env?.[RESIDENT_NOTIFICATION_HANDOFF_ENV]).toBe(expected)
    expect(process.env[RESIDENT_NOTIFICATION_HANDOFF_ENV]).toBe('inherited-old-receipt')
  })

  it('scrubs the internal env once, including Windows case aliases', () => {
    const env = { [RESIDENT_NOTIFICATION_HANDOFF_ENV]: receipt, [RESIDENT_NOTIFICATION_HANDOFF_ENV.toLowerCase()]: 'inherited', KEEP: 'kept' }
    expect(takeResidentNotificationHandoff(env)).toBe(receipt)
    expect(env).toEqual({ KEEP: 'kept' })
    expect(takeResidentNotificationHandoff(env)).toBeUndefined()
  })

  it.each([
    [[], true, true, false], // Manual recovery can inherit env but has no activation argument.
    [['--tray'], false, true, false],
    [[`${RESIDENT_NOTIFICATIONS_ARG}=other`], true, true, false],
    [[RESIDENT_NOTIFICATIONS_ARG], false, true, false],
    [[RESIDENT_NOTIFICATIONS_ARG], true, false, false],
    [[RESIDENT_NOTIFICATIONS_ARG], true, true, true]
  ] as const)('requires exact notification argv %j, monitor mode %s and a bound seat %s', (argv, monitorMode, seatBound, expected) => {
    expect(isResidentNotificationsLaunch(argv, monitorMode, seatBound)).toBe(expected)
  })
})
