import { createHash, randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, screen, shell, type Display } from 'electron'
import Store from 'electron-store'
import {
  WindowInfo,
  WindowGroup,
  WindowLayout,
  ServiceResult,
  SYSTEM_WINDOW_CLASSNAMES,
  WindowFingerprint,
  HwndResolutionReport,
  WindowGroupMembership,
  WindowLayoutSnapshot,
  WindowLayoutSnapshotItem,
  TilePreset,
  ApplyLayoutIntent,
  ApplyLayoutResult,
  LayoutErrorCode,
  MonitorInfo,
  WindowFavoriteRecord,
  WindowFavoriteToggleResult,
  WindowOpenDirectoryResult,
  WindowScreenshotResult
} from '@shared/types-extended'
import { PowerShellGateway, getPowerShellGateway } from './runtime/PowerShellGateway'
import {
  Win32WindowEnumerator,
  type NativeWindowSnapshot,
  type Win32WindowEnumeratorLike
} from './integrations/Win32WindowEnumerator'

export interface WindowFocusBatchResult {
  hwnd: number
  result: ServiceResult
}

export type WindowTextInjectionMode = 'clipboard-paste' | 'electron-dom' | 'sendinput' | 'wm-char'

export interface ExactWindowActionIdentity {
  hwnd: number
  ownerPid: number
  windowLeaseId: number
  windowLeasePropertyName?: string
  ownerProcessStartedAt?: number
  fingerprintHash?: string
  expectedTitle?: string
  expectedClassName?: string
  expectedProcessName?: string
  rect?: WindowInfo['rect']
}

export interface VerifiedExactWindowTarget {
  target: ExactWindowActionIdentity
  window: WindowInfo
  nativeRect: WindowInfo['rect']
}

// 安全验证: 确保 hwnd 是有效的整数
function validateHwnd(hwnd: number): boolean {
  return Number.isInteger(hwnd) && hwnd > 0 && hwnd <= Number.MAX_SAFE_INTEGER
}

function readNativeWindowHandleValue(handle: Buffer): number | null {
  if (handle.byteLength >= 8) {
    const value = handle.readBigUInt64LE(0)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null
    return Number(value)
  }
  if (handle.byteLength >= 4) return handle.readUInt32LE(0)
  return null
}

// 安全验证: 确保 pid 是有效的进程 ID
function validatePid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 0 && pid <= 65535 * 1024 // Windows max PID
}

// 安全验证: 确保窗口坐标在合理范围内
function validateWindowRect(x: number, y: number, width: number, height: number): boolean {
  const MAX_COORD = 32767 // Windows screen coordinate limit
  return (
    Number.isInteger(x) && x >= -MAX_COORD && x <= MAX_COORD &&
    Number.isInteger(y) && y >= -MAX_COORD && y <= MAX_COORD &&
    Number.isInteger(width) && width >= 0 && width <= MAX_COORD &&
    Number.isInteger(height) && height >= 0 && height <= MAX_COORD
  )
}

function normalizeExternalWindowTitle(title: string): string | null {
  const withoutControlChars = Array.from(title, char => {
    const code = char.charCodeAt(0)
    return code <= 0x1F || code === 0x7F ? ' ' : char
  }).join('')
  const normalized = withoutControlChars.replace(/\s+/g, ' ').trim()
  if (!normalized || normalized.length > 200) return null
  return normalized
}

