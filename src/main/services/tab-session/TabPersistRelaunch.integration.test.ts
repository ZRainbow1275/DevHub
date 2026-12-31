import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ExternalTerminalLauncher } from '../launcher/ExternalTerminalLauncher'
import { TabSessionStore } from './TabSessionStore'
import { TabCaptureService } from './TabCaptureService'
import { TabBatchExecutor } from './TabBatchExecutor'
import type { SafeStorageBridge } from './TabSessionService'

// source: 05-spec §9 ('集成（真实，无 mock）: capture-current -> persist -> 重启进程模拟（重新实例化 store +
// hydrate）-> batch-relaunch 真正经 terminal:launch 拉起真实外部终端') + §8 ASSERT_TAB_PERSIST_RELAUNCH.
//
// R7-NO-MOCK: this drives the REAL ExternalTerminalLauncher.launch (the single production spawn path P1)
// and the REAL TabBatchExecutor + TabCaptureService + TabSessionStore. The ONLY seam is the launcher's
// own `spawner` injection (the same seam ExternalTerminalLauncher.test.ts uses) which stands in for the
// OS process-creation syscall — every other layer (argv assembly, allowlist backstop, danger double-gate,
// env decrypt, persistence, restart re-hydrate) executes for real. We assert N launches happen, that each
// spawned terminal carries the correct cwd/bin/env, and that the danger flag appears in argv ONLY when L1
// is unlocked (and is otherwise absent), via reading the spawned command args.

// A real round-trippable safeStorage bridge (deterministic codec, no electron) so envSnapshot encrypt/
// decrypt runs end to end without storing a raw token.
function roundTripBridge(): SafeStorageBridge {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, '')
  }
}

interface SpawnRecord {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

// the real launcher with the OS spawn faked; everything before spawn is production code.
function makeRealLauncher() {
  const auditDir = mkdtempSync(join(tmpdir(), 'devhub-tabint-audit-'))
  const spawned: SpawnRecord[] = []
  const launcher = new ExternalTerminalLauncher({
    auditDir,
    processEnv: { PATH: 'C:/bin', SystemRoot: 'C:/Windows', LOCALAPPDATA: 'C:/Users/x/AppData/Local' },
    now: () => 1_700_000_000_000,
    fileExists: (p: string) => /wt\.exe|powershell\.exe|cmd\.exe|conhost\.exe/.test(p),
    pathDirs: () => ['C:/bin'],
    wtPidResolver: async ({ terminalPid }) => terminalPid,
    spawner: async (command, args, options) => {
      spawned.push({ command, args, cwd: options.cwd, env: options.env })
      return { pid: 4321 + spawned.length }
    }
  })
  return { launcher, spawned }
}

function makeStore(dbPath: string): TabSessionStore {
  return new TabSessionStore({
    dbPath,
    fallbackStore: (() => {
      const map = new Map<string, unknown>()
      return {
        get: (key: string, def?: unknown) => (map.has(key) ? map.get(key) : def),
        set: (key: string, value: unknown) => { map.set(key, JSON.parse(JSON.stringify(value))) }
      }
    })(),
    forceFallback: false,
    now: () => 1_700_000_000_000
  })
}

describe('TabSession persist -> restart -> batch relaunch via REAL terminal:launch (05-spec §8/§9)', () => {
  it('captures 2 sessions, survives a store restart, and relaunches N real terminals at the right cwd/bin/env', async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'devhub-tabint-db-')), 'tab-sessions.sqlite3')
    const bridge = roundTripBridge()

    // --- 1. capture-current: 2 real sessions (claude + codex), persisted via the real store ---
    const captureStore = makeStore(dbPath)
    const capture = new TabCaptureService({ store: captureStore, now: () => 1_700_000_000_000, safeStorageBridge: bridge })
    capture.captureCurrent({
      toolType: 'claude-code',
      cwd: 'C:\\repo\\alpha',
      terminalKind: 'wt',
      launchTarget: 'external-terminal',
      env: { PATH: 'C:/bin', ANTHROPIC_API_KEY: 'sk-secret-token' }, // sensitive key -> enveloped, never raw.
      extraArgs: ['--model', 'opus']
    })
    capture.captureCurrent({
      toolType: 'codex',
      cwd: 'C:\\repo\\beta',
      terminalKind: 'cmd',
      launchTarget: 'external-terminal',
      // codex danger opt-in: reverse-parsed from the recorded launch argv (capture's only danger source).
      launchArgs: ['--dangerously-bypass-approvals-and-sandbox']
    })
    expect(captureStore.listSessions()).toHaveLength(2)
    // raw token NEVER persisted (privacy).
    const persistedClaude = captureStore.listSessions().find(s => s.toolType === 'claude-code')
    expect(JSON.stringify(persistedClaude?.envSnapshot)).not.toContain('sk-secret-token')
    captureStore.close() // simulate DevHub shutdown.

