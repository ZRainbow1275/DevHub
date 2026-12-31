import { ipcRenderer } from 'electron'
import {
  IPC_CHANNELS_EXT,
  ProcessInfo,
  ProcessGroup,
  ProcessDeepDetail,
  AccessReport,
  ProcessConnectionsResult,
  ProcessEnvironmentResult,
  ProcessModulesResult,
  PortInfo,
  PortTopologyData,
  PortFocusData,
  PortDetailIncrementalResult,
  WindowInfo,
  WindowScannerDiff,
  WindowScanResult,
  WindowGroup,
  WindowLayout,
  WindowLayoutSnapshot,
  TilePreset,
  MonitorInfo,
  WindowFavoriteRecord,
  AITask,
  AITaskHistory,
  AITaskStatistics,
  AIToolType,
  AIWindowAlias,
  AIRenameAndApplyRequest,
  AIRenameAndApplyResult,
  AIToolDetectionConfig,
  CalibrationResult,
  CalibrationSample,
  ConfidenceReport,
  StateTransition,
  ToolProfile,
  AICompletionOracleEvent,
  AICompletionOracleRecord,
  ProgressEstimate,
  TimelineEntry,
  TaskRecord,
  TaskStatistics,
  NotificationConfig,
  AppNotification,
  TaskType,
  TaskRecordStatus,
  ServiceResult,
  ScannerCacheSnapshot,
  ScannerAckRequest,
  ScannerChannelSeqMap,
  ScannerDiff,
  ScannerResyncResponse,
  ScannerSnapshotPushPayload,
  IPCEnvelope,
  SystemSummary,
  ScannerStatus
} from '@shared/types-extended'
import type { ScopedFlow, ScopedTopologyGraph, TopologyScope } from '@shared/topology/scope'
import {
  aiTaskNotificationTargetSchema,
  type AITaskNotificationTarget
} from '@shared/schemas/notification'
import {
  processHistoryBatchResponseSchema,
  processHistoryReadResultSchema,
  popoutProcessTargetSchema,
  processRelationshipResultSchema,
  processShortHistoryResultSchema,
  processTerminationResultSchema,
  type ProcessHistoryBatchResponse,
  type ProcessHistoryReadResult,
  type ProcessRelationshipResult,
  type ProcessShortHistoryResult,
  type ProcessBatchCancelResponse,
  type ProcessBatchProgress,
  type ProcessBatchRequest,
  type ProcessBatchStartResponse,
  type ProcessBatchUndoResponse,
  type ProcessPriorityRequest,
  type ProcessTerminationRequest,
  type ProcessTerminationResult,
  type ProcessZombieCleanupRequest,
  type ProcessZombieCleanupResult,
  type PopoutTarget,
  type ThumbnailBatchRequest,
  type ThumbnailBatchResponse,
  type ThumbnailGroupsResponse,
  type ThumbnailRefreshRequest,
  type AITaskWindowTarget,
  type AITaskWindowResponse,
  type ThumbnailViewportConfigResponse,
  type ThumbnailWallViewport,
  type ThumbnailWindowAliasRequest,
  type ThumbnailWindowAliasResponse,
  type DevhubNotification,
  type R8MonitorsResponse,
  type VirtualDesktopListResponse,
  type WindowVdWatchPayload,
  type WindowLayoutListResponse,
  type WindowLayoutSaveRequest,
  type WindowLayoutSaveResponse,
  type WindowVdInfoRequest,
  type WindowVdInfoResponse,
  type PortDetailRequest,
  type PortReleaseRequest,
  type PortTargetResolutionRequest,
  type PortTargetResolutionResult,
  type WindowTargetResolutionRequest,
  type WindowTargetResolutionResult,
  type WindowExactTarget,
  type WindowExactOperationRequest,
  type WindowExactOperationData
} from '@shared/schemas/r8-runtime'
// source: 02-spec §4 — F2 system monitor response types for the systemProcess bridge.
import type {
  ProcessSetModeResult,
  SystemMetrics,
  SystemMetricsScope,
  ProcessGetUnifiedResult,
  ProcessLoadDeepResult,
  ProcessProbeRequest
} from '@shared/schemas/system-monitor'

function isIPCEnvelope<T>(payload: unknown): payload is IPCEnvelope<T> {
  if (!payload || typeof payload !== 'object') {
    return false
  }

  const candidate = payload as Partial<IPCEnvelope<T>>
  return typeof candidate.channel === 'string'
    && typeof candidate.seq === 'number'
    && typeof candidate.timestamp === 'number'
    && typeof candidate.batch === 'boolean'
    && typeof candidate.partial === 'boolean'
    && 'payload' in candidate
}

