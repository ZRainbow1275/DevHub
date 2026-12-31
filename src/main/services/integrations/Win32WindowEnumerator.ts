import { randomUUID } from 'node:crypto'
import type { ServiceResult } from '@shared/types-extended'
import { importOptionalNativeModule, toRecord } from './nativeImport'
import { windowsFileTimeToUnixMs } from './Win32ProcessTime'

export interface NativeWindowSnapshot {
  hwnd: number
  title: string
  className: string
  /** Native executable basename when available; otherwise a truthful PID fallback. */
  processName?: string
  pid: number
  /** Exact owner generation read from the same process handle as processName. */
  ownerProcessStartedAt?: number
  /** Opaque lease stored on this concrete HWND object; absent when UIPI blocks binding. */
  windowLeaseId?: number
  x: number
  y: number
  width: number
  height: number
  isMinimized: boolean
  /** Omitted by legacy fixtures/PowerShell rows, which are visible-only by contract. */
  isVisible?: boolean
}

export interface NativeWindowIdentityExpectation {
  title: string
  className: string
  processName?: string
  ownerProcessStartedAt?: number
  windowLeaseId?: number
}

export interface Win32WindowEnumeratorLike {
  enumerateVisibleWindows(): Promise<ServiceResult<NativeWindowSnapshot[]>>
  /** Explicit user actions only; includes titled hidden top-level windows. */
  enumerateTopLevelWindows?(): Promise<ServiceResult<NativeWindowSnapshot[]>>
  /** Explicit user actions only; uses the already-loaded user32 bindings before PowerShell fallback. */
  focusWindow?(
    hwnd: number,
    expectedPid?: number,
    actionGuard?: () => boolean,
    expectedIdentity?: NativeWindowIdentityExpectation
  ): Promise<ServiceResult>
  /** Reads the current owner at the action boundary so reused HWNDs fail closed. */
  getWindowProcessId?(hwnd: number): Promise<ServiceResult<number>>
  /** Reads one live native snapshot without mutating the visible-window inventory. */
  getWindowSnapshot?(hwnd: number): Promise<ServiceResult<NativeWindowSnapshot>>
  getWindowLeasePropertyName?(): string
  releaseWindowLeases?(): void
}

interface Win32Rect {
  left?: number
  top?: number
  right?: number
  bottom?: number
}

interface Win32FileTime {
  dwLowDateTime?: number
  dwHighDateTime?: number
}

interface KoffiLibrary {
  func: (definition: string) => unknown
}

interface KoffiRuntime {
  load: (path: string) => KoffiLibrary
  proto: (definition: string) => unknown
  struct: (name: string, definition: Record<string, string>) => unknown
  address: (value: unknown) => bigint
}

type EnumWindowsProc = (nativeHwnd: unknown) => boolean
type EnumWindowsFn = (callback: EnumWindowsProc, lParam: bigint) => boolean
type NativeHwndFn = (nativeHwnd: unknown) => boolean
type NativeTextLengthFn = (nativeHwnd: unknown) => number
type NativeTextFn = (nativeHwnd: unknown, buffer: Buffer, maxCount: number) => number
type NativeRectFn = (nativeHwnd: unknown, rect: Win32Rect) => boolean
type NativePidFn = (nativeHwnd: unknown, pidRef: Array<number | null>) => number
type NativeShowWindowFn = (nativeHwnd: unknown, command: number) => boolean
type NativeForegroundWindowFn = () => unknown
type NativeThreadIdFn = () => number
type NativeAttachThreadInputFn = (attachThreadId: number, attachToThreadId: number, attach: boolean) => boolean
type NativeOpenProcessFn = (desiredAccess: number, inheritHandle: boolean, pid: number) => unknown
type NativeQueryFullProcessImageNameFn = (
  processHandle: unknown,
  flags: number,
  buffer: Buffer,
  sizeRef: Array<number | null>
) => boolean
type NativeGetProcessTimesFn = (
  processHandle: unknown,
  creationTime: Win32FileTime,
  exitTime: Win32FileTime,
  kernelTime: Win32FileTime,
  userTime: Win32FileTime
) => boolean
type NativeGetPropFn = (nativeHwnd: unknown, propertyName: string) => unknown
type NativeSetPropFn = (nativeHwnd: unknown, propertyName: string, value: bigint) => boolean
type NativeRemovePropFn = (nativeHwnd: unknown, propertyName: string) => unknown

