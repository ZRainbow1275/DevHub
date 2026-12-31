import { Buffer } from 'node:buffer'
import { z } from 'zod'
import {
  moveWindowToDesktopRequestSchema,
  virtualDesktopListResponseSchema,
  windowVdInfoResponseSchema,
  type MoveWindowToDesktopResponse,
  type VirtualDesktop,
  type VirtualDesktopListResponse,
  type WindowExactTarget,
  type WindowVdInfo,
  type WindowVdInfoResponse
} from '@shared/schemas/r8-runtime'
import { getPowerShellGateway, PowerShellGateway, PowerShellGatewayTimeoutError } from './runtime/PowerShellGateway'
import type { ExactWindowActionIdentity } from './WindowManager'

const WINDOWS_VIRTUAL_DESKTOP_TIMEOUT_MS = 5000
const WINDOWS_VIRTUAL_DESKTOP_MAX_BUFFER = 1024 * 512
const WINDOWS_VIRTUAL_DESKTOP_CACHE_TTL_MS = 2000
const WINDOWS_VIRTUAL_DESKTOP_CACHE_LIMIT = 200
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const rawDesktopRowSchema = z.object({
  hwnd: z.number().int().positive(),
  desktopId: z.string().nullable(),
  isOnCurrentDesktop: z.boolean(),
  hrCurrent: z.number().int(),
  hrDesktop: z.number().int(),
  error: z.string().nullable().optional()
})

const rawQueryResponseSchema = z.object({
  ok: z.boolean(),
  items: z.union([rawDesktopRowSchema, z.array(rawDesktopRowSchema)]).optional(),
  desktops: z.union([z.string(), z.array(z.string())]).optional(),
  foregroundDesktopId: z.string().nullable().optional(),
  foregroundError: z.string().nullable().optional(),
  desktopRegistryError: z.string().nullable().optional(),
  error: z.string().nullable().optional()
})

const rawMoveResponseSchema = z.object({
  hwnd: z.number().int().positive(),
  desktopId: z.string(),
  success: z.boolean(),
  hr: z.number().int(),
  error: z.string().nullable().optional()
})

type RawDesktopRow = z.infer<typeof rawDesktopRowSchema>
type RawQueryResponse = z.infer<typeof rawQueryResponseSchema>

export interface WindowDesktopState {
  hwnd: number
  desktopId: string | null
  isOnCurrentDesktop: boolean
  hrCurrent: number
  hrDesktop: number
  error?: string
}

interface WindowDesktopCacheEntry {
  expiresAt: number
  state: WindowDesktopState
}

interface VirtualDesktopListCacheEntry {
  expiresAt: number
  response: VirtualDesktopListResponse
}

function normalizeGuid(value: string | null | undefined): string | null {
  if (!value) return null
  const normalized = value.trim().replace(/^[{(]/, '').replace(/[)}]$/, '').toLowerCase()
  return GUID_PATTERN.test(normalized) ? normalized : null
}

function normalizeRawRows(value: RawQueryResponse['items']): RawDesktopRow[] {
  if (!value) return []
  return Array.isArray(value) ? value : [value]
}

function exactTargetCacheKey(target: WindowExactTarget): string {
  return `${target.hwnd}:${target.ownerPid}:${target.ownerProcessStartedAt}:${target.fingerprintHash}:${target.windowLeaseId}`
}

function dedupeHwnds(hwnds: readonly number[]): number[] {
  return [...new Set(hwnds.map(hwnd => Math.floor(hwnd)).filter(hwnd => Number.isSafeInteger(hwnd) && hwnd > 0))]
}

function powershellStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function buildPayload(input: unknown): string {
  return Buffer.from(JSON.stringify(input), 'utf8').toString('base64')
}

