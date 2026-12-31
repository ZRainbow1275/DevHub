import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildLaunchEnv,
  buildManagedTerminalCommand,
  buildTerminalCommand,
  isArgSafe,
  isDangerFlag,
  validateUntrustedArgs
} from './terminalCommand'

describe('buildTerminalCommand', () => {
  it('assembles wt new-tab with title, startingDirectory, and -- separator', () => {
    const plan = buildTerminalCommand({
      terminalKind: 'wt',
      terminalPath: 'C:/wt.exe',
      bin: 'claude',
      args: ['--model', 'opus'],
      cwd: 'C:/work/proj',
      title: 'claude-proj'
    })
    expect(plan.command).toBe('C:/wt.exe')
    expect(plan.args).toEqual([
      'new-tab', '--title', 'claude-proj', '--startingDirectory', 'C:/work/proj', '--', 'claude', '--model', 'opus'
    ])
  })

  it('assembles wt with a marked cmd tab-shell when launchMarker is provided', () => {
    const plan = buildTerminalCommand({
      terminalKind: 'wt',
      terminalPath: 'C:/wt.exe',
      bin: 'claude',
      args: ['--model', 'opus'],
      cwd: 'C:/work/proj',
      title: 'claude-proj',
      launchMarker: '00000000-0000-4000-8000-000000000abc',
      shellPath: 'C:/Windows/System32/cmd.exe'
    })
    expect(plan.command).toBe('C:/wt.exe')
    expect(plan.args).toEqual([
      'new-tab',
      '--title',
      'claude-proj',
      '--startingDirectory',
      'C:/work/proj',
      '--',
      'C:/Windows/System32/cmd.exe',
      '/K',
      'set "DEVHUB_LAUNCH_ID=00000000-0000-4000-8000-000000000abc" && cd /D "C:/work/proj" && "claude" "--model" "opus"'
    ])
  })

  it('assembles pwsh with -NoLogo -NoExit -Command Set-Location + & invocation', () => {
    const plan = buildTerminalCommand({
      terminalKind: 'pwsh',
      terminalPath: 'C:/pwsh.exe',
      bin: 'codex',
      args: ['run'],
      cwd: "C:/o'brien"
    })
    expect(plan.command).toBe('C:/pwsh.exe')
    expect(plan.args[0]).toBe('-NoLogo')
    expect(plan.args[1]).toBe('-NoExit')
    expect(plan.args[2]).toBe('-Command')
    // Set-Location -LiteralPath with doubled single-quote escape, then & '<bin>' '<arg>'.
    expect(plan.args[3]).toBe("Set-Location -LiteralPath 'C:/o''brien'; & 'codex' 'run'")
  })

  it('assembles cmd /K with cd /D and quoted bin', () => {
    const plan = buildTerminalCommand({
      terminalKind: 'cmd',
      terminalPath: 'C:/cmd.exe',
      bin: 'gemini',
      args: ['chat'],
      cwd: 'C:/work'
    })
    expect(plan.command).toBe('C:/cmd.exe')
    expect(plan.args[0]).toBe('/K')
    expect(plan.args[1]).toBe('cd /D "C:/work" && "gemini" "chat"')
  })

  describe.skipIf(process.platform !== 'win32')('real cmd argv round trip', () => {
    it('preserves native Windows cwd and path args through the generated composite', () => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'devhub argv round trip '))
      try {
        const probePath = join(tempRoot, 'argv probe.cjs')
        const outputPath = join(tempRoot, 'argv output.json')
        const nativePathArg = join(tempRoot, 'nested folder', 'payload file.txt')
        writeFileSync(probePath, [
          "const { writeFileSync } = require('node:fs')",
          "writeFileSync(process.argv[2], JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }))"
        ].join('\n'), 'utf8')

        expect(validateUntrustedArgs([probePath, outputPath, nativePathArg])).toEqual({ ok: true })
        const plan = buildTerminalCommand({
          terminalKind: 'cmd',
          terminalPath: process.env.ComSpec ?? 'cmd.exe',
          bin: process.execPath,
          args: [probePath, outputPath, nativePathArg],
          cwd: tempRoot
        })

        expect(plan.args[0]).toBe('/K')
        expect(plan.windowsVerbatimArguments).toBe(true)
        const child = spawnSync(plan.command, ['/C', plan.args[1]], {
          windowsHide: true,
          windowsVerbatimArguments: plan.windowsVerbatimArguments,
          timeout: 10_000,
          stdio: 'pipe',
          encoding: 'utf8'
        })
        expect(child.error).toBeUndefined()
        expect(child.signal).toBeNull()
        expect(child.status, child.stderr).toBe(0)

        const payload: unknown = JSON.parse(readFileSync(outputPath, 'utf8'))
        expect(payload).toEqual({
          cwd: tempRoot,
          argv: [outputPath, nativePathArg]
        })
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })
  })

  it('assembles conhost wrapping a powershell host', () => {
    const plan = buildTerminalCommand({
      terminalKind: 'conhost',
      terminalPath: 'C:/conhost.exe',
      bin: 'claude',
      args: [],
      cwd: 'C:/work',
      shellPath: 'C:/powershell.exe'
    })
    expect(plan.command).toBe('C:/conhost.exe')
    expect(plan.args[0]).toBe('C:/powershell.exe')
    expect(plan.args).toContain('-NoExit')
    expect(plan.args.at(-1)).toBe("Set-Location -LiteralPath 'C:/work'; & 'claude'")
  })
})

