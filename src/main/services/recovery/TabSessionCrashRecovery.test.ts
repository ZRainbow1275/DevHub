import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tabSessionSchema, type TabSession } from '@shared/schemas/tab-session'
import { AppLifecycle } from '../AppLifecycle'
import { TabSessionStore, type TabKvBackingStore } from '../tab-session/TabSessionStore'
import { DirtyStateScanner } from './DirtyStateScanner'
import { RecoveryProbe } from './RecoveryProbe'
import { RecoveryStrategy } from './RecoveryStrategy'

// source: 05-spec §5.5 / §8 ASSERT_TAB_CRASH_RECOVERY (新增 P0). REAL fixtures, NO mock (R7-NO-MOCK):
// a REAL TabSessionStore (electron-store fallback so the test has no native better-sqlite3 dependency),
// a REAL DirtyStateScanner, a REAL RecoveryStrategy/RecoveryProbe, and a REAL on-disk session blob that
// the pre-recovery snapshot round-trips. The gate (spec §8):
//   Given status∈{launching,running} sessions AND the last exit was unclean (spec-34 dirty flag set);
//   When DevHub restarts;
//   Then startup detects dirty and actively offers to restore N sessions (recommendedAction 'restore'),
//        a pre-recovery snapshot is taken before relaunch, and the session table stays intact
//        (task-state non-degradable).

const FIXED_NOW = 1_700_000_000_000
const PREVIOUS_PID = 987_654_321 // a pid that is NOT the current process -> a previous unclean exit.

function makeFallbackStore(): TabKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

function session(overrides: Partial<TabSession>): TabSession {
  return tabSessionSchema.parse({
    id: randomUUID(),
    label: 'Claude · app',
    toolType: 'claude-code',
    cwd: 'C:/repo/app',
    terminalKind: 'wt',
    status: 'saved',
    sortIndex: 0,
    stableKey: `stable-${randomUUID().slice(0, 8)}`,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides
  })
}

interface HarnessOptions {
  // previous-exit lifecycle marker: 'running' = unclean previous exit; 'clean-shutdown' = normal.
  previousExit: 'running' | 'clean-shutdown'
  wireTabSessions?: boolean
}

async function createHarness(options: HarnessOptions) {
  const userDataRoot = await mkdtemp(join(tmpdir(), 'devhub-tab-crash-'))
  const recoveryRoot = join(userDataRoot, 'r8-recovery')
  const markerPath = join(recoveryRoot, 'lifecycle.json')
  const now = () => FIXED_NOW
  await mkdir(recoveryRoot, { recursive: true })

  // REAL TabSessionStore on the electron-store fallback backend (no native dep). The same backing store
  // is also persisted to a real JSON file below so the pre-recovery snapshot has something to capture.
  const tabStore = new TabSessionStore({
    dbPath: join(userDataRoot, 'tab-sessions.sqlite3'),
    fallbackStore: makeFallbackStore(),
    forceFallback: true,
    now
  })

  // Write the previous run's lifecycle marker. A 'running' marker owned by a PREVIOUS pid is the
  // spec-34 dirty flag (unclean exit). A 'clean-shutdown' marker is a normal restart.
  const previousLifecycle = new AppLifecycle(markerPath, 'previous-boot', now, PREVIOUS_PID)
  if (options.previousExit === 'running') previousLifecycle.markRunning()
  else previousLifecycle.markCleanShutdown()

  // The CURRENT boot reads (does not yet overwrite) that marker during the scan.
  const lifecycle = new AppLifecycle(markerPath, 'current-boot', now, process.pid)

  const scanner = new DirtyStateScanner({
    userDataRoot,
    recoveryRoot,
    lifecycle,
    auditLogPath: join(userDataRoot, 'audit.log'),
    listTasks: () => [],
    getStoreSnapshot: () => ({}),
    sqlitePaths: () => [],
    processProbe: async () => [],
    listTabSessions: (options.wireTabSessions ?? true) ? () => tabStore.listSessions() : undefined,
    now
  })

  // The persisted session table file the pre-recovery snapshot will capture (real fs round-trip).
  const sessionTableFile = join(userDataRoot, 'devhub-r8-runtime.json')

  const strategy = new RecoveryStrategy({
    snapshotRoot: join(recoveryRoot, 'snapshots'),
    recoverablePaths: () => [sessionTableFile],
    getFindings: () => scanner.scan(),
    now
  })

  const reports: Array<ReturnType<DirtyStateScanner['scan']> extends Promise<infer T> ? T : never> = []
  const probe = new RecoveryProbe({
    scanner,
    strategy,
    timeoutMs: 2_000,
    now,
    persistReport: report => { reports.push(report.findings) }
  })

  return {
    userDataRoot,
    sessionTableFile,
    tabStore,
    scanner,
    strategy,
    probe,
    cleanup: () => rm(userDataRoot, { recursive: true, force: true })
  }
}