function buildBridgeSource(): string {
  return String.raw`
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Diagnostics;

[ComImport]
[Guid("a5cd92ff-29be-454c-8d04-d82879fb3f1b")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface DevHubIVirtualDesktopManagerR8B11
{
    [PreserveSig]
    int IsWindowOnCurrentVirtualDesktop(IntPtr topLevelWindow, out int onCurrentDesktop);

    [PreserveSig]
    int GetWindowDesktopId(IntPtr topLevelWindow, out Guid desktopId);

    [PreserveSig]
    int MoveWindowToDesktop(IntPtr topLevelWindow, [MarshalAs(UnmanagedType.LPStruct)] Guid desktopId);
}

public sealed class DevHubVirtualDesktopQueryResultR8B11
{
    public long hwnd { get; set; }
    public string desktopId { get; set; }
    public bool isOnCurrentDesktop { get; set; }
    public int hrCurrent { get; set; }
    public int hrDesktop { get; set; }
    public string error { get; set; }
}

public sealed class DevHubVirtualDesktopMoveResultR8B11
{
    public long hwnd { get; set; }
    public string desktopId { get; set; }
    public bool success { get; set; }
    public int hr { get; set; }
    public string error { get; set; }
}

public static class DevHubVirtualDesktopBridgeR8B11
{
    private static readonly Guid Clsid = new Guid("aa509086-5ca9-4c25-8f95-589d3c07b48a");

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder value, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder value, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetProp(IntPtr hwnd, string propertyName);

    private static string CanonicalizeWindowIdentityText(string value)
    {
        string withoutControlChars = Regex.Replace(value ?? String.Empty, "[\\x00-\\x1F\\x7F]", " ");
        return Regex.Replace(withoutControlChars, "\\s+", " ").Trim();
    }

    private static DevHubIVirtualDesktopManagerR8B11 CreateManager()
    {
        Type managerType = Type.GetTypeFromCLSID(Clsid, true);
        object manager = Activator.CreateInstance(managerType);
        return (DevHubIVirtualDesktopManagerR8B11)manager;
    }

    public static DevHubVirtualDesktopQueryResultR8B11 QueryWindow(long hwndValue)
    {
        DevHubVirtualDesktopQueryResultR8B11 result = new DevHubVirtualDesktopQueryResultR8B11();
        result.hwnd = hwndValue;
        result.desktopId = null;
        result.isOnCurrentDesktop = true;
        result.hrCurrent = -1;
        result.hrDesktop = -1;
        result.error = null;

        try
        {
            DevHubIVirtualDesktopManagerR8B11 manager = CreateManager();
            IntPtr hwnd = new IntPtr(hwndValue);
            int onCurrent = 0;
            Guid desktopId = Guid.Empty;
            result.hrCurrent = manager.IsWindowOnCurrentVirtualDesktop(hwnd, out onCurrent);
            result.hrDesktop = manager.GetWindowDesktopId(hwnd, out desktopId);
            result.isOnCurrentDesktop = result.hrCurrent == 0 && onCurrent != 0;
            if (result.hrDesktop == 0 && desktopId != Guid.Empty)
            {
                result.desktopId = desktopId.ToString("D").ToLowerInvariant();
            }
        }
        catch (Exception ex)
        {
            result.error = ex.GetType().Name + ": " + ex.Message;
        }

        return result;
    }

    public static DevHubVirtualDesktopQueryResultR8B11 QueryForegroundWindow()
    {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero)
        {
            DevHubVirtualDesktopQueryResultR8B11 result = new DevHubVirtualDesktopQueryResultR8B11();
            result.hwnd = 0;
            result.desktopId = null;
            result.isOnCurrentDesktop = true;
            result.hrCurrent = -1;
            result.hrDesktop = -1;
            result.error = "E_NO_FOREGROUND_WINDOW";
            return result;
        }
        return QueryWindow(hwnd.ToInt64());
    }

    private static void VerifyWindowIdentity(IntPtr hwnd, int expectedPid, long expectedStartedAt, string expectedTitle, string expectedClassName, string leasePropertyName, long expectedLeaseId)
    {
        if (!IsWindow(hwnd)) throw new InvalidOperationException("WINDOW_ACTION_WINDOW_NOT_FOUND");
        if (String.IsNullOrEmpty(leasePropertyName) || expectedLeaseId <= 0 || GetProp(hwnd, leasePropertyName).ToInt64() != expectedLeaseId)
            throw new InvalidOperationException("WINDOW_INCARNATION_MISMATCH");
        uint actualPid = 0;
        GetWindowThreadProcessId(hwnd, out actualPid);
        if (actualPid != (uint)expectedPid) throw new InvalidOperationException("WINDOW_IDENTITY_MISMATCH");
        Process owner = Process.GetProcessById(expectedPid);
        long actualStartedAt = new DateTimeOffset(owner.StartTime).ToUnixTimeMilliseconds();
        if (actualStartedAt != expectedStartedAt) throw new InvalidOperationException("WINDOW_TASK_GENERATION_CHANGED");
        StringBuilder title = new StringBuilder(1024);
        StringBuilder className = new StringBuilder(256);
        GetWindowText(hwnd, title, title.Capacity);
        GetClassName(hwnd, className, className.Capacity);
        if (!String.Equals(CanonicalizeWindowIdentityText(title.ToString()), expectedTitle, StringComparison.Ordinal)
            || !String.Equals(CanonicalizeWindowIdentityText(className.ToString()), expectedClassName, StringComparison.Ordinal))
        {
            throw new InvalidOperationException("WINDOW_FINGERPRINT_MISMATCH");
        }
        if (!IsWindow(hwnd) || GetProp(hwnd, leasePropertyName).ToInt64() != expectedLeaseId)
            throw new InvalidOperationException("WINDOW_INCARNATION_MISMATCH");
        uint finalPid = 0;
        GetWindowThreadProcessId(hwnd, out finalPid);
        if (finalPid != (uint)expectedPid) throw new InvalidOperationException("WINDOW_IDENTITY_MISMATCH");
    }

    public static DevHubVirtualDesktopMoveResultR8B11 MoveWindow(long hwndValue, string desktopIdValue, int expectedPid, long expectedStartedAt, string expectedTitle, string expectedClassName, string leasePropertyName, long expectedLeaseId)
    {
        DevHubVirtualDesktopMoveResultR8B11 result = new DevHubVirtualDesktopMoveResultR8B11();
        result.hwnd = hwndValue;
        result.desktopId = desktopIdValue;
        result.success = false;
        result.hr = -1;
        result.error = null;

        try
        {
            Guid desktopId = new Guid(desktopIdValue);
            DevHubIVirtualDesktopManagerR8B11 manager = CreateManager();
            IntPtr hwnd = new IntPtr(hwndValue);
            if (expectedPid > 0)
            {
                VerifyWindowIdentity(hwnd, expectedPid, expectedStartedAt, expectedTitle, expectedClassName, leasePropertyName, expectedLeaseId);
            }
            if (expectedPid > 0) VerifyWindowIdentity(hwnd, expectedPid, expectedStartedAt, expectedTitle, expectedClassName, leasePropertyName, expectedLeaseId);
            result.hr = manager.MoveWindowToDesktop(hwnd, desktopId);
            result.success = result.hr == 0;
            if (!result.success)
            {
                result.error = "MoveWindowToDesktop returned HRESULT " + result.hr.ToString();
            }
        }
        catch (Exception ex)
        {
            result.error = ex.GetType().Name + ": " + ex.Message;
        }

        return result;
    }
}
`
}

