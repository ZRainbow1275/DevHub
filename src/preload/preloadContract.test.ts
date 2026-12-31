import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it, vi } from 'vitest'

const preloadIpcMock = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const exposed = new Map<string, unknown>()
  return {
    exposed,
    listeners,
    contextBridge: {
      exposeInMainWorld: vi.fn((name: string, value: unknown) => exposed.set(name, value))
    },
    ipcRenderer: {
      invoke: vi.fn(),
      send: vi.fn(),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener)
      }),
      removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        if (listeners.get(channel) === listener) listeners.delete(channel)
      })
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: preloadIpcMock.contextBridge,
  ipcRenderer: preloadIpcMock.ipcRenderer
}))

interface ChannelBuckets {
  invoke: string[]
  send: string[]
  on: string[]
}

const PRELOAD_INTERNAL_ONLY_CHANNELS = new Set(['ipc:ack-seq', 'popout:get-self-context'])

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(currentDir, '..', '..')
const workspaceRoot = path.resolve(projectRoot, '..')

const preloadFiles = [
  path.join(projectRoot, 'src', 'preload', 'index.ts'),
  path.join(projectRoot, 'src', 'preload', 'extended.ts')
]

const contractPath = path.join(
  workspaceRoot,
  'prompts',
  '0421',
  'contracts',
  '23-ipc-contracts-master.md'
)

function readUtf8(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
}

function sortUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function parseConstObject(filePath: string, constName: string): Record<string, string> {
  const text = readUtf8(filePath)
  const startMarker = `export const ${constName} = {`
  const startIndex = text.indexOf(startMarker)
  if (startIndex === -1) {
    throw new Error(`Unable to find ${constName} in ${filePath}`)
  }

  const tail = text.slice(startIndex)
  const endIndex = tail.indexOf('} as const')
  if (endIndex === -1) {
    throw new Error(`Unable to find end of ${constName} in ${filePath}`)
  }

  const body = tail.slice(tail.indexOf('{') + 1, endIndex)
  const entries: Record<string, string> = {}

  for (const match of body.matchAll(/\b([A-Z0-9_]+):\s*'([^']+)'/g)) {
    entries[match[1]] = match[2]
  }

  return entries
}

const constantMaps = {
  IPC_CHANNELS: parseConstObject(path.join(projectRoot, 'src', 'shared', 'types.ts'), 'IPC_CHANNELS'),
  IPC_CHANNELS_EXT: parseConstObject(
    path.join(projectRoot, 'src', 'shared', 'types-extended.ts'),
    'IPC_CHANNELS_EXT'
  ),
  DEV_OBS_CHANNELS: parseConstObject(
    path.join(projectRoot, 'src', 'shared', 'observability.ts'),
    'DEV_OBS_CHANNELS'
  )
} as const

type ConstantMapName = keyof typeof constantMaps

function resolveChannelToken(rawToken: string): string | null {
  const token = rawToken.trim()

  if (
    (token.startsWith("'") && token.endsWith("'"))
    || (token.startsWith('"') && token.endsWith('"'))
  ) {
    return token.slice(1, -1)
  }

  const constantMatch = token.match(
    /^(IPC_CHANNELS|IPC_CHANNELS_EXT|DEV_OBS_CHANNELS)\.([A-Z0-9_]+)$/
  )

  if (!constantMatch) {
    return null
  }

  const [, rawMapName, key] = constantMatch
  const mapName = rawMapName as ConstantMapName
  return constantMaps[mapName][key] ?? null
}

function extractCallChannels(
  sourceText: string,
  pattern: RegExp,
  skipInternalOnly = false
): string[] {
  const resolved: string[] = []

  for (const match of sourceText.matchAll(pattern)) {
    const channel = resolveChannelToken(match[1])
    if (!channel) {
      continue
    }

    if (skipInternalOnly && PRELOAD_INTERNAL_ONLY_CHANNELS.has(channel)) {
      continue
    }

    resolved.push(channel)
  }

  return sortUnique(resolved)
}

