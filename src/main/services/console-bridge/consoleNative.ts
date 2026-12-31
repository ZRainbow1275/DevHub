// source: 0602/03-spec §5.2 / research/04 §1d,§3 — Win32 console attach read/inject via koffi.
// Runs inside the ConsoleBridge utility process. Lazy koffi load with graceful degradation.
//
// CRITICAL (research/04 §3): after AttachConsole, std handles may lack WRITE / be unrefreshed and
// WriteConsoleInputW fails with ERROR_INVALID_HANDLE. We MUST CreateFileW("CONIN$"/"CONOUT$"),
// NOT GetStdHandle.

import {
  buildTextKeyRecords,
  type KeyCodeResolver,
  type KeyRecordSpec
} from './consoleKeyRecords'

const GENERIC_READ = 0x80000000
const GENERIC_WRITE = 0x40000000
const FILE_SHARE_READ = 0x00000001
const FILE_SHARE_WRITE = 0x00000002
const OPEN_EXISTING = 3

// CreateFileW returns INVALID_HANDLE_VALUE == (HANDLE)-1 on failure. As a pointer address that is
// all-ones for the platform's pointer width (0xFFFFFFFF on 32-bit, 0xFFFFFFFFFFFFFFFF on 64-bit).
// We must treat null/0 and either all-ones width as invalid (a 32-bit-only compare would miss the
// 64-bit case and let a bad handle through).
const INVALID_HANDLE_ADDRESSES = new Set<bigint>([
  0n,
  0xffffffffn, // 32-bit (HANDLE)-1
  0xffffffffffffffffn // 64-bit (HANDLE)-1
])

function isInvalidHandle(koffi: typeof import('koffi'), handle: unknown): boolean {
  if (!handle) return true
  try {
    return INVALID_HANDLE_ADDRESSES.has(koffi.address(handle))
  } catch {
    // If the address cannot be read, treat the handle as invalid (degrade safely).
    return true
  }
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const STILL_ACTIVE = 259

export interface NativeReadResult {
  ok: boolean
  attached: boolean
  text?: string
  title?: string
  lineCount?: number
  error?: string
}

export interface NativeInjectResult {
  ok: boolean
  charsWritten?: number
  error?: string
  errorKind?: 'attach_failed' | 'write_failed' | 'invalid_input' | 'target_dead'
}

export interface NativeTitleResult {
  ok: boolean
  attached: boolean
  title?: string
  error?: string
}

export interface NativeTargetCapabilityResult {
  mode: 'console-bridge-rw' | 'console-bridge-ro' | 'unavailable'
  readable: boolean
  writable: boolean
  reason?: string
}

interface Kernel32Bindings {
  AttachConsole: (pid: number) => number
  FreeConsole: () => number
  CreateFileW: (name: string, access: number, share: number, security: unknown, disposition: number, flags: number, template: unknown) => unknown
  CloseHandle: (handle: unknown) => number
  GetConsoleScreenBufferInfo: (handle: unknown, info: unknown) => number
  GetConsoleTitleW: (buffer: unknown, size: number) => number
  ReadConsoleOutputCharacterW: (handle: unknown, buffer: unknown, length: number, coord: number, read: unknown) => number
  WriteConsoleInputW: (handle: unknown, records: unknown, length: number, written: unknown) => number
  OpenProcess: (access: number, inherit: number, pid: number) => unknown
  GetExitCodeProcess: (handle: unknown, code: unknown) => number
}

interface User32Bindings {
  MapVirtualKeyW: (code: number, mapType: number) => number
  VkKeyScanW: (char: number) => number
}

interface KoffiTypes {
  COORD: import('koffi').IKoffiCType
  SMALL_RECT: import('koffi').IKoffiCType
  CONSOLE_SCREEN_BUFFER_INFO: import('koffi').IKoffiCType
  INPUT_RECORD: import('koffi').IKoffiCType
}

export interface LoadedNative {
  available: true
  koffiLoaded: true
  targetCapability: (pid: number) => NativeTargetCapabilityResult
  readTitle: (pid: number) => NativeTitleResult
  readTail: (pid: number, lines: number, maxChars: number) => NativeReadResult
  inject: (pid: number, text: string, appendEnter: boolean, charDelayMs: number) => NativeInjectResult
}

export interface UnavailableNative {
  available: false
  koffiLoaded: boolean
  reason: string
}

export type NativeBridge = LoadedNative | UnavailableNative

let cached: NativeBridge | null = null

// Lazy-load koffi and bind the Win32 calls. Never throws: returns UnavailableNative on any failure.
export function loadConsoleNative(): NativeBridge {
  if (cached) return cached
  if (process.platform !== 'win32') {
    cached = { available: false, koffiLoaded: false, reason: 'E_PLATFORM:console attach is Windows-only' }
    return cached
  }
  let koffi: typeof import('koffi')
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    koffi = require('koffi') as typeof import('koffi')
  } catch (error) {
    cached = {
      available: false,
      koffiLoaded: false,
      reason: `E_KOFFI_LOAD:${error instanceof Error ? error.message : String(error)}`
    }
    return cached
  }

  try {
    const kernel32 = koffi.load('kernel32.dll')
    const user32 = koffi.load('user32.dll')

    const types = defineTypes(koffi)
    const k32 = bindKernel32(koffi, kernel32, types)
    const u32 = bindUser32(koffi, user32)

    const resolver: KeyCodeResolver = {
      vkKeyScan: (charCode: number) => {
        const result = u32.VkKeyScanW(charCode)
        // VkKeyScanW returns a signed short; -1 means no key. koffi returns it as an int16.
        return result === 0xffff ? -1 : (result << 16) >> 16
      },
      mapVirtualKey: (vk: number, mapType: number) => u32.MapVirtualKeyW(vk, mapType)
    }

    cached = {
      available: true,
      koffiLoaded: true,
      targetCapability: pid => probeTargetCapability(koffi, k32, pid),
      readTitle: pid => readTitle(koffi, k32, pid),
      readTail: (pid, lines, maxChars) => readTail(koffi, k32, pid, lines, maxChars),
      inject: (pid, text, appendEnter, charDelayMs) => injectText(koffi, k32, resolver, pid, text, appendEnter, charDelayMs)
    }
    return cached
  } catch (error) {
    cached = {
      available: false,
      koffiLoaded: true,
      reason: `E_BIND:${error instanceof Error ? error.message : String(error)}`
    }
    return cached
  }
}

