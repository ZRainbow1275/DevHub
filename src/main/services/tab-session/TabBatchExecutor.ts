import { randomUUID } from 'node:crypto'
import PQueue from 'p-queue'
import { PROCESS_BATCH_LIMITS } from '@shared/schemas/r8-runtime'
import type { LaunchResult, LaunchSpec, TerminalKind } from '@shared/schemas/external-terminal'
import type { ProfileLaunchPlan } from '@shared/schemas/profile'
import {
  tabBatchRelaunchRequestSchema,
  tabBatchRelaunchResultSchema,
  type TabBatchRelaunchRequest,
  type TabBatchRelaunchResult,
  type TabBatchRelaunchResultItem,
  type TabSession
} from '@shared/schemas/tab-session'
import { hasShellMetacharacter, isDangerFlag } from '../launcher/terminalCommand'
import { resolveAiToolLaunchDefaults } from '../launcher/aiToolLaunch'
import {
  decryptEnvSnapshot,
  hasDangerRequested,
  mergeArgs,
  resolveDangerArgs,
  type SafeStorageBridge
} from './TabSessionService'
import type { TabSessionStore } from './TabSessionStore'

// source: 05-spec §5.3 / §5.4 / §5.7 — one-click batch relaunch. Fills the TaskQueueService.ts:149
// deferred-spawn gap: this DOES spawn, but ONLY through terminal:launch (P1, the single spawn path).
// Resolves tabIds (or expands a groupId) sorted by sortIndex, computes a {launchCount, dangerCount}
// estimate, validates confirmedBy, then runs a PQueue(concurrency = req.concurrency ?? PARALLEL=4).
// relaunchOne is reattach-first (stableKey hit -> outcome 'reattached', no spawn => idempotent under
// double-click). Danger argv is double-gated (per-tab opt-in AND L1 unlock); a locked danger tab
// degrades to a normal launch (degradedDanger=true). Partial failure NEVER aborts the batch. Elapsed
// timing uses the MONOTONIC clock; lastLaunchedAt is the display-only epoch stamp.

export interface RunningInstanceMatch {
  stableKey: string
  pid?: number
  managedSessionId?: string
  tabId?: string
  profileId?: string
}

export interface BatchProgressEvent {
  batchId: string
  tabId: string
  outcome: TabBatchRelaunchResultItem['outcome']
  pid?: number
  terminalPid?: number
  managedSessionId?: string
  index: number
  total: number
  degradedDanger: boolean
  error?: string
}

export interface TabBatchExecutorOptions {
  store: TabSessionStore
  // The ONLY spawn path: P1 ExternalTerminalLauncher.launch (terminal:launch). Never opened anew here.
  launchTerminal: (spec: LaunchSpec) => Promise<LaunchResult>
  launchManaged?: (
    spec: LaunchSpec,
    metadata: { stableKey: string }
  ) => Promise<LaunchResult & { managedSessionId?: string }>
  // Resolve a profile launch plan when a tab carries profileId (P4 ProfileService.buildLaunchPlan).
  // Returns null when the profile is missing/deleted -> bare launch degradation (§7).
  resolveProfilePlan: (tab: TabSession, l1Unlocked: boolean, confirmedBy: string) => ProfileLaunchPlan | null
  // Whether the L1 danger gate is currently unlocked (ProfileL1UnlockStore.isUnlocked()).
  isL1Unlocked: () => boolean
  // Whether the danger feature flag (R9.F3.danger) is enabled. When OFF, danger never enters argv.
  isDangerFlagEnabled: () => boolean
  // List currently-running AI instances (by stableKey) for reattach (AITaskTracker + AIAliasManager).
  listRunningInstances: () => RunningInstanceMatch[]
  // Per-item progress emitter (main->renderer stream, like csv:session-event-stream). Optional.
  emitProgress?: (event: BatchProgressEvent) => void
  now?: () => number
  // Monotonic clock for elapsed/duration math (NEVER Date.now() for timing). Defaults to performance.now.
  monotonicNow?: () => number
  safeStorageBridge?: SafeStorageBridge
}

export interface BatchEstimate {
  launchCount: number
  dangerCount: number
}

export class TabBatchExecutor {
  private readonly options: TabBatchExecutorOptions
  private readonly now: () => number
  private readonly monotonicNow: () => number

  constructor(options: TabBatchExecutorOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.monotonicNow = options.monotonicNow ?? (() => performance.now())
  }

