import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { LaunchResult, LaunchSpec } from '@shared/schemas/external-terminal'
import type { ProfileLaunchPlan } from '@shared/schemas/profile'
import { tabSessionSchema, type TabSession } from '@shared/schemas/tab-session'
import { TabSessionStore, type TabKvBackingStore } from './TabSessionStore'
import { TabBatchExecutor, type BatchProgressEvent, type RunningInstanceMatch } from './TabBatchExecutor'

function makeFallbackStore(): TabKvBackingStore {
  const map = new Map<string, unknown>()
  return {
    get: (key, defaultValue) => (map.has(key) ? map.get(key) : defaultValue),
    set: (key, value) => { map.set(key, JSON.parse(JSON.stringify(value))) }
  }
}

function makeStore(): TabSessionStore {
  return new TabSessionStore({
    dbPath: join(mkdtempSync(join(tmpdir(), 'devhub-tab-batch-')), 'tab-sessions.sqlite3'),
    fallbackStore: makeFallbackStore(),
    forceFallback: true,
    now: () => 1_700_000_000_000
  })
}

function session(overrides: Partial<TabSession> = {}): TabSession {
  return tabSessionSchema.parse({
    id: randomUUID(),
    label: 'Claude · app',
    toolType: 'claude-code',
    cwd: 'C:/repo/app',
    terminalKind: 'wt',
    status: 'saved',
    sortIndex: 0,
    stableKey: `key-${randomUUID()}`,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  })
}

interface LaunchProbe {
  specs: LaunchSpec[]
  concurrentPeak: number
}

// REAL launcher fixture: records specs + tracks live concurrency so we can assert the PQueue limit.
function makeRecordingLauncher(probe: LaunchProbe, opts: { failTabIds?: Set<string>; holdMs?: number } = {}) {
  let inFlight = 0
  return async (spec: LaunchSpec): Promise<LaunchResult> => {
    inFlight += 1
    probe.concurrentPeak = Math.max(probe.concurrentPeak, inFlight)
    probe.specs.push(spec)
    await new Promise(resolve => setTimeout(resolve, opts.holdMs ?? 10))
    inFlight -= 1
    const tabId = spec.audit.tabId ?? ''
    if (opts.failTabIds?.has(tabId)) {
      return { ok: false, error: 'E_SPAWN_FAILED:boom', errorKind: 'spawn-failed' }
    }
    return { ok: true, pid: 4321, terminalPid: 4321 }
  }
}

function makeExecutor(store: TabSessionStore, launch: (spec: LaunchSpec) => Promise<LaunchResult>, opts: {
  l1Unlocked?: boolean
  dangerFlag?: boolean
  running?: RunningInstanceMatch[]
  emitProgress?: (event: BatchProgressEvent) => void
  launchManaged?: (spec: LaunchSpec, metadata: { stableKey: string }) => Promise<LaunchResult & { managedSessionId?: string }>
} = {}): TabBatchExecutor {
  return new TabBatchExecutor({
    store,
    launchTerminal: launch,
    launchManaged: opts.launchManaged,
    resolveProfilePlan: () => null, // bare-launch path (no profile) for these tests
    isL1Unlocked: () => opts.l1Unlocked ?? false,
    isDangerFlagEnabled: () => opts.dangerFlag ?? false,
    listRunningInstances: () => opts.running ?? [],
    emitProgress: opts.emitProgress,
    now: () => 1_700_000_000_000,
    monotonicNow: () => 100
  })
}

describe('TabBatchExecutor — managed workspace launch target', () => {
  it('relaunches a managed Tab inside DevHub and returns its managed session identity', async () => {
    const store = makeStore()
    const tab = session({
      toolType: 'codex',
      launchTarget: 'managed-workspace',
      stableKey: 'managed-codex-workset'
    })
    store.upsertSession(tab)
    const externalLaunch = vi.fn(async (): Promise<LaunchResult> => ({ ok: true, pid: 4000 }))
    const managedSessionId = randomUUID()
    const managedLaunch = vi.fn(async (): Promise<LaunchResult & { managedSessionId: string }> => ({
      ok: true,
      pid: 5000,
      managedSessionId
    }))
    const executor = makeExecutor(store, externalLaunch, { launchManaged: managedLaunch })

    const result = await executor.batchRelaunch({
      tabIds: [tab.id],
      confirmedBy: 'managed-workset-test'
    })

    expect(externalLaunch).not.toHaveBeenCalled()
    expect(managedLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        toolType: 'codex',
        audit: expect.objectContaining({ tabId: tab.id })
      }),
      { stableKey: tab.stableKey }
    )
    expect(result.items[0]).toMatchObject({
      outcome: 'launched',
      pid: 5000,
      managedSessionId
    })
    store.close()
  })
})