function defineTypes(koffi: typeof import('koffi')): KoffiTypes {
  const COORD = koffi.struct('COORD', { X: 'int16', Y: 'int16' })
  const SMALL_RECT = koffi.struct('SMALL_RECT', { Left: 'int16', Top: 'int16', Right: 'int16', Bottom: 'int16' })
  const CONSOLE_SCREEN_BUFFER_INFO = koffi.struct('CONSOLE_SCREEN_BUFFER_INFO', {
    dwSize: COORD,
    dwCursorPosition: COORD,
    wAttributes: 'uint16',
    srWindow: SMALL_RECT,
    dwMaximumWindowSize: COORD
  })
  // KEY_EVENT_RECORD packed inside INPUT_RECORD. We only emit key events.
  const KEY_EVENT_RECORD = koffi.struct('KEY_EVENT_RECORD', {
    bKeyDown: 'int32',
    wRepeatCount: 'uint16',
    wVirtualKeyCode: 'uint16',
    wVirtualScanCode: 'uint16',
    UnicodeChar: 'uint16',
    dwControlKeyState: 'uint32'
  })
  const INPUT_RECORD = koffi.struct('INPUT_RECORD', {
    EventType: 'uint16',
    // Union padded to the largest member; KEY_EVENT_RECORD is largest of the ones we use.
    Event: KEY_EVENT_RECORD
  })
  return { COORD, SMALL_RECT, CONSOLE_SCREEN_BUFFER_INFO, INPUT_RECORD }
}

