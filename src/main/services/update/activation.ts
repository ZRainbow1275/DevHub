import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { UpdateError, exists, hash, snapshotTree, copySnapshot, within, reasonOf, readText } from './common'
import type { UpdateReason } from '@shared/schemas/environment-update'
import { captureAccessControl, applyAccessControl, verifyAccessControl, replaceFile, privateDirectory, stageDirectory, parseAccessControl, type AccessControlSnapshot } from './accessControl'

const stepSchema = z.object({
  path: z.string(), kind: z.enum(['file', 'directory']), beforeHash: z.string().nullable(), afterHash: z.string(),
  backup: z.string().nullable(), stage: z.string(), displaced: z.string(), done: z.boolean(), mode: z.number().int(),
  beforeAcl: z.string().nullable().default(null), afterAcl: z.string().nullable().default(null),
  beforeIdentity: z.object({ dev: z.string(), ino: z.string() }).strict().nullable().default(null),
  afterIdentity: z.object({ dev: z.string(), ino: z.string() }).strict().nullable().default(null),
  capturedConflict: z.boolean().default(false)
}).strict()
const receiptSchema = z.object({
  schemaVersion: z.literal(1), operationId: z.string().uuid(), targetId: z.string(), revision: z.string(),
  state: z.enum(['activation-pending', 'activating', 'activated', 'recovery-pending', 'restored']),
  createdAt: z.number(), steps: z.array(stepSchema).min(1).max(64)
}).strict()
export type ActivationReceipt = z.infer<typeof receiptSchema>
export type ActivationMutation = { path: string; kind: 'file'; before: Buffer | null; after: Buffer } | { path: string; kind: 'directory'; beforeHash: string | null; source: string }

