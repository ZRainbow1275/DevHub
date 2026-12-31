import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SystemProcessScanner } from '../SystemProcessScanner'
import {
  buildWtPidResolverScript,
  ExternalTerminalLauncher,
  isTerminalPathPresent,
  isDirectAttachableTerminalKind,
  parseWtResolverPid,
  resolveWin32SpawnOptions,
  type WtAttachablePidResolverInput
} from './ExternalTerminalLauncher'
import { cleanupProcessTree, delay, matchingLiveCliProcessIds } from './liveBenchSupport'

function makeLauncher(overrides: Partial<ConstructorParameters<typeof ExternalTerminalLauncher>[0]> = {}) {
  const auditDir = mkdtempSync(join(tmpdir(), 'devhub-launch-'))
  const spawned: Array<{ command: string; args: string[]; cwd: string; env: Record<string, string>; creationFlags: number; windowsVerbatimArguments: boolean }> = []
  const wtResolverCalls: WtAttachablePidResolverInput[] = []
  const wtPidResolver = overrides.wtPidResolver ?? (async (input: WtAttachablePidResolverInput) => {
    wtResolverCalls.push(input)
    return null
  })
  const launcher = new ExternalTerminalLauncher({
    auditDir,
    processEnv: { PATH: 'C:/bin', SystemRoot: 'C:/Windows', LOCALAPPDATA: 'C:/Users/x/AppData/Local' },
    now: () => 1700000000000,
    // Pretend wt + powershell + cmd exist.
    fileExists: (p: string) => /wt\.exe|powershell\.exe|cmd\.exe|conhost\.exe/.test(p),
    pathDirs: () => ['C:/bin'],
    spawner: async (command, args, options) => {
      spawned.push({
        command,
        args,
        cwd: options.cwd,
        env: options.env,
        creationFlags: options.creationFlags,
        windowsVerbatimArguments: options.windowsVerbatimArguments
      })
      return { pid: 4321 }
    },
    wtPidResolver,
    ...overrides
  })
  return { launcher, auditDir, spawned, wtResolverCalls }
}

// Win32 CreateProcess flags the launcher requests so the launched terminal owns an attachable console.
const CREATE_NEW_CONSOLE = 0x00000010
const CREATE_NEW_PROCESS_GROUP = 0x00000200

function fakeTerminalPathStat(input: { file?: boolean; symlink?: boolean }) {
  return {
    isFile: () => input.file === true,
    isSymbolicLink: () => input.symlink === true
  }
}

const baseSpec = {
  id: '00000000-0000-4000-8000-000000000abc',
  toolType: 'claude-code' as const,
  bin: 'claude',
  args: ['--model', 'opus'],
  cwd: 'C:/work/proj',
  env: { CLAUDE_CONFIG_DIR: 'C:/cfg' },
  terminalKind: 'wt' as const,
  title: 'claude-proj',
  audit: { profileId: 'p1', tabId: 't1', confirmedBy: 'user-explicit' }
}

describe('resolveWin32SpawnOptions (U7: creationFlags are honoured, not discarded)', () => {
  it('maps CREATE_NEW_CONSOLE|CREATE_NEW_PROCESS_GROUP to detached:true + windowsHide:false on win32', () => {
    // New console MUST keep windowsHide false (else Node adds CREATE_NO_WINDOW and the launched terminal has
    // no attachable console for ConsoleBridge.AttachConsole); new process group MUST set detached.
    const opts = resolveWin32SpawnOptions(CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP, 'win32')
    expect(opts).toEqual({ detached: true, windowsHide: false })
  })

  it('keeps windowsHide:false whenever a new console is requested (attachable-console invariant)', () => {
    expect(resolveWin32SpawnOptions(CREATE_NEW_CONSOLE, 'win32')).toEqual({ detached: true, windowsHide: false })
  })

  it('a new process group alone still detaches but may hide (no console requested)', () => {
    expect(resolveWin32SpawnOptions(CREATE_NEW_PROCESS_GROUP, 'win32')).toEqual({ detached: true, windowsHide: true })
  })

  it('detaches on POSIX too so the child outlives DevHub (console flags are no-ops)', () => {
    expect(resolveWin32SpawnOptions(CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP, 'linux')).toEqual({
      detached: true,
      windowsHide: false
    })
  })
})

