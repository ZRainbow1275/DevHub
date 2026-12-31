import fs from 'node:fs'
import path from 'node:path'
import { load as loadYaml } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { drawerDetailSelectionSchema } from './r8-runtime'
import {
  R8_IPC_CHANNELS,
  CLAUDE_STREAM_SCHEMA_VERSION,
  assertR8IpcRegistry,
  browserPopoutSchema,
  createPortDetailTargetKey,
  createPopoutPresentationKey,
  claudeCostSummarySchema,
  claudeStreamEventSchema,
  commandHistoryEntrySchema,
  customCommandSchema,
  csvRowStreamPayloadSchema,
  csvSessionEventSchema,
  csvTaskRowSchema,
  cursorCopilotSignalSchema,
  cursorCopilotStatusSchema,
  dataOwnershipExportAllRequestSchema,
  dataOwnershipListEntriesRequestSchema,
  dataOwnershipListEntriesResponseSchema,
  dataOwnershipListPathsResponseSchema,
  fusedSignalSchema,
  geminiPatternRuleInputSchema,
  geminiRuleReloadRequestSchema,
  injectCountdownStreamPayloadSchema,
  injectResultSchema,
  monitorPopoutSchema,
  monitorSnapshotSchema,
  cloudSyncResultSchema,
  diagnosticPackOptionsSchema,
  diagnosticPreviewSchema,
  permissionCheckResultSchema,
  permissionRequestSchema,
  skillFrontmatterSchema,
  skillInputSchema,
  skillLoadErrorSchema,
  skillListStreamPayloadSchema,
  skillSchema,
  ocrCapabilitiesSchema,
  ocrDisabledResponseSchema,
  panelPopoutSurfaceSchema,
  popoutBridgeMessageSchema,
  popoutCreateRequestSchema,
  drawerLayoutRecordSchema,
  drawerMorphToPopoutRequestSchema,
  drawerSaveLayoutRequestSchema,
  popoutHandoffStateSchema,
  popoutTargetSchema,
  processBatchProgressSchema,
  processBatchRequestSchema,
  processTerminationRequestSchema,
  popoutThemeSyncPayloadSchema,
  portDetailRequestSchema,
  portReleaseRequestSchema,
  portTargetResolutionRequestSchema,
  portTargetResolutionResultSchema,
  portPopoutPositionGetResponseSchema,
  portPopoutPositionSaveRequestSchema,
  portPopoutOpenRequestSchema,
  r8RuntimeSchemaRegistry,
  sanitizeBrowserPopoutForPersistence,
  serializePopoutLegacyTargetId,
  securityTierSchema,
  titlePatternRuleSchema,
  titleRuleReloadRequestSchema,
  thumbnailBatchRequestSchema,
  thumbnailRefreshRequestSchema,
  toolDetectionStateSchema,
  windowTargetResolutionRequestSchema,
  windowTargetResolutionResultSchema,
  windowExactOperationRequestSchema,
  windowVdWatchPayloadSchema,
  watchdogEventStreamPayloadSchema
} from './r8-runtime'
import { BUILTIN_SKILL_NAMES, BUILTIN_SKILLS } from '../skill-builtins'

function extractSkillFrontmatter(markdown: string): unknown {
  const trimmed = markdown.trimStart()
  const end = trimmed.indexOf('\n---', 3)
  if (!trimmed.startsWith('---') || end === -1) throw new Error('missing frontmatter')
  return loadYaml(trimmed.slice(3, end))
}

function walkMarkdownFiles(root: string): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkMarkdownFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(fullPath)
    }
  }
  return files
}

const drawerState = (slot: 'top' | 'right' | 'bottom' | 'floating' | 'statusbar') => ({
  slot,
  open: slot === 'floating',
  pinned: slot === 'floating',
  contentId: slot === 'floating' ? 'popout.manager' : null,
  scope: 'global' as const,
  size: 320,
  updatedAt: 1
})

it('parses current four-slot drawer layouts and one legacy floating record only', () => {
  const dockedStates = (['top', 'right', 'bottom', 'statusbar'] as const).map(drawerState)
  expect(drawerLayoutRecordSchema.parse({ name: 'current', states: dockedStates, savedAt: 1 }).states).toEqual(dockedStates)
  expect(drawerLayoutRecordSchema.parse({
    name: 'legacy',
    states: [...dockedStates, drawerState('floating')],
    savedAt: 1
  }).states).toHaveLength(5)
  expect(drawerLayoutRecordSchema.safeParse({ name: 'partial', states: dockedStates.slice(1), savedAt: 1 }).success).toBe(false)
  expect(drawerLayoutRecordSchema.safeParse({
    name: 'oversized',
    states: [...dockedStates, drawerState('floating'), drawerState('right')],
    savedAt: 1
  }).success).toBe(false)
  expect(drawerSaveLayoutRequestSchema.parse({
    name: 'current',
    states: Object.fromEntries(dockedStates.map(state => [state.slot, state]))
  }).states).toEqual(Object.fromEntries(dockedStates.map(state => [state.slot, state])))
})

