import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RESIDENT_NOTIFICATION_HANDOFF_ENV, takeResidentNotificationHandoff } from '../../residentEntryArgs'
import { importOptionalNativeModule, toRecord } from './nativeImport'
import { readWin32ProcessStartedAt } from './Win32ProcessTime'

export type ResidentOpenTarget = 'workbench' | 'notifications'

export async function prepareResidentOpen(executable: string, profile: string, target: ResidentOpenTarget, receipt?: string) {
  const birth = await readWin32ProcessStartedAt(process.pid, true)
  if (!birth) return null
  const loaded = toRecord(await importOptionalNativeModule('koffi'))
  const koffi = toRecord(loaded?.default) ?? loaded
  if (typeof koffi?.load !== 'function') return null

  const handles: unknown[] = []
  let close: ((handle: unknown) => number) | undefined
  let signalCancel: (() => void) | undefined
  let prepared = false
  const release = () => { for (const handle of handles.splice(0).reverse()) close?.(handle) }
  try {
    const kernel = toRecord(koffi.load('kernel32.dll'))
    if (typeof kernel?.func !== 'function') return null
    const bind = kernel.func.bind(kernel)
    close = bind('__stdcall', 'CloseHandle', 'int32', ['void*']) as typeof close
    const createEvent = bind('__stdcall', 'CreateEventW', 'void*', ['void*', 'int32', 'int32', 'str16']) as
      (security: null, reset: number, state: number, name: string) => unknown
    const setEvent = bind('__stdcall', 'SetEvent', 'int32', ['void*']) as (handle: unknown) => number
    const wait = bind('__stdcall', 'WaitForSingleObject', 'uint32', ['void*', 'uint32']) as (handle: unknown, ms: number) => number
    const nonce = randomUUID().replaceAll('-', '')
    const event = (suffix: string) => {
      const handle = createEvent(null, 1, 0, `Local\\DevHub.Resident.Open.${nonce}.${suffix}`)
      if (handle) handles.push(handle)
      return handle
    }
    const ready = event('ready'), commit = event('commit'), cancel = event('cancel')
    if (!ready || !commit || !cancel) return null
    signalCancel = () => { if (handles.length > 0) setEvent(cancel) }
    const env: NodeJS.ProcessEnv = { ...process.env, DEVHUB_USER_DATA_DIR: profile }
    takeResidentNotificationHandoff(env)
    if (target === 'notifications' && receipt) env[RESIDENT_NOTIFICATION_HANDOFF_ENV] = receipt
    const child = spawn(executable, [`--monitor-open=${process.pid}:${birth}:${nonce}:${target}`], {
      // The successor must outlive app.exit(); libuv's Windows job kills non-detached children on close.
      detached: true,
      cwd: dirname(executable), windowsHide: true, stdio: 'inherit',
      env
    })
    let failed = false
    child.once('error', () => { failed = true })
    const alive = () => !failed && Boolean(child.pid) && child.exitCode === null && child.signalCode === null
    const until = performance.now() + 5_000
    while (alive() && performance.now() < until) {
      if (wait(ready, 0) === 0) {
        prepared = true
        return {
          commit: () => {
            if (handles.length === 0 || !alive() || !setEvent(commit)) return false
            release()
            return true
          },
          cancel: () => { try { signalCancel?.() } finally { release() } }
        }
      }
      await delay(50)
    }
    return null
  } finally {
    if (!prepared) {
      try { signalCancel?.() } finally { release() }
    }
  }
}