function isScannerSnapshotPushPayload(payload: unknown): payload is ScannerSnapshotPushPayload {
  if (!payload || typeof payload !== 'object') {
    return false
  }

  const candidate = payload as Partial<ScannerSnapshotPushPayload>
  return 'snapshot' in candidate
}

const SCANNER_ACK_FLUSH_MS = 16
const scannerChannelSeqs = new Map<string, number>()
const scannerResyncInFlight = new Map<string, Promise<void>>()
const pendingScannerAcks = new Map<string, ScannerAckRequest>()
let scannerAckTimer: ReturnType<typeof setTimeout> | null = null

interface NormalizedScannerDiffResult<T> {
  ackSeq: number | null
  diffs: ScannerDiff<T>[]
}

function applyScannerChannelSeqs(channelSeqs?: ScannerChannelSeqMap): void {
  if (!channelSeqs) {
    return
  }

  for (const [channel, seq] of Object.entries(channelSeqs)) {
    if (typeof seq === 'number' && seq >= (scannerChannelSeqs.get(channel) ?? -1)) {
      scannerChannelSeqs.set(channel, seq)
    }
  }
}

function readScannerSnapshot(
  payload: ScannerCacheSnapshot | ScannerSnapshotPushPayload | null
): ScannerCacheSnapshot | null {
  if (!payload || !isScannerSnapshotPushPayload(payload)) return payload

  const stale = Object.entries(payload.channelSeqs ?? {}).some(
    ([channel, seq]) => typeof seq === 'number' && seq < (scannerChannelSeqs.get(channel) ?? -1)
  )
  if (stale) return null

  applyScannerChannelSeqs(payload.channelSeqs)
  if (payload.ackRequired !== false) ackScannerSnapshotBaselines(payload.channelSeqs)
  return payload.snapshot
}

function flushScannerAcks(): void {
  const requests = Array.from(pendingScannerAcks.values())
  pendingScannerAcks.clear()
  scannerAckTimer = null

  if (requests.length === 0) {
    return
  }

  void ipcRenderer.invoke('ipc:ack-seq', requests.length === 1 ? requests[0] : requests).catch(() => {
    // ACK telemetry is best-effort and must never block renderer updates.
  })
}

function emitScannerAck(request: ScannerAckRequest): void {
  const existing = pendingScannerAcks.get(request.channel)
  if (!existing || request.seq >= existing.seq) {
    pendingScannerAcks.set(request.channel, request)
  }

  if (scannerAckTimer === null) {
    scannerAckTimer = setTimeout(flushScannerAcks, SCANNER_ACK_FLUSH_MS)
  }
}

function ackScannerSnapshotBaselines(channelSeqs?: ScannerChannelSeqMap): void {
  if (!channelSeqs) {
    return
  }

  for (const [channel, seq] of Object.entries(channelSeqs)) {
    if (typeof seq === 'number') {
      emitScannerAck({ channel, seq, source: 'snapshot' })
    }
  }
}

async function requestScannerResync(channel: string): Promise<void> {
  const existing = scannerResyncInFlight.get(channel)
  if (existing) {
    await existing
    return
  }

  const request = ipcRenderer
    .invoke('ipc:request-resync', channel)
    .then((response: ScannerResyncResponse) => {
      if (!response.accepted) {
        throw new Error(`SCANNER_RESYNC_REJECTED:${channel}`)
      }
    })
    .finally(() => {
      scannerResyncInFlight.delete(channel)
    })

  scannerResyncInFlight.set(channel, request)
  await request
}

function normalizeScannerDiffPayload<T>(
  channel: string,
  payload: ScannerDiff<T> | IPCEnvelope<ScannerDiff<T> | ScannerDiff<T>[]>
): NormalizedScannerDiffResult<T> {
  if (!isIPCEnvelope<ScannerDiff<T> | ScannerDiff<T>[]>(payload)) {
    return {
      ackSeq: null,
      diffs: [payload]
    }
  }

  if (scannerResyncInFlight.has(channel)) {
    return {
      ackSeq: null,
      diffs: []
    }
  }

  const lastSeq = scannerChannelSeqs.get(channel)
  if (typeof lastSeq === 'number') {
    const expectedSeq = lastSeq + 1

    if (payload.seq > expectedSeq) {
      void requestScannerResync(channel)
      return {
        ackSeq: null,
        diffs: []
      }
    }

    if (payload.seq < expectedSeq) {
      return {
        ackSeq: null,
        diffs: []
      }
    }
  }

  scannerChannelSeqs.set(channel, payload.seq)
  return {
    ackSeq: payload.seq,
    diffs: Array.isArray(payload.payload) ? payload.payload : [payload.payload]
  }
}

