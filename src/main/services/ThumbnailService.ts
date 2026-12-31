import { desktopCapturer } from 'electron'
import PQueue from 'p-queue'
import type { MonitorInfo, ServiceResult, WindowInfo } from '@shared/types-extended'
import {
  THUMBNAIL_LIMITS,
  thumbnailBatchRequestSchema,
  thumbnailBatchResponseSchema,
  thumbnailGroupsResponseSchema,
  thumbnailRefreshRequestSchema,
  thumbnailWallEntrySchema,
  thumbnailWallViewportSchema,
  thumbnailWindowAliasRequestSchema,
  thumbnailWindowAliasResponseSchema,
  thumbnailViewportConfigResponseSchema,
  type ThumbnailBatchRequest,
  type ThumbnailBatchResponse,
  type ThumbnailGroupsResponse,
  type ThumbnailWallEntry,
  type ThumbnailWallViewport,
  type ThumbnailWindowAliasResponse,
  type ThumbnailViewportConfigResponse,
  type WindowExactTarget,
  type WindowVdInfoResponse
} from '@shared/schemas/r8-runtime'
import type { WindowManager } from './WindowManager'
import { WindowGroupResolver, type ThumbnailAliasManager } from './WindowGroupResolver'
import { Win32ThumbnailCapturer, type Win32ThumbnailCapturerLike } from './integrations/Win32ThumbnailCapturer'

interface NativeThumbnailImage {
  isEmpty(): boolean
  toDataURL(): string
}

interface NativeWindowSource {
  id: string
  name: string
  thumbnail: NativeThumbnailImage
}

interface DesktopCapturerLike {
  getSources(options: {
    types: Array<'window'>
    thumbnailSize: { width: number; height: number }
    fetchWindowIcons?: boolean
  }): Promise<NativeWindowSource[]>
}

export type ThumbnailWindowManager = Pick<WindowManager, 'scanWindows' | 'getMonitorInfo'> & {
  getCachedWindows?: () => WindowInfo[]
}

export interface ThumbnailVirtualDesktopProvider {
  getWindowInfo(
    hwnds: readonly number[],
    monitorIdByHwnd?: ReadonlyMap<number, number>,
    targetsByHwnd?: ReadonlyMap<number, WindowExactTarget>
  ): Promise<WindowVdInfoResponse>
}

interface ThumbnailCacheEntry {
  dataUrl: string
  capturedAt: number
  width: number
  height: number
}

interface ThumbnailSize {
  width: number
  height: number
}

export interface ThumbnailServiceOptions {
  aliasManager?: ThumbnailAliasManager
  capturer?: DesktopCapturerLike | null
  virtualDesktopProvider?: ThumbnailVirtualDesktopProvider | null
  win32Capturer?: Win32ThumbnailCapturerLike | null
}

const DEFAULT_THUMBNAIL_SIZE: ThumbnailSize = {
  width: THUMBNAIL_LIMITS.TILE_W_BY_ZOOM.md,
  height: THUMBNAIL_LIMITS.TILE_H_BY_ZOOM.md
}
function parseDesktopSourceHwnd(sourceId: string): number | null {
  const match = /^window:([^:]+):/.exec(sourceId)
  if (!match) return null
  const raw = match[1]
  const value = raw.startsWith('0x') ? Number.parseInt(raw.slice(2), 16) : Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function dedupeHwnds(hwnds: readonly number[]): number[] {
  return [...new Set(hwnds.map(hwnd => Math.floor(hwnd)).filter(hwnd => Number.isSafeInteger(hwnd) && hwnd > 0))]
}

function isDataUrl(value: string): boolean {
  return /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value)
}

function exactTargetCacheKey(target: WindowExactTarget): string {
  return `${target.hwnd}:${target.ownerPid}:${target.ownerProcessStartedAt}:${target.fingerprintHash}:${target.windowLeaseId}`
}