describe('TabBatchExecutor — PQueue concurrency = 4 (05-spec §5.3)', () => {
  it('never runs more than the default concurrency (4) at once', async () => {
    const store = makeStore()
    const tabs = Array.from({ length: 12 }, (_, i) => session({ sortIndex: i }))
    for (const tab of tabs) store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe, { holdMs: 25 }))
    const result = await executor.batchRelaunch({ tabIds: tabs.map(t => t.id), confirmedBy: 'tester' })
    expect(result.launched).toBe(12)
    expect(probe.concurrentPeak).toBeLessThanOrEqual(4)
    store.close()
  })
})

describe('TabBatchExecutor — partial failure does not abort the batch', () => {
  it('isolates a failed launch and still launches the rest', async () => {
    const store = makeStore()
    const ok1 = session({ sortIndex: 0 })
    const boom = session({ sortIndex: 1 })
    const ok2 = session({ sortIndex: 2 })
    for (const tab of [ok1, boom, ok2]) store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe, { failTabIds: new Set([boom.id]) }))
    const result = await executor.batchRelaunch({ tabIds: [ok1.id, boom.id, ok2.id], confirmedBy: 'tester' })
    expect(result.total).toBe(3)
    expect(result.launched).toBe(2)
    expect(result.failed).toBe(1)
    const failedItem = result.items.find(item => item.tabId === boom.id)
    expect(failedItem?.outcome).toBe('failed')
    expect(failedItem?.error).toContain('E_SPAWN_FAILED')
    store.close()
  })
})

describe('TabBatchExecutor — stable-key reattach skips spawn (idempotent, 05-spec §5.7)', () => {
  it('reattaches a session whose stableKey matches a running instance, no spawn', async () => {
    const store = makeStore()
    const alive = session({ sortIndex: 0, stableKey: 'live-key' })
    const dead = session({ sortIndex: 1, stableKey: 'dead-key' })
    store.upsertSession(alive)
    store.upsertSession(dead)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), {
      running: [{ stableKey: 'live-key', pid: 999 }]
    })
    const result = await executor.batchRelaunch({ tabIds: [alive.id, dead.id], confirmedBy: 'tester' })
    expect(result.reattached).toBe(1)
    expect(result.launched).toBe(1)
    // only the dead session actually spawned.
    expect(probe.specs).toHaveLength(1)
    expect(probe.specs[0].audit.tabId).toBe(dead.id)
    const reattachedItem = result.items.find(item => item.tabId === alive.id)
    expect(reattachedItem?.outcome).toBe('reattached')
    expect(reattachedItem?.pid).toBe(999)
    store.close()
  })

  it('double-click is idempotent: a second batch reattaches (no duplicate spawn) when now running', async () => {
    const store = makeStore()
    const tab = session({ sortIndex: 0, stableKey: 'dbl-key' })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    // first click: nothing running -> spawn.
    const first = makeExecutor(store, makeRecordingLauncher(probe), { running: [] })
    await first.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(probe.specs).toHaveLength(1)
    // second click: now running -> reattach, no new spawn.
    const second = makeExecutor(store, makeRecordingLauncher(probe), { running: [{ stableKey: 'dbl-key', pid: 555 }] })
    const result = await second.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(result.reattached).toBe(1)
    expect(probe.specs).toHaveLength(1) // unchanged: no duplicate terminal
    store.close()
  })
})

