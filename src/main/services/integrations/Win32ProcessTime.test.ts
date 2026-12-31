import { beforeEach, describe, expect, it, vi } from 'vitest'

const loadNative = vi.hoisted(() => vi.fn())
vi.mock('./nativeImport', async importOriginal => ({
  ...await importOriginal<typeof import('./nativeImport')>(),
  importOptionalNativeModule: loadNative
}))

const expectedMs = 1_795_828_221_114
const identity = { handle: 1 }
const open = vi.fn()
const read = vi.fn()
const close = vi.fn()
const wait = vi.fn()
const functions = { OpenProcess: open, GetProcessTimes: read, CloseHandle: close, WaitForSingleObject: wait }

beforeEach(() => {
  vi.resetModules()
  open.mockReset().mockReturnValue(identity)
  read.mockReset().mockImplementation((_handle: unknown, creation: Buffer) => {
    creation.writeBigUInt64LE(116_444_736_000_000_000n + 10_000n * BigInt(expectedMs) + 263n)
    return 1
  })
  close.mockReset().mockReturnValue(1)
  wait.mockReset().mockReturnValue(0x102)
  loadNative.mockReset().mockResolvedValue({ load: () => ({ func: (_abi: string, symbol: keyof typeof functions) => functions[symbol] }) })
})

describe('Win32 managed process generation', () => {
  it('reads the original handle at limited access, preserves millisecond rounding and closes it', async () => {
    const { readWin32ProcessStartedAt } = await import('./Win32ProcessTime')
    expect(await readWin32ProcessStartedAt(1234)).toBe(expectedMs)
    expect(open).toHaveBeenCalledExactlyOnceWith(0x1000, 0, 1234)
    expect(close).toHaveBeenCalledExactlyOnceWith(identity)
    expect(wait).not.toHaveBeenCalled()
  })

  it.each([[0x102, expectedMs], [0, null], [0xffffffff, null]])('uses the same held handle to check a live startup target (wait %s)', async (status, expected) => {
    wait.mockReturnValue(status)
    const { readWin32ProcessStartedAt } = await import('./Win32ProcessTime')
    expect(await readWin32ProcessStartedAt(1234, true)).toBe(expected)
    expect(open).toHaveBeenCalledExactlyOnceWith(0x101000, 0, 1234)
    expect(wait).toHaveBeenCalledExactlyOnceWith(identity, 0)
    expect(close).toHaveBeenCalledExactlyOnceWith(identity)
  })

  it('preserves unavailable identity and closes the exact handle when GetProcessTimes fails', async () => {
    read.mockReturnValue(0)
    const { readWin32ProcessStartedAt } = await import('./Win32ProcessTime')
    expect(await readWin32ProcessStartedAt(1234)).toBeNull()
    expect(close).toHaveBeenCalledExactlyOnceWith(identity)
  })

  it('does not query a missing handle or convert an out-of-range PID to a valid one', async () => {
    open.mockReturnValue(null)
    const { readWin32ProcessStartedAt } = await import('./Win32ProcessTime')
    expect(await readWin32ProcessStartedAt(0x1_0000_0001)).toBeNull()
    expect(loadNative).not.toHaveBeenCalled()
    expect(await readWin32ProcessStartedAt(1234)).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('distinguishes a missing ABI from an unreadable process so the existing fallback remains usable', async () => {
    loadNative.mockResolvedValue(null)
    const { readWin32ProcessStartedAt } = await import('./Win32ProcessTime')
    expect(await readWin32ProcessStartedAt(1234)).toBeUndefined()
    expect(open).not.toHaveBeenCalled()
  })
})