function buildQueryScript(payloadBase64: string): string {
  return `
$ErrorActionPreference = 'Stop'
$payloadJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(${powershellStringLiteral(payloadBase64)}))
$payload = $payloadJson | ConvertFrom-Json
Add-Type -Language CSharp -TypeDefinition @'
${buildBridgeSource()}
'@
function Get-DevHubVirtualDesktopIds {
  $result = [ordered]@{ ids = @(); error = $null }
  try {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops')
    if ($null -eq $key) {
      $result.error = 'E_VIRTUAL_DESKTOP_REGISTRY_MISSING'
      return [pscustomobject]$result
    }
    $bytes = $key.GetValue('VirtualDesktopIDs')
    if ($null -eq $bytes -or $bytes.Length -lt 16) {
      $result.error = 'E_VIRTUAL_DESKTOP_REGISTRY_EMPTY'
      return [pscustomobject]$result
    }
    $ids = @()
    for ($i = 0; $i -le ($bytes.Length - 16); $i += 16) {
      $slice = New-Object byte[] 16
      [Array]::Copy($bytes, $i, $slice, 0, 16)
      $ids += ([Guid]::new($slice).ToString('D').ToLowerInvariant())
    }
    $result.ids = @($ids)
  } catch {
    $result.error = $_.Exception.GetType().Name + ': ' + $_.Exception.Message
  }
  return [pscustomobject]$result
}
$items = @()
foreach ($candidate in @($payload.hwnds)) {
  $hwnd = [Int64]$candidate
  if ($hwnd -gt 0) {
    $items += [DevHubVirtualDesktopBridgeR8B11]::QueryWindow($hwnd)
  }
}
$foreground = [DevHubVirtualDesktopBridgeR8B11]::QueryForegroundWindow()
$desktopRegistry = Get-DevHubVirtualDesktopIds
$response = [pscustomobject]@{
  ok = $true
  items = $items
  desktops = @($desktopRegistry.ids)
  foregroundDesktopId = $foreground.desktopId
  foregroundError = $foreground.error
  desktopRegistryError = $desktopRegistry.error
  error = $null
}
$response | ConvertTo-Json -Depth 6 -Compress
`
}