describe('ExternalTerminalLauncher.detectTerminals', () => {
  it('returns terminals with the first available marked default', () => {
    const { launcher } = makeLauncher()
    const result = launcher.detectTerminals()
    expect(result.terminals.map(t => t.kind)).toEqual(['wt', 'pwsh', 'powershell', 'cmd', 'conhost'])
    // wt is available via PATH (fileExists matches wt.exe), so it is default.
    expect(result.defaultKind).toBe('wt')
    const wt = result.terminals.find(t => t.kind === 'wt')
    expect(wt?.available).toBe(true)
    expect(wt?.isDefault).toBe(true)
    // pwsh not matched by fileExists -> unavailable, not default.
    expect(result.terminals.find(t => t.kind === 'pwsh')?.available).toBe(false)
  })
})

describe('isTerminalPathPresent', () => {
  it('accepts regular filesystem hits', () => {
    expect(isTerminalPathPresent('C:/Windows/System32/cmd.exe', {
      exists: () => true,
      lstat: () => fakeTerminalPathStat({})
    })).toBe(true)
  })

  it('accepts WindowsApps app execution aliases that lstat as symlinks even when stat/exists fails', () => {
    expect(isTerminalPathPresent('C:/Users/me/AppData/Local/Microsoft/WindowsApps/wt.exe', {
      exists: () => false,
      lstat: () => fakeTerminalPathStat({ symlink: true })
    })).toBe(true)
  })

  it('rejects paths when neither stat nor lstat proves a launchable terminal candidate', () => {
    expect(isTerminalPathPresent('C:/missing/wt.exe', {
      exists: () => false,
      lstat: () => {
        throw new Error('ENOENT')
      }
    })).toBe(false)
    expect(isTerminalPathPresent('C:/not-a-terminal/wt.exe', {
      exists: () => false,
      lstat: () => fakeTerminalPathStat({})
    })).toBe(false)
  })
})

