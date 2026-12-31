import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { transferableAbortController } from 'node:util'
import { EnvironmentUpdateService } from './EnvironmentUpdateService'
import { discoverInventory } from './inventory'
import { jsonWithoutComments, patchMcpConfig, parseConfig } from './configDocument'
import { environmentUpdatePreferencesSchema } from '@shared/schemas/environment-update'

const roots: string[] = []
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
async function fixture(): Promise<string> { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-update-')); roots.push(root); return root }
async function write(root: string, file: string, content: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), content) }

describe('Phase36 environment update ownership and privacy', () => {
  it('keeps an unfinished preference write across a resident handoff and fences subsequent update starts', async () => {
    const root = await fixture()
    let finishWrite: () => void = () => { throw new Error('write was not started') }
    const pendingWrite = new Promise<void>(resolve => { finishWrite = resolve })
    const save = vi.fn(() => pendingWrite)
    const fetch = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [],
      getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: save, fetch })
    try {
      const writing = service.setAutomatic({ enabled: false, confirmMetadataOnly: false })
      expect(service.getOwnedWork()).toEqual([])
      expect(service.holdDrainedUpdates()).toBeNull()
      await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
      expect(service.holdDrainedUpdates()).toBeNull()
      finishWrite()
      await writing

      const release = service.holdDrainedUpdates()
      if (!release) throw new Error('drained update owner must grant a lease')
      try {
        await expect(service.check({ consentMetadataOnly: true })).rejects.toThrow('busy')
        await expect(service.setAutomatic({ enabled: false, confirmMetadataOnly: false })).rejects.toThrow('busy')
        await expect(service.prepare({ planId: 'a2182f0e-7cd0-40cb-bbf0-82fcf30dad39', allowDownload: true })).rejects.toThrow('busy')
        expect(save).toHaveBeenCalledOnce()
        expect(fetch).not.toHaveBeenCalled()
      } finally { release() }
      await expect(service.inventory()).resolves.toMatchObject({ metadataRunning: false })
    } finally { finishWrite(); await service.dispose() }
  })

  it('discovers disabled overrides, linked prompt skills, all version layers and missing projects without executing hosts', async () => {
    const root = await fixture()
    await write(root, '.codex/config.toml', '[mcp_servers.foo]\ncommand="npx"\nargs=["-y","example-mcp@1.0.0"]\nenabled=false\n[mcp_servers.foo.env]\nSECRET="secret-fixture"\n')
    await write(root, '.gemini/settings.json', '{//url strings are not comments\n"mcpServers":{"remote":{"url":"https://example.test/mcp","type":"http","headers":{"Authorization":"fixture-secret"}}}}')
    await write(root, '.agents/skills/prompt/SKILL.md', '---\nname: prompt\ndescription: A text skill\n---\nUse [asset](assets/a.txt).')
    await write(root, '.agents/skills/prompt/assets/a.txt', 'asset')
    await fs.mkdir(path.join(root, '.claude/skills'), { recursive: true })
    await fs.symlink(path.join(root, '.agents/skills/prompt'), path.join(root, '.claude/skills/linked'), 'junction')
    await write(root, 'project/package.json', JSON.stringify({ dependencies: { alpha: '^1.0.0' }, peerDependencies: { beta: '^2.0.0' } }))
    await write(root, 'project/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/alpha': { version: '1.2.0', resolved: 'https://registry.npmjs.org/alpha/-/alpha-1.2.0.tgz' } } }))
    await write(root, 'project/node_modules/alpha/package.json', '{"name":"alpha","version":"1.1.0"}')
    await write(root, 'project/Cargo.toml', '[dependencies]\nserde="1.0"\n')
    const result = await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [{ id: 'p', path: path.join(root, 'project'), name: 'project' }, { id: 'missing', path: path.join(root, 'absent'), name: 'absent' }] })
    expect(result.targets.find(row => row.name === 'foo')).toMatchObject({ enabled: 'disabled', transport: 'stdio' })
    expect(result.targets.find(row => row.name === 'remote')).toMatchObject({ transport: 'http', source: { updateMode: 'diagnostic' } })
    expect(result.targets.find(row => row.name === 'alpha')).toMatchObject({ versions: { declared: '^1.0.0', locked: '1.2.0', installed: '1.1.0' } })
    expect(result.targets.some(row => row.name === 'beta')).toBe(true)
    expect(result.targets.some(row => row.ecosystem === 'cargo')).toBe(true)
    expect(result.targets.find(row => row.kind === 'project' && row.name === 'absent')).toMatchObject({ availability: 'missing' })
    expect(result.targets.filter(row => row.kind === 'skill').some(row => row.linked)).toBe(true)
    expect(JSON.stringify(result.targets)).not.toMatch(/fixture-secret|secret-fixture/)
  })

  it('defaults to zero metadata requests; one-time consent persists before scheduler; off aborts a single shared query', async () => {
    const root = await fixture()
    await write(root, '.codex/config.toml', '[mcp_servers.foo]\ncommand="npx"\nargs=["-y","example-mcp@1.0.0"]\n')
    let prefs = environmentUpdatePreferencesSchema.parse({})
    const persisted = vi.fn((next: typeof prefs) => { prefs = next })
    const request = vi.fn(async (_url: string, options?: RequestInit) => {
      await new Promise<void>((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true }))
      return new Response('{}')
    })
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => prefs, savePreferences: persisted, fetch: request })
    service.start()
    await service.inventory()
    expect(request).not.toHaveBeenCalled()
    await expect(service.setAutomatic({ enabled: true, confirmMetadataOnly: false })).rejects.toThrow('metadata-consent-required')
    expect(persisted).not.toHaveBeenCalled()
    await service.setAutomatic({ enabled: true, confirmMetadataOnly: true })
    const first = service.check({ consentMetadataOnly: true })
    const second = service.check({ consentMetadataOnly: true })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(service.holdDrainedUpdates()).toBeNull()
    await service.setAutomatic({ enabled: false, confirmMetadataOnly: false })
    await Promise.all([first, second])
    expect(prefs).toMatchObject({ automatic: false, consentedAt: expect.any(Number) })
    expect(service.getOwnedWork()).toEqual([])
    expect((await service.inventory()).targets.find(row => row.name === 'foo')?.versions.reason).toBe('cancelled')
    await service.dispose()
  })

  it('does not start network when opt-in persistence fails', async () => {
    const root = await fixture(); const request = vi.fn()
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => { throw new Error('locked') }, fetch: request })
    await expect(service.setAutomatic({ enabled: true, confirmMetadataOnly: true })).rejects.toThrow('locked')
    expect(request).not.toHaveBeenCalled(); await service.dispose()
  })
  it('limits manual metadata to selected inventory IDs, rejects unknown scope and never treats an empty scope as all', async () => {
    const root = await fixture()
    await write(root, '.codex/config.toml', '[mcp_servers.selected]\ncommand="npx"\nargs=["selected-package@1.0.0"]\n[mcp_servers.unselected]\ncommand="npx"\nargs=["unselected-package@1.0.0"]\n')
    const request = vi.fn(async (_url: string) => new Response(JSON.stringify({ 'dist-tags': { latest: '2.0.0' }, versions: { '1.0.0': {}, '2.0.0': {}, '3.0.0-beta.1': {} } })))
    let prefs = environmentUpdatePreferencesSchema.parse({})
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const target = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!target) throw new Error('missing selected fixture')
      await service.check({ consentMetadataOnly: true, targetIds: [] }); expect(request).not.toHaveBeenCalled()
      await expect(service.check({ consentMetadataOnly: true, targetIds: ['unknown-id'] })).rejects.toThrow('revision-conflict'); expect(request).not.toHaveBeenCalled()
      const checked = await service.check({ consentMetadataOnly: true, targetIds: [target.id, target.id] })
      expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0]?.[0]).toBe('https://registry.npmjs.org/selected-package')
      expect(checked.targets.find(row => row.name === 'selected')?.versions.upstream).toBe('2.0.0')
      expect(checked.targets.find(row => row.name === 'unselected')?.versions.checkedAt).toBeNull()
      expect(checked.preferences).toMatchObject({ automatic: false, consentedAt: null }); expect(checked.metadataRunning).toBe(false)
    } finally { await service.dispose() }
  })
  it.each(['library', 'mcp'] as const)('keeps a supported %s plan pending an exact upstream version', async kind => {
    const root = await fixture()
    const project = path.join(root, 'project')
    if (kind === 'library') {
      await write(root, 'project/package.json', '{"dependencies":{"fixture-package":"^1.0.0"}}')
      await write(root, 'project/package-lock.json', '{"lockfileVersion":3,"packages":{"node_modules/fixture-package":{"version":"1.0.0"}}}')
    } else {
      await write(root, '.codex/config.toml', '[mcp_servers.selected]\ncommand="npx"\nargs=["fixture-package@^1.0.0"]\n')
    }
    const fetch = vi.fn(async () => new Response(JSON.stringify({ 'dist-tags': { latest: '1.2.0' }, versions: { '1.0.0': {}, '1.2.0': {} } })))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'),
      getProjects: () => kind === 'library' ? [{ id: 'p', name: 'project', path: project }] : [],
      getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => {}, fetch })
    try {
      const row = (await service.inventory()).targets.find(item => item.kind === kind)
      if (!row) throw new Error('Missing selected fixture')
      const ref = { targetId: row.id, revision: row.revision }
      const mode = kind === 'library' ? 'npm-project' : 'npm-mcp'
      const pending = await service.plan(ref)
      expect(pending).toMatchObject({ mode, version: null, reason: null, candidatePath: null, download: [] })
      expect(fetch).not.toHaveBeenCalled()
      expect(await service.prepare({ planId: pending.id, allowDownload: true }))
        .toMatchObject({ phase: 'failed', reason: 'candidate-check-required' })
      expect(fetch).not.toHaveBeenCalled()
      await service.check({ consentMetadataOnly: true, targetIds: [ref.targetId] })
      const ready = await service.plan(ref)
      expect(ready).toMatchObject({ mode, version: '1.2.0', reason: null, candidatePath: expect.any(String) })
      expect(ready.download).toContain('fixture-package@1.2.0')
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(service.getOwnedWork()).toEqual([])
    } finally { await service.dispose() }
  })
  it('retains whole-object Claude scope precedence and disabled Codex skill identity separately', async () => {
    const root = await fixture(); const project = path.join(root, 'project'); const asset = path.join(root, '.agents/skills/disabled-skill')
    await write(root, '.claude.json', JSON.stringify({ mcpServers: { same: { command: 'user' } }, projects: { [project]: { mcpServers: { same: { command: 'local', args: [] } }, disabledMcpServers: ['same'] } } }))
    await write(root, 'project/.mcp.json', '{"mcpServers":{"same":{"command":"project","args":[],"env":{"UNCHANGED":"scope"}}}}')
    await write(root, '.agents/skills/disabled-skill/SKILL.md', '---\nname: disabled-skill\ndescription: A prompt\n---\nPrompt.')
    await write(root, '.codex/config.toml', `[[skills.config]]\npath=${JSON.stringify(asset)}\nenabled=false\n`)
    const result = await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [{ id: 'p', name: 'project', path: project }] })
    expect(result.targets.filter(row => row.name === 'same')).toHaveLength(3)
    expect(result.targets.find(row => row.name === 'same' && row.configPath?.endsWith('.mcp.json'))).toMatchObject({ effective: 'shadowed', reason: 'shadowed' })
    expect(result.targets.find(row => row.name === 'same' && row.scope === 'project' && row.configPath?.endsWith('.claude.json'))).toMatchObject({ effective: 'possible', enabled: 'disabled' })
    expect(result.targets.find(row => row.name === 'disabled-skill' && row.host === 'codex')).toMatchObject({ enabled: 'disabled', reason: 'disabled' })
  })
  it('never falls back to the public registry for credential-bearing or nonregistry lock coordinates', async () => {
    const root = await fixture(); const project = path.join(root, 'project'); let prefs = environmentUpdatePreferencesSchema.parse({})
    await write(root, 'project/package.json', '{"dependencies":{"private-package":"^1.0.0"}}')
    await write(root, 'project/package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/private-package': { version: '1.0.0', resolved: 'https://private.example.test/private.tgz?token=fixture-secret' } } }))
    const request = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [{ id: 'p', path: project, name: 'project' }], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const result = await service.check({ consentMetadataOnly: true })
      expect(request).not.toHaveBeenCalled()
      const row = result.targets.find(row => row.name === 'private-package')
      expect(row).toMatchObject({ source: { private: true, updateMode: 'external' }, versions: { reason: 'private-source-unapproved' } })
      if (!row) throw new Error('Missing private fixture')
      expect(await service.plan({ targetId: row.id, revision: row.revision }))
        .toMatchObject({ mode: 'external', reason: 'private-source-unapproved', candidatePath: null })
      expect(JSON.stringify(result)).not.toContain('fixture-secret')
    } finally { await service.dispose() }
  })
  it('projects strict recheck requests into target identity without executing or accepting arbitrary fields', async () => {
    const root = await fixture(); let prefs = environmentUpdatePreferencesSchema.parse({})
    await write(root, '.agents/skills/prompt/SKILL.md', '---\nname: prompt\ndescription: Static only\n---\nA prompt.')
    const request = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const row = (await service.inventory()).targets.find(row => row.name === 'prompt'); if (!row) throw new Error('missing prompt')
      const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: false, checkIds: [] })
      expect(result.targets.find(target => target.id === row.id)).toMatchObject({ discovery: { status: 'passed' }, hostCheck: { status: 'pending', reason: 'host-check-pending' } })
      expect(request).not.toHaveBeenCalled()
      await expect(service.recheck({ targetId: row.id, revision: row.revision, allowExecute: false, checkIds: [], arbitraryPath: root } as never)).rejects.toThrow()
    } finally { await service.dispose() }
  })
  it('clears a prior operation failure reason when the separately authorized original project check passes', async () => {
    vi.stubGlobal('AbortController', function () { return transferableAbortController() })
    const root = await fixture(); const project = path.join(root, 'project'); let prefs = environmentUpdatePreferencesSchema.parse({})
    await write(root, 'project/package.json', JSON.stringify({ dependencies: { fixture: '1.0.0' }, scripts: { build: 'node -e "process.exit(0)"' } }))
    const request = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [{ id: 'p', path: project, name: 'project' }], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const row = (await service.inventory()).targets.find(row => row.name === 'fixture'); if (!row) throw new Error('missing fixture')
      const rejected = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true, checkIds: ['deploy'] })
      expect(rejected.operations.at(-1)).toMatchObject({ phase: 'failed', reason: 'permission-required' })
      const passed = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true, checkIds: ['build'] })
      const operation = passed.operations.at(-1)
      expect(operation, JSON.stringify(operation?.hostCheck)).toMatchObject({ phase: 'host-verified', reason: null, hostCheck: { status: 'passed' }, activeSession: { status: 'not-applicable' } })
      expect(request).not.toHaveBeenCalled()
    } finally { await service.dispose() }
  })
  it.each(['scope-first', 'generic-first', 'project-generic', 'env-generic'])('keeps scoped private registry separate from generic precedence: %s', async mode => {
    const root = await fixture(); const project = path.join(root, 'project'); let prefs = environmentUpdatePreferencesSchema.parse({})
    const privateScope = '@corp:registry=https://private.example.test/\n'; const generic = 'registry=https://registry.npmjs.org/\n'
    await write(root, '.npmrc', mode === 'scope-first' ? privateScope + generic : mode === 'generic-first' ? generic + privateScope : privateScope)
    if (mode === 'project-generic') await write(root, 'project/.npmrc', generic)
    if (mode === 'env-generic') await write(root, '.codex/config.toml', '[mcp_servers.scoped]\ncommand="npx"\nargs=["@corp/private-package@1.0.0"]\n[mcp_servers.scoped.env]\nNPM_CONFIG_REGISTRY="https://registry.npmjs.org/"\n')
    await write(root, 'project/package.json', '{"dependencies":{"@corp/private-package":"^1.0.0"}}')
    const request = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [{ id: 'p', path: project, name: 'project' }], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const result = await service.check({ consentMetadataOnly: true })
      expect(request).not.toHaveBeenCalled()
      expect(result.targets.filter(row => row.source.identity === '@corp/private-package').every(row => row.source.private && row.source.origin === 'https://private.example.test/')).toBe(true)
    } finally { await service.dispose() }
  })
  it.each(['mcp', 'library'] as const)('rejects a public plan after registry source changes before its first prepare fetch: %s', async kind => {
    const root = await fixture(); const project = path.join(root, 'project'); let prefs = environmentUpdatePreferencesSchema.parse({})
    if (kind === 'mcp') await write(root, '.codex/config.toml', '[mcp_servers.selected]\ncommand="npx"\nargs=["@corp/package@1.0.0"]\n')
    else { await write(root, 'project/package.json', '{"dependencies":{"@corp/package":"1.0.0"}}'); await write(root, 'project/package-lock.json', '{"lockfileVersion":3,"packages":{"node_modules/@corp/package":{"version":"1.0.0","resolved":"https://registry.npmjs.org/@corp/package/-/package-1.0.0.tgz"}}}') }
    const request = vi.fn(async (url: string) => {
      if (url !== 'https://registry.npmjs.org/%40corp%2Fpackage') throw new Error('No fetch after source drift is authorized')
      return new Response(JSON.stringify({ 'dist-tags': { latest: '2.0.0' }, versions: { '1.0.0': {}, '2.0.0': {} } }))
    })
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => kind === 'library' ? [{ id: 'p', path: project, name: 'project' }] : [], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const row = (await service.check({ consentMetadataOnly: true })).targets.find(row => row.kind === kind); if (!row) throw new Error('missing target')
      const plan = await service.plan({ targetId: row.id, revision: row.revision }); expect(plan.mode).not.toBe('external')
      await write(root, '.npmrc', '@corp:registry=https://private.example.test/\n')
      expect(await service.prepare({ planId: plan.id, allowDownload: true })).toMatchObject({ phase: 'conflict', reason: 'revision-conflict' })
      expect(request).toHaveBeenCalledTimes(1)
    } finally { await service.dispose() }
  })
  it('retains cache-only host plugins and their skills without inferring active installation or executing hooks', async () => {
    const root = await fixture(); let prefs = environmentUpdatePreferencesSchema.parse({}); const asset = '.codex/plugins/cache/vendor/cached/1.0.0'
    await write(root, `${asset}/.codex-plugin/plugin.json`, '{"name":"cached","version":"1.0.0","hooks":{"Secret":"not-forwarded"},"skills":"./skills/"}')
    await write(root, `${asset}/skills/prompt/SKILL.md`, '---\nname: cached-prompt\ndescription: Plugin prompt\n---\nA prompt.')
    const request = vi.fn(async () => new Response('{}'))
    const service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: request })
    try {
      const result = await service.check({ consentMetadataOnly: true })
      expect(result.targets.find(row => row.name === 'cached')).toMatchObject({ kind: 'plugin', enabled: 'unknown', effective: 'unknown', scope: 'plugin', source: { updateMode: 'external', reason: 'external-update-required' } })
      expect(result.targets.find(row => row.name === 'cached-prompt')).toMatchObject({ kind: 'skill', scope: 'plugin', source: { updateMode: 'external' } })
      expect(request).not.toHaveBeenCalled(); expect(JSON.stringify(result)).not.toContain('not-forwarded')
    } finally { await service.dispose() }
  })
})