function extractPromptDeclaredChannels(): string[] {
  const promptsRoot = path.resolve(process.cwd(), '..', 'prompts', '0503-2')
  const channels = new Set<string>()
  for (const filePath of walkMarkdownFiles(promptsRoot)) {
    const sourceText = fs.readFileSync(filePath, 'utf8')
    for (const match of sourceText.matchAll(/^\s*([a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*){1,3}):\s*\{/gm)) {
      channels.add(match[1])
    }
  }
  return Array.from(channels).sort()
}

describe('R8 runtime contracts', () => {
  it('validates command history entries with bounded use counts', () => {
    expect(commandHistoryEntrySchema.parse({
      commandId: 'monitor.ai-task',
      invokedAt: 1_700_000_000_000,
      confirmedBy: null,
      useCount: 3
    })).toMatchObject({
      commandId: 'monitor.ai-task',
      useCount: 3
    })

    expect(() => commandHistoryEntrySchema.parse({
      commandId: '',
      invokedAt: -1,
      useCount: 0
    })).toThrow()
  })

  it('validates port popout position persistence contracts', () => {
    expect(portPopoutPositionSaveRequestSchema.parse({
      port: 3000,
      position: { x: 220, y: 360 },
      size: { width: 420, height: 340 }
    })).toMatchObject({
      port: 3000,
      position: { x: 220, y: 360 },
      size: { width: 420, height: 340 }
    })

    expect(portPopoutPositionGetResponseSchema.parse({
      success: true,
      port: 3000,
      position: null
    })).toMatchObject({
      success: true,
      port: 3000,
      position: null
    })
  })

  it('uses strict generation-aware identities for every popout target family', () => {
    const process = { kind: 'process', pid: 4321, processStartedAt: 1_000 } as const
    const window = {
      kind: 'window',
      hwnd: 9988,
      ownerPid: 4321,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: 'window-fingerprint-9988',
      windowLeaseId: 7
    } as const
    const port = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '0.0.0.0:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4321, processStartedAt: 1_000 }
    } as const
    const aiTask = {
      kind: 'ai-task',
      taskId: 'task-1',
      taskStartedAt: 1_000,
      managedSessionId: 'managed-session-1'
    } as const

    const targetBySurface = {
      port,
      monitor: { kind: 'monitor-main' },
      process: { kind: 'singleton', surface: 'process' },
      window: { kind: 'singleton', surface: 'window' },
      'port-full': { kind: 'singleton', surface: 'port-full' },
      dashboard: { kind: 'singleton', surface: 'dashboard' },
      topology: { kind: 'singleton', surface: 'topology' },
      'r8-ops': { kind: 'singleton', surface: 'r8-ops' },
      'process-detail': process,
      'window-detail': window,
      'port-detail': port,
      'ai-task-detail': aiTask,
      'dashboard-widget': { kind: 'dashboard-widget', instanceId: 'widget-process-summary', widgetId: 'process-summary' },
      'monitor-full': { kind: 'singleton', surface: 'monitor-full' },
      drawer: { kind: 'drawer', contentId: 'notifications.top' }
    } as const

    expect(panelPopoutSurfaceSchema.options).toHaveLength(13)
    expect(panelPopoutSurfaceSchema.options).toContain('port-full')

    for (const [surface, target] of Object.entries(targetBySurface)) {
      expect(popoutCreateRequestSchema.safeParse({
        surface,
        targetId: serializePopoutLegacyTargetId(popoutTargetSchema.parse(target)),
        target,
        mode: 'browserwindow',
        route: '/monitor'
      }).success, surface).toBe(true)
    }
    expect(portPopoutOpenRequestSchema.parse({ port: 3000, pid: 4321, trigger: 'click' }).mode)
      .toBe('browserwindow')
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port',
      targetId: serializePopoutLegacyTargetId(port),
      target: port,
      mode: 'floating'
    }).success).toBe(false)
    expect(portPopoutOpenRequestSchema.safeParse({
      port: 3000,
      pid: 4321,
      trigger: 'click',
      mode: 'floating'
    }).success).toBe(false)

    expect(popoutCreateRequestSchema.safeParse({
      surface: 'process',
      targetId: serializePopoutLegacyTargetId(process),
      target: process
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'window',
      targetId: serializePopoutLegacyTargetId(window),
      target: window
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port-full',
      targetId: 'r8-panel-port-full',
      target: port
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port-full',
      targetId: 'port:3000',
      target: { kind: 'singleton', surface: 'port-full' }
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port',
      targetId: serializePopoutLegacyTargetId(port),
      target: { kind: 'singleton', surface: 'port-full' }
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'process-detail',
      targetId: serializePopoutLegacyTargetId(process),
      target: process
    }).success).toBe(true)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'window-detail',
      targetId: serializePopoutLegacyTargetId(window),
      target: window
    }).success).toBe(true)

    expect(createPopoutPresentationKey('process-detail', process)).not.toBe(
      createPopoutPresentationKey('process-detail', { ...process, processStartedAt: 1_001 })
    )
    expect(createPopoutPresentationKey('window-detail', window)).not.toBe(
      createPopoutPresentationKey('window-detail', { ...window, ownerProcessStartedAt: 1_001 })
    )
    expect(createPopoutPresentationKey('port-detail', port)).not.toBe(
      createPopoutPresentationKey('port-detail', {
        ...port,
        owner: { ...port.owner, processStartedAt: 1_001 }
      })
    )
    expect(createPopoutPresentationKey('ai-task-detail', aiTask)).not.toBe(
      createPopoutPresentationKey('ai-task-detail', { ...aiTask, taskStartedAt: 1_001 })
    )
  })

  it('keys port detail work by the full tuple and requires a request lease id', () => {
    const target = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4321, processStartedAt: 1_000 }
    } as const
    const requestId = '11111111-1111-4111-8111-111111111111'

    expect(portDetailRequestSchema.parse({ target, requestId })).toEqual({ target, requestId })
    expect(createPortDetailTargetKey(target)).not.toBe(createPortDetailTargetKey({
      ...target,
      localAddress: '0.0.0.0:3000'
    }))
    expect(createPortDetailTargetKey(target)).not.toBe(createPortDetailTargetKey({
      ...target,
      owner: { ...target.owner, processStartedAt: 1_001 }
    }))
    expect(portDetailRequestSchema.safeParse({ target }).success).toBe(false)
    expect(portDetailRequestSchema.safeParse({ target, requestId, port: 3000 }).success).toBe(false)

    const releaseRequest = {
      target,
      requestId,
      confirmedBy: 'port-release-confirm-dialog'
    }
    expect(portReleaseRequestSchema.parse(releaseRequest)).toEqual(releaseRequest)
    expect(portReleaseRequestSchema.safeParse({ ...releaseRequest, port: 3000 }).success).toBe(false)
    expect(portReleaseRequestSchema.safeParse({ ...releaseRequest, confirmedBy: 'ok' }).success).toBe(false)
  })

  it('requires full snapshots and returns only typed strict-target resolution states', () => {
    const requestId = '11111111-1111-4111-8111-111111111111'
    const port = {
      port: 3000,
      pid: 4321,
      processName: 'node.exe',
      state: 'LISTENING',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      foreignAddress: '*:*'
    } as const
    const windowInfo = {
      hwnd: 9988,
      title: 'Dev server',
      processName: 'node.exe',
      pid: 4321,
      className: 'ConsoleWindowClass',
      rect: { x: 0, y: 0, width: 800, height: 600 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    }
    const portTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4321, processStartedAt: 1_000 }
    } as const
    const windowTarget = {
      kind: 'window',
      hwnd: 9988,
      ownerPid: 4321,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: 'window-fingerprint-9988',
      windowLeaseId: 7
    } as const

    expect(portTargetResolutionRequestSchema.parse({ port, requestId })).toEqual({ port, requestId })
    expect(windowTargetResolutionRequestSchema.parse({ window: windowInfo, requestId })).toEqual({ window: windowInfo, requestId })
    expect(portTargetResolutionRequestSchema.safeParse({ port: 3000, requestId }).success).toBe(false)
    expect(windowTargetResolutionRequestSchema.safeParse({ hwnd: 9988, pid: 4321, requestId }).success).toBe(false)
    expect(portTargetResolutionResultSchema.parse({
      status: 'resolved',
      target: portTarget,
      retryable: false,
      requestId,
      observedAt: 10
    })).toMatchObject({ status: 'resolved', target: portTarget })
    expect(windowTargetResolutionResultSchema.parse({
      status: 'resolved',
      target: windowTarget,
      retryable: false,
      requestId,
      observedAt: 10
    })).toMatchObject({ status: 'resolved', target: windowTarget })
    expect(portTargetResolutionResultSchema.safeParse({
      status: 'pid-reused',
      target: portTarget,
      retryable: false,
      requestId,
      observedAt: 10
    }).success).toBe(false)
    expect(windowTargetResolutionResultSchema.safeParse({
      status: 'scanner-not-ready',
      target: null,
      retryable: true,
      requestId,
      observedAt: 10,
      ownerProcessStartedAt: 1_000
    }).success).toBe(false)
  })

  it('requires operation-specific payloads and confirmation for exact window actions', () => {
    const target = {
      kind: 'window' as const,
      hwnd: 9988,
      ownerPid: 4321,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: 'window-fingerprint-9988',
      windowLeaseId: 7
    }
    expect(windowExactOperationRequestSchema.parse({
      target,
      operation: 'move-resize',
      rect: { x: 10, y: 20, width: 800, height: 600 },
      confirmedBy: 'window-detail'
    })).toMatchObject({ target, operation: 'move-resize' })
    expect(windowExactOperationRequestSchema.safeParse({ target, operation: 'close' }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({ target, operation: 'focus' }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({ target, operation: 'focus', confirmedBy: 'window-card' }).success).toBe(true)
    expect(windowExactOperationRequestSchema.safeParse({
      target: { ...target, windowLeaseId: undefined },
      operation: 'focus',
      confirmedBy: 'window-card'
    }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({ target, operation: 'set-opacity' }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({
      target,
      operation: 'send-safe-keys',
      keys: 'Escape'
    }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({
      target,
      operation: 'send-text',
      text: 'exact text',
      confirmedBy: 'process-batch-confirm-dialog'
    }).success).toBe(true)
    expect(windowExactOperationRequestSchema.safeParse({
      target,
      operation: 'send-text',
      confirmedBy: 'process-batch-confirm-dialog'
    }).success).toBe(false)
    expect(windowExactOperationRequestSchema.safeParse({
      target: { kind: 'window', hwnd: 9988, ownerPid: 4321, fingerprintHash: 'window-fingerprint-9988' },
      operation: 'kill-process',
      confirmedBy: 'window-detail'
    }).success).toBe(false)
  })

  it('requires one complete ordered exact identity per thumbnail capture HWND', () => {
    const target = {
      kind: 'window' as const,
      hwnd: 9988,
      ownerPid: 4321,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: 'window-fingerprint-9988',
      windowLeaseId: 7
    }
    expect(thumbnailBatchRequestSchema.safeParse({ hwnds: [9988], maxAgeMs: 0 }).success).toBe(false)
    expect(thumbnailBatchRequestSchema.safeParse({ hwnds: [9988], targets: [{ ...target, hwnd: 9989 }], maxAgeMs: 0 }).success).toBe(false)
    expect(thumbnailBatchRequestSchema.safeParse({ hwnds: [9988], targets: [target], maxAgeMs: 0 }).success).toBe(true)
    expect(thumbnailRefreshRequestSchema.safeParse({ hwnd: 9988, target: { ...target, hwnd: 9989 } }).success).toBe(false)
    expect(thumbnailRefreshRequestSchema.safeParse({ hwnd: 9988, target }).success).toBe(true)
  })

  it('requires an exact generation and confirmation actor for process termination', () => {
    expect(processTerminationRequestSchema.parse({
      target: { kind: 'process', pid: 4321, processStartedAt: 1_000 },
      confirmedBy: 'process-terminate-confirm-dialog'
    })).toMatchObject({ target: { pid: 4321, processStartedAt: 1_000 } })
    expect(processTerminationRequestSchema.safeParse({
      target: { kind: 'process', pid: 4321 },
      confirmedBy: 'process-terminate-confirm-dialog'
    }).success).toBe(false)
    expect(processTerminationRequestSchema.safeParse({
      target: { kind: 'process', pid: 4321, processStartedAt: 1_000 }
    }).success).toBe(false)
  })

  it('requires one exact selected process generation per process batch focus target', () => {
    const target = { kind: 'process' as const, pid: 4321, processStartedAt: 1_000 }
    expect(processBatchRequestSchema.safeParse({ action: 'focus', pids: [4321], args: {} }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'focus',
      pids: [4321],
      targets: [target],
      args: {},
      confirmedBy: 'process-batch-window-focus'
    }).success).toBe(true)
    expect(processBatchRequestSchema.safeParse({
      action: 'focus',
      pids: [4321],
      targets: [{ ...target, pid: 4322 }],
      args: {},
      confirmedBy: 'process-batch-window-focus'
    }).success).toBe(false)
  })

  it('rejects duplicate PIDs and non-equal exact target sets for process batches', () => {
    const target = { kind: 'process' as const, pid: 4321, processStartedAt: 1_000 }
    expect(processBatchRequestSchema.safeParse({
      action: 'tag',
      pids: [4321, 4321],
      args: { tag: 'duplicate' }
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'focus',
      pids: [4321, 4322],
      targets: [target, { ...target, pid: 4323 }],
      args: {},
      confirmedBy: 'process-batch-window-focus'
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'tag',
      pids: [4321],
      args: { tag: 'unknown-field' },
      unexpected: true
    }).success).toBe(false)
  })

  it('requires terminal process batch progress to account for every PID', () => {
    const base = {
      jobId: '11111111-1111-4111-8111-111111111111',
      total: 2,
      completed: 1,
      failed: 0,
      results: [{ pid: 4321, status: 'ok' as const }]
    }
    expect(processBatchProgressSchema.safeParse({ ...base, state: 'running' }).success).toBe(true)
    expect(processBatchProgressSchema.safeParse({ ...base, state: 'completed' }).success).toBe(false)
    expect(processBatchProgressSchema.safeParse({ ...base, state: 'cancelled' }).success).toBe(false)
    expect(processBatchProgressSchema.safeParse({
      ...base,
      completed: 2,
      results: [
        { pid: 4321, status: 'ok' as const },
        { pid: 4322, status: 'skipped' as const }
      ],
      state: 'cancelled'
    }).success).toBe(true)
  })

  it('requires one actor-bound exact process generation per process batch text target', () => {
    const target = { kind: 'process' as const, pid: 4321, processStartedAt: 1_000 }
    expect(processBatchRequestSchema.safeParse({
      action: 'inject-text',
      pids: [4321],
      args: { text: 'exact text' },
      confirmedBy: 'process-batch-confirm-dialog'
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'inject-text',
      pids: [4321],
      targets: [target],
      args: { text: 'exact text' }
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'inject-text',
      pids: [4321],
      targets: [target],
      args: { text: 'exact text' },
      confirmedBy: 'process-batch-confirm-dialog'
    }).success).toBe(true)
  })

  it('requires one confirmed exact process generation per watchdog batch target', () => {
    const target = { kind: 'process' as const, pid: 4321, processStartedAt: 1_000 }
    expect(processBatchRequestSchema.safeParse({
      action: 'add-watchdog',
      pids: [4321],
      args: {},
      confirmed: true,
      confirmedBy: 'process-batch-watchdog-confirm-dialog'
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'add-watchdog',
      pids: [4321],
      targets: [target],
      args: {},
      confirmed: true
    }).success).toBe(false)
    expect(processBatchRequestSchema.safeParse({
      action: 'add-watchdog',
      pids: [4321],
      targets: [target],
      args: {},
      confirmed: true,
      confirmedBy: 'process-batch-watchdog-confirm-dialog'
    }).success).toBe(true)
  })

  it('rejects malformed, weak, and surface-incompatible popout identities', () => {
    expect(popoutTargetSchema.safeParse({ kind: 'process', pid: 4321 }).success).toBe(false)
    expect(popoutTargetSchema.safeParse({ kind: 'window', hwnd: 9988, ownerPid: 4321 }).success).toBe(false)
    expect(popoutTargetSchema.safeParse({
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4321 }
    }).success).toBe(false)
    expect(popoutTargetSchema.safeParse({ kind: 'ai-task', taskId: 'task-1' }).success).toBe(false)
    expect(popoutTargetSchema.safeParse({ kind: 'monitor-toolbar', toolbarId: 'monitor-tabs' }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'monitor-toolbar',
      targetId: 'toolbarId:monitor-tabs',
      target: { kind: 'monitor-toolbar', toolbarId: 'monitor-tabs' }
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'process-detail',
      targetId: 'hwnd:9988',
      target: {
        kind: 'window',
        hwnd: 9988,
        ownerPid: 4321,
        fingerprintHash: 'window-fingerprint-9988'
      }
    }).success).toBe(false)
    expect(() => createPopoutPresentationKey('port-detail', {
      kind: 'process',
      pid: 4321,
      processStartedAt: 1_000
    })).toThrow('E_VALIDATION')
  })

  it('requires a strict content-ready handoff acknowledgement and keeps readiness waiting opt-in', () => {
    expect(popoutCreateRequestSchema.parse({
      surface: 'monitor-full',
      targetId: 'r8-panel-monitor-full'
    }).awaitContentReady).toBe(false)
    expect(popoutCreateRequestSchema.parse({
      surface: 'monitor-full',
      targetId: 'r8-panel-monitor-full',
      awaitContentReady: true
    }).awaitContentReady).toBe(true)

    const valid = {
      windowId: 'popout-1',
      type: 'content-ready',
      transactionId: '11111111-1111-4111-8111-111111111111',
      nonce: '22222222-2222-4222-8222-222222222222',
      handoffRevision: 1,
      handoffHash: 'a'.repeat(64),
      paintedAt: 1_000
    } as const
    expect(popoutBridgeMessageSchema.parse(valid)).toEqual(valid)
    expect(popoutBridgeMessageSchema.safeParse({ ...valid, nonce: 'predictable' }).success).toBe(false)
    expect(popoutBridgeMessageSchema.safeParse({ ...valid, handoffHash: 'a'.repeat(63) }).success).toBe(false)
    expect(popoutBridgeMessageSchema.safeParse({ ...valid, handoffRevision: 0 }).success).toBe(false)
  })

  it('validates the durable local-handoff journal and explicit commit contract', () => {
    const transaction = {
      transactionId: '11111111-1111-4111-8111-111111111111',
      nonce: '22222222-2222-4222-8222-222222222222',
      handoffRevision: 1,
      handoffHash: 'a'.repeat(64)
    }
    const target = {
      kind: 'port' as const,
      protocol: 'TCP' as const,
      localAddress: '127.0.0.1',
      port: 3000,
      owner: { kind: 'process' as const, pid: 4321, processStartedAt: 1_000 }
    }
    const presentationKey = createPopoutPresentationKey('port', target)
    const commit = { windowId: 'popout-source', type: 'handoff-commit' as const, ...transaction }
    expect(popoutBridgeMessageSchema.parse(commit)).toEqual(commit)

    const recovery = browserPopoutSchema.parse({
      windowId: 'local-handoff:popout-source',
      surface: 'port',
      targetId: 'port:3000:pid:4321',
      target,
      presentationKey,
      targetState: 'resolved',
      handoffState: {
        schemaVersion: 1,
        kind: 'port-floating',
        trigger: 'api',
        minimized: false,
        themeIsolated: false,
        syncPolicy: { direction: 'both' }
      },
      localHandoffJournal: {
        schemaVersion: 1,
        sourceWindowId: commit.windowId,
        ...transaction,
        phase: 'committed'
      },
      mode: 'floating',
      route: '/monitor?port=3000',
      title: 'Port 3000',
      pinned: false,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    })
    expect(recovery.localHandoffJournal?.phase).toBe('committed')
    expect(browserPopoutSchema.safeParse({
      ...recovery,
      localHandoffJournal: { ...recovery.localHandoffJournal, transactionId: 'predictable' }
    }).success).toBe(false)
    expect(popoutBridgeMessageSchema.safeParse({ ...commit, extra: true }).success).toBe(false)
  })

  it('sanitizes exact entity targets and transient handoff state before persistence', () => {
    const record = browserPopoutSchema.parse({
      windowId: 'popout-sensitive-port',
      surface: 'port',
      targetId: 'port:3000:pid:4321',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'process', pid: 4321, processStartedAt: 9_000 }
      },
      presentationKey: 'port@v1:sensitive',
      targetState: 'resolved',
      handoffState: {
        schemaVersion: 1,
        kind: 'port-floating',
        trigger: 'api',
        minimized: false,
        themeIsolated: false,
        syncPolicy: { direction: 'both' }
      },
      localHandoffJournal: {
        schemaVersion: 1,
        sourceWindowId: 'popout-source',
        transactionId: '11111111-1111-4111-8111-111111111111',
        nonce: '22222222-2222-4222-8222-222222222222',
        handoffRevision: 1,
        handoffHash: 'a'.repeat(64),
        phase: 'committed'
      },
      mode: 'browserwindow',
      route: '/monitor?port=3000',
      title: 'Port 3000 PID 4321',
      pinned: true,
      bounds: { x: 10, y: 20, width: 420, height: 300 },
      createdAt: 1,
      bridgeState: 'connected'
    })

    const persisted = sanitizeBrowserPopoutForPersistence(record)
    const serialized = JSON.stringify(persisted)
    expect(persisted).toMatchObject({
      windowId: record.windowId,
      targetId: `runtime:${record.windowId}`,
      targetState: 'unresolved',
      route: '/monitor',
      title: 'DevHub port',
      bounds: record.bounds,
      pinned: false,
      alwaysOnTop: false
    })
    expect(persisted).not.toHaveProperty('target')
    expect(persisted).not.toHaveProperty('presentationKey')
    expect(persisted).not.toHaveProperty('handoffState')
    expect(persisted).not.toHaveProperty('localHandoffJournal')
    for (const secret of ['3000', '4321', '127.0.0.1', '9000']) expect(serialized).not.toContain(secret)

    const terminalDrawer = browserPopoutSchema.parse({
      windowId: 'popout-sensitive-terminal',
      surface: 'drawer',
      targetId: 'contentId:terminal',
      target: { kind: 'drawer', contentId: 'terminal' },
      targetState: 'resolved',
      handoffState: {
        schemaVersion: 1,
        kind: 'drawer',
        state: {
          slot: 'bottom',
          open: true,
          pinned: true,
          contentId: 'terminal',
          scope: 'project',
          updatedAt: 1
        },
        terminalSelection: {
          kind: 'managed-shell',
          managedSessionId: '11111111-1111-4111-8111-111111111111',
          cwd: 'D:/sensitive-project',
          cwdSource: 'explicit',
          shell: 'pwsh',
          view: 'terminal'
        }
      },
      mode: 'browserwindow',
      route: '/panel/drawer?cwd=D%3A%2Fsensitive-project',
      title: 'Terminal D:/sensitive-project',
      pinned: true,
      bounds: null,
      createdAt: 1,
      bridgeState: 'connected'
    })
    const persistedDrawer = sanitizeBrowserPopoutForPersistence(terminalDrawer)
    expect(persistedDrawer).toMatchObject({
      target: { kind: 'drawer', contentId: 'terminal' },
      targetState: 'unresolved',
      route: '/panel/drawer',
      title: 'DevHub drawer'
    })
    expect(persistedDrawer).not.toHaveProperty('handoffState')
    expect(JSON.stringify(persistedDrawer)).not.toContain('D:/sensitive-project')
  })

  it('validates versioned surface-compatible handoff state without accepting loose drawer content', () => {
    const portState = {
      schemaVersion: 1,
      kind: 'port-floating',
      trigger: 'api',
      pinned: true,
      minimized: false,
      themeIsolated: true,
      syncPolicy: { theme: false, direction: 'isolated' }
    } as const
    const drawerState = {
      schemaVersion: 1,
      kind: 'drawer',
      state: {
        slot: 'right',
        open: true,
        pinned: true,
        contentId: 'monitor.port-detail',
        scope: 'monitor',
        width: 640,
        updatedAt: 1_000
      }
    } as const

    expect(popoutHandoffStateSchema.parse(portState)).toMatchObject(portState)
    expect(popoutHandoffStateSchema.parse(drawerState)).toEqual(drawerState)
    const portDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
    } as const
    const exactPortDrawerState = {
      ...drawerState,
      portDetailTarget,
      portSelectionRevision: 7
    } as const
    expect(popoutHandoffStateSchema.parse(exactPortDrawerState)).toEqual(exactPortDrawerState)
    expect(popoutHandoffStateSchema.safeParse({ ...exactPortDrawerState, portSelectionRevision: undefined }).success).toBe(false)
    expect(popoutHandoffStateSchema.safeParse({
      ...exactPortDrawerState,
      state: { ...exactPortDrawerState.state, contentId: 'settings' }
    }).success).toBe(false)
    const neutralDrawerState = {
      ...drawerState,
      state: { ...drawerState.state, contentId: 'monitor.detail-selection' }
    } as const
    expect(popoutHandoffStateSchema.parse(neutralDrawerState)).toEqual(neutralDrawerState)
    const neutralTarget = { kind: 'drawer', contentId: neutralDrawerState.state.contentId }
    expect(popoutTargetSchema.parse(neutralTarget)).toEqual(neutralTarget)
    expect(popoutHandoffStateSchema.safeParse({
      ...neutralDrawerState,
      portDetailTarget,
      portSelectionRevision: 7
    }).success).toBe(false)
    expect(popoutHandoffStateSchema.safeParse({ ...portState, schemaVersion: 2 }).success).toBe(false)
    expect(popoutHandoffStateSchema.safeParse({
      ...portState,
      syncPolicy: { ...portState.syncPolicy, unknownState: true }
    }).success).toBe(false)
    expect(popoutHandoffStateSchema.safeParse({ ...drawerState, state: { ...drawerState.state, contentId: 'unregistered' } }).success).toBe(false)
    expect(popoutHandoffStateSchema.safeParse({ ...drawerState, extra: true }).success).toBe(false)
    const terminalSelection = {
      kind: 'managed-shell',
      managedSessionId: '11111111-1111-4111-8111-111111111111',
      cwd: 'D:/project',
      cwdSource: 'project',
      shell: 'pwsh',
      view: 'task-output'
    } as const
    const terminalDrawerState = {
      schemaVersion: 1,
      kind: 'drawer',
      state: { ...drawerState.state, slot: 'bottom', contentId: 'terminal' },
      terminalSelection
    } as const
    expect(popoutHandoffStateSchema.parse(terminalDrawerState)).toEqual(terminalDrawerState)
    expect(popoutHandoffStateSchema.safeParse({
      ...terminalDrawerState,
      terminalSelection: { ...terminalSelection, extra: true }
    }).success).toBe(false)
    expect(drawerMorphToPopoutRequestSchema.parse({
      slot: 'bottom',
      contentId: 'terminal',
      terminalSelection
    })).toEqual({ slot: 'bottom', contentId: 'terminal', terminalSelection })
    expect(drawerMorphToPopoutRequestSchema.parse({
      slot: 'right',
      contentId: 'monitor.port-detail',
      portDetailTarget,
      portSelectionRevision: 7
    })).toEqual({
      slot: 'right',
      contentId: 'monitor.port-detail',
      portDetailTarget,
      portSelectionRevision: 7
    })
    expect(drawerMorphToPopoutRequestSchema.safeParse({
      slot: 'right',
      contentId: 'monitor.port-detail',
      portDetailTarget
    }).success).toBe(false)
    expect(drawerMorphToPopoutRequestSchema.safeParse({
      slot: 'bottom',
      contentId: 'terminal',
      terminalSelection,
      extra: true
    }).success).toBe(false)
    expect(popoutBridgeMessageSchema.parse({
      windowId: 'popout-terminal',
      type: 'drawer-terminal-selection',
      terminalSelection
    })).toEqual({ windowId: 'popout-terminal', type: 'drawer-terminal-selection', terminalSelection })
    expect(popoutBridgeMessageSchema.safeParse({
      windowId: 'popout-terminal',
      type: 'drawer-terminal-selection',
      terminalSelection: { ...terminalSelection, extra: true }
    }).success).toBe(false)
    expect(popoutHandoffStateSchema.parse({
      ...terminalDrawerState,
      terminalSelection: {
        taskId: 'legacy-task',
        taskStartedAt: 200,
        managedSessionId: '11111111-1111-4111-8111-111111111111'
      }
    })).toMatchObject({ terminalSelection: { taskId: 'legacy-task' } })
    expect(popoutHandoffStateSchema.safeParse({
      ...terminalDrawerState,
      terminalSelection: { ...terminalSelection, view: 'ai-output' }
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'drawer',
      targetId: 'contentId:monitor.port-detail',
      target: { kind: 'drawer', contentId: 'monitor.port-detail' },
      handoffState: drawerState
    }).success).toBe(true)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port',
      targetId: 'port:3000',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'ownerless' }
      },
      handoffState: portState
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'drawer',
      targetId: 'contentId:monitor.port-detail',
      target: { kind: 'drawer', contentId: 'monitor.port-detail' },
      handoffState: {
        ...drawerState,
        state: { ...drawerState.state, slot: 'floating' }
      }
    }).success).toBe(false)
    expect(popoutCreateRequestSchema.safeParse({
      surface: 'port',
      targetId: 'port:3000',
      target: {
        kind: 'port',
        protocol: 'TCP',
        localAddress: '127.0.0.1',
        port: 3000,
        owner: { kind: 'ownerless' }
      },
      handoffState: drawerState
    }).success).toBe(false)
  })

  it('validates custom command storage without eval-capable handler scripts', () => {
    expect(customCommandSchema.parse({
      id: 'custom.audit-pack',
      label: 'Run audit pack',
      handlerScript: 'skill:run audit-pack',
      confirmedBy: 'vitest'
    })).toMatchObject({
      id: 'custom.audit-pack',
      enabled: true,
      savedAt: 0
    })

    expect(() => customCommandSchema.parse({
      id: 'custom.bad',
      label: 'Unsafe command',
      handlerScript: 'eval("danger")',
      confirmedBy: 'vitest'
    })).toThrow()
  })

  it('keeps R8.B and R8.C IPC channels unique and feature mapped', () => {
    const registry = assertR8IpcRegistry()
    const channels = registry.map(item => item.channel)

    expect(R8_IPC_CHANNELS.length).toBeGreaterThanOrEqual(298)
    expect(new Set(channels).size).toBe(channels.length)
    expect(channels).toContain('popout:create')
    expect(channels).toContain('status:aggregate')
    expect(channels).toContain('zod:validate-payload')
    expect(channels).toContain('ocr:recognize')
    expect(channels).toContain('cli:detect-all')
    expect(channels).toContain('cli:detect-one')
    expect(channels).toContain('cli:clear-tool-override')
    expect(channels).toContain('task:get-stats')
    expect(channels).toContain('task:retry')
    expect(channels).toContain('task:state-stream')
    expect(channels).toContain('watchdog:event-stream')
    expect(channels).toContain('inject:get-whitelist')
    expect(channels).toContain('inject:countdown-stream')
    expect(channels).toContain('recording:start')
    expect(channels).toContain('recording:get-events')
    expect(channels).toContain('recording:get-replay-state')
    expect(channels).toContain('recording:get-events-window')
    expect(channels).toContain('recording:get-cast')
    expect(channels).toContain('recording:list-anchors')
    expect(channels).toContain('recording:get-screenshot')
    expect(channels).toContain('recording:get-fs-snapshot-at')
    expect(channels).toContain('recording:export-asciinema')
    expect(channels).toContain('recording:export-zip')
    expect(channels).toContain('recording:delete')
    expect(channels).toContain('topology:build-global-graph')
    expect(channels).toContain('topology:network')
    expect(channels).toContain('topology:neural')
    expect(channels).toContain('topology:save-snapshot')
    expect(channels).toContain('topology:list-snapshots')
    expect(channels).toContain('topology:export')
    expect(channels).toContain('topology:warm-scope-global')
    expect(channels).toContain('flow:get-attached')
    expect(channels).toContain('flow:filter-edges')
    expect(channels).toContain('flow:scoped-stats')
    expect(channels).toContain('flow:export-timeline')
    expect(channels).toContain('flow:event-stream')
    expect(channels).toContain('flow:event-stream:unsubscribe')
    expect(channels).toContain('backup:restore')
    expect(channels).toContain('data-ownership:list-paths')
    expect(channels).toContain('data-ownership:list-entries')
    expect(channels).toContain('data-ownership:export-all')
    expect(channels).toContain('diagnostic:preview')
    expect(channels).toContain('diagnostic:list-redaction-rules')
    expect(channels).toContain('diagnostic:capture-screenshot')
    expect(channels).toContain('permission:request')
    expect(channels).toContain('permission:check')
    expect(channels).toContain('permission:revoke-all')
    expect(channels).toContain('skill:cloud-sync-status')
    expect(channels).toContain('skill:cloud-sync-trigger')
    expect(channels).toContain('skill:cloud-sync-list-remote')
    expect(channels).toContain('skill:list-stream')
    expect(channels).toContain('ocr:capabilities')
    expect(channels).toContain('ocr:list-supported-languages')
    expect(channels).toContain('diagnostic:purge')
    expect(channels).toContain('skill:write')
    expect(channels).toContain('obs:get-snapshot')
    expect(channels).toContain('obs:configure')
    expect(channels).toContain('obs:export-snapshot')
    expect(channels).toContain('obs:export-diagnostic-pack')
    expect(channels).toContain('obs:subscribe')
    expect(channels).toContain('obs:unsubscribe')
    expect(channels).toContain('recovery:check-dirty')
    expect(channels).toContain('recovery:restore-state')
    expect(channels).toContain('recovery:list-snapshots')
    expect(channels).toContain('recovery:create-checkpoint')
    expect(registry.find(item => item.channel === 'inject:execute')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'inject:execute')?.rateClass).toBe('medium_query')
    expect(registry.find(item => item.channel === 'backup:restore')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'data-ownership:export-all')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'recovery:restore-state')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'recording:start')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'recording:delete')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'diagnostic:purge')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'skill:write')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'skill:list-stream')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'task:retry')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'task:state-stream')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'window:vd-watch')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'watchdog:event-stream')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'watchdog:event-stream')?.rateClass).toBe('high_freq_scan')
    expect(registry.find(item => item.channel === 'inject:countdown-stream')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'inject:countdown-stream')?.rateClass).toBe('high_freq_scan')
    expect(registry.find(item => item.channel === 'permission:reset')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'ai:list-state-rules')?.featureFlag).toBe('R8.C.state.three-layer')
    expect(registry.find(item => item.channel === 'ai:override-rule')?.featureFlag).toBe('R8.C.state.three-layer')
    expect(registry.find(item => item.channel === 'ai:override-rule')?.confirmedByRequired).toBe(true)
    expect(registry.find(item => item.channel === 'ai:state-stream')?.featureFlag).toBe('R8.C.state.three-layer')
    expect(registry.find(item => item.channel === 'ai:state-stream')?.direction).toBe('main-to-renderer-stream')
    expect(registry.find(item => item.channel === 'ai:report-misreport')?.featureFlag).toBe('R8.C.feedback.loop')
    expect(registry.find(item => item.channel === 'ai:get-diagnostic-explain')?.featureFlag).toBe('R8.C.feedback.loop')
    expect(registry.find(item => item.channel === 'ai:reset-learned-weights')?.featureFlag).toBe('R8.C.feedback.loop')
    expect(registry.find(item => item.channel === 'ai:reset-learned-weights')?.confirmedByRequired).toBe(true)
  })

  it('validates display-backed virtual desktop watch payloads without fabricated desktops', () => {
    expect(windowVdWatchPayloadSchema.parse({
      eventType: 'display-metrics-changed',
      monitors: [{
        id: 10,
        name: 'Primary Panel',
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1,
        primary: true
      }],
      desktops: [],
      unavailableReason: 'E_NO_VIRTUAL_DESKTOPS_VISIBLE',
      emittedAt: 1_700_000_000_000
    })).toMatchObject({
      eventType: 'display-metrics-changed',
      desktops: [],
      unavailableReason: 'E_NO_VIRTUAL_DESKTOPS_VISIBLE'
    })

    expect(windowVdWatchPayloadSchema.parse({
      eventType: 'virtual-desktop-changed',
      monitors: [],
      desktops: [],
      emittedAt: 1_700_000_000_001
    })).toMatchObject({
      eventType: 'virtual-desktop-changed'
    })

    expect(() => windowVdWatchPayloadSchema.parse({
      eventType: 'virtual-desktop-switched',
      monitors: [],
      desktops: [],
      emittedAt: 1
    })).toThrow()
  })


  it('covers every IPC channel declared by prompts/0503-2 specs', () => {
    const declared = extractPromptDeclaredChannels()
    const implemented = new Set(R8_IPC_CHANNELS.map(item => item.channel))
    const explicitlyRetired = new Set([
      'popout:demote',
      'popout:promote-from-floating',
      'port:popout-demote',
      'window:batch-cancel',
      'window:batch-op',
      'window:batch-progress',
      'window:batch-undo'
    ])
    const missing = declared.filter(channel => !implemented.has(channel) && !explicitlyRetired.has(channel))

    expect(declared).toHaveLength(308)
    expect(missing).toEqual([])
    for (const channel of explicitlyRetired) {
      expect(declared).toContain(channel)
      expect(implemented).not.toContain(channel)
    }
    expect(R8_IPC_CHANNELS.find(item => item.channel === 'audit:purge')?.confirmedByRequired).toBe(true)
    expect(R8_IPC_CHANNELS.find(item => item.channel === 'elevation:execute')?.confirmedByRequired).toBe(true)
    expect(R8_IPC_CHANNELS.find(item => item.channel === 'watchdog-supervisor:install-service')?.confirmedByRequired).toBe(true)
  })

  it('exposes Zod source-of-truth schemas for cross-layer R8 payloads', () => {
    expect(Object.keys(r8RuntimeSchemaRegistry)).toEqual(expect.arrayContaining([
      'BrowserPopout',
      'PopoutThemeSyncPayload',
      'CommandPaletteEntry',
      'CommandHistoryEntry',
      'CustomCommand',
      'CustomCommandListResponse',
      'CustomCommandSaveResult',
      'CsvTaskRow',
      'FlowRequest',
      'FlowSnapshot',
      'FlowStats',
      'FlowWarning',
      'FlowExportResult',
      'FlowEventStreamRequest',
      'FlowEventStreamResponse',
      'FlowEventStreamPayload',
      'DagGraph',
      'DiagnosticExportRequest',
      'DiagnosticPackOptions',
      'DiagnosticPackManifest',
      'DiagnosticPreview',
      'DataOwnershipRootCategory',
      'DataOwnershipPathKind',
      'DataOwnershipPathSummary',
      'DataOwnershipListPathsResponse',
      'DataOwnershipListEntriesRequest',
      'DataOwnershipEntry',
      'DataOwnershipListEntriesResponse',
      'DataOwnershipExportAllRequest',
      'PermissionTtlGrant',
      'PermissionCheckResult',
      'CloudSyncStatus',
      'CloudSyncResult',
      'OcrCapabilities',
      'OcrDisabledResponse',
      'ToolDetectResult',
      'TaskRun',
      'TaskStateStreamPayload',
      'TaskStateTransition',
      'QueueStats',
      'SignalSource',
      'SignalSample',
      'WeightProfile',
      'SignalContributionSnapshot',
      'FusionConfig',
      'InstanceState',
      'StateAssertionRule',
      'StateTransitionEvent',
      'MisreportKind',
      'MisreportRecord',
      'WeightAdjustment',
      'DiagnosticExplain',
      'ReportMisreportRequest',
      'MisreportResponse',
      'ResetLearnedWeightsResponse',
      'FusedSignal',
      'InjectResult',
      'WatchdogSupervisorStatus',
      'SupervisorState',
      'HandshakeMessage',
      'RpcRequest',
      'RpcResponse',
      'MonitorSnapshot',
      'MonitorPopout',
      'ObservabilitySnapshot',
      'ObservabilityConfig',
      'ObservabilityExportSnapshotRequest',
      'ObservabilityDiagnosticPackResponse',
      'ObservabilitySubscribeResponse',
      'ObservabilityUnsubscribeRequest',
      'SchemaMeta',
      'IpcSchemaPair',
      'SchemaValidationVerdict',
      'SchemaMigrationStep',
      'ZodListSchemasResponse',
      'ZodValidatePayloadRequest',
      'ZodValidatePayloadResponse',
      'ZodMigrationStatusResponse',
      'SkillFrontmatter',
      'Skill',
      'SkillLoadError',
      'SkillEditorBuffer',
      'SkillValidationResult',
      'SkillTemplate',
      'CsvRowStreamPayload',
      'CsvSessionEvent',
      'RecordingSession',
      'RecordingManifest',
      'RecordingEvent',
      'RecordingStartRequest',
      'RecordingExportZipRequest',
      'RecordingReplayState',
      'RecordingGetReplayStateRequest',
      'RecordingGetEventsWindowRequest',
      'AsciinemaCast',
      'RecordingFsSnapshotResult',
      'GraphKind',
      'GraphLayout',
      'GraphSlice',
      'GraphSnapshot',
      'GraphExportResult',
      'GraphWarmScopeRequest',
      'RecoveryReport',
      'ReplayState',
      'TitlePatternRule',
      'CursorCopilotSignal',
      'CursorCopilotStatus',
      'TitleRuleReloadRequest',
      'ToolDetectionState',
      'ToolClearOverrideResponse',
      'ContractOnlyResponse',
      // 0602/01-spec — F1 AI window detection hardening schemas (ZOD-SINGLE-SOURCE registry parity).
      'ContentDetectionSignal',
      'EverActiveGate',
      'TerminationReason',
      'TerminationClassification',
      'InvariantViolation',
      'StateFlipLogEntry',
      // 0602/03-spec — ConsoleBridge utility-process RPC transport schemas.
      'ConsoleBridgeRpcMethod',
      'ConsoleBridgeReadParams',
      'ConsoleBridgeReadResult',
      'ConsoleBridgeInjectParams',
      'ConsoleBridgeInjectResult',
      'ConsoleBridgeProbeResult',
      'ConsoleBridgeRpcRequest',
      'ConsoleBridgeRpcResponse'
    ]))
  })

  it('validates BrowserWindow popout theme sync payloads with strict appearance axes', () => {
    expect(popoutThemeSyncPayloadSchema.safeParse({
      emittedAt: 1_000,
      settings: {
        appearance: {
          theme: 'cyberpunk',
          informationDensity: 'compact',
          radiusFamily: 'round',
          motionLevel: 'expressive',
          layoutMode: 'split',
          enableAnimations: true
        },
        window: { portPopout: { syncPolicyDefault: { theme: true } } }
      }
    }).success).toBe(true)

    expect(popoutThemeSyncPayloadSchema.safeParse({
      emittedAt: 1_000,
      settings: {
        appearance: {
          theme: 'surprise-theme'
        }
      }
    }).success).toBe(false)
  })

  it('validates data ownership settings-panel contracts without implicit path trust', () => {
    expect(dataOwnershipListPathsResponseSchema.parse({
      generatedAt: 1,
      roots: [{
        rootId: 'skills',
        label: 'User skills',
        description: 'Local skills directory',
        category: 'skills',
        path: 'C:/Users/DevHub/skills',
        kind: 'directory',
        exists: true,
        fileCount: 2,
        sizeBytes: 2048,
        updatedAt: 2,
        truncated: false,
        sensitive: true,
        exportable: true
      }]
    }).roots[0].rootId).toBe('skills')

    expect(dataOwnershipListEntriesRequestSchema.parse({
      rootId: 'skills'
    })).toEqual({ rootId: 'skills', relativePath: '' })

    expect(dataOwnershipListEntriesResponseSchema.safeParse({
      rootId: 'skills',
      rootPath: 'C:/Users/DevHub/skills',
      relativePath: '',
      absolutePath: 'C:/Users/DevHub/skills',
      kind: 'directory',
      exists: true,
      entries: [{
        name: 'review-skill',
        relativePath: 'review-skill',
        kind: 'directory',
        sizeBytes: 0,
        updatedAt: 3
      }],
      entriesTruncated: false,
      generatedAt: 4
    }).success).toBe(true)

    expect(dataOwnershipExportAllRequestSchema.parse({})).toEqual({ confirmedBy: 'data-ownership-panel' })
    expect(dataOwnershipListEntriesResponseSchema.safeParse({
      rootId: 'skills',
      rootPath: 'C:/Users/DevHub/skills',
      relativePath: '',
      absolutePath: 'C:/Users/DevHub/skills',
      kind: 'directory',
      exists: true,
      entries: [{ name: 'bad', relativePath: 'bad', kind: 'symlink', sizeBytes: 0, updatedAt: 1 }],
      entriesTruncated: false,
      generatedAt: 1
    }).success).toBe(false)
  })

  it('validates BrowserWindow popout multi-display restore metadata', () => {
    const popout = browserPopoutSchema.parse({
      windowId: 'popout-display-restore',
      surface: 'port',
      targetId: 6500,
      mode: 'browserwindow',
      route: '/monitor?port=6500',
      title: 'Port 6500',
      pinned: true,
      bounds: { x: 24, y: 24, width: 420, height: 300 },
      displayId: 1,
      pendingRestoreBounds: { x: 1944, y: 24, width: 420, height: 300 },
      pendingRestoreDisplayId: 2,
      displayMigratedAt: 4_444,
      createdAt: 1_000,
      bridgeState: 'connected'
    })

    expect(popout.displayId).toBe(1)
    expect(popout.pendingRestoreDisplayId).toBe(2)
    expect(browserPopoutSchema.safeParse({
      ...popout,
      pendingRestoreBounds: { x: 1, y: 1, width: 0, height: 300 }
    }).success).toBe(false)
  })

  it('validates strict Skill schemas and rejects unexpected keys', () => {
    const frontmatter = {
      schemaVersion: '1.0',
      name: 'strict-review',
      displayName: 'Strict Review',
      version: '1.0.0',
      description: 'Strict schema validation for local skills.',
      author: 'Vitest',
      license: 'MIT',
      sandbox: 'read-only',
      tags: ['review'],
      inputs: [{ name: 'file', type: 'file', required: true, description: 'File path.' }],
      outputs: [{ name: 'report', type: 'json' }],
      scriptPath: './run.js',
      runtime: 'node',
      permissions: ['fs-read'],
      mcpServers: []
    }
    const skill = { ...frontmatter, builtIn: false, source: 'user', loadedAt: 1, filePath: 'C:/DevHub/skills/strict-review/SKILL.md' }

    expect(skillFrontmatterSchema.safeParse(frontmatter).success).toBe(true)
    expect(skillSchema.safeParse(skill).success).toBe(true)
    expect(skillListStreamPayloadSchema.safeParse({ added: [skill], updated: [], removed: [], skills: [skill], errors: [], source: 'change', emittedAt: 1 }).success).toBe(true)
    expect(skillFrontmatterSchema.safeParse({ ...frontmatter, unexpected: true }).success).toBe(false)
    expect(skillInputSchema.safeParse({ name: 'file', type: 'file', surprise: true }).success).toBe(false)
    expect(skillLoadErrorSchema.safeParse({ filePath: 'x', errorCode: 'E_PARSE', message: 'bad', details: null, extra: true }).success).toBe(false)
  })

  it('validates all builtin skill manifests and markdown frontmatter without network permissions', () => {
    expect(BUILTIN_SKILL_NAMES).toHaveLength(10)
    expect(BUILTIN_SKILLS).toHaveLength(10)
    expect(new Set(BUILTIN_SKILL_NAMES).size).toBe(10)

    for (const builtin of BUILTIN_SKILLS) {
      expect(BUILTIN_SKILL_NAMES).toContain(builtin.name)
      expect(skillSchema.safeParse(builtin.skill).success).toBe(true)
      expect(skillFrontmatterSchema.safeParse(extractSkillFrontmatter(builtin.markdown)).success).toBe(true)
      expect(builtin.skill.builtIn).toBe(true)
      expect(builtin.skill.source).toBe('builtin')
      expect(builtin.skill.runtime).toBe('node')
      expect(builtin.skill.license).toBe('MIT')
      expect(builtin.skill.sandbox).toBe('read-only')
      expect(builtin.skill.permissions).toEqual(['fs-read'])
      expect(builtin.skill.mcpServers).toEqual([])
      expect(builtin.scriptContent).toContain("require('node:fs')")
      expect(builtin.scriptContent).not.toMatch(/https?:\/\/|api[_-]?key/i)
      expect(builtin.markdown.match(/ {2}- name: file/g)).toHaveLength(1)
    }
  })

  it('validates real CSV task rows and rejects empty prompts', () => {
    expect(csvTaskRowSchema.safeParse({
      id: 'row-1',
      tool: 'codex',
      prompt: 'run verification',
      priority: '70',
      dry_run: 'false'
    }).success).toBe(true)

    expect(csvTaskRowSchema.safeParse({ id: 'row-2', tool: 'codex', prompt: '' }).success).toBe(false)
  })

  it('validates CSV row stream payloads for renderer subscriptions', () => {
    expect(csvRowStreamPayloadSchema.safeParse({
      source: 'watch:change',
      emittedAt: Date.now(),
      changedGroupIds: ['dev'],
      removedGroupIds: [],
      summary: {
        groupCount: 0,
        totalRows: 0,
        validRows: 0,
        errorCount: 0,
        groups: []
      }
    }).success).toBe(true)

    expect(csvRowStreamPayloadSchema.safeParse({
      source: 'watch:rename',
      emittedAt: Date.now(),
      changedGroupIds: [],
      removedGroupIds: [],
      summary: { groupCount: 0, totalRows: 0, validRows: 0, errorCount: 0, groups: [] }
    }).success).toBe(false)
  })

  it('validates watchdog event stream payloads for renderer subscriptions', () => {
    expect(watchdogEventStreamPayloadSchema.safeParse({
      emittedAt: Date.now(),
      events: [{
        eventId: 'watchdog-event-1',
        type: 'state-change',
        at: Date.now(),
        instanceId: 'codex-main',
        processStartedAt: 1_700_000_000_000,
        data: { prev: 'healthy', next: 'suspect', reason: 'heartbeat-timeout' }
      }]
    }).success).toBe(true)

    expect(watchdogEventStreamPayloadSchema.safeParse({
      emittedAt: Date.now(),
      events: [{
        eventId: 'watchdog-event-missing-generation',
        type: 'state-change',
        at: Date.now(),
        instanceId: 'codex-main',
        data: { next: 'suspect' }
      }]
    }).success).toBe(false)

    expect(watchdogEventStreamPayloadSchema.safeParse({
      emittedAt: Date.now(),
      events: [{
        eventId: 'watchdog-event-2',
        type: 'unsupported',
        at: Date.now(),
        data: {}
      }]
    }).success).toBe(false)
  })

  it('validates CSV session event payloads for launch streams', () => {
    expect(csvSessionEventSchema.safeParse({
      sessionId: '11111111-1111-4111-8111-111111111111',
      type: 'task-start',
      emittedAt: Date.now(),
      data: { taskId: 'task-001', runner: 'devhub' }
    }).success).toBe(true)

    expect(csvSessionEventSchema.safeParse({
      sessionId: 'not-a-uuid',
      type: 'task-start',
      emittedAt: Date.now(),
      data: {}
    }).success).toBe(false)
  })

  it('validates Claude stream-json events and cost summaries strictly', () => {
    const parsed = claudeStreamEventSchema.parse({
      type: 'assistant',
      message: {
        id: 'm1',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'README.md' } }],
        usage: { input_tokens: 10, output_tokens: 8 }
      }
    })

    expect(parsed.schemaVersion).toBe(CLAUDE_STREAM_SCHEMA_VERSION)

    expect(claudeStreamEventSchema.safeParse({ type: 'system', subtype: 'init', session_id: 's1' }).success).toBe(false)
    expect(claudeStreamEventSchema.safeParse({
      schemaVersion: 2,
      type: 'assistant',
      message: {
        id: 'm1',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'future schema' }]
      }
    }).success).toBe(false)
    expect(claudeCostSummarySchema.parse({ totalInputTokens: 10, totalOutputTokens: 8, totalCostUsd: 0.001, durationMs: 1200 })).toEqual({
      totalInputTokens: 10,
      totalOutputTokens: 8,
      totalCostUsd: 0.001,
      durationMs: 1200
    })
  })

  it('validates Gemini pattern rules through the shared schema contract', () => {
    expect(geminiPatternRuleInputSchema.parse({
      kind: 'tool_call',
      regex: '\\[tool:\\s*([^\\]]+)\\]',
      flags: 'i',
      confidence: 0.9,
      ansiStrip: true
    })).toMatchObject({ kind: 'tool_call', confidence: 0.9 })

    expect(geminiPatternRuleInputSchema.safeParse({ kind: 'thinking', regex: '(', flags: 'bad', confidence: 0.5 }).success).toBe(false)
    expect(geminiRuleReloadRequestSchema.safeParse({
      rules: [{ kind: 'thinking', regex: 'Waiting', flags: 'i', confidence: 0.7 }],
      confirmedBy: 'vitest'
    }).success).toBe(true)
  })

  it('validates Cursor/Copilot window-title schemas with bounded confidence and hashed privacy', () => {
    expect(titlePatternRuleSchema.parse({
      tool: 'cursor',
      regex: 'Cursor\\s+-\\s+Editing',
      phase: 'editing',
      confidence: 0.7
    })).toMatchObject({ tool: 'cursor', flags: 'i', confidence: 0.7 })

    expect(titlePatternRuleSchema.safeParse({ tool: 'cursor', regex: 'Cursor', phase: 'editing', confidence: 0.71 }).success).toBe(false)
    expect(titlePatternRuleSchema.safeParse({ tool: 'cursor', regex: 'Cursor', flags: 'bad', phase: 'editing', confidence: 0.5 }).success).toBe(false)
    expect(titleRuleReloadRequestSchema.safeParse({
      rules: [{ tool: 'copilot', regex: 'Copilot suggesting', phase: 'thinking', confidence: 0.5 }],
      confirmedBy: 'vitest'
    }).success).toBe(true)

    const signal = cursorCopilotSignalSchema.parse({
      instanceId: 'cursor-42',
      tool: 'cursor',
      phase: 'editing',
      confidence: 0.6,
      source: 'window-title',
      rawTitle: 'Cursor - Editing main.ts',
      titleHash: '0123456789abcdef',
      hwnd: 42,
      pid: 1042,
      processName: 'Cursor.exe',
      ts: 100
    })
    const status = cursorCopilotStatusSchema.parse({
      checkedAt: 101,
      cursorTasks: 1,
      copilotTasks: 0,
      totalAiTasks: 1,
      phase: 'editing',
      confidence: signal.confidence,
      rawTitle: signal.rawTitle,
      titleHash: signal.titleHash,
      ts: signal.ts,
      signals: [signal]
    })

    expect(status.signals[0].titleHash).toHaveLength(16)
    expect(cursorCopilotSignalSchema.safeParse({ ...signal, titleHash: signal.rawTitle }).success).toBe(false)
  })

  it('validates CLI detection state contracts for six tools without online probes', () => {
    const checkedAt = 1000
    const result = {
      found: false,
      version: null,
      path: null,
      detectStrategy: 'not-found',
      recommendedParser: null,
      capabilities: [],
      errors: ['not in PATH'],
      error: 'not in PATH',
      checkedAt
    }
    // source: 01-spec §3.1 — antigravity (agy) is part of the detection set (R7-NO-DELETE keeps the rest).
    const state = toolDetectionStateSchema.parse({
      results: ['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot'].map(tool => ({ ...result, tool })),
      lastFullScanAt: checkedAt,
      scanDurationMs: 42
    })

    expect(state.results).toHaveLength(6)
    expect(state.results[0].detectedAt).toBe(checkedAt)
    expect(toolDetectionStateSchema.safeParse({ ...state, results: state.results.slice(0, 5) }).success).toBe(false)
  })


  it('validates monitor snapshot and monitor popout contracts with real parser-shaped events', () => {
    const event = {
      tool: 'claude',
      stream: 'stdout',
      line: JSON.stringify({ type: 'assistant', usage: { input_tokens: 3, output_tokens: 2 } }),
      progress: 0.4,
      confidence: 0.8,
      phase: 'working',
      observedAt: 10,
      eventType: 'progress_pct',
      rawSource: 'ndjson',
      instanceId: 'claude-1',
      sessionId: 'session-1'
    }
    const card = {
      tool: 'claude',
      active: true,
      instanceCount: 1,
      currentPhase: 'running',
      progress: { instanceId: 'claude-1', percent: 0.4, source: 'cli-real', confidence: 0.8, observedAt: 10, message: event.line },
      tokens: { input: 3, output: 2 },
      costUsd: null,
      lastEventAt: 10,
      recentEvents: [event]
    }
    const emptyCards = ['codex', 'gemini', 'cursor', 'copilot'].map(tool => ({
      tool,
      active: false,
      instanceCount: 0,
      currentPhase: 'idle',
      progress: null,
      tokens: null,
      costUsd: null,
      lastEventAt: null,
      recentEvents: []
    }))
    const snapshot = monitorSnapshotSchema.parse({
      cards: [emptyCards[0], card, ...emptyCards.slice(1)],
      windowState: { alwaysOnTop: false, opacity: 0.96, bounds: { x: 0, y: 0, w: 720, h: 520 } },
      collectedAt: 11
    })
    const popout = monitorPopoutSchema.parse({
      windowId: 'popout-1',
      surface: 'monitor',
      targetId: 'claude',
      mode: 'browserwindow',
      route: '/monitor-popout',
      title: 'DevHub claude Monitor',
      pinned: false,
      bounds: { x: 0, y: 0, width: 320, height: 140 },
      createdAt: 11,
      bridgeState: 'connected',
      popoutKind: 'monitor-tool',
      tool: 'claude',
      miniLayout: 'compact',
      card
    })

    expect(snapshot.cards).toHaveLength(5)
    expect(snapshot.cards[1].progress?.source).toBe('cli-real')
    expect(popout.card.tokens).toEqual({ input: 3, output: 2 })
  })

  it('validates R8.C orchestration result schemas without mock payloads', () => {
    const inject = injectResultSchema.parse({
      success: false,
      dryRun: false,
      modeUsed: 'disabled',
      targetAlias: 'claude-devhub',
      characters: 0,
      failureKind: 'native-disabled',
      error: 'R8.A.libs.nut-js is disabled'
    })
    expect(inject.failureKind).toBe('native-disabled')

    const countdown = injectCountdownStreamPayloadSchema.parse({
      actionId: '00000000-0000-4000-8000-000000000000',
      scenario: 'manual-template',
      targetAlias: 'claude-devhub',
      totalMs: 300,
      remainingMs: 200,
      elapsedMs: 100,
      emittedAt: 1_700_000_000_000,
      phase: 'tick',
      canCancel: true
    })
    expect(countdown.phase).toBe('tick')

    const fused = fusedSignalSchema.parse({
      instanceId: 'codex-1',
      fusedProgress: { instanceId: 'codex-1', percent: 0.5, source: 'fusion', confidence: 0.8, observedAt: 1 },
      contributions: [{ source: 'cli_parse', contributionPct: 1, weightedValue: 0.5, confidence: 0.8, weight: 0.8, rawValue: 0.5, effectiveWeight: 0.64, decayedConfidence: 0.8, ageMs: 0, stale: false }],
      state: 'working'
    })
    expect(fused.contributions[0].source).toBe('cli_parse')
  })

  it('keeps OCR hard-disabled with a stable error contract', () => {
    const response = ocrDisabledResponseSchema.parse({
      success: false,
      code: 'E_OCR_DISABLED',
      errorCode: 'E_OCR_DISABLED',
      message: 'disabled'
    })

    expect(response.code).toBe('E_OCR_DISABLED')
    expect(response.blocks).toEqual([])
  })

  it('validates R8.C spec-36..39 resilience contracts without enabling deferred features', () => {
    const diagnosticOptions = diagnosticPackOptionsSchema.parse({
      sectionsIncluded: ['audit-log', 'system-info'],
      includeScreenshots: false,
      redactionLevel: 'aggressive'
    })
    expect(diagnosticOptions.sectionsIncluded).toEqual(['audit-log', 'system-info'])

    const preview = diagnosticPreviewSchema.parse({
      sections: [{ section: 'audit-log', sampleContent: 'x'.repeat(32), sizeBytes: 32, redactionCount: 1 }],
      totalEstimatedSize: 32,
      redactionCounts: { 'api-key': 1 },
      warnings: []
    })
    expect(preview.sections[0].sampleContent.length).toBeLessThanOrEqual(2000)

    const request = permissionRequestSchema.parse({
      op: 'inject',
      scope: { instanceId: 'codex-1' },
      ttlMs: 60_000,
      confirmedBy: 'vitest'
    })
    expect(request.op).toBe('inject')
    expect(permissionCheckResultSchema.parse({ granted: false, reason: 'expired' }).reason).toBe('expired')

    const deferred = cloudSyncResultSchema.parse({
      success: false,
      errorCode: 'E_FEATURE_DEFERRED',
      message: 'deferred',
      scheduledRelease: 'R9',
      enabled: false
    })
    expect(deferred.enabled).toBe(false)

    const capabilities = ocrCapabilitiesSchema.parse({
      enabled: false,
      reason: 'NO-OCR-INTEGRATION constraint',
      futureRelease: null
    })
    expect(capabilities.enabled).toBe(false)
  })

  it('classifies suspicious public ports with bounded schema output', () => {
    const tier = securityTierSchema.parse({
      tier: 'WAN-Capable',
      score: 95,
      reasons: ['public-bind-address', 'sensitive-default-port'],
      port: 3389,
      ip: '0.0.0.0',
      tone: 'orange',
      label: '公网可达',
      iconToken: 'ShieldAlert'
    })

    expect(tier.reasons).toContain('public-bind-address')
  })
  it.each(['process', 'window'] as const)('validates exact drawer detail %s target revision and rejects crossed or weak identities', kind => {
    const target = kind === 'process'
      ? { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
      : { kind: 'window' as const, hwnd: 4242, ownerPid: 4321, ownerProcessStartedAt: 1_000, fingerprintHash: 'verified-fingerprint', windowLeaseId: 3 }
    const detailSelection = { target, selectionRevision: 10 }
    const state = { slot: 'right', open: true, pinned: false, contentId: `monitor.${kind}-detail`, updatedAt: 100 }
    expect(drawerDetailSelectionSchema.safeParse(detailSelection).success).toBe(true)
    expect(popoutHandoffStateSchema.safeParse({ schemaVersion: 1, kind: 'drawer', state, detailSelection }).success).toBe(true)
    expect(drawerMorphToPopoutRequestSchema.safeParse({ slot: 'right', contentId: state.contentId, detailSelection }).success).toBe(true)
    expect(popoutHandoffStateSchema.safeParse({ schemaVersion: 1, kind: 'drawer', state: { ...state, contentId: 'settings' }, detailSelection }).success).toBe(false)
    expect(drawerDetailSelectionSchema.safeParse({ ...detailSelection, snapshot: { secret: 'not transported' } }).success).toBe(false)
    expect(drawerDetailSelectionSchema.safeParse({ target: { kind, pid: 4242, hwnd: 4242 }, selectionRevision: 10 }).success).toBe(false)
    expect(drawerDetailSelectionSchema.safeParse({ target, selectionRevision: -1 }).success).toBe(false)
  })

  it('registers DAG editor CSV lock and save schemas in the runtime registry', () => {
    expect(r8RuntimeSchemaRegistry.DagEditorState.parse({
      csvPath: 'D:/tasks.csv',
      isLocked: true,
      lockOwnerPid: 42,
      isDirty: false,
      rows: [],
      snapshot: null,
      selectedTaskIds: [],
      hoveredEdge: null,
      view: 'canvas',
      undoStack: [],
      redoStack: [],
      cyclePaths: [],
      validationErrors: []
    }).view).toBe('canvas')
    expect(r8RuntimeSchemaRegistry.CsvLockRequest.parse({ csvPath: 'D:/tasks.csv', confirmedBy: 'vitest' }).csvPath).toContain('tasks.csv')
    expect(r8RuntimeSchemaRegistry.CsvSaveResult.parse({ success: false, cycleDetected: true, cyclePaths: [['A', 'B', 'A']], rowCount: 2, csvPath: 'D:/tasks.csv', error: 'E_DAG_CYCLE' }).cycleDetected).toBe(true)
    expect(r8RuntimeSchemaRegistry.NodeTemplate.parse({ id: 'tpl-1', name: 'code-review-block', rowTemplate: { taskId: 'A' }, createdAt: 1, source: 'user' }).source).toBe('user')
  })

})
