import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as TOML from '@iarna/toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentUpdateService } from './EnvironmentUpdateService'
import { environmentUpdatePreferencesSchema } from '@shared/schemas/environment-update'
import type { McpProbeInput } from './McpProbe'

const host = vi.hoisted(() => ({ open: vi.fn(), rpc: vi.fn(), close: vi.fn(), direct: vi.fn() }))
vi.mock('./McpProbe', async importOriginal => ({
  ...await importOriginal<typeof import('./McpProbe')>(),
  stdioTransport: host.open,
  probeMcp: host.direct
}))
vi.mock('./accessControl', async importOriginal => ({ ...await importOriginal<typeof import('./accessControl')>(), privateDirectory: vi.fn(async () => undefined) }))

let root: string
let service: EnvironmentUpdateService
let staged: Record<string, unknown>
async function write(relative: string, content: string): Promise<void> {
  const file = path.join(root, relative); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, content)
}
beforeEach(async () => {
  vi.clearAllMocks()
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-host-check-test-'))
  // Native resolution is local and deterministic; this file is never executed by these unit tests.
  const npm = 'appdata/npm/node_modules/@openai/codex'
  await write(`${npm}/package.json`, '{"name":"@openai/codex","version":"0.160.0"}')
  await write(`${npm}/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe`, '')
  vi.stubEnv('APPDATA', path.join(root, 'appdata'))
  await write('.codex/config.toml', `[mcp_servers.selected]\ncommand="node"\nargs=["runtime.js"]\ncwd=${JSON.stringify(root)}\n[mcp_servers.unrelated]\ncommand="do-not-start"\nargs=[]\n`)
  await write('runtime.js', '')
  await write('.agents/skills/prompt/SKILL.md', '---\nname: prompt\ndescription: A real prompt asset\n---\nStatic instructions.\n')
  await write('.agents/skills/prompt/references/detail.md', 'Complete original reference')
  service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => undefined, fetch: vi.fn(async () => { throw new Error('No network consent') }) })
  host.direct.mockResolvedValue({ check: { status: 'passed', reason: null, checkedAt: Date.now(), details: ['Standalone protocol only'] } })
  host.close.mockResolvedValue({ status: 'passed', reason: null, checkedAt: Date.now(), details: [] })
  host.open.mockImplementation(async (input: McpProbeInput) => {
    const codexHome = input.env?.CODEX_HOME ?? ''
    const id = path.basename(input.env?.HOME ?? '')
    const journal = JSON.parse(await fs.readFile(path.join(root, 'data/environment-updates/operations', id, 'operation.json'), 'utf8'))
    expect(journal).toMatchObject({ id, phase: 'checking', download: { status: 'not-applicable' }, candidate: { status: 'not-applicable' }, activation: { status: 'not-applicable' } })
    staged = TOML.parse(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8')) as Record<string, unknown>
    host.rpc.mockImplementation(async (method: string) => {
      if (method === 'initialize') return { userAgent: 'codex/0.160.0', codexHome, platformFamily: 'windows', platformOs: 'windows' }
      if (method === 'mcpServerStatus/list') return { data: [{ name: 'selected', authStatus: 'unsupported', runtimeStatus: 'connected', serverInfo: { name: 'real-fixture', version: '2.0.0' }, tools: { one: {} }, toolsError: null, resources: [], resourceTemplates: [] }], nextCursor: null }
      if (method === 'skills/list') return { data: [{ cwd: input.cwd, skills: [{ name: 'prompt', enabled: true, path: path.join(input.env?.HOME ?? '', '.agents/skills/prompt/SKILL.md'), description: 'Prompt', scope: 'user' }], errors: [] }] }
      throw new Error(`Unexpected RPC: ${method}`)
    })
    return { request: host.rpc, notify: vi.fn(), setVersion: vi.fn(), close: host.close }
  })
})
afterEach(async () => { await service.dispose(); await fs.rm(root, { recursive: true, force: true }); vi.unstubAllEnvs() })