function exactWindowInfoCacheKey(windowInfo: WindowInfo): string | null {
  if (
    !Number.isSafeInteger(windowInfo.ownerProcessStartedAt)
    || (windowInfo.ownerProcessStartedAt ?? 0) <= 0
    || !windowInfo.fingerprintHash
    || !Number.isSafeInteger(windowInfo.windowLeaseId)
    || (windowInfo.windowLeaseId ?? 0) <= 0
  ) return null
  return `${windowInfo.hwnd}:${windowInfo.pid}:${windowInfo.ownerProcessStartedAt}:${windowInfo.fingerprintHash}:${windowInfo.windowLeaseId}`
}

function isInside(rect: WindowInfo['rect'], monitor: MonitorInfo): boolean {
  const centerX = rect.x + rect.width / 2
  const centerY = rect.y + rect.height / 2
  return centerX >= monitor.bounds.x &&
    centerX <= monitor.bounds.x + monitor.bounds.width &&
    centerY >= monitor.bounds.y &&
    centerY <= monitor.bounds.y + monitor.bounds.height
}

function getDefaultDesktopCapturer(): DesktopCapturerLike | null {
  try {
    return (desktopCapturer as DesktopCapturerLike | undefined) ?? null
  } catch {
    return null
  }
}

export class ThumbnailService {
  private readonly queue = new PQueue({ concurrency: THUMBNAIL_LIMITS.MAX_PARALLEL_CAPTURES })
  private readonly cache = new Map<string, ThumbnailCacheEntry>()
  private readonly capturer: DesktopCapturerLike | null
  private readonly resolver: WindowGroupResolver
  private readonly virtualDesktopProvider: ThumbnailVirtualDesktopProvider | null
  private readonly win32Capturer: Win32ThumbnailCapturerLike | null
  private viewport: ThumbnailWallViewport = thumbnailWallViewportSchema.parse({})

  constructor(
    private readonly windowManager: ThumbnailWindowManager,
    options: ThumbnailServiceOptions = {}
  ) {
    this.capturer = options.capturer === undefined ? getDefaultDesktopCapturer() : options.capturer
    this.virtualDesktopProvider = options.virtualDesktopProvider ?? null
    this.win32Capturer = options.win32Capturer === undefined ? new Win32ThumbnailCapturer() : options.win32Capturer
    this.resolver = new WindowGroupResolver({ aliasManager: options.aliasManager })
  }

  async captureBatch(input: unknown, verifiedWindows?: readonly WindowInfo[]): Promise<ThumbnailBatchResponse> {
    const request = thumbnailBatchRequestSchema.parse(input)
    this.pruneInactiveCaches()
    const windows = verifiedWindows ?? await this.resolveWindowsForRequest(request)
    const response = await this.captureForWindows(request, windows)
    return thumbnailBatchResponseSchema.parse(response)
  }

  async refresh(input: unknown, verifiedWindow?: WindowInfo): Promise<ServiceResult<ThumbnailWallEntry>> {
    const request = thumbnailRefreshRequestSchema.parse(input)
    const response = await this.captureBatch({
      hwnds: [request.hwnd],
      targets: [request.target],
      maxAgeMs: 0,
      thumbnailSize: request.thumbnailSize
    } satisfies ThumbnailBatchRequest, verifiedWindow ? [verifiedWindow] : undefined)
    const entry = response.entries.find(item => item.hwnd === request.hwnd)
    if (!entry) return { success: false, error: `Window not found: ${request.hwnd}` }
    return { success: Boolean(entry.thumbnailDataUrl), data: entry, error: entry.thumbnailDataUrl ? undefined : 'Thumbnail capture unavailable' }
  }

  invalidateExactTargets(targets: readonly WindowExactTarget[]): void {
    for (const target of targets) {
      this.cache.delete(exactTargetCacheKey(target))
    }
  }