  // Resolve the tabs a request targets (explicit tabIds + groupId expansion), de-duplicated and sorted
  // by sortIndex (panel / relaunch order).
  resolveTabs(request: TabBatchRelaunchRequest): TabSession[] {
    const ids = new Set(request.tabIds)
    if (request.groupId) {
      const group = this.options.store.listGroups().find(candidate => candidate.id === request.groupId)
      for (const id of group?.tabIds ?? []) ids.add(id)
    }
    const sessions = this.options.store.listSessions()
    const byId = new Map(sessions.map(session => [session.id, session]))
    return [...ids]
      .map(id => byId.get(id))
      .filter((session): session is TabSession => session !== undefined)
      .sort((left, right) => left.sortIndex - right.sortIndex)
  }

  // source: 05-spec §5.3 / §4 — estimate returned BEFORE/with execution for the confirm dialog.
  estimate(request: TabBatchRelaunchRequest): BatchEstimate {
    const tabs = this.resolveTabs(request)
    const dangerCount = tabs.filter(tab => hasDangerRequested(tab.dangerFlags, tab.toolType)).length
    return { launchCount: tabs.length, dangerCount }
  }

  async batchRelaunch(rawRequest: unknown): Promise<TabBatchRelaunchResult> {
    const request = tabBatchRelaunchRequestSchema.parse(rawRequest)
    // batch always requires confirmedBy (channel-level confirmedByRequired + service guard).
    if (!request.confirmedBy || request.confirmedBy.length < 3) {
      throw Object.assign(new Error('E_VALIDATION:confirmedBy required for batch relaunch'), { code: 'E_VALIDATION' })
    }
    const tabs = this.resolveTabs(request)
    const batchId = randomUUID()
    const total = tabs.length
    const startedMonotonic = this.monotonicNow()

    const runningInstances = this.options.listRunningInstances()
    const ambiguousStableKeys = this.findAmbiguousStableKeys(this.options.store.listSessions())

    // U5 intra-batch stableKey dedup: the runningByKey snapshot above only catches PRE-EXISTING running
    // instances. Two tabs that share one relaunch identity IN THIS BATCH would each pass the §5.7 reattach
    // gate and spawn a duplicate logical session. claimedKeys is updated ATOMICALLY (synchronously, before
    // any await) as each task begins, so the second task to reach the same identity coalesces onto the
    // first one's successful launch (outcome 'reattached' — the schema's dedup-skip outcome, §5.7)
    // instead of double-spawning. A failed leader remains failed for every follower. stableKey remains
    // the coarse pid-independent key; relaunch identity also includes profile/env/danger/terminal shape so
    // different Profile launches do not swallow each other.
    const claimedKeys = new Map<string, Promise<TabBatchRelaunchResultItem>>()

    const items: Array<TabBatchRelaunchResultItem | undefined> = new Array(total)
    const queue = new PQueue({ concurrency: request.concurrency ?? PROCESS_BATCH_LIMITS.PARALLEL })

    tabs.forEach((tab, index) => {
      void queue.add(async () => {
        let item: TabBatchRelaunchResultItem
        try {
          item = await this.relaunchOne(tab, request, runningInstances, ambiguousStableKeys, claimedKeys)
        } catch (error) {
          try {
            this.options.store.upsertSession({ ...tab, status: 'failed' })
          } catch {
            // The batch result must still report this input even when persistence is the failing boundary.
          }
          item = {
            tabId: tab.id,
            outcome: 'failed',
            degradedDanger: false,
            error: error instanceof Error ? error.message : String(error)
          }
        }
        items[index] = item
        this.options.emitProgress?.({
          batchId,
          tabId: tab.id,
          outcome: item.outcome,
          pid: item.pid,
          terminalPid: item.terminalPid,
          managedSessionId: item.managedSessionId,
          index: index + 1,
          total,
          degradedDanger: item.degradedDanger,
          error: item.error
        })
      })
    })
    await queue.onIdle()

    // elapsed via monotonic clock (display elapsed only; not persisted into session fields).
    void (this.monotonicNow() - startedMonotonic)

    const resolved = items.map((item, index): TabBatchRelaunchResultItem => item ?? ({
      tabId: tabs[index].id,
      outcome: 'failed',
      degradedDanger: false,
      error: 'E_BATCH_RESULT_MISSING'
    }))
    return tabBatchRelaunchResultSchema.parse({
      total,
      launched: resolved.filter(item => item.outcome === 'launched').length,
      reattached: resolved.filter(item => item.outcome === 'reattached').length,
      failed: resolved.filter(item => item.outcome === 'failed').length,
      items: resolved
    })
  }

