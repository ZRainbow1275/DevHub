import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import * as http from 'node:http'
import { execa } from 'execa'
import matter from 'gray-matter'
import semver from 'semver'
import { redactLogMessage } from '@shared/utils/logRedactor'
import { UpdateError, record, text, strings, hash, within, readText, snapshotTree, copySnapshot, exists, check } from './common'
import type { TreeSnapshot } from './common'
import type { UpdateCheck } from '@shared/schemas/environment-update'
import type { InternalUpdateTarget } from './inventory'
import { boundedFetch, fetchMetadata, type UpdateFetch } from './network'
import { candidateEnvironment } from './McpProbe'
import { patchJsonValue, parseConfig } from './configDocument'
import { skillFrontmatterSchema } from '@shared/schemas/r8-runtime'

const unzip = promisify(gunzip)
export interface CandidateAsset { path: string; snapshot: TreeSnapshot; ownershipSnapshot?: TreeSnapshot; sourceDetails?: string[]; command?: string; args?: string[]; manifestFiles?: string[]; originalSnapshot?: TreeSnapshot }
interface TarMember { name: string; directory: boolean; mode: number; bytes: Buffer }
export interface CandidateOwnership { path: string; dev: number; ino: number }
async function createCandidateDirectory(directory: string, onCreated?: (ownership: CandidateOwnership) => Promise<void>): Promise<void> {
  await fs.mkdir(path.dirname(directory), { recursive: true, mode: 0o700 })
  await fs.mkdir(directory, { mode: 0o700 })
  const stat = await fs.lstat(directory)
  await onCreated?.({ path: directory, dev: stat.dev, ino: stat.ino })
}
export async function inspectTarGzip(bytes: Buffer): Promise<TarMember[]> {
  let archive: Buffer
  try { archive = await unzip(bytes, { maxOutputLength: 256 * 1024 * 1024 }) } catch { throw new UpdateError('integrity-error') }
  const members: TarMember[] = []; let offset = 0; let pendingPath: string | null = null; let terminated = false
  const seen = new Set<string>()
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512); offset += 512
    if (header.every(value => value === 0)) { if (archive.length - offset < 512 || !archive.subarray(offset).every(value => value === 0)) throw new UpdateError('integrity-error'); terminated = true; break }
    const field = (start: number, length: number): string => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/, '')
    const size = Number.parseInt(field(124, 12).trim() || '0', 8)
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > archive.length) throw new UpdateError('integrity-error')
    const expectedChecksum = Number.parseInt(field(148, 8).trim(), 8)
    let checksum = 0; for (const [index, value] of header.entries()) checksum += index >= 148 && index < 156 ? 32 : value
    if (checksum !== expectedChecksum) throw new UpdateError('integrity-error')
    const type = field(156, 1)
    const content = archive.subarray(offset, offset + size); offset += Math.ceil(size / 512) * 512
    if (offset > archive.length) throw new UpdateError('integrity-error')
    if (type === 'x' || type === 'g') {
      let cursor = 0
      while (cursor < content.length) {
        const space = content.indexOf(32, cursor); const length = Number(content.subarray(cursor, space).toString('ascii'))
        if (space < 0 || !Number.isSafeInteger(length) || length <= space - cursor || cursor + length > content.length) throw new UpdateError('integrity-error')
        if (content[cursor + length - 1] !== 10) throw new UpdateError('integrity-error')
        const entry = content.subarray(space + 1, cursor + length - 1).toString('utf8'); cursor += length
        if (type === 'g' && !/^(?:comment|mtime|atime|ctime|uid|gid|uname|gname|charset)=/.test(entry)) throw new UpdateError('path-rejected')
        if (entry.startsWith('path=')) pendingPath = entry.slice(5)
        else if (entry.startsWith('linkpath=') || entry.startsWith('GNU.sparse')) throw new UpdateError('path-rejected')
      }
      continue
    }
    if (type !== '0' && type !== '' && type !== '5') throw new UpdateError('path-rejected')
    const name = pendingPath ?? [field(345, 155), field(0, 100)].filter(Boolean).join('/')
    pendingPath = null
    if (!name || name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name) || name.includes('\\') || name.includes('\0') || name.split('/').includes('..')) throw new UpdateError('path-rejected')
    const normalized = name.replace(/\/$/, '')
    if (normalized.split('/').some(part => !part || part === '.' || /[<>:"|?*]|[ .]$/.test(part) || [...part].some(char => char.charCodeAt(0) < 32) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new UpdateError('path-rejected')
    if (seen.has(normalized.toLowerCase())) throw new UpdateError('path-rejected')
    seen.add(normalized.toLowerCase())
    if (members.length >= 10000) throw new UpdateError('limit-exceeded')
    members.push({ name, directory: type === '5', mode: Number.parseInt(field(100, 8).trim() || '644', 8) & 0o777, bytes: content })
  }
  if (!terminated || pendingPath !== null) throw new UpdateError('integrity-error')
  return members
}
async function extractTar(bytes: Buffer, destination: string, onCreated?: (ownership: CandidateOwnership) => Promise<void>, verifiedMembers?: TarMember[]): Promise<void> {
  const members = verifiedMembers ?? await inspectTarGzip(bytes)
  const roots = new Set(members.map(member => member.name.split('/')[0]))
  if (roots.size !== 1) throw new UpdateError('path-rejected')
  await createCandidateDirectory(destination, onCreated)
  for (const member of members) {
    const name = member.name.split('/').slice(1).join('/')
    if (!name) continue
    const file = path.join(destination, name)
    if (!within(destination, file)) throw new UpdateError('path-rejected')
    if (member.directory) await fs.mkdir(file, { recursive: true, mode: member.mode })
    else { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, member.bytes, { flag: 'wx', mode: member.mode }) }
  }
}
function validateNpmVersionMetadata(value: unknown, registry: string): Record<string, unknown> {
  const metadata = record(value)
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) for (const range of Object.values(record(metadata[group]))) {
    if (typeof range !== 'string' || !semver.validRange(range)) throw new UpdateError('native-resolver-required')
  }
  const dist = record(metadata.dist)
  const tarball = text(dist.tarball)
  if (!tarball || new URL(tarball).origin !== new URL(registry).origin || new URL(tarball).username || new URL(tarball).password || new URL(tarball).search || new URL(tarball).hash) throw new UpdateError('private-source-unapproved')
  if (!text(dist.integrity)?.match(/^sha512-[A-Za-z0-9+/]+=*$/)) throw new UpdateError('integrity-error')
  return metadata
}
export async function npmMetadata(fetcher: UpdateFetch, registry: string, name: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  if (registry !== 'https://registry.npmjs.org/') throw new UpdateError('private-source-unapproved')
  if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) throw new UpdateError('path-rejected')
  return fetchMetadata(fetcher, `${registry}${encodeURIComponent(name)}`, signal, 'application/vnd.npm.install-v1+json')
}
async function npmVersionMetadata(fetcher: UpdateFetch, name: string, version: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name) || semver.valid(version) !== version) throw new UpdateError('path-rejected')
  const metadata = validateNpmVersionMetadata(await fetchMetadata(fetcher, `https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, signal), 'https://registry.npmjs.org/')
  if (metadata.name !== name || metadata.version !== version) throw new UpdateError('source-changed')
  return metadata
}
export interface VerifiedNpmArtifact { name: string; version: string; files: Record<string, string> }

// npm supplies its real resolver. A task-owned loopback registry keeps ALL its downloads behind
// the same redirect/integrity/size gate instead of trusting arbitrary transitive dist URLs.
async function registryRelay(fetcher: UpdateFetch, signal: AbortSignal, selected: Record<string, unknown>): Promise<{ url: string; proofs: Map<string, VerifiedNpmArtifact>; origins: Map<string, string>; close: () => Promise<void> }> {
  const artifacts = new Map<string, { url: string; integrity: string; name: string; version: string }>()
  const metadataCache = new Map<string, Promise<Record<string, unknown>>>()
  const requirements = new Map<string, Set<string>>(); const proofs = new Map<string, VerifiedNpmArtifact>(); const origins = new Map<string, string>()
  const register = (metadata: Record<string, unknown>): void => {
    for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) for (const [name, range] of Object.entries(record(metadata[group]))) {
      const values = requirements.get(name) ?? new Set<string>(); values.add(String(range)); requirements.set(name, values)
    }
  }
  register(selected); requirements.set(String(selected.name), new Set([String(selected.version)]))
  const controller = new AbortController(); const abort = (): void => controller.abort(signal.reason)
  if (signal.aborted) abort(); signal.addEventListener('abort', abort, { once: true })
  let requests = 0; let bytesDownloaded = 0; let metadataBytes = 0
  const workers = new Set<Promise<void>>()
  const server = http.createServer((req, res) => {
    const worker = (async () => {
      try {
        if (controller.signal.aborted) throw controller.signal.reason
        if (req.method !== 'GET' || ++requests > 512) throw new UpdateError('limit-exceeded')
        const requestUrl = new URL(req.url ?? '/', 'http://localhost')
        if (requestUrl.search) throw new UpdateError('path-rejected')
        const route = decodeURIComponent(requestUrl.pathname.slice(1))
        if (route.startsWith('artifact/')) {
          const artifact = artifacts.get(route.slice(9)); if (!artifact) throw new UpdateError('path-rejected')
          const downloaded = await boundedFetch(fetcher, artifact.url, { signal: controller.signal }, 32 * 1024 * 1024, 30000)
          if (!downloaded.response.ok) throw new UpdateError('offline')
          bytesDownloaded += downloaded.bytes.length
          if (bytesDownloaded > 256 * 1024 * 1024) throw new UpdateError('limit-exceeded')
          if (`sha512-${createHash('sha512').update(downloaded.bytes).digest('base64')}` !== artifact.integrity) throw new UpdateError('integrity-error')
          const members = await inspectTarGzip(downloaded.bytes)
          proofs.set(`${artifact.name}@${artifact.version}`, { name: artifact.name, version: artifact.version, files: Object.fromEntries(members.filter(member => !member.directory).map(member => [member.name.split('/').slice(1).join('/'), hash(member.bytes)])) })
          res.setHeader('Content-Type', 'application/octet-stream'); res.end(downloaded.bytes)
        } else {
          if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(route)) throw new UpdateError('path-rejected')
          let pending = metadataCache.get(route)
          if (!pending) {
            pending = npmMetadata(fetcher, 'https://registry.npmjs.org/', route, controller.signal).catch(async error => {
              const exact = [...requirements.get(route) ?? []]
              // This is not a resolver: only authoritative exact constraints can use the official
              // per-version transport. Ranges/tags still belong to native npm and never get guessed.
              if (!(error instanceof UpdateError) || error.reason !== 'limit-exceeded' || !exact.length || exact.some(version => semver.valid(version) !== version)) throw error
              const versions = await Promise.all(exact.map(async version => [version, await npmVersionMetadata(fetcher, route, version, controller.signal)] as const))
              return { name: route, versions: Object.fromEntries(versions), 'dist-tags': {} }
            })
            metadataCache.set(route, pending)
          }
          const originalMetadata = await pending; const metadata = structuredClone(originalMetadata)
          metadataBytes += Buffer.byteLength(JSON.stringify(metadata)); if (metadataBytes > 64 * 1024 * 1024) throw new UpdateError('limit-exceeded')
          for (const value of Object.values(record(metadata.versions))) {
            const version = record(value)
            // Unsupported alternatives are omitted, never silently resolved through Git/private sources.
            try {
              validateNpmVersionMetadata(version, 'https://registry.npmjs.org/')
              if (version.name !== route || !semver.valid(String(version.version))) throw new UpdateError('source-changed')
              if (requirements.get(route)?.has(String(version.version))) register(version)
              const dist = record(version.dist); const original = String(dist.tarball); const id = hash(original)
              origins.set(`${route}@${version.version}`, original)
              artifacts.set(id, { url: original, integrity: String(dist.integrity), name: route, version: String(version.version) })
              const address = server.address()
              if (!address || typeof address === 'string') throw new UpdateError('io-error')
              dist.tarball = `http://127.0.0.1:${address.port}/artifact/${id}`
            } catch { delete record(metadata.versions)[String(version.version)] }
          }
          res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(metadata))
        }
      } catch (error) { if (!res.destroyed) { res.statusCode = 422; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: error instanceof UpdateError ? error.reason : 'offline' })) } }
    })()
    workers.add(worker); void worker.then(() => workers.delete(worker), () => workers.delete(worker))
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address(); if (!address || typeof address === 'string') throw new UpdateError('io-error')
  return { url: `http://127.0.0.1:${address.port}/`, proofs, origins, close: async () => {
    controller.abort(new UpdateError('cancelled')); signal.removeEventListener('abort', abort)
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
    await Promise.allSettled([...workers])
  } }
}
async function runNpm(args: string[], directory: string, signal: AbortSignal, registry: string): Promise<void> {
  const userconfig = path.join(directory, '.devhub-empty-npmrc')
  const globalconfig = path.join(directory, '.devhub-empty-global-npmrc')
  await fs.writeFile(userconfig, `registry=${registry}\nignore-scripts=true\naudit=false\nfund=false\n`, { mode: 0o600 })
  await fs.writeFile(globalconfig, '', { mode: 0o600 })
  try {
    await execa('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund', '--engine-strict', '--fetch-retries=0', '--fetch-timeout=30000', '--registry', registry, '--cache', path.join(directory, '.devhub-npm-cache')], {
      cwd: directory, windowsHide: true, timeout: 120000, cancelSignal: signal, forceKillAfterDelay: 1000, maxBuffer: 2 * 1024 * 1024,
      extendEnv: false, env: { ...candidateEnvironment(), NPM_CONFIG_USERCONFIG: userconfig, NPM_CONFIG_GLOBALCONFIG: globalconfig, NPM_CONFIG_UPDATE_NOTIFIER: 'false', NPM_CONFIG_WORKSPACES: 'false', CI: 'true' }
    })
  } catch (error) {
    if (signal.aborted) throw signal.reason instanceof UpdateError ? signal.reason : new UpdateError('cancelled')
    const result = record(error)
    const diagnostic = redactLogMessage(String(result.stderr ?? '')).slice(-2048)
    throw new UpdateError(result.timedOut ? 'timeout' : 'native-resolver-required', { cause: new Error(diagnostic || 'native npm resolver failed') })
  } finally { /* Control files are part of the task-owned isolated candidate, never target/global configuration. */ }
}
export async function validateEsbuildPrebuilt(directory: string, packageRoot: string, manifest: Record<string, unknown>, proofs: Map<string, VerifiedNpmArtifact>): Promise<string> {
  const fail = (detail: string): never => { throw new UpdateError('native-resolver-required', { diagnostic: `Lifecycle skipped; esbuild prebuilt evidence missing:${detail}` }) }
  const version = text(manifest.version); const name = `@esbuild/win32-${process.arch}`
  if (process.platform !== 'win32' || manifest.name !== 'esbuild' || !version || semver.valid(version) !== version || record(manifest.optionalDependencies)[name] !== version) return fail('declared exact Windows platform dependency')
  let platformManifest: string
  try { platformManifest = createRequire(path.join(packageRoot, 'package.json')).resolve(`${name}/package.json`) } catch { return fail(name) }
  if (!within(directory, platformManifest)) return fail('platform package outside isolated candidate')
  const platformRoot = path.dirname(platformManifest); const platform = parseConfig(await readText(platformManifest), 'json')
  if (platform.name !== name || platform.version !== version || !strings(platform.os).includes(process.platform) || !strings(platform.cpu).includes(process.arch)) return fail('platform/version mismatch')
  const proof = proofs.get(`${name}@${version}`)
  if (!proof || proof.name !== name || proof.version !== version) return fail('no same-origin/SRI artifact proof')
  const actual = await snapshotTree(platformRoot)
  const files = Object.fromEntries(actual.entries.filter(entry => entry.kind === 'file').map(entry => [entry.relative, entry.sha256]))
  if (Object.keys(files).length !== Object.keys(proof.files).length || Object.entries(proof.files).some(([file, expected]) => files[file] !== expected)) return fail('incomplete or changed platform artifact')
  const binary = await fs.readFile(path.join(platformRoot, 'esbuild.exe')).catch(() => null)
  const pe = binary && binary.length >= 64 ? binary.readUInt32LE(60) : -1
  const machine: Record<string, number> = { x64: 0x8664, ia32: 0x014c, arm64: 0xaa64 }
  if (!binary || !proof.files['esbuild.exe'] || binary.toString('ascii', 0, 2) !== 'MZ' || pe < 64 || pe > binary.length - 24 || binary.toString('ascii', pe, pe + 4) !== 'PE\u0000\u0000' || binary.readUInt16LE(pe + 4) !== machine[process.arch]) return fail('missing/wrong-platform PE binary')
  return `lifecycle skipped:esbuild@${version}; exact ${name} complete same-origin/SRI PE verified; authorized candidate check still required`
}
export async function prepareNpmCandidate(target: InternalUpdateTarget, version: string, directory: string, fetcher: UpdateFetch, signal: AbortSignal, onCreated?: (ownership: CandidateOwnership) => Promise<void>): Promise<CandidateAsset> {
  const source = target.view.source
  if (source.private || source.origin !== 'https://registry.npmjs.org/' || !source.identity) throw new UpdateError('private-source-unapproved')
  const selected = await npmVersionMetadata(fetcher, source.identity, version, signal)
  let originalSnapshot: TreeSnapshot | undefined
  if (target.view.kind === 'library') {
    if (!target.project || !target.configFile || !target.group || !target.manifestFiles) throw new UpdateError('native-resolver-required')
    const manifest = parseConfig(await readText(target.configFile), 'json')
    if (manifest.workspaces || await exists(path.join(target.project.path, 'pnpm-workspace.yaml')) || target.manifestFiles.filter(file => /lock|shrinkwrap/.test(path.basename(file))).length !== 1 || !target.manifestFiles.some(file => /package-lock\.json$|npm-shrinkwrap\.json$/.test(file))) throw new UpdateError('native-resolver-required')
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) for (const range of Object.values(record(manifest[group]))) if (typeof range !== 'string' || !semver.validRange(range)) throw new UpdateError('native-resolver-required')
    const overridesSafe = (value: unknown): boolean => typeof value === 'string' ? Boolean(semver.validRange(value)) || /^\$[a-z0-9._@/-]+$/i.test(value) : Object.values(record(value)).every(overridesSafe)
    if (!overridesSafe(manifest.overrides ?? {})) throw new UpdateError('native-resolver-required')
    const npmrc = path.join(target.project.path, '.npmrc')
    if (await exists(npmrc)) for (const line of (await readText(npmrc, 256 * 1024)).split(/\r?\n/)) {
      if (!line.trim() || /^\s*[#;]/.test(line)) continue
      const entry = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/)
      if (!entry || !/^(?:registry|@[a-z0-9._-]+:registry|save-prefix|legacy-peer-deps|strict-peer-deps|install-strategy|engine-strict|include|omit)$/i.test(entry[1])) throw new UpdateError('private-source-unapproved')
      if (/registry$/i.test(entry[1]) && entry[2] !== 'https://registry.npmjs.org/') throw new UpdateError('private-source-unapproved')
    }
    // Complete source context is copied; exclusion is limited to re-generated install/cache and VCS internals.
    originalSnapshot = await snapshotTree(target.project.path, { exclude: new Set(['node_modules', '.git']) })
    await createCandidateDirectory(directory, onCreated)
    await copySnapshot(target.project.path, directory, originalSnapshot, true)
    const candidateManifest = path.join(directory, 'package.json')
    const range = text(record(manifest[target.group])[target.view.name]) ?? ''
    await fs.writeFile(candidateManifest, patchJsonValue(await readText(candidateManifest), [target.group, target.view.name], `${range.startsWith('^') ? '^' : range.startsWith('~') ? '~' : ''}${version}`))
    // Retain original policy/lock for review; npm must resolve through the approved relay, never a lock's arbitrary URL.
    for (const file of target.manifestFiles.filter(file => /lock|shrinkwrap/.test(path.basename(file)))) {
      const lockFile = path.join(directory, path.basename(file)); const lock = parseConfig(await readText(lockFile, 16 * 1024 * 1024), 'json')
      for (const raw of Object.values(record(lock.packages))) {
        const entry = record(raw)
        if (entry.link || entry.resolved && (!String(entry.resolved).startsWith('https://registry.npmjs.org/') || new URL(String(entry.resolved)).search)) throw new UpdateError('native-resolver-required')
        delete entry.resolved
      }
      await fs.writeFile(lockFile, JSON.stringify(lock, null, 2))
    }
  } else {
    await createCandidateDirectory(directory, onCreated)
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ private: true, dependencies: { [source.identity]: version } }))
  }
  // Scoped original project registry selectors would bypass npm's CLI --registry. Preserve the
  // original file in the copied source, but route each explicitly approved scope through this relay.
  const relay = await registryRelay(fetcher, signal, selected)
  const npmrc = path.join(directory, '.npmrc'); const originalNpmrc = await exists(npmrc) ? await fs.readFile(npmrc) : null
  try {
    if (originalNpmrc) await fs.writeFile(npmrc, originalNpmrc.toString('utf8').replace(/^(\s*(?:registry|@[a-z0-9._-]+:registry)\s*=).*$/gmi, `$1${relay.url}`))
    await runNpm(['install'], directory, signal, relay.url)
  } finally { if (originalNpmrc) await fs.writeFile(npmrc, originalNpmrc); await relay.close() }
  const root = path.join(directory, 'node_modules', source.identity)
  const installed = parseConfig(await readText(path.join(root, 'package.json')), 'json')
  if (installed.version !== version || installed.name !== source.identity) throw new UpdateError('integrity-error')
  // Only the actual Windows esbuild prebuilt path has enough static evidence to skip its
  // installation convenience script. Unknown lifecycle/native requirements remain blocked.
  const lifecycleDetails: string[] = []
  for (const file of (await snapshotTree(path.join(directory, 'node_modules'))).entries) if (file.kind === 'file' && file.relative.endsWith('/package.json')) {
    const manifest = parseConfig(await readText(path.join(directory, 'node_modules', file.relative)), 'json')
    const scripts = record(manifest.scripts); const lifecycle = Object.keys(scripts).filter(name => ['preinstall', 'install', 'postinstall'].includes(name))
    if (manifest.gypfile || lifecycle.length && (manifest.name !== 'esbuild' || lifecycle.length !== 1 || scripts.postinstall !== 'node install.js')) throw new UpdateError('native-resolver-required', { diagnostic: `Lifecycle/native requirement not executed:${text(manifest.name) ?? 'unknown'}@${text(manifest.version) ?? 'unknown'}; ${manifest.gypfile ? 'gypfile' : lifecycle.join(',')}` })
    if (lifecycle.length) lifecycleDetails.push(await validateEsbuildPrebuilt(directory, path.dirname(path.join(directory, 'node_modules', file.relative)), manifest, relay.proofs))
  }
  // Resolve every lock URL back to its original same-origin public artifact before an activation can review it.
  const lockFile = path.join(directory, await exists(path.join(directory, 'npm-shrinkwrap.json')) ? 'npm-shrinkwrap.json' : 'package-lock.json')
  const lock = parseConfig(await readText(lockFile, 16 * 1024 * 1024), 'json')
  for (const [location, raw] of Object.entries(record(lock.packages))) {
    if (!location) continue
    const entry = record(raw); const name = text(entry.name) ?? location.split('node_modules/').pop() ?? ''; const exact = text(entry.version)
    if (!exact) throw new UpdateError('source-changed')
    const key = `${name}@${exact}`
    let origin = relay.origins.get(key)
    if (!origin) origin = String(record((await npmVersionMetadata(fetcher, name, exact, signal)).dist).tarball)
    entry.resolved = origin
  }
  await fs.writeFile(lockFile, JSON.stringify(lock, null, 2) + '\n')
  let bin: string | null = text(installed.bin)
  if (!bin) {
    const bins = record(installed.bin)
    const matching = Object.entries(bins).filter(([name, value]) => name === path.basename(target.command ?? '') || typeof value === 'string' && path.basename(value) === path.basename(target.asset ?? ''))
    bin = matching.length === 1 ? text(matching[0][1]) : Object.keys(bins).length === 1 ? text(Object.values(bins)[0]) : null
  }
  const script = bin ? path.resolve(root, bin) : null
  if (target.view.kind === 'mcp' && (!script || !within(root, script) || !(await exists(script)))) throw new UpdateError('native-resolver-required')
  return { path: directory, snapshot: await snapshotTree(directory), originalSnapshot, sourceDetails: [`selected:${source.identity}@${version}`, `artifact:${text(record(selected.dist).tarball)}`, `integrity:${text(record(selected.dist).integrity)}`, 'native-manager:npm; lifecycle/audit/fund:off', ...lifecycleDetails], ...(script ? { command: 'node', args: [script, ...(target.args ?? []).slice(target.asset ? 1 : (target.args ?? []).findIndex(arg => arg.includes(source.identity ?? '\0')) + 1)] } : {}), manifestFiles: target.manifestFiles?.map(file => path.join(directory, path.basename(file))) }
}