describe('ExternalTerminalLauncher.launch', () => {
  it('spawns via the resolved terminal and writes an NDJSON audit line', async () => {
    const { launcher, auditDir, spawned } = makeLauncher()
    const result = await launcher.launch(baseSpec)
    expect(result.ok).toBe(true)
    // wt.exe is only the raw launcher process; do not expose it as a ConsoleBridge-attachable pid.
    expect(result.pid).toBeUndefined()
    expect(result.terminalPid).toBe(4321)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args).toContain('new-tab')
    expect(spawned[0].windowsVerbatimArguments).toBe(false)
    expect(spawned[0].args.some(arg => arg.endsWith('cmd.exe'))).toBe(true)
    expect(spawned[0].args.join(' ')).toContain('DEVHUB_LAUNCH_ID=00000000-0000-4000-8000-000000000abc')
    expect(spawned[0].env.CLAUDE_CONFIG_DIR).toBe('C:/cfg')
    expect(spawned[0].env.FORCE_COLOR).toBe('1')

    const auditPath = join(auditDir, 'terminal-launch.ndjson')
    expect(existsSync(auditPath)).toBe(true)
    const line = JSON.parse(readFileSync(auditPath, 'utf8').trim())
    expect(line.event).toBe('terminal_launch')
    expect(line.toolType).toBe('claude-code')
    expect(line.profileId).toBe('p1')
    expect(line.pid).toBe(4321)
    expect(line.terminalPid).toBe(4321)
    expect(line.attachablePid).toBeNull()
    expect(line.ok).toBe(true)
  })

  it('resolves a bare Windows CLI name through PATHEXT instead of an earlier extensionless POSIX shim', async () => {
    const { launcher, spawned } = makeLauncher({
      processEnv: {
        PATH: 'C:/shim-bin',
        PATHEXT: '.EXE;.BAT;.CMD',
        SystemRoot: 'C:/Windows',
        LOCALAPPDATA: 'C:/Users/x/AppData/Local'
      },
      platform: 'win32',
      pathDirs: () => ['C:/shim-bin'],
      fileExists: path => /wt\.exe|powershell\.exe|cmd\.exe|conhost\.exe/i.test(path) || /codex\.BAT$/i.test(path)
    })

    const result = await launcher.launch({ ...baseSpec, bin: 'codex' })

    expect(result.ok).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].args.join(' ')).toContain('codex.BAT')
  })

  it('returns the wt tab-shell pid when the resolver proves an attachable pid', async () => {
    const calls: WtAttachablePidResolverInput[] = []
    const { launcher } = makeLauncher({
      wtPidResolver: async (input) => {
        calls.push(input)
        return 7777
      }
    })
    const result = await launcher.launch(baseSpec)

    expect(result.ok).toBe(true)
    expect(result.pid).toBe(7777)
    expect(result.terminalPid).toBe(4321)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.launchMarker).toBe(baseSpec.id)
    expect(calls[0]?.terminalPid).toBe(4321)
    expect(calls[0]?.launchedAt).toBe(1700000000000)
    expect(calls[0]?.timeoutMs).toBe(15_000)
  })

  it('keeps wt non-attachable when the resolver fails or returns null', async () => {
    const { launcher } = makeLauncher({
      wtPidResolver: async () => {
        throw new Error('resolver unavailable')
      }
    })
    const result = await launcher.launch(baseSpec)

    expect(result.ok).toBe(true)
    expect(result.pid).toBeUndefined()
    expect(result.terminalPid).toBe(4321)
  })

  it('does not call the wt resolver for direct-attachable terminal kinds', async () => {
    const { launcher, wtResolverCalls } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, terminalKind: 'cmd' })

    expect(result.ok).toBe(true)
    expect(result.pid).toBe(4321)
    expect(result.terminalPid).toBe(4321)
    expect(wtResolverCalls).toHaveLength(0)
  })

  it('passes the CREATE_NEW_CONSOLE|CREATE_NEW_PROCESS_GROUP intent to the spawner (U7: flags not discarded)', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch(baseSpec)
    expect(result.ok).toBe(true)
    expect(spawned).toHaveLength(1)
    // The launcher must request a NEW attachable console + new process group for the launched terminal so
    // ConsoleBridge.AttachConsole(pid) can target it. Previously this was silently `void`-ed.
    expect(spawned[0].creationFlags & CREATE_NEW_CONSOLE).toBe(CREATE_NEW_CONSOLE)
    expect(spawned[0].creationFlags & CREATE_NEW_PROCESS_GROUP).toBe(CREATE_NEW_PROCESS_GROUP)
    // And that requested intent maps to detached:true + windowsHide:false (the attachable-console invariant).
    expect(resolveWin32SpawnOptions(spawned[0].creationFlags, 'win32')).toEqual({ detached: true, windowsHide: false })
  })

  it('rejects shell metacharacters in args before spawning', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, args: ['--model', 'opus; rm -rf /'] })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('rejects a bare quote in untrusted args before the wt cmd composite is built', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, args: ['--model', 'opus" --dangerously-skip-permissions "'] })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('REJECTS a danger flag that arrives via untrusted args (allowlist backstop, 03-spec §5.1)', async () => {
    const { launcher, spawned } = makeLauncher()
    // danger flag smuggled into the untrusted args channel (e.g. via tab.extraArgs free-text) must NOT
    // pass through — the launcher allowlist now backstops it regardless of provenance.
    const result = await launcher.launch({ ...baseSpec, args: ['--dangerously-skip-permissions'] })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('appends danger flags only from the trusted trustedDangerArgs channel', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, args: ['--model', 'opus'], trustedDangerArgs: ['--dangerously-skip-permissions'] })
    expect(result.ok).toBe(true)
    // final argv = validated untrusted args + appended trusted danger flag.
    const commandLine = spawned[0].args.join(' ')
    expect(commandLine).toContain('--model')
    expect(commandLine).toContain('--dangerously-skip-permissions')
  })

  it('REJECTS a non-danger / metacharacter token smuggled into trustedDangerArgs', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, args: [], trustedDangerArgs: ['rm -rf /; echo hacked'] })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('returns terminal-not-found when the kind is unavailable', async () => {
    const { launcher } = makeLauncher({ fileExists: () => false })
    const result = await launcher.launch(baseSpec)
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('terminal-not-found')
  })

  // BLOCKER regression (finding #00): spec.bin / spec.cwd are renderer-controlled and reach the cmd /K
  // composite (and PowerShell -Command) in the SAME shell-hosted string as args. Without a backstop a
  // metacharacter token closes the quote and runs an arbitrary command separator -> command injection AND
  // danger-flag double-gate bypass. They must be rejected before any spawn, for every terminalKind.
  it('REJECTS a command-injection payload in bin on the cmd path (errorKind arg-rejected, never spawns)', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, terminalKind: 'cmd', bin: 'x" & calc & "' })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(result.error).toContain('bin')
    expect(spawned).toHaveLength(0)
  })

  it('REJECTS a danger flag smuggled via bin (double-gate bypass) on the cmd path', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, terminalKind: 'cmd', bin: 'claude" --dangerously-skip-permissions "' })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('REJECTS a command-injection payload in cwd on the cmd path (quote/ampersand break-out)', async () => {
    const { launcher, spawned } = makeLauncher()
    const result = await launcher.launch({ ...baseSpec, terminalKind: 'cmd', cwd: 'x" & calc & "' })
    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('arg-rejected')
    expect(result.error).toContain('cwd')
    expect(spawned).toHaveLength(0)
  })

  it('REJECTS a cwd containing a bare quote or ampersand (PowerShell path too)', async () => {
    const { launcher, spawned } = makeLauncher()
    const quoted = await launcher.launch({ ...baseSpec, terminalKind: 'powershell', cwd: 'C:/work"proj' })
    expect(quoted.ok).toBe(false)
    expect(quoted.errorKind).toBe('arg-rejected')
    const amp = await launcher.launch({ ...baseSpec, terminalKind: 'powershell', cwd: 'C:/work & evil' })
    expect(amp.ok).toBe(false)
    expect(amp.errorKind).toBe('arg-rejected')
    expect(spawned).toHaveLength(0)
  })

  it('still launches legitimate Windows cwd and argv paths with backslashes and spaces', async () => {
    const { launcher, spawned } = makeLauncher()
    const windowsPath = 'C:\\Users\\me\\My Project'
    const result = await launcher.launch({
      ...baseSpec,
      terminalKind: 'cmd',
      bin: 'claude',
      cwd: windowsPath,
      args: ['--add-dir', windowsPath]
    })
    expect(result.ok).toBe(true)
    expect(result.pid).toBe(4321)
    expect(result.terminalPid).toBe(4321)
    expect(spawned).toHaveLength(1)
    expect(spawned[0].cwd).toBe(windowsPath)
    expect(spawned[0].windowsVerbatimArguments).toBe(true)
    expect(spawned[0].args[1]).toContain(`"--add-dir" "${windowsPath}"`)
  })
})

