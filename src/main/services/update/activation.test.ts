import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'
import { ActivationStore, durableJson } from './activation'
import { hash, snapshotTree, copySnapshot, exists, within } from './common'
import { captureAccessControl, privateDirectory, stageDirectory, parseAccessControl } from './accessControl'
import { getPowerShellGateway } from '../runtime/PowerShellGateway'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})
const nativeRename = vi.mocked(fs.rename).getMockImplementation()!

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); vi.mocked(fs.rename).mockImplementation(nativeRename); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
async function fixture(): Promise<{ root: string; files: string[]; storeRoot: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-activation-')); roots.push(root)
  const files = ['config.json', 'lock.json'].map(name => path.join(root, name))
  await Promise.all(files.map((file, index) => fs.writeFile(file, `before-${index}`)))
  return { root, files, storeRoot: path.join(root, 'receipts') }
}
const signal = (): AbortSignal => new AbortController().signal

describe('durable selected-target activation and guarded recovery', () => {
  it('persists full before-first-write intent, writes both files and reconciles without replay', async () => {
    const { files, storeRoot } = await fixture(); const id = randomUUID()
    const store = new ActivationStore(storeRoot, (_id, file) => files.includes(file), async () => {
      const durable = JSON.parse(await fs.readFile(path.join(storeRoot, id, 'activation.json'), 'utf8')) as { steps: { backup: string; beforeHash: string; displaced: string; done: boolean; beforeIdentity: { dev: string; ino: string } }[] }
      expect(durable.steps).toHaveLength(2)
      for (const step of durable.steps) expect(hash(await fs.readFile(step.backup))).toBe(step.beforeHash)
      for (const step of durable.steps.filter(step => step.done)) { expect(hash(await fs.readFile(step.displaced))).toBe(step.beforeHash); const actual = await fs.lstat(step.displaced, { bigint: true }); expect({ dev: String(actual.dev), ino: String(actual.ino) }).toEqual(step.beforeIdentity) }
    })
    const receipt = await store.apply(id, 'target', 'rev', files.map((file, index) => ({ path: file, kind: 'file' as const, before: Buffer.from(`before-${index}`), after: Buffer.from(`after-${index}`) })), signal())
    expect(receipt.state).toBe('activated'); expect((await store.reconcile(receipt)).state).toBe('activated')
    expect(await Promise.all(files.map(file => fs.readFile(file, 'utf8')))).toEqual(['after-0', 'after-1'])
    expect((await store.recover(id)).state).toBe('restored')
    expect(await Promise.all(files.map(file => fs.readFile(file, 'utf8')))).toEqual(['before-0', 'before-1'])
  })
  it('rolls back only matching own writes on interruption and cleans task-owned leftover stages', async () => {
    const { root, files, storeRoot } = await fixture(); const id = randomUUID()
    const store = new ActivationStore(storeRoot, (_id, file) => files.includes(file), () => { throw new Error('fixture interruption') })
    await expect(store.apply(id, 'target', 'rev', files.map((file, index) => ({ path: file, kind: 'file' as const, before: Buffer.from(`before-${index}`), after: Buffer.from(`after-${index}`) })), signal())).rejects.toThrow('io-error')
    expect(await Promise.all(files.map(file => fs.readFile(file, 'utf8')))).toEqual(['before-0', 'before-1'])
    expect((await store.list())[0]?.state).toBe('restored')
    expect((await fs.readdir(root)).filter(name => name.includes('.devhub-stage-'))).toEqual([])
  })
  it('preserves a new editor revision during failure and repeated fresh-process recovery', async () => {
    const { files, storeRoot } = await fixture(); const id = randomUUID()
    const store = new ActivationStore(storeRoot, (_id, file) => files.includes(file), async () => { await fs.writeFile(files[0], 'new-editor-revision'); throw new Error('fixture interruption') })
    await expect(store.apply(id, 'target', 'rev', files.map((file, index) => ({ path: file, kind: 'file' as const, before: Buffer.from(`before-${index}`), after: Buffer.from(`after-${index}`) })), signal())).rejects.toThrow('recovery-pending')
    const restarted = new ActivationStore(storeRoot, (_id, file) => files.includes(file))
    expect((await restarted.reconcile((await restarted.list())[0])).state).toBe('recovery-pending')
    expect((await restarted.recover(id)).state).toBe('recovery-pending')
    expect(await fs.readFile(files[0], 'utf8')).toBe('new-editor-revision'); expect(await fs.readFile(files[1], 'utf8')).toBe('before-1')
  })
  it('rejects an initial revision conflict before any target write', async () => {
    const { files, storeRoot } = await fixture()
    const store = new ActivationStore(storeRoot, (_id, file) => files.includes(file))
    await expect(store.apply(randomUUID(), 'target', 'rev', [{ path: files[0], kind: 'file', before: Buffer.from('stale'), after: Buffer.from('after') }], signal())).rejects.toThrow('revision-conflict')
    expect(await fs.readFile(files[0], 'utf8')).toBe('before-0')
  })
  it.each(['file', 'directory'] as const)('preserves an editor revision introduced during the final journal flush: %s', async kind => {
    const { root, files, storeRoot } = await fixture(); const id = randomUUID(); const asset = kind === 'file' ? files[0] : path.join(root, 'skill'); const candidate = path.join(root, 'candidate')
    if (kind === 'directory') { await fs.mkdir(asset); await fs.writeFile(path.join(asset, 'SKILL.md'), 'before'); await fs.mkdir(candidate); await fs.writeFile(path.join(candidate, 'SKILL.md'), 'after') }
    const mutation = kind === 'file' ? { path: asset, kind, before: Buffer.from('before-0'), after: Buffer.from('after') } : { path: asset, kind, beforeHash: (await snapshotTree(asset)).hash, source: candidate }
    let injected = false
    vi.mocked(fs.rename).mockImplementation(async (source, destination) => {
      await nativeRename(source, destination)
      if (!injected && String(destination) === path.join(storeRoot, id, 'activation.json')) {
        const receipt = JSON.parse(await fs.readFile(destination, 'utf8'))
        if (receipt.state === 'activating') { injected = true; await fs.writeFile(kind === 'file' ? asset : path.join(asset, 'SKILL.md'), 'USER-EDIT-during-journal-flush') }
      }
    })
    const store = new ActivationStore(storeRoot, (_id, file) => file === asset)
    await expect(store.apply(id, 'target', 'rev', [mutation], signal())).rejects.toThrow('recovery-pending')
    expect(injected).toBe(true)
    expect(await fs.readFile(kind === 'file' ? asset : path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-during-journal-flush')
    expect((await store.recover(id)).state).toBe('recovery-pending')
    expect(await fs.readFile(kind === 'file' ? asset : path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-during-journal-flush')
  })
  it('checks the actual displaced directory before placing the candidate and returns a changed object without a stale backup', async () => {
    const { root, storeRoot } = await fixture(); const id = randomUUID(); const asset = path.join(root, 'skill'); const candidate = path.join(root, 'candidate')
    for (const directory of [asset, candidate]) { await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'SKILL.md'), path.basename(directory)) }
    const before = (await snapshotTree(asset)).hash; let injected = false
    vi.mocked(fs.rename).mockImplementation(async (source, destination) => {
      if (!injected && String(source) === asset && String(destination) === `${asset}.devhub-old-${id}`) { injected = true; await fs.writeFile(path.join(asset, 'SKILL.md'), 'USER-EDIT-at-rename') }
      await nativeRename(source, destination)
    })
    const store = new ActivationStore(storeRoot, (_id, file) => file === asset)
    await expect(store.apply(id, 'target', 'rev', [{ path: asset, kind: 'directory', beforeHash: before, source: candidate }], signal())).rejects.toThrow('recovery-pending')
    expect(injected).toBe(true); expect(await fs.readFile(path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-at-rename')
    expect((await store.recover(id)).state).toBe('recovery-pending'); expect(await fs.readFile(path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-at-rename')
  })
  it.skipIf(process.platform !== 'win32')('keeps a native file edit after the last JS CAS and never replaces a foreign displaced file', async () => {
    const { files, storeRoot } = await fixture(); const id = randomUUID(); const target = files[0]
    const gateway = getPowerShellGateway(); const execute = gateway.execute.bind(gateway); let injected = false
    vi.spyOn(gateway, 'execute').mockImplementation(async (script, options) => {
      const input = JSON.parse(String(options?.input ?? '{}'))
      if (!injected && input.action === 'replace' && input.target === target) { injected = true; await fs.writeFile(target, 'USER-EDIT-at-native-boundary'); await fs.writeFile(`${target}.devhub-old-${id}`, 'FOREIGN-DISPLACED') }
      return execute(script, options)
    })
    const store = new ActivationStore(storeRoot, (_id, file) => file === target)
    await expect(store.apply(id, 'target', 'rev', [{ path: target, kind: 'file', before: Buffer.from('before-0'), after: Buffer.from('after') }], signal())).rejects.toThrow('recovery-pending')
    expect(injected).toBe(true); expect(await fs.readFile(target, 'utf8')).toBe('USER-EDIT-at-native-boundary'); expect(await fs.readFile(`${target}.devhub-old-${id}`, 'utf8')).toBe('FOREIGN-DISPLACED')
  })
  it('replaces and restores a complete directory rather than only its prompt file', async () => {
    const { root, storeRoot } = await fixture(); const asset = path.join(root, 'skill'); const candidate = path.join(root, 'candidate')
    for (const directory of [asset, candidate]) { await fs.mkdir(path.join(directory, 'assets'), { recursive: true }); await fs.writeFile(path.join(directory, 'SKILL.md'), path.basename(directory)); await fs.writeFile(path.join(directory, 'assets/a.txt'), path.basename(directory)) }
    await privateDirectory(asset)
    const originalAcl = await captureAccessControl(asset, 'directory')
    const before = (await snapshotTree(asset)).hash; const after = (await snapshotTree(candidate)).hash
    const store = new ActivationStore(storeRoot, (_id, file) => file === asset); const id = randomUUID()
    await store.apply(id, 'skill', 'rev', [{ path: asset, kind: 'directory', beforeHash: before, source: candidate }], signal())
    expect((await snapshotTree(asset)).hash).toBe(after)
    expect(await captureAccessControl(asset, 'directory')).toEqual(originalAcl)
    expect((await store.recover(id)).state).toBe('restored'); expect((await snapshotTree(asset)).hash).toBe(before)
    expect(await captureAccessControl(asset, 'directory')).toEqual(originalAcl)
  })
  it('preserves a new edit introduced at the directory inverse-swap boundary instead of restoring a stale backup', async () => {
    const { root, storeRoot } = await fixture(); const id = randomUUID(); const asset = path.join(root, 'skill'); const candidate = path.join(root, 'candidate')
    for (const directory of [asset, candidate]) { await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'SKILL.md'), path.basename(directory)) }
    const store = new ActivationStore(storeRoot, (_id, file) => file === asset)
    await store.apply(id, 'skill', 'rev', [{ path: asset, kind: 'directory', beforeHash: (await snapshotTree(asset)).hash, source: candidate }], signal())
    let injected = false
    vi.mocked(fs.rename).mockImplementation(async (source, destination) => {
      if (!injected && String(source) === asset && String(destination) === `${asset}.devhub-stage-${id}`) { injected = true; await fs.writeFile(path.join(asset, 'SKILL.md'), 'USER-EDIT-at-inverse-rename') }
      await nativeRename(source, destination)
    })
    expect((await store.recover(id)).state).toBe('recovery-pending')
    expect(injected).toBe(true); expect(await fs.readFile(path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-at-inverse-rename')
    expect((await store.recover(id)).state).toBe('recovery-pending')
    expect(await fs.readFile(path.join(asset, 'SKILL.md'), 'utf8')).toBe('USER-EDIT-at-inverse-rename')
  })
  it.each(['completed-user-delete', 'unrecorded-second-rename-user-delete', 'proven-first-rename-gap'])('preserves external deletion unless an exact unfinished rename gap is proven: %s', async mode => {
    const { root, storeRoot } = await fixture(); const asset = path.join(root, 'skill'); const candidate = path.join(root, 'candidate')
    for (const directory of [asset, candidate]) { await fs.mkdir(directory); await fs.writeFile(path.join(directory, 'SKILL.md'), path.basename(directory)) }
    const store = new ActivationStore(storeRoot, (_id, file) => file === asset); const id = randomUUID()
    const receipt = await store.apply(id, 'skill', 'rev', [{ path: asset, kind: 'directory', beforeHash: (await snapshotTree(asset)).hash, source: candidate }], signal())
    const step = receipt.steps[0]; if (!step.backup) throw new Error('missing backup')
    const clone = async (source: string, destination: string, aclFile: string | null): Promise<void> => {
      expect(within(root, destination)).toBe(true)
      if (process.platform === 'win32') await stageDirectory(source, destination, await snapshotTree(source), aclFile ? parseAccessControl(JSON.parse(await fs.readFile(aclFile, 'utf8'))) : null)
      else await copySnapshot(source, destination, await snapshotTree(source))
    }
    await clone(step.backup, step.displaced, step.beforeAcl)
    if (mode === 'proven-first-rename-gap') await clone(asset, step.stage, step.afterAcl)
    if (mode === 'proven-first-rename-gap') {
      const beforeIdentity = await fs.lstat(step.displaced, { bigint: true }); const afterIdentity = await fs.lstat(step.stage, { bigint: true })
      step.beforeIdentity = { dev: String(beforeIdentity.dev), ino: String(beforeIdentity.ino) }; step.afterIdentity = { dev: String(afterIdentity.dev), ino: String(afterIdentity.ino) }
    }
    expect(within(root, asset)).toBe(true); await fs.rm(asset, { recursive: true })
    receipt.state = 'activating'; step.done = mode === 'completed-user-delete'
    await durableJson(path.join(storeRoot, id, 'activation.json'), receipt)
    const recovered = await new ActivationStore(storeRoot, (_id, file) => file === asset).recover(id)
    if (mode === 'proven-first-rename-gap') { expect(recovered.state).toBe('restored'); expect((await snapshotTree(asset)).hash).toBe(step.beforeHash) }
    else { expect(recovered.state).toBe('recovery-pending'); expect(await exists(asset)).toBe(false); expect(await exists(step.displaced)).toBe(true) }
  })
  it.skipIf(process.platform !== 'win32')('does not overwrite a newly edited DACL even when target bytes still match our write', async () => {
    const { root, files, storeRoot } = await fixture(); const id = randomUUID()
    const beforeAcl = await captureAccessControl(files[0], 'file')
    const store = new ActivationStore(storeRoot, (_id, file) => files.includes(file), async () => { await privateDirectory(root); throw new Error('fixture ACL edit') })
    await expect(store.apply(id, 'target', 'rev', [{ path: files[0], kind: 'file', before: Buffer.from('before-0'), after: Buffer.from('after-0') }], signal())).rejects.toThrow('recovery-pending')
    const editedAcl = await captureAccessControl(files[0], 'file')
    expect(editedAcl).not.toEqual(beforeAcl)
    expect((await new ActivationStore(storeRoot, (_id, file) => files.includes(file)).recover(id)).state).toBe('recovery-pending')
    expect(await fs.readFile(files[0], 'utf8')).toBe('after-0')
    expect(await captureAccessControl(files[0], 'file')).toEqual(editedAcl)
  })
})