export const systemProcessApi = {
  scan: (): Promise<ServiceResult<ProcessInfo[]>> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_SCAN),

  // source: 02-spec §4 — F2 system monitor bridge (set-mode / system-metrics / unified / load-deep).
  setMode: (mode: 'dev' | 'all'): Promise<ProcessSetModeResult> =>
    ipcRenderer.invoke('process:set-mode', { mode }),

  getSystemMetrics: (scope?: SystemMetricsScope): Promise<SystemMetrics | null> =>
    scope === undefined
      ? ipcRenderer.invoke('process:get-system-metrics')
      : ipcRenderer.invoke('process:get-system-metrics', scope),

  getUnified: (input?: { mode?: 'dev' | 'all'; includeDeep?: boolean }): Promise<ProcessGetUnifiedResult> =>
    ipcRenderer.invoke('process:get-unified', input ?? {}),

  loadDeep: (pids: number[]): Promise<ProcessLoadDeepResult> =>
    ipcRenderer.invoke('process:load-deep', { pids }),

  getBasicInfo: (pid: number): Promise<ProcessInfo | null> =>
    ipcRenderer.invoke('process:get-basic-info', pid),

  kill: async (request: ProcessTerminationRequest): Promise<ProcessTerminationResult> =>
    processTerminationResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_KILL, request)),

  cleanupZombies: (request: ProcessZombieCleanupRequest): Promise<ProcessZombieCleanupResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_CLEANUP_ZOMBIES, request),

  getGroups: (): Promise<ProcessGroup[]> =>
    ipcRenderer.invoke('process:get-groups'),

  getProcessTree: (pid: number): Promise<ProcessInfo[]> =>
    ipcRenderer.invoke('process:get-tree', pid),

  getFullRelationship: async (
    target: Extract<PopoutTarget, { kind: 'process' }>
  ): Promise<ProcessRelationshipResult> => processRelationshipResultSchema.parse(
    await ipcRenderer.invoke(
      IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP,
      popoutProcessTargetSchema.parse(target)
    )
  ),

  getProcessHistory: (
    target: Extract<PopoutTarget, { kind: 'process' }>
  ): Promise<ProcessShortHistoryResult> =>
    ipcRenderer.invoke('process:get-history', target).then(value => processShortHistoryResultSchema.parse(value)),

  listProcessTags: () =>
    ipcRenderer.invoke('process:tags-list'),

  setProcessTag: (input: { exe: string; cwd?: string; tag: string; color?: string; pinned?: boolean }) =>
    ipcRenderer.invoke('process:tags-set', input),

  removeProcessTag: (input: { exe: string; cwd?: string }) =>
    ipcRenderer.invoke('process:tags-remove', input),

  exportProcessTags: () =>
    ipcRenderer.invoke('process:tags-export'),

  importProcessTags: (json: string) =>
    ipcRenderer.invoke('process:tags-import', { json }),

  getProcessHistory24h: (input: { exe: string; cwd?: string }): Promise<ProcessHistoryReadResult> =>
    ipcRenderer.invoke('process:history-24h', input).then(value => processHistoryReadResultSchema.parse(value)),

  getProcessHistoryBatch: (keys: string[]): Promise<ProcessHistoryBatchResponse> =>
    ipcRenderer.invoke('process:history-batch', { keys }).then(value => processHistoryBatchResponseSchema.parse(value)),

  batchOp: (request: ProcessBatchRequest): Promise<ProcessBatchStartResponse> =>
    ipcRenderer.invoke('process:batch-op', request),

  batchStatus: (jobId: string): Promise<ProcessBatchProgress> =>
    ipcRenderer.invoke('process:batch-status', { jobId }),

  batchCancel: (jobId: string, confirmedBy?: string): Promise<ProcessBatchCancelResponse> =>
    ipcRenderer.invoke('process:batch-cancel', { jobId, confirmedBy }),

  batchUndo: (jobId: string, confirmedBy?: string): Promise<ProcessBatchUndoResponse> =>
    ipcRenderer.invoke('process:batch-undo', { jobId, confirmedBy }),

  onBatchProgress: (callback: (progress: ProcessBatchProgress) => void) => {
    const handler = (_: unknown, progress: ProcessBatchProgress) => callback(progress)
    ipcRenderer.on('process:batch-progress', handler)
    return () => ipcRenderer.removeListener('process:batch-progress', handler)
  },

  getDeepDetail: (request: ProcessProbeRequest): Promise<ProcessDeepDetail | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL, request),

  probeAccess: (request: ProcessProbeRequest): Promise<AccessReport> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_PROBE_ACCESS, request),

  getConnections: (request: ProcessProbeRequest): Promise<ProcessConnectionsResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_GET_CONNECTIONS, request),

  cancelProbe: (requestId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_CANCEL_PROBE, { requestId }),

  getEnvironment: (request: ProcessProbeRequest): Promise<ProcessEnvironmentResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_GET_ENVIRONMENT, request),

  killTree: async (request: ProcessTerminationRequest): Promise<ProcessTerminationResult> =>
    processTerminationResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_KILL_TREE, request)),

  setPriority: (request: ProcessPriorityRequest): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_SET_PRIORITY, request),

  openFileLocation: (filePath: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_OPEN_FILE_LOCATION, filePath),

  getModules: (request: ProcessProbeRequest): Promise<ProcessModulesResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PROCESS_GET_MODULES, request),

  relaunchAsAdmin: (): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.APP_RELAUNCH_AS_ADMIN),

  onUpdated: (callback: (processes: ProcessInfo[]) => void) => {
    const handler = (_: unknown, processes: ProcessInfo[]) => callback(processes)
    ipcRenderer.on(IPC_CHANNELS_EXT.PROCESS_UPDATED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.PROCESS_UPDATED, handler)
  },

  onZombieDetected: (callback: (zombies: ProcessInfo[]) => void) => {
    const handler = (_: unknown, zombies: ProcessInfo[]) => callback(zombies)
    ipcRenderer.on(IPC_CHANNELS_EXT.PROCESS_ZOMBIE_DETECTED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.PROCESS_ZOMBIE_DETECTED, handler)
  }
}