describe('ASSERT_TAB_CRASH_RECOVERY — DirtyStateScanner offers to restore launching/running TabSessions after an unclean exit', () => {
  it('produces a dirty-tab-sessions finding with count===N (recommendedAction restore) when the previous exit was unclean and sessions were mid-flight', async () => {
    const harness = await createHarness({ previousExit: 'running' })
    try {
      // Two mid-flight sessions (launching + running) + intentional rest states (saved + exited).
      const launching = harness.tabStore.upsertSession(session({ status: 'launching', label: 'Claude · launching', cwd: 'C:/repo/a' }))
      const running = harness.tabStore.upsertSession(session({ status: 'running', label: 'Codex · running', toolType: 'codex', cwd: 'C:/repo/b' }))
      harness.tabStore.upsertSession(session({ status: 'saved', label: 'Claude · saved (rest)' }))
      harness.tabStore.upsertSession(session({ status: 'exited', label: 'Claude · exited (rest)' }))

      const findings = await harness.scanner.scan()
      const tabFinding = findings.find(item => item.kind === 'dirty-tab-sessions')

      // The SPECIFIC gate condition: offers to restore exactly the N mid-flight sessions.
      expect(tabFinding).toBeDefined()
      expect(tabFinding?.recommendedAction).toBe('restore')
      expect(tabFinding?.severity).toBe('high')
      expect(tabFinding?.details).toMatchObject({ count: 2 })
      // statuses breakdown is exactly the two active states, not the saved/exited rest states.
      expect(tabFinding?.details.statuses).toEqual({ launching: 1, running: 1 })
      const sessionIds = tabFinding?.details.sessionIds as string[]
      expect([...sessionIds].sort()).toEqual([launching.id, running.id].sort())

      // The unclean-shutdown finding co-fires (the spec-34 dirty signal that gates the offer).
      expect(findings.map(item => item.kind)).toContain('unclean-shutdown')
    } finally {
      await harness.cleanup()
    }
  })

  it('does NOT offer to restore on a clean shutdown even when launching/running sessions are present (no false nag on a normal restart)', async () => {
    const harness = await createHarness({ previousExit: 'clean-shutdown' })
    try {
      harness.tabStore.upsertSession(session({ status: 'launching' }))
      harness.tabStore.upsertSession(session({ status: 'running', toolType: 'codex' }))

      const findings = await harness.scanner.scan()

      expect(findings.find(item => item.kind === 'dirty-tab-sessions')).toBeUndefined()
      expect(findings.find(item => item.kind === 'unclean-shutdown')).toBeUndefined()
    } finally {
      await harness.cleanup()
    }
  })

  it('does NOT offer to restore when the only sessions are in rest states (saved/exited/failed) after an unclean exit', async () => {
    const harness = await createHarness({ previousExit: 'running' })
    try {
      harness.tabStore.upsertSession(session({ status: 'saved' }))
      harness.tabStore.upsertSession(session({ status: 'exited' }))
      harness.tabStore.upsertSession(session({ status: 'failed' }))

      const findings = await harness.scanner.scan()

      // unclean-shutdown still fires, but there is nothing mid-flight to restore.
      expect(findings.find(item => item.kind === 'unclean-shutdown')).toBeDefined()
      expect(findings.find(item => item.kind === 'dirty-tab-sessions')).toBeUndefined()
    } finally {
      await harness.cleanup()
    }
  })

  it('checkDirty surfaces the restore offer through the startup probe (the path the UI consumes on launch)', async () => {
    const harness = await createHarness({ previousExit: 'running' })
    try {
      harness.tabStore.upsertSession(session({ status: 'running' }))

      const response = await harness.probe.checkDirty()
      const tabFinding = response.findings.find(item => item.kind === 'dirty-tab-sessions')

      expect(tabFinding?.details).toMatchObject({ count: 1 })
      expect(tabFinding?.recommendedAction).toBe('restore')
      // the report is persisted (the UI offer is driven off the persisted report).
      expect(response.report.findings.some(item => item.kind === 'dirty-tab-sessions')).toBe(true)
    } finally {
      await harness.cleanup()
    }
  })

  it('takes a pre-recovery snapshot of the session table before restoring, and the session table is intact afterwards (task-state non-degradable)', async () => {
    const harness = await createHarness({ previousExit: 'running' })
    try {
      const launching = harness.tabStore.upsertSession(session({ status: 'launching', cwd: 'C:/repo/a' }))
      const running = harness.tabStore.upsertSession(session({ status: 'running', toolType: 'codex', cwd: 'C:/repo/b' }))

      // Persist the real session table to disk (the recoverable artifact the snapshot captures). This is
      // a real file round-trip, not a mock — it mirrors how the F4 table travels with the store snapshot.
      const tableBytes = JSON.stringify({ tabSessions: harness.tabStore.listSessions() }, null, 2)
      await writeFile(harness.sessionTableFile, tableBytes, 'utf8')

      const report = await harness.strategy.applyRecovery({
        kindsToRestore: ['dirty-tab-sessions'],
        userChoice: 'restore-all'
      })

      // pre-recovery snapshot was taken before applying recovery and includes the session table file.
      expect(report.snapshotsCreated).toHaveLength(1)
      expect(report.snapshotsCreated[0]).toMatchObject({ reason: 'pre-recovery' })
      expect(report.snapshotsCreated[0].paths).toContain(harness.sessionTableFile)
      const manifest = JSON.parse(await readFile(report.snapshotsCreated[0].manifestPath ?? '', 'utf8')) as { files: Array<{ sourcePath: string; snapshotPath: string }> }
      const snapshotEntry = manifest.files.find(file => file.sourcePath === harness.sessionTableFile)
      expect(snapshotEntry).toBeDefined()
      // the snapshot copy holds the same bytes -> the session table is preserved before any recovery.
      expect(await readFile(snapshotEntry!.snapshotPath, 'utf8')).toBe(tableBytes)

      // session table on the store is intact after the recovery offer (no data loss / non-degradable).
      const survivors = harness.tabStore.listSessions()
      expect(survivors.map(item => item.id).sort()).toEqual([launching.id, running.id].sort())
      expect(harness.tabStore.getSession(running.id)?.status).toBe('running')

      // recovery records a non-destructive applied action for the offered finding (manual/restore review).
      expect(report.appliedActions.find(action => action.finding === 'dirty-tab-sessions')?.success).toBe(true)
    } finally {
      await harness.cleanup()
    }
  })

  it('produces no tab finding when the F4 session list is not wired (recovery flow with F4 disabled stays unchanged)', async () => {
    const harness = await createHarness({ previousExit: 'running', wireTabSessions: false })
    try {
      harness.tabStore.upsertSession(session({ status: 'running' }))

      const findings = await harness.scanner.scan()

      expect(findings.find(item => item.kind === 'dirty-tab-sessions')).toBeUndefined()
      // unchanged behaviour: the unclean-shutdown finding still fires.
      expect(findings.find(item => item.kind === 'unclean-shutdown')).toBeDefined()
    } finally {
      await harness.cleanup()
    }
  })
})