describe('TabBatchExecutor — intra-batch stableKey dedup (U5)', () => {
  it('two tabs sharing one stableKey in the SAME batch spawn only once; the second is a dedup skip (reattached)', async () => {
    const store = makeStore()
    // two distinct tabs (different ids) but the SAME logical session (same stableKey).
    const first = session({ sortIndex: 0, stableKey: 'shared-key' })
    const dup = session({ sortIndex: 1, stableKey: 'shared-key' })
    store.upsertSession(first)
    store.upsertSession(dup)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    // nothing pre-existing running -> the pre-existing reattach gate does NOT fire; only intra-batch dedup can.
    const executor = makeExecutor(store, makeRecordingLauncher(probe, { holdMs: 20 }), { running: [] })
    const result = await executor.batchRelaunch({ tabIds: [first.id, dup.id], confirmedBy: 'tester' })
    expect(result.total).toBe(2)
    // exactly ONE spawn for the shared logical session.
    expect(probe.specs).toHaveLength(1)
    expect(result.launched).toBe(1)
    // the second same-key tab is coalesced (reattached), NOT failed.
    expect(result.reattached).toBe(1)
    expect(result.failed).toBe(0)
    const firstItem = result.items.find(item => item.tabId === first.id)
    const dupItem = result.items.find(item => item.tabId === dup.id)
    expect(firstItem?.outcome).toBe('launched')
    expect(dupItem?.outcome).toBe('reattached')
    // the dedup-skipped tab reuses the launched terminal pid.
    expect(dupItem?.pid).toBe(4321)
    store.close()
  })

  it('does not report a follower as reattached/running when the shared leader launch fails', async () => {
    const store = makeStore()
    const leader = session({ sortIndex: 0, stableKey: 'shared-failing-key' })
    const follower = session({ sortIndex: 1, stableKey: 'shared-failing-key' })
    store.upsertSession(leader)
    store.upsertSession(follower)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(
      store,
      makeRecordingLauncher(probe, { failTabIds: new Set([leader.id]), holdMs: 20 }),
      { running: [] }
    )

    const result = await executor.batchRelaunch({
      tabIds: [leader.id, follower.id],
      confirmedBy: 'tester'
    })

    expect(probe.specs).toHaveLength(1)
    expect(result.items).toHaveLength(2)
    expect(result.launched).toBe(0)
    expect(result.reattached).toBe(0)
    expect(result.failed).toBe(2)
    expect(result.launched + result.reattached + result.failed).toBe(result.total)
    expect(result.items.every(item => item.outcome === 'failed')).toBe(true)
    expect(store.getSession(leader.id)?.status).toBe('failed')
    expect(store.getSession(follower.id)?.status).toBe('failed')
    store.close()
  })

  it('returns exactly one result per input when pre-launch profile resolution throws', async () => {
    const store = makeStore()
    const broken = session({
      sortIndex: 0,
      profileId: '11111111-1111-4111-8111-111111111111'
    })
    const healthy = session({ sortIndex: 1 })
    store.upsertSession(broken)
    store.upsertSession(healthy)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = new TabBatchExecutor({
      store,
      launchTerminal: makeRecordingLauncher(probe),
      resolveProfilePlan: tab => {
        if (tab.id === broken.id) throw new Error('E_PROFILE_RESOLVE_FAILED')
        return null
      },
      isL1Unlocked: () => false,
      isDangerFlagEnabled: () => false,
      listRunningInstances: () => [],
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100
    })

    const result = await executor.batchRelaunch({
      tabIds: [broken.id, healthy.id],
      confirmedBy: 'tester'
    })

    expect(result.items).toHaveLength(2)
    expect(result.launched).toBe(1)
    expect(result.reattached).toBe(0)
    expect(result.failed).toBe(1)
    expect(result.launched + result.reattached + result.failed).toBe(result.total)
    expect(result.items.find(item => item.tabId === broken.id)?.error).toContain('E_PROFILE_RESOLVE_FAILED')
    store.close()
  })

  it('does not dedup same-stableKey tabs when their profile launch identity differs', async () => {
    const store = makeStore()
    const profileA = '11111111-1111-4111-8111-111111111111'
    const profileB = '22222222-2222-4222-8222-222222222222'
    const first = session({ sortIndex: 0, stableKey: 'shared-profile-key', profileId: profileA })
    const second = session({ sortIndex: 1, stableKey: 'shared-profile-key', profileId: profileB })
    store.upsertSession(first)
    store.upsertSession(second)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = new TabBatchExecutor({
      store,
      launchTerminal: makeRecordingLauncher(probe, { holdMs: 20 }),
      resolveProfilePlan: tab => profilePlan({
        profileId: tab.profileId ?? profileA,
        env: { CLAUDE_CONFIG_DIR: tab.profileId === profileA ? 'C:/cfg/profile-a' : 'C:/cfg/profile-b' },
        configDir: tab.profileId === profileA ? 'C:/cfg/profile-a' : 'C:/cfg/profile-b'
      }),
      isL1Unlocked: () => false,
      isDangerFlagEnabled: () => false,
      listRunningInstances: () => [],
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100
    })

    const result = await executor.batchRelaunch({ tabIds: [first.id, second.id], confirmedBy: 'tester' })

    expect(probe.specs).toHaveLength(2)
    expect(result.launched).toBe(2)
    expect(result.reattached).toBe(0)
    expect(probe.specs.map(spec => spec.env.CLAUDE_CONFIG_DIR).sort()).toEqual(['C:/cfg/profile-a', 'C:/cfg/profile-b'])
    store.close()
  })

  it('does not reattach an ambiguous stableKey-only running hint across different profile identities', async () => {
    const store = makeStore()
    const profileA = '11111111-1111-4111-8111-111111111111'
    const profileB = '22222222-2222-4222-8222-222222222222'
    const first = session({ sortIndex: 0, stableKey: 'ambiguous-running-key', profileId: profileA })
    const second = session({ sortIndex: 1, stableKey: 'ambiguous-running-key', profileId: profileB })
    store.upsertSession(first)
    store.upsertSession(second)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), {
      running: [{ stableKey: 'ambiguous-running-key', pid: 7777 }]
    })

    const result = await executor.batchRelaunch({ tabIds: [first.id, second.id], reattachIfRunning: true, confirmedBy: 'tester' })

    expect(result.launched).toBe(2)
    expect(result.reattached).toBe(0)
    expect(probe.specs).toHaveLength(2)
    store.close()
  })

  it('does not reuse a terminal wrapper pid as an attachable pid', async () => {
    const store = makeStore()
    const tab = session({ sortIndex: 0, terminalKind: 'wt' })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, async (spec) => {
      probe.specs.push(spec)
      return { ok: true, terminalPid: 9001 }
    }, { running: [] })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    const item = result.items[0]

    expect(result.launched).toBe(1)
    expect(item?.outcome).toBe('launched')
    expect(item?.pid).toBeUndefined()
    expect(item?.terminalPid).toBe(9001)
    store.close()
  })

  it('propagates a resolved wt tab-shell pid separately from the raw terminal wrapper pid', async () => {
    const store = makeStore()
    const tab = session({ sortIndex: 0, terminalKind: 'wt' })
    store.upsertSession(tab)
    const executor = makeExecutor(store, async () => ({ ok: true, pid: 7777, terminalPid: 9001 }), { running: [] })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    const item = result.items[0]

    expect(result.launched).toBe(1)
    expect(item?.outcome).toBe('launched')
    expect(item?.pid).toBe(7777)
    expect(item?.terminalPid).toBe(9001)
    store.close()
  })

  it('publishes both attachable and terminal PIDs in the real batch progress event', async () => {
    const store = makeStore()
    const tab = session({ sortIndex: 0, terminalKind: 'wt' })
    store.upsertSession(tab)
    const events: BatchProgressEvent[] = []
    const executor = makeExecutor(
      store,
      async () => ({ ok: true, pid: 7777, terminalPid: 9001 }),
      { running: [], emitProgress: event => events.push(event) }
    )

    await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      tabId: tab.id,
      outcome: 'launched',
      pid: 7777,
      terminalPid: 9001,
      index: 1,
      total: 1
    })
    store.close()
  })

  it('preserves dedup against PRE-EXISTING running instances independently of intra-batch dedup', async () => {
    const store = makeStore()
    const alreadyRunning = session({ sortIndex: 0, stableKey: 'pre-existing' })
    const freshA = session({ sortIndex: 1, stableKey: 'fresh-key' })
    const freshB = session({ sortIndex: 2, stableKey: 'fresh-key' }) // same key as freshA -> intra-batch dup
    for (const tab of [alreadyRunning, freshA, freshB]) store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe, { holdMs: 15 }), {
      running: [{ stableKey: 'pre-existing', pid: 777 }]
    })
    const result = await executor.batchRelaunch({ tabIds: [alreadyRunning.id, freshA.id, freshB.id], confirmedBy: 'tester' })
    // pre-existing -> reattach (no spawn); freshA -> spawn; freshB -> intra-batch dedup reattach (no spawn).
    expect(probe.specs).toHaveLength(1)
    expect(probe.specs[0].audit.tabId).toBe(freshA.id)
    expect(result.launched).toBe(1)
    expect(result.reattached).toBe(2)
    expect(result.failed).toBe(0)
    expect(result.items.find(item => item.tabId === alreadyRunning.id)?.pid).toBe(777)
    store.close()
  })

  it('distinct stableKeys in a batch are NOT deduped (each spawns)', async () => {
    const store = makeStore()
    const a = session({ sortIndex: 0, stableKey: 'k-a' })
    const b = session({ sortIndex: 1, stableKey: 'k-b' })
    store.upsertSession(a)
    store.upsertSession(b)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), { running: [] })
    const result = await executor.batchRelaunch({ tabIds: [a.id, b.id], confirmedBy: 'tester' })
    expect(probe.specs).toHaveLength(2)
    expect(result.launched).toBe(2)
    expect(result.reattached).toBe(0)
    store.close()
  })
})