export const portApi = {
  scan: (): Promise<PortInfo[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_SCAN),

  scanCommon: (): Promise<PortInfo[]> =>
    ipcRenderer.invoke('port:scan-common'),

  resolveTarget: (request: PortTargetResolutionRequest): Promise<PortTargetResolutionResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_RESOLVE_TARGET, request),

  check: (port: number): Promise<PortInfo | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_CHECK, port),

  release: (request: PortReleaseRequest): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_RELEASE, request),

  isAvailable: (port: number): Promise<boolean> =>
    ipcRenderer.invoke('port:is-available', port),

  findAvailable: (startPort: number): Promise<number> =>
    ipcRenderer.invoke('port:find-available', startPort),

  detectConflicts: (ports: number[]): Promise<PortInfo[]> =>
    ipcRenderer.invoke('port:detect-conflicts', ports),

  getTopology: (): Promise<PortTopologyData> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_TOPOLOGY),

  getPortFocusData: (port: number): Promise<PortFocusData | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.PORT_GET_FOCUS_DATA, port),

  getPortDetailIncremental: (request: PortDetailRequest): Promise<PortDetailIncrementalResult> =>
    ipcRenderer.invoke('port:get-detail-incremental', request),

  cancelPortQuery: (request: PortDetailRequest): Promise<boolean> =>
    ipcRenderer.invoke('port:cancel-query', request),

  onConflict: (callback: (data: { port: number; resolved: boolean }) => void) => {
    const handler = (_: unknown, data: { port: number; resolved: boolean }) => callback(data)
    ipcRenderer.on(IPC_CHANNELS_EXT.PORT_CONFLICT, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.PORT_CONFLICT, handler)
  }
}

export const topologyApi = {
  buildScopedGraph: (scope: TopologyScope): Promise<ScopedTopologyGraph> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.TOPOLOGY_BUILD_SCOPED_GRAPH, scope),

  buildScopedFlow: (scope: TopologyScope): Promise<ScopedFlow> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.FLOW_BUILD_SCOPED_FLOW, scope),

  warmScope: (scope: TopologyScope): Promise<{ ok: boolean; nodeCount: number; edgeCount: number; source: ScopedTopologyGraph['source'] }> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.TOPOLOGY_WARM_SCOPE, scope),
}