describe('selected entry edits preserve original documents', () => {
  it('preserves JSONC URL strings, comments, sibling objects and custom entry fields', () => {
    const input = '{//keep\n"mcpServers":{"chosen":{"command":"npx","args":[/*flag*/"-y","pkg"],"env":{"TOKEN":"unchanged"}},"other":{"url":"https://a.test/x//y"}},"extra":42}'
    const output = patchMcpConfig(input, 'json', ['mcpServers', 'chosen'], 'node', ['C:/candidate/bin.js'])
    expect(output).toContain('//keep'); expect(output).toContain('/*flag*/')
    expect(parseConfig(output, 'json')).toEqual({ mcpServers: { chosen: { command: 'node', args: ['C:/candidate/bin.js'], env: { TOKEN: 'unchanged' } }, other: { url: 'https://a.test/x//y' } }, extra: 42 })
    expect(() => jsonWithoutComments('{/*')).toThrow('parse-error')
  })
  it('preserves TOML comments, nested env and siblings while editing multiline args', () => {
    const input = '#top\n[mcp_servers.chosen]\ncommand="npx" #command\nargs=[\n "-y", #flag\n "pkg"\n]\n[mcp_servers.chosen.env]\nTOKEN="unchanged"\n[mcp_servers.other]\ncommand="other"\nargs=[]\n'
    const output = patchMcpConfig(input, 'toml', ['mcp_servers', 'chosen'], 'node', ['C:/candidate/bin.js'])
    expect(output).toContain('#flag'); expect(output).toContain('#command')
    expect(parseConfig(output, 'toml')).toMatchObject({ mcp_servers: { chosen: { command: 'node', args: ['C:/candidate/bin.js'], env: { TOKEN: 'unchanged' } }, other: { command: 'other' } } })
  })
})
