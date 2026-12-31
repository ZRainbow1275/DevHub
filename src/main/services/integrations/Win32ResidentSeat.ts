import { win32 } from 'node:path'
import { importOptionalNativeModule, toRecord } from './nativeImport'
import { windowsFileTimeToUnixMs } from './Win32ProcessTime'

export const NATIVE_RESIDENT_ENV = 'DEVHUB_NATIVE_RESIDENT'
const WAIT_TIMEOUT = 0x102
const SYNCHRONIZE = 0x100000
const EVENT_MODIFY_STATE = 2
const ICON_ID = 1

export interface Win32ResidentSeat {
  isParentLive: () => boolean
  isAvailable: () => boolean
  takeShow: () => boolean
  takeQuit: () => boolean
  signalReady: () => boolean
  markParked: () => boolean
  dispose: () => void
}

function bind<T>(dll: Record<string, unknown>, name: string, returns: string, params: string[]): T {
  if (typeof dll.func !== 'function') throw new Error(`E_NATIVE_ABI:${name}`)
  return dll.func('__stdcall', name, returns, params) as T
}

export async function connectWin32ResidentSeat(
  claim: string | undefined, parentPid: number, expectedExecutable: string, mode: 'workbench' | 'monitor' = 'workbench'
): Promise<Win32ResidentSeat | null> {
  if (!claim) return null
  const tuple = /^([1-9]\d{0,9}):([1-9]\d{0,15}):([1-9]\d{0,19}):([a-f0-9]{32})$/.exec(claim)
  if (!tuple || tuple[0] !== claim || Number(tuple[1]) !== parentPid || parentPid > 0xffffffff ||
      !Number.isSafeInteger(Number(tuple[2])) || !win32.isAbsolute(expectedExecutable)) return null
  const hwnd = BigInt(tuple[3])
  if (hwnd > 0xffffffffffffffffn) return null

  const handles: unknown[] = []
  let close: ((handle: unknown) => number) | undefined
  let connected = false
  const dispose = () => { for (const handle of handles.splice(0).reverse()) close?.(handle) }
  try {
    const loaded = toRecord(await importOptionalNativeModule('koffi'))
    const koffi = toRecord(loaded?.default) ?? loaded
    if (typeof koffi?.load !== 'function') return null
    const kernel = toRecord(koffi.load('kernel32.dll'))
    const user = toRecord(koffi.load('user32.dll'))
    const shell = toRecord(koffi.load('shell32.dll'))
    if (!kernel || !user || !shell) return null
    close = bind(kernel, 'CloseHandle', 'int32', ['void*'])
    const openProcess = bind<(access: number, inherit: number, pid: number) => unknown>(kernel, 'OpenProcess', 'void*', ['uint32', 'int32', 'uint32'])
    const getTimes = bind<(handle: unknown, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer) => number>(kernel, 'GetProcessTimes', 'int32', ['void*', 'void*', 'void*', 'void*', 'void*'])
    const imageName = bind<(handle: unknown, flags: number, text: Buffer, size: Buffer) => number>(kernel, 'QueryFullProcessImageNameW', 'int32', ['void*', 'uint32', 'void*', 'void*'])
    const wait = bind<(handle: unknown, ms: number) => number>(kernel, 'WaitForSingleObject', 'uint32', ['void*', 'uint32'])
    const openEvent = bind<(access: number, inherit: number, name: string) => unknown>(kernel, 'OpenEventW', 'void*', ['uint32', 'int32', 'str16'])
    const setEvent = bind<(handle: unknown) => number>(kernel, 'SetEvent', 'int32', ['void*'])
    const windowProcess = bind<(window: bigint, pid: Buffer) => number>(user, 'GetWindowThreadProcessId', 'uint32', ['uintptr_t', 'void*'])
    const getIconRect = bind<(identifier: Buffer, rect: Buffer) => number>(shell, 'Shell_NotifyIconGetRect', 'int32', ['void*', 'void*'])

    const parent = openProcess(SYNCHRONIZE | 0x1000, 0, parentPid)
    if (!parent) return null
    handles.push(parent)
    const live = () => handles.length > 0 && wait(parent, 0) === WAIT_TIMEOUT
    const times = Buffer.alloc(32)
    if (!getTimes(parent, times.subarray(0, 8), times.subarray(8, 16), times.subarray(16, 24), times.subarray(24)) ||
        windowsFileTimeToUnixMs(times.readBigUInt64LE()) !== Number(tuple[2]) || !live()) return null
    const image = Buffer.alloc(32768 * 2)
    const len = Buffer.alloc(4)
    len.writeUInt32LE(image.length / 2)
    if (!imageName(parent, 0, image, len) || len.readUInt32LE() >= image.length / 2) return null
    if (win32.normalize(image.toString('utf16le', 0, len.readUInt32LE() * 2)).toLowerCase() !== win32.normalize(expectedExecutable).toLowerCase()) return null

    const owner = Buffer.alloc(4)
    const sameWindow = () => windowProcess(hwnd, owner) !== 0 && owner.readUInt32LE() === parentPid
    if (!sameWindow()) return null
    const identifier = Buffer.alloc(40) // x64 NOTIFYICONIDENTIFIER; the GUID is zero for the scoped HWND/ID pair.
    identifier.writeUInt32LE(identifier.length)
    identifier.writeBigUInt64LE(hwnd, 8)
    identifier.writeUInt32LE(ICON_ID, 16)
    const rect = Buffer.alloc(16)
    const available = () => live() && sameWindow() && getIconRect(identifier, rect) === 0 &&
      rect.readInt32LE(8) > rect.readInt32LE(0) && rect.readInt32LE(12) > rect.readInt32LE(4) && live()

    const event = (name: string, access: number) => {
      const handle = openEvent(access, 0, `Local\\DevHub.Resident.${tuple[4]}.${name}`)
      if (handle) handles.push(handle)
      return handle
    }
    const show = event('show', SYNCHRONIZE)
    const quit = event('quit', SYNCHRONIZE)
    const park = event('park', EVENT_MODIFY_STATE)
    const ready = event('ready', EVENT_MODIFY_STATE)
    if (!show || !quit || !park || !ready || !live()) return null
    let signalled = false
    const signalReady = () => {
      if (handles.length === 0) return false
      if (!signalled && (mode === 'monitor' ? available() : live())) signalled = setEvent(ready) !== 0
      return signalled
    }
    if (mode === 'workbench' && !signalReady()) return null
    // A registered monitor has taken over the tray. Its exact scoped events remain usable
    // after the launcher retires, but a workbench still requires the live launcher seat.
    const canReceive = () => handles.length > 0 && (live() || (mode === 'monitor' && signalled))
    connected = true
    return {
      isParentLive: live, isAvailable: available,
      takeShow: () => canReceive() && wait(show, 0) === 0,
      takeQuit: () => canReceive() && wait(quit, 0) === 0,
      signalReady,
      markParked: () => available() && setEvent(park) !== 0,
      dispose
    }
  } catch {
    return null
  } finally {
    if (!connected) dispose()
  }
}