describe('buildManagedTerminalCommand', () => {
  it('keeps a PATH-resolved CLI name bare so cmd batch shims retain their script directory', () => {
    const plan = buildManagedTerminalCommand({
      bin: 'codex',
      args: ['--cd', 'C:/work tree'],
      platform: 'win32',
      comSpec: 'C:/Windows/System32/cmd.exe'
    })

    expect(plan.args).toBe('/D /S /K codex "--cd" "C:/work tree"')
  })

  it('passes a pre-escaped cmd command line to node-pty on Windows', () => {
    const plan = buildManagedTerminalCommand({
      bin: 'C:/Program Files/Codex/codex.exe',
      args: ['--cd', 'C:/work tree'],
      platform: 'win32',
      comSpec: 'C:/Windows/System32/cmd.exe'
    })

    expect(plan).toEqual({
      command: 'C:/Windows/System32/cmd.exe',
      args: '/D /S /K ""C:/Program Files/Codex/codex.exe" "--cd" "C:/work tree""'
    })
  })
})

describe('argv safety allowlist', () => {
  it('rejects shell metacharacters', () => {
    for (const bad of ['foo; rm -rf', 'a && b', 'x | y', '$(whoami)', 'back`tick', 'a>b', 'arg"break']) {
      const verdict = isArgSafe(bad)
      expect(verdict.ok).toBe(false)
      expect(verdict.reason).toBe('shell-metacharacter')
    }
  })

  it('rejects danger flags from untrusted free-text', () => {
    for (const flag of ['--dangerously-skip-permissions', '--yolo', '--full-auto', '--bypass-sandbox', '--DANGEROUSLY-bypass-approvals']) {
      expect(isDangerFlag(flag)).toBe(true)
      const verdict = isArgSafe(flag)
      expect(verdict.ok).toBe(false)
      expect(verdict.reason).toBe('danger-flag')
    }
  })

  it('accepts safe ordinary args', () => {
    for (const ok of ['--model', 'opus', 'run', '-v', '--config=foo.json', 'C:/path/to/file', 'C:\\path\\to\\file']) {
      expect(isArgSafe(ok).ok).toBe(true)
    }
  })

  it('rejects empty tokens', () => {
    expect(isArgSafe('').ok).toBe(false)
    expect(isArgSafe('').reason).toBe('empty')
  })

  it('validateUntrustedArgs returns first failure', () => {
    const verdict = validateUntrustedArgs(['--model', 'opus', 'a;b', '--ok'])
    expect(verdict.ok).toBe(false)
    expect(verdict.rejected).toBe('a;b')
  })
})

describe('buildLaunchEnv', () => {
  it('filters to safe keys, forces color, and lets spec.env override', () => {
    const env = buildLaunchEnv(
      { PATH: 'C:/bin', SECRET_TOKEN: 'leak', USERPROFILE: 'C:/Users/x', FORCE_COLOR: '0' },
      { CLAUDE_CONFIG_DIR: 'C:/cfg', FORCE_COLOR: '1' }
    )
    expect(env.PATH).toBe('C:/bin')
    expect(env.USERPROFILE).toBe('C:/Users/x')
    expect(env.SECRET_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CONFIG_DIR).toBe('C:/cfg')
    // spec.env FORCE_COLOR=1 overrides the base FORCE_COLOR.
    expect(env.FORCE_COLOR).toBe('1')
  })
})