function escapePowerShellSingleQuotedString(value: string): string {
  return value.replace(/'/g, "''")
}
interface WindowLayoutData {
  layouts: WindowLayout[]
  groups: WindowGroup[]
  layoutSnapshots: WindowLayoutSnapshot[]
  restorePoints: WindowLayoutSnapshot[]
  lastRestorePointId?: string
  favorites: WindowFavoriteRecord[]
}

const layoutSchema = {
  layouts: {
    type: 'array' as const,
    default: []
  },
  groups: {
    type: 'array' as const,
    default: []
  },
  layoutSnapshots: {
    type: 'array' as const,
    default: []
  },
  restorePoints: {
    type: 'array' as const,
    default: []
  },
  lastRestorePointId: {
    type: 'string' as const
  },
  favorites: {
    type: 'array' as const,
    default: []
  }
}

export class WindowManager {
  private readonly removeScreenshotFile = unlink
  private windows = new Map<number, WindowInfo>()
  private groups = new Map<string, WindowGroup>()
  private layouts: WindowLayout[] = []
  private layoutSnapshots: WindowLayoutSnapshot[] = []
  private restorePoints: WindowLayoutSnapshot[] = []
  private lastRestorePointId: string | null = null
  private favorites = new Map<string, WindowFavoriteRecord>()
  private store: Store<WindowLayoutData>
  private saveTimeout: NodeJS.Timeout | null = null
  private readonly powerShellGateway: PowerShellGateway
  private readonly win32WindowEnumerator: Win32WindowEnumeratorLike
  private windowScanInFlight: Promise<ServiceResult<WindowInfo[]>> | null = null

  // WindowHelper C# 类型定义 — 每次 PowerShell 调用都需要内联（因为每次都是新进程）
  // 使用单行 here-string 避免换行符在 Windows 上的问题
  // Focus 使用 AttachThreadInput + BringWindowToTop + SetForegroundWindow 组合策略
  // 带有 keybd_event Alt 模拟重试机制
  // ***C# 5 兼容***: 所有 `out _` 已替换为显式变量 `out uint dummy`
  private static readonly HELPER_ADD_TYPE = `Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text; public class WindowHelper { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int W, int H, bool repaint); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeoutMs, out IntPtr result); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags); [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags); [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex); [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong); [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetWindowText(IntPtr hWnd, string lpString); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr GetProp(IntPtr hWnd, string lpString); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount); [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd); [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; } [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect); [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc lpEnumFunc, IntPtr lParam); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount); private delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam); private const int SW_RESTORE = 9; private const int SW_MINIMIZE = 6; private const int SW_MAXIMIZE = 3; private const int SW_SHOW = 5; private const byte VK_MENU = 0x12; private const uint KEYEVENTF_EXTENDEDKEY = 0x0001; private const uint KEYEVENTF_KEYUP = 0x0002; private const uint WM_CHAR = 0x0102; private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1); private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2); private const uint SWP_NOMOVE = 0x0002; private const uint SWP_NOSIZE = 0x0001; private const int GWL_EXSTYLE = -20; private const int WS_EX_LAYERED = 0x80000; private const uint LWA_ALPHA = 0x02; private static IntPtr FindEditChild(IntPtr h) { IntPtr target = IntPtr.Zero; EnumChildWindows(h, delegate(IntPtr child, IntPtr lParam) { StringBuilder className = new StringBuilder(256); GetClassName(child, className, className.Capacity); if(className.ToString().IndexOf("EDIT", StringComparison.OrdinalIgnoreCase) >= 0) { target = child; return false; } return true; }, IntPtr.Zero); return target; } public static void Focus(IntPtr h) { if(!IsWindow(h)) throw new InvalidOperationException("WINDOW_FOCUS_WINDOW_NOT_FOUND"); bool needsShow = IsIconic(h) || !IsWindowVisible(h); if(IsIconic(h)) ShowWindowAsync(h, SW_RESTORE); if(!IsWindowVisible(h)) ShowWindowAsync(h, SW_SHOW); if(needsShow) System.Threading.Thread.Sleep(50); if(!IsWindowVisible(h)) throw new InvalidOperationException("WINDOW_FOCUS_SHOW_FAILED"); IntPtr fg = GetForegroundWindow(); if(fg == h) return; uint pid; uint fgThread = (fg != IntPtr.Zero) ? GetWindowThreadProcessId(fg, out pid) : 0; uint callerThread = GetCurrentThreadId(); bool attached = false; try { if(fgThread != 0 && callerThread != fgThread) { attached = AttachThreadInput(callerThread, fgThread, true); } BringWindowToTop(h); SetForegroundWindow(h); } finally { if(attached) AttachThreadInput(callerThread, fgThread, false); } if(GetForegroundWindow() != h) { keybd_event(VK_MENU, 0, KEYEVENTF_EXTENDEDKEY, UIntPtr.Zero); keybd_event(VK_MENU, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, UIntPtr.Zero); SetForegroundWindow(h); } for(int i=0;i<10 && (GetForegroundWindow()!=h || !IsWindowVisible(h));i++) { System.Threading.Thread.Sleep(25); } if(GetForegroundWindow() != h || !IsWindowVisible(h)) throw new InvalidOperationException("WINDOW_FOCUS_VERIFY_FAILED"); } public static void Move(IntPtr h,int x,int y,int w,int ht) { MoveWindow(h,x,y,w,ht,true); } public static void Minimize(IntPtr h) { ShowWindow(h,SW_MINIMIZE); } public static void Maximize(IntPtr h) { ShowWindow(h,SW_MAXIMIZE); } public static void Restore(IntPtr h) { ShowWindow(h,SW_RESTORE); } public static void Close(IntPtr h) { IntPtr result; if(SendMessageTimeout(h,0x0010,IntPtr.Zero,IntPtr.Zero,0x0003,2000,out result)==IntPtr.Zero) throw new InvalidOperationException("WINDOW_CLOSE_TIMEOUT_OR_FAILED:" + Marshal.GetLastWin32Error()); } public static void SetTopmost(IntPtr h, bool topmost) { SetWindowPos(h, topmost ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE); } public static void SetOpacity(IntPtr h, byte alpha) { int exStyle = GetWindowLong(h, GWL_EXSTYLE); SetWindowLong(h, GWL_EXSTYLE, exStyle | WS_EX_LAYERED); SetLayeredWindowAttributes(h, 0, alpha, LWA_ALPHA); } public static void SetTitle(IntPtr h, string title) { if(!IsWindow(h)) throw new InvalidOperationException("WINDOW_SET_TITLE_WINDOW_NOT_FOUND"); if(!SetWindowText(h, title)) throw new InvalidOperationException("WINDOW_SET_TITLE_WIN32_ERROR:" + Marshal.GetLastWin32Error()); } public static void SendText(IntPtr h, string text) { if(!IsWindow(h)) throw new InvalidOperationException("WINDOW_SEND_TEXT_WINDOW_NOT_FOUND"); IntPtr target = FindEditChild(h); if(target == IntPtr.Zero) throw new InvalidOperationException("WINDOW_SEND_TEXT_NO_EDIT_CHILD"); foreach(char c in text) { if(c == '\\r') continue; int code = (c == '\\n') ? 13 : (int)c; if(!PostMessage(target, WM_CHAR, new IntPtr(code), IntPtr.Zero)) throw new InvalidOperationException("WINDOW_SEND_TEXT_WIN32_ERROR:" + Marshal.GetLastWin32Error()); System.Threading.Thread.Sleep(2); } } }
"@`

  private static readonly HELPER_EDIT_TEXT_INJECTION = `Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class EditTextInjectionHelper {
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsChild(IntPtr hWndParent, IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr hWnd, string lpString);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] private static extern IntPtr SetFocus(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);

  public delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam);
  private const uint WM_CHAR = 0x0102;
  private const uint WM_GETTEXT = 0x000D;
  private const uint WM_GETTEXTLENGTH = 0x000E;

  private static IntPtr FindEditChild(IntPtr owner) {
    IntPtr target = IntPtr.Zero;
    EnumChildWindows(owner, delegate(IntPtr child, IntPtr lParam) {
      StringBuilder className = new StringBuilder(256);
      GetClassName(child, className, className.Capacity);
      if (className.ToString().IndexOf("EDIT", StringComparison.OrdinalIgnoreCase) >= 0) {
        target = child;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return target;
  }

  private static string ReadWindowText(IntPtr hWnd) {
    int length = Math.Max(0, SendMessage(hWnd, WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero).ToInt32());
    StringBuilder value = new StringBuilder(Math.Max(length + 1, 1));
    SendMessage(hWnd, WM_GETTEXT, new IntPtr(value.Capacity), value);
    return value.ToString();
  }

  private static string NormalizeLineEndings(string value) {
    return value.Replace("\r\n", "\n").Replace("\r", "\n");
  }

  private static void EnsureOwnedTarget(IntPtr owner, IntPtr target, int expectedPid, long expectedStartedAt, string leasePropertyName, long expectedLeaseId) {
    if (!IsWindow(owner) || !IsWindow(target) || !IsChild(owner, target)) {
      throw new InvalidOperationException("WINDOW_SEND_TEXT_CHILD_CHANGED");
    }
    uint ownerPid;
    uint targetPid;
    GetWindowThreadProcessId(owner, out ownerPid);
    GetWindowThreadProcessId(target, out targetPid);
    if (ownerPid == 0 || targetPid != ownerPid || (expectedPid > 0 && ownerPid != expectedPid)) {
      throw new InvalidOperationException("WINDOW_IDENTITY_MISMATCH");
    }
    if (expectedLeaseId > 0 && (String.IsNullOrEmpty(leasePropertyName) || GetProp(owner, leasePropertyName).ToInt64() != expectedLeaseId)) {
      throw new InvalidOperationException("WINDOW_INCARNATION_MISMATCH");
    }
    if (expectedStartedAt > 0) {
      long actualStartedAt = new DateTimeOffset(System.Diagnostics.Process.GetProcessById((int)ownerPid).StartTime).ToUnixTimeMilliseconds();
      if (actualStartedAt != expectedStartedAt) throw new InvalidOperationException("WINDOW_TASK_GENERATION_CHANGED");
    }
    if (!IsWindow(owner) || !IsWindow(target) || !IsChild(owner, target)) {
      throw new InvalidOperationException("WINDOW_SEND_TEXT_CHILD_CHANGED");
    }
    uint finalOwnerPid;
    uint finalTargetPid;
    GetWindowThreadProcessId(owner, out finalOwnerPid);
    GetWindowThreadProcessId(target, out finalTargetPid);
    if (finalOwnerPid == 0 || finalTargetPid != finalOwnerPid || (expectedPid > 0 && finalOwnerPid != expectedPid)) {
      throw new InvalidOperationException("WINDOW_IDENTITY_MISMATCH");
    }
    if (expectedLeaseId > 0 && (String.IsNullOrEmpty(leasePropertyName) || GetProp(owner, leasePropertyName).ToInt64() != expectedLeaseId)) {
      throw new InvalidOperationException("WINDOW_INCARNATION_MISMATCH");
    }
  }

  private static bool WaitForTextSuffix(IntPtr owner, IntPtr target, string text, int expectedPid, long expectedStartedAt, string leasePropertyName, long expectedLeaseId) {
    for (int attempt = 0; attempt < 20; attempt++) {
      System.Threading.Thread.Sleep(50);
      EnsureOwnedTarget(owner, target, expectedPid, expectedStartedAt, leasePropertyName, expectedLeaseId);
      if (NormalizeLineEndings(ReadWindowText(target)).EndsWith(NormalizeLineEndings(text), StringComparison.Ordinal)) return true;
    }
    return false;
  }

  public static void SendText(IntPtr owner, string text, int expectedPid, long expectedStartedAt, string leasePropertyName, long expectedLeaseId) {
    if (!IsWindow(owner)) throw new InvalidOperationException("WINDOW_SEND_TEXT_WINDOW_NOT_FOUND");
    IntPtr target = FindEditChild(owner);
    if (target == IntPtr.Zero) throw new InvalidOperationException("WINDOW_SEND_TEXT_NO_EDIT_CHILD");

    EnsureOwnedTarget(owner, target, expectedPid, expectedStartedAt, leasePropertyName, expectedLeaseId);
    SetFocus(target);
    System.Threading.Thread.Sleep(40);
    EnsureOwnedTarget(owner, target, expectedPid, expectedStartedAt, leasePropertyName, expectedLeaseId);

    foreach (char c in text) {
      if (c == '\\r') continue;
      EnsureOwnedTarget(owner, target, expectedPid, expectedStartedAt, leasePropertyName, expectedLeaseId);
      int code = (c == '\\n') ? 13 : (int)c;
      SendMessage(target, WM_CHAR, new IntPtr(code), new IntPtr(1));
      System.Threading.Thread.Sleep(2);
    }

    if (!WaitForTextSuffix(owner, target, text, expectedPid, expectedStartedAt, leasePropertyName, expectedLeaseId)) {
      throw new InvalidOperationException("WINDOW_SEND_TEXT_VERIFY_FAILED");
    }
  }
}
"@`

  private static readonly HELPER_WINDOW_ACTIONS = WindowManager.HELPER_ADD_TYPE.replace(
    'private delegate bool EnumChildProc',
    'public delegate bool EnumChildProc'
  )

  // scanWindows 用的 C# 代码块（缓存避免源码重复；PowerShell 每次仍是新进程）
  private static readonly HELPER_WINDOW_ENUMERATOR = `Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;
public class WindowEnumerator {
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);
  [DllImport("user32.dll")] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static string GetWindows() {
    Console.OutputEncoding = System.Text.Encoding.UTF8;
    var result = new List<string>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int length = GetWindowTextLength(hWnd);
      if (length == 0) return true;
      StringBuilder title = new StringBuilder(length + 1);
      GetWindowText(hWnd, title, title.Capacity);
      StringBuilder className = new StringBuilder(256);
      GetClassName(hWnd, className, className.Capacity);
      RECT rect; GetWindowRect(hWnd, out rect);
      uint pid; GetWindowThreadProcessId(hWnd, out pid);
      long startedAt = 0;
      try { startedAt = new DateTimeOffset(System.Diagnostics.Process.GetProcessById((int)pid).StartTime).ToUnixTimeMilliseconds(); } catch {}
      uint finalPid; GetWindowThreadProcessId(hWnd, out finalPid);
      if (finalPid != pid) return true;
      bool isMinimized = IsIconic(hWnd);
      result.Add(string.Format("{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}|{8}|{9}",
        hWnd.ToInt64(),
        title.ToString().Replace("|", " "),
        className.ToString(),
        pid, rect.Left, rect.Top,
        rect.Right - rect.Left,
        rect.Bottom - rect.Top,
        isMinimized ? 1 : 0,
        startedAt));
      return true;
    }, IntPtr.Zero);
    return string.Join("\\n", result);
  }
}
"@`

  constructor(
    powerShellGateway: PowerShellGateway = getPowerShellGateway(),
    win32WindowEnumerator: Win32WindowEnumeratorLike = new Win32WindowEnumerator()
  ) {
    this.powerShellGateway = powerShellGateway
    this.win32WindowEnumerator = win32WindowEnumerator
    this.store = new Store<WindowLayoutData>({
      name: 'devhub-window-layouts',
      schema: layoutSchema
    })
    this.loadFromDisk()
  }

  private executePowerShell<T = string>(
    script: string,
    options: {
      input?: string
      label: string
      maxBuffer?: number
      parser?: (stdout: string) => T
      timeoutMs?: number
    }
  ): Promise<T> {
    return this.powerShellGateway.execute(script, {
      encoding: 'utf8',
      executionPolicyBypass: true,
      killOnTimeout: true,
      input: options.input,
      label: `window-manager:${options.label}`,
      maxBuffer: options.maxBuffer,
      nonInteractive: false,
      parser: options.parser,
      timeoutMs: options.timeoutMs ?? 15000,
      windowsHide: true
    })
  }

  private executeWindowHelper<T = string>(
    helperCommand: string,
    options: {
      input?: string
      label: string
      maxBuffer?: number
      parser?: (stdout: string) => T
      timeoutMs?: number
      exactTarget?: ExactWindowActionIdentity
    }
  ): Promise<T> {
    const exactTargetGuard = this.buildExactWindowActionGuard(options.exactTarget)
    const script = `$OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${WindowManager.HELPER_WINDOW_ACTIONS}; ${exactTargetGuard}${helperCommand}`
    return this.executePowerShell(script, options)
  }

  private buildExactWindowActionGuard(target?: ExactWindowActionIdentity): string {
    if (!target) return ''
    if (!validateHwnd(target.hwnd)) throw new Error(`Invalid exact hwnd: ${target.hwnd}`)
    if (!validatePid(target.ownerPid)) throw new Error(`Invalid exact owner pid: ${target.ownerPid}`)
    if (!Number.isSafeInteger(target.windowLeaseId) || target.windowLeaseId <= 0) {
      throw new Error(`Invalid exact windowLeaseId: ${target.windowLeaseId}`)
    }
    if (
      target.ownerProcessStartedAt !== undefined
      && (!Number.isSafeInteger(target.ownerProcessStartedAt) || target.ownerProcessStartedAt <= 0)
    ) {
      throw new Error(`Invalid exact processStartedAt: ${target.ownerProcessStartedAt}`)
    }

    const exactHwnd = Math.floor(Number(target.hwnd))
    const exactPid = Math.floor(Number(target.ownerPid))
    const leasePropertyName = target.windowLeasePropertyName
      ?? this.win32WindowEnumerator.getWindowLeasePropertyName?.()
    if (!leasePropertyName) throw new Error('WINDOW_INCARNATION_GUARD_UNAVAILABLE')
    const leaseGuard = `$actualLease=[WindowHelper]::GetProp($exactTarget, '${escapePowerShellSingleQuotedString(leasePropertyName)}').ToInt64(); if($actualLease -ne [Int64]${target.windowLeaseId}){throw 'WINDOW_INCARNATION_MISMATCH'}; `
    const generationGuard = target.ownerProcessStartedAt === undefined
      ? ''
      : `$ownerProcess=[System.Diagnostics.Process]::GetProcessById([int]$actualPid); $actualStartedAt=([DateTimeOffset]$ownerProcess.StartTime).ToUnixTimeMilliseconds(); if($actualStartedAt -ne [Int64]${target.ownerProcessStartedAt}){throw 'WINDOW_TASK_GENERATION_CHANGED'}; `
    const titleGuard = target.expectedTitle === undefined
      ? ''
      : String.raw`$actualTitle=New-Object System.Text.StringBuilder 1024; [void][WindowHelper]::GetWindowText($exactTarget,$actualTitle,$actualTitle.Capacity); $actualTitleValue=(($actualTitle.ToString() -replace '[\x00-\x1F\x7F]',' ') -replace '\s+',' ').Trim(); if($actualTitleValue -cne '${escapePowerShellSingleQuotedString(target.expectedTitle)}'){throw 'WINDOW_FINGERPRINT_MISMATCH'}; `
    const classGuard = target.expectedClassName === undefined
      ? ''
      : String.raw`$actualClass=New-Object System.Text.StringBuilder 256; [void][WindowHelper]::GetClassName($exactTarget,$actualClass,$actualClass.Capacity); $actualClassValue=(($actualClass.ToString() -replace '[\x00-\x1F\x7F]',' ') -replace '\s+',' ').Trim(); if($actualClassValue -cne '${escapePowerShellSingleQuotedString(target.expectedClassName)}'){throw 'WINDOW_FINGERPRINT_MISMATCH'}; `
    return `$exactTarget=[IntPtr]${exactHwnd}; if(-not [WindowHelper]::IsWindow($exactTarget)){throw 'WINDOW_ACTION_WINDOW_NOT_FOUND'}; ${leaseGuard}[uint32]$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($exactTarget,[ref]$actualPid); if($actualPid -ne ${exactPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; ${generationGuard}${titleGuard}${classGuard}${leaseGuard}$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($exactTarget,[ref]$actualPid); if($actualPid -ne ${exactPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
  }

  private static normalizeFingerprintValue(value: string): string {
    return value.replace(/\s+/g, ' ').trim().toLowerCase()
  }

  private createWindowFingerprint(windowInfo: WindowInfo, existingHashes = new Set<string>()): WindowFingerprint {
    const normalizedTitle = normalizeExternalWindowTitle(windowInfo.title) ?? windowInfo.title.trim()
    const titleValue = normalizedTitle.slice(0, 96)
    const classNameHint = windowInfo.className?.trim() || undefined
    const processName = windowInfo.processName || `PID:${windowInfo.pid}`
    const titlePattern = {
      kind: 'prefix' as const,
      value: titleValue
    }
    const hashBase = {
      processName: WindowManager.normalizeFingerprintValue(processName),
      titlePattern: {
        kind: titlePattern.kind,
        value: WindowManager.normalizeFingerprintValue(titlePattern.value)
      },
      classNameHint: classNameHint ? WindowManager.normalizeFingerprintValue(classNameHint) : ''
    }
    const baseHash = createHash('sha1').update(JSON.stringify(hashBase)).digest('hex').slice(0, 16)
    const hashKey = existingHashes.has(baseHash) ? `${baseHash}-${windowInfo.hwnd}` : baseHash
    existingHashes.add(hashKey)

    return {
      processName,
      titlePattern,
      classNameHint,
      hashKey,
      createdAt: Date.now()
    }
  }

  getWindowFingerprintHash(windowInfo: WindowInfo): string {
    return this.createWindowFingerprint(windowInfo).hashKey
  }

  private ensureGroupFingerprints(group: WindowGroup): WindowFingerprint[] {
    const persisted = group.memberFingerprints?.filter(fp => fp.hashKey && fp.processName) ?? []
    if (persisted.length > 0) return persisted

    const hashes = new Set<string>()
    const fingerprints = group.windows.map(windowInfo => this.createWindowFingerprint(windowInfo, hashes))
    group.memberFingerprints = fingerprints
    return fingerprints
  }

  private scoreFingerprintMatch(fingerprint: WindowFingerprint, windowInfo: WindowInfo): number | null {
    const expectedProcess = WindowManager.normalizeFingerprintValue(fingerprint.processName)
    const actualProcess = WindowManager.normalizeFingerprintValue(windowInfo.processName)
    if (expectedProcess !== actualProcess) return null

    let score = 0.45
    const expectedClass = fingerprint.classNameHint ? WindowManager.normalizeFingerprintValue(fingerprint.classNameHint) : ''
    const actualClass = WindowManager.normalizeFingerprintValue(windowInfo.className)
    if (expectedClass && expectedClass === actualClass) {
      score += 0.20
    } else if (!expectedClass) {
      score += 0.05
    }

    const normalizedTitle = normalizeExternalWindowTitle(windowInfo.title) ?? windowInfo.title
    const actualTitle = WindowManager.normalizeFingerprintValue(normalizedTitle)
    const expectedTitle = WindowManager.normalizeFingerprintValue(fingerprint.titlePattern.value)
    if (!expectedTitle) return score

    if (fingerprint.titlePattern.kind === 'exact' && actualTitle === expectedTitle) {
      score += 0.30
    } else if (fingerprint.titlePattern.kind === 'prefix' && actualTitle.startsWith(expectedTitle)) {
      score += 0.30
    } else if (fingerprint.titlePattern.kind === 'regex') {
      try {
        if (new RegExp(fingerprint.titlePattern.value, 'i').test(windowInfo.title)) score += 0.30
      } catch {
        return score
      }
    } else if (actualTitle.includes(expectedTitle.slice(0, 32))) {
      score += 0.15
    }

    return Math.min(score, 0.95)
  }

  private resolveGroup(group: WindowGroup): WindowGroup {
    const fingerprints = this.ensureGroupFingerprints(group)
    const matchedHwnds = new Set<number>()
    const resolvedWindows: WindowInfo[] = []
    const resolvedMembership: WindowGroupMembership[] = []
    const report: HwndResolutionReport = {
      groupId: group.id,
      resolvedAt: Date.now(),
      matched: [],
      unmatched: [],
      ambiguous: []
    }

    for (const fingerprint of fingerprints) {
      const candidates = Array.from(this.windows.values())
        .filter(windowInfo => !matchedHwnds.has(windowInfo.hwnd))
        .map(windowInfo => ({ windowInfo, score: this.scoreFingerprintMatch(fingerprint, windowInfo) }))
        .filter((candidate): candidate is { windowInfo: WindowInfo; score: number } =>
          candidate.score !== null && candidate.score >= 0.60
        )
        .sort((a, b) => b.score - a.score)

      if (candidates.length === 0) {
        report.unmatched.push(fingerprint.hashKey)
        continue
      }

      const bestScore = candidates[0].score
      const topCandidates = candidates.filter(candidate => Math.abs(candidate.score - bestScore) < 0.001)
      if (topCandidates.length > 1) {
        report.ambiguous.push({
          fingerprintHash: fingerprint.hashKey,
          candidates: topCandidates.map(candidate => candidate.windowInfo.hwnd)
        })
      }

      const chosen = candidates[0]
      matchedHwnds.add(chosen.windowInfo.hwnd)
      resolvedWindows.push(chosen.windowInfo)
      resolvedMembership.push({
        groupId: group.id,
        hwnd: chosen.windowInfo.hwnd,
        resolvedFromFingerprintHash: fingerprint.hashKey,
        lastResolvedAt: report.resolvedAt,
        confidence: chosen.score
      })
      report.matched.push({
        fingerprintHash: fingerprint.hashKey,
        hwnd: chosen.windowInfo.hwnd,
        confidence: chosen.score
      })
    }

    return {
      ...group,
      windows: resolvedWindows,
      memberFingerprints: fingerprints,
      resolvedMembership,
      resolutionReport: report
    }
  }

  private async getResolvedGroupForAction(groupId: string): Promise<WindowGroup | null> {
    const group = this.groups.get(groupId)
    if (!group) return null
    if (this.windows.size === 0) {
      await this.scanWindows()
    }
    return this.resolveGroup(group)
  }

  private cloneRect(rect: WindowInfo['rect']): WindowInfo['rect'] {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }

  private getDisplayScaleFactor(display: Display): number {
    return Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1
  }

  private findOwnedBrowserWindowByHwnd(hwnd: number, allowTitleFallback = true): BrowserWindow | null {
    const cachedTitle = this.windows.get(hwnd)?.title ?? null
    return BrowserWindow.getAllWindows().find((candidate) => {
      if (candidate.isDestroyed()) return false
      if (readNativeWindowHandleValue(candidate.getNativeWindowHandle()) === hwnd) return true
      return allowTitleFallback && cachedTitle !== null && candidate.getTitle() === cachedTitle
    }) ?? null
  }

  private getPhysicalDisplayBounds(display: Display): WindowInfo['rect'] {
    const scaleFactor = this.getDisplayScaleFactor(display)
    return {
      x: Math.round(display.bounds.x * scaleFactor),
      y: Math.round(display.bounds.y * scaleFactor),
      width: Math.round(display.bounds.width * scaleFactor),
      height: Math.round(display.bounds.height * scaleFactor)
    }
  }

  private getDisplayForNativeRect(rect: WindowInfo['rect']): Display {
    const displays = screen.getAllDisplays()
    const primaryDisplay = screen.getPrimaryDisplay()
    const centerX = rect.x + rect.width / 2
    const centerY = rect.y + rect.height / 2
    return displays.find(display => {
      const bounds = this.getPhysicalDisplayBounds(display)
      return centerX >= bounds.x &&
        centerX <= bounds.x + bounds.width &&
        centerY >= bounds.y &&
        centerY <= bounds.y + bounds.height
    }) ?? primaryDisplay
  }

  private normalizeNativeRect(rect: WindowInfo['rect']): WindowInfo['rect'] {
    const display = this.getDisplayForNativeRect(rect)
    const scaleFactor = this.getDisplayScaleFactor(display)
    if (scaleFactor === 1) return this.cloneRect(rect)
    const physicalBounds = this.getPhysicalDisplayBounds(display)
    return {
      x: Math.round(display.bounds.x + ((rect.x - physicalBounds.x) / scaleFactor)),
      y: Math.round(display.bounds.y + ((rect.y - physicalBounds.y) / scaleFactor)),
      width: Math.max(0, Math.round(rect.width / scaleFactor)),
      height: Math.max(0, Math.round(rect.height / scaleFactor))
    }
  }

  private hydrateSnapshot(snapshot: WindowLayoutSnapshot, restorePoint: boolean): WindowLayoutSnapshot {
    const createdAt = typeof snapshot.createdAt === 'number' ? snapshot.createdAt : new Date(snapshot.createdAt).getTime()
    const updatedAt = typeof snapshot.updatedAt === 'number' ? snapshot.updatedAt : new Date(snapshot.updatedAt).getTime()
    return {
      ...snapshot,
      createdAt,
      updatedAt,
      restorePoint,
      items: Array.isArray(snapshot.items)
        ? snapshot.items.map((item, index) => ({
          ...item,
          fingerprintHash: item.fingerprintHash || item.windowFingerprint?.hashKey || `${snapshot.id}_${index}`,
          rect: this.cloneRect(item.rect),
          zOrderIdx: typeof item.zOrderIdx === 'number' ? item.zOrderIdx : index,
          state: item.state ?? 'normal'
        }))
        : []
    }
  }

  private createSnapshotFromWindows(
    name: string,
    description: string | undefined,
    windows: WindowInfo[],
    restorePoint: boolean,
    monitorId?: number
  ): WindowLayoutSnapshot {
    const now = Date.now()
    const hashes = new Set<string>()
    const items: WindowLayoutSnapshotItem[] = windows.map((windowInfo, index) => {
      const fingerprint = this.createWindowFingerprint(windowInfo, hashes)
      return {
        fingerprintHash: fingerprint.hashKey,
        windowFingerprint: fingerprint,
        hwnd: windowInfo.hwnd,
        processName: windowInfo.processName,
        titlePattern: windowInfo.title,
        className: windowInfo.className || undefined,
        rect: this.cloneRect(windowInfo.rect),
        zOrderIdx: index,
        state: windowInfo.isMinimized ? 'minimized' : 'normal'
      }
    })

    return {
      id: `${restorePoint ? 'restore' : 'snapshot'}_${now}_${randomUUID().slice(0, 8)}`,
      name,
      description,
      createdAt: now,
      updatedAt: now,
      monitorId,
      items,
      restorePoint
    }
  }

  private saveRestorePointFromWindows(windows: WindowInfo[], monitorId?: number): string | undefined {
    if (windows.length === 0) return undefined
    const restorePoint = this.createSnapshotFromWindows('恢复点', '自动保存的布局应用前位置', windows, true, monitorId)
    this.restorePoints = [restorePoint, ...this.restorePoints]
      .filter((snapshot, index, snapshots) => snapshots.findIndex(candidate => candidate.id === snapshot.id) === index)
      .slice(0, 20)
    this.lastRestorePointId = restorePoint.id
    this.scheduleSave()
    return restorePoint.id
  }

  private scoreSnapshotItemMatch(item: WindowLayoutSnapshotItem, windowInfo: WindowInfo): number | null {
    if (item.windowFingerprint) {
      return this.scoreFingerprintMatch(item.windowFingerprint, windowInfo)
    }

    if (WindowManager.normalizeFingerprintValue(item.processName) !== WindowManager.normalizeFingerprintValue(windowInfo.processName)) {
      return null
    }

    let score = 0.45
    if (item.className && WindowManager.normalizeFingerprintValue(item.className) === WindowManager.normalizeFingerprintValue(windowInfo.className)) {
      score += 0.20
    }

    const expectedTitle = WindowManager.normalizeFingerprintValue(item.titlePattern)
    const actualTitle = WindowManager.normalizeFingerprintValue(normalizeExternalWindowTitle(windowInfo.title) ?? windowInfo.title)
    if (expectedTitle && (actualTitle.startsWith(expectedTitle.slice(0, 96)) || actualTitle.includes(expectedTitle.slice(0, 32)))) {
      score += 0.30
    }

    return Math.min(score, 0.95)
  }

  private resolveSnapshotTargets(snapshot: WindowLayoutSnapshot, currentWindows: WindowInfo[]): Array<{ hwnd: number; rect: WindowInfo['rect'] }> {
    const matchedHwnds = new Set<number>()
    const targets: Array<{ hwnd: number; rect: WindowInfo['rect'] }> = []

    for (const item of snapshot.items) {
      const candidates = currentWindows
        .filter(windowInfo => !matchedHwnds.has(windowInfo.hwnd))
        .map(windowInfo => ({ windowInfo, score: this.scoreSnapshotItemMatch(item, windowInfo) }))
        .filter((candidate): candidate is { windowInfo: WindowInfo; score: number } =>
          candidate.score !== null && candidate.score >= 0.60
        )
        .sort((a, b) => b.score - a.score)

      const chosen = candidates[0]
      if (!chosen) continue
      matchedHwnds.add(chosen.windowInfo.hwnd)
      targets.push({ hwnd: chosen.windowInfo.hwnd, rect: this.cloneRect(item.rect) })
    }

    return targets
  }

  private getMonitorRect(monitorId?: number): WindowInfo['rect'] | null {
    const displays = screen.getAllDisplays()
    const primaryDisplay = screen.getPrimaryDisplay()
    const display = monitorId === undefined
      ? primaryDisplay
      : displays.find(candidate => candidate.id === monitorId) ?? null
    if (!display) return null
    return {
      x: display.workArea.x,
      y: display.workArea.y,
      width: display.workArea.width,
      height: display.workArea.height
    }
  }

  private calculateLayoutRects(preset: TilePreset, count: number, monitorId?: number): WindowInfo['rect'][] {
    if (count <= 0) return []
    const monitor = this.getMonitorRect(monitorId)
    if (!monitor) return []

    if (preset === 'cascade') {
      const width = Math.floor(monitor.width * 0.6)
      const height = Math.floor(monitor.height * 0.6)
      return Array.from({ length: count }, (_, index) => ({
        x: monitor.x + index * 30,
        y: monitor.y + index * 30,
        width,
        height
      }))
    }

    if (preset === 'stack-center') {
      const width = Math.floor(monitor.width * 0.65)
      const height = Math.floor(monitor.height * 0.65)
      const x = monitor.x + Math.floor((monitor.width - width) / 2)
      const y = monitor.y + Math.floor((monitor.height - height) / 2)
      return Array.from({ length: count }, () => ({ x, y, width, height }))
    }

    const gridByPreset: Record<TilePreset, { cols: number; rows: number } | null> = {
      'tile-2x2': { cols: 2, rows: 2 },
      'tile-3x3': { cols: 3, rows: 3 },
      'tile-3x2': { cols: 3, rows: 2 },
      'tile-horizontal': { cols: count, rows: 1 },
      'tile-vertical': { cols: 1, rows: count },
      'tile-auto': null,
      cascade: null,
      'stack-center': null
    }
    const grid = gridByPreset[preset]
    const cols = grid?.cols ?? Math.ceil(Math.sqrt(count))
    const rows = grid?.rows ?? Math.ceil(count / cols)
    const cellWidth = Math.floor(monitor.width / cols)
    const cellHeight = Math.floor(monitor.height / rows)

    return Array.from({ length: count }, (_, index) => {
      const col = index % cols
      const row = Math.floor(index / cols)
      return {
        x: monitor.x + col * cellWidth,
        y: monitor.y + row * cellHeight,
        width: cellWidth,
        height: cellHeight
      }
    })
  }

  private toApplyResultError(error: LayoutErrorCode, message?: string): ApplyLayoutResult {
    return { ok: false, applied: [], failed: [{ hwnd: 0, error, message }] }
  }

  private loadFromDisk(): void {
    try {
      const savedLayouts = this.store.get('layouts', [])
      this.layouts = savedLayouts.map(l => ({
        ...l,
        createdAt: typeof l.createdAt === 'number' ? l.createdAt : new Date(l.createdAt).getTime(),
        updatedAt: typeof l.updatedAt === 'number' ? l.updatedAt : new Date(l.updatedAt).getTime()
      }))

      const savedSnapshots = this.store.get('layoutSnapshots', [])
      this.layoutSnapshots = savedSnapshots.map(snapshot => this.hydrateSnapshot(snapshot, false))
      const savedRestorePoints = this.store.get('restorePoints', [])
      this.restorePoints = savedRestorePoints.map(snapshot => this.hydrateSnapshot(snapshot, true))
      const savedRestorePointId = this.store.get('lastRestorePointId', '')
      this.lastRestorePointId = savedRestorePointId || null

      const savedGroups = this.store.get('groups', [])
      for (const group of savedGroups) {
        const createdAt = typeof group.createdAt === 'number' ? group.createdAt : new Date(group.createdAt).getTime()
        const updatedAt = typeof group.updatedAt === 'number'
          ? group.updatedAt
          : group.updatedAt
            ? new Date(group.updatedAt).getTime()
            : createdAt
        const hydratedGroup: WindowGroup = {
          ...group,
          windows: Array.isArray(group.windows) ? group.windows : [],
          createdAt,
          updatedAt,
          colorTag: group.colorTag ?? 'blue',
          kind: group.kind ?? 'user'
        }
        this.ensureGroupFingerprints(hydratedGroup)
        this.groups.set(hydratedGroup.id, hydratedGroup)
      }

      const savedFavorites = this.store.get('favorites', [])
      this.favorites.clear()
      for (const favorite of savedFavorites) {
        if (!favorite?.fingerprintHash || !favorite?.id) continue
        this.favorites.set(favorite.fingerprintHash, {
          ...favorite,
          createdAt: typeof favorite.createdAt === 'number' ? favorite.createdAt : new Date(favorite.createdAt).getTime(),
          updatedAt: typeof favorite.updatedAt === 'number' ? favorite.updatedAt : new Date(favorite.updatedAt).getTime()
        })
      }
    } catch (error) {
      console.error('Failed to load window layouts:', error)
    }
  }

  private scheduleSave(): void {
    if (this.saveTimeout) {
      clearTimeout(this.saveTimeout)
    }
    this.saveTimeout = setTimeout(() => {
      this.saveToDisk()
    }, 500)
  }

  private saveToDisk(): void {
    try {
      this.store.set('layouts', this.layouts)
      this.store.set('groups', Array.from(this.groups.values()))
      this.store.set('layoutSnapshots', this.layoutSnapshots)
      this.store.set('restorePoints', this.restorePoints)
      if (this.lastRestorePointId) {
        this.store.set('lastRestorePointId', this.lastRestorePointId)
      }
      this.store.set('favorites', Array.from(this.favorites.values()))
    } catch (error) {
      console.error('Failed to save window layouts:', error)
    }
  }

  async scanWindows(includeSystemWindows = false): Promise<ServiceResult<WindowInfo[]>> {
    const inventoryScan = this.windowScanInFlight ?? this.scanWindowInventory()
    if (this.windowScanInFlight === null) {
      this.windowScanInFlight = inventoryScan
      const clear = (): void => {
        if (this.windowScanInFlight === inventoryScan) this.windowScanInFlight = null
      }
      void inventoryScan.then(clear, clear)
    }

    const result = await inventoryScan
    if (!result.success || !result.data) return result
    return {
      ...result,
      data: includeSystemWindows
        ? result.data
        : result.data.filter(window => !window.isSystemWindow)
    }
  }

  private async scanWindowInventory(): Promise<ServiceResult<WindowInfo[]>> {
    try {
      let parsedWindows: NativeWindowSnapshot[] | null = null

      if (process.platform === 'win32') {
        const nativeScan = await this.win32WindowEnumerator.enumerateVisibleWindows()
        if (nativeScan.success && nativeScan.data) {
          parsedWindows = nativeScan.data
        } else if (nativeScan.error && nativeScan.error !== 'WIN32_NATIVE_UNSUPPORTED_PLATFORM') {
          console.warn('scanWindows: native Koffi EnumWindows unavailable, falling back to PowerShell:', nativeScan.error)
        }
      }

      if (parsedWindows === null) {
        // 端到端 UTF-8 编码链路：PowerShell $OutputEncoding + [Console]::OutputEncoding + C# Console.OutputEncoding
        // 使用管道分隔文本格式（避免 JSON 转义在多层嵌入中的复杂性）
        const script = `$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
${WindowManager.HELPER_WINDOW_ENUMERATOR}
[WindowEnumerator]::GetWindows()`

        const stdout = await this.executePowerShell(script, {
          label: 'scan-windows',
          maxBuffer: 10 * 1024 * 1024
        })

        parsedWindows = this.parsePowerShellWindowRows(stdout)
      }

      const windows: WindowInfo[] = []
      const nextWindows = new Map<number, WindowInfo>()

      // 第一遍：收集唯一 PID
      const uniquePids = new Set<number>()
      for (const parsedWindow of parsedWindows) {
        uniquePids.add(parsedWindow.pid)
      }

      // The native window inventory is fast, but spawning PowerShell only to
      // re-read unchanged process names makes every warm refresh take seconds.
      // Reuse the prior lookup result only while the same live HWND is still
      // owned by the same PID. This includes a truthful PID fallback: retrying
      // an inaccessible owner on every warm scan would spawn PowerShell on the
      // refresh critical path without producing any new information.
      const pidNameMap = new Map<number, string>()
      for (const parsedWindow of parsedWindows) {
        if (parsedWindow.processName) {
          pidNameMap.set(parsedWindow.pid, parsedWindow.processName)
          continue
        }
        const previous = this.windows.get(parsedWindow.hwnd)
        if (
          previous?.pid === parsedWindow.pid
          && Number.isSafeInteger(previous.ownerProcessStartedAt)
          && Number.isSafeInteger(parsedWindow.ownerProcessStartedAt)
          && previous.ownerProcessStartedAt === parsedWindow.ownerProcessStartedAt
        ) {
          pidNameMap.set(parsedWindow.pid, previous.processName)
        }
      }
      const missingProcessNames = [...uniquePids].filter(pid => !pidNameMap.has(pid))
      const resolvedProcessNames = await this.batchGetProcessNames(missingProcessNames)
      for (const [pid, processName] of resolvedProcessNames) pidNameMap.set(pid, processName)

      // 第二遍：构建 WindowInfo 对象（含系统窗口标记与过滤）
      for (const pw of parsedWindows) {
        const isSystem = SYSTEM_WINDOW_CLASSNAMES.has(pw.className)

        const windowInfo: WindowInfo = {
          hwnd: pw.hwnd,
          title: pw.title,
          processName: pidNameMap.get(pw.pid) || `PID:${pw.pid}`,
          pid: pw.pid,
          className: pw.className,
          rect: this.normalizeNativeRect({ x: pw.x, y: pw.y, width: pw.width, height: pw.height }),
          isVisible: true,
          isMinimized: pw.isMinimized,
          isSystemWindow: isSystem
        }
        if (Number.isSafeInteger(pw.ownerProcessStartedAt) && Number(pw.ownerProcessStartedAt) > 0) {
          windowInfo.ownerProcessStartedAt = Number(pw.ownerProcessStartedAt)
          windowInfo.fingerprintHash = this.getWindowFingerprintHash(windowInfo)
        }
        if (Number.isSafeInteger(pw.windowLeaseId) && Number(pw.windowLeaseId) > 0) {
          windowInfo.windowLeaseId = Number(pw.windowLeaseId)
        }

        nextWindows.set(pw.hwnd, windowInfo)
        windows.push(windowInfo)
      }

      // Identity validation must never observe a half-built or caller-filtered cache.
      // Keep the authoritative visible-window inventory intact and filter only the response.
      this.windows = nextWindows
      return {
        success: true,
        data: windows
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('Failed to scan windows:', error)
      return { success: false, data: [], error: errorMsg }
    }
  }

  /**
   * One-shot native inventory for an explicit recall action.
   * It intentionally includes hidden titled HWNDs, does not spawn PowerShell,
   * and never mutates the periodic visible-window cache.
   */
  async scanWindowsForExplicitRecall(): Promise<ServiceResult<WindowInfo[]>> {
    const enumerateTopLevelWindows = this.win32WindowEnumerator.enumerateTopLevelWindows
    if (process.platform !== 'win32' || !enumerateTopLevelWindows) {
      return { success: false, data: [], error: 'WIN32_EXPLICIT_RECALL_UNAVAILABLE' }
    }

    const result = await enumerateTopLevelWindows.call(this.win32WindowEnumerator)
    if (!result.success || !result.data) {
      return { success: false, data: [], error: result.error ?? 'WIN32_EXPLICIT_RECALL_FAILED' }
    }

    const windows = result.data
      .filter(window => !SYSTEM_WINDOW_CLASSNAMES.has(window.className))
      .map(window => this.windowInfoFromNativeSnapshot(window))

    return { success: true, data: windows }
  }

  private parsePowerShellWindowRows(stdout: string): NativeWindowSnapshot[] {
    const parsedWindows: NativeWindowSnapshot[] = []
    const lines = stdout.trim().split('\n').filter(line => line.trim())

    for (const line of lines) {
      const parts = line.split('|')
      if (parts.length < 9) continue

      const [hwndStr, title, className, pidStr, xStr, yStr, widthStr, heightStr, minimizedStr, startedAtStr] = parts
      const hwnd = parseInt(hwndStr, 10)
      const pid = parseInt(pidStr, 10)
      const ownerProcessStartedAt = Number(startedAtStr)

      if (isNaN(hwnd) || isNaN(pid)) continue

      parsedWindows.push({
        hwnd,
        title: title.trim(),
        className: className.trim(),
        pid,
        ...(Number.isSafeInteger(ownerProcessStartedAt) && ownerProcessStartedAt > 0
          ? { ownerProcessStartedAt }
          : {}),
        x: parseInt(xStr, 10) || 0,
        y: parseInt(yStr, 10) || 0,
        width: parseInt(widthStr, 10) || 0,
        height: parseInt(heightStr, 10) || 0,
        isMinimized: minimizedStr.trim() === '1'
      })
    }

    return parsedWindows
  }

  async getWindowProcessId(hwnd: number): Promise<ServiceResult<number>> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    const getWindowProcessId = this.win32WindowEnumerator.getWindowProcessId
    if (!getWindowProcessId) {
      return { success: false, error: 'WINDOW_IDENTITY_VERIFICATION_UNAVAILABLE' }
    }
    try {
      return await getWindowProcessId.call(this.win32WindowEnumerator, Math.floor(Number(hwnd)))
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private windowInfoFromNativeSnapshot(snapshot: NativeWindowSnapshot): WindowInfo {
    const windowInfo: WindowInfo = {
      hwnd: snapshot.hwnd,
      title: snapshot.title,
      processName: snapshot.processName ?? `PID:${snapshot.pid}`,
      pid: snapshot.pid,
      className: snapshot.className,
      rect: this.normalizeNativeRect({
        x: snapshot.x,
        y: snapshot.y,
        width: snapshot.width,
        height: snapshot.height
      }),
      isVisible: snapshot.isVisible !== false,
      isMinimized: snapshot.isMinimized,
      isSystemWindow: SYSTEM_WINDOW_CLASSNAMES.has(snapshot.className)
    }
    if (Number.isSafeInteger(snapshot.ownerProcessStartedAt) && Number(snapshot.ownerProcessStartedAt) > 0) {
      windowInfo.ownerProcessStartedAt = Number(snapshot.ownerProcessStartedAt)
      windowInfo.fingerprintHash = this.getWindowFingerprintHash(windowInfo)
    }
    if (Number.isSafeInteger(snapshot.windowLeaseId) && Number(snapshot.windowLeaseId) > 0) {
      windowInfo.windowLeaseId = Number(snapshot.windowLeaseId)
    }
    return windowInfo
  }

  async verifyExactWindowTarget(target: ExactWindowActionIdentity): Promise<ServiceResult<VerifiedExactWindowTarget>> {
    if (!validateHwnd(target.hwnd) || !validatePid(target.ownerPid)) {
      return { success: false, error: 'E_STALE:window identity changed' }
    }
    if (!target.fingerprintHash) {
      return { success: false, error: 'E_STALE:window fingerprint unavailable' }
    }
    if (!Number.isSafeInteger(target.windowLeaseId) || target.windowLeaseId <= 0) {
      return { success: false, error: 'E_NOT_READY:window incarnation lease unavailable' }
    }
    const windowLeasePropertyName = this.win32WindowEnumerator.getWindowLeasePropertyName?.()
    if (!windowLeasePropertyName) {
      return { success: false, error: 'E_NOT_READY:window incarnation guard unavailable' }
    }
    const getWindowSnapshot = this.win32WindowEnumerator.getWindowSnapshot
    if (!getWindowSnapshot) {
      return { success: false, error: 'E_NOT_READY:live window identity verification unavailable' }
    }

    let snapshotResult: ServiceResult<NativeWindowSnapshot>
    try {
      snapshotResult = await getWindowSnapshot.call(this.win32WindowEnumerator, Math.floor(Number(target.hwnd)))
    } catch (error) {
      return { success: false, error: `E_NOT_READY:${error instanceof Error ? error.message : String(error)}` }
    }
    if (!snapshotResult.success || !snapshotResult.data) {
      const reason = snapshotResult.error ?? 'WINDOW_IDENTITY_UNAVAILABLE'
      const code = /NOT_FOUND|not found/i.test(reason) ? 'E_STALE' : 'E_NOT_READY'
      return { success: false, error: `${code}:${reason}` }
    }

    const liveWindow = this.windowInfoFromNativeSnapshot(snapshotResult.data)
    if (liveWindow.pid !== target.ownerPid || liveWindow.hwnd !== target.hwnd) {
      return { success: false, error: 'E_STALE:window owner changed' }
    }
    if (liveWindow.windowLeaseId !== target.windowLeaseId) {
      return { success: false, error: 'E_STALE:window incarnation changed' }
    }
    const expectedOwnerStartedAt = target.ownerProcessStartedAt
    if (
      !Number.isSafeInteger(expectedOwnerStartedAt)
      || Number(expectedOwnerStartedAt) <= 0
      || !Number.isSafeInteger(liveWindow.ownerProcessStartedAt)
      || liveWindow.ownerProcessStartedAt !== Number(expectedOwnerStartedAt)
    ) {
      return { success: false, error: 'E_STALE:window owner generation changed' }
    }
    if (
      this.getWindowFingerprintHash(liveWindow) !== target.fingerprintHash
      || (target.expectedTitle !== undefined && liveWindow.title !== target.expectedTitle)
      || (target.expectedClassName !== undefined && liveWindow.className !== target.expectedClassName)
      || (target.expectedProcessName !== undefined && liveWindow.processName !== target.expectedProcessName)
    ) {
      return { success: false, error: 'E_STALE:window fingerprint changed' }
    }
    if (target.rect && (
      target.rect.x !== liveWindow.rect.x
      || target.rect.y !== liveWindow.rect.y
      || target.rect.width !== liveWindow.rect.width
      || target.rect.height !== liveWindow.rect.height
    )) {
      return { success: false, error: 'E_STALE:window rect changed' }
    }

    return {
      success: true,
      data: {
        target: {
          ...target,
          windowLeasePropertyName,
          expectedTitle: liveWindow.title,
          expectedClassName: liveWindow.className,
          expectedProcessName: liveWindow.processName,
          rect: this.cloneRect(liveWindow.rect)
        },
        window: liveWindow,
        nativeRect: {
          x: snapshotResult.data.x,
          y: snapshotResult.data.y,
          width: snapshotResult.data.width,
          height: snapshotResult.data.height
        }
      }
    }
  }

  async focusWindow(
    hwnd: number,
    expectedPid?: number,
    actionGuard?: () => boolean,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (expectedPid !== undefined && !validatePid(expectedPid)) {
      return { success: false, error: `Invalid pid: ${expectedPid}` }
    }

    const safeHwnd = Math.floor(Number(hwnd))
    const safeExpectedPid = expectedPid === undefined ? undefined : Math.floor(Number(expectedPid))
    if (actionGuard?.() === false) {
      return { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
    }
    let nativeError: string | undefined
    const nativeFocus = this.win32WindowEnumerator.focusWindow
    if (nativeFocus) {
      try {
        const expectedIdentity = exactTarget?.expectedTitle !== undefined && exactTarget.expectedClassName !== undefined
          ? {
              title: exactTarget.expectedTitle,
              className: exactTarget.expectedClassName,
              processName: exactTarget.expectedProcessName,
              ownerProcessStartedAt: exactTarget.ownerProcessStartedAt,
              windowLeaseId: exactTarget.windowLeaseId
            }
          : undefined
        const result = actionGuard || expectedIdentity
          ? await nativeFocus.call(this.win32WindowEnumerator, safeHwnd, safeExpectedPid, actionGuard, expectedIdentity)
          : safeExpectedPid === undefined
            ? await nativeFocus.call(this.win32WindowEnumerator, safeHwnd)
            : await nativeFocus.call(this.win32WindowEnumerator, safeHwnd, safeExpectedPid)
        if (result.success) return result
        nativeError = result.error
        if (actionGuard || exactTarget) return result
        if (
          safeExpectedPid !== undefined
          && (nativeError === 'WINDOW_IDENTITY_MISMATCH' || nativeError === 'WINDOW_FOCUS_WINDOW_NOT_FOUND')
        ) return result
      } catch (error) {
        nativeError = error instanceof Error ? error.message : String(error)
        if (actionGuard || exactTarget) {
          return {
            success: false,
            error: actionGuard?.() === false ? 'WINDOW_TASK_GENERATION_CHANGED' : nativeError
          }
        }
      }
    }

    try {
      const verifyOwnerBefore = safeExpectedPid === undefined
        ? ''
        : `[uint32]$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId([IntPtr]${safeHwnd},[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
      const verifyOwnerAfter = safeExpectedPid === undefined
        ? ''
        : `$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId([IntPtr]${safeHwnd},[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
      await this.executeWindowHelper(`${verifyOwnerBefore}[WindowHelper]::Focus([IntPtr]${safeHwnd}); ${verifyOwnerAfter}`, {
        label: 'focus-window',
        exactTarget
      })
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.warn('focusWindow: primary method failed, trying fallback:', errorMsg)
      // Fallback uses a minimal Add-Type surface and still verifies the final foreground HWND.
      try {
        const fallbackOwnerGuard = safeExpectedPid === undefined
          ? ''
          : `[uint32]$actualPid=0; [void][Win32.FocusFallback]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
        const fallbackOwnerRecheck = safeExpectedPid === undefined
          ? ''
          : `$actualPid=0; [void][Win32.FocusFallback]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
        const fallbackCmd = `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();' -Name FocusFallback -Namespace Win32; $target=[IntPtr]${safeHwnd}; if(-not [Win32.FocusFallback]::IsWindow($target)){throw 'WINDOW_FOCUS_WINDOW_NOT_FOUND'}; ${fallbackOwnerGuard}if([Win32.FocusFallback]::IsIconic($target)){[void][Win32.FocusFallback]::ShowWindowAsync($target,9)}; if(-not [Win32.FocusFallback]::IsWindowVisible($target)){[void][Win32.FocusFallback]::ShowWindowAsync($target,5)}; Start-Sleep -Milliseconds 50; if(-not [Win32.FocusFallback]::IsWindowVisible($target)){throw 'WINDOW_FOCUS_SHOW_FAILED'}; ${fallbackOwnerRecheck}$foreground=[Win32.FocusFallback]::GetForegroundWindow(); [uint32]$foregroundProcessId=0; $foregroundThread=if($foreground -ne [IntPtr]::Zero){[Win32.FocusFallback]::GetWindowThreadProcessId($foreground,[ref]$foregroundProcessId)}else{0}; $callerThread=[Win32.FocusFallback]::GetCurrentThreadId(); $attached=$false; try { if($foregroundThread -ne 0 -and $callerThread -ne $foregroundThread){$attached=[Win32.FocusFallback]::AttachThreadInput($callerThread,$foregroundThread,$true)}; [void][Win32.FocusFallback]::BringWindowToTop($target); [void][Win32.FocusFallback]::SetForegroundWindow($target) } finally { if($attached){[void][Win32.FocusFallback]::AttachThreadInput($callerThread,$foregroundThread,$false)} }; for($attempt=0;$attempt -lt 10 -and ([Win32.FocusFallback]::GetForegroundWindow() -ne $target -or -not [Win32.FocusFallback]::IsWindowVisible($target));$attempt++){Start-Sleep -Milliseconds 25}; if([Win32.FocusFallback]::GetForegroundWindow() -ne $target -or -not [Win32.FocusFallback]::IsWindowVisible($target)){throw 'WINDOW_FOCUS_VERIFY_FAILED'}; ${fallbackOwnerRecheck}`
        await this.executePowerShell(fallbackCmd, {
          label: 'focus-window-fallback'
        })
        return { success: true }
      } catch (fallbackError) {
        const fallbackMsg = fallbackError instanceof Error ? fallbackError.message : 'Unknown error'
        console.error('focusWindow: fallback also failed:', fallbackMsg)
        const nativePrefix = nativeError ? `Native: ${nativeError}; ` : ''
        return { success: false, error: `${nativePrefix}Primary: ${errorMsg}; Fallback: ${fallbackMsg}` }
      }
    }
  }

  async focusWindows(hwnds: readonly number[], intervalMs = 150): Promise<WindowFocusBatchResult[]> {
    const validHwnds: number[] = []
    const invalidResults = new Map<number, ServiceResult>()

    for (const hwnd of hwnds) {
      if (!validateHwnd(hwnd)) {
        invalidResults.set(hwnd, { success: false, error: `Invalid hwnd: ${hwnd}` })
        continue
      }
      validHwnds.push(Math.floor(Number(hwnd)))
    }

    if (validHwnds.length === 0) {
      return hwnds.map(hwnd => ({
        hwnd,
        result: invalidResults.get(hwnd) ?? { success: false, error: `Invalid hwnd: ${hwnd}` }
      }))
    }

    const safeIntervalMs = Math.max(0, Math.min(1000, Math.floor(intervalMs)))
    const script = [
      '$OutputEncoding = [System.Text.Encoding]::UTF8',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      WindowManager.HELPER_WINDOW_ACTIONS,
      `$hwnds = @(${validHwnds.join(',')})`,
      `foreach($hwnd in $hwnds){ try { [WindowHelper]::Focus([IntPtr]$hwnd); Write-Output "$hwnd|ok"; Start-Sleep -Milliseconds ${safeIntervalMs} } catch { $message = ($_.Exception.Message -replace '[\\r\\n|]+',' '); Write-Output "$hwnd|failed|$message" } }`
    ].join('; ')

    const stdout = await this.executePowerShell(script, {
      label: 'focus-windows',
      timeoutMs: Math.max(15000, validHwnds.length * Math.max(1000, safeIntervalMs + 500))
    })

    const resultByHwnd = new Map<number, ServiceResult>()
    for (const line of stdout.split(/\r?\n/).map(item => item.trim()).filter(Boolean)) {
      const [hwndRaw, status, ...messageParts] = line.split('|')
      const hwnd = Number.parseInt(hwndRaw, 10)
      if (!validateHwnd(hwnd)) continue
      if (status === 'ok') {
        resultByHwnd.set(hwnd, { success: true })
      } else {
        resultByHwnd.set(hwnd, { success: false, error: messageParts.join('|') || 'focus failed' })
      }
    }

    return hwnds.map(hwnd => {
      const invalid = invalidResults.get(hwnd)
      if (invalid) return { hwnd, result: invalid }
      const safeHwnd = Math.floor(Number(hwnd))
      return {
        hwnd,
        result: resultByHwnd.get(safeHwnd) ?? { success: false, error: 'focus batch did not return a result' }
      }
    })
  }

  async focusWindowGroup(groupId: string): Promise<ServiceResult> {
    const group = await this.getResolvedGroupForAction(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }
    if (group.windows.length === 0) {
      return { success: false, error: 'No live windows resolved for group' }
    }

    for (const window of group.windows) {
      await this.focusWindow(window.hwnd)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return { success: true }
  }

  async moveWindow(
    hwnd: number,
    x: number,
    y: number,
    width: number,
    height: number,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (!validateWindowRect(x, y, width, height)) {
      return { success: false, error: `Invalid window rect: x=${x}, y=${y}, width=${width}, height=${height}` }
    }

    try {
      const safeHwnd = Math.floor(Number(hwnd))
      const safeX = Math.floor(Number(x))
      const safeY = Math.floor(Number(y))
      const safeWidth = Math.floor(Number(width))
      const safeHeight = Math.floor(Number(height))
      const finalExactGuard = this.buildExactWindowActionGuard(exactTarget)
      await this.executeWindowHelper(
        `$hwnd = [IntPtr]${safeHwnd}; if([WindowHelper]::IsIconic($hwnd)){[WindowHelper]::ShowWindow($hwnd,9)}; ${finalExactGuard}$ok = [WindowHelper]::SetWindowPos($hwnd,[IntPtr]::Zero,${safeX},${safeY},${safeWidth},${safeHeight},0x0040); if(-not $ok){ throw 'WIN32_SETPOS_FAILED' }`,
        { label: 'set-window-pos', exactTarget }
      )
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('moveWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async minimizeWindow(hwnd: number, exactTarget?: ExactWindowActionIdentity): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    try {
      await this.executeWindowHelper(`[WindowHelper]::Minimize([IntPtr]${Math.floor(Number(hwnd))})`, {
        label: 'minimize-window',
        exactTarget
      })
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('minimizeWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async maximizeWindow(hwnd: number, exactTarget?: ExactWindowActionIdentity): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    try {
      await this.executeWindowHelper(`[WindowHelper]::Maximize([IntPtr]${Math.floor(Number(hwnd))})`, {
        label: 'maximize-window',
        exactTarget
      })
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('maximizeWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async closeWindow(
    hwnd: number,
    expectedPid?: number,
    expectedProcessStartedAt?: number,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (expectedPid !== undefined && !validatePid(expectedPid)) {
      return { success: false, error: `Invalid pid: ${expectedPid}` }
    }
    if (expectedProcessStartedAt !== undefined && (!Number.isSafeInteger(expectedProcessStartedAt) || expectedProcessStartedAt <= 0)) {
      return { success: false, error: `Invalid processStartedAt: ${expectedProcessStartedAt}` }
    }

    try {
      const safeHwnd = Math.floor(Number(hwnd))
      const ownerGuard = expectedPid === undefined
        ? ''
        : `[uint32]$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${Math.floor(Number(expectedPid))}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
      const generationGuard = expectedProcessStartedAt === undefined
        ? ''
        : `$ownerProcess=[System.Diagnostics.Process]::GetProcessById([int]$actualPid); $actualStartedAt=([DateTimeOffset]$ownerProcess.StartTime).ToUnixTimeMilliseconds(); if($actualStartedAt -ne [Int64]${expectedProcessStartedAt}){throw 'WINDOW_TASK_GENERATION_CHANGED'}; `
      const finalOwnerGuard = expectedPid === undefined
        ? ''
        : `$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${Math.floor(Number(expectedPid))}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
      const finalExactGuard = this.buildExactWindowActionGuard(exactTarget)
      await this.executeWindowHelper(
        `$target=[IntPtr]${safeHwnd}; if(-not [WindowHelper]::IsWindow($target)){throw 'WINDOW_CLOSE_WINDOW_NOT_FOUND'}; ${ownerGuard}${generationGuard}${finalOwnerGuard}${finalExactGuard}[WindowHelper]::Close($target)`,
        {
          label: 'close-window',
          exactTarget
        }
      )
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('closeWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  createGroup(name: string, windowHwnds: number[], projectId?: string): WindowGroup {
    const normalizedName = name.trim()
    if (!normalizedName) {
      throw new Error('GROUP_NAME_EMPTY')
    }
    if (Array.from(this.groups.values()).some(group => group.name === normalizedName)) {
      throw new Error('GROUP_NAME_DUPLICATE')
    }

    const windows = windowHwnds
      .map(hwnd => this.windows.get(hwnd))
      .filter((w): w is WindowInfo => w !== undefined)

    if (windows.length === 0) {
      throw new Error('HWND_NOT_FOUND')
    }
    if (windows.length > 50) {
      throw new Error('GROUP_MEMBER_LIMIT_EXCEEDED')
    }

    const hashes = new Set<string>()
    const now = Date.now()
    const group: WindowGroup = {
      id: `group_${now}_${randomUUID().slice(0, 8)}`,
      name: normalizedName,
      projectId,
      windows,
      createdAt: now,
      updatedAt: now,
      colorTag: 'blue',
      kind: 'user',
      memberFingerprints: windows.map(windowInfo => this.createWindowFingerprint(windowInfo, hashes))
    }

    this.groups.set(group.id, group)
    this.scheduleSave()
    return this.resolveGroup(group)
  }

  getGroups(): WindowGroup[] {
    return Array.from(this.groups.values()).map(group => this.resolveGroup(group))
  }

  renameGroup(groupId: string, newName: string): ServiceResult {
    const group = this.groups.get(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }

    const normalizedName = newName.trim()
    if (!normalizedName) return { success: false, error: 'GROUP_NAME_EMPTY' }
    const duplicate = Array.from(this.groups.values()).some(candidate =>
      candidate.id !== groupId && candidate.name === normalizedName
    )
    if (duplicate) return { success: false, error: 'GROUP_NAME_DUPLICATE' }

    group.name = normalizedName
    group.updatedAt = Date.now()
    this.scheduleSave()
    return { success: true }
  }

  removeGroup(groupId: string): boolean {
    const result = this.groups.delete(groupId)
    if (result) {
      this.scheduleSave()
    }
    return result
  }

  async applyLayout(intent: ApplyLayoutIntent): Promise<ApplyLayoutResult> {
    if (intent.snapshotId) {
      return this.restoreSnapshot(intent.snapshotId, intent.saveRestorePoint !== false)
    }

    const scanResult = await this.scanWindows()
    if (!scanResult.success || !scanResult.data) {
      return this.toApplyResultError('WINDOW_NOT_FOUND', scanResult.error ?? 'WINDOW_SCAN_FAILED')
    }
    const currentWindows = scanResult.data
    const currentByHwnd = new Map(currentWindows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const failed: ApplyLayoutResult['failed'] = []
    let targets: Array<{ hwnd: number; rect: WindowInfo['rect'] }> = []

    if (intent.customRects && intent.customRects.length > 0) {
      targets = intent.customRects.map(target => ({ hwnd: target.hwnd, rect: this.cloneRect(target.rect) }))
    } else {
      if (!intent.preset || !intent.hwnds || intent.hwnds.length === 0) {
        return this.toApplyResultError('PRESET_REQUIRES_HWNDS', 'Preset layout requires at least one hwnd')
      }
      const validHwnds = intent.hwnds.filter(validateHwnd)
      if (validHwnds.length === 0) {
        return this.toApplyResultError('PRESET_REQUIRES_HWNDS', 'No valid hwnds were provided')
      }
      const rects = this.calculateLayoutRects(intent.preset, validHwnds.length, intent.monitorId)
      if (rects.length === 0) {
        return this.toApplyResultError('MONITOR_OUT_OF_RANGE', `Monitor not found: ${intent.monitorId}`)
      }
      targets = validHwnds.map((hwnd, index) => ({ hwnd, rect: rects[index] }))
    }

    const windowsToMove = targets
      .map(target => currentByHwnd.get(target.hwnd))
      .filter((windowInfo): windowInfo is WindowInfo => Boolean(windowInfo))
    const missingTargets = targets.filter(target => !currentByHwnd.has(target.hwnd))
    if (missingTargets.length > 0) {
      return {
        ok: false,
        applied: [],
        failed: missingTargets.map(target => ({
          hwnd: target.hwnd,
          error: 'WINDOW_NOT_FOUND' as const,
          message: `Window not found: ${target.hwnd}`
        }))
      }
    }
    const restorePointId = intent.saveRestorePoint === false
      ? undefined
      : this.saveRestorePointFromWindows(windowsToMove, intent.monitorId)

    const applied: ApplyLayoutResult['applied'] = []
    for (const target of targets) {
      const previous = currentByHwnd.get(target.hwnd)
      if (!previous) break

      if (previous.isMinimized) {
        const restoreResult = await this.restoreWindow(target.hwnd)
        if (!restoreResult.success) {
          failed.push({ hwnd: target.hwnd, error: 'MINIMIZED_CANNOT_REPOSITION', message: restoreResult.error })
          break
        }
      }

      const moveResult = await this.moveWindow(target.hwnd, target.rect.x, target.rect.y, target.rect.width, target.rect.height)
      if (!moveResult.success) {
        failed.push({ hwnd: target.hwnd, error: 'WIN32_SETPOS_FAILED', message: moveResult.error })
        break
      }

      applied.push({ hwnd: target.hwnd, prevRect: this.cloneRect(previous.rect), newRect: this.cloneRect(target.rect) })
    }

    return {
      ok: applied.length > 0 && failed.length === 0,
      applied,
      failed,
      restorePointId
    }
  }

  async saveSnapshot(
    name: string,
    description: string | undefined,
    targets: readonly ExactWindowActionIdentity[],
    monitorId?: number
  ): Promise<ServiceResult<WindowLayoutSnapshot>> {
    const trimmedName = name.trim()
    if (!trimmedName) return { success: false, error: 'SNAPSHOT_NAME_EMPTY' }
    if (targets.length === 0) return { success: false, error: 'PRESET_REQUIRES_HWNDS' }

    const windowsToSave: WindowInfo[] = []
    const seenHwnds = new Set<number>()
    for (const target of targets) {
      const verification = await this.verifyExactWindowTarget(target)
      if (!verification.success || !verification.data) {
        return { success: false, error: verification.error ?? 'E_STALE:window identity changed' }
      }
      if (!seenHwnds.has(verification.data.window.hwnd)) {
        seenHwnds.add(verification.data.window.hwnd)
        windowsToSave.push(verification.data.window)
      }
    }

    const snapshot = this.createSnapshotFromWindows(trimmedName, description, windowsToSave, false, monitorId)
    this.layoutSnapshots = [snapshot, ...this.layoutSnapshots]
    this.scheduleSave()
    return { success: true, data: snapshot }
  }

  updateSnapshot(id: string, patch: { name?: string; description?: string }): ServiceResult {
    const snapshot = this.layoutSnapshots.find(item => item.id === id)
    if (!snapshot) return { success: false, error: 'SNAPSHOT_NOT_FOUND' }
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim()
      if (!trimmed) return { success: false, error: 'SNAPSHOT_NAME_EMPTY' }
      snapshot.name = trimmed
    }
    if (patch.description !== undefined) snapshot.description = patch.description
    snapshot.updatedAt = Date.now()
    this.scheduleSave()
    return { success: true }
  }

  deleteSnapshot(id: string): ServiceResult {
    const before = this.layoutSnapshots.length
    this.layoutSnapshots = this.layoutSnapshots.filter(snapshot => snapshot.id !== id)
    if (this.layoutSnapshots.length === before) return { success: false, error: 'SNAPSHOT_NOT_FOUND' }
    this.scheduleSave()
    return { success: true }
  }

  listSnapshots(): WindowLayoutSnapshot[] {
    return this.layoutSnapshots
  }

  async restoreSnapshot(snapshotId: string, saveRestorePoint = true): Promise<ApplyLayoutResult> {
    const snapshot = this.layoutSnapshots.find(item => item.id === snapshotId)
    if (!snapshot) return this.toApplyResultError('SNAPSHOT_NOT_FOUND', `Snapshot not found: ${snapshotId}`)
    return this.applySnapshot(snapshot, saveRestorePoint)
  }

  async restorePrevious(restorePointId?: string): Promise<ApplyLayoutResult> {
    const targetId = restorePointId ?? this.lastRestorePointId
    if (!targetId) return this.toApplyResultError('SNAPSHOT_NOT_FOUND', 'No restore point is available')
    const restorePoint = this.restorePoints.find(snapshot => snapshot.id === targetId)
    if (!restorePoint) return this.toApplyResultError('SNAPSHOT_NOT_FOUND', `Restore point not found: ${targetId}`)
    return this.applySnapshot(restorePoint, false)
  }

  private async applySnapshot(snapshot: WindowLayoutSnapshot, saveRestorePoint: boolean): Promise<ApplyLayoutResult> {
    const scanResult = await this.scanWindows()
    if (!scanResult.success || !scanResult.data) {
      return this.toApplyResultError('WINDOW_NOT_FOUND', scanResult.error ?? 'WINDOW_SCAN_FAILED')
    }
    const currentWindows = scanResult.data
    const targets = this.resolveSnapshotTargets(snapshot, currentWindows)
    if (targets.length === 0) {
      return this.toApplyResultError('SNAPSHOT_MEMBERS_ALL_GONE', `Snapshot has no live members: ${snapshot.id}`)
    }
    const result = await this.applyLayout({ customRects: targets, saveRestorePoint })
    return { ...result, snapshotId: snapshot.id }
  }

  previewLayout(preset: TilePreset, count: number, monitorId?: number): WindowInfo['rect'][] {
    return this.calculateLayoutRects(preset, count, monitorId)
  }

  getMonitorInfo(): MonitorInfo[] {
    const primary = screen.getPrimaryDisplay()
    return screen.getAllDisplays().map(display => ({
      id: display.id,
      label: display.label || `Display ${display.id}`,
      bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height },
      workArea: { x: display.workArea.x, y: display.workArea.y, width: display.workArea.width, height: display.workArea.height },
      scaleFactor: display.scaleFactor,
      primary: display.id === primary.id
    }))
  }

  async tileGroup(groupId: string, preset: TilePreset = 'tile-auto'): Promise<ApplyLayoutResult> {
    const group = await this.getResolvedGroupForAction(groupId)
    if (!group) return this.toApplyResultError('WINDOW_NOT_FOUND', `Group not found: ${groupId}`)
    if (group.windows.length === 0) return this.toApplyResultError('SNAPSHOT_MEMBERS_ALL_GONE', `Group has no live windows: ${groupId}`)
    return this.applyLayout({ preset, hwnds: group.windows.map(windowInfo => windowInfo.hwnd), saveRestorePoint: true })
  }

  async saveLayout(name: string, description?: string): Promise<WindowLayout> {
    const scanResult = await this.scanWindows()
    if (!scanResult.success || !scanResult.data) {
      throw new Error(scanResult.error ?? 'WINDOW_SCAN_FAILED')
    }
    const currentWindows = scanResult.data
    const groups = Array.from(this.groups.values())

    // Build layout groups: include explicit groups + an "ungrouped" group for all other windows
    const layoutGroups: WindowLayout['groups'] = []

    // Track which hwnds are already in a group
    const groupedHwnds = new Set<number>()

    for (const g of groups) {
      // Re-fetch positions for group windows from current scan
      const updatedWindows = g.windows.map(gw => {
        const fresh = currentWindows.find(cw => cw.hwnd === gw.hwnd)
        return {
          processName: fresh?.processName ?? gw.processName,
          titlePattern: fresh?.title ?? gw.title,
          className: fresh?.className || gw.className || undefined,
          rect: fresh ? { ...fresh.rect } : { ...gw.rect }
        }
      })
      for (const gw of g.windows) groupedHwnds.add(gw.hwnd)
      layoutGroups.push({ groupId: g.id, windows: updatedWindows })
    }

    // Add ungrouped windows so layout saves ALL windows
    const ungroupedWindows = currentWindows.filter(w => !groupedHwnds.has(w.hwnd) && !w.isSystemWindow)
    if (ungroupedWindows.length > 0) {
      layoutGroups.push({
        groupId: '__ungrouped__',
        windows: ungroupedWindows.map(w => ({
          processName: w.processName,
          titlePattern: w.title,
          className: w.className || undefined,
          rect: { ...w.rect }
        }))
      })
    }

    const layout: WindowLayout = {
      id: `layout_${Date.now()}`,
      name,
      description,
      groups: layoutGroups,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    this.layouts.push(layout)
    this.scheduleSave()
    return layout
  }

  async restoreLayout(layoutId: string): Promise<ServiceResult> {
    const layout = this.layouts.find(l => l.id === layoutId)
    if (!layout) return { success: false, error: `Layout not found: ${layoutId}` }

    const scanResult = await this.scanWindows()
    if (!scanResult.success || !scanResult.data) {
      return { success: false, error: scanResult.error ?? 'WINDOW_SCAN_FAILED' }
    }
    const currentWindows = scanResult.data

    // Track already-matched windows so each real window is used at most once
    const matchedHwnds = new Set<number>()

    for (const group of layout.groups) {
      for (const savedWindow of group.windows) {
        // Weighted matching: find the best matching current window
        let bestMatch: WindowInfo | null = null
        let bestScore = 0

        for (const w of currentWindows) {
          if (matchedHwnds.has(w.hwnd)) continue

          let score = 0
          // processName must match (weight: 40)
          if (w.processName === savedWindow.processName) score += 40
          // title substring match (weight: 30)
          if (savedWindow.titlePattern && w.title.includes(savedWindow.titlePattern.substring(0, 20))) score += 30
          // className match (weight: 20)
          if (savedWindow.className && savedWindow.className === w.className) score += 20

          if (score > bestScore) {
            bestScore = score
            bestMatch = w
          }
        }

        // Threshold: at least processName must match (score >= 40)
        if (bestMatch && bestScore >= 40) {
          matchedHwnds.add(bestMatch.hwnd)
          const moveResult = await this.moveWindow(
            bestMatch.hwnd,
            savedWindow.rect.x,
            savedWindow.rect.y,
            savedWindow.rect.width,
            savedWindow.rect.height
          )
          if (!moveResult.success) return moveResult
        }
      }
    }

    return { success: true }
  }

  getLayouts(): WindowLayout[] {
    return this.layouts
  }

  removeLayout(layoutId: string): boolean {
    const index = this.layouts.findIndex(l => l.id === layoutId)
    if (index === -1) return false
    this.layouts.splice(index, 1)
    this.scheduleSave()
    return true
  }

  async restoreWindow(hwnd: number, exactTarget?: ExactWindowActionIdentity): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    try {
      await this.executeWindowHelper(`[WindowHelper]::Restore([IntPtr]${Math.floor(Number(hwnd))})`, {
        label: 'restore-window',
        exactTarget
      })
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('restoreWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async setWindowTopmost(
    hwnd: number,
    topmost: boolean,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    try {
      await this.executeWindowHelper(
        `[WindowHelper]::SetTopmost([IntPtr]${Math.floor(Number(hwnd))}, $${topmost ? 'true' : 'false'})`,
        { label: 'set-window-topmost', exactTarget }
      )
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('setWindowTopmost failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async setWindowOpacity(
    hwnd: number,
    opacity: number,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    // opacity: 0-100, map to byte 0-255
    const alpha = Math.max(0, Math.min(255, Math.round((opacity / 100) * 255)))

    try {
      const safeHwnd = Math.floor(Number(hwnd))
      const finalExactGuard = this.buildExactWindowActionGuard(exactTarget)
      await this.executeWindowHelper(
        `$hwnd=[IntPtr]${safeHwnd}; $exStyle=[WindowHelper]::GetWindowLong($hwnd,-20); [void][WindowHelper]::SetWindowLong($hwnd,-20,($exStyle -bor 0x00080000)); ${finalExactGuard}$ok=[WindowHelper]::SetLayeredWindowAttributes($hwnd,0,[byte]${alpha},2); if(-not $ok){throw 'WIN32_SET_OPACITY_FAILED'}`,
        { label: 'set-window-opacity', exactTarget }
      )
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('setWindowOpacity failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  getFavorites(): WindowFavoriteRecord[] {
    return Array.from(this.favorites.values())
  }

  getCachedWindows(): WindowInfo[] {
    return Array.from(this.windows.values()).map(windowInfo => ({
      ...windowInfo,
      rect: this.cloneRect(windowInfo.rect)
    }))
  }

  async toggleFavorite(
    hwnd: number,
    exactTarget?: ExactWindowActionIdentity,
    actionGuard?: () => boolean
  ): Promise<ServiceResult<WindowFavoriteToggleResult>> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    const verification = exactTarget ? await this.verifyExactWindowTarget(exactTarget) : null
    if (verification && (!verification.success || !verification.data)) {
      return { success: false, error: verification.error ?? 'E_STALE:window identity changed' }
    }
    const windowInfo = verification?.data?.window ?? this.windows.get(hwnd)
    if (!windowInfo) {
      return { success: false, error: `Window not found: ${hwnd}` }
    }

    const fingerprint = this.createWindowFingerprint(windowInfo)
    const existing = this.favorites.get(fingerprint.hashKey)
    const now = Date.now()
    if (actionGuard?.() === false) {
      return { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
    }
    if (existing) {
      const updated = {
        ...existing,
        hwnd: windowInfo.hwnd,
        title: windowInfo.title,
        processName: windowInfo.processName,
        pid: windowInfo.pid,
        className: windowInfo.className,
        updatedAt: now
      }
      this.favorites.delete(fingerprint.hashKey)
      this.scheduleSave()
      return { success: true, data: { favorite: false, record: updated } }
    }

    const record: WindowFavoriteRecord = {
      id: `window_favorite_${now}_${randomUUID().slice(0, 8)}`,
      fingerprintHash: fingerprint.hashKey,
      hwnd: windowInfo.hwnd,
      title: windowInfo.title,
      processName: windowInfo.processName,
      pid: windowInfo.pid,
      className: windowInfo.className,
      createdAt: now,
      updatedAt: now
    }
    this.favorites.set(record.fingerprintHash, record)
    this.scheduleSave()
    return { success: true, data: { favorite: true, record } }
  }

  async screenshotWindow(
    hwnd: number,
    exactTarget?: ExactWindowActionIdentity,
    actionGuard?: () => boolean
  ): Promise<ServiceResult<WindowScreenshotResult>> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    const verification = exactTarget ? await this.verifyExactWindowTarget(exactTarget) : null
    if (verification && (!verification.success || !verification.data)) {
      return { success: false, error: verification.error ?? 'E_STALE:window identity changed' }
    }
    const verifiedTarget = verification?.data?.target
    const windowInfo = verification?.data?.window ?? this.windows.get(hwnd)
    if (!windowInfo) {
      return { success: false, error: `Window not found: ${hwnd}` }
    }
    if (windowInfo.rect.width <= 0 || windowInfo.rect.height <= 0) {
      return { success: false, error: 'Window has no capturable area' }
    }
    const captureRect = verification?.data?.nativeRect ?? windowInfo.rect

    const createdAt = Date.now()
    const screenshotDirectory = join(app.getPath('userData'), 'window-screenshots')
    const screenshotPath = join(screenshotDirectory, `window-${Math.floor(hwnd)}-${createdAt}.png`)

    const removeStaleOutput = async (): Promise<ServiceResult<WindowScreenshotResult>> => {
      try {
        await this.removeScreenshotFile(screenshotPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
          try {
            await writeFile(screenshotPath, Buffer.alloc(0))
            await this.removeScreenshotFile(screenshotPath)
          } catch (cleanupError) {
            return {
              success: false,
              error: `E_PRIVACY_CLEANUP_FAILED:${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`
            }
          }
        }
      }
      return { success: false, error: 'E_STALE:window fingerprint changed after screenshot' }
    }
    const verifyCapturedIdentity = async (): Promise<ServiceResult<WindowScreenshotResult> | null> => {
      if (!verifiedTarget) return null
      try {
        if (actionGuard?.() === false) return removeStaleOutput()
        const afterCapture = await this.verifyExactWindowTarget(verifiedTarget)
        return afterCapture.success ? null : removeStaleOutput()
      } catch {
        return removeStaleOutput()
      }
    }

    const ownedBrowserWindow = this.findOwnedBrowserWindowByHwnd(hwnd, exactTarget === undefined)
    if (ownedBrowserWindow) {
      try {
        if (actionGuard?.() === false) return { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
        await mkdir(screenshotDirectory, { recursive: true })
        const image = await ownedBrowserWindow.webContents.capturePage()
        if (!image.isEmpty()) {
          await writeFile(screenshotPath, image.toPNG())
          const staleResult = await verifyCapturedIdentity()
          if (staleResult) return staleResult
          const imageSize = image.getSize()
          return {
            success: true,
            data: {
              hwnd,
              path: screenshotPath,
              directory: screenshotDirectory,
              width: imageSize.width > 0 ? imageSize.width : windowInfo.rect.width,
              height: imageSize.height > 0 ? imageSize.height : windowInfo.rect.height,
              createdAt,
              source: 'electron-capture-page'
            }
          }
        }
      } catch (error) {
        if (verifiedTarget) {
          const cleanupResult = await removeStaleOutput()
          if (cleanupResult.error?.startsWith('E_PRIVACY_CLEANUP_FAILED:')) return cleanupResult
        }
        console.warn('electron BrowserWindow screenshot fallback failed:', error instanceof Error ? error.message : 'Unknown error')
      }
    }

    try {
      await mkdir(screenshotDirectory, { recursive: true })
      const exactRectGuard = verifiedTarget
        ? `$captureRect=New-Object 'WindowHelper+RECT'; if(-not [WindowHelper]::GetWindowRect($exactTarget,[ref]$captureRect)){throw 'WINDOW_CAPTURE_RECT_UNAVAILABLE'}; if($captureRect.Left -ne ${Math.floor(captureRect.x)} -or $captureRect.Top -ne ${Math.floor(captureRect.y)} -or ($captureRect.Right-$captureRect.Left) -ne ${Math.floor(captureRect.width)} -or ($captureRect.Bottom-$captureRect.Top) -ne ${Math.floor(captureRect.height)}){throw 'WINDOW_CAPTURE_RECT_CHANGED'}; `
        : ''
      const script = `${exactRectGuard}Add-Type -AssemblyName System.Drawing
$bitmap = New-Object System.Drawing.Bitmap(${Math.floor(captureRect.width)}, ${Math.floor(captureRect.height)})
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  $graphics.CopyFromScreen(${Math.floor(captureRect.x)}, ${Math.floor(captureRect.y)}, 0, 0, $bitmap.Size)
  $bitmap.Save('${escapePowerShellSingleQuotedString(screenshotPath)}', [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}`
      await this.executeWindowHelper(script, { label: 'screenshot-window', timeoutMs: 10000, exactTarget: verifiedTarget })
      const staleResult = await verifyCapturedIdentity()
      if (staleResult) return staleResult
      return {
        success: true,
        data: {
          hwnd,
          path: screenshotPath,
          directory: screenshotDirectory,
          width: captureRect.width,
          height: captureRect.height,
          createdAt,
          source: 'win32-copy-from-screen'
        }
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      if (verifiedTarget) {
        const cleanupResult = await removeStaleOutput()
        if (cleanupResult.error?.startsWith('E_PRIVACY_CLEANUP_FAILED:')) return cleanupResult
      }
      console.error('screenshotWindow failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async openWorkingDirectory(
    hwnd: number,
    exactTarget?: ExactWindowActionIdentity,
    actionGuard?: () => boolean
  ): Promise<ServiceResult<WindowOpenDirectoryResult>> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    const verification = exactTarget ? await this.verifyExactWindowTarget(exactTarget) : null
    if (verification && (!verification.success || !verification.data)) {
      return { success: false, error: verification.error ?? 'E_STALE:window identity changed' }
    }
    const verifiedTarget = verification?.data?.target
    const windowInfo = verification?.data?.window ?? this.windows.get(hwnd)
    if (!windowInfo) {
      return { success: false, error: `Window not found: ${hwnd}` }
    }
    if (!validatePid(windowInfo.pid)) {
      return { success: false, error: `Invalid pid: ${windowInfo.pid}` }
    }

    try {
      const executablePath = verifiedTarget
        ? await this.executeWindowHelper(
            `if(-not $ownerProcess.MainModule -or -not $ownerProcess.MainModule.FileName){throw 'PROCESS_EXECUTABLE_PATH_UNAVAILABLE'}; $ownerProcess.MainModule.FileName`,
            { label: 'resolve-window-process-directory', timeoutMs: 10000, exactTarget: verifiedTarget }
          )
        : await this.executePowerShell(
            `$process = Get-CimInstance Win32_Process -Filter "ProcessId = ${Math.floor(windowInfo.pid)}"; if(-not $process -or -not $process.ExecutablePath){ throw 'PROCESS_EXECUTABLE_PATH_UNAVAILABLE' }; $process.ExecutablePath`,
            { label: 'resolve-window-process-directory', timeoutMs: 10000 }
          )
      const directory = dirname(executablePath.trim())
      if (verifiedTarget) {
        const beforeOpen = await this.verifyExactWindowTarget(verifiedTarget)
        if (!beforeOpen.success) return { success: false, error: beforeOpen.error ?? 'E_STALE:window identity changed' }
      }
      if (actionGuard?.() === false) return { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
      const openError = await shell.openPath(directory)
      if (openError) {
        return { success: false, error: openError }
      }
      return {
        success: true,
        data: {
          hwnd,
          pid: windowInfo.pid,
          directory,
          source: 'process-executable-directory'
        }
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('openWorkingDirectory failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async setWindowTitle(
    hwnd: number,
    title: string,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }

    const normalizedTitle = normalizeExternalWindowTitle(title)
    if (!normalizedTitle) {
      return { success: false, error: 'Invalid title: must be 1-200 printable characters' }
    }

    try {
      await this.executeWindowHelper(
        `[WindowHelper]::SetTitle([IntPtr]${Math.floor(Number(hwnd))}, '${escapePowerShellSingleQuotedString(normalizedTitle)}')`,
        { label: 'set-window-title', exactTarget }
      )
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('setWindowTitle failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  async sendKeysToWindow(
    hwnd: number,
    keys: string,
    expectedPid?: number,
    _actionGuard?: () => boolean,
    expectedProcessStartedAt?: number,
    _exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (expectedPid !== undefined && !validatePid(expectedPid)) {
      return { success: false, error: `Invalid pid: ${expectedPid}` }
    }
    if (expectedProcessStartedAt !== undefined && (!Number.isSafeInteger(expectedProcessStartedAt) || expectedProcessStartedAt <= 0)) {
      return { success: false, error: `Invalid processStartedAt: ${expectedProcessStartedAt}` }
    }

    // Only allow specific safe key combos
    const allowedKeys = ['Ctrl+C', 'Ctrl+D', 'Ctrl+Z', 'Enter', 'Escape']
    if (!allowedKeys.includes(keys)) {
      return { success: false, error: `Key combination '${keys}' is not allowed. Allowed: ${allowedKeys.join(', ')}` }
    }

    return { success: false, error: 'E_NOT_READY: exact HWND-bound safe-key injection is unavailable' }
  }

  async sendTextToWindow(
    hwnd: number,
    text: string,
    expectedPid?: number,
    actionGuard?: () => boolean,
    expectedProcessStartedAt?: number,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<ServiceResult<{ characters: number; mode: WindowTextInjectionMode }>> {
    if (!validateHwnd(hwnd)) {
      return { success: false, error: `Invalid hwnd: ${hwnd}` }
    }
    if (expectedPid !== undefined && !validatePid(expectedPid)) {
      return { success: false, error: `Invalid pid: ${expectedPid}` }
    }
    if (expectedProcessStartedAt !== undefined && (!Number.isSafeInteger(expectedProcessStartedAt) || expectedProcessStartedAt <= 0)) {
      return { success: false, error: `Invalid processStartedAt: ${expectedProcessStartedAt}` }
    }
    if (
      exactTarget
      && (
        exactTarget.hwnd !== hwnd
        || (expectedPid !== undefined && exactTarget.ownerPid !== expectedPid)
        || (
          expectedProcessStartedAt !== undefined
          && exactTarget.ownerProcessStartedAt !== expectedProcessStartedAt
        )
      )
    ) {
      return { success: false, error: 'E_VALIDATION:exact text target does not match the requested owner generation' }
    }

    const normalizedText = text.normalize('NFC')
    if (normalizedText.length === 0 || normalizedText.length > 4000) {
      return { success: false, error: 'Invalid text: must be 1-4000 characters' }
    }

    const safeHwnd = Math.floor(Number(hwnd))
    const safeExpectedPid = expectedPid === undefined ? undefined : Math.floor(Number(expectedPid))
    const immediateMutationGuard = exactTarget
      ? this.buildExactWindowActionGuard(exactTarget)
      : safeExpectedPid === undefined
        ? ''
        : `$target=[IntPtr]${safeHwnd}; if(-not [WindowHelper]::IsWindow($target)){throw 'WINDOW_ACTION_WINDOW_NOT_FOUND'}; [uint32]$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; ${expectedProcessStartedAt === undefined ? '' : `$ownerProcess=[System.Diagnostics.Process]::GetProcessById([int]$actualPid); $actualStartedAt=([DateTimeOffset]$ownerProcess.StartTime).ToUnixTimeMilliseconds(); if($actualStartedAt -ne [Int64]${expectedProcessStartedAt}){throw 'WINDOW_TASK_GENERATION_CHANGED'}; `}$actualPid=0; [void][WindowHelper]::GetWindowThreadProcessId($target,[ref]$actualPid); if($actualPid -ne ${safeExpectedPid}){throw 'WINDOW_IDENTITY_MISMATCH'}; `
    const generationChanged = (): { success: false; error: string } | null => actionGuard?.() === false
      ? { success: false, error: 'WINDOW_TASK_GENERATION_CHANGED' }
      : null
    const identityFailure = (message: string): string | null => {
      if (exactTarget === undefined && safeExpectedPid === undefined) return null
      return [
        'WINDOW_ACTION_WINDOW_NOT_FOUND',
        'WINDOW_FINGERPRINT_MISMATCH',
        'WINDOW_IDENTITY_MISMATCH',
        'WINDOW_TASK_GENERATION_CHANGED',
        'WINDOW_INCARNATION_MISMATCH',
        'E_STALE'
      ].find(code => message.includes(code)) ?? null
    }
    const textInjectionFailure = (message: string): string => [
      'WINDOW_SEND_TEXT_WINDOW_NOT_FOUND',
      'WINDOW_SEND_TEXT_NO_EDIT_CHILD',
      'WINDOW_SEND_TEXT_CHILD_CHANGED',
      'WINDOW_SEND_TEXT_VERIFY_FAILED',
      'WINDOW_IDENTITY_MISMATCH',
      'WINDOW_TASK_GENERATION_CHANGED'
    ].find(code => message.includes(code)) ?? 'E_WINDOW_TEXT_INJECTION_FAILED'

    const initialGenerationFailure = generationChanged()
    if (initialGenerationFailure) return initialGenerationFailure
    let electronDomMessage = ''
    const ownedBrowserWindow = this.findOwnedBrowserWindowByHwnd(safeHwnd, exactTarget === undefined)
    if (ownedBrowserWindow) {
      try {
        const beforeFocusFailure = generationChanged()
        if (beforeFocusFailure) return beforeFocusFailure
        if (exactTarget) {
          const liveTarget = await this.verifyExactWindowTarget(exactTarget)
          if (!liveTarget.success) {
            return { success: false, error: liveTarget.error ?? 'E_STALE:window identity changed before DOM focus' }
          }
        }
        ownedBrowserWindow.show()
        ownedBrowserWindow.focus()
        ownedBrowserWindow.webContents.focus()
        const beforeDomMutationFailure = generationChanged()
        if (beforeDomMutationFailure) return beforeDomMutationFailure
        if (exactTarget) {
          const liveTarget = await this.verifyExactWindowTarget(exactTarget)
          if (!liveTarget.success) {
            return { success: false, error: liveTarget.error ?? 'E_STALE:window identity changed before DOM injection' }
          }
        }
        const injected = await ownedBrowserWindow.webContents.executeJavaScript(`
(async () => {
  const text = ${JSON.stringify(normalizedText)};
  const isTextControl = (element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;
  const candidate = isTextControl(document.activeElement)
    ? document.activeElement
    : document.querySelector('textarea,input');
  if (!isTextControl(candidate)) return false;
  candidate.focus();
  const value = candidate.value;
  const start = typeof candidate.selectionStart === 'number' ? candidate.selectionStart : value.length;
  const end = typeof candidate.selectionEnd === 'number' ? candidate.selectionEnd : value.length;
  const nextValue = value.slice(0, start) + text + value.slice(end);
  const prototype = candidate instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (typeof valueSetter !== 'function') return false;
  valueSetter.call(candidate, nextValue);
  const cursor = start + text.length;
  candidate.selectionStart = cursor;
  candidate.selectionEnd = cursor;
  candidate.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
  candidate.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(resolve => requestAnimationFrame(() => resolve()));
  return candidate.value === nextValue && candidate.value.includes(text);
})()
        `.trim(), true)
        if (exactTarget) {
          const liveTarget = await this.verifyExactWindowTarget(exactTarget)
          if (!liveTarget.success) {
            return { success: false, error: liveTarget.error ?? 'E_STALE:window identity changed during DOM injection' }
          }
        }
        if (injected === true) {
          return {
            success: true,
            data: {
              characters: Array.from(normalizedText).length,
              mode: 'electron-dom'
            }
          }
        }
        electronDomMessage = 'E_ELECTRON_DOM_TARGET_NOT_EDITABLE'
      } catch (electronDomError) {
        const message = electronDomError instanceof Error ? electronDomError.message : 'Electron DOM injection failed'
        const identityError = identityFailure(message)
        if (identityError) return { success: false, error: identityError }
        electronDomMessage = 'E_ELECTRON_DOM_INJECTION_FAILED'
      }
    }

    let wmCharMessage = ''
    try {
      const beforeWmCharMutationFailure = generationChanged()
      if (beforeWmCharMutationFailure) return beforeWmCharMutationFailure
      const helperExpectedPid = safeExpectedPid ?? exactTarget?.ownerPid ?? 0
      const helperExpectedStartedAt = expectedProcessStartedAt ?? exactTarget?.ownerProcessStartedAt ?? 0
      const helperLeasePropertyName = exactTarget?.windowLeasePropertyName
        ?? (exactTarget ? this.win32WindowEnumerator.getWindowLeasePropertyName?.() : undefined)
        ?? ''
      const helperLeaseId = exactTarget?.windowLeaseId ?? 0
      const editControlScript = [
        WindowManager.HELPER_EDIT_TEXT_INJECTION,
        '$inputText=[Console]::In.ReadToEnd()',
        immediateMutationGuard,
        `[WindowHelper]::Focus([IntPtr]${safeHwnd})`,
        'Start-Sleep -Milliseconds 120',
        immediateMutationGuard,
        `[EditTextInjectionHelper]::SendText([IntPtr]${safeHwnd}, $inputText, ${helperExpectedPid}, [Int64]${helperExpectedStartedAt}, '${escapePowerShellSingleQuotedString(helperLeasePropertyName)}', [Int64]${helperLeaseId})`
      ].join('; ')
      await this.executeWindowHelper(editControlScript, {
        input: normalizedText,
        label: 'send-text-to-window-wm-char',
        timeoutMs: Math.max(15000, normalizedText.length * 20),
        exactTarget
      })
      return {
        success: true,
        data: {
          characters: Array.from(normalizedText).length,
          mode: 'wm-char'
        }
      }
    } catch (wmCharError) {
      const message = wmCharError instanceof Error ? wmCharError.message : 'WM_CHAR failed'
      const identityError = identityFailure(message)
      if (identityError) return { success: false, error: identityError }
      wmCharMessage = textInjectionFailure(message)
    }

    console.error('sendTextToWindow failed:', wmCharMessage || electronDomMessage || 'E_WINDOW_TEXT_INJECTION_FAILED')
    return { success: false, error: wmCharMessage || electronDomMessage || 'E_WINDOW_TEXT_INJECTION_FAILED' }
  }

  /** Tile all specified windows equally across the primary screen */
  async tileWindows(hwnds: number[]): Promise<ServiceResult> {
    const result = await this.applyLayout({ preset: 'tile-auto', hwnds, saveRestorePoint: true })
    if (result.ok) return { success: true }
    return { success: false, error: result.failed.map(item => `${item.hwnd}:${item.error}`).join(', ') || 'No windows were tiled' }
  }
  /** Cascade all specified windows with offset */
  async cascadeWindows(hwnds: number[]): Promise<ServiceResult> {
    const result = await this.applyLayout({ preset: 'cascade', hwnds, saveRestorePoint: true })
    if (!result.ok) {
      return { success: false, error: result.failed.map(item => `${item.hwnd}:${item.error}`).join(', ') || 'No windows were cascaded' }
    }
    for (const applied of result.applied) {
      await this.focusWindow(applied.hwnd)
    }
    return { success: true }
  }
  /** Stack all specified windows at the same position (center of screen, same size) */
  async stackWindows(hwnds: number[]): Promise<ServiceResult> {
    const result = await this.applyLayout({ preset: 'stack-center', hwnds, saveRestorePoint: true })
    if (result.ok) return { success: true }
    return { success: false, error: result.failed.map(item => `${item.hwnd}:${item.error}`).join(', ') || 'No windows were stacked' }
  }
  /** Minimize all tracked windows */
  async minimizeAll(): Promise<ServiceResult> {
    try {
      for (const [hwnd] of this.windows) {
        if (!validateHwnd(hwnd)) continue
        await this.minimizeWindow(hwnd)
      }
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('minimizeAll failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  /** Restore all tracked windows */
  async restoreAll(): Promise<ServiceResult> {
    try {
      for (const [hwnd] of this.windows) {
        if (!validateHwnd(hwnd)) continue
        await this.restoreWindow(hwnd)
      }
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('restoreAll failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  /** Add a window to an existing group */
  addToGroup(groupId: string, hwnd: number): ServiceResult {
    const group = this.groups.get(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }

    const windowInfo = this.windows.get(hwnd)
    if (!windowInfo) return { success: false, error: `Window not found: ${hwnd}` }

    const fingerprints = this.ensureGroupFingerprints(group)
    if (fingerprints.length >= 50) {
      return { success: false, error: 'GROUP_MEMBER_LIMIT_EXCEEDED' }
    }

    const hashes = new Set(fingerprints.map(fp => fp.hashKey))
    const fingerprint = this.createWindowFingerprint(windowInfo, hashes)
    if (fingerprints.some(fp => fp.hashKey === fingerprint.hashKey) || group.windows.some(w => w.hwnd === hwnd)) {
      return { success: true }
    }

    group.memberFingerprints = [...fingerprints, fingerprint]
    group.windows = [...group.windows.filter(w => w.hwnd !== hwnd), windowInfo]
    group.updatedAt = Date.now()
    this.scheduleSave()
    return { success: true }
  }

  /** Restore all windows in a group from minimized state */
  async restoreGroup(groupId: string): Promise<ServiceResult> {
    const group = await this.getResolvedGroupForAction(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }
    if (group.windows.length === 0) return { success: false, error: 'No live windows resolved for group' }

    try {
      for (const window of group.windows) {
        if (!validateHwnd(window.hwnd)) continue
        await this.restoreWindow(window.hwnd)
      }
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('restoreGroup failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  // Filter development-related windows
  filterDevWindows(windows: WindowInfo[]): WindowInfo[] {
    const devProcesses = [
      'node.exe', 'python.exe', 'code.exe', 'idea64.exe',
      'WindowsTerminal.exe', 'cmd.exe', 'powershell.exe',
      'chrome.exe', 'msedge.exe', 'firefox.exe',
      'Cursor.exe', 'pycharm64.exe', 'webstorm64.exe'
    ]
    return windows.filter(w =>
      devProcesses.some(p => w.processName.toLowerCase() === p.toLowerCase())
    )
  }

  // Minimize all windows in a group
  async minimizeGroup(groupId: string): Promise<ServiceResult> {
    const group = await this.getResolvedGroupForAction(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }
    if (group.windows.length === 0) return { success: false, error: 'No live windows resolved for group' }

    try {
      for (const window of group.windows) {
        if (!validateHwnd(window.hwnd)) continue
        await this.minimizeWindow(window.hwnd)
      }
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('minimizeGroup failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  // Close all windows in a group
  async closeGroup(groupId: string): Promise<ServiceResult> {
    const group = await this.getResolvedGroupForAction(groupId)
    if (!group) return { success: false, error: `Group not found: ${groupId}` }
    if (group.windows.length === 0) return { success: false, error: 'No live windows resolved for group' }

    try {
      for (const window of group.windows) {
        if (!validateHwnd(window.hwnd)) continue
        await this.closeWindow(window.hwnd)
      }
      return { success: true }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      console.error('closeGroup failed:', errorMsg)
      return { success: false, error: errorMsg }
    }
  }

  // 批量获取多个 PID 的进程名（一次 PowerShell 调用）
  private async batchGetProcessNames(pids: number[]): Promise<Map<number, string>> {
    const result = new Map<number, string>()
    if (pids.length === 0) return result

    const validPids = pids.filter(pid => validatePid(pid)).map(pid => Math.floor(Number(pid)))
    if (validPids.length === 0) return result

    try {
      const stdout = await this.executePowerShell(
        `$OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process -Id ${validPids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,ProcessName | ConvertTo-Csv -NoTypeInformation; exit 0`,
        { label: 'batch-get-process-names' }
      )

      for (const line of stdout.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('"Id"')) continue
        // CSV: "Id","ProcessName"
        const match = trimmed.match(/^"(\d+)","(.+)"$/)
        if (match) {
          result.set(parseInt(match[1], 10), match[2])
        }
      }
    } catch (error) {
      console.warn('batchGetProcessNames failed:', error instanceof Error ? error.message : 'Unknown error')
    }

    return result
  }

  /**
   * 清理资源 - 应在应用退出时调用
   */
  cleanup(): void {
    if (this.saveTimeout) {
      clearTimeout(this.saveTimeout)
      this.saveTimeout = null
    }
    this.saveToDisk()
    this.win32WindowEnumerator.releaseWindowLeases?.()
    this.windows.clear()
    this.groups.clear()
  }
}
