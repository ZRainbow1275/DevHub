import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { WindowInfo, type ServiceResult, type WindowLayout } from '@shared/types-extended'
import type { Win32WindowEnumeratorLike } from './integrations/Win32WindowEnumerator'

const storeData: Record<string, unknown> = { layouts: [], groups: [], layoutSnapshots: [], restorePoints: [] }

const fsPromisesMock = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
  unlink: vi.fn(async () => undefined)
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  ...fsPromisesMock
}))

vi.mock('electron-store', () => ({
  default: class StoreMock {
    get(key: string, defaultValue: unknown) {
      return storeData[key] ?? defaultValue
    }

    set(key: string, value: unknown) {
      storeData[key] = value
    }
  }
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => 'C:/Users/HP/AppData/Roaming/DevHubTest')
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [])
  },
  clipboard: {
    readText: vi.fn(() => ''),
    writeText: vi.fn()
  },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({
      id: 1,
      label: 'Primary',
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
      workAreaSize: { width: 1200, height: 800 },
      workArea: { x: 0, y: 0, width: 1200, height: 800 },
      scaleFactor: 1
    })),
    getAllDisplays: vi.fn(() => [{
      id: 1,
      label: 'Primary',
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
      workArea: { x: 0, y: 0, width: 1200, height: 800 },
      workAreaSize: { width: 1200, height: 800 },
      scaleFactor: 1
    }])
  },
  shell: {
    openPath: vi.fn(async () => '')
  }
}))

import { BrowserWindow, clipboard, screen } from 'electron'
import { WindowManager } from './WindowManager'

function createDisabledWin32Enumerator(): Win32WindowEnumeratorLike {
  return {
    enumerateVisibleWindows: vi.fn(async () => ({
      success: false,
      data: [],
      error: 'WIN32_NATIVE_UNSUPPORTED_PLATFORM'
    })),
    getWindowLeasePropertyName: () => 'DevHub.WindowLease.test'
  }
}

function createWindow(overrides: Partial<WindowInfo> = {}): WindowInfo {
  return {
    hwnd: 1001,
    title: 'Claude Code - D:/repo/devhub',
    processName: 'node',
    pid: 4321,
    className: 'ConsoleWindowClass',
    rect: { x: 10, y: 20, width: 800, height: 600 },
    isVisible: true,
    isMinimized: false,
    isSystemWindow: false,
    ...overrides
  }
}

function createManager(): WindowManager {
  return new WindowManager({ execute: vi.fn() } as never, createDisabledWin32Enumerator())
}