function bindKernel32(koffi: typeof import('koffi'), lib: ReturnType<typeof import('koffi').load>, types: KoffiTypes): Kernel32Bindings {
  return {
    AttachConsole: lib.func('__stdcall', 'AttachConsole', 'int32', ['uint32']),
    FreeConsole: lib.func('__stdcall', 'FreeConsole', 'int32', []),
    CreateFileW: lib.func('__stdcall', 'CreateFileW', 'void*', ['str16', 'uint32', 'uint32', 'void*', 'uint32', 'uint32', 'void*']),
    CloseHandle: lib.func('__stdcall', 'CloseHandle', 'int32', ['void*']),
    GetConsoleScreenBufferInfo: lib.func('__stdcall', 'GetConsoleScreenBufferInfo', 'int32', ['void*', koffi.out(koffi.pointer(types.CONSOLE_SCREEN_BUFFER_INFO))]),
    GetConsoleTitleW: lib.func('__stdcall', 'GetConsoleTitleW', 'uint32', [koffi.out('uint16*'), 'uint32']),
    ReadConsoleOutputCharacterW: lib.func('__stdcall', 'ReadConsoleOutputCharacterW', 'int32', ['void*', koffi.out('uint16*'), 'uint32', 'uint32', koffi.out('uint32*')]),
    WriteConsoleInputW: lib.func('__stdcall', 'WriteConsoleInputW', 'int32', ['void*', koffi.pointer(types.INPUT_RECORD), 'uint32', koffi.out('uint32*')]),
    OpenProcess: lib.func('__stdcall', 'OpenProcess', 'void*', ['uint32', 'int32', 'uint32']),
    GetExitCodeProcess: lib.func('__stdcall', 'GetExitCodeProcess', 'int32', ['void*', koffi.out('uint32*')])
  }
}

function bindUser32(_koffi: typeof import('koffi'), lib: ReturnType<typeof import('koffi').load>): User32Bindings {
  return {
    MapVirtualKeyW: lib.func('__stdcall', 'MapVirtualKeyW', 'uint32', ['uint32', 'uint32']),
    VkKeyScanW: lib.func('__stdcall', 'VkKeyScanW', 'int16', ['uint16'])
  }
}

function packCoord(x: number, y: number): number {
  // COORD passed by value to ReadConsoleOutputCharacterW is a packed DWORD (Y high, X low).
  return ((y & 0xffff) << 16) | (x & 0xffff)
}

function isTargetAlive(k32: Kernel32Bindings, pid: number): boolean {
  const handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
  if (!handle) return false
  try {
    const code = [0]
    const ok = k32.GetExitCodeProcess(handle, code)
    if (!ok) return false
    return code[0] === STILL_ACTIVE
  } finally {
    k32.CloseHandle(handle)
  }
}

function probeTargetCapability(
  koffi: typeof import('koffi'),
  k32: Kernel32Bindings,
  pid: number
): NativeTargetCapabilityResult {
  if (!isTargetAlive(k32, pid)) {
    return { mode: 'unavailable', readable: false, writable: false, reason: 'E_TARGET_DEAD' }
  }

  k32.FreeConsole()
  if (!k32.AttachConsole(pid)) {
    return { mode: 'unavailable', readable: false, writable: false, reason: 'E_ATTACH_FAILED' }
  }

  let outputHandle: unknown = null
  let inputHandle: unknown = null
  let readable = false
  let writable = false
  try {
    // Readability and writability are intentionally checked independently. A working CONOUT$ read
    // must never be treated as proof that CONIN$ accepts input.
    outputHandle = k32.CreateFileW(
      'CONOUT$',
      GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE,
      null,
      OPEN_EXISTING,
      0,
      null
    )
    readable = !isInvalidHandle(koffi, outputHandle)
    if (!readable) {
      return { mode: 'unavailable', readable: false, writable: false, reason: 'E_CONOUT_OPEN' }
    }

    inputHandle = k32.CreateFileW(
      'CONIN$',
      GENERIC_READ | GENERIC_WRITE,
      FILE_SHARE_READ | FILE_SHARE_WRITE,
      null,
      OPEN_EXISTING,
      0,
      null
    )
    writable = !isInvalidHandle(koffi, inputHandle)
    if (!writable) {
      return { mode: 'console-bridge-ro', readable: true, writable: false, reason: 'E_CONIN_OPEN' }
    }

    return { mode: 'console-bridge-rw', readable: true, writable: true }
  } catch (error) {
    return {
      mode: readable ? 'console-bridge-ro' : 'unavailable',
      readable,
      writable: false,
      reason: `E_CAPABILITY:${error instanceof Error ? error.message : String(error)}`
    }
  } finally {
    if (writable) k32.CloseHandle(inputHandle)
    if (readable) k32.CloseHandle(outputHandle)
    k32.FreeConsole()
  }
}

