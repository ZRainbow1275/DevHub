import { importOptionalNativeModule, toRecord } from './nativeImport'

type ProcessTimes = {
  open: (access: number, inherit: number, pid: number) => unknown
  read: (handle: unknown, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer) => number
  close: (handle: unknown) => number
  isLive: (handle: unknown) => boolean
}

let processTimes: Promise<ProcessTimes | undefined> | undefined

async function bindProcessTimes(): Promise<ProcessTimes | undefined> {
  try {
    const loaded = toRecord(await importOptionalNativeModule('koffi'))
    const koffi = toRecord(loaded?.default) ?? loaded
    if (typeof koffi?.load !== 'function') return undefined
    const kernel = toRecord(koffi.load('kernel32.dll'))
    if (typeof kernel?.func !== 'function') return undefined
    const bind = kernel.func.bind(kernel)
    return {
      open: bind('__stdcall', 'OpenProcess', 'void*', ['uint32', 'int32', 'uint32']) as ProcessTimes['open'],
      read: bind('__stdcall', 'GetProcessTimes', 'int32', ['void*', 'void*', 'void*', 'void*', 'void*']) as ProcessTimes['read'],
      close: bind('__stdcall', 'CloseHandle', 'int32', ['void*']) as ProcessTimes['close'],
      isLive: handle => {
        const wait = bind('__stdcall', 'WaitForSingleObject', 'uint32', ['void*', 'uint32']) as (h: unknown, ms: number) => number
        return wait(handle, 0) === 0x102 // WAIT_TIMEOUT: the same process handle is not signaled.
      }
    }
  } catch {
    return undefined
  }
}

export function windowsFileTimeToUnixMs(ticks: bigint): number | null {
  const unixTicks = ticks - 116_444_736_000_000_000n
  if (unixTicks <= 0n) return null
  const unixMs = Number(unixTicks / 10_000n)
  return Number.isSafeInteger(unixMs) && unixMs > 0 ? unixMs : null
}

/** Undefined means the native ABI is unavailable; null means there was no readable generation. */
export async function readWin32ProcessStartedAt(pid: number, requireLive = false): Promise<number | null | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return null
  const api = await (processTimes ??= bindProcessTimes())
  if (!api) return undefined

  const access = requireLive ? 0x101000 : 0x1000 // SYNCHRONIZE is needed only for the live check.
  const handle = api.open(access, 0, pid)
  if (!handle) return null
  try {
    const times = Buffer.alloc(32)
    if (!api.read(handle, times.subarray(0, 8), times.subarray(8, 16), times.subarray(16, 24), times.subarray(24))) return null
    if (requireLive && !api.isLive(handle)) return null
    return windowsFileTimeToUnixMs(times.readBigUInt64LE())
  } finally {
    api.close(handle)
  }
}
