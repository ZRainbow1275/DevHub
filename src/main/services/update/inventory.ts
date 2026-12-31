import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as TOML from '@iarna/toml'
import { load as loadYaml } from 'js-yaml'
import matter from 'gray-matter'
import semver from 'semver'
import { XMLParser } from 'fast-xml-parser'
import type { EnvironmentUpdateTarget, UpdateSource, UpdateReason } from '@shared/schemas/environment-update'
import { check, exists, hash, publicUrl, readText, reasonOf, record, safeDisplay, strings, text, within, UpdateError } from './common'
import { parseConfig } from './configDocument'

export interface RegisteredUpdateProject { id: string; path: string; name: string }
export interface UpdateHostRoot { host: 'codex' | 'claude' | 'gemini'; path: string }
export interface InventoryOptions {
  homePath: string; userDataPath: string; projects: RegisteredUpdateProject[]; hostRoots?: UpdateHostRoot[]
}
export interface InternalUpdateTarget {
  view: EnvironmentUpdateTarget
  configFile?: string; format?: 'json' | 'toml'; locator?: string[]
  command?: string; args?: string[]; cwd?: string; helper?: boolean
  asset?: string; assetRoot?: string; project?: RegisteredUpdateProject; group?: string; scripts?: Record<string, string>
  manifestFiles?: string[]; repository?: string; ref?: string; subpath?: string
}
export interface UpdateInventory { targets: EnvironmentUpdateTarget[]; internal: Map<string, InternalUpdateTarget>; warnings: UpdateReason[] }
const UNKNOWN_SOURCE: UpdateSource = { kind: 'unknown', identity: null, origin: null, private: false, updateMode: 'external', reason: 'unknown-source' }
function versions(declared: string | null = null, locked: string | null = null, installed: string | null = null): EnvironmentUpdateTarget['versions'] {
  return { declared, locked, installed, upstream: null, wanted: null, checkedAt: null, status: 'unchecked', reason: null }
}
function makeTarget(input: Partial<EnvironmentUpdateTarget> & Pick<EnvironmentUpdateTarget, 'name' | 'kind' | 'host' | 'scope' | 'entryLocator'>): EnvironmentUpdateTarget {
  const id = hash(`${input.host}\0${input.scope}\0${input.configPath ?? input.assetPath}\0${input.entryLocator}`)
  return { id, revision: hash(id), configPath: null, assetPath: null, canonicalAssetId: null, linked: false,
    enabled: 'unknown', effective: 'unknown', availability: 'available', reason: null,
    transport: null, ecosystem: null, source: { ...UNKNOWN_SOURCE }, versions: versions(),
    discovery: check('passed', 'scope-unverified'), hostCheck: check('pending', 'host-check-pending'),
    activeSession: check('pending', 'active-session-reconnect-pending'), ...input }
}
async function assetIdentity(asset: string): Promise<{ canonical: string; linked: boolean; revision: string }> {
  const stat = await fs.lstat(asset)
  const canonical = await fs.realpath(asset)
  const target = await fs.stat(canonical)
  return { canonical, linked: stat.isSymbolicLink(), revision: hash(`${canonical}\0${target.dev}\0${target.ino}\0${target.size}\0${target.mtimeMs}`) }
}
const PACKAGE_SELECTOR = /^(@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9._-]+)(?:@(.+))?$/i
export function npmSelector(selector: string): { name: string; range: string } | null {
  const match = selector.match(PACKAGE_SELECTOR)
  if (!match || /[\s\\/:]/.test(match[2] ?? '')) return null
  return { name: match[1], range: match[2] ?? 'latest' }
}
async function registryFor(home: string, directory: string, name: string, env?: Record<string, unknown>): Promise<{ origin: string | null; private: boolean }> {
  const selectors = new Map<string, string>()
  const scopeKey = name.startsWith('@') ? `${name.split('/')[0]}:registry` : null
  // Merge each selector independently at ordinary user -> project precedence. A generic
  // registry override never erases a different scoped key, regardless of line order.
  for (const file of [...new Set([path.join(home, '.npmrc'), path.join(directory, '.npmrc')])]) {
    if (!(await exists(file))) continue
    for (const line of (await readText(file, 256 * 1024)).split(/\r?\n/)) {
      const match = line.match(/^\s*([^#;=]+?)\s*=\s*(.*?)\s*$/)
      if (match && (match[1] === 'registry' || match[1] === scopeKey)) selectors.set(match[1], match[2])
    }
  }
  const override = text(env?.NPM_CONFIG_REGISTRY) ?? text(env?.npm_config_registry)
  if (override !== null) selectors.set('registry', override)
  // Custom auth/config ownership is not read or guessed into the public registry.
  if (env && Object.keys(env).some(key => /^npm_config_(?:userconfig|globalconfig)$/i.test(key))) return { origin: null, private: true }
  const origin = publicUrl((scopeKey && selectors.get(scopeKey)) ?? selectors.get('registry') ?? 'https://registry.npmjs.org/')
  return { origin, private: origin !== 'https://registry.npmjs.org/' }
}
async function mcpSource(entry: Record<string, unknown>, options: InventoryOptions, directory: string, transport: EnvironmentUpdateTarget['transport']): Promise<{ source: UpdateSource; declared: string | null; installed?: string; asset?: string; assetRoot?: string }> {
  if (transport !== 'stdio') return { source: { kind: 'remote', identity: null, origin: publicUrl(text(entry.url) ?? text(entry.httpUrl)), private: true, updateMode: 'diagnostic', reason: 'external-update-required' }, declared: null }
  const command = text(entry.command) ?? ''
  const args = strings(entry.args)
  const basename = path.basename(command.replace(/\\/g, '/')).toLowerCase().replace(/\.cmd$|\.exe$/, '')
  if (basename === 'npx') {
    const selectorIndex = args.findIndex(arg => !arg.startsWith('-'))
    const selector = selectorIndex >= 0 ? npmSelector(args[selectorIndex]) : null
    if (selector && args.slice(0, selectorIndex).every(arg => arg === '-y' || arg === '--yes')) {
      const registry = await registryFor(options.homePath, directory, selector.name, record(entry.env))
      return { source: { kind: 'npm', identity: selector.name, origin: registry.origin, private: registry.private, updateMode: registry.private ? 'external' : 'managed', reason: registry.private ? 'private-source-unapproved' : null }, declared: safeDisplay(selector.range) }
    }
  }
  if (basename === 'uvx' || basename === 'pipx' || basename === 'uv') {
    const first = args.find(arg => !arg.startsWith('-') && !['run', 'tool'].includes(arg))
    const name = first?.split(/[=<>!~@]/)[0]
    const privateIndex = Object.keys(record(entry.env)).some(key => /(?:INDEX|UV_INDEX|PYPI)/.test(key)) || args.some(arg => /index|https?:|git\+/.test(arg))
    return { source: { kind: 'python', identity: name && /^[a-z0-9._-]+$/i.test(name) ? name : null, origin: privateIndex ? null : 'https://pypi.org/', private: privateIndex, updateMode: 'external', reason: 'native-resolver-required' }, declared: safeDisplay(first ?? null) }
  }
  let asset: string | undefined
  if (['node', 'python', 'python3'].includes(basename) && args[0] && !args[0].startsWith('-') && !/[${}]/.test(args[0])) asset = path.resolve(directory, args[0])
  else if (path.isAbsolute(command) && !/[${}]/.test(command)) asset = command
  if (basename === 'node' && asset) {
    const segments = asset.split(path.sep); const index = segments.lastIndexOf('node_modules')
    if (index >= 0) {
      const packageLength = segments[index + 1]?.startsWith('@') ? 2 : 1
      const packageRoot = segments.slice(0, index + packageLength + 1).join(path.sep)
      const installRoot = segments.slice(0, index).join(path.sep)
      const manifestFile = path.join(packageRoot, 'package.json'); const lockFile = path.join(installRoot, 'package-lock.json')
      if (await exists(manifestFile) && await exists(lockFile)) {
        const manifest = parseConfig(await readText(manifestFile, 1024 * 1024), 'json')
        const name = text(manifest.name); const version = text(manifest.version)
        const bins = typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(record(manifest.bin)).filter((value): value is string => typeof value === 'string')
        const lock = parseConfig(await readText(lockFile, 16 * 1024 * 1024), 'json')
        const installed = name ? record(record(lock.packages)[`node_modules/${name}`]) : {}
        const resolved = publicUrl(text(installed.resolved))
        if (name && npmSelector(name) && version && semver.valid(version) && within(packageRoot, asset) && bins.some(bin => path.resolve(packageRoot, bin) === asset) && installed.version === version && resolved) {
          const registry = await registryFor(options.homePath, installRoot, name, record(entry.env))
          const privateSource = registry.private || new URL(resolved).origin !== 'https://registry.npmjs.org'
          return { source: { kind: 'npm', identity: name, origin: privateSource ? new URL(resolved).origin + '/' : registry.origin, private: privateSource, updateMode: privateSource ? 'external' : 'managed', reason: privateSource ? 'private-source-unapproved' : null }, declared: version, installed: version, asset, assetRoot: installRoot }
        }
      }
    }
  }
  return { source: { kind: 'local', identity: null, origin: null, private: false, updateMode: 'external', reason: /^(?:cmd|powershell|pwsh|bash|sh)$/.test(basename) ? 'wrapper-unsupported' : 'unknown-source' }, declared: null, asset }
}
function transportFor(host: EnvironmentUpdateTarget['host'], entry: Record<string, unknown>): EnvironmentUpdateTarget['transport'] {
  if (entry.type === 'ws' || /^wss?:/.test(text(entry.url) ?? '')) return 'ws'
  if (entry.type === 'sse') return 'sse'
  if (entry.type === 'http' || entry.httpUrl || entry.url) return 'http'
  if (entry.command) return 'stdio'
  return host === 'gemini' ? 'unknown' : 'unknown'
}

export async function discoverInventory(options: InventoryOptions): Promise<UpdateInventory> {
  const internal = new Map<string, InternalUpdateTarget>()
  const warnings: UpdateReason[] = []
  const add = (target: InternalUpdateTarget): void => {
    if (internal.size >= 10000) throw new UpdateError('limit-exceeded')
    internal.set(target.view.id, target)
  }
  const projects = new Map(options.projects.slice(0, 128).map(project => [path.resolve(project.path).toLowerCase(), project]))
  const configurations: { host: 'codex' | 'claude' | 'gemini'; file: string; scope: EnvironmentUpdateTarget['scope']; project?: RegisteredUpdateProject; locator: string[] }[] = [
    { host: 'codex', file: path.join(options.homePath, '.codex/config.toml'), scope: 'user', locator: ['mcp_servers'] },
    { host: 'claude', file: path.join(options.homePath, '.claude.json'), scope: 'user', locator: ['mcpServers'] },
    { host: 'gemini', file: path.join(options.homePath, '.gemini/settings.json'), scope: 'user', locator: ['mcpServers'] }
  ]
  if (process.platform === 'win32' && options.homePath === process.env.USERPROFILE) configurations.push({ host: 'gemini', file: path.join(process.env.ProgramData ?? 'C:/ProgramData', 'gemini-cli/settings.json'), scope: 'managed', locator: ['mcpServers'] })
  for (const root of options.hostRoots ?? []) configurations.push({ host: root.host, file: path.join(root.path, root.host === 'codex' ? 'config.toml' : 'settings.json'), scope: 'profile', locator: [root.host === 'codex' ? 'mcp_servers' : 'mcpServers'] })
  const seenConfigs = new Set<string>()
  async function scanConfiguration(config: typeof configurations[number]): Promise<void> {
    const key = `${config.file.toLowerCase()}\0${JSON.stringify(config.locator)}`
    if (seenConfigs.has(key)) return
    seenConfigs.add(key)
    const format = config.file.toLowerCase().endsWith('.toml') ? 'toml' : 'json'
    try {
      if (!(await exists(config.file))) return
      const content = await readText(config.file)
      const document = parseConfig(content, format)
      if (config.host === 'claude' && config.scope === 'user') {
        for (const directory of Object.keys(record(document.projects)).slice(0, 128)) {
          const project = projects.get(path.resolve(directory).toLowerCase()) ?? { id: hash(directory), path: directory, name: path.basename(directory) }
          projects.set(path.resolve(directory).toLowerCase(), project)
          configurations.push({ host: 'claude', file: config.file, scope: 'project', project, locator: ['projects', directory, 'mcpServers'] })
        }
      }
      let parent = document
      for (const part of config.locator) parent = record(parent[part])
      for (const [name, value] of Object.entries(parent).slice(0, 256)) {
        const entry = record(value)
        const transport = transportFor(config.host, entry)
        const base = config.project?.path ?? path.dirname(config.file)
        const cwd = text(entry.cwd) && !/[${}]/.test(String(entry.cwd)) ? path.resolve(base, String(entry.cwd)) : base
        const source = await mcpSource(entry, options, cwd, transport)
        const helper = entry.http_headers_helper !== undefined || entry.headersHelper !== undefined || entry.experimental_environment === 'remote' || entry.oauth !== undefined || entry.googleAuthConfig !== undefined || /\$\{|\$[A-Za-z_]/.test([text(entry.command) ?? '', text(entry.cwd) ?? '', ...strings(entry.args)].join('\n'))
        const locator = [...config.locator, name]
        const row = makeTarget({ name: safeDisplay(name) ?? 'MCP', kind: 'mcp', host: config.host, scope: config.scope,
          configPath: config.file, entryLocator: JSON.stringify(locator), transport, source: source.source,
          enabled: entry.enabled === false || entry.disabled === true || strings(document.disabledMcpServers).includes(name) || config.project && strings(record(record(document.projects)[config.project.path]).disabledMcpServers).includes(name) || config.host === 'gemini' && strings(record(document.mcp).excluded).includes(name) ? 'disabled' : 'enabled', versions: versions(source.declared, source.installed ?? null, source.installed ?? null),
          assetPath: source.asset ?? null, revision: hash(`${content}\0${JSON.stringify(locator)}\0${JSON.stringify(source.source)}`),
          reason: helper ? 'wrapper-unsupported' : transport === 'unknown' || transport === 'ws' ? 'unsupported-transport' : null })
        if (config.scope === 'plugin') row.source = { ...row.source, updateMode: 'external', reason: 'external-update-required' }
        if (row.enabled === 'disabled') row.discovery = check('passed', 'disabled')
        if (source.asset) {
          try { const identity = await assetIdentity(source.asset); row.canonicalAssetId = hash(identity.canonical); row.linked = identity.linked; row.revision = hash(row.revision + identity.revision) }
          catch (error) { row.availability = 'missing'; row.reason = reasonOf(error); row.discovery = check('failed', row.reason) }
        }
        add({ view: row, configFile: config.file, format, locator, command: text(entry.command) ?? undefined, args: strings(entry.args), cwd, helper, asset: source.asset, assetRoot: source.assetRoot, project: config.project })
      }
    } catch (error) {
      const reason = reasonOf(error)
      add({ view: makeTarget({ name: `${config.host} configuration`, kind: 'config', host: config.host, scope: config.scope, configPath: config.file, entryLocator: JSON.stringify(config.locator), availability: 'unavailable', reason, discovery: check('failed', reason) }) })
    }
  }
  // Claude's explicitly recorded project roots are known scope inputs, not permission for a whole-disk scan.
  for (let index = 0; index < configurations.length; index++) await scanConfiguration(configurations[index])
  for (const project of projects.values()) {
    for (const [host, file, locator] of [
      ['codex', '.codex/config.toml', 'mcp_servers'], ['claude', '.mcp.json', 'mcpServers'], ['gemini', '.gemini/settings.json', 'mcpServers']
    ] as const) await scanConfiguration({ host, file: path.join(project.path, file), scope: 'project', project, locator: [locator] })
  }

  const skillRoots: { host: EnvironmentUpdateTarget['host']; root: string; scope: EnvironmentUpdateTarget['scope']; project?: RegisteredUpdateProject }[] = [
    { host: 'codex', root: path.join(options.homePath, '.agents/skills'), scope: 'user' },
    { host: 'codex', root: path.join(options.homePath, '.codex/skills'), scope: 'legacy' },
    { host: 'claude', root: path.join(options.homePath, '.claude/skills'), scope: 'user' },
    { host: 'gemini', root: path.join(options.homePath, '.gemini/skills'), scope: 'user' },
    { host: 'gemini', root: path.join(options.homePath, '.agents/skills'), scope: 'user' },
    { host: 'devhub', root: path.join(options.userDataPath, 'skills'), scope: 'user' },
    { host: 'devhub', root: path.join(options.userDataPath, 'r8-skills'), scope: 'user' }
  ]
  for (const project of projects.values()) for (const [host, directory] of [['codex', '.agents/skills'], ['claude', '.claude/skills'], ['gemini', '.gemini/skills'], ['gemini', '.agents/skills']] as const) skillRoots.push({ host, root: path.join(project.path, directory), scope: 'project', project })
  for (const configured of options.hostRoots ?? []) skillRoots.push({ host: configured.host, root: path.join(configured.path, 'skills'), scope: 'profile' })
  async function scanSkillRoot(root: typeof skillRoots[number], depth = 0): Promise<void> {
    if (depth > 1 || !(await exists(root.root))) return
    try {
      for (const name of (await fs.readdir(root.root)).sort().slice(0, 512)) {
        const directory = path.join(root.root, name)
        if (name === '.system') { await scanSkillRoot({ ...root, root: directory }, depth + 1); continue }
        const asset = path.join(directory, 'SKILL.md')
        try {
          if (!(await exists(asset))) continue
          const content = await readText(asset, 1024 * 1024)
          const metadata = record(matter(content).data)
          const identity = await assetIdentity(directory)
          const rawSource = text(metadata.repository) ?? text(metadata.source) ?? text(record(metadata.metadata).source)
          const repository = publicUrl(rawSource)
          const privateSource = metadata.private === true || record(metadata.metadata).private === true
          const source: UpdateSource = repository && /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(repository)
            ? { kind: 'git', identity: repository.replace(/\.git\/?$/, ''), origin: 'https://github.com/', private: privateSource, updateMode: identity.linked || privateSource ? 'external' : 'managed', reason: privateSource ? 'private-source-unapproved' : identity.linked ? 'linked-asset' : null }
            : { ...UNKNOWN_SOURCE, kind: 'local' }
          const row = makeTarget({ name: safeDisplay(metadata.name) ?? name, kind: 'skill', host: root.host, scope: root.scope,
            entryLocator: directory, assetPath: directory, canonicalAssetId: hash(identity.canonical), linked: identity.linked,
            source: root.scope === 'plugin' ? { ...source, updateMode: 'external', reason: 'external-update-required' } : source, enabled: 'unknown', revision: hash(content + identity.revision), versions: versions(text(metadata.version), null, text(metadata.version)) })
          add({ view: row, asset: directory, project: root.project, repository: source.identity ?? undefined, ref: safeDisplay(metadata.ref) ?? 'HEAD', subpath: safeDisplay(metadata.subpath) ?? undefined })
        } catch (error) {
          const reason = reasonOf(error)
          add({ view: makeTarget({ name, kind: 'skill', host: root.host, scope: root.scope, entryLocator: directory, assetPath: directory, availability: 'unavailable', reason, discovery: check('failed', reason) }), asset: directory })
        }
      }
    } catch (error) { warnings.push(reasonOf(error)) }
  }
  for (const root of skillRoots) await scanSkillRoot(root)
  for (const config of configurations.filter(config => config.host === 'codex')) {
    if (!(await exists(config.file))) continue
    try {
      const disabled = record(parseConfig(await readText(config.file), 'toml').skills).config
      for (const entry of Array.isArray(disabled) ? disabled : []) {
        const selection = record(entry); const configuredPath = text(selection.path)
        if (selection.enabled !== false || !configuredPath) continue
        const asset = path.resolve(config.project?.path ?? path.dirname(config.file), configuredPath)
        const found = [...internal.values()].filter(target => target.view.host === 'codex' && target.view.kind === 'skill' && target.asset === asset)
        for (const target of found) { target.view.enabled = 'disabled'; target.view.discovery = check('passed', 'disabled'); target.view.reason = 'disabled'; target.view.revision = hash(target.view.revision + configuredPath + ':disabled') }
        if (!found.length) add({ view: makeTarget({ name: path.basename(asset), kind: 'skill', host: 'codex', scope: config.scope, configPath: config.file, entryLocator: `skills.config:${asset}`, assetPath: asset, availability: await exists(asset) ? 'available' : 'missing', enabled: 'disabled', reason: await exists(asset) ? 'disabled' : 'missing' }), asset })
      }
    } catch (error) { warnings.push(reasonOf(error)) }
  }

  // Host-managed bundles and legacy prompts remain inventory rows even when install paths are stale.
  const pluginRecords: { host: 'claude' | 'codex'; file: string }[] = [
    { host: 'claude', file: path.join(options.homePath, '.claude/plugins/installed_plugins.json') },
    { host: 'codex', file: path.join(options.homePath, '.codex/plugins/installed_plugins.json') }
  ]
  for (const config of pluginRecords) {
    if (!(await exists(config.file))) continue
    try {
      const content = await readText(config.file)
      const document = parseConfig(content, 'json')
      for (const [name, installs] of Object.entries(record(document.plugins)).slice(0, 256)) for (const entry of (Array.isArray(installs) ? installs : [installs]).slice(0, 32)) {
        const plugin = record(entry)
        const asset = text(plugin.installPath)
        const available = asset ? await exists(asset) : false
        add({ view: makeTarget({ name: safeDisplay(name) ?? 'plugin', kind: 'plugin', host: config.host, scope: 'plugin', configPath: config.file, entryLocator: `${name}:${text(plugin.scope) ?? 'unknown'}:${asset ?? 'missing'}`, assetPath: asset,
          availability: available ? 'available' : 'missing', reason: available ? 'external-update-required' : 'missing', revision: hash(content + String(asset)), source: { kind: 'plugin', identity: null, origin: null, private: false, updateMode: 'external', reason: 'external-update-required' }, versions: versions(null, text(plugin.gitCommitSha), text(plugin.version)) }), asset: asset ?? undefined })
        if (available && asset) {
          await scanConfiguration({ host: config.host, file: path.join(asset, '.mcp.json'), scope: 'plugin', locator: ['mcpServers'] })
          await scanSkillRoot({ host: config.host, root: path.join(asset, 'skills'), scope: 'plugin' })
        }
      }
    } catch (error) { warnings.push(reasonOf(error)) }
  }
  // A cache is not proof of active installation. Retain its standard manifest/assets as
  // external-owner inventory even when the host's installed_plugins record is absent.
  for (const host of ['codex', 'claude'] as const) {
    const cache = path.join(options.homePath, `.${host}/plugins/cache`); let bundles = 0
    const directories = async (directory: string): Promise<string[]> => {
      if (!(await exists(directory))) return []
      const entries = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name).sort()
      if (entries.length > 64) warnings.push('limit-exceeded')
      return entries.slice(0, 64)
    }
    try {
      cacheBundles: for (const marketplace of await directories(cache)) for (const plugin of await directories(path.join(cache, marketplace))) for (const version of await directories(path.join(cache, marketplace, plugin))) {
        if (++bundles > 256) { warnings.push('limit-exceeded'); break cacheBundles }
        const asset = path.join(cache, marketplace, plugin, version)
        const candidates = [path.join(asset, `.${host}-plugin/plugin.json`), path.join(asset, 'plugin.json')]
        const file = (await Promise.all(candidates.map(async file => await exists(file) ? file : null))).find((file): file is string => file !== null)
        try {
          const content = file ? await readText(file) : ''; const manifest = file ? parseConfig(content, 'json') : {}; const physical = await assetIdentity(asset)
          add({ view: makeTarget({ name: safeDisplay(manifest.name) ?? plugin, kind: 'plugin', host, scope: 'plugin', entryLocator: `cache:${asset}`, configPath: file ?? null, assetPath: asset, canonicalAssetId: hash(physical.canonical), linked: physical.linked, revision: hash(content + physical.revision),
            reason: 'external-update-required', discovery: check('passed', 'scope-unverified', ['cached asset only; active host installation unverified; hooks not executed']), source: { kind: 'plugin', identity: null, origin: null, private: false, updateMode: 'external', reason: 'external-update-required' }, versions: versions(null, null, safeDisplay(manifest.version) ?? version) }), asset })
          await scanConfiguration({ host, file: path.join(asset, '.mcp.json'), scope: 'plugin', locator: ['mcpServers'] })
          await scanSkillRoot({ host, root: path.join(asset, 'skills'), scope: 'plugin' })
        } catch (error) {
          const reason = reasonOf(error)
          add({ view: makeTarget({ name: plugin, kind: 'plugin', host, scope: 'plugin', entryLocator: `cache:${asset}`, assetPath: asset, availability: 'unavailable', reason, discovery: check('failed', reason) }), asset })
        }
      }
    } catch (error) { warnings.push(reasonOf(error)) }
  }
  const extensionRoot = path.join(options.homePath, '.gemini/extensions')
  if (await exists(extensionRoot)) for (const name of (await fs.readdir(extensionRoot)).slice(0, 256)) {
    const asset = path.join(extensionRoot, name)
    const manifest = path.join(asset, 'gemini-extension.json')
    if (!(await exists(manifest))) continue
    try {
      const content = await readText(manifest)
      const metadata = parseConfig(content, 'json')
      add({ view: makeTarget({ name: safeDisplay(metadata.name) ?? name, kind: 'plugin', host: 'gemini', scope: 'plugin', entryLocator: asset, assetPath: asset, revision: hash(content), source: { kind: 'plugin', identity: null, origin: null, private: false, updateMode: 'external', reason: 'external-update-required' }, versions: versions(null, null, text(metadata.version)) }), asset })
      await scanConfiguration({ host: 'gemini', file: manifest, scope: 'plugin', locator: ['mcpServers'] })
      await scanSkillRoot({ host: 'gemini', root: path.join(asset, 'skills'), scope: 'plugin' })
    } catch (error) { warnings.push(reasonOf(error)) }
  }
  for (const root of [options.homePath, ...[...projects.values()].map(project => project.path)]) {
    const directory = path.join(root, '.claude/commands')
    if (!(await exists(directory))) continue
    for (const name of (await fs.readdir(directory)).filter(name => name.endsWith('.md')).slice(0, 256)) add({ view: makeTarget({ name, kind: 'prompt', host: 'claude', scope: root === options.homePath ? 'legacy' : 'project', entryLocator: path.join(directory, name), assetPath: path.join(directory, name), source: { ...UNKNOWN_SOURCE, kind: 'local' } }) })
  }

  for (const project of options.projects.slice(0, 128)) await scanProject(project, options, add, warnings)
  // Only evidence-backed same-project precedence is marked effective. User/global/profile rows
  // cannot be declared inactive without a fresh CLI host context, so keep them scope-unverified.
  const perProject = new Map<string, InternalUpdateTarget[]>()
  for (const target of internal.values()) if (target.project && target.view.kind === 'mcp') {
    const key = `${target.view.host}\0${path.resolve(target.project.path).toLowerCase()}\0${target.view.name}`
    const entries = perProject.get(key) ?? []; entries.push(target); perProject.set(key, entries)
  }
  for (const entries of perProject.values()) {
    const ordered = entries.slice().sort((left, right) => Number(left.configFile?.endsWith('.claude.json')) - Number(right.configFile?.endsWith('.claude.json')))
    // Claude local-scope .claude.json overrides project .mcp.json as a whole object.
    const chosen = ordered[ordered.length - 1]
    chosen.view.effective = 'possible'
    if (ordered.length > 1 && chosen.view.host === 'claude' && chosen.configFile?.endsWith('.claude.json')) for (const shadowed of ordered.slice(0, -1)) { shadowed.view.effective = 'shadowed'; shadowed.view.reason = 'shadowed'; shadowed.view.discovery = check('passed', 'shadowed') }
  }
  // Same-name rows are never merged: physical duplicates retain every host/scope and enablement flag.
  return { targets: [...internal.values()].map(value => value.view), internal, warnings: [...new Set(warnings)].slice(0, 64) }
}

async function scanProject(project: RegisteredUpdateProject, options: InventoryOptions, add: (target: InternalUpdateTarget) => void, warnings: UpdateReason[]): Promise<void> {
  if (!(await exists(project.path))) {
    add({ view: makeTarget({ name: project.name, kind: 'project', host: 'project', scope: 'project', entryLocator: project.id, assetPath: project.path, availability: 'missing', reason: 'missing', discovery: check('failed', 'missing') }), project }); return
  }
  const manifests = ['package.json', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Directory.Packages.props']
  const extra = (await fs.readdir(project.path)).filter(name => name.endsWith('.csproj')).slice(0, 16)
  for (const manifestName of [...manifests, ...extra]) {
    const file = path.join(project.path, manifestName)
    if (!(await exists(file))) continue
    try {
      const content = await readText(file)
      if (manifestName === 'package.json') {
        const manifest = parseConfig(content, 'json')
        const lockNames = ['npm-shrinkwrap.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
        const locks: { name: string; content: string }[] = []
        for (const name of lockNames) if (await exists(path.join(project.path, name))) locks.push({ name, content: name === 'bun.lockb' ? '' : await readText(path.join(project.path, name), 16 * 1024 * 1024) })
        const scripts = Object.fromEntries(Object.entries(record(manifest.scripts)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) for (const [name, rawRange] of Object.entries(record(manifest[group]))) {
          const range = text(rawRange)
          const selector = range ? npmSelector(`${name}@${range}`) : null
          const registry = await registryFor(options.homePath, project.path, name)
          let source: UpdateSource = selector && (semver.validRange(selector.range) || ['latest', 'next', 'beta'].includes(selector.range))
            ? { kind: 'npm', identity: name, origin: registry.origin, private: registry.private, updateMode: 'managed', reason: registry.private ? 'private-source-unapproved' : null }
            : { kind: /^git|github:/.test(range ?? '') ? 'git' : /^https?:/.test(range ?? '') ? 'release' : 'local', identity: null, origin: null, private: false, updateMode: 'external', reason: 'external-update-required' }
          if (registry.private) source = { ...source, updateMode: 'external' }
          let locked: string | null = null
          let lockReason: UpdateReason | null = null
          if (locks.length !== 1) lockReason = 'native-resolver-required'
          else if (locks[0].name.endsWith('.json')) {
            const lock = parseConfig(locks[0].content, 'json')
            if (lock.lockfileVersion === 2 || lock.lockfileVersion === 3) {
              const entry = record(record(lock.packages)[`node_modules/${name}`]); locked = text(entry.version)
              const rawResolved = text(entry.resolved)
              const origin = publicUrl(rawResolved)
              if (rawResolved && (!origin || new URL(origin).origin !== 'https://registry.npmjs.org')) source = { ...source, origin: origin ? new URL(origin).origin + '/' : null, private: true, updateMode: 'external', reason: 'private-source-unapproved' }
            } else lockReason = 'native-resolver-required'
          } else if (locks[0].name === 'pnpm-lock.yaml') {
            const lock = record(loadYaml(locks[0].content))
            if (/^[69](?:\.|$)/.test(String(lock.lockfileVersion))) {
              const importer = record(record(lock.importers)['.'])
              locked = text(record(record(importer[group])[name]).version) ?? text(record(lock[group])[name])
              if (locked) locked = locked.replace(/\(.*$/, '')
            }
            lockReason = 'native-resolver-required'
          } else lockReason = 'native-resolver-required'
          let installed: string | null = null
          const installedFile = path.join(project.path, 'node_modules', name, 'package.json')
          if (await exists(installedFile)) { const observed = parseConfig(await readText(installedFile, 1024 * 1024), 'json'); if (observed.name === name) installed = text(observed.version) }
          add({ view: makeTarget({ name, kind: 'library', host: 'project', scope: 'project', configPath: file, entryLocator: `${group}.${name}`, ecosystem: 'npm', assetPath: installedFile, source,
            revision: hash(content + locks.map(lock => lock.content).join('') + String(installed) + JSON.stringify(source)), versions: versions(safeDisplay(range), locked, installed), reason: lockReason, discovery: lockReason ? check('partial', lockReason) : check('passed') }), project, configFile: file, format: 'json', locator: [group, name], group, scripts, manifestFiles: [file, ...locks.map(lock => path.join(project.path, lock.name)), ...(await exists(path.join(project.path, 'pnpm-workspace.yaml')) ? [path.join(project.path, 'pnpm-workspace.yaml')] : [])] })
        }
      } else {
        const ecosystem = manifestName === 'Cargo.toml' ? 'cargo' : manifestName === 'go.mod' ? 'go' : /pyproject|requirements/.test(manifestName) ? 'python' : manifestName === 'pom.xml' ? 'maven' : /gradle/.test(manifestName) ? 'gradle' : 'dotnet'
        const entries: { name: string; declared: string | null; locked?: string | null }[] = []
        if (manifestName === 'Cargo.toml' || manifestName === 'pyproject.toml') {
          const document = record(TOML.parse(content))
          const groups = ecosystem === 'cargo' ? ['dependencies', 'dev-dependencies', 'build-dependencies'] : []
          for (const group of groups) for (const [name, value] of Object.entries(record(document[group]))) entries.push({ name, declared: text(value) ?? text(record(value).version) })
          if (ecosystem === 'python') {
            const pyproject = record(document.project)
            for (const value of [...strings(pyproject.dependencies), ...Object.values(record(pyproject['optional-dependencies'])).flatMap(strings)]) entries.push({ name: value.split(/[\s[<>=!~;]/)[0], declared: safeDisplay(value) })
            for (const [name, value] of Object.entries(record(record(record(document.tool).poetry).dependencies))) if (name !== 'python') entries.push({ name, declared: text(value) ?? text(record(value).version) })
          }
          const lockFile = path.join(project.path, ecosystem === 'cargo' ? 'Cargo.lock' : 'uv.lock')
          if (await exists(lockFile)) {
            const lock = record(TOML.parse(await readText(lockFile, 16 * 1024 * 1024)))
            for (const entry of entries) { const found = (Array.isArray(lock.package) ? lock.package : []).filter(value => record(value).name === entry.name); if (found.length === 1) entry.locked = text(record(found[0]).version) }
          }
        } else if (manifestName === 'requirements.txt') {
          for (const line of content.split(/\r?\n/)) if (/^[A-Za-z0-9_.-]+/.test(line)) entries.push({ name: line.split(/[\s[<>=!~;]/)[0], declared: safeDisplay(line) })
        } else if (manifestName === 'go.mod') {
          for (const match of content.matchAll(/^\s*([\w.-]+\/[\w./-]+)\s+(v[\w.+-]+)(?:\s|$)/gm)) entries.push({ name: match[1], declared: match[2] })
        } else if (ecosystem === 'maven' || ecosystem === 'dotnet') {
          const document = record(new XMLParser({ ignoreAttributes: false }).parse(content))
          if (ecosystem === 'maven') {
            const dependencies = record(record(document.project).dependencies).dependency
            for (const value of Array.isArray(dependencies) ? dependencies : dependencies ? [dependencies] : []) { const entry = record(value); entries.push({ name: `${text(entry.groupId) ?? '?'}:${text(entry.artifactId) ?? '?'}`, declared: text(entry.version) }) }
          } else {
            const groups = record(document.Project).ItemGroup
            for (const value of Array.isArray(groups) ? groups : groups ? [groups] : []) {
              const references = record(value).PackageReference ?? record(value).PackageVersion
              for (const ref of Array.isArray(references) ? references : references ? [references] : []) { const entry = record(ref); entries.push({ name: text(entry['@_Include']) ?? '?', declared: text(entry['@_Version']) ?? text(entry.Version) }) }
            }
          }
        } else for (const match of content.matchAll(/(?:implementation|api|testImplementation|compileOnly|runtimeOnly)\s*\(?\s*['"]([^'"\r\n]+)['"]/g)) entries.push({ name: match[1].split(':').slice(0, 2).join(':'), declared: match[1].split(':')[2] ?? null })
        if (!entries.length) entries.push({ name: manifestName, declared: null })
        for (const entry of entries) add({ view: makeTarget({ name: entry.name, kind: 'library', host: 'project', scope: 'project', configPath: file, entryLocator: `${manifestName}:${entry.name}`, ecosystem,
          revision: hash(content), versions: versions(entry.declared, entry.locked ?? null), reason: 'native-resolver-required', discovery: check('partial', 'native-resolver-required'), source: { kind: ecosystem === 'python' ? 'python' : 'other', identity: entry.name, origin: null, private: false, updateMode: 'external', reason: 'native-resolver-required' } }), project, configFile: file, manifestFiles: [file] })
      }
    } catch (error) {
      const reason = reasonOf(error); warnings.push(reason)
      add({ view: makeTarget({ name: manifestName, kind: 'project', host: 'project', scope: 'project', configPath: file, entryLocator: manifestName, availability: 'unavailable', reason, discovery: check('failed', reason) }), project })
    }
  }
}
