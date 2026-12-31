import assert from 'node:assert/strict'
import { assertElectronDistHasNoProbeExecutables, runElectronBuilderWithNativeRestore } from './run-electron-builder.mjs'

function runCase({ builderResult, platform = 'win32', resolveError, restoreResult }) {
  const calls = []
  const errors = []
  const env = {
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    NPM_CLI_JS: 'npm-cli.js',
    PATH: 'test-path',
    npm_execpath: 'pnpm.cjs',
    npm_node_execpath: 'node.exe'
  }
  const exitCode = runElectronBuilderWithNativeRestore({
    builderArgs: ['--win'],
    cwd: 'D:\\repo',
    env,
    nodePath: 'node.exe',
    platform,
    reportError: (message) => errors.push(message),
    validateElectronDistribution: () => undefined,
    resolveBuilderCli: () => {
      if (resolveError) throw resolveError
      return 'D:\\repo\\node_modules\\electron-builder\\out\\cli\\cli.js'
    },
    spawn: (command, args, options) => {
      calls.push({ args, command, options })
      return command === 'node.exe' ? builderResult : restoreResult
    }
  })

  return { calls, env, errors, exitCode }
}

{
  const result = runCase({
    builderResult: { status: 0 },
    restoreResult: { status: 0 }
  })

  assert.equal(result.exitCode, 0)
  assert.equal(result.calls.length, 2)
  assert.deepEqual(result.calls[0].args, [
    'D:\\repo\\node_modules\\electron-builder\\out\\cli\\cli.js',
    '--win'
  ])
  assert.equal(result.calls[0].options.env.npm_execpath, undefined)
  assert.equal(result.calls[0].options.env.NPM_CLI_JS, undefined)
  assert.equal(result.calls[0].options.env.npm_node_execpath, undefined)
  assert.strictEqual(result.calls[1].options.env, result.env)
  assert.deepEqual(result.calls[1].args, [
    '/d',
    '/s',
    '/c',
    'corepack.cmd pnpm@11.13.1 rebuild better-sqlite3'
  ])
}

{
  const result = runCase({
    builderResult: { status: 23 },
    restoreResult: { status: 0 }
  })

  assert.equal(result.exitCode, 23)
  assert.equal(result.calls.length, 2)
  assert.match(result.errors[0], /electron-builder.*23/)
}

{
  const result = runCase({
    builderResult: { status: 0 },
    restoreResult: { status: 31 }
  })

  assert.equal(result.exitCode, 31)
  assert.equal(result.calls.length, 2)
  assert.match(result.errors[0], /better-sqlite3-node-abi-restore.*31/)
}

{
  const result = runCase({
    builderResult: undefined,
    resolveError: new Error('missing builder cli'),
    restoreResult: { status: 0 }
  })

  assert.equal(result.exitCode, 1)
  assert.equal(result.calls.length, 1)
  assert.match(result.errors[0], /missing builder cli/)
}

{
  const result = runCase({
    builderResult: { status: 0 },
    platform: 'linux',
    restoreResult: { status: 0 }
  })

  assert.equal(result.exitCode, 0)
  assert.equal(result.calls[1].command, 'corepack')
  assert.deepEqual(result.calls[1].args, ['pnpm@11.13.1', 'rebuild', 'better-sqlite3'])
}

{
  assert.match(assertElectronDistHasNoProbeExecutables('D:\\repo', () => false), /electron[\\/]dist$/)
  assert.throws(
    () => assertElectronDistHasNoProbeExecutables('D:\\repo', filePath => filePath.endsWith('codex.exe')),
    /external Electron probe residue: codex\.exe/
  )
}

process.stdout.write(`${JSON.stringify({ allPassed: true, caseCount: 6 })}\n`)
