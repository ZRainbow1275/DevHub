import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { R8OpsPanel } from './R8OpsPanel'
import { r8RuntimeSchemaRegistry, type ToolDetectionState, type WatchdogSupervisorEventStreamPayload } from '@shared/schemas/r8-runtime'
import { SCHEMA_VERSION } from '@shared/schemas/_meta'
import i18n from '../../i18n'

const scannerState = {
  ports: [{ state: 'LISTENING', port: 3000, localAddress: '127.0.0.1' }]
}

vi.mock('../../stores/scannerStore', () => ({
  useScannerStore: (selector: (state: typeof scannerState) => unknown) => selector(scannerState)
}))

vi.mock('../../views/skills/SkillEditorPanel', () => ({ SkillEditorPanel: () => <div>skill-editor</div> }))
vi.mock('../../views/recovery/RecoveryDialog', () => ({ RecoveryDialog: () => <div>recovery-dialog</div> }))
vi.mock('../dag-editor/DagEditorPanel', () => ({ DagEditorPanel: () => <div>dag-editor</div> }))
vi.mock('../recording-replay/RecordingReplayPanel', () => ({ RecordingReplayPanel: () => <div>recording-replay</div> }))
vi.mock('../csv/CsvLaunchWizard', () => ({ CsvLaunchWizard: () => <div>csv-launch</div> }))
vi.mock('./MonitorWindowCards', () => ({ MonitorWindowCards: () => <div>monitor-window-cards</div> }))
vi.mock('../permission/CountdownBadge', () => ({ CountdownBadge: () => <span>ttl-countdown</span> }))

const backupBundle = {
  bundleId: 'bundle-1',
  backupId: 'backup-1',
  scope: ['settings', 'csv', 'skills', 'audit'],
  categories: [
    { category: 'settings', fileCount: 1, sizeBytes: 10, sha256: 'a'.repeat(64), relativePath: 'settings/store.json' },
    { category: 'csv-tasks', fileCount: 1, sizeBytes: 10, sha256: 'b'.repeat(64), relativePath: 'csv-tasks/tasks.json' },
    { category: 'skills', fileCount: 1, sizeBytes: 10, sha256: 'c'.repeat(64), relativePath: 'skills/skills.json' },
    { category: 'audit-log', fileCount: 1, sizeBytes: 10, sha256: 'd'.repeat(64), relativePath: 'audit-log/audit-log.json' }
  ],
  path: 'C:/devhub/backups/bundle-1',
  artifactPath: 'C:/devhub/backups/bundle-1',
  zipPath: 'C:/devhub/backups/bundle-1',
  bytes: 40,
  totalSizeBytes: 40,
  createdAt: 1_700_000_000_000,
  schemaVersion: '1.0.0',
  createdBy: 'user',
  redactedFields: ['apiKey'],
  warnings: []
}

const restoreResult = {
  startedAt: 1_700_000_000_001,
  finishedAt: 1_700_000_000_010,
  restored: [
    { category: 'settings', fileCount: 1, success: true, errors: [] },
    { category: 'skills', fileCount: 1, success: true, errors: [] }
  ],
  preRestoreSnapshotId: '00000000-0000-4000-8000-000000000001'
}

type SupervisorStatusValue = WatchdogSupervisorEventStreamPayload['events'][number]['status']['status']

