#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import yaml from 'js-yaml'

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const packageJsonPath = join(projectRoot, 'package.json')
const workspaceConfigPath = join(projectRoot, 'pnpm-workspace.yaml')
const expectedPatchPath = 'patches/file-type@16.5.4.patch'
const malformedAsfHex = '3026b2758e66cf11a6d9000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'

function assertCondition(condition, message) {
  if (!condition) throw new Error(message)
}

function resolveFileTypePaths() {
  const projectRequire = createRequire(packageJsonPath)
  const nutJsPackagePath = projectRequire.resolve('@nut-tree-fork/nut-js/package.json')
  const nutJsRequire = createRequire(nutJsPackagePath)
  const jimpPackagePath = nutJsRequire.resolve('jimp/package.json')
  const jimpRequire = createRequire(jimpPackagePath)
  const jimpCorePackagePath = jimpRequire.resolve('@jimp/core/package.json')
  const jimpCoreRequire = createRequire(jimpCorePackagePath)
  return {
    entry: jimpCoreRequire.resolve('file-type'),
    core: jimpCoreRequire.resolve('file-type/core')
  }
}

async function detectMalformedAsf(fileTypeEntry) {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const fileType = require(workerData.fileTypeEntry)
    const input = Buffer.from(workerData.hex, 'hex')
    fileType.fromBuffer(input).then(
      result => parentPort.postMessage({ result }),
      error => parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) })
    )
  `, {
    eval: true,
    workerData: { fileTypeEntry, hex: malformedAsfHex }
  })

  return new Promise((resolve, reject) => {
    let settled = false
    let timeout
    const finish = callback => value => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      void worker.terminate()
      callback(value)
    }
    const succeed = finish(resolve)
    const fail = finish(reject)
    timeout = setTimeout(() => fail(new Error('patched file-type hung on the malformed ASF regression payload')), 2_000)

    worker.once('message', message => {
      if (message.error) {
        fail(new Error(message.error))
        return
      }
      succeed(message.result)
    })
    worker.once('error', fail)
    worker.once('exit', code => {
      if (!settled && code !== 0) fail(new Error(`file-type verifier worker exited with code ${code}`))
    })
  })
}

async function main() {
  const workspaceConfig = yaml.load(await readFile(workspaceConfigPath, 'utf8'))
  const configuredPatchPath = workspaceConfig?.patchedDependencies?.['file-type@16.5.4']
  assertCondition(configuredPatchPath === expectedPatchPath, `patchedDependencies.file-type@16.5.4 must remain ${expectedPatchPath}`)

  const patchContent = await readFile(join(projectRoot, expectedPatchPath), 'utf8')
  assertCondition(patchContent.includes('const previousPosition = tokenizer.position;'), 'file-type patch must capture the ASF tokenizer position')
  assertCondition(patchContent.includes('tokenizer.position <= previousPosition'), 'file-type patch must stop non-advancing ASF parsing')

  const fileTypePaths = resolveFileTypePaths()
  const installedSource = await readFile(fileTypePaths.core, 'utf8')
  assertCondition(installedSource.includes('tokenizer.position <= previousPosition'), 'installed file-type copy does not contain the configured ASF patch')

  const startedAt = performance.now()
  const result = await detectMalformedAsf(fileTypePaths.entry)
  const durationMs = Math.round(performance.now() - startedAt)
  assertCondition(result?.ext === 'asf', `malformed ASF payload returned unexpected extension: ${String(result?.ext)}`)
  assertCondition(result?.mime === 'application/vnd.ms-asf', `malformed ASF payload returned unexpected MIME: ${String(result?.mime)}`)

  process.stdout.write(`file-type ASF patch gate passed: malformed payload completed in ${durationMs}ms without an event-loop hang.\n`)
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
