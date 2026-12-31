import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as TOML from '@iarna/toml'
import { z } from 'zod'
import type { UpdateCheck } from '@shared/schemas/environment-update'
import { redactLogMessage } from '@shared/utils/logRedactor'
import type { InternalUpdateTarget } from './inventory'
import { check, readText, record, text, exists, hash, snapshotTree, copySnapshot, within, UpdateError, reasonOf } from './common'
import { privateDirectory } from './accessControl'
import { parseConfig } from './configDocument'
import { stdioTransport } from './McpProbe'

const HOST_CONFIG = {
  cli_auth_credentials_store: 'file', mcp_oauth_credentials_store: 'file',
  analytics: { enabled: false }, feedback: { enabled: false },
  features: { apps: false, plugins: false, daemon_auto_start: false }
}
export function codexHostReview(target: InternalUpdateTarget): string[] {
  if (target.view.host !== 'codex' || !['mcp', 'skill'].includes(target.view.kind)) return []
  return ['Codex isolated fresh host: selected entry/complete skill assets only; temporary private HOME',
    'executable: installed npm @openai/codex native binary (no PATH wrapper); argv: --no-daemon app-server --strict-config --stdio',
    target.view.kind === 'mcp' ? `mcpServerStatus/list(serverName=${target.view.name}); initialized server metadata and catalog, no tools/call` : 'skills/list(forceReload=true); exact copied asset path and enabled status, no skill scripts',
    'No original auth/config/session loading, model turn, business tool, browser or external restart',
    'Fresh host success does not reconnect the original active session; unsupported native/protocol remains pending']
}
async function nativeCodex(): Promise<{ executable: string; version: string }> {
  // Never execute PATH shell wrappers: they can read auth stores or launch unrelated services.
  if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.APPDATA) throw new UpdateError('native-resolver-required')
  const root = path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex')
  if (!(await exists(path.join(root, 'package.json')))) throw new UpdateError('native-resolver-required')
  const metadata = record(JSON.parse(await readText(path.join(root, 'package.json'), 256 * 1024)))
  if (metadata.name !== '@openai/codex' || !text(metadata.version)) throw new UpdateError('native-resolver-required')
  const suffix = path.join('vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
  for (const file of [path.join(root, 'node_modules', '@openai', 'codex-win32-x64', suffix), path.join(root, suffix)]) {
    if (await exists(file) && (await fs.stat(file)).isFile()) return { executable: await fs.realpath(file), version: String(metadata.version) }
  }
  throw new UpdateError('native-resolver-required')
}
const initializeSchema = z.object({ codexHome: z.string(), userAgent: z.string() })
const mcpSchema = z.object({ data: z.array(z.object({ name: z.string(), authStatus: z.string(), runtimeStatus: z.string().nullable().optional(),
  serverInfo: z.object({ name: z.string(), version: z.string() }).nullable().optional(), tools: z.record(z.string(), z.unknown()), toolsError: z.string().nullable().optional() })).max(1), nextCursor: z.string().nullable().optional() })
const skillsSchema = z.object({ data: z.array(z.object({ cwd: z.string(), skills: z.array(z.object({ name: z.string(), path: z.string(), enabled: z.boolean() })).max(10000), errors: z.array(z.object({ path: z.string() })).max(10000) })).max(1) })