function supervisorStreamPayload(status: SupervisorStatusValue): WatchdogSupervisorEventStreamPayload {
  const emittedAt = Date.now()
  return {
    emittedAt,
    events: [{
      eventId: `watchdog-supervisor-status-${emittedAt}`,
      emittedAt,
      type: 'status',
      result: 'info',
      code: null,
      message: null,
      reason: 'vitest',
      channel: null,
      evidence: null,
      status: {
        status,
        checkedAt: emittedAt,
        innerWatchdogPid: 1234,
        startedAt: emittedAt - 1000,
        lastInnerHeartbeatAt: emittedAt,
        innerHealthy: status === 'healthy',
        channelStates: {
          'named-pipe': true,
          'tcp-localhost': false,
          'marker-file': true
        },
        spawnAttempts: 1,
        lastSpawnError: null,
        windowsServiceInstalled: false,
        serviceName: null,
        note: 'vitest supervisor stream',
        sessionTokenPrefix: 'a1b2c3d4',
        markerFilePath: 'C:/devhub/watchdog/marker.json',
        namedPipePath: '\\\\.\\pipe\\devhub-watchdog-a1b2c3d4',
        eventPipePath: '\\\\.\\pipe\\devhub-watchdog-event-a1b2c3d4',
        tcpPort: null,
        protocolVersion: '1.0',
        respawnAllowed: true,
        nextRespawnDelayMs: 0,
        channelDiagnostics: [],
        evidence: []
      }
    }]
  }
}

function installDevhubMock() {
  const updateInventory = vi.fn(async () => ({ revision: 1, scannedAt: Date.now(), preferences: { automatic: false, consentedAt: null, lastCheckedAt: null }, metadataRunning: false, targets: [], operations: [], warnings: [] }))
  const updateCheck = vi.fn()
  const backupCreate = vi.fn(async () => backupBundle)
  const backupRestore = vi.fn(async () => restoreResult)
  const backupList = vi.fn(async () => [backupBundle])
  const permissionExpiryStream = vi.fn(async () => ({ grants: [], emittedAt: Date.now() }))
  const taskExportResults = vi.fn(async () => ({
    success: true,
    scope: 'all',
    sessionId: null,
    runIds: ['task-run-1'],
    taskCount: 1,
    exportedAt: 1_700_000_000_020,
    artifactDir: 'C:/devhub/task-results-exports/all-1700000000020',
    files: [
      {
        format: 'json',
        path: 'C:/devhub/task-results-exports/all-1700000000020/task-results.json',
        bytes: 512,
        sha256: 'a'.repeat(64),
        mimeType: 'application/json'
      },
      {
        format: 'csv',
        path: 'C:/devhub/task-results-exports/all-1700000000020/task-results.csv',
        bytes: 128,
        sha256: 'b'.repeat(64),
        mimeType: 'text/csv'
      }
    ]
  }))
  const cleanup = () => undefined
  const panelOpenPopout = vi.fn(() => new Promise(() => undefined))
  const supervisorEventHandlers: Array<(payload: WatchdogSupervisorEventStreamPayload) => void> = []

  ;(window as unknown as { devhub: unknown }).devhub = {
    environmentUpdates: { inventory: updateInventory, check: updateCheck },
    r8: {
      integrations: { healthCheck: vi.fn(async () => ({ checkedAt: Date.now(), featureFlags: 1, ipcChannels: 1, schemas: 1, popouts: 0, stores: [] })) },
      ipc: { listChannels: vi.fn(async () => []) },
      zod: { listSchemas: vi.fn(async () => ({ schemas: [] })) },
      status: { aggregate: vi.fn(async () => ({ tiles: [] })) },
      watchdog: {
        status: vi.fn(async () => ({ state: 'healthy', heartbeatTimeoutMs: 30_000 })),
        supervisorStatus: vi.fn(async () => ({ status: 'idle' })),
        onSupervisorEventStream: vi.fn((callback: (payload: WatchdogSupervisorEventStreamPayload) => void) => {
          supervisorEventHandlers.push(callback)
          return () => {
            const index = supervisorEventHandlers.indexOf(callback)
            if (index >= 0) supervisorEventHandlers.splice(index, 1)
          }
        })
      },
      ocr: { recognize: vi.fn(async () => ({ code: 'E_OCR_DISABLED' })) },
      skill: {
        cloudSyncDisabled: vi.fn(async () => ({ code: 'E_FEATURE_DEFERRED' })),
        reload: vi.fn(async () => ({ success: true }))
      },
      task: {
        stats: vi.fn(async () => ({ total: 1, queued: 0, running: 0, failed: 0 })),
        exportResults: taskExportResults
      },
      cli: {
        getProgress: vi.fn(async () => ({ latest: null })),
        onDetectionEvent: vi.fn(() => cleanup),
        detectAll: vi.fn(async () => ({ scanDurationMs: 1, results: [] }))
      },
      monitor: {
        snapshot: vi.fn(async () => ({ windowState: { alwaysOnTop: false, opacity: 1 }, cards: [] })),
        listPopouts: vi.fn(async () => []),
        onSnapshotStream: vi.fn(() => cleanup),
        onPopoutSnapshotStream: vi.fn(() => cleanup),
        focusInstance: vi.fn(async () => ({ success: true })),
        setWindowPrefs: vi.fn(async () => ({ windowState: { alwaysOnTop: false, opacity: 1 } })),
        openPopout: vi.fn(async () => ({ success: true })),
        returnPopoutToMain: vi.fn(async () => ({ success: true })),
        setPopoutLayout: vi.fn(async () => ({ success: true }))
      },
      csv: {
        listSessions: vi.fn(async () => []),
        listTemplates: vi.fn(async () => [])
      },
      recording: {
        list: vi.fn(async () => []),
        start: vi.fn(async () => ({ sessionId: 'session-1' }))
      },
      recovery: {
        report: vi.fn(async () => []),
        scan: vi.fn(async () => ({ findings: [] }))
      },
      inject: {
        history: vi.fn(async () => []),
        dryRun: vi.fn(async () => ({ characters: 10 }))
      },
      permission: {
        expiryStream: permissionExpiryStream
      },
      portSecurity: {
        classify: vi.fn(async () => ({ ip: '127.0.0.1', port: 3000, tier: 'local', score: 10, reasons: ['loopback'] }))
      },
      diagnostic: {
        preview: vi.fn(async () => ({ sections: [], totalEstimatedSize: 0, redactionCounts: {}, warnings: [] })),
        export: vi.fn(async () => ({ artifactPath: 'C:/devhub/diagnostics/pack-1', sectionsIncluded: [], noTelemetry: true }))
      },
      backup: {
        create: backupCreate,
        list: backupList,
        restore: backupRestore,
        delete: vi.fn(async () => ({ success: true })),
        configureSchedule: vi.fn(async () => ({ success: true })),
        scheduleConfig: vi.fn(async () => ({ enabled: false, cron: '0 3 * * *', retentionDays: 30, categoriesIncluded: ['settings', 'csv-tasks', 'skills', 'audit-log'] })),
        exportClassified: vi.fn(async () => backupBundle)
      },
      command: { invoke: vi.fn(async () => ({ success: true })) },
      panel: { openPopout: panelOpenPopout }
    }
  }

  return {
    updateInventory,
    updateCheck,
    backupCreate,
    backupList,
    backupRestore,
    permissionExpiryStream,
    taskExportResults,
    panelOpenPopout,
    emitSupervisorEvent: (status: SupervisorStatusValue) => {
      const payload = supervisorStreamPayload(status)
      for (const handler of supervisorEventHandlers) handler(payload)
    }
  }
}