export async function prepareGitSkill(target: InternalUpdateTarget, revision: string, directory: string, fetcher: UpdateFetch, signal: AbortSignal, onCreated?: (ownership: CandidateOwnership) => Promise<void>, onSource?: (details: string[]) => Promise<void>): Promise<CandidateAsset> {
  const repository = target.repository?.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/)
  if (!repository || target.view.linked || !/^[a-f0-9]{40}$/.test(revision)) throw new UpdateError('external-update-required')
  const downloaded = await boundedFetch(fetcher, `https://codeload.github.com/${repository[1]}/${repository[2].replace(/\.git$/, '')}/tar.gz/${revision}`, { signal }, 32 * 1024 * 1024, 30000)
  if (!downloaded.response.ok) throw new UpdateError('offline')
  const members = await inspectTarGzip(downloaded.bytes)
  const details = [`archive-sha256:${hash(downloaded.bytes)}`, `archive-bytes:${downloaded.bytes.length}`, `source-subpath:${target.subpath ?? '.'}`, ...members.filter(member => member.name.includes('skill-creator') || member.name.endsWith('/SKILL.md')).slice(0, 48).map(member => `archive-member:${member.name}`)]
  await onSource?.(details)
  await extractTar(downloaded.bytes, directory, onCreated, members)
  const asset = target.subpath ? path.resolve(directory, target.subpath) : directory
  if (!within(directory, asset)) throw new UpdateError('path-rejected')
  if (!(await exists(path.join(asset, 'SKILL.md')))) throw new UpdateError('source-changed', { diagnostic: `Exact archive has no selected SKILL.md at ${target.subpath ?? '.'}` })
  await validateSkill(asset)
  return { path: asset, snapshot: await snapshotTree(asset), ownershipSnapshot: await snapshotTree(directory), sourceDetails: details }
}
function declaredMarkdown(content: string): string {
  let fence: { character: string; size: number } | null = null
  return content.split(/\r?\n/).map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) { if (marker && marker[1][0] === fence.character && marker[1].length >= fence.size && !marker[2].trim()) fence = null; return '' }
    if (marker) { fence = { character: marker[1][0], size: marker[1].length }; return '' }
    // Only matched inline backtick spans are examples. Unclosed spans remain ordinary text.
    return line.replace(/(`+)([\s\S]*?)\1(?!`)/g, '')
  }).join('\n')
}
export async function validateSkill(directory: string): Promise<UpdateCheck> {
  const snapshot = await snapshotTree(directory)
  const content = await readText(path.join(directory, 'SKILL.md'), 1024 * 1024)
  let metadata: Record<string, unknown>
  try { metadata = record(matter(content).data) } catch { throw new UpdateError('parse-error') }
  if (!text(metadata.name) || !text(metadata.description)) throw new UpdateError('parse-error')
  const executable = metadata.scriptPath !== undefined || metadata.runtime !== undefined || metadata.schemaVersion === '1.0'
  if (executable && !skillFrontmatterSchema.safeParse(metadata).success) throw new UpdateError('parse-error')
  for (const entry of snapshot.entries) if (entry.kind === 'link') {
    if (!entry.link || !within(directory, path.resolve(directory, path.dirname(entry.relative), entry.link))) throw new UpdateError('path-rejected')
  }
  const referenced = new Set<string>()
  const declarations = declaredMarkdown(matter(content).content)
  const references = [...declarations.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/g)].map(match => match[1])
  references.push(...[...declarations.matchAll(/^ {0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|([^\s]+))/gm)].map(match => match[1] ?? match[2]))
  const agentManifest = path.join(directory, 'agents/openai.yaml')
  let declaredAgentDependencies = false
  if (await exists(agentManifest)) {
    const { load } = await import('js-yaml')
    const agent = record(load(await readText(agentManifest, 1024 * 1024)))
    declaredAgentDependencies = Object.keys(record(agent.dependencies)).length > 0
    for (const key of ['icon_small', 'icon_large']) {
      const icon = record(agent.interface)[key]
      if (icon !== undefined) { if (typeof icon !== 'string' || !icon.trim() || /^(?:https?:|#|mailto:)/i.test(icon)) throw new UpdateError('path-rejected'); references.push(icon) }
    }
  }
  for (const rawReference of references) {
    const reference = rawReference.replace(/^<|>$/g, ''); if (/^(?:https?:|#|mailto:)/.test(reference)) continue
    const decoded = decodeURIComponent(reference.split('#')[0])
    if (decoded.includes(':') || [...decoded].some(char => char.charCodeAt(0) < 32)) throw new UpdateError('path-rejected')
    const file = path.resolve(directory, decoded)
    if (!within(directory, file)) throw new UpdateError('path-rejected')
    if (!(await exists(file))) throw new UpdateError('candidate-check-required', { diagnostic: `Declared skill asset missing:${decoded.slice(0, 1024)}` })
    referenced.add(decoded)
  }
  if (metadata.scriptPath) {
    const script = path.resolve(directory, String(metadata.scriptPath))
    if (!within(directory, script) || !(await exists(script))) throw new UpdateError('path-rejected')
  }
  const dependencies = record(metadata.dependencies ?? record(metadata.metadata).dependencies)
  const unresolved = executable || Object.keys(dependencies).length > 0 || declaredAgentDependencies
  return check(unresolved ? 'partial' : 'passed', unresolved ? 'native-resolver-required' : null,
    [`files:${snapshot.entries.filter(entry => entry.kind === 'file').length}`, `assets:${referenced.size}`, 'format:prompt-or-declared-executable', 'execution:not-performed'])
}
export async function runProjectChecks(target: InternalUpdateTarget, directory: string, checkIds: string[], signal: AbortSignal): Promise<UpdateCheck> {
  if (!checkIds.length) throw new UpdateError('candidate-check-required')
  if (signal.aborted) throw signal.reason instanceof UpdateError ? signal.reason : new UpdateError('cancelled')
  const manifest = parseConfig(await readText(path.join(directory, 'package.json')), 'json')
  for (const id of checkIds) {
    if (!target.scripts?.[id] || record(manifest.scripts)[id] !== target.scripts[id]) throw new UpdateError('revision-conflict')
    if (signal.aborted) throw signal.reason instanceof UpdateError ? signal.reason : new UpdateError('cancelled')
    const result = await execa('npm', ['run', id, '--ignore-scripts'], { cwd: directory, timeout: 120000, windowsHide: true, cancelSignal: signal, forceKillAfterDelay: 1000, maxBuffer: 2 * 1024 * 1024, extendEnv: false, env: candidateEnvironment(), reject: false })
    if (signal.aborted) throw signal.reason instanceof UpdateError ? signal.reason : new UpdateError('cancelled')
    if (result.timedOut) throw new UpdateError('timeout')
    if (result.isCanceled) throw new UpdateError('cancelled')
    if (result.exitCode !== 0) return check('failed', 'incompatible', [`npm run ${id}`, redactLogMessage(String(result.stderr)).slice(-2048)])
  }
  return check('passed', null, checkIds.map(id => `npm run ${id}:exit-0`))
}
