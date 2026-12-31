import { describe, expect, it, vi } from 'vitest'
import { Win32WindowEnumerator, type NativeWindowSnapshot } from './Win32WindowEnumerator'

function writeUtf16(value: string, buffer: Buffer, maxCount: number): number {
  const text = value.slice(0, Math.max(0, maxCount - 1))
  buffer.write(text, 0, 'utf16le')
  return text.length
}

describe('Win32WindowEnumerator explicit recall', () => {
  it('fails closed when EnumWindows callbacks throw instead of publishing a successful empty inventory', async () => {
    const enumerator = new Win32WindowEnumerator()
    const enumWindows = vi.fn((callback: (hwnd: unknown) => boolean) => {
      callback(460_460n)
      return true
    })
    ;(enumerator as unknown as { bindingsPromise: Promise<unknown> }).bindingsPromise = Promise.resolve({
      enumWindows,
      isWindowVisible: vi.fn(() => true),
      getWindowTextLength: vi.fn(() => { throw new Error('native binding corrupt') })
    })

    await expect(enumerator.enumerateVisibleWindows()).resolves.toMatchObject({
      success: false,
      data: [],
      error: expect.stringContaining('ENUM_WINDOWS_CALLBACK_FAILED')
    })
    expect(enumWindows).toHaveBeenCalledOnce()
  })

  it('keeps hidden HWNDs out of visible scans but exposes titled ones to explicit recall', () => {
    const enumerator = new Win32WindowEnumerator()
    const processStartedAt = 1_713_830_400_000
    const creationTicks = BigInt(processStartedAt) * 10_000n + 116_444_736_000_000_000n
    const bindings = {
      koffi: { address: vi.fn(() => 460_460n) },
      isWindowVisible: vi.fn(() => false),
      getWindowTextLength: vi.fn(() => '⠇ CREATOR FOUR'.length),
      getWindowText: vi.fn((_hwnd: unknown, buffer: Buffer, maxCount: number) =>
        writeUtf16('⠇ CREATOR FOUR', buffer, maxCount)),
      getClassName: vi.fn((_hwnd: unknown, buffer: Buffer, maxCount: number) =>
        writeUtf16('CASCADIA_HOSTING_WINDOW_CLASS', buffer, maxCount)),
      getWindowRect: vi.fn((_hwnd: unknown, rect: Record<string, number>) => {
        Object.assign(rect, { left: 145, top: 152, right: 1313, bottom: 856 })
        return true
      }),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 25_560
        return 1
      }),
      openProcess: vi.fn(() => ({ pid: 25_560 })),
      queryFullProcessImageName: vi.fn((
        _handle: unknown,
        _flags: number,
        buffer: Buffer,
        sizeRef: Array<number | null>
      ) => {
        const executablePath = 'C:\\Program Files\\WindowsApps\\WindowsTerminal.exe'
        buffer.write(executablePath, 0, 'utf16le')
        sizeRef[0] = executablePath.length
        return true
      }),
      getProcessTimes: vi.fn((
        _handle: unknown,
        creationTime: Record<string, number>
      ) => {
        creationTime.dwLowDateTime = Number(creationTicks & 0xffff_ffffn)
        creationTime.dwHighDateTime = Number(creationTicks >> 32n)
        return true
      }),
      closeHandle: vi.fn(() => true),
      isIconic: vi.fn(() => false)
    }
    const readWindowSnapshot = (
      enumerator as unknown as {
        readWindowSnapshot: (
          nativeBindings: unknown,
          hwnd: unknown,
          requireVisible?: boolean
        ) => NativeWindowSnapshot | null
      }
    ).readWindowSnapshot.bind(enumerator)

    expect(readWindowSnapshot(bindings, 460_460, true)).toBeNull()
    expect(readWindowSnapshot(bindings, 460_460, false)).toEqual({
      hwnd: 460_460,
      title: '⠇ CREATOR FOUR',
      className: 'CASCADIA_HOSTING_WINDOW_CLASS',
      processName: 'WindowsTerminal',
      pid: 25_560,
      ownerProcessStartedAt: processStartedAt,
      x: 145,
      y: 152,
      width: 1168,
      height: 704,
      isMinimized: false,
      isVisible: false
    })
    expect(bindings.getWindowThreadProcessId).toHaveBeenCalledTimes(2)
  })

  it('issues one incarnation lease during inventory but never issues one during action verification', () => {
    const enumerator = new Win32WindowEnumerator()
    let propertyValue = 0n
    const bindings = {
      koffi: { address: vi.fn((value: unknown) => typeof value === 'bigint' ? value : 460_460n) },
      isWindowVisible: vi.fn(() => true),
      getWindowTextLength: vi.fn(() => 'Exact window'.length),
      getWindowText: vi.fn((_hwnd: unknown, buffer: Buffer, maxCount: number) => writeUtf16('Exact window', buffer, maxCount)),
      getClassName: vi.fn((_hwnd: unknown, buffer: Buffer, maxCount: number) => writeUtf16('ExactClass', buffer, maxCount)),
      getWindowRect: vi.fn((_hwnd: unknown, rect: Record<string, number>) => {
        Object.assign(rect, { left: 0, top: 0, right: 800, bottom: 600 })
        return true
      }),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 25_560
        return 1
      }),
      openProcess: vi.fn(() => ({ pid: 25_560 })),
      queryFullProcessImageName: vi.fn(() => false),
      getProcessTimes: vi.fn((_handle: unknown, creationTime: Record<string, number>) => {
        const ticks = BigInt(1_000) * 10_000n + 116_444_736_000_000_000n
        creationTime.dwLowDateTime = Number(ticks & 0xffff_ffffn)
        creationTime.dwHighDateTime = Number(ticks >> 32n)
        return true
      }),
      closeHandle: vi.fn(() => true),
      isIconic: vi.fn(() => false),
      getProp: vi.fn(() => propertyValue),
      setProp: vi.fn((_hwnd: unknown, _name: string, value: bigint) => {
        propertyValue = value
        return true
      })
    }
    const readWindowSnapshot = (
      enumerator as unknown as {
        readWindowSnapshot: (nativeBindings: unknown, hwnd: unknown, requireVisible: boolean, issueLease: boolean) => NativeWindowSnapshot | null
      }
    ).readWindowSnapshot.bind(enumerator)

    const issued = readWindowSnapshot(bindings, 460_460n, true, true)
    const verified = readWindowSnapshot(bindings, 460_460n, true, false)
    propertyValue = 0n
    const replacement = readWindowSnapshot(bindings, 460_460n, true, false)

    expect(issued?.windowLeaseId).toBe(1)
    expect(verified?.windowLeaseId).toBe(1)
    expect(bindings.setProp).toHaveBeenCalledOnce()
    expect(replacement?.windowLeaseId).toBeUndefined()
    expect(bindings.setProp).toHaveBeenCalledOnce()
  })

  it('prunes destroyed or replaced leases during visible inventory without dropping live unlisted leases', async () => {
    const enumerator = new Win32WindowEnumerator()
    const issuedWindowLeases = (
      enumerator as unknown as { issuedWindowLeases: Map<number, number> }
    ).issuedWindowLeases
    issuedWindowLeases.set(100_001, 1)
    issuedWindowLeases.set(100_002, 2)
    issuedWindowLeases.set(100_003, 3)
    issuedWindowLeases.set(460_460, 7)
    const snapshot: NativeWindowSnapshot = {
      hwnd: 460_460,
      title: 'Active',
      className: 'ExactClass',
      processName: 'devhub',
      pid: 25_560,
      ownerProcessStartedAt: 1_000,
      windowLeaseId: 7,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true
    }
    ;(enumerator as unknown as { readWindowSnapshot: () => NativeWindowSnapshot }).readWindowSnapshot = vi.fn(() => snapshot)
    ;(enumerator as unknown as { bindingsPromise: Promise<unknown> }).bindingsPromise = Promise.resolve({
      enumWindows: vi.fn((callback: (hwnd: unknown) => boolean) => callback(460_460n)),
      isWindow: vi.fn((hwnd: bigint) => hwnd !== 100_001n),
      getProp: vi.fn((hwnd: bigint) => hwnd === 100_002n ? 99n : (
        hwnd === 100_003n ? 3n : 7n
      ))
    })

    await expect(enumerator.enumerateVisibleWindows()).resolves.toMatchObject({ success: true })
    expect([...issuedWindowLeases]).toEqual([[100_003, 3], [460_460, 7]])
  })

  it('restores and verifies a native HWND without a PowerShell process', async () => {
    const enumerator = new Win32WindowEnumerator()
    const targetHwnd = 460_460
    let visible = false
    let minimized = true
    let foreground: object | null = null
    let foregroundChecksAfterRequest = 0
    const bindings = {
      koffi: {
        address: vi.fn((value: unknown) => value === foreground ? BigInt(targetHwnd) : 0n)
      },
      isWindow: vi.fn(() => true),
      isIconic: vi.fn(() => minimized),
      isWindowVisible: vi.fn(() => visible),
      showWindowAsync: vi.fn((_hwnd: unknown, command: number) => {
        if (command === 9) minimized = false
        visible = true
        return true
      }),
      getForegroundWindow: vi.fn(() => {
        if (!foreground) return null
        foregroundChecksAfterRequest += 1
        return foregroundChecksAfterRequest >= 3 ? foreground : null
      }),
      bringWindowToTop: vi.fn(() => true),
      setForegroundWindow: vi.fn(() => {
        foreground = {}
        return true
      })
    }
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings(bindings, targetHwnd)).resolves.toEqual({ success: true })
    expect(bindings.showWindowAsync).toHaveBeenCalledWith(BigInt(targetHwnd), 9)
    expect(bindings.setForegroundWindow).toHaveBeenCalledWith(BigInt(targetHwnd))
  })

  it('attaches the caller to the current foreground thread before recalling another native window', async () => {
    const enumerator = new Win32WindowEnumerator()
    const targetHwnd = 460_460
    const foregroundHwnd = 880_880
    const targetNative = { hwnd: targetHwnd }
    let foreground: object = { hwnd: foregroundHwnd }
    let attached = false
    const attachThreadInput = vi.fn((_caller: number, _foreground: number, shouldAttach: boolean) => {
      attached = shouldAttach
      return true
    })
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: {
        address: vi.fn((value: unknown) => BigInt((value as { hwnd: number }).hwnd))
      },
      isWindow: vi.fn(() => true),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      showWindowAsync: vi.fn(),
      getForegroundWindow: vi.fn(() => foreground),
      getWindowThreadProcessId: vi.fn(() => 22_222),
      getCurrentThreadId: vi.fn(() => 11_111),
      attachThreadInput,
      bringWindowToTop: vi.fn(() => true),
      setForegroundWindow: vi.fn(() => {
        if (attached) foreground = targetNative
        return attached
      })
    }, targetHwnd)).resolves.toEqual({ success: true })
    expect(attachThreadInput.mock.calls).toEqual([
      [11_111, 22_222, true],
      [11_111, 22_222, false]
    ])
  })

  it('rejects a reused HWND before focusing a different owner process', async () => {
    const enumerator = new Win32WindowEnumerator()
    const setForegroundWindow = vi.fn()
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 99_999
        return 1
      }),
      setForegroundWindow
    }, 460_460, 25_560)).resolves.toEqual({
      success: false,
      error: 'WINDOW_IDENTITY_MISMATCH'
    })
    expect(setForegroundWindow).not.toHaveBeenCalled()
  })

  it('rejects an HWND whose owner changes after visibility checks', async () => {
    const enumerator = new Win32WindowEnumerator()
    const targetHwnd = 460_460
    const foreground = {}
    let ownerChecks = 0
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => BigInt(targetHwnd)) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        ownerChecks += 1
        pidRef[0] = ownerChecks < 3 ? 25_560 : 99_999
        return 1
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      showWindowAsync: vi.fn(),
      getForegroundWindow: vi.fn(() => foreground),
      setForegroundWindow: vi.fn()
    }, targetHwnd, 25_560)).resolves.toEqual({
      success: false,
      error: 'WINDOW_IDENTITY_MISMATCH'
    })
  })

  it('rechecks the owner immediately before BringWindowToTop and does not focus a replacement', async () => {
    const enumerator = new Win32WindowEnumerator()
    const targetHwnd = 460_460
    const foreignForeground = { hwnd: 99 }
    let targetOwnerChecks = 0
    const bringWindowToTop = vi.fn(() => true)
    const setForegroundWindow = vi.fn(() => true)
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => 99n) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((nativeHwnd: unknown, pidRef: Array<number | null>) => {
        if (nativeHwnd === BigInt(targetHwnd)) {
          targetOwnerChecks += 1
          pidRef[0] = targetOwnerChecks < 3 ? 25_560 : 99_999
          return 1
        }
        pidRef[0] = 88_888
        return 22_222
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      showWindowAsync: vi.fn(),
      getForegroundWindow: vi.fn(() => foreignForeground),
      getCurrentThreadId: vi.fn(() => 11_111),
      attachThreadInput: vi.fn(() => true),
      bringWindowToTop,
      setForegroundWindow
    }, targetHwnd, 25_560)).resolves.toEqual({
      success: false,
      error: 'WINDOW_IDENTITY_MISMATCH'
    })
    expect(bringWindowToTop).not.toHaveBeenCalled()
    expect(setForegroundWindow).not.toHaveBeenCalled()
  })

  it('does not focus after the task generation guard changes', async () => {
    const enumerator = new Win32WindowEnumerator()
    const setForegroundWindow = vi.fn()
    const actionGuard = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number,
          guard?: () => boolean
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => 0n) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 25_560
        return 1
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      getForegroundWindow: vi.fn(() => null),
      setForegroundWindow
    }, 460_460, 25_560, actionGuard)).resolves.toEqual({
      success: false,
      error: 'WINDOW_TASK_GENERATION_CHANGED'
    })
    expect(setForegroundWindow).not.toHaveBeenCalled()
  })

  it('does not focus a reused HWND after the native owner generation changes', async () => {
    const enumerator = new Win32WindowEnumerator()
    const targetHwnd = 460_460
    const foreignForeground = { hwnd: 99 }
    const bringWindowToTop = vi.fn()
    const setForegroundWindow = vi.fn()
    const snapshot = {
      hwnd: targetHwnd,
      title: 'DevHub',
      className: 'Chrome_WidgetWin_1',
      processName: 'devhub',
      pid: 25_560,
      ownerProcessStartedAt: 1_000,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true
    }
    const readWindowSnapshot = vi.fn()
      .mockReturnValueOnce(snapshot)
      .mockReturnValueOnce({ ...snapshot, ownerProcessStartedAt: 2_000 })
    ;(enumerator as unknown as { readWindowSnapshot: typeof readWindowSnapshot }).readWindowSnapshot = readWindowSnapshot
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number,
          guard?: () => boolean,
          expectedIdentity?: unknown
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => 99n) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((nativeHwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = nativeHwnd === BigInt(targetHwnd) ? 25_560 : 99_999
        return 1
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      getForegroundWindow: vi.fn(() => foreignForeground),
      getCurrentThreadId: vi.fn(() => 0),
      attachThreadInput: vi.fn(() => false),
      bringWindowToTop,
      setForegroundWindow
    }, targetHwnd, 25_560, undefined, {
      title: snapshot.title,
      className: snapshot.className,
      processName: snapshot.processName,
      ownerProcessStartedAt: snapshot.ownerProcessStartedAt
    })).resolves.toEqual({
      success: false,
      error: 'WINDOW_OWNER_GENERATION_MISMATCH'
    })
    expect(bringWindowToTop).not.toHaveBeenCalled()
    expect(setForegroundWindow).not.toHaveBeenCalled()
  })

  it('does not focus a same-owner replacement after its incarnation lease changes', async () => {
    const enumerator = new Win32WindowEnumerator()
    const snapshot = {
      hwnd: 460_460,
      title: 'DevHub',
      className: 'Chrome_WidgetWin_1',
      processName: 'devhub',
      pid: 25_560,
      ownerProcessStartedAt: 1_000,
      windowLeaseId: 1,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true
    }
    const readWindowSnapshot = vi.fn()
      .mockReturnValueOnce(snapshot)
      .mockReturnValueOnce({ ...snapshot, windowLeaseId: 2 })
    ;(enumerator as unknown as { readWindowSnapshot: typeof readWindowSnapshot }).readWindowSnapshot = readWindowSnapshot
    const bringWindowToTop = vi.fn()
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number,
          guard?: () => boolean,
          expectedIdentity?: unknown
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => 99n) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 25_560
        return 1
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      getForegroundWindow: vi.fn(() => ({ hwnd: 99 })),
      getCurrentThreadId: vi.fn(() => 0),
      attachThreadInput: vi.fn(() => false),
      bringWindowToTop,
      setForegroundWindow: vi.fn()
    }, 460_460, 25_560, undefined, {
      title: snapshot.title,
      className: snapshot.className,
      processName: snapshot.processName,
      ownerProcessStartedAt: snapshot.ownerProcessStartedAt,
      windowLeaseId: 1
    })).resolves.toEqual({
      success: false,
      error: 'WINDOW_INCARNATION_MISMATCH'
    })
    expect(bringWindowToTop).not.toHaveBeenCalled()
  })

  it('rechecks the incarnation after BringWindowToTop before setting foreground', async () => {
    const enumerator = new Win32WindowEnumerator()
    const snapshot = {
      hwnd: 460_460,
      title: 'DevHub',
      className: 'Chrome_WidgetWin_1',
      processName: 'devhub',
      pid: 25_560,
      ownerProcessStartedAt: 1_000,
      windowLeaseId: 1,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true
    }
    let replaced = false
    const readWindowSnapshot = vi.fn(() => ({
      ...snapshot,
      windowLeaseId: replaced ? 2 : 1
    }))
    ;(enumerator as unknown as { readWindowSnapshot: typeof readWindowSnapshot }).readWindowSnapshot = readWindowSnapshot
    const bringWindowToTop = vi.fn(() => {
      replaced = true
      return true
    })
    const setForegroundWindow = vi.fn()
    const focusWindowWithBindings = (
      enumerator as unknown as {
        focusWindowWithBindings: (
          nativeBindings: unknown,
          hwnd: number,
          expectedPid?: number,
          guard?: () => boolean,
          expectedIdentity?: unknown
        ) => Promise<{ success: boolean; error?: string }>
      }
    ).focusWindowWithBindings.bind(enumerator)

    await expect(focusWindowWithBindings({
      koffi: { address: vi.fn(() => 99n) },
      isWindow: vi.fn(() => true),
      getWindowThreadProcessId: vi.fn((_hwnd: unknown, pidRef: Array<number | null>) => {
        pidRef[0] = 25_560
        return 1
      }),
      isIconic: vi.fn(() => false),
      isWindowVisible: vi.fn(() => true),
      getForegroundWindow: vi.fn(() => ({ hwnd: 99 })),
      getCurrentThreadId: vi.fn(() => 0),
      attachThreadInput: vi.fn(() => false),
      bringWindowToTop,
      setForegroundWindow
    }, 460_460, 25_560, undefined, {
      title: snapshot.title,
      className: snapshot.className,
      processName: snapshot.processName,
      ownerProcessStartedAt: snapshot.ownerProcessStartedAt,
      windowLeaseId: 1
    })).resolves.toEqual({
      success: false,
      error: 'WINDOW_INCARNATION_MISMATCH'
    })
    expect(bringWindowToTop).toHaveBeenCalledOnce()
    expect(setForegroundWindow).not.toHaveBeenCalled()
  })
})