describe('isDirectAttachableTerminalKind', () => {
  it('treats wt as a wrapper until a real tab-shell resolver supplies a pid', () => {
    expect(isDirectAttachableTerminalKind('wt')).toBe(false)
    expect(isDirectAttachableTerminalKind('cmd')).toBe(true)
    expect(isDirectAttachableTerminalKind('powershell')).toBe(true)
    expect(isDirectAttachableTerminalKind('pwsh')).toBe(true)
    expect(isDirectAttachableTerminalKind('conhost')).toBe(true)
  })
})

describe('parseWtResolverPid', () => {
  it('extracts the process id from PowerShell ConvertTo-Json output', () => {
    expect(parseWtResolverPid('{"ProcessId":7777,"Name":"cmd.exe"}')).toBe(7777)
    expect(parseWtResolverPid('[{"ProcessId":7777,"Name":"cmd.exe"}]')).toBe(7777)
  })

  it('returns null for empty, null, malformed, duplicate, or invalid pid output', () => {
    expect(parseWtResolverPid('')).toBeNull()
    expect(parseWtResolverPid('null')).toBeNull()
    expect(parseWtResolverPid('{bad json')).toBeNull()
    expect(parseWtResolverPid('[{"ProcessId":7777},{"ProcessId":8888}]')).toBeNull()
    expect(parseWtResolverPid('{"ProcessId":0}')).toBeNull()
  })
})