function extractPublicPreloadChannels(): ChannelBuckets {
  const collected = {
    invoke: new Set<string>(),
    send: new Set<string>(),
    on: new Set<string>()
  }

  for (const filePath of preloadFiles) {
    const sourceText = readUtf8(filePath)

    for (const channel of extractCallChannels(
      sourceText,
      /ipcRenderer\.invoke\(\s*([^,\n)]+)/g,
      true
    )) {
      collected.invoke.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /ipcRenderer\.send\(\s*([^,\n)]+)/g
    )) {
      collected.send.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /ipcRenderer\.on\(\s*([^,\n)]+)/g
    )) {
      collected.on.add(channel)
    }
  }

  return {
    invoke: sortUnique(collected.invoke),
    send: sortUnique(collected.send),
    on: sortUnique(collected.on)
  }
}

function walkTypeScriptFiles(dirPath: string): string[] {
  const files: string[] = []

  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkTypeScriptFiles(fullPath))
      continue
    }

    if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath)
    }
  }

  return files
}

function extractMainRegistrations(): ChannelBuckets {
  const handles = new Set<string>()
  const ons = new Set<string>()
  const sends = new Set<string>()

  for (const filePath of walkTypeScriptFiles(path.join(projectRoot, 'src', 'main'))) {
    const sourceText = readUtf8(filePath)

    for (const channel of extractCallChannels(
      sourceText,
      /ipcMain\.handle\(\s*([^,\n)]+)/g
    )) {
      handles.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /ipcMain\.on\(\s*([^,\n)]+)/g
    )) {
      ons.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /\.(?:send|postMessage)\(\s*([^,\n)]+)/g
    )) {
      sends.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /sendToRenderer\(\s*([^,\n)]+)/g
    )) {
      sends.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /(?:broadcast|sendToAllRenderers)\(\s*([^,\n)]+)/g
    )) {
      sends.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /sendProjectScanEvent\(\s*[^,\n)]+\s*,\s*([^,\n)]+)/g
    )) {
      sends.add(channel)
    }

    for (const channel of extractCallChannels(
      sourceText,
      /registerDiffBatcher(?:<[^>]+>)?\(\s*[^,\n)]+\s*,\s*([^,\n)]+)/g
    )) {
      sends.add(channel)
    }
  }

  return {
    invoke: sortUnique(handles),
    send: sortUnique(ons),
    on: sortUnique(sends)
  }
}

