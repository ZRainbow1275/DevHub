import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { transferableAbortController } from 'node:util'
import { inspectTarGzip, validateSkill, prepareNpmCandidate, validateEsbuildPrebuilt, runProjectChecks } from './candidates'
import { discoverInventory } from './inventory'
import { EnvironmentUpdateService } from './EnvironmentUpdateService'
import { environmentUpdatePreferencesSchema } from '@shared/schemas/environment-update'
import { hash, copySnapshot, snapshotTree, UpdateError, exists } from './common'
import type { UpdateFetch } from './network'
import { captureAccessControl } from './accessControl'

const roots: string[] = []
beforeAll(() => { vi.stubGlobal('AbortController', function () { return transferableAbortController() }) })
afterAll(() => { vi.unstubAllGlobals() })
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
async function fixture(): Promise<string> { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-candidate-')); roots.push(root); return root }
async function write(file: string, value: string): Promise<void> { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, value) }
function tar(files: Record<string, string>, type = '0'): Buffer {
  const blocks: Buffer[] = []
  for (const [name, data] of Object.entries(files)) {
    const bytes = Buffer.from(data); const header = Buffer.alloc(512)
    header.write(name); header.write('0000644\0', 100); header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124)
    header.fill(32, 148, 156); header.write(type, 156); header.write('ustar\0', 257)
    const checksum = [...header].reduce((sum, byte) => sum + byte, 0)
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const mcpScript = `const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',line=>{const q=JSON.parse(line); if(!q.id)return; const result=q.method==='server/discover'?{resultType:'complete',supportedVersions:['2026-07-28'],capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'controlled fixture',version:'2'}}}:{resultType:'complete',tools:[]}; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n')}); rl.on('close',()=>process.exit(0));`
function packageFixture(name: string, extra: Record<string, unknown> = {}): { fetcher: UpdateFetch; metadata: Record<string, unknown>; files: Record<string, string> } {
  const files = { 'package/package.json': JSON.stringify({ name, version: '2.0.0', bin: { [name]: 'bin.cjs' }, ...extra }), 'package/bin.cjs': mcpScript, 'package/assets/full.txt': 'complete controlled asset' }
  const artifact = tar(files)
  const dist = { tarball: `https://registry.npmjs.org/${name}/-/${name}-2.0.0.tgz`, integrity: `sha512-${createHash('sha512').update(artifact).digest('base64')}` }
  const metadata = { name, 'dist-tags': { latest: '2.0.0' }, versions: { '2.0.0': { name, version: '2.0.0', bin: { [name]: 'bin.cjs' }, ...extra, dist } } }
  const fetcher = vi.fn(async (url: string) => {
    if (url === dist.tarball) return new Response(new Uint8Array(artifact), { headers: { 'Content-Type': 'application/octet-stream' } })
    if (url === `https://registry.npmjs.org/${name}`) return new Response(JSON.stringify(metadata), { headers: { 'Content-Type': 'application/json' } })
    if (url === `https://registry.npmjs.org/${name}/2.0.0`) return new Response(JSON.stringify(metadata.versions['2.0.0']), { headers: { 'Content-Type': 'application/json' } })
    throw new Error(`unexpected fixture request:${url}`)
  })
  return { fetcher, metadata, files }
}
function service(root: string, fetcher: UpdateFetch, projects: { id: string; path: string; name: string }[] = []): EnvironmentUpdateService {
  let prefs = environmentUpdatePreferencesSchema.parse({})
  return new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => projects, getPreferences: () => prefs, savePreferences: next => { prefs = next }, fetch: fetcher })
}