describe('buildWtPidResolverScript', () => {
  it('bounds lookup by launch marker, wrapper pid, creation window, and unique candidate', () => {
    const script = buildWtPidResolverScript({
      launchMarker: "marker'with-quote",
      terminalPid: 4321,
      launchedAt: 1700000000000,
      timeoutMs: 3000
    })

    expect(script).toContain("$marker = 'marker''with-quote'")
    expect(script).toContain('$wrapperPid = [Int64]4321')
    expect(script).toContain('[DateTimeOffset]::FromUnixTimeMilliseconds([Int64]1700000000000)')
    expect(script).toContain("Get-CimInstance -Query \"SELECT ProcessId, ParentProcessId, Name, CreationDate, CommandLine FROM Win32_Process WHERE Name = 'cmd.exe'\"")
    expect(script).not.toContain('Get-CimInstance Win32_Process |')
    expect(script).toContain('$_.ProcessId -ne $wrapperPid')
    expect(script).toContain('$_.CommandLine -like "*$marker*"')
    expect(script).toContain('$createdUtc -ge $earliestUtc')
    expect(script).toContain('Select-Object -First 2')
    expect(script).toContain('$candidates.Count -eq 1')
    expect(script).not.toContain('|;')
  })
})

describe('matchingLiveCliProcessIds', () => {
  it('accepts exact CLI executables and runtime commands while rejecting shell and substring lookalikes', () => {
    const processes = [
      { pid: 101, name: 'cmd.exe', command: 'cmd /K codex' },
      { pid: 102, name: 'codex.exe', command: 'codex' },
      { pid: 103, name: 'node.exe', command: 'node C:/npm/@openai/codex/bin/codex.js' },
      { pid: 104, name: 'mycodexhelper.exe', command: 'mycodexhelper' },
      { pid: 105, name: 'node.exe', command: 'node C:/tools/code-search.js' }
    ]

    expect(matchingLiveCliProcessIds(processes, 'codex', 'codex.bat')).toEqual([102, 103])
  })
})

describe.skipIf(process.platform !== 'win32')('live CLI child-process identity', () => {
  it('finds a matching CLI grandchild through a real wrapper process', async () => {
    const marker = 'devhub-r9-live-cli-claude'
    const hostNodeExecutable = process.env.DEVHUB_VITEST_HOST_NODE_EXECUTABLE ?? process.execPath
    const wrapperScript = [
      'const { spawn } = require("node:child_process")',
      `spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", "${marker}"], { stdio: "ignore" })`,
      'setTimeout(() => {}, 30000)'
    ].join(';')
    const child = spawn(hostNodeExecutable, ['-e', wrapperScript], {
      windowsHide: true,
      stdio: 'ignore'
    })
    if (!child.pid) throw new Error('real child process did not expose a pid')

    const scanner = new SystemProcessScanner()
    try {
      let baselineIds: number[] = []
      let nestedPid: number | undefined
      let observedTree: Array<{ pid: number; ppid?: number; name: string; command: string }> = []
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && nestedPid === undefined) {
        const tree = await scanner.getProcessTree(process.pid)
        observedTree = tree.map(process => ({
          pid: process.pid,
          ppid: process.ppid,
          name: process.name,
          command: process.command
        }))
        nestedPid = tree.find(process =>
          process.ppid === child.pid &&
          process.command.includes(marker)
        )?.pid
        baselineIds = matchingLiveCliProcessIds(
          tree,
          'claude',
          `${marker}.cmd`
        )
        if (nestedPid === undefined) await delay(250)
      }
      expect(nestedPid, JSON.stringify(observedTree)).toEqual(expect.any(Number))
      expect(baselineIds).toContain(nestedPid)

      child.kill()
      if (child.exitCode === null) {
        await Promise.race([
          new Promise<void>(resolve => child.once('exit', () => resolve())),
          delay(5_000)
        ])
      }
      const finalIds = matchingLiveCliProcessIds(
        await scanner.getProcessTree(process.pid),
        'claude',
        `${marker}.cmd`
      )
      expect(finalIds).not.toContain(nestedPid)
    } finally {
      if (child.exitCode === null) await cleanupProcessTree(child.pid)
    }
  }, 30_000)
})
