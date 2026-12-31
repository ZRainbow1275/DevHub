import { beforeEach, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  CreateToolhelp32Snapshot: vi.fn(),
  Process32FirstW: vi.fn(),
  Process32NextW: vi.fn(),
  GetLastError: vi.fn(),
  CloseHandle: vi.fn()
}))

vi.mock('./nativeImport', () => ({
  importOptionalNativeModule: async () => ({
    load: () => ({ func: (_abi: string, name: keyof typeof calls) => calls[name] }),
    struct: () => ({}),
    array: () => ({}),
    sizeof: () => 8,
    offsetof: () => 4,
    decode: () => ({ szExeFile: ' fixture.exe ' })
  })
}))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  calls.CreateToolhelp32Snapshot.mockReturnValue(41)
  calls.Process32FirstW.mockImplementation((_handle: number, entry: Buffer) => {
    entry.writeUInt32LE(101, 4)
    return 1
  })
  calls.Process32NextW.mockReturnValue(0)
})

it.runIf(process.platform === 'win32').each([
  { name: 'all requested names found', pids: [101], code: 5, close: 1, count: 1, readNext: false },
  { name: 'normal end with a missing PID', pids: [101, 102], code: 18, close: 1, count: 1, readNext: true },
  { name: 'unexpected enumeration failure', pids: [101, 102], code: 5, close: 1, count: 0, readNext: true },
  { name: 'failed snapshot close', pids: [101], code: 18, close: 0, count: 0, readNext: false }
])('closes the Win32 snapshot and handles $name', async ({ pids, code, close, count, readNext }) => {
  calls.GetLastError.mockReturnValue(code)
  calls.CloseHandle.mockReturnValue(close)
  const { readWin32ProcessNames } = await import('./Win32ProcessNames')
  const names = await readWin32ProcessNames(new Set(pids))
  expect([...names]).toEqual(count ? [[101, 'fixture.exe']] : [])
  expect(calls.Process32NextW).toHaveBeenCalledTimes(readNext ? 1 : 0)
  expect(calls.GetLastError).toHaveBeenCalledTimes(readNext ? 1 : 0)
  expect(calls.CloseHandle).toHaveBeenCalledExactlyOnceWith(41)
})