export const windowApi = {
  scan: (includeSystemWindows?: boolean): Promise<WindowScanResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_SCAN, includeSystemWindows ?? false),

  resolveTarget: (request: WindowTargetResolutionRequest): Promise<WindowTargetResolutionResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_RESOLVE_TARGET, request),

  executeExact: (request: WindowExactOperationRequest): Promise<ServiceResult<WindowExactOperationData | undefined>> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_EXECUTE_EXACT, request),

  createGroup: (name: string, windowHwnds: number[], projectId?: string): Promise<WindowGroup> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_CREATE_GROUP, name, windowHwnds, projectId),

  getGroups: (): Promise<WindowGroup[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_GET_GROUPS),

  removeGroup: (groupId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_REMOVE_GROUP, groupId),

  renameGroup: (groupId: string, newName: string): Promise<ServiceResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_RENAME_GROUP, groupId, newName),

  saveLayout: (name: string, description?: string): Promise<WindowLayout> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_SAVE_LAYOUT, name, description),

  getLayouts: (): Promise<WindowLayout[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_GET_LAYOUTS),

  removeLayout: (layoutId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_REMOVE_LAYOUT, layoutId),

  saveSnapshot: (name: string, description: string | undefined, targets: WindowExactTarget[], monitorId?: number): Promise<ServiceResult<WindowLayoutSnapshot>> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_SAVE_SNAPSHOT, { name, description, targets, monitorId }),

  updateSnapshot: (id: string, patch: { name?: string; description?: string }): Promise<ServiceResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_UPDATE_SNAPSHOT, { id, ...patch }),

  deleteSnapshot: (id: string): Promise<ServiceResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_DELETE_SNAPSHOT, id),

  listSnapshots: (): Promise<WindowLayoutSnapshot[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_LIST_SNAPSHOTS),

  previewLayout: (preset: TilePreset, count: number, monitorId?: number): Promise<WindowInfo['rect'][]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_PREVIEW_LAYOUT, { preset, count, monitorId }),

  getMonitorInfo: (): Promise<MonitorInfo[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_GET_MONITOR_INFO),

  getR8Monitors: (): Promise<R8MonitorsResponse> =>
    ipcRenderer.invoke('window:monitors'),

  listVirtualDesktops: (): Promise<VirtualDesktopListResponse> =>
    ipcRenderer.invoke('window:vd-list'),

  getWindowVdInfo: (request: WindowVdInfoRequest): Promise<WindowVdInfoResponse> =>
    ipcRenderer.invoke('window:vd-info', request),

  onVdWatch: (callback: (payload: WindowVdWatchPayload) => void) => {
    const handler = (_: unknown, payload: WindowVdWatchPayload) => callback(payload)
    ipcRenderer.on('window:vd-watch', handler)
    return () => ipcRenderer.removeListener('window:vd-watch', handler)
  },

  saveR8LayoutPreset: (request: WindowLayoutSaveRequest): Promise<WindowLayoutSaveResponse> =>
    ipcRenderer.invoke('window:layout-save', request),

  listR8LayoutPresets: (): Promise<WindowLayoutListResponse> =>
    ipcRenderer.invoke('window:layout-list'),

  getTopmost: (hwnd: number): Promise<ServiceResult<{ hwnd: number; topmost: boolean }>> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_GET_TOPMOST, hwnd),

  listTopmost: (): Promise<ServiceResult<{ hwnds: number[]; leases: Array<{ hwnd: number; windowLeaseId: number }> }>> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_LIST_TOPMOST),

  addToGroup: (groupId: string, hwnd: number): Promise<ServiceResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_ADD_TO_GROUP, groupId, hwnd),

  getFavorites: (): Promise<WindowFavoriteRecord[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.WINDOW_GET_FAVORITES),

  getThumbnailsBatch: (request: ThumbnailBatchRequest): Promise<ThumbnailBatchResponse> =>
    ipcRenderer.invoke('window:thumbnails-batch', request),

  refreshThumbnail: (request: ThumbnailRefreshRequest): Promise<ServiceResult> =>
    ipcRenderer.invoke('window:thumbnail-refresh', request),

  getThumbnailGroups: (): Promise<ThumbnailGroupsResponse> =>
    ipcRenderer.invoke('window:groups'),

  setThumbnailAlias: (request: ThumbnailWindowAliasRequest): Promise<ThumbnailWindowAliasResponse> =>
    ipcRenderer.invoke('window:set-alias', request),

  saveThumbnailViewport: (viewport: ThumbnailWallViewport): Promise<ThumbnailViewportConfigResponse> =>
    ipcRenderer.invoke('window:viewport-config', viewport),

  onUpdated: (callback: (windows: WindowInfo[]) => void) => {
    const handler = (_: unknown, windows: WindowInfo[]) => callback(windows)
    ipcRenderer.on('window:updated', handler)
    return () => ipcRenderer.removeListener('window:updated', handler)
  }
}

