import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import semver from 'semver'
import { z } from 'zod'
import {
  environmentUpdatePreferencesSchema, environmentUpdateSnapshotSchema, environmentUpdateOperationSchema, updateSourceSchema,
  environmentUpdatePlanSchema, updateAutomaticRequestSchema, updateCheckRequestSchema,
  updatePrepareRequestSchema, updateVerifyRequestSchema, updateActivateRequestSchema,
  updateTargetRequestSchema, updateRecheckRequestSchema, updateCancelRequestSchema, updateRecoverRequestSchema,
  type EnvironmentUpdatePreferences, type EnvironmentUpdateSnapshot, type EnvironmentUpdateOperation,
  type EnvironmentUpdatePlan, type UpdateReason, type EnvironmentUpdateTarget
} from '@shared/schemas/environment-update'
import { redactLogMessage } from '@shared/utils/logRedactor'
import { isReadOnlyUpdateOperation } from '@shared/utils/environmentUpdateOperation'
import { discoverInventory, type InternalUpdateTarget, type RegisteredUpdateProject, type UpdateHostRoot } from './inventory'
import { check, hash, readText, record, text, snapshotTree, exists, within, reasonOf, UpdateError, safeDisplay, copySnapshot } from './common'
import { fetchMetadata, type UpdateFetch } from './network'
import { npmMetadata, prepareNpmCandidate, prepareGitSkill, validateSkill, runProjectChecks, type CandidateAsset, type CandidateOwnership } from './candidates'
import { probeMcp, type McpProbeInput } from './McpProbe'
import { checkCodexHost, codexHostReview } from './CodexHostCheck'
import { parseConfig, patchMcpConfig } from './configDocument'
import { ActivationStore, durableJson, type ActivationMutation } from './activation'
import { privateDirectory, captureAccessControl } from './accessControl'

const DAY = 24 * 60 * 60 * 1000
const candidateCleanupPhases = new Set<EnvironmentUpdateOperation['phase']>(['preparing', 'candidate-ready', 'checked', 'failed', 'cancelled', 'conflict'])
const skillProvenanceSchema = z.object({ schemaVersion: z.literal(1), operationId: z.string().uuid(), targetId: z.string().max(128), assetPath: z.string().max(2048), assetHash: z.string().regex(/^[a-f0-9]{64}$/), source: updateSourceSchema,
  version: z.string().regex(/^[a-f0-9]{40}$/), ref: z.string().max(512), subpath: z.string().max(2048).nullable(), recordedAt: z.number(), registration: z.enum(['before-activation', 'reconciled-known-operation']) }).strict()
type InternalPlan = { view: EnvironmentUpdatePlan; target: InternalUpdateTarget; candidate?: CandidateAsset; ownership?: CandidateOwnership; assetPreimage?: string; operation?: EnvironmentUpdateOperation; mutations?: ActivationMutation[] }
function executionReview(command: string | undefined, args: string[] = [], cwd?: string): string[] {
  const shown = args.slice(0, 128).map((arg, index) => {
    if (/token|secret|password|api[-_]?key|authorization/i.test(args[index - 1] ?? '') || /token|secret|password|api[-_]?key|authorization/i.test(arg)) return `<redacted:${hash(arg).slice(0, 12)}>`
    const safe = safeDisplay(arg)
    return safe && (path.isAbsolute(arg) || /^--?[a-z][a-z0-9._=-]*$/i.test(arg) || /^[a-z0-9._/-]{1,40}$/i.test(arg)) ? redactLogMessage(safe) : `<opaque:${hash(arg).slice(0, 12)}>`
  })
  return [`executable:${safeDisplay(command) ?? 'unresolved'}`, `argv:${JSON.stringify(shown).slice(0, 2000)}${args.length > 128 ? ' (limit exceeded)' : ''}`, `cwd:${cwd ?? 'unresolved'}`, 'environment/headers: explicit config only; values not disclosed']
}
export interface EnvironmentUpdateServiceOptions {
  homePath: string; userDataPath: string
  getProjects: () => RegisteredUpdateProject[]
  getHostRoots?: () => UpdateHostRoot[]
  getPreferences: () => EnvironmentUpdatePreferences
  savePreferences: (preferences: EnvironmentUpdatePreferences) => void | Promise<void>
  fetch?: UpdateFetch
}
export interface OwnedUpdateWork { id: string; title: string; phase: EnvironmentUpdateOperation['phase']; evidence: 'owned-update-operation'; startedAt: number }