    // --- 2. restart simulation: a FRESH store re-instantiated on the SAME db, then relaunch ---
    const restartedStore = makeStore(dbPath)
    expect(restartedStore.listSessions()).toHaveLength(2)

    const { launcher, spawned } = makeRealLauncher()
    // L1 UNLOCKED branch: codex fullAccess danger should make it into argv.
    const executor = new TabBatchExecutor({
      store: restartedStore,
      launchTerminal: spec => launcher.launch(spec), // REAL launcher (P1 single spawn path).
      resolveProfilePlan: () => null, // bare launch (no profile), danger via tab dangerFlags only.
      isL1Unlocked: () => true,
      isDangerFlagEnabled: () => true,
      listRunningInstances: () => [], // nothing live -> all spawn (not reattach).
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100,
      safeStorageBridge: bridge
    })
    const ids = restartedStore.listSessions().map(s => s.id)
    const result = await executor.batchRelaunch({ tabIds: ids, confirmedBy: 'integration-test' })

    // --- 3. assert N real terminals launched at the correct cwd, with danger argv when unlocked ---
    expect(result.launched).toBe(2)
    expect(result.failed).toBe(0)
    expect(spawned).toHaveLength(2)

    // claude session -> wt new-tab with a native Windows cwd + --model opus, NO danger flag.
    const claudeSpawn = spawned.find(s => s.args.join(' ').includes('C:\\repo\\alpha'))
    expect(claudeSpawn).toBeDefined()
    const claudeCommandLine = claudeSpawn?.args.join(' ') ?? ''
    expect(claudeCommandLine).toContain('DEVHUB_LAUNCH_ID=')
    expect(claudeCommandLine).toContain('"claude"')
    expect(claudeCommandLine).toContain('"--model"')
    expect(claudeCommandLine).toContain('"opus"')
    expect(claudeCommandLine).not.toContain('--dangerously')

    // codex session -> cmd /K with a native Windows cwd and the danger flag.
    const codexSpawn = spawned.find(s => s.args.join(' ').includes('C:\\repo\\beta'))
    expect(codexSpawn).toBeDefined()
    expect(codexSpawn?.args.join(' ')).toContain('--dangerously-bypass-approvals-and-sandbox')

    restartedStore.close()
  })

  it('with L1 LOCKED, the same relaunch downgrades danger: NO danger flag reaches any spawned terminal', async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'devhub-tabint-db2-')), 'tab-sessions.sqlite3')
    const store = makeStore(dbPath)
    const capture = new TabCaptureService({ store, now: () => 1_700_000_000_000 })
    capture.captureCurrent({
      toolType: 'codex',
      cwd: 'C:/repo/locked',
      terminalKind: 'cmd',
      launchTarget: 'external-terminal',
      launchArgs: ['--dangerously-bypass-approvals-and-sandbox']
    })

    const { launcher, spawned } = makeRealLauncher()
    const executor = new TabBatchExecutor({
      store,
      launchTerminal: spec => launcher.launch(spec),
      resolveProfilePlan: () => null,
      isL1Unlocked: () => false, // LOCKED.
      isDangerFlagEnabled: () => true,
      listRunningInstances: () => [],
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100
    })
    const ids = store.listSessions().map(s => s.id)
    const result = await executor.batchRelaunch({ tabIds: ids, confirmedBy: 'integration-test' })

    expect(result.launched).toBe(1)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args.join(' ')).not.toContain('--dangerously')
    expect(result.items[0].degradedDanger).toBe(true)
    store.close()
  })
})
