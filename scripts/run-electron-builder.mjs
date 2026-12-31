import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const currentFilePath = fileURLToPath(import.meta.url)
const projectRoot = resolve(dirname(currentFilePath), '..')
const BUILDER_TIMEOUT_MS = 45 * 60 * 1000
const NATIVE_RESTORE_TIMEOUT_MS = 10 * 60 * 1000
const PNPM_VERSION = '11.13.1'
const EXTERNAL_PROBE_EXECUTABLES = ['codex.exe', 'cursor.exe', 'Code.exe', 'gh.exe']

function cleanBuilderEnv(env) {
  const builderEnv = { ...env }
  delete builderEnv.npm_execpath
  delete builderEnv.NPM_CLI_JS
  delete builderEnv.npm_node_execpath
  return builderEnv
}

function resolveElectronBuilderCli() {
  return require.resolve('electron-builder/out/cli/cli.js')
}

function nativeRestorePlan(platform, env) {
  if (platform === 'win32') {
    return {
      command: env.ComSpec || env.COMSPEC || 'cmd.exe',
      args: ['/d', '/s', '/c', `corepack.cmd pnpm@${PNPM_VERSION} rebuild better-sqlite3`]
    }
  }

  return {
    command: 'corepack',
    args: [`pnpm@${PNPM_VERSION}`, 'rebuild', 'better-sqlite3']
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

export function assertElectronDistHasNoProbeExecutables(cwd = projectRoot, fileExists = existsSync) {
  const electronDist = resolve(cwd, 'node_modules', 'electron', 'dist')
  const leftovers = EXTERNAL_PROBE_EXECUTABLES.filter(name => fileExists(resolve(electronDist, name)))
  if (leftovers.length > 0) {
    throw new Error(`Refusing to package external Electron probe residue: ${leftovers.join(', ')}`)
  }
  return electronDist
}

function childExitCode(result, label, reportError) {
  if (result.error) {
    reportError(`[${label}] ${errorMessage(result.error)}`)
    return 1
  }

  if (Number.isInteger(result.status)) {
    if (result.status !== 0) {
      reportError(`[${label}] exited with code ${result.status}`)
    }
    return result.status
  }

  reportError(`[${label}] terminated without an exit code${result.signal ? ` (signal ${result.signal})` : ''}`)
  return 1
}

export function runElectronBuilderWithNativeRestore(options = {}) {
  const {
    builderArgs = process.argv.slice(2),
    cwd = projectRoot,
    env = process.env,
    nodePath = process.execPath,
    platform = process.platform,
    reportError = (message) => console.error(message),
    resolveBuilderCli = resolveElectronBuilderCli,
    validateElectronDistribution = assertElectronDistHasNoProbeExecutables,
    spawn = spawnSync
  } = options

  let builderExitCode = 1

  try {
    validateElectronDistribution(cwd)
    const builderResult = spawn(nodePath, [resolveBuilderCli(), ...builderArgs], {
      cwd,
      env: cleanBuilderEnv(env),
      stdio: 'inherit',
      timeout: BUILDER_TIMEOUT_MS,
      windowsHide: true
    })
    builderExitCode = childExitCode(builderResult, 'electron-builder', reportError)
  } catch (error) {
    reportError(`[electron-builder] failed to start: ${errorMessage(error)}`)
  }

  let restoreExitCode = 1

  try {
    const restore = nativeRestorePlan(platform, env)
    const restoreResult = spawn(restore.command, restore.args, {
      cwd,
      env,
      stdio: 'inherit',
      timeout: NATIVE_RESTORE_TIMEOUT_MS,
      windowsHide: true
    })
    restoreExitCode = childExitCode(restoreResult, 'better-sqlite3-node-abi-restore', reportError)
  } catch (error) {
    reportError(`[better-sqlite3-node-abi-restore] failed to start: ${errorMessage(error)}`)
  }

  return restoreExitCode === 0 ? builderExitCode : restoreExitCode
}

if (process.argv[1] && resolve(process.argv[1]) === currentFilePath) {
  process.exitCode = runElectronBuilderWithNativeRestore()
}