export interface TargetCapabilityFixture {
  alive: boolean
  attachable: boolean
  conoutReadable: boolean
  coninWritable: boolean
}

// Test seam around the real capability decision path. The fixture only replaces Win32 handle
// creation; classification and cleanup execute the same code used by the utility process.
export function probeTargetCapabilityFromFixtureForTests(
  fixture: TargetCapabilityFixture
): NativeTargetCapabilityResult {
  const koffi = { address: () => 1n } as unknown as typeof import('koffi')
  const handleToken = { __fixtureHandle: true }
  const k32: Kernel32Bindings = {
    AttachConsole: () => fixture.attachable ? 1 : 0,
    FreeConsole: () => 1,
    CreateFileW: name => {
      if (name === 'CONOUT$') return fixture.conoutReadable ? handleToken : null
      if (name === 'CONIN$') return fixture.coninWritable ? handleToken : null
      return null
    },
    CloseHandle: () => 1,
    GetConsoleScreenBufferInfo: () => 0,
    GetConsoleTitleW: () => 0,
    ReadConsoleOutputCharacterW: () => 0,
    WriteConsoleInputW: () => 0,
    OpenProcess: () => fixture.alive ? handleToken : null,
    GetExitCodeProcess: (_handle: unknown, code: unknown) => {
      ;(code as number[])[0] = fixture.alive ? STILL_ACTIVE : 0
      return 1
    }
  }
  return probeTargetCapability(koffi, k32, 4321)
}

// Read a suffix of the active output, including scrollback above the viewport (U2).
export function computeBufferRowRange(
  bufferHeight: number, lines: number, activeEnd: number
): { startRow: number; endRow: number } {
  const height = Math.max(0, Math.floor(bufferHeight))
  const endRow = Math.min(height - 1, Math.max(0, Math.floor(activeEnd)))
  const want = Math.max(0, Math.floor(lines))
  return { startRow: Math.max(0, endRow + 1 - want), endRow }
}

function readTitle(
  _koffi: typeof import('koffi'),
  k32: Kernel32Bindings,
  pid: number
): NativeTitleResult {
  if (!isTargetAlive(k32, pid)) {
    return { ok: false, attached: false, error: 'E_TARGET_DEAD' }
  }
  k32.FreeConsole()
  if (!k32.AttachConsole(pid)) {
    return { ok: false, attached: false, error: 'E_ATTACH_FAILED' }
  }
  try {
    const titleBuffer = new Uint16Array(1024)
    const titleLength = k32.GetConsoleTitleW(titleBuffer, titleBuffer.length)
    const title = titleLength > 0
      ? String.fromCharCode(...titleBuffer.subarray(0, Math.min(titleLength, titleBuffer.length)))
      : undefined
    return title
      ? { ok: true, attached: true, title }
      : { ok: false, attached: true, error: 'E_TITLE_EMPTY' }
  } catch (error) {
    return { ok: false, attached: true, error: error instanceof Error ? error.message : String(error) }
  } finally {
    k32.FreeConsole()
  }
}