export class EnvironmentUpdateService {
  private targets = new Map<string, InternalUpdateTarget>()
  private plans = new Map<string, InternalPlan>()
  private operations = new Map<string, EnvironmentUpdateOperation>()
  private jobs = new Map<string, { controller: AbortController; promise: Promise<unknown> }>()
  private versions = new Map<string, { revision: string; value: EnvironmentUpdateTarget['versions'] }>()
  private metadata: { controller: AbortController; promise: Promise<EnvironmentUpdateSnapshot>; scope: string | null } | null = null
  private scanning: Promise<void> | null = null
  private scannedAt: number | null = null
  private revision = 0
  private warnings: UpdateReason[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private started = false
  private workbenchReleaseFence: symbol | null = null
  private entriesInFlight = 0
  private preferences: EnvironmentUpdatePreferences
  private preferenceWrites: Promise<void> = Promise.resolve()
  private loadedReceipts = false
  private readonly activationStore: ActivationStore
  private readonly root: string
  private readonly fetcher: UpdateFetch

  constructor(private readonly options: EnvironmentUpdateServiceOptions) {
    this.preferences = environmentUpdatePreferencesSchema.parse(options.getPreferences())
    this.root = path.join(options.userDataPath, 'environment-updates')
    this.fetcher = options.fetch ?? globalThis.fetch
    this.activationStore = new ActivationStore(path.join(this.root, 'operations'), (targetId, file) => {
      const target = this.targets.get(targetId)
      return Boolean(target && (file === target.configFile || file === target.asset || target.manifestFiles?.includes(file) || target.project && file === path.join(target.project.path, 'node_modules')))
    })
  }
  start(): void {
    if (this.started || this.disposed || this.workbenchReleaseFence) return
    this.started = true
    if (this.preferences.automatic && this.preferences.consentedAt !== null) {
      // Startup never waits for a network query and default-off never creates a scheduler.
      void this.check({ consentMetadataOnly: true }).catch(() => { this.warnings = ['offline'] })
      this.schedule()
    }
  }
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.disposed || !this.preferences.automatic || this.preferences.consentedAt === null) return
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.workbenchReleaseFence) { this.schedule(); return }
      void this.check({ consentMetadataOnly: true }).catch(() => { this.warnings = ['offline'] }).finally(() => this.schedule())
    }, DAY)
    this.timer.unref?.()
  }
  private savePreferences(update: (current: EnvironmentUpdatePreferences) => EnvironmentUpdatePreferences): Promise<void> {
    const write = this.preferenceWrites.then(async () => {
      const next = environmentUpdatePreferencesSchema.parse(update(this.preferences))
      await this.options.savePreferences(next)
      this.preferences = next; this.revision++
    })
    this.preferenceWrites = write.catch(() => undefined)
    return write
  }
  setAutomatic(input: z.input<typeof updateAutomaticRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    return this.withUpdateEntry(() => this.applyAutomaticPreference(input))
  }
  private async applyAutomaticPreference(input: z.input<typeof updateAutomaticRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    const request = updateAutomaticRequestSchema.parse(input)
    if (this.disposed) throw new UpdateError('disposed')
    if (request.enabled && this.preferences.consentedAt === null && !request.confirmMetadataOnly) throw new UpdateError('metadata-consent-required')
    await this.savePreferences(current => ({ ...current, automatic: request.enabled, consentedAt: request.enabled ? current.consentedAt ?? Date.now() : current.consentedAt }))
    if (!request.enabled) { if (this.timer) clearTimeout(this.timer); this.timer = null; this.metadata?.controller.abort(new UpdateError('cancelled')) }
    else { this.schedule(); void this.check({ consentMetadataOnly: true }).catch(() => { this.warnings = ['offline'] }) }
    return this.inventory()
  }
  private async scan(force = false): Promise<void> {
    if (this.scanning) { await this.scanning; if (!force) return }
    if (!force && this.scannedAt !== null && Date.now() - this.scannedAt < 30000) return
    this.scanning = (async () => {
      const inventory = await discoverInventory({ homePath: this.options.homePath, userDataPath: this.options.userDataPath, projects: this.options.getProjects(), hostRoots: this.options.getHostRoots?.() })
      this.targets = inventory.internal; this.warnings = inventory.warnings
      for (const target of this.targets.values()) {
        const old = this.operations.size ? [...this.operations.values()].reverse().find(operation => operation.targetId === target.view.id) : null
        if (old) { target.view.hostCheck = old.hostCheck; target.view.activeSession = old.activeSession }
      }
      this.scannedAt = Date.now(); this.revision++
      if (!this.loadedReceipts) {
        this.loadedReceipts = true
        for (const receipt of await this.activationStore.list()) {
          try {
            const actual = await this.activationStore.reconcile(receipt)
            const saved = path.join(this.root, 'operations', actual.operationId, 'operation.json')
            const operation = await exists(saved) ? environmentUpdateOperationSchema.parse(JSON.parse(await readText(saved, 256 * 1024))) : environmentUpdateOperationSchema.parse({
              id: actual.operationId, planId: actual.operationId, targetId: actual.targetId, title: this.targets.get(actual.targetId)?.view.name ?? 'Recovered environment activation', phase: 'recovery-pending', reason: 'recovery-pending', startedAt: actual.createdAt, finishedAt: null,
              download: check('pending'), candidate: check('pending', 'candidate-check-required'), activation: check('partial', 'recovery-pending'), hostCheck: check('pending', 'host-check-pending'), activeSession: check('pending', 'active-session-reconnect-pending'), changes: actual.steps.map(step => ({ path: step.path, beforeHash: step.beforeHash, afterHash: step.afterHash }))
            })
            operation.phase = actual.state === 'activated' ? 'activated' : actual.state === 'restored' ? 'restored' : 'recovery-pending'
            operation.reason = operation.phase === 'recovery-pending' ? 'recovery-pending' : 'host-check-pending'
            operation.activation = actual.state === 'activated' ? check('passed') : actual.state === 'restored' ? check('not-applicable') : check('partial', 'recovery-pending')
            operation.hostCheck = check('pending', 'host-check-pending'); operation.activeSession = check('pending', 'active-session-reconnect-pending')
            this.operations.set(operation.id, operation)
          } catch { this.warnings.push('recovery-pending') }
        }
        this.warnings.push(...this.activationStore.warnings)
        const operationsRoot = path.join(this.root, 'operations')
        if (await exists(operationsRoot)) for (const id of (await fs.readdir(operationsRoot)).slice(0, 64)) {
          if (this.operations.has(id) || !z.string().uuid().safeParse(id).success) continue
          try {
            const journal = path.join(operationsRoot, id, 'operation.json')
            if (!(await exists(journal))) continue
            const operation = environmentUpdateOperationSchema.parse(JSON.parse(await readText(journal, 256 * 1024)))
            if (operation.id !== id) throw new UpdateError('path-rejected')
            const hostOnly = isReadOnlyUpdateOperation(operation)
            if (hostOnly && ['host-verified', 'checked'].includes(operation.phase)) {
              // A completed read-only host receipt is historical, never an activation or a fresh connection on restart.
              operation.phase = 'checked'; operation.reason = 'host-check-pending'; operation.hostCheck = check('pending', 'host-check-pending', ['Fresh host check required after restart']); operation.activeSession = check('pending', 'active-session-reconnect-pending')
            } else if (!['failed', 'cancelled', 'restored'].includes(operation.phase)) {
              operation.phase = 'recovery-pending'; operation.reason = 'recovery-pending'
              if (hostOnly) operation.hostCheck = check('partial', 'recovery-pending', [...operation.hostCheck.details.slice(0, 61), `private-home:${path.join(this.root, 'host-checks', operation.id)}`, 'Host check interrupted; no automatic reconnect or cleanup'])
              else operation.activation = check('partial', 'recovery-pending', ['Candidate/operation interrupted; no activation replay'])
            }
            this.operations.set(id, operation)
          } catch { this.warnings.push('recovery-pending') }
        }
      }
      // Operation-scoped source association is valid only for this exact activated asset.
      // It is not a global registry, does not edit upstream SKILL.md, and never survives a user edit.
      for (const operation of this.operations.values()) {
        if (!['activated', 'host-verified'].includes(operation.phase)) continue
        const target = this.targets.get(operation.targetId); if (target?.view.kind !== 'skill' || !target.asset || target.view.linked) continue
        const file = path.join(this.root, 'operations', operation.id, 'skill-provenance.json'); if (!(await exists(file))) continue
        try {
          const provenance = skillProvenanceSchema.parse(JSON.parse(await readText(file, 64 * 1024)))
          if (provenance.operationId !== operation.id || provenance.targetId !== target.view.id || path.resolve(provenance.assetPath) !== path.resolve(target.asset) || provenance.source.kind !== 'git' || provenance.source.private || provenance.source.origin !== 'https://github.com/' || !provenance.source.identity?.match(/^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/?$/) || (await snapshotTree(target.asset)).hash !== provenance.assetHash || !operation.changes.some(change => path.resolve(change.path) === path.resolve(target.asset!) && change.afterHash === provenance.assetHash)) continue
          target.view.source = provenance.source; target.repository = provenance.source.identity; target.ref = provenance.ref; target.subpath = provenance.subpath ?? undefined
          target.view.versions.installed = provenance.version
          target.view.revision = hash(target.view.revision + provenance.assetHash + provenance.version + JSON.stringify(provenance.source))
        } catch { this.warnings.push('source-changed') }
      }
      // Source association is part of the revision. Apply metadata cache only after
      // reconstructing that identity, so a fresh plan can retain a checked upstream.
      for (const target of this.targets.values()) {
        const cached = this.versions.get(target.view.id)
        if (cached?.revision === target.view.revision) target.view.versions = { ...cached.value }
        if (target.view.hostCheck.status === 'passed') {
          let sameAsset = target.view.kind !== 'skill'
          if (!sameAsset && target.asset) {
            try { sameAsset = target.view.hostCheck.details.includes(`target-asset-sha256:${(await snapshotTree(target.asset)).hash}`) } catch { sameAsset = false }
          }
          if (!sameAsset || !target.view.hostCheck.details.includes(`target-revision:${target.view.revision}`)) target.view.hostCheck = check('pending', 'host-check-pending', ['Target revision/complete asset no longer matches the last host check'])
        }
      }
    })().finally(() => { this.scanning = null })
    return this.scanning
  }
  private snapshot(): EnvironmentUpdateSnapshot {
    return environmentUpdateSnapshotSchema.parse({ revision: this.revision, scannedAt: this.scannedAt, preferences: this.preferences, metadataRunning: this.metadata !== null,
      targets: [...this.targets.values()].map(target => target.view), operations: [...this.operations.values()].slice(-64), warnings: [...new Set(this.warnings)].slice(0, 64) })
  }
  inventory(): Promise<EnvironmentUpdateSnapshot> {
    return this.withUpdateEntry(async () => { await this.scan(); return this.snapshot() })
  }
  check(input: z.input<typeof updateCheckRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    const request = updateCheckRequestSchema.parse(input)
    const selected = request.targetIds === undefined ? null : new Set(request.targetIds)
    const scope = selected === null ? null : [...selected].sort().join('\0')
    if (this.disposed) return Promise.reject(new UpdateError('disposed'))
    if (this.workbenchReleaseFence) return Promise.reject(new UpdateError('busy'))
    if (this.metadata) return this.metadata.scope === scope ? this.metadata.promise : Promise.reject(new UpdateError('busy'))
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(new UpdateError('timeout')), 45000)
    const promise = (async () => {
      await this.scan(true)
      if (selected && [...selected].some(id => !this.targets.has(id))) throw new UpdateError('revision-conflict')
      const sourceQueries = new Map<string, Promise<Record<string, unknown>>>()
      for (const target of this.targets.values()) {
        const row = target.view
        if (selected !== null && !selected.has(row.id)) continue
        if (row.enabled === 'disabled') { row.versions.status = 'disabled'; row.versions.reason = 'disabled'; continue }
        if (row.source.private || !row.source.origin || !row.source.identity || !['npm', 'git', 'python'].includes(row.source.kind)) {
          row.versions.status = 'unknown'; row.versions.reason = row.source.private && row.source.kind !== 'remote' ? 'private-source-unapproved' : row.source.reason ?? 'unknown-source'; continue
        }
        if (row.versions.checkedAt !== null && Date.now() - row.versions.checkedAt < DAY && row.versions.status !== 'failed') continue
        try {
          if (controller.signal.aborted) throw controller.signal.reason
          const key = `${row.source.kind}\0${row.source.origin}\0${row.source.identity}\0${target.ref ?? ''}`
          let query = sourceQueries.get(key)
          if (!query) {
            if (row.source.kind === 'npm') query = npmMetadata(this.fetcher, row.source.origin, row.source.identity, controller.signal)
            else if (row.source.kind === 'git') {
              const repository = row.source.identity.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/)
              if (!repository) throw new UpdateError('unknown-source')
              query = fetchMetadata(this.fetcher, `https://api.github.com/repos/${repository[1]}/${repository[2].replace(/\.git$/, '')}/commits/${encodeURIComponent(target.ref ?? 'HEAD')}`, controller.signal)
            } else if (row.source.origin === 'https://pypi.org/') query = fetchMetadata(this.fetcher, `https://pypi.org/pypi/${encodeURIComponent(row.source.identity)}/json`, controller.signal)
            else throw new UpdateError('native-resolver-required')
            sourceQueries.set(key, query)
          }
          const metadata = await query
          if (row.source.kind === 'npm') {
            const range = row.versions.declared ?? ''
            const parsed = semver.validRange(range)
            const prerelease = parsed ? new semver.Range(range).set.some(set => set.some(comparator => comparator.semver.prerelease?.length)) : false
            const available = Object.keys(record(metadata.versions)).filter(value => semver.valid(value) && (prerelease || semver.prerelease(value) === null)).sort(semver.rcompare)
            const tag = text(record(metadata['dist-tags'])[range])
            const upstream = available[0] ?? null
            const wanted = parsed ? semver.maxSatisfying(available, range, { includePrerelease: prerelease }) : tag && available.includes(tag) ? tag : null
            const installed = row.versions.installed ?? row.versions.locked ?? (semver.valid(row.versions.declared) ? row.versions.declared : null)
            row.versions = { ...row.versions, upstream, wanted, checkedAt: Date.now(), status: installed && upstream && semver.gt(upstream, installed) ? 'update-available' : installed && upstream ? 'current' : 'unknown', reason: installed && upstream ? null : 'native-resolver-required' }
          } else if (row.source.kind === 'git') {
            const upstream = text(metadata.sha)
            row.versions = { ...row.versions, upstream, checkedAt: Date.now(), status: upstream ? 'unknown' : 'failed', reason: upstream ? null : 'parse-error' }
          } else row.versions = { ...row.versions, upstream: text(record(metadata.info).version), checkedAt: Date.now(), status: 'unknown', reason: 'native-resolver-required' }
        } catch (error) { row.versions = { ...row.versions, checkedAt: row.versions.upstream ? row.versions.checkedAt : Date.now(), status: 'failed', reason: controller.signal.reason instanceof UpdateError ? controller.signal.reason.reason : reasonOf(error) } }
        this.versions.set(row.id, { revision: row.revision, value: { ...row.versions } }); this.revision++
      }
      sourceQueries.clear()
      await this.savePreferences(current => ({ ...current, lastCheckedAt: Date.now() })).catch(() => { this.warnings.push('file-locked') })
    })().finally(() => { clearTimeout(deadline); this.metadata = null; this.revision++ }).then(() => this.snapshot())
    this.metadata = { controller, promise, scope }
    return promise
  }
  private async target(input: z.input<typeof updateTargetRequestSchema>, force = true): Promise<InternalUpdateTarget> {
    const request = updateTargetRequestSchema.parse(input); await this.scan(force)
    const target = this.targets.get(request.targetId)
    if (!target || target.view.revision !== request.revision) throw new UpdateError('revision-conflict')
    return target
  }
  plan(input: z.input<typeof updateTargetRequestSchema>): Promise<EnvironmentUpdatePlan> {
    return this.withUpdateEntry(() => this.buildPlan(input))
  }
  private async buildPlan(input: z.input<typeof updateTargetRequestSchema>): Promise<EnvironmentUpdatePlan> {
    if (this.disposed) throw new UpdateError('disposed')
    const target = await this.target(input)
    const id = randomUUID(); const row = target.view
    let mode: EnvironmentUpdatePlan['mode'] = 'external'; let reason: UpdateReason | null = row.source.reason ?? 'external-update-required'
    const version = row.versions.upstream
    if (row.source.kind === 'npm' && row.source.updateMode === 'managed' && !row.source.private) { mode = row.kind === 'mcp' ? 'npm-mcp' : row.kind === 'library' ? 'npm-project' : 'external'; reason = mode === 'external' ? 'external-update-required' : null }
    if (row.kind === 'skill' && row.source.kind === 'git' && row.source.updateMode === 'managed' && !row.linked) { mode = 'git-skill'; reason = null }
    if (row.kind === 'mcp' && ['http', 'sse'].includes(row.transport ?? '')) { mode = 'remote-probe'; reason = 'external-update-required' }
    if (row.availability !== 'available' || row.enabled === 'disabled' || target.helper || row.linked) { mode = 'external'; reason = row.enabled === 'disabled' ? 'disabled' : target.helper ? 'wrapper-unsupported' : row.linked ? 'linked-asset' : row.reason ?? 'missing' }
    if (mode === 'npm-project') {
      const manifest = target.configFile ? parseConfig(await readText(target.configFile), 'json') : {}
      const locks = target.manifestFiles?.filter(file => /lock|shrinkwrap/.test(path.basename(file))) ?? []
      if (row.reason === 'native-resolver-required' || manifest.workspaces || locks.length !== 1 || !/package-lock\.json$|npm-shrinkwrap\.json$/.test(locks[0])) { mode = 'external'; reason = 'native-resolver-required' }
    }
    const managedPlan = mode !== 'external' && mode !== 'remote-probe'
    // A supported plan can be reviewed offline; it cannot reserve a candidate until a version is known.
    if (managedPlan && !version) reason = row.versions.reason
    const candidatePath = managedPlan && version ? path.join(this.root, 'candidates', id) : null
    const scripts = Object.entries(target.scripts ?? {}).filter(([name]) => /^(test|check|lint|typecheck|build)(?::|$)/.test(name)).slice(0, 24)
    const view = environmentUpdatePlanSchema.parse({ id, targetId: row.id, revision: row.revision, version, source: row.source, mode, candidatePath,
      download: candidatePath ? [`${row.source.identity}@${version}`, `isolated:${candidatePath}`, 'limits:256MiB/10000-files/120s', 'install-scripts/audit/fund:off'] : [],
      execution: [...(row.kind === 'mcp' ? [...executionReview(target.command, target.args, target.cwd), 'MCP discovery/initialize; declared tools/resources/prompts lists only', 'No business tools, model requests, roots, OAuth helpers or external host restart', `transport:${row.transport}`, `candidate execution: resolved receipt after download; original target:${row.id}`] : [...scripts.map(([id, command]) => `npm run ${id}: ${redactLogMessage(command)}`), `original cwd:${target.project?.path ?? target.asset ?? 'unresolved'}`]), ...codexHostReview(target)],
      activation: mode === 'npm-mcp' ? [target.assetRoot ?? target.asset ? 'Only selected command/args; complete original config and reachable asset backup' : 'Config-only activation: complete original config backup; original npx cache/runtime not located or claimed backed up', 'Original active CLI session is not restarted or reconnected'] : mode === 'git-skill' ? ['Complete selected asset and link-identity backup; guarded directory replacement'] : mode === 'npm-project' ? ['Selected dependency declaration + original manager lock/install graph', 'Complete manifest/lock/node_modules backup; original project recheck requires another execute action'] : ['External owner updates this asset; rediscover/recheck only'],
      checks: scripts.map(([id]) => ({ id, title: `npm run ${id}` })), reason, createdAt: Date.now() })
    if (this.plans.size >= 64) { const oldest = [...this.plans.keys()].find(id => !this.jobs.has(id)); if (oldest) this.plans.delete(oldest); else throw new UpdateError('busy') }
    this.plans.set(id, { view, target }); return view
  }
  private resolvePlan(planId: string): InternalPlan { const plan = this.plans.get(planId); if (!plan) throw new UpdateError('revision-conflict'); return plan }
  private createOperation(plan: InternalPlan): EnvironmentUpdateOperation {
    const operation = environmentUpdateOperationSchema.parse({ id: plan.view.id, planId: plan.view.id, targetId: plan.view.targetId, title: plan.target.view.name,
      phase: 'preparing', reason: null, startedAt: Date.now(), finishedAt: null, download: check('pending'), candidate: check('pending'), activation: check('pending'), hostCheck: check('pending', 'host-check-pending'), activeSession: check('pending', 'active-session-reconnect-pending'), changes: [] })
    plan.operation = operation; this.operations.set(operation.id, operation); return operation
  }
  private async run<T>(operation: EnvironmentUpdateOperation, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.disposed) throw new UpdateError('disposed')
    if (this.workbenchReleaseFence || this.jobs.has(operation.id) || this.jobs.size >= 2) throw new UpdateError('busy')
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(new UpdateError('timeout')), 120000)
    const promise = Promise.resolve().then(() => action(controller.signal)).finally(() => { clearTimeout(deadline); this.jobs.delete(operation.id); this.revision++ })
    this.jobs.set(operation.id, { controller, promise }); this.revision++
    return promise
  }
  private persistOperation(operation: EnvironmentUpdateOperation): Promise<void> { return durableJson(path.join(this.root, 'operations', operation.id, 'operation.json'), operation) }
  private async registerCandidate(plan: InternalPlan, ownership: CandidateOwnership, signal: AbortSignal): Promise<void> {
    if (!plan.view.candidatePath || path.resolve(ownership.path) !== path.resolve(plan.view.candidatePath) || !within(path.join(this.root, 'candidates'), ownership.path)) throw new UpdateError('path-rejected')
    plan.ownership = ownership
    await durableJson(path.join(this.root, 'operations', plan.view.id, 'candidate.json'), ownership)
    await privateDirectory(ownership.path, signal)
  }
  private async cleanupCandidate(plan: InternalPlan): Promise<boolean> {
    const ownership = plan.ownership
    if (!ownership || plan.operation?.phase === 'activated' || plan.operation?.phase === 'host-verified' || plan.operation?.phase === 'activating' || plan.operation?.phase === 'recovery-pending') return !ownership
    if (await exists(path.join(this.root, 'operations', plan.view.id, 'activation.json'))) return false
    if (path.resolve(ownership.path) !== path.resolve(path.join(this.root, 'candidates', plan.view.id)) || !within(this.root, ownership.path)) return false
    if (!(await exists(ownership.path))) return true
    const stat = await fs.lstat(ownership.path)
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== ownership.dev || stat.ino !== ownership.ino || path.resolve(await fs.realpath(ownership.path)) !== path.resolve(ownership.path)) return false
    // A configuration edited to reference the candidate is a new owner. Never remove it blindly.
    await this.scan(true)
    if ([...this.targets.values()].some(target => target.asset && within(ownership.path, target.asset) || target.args?.some(arg => path.isAbsolute(arg) && within(ownership.path, arg)))) return false
    if (plan.candidate && (await snapshotTree(plan.candidate.path)).hash !== plan.candidate.snapshot.hash) return false
    if (plan.candidate?.ownershipSnapshot && (await snapshotTree(ownership.path)).hash !== plan.candidate.ownershipSnapshot.hash) return false
    await fs.rm(path.resolve(ownership.path), { recursive: true, force: false })
    plan.candidate = undefined; plan.ownership = undefined; return true
  }
  private async reviewMutations(plan: InternalPlan): Promise<ActivationMutation[]> {
    const candidate = plan.candidate; const target = plan.target
    if (!candidate) throw new UpdateError('candidate-check-required')
    const asset = target.assetRoot ?? target.asset
    if (asset && plan.assetPreimage && (await snapshotTree(asset)).hash !== plan.assetPreimage) throw new UpdateError('revision-conflict')
    if (plan.view.mode === 'npm-mcp') {
      if (!target.configFile || !target.format || !target.locator || !candidate.command || !candidate.args) throw new UpdateError('external-update-required')
      const before = await fs.readFile(target.configFile)
      const bom = before.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))
      const after = Buffer.from((bom ? '\uFEFF' : '') + patchMcpConfig(before.toString('utf8').replace(/^\uFEFF/, ''), target.format, target.locator, candidate.command, candidate.args))
      return [{ path: target.configFile, kind: 'file', before, after }]
    }
    if (plan.view.mode === 'git-skill' && target.asset) return [{ path: target.asset, kind: 'directory', beforeHash: (await snapshotTree(target.asset)).hash, source: candidate.path }]
    if (plan.view.mode === 'npm-project' && target.project && target.manifestFiles) {
      if (!candidate.originalSnapshot || (await snapshotTree(target.project.path, { exclude: new Set(['node_modules', '.git']) })).hash !== candidate.originalSnapshot.hash) throw new UpdateError('revision-conflict')
      const mutations: ActivationMutation[] = []
      for (const file of target.manifestFiles) mutations.push({ path: file, kind: 'file', before: await fs.readFile(file), after: await fs.readFile(path.join(candidate.path, path.basename(file))) })
      const installed = path.join(target.project.path, 'node_modules')
      mutations.push({ path: installed, kind: 'directory', beforeHash: await exists(installed) ? (await snapshotTree(installed)).hash : null, source: path.join(candidate.path, 'node_modules') })
      return mutations
    }
    throw new UpdateError('external-update-required')
  }
  private activationReview(plan: InternalPlan, mutations: ActivationMutation[]): string[] {
    const details = [`selected:${plan.target.view.name}`, `declared:${plan.target.view.versions.declared ?? 'unknown'} -> candidate:${plan.view.version ?? 'unknown'}`, 'Complete selected files/assets, owner/group/DACL and link identity backed up before first target write; revision CAS and readback required', `asset-backup:${plan.target.assetRoot ?? plan.target.asset ?? 'no reachable local asset'}`]
    if (plan.view.mode === 'npm-mcp') details.push(...executionReview(plan.candidate?.command, plan.candidate?.args, plan.candidate?.path), 'Only selected command/args are patched; env/header/other entries remain unchanged')
    for (const mutation of mutations) {
      if (mutation.kind !== 'file' || !/lock|shrinkwrap/.test(path.basename(mutation.path))) continue
      const before = mutation.before ? record(parseConfig(mutation.before.toString('utf8').replace(/^\uFEFF/, ''), 'json').packages) : {}
      const after = record(parseConfig(mutation.after.toString('utf8').replace(/^\uFEFF/, ''), 'json').packages)
      const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => JSON.stringify(before[name]) !== JSON.stringify(after[name]))
      details.push(`lock-graph:${changes.length} changed entries; native npm resolver, original policy/overrides/lock retained`)
      for (const name of changes.slice(0, 16)) details.push(`lock:${safeDisplay(name) ?? 'entry'}:${text(record(before[name]).version) ?? 'absent'} -> ${text(record(after[name]).version) ?? 'absent'}`)
    }
    return details.slice(0, 32)
  }
  async prepare(input: z.input<typeof updatePrepareRequestSchema>): Promise<EnvironmentUpdateOperation> {
    if (this.workbenchReleaseFence) throw new UpdateError('busy')
    const request = updatePrepareRequestSchema.parse(input); const plan = this.resolvePlan(request.planId)
    const operation = plan.operation ?? this.createOperation(plan)
    if (operation.phase !== 'preparing') throw new UpdateError('revision-conflict')
    return this.run(operation, async signal => {
      try {
        await this.persistOperation(operation)
        await this.target({ targetId: plan.view.targetId, revision: plan.view.revision })
        const asset = plan.target.assetRoot ?? plan.target.asset
        if (asset && await exists(asset)) plan.assetPreimage = (await snapshotTree(asset)).hash
        if (plan.view.mode === 'remote-probe') operation.download = check('not-applicable')
        else if (plan.view.mode === 'npm-mcp' || plan.view.mode === 'npm-project') {
          if (!plan.view.candidatePath || !plan.view.version) throw new UpdateError('candidate-check-required')
          plan.candidate = await prepareNpmCandidate(plan.target, plan.view.version, plan.view.candidatePath, this.fetcher, signal, ownership => this.registerCandidate(plan, ownership, signal)); operation.download = check('passed', null, ['registry artifacts integrity checked', `candidate:${plan.candidate.snapshot.hash}`, ...plan.candidate.sourceDetails ?? []])
        } else if (plan.view.mode === 'git-skill') {
          if (!plan.view.candidatePath || !plan.view.version) throw new UpdateError('candidate-check-required')
          plan.candidate = await prepareGitSkill(plan.target, plan.view.version, plan.view.candidatePath, this.fetcher, signal, ownership => this.registerCandidate(plan, ownership, signal), async details => { operation.download = check('pending', null, details); await this.persistOperation(operation) }); operation.download = check('passed', null, [`source-revision:${plan.view.version}`, `candidate:${plan.candidate.snapshot.hash}`, ...plan.candidate.sourceDetails ?? []])
        } else throw new UpdateError(plan.view.reason ?? 'external-update-required')
        operation.phase = 'candidate-ready'; operation.finishedAt = Date.now()
        operation.candidate = check('pending', 'candidate-check-required', plan.candidate ? executionReview(plan.candidate.command, plan.candidate.args, plan.candidate.path) : executionReview(plan.target.command, plan.target.args, plan.target.cwd))
      } catch (error) {
        const diagnostic = error instanceof UpdateError ? error.diagnostic ?? (error.reason === 'native-resolver-required' && error.cause instanceof Error ? error.cause.message : null) : null
        operation.reason = reasonOf(error); operation.download = check('failed', operation.reason, [...operation.download.details, ...diagnostic ? [diagnostic] : []]); operation.phase = operation.reason === 'cancelled' ? 'cancelled' : operation.reason === 'revision-conflict' ? 'conflict' : 'failed'; operation.finishedAt = Date.now()
        if (!(await this.cleanupCandidate(plan).catch(() => false))) { operation.phase = 'recovery-pending'; operation.reason = 'recovery-pending' }
      }
      await this.persistOperation(operation)
      return environmentUpdateOperationSchema.parse(operation)
    })
  }
  private async probeInput(target: InternalUpdateTarget, candidate?: CandidateAsset): Promise<McpProbeInput> {
    if (!target.configFile || !target.format || !target.locator) throw new UpdateError('external-update-required')
    let entry = parseConfig(await readText(target.configFile), target.format)
    for (const key of target.locator) entry = record(entry[key])
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(record(entry.env))) if (typeof value === 'string') env[key] = value
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(record(entry.http_headers ?? entry.headers))) if (typeof value === 'string') headers[key] = value
    if (Object.values(headers).some(value => /\$\{|\$[A-Z_]/.test(value)) || entry.bearer_token_env_var || entry.env_http_headers) throw new UpdateError('auth-required')
    return { transport: target.view.transport ?? 'unknown', command: candidate?.command ?? text(entry.command) ?? undefined, args: candidate?.args ?? target.args, cwd: candidate?.path ?? target.cwd, env,
      url: text(entry.httpUrl) ?? text(entry.url) ?? undefined, headers, helper: target.helper }
  }
  async verify(input: z.input<typeof updateVerifyRequestSchema>): Promise<EnvironmentUpdateOperation> {
    const request = updateVerifyRequestSchema.parse(input); const plan = this.resolvePlan(request.planId); const operation = plan.operation
    if (!operation || operation.phase !== 'candidate-ready' && operation.phase !== 'checked') throw new UpdateError('candidate-check-required')
    return this.run(operation, async signal => {
      operation.phase = 'checking'; operation.finishedAt = null
      try {
        await this.persistOperation(operation)
        await this.target({ targetId: plan.view.targetId, revision: plan.view.revision })
        if (plan.candidate && (await snapshotTree(plan.candidate.path)).hash !== plan.candidate.snapshot.hash) throw new UpdateError('revision-conflict')
        if (plan.target.view.kind === 'mcp') operation.candidate = (await probeMcp(await this.probeInput(plan.target, plan.candidate), { signal, fetch: this.fetcher })).check
        else if (plan.target.view.kind === 'skill' && plan.candidate) operation.candidate = await validateSkill(plan.candidate.path)
        else if (plan.target.view.kind === 'library' && plan.candidate) {
          if (request.checkIds.some(id => !plan.view.checks.some(value => value.id === id))) throw new UpdateError('permission-required')
          operation.candidate = await runProjectChecks(plan.target, plan.candidate.path, request.checkIds, signal)
        }
        else throw new UpdateError('external-update-required')
        if (plan.candidate) plan.candidate.snapshot = await snapshotTree(plan.candidate.path)
        operation.phase = operation.candidate.status === 'passed' ? 'checked' : 'failed'; operation.reason = operation.candidate.reason
        if (operation.phase === 'checked' && plan.candidate) {
          plan.mutations = await this.reviewMutations(plan)
          operation.changes = await Promise.all(plan.mutations.map(async mutation => ({ path: mutation.path, beforeHash: mutation.kind === 'file' ? mutation.before ? hash(mutation.before) : null : mutation.beforeHash, afterHash: mutation.kind === 'file' ? hash(mutation.after) : (await snapshotTree(mutation.source)).hash })))
          operation.activation = check('pending', 'permission-required', this.activationReview(plan, plan.mutations))
        }
        if (operation.phase === 'checked' && !plan.candidate) operation.activation = check('not-applicable', 'external-update-required')
      } catch (error) { operation.reason = reasonOf(error); operation.candidate = check('failed', operation.reason, error instanceof UpdateError && error.diagnostic ? [error.diagnostic] : []); operation.phase = operation.reason === 'cancelled' ? 'cancelled' : 'failed' }
      operation.finishedAt = Date.now(); await this.persistOperation(operation); return environmentUpdateOperationSchema.parse(operation)
    })
  }
  async activate(input: z.input<typeof updateActivateRequestSchema>): Promise<EnvironmentUpdateOperation> {
    const request = updateActivateRequestSchema.parse(input); const plan = this.resolvePlan(request.planId); const operation = plan.operation
    if (plan.view.mode === 'remote-probe' || plan.view.mode === 'external') throw new UpdateError('external-update-required')
    if (!operation || operation.phase !== 'checked' || operation.candidate.status !== 'passed' || !plan.candidate) throw new UpdateError('candidate-check-required')
    return this.run(operation, async signal => {
      operation.phase = 'activating'; operation.finishedAt = null
      try {
        await this.target({ targetId: plan.view.targetId, revision: plan.view.revision })
        const candidate = plan.candidate
        if (!candidate || (await snapshotTree(candidate.path)).hash !== candidate.snapshot.hash) throw new UpdateError('revision-conflict')
        const mutations = await this.reviewMutations(plan)
        const target = plan.target
        const changes = await Promise.all(mutations.map(async mutation => ({ path: mutation.path, beforeHash: mutation.kind === 'file' ? mutation.before ? hash(mutation.before) : null : mutation.beforeHash, afterHash: mutation.kind === 'file' ? hash(mutation.after) : (await snapshotTree(mutation.source)).hash })))
        if (!plan.mutations || JSON.stringify(changes) !== JSON.stringify(operation.changes)) throw new UpdateError('revision-conflict')
        if (plan.view.mode === 'npm-mcp') {
          const asset = target.assetRoot ?? target.asset
          if (asset && await exists(asset)) {
            const backup = path.join(this.root, 'operations', operation.id, 'original-asset')
            await privateDirectory(path.dirname(backup), signal)
            const acl = await captureAccessControl(asset, (await fs.lstat(asset)).isDirectory() ? 'directory' : 'file', signal)
            if (acl) await durableJson(path.join(path.dirname(backup), 'original-asset-acl.json'), acl)
            await copySnapshot(asset, backup, await snapshotTree(asset))
          } else if (asset) throw new UpdateError('missing')
        }
        if (plan.view.mode === 'git-skill' && target.asset && plan.view.version) {
          const provenance = skillProvenanceSchema.parse({ schemaVersion: 1, operationId: operation.id, targetId: target.view.id, assetPath: target.asset, assetHash: candidate.snapshot.hash, source: plan.view.source, version: plan.view.version, ref: target.ref ?? 'HEAD', subpath: target.subpath ?? null, recordedAt: Date.now(), registration: 'before-activation' })
          await durableJson(path.join(this.root, 'operations', operation.id, 'skill-provenance.json'), provenance)
        }
        await this.persistOperation(operation)
        await this.activationStore.apply(operation.id, operation.targetId, plan.view.revision, mutations, signal)
        operation.phase = 'activated'; operation.activation = check('passed'); operation.reason = 'host-check-pending'
      } catch (error) { operation.reason = reasonOf(error); operation.activation = check(operation.reason === 'recovery-pending' ? 'partial' : 'failed', operation.reason, error instanceof UpdateError && error.diagnostic ? [error.diagnostic] : []); operation.phase = operation.reason === 'recovery-pending' ? 'recovery-pending' : operation.reason === 'revision-conflict' ? 'conflict' : 'failed' }
      operation.finishedAt = Date.now(); await this.persistOperation(operation); await this.scan(true); return environmentUpdateOperationSchema.parse(operation)
    })
  }
  recheck(input: z.input<typeof updateRecheckRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    return this.withUpdateEntry(() => this.recheckTarget(input))
  }
  private async recheckTarget(input: z.input<typeof updateRecheckRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    const request = updateRecheckRequestSchema.parse(input)
    const identity = { targetId: request.targetId, revision: request.revision }
    const target = await this.target(identity)
    const freshCodexHost = target.view.host === 'codex' && (target.view.kind === 'skill' || target.view.kind === 'mcp' && target.view.transport === 'stdio')
    const remoteProbe = target.view.kind === 'mcp' && (target.view.transport === 'http' || target.view.transport === 'sse')
    const readOnlyProbe = freshCodexHost || remoteProbe
    // An actual-target host check is a separate observation, not a promotion of a historical candidate/activation.
    const operation = readOnlyProbe ? undefined : [...this.operations.values()].reverse().find(operation => operation.targetId === request.targetId)
    if (request.allowExecute && target.view.enabled === 'disabled') throw new UpdateError('disabled')
    if (request.allowExecute && (target.view.kind === 'library' && target.project || target.view.kind === 'mcp' || target.view.kind === 'skill' && target.view.host === 'codex')) {
      let owned = operation
      if (!owned) {
        const view = await this.plan(identity)
        if (remoteProbe && [...this.jobs.keys()].some(id => this.operations.get(id)?.targetId === request.targetId)) {
          throw new UpdateError('busy')
        }
        owned = this.createOperation({ view, target })
      }
      if (readOnlyProbe) {
        owned.download = check('not-applicable')
        owned.candidate = check('not-applicable')
        owned.activation = check('not-applicable')
      }
      await this.run(owned, async signal => {
        const previous = owned.phase; owned.phase = 'checking'; owned.finishedAt = null
        try {
          if (freshCodexHost) await this.persistOperation(owned)
          if (target.view.kind === 'library') {
            if (request.checkIds.some(id => !/^(test|check|lint|typecheck|build)(?::|$)/.test(id))) throw new UpdateError('permission-required')
            owned.hostCheck = await runProjectChecks(target, target.project?.path ?? '', request.checkIds, signal)
            await this.target(identity)
            owned.reason = owned.hostCheck.reason
            owned.phase = owned.hostCheck.status === 'passed' ? 'host-verified' : 'failed'; owned.activeSession = check('not-applicable')
          } else if (target.view.host === 'codex' && (target.view.kind === 'skill' || target.view.transport === 'stdio')) {
            owned.hostCheck = await checkCodexHost(target, path.join(this.root, 'host-checks'), owned.id, signal)
            await this.target(identity)
            if (owned.hostCheck.status === 'passed' && target.view.kind === 'skill' && (!target.asset || !owned.hostCheck.details.includes(`target-asset-sha256:${(await snapshotTree(target.asset)).hash}`))) throw new UpdateError('revision-conflict')
            owned.activeSession = check('pending', 'active-session-reconnect-pending')
            owned.phase = previous === 'recovery-pending' || owned.hostCheck.reason === 'recovery-pending' ? 'recovery-pending' : owned.hostCheck.status === 'passed' ? 'host-verified' : owned.hostCheck.reason === 'cancelled' ? 'cancelled' : owned.hostCheck.status === 'pending' || owned.hostCheck.status === 'partial' ? owned.activation.status === 'passed' ? 'activated' : 'checked' : 'failed'
            owned.reason = owned.phase === 'recovery-pending' ? 'recovery-pending' : owned.hostCheck.reason
          } else {
            const result = await probeMcp(await this.probeInput(target), { signal, fetch: this.fetcher })
            target.view.discovery = result.check
            // A standalone client is not Codex/Claude/Gemini. Never promote it to a fresh host receipt.
            owned.hostCheck = check('pending', 'host-check-pending', result.check.details)
            owned.activeSession = check('pending', 'active-session-reconnect-pending')
            owned.phase = result.check.status === 'passed' ? previous === 'activated' ? 'activated' : 'checked' : result.check.reason === 'cancelled' ? 'cancelled' : 'failed'
            owned.reason = result.check.reason ?? 'host-check-pending'
          }
          owned.hostCheck.details = [...owned.hostCheck.details.slice(0, 63), `target-revision:${request.revision}`]
        } catch (error) { owned.reason = reasonOf(error); owned.hostCheck = check('failed', owned.reason); owned.phase = owned.reason === 'cancelled' ? 'cancelled' : 'failed' }
        const actual = this.targets.get(request.targetId)
        if (actual) { actual.view.hostCheck = owned.hostCheck; actual.view.activeSession = owned.activeSession; actual.view.discovery = target.view.discovery }
        owned.finishedAt = Date.now(); await this.persistOperation(owned)
      })
    } else {
      if (target.view.kind === 'skill' && target.asset) {
        try { target.view.discovery = await validateSkill(target.asset) } catch (error) { target.view.discovery = check('failed', reasonOf(error)) }
      }
      target.view.hostCheck = check('pending', 'host-check-pending', ['Actual configuration/asset reread; host execution not authorized'])
      if (operation) { operation.hostCheck = target.view.hostCheck; await this.persistOperation(operation) }
    }
    return this.snapshot()
  }
  cancel(input: z.input<typeof updateCancelRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    return this.withUpdateEntry(() => this.cancelOperation(input))
  }
  private async cancelOperation(input: z.input<typeof updateCancelRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    const request = updateCancelRequestSchema.parse(input)
    if (request.operationId === 'metadata') this.metadata?.controller.abort(new UpdateError('cancelled'))
    else {
      const job = this.jobs.get(request.operationId)
      if (job) job.controller.abort(new UpdateError('cancelled'))
      else {
        const plan = this.plans.get(request.operationId); const operation = plan?.operation
        if (plan && operation && ['preparing', 'candidate-ready', 'checked', 'failed', 'conflict'].includes(operation.phase)) {
          operation.phase = 'cancelled'; operation.reason = 'cancelled'; operation.finishedAt = Date.now()
          if (!(await this.cleanupCandidate(plan))) { operation.phase = 'recovery-pending'; operation.reason = 'recovery-pending' }
          await this.persistOperation(operation)
        }
      }
    }
    return this.snapshot()
  }
  recover(input: z.input<typeof updateRecoverRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    return this.withUpdateEntry(() => this.recoverOperation(input))
  }
  private async recoverOperation(input: z.input<typeof updateRecoverRequestSchema>): Promise<EnvironmentUpdateSnapshot> {
    const request = updateRecoverRequestSchema.parse(input)
    await this.scan(true)
    const operation = this.operations.get(request.operationId)
    if (!operation) throw new UpdateError('revision-conflict')
    const hostOnly = isReadOnlyUpdateOperation(operation)
    if (hostOnly && operation.phase !== 'recovery-pending') throw new UpdateError('revision-conflict')
    await this.run(operation, async () => {
      if (hostOnly) {
        // A lost host handle is not permission to kill a PID, delete a HOME, or roll back target assets.
        operation.phase = 'recovery-pending'; operation.hostCheck = check('partial', 'recovery-pending', [...operation.hostCheck.details.slice(0, 61), `private-home:${path.join(this.root, 'host-checks', operation.id)}`, 'Exact owned-host exit and private HOME identity required; no automatic cleanup/reconnect'])
      } else if (await exists(path.join(this.root, 'operations', request.operationId, 'activation.json'))) {
        const receipt = await this.activationStore.recover(request.operationId)
        operation.phase = receipt.state === 'restored' ? 'restored' : 'recovery-pending'
      } else {
        const ownership = z.object({ path: z.string(), dev: z.number(), ino: z.number() }).strict().parse(JSON.parse(await readText(path.join(this.root, 'operations', request.operationId, 'candidate.json'))))
        const target = this.targets.get(operation.targetId)
        if (!target) throw new UpdateError('recovery-pending')
        const plan: InternalPlan = { target, view: { ...await this.plan({ targetId: target.view.id, revision: target.view.revision }), id: operation.id, candidatePath: ownership.path }, ownership, operation }
        operation.phase = 'cancelled'
        operation.phase = await this.cleanupCandidate(plan) ? 'restored' : 'recovery-pending'
      }
      operation.reason = operation.phase === 'restored' ? null : 'recovery-pending'
      if (!hostOnly) operation.activation = check(operation.phase === 'restored' ? 'not-applicable' : 'partial', operation.reason)
      operation.finishedAt = Date.now(); await this.persistOperation(operation)
    })
    await this.scan(true); return this.snapshot()
  }
  getOwnedWork(): OwnedUpdateWork[] {
    return [...this.jobs.keys()].flatMap(id => { const operation = this.operations.get(id); return operation ? [{ id, title: operation.title, phase: operation.phase, evidence: 'owned-update-operation' as const, startedAt: operation.startedAt }] : [] })
  }
  private async withUpdateEntry<T>(run: () => Promise<T>): Promise<T> {
    if (this.workbenchReleaseFence) throw new UpdateError('busy')
    this.entriesInFlight++
    try { return await run() } finally { this.entriesInFlight-- }
  }
  holdDrainedUpdates(): (() => void) | null {
    if (this.disposed || this.workbenchReleaseFence || this.entriesInFlight || this.metadata || this.scanning || this.jobs.size) return null
    // Even without a running job, normal application disposal would discard these review candidates.
    for (const plan of this.plans.values()) {
      if (plan.ownership && (!plan.operation || candidateCleanupPhases.has(plan.operation.phase))) return null
    }
    const fence = Symbol()
    this.workbenchReleaseFence = fence
    return () => {
      if (this.workbenchReleaseFence === fence) this.workbenchReleaseFence = null
    }
  }
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true; if (this.timer) clearTimeout(this.timer); this.timer = null
    this.metadata?.controller.abort(new UpdateError('cancelled'))
    for (const job of this.jobs.values()) job.controller.abort(new UpdateError('cancelled'))
    const work = [...this.jobs.values()].map(job => job.promise)
    if (this.metadata) work.push(this.metadata.promise)
    const settleAndCleanup = Promise.allSettled(work).then(async () => {
      for (const plan of this.plans.values()) if (plan.ownership && plan.operation && candidateCleanupPhases.has(plan.operation.phase)) {
        plan.operation.phase = 'cancelled'; plan.operation.reason = 'cancelled'
        if (!(await this.cleanupCandidate(plan).catch(() => false))) { plan.operation.phase = 'recovery-pending'; plan.operation.reason = 'recovery-pending' }
        await this.persistOperation(plan.operation).catch(() => undefined)
      }
    })
    let timer: ReturnType<typeof setTimeout> | null = null
    try { await Promise.race([settleAndCleanup, new Promise<void>(resolve => { timer = setTimeout(resolve, 4000) })]) }
    finally { if (timer) clearTimeout(timer) }
    for (const id of this.jobs.keys()) {
      const operation = this.operations.get(id)
      if (operation?.phase === 'activating') { operation.phase = 'recovery-pending'; operation.reason = 'recovery-pending'; operation.activation = check('partial', 'recovery-pending') }
    }
    // Durable receipts, not renderer state, decide recovery on the next startup.
  }
}