function buildMoveScript(payloadBase64: string): string {
  return `
$ErrorActionPreference = 'Stop'
$payloadJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String(${powershellStringLiteral(payloadBase64)}))
$payload = $payloadJson | ConvertFrom-Json
Add-Type -Language CSharp -TypeDefinition @'
${buildBridgeSource()}
'@
$result = [DevHubVirtualDesktopBridgeR8B11]::MoveWindow(
  [Int64]$payload.hwnd,
  [string]$payload.desktopId,
  [int]$payload.expectedPid,
  [Int64]$payload.expectedStartedAt,
  [string]$payload.expectedTitle,
  [string]$payload.expectedClassName,
  [string]$payload.windowLeasePropertyName,
  [Int64]$payload.windowLeaseId
)
$result | ConvertTo-Json -Depth 4 -Compress
`
}

function normalizeDesktopRows(rows: readonly RawDesktopRow[]): Map<number, WindowDesktopState> {
  const output = new Map<number, WindowDesktopState>()
  for (const row of rows) {
    output.set(row.hwnd, {
      hwnd: row.hwnd,
      desktopId: normalizeGuid(row.desktopId),
      isOnCurrentDesktop: row.hrCurrent === 0 ? row.isOnCurrentDesktop : true,
      hrCurrent: row.hrCurrent,
      hrDesktop: row.hrDesktop,
      ...(row.error ? { error: row.error } : {})
    })
  }
  return output
}

export class VirtualDesktopService {
  private desktopListCache: VirtualDesktopListCacheEntry | null = null
  private desktopListInFlight: Promise<VirtualDesktopListResponse> | null = null
  private readonly desktopStateCache = new Map<string, WindowDesktopCacheEntry>()
  private readonly desktopStateRequestTokens = new Map<string, object>()
  private desktopStateInvalidationEpoch = 0

  constructor(private readonly gateway: PowerShellGateway = getPowerShellGateway()) {}