export const aiTaskApi = {
  scan: (): Promise<AITask[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_SCAN),

  focus: (target: AITaskWindowTarget): Promise<AITaskWindowResponse> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_FOCUS, { ...target, action: 'focus' }),

  getActive: (): Promise<AITask[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_ACTIVE),

  getHistory: (limit?: number): Promise<AITaskHistory[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_HISTORY, limit),

  startTracking: (pid: number): Promise<AITask | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_START_TRACKING, pid),

  stopTracking: (pid: number): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_STOP_TRACKING, pid),

  getProgress: (taskId: string): Promise<ProgressEstimate | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_PROGRESS, taskId),

  getTimeline: (taskId: string): Promise<TimelineEntry[]> =>
    ipcRenderer.invoke('ai-task:get-timeline', taskId),

  getStatistics: (): Promise<AITaskStatistics | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_STATISTICS),

  getAll: (): Promise<AITask[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_ALL),

  getById: (taskId: string): Promise<AITask | undefined> =>
    ipcRenderer.invoke('ai-task:get-by-id', taskId),

  markFalsePositive: (taskId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_MARK_FALSE_POSITIVE, taskId),

  setDetectionConfig: (toolType: AIToolType, config: Partial<AIToolDetectionConfig>): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_SET_DETECTION_CONFIG, toolType, config),

  getDetectionConfig: (toolType: AIToolType): Promise<AIToolDetectionConfig | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_DETECTION_CONFIG, toolType),

  getConfidenceReport: (taskKey: string): Promise<ConfidenceReport | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_CONFIDENCE_REPORT, taskKey),

  recordCompletionOracle: (event: AICompletionOracleEvent): Promise<AICompletionOracleRecord | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_RECORD_COMPLETION_ORACLE, event),

  getStateHistory: (taskKey: string, limit?: number): Promise<StateTransition[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_STATE_HISTORY, taskKey, limit),

  getProfile: (toolType: AIToolType): Promise<ToolProfile | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_GET_PROFILE, toolType),

  setProfile: (toolType: AIToolType, profile: Partial<ToolProfile>): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_SET_PROFILE, toolType, profile),

  calibrate: (toolType: AIToolType, sample: CalibrationSample): Promise<CalibrationResult | null> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_TASK_CALIBRATE, toolType, sample),

  onStarted: (callback: (task: AITask) => void) => {
    const handler = (_: unknown, task: AITask) => callback(task)
    ipcRenderer.on('ai-task:started', handler)
    return () => ipcRenderer.removeListener('ai-task:started', handler)
  },

  onStatusChanged: (callback: (task: AITask) => void) => {
    const handler = (_: unknown, task: AITask) => callback(task)
    ipcRenderer.on(IPC_CHANNELS_EXT.AI_TASK_STATUS_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.AI_TASK_STATUS_CHANGED, handler)
  },

  onCompleted: (callback: (entry: AITaskHistory) => void) => {
    const handler = (_: unknown, entry: AITaskHistory) => callback(entry)
    ipcRenderer.on(IPC_CHANNELS_EXT.AI_TASK_COMPLETED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.AI_TASK_COMPLETED, handler)
  },

  /** @deprecated Use onCompleted instead — the channel sends AITaskHistory, not AITask */
  onTaskComplete: (callback: (entry: AITaskHistory) => void) => {
    const handler = (_: unknown, entry: AITaskHistory) => callback(entry)
    ipcRenderer.on(IPC_CHANNELS_EXT.AI_TASK_COMPLETED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.AI_TASK_COMPLETED, handler)
  },

  onNavigateToTask: (callback: (target: AITaskNotificationTarget) => void) => {
    const handler = (_: unknown, payload: unknown) => {
      const target = aiTaskNotificationTargetSchema.safeParse(payload)
      if (target.success) callback(target.data)
    }
    ipcRenderer.on(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, handler)
  }
}