function readTail(
  koffi: typeof import('koffi'),
  k32: Kernel32Bindings,
  pid: number,
  lines: number,
  maxChars: number
): NativeReadResult {
  if (!isTargetAlive(k32, pid)) {
    return { ok: false, attached: false, error: 'E_TARGET_DEAD' }
  }
  k32.FreeConsole()
  if (!k32.AttachConsole(pid)) {
    return { ok: false, attached: false, error: 'E_ATTACH_FAILED' }
  }
  let handle: unknown = null
  try {
    const titleBuffer = new Uint16Array(1024)
    const titleLength = k32.GetConsoleTitleW(titleBuffer, titleBuffer.length)
    const title = titleLength > 0
      ? String.fromCharCode(...titleBuffer.subarray(0, Math.min(titleLength, titleBuffer.length)))
      : undefined
    handle = k32.CreateFileW('CONOUT$', GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, null, OPEN_EXISTING, 0, null)
    if (isInvalidHandle(koffi, handle)) {
      return { ok: false, attached: true, error: 'E_CONOUT_OPEN' }
    }
    const info: Record<string, unknown> = {}
    if (!k32.GetConsoleScreenBufferInfo(handle, info)) {
      return { ok: false, attached: true, error: 'E_SCREEN_BUFFER_INFO' }
    }
    const size = info.dwSize as { X: number; Y: number }
    const cursor = info.dwCursorPosition as { Y: number }
    const viewport = info.srWindow as { Top: number; Bottom: number }
    const width = size.X
    // Allocated scrollback can extend thousands of empty rows beyond the running TUI.
    const activeEnd = cursor.Y >= viewport.Top && cursor.Y <= viewport.Bottom ? viewport.Bottom : cursor.Y
    const { startRow, endRow } = computeBufferRowRange(size.Y, lines, activeEnd)
    const collected: string[] = []
    for (let y = startRow; y <= endRow; y += 1) {
      const buffer = new Uint16Array(width)
      const read = [0]
      const ok = k32.ReadConsoleOutputCharacterW(handle, buffer, width, packCoord(0, y), read)
      if (!ok) break
      const count = read[0]
      let row = ''
      for (let i = 0; i < count; i += 1) row += String.fromCharCode(buffer[i])
      collected.push(row.replace(/\s+$/, ''))
    }
    let text = collected.join('\n').replace(/\n+$/, '')
    if (lines < collected.length) {
      text = collected.slice(collected.length - lines).join('\n')
    }
    if (text.length > maxChars) text = text.slice(text.length - maxChars)
    return { ok: true, attached: true, text, title, lineCount: collected.length }
  } catch (error) {
    return { ok: false, attached: true, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (handle) k32.CloseHandle(handle)
    k32.FreeConsole()
  }
}

// source: U2 test seam — run the REAL readTail row-collection loop against a koffi-boundary fixture.
// The koffi/k32 layer is replaced by a buffer-shaped fixture (a real 2D character grid + struct shape),
// NOT a behavior stub: GetConsoleScreenBufferInfo fills the size, cursor and viewport,
// and ReadConsoleOutputCharacterW copies real characters out of the fixture grid for the requested row.
export interface ConsoleBufferFixture {
  // full screen-buffer grid, one string per row; index 0 is the top of the buffer.
  rows: readonly string[]
  width: number
  // The viewport anchors the active end only while it contains the cursor.
  srWindowTop: number
  srWindowBottom: number
  cursorY?: number
  title?: string
}

export function readTitleFromFixtureForTests(input: {
  alive: boolean
  attachable: boolean
  title?: string
}): NativeTitleResult {
  const handleToken = { __fixtureHandle: true }
  const k32: Kernel32Bindings = {
    AttachConsole: () => input.attachable ? 1 : 0,
    FreeConsole: () => 1,
    CreateFileW: () => { throw new Error('title-only lookup must not open CONOUT$') },
    CloseHandle: () => 1,
    GetConsoleScreenBufferInfo: () => { throw new Error('title-only lookup must not inspect the screen buffer') },
    GetConsoleTitleW: (buffer: unknown, size: number) => {
      const title = input.title ?? ''
      const out = buffer as Uint16Array
      const count = Math.min(size, title.length)
      for (let i = 0; i < count; i += 1) out[i] = title.charCodeAt(i)
      return count
    },
    ReadConsoleOutputCharacterW: () => { throw new Error('title-only lookup must not read terminal text') },
    WriteConsoleInputW: () => 0,
    OpenProcess: () => input.alive ? handleToken : null,
    GetExitCodeProcess: (_handle: unknown, code: unknown) => {
      ;(code as number[])[0] = input.alive ? STILL_ACTIVE : 0
      return 1
    }
  }
  return readTitle({} as typeof import('koffi'), k32, 4321)
}

export function readTailFromBufferFixtureForTests(
  fixture: ConsoleBufferFixture,
  lines: number,
  maxChars: number
): NativeReadResult {
  const koffi = { address: () => 1n } as unknown as typeof import('koffi')
  const handleToken = { __fixtureHandle: true }
  const k32: Kernel32Bindings = {
    AttachConsole: () => 1,
    FreeConsole: () => 1,
    CreateFileW: () => handleToken,
    CloseHandle: () => 1,
    GetConsoleScreenBufferInfo: (_handle: unknown, info: unknown) => {
      const target = info as Record<string, unknown>
      target.dwSize = { X: fixture.width, Y: fixture.rows.length }
      target.dwCursorPosition = { X: 0, Y: fixture.cursorY ?? fixture.srWindowBottom }
      target.srWindow = { Top: fixture.srWindowTop, Bottom: fixture.srWindowBottom }
      return 1
    },
    GetConsoleTitleW: (buffer: unknown, size: number) => {
      const title = fixture.title ?? ''
      const out = buffer as Uint16Array
      const count = Math.min(size, title.length)
      for (let i = 0; i < count; i += 1) out[i] = title.charCodeAt(i)
      return count
    },
    ReadConsoleOutputCharacterW: (_handle: unknown, buffer: unknown, length: number, coord: number, read: unknown) => {
      const y = (coord >>> 16) & 0xffff
      const row = fixture.rows[y] ?? ''
      const out = buffer as Uint16Array
      const count = Math.min(length, row.length)
      for (let i = 0; i < count; i += 1) out[i] = row.charCodeAt(i)
      ;(read as number[])[0] = count
      return 1
    },
    WriteConsoleInputW: () => 0,
    OpenProcess: () => handleToken,
    GetExitCodeProcess: (_handle: unknown, code: unknown) => { (code as number[])[0] = STILL_ACTIVE; return 1 }
  }
  return readTail(koffi, k32, 4321, lines, maxChars)
}

const sleepSignal = new Int32Array(new SharedArrayBuffer(4))

function sleepBlocking(ms: number): void {
  if (ms <= 0) return
  Atomics.wait(sleepSignal, 0, 0, ms)
}

function injectText(
  koffi: typeof import('koffi'),
  k32: Kernel32Bindings,
  resolver: KeyCodeResolver,
  pid: number,
  text: string,
  appendEnter: boolean,
  charDelayMs: number
): NativeInjectResult {
  if (typeof text !== 'string') return { ok: false, error: 'E_INVALID_INPUT', errorKind: 'invalid_input' }
  if (!isTargetAlive(k32, pid)) return { ok: false, error: 'E_TARGET_DEAD', errorKind: 'target_dead' }
  k32.FreeConsole()
  if (!k32.AttachConsole(pid)) return { ok: false, error: 'E_ATTACH_FAILED', errorKind: 'attach_failed' }
  let handle: unknown = null
  try {
    handle = k32.CreateFileW('CONIN$', GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, null, OPEN_EXISTING, 0, null)
    if (isInvalidHandle(koffi, handle)) {
      return { ok: false, error: 'E_CONIN_OPEN', errorKind: 'write_failed' }
    }
    // Build records per char (down+up); CJK uses the UnicodeChar path (research/04 §3).
    const charRecords = buildTextKeyRecords(text, false, resolver)
    let written = 0
    // Write one char's down+up pair at a time, sleeping between chars so the target's
    // ReadConsoleInputW can drain the queue.
    for (let i = 0; i < charRecords.length; i += 2) {
      const pair = charRecords.slice(i, i + 2)
      const ok = writeRecords(k32, handle, pair)
      if (!ok) return { ok: false, charsWritten: written, error: 'E_WRITE_FAILED', errorKind: 'write_failed' }
      written += 1
      sleepBlocking(charDelayMs)
    }
    if (appendEnter) {
      const enter = buildTextKeyRecords('', true, resolver)
      writeRecords(k32, handle, enter)
    }
    return { ok: true, charsWritten: text.length }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), errorKind: 'write_failed' }
  } finally {
    if (handle) k32.CloseHandle(handle)
    k32.FreeConsole()
  }
}

const KEY_EVENT = 0x0001

function writeRecords(k32: Kernel32Bindings, handle: unknown, records: KeyRecordSpec[]): boolean {
  if (records.length === 0) return true
  const array = records.map(record => ({
    EventType: KEY_EVENT,
    Event: {
      bKeyDown: record.keyDown ? 1 : 0,
      wRepeatCount: 1,
      wVirtualKeyCode: record.vk,
      wVirtualScanCode: record.scan,
      UnicodeChar: record.unicodeChar,
      dwControlKeyState: 0
    }
  }))
  const written = [0]
  return Boolean(k32.WriteConsoleInputW(handle, array, array.length, written))
}

// Exposed for tests: reset the memoized native bridge so different load outcomes can be exercised.
export function resetConsoleNativeCacheForTests(): void {
  cached = null
}