  async queryWindows(
    hwnds: readonly number[],
    targetsByHwnd: ReadonlyMap<number, WindowExactTarget> = new Map()
  ): Promise<{ states: Map<number, WindowDesktopState>; unavailableReason?: string }> {
    const uniqueHwnds = dedupeHwnds(hwnds)
    if (uniqueHwnds.length === 0) return { states: new Map() }
    if (process.platform !== 'win32') {
      return {
        states: new Map(),
        unavailableReason: 'E_PLATFORM_UNSUPPORTED: Windows virtual desktops are only available on win32'
      }
    }

    const now = Date.now()
    const output = new Map<number, WindowDesktopState>()
    const uncachedHwnds = uniqueHwnds.filter(hwnd => {
      const target = targetsByHwnd.get(hwnd)
      if (!target) return true
      const cacheKey = exactTargetCacheKey(target)
      const cached = this.desktopStateCache.get(cacheKey)
      if (!cached) return true
      output.set(hwnd, cached.state)
      if (cached.expiresAt <= now) {
        return true
      }
      this.desktopStateCache.delete(cacheKey)
      this.desktopStateCache.set(cacheKey, cached)
      return false
    })
    if (uncachedHwnds.length === 0) return { states: output }

    const invalidationEpoch = this.desktopStateInvalidationEpoch
    const requestTokens = new Map<number, { key: string; token: object }>()
    for (const hwnd of uncachedHwnds) {
      const target = targetsByHwnd.get(hwnd)
      const key = target ? exactTargetCacheKey(target) : `hwnd:${hwnd}`
      const token = {}
      this.desktopStateRequestTokens.set(key, token)
      requestTokens.set(hwnd, { key, token })
    }
    const supersededHwnds = (): Set<number> => {
      const stale = new Set<number>()
      for (const [hwnd, request] of requestTokens) {
        if (this.desktopStateRequestTokens.get(request.key) === request.token) continue
        stale.add(hwnd)
        const target = targetsByHwnd.get(hwnd)
        const cached = target ? this.desktopStateCache.get(exactTargetCacheKey(target)) : undefined
        if (cached) output.set(hwnd, cached.state)
        else output.delete(hwnd)
      }
      return stale
    }
    try {
      const response = await this.gateway.execute(buildQueryScript(buildPayload({ hwnds: uncachedHwnds })), {
        label: 'window-vd-info',
        maxBuffer: WINDOWS_VIRTUAL_DESKTOP_MAX_BUFFER,
        timeoutMs: WINDOWS_VIRTUAL_DESKTOP_TIMEOUT_MS,
        parser: output => rawQueryResponseSchema.parse(JSON.parse(output.trim()) as unknown)
      })
      if (this.desktopStateInvalidationEpoch !== invalidationEpoch) {
        return {
          states: new Map(),
          unavailableReason: 'E_STALE:virtual desktop state changed during query'
        }
      }
      if (!response.ok) {
        const staleHwnds = supersededHwnds()
        return {
          states: output,
          unavailableReason: staleHwnds.size > 0
            ? `E_STALE:virtual desktop query superseded for ${staleHwnds.size} window(s)`
            : response.error ?? 'E_VIRTUAL_DESKTOP_UNAVAILABLE'
        }
      }
      const staleHwnds = supersededHwnds()
      const rawRows = normalizeRawRows(response.items)
      const requestedHwnds = new Set(uncachedHwnds)
      const rowCounts = new Map<number, number>()
      for (const row of rawRows) rowCounts.set(row.hwnd, (rowCounts.get(row.hwnd) ?? 0) + 1)
      const reconciliationFailures = uncachedHwnds.filter(hwnd => rowCounts.get(hwnd) !== 1).length
        + rawRows.filter(row => !requestedHwnds.has(row.hwnd)).length
      const freshStates = normalizeDesktopRows(rawRows.filter(row => (
        requestedHwnds.has(row.hwnd) && rowCounts.get(row.hwnd) === 1
      )))
      const failedStates: WindowDesktopState[] = []
      const expiresAt = Date.now() + WINDOWS_VIRTUAL_DESKTOP_CACHE_TTL_MS
      for (const [hwnd, state] of freshStates) {
        if (staleHwnds.has(hwnd)) continue
        if (state.error || state.hrCurrent !== 0 || state.hrDesktop !== 0 || !state.desktopId) {
          failedStates.push(state)
          continue
        }
        const target = targetsByHwnd.get(hwnd)
        if (target) {
          const cacheKey = exactTargetCacheKey(target)
          this.desktopStateCache.delete(cacheKey)
          this.desktopStateCache.set(cacheKey, { expiresAt, state })
          while (this.desktopStateCache.size > WINDOWS_VIRTUAL_DESKTOP_CACHE_LIMIT) {
            this.desktopStateCache.delete(this.desktopStateCache.keys().next().value as string)
          }
        }
        output.set(hwnd, state)
      }
      return {
        states: output,
        ...(staleHwnds.size > 0
          ? { unavailableReason: `E_STALE:virtual desktop query superseded for ${staleHwnds.size} window(s)` }
          : failedStates.length + reconciliationFailures > 0
          ? { unavailableReason: `E_VIRTUAL_DESKTOP_ROW_FAILED:${failedStates.length + reconciliationFailures}` }
          : {})
      }
    } catch (error) {
      if (this.desktopStateInvalidationEpoch !== invalidationEpoch) {
        return {
          states: new Map(),
          unavailableReason: 'E_STALE:virtual desktop state changed during query'
        }
      }
      const staleHwnds = supersededHwnds()
      return {
        states: output,
        unavailableReason: staleHwnds.size > 0
          ? `E_STALE:virtual desktop query superseded for ${staleHwnds.size} window(s)`
          : this.formatError(error)
      }
    } finally {
      for (const request of requestTokens.values()) {
        if (this.desktopStateRequestTokens.get(request.key) === request.token) {
          this.desktopStateRequestTokens.delete(request.key)
        }
      }
    }
  }

