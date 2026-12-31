import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ManagedTerminalService } from './ManagedTerminalService'

// Isolated comparison only: never execute the user's global profile from a test run.
const enabled = process.platform === 'win32' && process.env.DEVHUB_TEST_OWNED_PTY === '1'
  && process.env.DEVHUB_PTY_NO_PROFILE === '1'

it.skipIf(!enabled)('proves isolated NoProfile idle -> same-shell Start-Sleep activity -> idle on one real owned Windows PTY', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'devhub-owned-pty-live-'))
  let output = ''
  const service = new ManagedTerminalService({
    ...(process.env.DEVHUB_PTY_NO_PROFILE === '1' ? {
      loadPty: async () => {
        const pty = await import('node-pty')
        return { spawn: (file, args, options) => pty.spawn(file, ['-NoProfile', ...(Array.isArray(args) ? args : [args])], options) }
      }
    } : {}),
    onOutput: event => { output = (output + event.data).slice(-8_000) }
  })
  const observations: Array<{ at: string; stage: string; work: ReturnType<typeof service.getOwnedWork> }> = []
  let pid: number | undefined
  let creationBefore: string | undefined
  let creationDuring: string | undefined
  let childObservation: { available: boolean; count?: number; reason?: string } | undefined
  let cleanupObservation: string | undefined
  const record = (stage: string) => {
    const work = service.getOwnedWork()
    observations.push({ at: new Date().toISOString(), stage, work })
    return work
  }
  const waitFor = async (check: () => boolean, timeout = 15_000) => {
    const deadline = Date.now() + timeout
    while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
    expect(check()).toBe(true)
  }
  let cleanup = false
  try {
    const created = await service.create({ cwd, shell: 'powershell', confirmedBy: 'opt-in-owned-pty-check' })
    expect(created.ok, JSON.stringify(created)).toBe(true)
    const session = created.session
    if (!session) throw new Error('Real PTY was not created')
    pid = session.pid
    const creation = () => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
    { timeout: 5_000, windowsHide: true, encoding: 'utf8' }).trim()
    creationBefore = creation()
    const initial = record('initial')
    if (initial.length) expect(initial[0].state).toBe('unknown')
    await waitFor(() => service.getOwnedWork().length === 0)
    record('idle-before')
    expect(service.list().sessions[0].status).toBe('running')
    expect(service.write({ sessionId: session.id, data:
      "[Console]::WriteLine('DH_BUILTIN:' + $PID + ':' + (Get-Command Start-Sleep -CommandType Cmdlet).CommandType); Start-Sleep -Seconds 6\r" }).ok).toBe(true)
    const submitted = record('submitted')
    expect(submitted).toHaveLength(1)
    expect(submitted[0].state).toBe('unknown')
    await waitFor(() => service.getOwnedWork()[0]?.state === 'active', 5_000)
    expect(record('active')[0].evidence).toBe('pty-lifecycle')
    await waitFor(() => output.includes(`DH_BUILTIN:${pid}:Cmdlet`), 2_000)
    creationDuring = creation()
    expect(creationDuring).toBe(creationBefore)
    try {
      const children = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" -OperationTimeoutSec 3 -ErrorAction Stop).Count`],
      { timeout: 5_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      const count = Number(children)
      if (!children || !Number.isSafeInteger(count) || count < 0) throw new Error('Invalid child-count response')
      childObservation = { available: true, count }
    } catch (error) {
      childObservation = { available: false, reason: error instanceof Error ? error.message.slice(0, 1_000) : String(error) }
    }
    if (childObservation.available) expect(childObservation.count).toBe(0)
    record('builtin-command-after-reference')
    await waitFor(() => service.getOwnedWork().length === 0)
    record('idle-after')
    expect(service.list().sessions[0]).toMatchObject({ id: session.id, pid, status: 'running' })
    expect((await service.close({ sessionId: session.id, confirmedBy: 'opt-in-owned-pty-check' })).ok).toBe(true)
    expect(record('closed')).toEqual([])
    expect(service.list().sessions[0].status).toBe('exited')
    cleanup = true
  } finally {
    await service.dispose()
    await rm(cwd, { recursive: true, force: true })
    if (pid) {
      try {
        cleanupObservation = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `try { (Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o') } catch { if ($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId*') { 'missing' } else { throw } }`],
        { timeout: 5_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      } catch (error) { cleanupObservation = `unavailable: ${error instanceof Error ? error.message.slice(0, 500) : String(error)}` }
    }
    if (process.env.DEVHUB_PTY_RECEIPT) await writeFile(process.env.DEVHUB_PTY_RECEIPT,
      JSON.stringify({ pid, creationBefore, creationDuring, childObservation, cleanup, cleanupObservation, observations, output,
        noProfileComparison: process.env.DEVHUB_PTY_NO_PROFILE === '1', realNodePty: true,
        disposed: service.getOwnedWork().length === 0 }, null, 2) + '\n')
    if (pid) expect(cleanupObservation).toBe('missing')
  }
}, 45_000)