interface Win32Bindings {
  koffi: KoffiRuntime
  attachThreadInput: NativeAttachThreadInputFn
  bringWindowToTop: NativeHwndFn
  enumWindows: EnumWindowsFn
  getCurrentThreadId: NativeThreadIdFn
  getForegroundWindow: NativeForegroundWindowFn
  getClassName: NativeTextFn
  getWindowRect: NativeRectFn
  getWindowText: NativeTextFn
  getWindowTextLength: NativeTextLengthFn
  getWindowThreadProcessId: NativePidFn
  getProcessTimes?: NativeGetProcessTimesFn
  getProp?: NativeGetPropFn
  isIconic: NativeHwndFn
  isWindow: NativeHwndFn
  isWindowVisible: NativeHwndFn
  openProcess: NativeOpenProcessFn
  queryFullProcessImageName: NativeQueryFullProcessImageNameFn
  removeProp?: NativeRemovePropFn
  setProp?: NativeSetPropFn
  setForegroundWindow: NativeHwndFn
  showWindowAsync: NativeShowWindowFn
  closeHandle: NativeHwndFn
}

function bindFunction<TFunction>(library: KoffiLibrary, definition: string): TFunction {
  return library.func(definition) as unknown as TFunction
}

function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === 'function'
}

function toKoffiRuntime(moduleValue: unknown): KoffiRuntime | null {
  const moduleRecord = toRecord(moduleValue)
  const defaultRecord = toRecord(moduleRecord?.default)
  const candidate = defaultRecord ?? moduleRecord

  const load = candidate?.load
  const proto = candidate?.proto
  const struct = candidate?.struct
  const address = candidate?.address
  if (!isCallable(load) || !isCallable(proto) || !isCallable(struct) || !isCallable(address)) return null

  return {
    load: (path: string) => load.call(candidate, path) as KoffiLibrary,
    proto: (definition: string) => proto.call(candidate, definition),
    struct: (name: string, definition: Record<string, string>) => struct.call(candidate, name, definition),
    address: (value: unknown) => address.call(candidate, value) as bigint
  }
}

function decodeUtf16Buffer(buffer: Buffer, copiedChars: number): string | null {
  if (copiedChars <= 0) return null
  const rawTitle = buffer.toString('utf16le', 0, copiedChars * 2)
  const withoutControlChars = Array.from(rawTitle, character => {
    const codePoint = character.charCodeAt(0)
    return codePoint <= 0x1F || codePoint === 0x7F ? ' ' : character
  }).join('')
  const normalized = withoutControlChars.replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized : null
}

function readBoundedUtf16Text(nativeHwnd: unknown, maxChars: number, reader: NativeTextFn): string | null {
  const buffer = Buffer.alloc(maxChars * 2)
  const copied = reader(nativeHwnd, buffer, maxChars)
  return decodeUtf16Buffer(buffer, copied)
}

export class Win32WindowEnumerator implements Win32WindowEnumeratorLike {
  private bindingsPromise: Promise<Win32Bindings | null> | null = null
  private resolvedBindings: Win32Bindings | null = null
  private readonly windowLeasePropertyName = `DevHub.WindowLease.${randomUUID()}`
  private readonly issuedWindowLeases = new Map<number, number>()
  private nextWindowLeaseId = 1

  getWindowLeasePropertyName(): string {
    return this.windowLeasePropertyName
  }

  releaseWindowLeases(): void {
    const bindings = this.resolvedBindings
    if (!bindings?.getProp || !bindings.removeProp) return
    for (const [hwnd, expectedLeaseId] of this.issuedWindowLeases) {
      const nativeHwnd = BigInt(hwnd)
      const currentLeaseId = this.readWindowLeaseId(bindings, nativeHwnd, false)
      if (currentLeaseId === expectedLeaseId) {
        bindings.removeProp(nativeHwnd, this.windowLeasePropertyName)
      }
    }
    this.issuedWindowLeases.clear()
  }

  async enumerateVisibleWindows(): Promise<ServiceResult<NativeWindowSnapshot[]>> {
    return this.enumerateWindows(true)
  }