describe('bounded complete candidates and separately approved activation', () => {
  it('executes the real native npm resolver against a task-owned controlled registry', async () => {
    const root = await fixture(); const pkg = packageFixture('fixture-mcp')
    await write(path.join(root, '.codex/config.toml'), '[mcp_servers.selected]\ncommand="npx"\nargs=["fixture-mcp@1.0.0"]\n')
    const target = [...(await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [] })).internal.values()].find(row => row.view.name === 'selected')
    if (!target) throw new Error('missing fixture target')
    const candidate = await prepareNpmCandidate(target, '2.0.0', path.join(root, 'candidate'), pkg.fetcher, new AbortController().signal)
    expect(candidate.snapshot.entries.some(row => row.relative.endsWith('assets/full.txt'))).toBe(true)
  }, 60000)
  it.each(['2.0.0', '^2.0.0'])('uses bounded per-version metadata only for authoritative exact dependency %s', async dependency => {
    const root = await fixture(); const pkg = packageFixture('fixture-mcp', { dependencies: { 'large-dependency': dependency } }); const child = packageFixture('large-dependency')
    const fetcher = vi.fn<UpdateFetch>(async (url, options) => {
      if (url === 'https://registry.npmjs.org/large-dependency') return new Response(JSON.stringify({ padding: 'x'.repeat(9 * 1024 * 1024), ...child.metadata }))
      return url.includes('large-dependency') ? child.fetcher(url, options) : pkg.fetcher(url, options)
    })
    await write(path.join(root, '.codex/config.toml'), '[mcp_servers.selected]\ncommand="npx"\nargs=["fixture-mcp@1.0.0"]\n')
    const target = [...(await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [] })).internal.values()].find(row => row.view.name === 'selected'); if (!target) throw new Error('missing target')
    const pending = prepareNpmCandidate(target, '2.0.0', path.join(root, 'candidate'), fetcher, new AbortController().signal)
    if (dependency === '2.0.0') {
      const candidate = await pending
      expect(JSON.parse(await fs.readFile(path.join(candidate.path, 'node_modules/large-dependency/package.json'), 'utf8')).version).toBe('2.0.0')
      expect(fetcher.mock.calls.some(([url]) => url === 'https://registry.npmjs.org/large-dependency/2.0.0')).toBe(true)
    } else {
      await expect(pending).rejects.toThrow('native-resolver-required')
      expect(fetcher.mock.calls.some(([url]) => url === 'https://registry.npmjs.org/large-dependency/2.0.0')).toBe(false)
    }
  }, 60000)
  it.each(['valid', 'missing-binary', 'wrong-platform', 'wrong-version', 'wrong-machine'])('keeps esbuild lifecycle skipped and requires complete exact prebuilt evidence: %s', async mode => {
    const root = await fixture(); const packageRoot = path.join(root, 'node_modules/esbuild'); const name = `@esbuild/win32-${process.arch}`; const platform = path.join(root, 'node_modules', name)
    const manifest = { name: 'esbuild', version: '2.0.0', optionalDependencies: { [name]: '2.0.0' } }
    await write(path.join(packageRoot, 'package.json'), JSON.stringify(manifest))
    await write(path.join(platform, 'package.json'), JSON.stringify({ name, version: mode === 'wrong-version' ? '1.0.0' : '2.0.0', os: [mode === 'wrong-platform' ? 'linux' : 'win32'], cpu: [process.arch] }))
    const machine: Record<string, number> = { x64: 0x8664, ia32: 0x014c, arm64: 0xaa64 }
    const binary = Buffer.alloc(128); binary.write('MZ'); binary.writeUInt32LE(64, 60); binary.write('PE\u0000\u0000', 64); binary.writeUInt16LE(mode === 'wrong-machine' ? 0 : machine[process.arch] ?? 0, 68)
    if (mode !== 'missing-binary') await fs.writeFile(path.join(platform, 'esbuild.exe'), binary)
    const tree = await snapshotTree(platform); const proof = { name, version: '2.0.0', files: Object.fromEntries(tree.entries.filter(entry => entry.kind === 'file').map(entry => [entry.relative, entry.sha256])) }
    const pending = validateEsbuildPrebuilt(root, packageRoot, manifest, new Map([[`${name}@2.0.0`, proof]]))
    if (mode === 'valid') expect(await pending).toMatch(/lifecycle skipped.*candidate check still required/)
    else await expect(pending).rejects.toThrow('native-resolver-required')
  })
  it.each([{ gypfile: true }, { scripts: { postinstall: 'node unapproved-install.cjs' } }])('does not generalize the esbuild evidence exception to other native/lifecycle code %j', async extra => {
    const root = await fixture(); const pkg = packageFixture('fixture-mcp', extra)
    await write(path.join(root, '.codex/config.toml'), '[mcp_servers.selected]\ncommand="npx"\nargs=["fixture-mcp@1.0.0"]\n')
    const target = [...(await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [] })).internal.values()].find(row => row.view.name === 'selected'); if (!target) throw new Error('missing target')
    await expect(prepareNpmCandidate(target, '2.0.0', path.join(root, 'candidate'), pkg.fetcher, new AbortController().signal)).rejects.toMatchObject({ reason: 'native-resolver-required', diagnostic: expect.stringContaining('fixture-mcp@2.0.0') })
  }, 60000)
  it.each(['../outside', 'package/../outside', '/absolute', 'C:/outside', 'package/NUL.txt', 'package/secret:stream', 'package/file.'])('rejects archive path %s', async name => {
    await expect(inspectTarGzip(tar({ [name]: 'fixture' }))).rejects.toThrow('path-rejected')
  })
  it('rejects symlink tar entries and verifies checksums rather than trusting filenames', async () => {
    await expect(inspectTarGzip(tar({ 'package/link': 'target' }, '2'))).rejects.toThrow('path-rejected')
    await expect(inspectTarGzip(Buffer.from('not gzip'))).rejects.toThrow('integrity-error')
  })
  it('parses Git global-PAX metadata without turning it into paths or accepting global path overrides', async () => {
    const pax = (key: string, value: string): string => { let size = key.length + value.length + 4; for (;;) { const line = `${size} ${key}=${value}\n`; if (Buffer.byteLength(line) === size) return line; size = Buffer.byteLength(line) } }
    const concatenate = (header: string): Buffer => gzipSync(Buffer.concat([gunzipSync(tar({ pax_global_header: header }, 'g')).subarray(0, -1024), gunzipSync(tar({ 'skills-sha/SKILL.md': 'prompt' }))]))
    expect((await inspectTarGzip(concatenate(pax('comment', 'a'.repeat(40))))).map(row => row.name)).toEqual(['skills-sha/SKILL.md'])
    await expect(inspectTarGzip(concatenate(pax('path', '../outside')))).rejects.toThrow('path-rejected')
    await expect(inspectTarGzip(concatenate(pax('comment', 'sha').replace(/\n$/, 'x')))).rejects.toThrow('integrity-error')
  })
  it('validates every prompt skill asset, preserving prompt-only success and typed dependency gaps', async () => {
    const root = await fixture()
    await write(path.join(root, 'SKILL.md'), '---\nname: example\ndescription: Prompt only\n---\nRead [asset](assets/a.txt).')
    await write(path.join(root, 'assets/a.txt'), 'fixture')
    expect((await validateSkill(root)).status).toBe('passed')
    await write(path.join(root, 'agents/openai.yaml'), 'dependencies:\n  tools:\n    - type: mcp\n      value: controlled-fixture\n')
    expect(await validateSkill(root)).toMatchObject({ status: 'partial', reason: 'native-resolver-required' })
    await fs.rm(path.join(root, 'assets/a.txt'))
    await expect(validateSkill(root)).rejects.toThrow('candidate-check-required')
  })
  it('does not mistake fenced and inline Markdown teaching examples for actual skill assets', async () => {
    const root = await fixture()
    await write(path.join(root, 'SKILL.md'), '---\nname: example\ndescription: Prompt only\n---\nRead [real](assets/a.txt).\n```markdown\nFor generated skills use [reference](references/not-an-asset.md).\n```\nInline example `[reference](references/also-not-an-asset.md)` is not an asset.')
    await write(path.join(root, 'assets/a.txt'), 'fixture')
    expect((await validateSkill(root)).status).toBe('passed')
    await fs.appendFile(path.join(root, 'SKILL.md'), '\nRead [missing actual asset](references/actually-missing.md).')
    await expect(validateSkill(root)).rejects.toThrow('candidate-check-required')
    await fs.writeFile(path.join(root, 'SKILL.md'), '---\nname: example\ndescription: Prompt only\n---\nRead [outside](../outside.txt).')
    await expect(validateSkill(root)).rejects.toThrow('path-rejected')
  })
  it('validates actual agent icon declarations rather than treating them as Markdown examples', async () => {
    const root = await fixture()
    await write(path.join(root, 'SKILL.md'), '---\nname: example\ndescription: Prompt only\n---\nA prompt.')
    await write(path.join(root, 'agents/openai.yaml'), 'interface:\n  icon_small: ./assets/icon.svg\n')
    await expect(validateSkill(root)).rejects.toThrow('candidate-check-required')
    await write(path.join(root, 'assets/icon.svg'), '<svg/>')
    expect((await validateSkill(root)).status).toBe('passed')
    await write(path.join(root, 'agents/openai.yaml'), 'interface:\n  icon_large: ../outside.svg\n')
    await expect(validateSkill(root)).rejects.toThrow('path-rejected')
  })
  it.each(['timeout', 'cancelled'] as const)('does not run an already aborted project check or relabel its %s reason as incompatibility', async reason => {
    const root = await fixture(); const project = path.join(root, 'project')
    await write(path.join(project, 'package.json'), JSON.stringify({ dependencies: { fixture: '1.0.0' }, scripts: { build: 'node -e "require(\'fs\').writeFileSync(\'unexpected-write\',\'x\')"' } }))
    const target = [...(await discoverInventory({ homePath: root, userDataPath: path.join(root, 'data'), projects: [{ id: 'p', path: project, name: 'project' }] })).internal.values()].find(row => row.view.name === 'fixture'); if (!target) throw new Error('missing fixture')
    const controller = new AbortController(); controller.abort(new UpdateError(reason))
    await expect(runProjectChecks(target, project, ['build'], controller.signal)).rejects.toThrow(reason)
    expect(await exists(path.join(project, 'unexpected-write'))).toBe(false)
  })
  it('uses the installed npm resolver on controlled artifacts, real stdio discovery, minimal config activation and restart recovery', async () => {
    const root = await fixture(); const pkg = packageFixture('fixture-mcp'); const installed = path.join(root, 'installed')
    await write(path.join(installed, 'package.json'), '{"private":true,"dependencies":{"fixture-mcp":"1.0.0"}}')
    await write(path.join(installed, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/fixture-mcp': { version: '1.0.0', resolved: 'https://registry.npmjs.org/fixture-mcp/-/fixture-mcp-1.0.0.tgz' } } }))
    await write(path.join(installed, 'node_modules/fixture-mcp/package.json'), '{"name":"fixture-mcp","version":"1.0.0","bin":{"fixture-mcp":"bin.cjs"}}')
    await write(path.join(installed, 'node_modules/fixture-mcp/bin.cjs'), mcpScript)
    await write(path.join(installed, 'node_modules/fixture-mcp/assets/full.txt'), 'original complete asset')
    const config = path.join(root, '.codex/config.toml')
    const original = `#kept\n[mcp_servers.selected]\ncommand="node"\nargs=[${JSON.stringify(path.join(installed, 'node_modules/fixture-mcp/bin.cjs'))}]\n[mcp_servers.selected.env]\nFIXTURE_SECRET="not-exposed"\n[mcp_servers.other]\ncommand="unrelated"\nargs=[]\n`
    await write(config, original)
    const updater = service(root, pkg.fetcher)
    try {
      const checked = await updater.check({ consentMetadataOnly: true }); expect(checked.preferences.automatic).toBe(false); expect(checked.metadataRunning).toBe(false)
      const target = checked.targets.find(row => row.name === 'selected'); if (!target) throw new Error('missing fixture target')
      expect(target.versions).toMatchObject({ installed: '1.0.0', upstream: '2.0.0', status: 'update-available' })
      const plan = await updater.plan({ targetId: target.id, revision: target.revision }); expect(plan.mode).toBe('npm-mcp')
      const prepared = await updater.prepare({ planId: plan.id, allowDownload: true })
      expect(prepared.phase, JSON.stringify(prepared)).toBe('candidate-ready'); expect(prepared.candidate.details.join('\n')).toMatch(/executable:node|argv:|cwd:/)
      expect(JSON.stringify(prepared)).not.toContain('not-exposed'); expect(await fs.readFile(config, 'utf8')).toBe(original)
      await expect(updater.activate({ planId: plan.id, confirm: true })).rejects.toThrow('candidate-check-required')
      const verified = await updater.verify({ planId: plan.id, allowExecute: true })
      expect(verified.phase, JSON.stringify(verified)).toBe('checked'); expect(verified.changes).toHaveLength(1)
      expect(verified.changes[0].beforeHash).toBe(hash(original)); expect(await fs.readFile(config, 'utf8')).toBe(original)
      expect(await captureAccessControl(installed, 'directory')).not.toBeUndefined()
      await copySnapshot(installed, path.join(root, 'preimage-probe'), await snapshotTree(installed))
      const activated = await updater.activate({ planId: plan.id, confirm: true })
      expect(activated.phase, JSON.stringify(activated)).toBe('activated'); expect(activated.hostCheck.reason).toBe('host-check-pending'); expect(activated.activeSession.reason).toBe('active-session-reconnect-pending')
      expect(await fs.readFile(path.join(root, 'data/environment-updates/operations', plan.id, 'original-asset/node_modules/fixture-mcp/assets/full.txt'), 'utf8')).toBe('original complete asset')
      const after = await fs.readFile(config, 'utf8'); expect(after).toContain('#kept'); expect(after).toContain('FIXTURE_SECRET="not-exposed"'); expect(after).toContain('command="unrelated"')
      await updater.dispose()
      const restarted = service(root, pkg.fetcher)
      try {
        expect((await restarted.inventory()).operations.find(row => row.id === plan.id)?.phase).toBe('activated')
        const recovered = await restarted.recover({ operationId: plan.id, confirm: true })
        expect(recovered.operations.find(row => row.id === plan.id)?.phase).toBe('restored'); expect(await fs.readFile(config, 'utf8')).toBe(original)
      } finally { await restarted.dispose() }
    } finally { await updater.dispose() }
  }, 60000)
  it('activates a verified npx selector with complete config-only backup and no invented installed asset', async () => {
    const root = await fixture(); const pkg = packageFixture('fixture-mcp'); const updater = service(root, pkg.fetcher); const config = path.join(root, '.codex/config.toml')
    const original = '[mcp_servers.selected]\ncommand="npx"\nargs=["-y","fixture-mcp@1.0.0"]\n'
    await write(config, original)
    try {
      const row = (await updater.check({ consentMetadataOnly: true })).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing npx row')
      expect(row.assetPath).toBeNull()
      const plan = await updater.plan({ targetId: row.id, revision: row.revision })
      expect((await updater.prepare({ planId: plan.id, allowDownload: true })).phase).toBe('candidate-ready')
      expect((await updater.verify({ planId: plan.id, allowExecute: true })).candidate.status).toBe('passed')
      const result = await updater.activate({ planId: plan.id, confirm: true })
      expect(result.phase, JSON.stringify(result)).toBe('activated')
      expect(await fs.readFile(path.join(root, 'data/environment-updates/operations', plan.id, 'backup-0'), 'utf8')).toBe(original)
      expect(result.activeSession).toMatchObject({ status: 'pending', reason: 'active-session-reconnect-pending' })
    } finally { await updater.dispose() }
  }, 60000)
  it('keeps exact managed skill provenance across replacement/restart without modifying the upstream skill', async () => {
    const root = await fixture(); const sha = 'a'.repeat(40); const artifact = tar({ 'bundle/skills/prompt/SKILL.md': '---\nname: prompt\ndescription: Exact upstream prompt\n---\nA prompt.', 'bundle/skills/prompt/agents/openai.yaml': 'interface:\n  display_name: Prompt\n' })
    const fetcher: UpdateFetch = async url => url.includes('codeload.github.com') ? new Response(new Uint8Array(artifact)) : new Response(JSON.stringify({ sha }))
    const asset = path.join(root, '.agents/skills/prompt')
    await write(path.join(asset, 'SKILL.md'), '---\nname: prompt\ndescription: Old prompt\nrepository: https://github.com/fixture/skills\nsubpath: skills/prompt\n---\nOld.')
    const updater = service(root, fetcher)
    try {
      const row = (await updater.check({ consentMetadataOnly: true })).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing prompt')
      const plan = await updater.plan({ targetId: row.id, revision: row.revision }); expect(plan.mode).toBe('git-skill')
      expect((await updater.prepare({ planId: plan.id, allowDownload: true })).phase).toBe('candidate-ready')
      expect(updater.getOwnedWork()).toEqual([])
      expect(updater.holdDrainedUpdates()).toBeNull()
      expect((await updater.verify({ planId: plan.id, allowExecute: true })).phase).toBe('checked')
      expect(updater.holdDrainedUpdates()).toBeNull()
      expect((await updater.activate({ planId: plan.id, confirm: true })).phase).toBe('activated')
      const release = updater.holdDrainedUpdates()
      expect(release).not.toBeNull()
      release?.()
      await updater.dispose()
      const restarted = service(root, fetcher)
      try {
        const fresh = (await restarted.inventory()).targets.find(target => target.id === row.id)!
        expect(fresh).toMatchObject({ source: { kind: 'git', identity: 'https://github.com/fixture/skills', updateMode: 'managed' }, versions: { installed: sha } })
        const queried = (await restarted.check({ consentMetadataOnly: true, targetIds: [row.id] })).targets.find(target => target.id === row.id)!
        expect(queried.versions.upstream).toBe(sha)
        const nextPlan = await restarted.plan({ targetId: queried.id, revision: queried.revision })
        expect(nextPlan).toMatchObject({ mode: 'git-skill', version: sha })
        expect(await fs.readFile(path.join(asset, 'SKILL.md'), 'utf8')).not.toContain('repository:')
        await fs.appendFile(path.join(asset, 'SKILL.md'), '\nNew user edit.')
        await expect(restarted.recheck({ targetId: row.id, revision: fresh.revision, allowExecute: false })).rejects.toThrow('revision-conflict')
        expect((await restarted.inventory()).targets.find(target => target.id === row.id)?.source.kind).toBe('local')
      } finally { await restarted.dispose() }
    } finally { await updater.dispose() }
  }, 60000)
  it('copies the full original library project and runs only its explicitly selected original check', async () => {
    const root = await fixture(); const project = path.join(root, 'project'); const pkg = packageFixture('fixture-library')
    await write(path.join(project, 'package.json'), JSON.stringify({ private: true, dependencies: { 'fixture-library': '^1.0.0' }, scripts: { test: 'node verify.cjs' }, custom: { preserve: true } }, null, 2))
    await write(path.join(project, 'package-lock.json'), JSON.stringify({ name: 'fixture-project', lockfileVersion: 3, packages: { '': { dependencies: { 'fixture-library': '^1.0.0' } }, 'node_modules/fixture-library': { version: '1.0.0', resolved: 'https://registry.npmjs.org/fixture-library/-/fixture-library-1.0.0.tgz' } } }))
    await write(path.join(project, 'verify.cjs'), "const fs=require('node:fs');if(fs.readFileSync('src/necessary.txt','utf8')!=='real context'||require('./node_modules/fixture-library/package.json').version!=='2.0.0')process.exit(1)")
    await write(path.join(project, 'src/necessary.txt'), 'real context')
    const updater = service(root, pkg.fetcher, [{ id: 'p', path: project, name: 'project' }])
    try {
      const row = (await updater.check({ consentMetadataOnly: true })).targets.find(row => row.name === 'fixture-library'); if (!row) throw new Error('missing fixture library')
      const plan = await updater.plan({ targetId: row.id, revision: row.revision }); expect(plan.mode).toBe('npm-project')
      const prepared = await updater.prepare({ planId: plan.id, allowDownload: true }); expect(prepared.phase, JSON.stringify(prepared)).toBe('candidate-ready')
      expect(await fs.readFile(path.join(plan.candidatePath ?? '', 'src/necessary.txt'), 'utf8')).toBe('real context')
      const checked = await updater.verify({ planId: plan.id, allowExecute: true, checkIds: ['test'] }); expect(checked.phase, JSON.stringify(checked)).toBe('checked')
      expect(checked.changes.map(row => path.basename(row.path))).toEqual(['package.json', 'package-lock.json', 'node_modules'])
      expect(JSON.parse(await fs.readFile(path.join(project, 'package.json'), 'utf8')).dependencies['fixture-library']).toBe('^1.0.0')
      await write(path.join(project, 'src/necessary.txt'), 'new user editor revision')
      const result = await updater.activate({ planId: plan.id, confirm: true })
      expect(result.phase).toBe('conflict'); expect(await fs.readFile(path.join(project, 'src/necessary.txt'), 'utf8')).toBe('new user editor revision')
      await updater.cancel({ operationId: plan.id }); expect(await fs.stat(plan.candidatePath ?? '').then(() => true, () => false)).toBe(false)
    } finally { await updater.dispose() }
  }, 60000)
})