export async function checkCodexHost(target: InternalUpdateTarget, scratchRoot: string, operationId: string, signal: AbortSignal): Promise<UpdateCheck> {
  if (target.view.host !== 'codex' || !['mcp', 'skill'].includes(target.view.kind)) return check('pending', 'host-check-pending')
  if (target.helper || target.view.linked || target.view.scope === 'plugin') return check('pending', target.helper ? 'wrapper-unsupported' : 'external-update-required')
  if (target.view.kind === 'mcp' && target.view.transport !== 'stdio') return check('pending', 'unsupported-transport')
  if (!z.string().uuid().safeParse(operationId).success) return check('failed', 'path-rejected')
  const home = path.join(path.resolve(scratchRoot), operationId); const codexHome = path.join(home, '.codex'); const cwd = path.join(home, 'workspace')
  let homeIdentity: { dev: bigint; ino: bigint } | undefined
  let transport: Awaited<ReturnType<typeof stdioTransport>> | undefined
  let result = check('pending', 'host-check-pending')
  try {
    if (signal.aborted) throw new UpdateError('cancelled')
    const native = await nativeCodex()
    await fs.mkdir(scratchRoot, { recursive: true, mode: 0o700 })
    if ((await fs.lstat(scratchRoot)).isSymbolicLink() || path.resolve(await fs.realpath(scratchRoot)) !== path.resolve(scratchRoot)) throw new UpdateError('path-rejected')
    await fs.mkdir(home, { mode: 0o700 })
    const stat = await fs.lstat(home, { bigint: true }); homeIdentity = { dev: stat.dev, ino: stat.ino }
    await privateDirectory(home, signal)
    await fs.mkdir(codexHome); await fs.mkdir(cwd)
    const config: Record<string, unknown> = { ...HOST_CONFIG }
    let assetPath: string | undefined
    let assetHash: string | undefined
    if (target.view.kind === 'mcp') {
      if (!target.configFile || !target.locator) throw new UpdateError('missing')
      let entry = parseConfig(await readText(target.configFile), 'toml')
      for (const key of target.locator) entry = record(entry[key])
      const basename = path.basename(String(entry.command ?? '').replace(/\\/g, '/')).replace(/\.(cmd|exe)$/i, '').toLowerCase()
      if (!basename || /^(cmd|powershell|pwsh|bash|sh|npx|npm|pnpm|uvx|pipx)$/.test(basename) || /\.cmd$/i.test(String(entry.command))) throw new UpdateError('wrapper-unsupported')
      config.mcp_servers = { [target.view.name]: { ...entry, cwd: text(entry.cwd) ?? target.cwd } }
    } else {
      if (!target.asset) throw new UpdateError('missing')
      const snapshot = await snapshotTree(target.asset)
      if (snapshot.entries.some(entry => entry.kind === 'link')) throw new UpdateError('linked-asset')
      assetHash = snapshot.hash
      assetPath = path.join(home, '.agents', 'skills', path.basename(target.asset), 'SKILL.md')
      await copySnapshot(target.asset, path.dirname(assetPath), snapshot)
      if ((await snapshotTree(path.dirname(assetPath))).hash !== snapshot.hash || (await snapshotTree(target.asset)).hash !== snapshot.hash) throw new UpdateError('revision-conflict')
    }
    const bytes = TOML.stringify(config as TOML.JsonMap)
    await fs.writeFile(path.join(codexHome, 'config.toml'), bytes, { flag: 'wx', mode: 0o600 })
    transport = await stdioTransport({ transport: 'stdio', command: native.executable, args: ['--no-daemon', 'app-server', '--strict-config', '--stdio'], cwd,
      env: { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, APPDATA: path.join(home, 'appdata'), LOCALAPPDATA: path.join(home, 'localappdata') } }, signal, 'codex')
    const initialized = initializeSchema.parse(await transport.request('initialize', { clientInfo: { name: 'devhub_host_check', version: '1' } }))
    if (path.resolve(initialized.codexHome) !== path.resolve(codexHome)) throw new UpdateError('path-rejected')
    await transport.notify('initialized')
    const details = [`Codex isolated fresh host: ${native.version}`, `native:${native.executable}`, `native-pid:${transport.pid ?? 'unavailable'}`, `config-sha256:${hash(bytes)}`, 'Original active session: not reconnected; no model turn/tool/script execution']
    if (target.view.kind === 'mcp') {
      const status = mcpSchema.parse(await transport.request('mcpServerStatus/list', { serverName: target.view.name, limit: 1, detail: 'toolsAndAuthOnly' }, 12000))
      const server = status.data[0]
      if (!server || server.name !== target.view.name || status.nextCursor != null) throw new UpdateError('correlation-error')
      if (server.runtimeStatus === 'authenticationRequired' || server.authStatus === 'notLoggedIn') throw new UpdateError('auth-required')
      if (server.toolsError || server.runtimeStatus === 'failed' || server.runtimeStatus === 'cancelled') throw new UpdateError('rpc-error')
      if (!server.serverInfo || server.runtimeStatus && server.runtimeStatus !== 'connected') result = check('partial', 'host-check-pending', details)
      else result = check('passed', null, [...details, `mcpServerStatus/list:${server.name}`, `initialized-server:${server.serverInfo.name}@${server.serverInfo.version}`, `tools:${Object.keys(server.tools).length}`])
    } else {
      const listed = skillsSchema.parse(await transport.request('skills/list', { cwds: [cwd], forceReload: true }))
      const page = listed.data[0]
      if (!page || path.resolve(page.cwd) !== path.resolve(cwd)) throw new UpdateError('correlation-error')
      const selected = page.skills.find(skill => assetPath && path.resolve(skill.path) === path.resolve(assetPath))
      if (page.errors.some(error => assetPath && path.resolve(error.path) === path.resolve(assetPath))) throw new UpdateError('parse-error')
      if (!selected || selected.name !== target.view.name) throw new UpdateError('missing')
      if (!selected.enabled) throw new UpdateError('disabled')
      result = check('passed', null, [...details, `skills/list:${selected.name}`, `target-asset-sha256:${assetHash}`, 'Exact complete asset discovered and enabled; no script was executed'])
    }
  } catch (error) {
    const reason = error instanceof z.ZodError ? 'protocol-error' : reasonOf(error)
    result = check(reason === 'native-resolver-required' ? 'pending' : 'failed', reason)
  }
  finally {
    const cleanup = transport ? await transport.close().catch(() => check('partial', 'recovery-pending')) : check('passed')
    // Delete only this private UUID directory after the held host (and its owned children) exits.
    const recovery = (detail: string): void => { result = check('partial', 'recovery-pending', [...result.details, detail, `private-home:${home}`, ...homeIdentity ? [`private-home-identity:${homeIdentity.dev}:${homeIdentity.ino}`] : []]) }
    if (cleanup.status !== 'passed') recovery(`owned-host-cleanup:${cleanup.status}`)
    else if (homeIdentity) {
      try {
        const actual = await fs.lstat(home, { bigint: true })
        if (within(scratchRoot, home) && path.dirname(home) === path.resolve(scratchRoot) && actual.isDirectory() && !actual.isSymbolicLink() && actual.dev === homeIdentity.dev && actual.ino === homeIdentity.ino && path.resolve(await fs.realpath(home)) === path.resolve(home)) await fs.rm(home, { recursive: true, force: true })
        else recovery('Private host directory cleanup pending; preserve changed identity')
      } catch { recovery('Private host directory cleanup pending; preserve changed identity') }
    }
  }
  result.details = result.details.map(redactLogMessage)
  return result
}