export const aiAliasApi = {
  getAll: (): Promise<AIWindowAlias[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_ALIAS_GET_ALL),

  set: (alias: AIWindowAlias): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_ALIAS_SET, alias),

  remove: (aliasId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_ALIAS_REMOVE, aliasId),

  rename: (aliasId: string, newName: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_ALIAS_RENAME, aliasId, newName),

  renameAndApply: (request: AIRenameAndApplyRequest): Promise<AIRenameAndApplyResult> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.AI_ALIAS_RENAME_AND_APPLY, request),
}

export const notificationApi = {
  getConfig: (): Promise<NotificationConfig> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.NOTIFICATION_GET_CONFIG),

  setConfig: (config: Partial<NotificationConfig>): Promise<NotificationConfig> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.NOTIFICATION_SET_CONFIG, config),

  getHistory: (limit?: number): Promise<AppNotification[]> =>
    ipcRenderer.invoke(IPC_CHANNELS_EXT.NOTIFICATION_GET_HISTORY, limit),

  markRead: (notificationId: string): Promise<void> =>
    ipcRenderer.invoke('notification:mark-read', notificationId),

  markAllRead: (): Promise<void> =>
    ipcRenderer.invoke('notification:mark-all-read'),

  clearHistory: (): Promise<void> =>
    ipcRenderer.invoke('notification:clear-history'),

  getUnreadCount: (): Promise<number> =>
    ipcRenderer.invoke('notification:get-unread-count'),

  onNotification: (callback: (notification: AppNotification) => void) => {
    // Preserve the legacy renderer API without subscribing to the retired notification:new stream.
    // The unified service emits once on notify:stream; adapting here avoids duplicate UI messages.
    const handler = (_: unknown, notification: DevhubNotification) => callback({
      id: notification.id,
      type: notification.context?.legacyType
        ?? (notification.level === 'ERROR' || notification.level === 'FATAL' ? 'task-error' : 'task-complete'),
      title: notification.title,
      body: notification.body,
      actions: notification.actions.map(action => ({ label: action.label, action: action.actionId })),
      createdAt: notification.ts,
      read: notification.dismissedAt !== null,
      metadata: {
        ...notification.context,
        source: notification.source,
        level: notification.level,
        occurrenceCount: notification.occurrenceCount
      }
    })
    ipcRenderer.on('notify:stream', handler)
    return () => ipcRenderer.removeListener('notify:stream', handler)
  }
}

export const taskHistoryApi = {
  add: (record: Omit<TaskRecord, 'id'>): Promise<TaskRecord> =>
    ipcRenderer.invoke('task-history:add', record),

  update: (id: string, updates: Partial<TaskRecord>): Promise<TaskRecord | undefined> =>
    ipcRenderer.invoke('task-history:update', id, updates),

  complete: (id: string, status?: TaskRecordStatus): Promise<TaskRecord | undefined> =>
    ipcRenderer.invoke('task-history:complete', id, status),

  get: (id: string): Promise<TaskRecord | undefined> =>
    ipcRenderer.invoke('task-history:get', id),

  list: (options?: {
    type?: TaskType
    projectId?: string
    status?: TaskRecordStatus
    limit?: number
    offset?: number
    startDate?: string
    endDate?: string
  }): Promise<TaskRecord[]> =>
    ipcRenderer.invoke('task-history:list', options),

  getStatistics: (options?: {
    projectId?: string
    startDate?: string
    endDate?: string
  }): Promise<TaskStatistics | null> =>
    ipcRenderer.invoke('task-history:statistics', options),

  clearOld: (beforeDate: string): Promise<number> =>
    ipcRenderer.invoke('task-history:clear-old', beforeDate),

  onRecordAdded: (callback: (record: TaskRecord) => void) => {
    const handler = (_: unknown, record: TaskRecord) => callback(record)
    ipcRenderer.on('task-history:record-added', handler)
    return () => ipcRenderer.removeListener('task-history:record-added', handler)
  },

  onRecordUpdated: (callback: (record: TaskRecord) => void) => {
    const handler = (_: unknown, record: TaskRecord) => callback(record)
    ipcRenderer.on('task-history:record-updated', handler)
    return () => ipcRenderer.removeListener('task-history:record-updated', handler)
  }
}

// ==================== Scanner API ====================