  // Single relaunch (also drives tab:relaunch). reattach-first; danger double-gated; bare-launch
  // degradation; partial failure isolated to this item.
  // `claimedKeys` (optional) is the per-batch atomic claim map for U5 intra-batch stableKey dedup; it is
  // absent for the single tab:relaunch path (no batch peers to dedup against).
  private async relaunchOne(
    tab: TabSession,
    request: TabBatchRelaunchRequest,
    runningInstances: RunningInstanceMatch[],
    ambiguousStableKeys: Set<string>,
    claimedKeys?: Map<string, Promise<TabBatchRelaunchResultItem>>
  ): Promise<TabBatchRelaunchResultItem> {
    // §5.7 reattach: stableKey hit on a PRE-EXISTING running instance -> skip spawn (idempotent under
    // double-click across batches). If multiple saved sessions share one stableKey but differ by profile,
    // env, danger, extra args, or terminal kind, a stableKey-only running hint is ambiguous and must not
    // swallow the tab.
    const runningMatch = request.reattachIfRunning
      ? this.findRunningInstanceForTab(tab, runningInstances, ambiguousStableKeys)
      : null
    if (runningMatch) {
      this.options.store.upsertSession({ ...tab, status: 'running' })
      return {
        tabId: tab.id,
        outcome: 'reattached',
        pid: runningMatch.pid,
        managedSessionId: runningMatch.managedSessionId,
        degradedDanger: false
      }
    }

    // U5 intra-batch dedup: if an earlier task in THIS batch already claimed this relaunch identity, coalesce onto
    // its launch (no second spawn). The claim is read+written synchronously here (before any await), so the
    // PQueue fan-out (concurrency 4) cannot interleave two claims of the same key. We do this even when
    // reattachIfRunning is false: spawning two terminals for one logical session in a single batch is the
    // duplicate U5 fixes — independent of the pre-existing-instance reattach toggle.
    if (claimedKeys) {
      const relaunchIdentity = this.relaunchIdentityKey(tab)
      const claimed = claimedKeys.get(relaunchIdentity)
      if (claimed) {
        const leader = await claimed
        if (leader.outcome !== 'launched') {
          this.options.store.upsertSession({ ...tab, status: 'failed' })
          return {
            tabId: tab.id,
            outcome: 'failed',
            degradedDanger: leader.degradedDanger,
            error: leader.error ?? 'E_BATCH_LEADER_FAILED'
          }
        }
        this.options.store.upsertSession({ ...tab, status: 'running' })
        return {
          tabId: tab.id,
          outcome: 'reattached',
          pid: leader.pid,
          managedSessionId: leader.managedSessionId,
          degradedDanger: leader.degradedDanger
        }
      }
      // First task to reach this key claims its complete result; followers can only reattach to a
      // genuinely launched leader and inherit failure otherwise.
      const leader = this.spawnOne(tab, request)
      claimedKeys.set(relaunchIdentity, leader)
      return leader
    }

    return this.spawnOne(tab, request)
  }

  private findRunningInstanceForTab(
    tab: TabSession,
    runningInstances: RunningInstanceMatch[],
    ambiguousStableKeys: Set<string>
  ): RunningInstanceMatch | null {
    const exactTabMatch = runningInstances.find(instance =>
      instance.tabId === tab.id && instance.stableKey === tab.stableKey)
    if (exactTabMatch) return exactTabMatch

    if (ambiguousStableKeys.has(tab.stableKey)) return null

    const profileMatch = runningInstances.find(instance =>
      instance.stableKey === tab.stableKey
      && instance.profileId !== undefined
      && instance.profileId === tab.profileId)
    if (profileMatch) return profileMatch

    return runningInstances.find(instance => instance.stableKey === tab.stableKey) ?? null
  }

  private findAmbiguousStableKeys(sessions: TabSession[]): Set<string> {
    const identitiesByStableKey = new Map<string, Set<string>>()
    for (const session of sessions) {
      const identities = identitiesByStableKey.get(session.stableKey) ?? new Set<string>()
      identities.add(this.relaunchIdentityKey(session))
      identitiesByStableKey.set(session.stableKey, identities)
    }
    const ambiguous = new Set<string>()
    for (const [stableKey, identities] of identitiesByStableKey.entries()) {
      if (identities.size > 1) ambiguous.add(stableKey)
    }
    return ambiguous
  }

  private relaunchIdentityKey(tab: TabSession): string {
    return JSON.stringify({
      stableKey: tab.stableKey,
      toolType: tab.toolType,
      cwd: tab.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(),
      profileId: tab.profileId ?? null,
      terminalKind: tab.terminalKind,
      launchTarget: tab.launchTarget,
      dangerFlags: {
        skipPermissions: tab.dangerFlags.skipPermissions === true,
        yolo: tab.dangerFlags.yolo === true,
        fullAccess: tab.dangerFlags.fullAccess === true
      },
      envSnapshot: this.sortedRecordEntries(tab.envSnapshot),
      extraArgs: tab.extraArgs
    })
  }