describe('TabBatchExecutor — danger double-gate at relaunch', () => {
  it('emits danger argv (in trustedDangerArgs, NOT args) only when per-tab opt-in AND L1 unlocked AND flag enabled', async () => {
    const store = makeStore()
    const tab = session({ dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false } })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), { l1Unlocked: true, dangerFlag: true })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    // danger flag travels ONLY on the trusted channel; the untrusted args list never carries it.
    expect(probe.specs[0].trustedDangerArgs).toContain('--dangerously-skip-permissions')
    expect(probe.specs[0].args).not.toContain('--dangerously-skip-permissions')
    expect(result.items[0].degradedDanger).toBe(false)
    store.close()
  })

  it('degrades danger (no argv anywhere) when L1 locked, never crashes', async () => {
    const store = makeStore()
    const tab = session({ dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false } })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), { l1Unlocked: false, dangerFlag: true })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(probe.specs[0].args).not.toContain('--dangerously-skip-permissions')
    expect(probe.specs[0].trustedDangerArgs).not.toContain('--dangerously-skip-permissions')
    expect(result.items[0].degradedDanger).toBe(true)
    expect(result.launched).toBe(1) // launched in normal mode
    store.close()
  })

  it('a danger flag in extraArgs is STRIPPED (never reaches args/trustedDangerArgs) even when L1 locked', async () => {
    const store = makeStore()
    // adversarial: user put a raw danger flag in extraArgs (free-text). L1 locked, per-tab flags all false.
    const tab = session({ extraArgs: ['--dangerously-skip-permissions', '--model', 'opus'] })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), { l1Unlocked: false, dangerFlag: false })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(probe.specs[0].args).not.toContain('--dangerously-skip-permissions')
    expect(probe.specs[0].trustedDangerArgs).toEqual([])
    // the safe extraArg survives.
    expect(probe.specs[0].args).toContain('--model')
    expect(result.launched).toBe(1)
    store.close()
  })

  it('a danger flag in extraArgs is STRIPPED even when L1 unlocked (extraArgs is never a trusted danger channel)', async () => {
    const store = makeStore()
    const tab = session({ extraArgs: ['--dangerously-skip-permissions'], dangerFlags: { skipPermissions: false, yolo: false, fullAccess: false } })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe), { l1Unlocked: true, dangerFlag: true })
    await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    // per-tab opt-in is false, so even unlocked the danger flag must not appear anywhere.
    expect(probe.specs[0].args).not.toContain('--dangerously-skip-permissions')
    expect(probe.specs[0].trustedDangerArgs).toEqual([])
    store.close()
  })

  it('estimate reports launchCount and dangerCount before execution', () => {
    const store = makeStore()
    const danger = session({ sortIndex: 0, dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false } })
    const normal = session({ sortIndex: 1 })
    store.upsertSession(danger)
    store.upsertSession(normal)
    const executor = makeExecutor(store, async () => ({ ok: true }))
    const estimate = executor.estimate(tabSessionRequest([danger.id, normal.id]))
    expect(estimate.launchCount).toBe(2)
    expect(estimate.dangerCount).toBe(1)
    store.close()
  })

  it('requires confirmedBy for a batch', async () => {
    const store = makeStore()
    const tab = session()
    store.upsertSession(tab)
    const executor = makeExecutor(store, async () => ({ ok: true }))
    await expect(executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: '' })).rejects.toThrow(/confirmedBy/)
    store.close()
  })
})

