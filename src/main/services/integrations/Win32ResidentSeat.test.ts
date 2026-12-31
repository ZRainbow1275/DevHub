import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectWin32ResidentSeat } from './Win32ResidentSeat'

const loadNative = vi.hoisted(() => vi.fn())
vi.mock('./nativeImport', async importOriginal => ({
  ...await importOriginal<typeof import('./nativeImport')>(), importOptionalNativeModule: loadNative
}))

const executable = 'E:\\candidate\\resources\\helpers\\devhub-resident-win32-x64.exe'
const startedAt = 1_795_848_864_566
const claim = `918:${startedAt}:138057:${'a'.repeat(32)}`
const processHandle = { native: 'parent' }

function fixture() {
  const api = {
    OpenProcess: vi.fn(() => processHandle),
    GetProcessTimes: vi.fn((_process: unknown, creation: Buffer) => {
      creation.writeBigUInt64LE(116_444_736_000_000_000n + BigInt(startedAt) * 10000n + 999n)
      return 1
    }),
    CloseHandle: vi.fn(() => 1),
    WaitForSingleObject: vi.fn((_handle: unknown) => 0x102),
    QueryFullProcessImageNameW: vi.fn((_process: unknown, _flags: number, text: Buffer, size: Buffer) => {
      text.write(executable, 'utf16le')
      size.writeUInt32LE(executable.length)
      return 1
    }),
    GetWindowThreadProcessId: vi.fn((_hwnd: bigint, pid: Buffer) => { pid.writeUInt32LE(918); return 9 }),
    Shell_NotifyIconGetRect: vi.fn((identifier: Buffer, rect: Buffer) => {
      expect(identifier.length).toBe(40)
      expect(identifier.readBigUInt64LE(8)).toBe(138057n)
      expect(identifier.readUInt32LE(16)).toBe(1)
      rect.writeInt32LE(16, 8)
      rect.writeInt32LE(16, 12)
      return 0
    }),
    OpenEventW: vi.fn((_access: number, _inherit: number, name: string): string | null => name.split('.').at(-1) ?? null),
    SetEvent: vi.fn(() => 1)
  }
  loadNative.mockResolvedValue({ load: () => ({ func: (_abi: string, name: keyof typeof api) => api[name] }) })
  return api
}

describe('packaged native resident seat', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects absent, malformed, foreign-parent and oversized claims before native access', async () => {
    for (const input of [undefined, `${claim}\n`, claim.replace('918:', '999:'), claim.replace('138057:', '99999999999999999999:')]) {
      expect(await connectWin32ResidentSeat(input, 918, executable)).toBeNull()
    }
    expect(loadNative).not.toHaveBeenCalled()
  })

  it('binds only the exact process, window, and events and never parks after icon loss', async () => {
    const api = fixture()
    const seat = await connectWin32ResidentSeat(claim, 918, executable)
    expect(seat?.isAvailable()).toBe(true)
    expect(api.OpenProcess).toHaveBeenCalledExactlyOnceWith(0x101000, 0, 918)
    expect(api.SetEvent.mock.calls).toEqual([['ready']])
    api.WaitForSingleObject.mockImplementation(handle => handle === 'show' ? 0 : 0x102)
    expect(seat?.takeShow()).toBe(true)
    expect(seat?.takeQuit()).toBe(false)
    expect(seat?.markParked()).toBe(true)
    api.Shell_NotifyIconGetRect.mockReturnValueOnce(-1)
    expect(seat?.markParked()).toBe(false)
    expect(api.SetEvent.mock.calls).toEqual([['ready'], ['park']])
    seat?.dispose()
    seat?.dispose()
    expect(seat?.isAvailable()).toBe(false)
    expect(api.CloseHandle.mock.calls).toEqual([['ready'], ['park'], ['quit'], ['show'], [processHandle]])
  })

  it('closes the original handle if the process image or birth differs', async () => {
    const api = fixture()
    expect(await connectWin32ResidentSeat(claim, 918, executable.replace('candidate', 'foreign'))).toBeNull()
    expect(await connectWin32ResidentSeat(claim.replace(String(startedAt), String(startedAt + 1)), 918, executable)).toBeNull()
    expect(api.OpenEventW).not.toHaveBeenCalled()
    expect(api.CloseHandle.mock.calls).toEqual([[processHandle], [processHandle]])
  })

  it('acknowledges monitor only while the native icon exists, then accepts commands after the launcher retires', async () => {
    const api = fixture()
    const seat = await connectWin32ResidentSeat(claim, 918, executable, 'monitor')
    expect(seat).not.toBeNull()
    expect(api.SetEvent).not.toHaveBeenCalled()
    api.Shell_NotifyIconGetRect.mockReturnValueOnce(-1)
    expect(seat?.signalReady()).toBe(false)
    expect(seat?.signalReady()).toBe(true)
    api.WaitForSingleObject.mockImplementation(handle => handle === 'park' || handle === 'quit' ? 0x102 : 0)
    expect(seat?.signalReady()).toBe(true)
    expect(seat?.isParentLive()).toBe(false)
    expect(seat?.takeShow()).toBe(true)
    expect(seat?.takeQuit()).toBe(false)
    expect(api.SetEvent.mock.calls).toEqual([['ready']])
    seat?.dispose()
    expect(seat?.takeShow()).toBe(false)
  })

  it('does not acknowledge readiness when any event is missing', async () => {
    const api = fixture()
    api.OpenEventW.mockImplementation((_access, _inherit, name) => name.endsWith('.park') ? null : name.split('.').at(-1) ?? null)
    expect(await connectWin32ResidentSeat(claim, 918, executable)).toBeNull()
    expect(api.SetEvent).not.toHaveBeenCalled()
    expect(api.CloseHandle.mock.calls).toEqual([['ready'], ['quit'], ['show'], [processHandle]])
  })
})