  async enumerateTopLevelWindows(): Promise<ServiceResult<NativeWindowSnapshot[]>> {
    return this.enumerateWindows(false)
  }

  async focusWindow(
    hwnd: number,
    expectedPid?: number,
    actionGuard?: () => boolean,
    expectedIdentity?: NativeWindowIdentityExpectation
  ): Promise<ServiceResult> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (expectedPid !== undefined && (!Number.isSafeInteger(expectedPid) || expectedPid <= 0)) {
      return { success: false, error: `Invalid pid: ${expectedPid}` }
    }
    if (process.platform !== 'win32') {
      return { success: false, error: 'WIN32_NATIVE_UNSUPPORTED_PLATFORM' }
    }

    const bindings = await this.getBindings()
    if (!bindings) return { success: false, error: 'KOFFI_UNAVAILABLE' }
    return this.focusWindowWithBindings(bindings, hwnd, expectedPid, actionGuard, expectedIdentity)
  }

  async getWindowProcessId(hwnd: number): Promise<ServiceResult<number>> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (process.platform !== 'win32') {
      return { success: false, error: 'WIN32_NATIVE_UNSUPPORTED_PLATFORM' }
    }

    const bindings = await this.getBindings()
    if (!bindings) return { success: false, error: 'KOFFI_UNAVAILABLE' }
    return this.readWindowProcessId(bindings, BigInt(hwnd))
  }

  async getWindowSnapshot(hwnd: number): Promise<ServiceResult<NativeWindowSnapshot>> {
    if (!Number.isSafeInteger(hwnd) || hwnd <= 0) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (process.platform !== 'win32') {
      return { success: false, error: 'WIN32_NATIVE_UNSUPPORTED_PLATFORM' }
    }

    const bindings = await this.getBindings()
    if (!bindings) return { success: false, error: 'KOFFI_UNAVAILABLE' }
    const nativeHwnd = BigInt(hwnd)
    if (!bindings.isWindow(nativeHwnd)) {
      return { success: false, error: 'WINDOW_ACTION_WINDOW_NOT_FOUND' }
    }
    try {
      const snapshot = this.readWindowSnapshot(bindings, nativeHwnd, false, false)
      return snapshot
        ? { success: true, data: snapshot }
        : { success: false, error: 'WINDOW_IDENTITY_UNAVAILABLE' }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async enumerateWindows(requireVisible: boolean): Promise<ServiceResult<NativeWindowSnapshot[]>> {
    if (process.platform !== 'win32') {
      return { success: false, data: [], error: 'WIN32_NATIVE_UNSUPPORTED_PLATFORM' }
    }

    const bindings = await this.getBindings()
    if (!bindings) {
      return { success: false, data: [], error: 'KOFFI_UNAVAILABLE' }
    }

    const windows: NativeWindowSnapshot[] = []
    let callbackError: unknown = null
    const collectWindow: EnumWindowsProc = nativeHwnd => {
      try {
        const snapshot = this.readWindowSnapshot(bindings, nativeHwnd, requireVisible, true)
        if (snapshot) windows.push(snapshot)
      } catch (error) {
        callbackError = error
        return false
      }
      return true
    }

    try {
      const success = bindings.enumWindows(collectWindow, 0n)
      if (callbackError !== null) {
        return { success: false, data: [], error: 'ENUM_WINDOWS_CALLBACK_FAILED' }
      }
      if (!success) return { success: false, data: [], error: 'ENUM_WINDOWS_FAILED' }
      for (const [hwnd, leaseId] of this.issuedWindowLeases) {
        const nativeHwnd = BigInt(hwnd)
        if (!bindings.isWindow(nativeHwnd) || this.readWindowLeaseId(bindings, nativeHwnd, false) !== leaseId) {
          this.issuedWindowLeases.delete(hwnd)
        }
      }
      return { success: true, data: windows }
    } catch (error) {
      return { success: false, data: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async getBindings(): Promise<Win32Bindings | null> {
    this.bindingsPromise ??= this.createBindings().then(bindings => {
      this.resolvedBindings = bindings
      return bindings
    })
    return this.bindingsPromise
  }

  private async createBindings(): Promise<Win32Bindings | null> {
    const koffi = toKoffiRuntime(await importOptionalNativeModule('koffi'))
    if (!koffi) return null

    koffi.proto('bool __stdcall EnumWindowsProc(void *hwnd, intptr_t lParam)')
    koffi.struct('RECT', {
      left: 'long',
      top: 'long',
      right: 'long',
      bottom: 'long'
    })
    koffi.struct('FILETIME', {
      dwLowDateTime: 'uint32_t',
      dwHighDateTime: 'uint32_t'
    })

    const user32 = koffi.load('user32.dll')
    const kernel32 = koffi.load('kernel32.dll')
    if (!isCallable(user32.func) || !isCallable(kernel32.func)) return null

    return {
      koffi,
      attachThreadInput: bindFunction<NativeAttachThreadInputFn>(user32, 'bool __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, bool fAttach)'),
      bringWindowToTop: bindFunction<NativeHwndFn>(user32, 'bool __stdcall BringWindowToTop(void *hWnd)'),
      enumWindows: bindFunction<EnumWindowsFn>(user32, 'bool __stdcall EnumWindows(EnumWindowsProc *lpEnumFunc, intptr_t lParam)'),
      getCurrentThreadId: bindFunction<NativeThreadIdFn>(kernel32, 'uint32_t __stdcall GetCurrentThreadId()'),
      getForegroundWindow: bindFunction<NativeForegroundWindowFn>(user32, 'void * __stdcall GetForegroundWindow()'),
      getClassName: bindFunction<NativeTextFn>(user32, 'int __stdcall GetClassNameW(void *hWnd, _Out_ char16_t *lpClassName, int nMaxCount)'),
      getWindowRect: bindFunction<NativeRectFn>(user32, 'bool __stdcall GetWindowRect(void *hWnd, _Out_ RECT *lpRect)'),
      getWindowText: bindFunction<NativeTextFn>(user32, 'int __stdcall GetWindowTextW(void *hWnd, _Out_ char16_t *lpString, int nMaxCount)'),
      getWindowTextLength: bindFunction<NativeTextLengthFn>(user32, 'int __stdcall GetWindowTextLengthW(void *hWnd)'),
      getWindowThreadProcessId: bindFunction<NativePidFn>(user32, 'uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *lpdwProcessId)'),
      getProcessTimes: bindFunction<NativeGetProcessTimesFn>(kernel32, 'bool __stdcall GetProcessTimes(void *hProcess, _Out_ FILETIME *lpCreationTime, _Out_ FILETIME *lpExitTime, _Out_ FILETIME *lpKernelTime, _Out_ FILETIME *lpUserTime)'),
      getProp: bindFunction<NativeGetPropFn>(user32, 'void * __stdcall GetPropW(void *hWnd, str16 lpString)'),
      isIconic: bindFunction<NativeHwndFn>(user32, 'bool __stdcall IsIconic(void *hWnd)'),
      isWindow: bindFunction<NativeHwndFn>(user32, 'bool __stdcall IsWindow(void *hWnd)'),
      isWindowVisible: bindFunction<NativeHwndFn>(user32, 'bool __stdcall IsWindowVisible(void *hWnd)'),
      openProcess: bindFunction<NativeOpenProcessFn>(kernel32, 'void * __stdcall OpenProcess(uint32_t dwDesiredAccess, bool bInheritHandle, uint32_t dwProcessId)'),
      queryFullProcessImageName: bindFunction<NativeQueryFullProcessImageNameFn>(kernel32, 'bool __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, _Out_ char16_t *lpExeName, _Inout_ uint32_t *lpdwSize)'),
      removeProp: bindFunction<NativeRemovePropFn>(user32, 'void * __stdcall RemovePropW(void *hWnd, str16 lpString)'),
      setProp: bindFunction<NativeSetPropFn>(user32, 'bool __stdcall SetPropW(void *hWnd, str16 lpString, void *hData)'),
      setForegroundWindow: bindFunction<NativeHwndFn>(user32, 'bool __stdcall SetForegroundWindow(void *hWnd)'),
      showWindowAsync: bindFunction<NativeShowWindowFn>(user32, 'bool __stdcall ShowWindowAsync(void *hWnd, int nCmdShow)'),
      closeHandle: bindFunction<NativeHwndFn>(kernel32, 'bool __stdcall CloseHandle(void *hObject)')
    }
  }

  private async focusWindowWithBindings(
    bindings: Win32Bindings,
    hwnd: number,
    expectedPid?: number,
    actionGuard?: () => boolean,
    expectedIdentity?: NativeWindowIdentityExpectation
  ): Promise<ServiceResult> {
    const nativeHwnd = BigInt(hwnd)
    try {
      const verifyAction = (): ServiceResult => actionGuard?.() === false
        ? { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
        : { success: true }
      const verifyOwner = (): ServiceResult => {
        if (expectedPid === undefined) {
          return bindings.isWindow(nativeHwnd)
            ? { success: true }
            : { success: false, error: 'WINDOW_FOCUS_WINDOW_NOT_FOUND' }
        }
        const owner = this.readWindowProcessId(bindings, nativeHwnd)
        if (!owner.success) return { success: false, error: owner.error }
        if (owner.data === expectedPid) return { success: true }
        return { success: false, error: 'WINDOW_IDENTITY_MISMATCH' }
      }
      const verifyIdentity = (): ServiceResult => {
        if (!expectedIdentity) return { success: true }
        const snapshot = this.readWindowSnapshot(bindings, nativeHwnd, false)
        if (!snapshot) return { success: false, error: 'WINDOW_IDENTITY_UNAVAILABLE' }
        if (
          snapshot.title !== expectedIdentity.title
          || snapshot.className !== expectedIdentity.className
          || (expectedIdentity.processName !== undefined && snapshot.processName !== expectedIdentity.processName)
        ) return { success: false, error: 'WINDOW_FINGERPRINT_MISMATCH' }
        if (
          expectedIdentity.ownerProcessStartedAt !== undefined
          && snapshot.ownerProcessStartedAt !== expectedIdentity.ownerProcessStartedAt
        ) return { success: false, error: 'WINDOW_OWNER_GENERATION_MISMATCH' }
        if (
          expectedIdentity.windowLeaseId !== undefined
          && snapshot.windowLeaseId !== expectedIdentity.windowLeaseId
        ) return { success: false, error: 'WINDOW_INCARNATION_MISMATCH' }
        return { success: true }
      }
      const initialAction = verifyAction()
      if (!initialAction.success) return initialAction
      const initialOwner = verifyOwner()
      if (!initialOwner.success) return initialOwner
      const initialIdentity = verifyIdentity()
      if (!initialIdentity.success) return initialIdentity

      const isMinimized = bindings.isIconic(nativeHwnd)
      const needsShow = isMinimized || !bindings.isWindowVisible(nativeHwnd)
      if (isMinimized) {
        const currentAction = verifyAction()
        if (!currentAction.success) return currentAction
        const currentOwner = verifyOwner()
        if (!currentOwner.success) return currentOwner
        const currentIdentity = verifyIdentity()
        if (!currentIdentity.success) return currentIdentity
        bindings.showWindowAsync(nativeHwnd, 9)
      }
      if (!bindings.isWindowVisible(nativeHwnd)) {
        const currentAction = verifyAction()
        if (!currentAction.success) return currentAction
        const currentOwner = verifyOwner()
        if (!currentOwner.success) return currentOwner
        const currentIdentity = verifyIdentity()
        if (!currentIdentity.success) return currentIdentity
        bindings.showWindowAsync(nativeHwnd, 5)
      }
      for (let attempt = 0; needsShow && attempt < 10 && !bindings.isWindowVisible(nativeHwnd); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      if (!bindings.isWindowVisible(nativeHwnd)) {
        return { success: false, error: 'WINDOW_FOCUS_SHOW_FAILED' }
      }
      const shownOwner = verifyOwner()
      if (!shownOwner.success) return shownOwner

      const currentForeground = bindings.getForegroundWindow()
      if (currentForeground && bindings.koffi.address(currentForeground) === nativeHwnd) {
        const currentAction = verifyAction()
        if (!currentAction.success) return currentAction
        const foregroundOwner = verifyOwner()
        if (!foregroundOwner.success) return foregroundOwner
        return verifyIdentity()
      }

      const currentAction = verifyAction()
      if (!currentAction.success) return currentAction
      const foregroundThreadRef: Array<number | null> = [null]
      const foregroundThread = currentForeground
        ? bindings.getWindowThreadProcessId(currentForeground, foregroundThreadRef)
        : 0
      const callerThread = foregroundThread > 0 ? bindings.getCurrentThreadId() : 0
      const attached = foregroundThread > 0
        && callerThread > 0
        && foregroundThread !== callerThread
        && bindings.attachThreadInput(callerThread, foregroundThread, true)
      try {
        const finalAction = verifyAction()
        if (!finalAction.success) return finalAction
        const finalOwner = verifyOwner()
        if (!finalOwner.success) return finalOwner
        const finalIdentity = verifyIdentity()
        if (!finalIdentity.success) return finalIdentity
        bindings.bringWindowToTop(nativeHwnd)
        const foregroundAction = verifyAction()
        if (!foregroundAction.success) return foregroundAction
        const foregroundOwner = verifyOwner()
        if (!foregroundOwner.success) return foregroundOwner
        const foregroundIdentity = verifyIdentity()
        if (!foregroundIdentity.success) return foregroundIdentity
        bindings.setForegroundWindow(nativeHwnd)
      } finally {
        if (attached) bindings.attachThreadInput(callerThread, foregroundThread, false)
      }
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const foreground = bindings.getForegroundWindow()
        if (
          foreground
          && bindings.koffi.address(foreground) === nativeHwnd
          && bindings.isWindowVisible(nativeHwnd)
        ) {
          const focusedAction = verifyAction()
          if (!focusedAction.success) return focusedAction
          const focusedOwner = verifyOwner()
          if (!focusedOwner.success) return focusedOwner
          return verifyIdentity()
        }
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      return { success: false, error: 'WINDOW_FOCUS_VERIFY_FAILED' }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private readWindowSnapshot(
    bindings: Win32Bindings,
    nativeHwnd: unknown,
    requireVisible = true,
    issueLease = false
  ): NativeWindowSnapshot | null {
    const isVisible = bindings.isWindowVisible(nativeHwnd)
    if (requireVisible && !isVisible) return null

    const windowLeaseId = this.readWindowLeaseId(bindings, nativeHwnd, issueLease)

    const titleLength = bindings.getWindowTextLength(nativeHwnd)
    if (!Number.isInteger(titleLength) || titleLength <= 0) return null

    const title = readBoundedUtf16Text(nativeHwnd, Math.min(titleLength + 1, 1024), bindings.getWindowText)
    if (!title) return null

    const className = readBoundedUtf16Text(nativeHwnd, 256, bindings.getClassName) ?? ''
    const rect = this.readRect(bindings, nativeHwnd)
    if (!rect) return null

    const pid = this.readPid(bindings, nativeHwnd)
    if (pid === null) return null
    const processIdentity = this.readProcessIdentity(bindings, pid)
    const finalPid = this.readPid(bindings, nativeHwnd)
    if (finalPid !== pid) return null
    if (windowLeaseId !== null && this.readWindowLeaseId(bindings, nativeHwnd, false) !== windowLeaseId) return null
    const processName = processIdentity.processName ?? `PID:${pid}`

    const hwnd = this.toSafeHwndNumber(bindings, nativeHwnd)
    if (hwnd === null) return null

    return {
      hwnd,
      title,
      className,
      processName,
      pid,
      ...(processIdentity.ownerProcessStartedAt === null
        ? {}
        : { ownerProcessStartedAt: processIdentity.ownerProcessStartedAt }),
      ...(windowLeaseId === null ? {} : { windowLeaseId }),
      x: rect.left,
      y: rect.top,
      width: Math.max(0, rect.right - rect.left),
      height: Math.max(0, rect.bottom - rect.top),
      isMinimized: bindings.isIconic(nativeHwnd),
      isVisible
    }
  }

  private readWindowLeaseId(bindings: Win32Bindings, nativeHwnd: unknown, issueLease: boolean): number | null {
    if (!bindings.getProp) return null
    const existing = this.toSafeHwndNumber(bindings, bindings.getProp(nativeHwnd, this.windowLeasePropertyName))
    if (existing !== null) return existing
    if (!issueLease || !bindings.setProp || this.nextWindowLeaseId > Number.MAX_SAFE_INTEGER) return null

    const leaseId = this.nextWindowLeaseId
    this.nextWindowLeaseId += 1
    if (!bindings.setProp(nativeHwnd, this.windowLeasePropertyName, BigInt(leaseId))) return null
    const confirmed = this.toSafeHwndNumber(bindings, bindings.getProp(nativeHwnd, this.windowLeasePropertyName))
    if (confirmed !== leaseId) return null
    const hwnd = this.toSafeHwndNumber(bindings, nativeHwnd)
    if (hwnd !== null) this.issuedWindowLeases.set(hwnd, leaseId)
    return leaseId
  }

  private readRect(bindings: Win32Bindings, nativeHwnd: unknown): Required<Win32Rect> | null {
    const rect: Win32Rect = {}
    if (!bindings.getWindowRect(nativeHwnd, rect)) return null
    if (
      typeof rect.left !== 'number' ||
      typeof rect.top !== 'number' ||
      typeof rect.right !== 'number' ||
      typeof rect.bottom !== 'number'
    ) {
      return null
    }
    return rect as Required<Win32Rect>
  }

  private readPid(bindings: Win32Bindings, nativeHwnd: unknown): number | null {
    const pidRef: Array<number | null> = [null]
    const threadId = bindings.getWindowThreadProcessId(nativeHwnd, pidRef)
    const pid = pidRef[0]
    if (threadId <= 0 || typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null
    return pid
  }

  private readProcessIdentity(
    bindings: Win32Bindings,
    pid: number
  ): { processName: string | null; ownerProcessStartedAt: number | null } {
    if (
      typeof bindings.openProcess !== 'function'
      || typeof bindings.closeHandle !== 'function'
    ) return { processName: null, ownerProcessStartedAt: null }

    const processHandle = bindings.openProcess(0x1000, false, pid)
    if (!processHandle) return { processName: null, ownerProcessStartedAt: null }
    try {
      let processName: string | null = null
      if (typeof bindings.queryFullProcessImageName === 'function') {
        const maxChars = 32_768
        const buffer = Buffer.alloc(maxChars * 2)
        const sizeRef: Array<number | null> = [maxChars]
        if (bindings.queryFullProcessImageName(processHandle, 0, buffer, sizeRef)) {
          const copiedChars = sizeRef[0]
          if (typeof copiedChars === 'number' && copiedChars > 0 && copiedChars <= maxChars) {
            const executablePath = decodeUtf16Buffer(buffer, copiedChars)
            const executableName = executablePath?.split(/[\\/]/).pop()?.trim()
            processName = executableName ? executableName.replace(/\.exe$/i, '') : null
          }
        }
      }

      let ownerProcessStartedAt: number | null = null
      if (typeof bindings.getProcessTimes === 'function') {
        const creationTime: Win32FileTime = {}
        if (bindings.getProcessTimes(processHandle, creationTime, {}, {}, {})) {
          ownerProcessStartedAt = this.fileTimeToUnixMs(creationTime)
        }
      }
      return { processName, ownerProcessStartedAt }
    } finally {
      bindings.closeHandle(processHandle)
    }
  }

  private fileTimeToUnixMs(fileTime: Win32FileTime): number | null {
    const low = fileTime.dwLowDateTime
    const high = fileTime.dwHighDateTime
    if (!Number.isInteger(low) || !Number.isInteger(high)) return null
    const ticks = (BigInt(Number(high) >>> 0) << 32n) | BigInt(Number(low) >>> 0)
    return windowsFileTimeToUnixMs(ticks)
  }

  private readWindowProcessId(bindings: Win32Bindings, nativeHwnd: unknown): ServiceResult<number> {
    if (!bindings.isWindow(nativeHwnd)) {
      return { success: false, error: 'WINDOW_FOCUS_WINDOW_NOT_FOUND' }
    }
    const pid = this.readPid(bindings, nativeHwnd)
    return pid === null
      ? { success: false, error: 'WINDOW_IDENTITY_UNAVAILABLE' }
      : { success: true, data: pid }
  }

  private toSafeHwndNumber(bindings: Win32Bindings, nativeHwnd: unknown): number | null {
    let address: bigint
    if (typeof nativeHwnd === 'bigint') {
      address = nativeHwnd
    } else if (typeof nativeHwnd === 'number') {
      address = BigInt(nativeHwnd)
    } else {
      address = bindings.koffi.address(nativeHwnd)
    }

    const hwnd = Number(address)
    return Number.isSafeInteger(hwnd) && hwnd > 0 ? hwnd : null
  }
}