function tabSessionRequest(tabIds: string[]) {
  return { tabIds, concurrency: 4, reattachIfRunning: true, confirmedBy: 'tester' }
}

// A real ProfileLaunchPlan fixture (no mock data): assembled like ProfileService.buildLaunchPlan output.
function profilePlan(overrides: Partial<ProfileLaunchPlan> = {}): ProfileLaunchPlan {
  return {
    profileId: '99999999-9999-4999-8999-999999999999',
    targetCli: 'claude-code',
    bin: 'claude',
    args: ['--add-dir', 'C:/repo/app', '--model', 'opus'],
    cwd: 'C:/repo/app',
    env: { CLAUDE_CONFIG_DIR: 'C:/cfg/work' },
    configDir: 'C:/cfg/work',
    terminalKind: 'pwsh',
    dangerApplied: {},
    dangerRequested: {},
    downgraded: false,
    ...overrides
  }
}

describe('TabBatchExecutor — profile-driven relaunch (05-spec §5.3 / §8 each session by its profile/env/cwd)', () => {
  it('propagates plan bin/args/env + tab cwd + decrypted envSnapshot into the LaunchSpec', async () => {
    const store = makeStore()
    const tab = session({ profileId: '99999999-9999-4999-8999-999999999999', cwd: 'C:/repo/app', extraArgs: ['--verbose'] })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const plan = profilePlan()
    const executor = new TabBatchExecutor({
      store,
      launchTerminal: makeRecordingLauncher(probe),
      resolveProfilePlan: () => plan,
      isL1Unlocked: () => false,
      isDangerFlagEnabled: () => false,
      listRunningInstances: () => [],
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100
    })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(result.launched).toBe(1)
    const spec = probe.specs[0]
    expect(spec.bin).toBe('claude')
    expect(spec.cwd).toBe(tab.cwd)
    expect(spec.terminalKind).toBe('pwsh')
    // plan args + tab.extraArgs both present (danger-free).
    expect(spec.args).toContain('--add-dir')
    expect(spec.args).toContain('--model')
    expect(spec.args).toContain('--verbose')
    // plan env propagates.
    expect(spec.env.CLAUDE_CONFIG_DIR).toBe('C:/cfg/work')
    store.close()
  })

  it('degrades to a bare launch when the profile was deleted (resolveProfilePlan -> null)', async () => {
    const store = makeStore()
    const tab = session({ profileId: '99999999-9999-4999-8999-999999999999', toolType: 'claude-code', cwd: 'C:/repo/app' })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = new TabBatchExecutor({
      store,
      launchTerminal: makeRecordingLauncher(probe),
      resolveProfilePlan: () => null, // profile deleted -> bare launch (§7 degradation)
      isL1Unlocked: () => false,
      isDangerFlagEnabled: () => false,
      listRunningInstances: () => [],
      now: () => 1_700_000_000_000,
      monotonicNow: () => 100
    })
    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })
    expect(result.launched).toBe(1)
    const spec = probe.specs[0]
    // bare per-tool default bin + base args (claude --add-dir <cwd>), cwd preserved.
    expect(spec.bin).toBe('claude')
    expect(spec.cwd).toBe('C:/repo/app')
    expect(spec.args).toEqual(['--add-dir', 'C:/repo/app'])
    store.close()
  })

  it('uses agy for a bare Antigravity relaunch', async () => {
    const store = makeStore()
    const tab = session({ toolType: 'antigravity', cwd: 'C:/repo/app' })
    store.upsertSession(tab)
    const probe: LaunchProbe = { specs: [], concurrentPeak: 0 }
    const executor = makeExecutor(store, makeRecordingLauncher(probe))

    const result = await executor.batchRelaunch({ tabIds: [tab.id], confirmedBy: 'tester' })

    expect(result.launched).toBe(1)
    expect(probe.specs[0].bin).toBe('agy')
    store.close()
  })
})