  async listGroups(): Promise<ThumbnailGroupsResponse> {
    const windowsResult = await this.windowManager.scanWindows(false)
    const windows = windowsResult.data ?? []
    const { entries: desktopInfo } = await this.resolveDesktopInfo(windows)
    const entries = windows.map((windowInfo, index) => this.buildEntry(windowInfo, index, null, Date.now(), false, desktopInfo.get(windowInfo.hwnd)))
    return thumbnailGroupsResponseSchema.parse({
      groups: this.resolver.buildGroups(entries),
      generatedAt: Date.now()
    })
  }

  async setAlias(input: unknown): Promise<ThumbnailWindowAliasResponse> {
    const request = thumbnailWindowAliasRequestSchema.parse(input)
    const windowsResult = await this.windowManager.scanWindows(false)
    const windows = windowsResult.data ?? []
    const target = windows.find(windowInfo => windowInfo.hwnd === request.hwnd)
    if (!target) {
      return thumbnailWindowAliasResponseSchema.parse({
        success: false,
        hwnd: request.hwnd,
        error: `Window not found: ${request.hwnd}`
      })
    }
    const success = this.resolver.setAlias(target, request.alias)
    return thumbnailWindowAliasResponseSchema.parse({
      success,
      hwnd: request.hwnd,
      alias: success ? request.alias : undefined,
      error: success ? undefined : 'Alias manager unavailable or rejected the alias'
    })
  }

  saveViewportConfig(input: unknown): ThumbnailViewportConfigResponse {
    this.viewport = thumbnailWallViewportSchema.parse(input)
    return thumbnailViewportConfigResponseSchema.parse({
      viewport: this.viewport,
      savedAt: Date.now()
    })
  }

  dispose(): void {
    this.queue.clear()
    this.cache.clear()
  }

  private async resolveWindowsForRequest(request: ThumbnailBatchRequest): Promise<WindowInfo[]> {
    const cachedWindows = this.windowManager.getCachedWindows?.() ?? []
    const requested = new Set(dedupeHwnds(request.hwnds))
    if (requested.size > 0 && cachedWindows.length > 0 && [...requested].every(hwnd => cachedWindows.some(windowInfo => windowInfo.hwnd === hwnd))) {
      return cachedWindows
    }

    const windowsResult = await this.windowManager.scanWindows(false)
    return windowsResult.data ?? []
  }

  private async captureForWindows(request: ThumbnailBatchRequest, windows: readonly WindowInfo[]): Promise<ThumbnailBatchResponse> {
    const generatedAt = Date.now()
    const hwnds = dedupeHwnds(request.hwnds)
    const windowsByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const targetsByHwnd = new Map(request.targets.map(target => [target.hwnd, target]))
    const requestedWindows = hwnds.map(hwnd => windowsByHwnd.get(hwnd)).filter((windowInfo): windowInfo is WindowInfo => Boolean(windowInfo))
    const entries: ThumbnailWallEntry[] = []
    const { entries: desktopInfo, unavailableReason } = await this.resolveDesktopInfo(requestedWindows, targetsByHwnd)
    let cacheHits = 0
    let captured = 0
    let failed = 0
    const uncachedWindows: WindowInfo[] = []

    for (const windowInfo of requestedWindows) {
      const target = targetsByHwnd.get(windowInfo.hwnd)!
      const cached = this.getFreshCache(target, request.maxAgeMs, request.thumbnailSize)
      if (cached) {
        cacheHits += 1
        entries.push(this.buildEntry(windowInfo, requestedWindows.indexOf(windowInfo), cached, generatedAt, Boolean(unavailableReason), desktopInfo.get(windowInfo.hwnd)))
      } else {
        uncachedWindows.push(windowInfo)
      }
    }

    const nativeMap = uncachedWindows.length > 0 ? await this.captureNativeMap(uncachedWindows, request.thumbnailSize) : new Map<number, ThumbnailCacheEntry>()
    const missingNativeWindows = uncachedWindows.filter(windowInfo => !nativeMap.has(windowInfo.hwnd))
    const sourceMap = missingNativeWindows.length > 0 ? await this.captureSourceMap(request.thumbnailSize) : new Map<number, ThumbnailCacheEntry>()
    for (const windowInfo of uncachedWindows) {
      const target = targetsByHwnd.get(windowInfo.hwnd)!
      const source = nativeMap.get(windowInfo.hwnd) ?? sourceMap.get(windowInfo.hwnd)
      if (source) {
        captured += 1
        this.rememberCache(this.cache, exactTargetCacheKey(target), source)
        entries.push(this.buildEntry(windowInfo, requestedWindows.indexOf(windowInfo), source, generatedAt, Boolean(unavailableReason), desktopInfo.get(windowInfo.hwnd)))
      } else {
        failed += 1
        const staleCache = this.cache.get(exactTargetCacheKey(target)) ?? null
        entries.push(this.buildEntry(windowInfo, requestedWindows.indexOf(windowInfo), staleCache, generatedAt, Boolean(staleCache) || Boolean(unavailableReason), desktopInfo.get(windowInfo.hwnd)))
      }
    }

    const source = nativeMap.size > 0 ? 'win32-printwindow' : captured > 0 ? 'electron-desktop-capturer' : cacheHits > 0 ? 'cache' : 'unavailable'
    const responseUnavailableReason = unavailableReason
      ?? (failed > 0 ? 'E_THUMBNAIL_CAPTURE_UNAVAILABLE' : undefined)
    return thumbnailBatchResponseSchema.parse({
      entries,
      captured,
      cacheHits,
      failed,
      generatedAt,
      source,
      unavailableReason: responseUnavailableReason
    })
  }