describe('separately authorized Codex fresh-host rechecks', () => {
  it('reviews a target-only fresh host without claiming original session reconnection', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    const plan = await service.plan({ targetId: row.id, revision: row.revision })
    expect(plan.execution.join('\n')).toContain('Codex isolated fresh host')
    expect(plan.execution.join('\n')).toContain('mcpServerStatus/list')
    expect(plan.execution.join('\n')).toContain('No original auth/config/session')
    expect(host.open).not.toHaveBeenCalled()
  })
  it.each(['mcp', 'skill'] as const)('checks the installed Codex host for %s while keeping the original session pending', async kind => {
    const row = (await service.inventory()).targets.find(row => row.kind === kind && row.host === 'codex' && (kind !== 'mcp' || row.name === 'selected')); if (!row) throw new Error('missing target')
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.targets.find(target => target.id === row.id)).toMatchObject({ hostCheck: { status: 'passed', reason: null }, activeSession: { status: 'pending', reason: 'active-session-reconnect-pending' } })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'host-verified', reason: null, download: { status: 'not-applicable' }, candidate: { status: 'not-applicable' }, activation: { status: 'not-applicable' } })
    expect(host.open).toHaveBeenCalledTimes(1)
    expect(host.direct).not.toHaveBeenCalled()
    expect(staged.mcp_servers).toEqual(kind === 'mcp' ? { selected: { command: 'node', args: ['runtime.js'], cwd: root } } : undefined)
    expect(host.rpc.mock.calls.map(call => call[0])).toEqual(['initialize', kind === 'mcp' ? 'mcpServerStatus/list' : 'skills/list'])
    const input = host.open.mock.calls[0][0] as McpProbeInput
    expect(input.env?.CODEX_HOME).not.toBe(path.join(root, '.codex'))
    expect(input.env).not.toHaveProperty('OPENAI_API_KEY')
    expect(staged).not.toHaveProperty('model_providers')
    expect(input.args).not.toContain('turn/start')
    expect(host.close).toHaveBeenCalledTimes(1)
  })
  it('does not execute or stage a host without execute consent', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt'); if (!row) throw new Error('missing target')
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: false })
    expect(result.targets.find(target => target.id === row.id)?.hostCheck.status).toBe('pending')
    expect(host.open).not.toHaveBeenCalled()
  })
  it('keeps a failed historical candidate separate from a new read-only host check', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    const plan = await service.plan({ targetId: row.id, revision: row.revision })
    const pending = { status: 'pending', reason: null, checkedAt: null, details: [] }
    await write(`data/environment-updates/operations/${plan.id}/operation.json`, JSON.stringify({ id: plan.id, planId: plan.id, targetId: row.id, title: row.name, phase: 'failed', reason: 'native-resolver-required', startedAt: Date.now(), finishedAt: Date.now(), download: { ...pending, status: 'failed', reason: 'native-resolver-required' }, candidate: pending, activation: pending, hostCheck: pending, activeSession: pending, changes: [] }))
    await service.dispose()
    service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => undefined })
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.operations.find(operation => operation.id === plan.id)).toMatchObject({ phase: 'failed', reason: 'native-resolver-required', download: { status: 'failed' }, activation: { status: 'pending' }, hostCheck: { status: 'pending' } })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'host-verified', download: { status: 'not-applicable' }, activation: { status: 'not-applicable' }, hostCheck: { status: 'passed' } })
    expect(result.operations.at(-1)?.id).not.toBe(plan.id)
  })
  it('reloads a host-only journal as stale checking evidence, not an interrupted activation', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    const first = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    const id = first.operations.at(-1)?.id; if (!id) throw new Error('missing host operation')
    await service.dispose()
    service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => undefined })
    const restarted = await service.inventory()
    expect(restarted.operations.find(operation => operation.id === id)).toMatchObject({ phase: 'checked', reason: 'host-check-pending', download: { status: 'not-applicable' }, activation: { status: 'not-applicable' }, hostCheck: { status: 'pending' } })
    expect(restarted.targets.find(target => target.id === row.id)?.hostCheck.status).toBe('pending')
    expect(host.open).toHaveBeenCalledTimes(1)
  })
  it('does not turn a completed read-only host receipt into a recovery failure', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    const operation = result.operations.at(-1); if (!operation) throw new Error('missing host operation')
    await expect(service.recover({ operationId: operation.id, confirm: true })).rejects.toMatchObject({ reason: 'revision-conflict' })
    expect((await service.inventory()).operations.find(item => item.id === operation.id)).toEqual(operation)
    expect(host.open).toHaveBeenCalledTimes(1)
  })
  it.each([
    { transport: 'http', status: 'passed', reason: null, phase: 'checked' },
    { transport: 'sse', status: 'failed', reason: 'auth-required', phase: 'failed' }
  ] as const)('records $transport recheck as a separate read-only operation', async ({ transport, status, reason, phase }) => {
    const config = `[mcp_servers.remote]\nurl="http://127.0.0.1:5455/mcp"\ntype="${transport}"\n`
    await write('.codex/config.toml', config)
    const row = (await service.inventory()).targets.find(row => row.name === 'remote')
    if (!row) throw new Error('missing remote fixture')
    const identity = { targetId: row.id, revision: row.revision }
    const reviewed = await service.plan(identity)
    const previous = await service.prepare({ planId: reviewed.id, allowDownload: true })
    expect(previous.phase).toBe('candidate-ready')
    host.direct.mockResolvedValueOnce({ check: { status, reason, checkedAt: 1700000000000, details: [] } })

    const result = await service.recheck({ ...identity, allowExecute: true, checkIds: [] })
    const operation = result.operations.find(item => item.id !== previous.id && item.targetId === row.id)
    if (!operation) throw new Error('missing separate diagnostic operation')
    expect(result.operations.find(item => item.id === previous.id)).toEqual(previous)
    expect(operation).toMatchObject({
      phase, changes: [], download: { status: 'not-applicable' }, candidate: { status: 'not-applicable' },
      activation: { status: 'not-applicable' }, hostCheck: { status: 'pending' }, activeSession: { status: 'pending' }
    })
    expect(result.targets.find(item => item.id === row.id)?.discovery).toMatchObject({ reason, status })
    await expect(service.recover({ operationId: operation.id, confirm: true })).rejects.toMatchObject({ reason: 'revision-conflict' })
    expect(await fs.readFile(path.join(root, '.codex/config.toml'), 'utf8')).toBe(config)

    await service.dispose()
    service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => undefined })
    expect((await service.inventory()).operations.find(item => item.id === operation.id)).toMatchObject({
      phase, activation: { status: 'not-applicable' }, hostCheck: { status: 'pending' }
    })
    expect(host.direct).toHaveBeenCalledOnce()
    expect(host.open).not.toHaveBeenCalled()
  })
  it('keeps an interrupted host-only check recoverable without replaying a candidate or activation', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    const plan = await service.plan({ targetId: row.id, revision: row.revision })
    const stage = { status: 'not-applicable', reason: null, checkedAt: null, details: [] }
    const pending = { ...stage, status: 'pending' }
    await write(`data/environment-updates/operations/${plan.id}/operation.json`, JSON.stringify({ id: plan.id, planId: plan.id, targetId: row.id, title: row.name, phase: 'checking', reason: null, startedAt: Date.now(), finishedAt: null, download: stage, candidate: stage, activation: stage, hostCheck: pending, activeSession: pending, changes: [] }))
    await service.dispose()
    service = new EnvironmentUpdateService({ homePath: root, userDataPath: path.join(root, 'data'), getProjects: () => [], getPreferences: () => environmentUpdatePreferencesSchema.parse({}), savePreferences: () => undefined })
    const restarted = await service.inventory()
    expect(restarted.operations.find(operation => operation.id === plan.id)).toMatchObject({ phase: 'recovery-pending', activation: { status: 'not-applicable' } })
    const recovered = await service.recover({ operationId: plan.id, confirm: true })
    expect(recovered.operations.find(operation => operation.id === plan.id)).toMatchObject({ phase: 'recovery-pending', activation: { status: 'not-applicable' }, hostCheck: { status: 'partial', reason: 'recovery-pending' } })
    expect(host.open).not.toHaveBeenCalled()
    expect(host.direct).not.toHaveBeenCalled()
  })
  it('refuses to attach a host pass to a concurrent target edit', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt'); if (!row) throw new Error('missing target')
    host.close.mockImplementation(async () => { await write('.agents/skills/prompt/SKILL.md', '---\nname: prompt\ndescription: A new user edit\n---\nNew text.\n'); return { status: 'passed', reason: null, checkedAt: Date.now(), details: [] } })
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'failed', reason: 'revision-conflict', hostCheck: { status: 'failed' } })
    expect(result.targets.find(target => target.id === row.id)?.hostCheck.status).not.toBe('passed')
  })
  it('invalidates an earlier host pass on later inventory source drift', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt'); if (!row) throw new Error('missing target')
    const first = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(first.targets.find(target => target.id === row.id)?.hostCheck.status).toBe('passed')
    await write('.agents/skills/prompt/SKILL.md', '---\nname: prompt\ndescription: Changed after check\n---\nUser edit.\n')
    const refreshed = await service.recheck({ targetId: row.id, revision: (await service.inventory()).targets.find(target => target.id === row.id)?.revision ?? row.revision, allowExecute: false }).catch(() => service.inventory())
    expect(refreshed.targets.find(target => target.id === row.id)?.hostCheck.status).not.toBe('passed')
  })
  it('binds complete skill assets when a reference changes during the host check', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    host.close.mockImplementationOnce(async () => { await write('.agents/skills/prompt/references/detail.md', 'Reference edited during native check'); return { status: 'passed', reason: null, checkedAt: Date.now(), details: [] } })
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.targets.find(target => target.id === row.id)?.revision).toBe(row.revision)
    expect(result.operations.at(-1)).toMatchObject({ phase: 'failed', reason: 'revision-conflict', hostCheck: { status: 'failed' } })
    expect(result.targets.find(target => target.id === row.id)?.hostCheck.status).not.toBe('passed')
  })
  it('invalidates complete skill evidence after a later reference-only edit without rewriting historical receipts', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    const first = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    await write('.agents/skills/prompt/references/detail.md', 'Reference edited after native check')
    await service.plan({ targetId: row.id, revision: row.revision })
    const current = await service.inventory()
    expect(current.targets.find(target => target.id === row.id)?.revision).toBe(row.revision)
    expect(current.targets.find(target => target.id === row.id)?.hostCheck.status).toBe('pending')
    expect(current.operations.at(-1)).toEqual(first.operations.at(-1))
  })
  it.each(['uninitialized', 'discovery-error'] as const)('does not promote %s MCP metadata to a host pass', async fault => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    host.open.mockImplementationOnce(async (input: McpProbeInput) => ({ request: async (method: string) => method === 'initialize'
      ? { userAgent: 'codex/0.160.0', codexHome: input.env?.CODEX_HOME }
      : { data: [{ name: 'selected', authStatus: 'unsupported', runtimeStatus: fault === 'uninitialized' ? null : 'connected', serverInfo: fault === 'uninitialized' ? null : { name: 'server', version: '2.0.0' }, tools: {}, toolsError: fault === 'discovery-error' ? 'TOKEN=fixture-secret' : null }], nextCursor: null }, notify: vi.fn(), close: host.close }))
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.targets.find(target => target.id === row.id)?.hostCheck.status).toBe(fault === 'uninitialized' ? 'partial' : 'failed')
    expect(result.operations.at(-1)?.phase).not.toBe('host-verified')
    expect(JSON.stringify(result)).not.toContain('fixture-secret')
  })
  it.each(['wrong-path', 'disabled'] as const)('rejects a %s skill despite matching name', async fault => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    host.open.mockImplementationOnce(async (input: McpProbeInput) => ({ request: async (method: string) => method === 'initialize'
      ? { userAgent: 'codex/0.160.0', codexHome: input.env?.CODEX_HOME }
      : { data: [{ cwd: input.cwd, skills: [{ name: 'prompt', enabled: fault !== 'disabled', path: fault === 'wrong-path' ? path.join(root, 'wrong/SKILL.md') : path.join(input.env?.HOME ?? '', '.agents/skills/prompt/SKILL.md') }], errors: [] }] }, notify: vi.fn(), close: host.close }))
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'failed', reason: fault === 'disabled' ? 'disabled' : 'missing' })
  })
  it('accepts the installed schema optional empty MCP cursor', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'selected'); if (!row) throw new Error('missing target')
    host.open.mockImplementationOnce(async (input: McpProbeInput) => ({ request: async (method: string) => method === 'initialize'
      ? { userAgent: 'codex/0.160.0', codexHome: input.env?.CODEX_HOME }
      : { data: [{ name: 'selected', authStatus: 'unsupported', runtimeStatus: 'connected', serverInfo: { name: 'server', version: '2.0.0' }, tools: {} }] }, notify: vi.fn(), close: host.close }))
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.targets.find(target => target.id === row.id)?.hostCheck.status).toBe('passed')
  })
  it('preserves a user replacement of the private HOME and reports its exact recovery path', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    let replaced = ''
    host.close.mockImplementationOnce(async () => {
      replaced = (host.open.mock.calls[0][0] as McpProbeInput).env?.HOME ?? ''
      await fs.rename(replaced, `${replaced}-preserved`); await fs.mkdir(replaced)
      await fs.writeFile(path.join(replaced, 'user-file'), 'do not remove')
      return { status: 'passed', reason: null, checkedAt: Date.now(), details: [] }
    })
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(await fs.readFile(path.join(replaced, 'user-file'), 'utf8')).toBe('do not remove')
    expect(result.operations.at(-1)).toMatchObject({ phase: 'recovery-pending', reason: 'recovery-pending' })
    expect(result.operations.at(-1)?.hostCheck.details).toContain(`private-home:${replaced}`)
  })
  it('retains a throwing host cleanup as recovery-pending rather than dropping ownership evidence', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    host.close.mockRejectedValueOnce(new Error('held child exit not observed'))
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'recovery-pending', reason: 'recovery-pending', hostCheck: { status: 'partial' } })
    expect(result.operations.at(-1)?.hostCheck.details.some(detail => detail.startsWith('private-home:'))).toBe(true)
  })
  it('retains cleanup failure as recovery-pending rather than a successful host', async () => {
    const row = (await service.inventory()).targets.find(row => row.name === 'prompt' && row.host === 'codex'); if (!row) throw new Error('missing target')
    host.close.mockResolvedValueOnce({ status: 'partial', reason: 'recovery-pending', checkedAt: Date.now(), details: [] })
    const result = await service.recheck({ targetId: row.id, revision: row.revision, allowExecute: true })
    expect(result.operations.at(-1)).toMatchObject({ phase: 'recovery-pending', reason: 'recovery-pending', hostCheck: { status: 'partial' } })
  })
})