  private sortedRecordEntries(record: Record<string, string>): Array<[string, string]> {
    return Object.keys(record)
      .sort((left, right) => left.localeCompare(right))
      .map(key => [key, record[key]])
  }

  // The actual spawn (no reattach/dedup gating — the caller decides whether to spawn). danger double-gated;
  // bare-launch degradation; partial failure isolated to this item.
  private async spawnOne(
    tab: TabSession,
    request: TabBatchRelaunchRequest
  ): Promise<TabBatchRelaunchResultItem> {

    // danger double-gate: L1 must be unlocked AND the feature flag enabled, else danger degrades.
    const l1Unlocked = this.options.isDangerFlagEnabled() && this.options.isL1Unlocked()
    const danger = resolveDangerArgs(tab.dangerFlags, tab.toolType, l1Unlocked)

    // resolve a launch plan: profile when present+resolvable, else bare (§7 degradation).
    const profilePlan = tab.profileId ? this.options.resolveProfilePlan(tab, l1Unlocked, request.confirmedBy) : null
    // plan args are stripped of any danger flags here: danger argv has ONE source of truth — the tab's
    // double-gated resolveDangerArgs (carried in spec.trustedDangerArgs). This guarantees a locked tab can
    // never emit a danger flag even if a profile plan or extraArgs smuggled one in.
    const launchDefaults = resolveAiToolLaunchDefaults(tab.toolType, tab.cwd)
    const planArgs = (profilePlan ? profilePlan.args : (launchDefaults?.args ?? [])).filter(arg => !isDangerFlag(arg))
    const planEnv = profilePlan ? profilePlan.env : {}
    const bin = profilePlan ? profilePlan.bin : (launchDefaults?.bin ?? tab.toolType)
    const terminalKind: TerminalKind = profilePlan?.terminalKind ?? tab.terminalKind

    // extraArgs are UNTRUSTED free-text (§3 line 55): any danger flag or shell metacharacter is dropped
    // before merge so it can never reach argv via the non-danger channel (the launcher backstop also
    // rejects them, this is defence in depth + avoids a whole-batch rejection on one bad token).
    const safeExtraArgs = tab.extraArgs.filter(arg => !isDangerFlag(arg) && !hasShellMetacharacter(arg))

    // untrusted args = plan (danger-stripped) + safe extraArgs; danger argv goes to trustedDangerArgs
    // (the ONLY channel the launcher honours for danger flags). env = plan env + decrypted env snapshot.
    const args = mergeArgs(planArgs, safeExtraArgs, [])
    const env = { ...planEnv, ...decryptEnvSnapshot(tab.envSnapshot, this.options.safeStorageBridge) }

    const spec: LaunchSpec = {
      id: randomUUID(),
      toolType: tab.toolType,
      bin,
      args,
      cwd: tab.cwd,
      env,
      terminalKind,
      title: tab.label,
      trustedDangerArgs: danger.args,
      audit: { profileId: tab.profileId, tabId: tab.id, confirmedBy: request.confirmedBy }
    }

    this.options.store.upsertSession({ ...tab, status: 'launching' })
    let result: LaunchResult & { managedSessionId?: string }
    try {
      result = tab.launchTarget === 'managed-workspace'
        ? this.options.launchManaged
          ? await this.options.launchManaged(spec, { stableKey: tab.stableKey })
          : { ok: false, error: 'E_MANAGED_TERMINAL_UNAVAILABLE', errorKind: 'spawn-failed' }
        : await this.options.launchTerminal(spec)
    } catch (error) {
      // a thrown launcher error is isolated to this item (partial failure does not abort the batch).
      this.options.store.upsertSession({ ...tab, status: 'failed' })
      return {
        tabId: tab.id,
        outcome: 'failed',
        degradedDanger: danger.degradedDanger,
        error: error instanceof Error ? error.message : String(error)
      }
    }

    this.options.store.upsertSession({
      ...tab,
      status: result.ok ? 'running' : 'failed',
      lastLaunchedAt: this.now() // epoch wall-clock, display-only
    })
    return {
      tabId: tab.id,
      outcome: result.ok ? 'launched' : 'failed',
      pid: result.ok ? result.pid : undefined,
      terminalPid: result.ok ? result.terminalPid : undefined,
      managedSessionId: result.ok ? result.managedSessionId : undefined,
      degradedDanger: danger.degradedDanger,
      error: result.ok ? undefined : result.error
    }
  }

}