  private async captureNativeMap(windows: readonly WindowInfo[], size = DEFAULT_THUMBNAIL_SIZE): Promise<Map<number, ThumbnailCacheEntry>> {
    const win32Capturer = this.win32Capturer
    if (!win32Capturer) return new Map()
    const pairs = await Promise.all(windows.map(async (windowInfo) => {
      try {
        const result = await this.queue.add(() => win32Capturer.capture(windowInfo, size), { timeout: THUMBNAIL_LIMITS.CAPTURE_TIMEOUT_MS })
        return result ? [windowInfo.hwnd, result] as const : null
      } catch (error) {
        if (process.env.DEVHUB_THUMBNAIL_DEBUG === '1') {
          console.warn('[thumbnail:win32]', 'capture-error', {
            error: error instanceof Error ? error.message : String(error),
            hwnd: windowInfo.hwnd
          })
        }
        return null
      }
    }))
    const captured = new Map<number, ThumbnailCacheEntry>()
    for (const pair of pairs) {
      if (!pair) continue
      captured.set(pair[0], {
        capturedAt: pair[1].capturedAt,
        dataUrl: pair[1].dataUrl,
        height: pair[1].height,
        width: pair[1].width
      })
    }
    return captured
  }

  private async captureSourceMap(size: ThumbnailSize = DEFAULT_THUMBNAIL_SIZE): Promise<Map<number, ThumbnailCacheEntry>> {
    const capturer = this.capturer
    if (!capturer) return new Map()
    try {
      return await this.queue.add(async () => {
        const sources = await capturer.getSources({
          types: ['window'],
          thumbnailSize: size,
          fetchWindowIcons: false
        })
        const capturedAt = Date.now()
        const sourceMap = new Map<number, ThumbnailCacheEntry>()
        for (const source of sources) {
          const hwnd = parseDesktopSourceHwnd(source.id)
          if (!hwnd || source.thumbnail.isEmpty()) continue
          const dataUrl = source.thumbnail.toDataURL()
          if (!isDataUrl(dataUrl)) continue
          sourceMap.set(hwnd, {
            dataUrl,
            capturedAt,
            width: size.width,
            height: size.height
          })
        }
        return sourceMap
      }, { timeout: THUMBNAIL_LIMITS.CAPTURE_TIMEOUT_MS }) ?? new Map()
    } catch {
      return new Map()
    }
  }