  async getWindowInfo(
    hwnds: readonly number[],
    monitorIdByHwnd: ReadonlyMap<number, number> = new Map(),
    targetsByHwnd: ReadonlyMap<number, WindowExactTarget> = new Map()
  ): Promise<WindowVdInfoResponse> {
    const uniqueHwnds = dedupeHwnds(hwnds)
    const { states: desktopStates, unavailableReason } = await this.queryWindows(uniqueHwnds, targetsByHwnd)
    const info = uniqueHwnds.map((hwnd): WindowVdInfo => {
      const state = desktopStates.get(hwnd)
      return {
        hwnd,
        desktopId: state?.desktopId ?? null,
        monitorId: monitorIdByHwnd.get(hwnd) ?? 0,
        isOnCurrentDesktop: state?.isOnCurrentDesktop ?? false
      }
    })
    return windowVdInfoResponseSchema.parse({
      info,
      unavailableReason
    })
  }

  async listDesktops(seedHwnds: readonly number[] = []): Promise<VirtualDesktopListResponse> {
    if (process.platform !== 'win32') {
      return virtualDesktopListResponseSchema.parse({
        desktops: [],
        unavailableReason: 'E_PLATFORM_UNSUPPORTED: Windows virtual desktops are only available on win32'
      })
    }
    const uniqueSeedHwnds = dedupeHwnds(seedHwnds)
    if (uniqueSeedHwnds.length === 0 && this.desktopListCache && this.desktopListCache.expiresAt > Date.now()) {
      return virtualDesktopListResponseSchema.parse(this.desktopListCache.response)
    }
    if (uniqueSeedHwnds.length === 0 && this.desktopListInFlight) return this.desktopListInFlight

    const invalidationEpoch = this.desktopStateInvalidationEpoch
    const unavailable = (reason: string): VirtualDesktopListResponse => virtualDesktopListResponseSchema.parse({
      desktops: this.desktopListCache?.response.desktops ?? [],
      unavailableReason: reason
    })
    const pending = (async (): Promise<VirtualDesktopListResponse> => {
      try {
        const response = await this.gateway.execute(buildQueryScript(buildPayload({ hwnds: uniqueSeedHwnds })), {
          label: 'window-vd-list',
          maxBuffer: WINDOWS_VIRTUAL_DESKTOP_MAX_BUFFER,
          timeoutMs: WINDOWS_VIRTUAL_DESKTOP_TIMEOUT_MS,
          parser: output => rawQueryResponseSchema.parse(JSON.parse(output.trim()) as unknown)
        })
        if (this.desktopStateInvalidationEpoch !== invalidationEpoch) {
          return unavailable('E_STALE:virtual desktop state changed during query')
        }
        if (!response.ok) return unavailable(response.error ?? 'E_VIRTUAL_DESKTOP_UNAVAILABLE')
        if (response.desktopRegistryError) return unavailable(`E_VIRTUAL_DESKTOP_REGISTRY:${response.desktopRegistryError}`)
        if (response.foregroundError) return unavailable(`E_VIRTUAL_DESKTOP_FOREGROUND:${response.foregroundError}`)

        const registryIds = (Array.isArray(response.desktops)
          ? response.desktops
          : response.desktops
            ? [response.desktops]
            : [])
          .map(id => normalizeGuid(id))
          .filter((id): id is string => Boolean(id))
        const currentId = normalizeGuid(response.foregroundDesktopId)
        if (registryIds.length === 0) return unavailable('E_NO_VIRTUAL_DESKTOPS_VISIBLE')
        if (!currentId || !registryIds.includes(currentId)) {
          return unavailable('E_VIRTUAL_DESKTOP_CURRENT_UNAVAILABLE')
        }

        const desktops: VirtualDesktop[] = [...new Set(registryIds)].map((id, index) => ({
          id,
          index,
          name: null,
          current: currentId === id
        }))
        const parsed = virtualDesktopListResponseSchema.parse({ desktops })
        if (uniqueSeedHwnds.length === 0) {
          this.desktopListCache = {
            expiresAt: Date.now() + WINDOWS_VIRTUAL_DESKTOP_CACHE_TTL_MS,
            response: parsed
          }
        }
        return parsed
      } catch (error) {
        if (this.desktopStateInvalidationEpoch !== invalidationEpoch) {
          return unavailable('E_STALE:virtual desktop state changed during query')
        }
        return unavailable(this.formatError(error))
      }
    })()
    if (uniqueSeedHwnds.length === 0) {
      this.desktopListInFlight = pending
      const clear = (): void => {
        if (this.desktopListInFlight === pending) this.desktopListInFlight = null
      }
      void pending.then(clear, clear)
    }
    return pending
  }

