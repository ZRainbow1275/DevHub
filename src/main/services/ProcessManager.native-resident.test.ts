import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project } from '@shared/types'
import { expect, it, vi } from 'vitest'
import { ProcessManager } from './ProcessManager'

// Exercise the original project entry point without opening a Windows console during unit runs.
it.skipIf(process.platform === 'win32')('waits for a real owned project and its final output before allowing resident handoff', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'devhub-project-handoff-'))
  const releaseFile = join(cwd, 'finish-request')
  const manager = new ProcessManager()
  const logs: string[] = []
  const unsubscribe = manager.onLog('fixture-owner', entry => { logs.push(entry.message) })
  const project: Project = {
    id: 'fixture-owner', name: 'Resident handoff fixture', path: cwd, scripts: ['dev'],
    defaultScript: 'dev', projectType: 'npm', tags: [], status: 'stopped', createdAt: 1, updatedAt: 1
  }
  try {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'resident-handoff-fixture', private: true, scripts: { dev: 'node run.cjs' } }))
    await writeFile(join(cwd, 'run.cjs'), `const fs = require('node:fs');
console.log('fixture-ready');
const deadline = Date.now() + 7000;
const timer = setInterval(() => {
  if (fs.existsSync('finish-request')) { console.log('fixture-last-output'); clearInterval(timer); }
  else if (Date.now() >= deadline) { clearInterval(timer); process.exitCode = 2; }
}, 25);`)
    const starting = manager.start(project, 'dev')
    expect(manager.holdDrainedProjects()).toBeNull()
    await starting
    await vi.waitFor(() => expect(logs).toContain('fixture-ready'), { timeout: 4000 })
    expect(manager.getOwnedWork()).toMatchObject([{ state: 'active', evidence: 'owned-child' }])
    expect(manager.holdDrainedProjects()).toBeNull()
    await writeFile(releaseFile, '', { flag: 'wx' })
    let release: (() => void) | undefined
    await vi.waitFor(() => {
      release ??= manager.holdDrainedProjects() ?? undefined
      expect(release).toBeTypeOf('function')
    }, { timeout: 4000 })
    try {
      expect(logs).toContain('fixture-last-output')
      expect(manager.isRunning(project.id)).toBe(false)
      await expect(manager.start(project, 'dev')).rejects.toThrow('E_WORKBENCH_RESIDENT_HANDOFF')
    } finally { release?.() }
  } finally {
    unsubscribe()
    await rm(cwd, { recursive: true, force: true })
  }
}, 12000)