function extractContractSubsection(markdown: string, heading: string): string[] {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = markdown.match(
    new RegExp(`### ${escapedHeading}\\n([\\s\\S]*?)(?=\\n### |\\n## |$)`)
  )

  if (!match) {
    throw new Error(`Unable to find contract subsection "${heading}"`)
  }

  return sortUnique(
    [...match[1].matchAll(/`([^`]+)`/g)].map((entry) => entry[1]).filter(Boolean)
  )
}

function extractContractChannels(): ChannelBuckets {
  const markdown = readUtf8(contractPath)
  const whitelistSection = markdown.match(
    /## 七、Renderer Preload 白名单（X2 权威来源）\n([\s\S]*?)(?=\n## |$)/
  )

  if (!whitelistSection) {
    throw new Error('Unable to find the X2 preload whitelist section in contracts/23')
  }

  const section = whitelistSection[1]

  return {
    invoke: extractContractSubsection(section, '7.1 Renderer invoke 白名单'),
    send: extractContractSubsection(section, '7.2 Renderer send 白名单'),
    on: extractContractSubsection(section, '7.3 Renderer on 白名单')
  }
}

describe('preload whitelist contract (X2)', () => {
  const publicPreloadChannels = extractPublicPreloadChannels()
  const mainRegistrations = extractMainRegistrations()
  const contractChannels = extractContractChannels()

  it('keeps contracts/23 whitelist in sync with the public preload bridge', () => {
    expect(contractChannels).toEqual(publicPreloadChannels)
  })

  it('backs every public invoke channel with an ipcMain.handle registration', () => {
    const missing = publicPreloadChannels.invoke.filter(
      (channel) => !mainRegistrations.invoke.includes(channel)
    )

    expect(missing).toEqual([])
  })

  it('backs every public send channel with an ipcMain.on registration', () => {
    const missing = publicPreloadChannels.send.filter(
      (channel) => !mainRegistrations.send.includes(channel)
    )

    expect(missing).toEqual([])
  })

  it('backs every public listener channel with a main-process send emitter', () => {
    const missing = publicPreloadChannels.on.filter(
      (channel) => !mainRegistrations.on.includes(channel)
    )

    expect(missing).toEqual([])
  })

  it('does not expose any retired hwnd-only OS mutation channel', async () => {
    const { windowApi } = await import('./extended')

    const retiredMethods = [
      'focus', 'move', 'minimize', 'maximize', 'restore',
      'focusGroup', 'minimizeGroup', 'restoreGroup', 'tileGroup',
      'restoreLayout', 'restoreSnapshot', 'restorePrevious',
      'moveToDesktop', 'moveToMonitor', 'applyR8LayoutPreset',
      'setTopmost', 'setAlwaysOnTop', 'setOpacity', 'setTitle',
      'tileLayout', 'cascadeLayout', 'stackLayout', 'minimizeAll', 'restoreAll',
      'screenshot', 'toggleFavorite', 'openWorkingDir',
      'close', 'closeGroup', 'sendKeys', 'batchOp', 'batchCancel', 'batchUndo'
    ]
    for (const method of retiredMethods) expect(windowApi).not.toHaveProperty(method)

    const retiredChannels = [
      'window:focus', 'window:move', 'window:minimize', 'window:maximize', 'window:restore',
      'window:focus-group', 'window:minimize-group', 'window:restore-group', 'window:tile-group',
      'window:restore-layout', 'window:restore-snapshot', 'window:restore-previous',
      'window:move-to-desktop', 'window:move-to-monitor', 'window:layout-apply',
      'window:set-topmost', 'window:always-on-top', 'window:set-opacity', 'window:set-title',
      'window:tile-layout', 'window:cascade-layout', 'window:stack-layout',
      'window:minimize-all', 'window:restore-all', 'window:screenshot',
      'window:toggle-favorite', 'window:open-working-dir',
      'window:close-window', 'window:close-group', 'window:send-keys', 'window:batch-op'
    ]
    for (const channel of retiredChannels) expect(publicPreloadChannels.invoke).not.toContain(channel)
  })

  it('flushes scanner acknowledgements within one renderer frame', () => {
    const sourceText = readUtf8(preloadFiles[1])
    const match = sourceText.match(/const SCANNER_ACK_FLUSH_MS = (\d+)/)

    expect(match).not.toBeNull()
    expect(Number(match?.[1])).toBeLessThanOrEqual(16)
  })

  it('rejects pull and push snapshots older than an applied scanner diff', async () => {
    const { scannerApi } = await import('./extended')
    const diffCallback = vi.fn()
    const snapshotCallback = vi.fn()
    const unsubscribeDiff = scannerApi.onWindowsDiff(diffCallback)
    const unsubscribeSnapshot = scannerApi.onSnapshotPush(snapshotCallback)
    const diff = { hasChanges: true, added: [], removed: [], updated: [] }
    const snapshot = {
      processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
      ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
      windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
      aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
      systemSummary: {
        processCount: 0,
        activePortCount: 0,
        windowCount: 0,
        aiToolCount: 0,
        cpuTotal: 0,
        memoryUsedPercent: 0
      }
    }

    preloadIpcMock.listeners.get('scanner:windows:diff')?.({}, {
      channel: 'scanner:windows:diff',
      seq: 9,
      timestamp: 1,
      batch: false,
      partial: true,
      payload: diff
    })
    preloadIpcMock.ipcRenderer.invoke.mockResolvedValue(undefined)
    preloadIpcMock.ipcRenderer.invoke.mockResolvedValueOnce({
      snapshot,
      channelSeqs: { 'scanner:windows:diff': 8 }
    })

    await expect(scannerApi.getSnapshot()).resolves.toBeNull()
    preloadIpcMock.listeners.get('scanner:snapshot:push')?.({}, {
      snapshot,
      channelSeqs: { 'scanner:windows:diff': 8 }
    })
    expect(diffCallback).toHaveBeenCalledWith(diff)
    expect(snapshotCallback).not.toHaveBeenCalled()

    unsubscribeSnapshot()
    unsubscribeDiff()
  })

  it('advances detached snapshot baselines without acknowledging the main renderer diff', async () => {
    vi.useFakeTimers()
    try {
      preloadIpcMock.listeners.clear()
      preloadIpcMock.exposed.clear()
      preloadIpcMock.ipcRenderer.invoke.mockReset()
      vi.resetModules()
      const { scannerApi } = await import('./extended')
      const callback = vi.fn()
      const unsubscribe = scannerApi.onSnapshotPush(callback)
      const snapshot = {
        processes: { data: [], lastUpdated: 1, isScanning: false, error: null },
        ports: { data: [], lastUpdated: 1, isScanning: false, error: null },
        windows: { data: [], lastUpdated: 1, isScanning: false, error: null },
        aiTasks: { data: [], lastUpdated: 1, isScanning: false, error: null },
        systemSummary: {
          processCount: 0,
          activePortCount: 0,
          windowCount: 0,
          aiToolCount: 0,
          cpuTotal: 0,
          memoryUsedPercent: 0
        }
      }

      preloadIpcMock.listeners.get('scanner:snapshot:push')?.({}, {
        snapshot,
        channelSeqs: { 'scanner:ports:diff': 41 },
        ackRequired: false
      })
      await vi.advanceTimersByTimeAsync(16)

      expect(callback).toHaveBeenCalledWith(snapshot)
      expect(preloadIpcMock.ipcRenderer.invoke).not.toHaveBeenCalledWith('ipc:ack-seq', expect.anything())
      unsubscribe()
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards only the strict generation-safe AI notification target', async () => {
    const { aiTaskApi } = await import('./extended')
    const callback = vi.fn()
    const unsubscribe = aiTaskApi.onNavigateToTask(callback)
    const listener = preloadIpcMock.listeners.get('navigate-to-task')
    const target = {
      taskId: 'codex-session-1',
      taskStartedAt: 1_700_000_000_000,
      toolType: 'codex',
      eventId: '00000000-0000-4000-8000-000000000001'
    }

    listener?.({}, target)
    listener?.({}, { ...target, unexpected: true })
    listener?.({}, target.taskId)

    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith(target)
    unsubscribe()
    expect(preloadIpcMock.listeners.has('navigate-to-task')).toBe(false)
  })

  it('validates exact full-relationship requests and typed responses on both preload boundaries', async () => {
    const { systemProcessApi } = await import('./extended')
    const target = { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }
    const unavailable = {
      target,
      available: false as const,
      failure: { code: 'E_STALE' as const, retryable: false, reason: 'Process generation changed.' }
    }
    preloadIpcMock.ipcRenderer.invoke.mockResolvedValueOnce(unavailable)

    await expect(systemProcessApi.getFullRelationship(target)).resolves.toEqual(unavailable)
    expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenLastCalledWith(
      constantMaps.IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP,
      target
    )

    await expect(systemProcessApi.getFullRelationship(target.pid as never)).rejects.toThrow()
    preloadIpcMock.ipcRenderer.invoke.mockResolvedValueOnce({ ...unavailable, unexpected: true })
    await expect(systemProcessApi.getFullRelationship(target)).rejects.toThrow()
  })

  it('preserves the no-argument full metrics call and forwards an explicit summary', async () => {
    const { systemProcessApi } = await import('./extended')
    await systemProcessApi.getSystemMetrics()
    expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenLastCalledWith('process:get-system-metrics')
    await systemProcessApi.getSystemMetrics('summary')
    expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenLastCalledWith('process:get-system-metrics', 'summary')
  })

  it('forwards explicit project-detail refresh intent through preload and main', () => {
    const preloadSource = readUtf8(path.join(projectRoot, 'src', 'preload', 'index.ts'))
    const mainSource = readUtf8(path.join(projectRoot, 'src', 'main', 'ipc', 'index.ts'))

    expect(preloadSource).toContain("ipcRenderer.invoke('project:get-git-info', projectPath, options)")
    expect(preloadSource).toContain("ipcRenderer.invoke('project:get-dependencies', projectPath, options)")
    expect(mainSource).toContain('projectScanner.getGitInfo(registeredPath, options)')
    expect(mainSource).toContain('projectScanner.getDependencies(registeredPath, options)')
    expect(mainSource).toContain('allSettledBounded(')
  })

  it('returns only the workbench verdict on a sole private port, from the main frame', async () => {
    vi.resetModules()
    preloadIpcMock.ipcRenderer.invoke.mockReset().mockResolvedValue(null)
    await import('./index')
    const devhub = preloadIpcMock.exposed.get('devhub') as typeof window.devhub
    const canRelease = vi.fn(() => true)
    const unsubscribe = devhub.window.onWorkbenchCheckout(canRelease)
    const notify = preloadIpcMock.listeners.get('window:workbench-checkout')
    const port = { close: vi.fn(), postMessage: vi.fn() }
    const original = Object.getOwnPropertyDescriptor(process, 'isMainFrame')
    try {
      Object.defineProperty(process, 'isMainFrame', { value: false, configurable: true })
      notify?.({ ports: [port] })
      expect(port.close).toHaveBeenCalledOnce()
      expect(canRelease).not.toHaveBeenCalled()
      Object.defineProperty(process, 'isMainFrame', { value: true, configurable: true })
      notify?.({ ports: [port, port] })
      expect(canRelease).not.toHaveBeenCalled()
      notify?.({ ports: [port] })
      expect(canRelease).toHaveBeenCalledExactlyOnceWith()
      canRelease.mockImplementationOnce(() => { throw new Error('draft status unavailable') })
      notify?.({ ports: [port] })
      expect(port.postMessage.mock.calls).toEqual([[true], [false]])
    } finally {
      if (original) Object.defineProperty(process, 'isMainFrame', original)
      else Reflect.deleteProperty(process, 'isMainFrame')
      unsubscribe()
    }
    expect(preloadIpcMock.listeners.has('window:workbench-checkout')).toBe(false)
  })

  it('strictly validates exact drawer detail handoff before forwarding the main bridge event', async () => {
    vi.resetModules()
    preloadIpcMock.ipcRenderer.invoke.mockReset().mockResolvedValue(null)
    await import('./index')
    const devhub = preloadIpcMock.exposed.get('devhub') as typeof window.devhub
    const callback = vi.fn()
    const unsubscribe = devhub.r8.popout.onBridgeMessage(callback)
    const message = { windowId: 'popout-process', type: 'handoff-prepare', transactionId: '11111111-1111-4111-8111-111111111111',
      nonce: '22222222-2222-4222-8222-222222222222', handoffRevision: 100, handoffHash: 'a'.repeat(64),
      target: { kind: 'drawer', contentId: 'monitor.process-detail' },
      handoffState: { schemaVersion: 1, kind: 'drawer', state: { slot: 'right', open: true, contentId: 'monitor.process-detail', pinned: false, scope: 'global', updatedAt: 200 },
        detailSelection: { target: { kind: 'process', pid: 4242, processStartedAt: 1_000 }, selectionRevision: 10 } }, bounds: null, pinned: false }
    preloadIpcMock.listeners.get('popout:bridge-message')?.({}, message)
    expect(callback).toHaveBeenCalledWith(message)
    preloadIpcMock.listeners.get('popout:bridge-message')?.({}, { ...message, handoffState: { ...message.handoffState,
      detailSelection: { target: { kind: 'process', pid: 4242 }, selectionRevision: 10 } } })
    expect(callback).toHaveBeenCalledOnce()
    unsubscribe()
    expect(preloadIpcMock.listeners.has('popout:bridge-message')).toBe(false)
  })

  it('carries exact drawer detail selection through strict request and response boundaries', async () => {
    vi.resetModules()
    preloadIpcMock.ipcRenderer.invoke.mockReset().mockResolvedValue({ popoutId: 'popout-process' })
    await import('./index')
    const devhub = preloadIpcMock.exposed.get('devhub') as typeof window.devhub
    const selection = { target: { kind: 'process' as const, pid: 4242, processStartedAt: 1_000 }, selectionRevision: 10 }
    await expect(devhub.r8.drawer.morphToPopout('right', 'monitor.process-detail', undefined, undefined, undefined, selection)).resolves.toEqual({ popoutId: 'popout-process' })
    expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenCalledWith('drawer:morph-to-popout', expect.objectContaining({ detailSelection: selection }))
    expect(() => devhub.r8.drawer.morphToPopout('right', 'monitor.window-detail', undefined, undefined, undefined, selection)).toThrow()
    preloadIpcMock.ipcRenderer.invoke.mockResolvedValue({ popoutId: 123 })
    await expect(devhub.r8.drawer.morphToPopout('right', 'monitor.process-detail', undefined, undefined, undefined, selection)).rejects.toThrow()
  })

  it('lets a forced Git refresh bypass an older in-flight request without cache rollback', async () => {
    vi.useFakeTimers()
    try {
      preloadIpcMock.exposed.clear()
      preloadIpcMock.ipcRenderer.invoke.mockReset()
      vi.resetModules()

      let resolveBatch!: (value: unknown) => void
      let resolveForced!: (value: unknown) => void
      const batch = new Promise<unknown>((resolve) => { resolveBatch = resolve })
      const forced = new Promise<unknown>((resolve) => { resolveForced = resolve })
      preloadIpcMock.ipcRenderer.invoke.mockImplementation((channel: string) => {
        if (channel === 'project:get-git-info-batch') return batch
        if (channel === 'project:get-git-info') return forced
        return Promise.resolve(null)
      })

      await import('./index')
      const devhub = preloadIpcMock.exposed.get('devhub') as {
        projects: {
          getGitInfo: (projectPath: string, options?: { force?: boolean }) => Promise<{ branch: string } | null>
        }
      }
      const projectPath = 'C:/workspace/example'
      const initial = devhub.projects.getGitInfo(projectPath)
      await vi.advanceTimersByTimeAsync(100)
      expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenCalledWith('project:get-git-info-batch', [projectPath])

      const refresh = devhub.projects.getGitInfo(projectPath, { force: true })
      expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenCalledWith(
        'project:get-git-info',
        projectPath,
        { force: true }
      )
      resolveForced({ branch: 'forced' })
      await expect(refresh).resolves.toEqual({ branch: 'forced' })

      resolveBatch([{ path: projectPath, ok: true, info: { branch: 'old' } }])
      await expect(initial).resolves.toEqual({ branch: 'old' })
      await expect(devhub.projects.getGitInfo(projectPath)).resolves.toEqual({ branch: 'forced' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('expires trusted Git cache after a forced provider failure', async () => {
    vi.useFakeTimers()
    try {
      preloadIpcMock.exposed.clear()
      preloadIpcMock.ipcRenderer.invoke.mockReset()
      vi.resetModules()

      const projectPath = 'C:/workspace/provider-failure'
      let directCalls = 0
      preloadIpcMock.ipcRenderer.invoke.mockImplementation((channel: string) => {
        if (channel === 'project:get-git-info') {
          directCalls += 1
          return directCalls === 1
            ? Promise.resolve({ branch: 'trusted' })
            : Promise.reject(new Error('E_GIT_INFO_UNAVAILABLE'))
        }
        if (channel === 'project:get-git-info-batch') {
          return Promise.resolve([{ path: projectPath, ok: true, info: { branch: 'recovered' } }])
        }
        return Promise.resolve(null)
      })

      await import('./index')
      const devhub = preloadIpcMock.exposed.get('devhub') as {
        projects: {
          getGitInfo: (path: string, options?: { force?: boolean }) => Promise<{ branch: string } | null>
        }
      }

      await expect(devhub.projects.getGitInfo(projectPath, { force: true }))
        .resolves.toEqual({ branch: 'trusted' })
      await expect(devhub.projects.getGitInfo(projectPath, { force: true }))
        .rejects.toThrow('E_GIT_INFO_UNAVAILABLE')

      const recovery = devhub.projects.getGitInfo(projectPath)
      await vi.advanceTimersByTimeAsync(100)
      await expect(recovery).resolves.toEqual({ branch: 'recovered' })
      expect(preloadIpcMock.ipcRenderer.invoke).toHaveBeenCalledWith(
        'project:get-git-info-batch',
        [projectPath]
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('isolates a failed Git path from a healthy request in the same preload batch', async () => {
    vi.useFakeTimers()
    try {
      preloadIpcMock.exposed.clear()
      preloadIpcMock.ipcRenderer.invoke.mockReset()
      vi.resetModules()

      const healthyPath = 'C:/workspace/healthy'
      const failedPath = 'C:/workspace/missing'
      preloadIpcMock.ipcRenderer.invoke.mockImplementation((channel: string) => {
        if (channel === 'project:get-git-info-batch') {
          return Promise.resolve([
            { path: healthyPath, ok: true, info: { branch: 'main' } },
            { path: failedPath, ok: false, error: 'E_GIT_INFO_UNAVAILABLE' },
          ])
        }
        return Promise.resolve(null)
      })

      await import('./index')
      const devhub = preloadIpcMock.exposed.get('devhub') as {
        projects: {
          getGitInfo: (path: string) => Promise<{ branch: string } | null>
        }
      }
      const healthy = devhub.projects.getGitInfo(healthyPath)
      const failed = devhub.projects.getGitInfo(failedPath)
      const failedExpectation = expect(failed).rejects.toMatchObject({ code: 'E_GIT_INFO_UNAVAILABLE' })
      await vi.advanceTimersByTimeAsync(100)

      await expect(healthy).resolves.toEqual({ branch: 'main' })
      await failedExpectation
    } finally {
      vi.useRealTimers()
    }
  })
})
