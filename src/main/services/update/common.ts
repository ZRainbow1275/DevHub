import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import type { UpdateCheck, UpdateReason } from '@shared/schemas/environment-update'

export class UpdateError extends Error {
  readonly diagnostic?: string
  constructor(readonly reason: UpdateReason, options?: ErrorOptions & { diagnostic?: string }) { super(reason, options); this.diagnostic = options?.diagnostic }
}
export function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
export function text(value: unknown): string | null { return typeof value === 'string' ? value : null }
export function strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [] }
export function hash(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex') }
export function check(status: UpdateCheck['status'], reason: UpdateReason | null = null, details: string[] = []): UpdateCheck {
  return { status, reason, details: details.slice(0, 64).map(value => value.slice(0, 2048)), checkedAt: status === 'pending' ? null : Date.now() }
}
export function reasonOf(error: unknown): UpdateReason {
  if (error instanceof UpdateError) return error.reason
  if (error instanceof Error && error.name === 'AbortError') return 'cancelled'
  const code = text(record(error).code)
  return code === 'ENOENT' ? 'missing' : code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' ? 'file-locked' : 'io-error'
}
export async function readText(file: string, maxBytes = 4 * 1024 * 1024): Promise<string> {
  const stat = await fs.stat(file)
  if (!stat.isFile() || stat.size > maxBytes) throw new UpdateError('limit-exceeded')
  const bytes = await fs.readFile(file)
  if (bytes.length > maxBytes) throw new UpdateError('limit-exceeded')
  const after = await fs.stat(file)
  if (stat.ino !== after.ino || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || bytes.length !== stat.size) throw new UpdateError('revision-conflict')
  return bytes.toString('utf8').replace(/^\uFEFF/, '')
}
export async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true } catch (error) { if (record(error).code === 'ENOENT') return false; throw error }
}
export function within(root: string, file: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(file))
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}
export function publicUrl(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) return null
    return url.toString()
  } catch { return null }
}
export function safeDisplay(value: unknown): string | null {
  const result = text(value)
  if (!result) return null
  // Inventory never forwards config values, opaque selectors, or credential-bearing coordinates.
  if (/[\r\n]/.test(result) || /(?:token|password|secret|api[-_]?key)=/i.test(result)) return null
  if (/^[a-z][a-z+.-]*:\/\//i.test(result) && !publicUrl(result)) return null
  return result.slice(0, 2048)
}
export interface TreeEntry { relative: string; sha256: string; size: number; mode: number; kind: 'file' | 'directory' | 'link'; link?: string }
export interface TreeSnapshot { hash: string; entries: TreeEntry[]; bytes: number }
export async function snapshotTree(root: string, options: { maxBytes?: number; maxFiles?: number; exclude?: ReadonlySet<string> } = {}): Promise<TreeSnapshot> {
  const entries: TreeEntry[] = []
  let bytes = 0
  async function walk(file: string, relative: string): Promise<void> {
    if (entries.length >= (options.maxFiles ?? 10000)) throw new UpdateError('limit-exceeded')
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink()) {
      const link = await fs.readlink(file)
      entries.push({ relative, sha256: hash(link), size: 0, mode: stat.mode, kind: 'link', link })
    } else if (stat.isDirectory()) {
      entries.push({ relative, sha256: '', size: 0, mode: stat.mode, kind: 'directory' })
      for (const name of (await fs.readdir(file)).sort()) {
        if (options.exclude?.has(name)) continue
        await walk(path.join(file, name), relative ? `${relative}/${name}` : name)
      }
    } else if (stat.isFile()) {
      bytes += stat.size
      if (bytes > (options.maxBytes ?? 256 * 1024 * 1024)) throw new UpdateError('limit-exceeded')
      const content = await fs.readFile(file)
      const after = await fs.lstat(file)
      if (stat.ino !== after.ino || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || content.length !== stat.size) throw new UpdateError('revision-conflict')
      if (stat.nlink > 1) throw new UpdateError('linked-asset')
      entries.push({ relative, sha256: hash(content), size: content.length, mode: stat.mode, kind: 'file' })
    } else throw new UpdateError('path-rejected')
  }
  await walk(root, '')
  return { hash: hash(JSON.stringify(entries)), entries, bytes }
}
export async function copySnapshot(source: string, destination: string, snapshot: TreeSnapshot, allowEmptyOwnedRoot = false): Promise<void> {
  if (await exists(destination)) {
    const stat = await fs.lstat(destination)
    if (!allowEmptyOwnedRoot || stat.isSymbolicLink() || !stat.isDirectory() || (await fs.readdir(destination)).length) throw new UpdateError('revision-conflict')
  }
  for (const entry of snapshot.entries) if (entry.kind === 'link') {
    if (!entry.relative || !entry.link || path.isAbsolute(entry.link) || !within(source, path.resolve(source, path.dirname(entry.relative), entry.link))) throw new UpdateError('linked-asset')
    const resolved = await fs.realpath(path.join(source, entry.relative))
    if (!within(source, resolved)) throw new UpdateError('linked-asset')
  }
  for (const entry of snapshot.entries) {
    const target = path.join(destination, entry.relative)
    if (!within(destination, target)) throw new UpdateError('path-rejected')
    if (entry.kind === 'directory') { await fs.mkdir(target, { recursive: true, mode: entry.mode }); await fs.chmod(target, entry.mode) }
    else if (entry.kind === 'link') { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.symlink(entry.link as string, target) }
    else {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.copyFile(path.join(source, entry.relative), target, fs.constants.COPYFILE_EXCL)
      if (hash(await fs.readFile(target)) !== entry.sha256) throw new UpdateError('revision-conflict')
      await fs.chmod(target, entry.mode | 0o200)
      const handle = await fs.open(target, 'r+'); try { await handle.sync() } finally { await handle.close() }
      await fs.chmod(target, entry.mode)
    }
  }
}
