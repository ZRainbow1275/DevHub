import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import type { ProcessInfo } from '@shared/types-extended'
import { processUnifiedViewModelSchema } from '@shared/schemas/system-monitor'
import { ProcessHistoryStore } from './ProcessHistoryStore'
import { ProcessHistorySampler } from './ProcessHistorySampler'
import { SystemProcessScanner } from './SystemProcessScanner'

const observationSchema = z.object({
  pid: z.number(), name: z.string(), path: z.string().nullable(),
  cpuSeconds: z.number().nullable(), workingSetBytes: z.number().nullable(),
  creation: z.string().nullable(), threads: z.number().nullable(), handles: z.number().nullable()
})
const rawSchema = z.object({
  pid: z.number(), ppid: z.number(), name: z.string(), commandLine: z.string(),
  workingDir: z.string(), memoryMB: z.number(), cpuPercent: z.number(), startTimeReal: z.number().optional(),
  measurementAvailability: z.object({ cpu: z.boolean(), memory: z.boolean() }).strict()
})
const enabled = process.platform === 'win32' && process.env.DEVHUB_TEST_WINDOWS_MEASUREMENTS === '1'

it.skipIf(!enabled)('records real targeted cold/warm Get-Process measurements through the production parser and VM schema', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'devhub-measurement-live-'))
  const store = new ProcessHistoryStore(join(cwd, 'history.sqlite'))
  const scanner = new SystemProcessScanner(undefined, undefined, new ProcessHistorySampler(store))
  const parse = Reflect.get(scanner, 'parseFallbackProcessCsv')
  if (typeof parse !== 'function') throw new Error('Production fallback parser missing')
  const sampled = Reflect.get(scanner, 'cpuSampledGenerations')
  if (!(sampled instanceof Set)) throw new Error('Production sampling proof missing')
  const samples: unknown[] = []
  let ownCreation: string | null = null
  let coldWarmContractVerified = false
  const query = () => {
    const startedAt = new Date().toISOString()
    const script = `$ErrorActionPreference='Stop'
$targets = @(Get-Process -Id ${process.pid} -ErrorAction Stop)
$restricted = @(Get-Process -Name vmware-authd -ErrorAction SilentlyContinue | Select-Object -First 1)
$targets += $restricted
$rows = @(foreach ($p in $targets) {
  $cpu=$null; $rss=$null; $creation=$null; $path=$null; $threads=$null; $handles=$null
  try { $cpu=$p.CPU } catch {}
  try { $rss=$p.WorkingSet64 } catch {}
  try { $creation=$p.StartTime.ToUniversalTime().ToString('o') } catch {}
  try { $path=$p.Path } catch {}
  try { $threads=$p.Threads.Count } catch {}
  try { $handles=$p.HandleCount } catch {}
  @{ pid=$p.Id; name=$p.ProcessName; path=$path; cpuSeconds=$cpu; workingSetBytes=$rss; creation=$creation; threads=$threads; handles=$handles }
})
ConvertTo-Json -InputObject $rows -Compress`
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 5_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { startedAt, endedAt: new Date().toISOString(), rows: observationSchema.array().parse(JSON.parse(output)) }
  }
  const cell = (value: string | number | null) => `"${String(value ?? '').replaceAll('"', '""')}"`
  try {
    for (const phase of ['cold', 'warm'] as const) {
      if (phase === 'warm') await new Promise(resolve => setTimeout(resolve, 1_000))
      const observed = query()
      const csv = ['"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"',
        ...observed.rows.map(row => [row.pid, row.name, row.path, row.workingSetBytes, row.cpuSeconds, row.path, row.creation].map(cell).join(','))].join('\n')
      const raw = rawSchema.array().parse(parse.call(scanner, csv))
      const projected = raw.map(row => {
        // Same measurement/identity assignments as scan(); no scan, owner query, ports or provider is started.
        const info: ProcessInfo = { pid: row.pid, ppid: row.ppid, name: row.name, command: row.commandLine,
          cpu: row.cpuPercent, memory: row.memoryMB, startTime: row.startTimeReal ?? Date.now(),
          startTimeReal: row.startTimeReal, status: 'running', type: 'other', workingDir: row.workingDir }
        info.measurementAvailability = row.measurementAvailability
        const vm = processUnifiedViewModelSchema.parse(scanner.toUnifiedViewModel(info))
        return { pid: row.pid, processStartedAt: row.startTimeReal ?? null,
          cpuSamplingProven: sampled.has(`${row.pid}:${row.startTimeReal}`), vm,
          measurementAvailabilityInVM: 'unavailableFields' in vm || 'measurementAvailability' in vm }
      })
      samples.push({ phase, ...observed, raw, projected, ports: 'not-observed-no-port-provider',
        cpuBasis: 'cumulative CPU seconds -> same-generation delta / elapsed / logical cores',
        memoryBasis: 'RSS WorkingSet64 bytes -> rounded MB, not private/commit/VMS' })
      expect(observed.rows.some(row => row.pid === process.pid)).toBe(true)
      const ownObserved = observed.rows.find(row => row.pid === process.pid)
      if (!ownObserved?.creation) throw new Error('Owned reference generation unreadable')
      if (phase === 'cold') ownCreation = ownObserved.creation
      else expect(ownObserved.creation).toBe(ownCreation)
      if (phase === 'cold') {
        const own = projected.find(row => row.pid === process.pid)
        if (!own) throw new Error('Owned reference projection missing')
        expect(own.cpuSamplingProven).toBe(false)
        expect(own.vm.measurementAvailability?.cpu).toBe(false)
        expect(own.vm.measurementAvailability?.memory).toBe(true)
      } else {
        const own = projected.find(row => row.pid === process.pid)
        if (!own) throw new Error('Owned warm projection missing')
        expect(own.cpuSamplingProven).toBe(true)
        expect(own.vm.measurementAvailability?.cpu).toBe(true)
        coldWarmContractVerified = true
      }
      for (const row of projected) {
        if (row.processStartedAt === null) expect(row.vm.measurementAvailability?.cpu).toBe(false)
      }
    }
  } finally {
    store.close()
    await rm(cwd, { recursive: true, force: true })
    if (process.env.DEVHUB_MEASUREMENT_RECEIPT) await writeFile(process.env.DEVHUB_MEASUREMENT_RECEIPT,
      JSON.stringify({ generatedAt: new Date().toISOString(), ownPid: process.pid, samples,
        scope: 'targeted real Get-Process -> production parser -> measurement projection -> production VM/schema; no GUI or full scanner',
        coldWarmContractVerified }, null, 2) + '\n')
  }
}, 20_000)