  private getFreshCache(target: WindowExactTarget, maxAgeMs: number, size: ThumbnailSize = DEFAULT_THUMBNAIL_SIZE): ThumbnailCacheEntry | null {
    const cacheKey = exactTargetCacheKey(target)
    const cached = this.cache.get(cacheKey)
    if (!cached) return null
    if (cached.width !== size.width || cached.height !== size.height || Date.now() - cached.capturedAt > maxAgeMs) return null
    this.cache.delete(cacheKey)
    this.cache.set(cacheKey, cached)
    return cached
  }

  private rememberCache<T>(cache: Map<string, T>, key: string, value: T): void {
    cache.delete(key)
    cache.set(key, value)
    while (cache.size > THUMBNAIL_LIMITS.LAZY_THRESHOLD) {
      cache.delete(cache.keys().next().value as string)
    }
  }

  private pruneInactiveCaches(): void {
    const liveWindows = this.windowManager.getCachedWindows?.()
    if (!liveWindows) return
    const activeKeys = new Set(liveWindows.map(exactWindowInfoCacheKey).filter((key): key is string => key !== null))
    for (const key of this.cache.keys()) {
      if (!activeKeys.has(key)) this.cache.delete(key)
    }
  }

  private buildEntry(
    windowInfo: WindowInfo,
    launchOrder: number,
    cache: ThumbnailCacheEntry | null,
    generatedAt: number,
    staleCache: boolean,
    desktopInfo?: { desktopId: string | null; isOnCurrentDesktop: boolean }
  ): ThumbnailWallEntry {
    const resolved = this.resolver.resolveFingerprint(windowInfo, launchOrder)
    return thumbnailWallEntrySchema.parse({
      hwnd: windowInfo.hwnd,
      fingerprintHash: resolved.fingerprintHash,
      thumbnailDataUrl: cache?.dataUrl ?? null,
      capturedAt: cache?.capturedAt ?? 0,
      isStale: staleCache || !cache || generatedAt - cache.capturedAt > this.viewport.showStaleAfterMs || windowInfo.isMinimized,
      groupId: resolved.fingerprintHash,
      alias: resolved.alias,
      pid: windowInfo.pid,
      title: windowInfo.title,
      exe: windowInfo.processName,
      cwd: resolved.cwd,
      launchOrder: resolved.launchOrder,
      monitorId: this.resolveMonitorId(windowInfo),
      desktopId: desktopInfo?.desktopId ?? null,
      isOnCurrentDesktop: desktopInfo?.isOnCurrentDesktop ?? false
    })
  }

  private resolveMonitorId(windowInfo: WindowInfo): number {
    const monitors = this.windowManager.getMonitorInfo()
    const index = monitors.findIndex(monitor => isInside(windowInfo.rect, monitor))
    return index >= 0 ? index : 0
  }

  private async resolveDesktopInfo(
    windows: readonly WindowInfo[],
    targetsByHwnd?: ReadonlyMap<number, WindowExactTarget>
  ): Promise<{ entries: Map<number, { desktopId: string | null; isOnCurrentDesktop: boolean }>; unavailableReason?: string }> {
    if (!this.virtualDesktopProvider || windows.length === 0) return { entries: new Map() }
    const monitorIdByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, this.resolveMonitorId(windowInfo)]))
    try {
      const response = await this.virtualDesktopProvider.getWindowInfo(
        windows.map(windowInfo => windowInfo.hwnd),
        monitorIdByHwnd,
        targetsByHwnd
      )
      const responseByHwnd = new Map(response.info.map(info => [info.hwnd, {
        desktopId: info.desktopId,
        isOnCurrentDesktop: info.isOnCurrentDesktop
      }]))
      return {
        entries: new Map(windows.map(windowInfo => [
          windowInfo.hwnd,
          responseByHwnd.get(windowInfo.hwnd) ?? { desktopId: null, isOnCurrentDesktop: false }
        ])),
        unavailableReason: response.unavailableReason
      }
    } catch {
      return { entries: new Map(), unavailableReason: 'E_VIRTUAL_DESKTOP_QUERY_FAILED' }
    }
  }
}

export const thumbnailServiceInternals = {
  parseDesktopSourceHwnd
}