describe('WindowManager group persistence', () => {
  beforeEach(() => {
    storeData.layouts = []
    storeData.groups = []
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([])
    vi.mocked(clipboard.readText).mockReturnValue('')
    vi.mocked(clipboard.writeText).mockClear()
    fsPromisesMock.mkdir.mockClear()
    fsPromisesMock.writeFile.mockClear()
    fsPromisesMock.unlink.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('persists fingerprints and resolves a restarted window to its new hwnd', () => {
    const firstManager = createManager()
    const originalWindow = createWindow({ hwnd: 101, pid: 9001 })
    ;(firstManager as unknown as { windows: Map<number, WindowInfo> }).windows.set(originalWindow.hwnd, originalWindow)

    const group = firstManager.createGroup('AI 工作', [originalWindow.hwnd])
    expect(group.memberFingerprints).toHaveLength(1)
    ;(firstManager as unknown as { saveToDisk: () => void }).saveToDisk()

    const secondManager = createManager()
    const restartedWindow = createWindow({ hwnd: 202, pid: 9102 })
    ;(secondManager as unknown as { windows: Map<number, WindowInfo> }).windows.set(restartedWindow.hwnd, restartedWindow)

    const restoredGroups = secondManager.getGroups()

    expect(restoredGroups).toHaveLength(1)
    expect(restoredGroups[0]).toMatchObject({ name: 'AI 工作' })
    expect(restoredGroups[0].windows.map(windowInfo => windowInfo.hwnd)).toEqual([202])
    expect(restoredGroups[0].resolutionReport?.matched[0]).toMatchObject({ hwnd: 202 })
    expect(restoredGroups[0].resolutionReport?.unmatched).toEqual([])
  })

  it('routes group actions through resolved hwnds instead of stale persisted hwnds', async () => {
    const manager = createManager()
    const originalWindow = createWindow({ hwnd: 101, pid: 9001 })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(originalWindow.hwnd, originalWindow)
    const group = manager.createGroup('后端组', [originalWindow.hwnd])
    ;(manager as unknown as { saveToDisk: () => void }).saveToDisk()

    const restartedManager = createManager()
    const restartedWindow = createWindow({ hwnd: 303, pid: 9103 })
    ;(restartedManager as unknown as { windows: Map<number, WindowInfo> }).windows.set(restartedWindow.hwnd, restartedWindow)
    const restoreWindow = vi.spyOn(restartedManager, 'restoreWindow').mockResolvedValue({ success: true })

    const result = await restartedManager.restoreGroup(group.id)

    expect(result.success).toBe(true)
    expect(restoreWindow).toHaveBeenCalledWith(303)
    expect(restoreWindow).not.toHaveBeenCalledWith(101)
  })

  it('renames groups and rejects duplicate names without mutating the existing group', () => {
    const manager = createManager()
    const firstWindow = createWindow({ hwnd: 111, title: 'Codex - frontend' })
    const secondWindow = createWindow({ hwnd: 222, title: 'Codex - backend' })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(firstWindow.hwnd, firstWindow)
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(secondWindow.hwnd, secondWindow)
    const first = manager.createGroup('前端组', [firstWindow.hwnd])
    manager.createGroup('后端组', [secondWindow.hwnd])

    expect(manager.renameGroup(first.id, '客户端组')).toEqual({ success: true })
    expect(manager.getGroups().find(group => group.id === first.id)?.name).toBe('客户端组')

    const duplicate = manager.renameGroup(first.id, '后端组')

    expect(duplicate.success).toBe(false)
    expect(duplicate.error).toBe('GROUP_NAME_DUPLICATE')
    expect(manager.getGroups().find(group => group.id === first.id)?.name).toBe('客户端组')
  })
  it('uses SetWindowPos for physical window moves', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never)

    const result = await manager.moveWindow(404, 10, 20, 640, 480)

    expect(result.success).toBe(true)
    expect(execute).toHaveBeenCalledTimes(1)
    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('SetWindowPos')
    expect(script).toContain('WIN32_SETPOS_FAILED')
    expect(script).toContain('public delegate bool EnumChildProc')
    expect(script).not.toContain('private delegate bool EnumChildProc')
    expect(options.label).toBe('window-manager:set-window-pos')
  })

  it('revalidates the exact owner generation inside the shared helper before a mutating action', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())
    const exactTarget = {
      hwnd: 404,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7
    }

    await expect(manager.moveWindow(404, 10, 20, 640, 480, exactTarget)).resolves.toEqual({ success: true })

    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('$exactTarget=[IntPtr]404')
    expect(script).toContain('[WindowHelper]::IsWindow($exactTarget)')
    expect(script).toContain('GetWindowThreadProcessId($exactTarget')
    expect(script).toContain('$actualPid -ne 25560')
    expect(script).toContain('$actualStartedAt -ne [Int64]1700000000000')
    expect(script).toContain("[WindowHelper]::GetProp($exactTarget")
    expect(script).toContain('-ne [Int64]7')
    expect(script.lastIndexOf('$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($exactTarget'))
      .toBeLessThan(script.indexOf('[WindowHelper]::SetWindowPos'))
    expect(options.label).toBe('window-manager:set-window-pos')
  })

  it('revalidates the exact lease between compound move and opacity mutations', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())
    const exactTarget = {
      hwnd: 404,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7
    }

    await manager.moveWindow(404, 10, 20, 640, 480, exactTarget)
    await manager.setWindowOpacity(404, 75, exactTarget)

    const moveScript = execute.mock.calls[0]?.[0] as string
    const restoreIndex = moveScript.indexOf('[WindowHelper]::ShowWindow')
    const finalMoveLeaseIndex = moveScript.lastIndexOf('[WindowHelper]::GetProp($exactTarget')
    const moveIndex = moveScript.indexOf('[WindowHelper]::SetWindowPos')
    expect(restoreIndex).toBeGreaterThan(-1)
    expect(restoreIndex).toBeLessThan(finalMoveLeaseIndex)
    expect(finalMoveLeaseIndex).toBeLessThan(moveIndex)

    const opacityScript = execute.mock.calls[1]?.[0] as string
    const prepareOpacityIndex = opacityScript.indexOf('[WindowHelper]::SetWindowLong')
    const finalOpacityLeaseIndex = opacityScript.lastIndexOf('[WindowHelper]::GetProp($exactTarget')
    const applyOpacityIndex = opacityScript.indexOf('[WindowHelper]::SetLayeredWindowAttributes')
    expect(opacityScript).not.toContain('[WindowHelper]::SetOpacity(')
    expect(prepareOpacityIndex).toBeGreaterThan(-1)
    expect(prepareOpacityIndex).toBeLessThan(finalOpacityLeaseIndex)
    expect(finalOpacityLeaseIndex).toBeLessThan(applyOpacityIndex)
  })

  it('fails closed instead of using global SendInput when no exact edit child exists', async () => {
    const execute = vi.fn().mockRejectedValueOnce(new Error('WINDOW_SEND_TEXT_NO_EDIT_CHILD'))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.sendTextToWindow(777, "hello 中文 it's")

    expect(result).toEqual({
      success: false,
      error: expect.stringContaining('WINDOW_SEND_TEXT_NO_EDIT_CHILD')
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0][0]).toContain('[EditTextInjectionHelper]::SendText([IntPtr]777,')
    expect(execute.mock.calls[0][0]).toContain('public class EditTextInjectionHelper')
    expect(execute.mock.calls[0][0]).toContain('WM_GETTEXT')
    expect(execute.mock.calls[0][0]).toContain('WM_GETTEXTLENGTH')
    expect(execute.mock.calls[0][0]).not.toContain('GetWindowTextLength')
    expect(execute.mock.calls[0][1].label).toBe('window-manager:send-text-to-window-wm-char')
    expect(execute.mock.calls[0][0]).not.toContain('TextInputHelper')
    expect(execute.mock.calls[0][0]).not.toContain('SendUnicode')
  })

  it('revalidates an exact process generation immediately before native text mutation', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const actionGuard = vi.fn(() => true)
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())
    const exactTarget = {
      hwnd: 777,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      expectedTitle: 'Exact target',
      expectedClassName: 'ConsoleWindowClass'
    }

    await expect(manager.sendTextToWindow(
      777,
      'exact text',
      25_560,
      actionGuard,
      1_700_000_000_000,
      exactTarget
    )).resolves.toEqual({ success: true, data: { characters: 10, mode: 'wm-char' } })

    expect(actionGuard).toHaveBeenCalled()
    const [script] = execute.mock.calls[0]
    expect(script.match(/\$actualStartedAt -ne \[Int64\]1700000000000/g)).toHaveLength(3)
    expect(script.lastIndexOf('$actualStartedAt -ne [Int64]1700000000000'))
      .toBeLessThan(script.indexOf('[EditTextInjectionHelper]::SendText'))
    expect(script.lastIndexOf('$actualStartedAt -ne [Int64]1700000000000'))
      .toBeGreaterThan(script.indexOf('Start-Sleep -Milliseconds 120'))
    expect(script).toContain('IsChild(owner, target)')
    expect(script).toContain('GetWindowThreadProcessId(target')
    expect(script).toContain('actualStartedAt != expectedStartedAt')
    const helperStart = script.indexOf('private static void EnsureOwnedTarget')
    const helperEnd = script.indexOf('private static bool WaitForTextSuffix')
    const ensureOwnedTarget = script.slice(helperStart, helperEnd)
    expect(ensureOwnedTarget.lastIndexOf('GetProp(owner, leasePropertyName)'))
      .toBeGreaterThan(ensureOwnedTarget.indexOf('actualStartedAt != expectedStartedAt'))
    expect(ensureOwnedTarget.lastIndexOf('GetWindowThreadProcessId(owner'))
      .toBeGreaterThan(ensureOwnedTarget.indexOf('actualStartedAt != expectedStartedAt'))
  })

  it('sends text directly to an edit child with WM_CHAR when available', async () => {
    const execute = vi.fn().mockResolvedValueOnce('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.sendTextToWindow(778, 'fallback')

    expect(result).toEqual({ success: true, data: { characters: 8, mode: 'wm-char' } })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0][0]).toContain('[EditTextInjectionHelper]::SendText([IntPtr]778,')
    expect(execute.mock.calls[0][0]).toContain('public class EditTextInjectionHelper')
    expect(execute.mock.calls[0][1].label).toBe('window-manager:send-text-to-window-wm-char')
  })

  it('normalizes LF and CRLF before verifying a mutated edit control', async () => {
    const execute = vi.fn().mockResolvedValueOnce('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    await expect(manager.sendTextToWindow(778, 'line one\nline two')).resolves.toMatchObject({ success: true })

    const [script] = execute.mock.calls[0]
    expect(script).toContain('NormalizeLineEndings(ReadWindowText(target))')
    expect(script).toContain('NormalizeLineEndings(text)')
  })

  it('keeps native text payloads out of PowerShell argv and returned errors', async () => {
    const marker = 'DEVHUB_SECRET_TEXT_MARKER'
    const execute = vi.fn().mockRejectedValueOnce(new Error(`Command failed with ${marker}`))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.sendTextToWindow(778, marker)
    const [script, options] = execute.mock.calls[0]

    expect(script).not.toContain(marker)
    expect(options.input).toBe(marker)
    expect(result).toEqual({ success: false, error: 'E_WINDOW_TEXT_INJECTION_FAILED' })
  })

  it('does not mutate the system clipboard while falling back to native text injection', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.sendTextToWindow(780, 'preserve rich clipboard')

    expect(result).toEqual({ success: true, data: { characters: 23, mode: 'wm-char' } })
    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(clipboard.writeText).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0][1].label).toBe('window-manager:send-text-to-window-wm-char')
  })

  it('injects text into an owned Electron BrowserWindow through the DOM and verifies the value', async () => {
    const execute = vi.fn()
    const nativeHandle = Buffer.alloc(8)
    nativeHandle.writeBigUInt64LE(BigInt(779), 0)
    const executeJavaScript = vi.fn().mockResolvedValue(true)
    const browserWindow = {
      isDestroyed: vi.fn(() => false),
      getNativeWindowHandle: vi.fn(() => nativeHandle),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: {
        focus: vi.fn(),
        executeJavaScript
      }
    } as unknown as ReturnType<typeof BrowserWindow.getAllWindows>[number]
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValueOnce([browserWindow])
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.sendTextToWindow(779, 'electron dom')

    expect(result).toEqual({ success: true, data: { characters: 12, mode: 'electron-dom' } })
    expect(execute).not.toHaveBeenCalled()
    expect(browserWindow.show).toHaveBeenCalled()
    expect(browserWindow.focus).toHaveBeenCalled()
    expect(browserWindow.webContents.focus).toHaveBeenCalled()
    const script = executeJavaScript.mock.calls[0]?.[0] as string
    expect(script).toContain('electron dom')
    expect(script).toContain("Object.getOwnPropertyDescriptor(prototype, 'value')?.set")
    expect(script).toContain('requestAnimationFrame')
  })

  it('focuses multiple HWNDs through one PowerShell helper invocation', async () => {
    const execute = vi.fn().mockResolvedValue(['701|ok', '702|failed|blocked'].join('\n'))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.focusWindows([701, 702], 25)

    expect(result).toEqual([
      { hwnd: 701, result: { success: true } },
      { hwnd: 702, result: { success: false, error: 'blocked' } }
    ])
    expect(execute).toHaveBeenCalledTimes(1)
    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('$hwnds = @(701,702)')
    expect(script).toContain('[WindowHelper]::Focus([IntPtr]$hwnd)')
    expect(script).toContain('Start-Sleep -Milliseconds 25')
    expect(options.label).toBe('window-manager:focus-windows')
  })

  it('verifies a live HWND and the final foreground window before reporting focus success', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    expect(await manager.focusWindow(703)).toEqual({ success: true })

    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('WINDOW_FOCUS_WINDOW_NOT_FOUND')
    expect(script).toContain('ShowWindowAsync')
    expect(script).toContain('IsWindowVisible')
    expect(script).toContain('WINDOW_FOCUS_SHOW_FAILED')
    expect(script).toContain('WINDOW_FOCUS_VERIFY_FAILED')
    expect(script).toContain('uint callerThread = GetCurrentThreadId()')
    expect(script).toContain('AttachThreadInput(callerThread, fgThread, true)')
    expect(script).toContain('for(int i=0;i<10 && (GetForegroundWindow()!=h || !IsWindowVisible(h));i++)')
    expect(script).toContain('GetForegroundWindow() != h')
    expect(options.label).toBe('window-manager:focus-window')
  })

  it('uses the existing native user32 bridge before spawning PowerShell', async () => {
    const execute = vi.fn()
    const nativeFocus = vi.fn(async () => ({ success: true }))
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow: nativeFocus
    })

    expect(await manager.focusWindow(704)).toEqual({ success: true })
    expect(nativeFocus).toHaveBeenCalledWith(704)
    expect(execute).not.toHaveBeenCalled()
  })

  it('fails closed when an explicit HWND no longer belongs to the expected process', async () => {
    const execute = vi.fn()
    const nativeFocus = vi.fn(async () => ({ success: false, error: 'WINDOW_IDENTITY_MISMATCH' }))
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow: nativeFocus
    })

    expect(await manager.focusWindow(704, 25_560)).toEqual({
      success: false,
      error: 'WINDOW_IDENTITY_MISMATCH'
    })
    expect(nativeFocus).toHaveBeenCalledWith(704, 25_560)
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not enter an unbound PowerShell fallback after an exact native focus failure', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const nativeFocus = vi.fn(async () => ({ success: false, error: 'WINDOW_FOCUS_VERIFY_FAILED' }))
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow: nativeFocus
    })

    await expect(manager.focusWindow(704, 25_560, undefined, {
      hwnd: 704,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      expectedTitle: 'Exact target',
      expectedClassName: 'ConsoleWindowClass',
      expectedProcessName: 'target.exe'
    })).resolves.toEqual({ success: false, error: 'WINDOW_FOCUS_VERIFY_FAILED' })
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not fall back to PowerShell when a guarded task generation changes', async () => {
    const execute = vi.fn()
    const actionGuard = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValue(false)
    const nativeFocus = vi.fn(async (_hwnd: number, _pid?: number, guard?: () => boolean) => (
      guard?.() === false
        ? { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
        : { success: true }
    ))
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow: nativeFocus
    })

    expect(await manager.focusWindow(704, 25_560, actionGuard)).toEqual({
      success: false,
      error: 'WINDOW_TASK_GENERATION_CHANGED'
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not fall back to PowerShell when native focus throws across a task generation change', async () => {
    const execute = vi.fn()
    const actionGuard = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValue(false)
    const nativeFocus = vi.fn(async () => {
      throw new Error('native focus unavailable')
    })
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow: nativeFocus
    })

    expect(await manager.focusWindow(704, 25_560, actionGuard)).toEqual({
      success: false,
      error: 'WINDOW_TASK_GENERATION_CHANGED'
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('revalidates the HWND owner generation inside the same helper action that closes it', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    await expect(manager.closeWindow(704, 25_560, 1_700_000_000_000, {
      hwnd: 704,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      expectedTitle: 'Exact target',
      expectedClassName: 'ConsoleWindowClass'
    })).resolves.toEqual({ success: true })

    expect(execute).toHaveBeenCalledOnce()
    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('$target=[IntPtr]704')
    expect(script).toContain('[WindowHelper]::IsWindow($target)')
    expect(script).toContain('GetWindowThreadProcessId($target')
    expect(script).toContain('$actualPid -ne 25560')
    expect(script).toContain('$ownerProcess=[System.Diagnostics.Process]::GetProcessById([int]$actualPid)')
    expect(script).toContain('$actualStartedAt -ne [Int64]1700000000000')
    expect(script).toContain('[WindowHelper]::Close($target)')
    expect(script).toContain('SendMessageTimeout')
    expect(script).not.toContain('PostMessage(h,0x0010')
    expect(script.lastIndexOf('$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target'))
      .toBeGreaterThan(script.indexOf('$actualStartedAt -ne [Int64]1700000000000'))
    expect(script.lastIndexOf('$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target'))
      .toBeLessThan(script.indexOf('[WindowHelper]::Close($target)'))
    expect(script.lastIndexOf("[WindowHelper]::GetProp($exactTarget, 'DevHub.WindowLease.test')"))
      .toBeGreaterThan(script.lastIndexOf('$actualStartedAt -ne [Int64]1700000000000'))
    expect(script.lastIndexOf("[WindowHelper]::GetProp($exactTarget, 'DevHub.WindowLease.test')"))
      .toBeLessThan(script.indexOf('[WindowHelper]::Close($target)'))
    expect(options.label).toBe('window-manager:close-window')
  })

  it('does not close a reused HWND when the helper observes a different owner', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('WINDOW_IDENTITY_MISMATCH'))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    await expect(manager.closeWindow(704, 25_560, 1_700_000_000_000)).resolves.toEqual({
      success: false,
      error: 'WINDOW_IDENTITY_MISMATCH'
    })
    expect(execute).toHaveBeenCalledOnce()
  })

  it('fails closed instead of emitting safe keys through an unbound global input API', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const focusWindow = vi.fn().mockResolvedValue({ success: true })
    const actionGuard = vi.fn(() => true)
    const manager = new WindowManager({ execute } as never, {
      ...createDisabledWin32Enumerator(),
      focusWindow
    })

    const exactTarget = {
      hwnd: 704,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'trusted-fingerprint',
      windowLeaseId: 7,
      expectedTitle: 'DevHub',
      expectedClassName: 'Chrome_WidgetWin_1',
      expectedProcessName: 'electron'
    }
    await expect(manager.sendKeysToWindow(
      704,
      'Escape',
      25_560,
      actionGuard,
      1_700_000_000_000,
      exactTarget
    )).resolves.toEqual({
      success: false,
      error: 'E_NOT_READY: exact HWND-bound safe-key injection is unavailable'
    })
    expect(focusWindow).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('returns a truthful failure when neither focus path can verify the foreground HWND', async () => {
    const execute = vi.fn()
      .mockRejectedValueOnce(new Error('WINDOW_FOCUS_VERIFY_FAILED'))
      .mockRejectedValueOnce(new Error('WINDOW_FOCUS_WINDOW_NOT_FOUND'))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.focusWindow(704)

    expect(result.success).toBe(false)
    expect(result.error).toContain('WINDOW_FOCUS_VERIFY_FAILED')
    expect(result.error).toContain('WINDOW_FOCUS_WINDOW_NOT_FOUND')
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute.mock.calls[1][0]).toContain('ShowWindowAsync')
    expect(execute.mock.calls[1][0]).toContain('IsWindowVisible')
    expect(execute.mock.calls[1][0]).toContain('WINDOW_FOCUS_SHOW_FAILED')
    expect(execute.mock.calls[1][0]).toContain('GetCurrentThreadId')
    expect(execute.mock.calls[1][0]).toContain('AttachThreadInput($callerThread,$foregroundThread,$true)')
    expect(execute.mock.calls[1][0]).toContain('GetForegroundWindow() -ne $target')
  })

  it('parses mocked EnumWindows/GetWindowTextW output into real WindowInfo rows', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce([
        '6001|Cursor - Editing main.ts|Chrome_WidgetWin_1|7101|10|20|800|600|0|1713830400000',
        '6002|Visual Studio Code - main.ts (Copilot suggesting)|Chrome_WidgetWin_1|7102|30|40|1024|768|1|1713830401000'
      ].join('\n'))
      .mockResolvedValueOnce([
        '"Id","ProcessName"',
        '"7101","cursor"',
        '"7102","Code"'
      ].join('\n'))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())

    const result = await manager.scanWindows(false)

    expect(result.success).toBe(true)
    expect(result.data).toEqual([
      expect.objectContaining({
        hwnd: 6001,
        title: 'Cursor - Editing main.ts',
        processName: 'cursor',
        pid: 7101,
        ownerProcessStartedAt: 1_713_830_400_000,
        fingerprintHash: expect.any(String),
        className: 'Chrome_WidgetWin_1',
        rect: { x: 10, y: 20, width: 800, height: 600 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }),
      expect.objectContaining({
        hwnd: 6002,
        title: 'Visual Studio Code - main.ts (Copilot suggesting)',
        processName: 'Code',
        pid: 7102,
        ownerProcessStartedAt: 1_713_830_401_000,
        fingerprintHash: expect.any(String),
        rect: { x: 30, y: 40, width: 1024, height: 768 },
        isMinimized: true
      })
    ])
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute.mock.calls[0][0]).toContain('EnumWindows')
    expect(execute.mock.calls[0][0]).toContain('GetWindowText')
    expect(execute.mock.calls[1][0]).toContain('Get-Process -Id 7101,7102')
    expect(execute.mock.calls[1][0]).toMatch(/ConvertTo-Csv -NoTypeInformation; exit 0$/)
  })

  it('prefers direct Koffi EnumWindows/GetWindowTextW snapshots before PowerShell fallback', async () => {
    const execute = vi.fn().mockResolvedValue([
      '"Id","ProcessName"',
      '"7103","cursor"'
    ].join('\n'))
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [{
          hwnd: 6003,
          title: 'Cursor - Editing native.ts',
          className: 'Chrome_WidgetWin_1',
          pid: 7103,
          ownerProcessStartedAt: 1_713_830_400_000,
          x: 100,
          y: 120,
          width: 900,
          height: 700,
          isMinimized: false
        }]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    const result = await manager.scanWindows(false)

    expect(result.success).toBe(true)
    expect(nativeEnumerator.enumerateVisibleWindows).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute.mock.calls[0][0]).toContain('Get-Process -Id 7103')
    expect(execute.mock.calls[0][0]).not.toContain('[WindowEnumerator]::GetWindows')
    expect(result.data).toEqual([
      expect.objectContaining({
        hwnd: 6003,
        title: 'Cursor - Editing native.ts',
        processName: 'cursor',
        pid: 7103,
        ownerProcessStartedAt: 1_713_830_400_000,
        fingerprintHash: expect.any(String),
        className: 'Chrome_WidgetWin_1',
        rect: { x: 100, y: 120, width: 900, height: 700 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      })
    ])
  })

  it('uses a native process name without spawning PowerShell on the first window scan', async () => {
    const execute = vi.fn()
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [{
          hwnd: 6003,
          title: 'Cursor - Editing native.ts',
          className: 'Chrome_WidgetWin_1',
          processName: 'cursor',
          pid: 7103,
          x: 100,
          y: 120,
          width: 900,
          height: 700,
          isMinimized: false
        } as never]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      success: true,
      data: [expect.objectContaining({ hwnd: 6003, pid: 7103, processName: 'cursor' })]
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('reuses a trusted process name for an unchanged HWND owner on warm native scans', async () => {
    const execute = vi.fn().mockResolvedValue([
      '"Id","ProcessName"',
      '"7103","cursor"'
    ].join('\n'))
    const nativeWindow = {
      hwnd: 6003,
      title: 'Cursor - Editing native.ts',
      className: 'Chrome_WidgetWin_1',
      pid: 7103,
      ownerProcessStartedAt: 1_000,
      x: 100,
      y: 120,
      width: 900,
      height: 700,
      isMinimized: false
    }
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [{ ...nativeWindow }] }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    await expect(manager.scanWindows(false)).resolves.toMatchObject({ success: true })
    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      success: true,
      data: [expect.objectContaining({ hwnd: 6003, pid: 7103, processName: 'cursor' })]
    })

    expect(nativeEnumerator.enumerateVisibleWindows).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a cached process name across the same HWND and PID owner generation', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce(['"Id","ProcessName"', '"7103","cursor"'].join('\n'))
      .mockResolvedValueOnce(['"Id","ProcessName"', '"7103","replacement"'].join('\n'))
    let ownerProcessStartedAt = 1_000
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [{
          hwnd: 6003,
          title: 'Editor',
          className: 'Chrome_WidgetWin_1',
          pid: 7103,
          ownerProcessStartedAt,
          x: 100,
          y: 120,
          width: 900,
          height: 700,
          isMinimized: false
        }]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      data: [expect.objectContaining({ processName: 'cursor', ownerProcessStartedAt: 1_000 })]
    })
    ownerProcessStartedAt = 2_000
    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      data: [expect.objectContaining({ processName: 'replacement', ownerProcessStartedAt: 2_000 })]
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('does not retry an unresolved process-name lookup for the same unchanged HWND owner', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const nativeWindow = {
      hwnd: 6003,
      title: 'Protected process window',
      className: 'ProtectedWindowClass',
      pid: 7103,
      ownerProcessStartedAt: 1_000,
      x: 100,
      y: 120,
      width: 900,
      height: 700,
      isMinimized: false
    }
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [{ ...nativeWindow }] }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      success: true,
      data: [expect.objectContaining({ hwnd: 6003, pid: 7103, processName: 'PID:7103' })]
    })
    await expect(manager.scanWindows(false)).resolves.toMatchObject({
      success: true,
      data: [expect.objectContaining({ hwnd: 6003, pid: 7103, processName: 'PID:7103' })]
    })

    expect(nativeEnumerator.enumerateVisibleWindows).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('commits the visible-window cache atomically after process names resolve', async () => {
    let resolveProcessNames!: (value: string) => void
    const execute = vi.fn(() => new Promise<string>(resolve => {
      resolveProcessNames = resolve
    }))
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [{
          hwnd: 6004,
          title: 'DevHub - current',
          className: 'Chrome_WidgetWin_1',
          pid: 7104,
          x: 100,
          y: 120,
          width: 900,
          height: 700,
          isMinimized: false
        }]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)
    const previous = createWindow({ hwnd: 5001, pid: 7001 })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(previous.hwnd, previous)

    const scan = manager.scanWindows(false)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    expect(manager.getCachedWindows().map(window => window.hwnd)).toEqual([previous.hwnd])

    resolveProcessNames('"Id","ProcessName"\n"7104","electron"')
    await expect(scan).resolves.toMatchObject({ success: true })
    expect(manager.getCachedWindows()).toEqual([
      expect.objectContaining({ hwnd: 6004, processName: 'electron' })
    ])
  })

  it('keeps system windows in the authoritative cache while filtering the default response', async () => {
    const execute = vi.fn().mockResolvedValue([
      '"Id","ProcessName"',
      '"7105","electron"',
      '"7106","explorer"'
    ].join('\n'))
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [
          {
            hwnd: 6005,
            title: 'DevHub',
            className: 'Chrome_WidgetWin_1',
            pid: 7105,
            x: 0,
            y: 0,
            width: 900,
            height: 700,
            isMinimized: false
          },
          {
            hwnd: 6006,
            title: 'Program Manager',
            className: 'Progman',
            pid: 7106,
            x: 0,
            y: 0,
            width: 1200,
            height: 800,
            isMinimized: false
          }
        ]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    const result = await manager.scanWindows(false)

    expect(result.data?.map(window => window.hwnd)).toEqual([6005])
    expect(manager.getCachedWindows()).toEqual([
      expect.objectContaining({ hwnd: 6005, isSystemWindow: false }),
      expect.objectContaining({ hwnd: 6006, isSystemWindow: true })
    ])
  })

  it('coalesces concurrent full scans while preserving each caller response filter', async () => {
    let release!: () => void
    const enumerateVisibleWindows = vi.fn(() => new Promise<Awaited<ReturnType<Win32WindowEnumeratorLike['enumerateVisibleWindows']>>>(resolve => {
      release = () => resolve({
        success: true,
        data: [
          {
            hwnd: 6010,
            title: 'DevHub',
            className: 'Chrome_WidgetWin_1',
            pid: 7110,
            x: 0,
            y: 0,
            width: 900,
            height: 700,
            isMinimized: false
          },
          {
            hwnd: 6011,
            title: 'Program Manager',
            className: 'Progman',
            pid: 7111,
            x: 0,
            y: 0,
            width: 1200,
            height: 800,
            isMinimized: false
          }
        ]
      })
    }))
    const execute = vi.fn().mockResolvedValue([
      '"Id","ProcessName"',
      '"7110","devhub"',
      '"7111","explorer"'
    ].join('\n'))
    const manager = new WindowManager({ execute } as never, { enumerateVisibleWindows })

    const defaultScan = manager.scanWindows(false)
    const fullScan = manager.scanWindows(true)
    expect(enumerateVisibleWindows).toHaveBeenCalledTimes(1)
    release()

    await expect(defaultScan).resolves.toMatchObject({
      success: true,
      data: [expect.objectContaining({ hwnd: 6010 })]
    })
    await expect(fullScan).resolves.toMatchObject({
      success: true,
      data: [
        expect.objectContaining({ hwnd: 6010 }),
        expect.objectContaining({ hwnd: 6011 })
      ]
    })
    expect(enumerateVisibleWindows).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('enumerates hidden titled HWNDs only for explicit recall without PowerShell or cache mutation', async () => {
    const execute = vi.fn()
    const enumerateVisibleWindows = vi.fn()
    const enumerateTopLevelWindows = vi.fn(async () => ({
      success: true,
      data: [{
        hwnd: 460_460,
        title: '⠇ CREATOR FOUR',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        pid: 25_560,
        x: 145,
        y: 152,
        width: 1168,
        height: 704,
        isMinimized: false,
        isVisible: false
      }]
    }))
    const manager = new WindowManager(
      { execute } as never,
      { enumerateVisibleWindows, enumerateTopLevelWindows }
    )

    const result = await manager.scanWindowsForExplicitRecall()

    expect(result).toEqual({
      success: true,
      data: [expect.objectContaining({
        hwnd: 460_460,
        title: '⠇ CREATOR FOUR',
        className: 'CASCADIA_HOSTING_WINDOW_CLASS',
        isVisible: false,
        isMinimized: false
      })]
    })
    expect(enumerateTopLevelWindows).toHaveBeenCalledOnce()
    expect(enumerateVisibleWindows).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(manager.getCachedWindows()).toEqual([])
  })

  it('normalizes native Win32 window coordinates into Electron DIP coordinates', async () => {
    const scaledDisplay = {
      id: 1,
      label: 'Scaled',
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      workArea: { x: 0, y: 0, width: 1280, height: 720 },
      workAreaSize: { width: 1280, height: 720 },
      scaleFactor: 1.5
    } as ReturnType<typeof screen.getPrimaryDisplay>
    vi.mocked(screen.getPrimaryDisplay).mockReturnValueOnce(scaledDisplay)
    vi.mocked(screen.getAllDisplays).mockReturnValueOnce([scaledDisplay])
    const execute = vi.fn().mockResolvedValue([
      '"Id","ProcessName"',
      '"7104","Code"'
    ].join('\n'))
    const nativeEnumerator: Win32WindowEnumeratorLike = {
      enumerateVisibleWindows: vi.fn(async () => ({
        success: true,
        data: [{
          hwnd: 6004,
          title: 'Code - scaled.ts',
          className: 'Chrome_WidgetWin_1',
          pid: 7104,
          x: 120,
          y: 135,
          width: 630,
          height: 480,
          isMinimized: false
        }]
      }))
    }
    const manager = new WindowManager({ execute } as never, nativeEnumerator)

    const result = await manager.scanWindows(false)

    expect(result.success).toBe(true)
    expect(result.data?.[0]?.rect).toEqual({ x: 80, y: 90, width: 420, height: 320 })
  })

  it('saves a restore point before applying tile layout and restores previous positions', async () => {
    const manager = createManager()
    const originalWindow = createWindow({ hwnd: 101, rect: { x: 10, y: 20, width: 800, height: 600 } })
    const movedWindow = createWindow({ hwnd: 101, rect: { x: 0, y: 0, width: 600, height: 400 } })
    const scanWindows = vi.spyOn(manager, 'scanWindows')
      .mockResolvedValueOnce({ success: true, data: [originalWindow] })
      .mockResolvedValueOnce({ success: true, data: [movedWindow] })
      .mockResolvedValueOnce({ success: true, data: [movedWindow] })
    const moveWindow = vi.spyOn(manager, 'moveWindow').mockResolvedValue({ success: true })

    const applied = await manager.applyLayout({ preset: 'tile-2x2', hwnds: [101], saveRestorePoint: true })

    expect(applied.ok).toBe(true)
    expect(applied.restorePointId).toMatch(/^restore_/)
    expect(moveWindow).toHaveBeenCalledWith(101, 0, 0, 600, 400)

    const restored = await manager.restorePrevious()

    expect(restored.ok).toBe(true)
    expect(moveWindow).toHaveBeenLastCalledWith(101, 10, 20, 800, 600)
    expect(scanWindows).toHaveBeenCalledTimes(3)
  })

  it('fails every layout persistence and mutation path closed when the authoritative scan fails', async () => {
    const manager = createManager()
    ;(manager as unknown as { layouts: WindowLayout[] }).layouts = [{
      id: 'layout-fail-closed',
      name: 'Fail closed',
      groups: [{
        groupId: '__ungrouped__',
        windows: [{
          processName: 'node',
          titlePattern: 'Claude Code',
          className: 'ConsoleWindowClass',
          rect: { x: 1, y: 2, width: 700, height: 500 }
        }]
      }],
      createdAt: 1,
      updatedAt: 1
    }]
    vi.spyOn(manager, 'scanWindows').mockResolvedValue({
      success: false,
      data: [createWindow({ hwnd: 101 })],
      error: 'E_SCAN_TIMEOUT'
    })
    const moveWindow = vi.spyOn(manager, 'moveWindow')

    await expect(manager.applyLayout({ preset: 'tile-2x2', hwnds: [101] })).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [expect.objectContaining({ message: expect.stringContaining('E_SCAN_TIMEOUT') })]
    })
    await expect(manager.saveLayout('unsafe')).rejects.toThrow(/E_SCAN_TIMEOUT/)
    await expect(manager.restoreLayout('layout-fail-closed')).resolves.toEqual({
      success: false,
      error: 'E_SCAN_TIMEOUT'
    })
    expect(moveWindow).not.toHaveBeenCalled()
  })

  it('does not persist a replacement window when an exact restore-point target is stale', async () => {
    const manager = createManager()
    const target = {
      kind: 'window' as const,
      hwnd: 101,
      ownerPid: 4321,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7
    }
    const replacement = createWindow({
      hwnd: target.hwnd,
      pid: target.ownerPid,
      ownerProcessStartedAt: 2_000,
      fingerprintHash: 'fedcba9876543210',
      windowLeaseId: 8
    })
    vi.spyOn(manager, 'scanWindows').mockResolvedValue({ success: true, data: [replacement] })
    const verifyExactWindowTarget = vi.spyOn(manager, 'verifyExactWindowTarget').mockResolvedValue({
      success: false,
      error: 'E_STALE:window incarnation changed'
    })

    await expect(manager.saveSnapshot('restore point', undefined, [target] as never)).resolves.toEqual({
      success: false,
      error: 'E_STALE:window incarnation changed'
    })
    expect(verifyExactWindowTarget).toHaveBeenCalledExactlyOnceWith(target)
    expect(manager.listSnapshots()).toEqual([])
  })

  it('preflights missing layout targets and stops after the first failed move', async () => {
    const manager = createManager()
    const first = createWindow({ hwnd: 101 })
    const second = createWindow({ hwnd: 102, pid: first.pid + 1, title: 'Second window' })
    vi.spyOn(manager, 'scanWindows').mockResolvedValue({ success: true, data: [first, second] })
    const moveWindow = vi.spyOn(manager, 'moveWindow')
      .mockResolvedValueOnce({ success: false, error: 'E_MOVE_DENIED' })
      .mockResolvedValue({ success: true })

    await expect(manager.applyLayout({
      customRects: [
        { hwnd: first.hwnd, rect: first.rect },
        { hwnd: 999, rect: second.rect }
      ]
    })).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [{ hwnd: 999, error: 'WINDOW_NOT_FOUND' }]
    })
    expect(moveWindow).not.toHaveBeenCalled()

    await expect(manager.applyLayout({
      customRects: [
        { hwnd: first.hwnd, rect: first.rect },
        { hwnd: second.hwnd, rect: second.rect }
      ]
    })).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [{ hwnd: first.hwnd, error: 'WIN32_SETPOS_FAILED', message: 'E_MOVE_DENIED' }]
    })
    expect(moveWindow).toHaveBeenCalledTimes(1)
  })

  it('persists favorite window records by fingerprint and toggles them off', async () => {
    const manager = createManager()
    const targetWindow = createWindow({ hwnd: 707, title: 'DevHub - Window Ops', processName: 'DevHub.exe', pid: 7707 })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)

    const added = await manager.toggleFavorite(targetWindow.hwnd)

    expect(added.success).toBe(true)
    expect(added.data?.favorite).toBe(true)
    expect(manager.getFavorites()).toHaveLength(1)
    ;(manager as unknown as { saveToDisk: () => void }).saveToDisk()

    const restoredManager = createManager()
    expect(restoredManager.getFavorites()).toHaveLength(1)

    ;(restoredManager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)
    const removed = await restoredManager.toggleFavorite(targetWindow.hwnd)

    expect(removed.success).toBe(true)
    expect(removed.data?.favorite).toBe(false)
    expect(restoredManager.getFavorites()).toHaveLength(0)
  })

  it('captures a real window screenshot command to a persistent PNG path', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const manager = new WindowManager({ execute } as never)
    const targetWindow = createWindow({ hwnd: 808, rect: { x: 11, y: 22, width: 333, height: 222 } })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)

    const result = await manager.screenshotWindow(targetWindow.hwnd)

    expect(result.success).toBe(true)
    expect(result.data?.path).toMatch(/window-808-\d+\.png$/)
    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('CopyFromScreen(11, 22, 0, 0')
    expect(script).toContain('ImageFormat]::Png')
    expect(options.label).toBe('window-manager:screenshot-window')
  })

  it('does not let a late title helper rewrite a replacement window cache row', async () => {
    let finishExecute!: (value: string) => void
    const execute = vi.fn(() => new Promise<string>(resolve => { finishExecute = resolve }))
    const manager = new WindowManager({ execute } as never, createDisabledWin32Enumerator())
    const original = createWindow({ hwnd: 808, title: 'Original' })
    const replacement = createWindow({ hwnd: 808, title: 'Replacement' })
    const windows = (manager as unknown as { windows: Map<number, WindowInfo> }).windows
    windows.set(original.hwnd, original)

    const pending = manager.setWindowTitle(original.hwnd, 'Renamed')
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    windows.set(replacement.hwnd, replacement)
    finishExecute('')

    await expect(pending).resolves.toEqual({ success: true })
    expect(windows.get(replacement.hwnd)?.title).toBe('Replacement')
  })

  it('uses a live exact-target rect for screenshots instead of a stale cached rect', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const targetWindow = createWindow({ hwnd: 808, rect: { x: 11, y: 22, width: 333, height: 222 } })
    const liveSnapshot = {
      hwnd: 808,
      title: targetWindow.title,
      className: targetWindow.className,
      processName: targetWindow.processName,
      pid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      x: 44,
      y: 55,
      width: 444,
      height: 333,
      isMinimized: false,
      isVisible: true
    }
    const manager = new WindowManager({ execute } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn(async () => ({ success: true, data: liveSnapshot }))
    } as never)
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)

    const result = await manager.screenshotWindow(targetWindow.hwnd, {
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    } as never)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ width: 444, height: 333 })
    expect(execute.mock.calls[0]?.[0]).toContain('CopyFromScreen(44, 55, 0, 0')
    expect(execute.mock.calls[0]?.[0]).toContain('$actualStartedAt')
    expect(execute.mock.calls[0]?.[0]).toContain('[Int64]1700000000000')
  })

  it('deletes a screenshot and returns typed stale when the HWND fingerprint changes after capture', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const targetWindow = createWindow({ hwnd: 808 })
    const snapshot = {
      hwnd: targetWindow.hwnd,
      title: targetWindow.title,
      className: targetWindow.className,
      processName: targetWindow.processName,
      pid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      x: targetWindow.rect.x,
      y: targetWindow.rect.y,
      width: targetWindow.rect.width,
      height: targetWindow.rect.height,
      isMinimized: false,
      isVisible: true
    }
    const getWindowSnapshot = vi.fn()
      .mockResolvedValueOnce({ success: true, data: snapshot })
      .mockResolvedValueOnce({ success: true, data: { ...snapshot, title: 'Replacement window' } })
    const manager = new WindowManager({ execute } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot
    } as never)
    ;(manager as unknown as { removeScreenshotFile: typeof fsPromisesMock.unlink }).removeScreenshotFile = fsPromisesMock.unlink
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)

    await expect(manager.screenshotWindow(targetWindow.hwnd, {
      kind: 'window',
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    } as never)).resolves.toEqual({
      success: false,
      error: 'E_STALE:window fingerprint changed after screenshot'
    })
    expect(fsPromisesMock.unlink).toHaveBeenCalledOnce()
  })

  it('deletes a screenshot when the exact HWND is destroyed after capture', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const targetWindow = createWindow({ hwnd: 808 })
    const snapshot = {
      hwnd: targetWindow.hwnd,
      title: targetWindow.title,
      className: targetWindow.className,
      processName: targetWindow.processName,
      pid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      x: targetWindow.rect.x,
      y: targetWindow.rect.y,
      width: targetWindow.rect.width,
      height: targetWindow.rect.height,
      isMinimized: false,
      isVisible: true
    }
    const manager = new WindowManager({ execute } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn()
        .mockResolvedValueOnce({ success: true, data: snapshot })
        .mockResolvedValueOnce({ success: false, error: 'WINDOW_NOT_FOUND' })
    } as never)
    ;(manager as unknown as { removeScreenshotFile: typeof fsPromisesMock.unlink }).removeScreenshotFile = fsPromisesMock.unlink

    await expect(manager.screenshotWindow(targetWindow.hwnd, {
      kind: 'window',
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    } as never)).resolves.toEqual({
      success: false,
      error: 'E_STALE:window fingerprint changed after screenshot'
    })
    expect(fsPromisesMock.unlink).toHaveBeenCalledOnce()
  })

  it('does not title-match a sibling BrowserWindow for an exact screenshot', async () => {
    const execute = vi.fn().mockResolvedValue('')
    const targetWindow = createWindow({ hwnd: 808 })
    const nativeHandle = Buffer.alloc(8)
    nativeHandle.writeBigUInt64LE(999n, 0)
    const capturePage = vi.fn()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{
      isDestroyed: () => false,
      getNativeWindowHandle: () => nativeHandle,
      getTitle: () => targetWindow.title,
      webContents: { capturePage }
    } as never])
    const liveSnapshot = {
      hwnd: targetWindow.hwnd,
      title: targetWindow.title,
      className: targetWindow.className,
      processName: targetWindow.processName,
      pid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      windowLeaseId: 7,
      x: targetWindow.rect.x,
      y: targetWindow.rect.y,
      width: targetWindow.rect.width,
      height: targetWindow.rect.height,
      isMinimized: false,
      isVisible: true
    }
    const manager = new WindowManager({ execute } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn(async () => ({ success: true, data: liveSnapshot }))
    } as never)

    await expect(manager.screenshotWindow(targetWindow.hwnd, {
      kind: 'window',
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    } as never)).resolves.toMatchObject({
      success: true,
      data: { source: 'win32-copy-from-screen' }
    })
    expect(capturePage).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledOnce()
  })

  it('rejects same-process same-generation HWND reuse when live fingerprint evidence changes', async () => {
    const targetWindow = createWindow({ hwnd: 808 })
    const manager = new WindowManager({ execute: vi.fn() } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn(async () => ({
        success: true,
        data: {
          hwnd: targetWindow.hwnd,
          title: 'Replacement window',
          className: targetWindow.className,
          processName: targetWindow.processName,
          pid: targetWindow.pid,
          ownerProcessStartedAt: 1_700_000_000_000,
          windowLeaseId: 7,
          x: 1,
          y: 2,
          width: 640,
          height: 480,
          isMinimized: false,
          isVisible: true
        }
      }))
    } as never)

    const verifyExactWindowTarget = (manager as unknown as {
      verifyExactWindowTarget: (target: unknown) => Promise<ServiceResult<unknown>>
    }).verifyExactWindowTarget.bind(manager)
    await expect(verifyExactWindowTarget({
      kind: 'window',
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    })).resolves.toEqual({ success: false, error: 'E_STALE:window fingerprint changed' })
  })

  it('rejects a reused PID and HWND when the live owner generation changes', async () => {
    const targetWindow = createWindow({ hwnd: 808 })
    const manager = new WindowManager({ execute: vi.fn() } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn(async () => ({
        success: true,
        data: {
          hwnd: targetWindow.hwnd,
          title: targetWindow.title,
          className: targetWindow.className,
          processName: targetWindow.processName,
          pid: targetWindow.pid,
          ownerProcessStartedAt: 1_700_000_000_001,
          windowLeaseId: 7,
          x: targetWindow.rect.x,
          y: targetWindow.rect.y,
          width: targetWindow.rect.width,
          height: targetWindow.rect.height,
          isMinimized: false,
          isVisible: true
        }
      }))
    } as never)

    await expect(manager.verifyExactWindowTarget({
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    })).resolves.toEqual({ success: false, error: 'E_STALE:window owner generation changed' })
  })

  it('rejects same-owner identical-fingerprint HWND reuse when the incarnation lease changes', async () => {
    const targetWindow = createWindow({ hwnd: 808 })
    const manager = new WindowManager({ execute: vi.fn() } as never, {
      getWindowLeasePropertyName: () => 'DevHub.WindowLease.test',
      enumerateVisibleWindows: vi.fn(async () => ({ success: true, data: [] })),
      getWindowSnapshot: vi.fn(async () => ({
        success: true,
        data: {
          hwnd: targetWindow.hwnd,
          title: targetWindow.title,
          className: targetWindow.className,
          processName: targetWindow.processName,
          pid: targetWindow.pid,
          ownerProcessStartedAt: 1_700_000_000_000,
          windowLeaseId: 8,
          x: targetWindow.rect.x,
          y: targetWindow.rect.y,
          width: targetWindow.rect.width,
          height: targetWindow.rect.height,
          isMinimized: false,
          isVisible: true
        }
      }))
    } as never)

    await expect(manager.verifyExactWindowTarget({
      hwnd: targetWindow.hwnd,
      ownerPid: targetWindow.pid,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: 'd801fe7b8ae1d717',
      windowLeaseId: 7
    })).resolves.toEqual({ success: false, error: 'E_STALE:window incarnation changed' })
  })

  it('opens the process executable directory for a window', async () => {
    const execute = vi.fn().mockResolvedValue('C:\\Program Files\\nodejs\\node.exe\n')
    const manager = new WindowManager({ execute } as never)
    const targetWindow = createWindow({ hwnd: 909, pid: 9909 })
    ;(manager as unknown as { windows: Map<number, WindowInfo> }).windows.set(targetWindow.hwnd, targetWindow)

    const result = await manager.openWorkingDirectory(targetWindow.hwnd)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ hwnd: 909, pid: 9909, directory: 'C:\\Program Files\\nodejs' })
    const [script, options] = execute.mock.calls[0]
    expect(script).toContain('Win32_Process')
    expect(script).toContain('ProcessId = 9909')
    expect(options.label).toBe('window-manager:resolve-window-process-directory')
  })
})