function renderR8OpsPanel() {
  return render(<I18nextProvider i18n={i18n}><R8OpsPanel /></I18nextProvider>)
}

function successfulCliDetection(): ToolDetectionState {
  const checkedAt = Date.now()
  return {
    lastFullScanAt: checkedAt,
    scanDurationMs: 42,
    errors: [],
    results: (['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot'] as const).map(tool => ({
      tool,
      found: tool === 'codex',
      version: tool === 'codex' ? '2.0.0' : null,
      path: tool === 'codex' ? 'C:/fixture/codex.exe' : null,
      detectStrategy: tool === 'codex' ? 'path-env' : 'not-found',
      recommendedParser: null,
      capabilities: [],
      errors: [],
      error: null,
      checkedAt,
      detectedAt: checkedAt
    }))
  }
}

describe('R8OpsPanel backup RestoreWizard', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
  })

  it('keeps every schema in the scroll range without mounting the offscreen registry rows', async () => {
    installDevhubMock()
    const names = Object.keys(r8RuntimeSchemaRegistry).sort()
    vi.mocked(window.devhub.r8.zod.listSchemas).mockResolvedValue({
      currentVersion: SCHEMA_VERSION, count: names.length,
      schemas: names.map(schemaName => ({ schemaName, version: SCHEMA_VERSION,
        introducedAt: '2026-05-05T00:00:00.000Z', deprecatedAt: null, superseded_by: null }))
    })
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'r8-schema-registry-viewport') return 192
      return this.getAttribute('role') === 'listitem' ? 20 : 0
    })
    try {
      renderR8OpsPanel()
      expect(await screen.findByText(names[0])).toBeVisible()
      expect(screen.queryByText(names.at(-1)!)).not.toBeInTheDocument()
      const viewport = screen.getByRole('region', { name: 'Schema Registry' })
      expect(viewport).toHaveAttribute('tabindex', '0')
      const rows = within(viewport).getAllByRole('listitem')
      expect(rows.length).toBeLessThan(30)
      expect(rows[0]).toHaveTextContent(SCHEMA_VERSION)
      expect(rows[0]).toHaveAttribute('aria-posinset', '1')
      expect(rows[0]).toHaveAttribute('aria-setsize', String(names.length))
      viewport.focus()
      expect(fireEvent.keyDown(viewport, { key: 'End' })).toBe(false)
      expect(fireEvent.keyDown(viewport, { key: 'Home' })).toBe(false)
      expect(fireEvent.keyDown(viewport, { key: 'ArrowDown' })).toBe(true)
      expect(fireEvent.keyDown(viewport, { key: 'End', ctrlKey: true })).toBe(true)
      expect(viewport).toHaveFocus()
    } finally {
      height.mockRestore()
    }
  })

  it('handles disabled CLI detection rejection through the existing operations error notice', async () => {
    installDevhubMock()
    vi.mocked(window.devhub.r8.cli.detectAll).mockRejectedValue(new Error('E_FEATURE_DISABLED:R8.C.cli.detect'))
    renderR8OpsPanel()
    await screen.findByText('127.0.0.1:3000')
    fireEvent.click(screen.getByRole('button', { name: 'Detect CLI tools' }))

    expect(await screen.findByText('CLI version detection is disabled')).toBeInTheDocument()
  })

  it('keeps CLI detection refusal local and clears its notice on a successful detection event', async () => {
    installDevhubMock()
    vi.mocked(window.devhub.r8.cli.detectAll).mockRejectedValue(new Error('E_FEATURE_DISABLED:R8.C.cli.detect'))
    const view = renderR8OpsPanel()
    await screen.findByText('127.0.0.1:3000')
    fireEvent.click(screen.getByRole('button', { name: 'Detect CLI tools' }))
    await screen.findByText('CLI version detection is disabled')
    const onEvent = vi.mocked(window.devhub.r8.cli.onDetectionEvent).mock.calls[0][0]
    act(() => { onEvent(successfulCliDetection()) })

    expect(screen.queryByText('CLI version detection is disabled')).not.toBeInTheDocument()
    expect(screen.getByText('2.0.0')).toBeInTheDocument()
    expect(screen.getByText('Found').parentElement).toHaveTextContent('1')
    expect(screen.getByText('Scan').parentElement).toHaveTextContent('42ms')
    const ready = vi.fn()
    view.rerender(<I18nextProvider i18n={i18n}><R8OpsPanel onContentReady={ready} /></I18nextProvider>)
    await waitFor(() => expect(ready).toHaveBeenCalledOnce())
  })

  it('preserves another operation error when a CLI detection event clears its own disabled notice', async () => {
    const { backupCreate } = installDevhubMock()
    backupCreate.mockRejectedValue(new Error('fixture backup failure'))
    vi.mocked(window.devhub.r8.cli.detectAll).mockRejectedValue(new Error('E_FEATURE_DISABLED:R8.C.cli.detect'))
    renderR8OpsPanel()
    await screen.findByText('127.0.0.1:3000')
    fireEvent.click(screen.getByRole('button', { name: 'Detect CLI tools' }))
    await screen.findByText('CLI version detection is disabled')
    fireEvent.click(screen.getByTestId('backup-create-selected-button'))
    await waitFor(() => expect(screen.getAllByText('fixture backup failure')).toHaveLength(2))
    expect(screen.getByText('CLI version detection is disabled')).toBeInTheDocument()

    const onEvent = vi.mocked(window.devhub.r8.cli.onDetectionEvent).mock.calls[0][0]
    act(() => { onEvent(successfulCliDetection()) })

    expect(screen.queryByText('CLI version detection is disabled')).not.toBeInTheDocument()
    expect(screen.getAllByText('fixture backup failure')).toHaveLength(2)
    expect(screen.getByText('2.0.0')).toBeInTheDocument()
  })

  it('preserves other operation errors when a manual CLI detection succeeds', async () => {
    const { backupCreate } = installDevhubMock()
    backupCreate.mockRejectedValue(new Error('fixture backup failure'))
    vi.mocked(window.devhub.r8.cli.detectAll).mockResolvedValue(successfulCliDetection())
    renderR8OpsPanel()
    await screen.findByText('127.0.0.1:3000')
    fireEvent.click(screen.getByTestId('backup-create-selected-button'))
    await waitFor(() => expect(screen.getAllByText('fixture backup failure')).toHaveLength(2))

    fireEvent.click(screen.getByRole('button', { name: 'Detect CLI tools' }))
    await screen.findByText('2.0.0')
    expect(screen.getAllByText('fixture backup failure')).toHaveLength(2)
  })

  it('exposes updates within advanced tools and only inventories after explicit expansion', async () => {
    const { updateInventory, updateCheck } = installDevhubMock()
    renderR8OpsPanel()
    const section = screen.getByTestId('r8-environment-updates-section') as HTMLDetailsElement
    expect(updateInventory).not.toHaveBeenCalled()
    act(() => {
      section.open = true
      fireEvent(section, new Event('toggle'))
    })
    expect(await screen.findByTestId('environment-updates-panel')).toBeInTheDocument()
    await waitFor(() => expect(updateInventory).toHaveBeenCalledTimes(1))
    expect(updateCheck).not.toHaveBeenCalled()
    act(() => {
      section.open = false
      fireEvent(section, new Event('toggle'))
    })
    expect(screen.getByTestId('environment-updates-panel')).toBeInTheDocument()
    expect(updateInventory).toHaveBeenCalledTimes(1)
  })

  it('defers heavyweight workspaces until first expansion and preserves them after collapse', async () => {
    installDevhubMock()
    renderR8OpsPanel()

    for (const [testId, content] of [
      ['r8-task-replay-section', 'recording-replay'],
      ['r8-dag-editor-section', 'dag-editor'],
      ['r8-skill-editor-section', 'skill-editor']
    ] as const) {
      const section = screen.getByTestId(testId) as HTMLDetailsElement
      expect(screen.queryByText(content)).not.toBeInTheDocument()

      act(() => {
        section.open = true
        fireEvent(section, new Event('toggle'))
      })
      expect(await screen.findByText(content)).toBeInTheDocument()

      act(() => {
        section.open = false
        fireEvent(section, new Event('toggle'))
      })
      expect(screen.getByText(content)).toBeInTheDocument()
    }
  })

  it('renders four restore category checkboxes and requires explicit confirmation before restore', async () => {
    const { backupRestore } = installDevhubMock()
    renderR8OpsPanel()

    await waitFor(() => expect(screen.getByTestId('backup-count')).toHaveTextContent('1'))

    expect(screen.getByTestId('backup-category-settings')).toBeChecked()
    expect(screen.getByTestId('backup-category-csv-tasks')).toBeChecked()
    expect(screen.getByTestId('backup-category-skills')).toBeChecked()
    expect(screen.getByTestId('backup-category-audit-log')).toBeChecked()
    expect(screen.getByTestId('backup-restore-button')).toBeDisabled()

    fireEvent.click(screen.getByTestId('backup-category-csv-tasks'))
    fireEvent.click(screen.getByTestId('backup-category-audit-log'))
    fireEvent.click(screen.getByTestId('backup-restore-confirm'))
    fireEvent.click(screen.getByTestId('backup-restore-button'))

    await waitFor(() => expect(backupRestore).toHaveBeenCalledWith({
      backupId: 'backup-1',
      categoriesToRestore: ['settings', 'skills'],
      conflictPolicy: 'overwrite',
      preRestoreSnapshot: true,
      confirmedBy: 'r8-ops-restore-wizard'
    }))
    await waitFor(() => expect(screen.getByTestId('backup-restore-status')).toHaveTextContent('2/2'))
    expect(screen.getByTestId('backup-restore-button')).toBeDisabled()
  })

  it('creates a real selected-category backup through the preload bridge', async () => {
    const { backupCreate } = installDevhubMock()
    renderR8OpsPanel()

    await waitFor(() => expect(screen.getByTestId('backup-count')).toHaveTextContent('1'))

    fireEvent.click(screen.getByTestId('backup-category-audit-log'))
    fireEvent.click(screen.getByTestId('backup-create-selected-button'))

    await waitFor(() => expect(backupCreate).toHaveBeenCalledWith({
      categories: ['settings', 'csv-tasks', 'skills'],
      confirmedBy: 'r8-ops-restore-wizard'
    }))
  })

  it('exports task results through the real R8 task bridge contract', async () => {
    const { taskExportResults } = installDevhubMock()
    renderR8OpsPanel()

    await waitFor(() => expect(screen.getByTestId('task-result-export-count')).toHaveTextContent('N/A'))

    fireEvent.click(screen.getByTestId('task-result-export-button'))

    await waitFor(() => expect(taskExportResults).toHaveBeenCalledWith({
      format: 'both',
      confirmedBy: 'r8-ops-task-export'
    }))
    await waitFor(() => expect(screen.getByTestId('task-result-export-count')).toHaveTextContent('1'))
    expect(screen.getByTestId('task-result-export-path')).toHaveTextContent('task-results-exports')
    expect(screen.getByTestId('task-result-export-files')).toHaveTextContent('json:512')
    expect(screen.getByTestId('task-result-export-files')).toHaveTextContent('csv:128')
  })

  it('updates watchdog supervisor status from renderer event stream', async () => {
    const { emitSupervisorEvent } = installDevhubMock()
    renderR8OpsPanel()

    const supervisorRow = (await screen.findByText('Supervisor')).parentElement
    expect(supervisorRow).toHaveTextContent('idle')
    act(() => {
      emitSupervisorEvent('healthy')
    })

    await waitFor(() => expect(supervisorRow).toHaveTextContent('healthy'))
  })

  it('keeps permission expiry polling below the 60 RPM medium-query limit', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval')
    const { permissionExpiryStream } = installDevhubMock()
    const view = renderR8OpsPanel()

    await waitFor(() => expect(permissionExpiryStream).toHaveBeenCalledTimes(1))
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 2_000)

    view.unmount()
    intervalSpy.mockRestore()
  })

  it('keeps the operations state while opening the strict independent window', async () => {
    const { panelOpenPopout } = installDevhubMock()
    renderR8OpsPanel()
    await waitFor(() => expect(screen.getByTestId('backup-count')).toHaveTextContent('1'))
    await screen.findByText('127.0.0.1:3000')
    const checkbox = screen.getByTestId('backup-category-settings')
    expect(screen.getByTestId('r8-ops-detail-surface')).toHaveAttribute('data-detail-presentation', 'docked')
    expect(screen.queryByRole('button', { name: 'Float inside the main window' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Independent window' }))
    expect(panelOpenPopout).toHaveBeenCalledWith(
      'r8-ops',
      'r8-panel-r8-ops',
      { kind: 'singleton', surface: 'r8-ops' }
    )

    expect(screen.getByTestId('backup-category-settings')).toBe(checkbox)
  })
})