export const scannerApi = {
  subscribe: (): void => {
    ipcRenderer.send('scanner:subscribe')
  },

  getSnapshot: async (): Promise<ScannerCacheSnapshot | null> =>
    readScannerSnapshot(await ipcRenderer.invoke('scanner:snapshot')),

  getStatus: (): Promise<ScannerStatus | null> =>
    ipcRenderer.invoke('scanner:status'),

  onProcessesDiff: (callback: (diff: ScannerDiff<ProcessInfo>) => void) => {
    const handler = (
      _: unknown,
      payload: ScannerDiff<ProcessInfo> | IPCEnvelope<ScannerDiff<ProcessInfo> | ScannerDiff<ProcessInfo>[]>
    ) => {
      const normalized = normalizeScannerDiffPayload('scanner:processes:diff', payload)
      for (const diff of normalized.diffs) {
        callback(diff)
      }
      if (normalized.ackSeq !== null) {
        emitScannerAck({ channel: 'scanner:processes:diff', seq: normalized.ackSeq, source: 'diff' })
      }
    }
    ipcRenderer.on('scanner:processes:diff', handler)
    return () => ipcRenderer.removeListener('scanner:processes:diff', handler)
  },

  onPortsDiff: (callback: (diff: ScannerDiff<PortInfo>) => void) => {
    const handler = (
      _: unknown,
      payload: ScannerDiff<PortInfo> | IPCEnvelope<ScannerDiff<PortInfo> | ScannerDiff<PortInfo>[]>
    ) => {
      const normalized = normalizeScannerDiffPayload('scanner:ports:diff', payload)
      for (const diff of normalized.diffs) {
        callback(diff)
      }
      if (normalized.ackSeq !== null) {
        emitScannerAck({ channel: 'scanner:ports:diff', seq: normalized.ackSeq, source: 'diff' })
      }
    }
    ipcRenderer.on('scanner:ports:diff', handler)
    return () => ipcRenderer.removeListener('scanner:ports:diff', handler)
  },

  onWindowsDiff: (callback: (diff: WindowScannerDiff) => void) => {
    const handler = (
      _: unknown,
      payload: WindowScannerDiff | IPCEnvelope<WindowScannerDiff | WindowScannerDiff[]>
    ) => {
      const normalized = normalizeScannerDiffPayload('scanner:windows:diff', payload)
      for (const diff of normalized.diffs) {
        callback(diff)
      }
      if (normalized.ackSeq !== null) {
        emitScannerAck({ channel: 'scanner:windows:diff', seq: normalized.ackSeq, source: 'diff' })
      }
    }
    ipcRenderer.on('scanner:windows:diff', handler)
    return () => ipcRenderer.removeListener('scanner:windows:diff', handler)
  },

  onAiTasksDiff: (callback: (diff: ScannerDiff<AITask>) => void) => {
    const handler = (
      _: unknown,
      payload: ScannerDiff<AITask> | IPCEnvelope<ScannerDiff<AITask> | ScannerDiff<AITask>[]>
    ) => {
      const normalized = normalizeScannerDiffPayload('scanner:aiTasks:diff', payload)
      for (const diff of normalized.diffs) {
        callback(diff)
      }
      if (normalized.ackSeq !== null) {
        emitScannerAck({ channel: 'scanner:aiTasks:diff', seq: normalized.ackSeq, source: 'diff' })
      }
    }
    ipcRenderer.on('scanner:aiTasks:diff', handler)
    return () => ipcRenderer.removeListener('scanner:aiTasks:diff', handler)
  },

  onSummaryUpdate: (callback: (summary: SystemSummary) => void) => {
    const handler = (_: unknown, summary: SystemSummary) => callback(summary)
    ipcRenderer.on('scanner:summary:update', handler)
    return () => ipcRenderer.removeListener('scanner:summary:update', handler)
  },

  onSnapshotPush: (callback: (snapshot: ScannerCacheSnapshot) => void) => {
    const handler = (
      _: unknown,
      payload: ScannerCacheSnapshot | ScannerSnapshotPushPayload
    ) => {
      const snapshot = readScannerSnapshot(payload)
      if (snapshot) callback(snapshot)
    }
    ipcRenderer.on('scanner:snapshot:push', handler)
    return () => ipcRenderer.removeListener('scanner:snapshot:push', handler)
  },

  retryScanner: (type: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('scanner:retry', type),

  requestResync: (channel: string): Promise<ScannerResyncResponse> =>
    ipcRenderer.invoke('ipc:request-resync', channel),

  onScannerFailed: (callback: (data: { type: string; retries: number }) => void) => {
    const handler = (_: unknown, data: { type: string; retries: number }) => callback(data)
    ipcRenderer.on('scanner:failed', handler)
    return () => ipcRenderer.removeListener('scanner:failed', handler)
  }
}