  async moveWindowToDesktop(
    input: unknown,
    exactTarget?: ExactWindowActionIdentity
  ): Promise<MoveWindowToDesktopResponse> {
    const request = moveWindowToDesktopRequestSchema.parse(input)
    if (exactTarget && (
      exactTarget.hwnd !== request.hwnd
      || !exactTarget.ownerProcessStartedAt
      || !exactTarget.expectedTitle
      || exactTarget.expectedClassName === undefined
      || !exactTarget.windowLeasePropertyName
      || !Number.isSafeInteger(exactTarget.windowLeaseId)
      || exactTarget.windowLeaseId <= 0
    )) {
      return { success: false, error: 'E_STALE:exact virtual desktop target is incomplete' }
    }
    this.desktopListInFlight = null
    this.desktopStateInvalidationEpoch += 1
    if (process.platform !== 'win32') {
      return { success: false, error: 'E_PLATFORM_UNSUPPORTED: Windows virtual desktops are only available on win32' }
    }

    try {
      const response = await this.gateway.execute(buildMoveScript(buildPayload({
        ...request,
        expectedPid: exactTarget?.ownerPid ?? 0,
        expectedStartedAt: exactTarget?.ownerProcessStartedAt ?? 0,
        expectedTitle: exactTarget?.expectedTitle ?? '',
        expectedClassName: exactTarget?.expectedClassName ?? '',
        windowLeasePropertyName: exactTarget?.windowLeasePropertyName ?? '',
        windowLeaseId: exactTarget?.windowLeaseId ?? 0
      })), {
        label: 'window-move-to-desktop',
        maxBuffer: WINDOWS_VIRTUAL_DESKTOP_MAX_BUFFER,
        timeoutMs: WINDOWS_VIRTUAL_DESKTOP_TIMEOUT_MS,
        parser: output => rawMoveResponseSchema.parse(JSON.parse(output.trim()) as unknown)
      })
      if (!response.success) {
        return {
          success: false,
          error: response.error ?? `E_PERMISSION: MoveWindowToDesktop failed with HRESULT ${response.hr}`
        }
      }
      this.invalidateCaches()
      return {
        success: true,
        data: {
          hwnd: response.hwnd,
          desktopId: normalizeGuid(response.desktopId) ?? request.desktopId
        }
      }
    } catch (error) {
      this.invalidateCaches()
      return { success: false, error: this.formatError(error) }
    }
  }

  invalidateCaches(): void {
    this.desktopListCache = null
    this.desktopListInFlight = null
    this.desktopStateInvalidationEpoch += 1
    this.desktopStateCache.clear()
  }

  private formatError(error: unknown): string {
    if (error instanceof PowerShellGatewayTimeoutError) {
      return `E_TIMEOUT: ${error.message}`
    }
    return error instanceof Error ? `E_INTERNAL: ${error.message}` : `E_INTERNAL: ${String(error)}`
  }
}

export const virtualDesktopServiceInternals = {
  normalizeGuid,
  dedupeHwnds
}