export async function durableJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.tmp`
  const handle = await fs.open(temporary, 'w', 0o600)
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync() } finally { await handle.close() }
  await fs.rename(temporary, file)
}
async function actualHash(file: string, kind: 'file' | 'directory'): Promise<string | null> {
  if (!(await exists(file))) return null
  const stat = await fs.lstat(file)
  if (stat.isSymbolicLink() || !stat.isDirectory() && stat.nlink > 1) throw new UpdateError('linked-asset')
  return kind === 'directory' ? (await snapshotTree(file)).hash : hash(await fs.readFile(file))
}
async function identity(file: string): Promise<{ dev: string; ino: string } | null> {
  if (!(await exists(file))) return null
  const stat = await fs.lstat(file, { bigint: true })
  if (stat.isSymbolicLink()) throw new UpdateError('linked-asset')
  return { dev: String(stat.dev), ino: String(stat.ino) }
}
async function sameIdentity(file: string, expected: { dev: string; ino: string } | null): Promise<boolean> {
  return expected !== null && JSON.stringify(await identity(file)) === JSON.stringify(expected)
}
export class ActivationStore {
  readonly warnings: UpdateReason[] = []
  constructor(readonly root: string, private readonly authorizePath: (targetId: string, file: string) => boolean,
    private readonly afterWrite?: (index: number, receipt: ActivationReceipt) => void | Promise<void>) {}

  private directory(operationId: string): string {
    if (!z.string().uuid().safeParse(operationId).success) throw new UpdateError('path-rejected')
    return path.join(this.root, operationId)
  }
  async list(): Promise<ActivationReceipt[]> {
    if (!(await exists(this.root))) return []
    const receipts: ActivationReceipt[] = []
    const names = await fs.readdir(this.root)
    if (names.length > 64) this.warnings.push('limit-exceeded')
    for (const name of names.slice(0, 64)) {
      try {
        const file = path.join(this.directory(name), 'activation.json')
        if (!(await exists(file))) continue
        const receipt = receiptSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')))
        if (receipt.operationId !== name) continue
        this.validate(receipt, false); receipts.push(receipt)
      } catch { this.warnings.push('recovery-pending') /* Corrupt/foreign receipts never become a write plan. */ }
    }
    return receipts
  }
  private validate(receipt: ActivationReceipt, requireCurrentTarget = true): void {
    const directory = this.directory(receipt.operationId)
    for (const step of receipt.steps) {
      if (!path.isAbsolute(step.path) || requireCurrentTarget && !this.authorizePath(receipt.targetId, step.path) || step.backup && !within(directory, step.backup)) throw new UpdateError('path-rejected')
      if ([step.beforeAcl, step.afterAcl].some(file => file && !within(directory, file))) throw new UpdateError('path-rejected')
      if (step.stage !== `${step.path}.devhub-stage-${receipt.operationId}` || step.displaced !== `${step.path}.devhub-old-${receipt.operationId}`) throw new UpdateError('path-rejected')
    }
  }
  private save(receipt: ActivationReceipt): Promise<void> { return durableJson(path.join(this.directory(receipt.operationId), 'activation.json'), receipt) }
  private async acl(file: string | null): Promise<AccessControlSnapshot | null> { return file ? parseAccessControl(JSON.parse(await readText(file, 8 * 1024 * 1024))) : null }
  private async cleanupStages(receipt: ActivationReceipt): Promise<boolean> {
    this.validate(receipt)
    let clean = true
    for (const step of receipt.steps) {
      for (const [file, expected, expectedIdentity] of [[step.stage, step.afterHash, step.afterIdentity], [step.displaced, step.beforeHash, step.beforeIdentity], [`${step.path}.devhub-inverse-${receipt.operationId}`, step.afterHash, step.afterIdentity]] as const) {
        try {
          if (!(await exists(file))) continue
          // Only our exact sibling paths AND matching original/staged bytes are removable.
          if (expected === null || await actualHash(file, step.kind) !== expected || !(await sameIdentity(file, expectedIdentity))) { clean = false; continue }
          if (process.platform === 'win32' && !(await verifyAccessControl(file, step.kind, await this.acl(file === step.displaced ? step.beforeAcl : step.afterAcl)))) { clean = false; continue }
          await fs.rm(path.resolve(file), { recursive: step.kind === 'directory', force: false })
        } catch { clean = false }
      }
    }
    return clean
  }
  async apply(operationId: string, targetId: string, revision: string, mutations: ActivationMutation[], signal: AbortSignal): Promise<ActivationReceipt> {
    const directory = this.directory(operationId)
    if (await exists(path.join(directory, 'activation.json'))) throw new UpdateError('revision-conflict')
    if (!mutations.length || new Set(mutations.map(mutation => path.resolve(mutation.path).toLowerCase())).size !== mutations.length) throw new UpdateError('path-rejected')
    const receipt: ActivationReceipt = { schemaVersion: 1, operationId, targetId, revision, state: 'activation-pending', createdAt: Date.now(), steps: [] }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    await privateDirectory(directory, signal)
    try { for (const [index, mutation] of mutations.entries()) {
      if (signal.aborted) throw new UpdateError('cancelled')
      if (!this.authorizePath(targetId, mutation.path)) throw new UpdateError('path-rejected')
      const beforeHash = mutation.kind === 'file' ? mutation.before ? hash(mutation.before) : null : mutation.beforeHash
      if (await actualHash(mutation.path, mutation.kind) !== beforeHash) throw new UpdateError('revision-conflict')
      const backup = beforeHash === null ? null : path.join(directory, `backup-${index}`)
      const mode = beforeHash === null ? mutation.kind === 'directory' ? 0o700 : 0o600 : (await fs.stat(mutation.path)).mode
      const originalAcl = beforeHash === null ? null : await captureAccessControl(mutation.path, mutation.kind, signal)
      const beforeAcl = originalAcl ? path.join(directory, `before-acl-${index}.json`) : null
      if (beforeAcl) await durableJson(beforeAcl, originalAcl)
      const stage = `${mutation.path}.devhub-stage-${operationId}`
      const displaced = `${mutation.path}.devhub-old-${operationId}`
      if (await exists(stage) || await exists(displaced)) throw new UpdateError('revision-conflict')
      const sourceTree = mutation.kind === 'directory' ? await snapshotTree(mutation.source) : null
      const afterHash = mutation.kind === 'file' ? hash(mutation.after) : sourceTree?.hash
      if (!afterHash) throw new UpdateError('io-error')
      const step = { path: mutation.path, kind: mutation.kind, beforeHash, afterHash, backup, stage, displaced, done: false, mode, beforeAcl, afterAcl: null as string | null, beforeIdentity: beforeHash === null ? null : await identity(mutation.path), afterIdentity: null as { dev: string; ino: string } | null, capturedConflict: false }
      receipt.steps.push(step)
      // Also anchor preparation artifacts, so an interrupted preflight is not an invisible orphan.
      await this.save(receipt)
      if (backup) {
        if (mutation.kind === 'file') {
          await fs.copyFile(mutation.path, backup, fs.constants.COPYFILE_EXCL); await fs.chmod(backup, mode | 0o200)
          const handle = await fs.open(backup, 'r+'); try { await handle.sync() } finally { await handle.close() }
          await fs.chmod(backup, mode)
        }
        else await copySnapshot(mutation.path, backup, await snapshotTree(mutation.path))
        if (await actualHash(backup, mutation.kind) !== beforeHash) throw new UpdateError('revision-conflict')
      }
      if (mutation.kind === 'file') {
        await fs.writeFile(stage, '', { flag: 'wx', mode })
        await applyAccessControl(stage, originalAcl, signal)
        const handle = await fs.open(stage, 'r+'); try { await handle.writeFile(mutation.after); await handle.sync() } finally { await handle.close() }
      } else if (process.platform === 'win32' && sourceTree) await stageDirectory(mutation.source, stage, sourceTree, originalAcl, signal)
      else await copySnapshot(mutation.source, stage, await snapshotTree(mutation.source))
      if (await actualHash(stage, mutation.kind) !== afterHash) throw new UpdateError('revision-conflict')
      const stagedAcl = await captureAccessControl(stage, mutation.kind, signal)
      step.afterAcl = stagedAcl ? path.join(directory, `after-acl-${index}.json`) : null
      step.afterIdentity = await identity(stage)
      if (step.afterAcl) await durableJson(step.afterAcl, stagedAcl)
      await this.save(receipt)
    } } catch (error) {
      if (receipt.steps.length) { receipt.state = 'recovery-pending'; await this.save(receipt); const restored = await this.restore(receipt); if (restored.state !== 'restored') throw new UpdateError('recovery-pending', { cause: error }) }
      throw error
    }
    this.validate(receipt)
    // Durable intent + complete backups + precomputed after hashes exist BEFORE the first target write.
    await this.save(receipt)
    try {
      for (const [index, step] of receipt.steps.entries()) {
        if (signal.aborted) throw new UpdateError('cancelled')
        receipt.state = 'activating'; await this.save(receipt)
        // Journal fsync/rename is an await boundary. The final CAS must be AFTER it.
        if (step.beforeHash !== null && (!(await sameIdentity(step.path, step.beforeIdentity)) || !(await verifyAccessControl(step.path, step.kind, await this.acl(step.beforeAcl), signal))) || !(await sameIdentity(step.stage, step.afterIdentity)) || !(await verifyAccessControl(step.stage, step.kind, await this.acl(step.afterAcl), signal))) throw new UpdateError('revision-conflict')
        if (await actualHash(step.path, step.kind) !== step.beforeHash || await actualHash(step.stage, step.kind) !== step.afterHash || signal.aborted) throw new UpdateError(signal.aborted ? 'cancelled' : 'revision-conflict')
        if (step.kind === 'directory') {
          if (step.beforeHash !== null) {
            await fs.rename(step.path, step.displaced)
            if (!(await sameIdentity(step.displaced, step.beforeIdentity)) || !(await verifyAccessControl(step.displaced, step.kind, await this.acl(step.beforeAcl), signal)) || await actualHash(step.displaced, step.kind) !== step.beforeHash) {
              step.capturedConflict = true; await this.save(receipt)
              // Return the actual displaced object, never a stale backup, only into our still-empty gap.
              if (!(await exists(step.path))) await fs.rename(step.displaced, step.path)
              throw new UpdateError('recovery-pending', { diagnostic: 'Actual displaced target changed; external revision preserved, no candidate swap' })
            }
          }
          await fs.rename(step.stage, step.path)
        } else {
          await replaceFile(step.stage, step.path, signal, step.beforeHash === null ? undefined : step.displaced, step.beforeHash ?? undefined)
          if (step.beforeHash !== null && (!(await sameIdentity(step.displaced, step.beforeIdentity)) || !(await verifyAccessControl(step.displaced, step.kind, await this.acl(step.beforeAcl), signal)) || await actualHash(step.displaced, step.kind) !== step.beforeHash)) {
            step.capturedConflict = true; await this.save(receipt)
            throw new UpdateError('recovery-pending', { diagnostic: `Actual displaced target changed; preserved:${step.displaced}` })
          }
        }
        if (await actualHash(step.path, step.kind) !== step.afterHash) throw new UpdateError('revision-conflict')
        if (!(await sameIdentity(step.path, step.afterIdentity)) || !(await verifyAccessControl(step.path, step.kind, await this.acl(step.afterAcl), signal))) throw new UpdateError('revision-conflict')
        step.done = true; await this.save(receipt)
        await this.afterWrite?.(index, structuredClone(receipt))
      }
      receipt.state = 'activated'; await this.save(receipt)
      if (!(await this.cleanupStages(receipt))) { for (const step of receipt.steps) step.capturedConflict = true; receipt.state = 'recovery-pending'; await this.save(receipt); throw new UpdateError('recovery-pending') }
      return receipt
    } catch (error) {
      receipt.state = 'recovery-pending'; await this.save(receipt)
      const restored = await this.restore(receipt)
      if (restored.state !== 'restored') throw new UpdateError('recovery-pending', { cause: error })
      throw new UpdateError(reasonOf(error), { cause: error })
    }
  }
  async reconcile(receipt: ActivationReceipt): Promise<ActivationReceipt> {
    this.validate(receipt, false)
    if (receipt.state === 'restored') return receipt
    let complete = receipt.state === 'activated'
    for (const step of receipt.steps) { try { if (await actualHash(step.path, step.kind) !== step.afterHash || !(await verifyAccessControl(step.path, step.kind, await this.acl(step.afterAcl)))) complete = false } catch { complete = false } }
    // On restart never replay an update. A non-terminal or changed receipt requires an explicit guarded recovery.
    if (!complete) { receipt.state = 'recovery-pending'; await this.save(receipt) }
    return receipt
  }
  async recover(operationId: string): Promise<ActivationReceipt> {
    const receipt = receiptSchema.parse(JSON.parse(await fs.readFile(path.join(this.directory(operationId), 'activation.json'), 'utf8')))
    this.validate(receipt)
    return this.restore(receipt)
  }
  private async restore(receipt: ActivationReceipt): Promise<ActivationReceipt> {
    let pending = false
    for (const step of [...receipt.steps].reverse()) {
      try {
        if (step.capturedConflict) { pending = true; continue }
        const current = await actualHash(step.path, step.kind)
        if (current === null) {
          // Missing after a completed write can be a deliberate user deletion. done=false
          // alone cannot distinguish the first rename gap from a crash after the second.
          // Only an intact after-stage plus the matching displaced preimage proves the gap.
          if (step.done || !(await sameIdentity(step.stage, step.afterIdentity)) || await actualHash(step.stage, step.kind) !== step.afterHash || !(await verifyAccessControl(step.stage, step.kind, await this.acl(step.afterAcl)))) { pending = true; continue }
          if (step.beforeHash !== null && (step.kind !== 'directory' || !(await sameIdentity(step.displaced, step.beforeIdentity)) || await actualHash(step.displaced, step.kind) !== step.beforeHash || !(await verifyAccessControl(step.displaced, step.kind, await this.acl(step.beforeAcl))))) { pending = true; continue }
        }
        if (current === step.beforeHash) { if (current !== null && !(await verifyAccessControl(step.path, step.kind, await this.acl(step.beforeAcl)))) pending = true; continue }
        if (current !== step.afterHash && current !== null) { pending = true; continue }
        if (current !== null && (!(await sameIdentity(step.path, step.afterIdentity)) || !(await verifyAccessControl(step.path, step.kind, await this.acl(step.afterAcl))))) { pending = true; continue }
        if (step.beforeHash === null) {
          if (current === step.afterHash) {
            if (await exists(step.stage)) { pending = true; continue }
            await fs.rename(step.path, step.stage)
            if (!(await sameIdentity(step.stage, step.afterIdentity)) || await actualHash(step.stage, step.kind) !== step.afterHash || !(await verifyAccessControl(step.stage, step.kind, await this.acl(step.afterAcl)))) {
              step.capturedConflict = true; pending = true
              if (!(await exists(step.path))) await fs.rename(step.stage, step.path)
            }
          }
        } else {
          if (!step.backup || await actualHash(step.backup, step.kind) !== step.beforeHash) { pending = true; continue }
          const restorePath = `${step.path}.devhub-restore-${receipt.operationId}`
          if (await exists(restorePath)) { pending = true; continue }
          if (step.kind === 'directory' && current === step.afterHash && await exists(step.stage)) { pending = true; continue }
          if (step.kind === 'directory') {
            if (process.platform === 'win32') await stageDirectory(step.backup, restorePath, await snapshotTree(step.backup), await this.acl(step.beforeAcl))
            else await copySnapshot(step.backup, restorePath, await snapshotTree(step.backup))
            if (current === step.afterHash) {
              await fs.rename(step.path, step.stage)
              if (!(await sameIdentity(step.stage, step.afterIdentity)) || await actualHash(step.stage, step.kind) !== step.afterHash || !(await verifyAccessControl(step.stage, step.kind, await this.acl(step.afterAcl)))) {
                step.capturedConflict = true; pending = true
                // Keep the actual new edit, not the pre-update backup. Never replace
                // a newly created target while returning this captured object.
                if (!(await exists(step.path))) await fs.rename(step.stage, step.path)
                continue
              }
            }
          } else {
            await fs.writeFile(restorePath, '', { flag: 'wx', mode: step.mode }); await applyAccessControl(restorePath, await this.acl(step.beforeAcl))
            const handle = await fs.open(restorePath, 'r+'); try { await handle.writeFile(await fs.readFile(step.backup)); await handle.sync() } finally { await handle.close() }
          }
          // Recheck immediately before restoring; a new edit is never our inverse write.
          const stillCurrent = await actualHash(step.path, step.kind)
          if (stillCurrent !== current && !(step.kind === 'directory' && stillCurrent === null && current === step.afterHash)) { pending = true; continue }
          if (step.kind === 'file') {
            const inverse = `${step.path}.devhub-inverse-${receipt.operationId}`
            await replaceFile(restorePath, step.path, undefined, inverse, step.afterHash)
            if (!(await sameIdentity(inverse, step.afterIdentity)) || await actualHash(inverse, step.kind) !== step.afterHash || !(await verifyAccessControl(inverse, step.kind, await this.acl(step.afterAcl)))) { step.capturedConflict = true; pending = true; continue }
          }
          else await fs.rename(restorePath, step.path)
          if (await actualHash(step.path, step.kind) !== step.beforeHash) pending = true
          if (!(await verifyAccessControl(step.path, step.kind, await this.acl(step.beforeAcl)))) pending = true
        }
      } catch { pending = true }
    }
    receipt.state = pending ? 'recovery-pending' : 'restored'
    if (!pending && !(await this.cleanupStages(receipt))) receipt.state = 'recovery-pending'
    await this.save(receipt)
    return receipt
  }
}
