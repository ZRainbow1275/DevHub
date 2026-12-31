import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync,
  openSync, readFileSync, readdirSync, readSync, realpathSync, writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const INPUT_DIRS = ['src', 'scripts', 'patches', 'shim', 'resources', 'e2e']
export const INPUT_FILES = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'electron.vite.config.ts',
  'vitest.config.ts', 'playwright.config.ts', 'tailwind.config.js', 'postcss.config.js',
  'eslint.config.js', 'LICENSE', 'NOTICE', 'sbom.cyclonedx.json', 'PRIVACY.md',
  '.github/workflows/windows-manual-build.yml', 'docs/r8/remote-windows-build.md'
]
const MANIFEST = 'ci-source-manifest.json'
const SCHEMA = 'devhub-ci-source-v1'
const LIMITS = { files: 20_000, fileBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024, jsonBytes: 8 * 1024 * 1024 }
const GENERATED = new Set(['.git', 'node_modules', 'out', 'ci-artifacts'])
const OMIT_DIRS = new Set(['node_modules', 'out', 'dist', 'release', 'coverage', 'playwright-report', 'test-results', '__pycache__', 'screenshots'])
const OUTPUT_DIRS = ['out/main', 'out/preload', 'out/renderer']
const HASH_BUFFER = Buffer.allocUnsafe(64 * 1024)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const jsonBytes = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const inside = (root, path) => { const rel = relative(root, path); return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) }

export function assertRelativePath(path) {
  assert(typeof path === 'string' && path.length > 0 && path.length <= 1024, 'Invalid relative path')
  assert(!isAbsolute(path) && path === path.normalize('NFC'), `Unsafe path: ${path}`)
  for (const part of path.split('/')) {
    assert(part && part !== '.' && part !== '..' && !/[<>:"\\|?*]/u.test(part)
      && ![...part].some(char => char.codePointAt(0) < 32 || char.codePointAt(0) === 127)
      && !/[. ]$/u.test(part) && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part), `Unsafe path: ${path}`)
  }
}

function plainPath(path) {
  const absolute = resolve(path)
  const parent = dirname(absolute)
  if (parent !== absolute) plainPath(parent)
  const stat = lstatSync(absolute, { bigint: true })
  assert(!stat.isSymbolicLink(), `Refusing link/junction: ${absolute}`)
  assert(samePath(realpathSync.native(absolute), absolute), `Redirected path: ${absolute}`)
  return stat
}

const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':')

function hashFile(path) {
  const before = plainPath(path)
  assert(before.isFile() && before.nlink === 1n, `Not a single-link regular file: ${path}`)
  assert(before.size <= BigInt(LIMITS.fileBytes), `File budget exceeded: ${path}`)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), `Changed before open: ${path}`)
    const hash = createHash('sha256')
    let size = 0
    for (let length; (length = readSync(fd, HASH_BUFFER, 0, HASH_BUFFER.length, null)) > 0;) {
      size += length
      assert(size <= LIMITS.fileBytes, `File budget exceeded: ${path}`)
      hash.update(HASH_BUFFER.subarray(0, length))
    }
    assert.equal(BigInt(size), before.size, `Length changed: ${path}`)
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), `Changed while reading: ${path}`)
    assert.equal(identity(plainPath(path)), identity(before), `Replaced while reading: ${path}`)
    return { size, sha256: hash.digest('hex'), identity: identity(before) }
  } finally { closeSync(fd) }
}

function omit(path, directory) {
  if (INPUT_FILES.includes(path)) return false
  const parts = path.split('/')
  const name = parts.at(-1)
  if (parts.some(part => part.startsWith('.') && part !== '.gitkeep')) return true
  if (directory) return OMIT_DIRS.has(name)
  return /^\.env(?:\.|$)|\.(?:log|sqlite3?|db|har|tmp|pyc)$/iu.test(name)
    || (path.startsWith('scripts/') && /^(?:tmp-|\.tmp)/u.test(name))
    || path.startsWith('resources/shims/codex/codex-shim-')
}

function fileList(root, starts, skip = () => false) {
  const paths = []
  const seen = new Set()
  function visit(path) {
    assertRelativePath(path)
    const absolute = join(root, path)
    const stat = plainPath(absolute)
    if (skip(path, stat.isDirectory())) return
    const key = path.toLowerCase()
    assert(!seen.has(key), `Case/path conflict: ${path}`)
    seen.add(key)
    assert(seen.size <= LIMITS.files * 2, 'Directory budget exceeded')
    if (stat.isDirectory()) {
      for (const name of readdirSync(absolute).sort()) visit(`${path}/${name}`)
    } else {
      assert(stat.isFile(), `Not a regular file: ${path}`)
      paths.push(path)
      assert(paths.length <= LIMITS.files, 'File count budget exceeded')
    }
  }
  for (const path of starts) visit(path)
  return paths.sort()
}

function records(root, paths) {
  let total = 0
  const identities = []
  const files = paths.map(path => {
    const file = hashFile(join(root, path))
    total += file.size
    assert(total <= LIMITS.totalBytes, 'Total byte budget exceeded')
    identities.push(file.identity)
    return { path, type: 'file', size: file.size, sha256: file.sha256 }
  })
  return { manifest: { schemaVersion: SCHEMA, candidateScope: 'build-input-snapshot', files }, identities }
}

export function scanInputs(root) {
  assert(plainPath(root).isDirectory(), 'Source must be a directory')
  const configs = readdirSync(root).filter(name => /^tsconfig.*\.json$/u.test(name))
  assert(configs.includes('tsconfig.json'), 'Missing tsconfig.json')
  const directories = []
  for (const path of INPUT_DIRS) {
    try { lstatSync(join(root, path)); directories.push(path) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return records(root, fileList(root, [...directories, ...INPUT_FILES, ...configs], omit))
}

function readJson(path) {
  assert(plainPath(path).isFile() && lstatSync(path).size <= LIMITS.jsonBytes, `JSON budget exceeded: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
}

export function assertManifest(manifest) {
  assert.equal(manifest.schemaVersion, SCHEMA)
  assert.equal(manifest.candidateScope, 'build-input-snapshot')
  assert(Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.length <= LIMITS.files, 'Invalid file set')
  let previous = ''
  const seen = new Set()
  for (const file of manifest.files) {
    assertRelativePath(file.path)
    assert(file.path > previous && !seen.has(file.path.toLowerCase()), 'Unsorted/duplicate/conflicting paths')
    assert(file.type === 'file' && Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= LIMITS.fileBytes
      && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(file.sha256), 'Invalid file record')
    previous = file.path
    seen.add(file.path.toLowerCase())
  }
}

export function verifySnapshot(root, expectedSha256, allowGenerated = false) {
  assert(/^[a-f0-9]{64}$/u.test(expectedSha256), 'Expected full manifest SHA-256 is required')
  assert.equal(hashFile(join(root, MANIFEST)).sha256, expectedSha256, 'Manifest SHA-256 mismatch')
  const manifest = readJson(join(root, MANIFEST))
  assertManifest(manifest)
  const actual = scanInputs(root).manifest
  assert.deepEqual(actual, manifest, 'Source byte/length/file-set mismatch')
  const all = fileList(root, readdirSync(root).filter(name => name !== '.git' && name !== MANIFEST && !(allowGenerated && GENERATED.has(name))))
  assert.deepEqual(all, manifest.files.map(file => file.path), 'Unexpected snapshot file (including retired CI/private input)')
  return { manifestSha256: expectedSha256, files: actual.files.length, verifiedAt: new Date().toISOString() }
}

export function captureSnapshot(source, destination, copy = copyFileSync) {
  source = resolve(source)
  destination = resolve(destination)
  assert(!inside(source, destination) && !inside(destination, source), 'Snapshot destination must be separate from source')
  assert(!existsSync(destination), 'Destination must not exist')
  assert(plainPath(dirname(destination)).isDirectory(), 'Destination parent must exist')
  const before = scanInputs(source)
  mkdirSync(destination)
  for (const file of before.manifest.files) {
    plainPath(join(source, file.path))
    const target = join(destination, file.path)
    mkdirSync(dirname(target), { recursive: true })
    plainPath(dirname(target))
    copy(join(source, file.path), target, constants.COPYFILE_EXCL)
  }
  assert.deepEqual(scanInputs(source), before, 'Source drift during export; discard this incomplete destination')
  assert.deepEqual(scanInputs(destination).manifest, before.manifest, 'Copied byte/length/file-set mismatch')
  const bytes = jsonBytes(before.manifest)
  assert(bytes.length <= LIMITS.jsonBytes, 'Manifest budget exceeded')
  writeFileSync(join(destination, MANIFEST), bytes, { flag: 'wx' })
  const sha256 = digest(bytes)
  verifySnapshot(destination, sha256)
  return { candidateScope: 'build-input-snapshot', destination, manifestSha256: sha256, files: before.manifest.files.length }
}

function writeJson(path, value) { writeFileSync(path, jsonBytes(value), { flag: 'wx' }) }

export function scanOutputs(root) {
  const outputs = records(root, fileList(root, OUTPUT_DIRS)).manifest.files
  for (const dir of OUTPUT_DIRS) assert(outputs.some(file => file.path.startsWith(`${dir}/`)), `Empty build output: ${dir}`)
  assert(outputs.every(file => file.path.split('/').every(part => !part.startsWith('.'))), 'Hidden output would be excluded by the artifact upload policy')
  return outputs
}

function receipt(root, expectedSha256) {
  const verification = verifySnapshot(root, expectedSha256, true)
  const artifactDir = join(root, 'ci-artifacts')
  const pre = readJson(join(artifactDir, 'source-precheck.json'))
  const post = readJson(join(artifactDir, 'source-postcheck.json'))
  assert.equal(pre.manifestSha256, expectedSha256)
  assert.equal(post.manifestSha256, expectedSha256)
  const commands = readJson(join(artifactDir, 'commands.json'))
  assert.deepEqual(commands.map(item => item.command), [
    'node --version', 'corepack.cmd --version', 'corepack.cmd pnpm@11.13.1 --version',
    'corepack.cmd pnpm@11.13.1 install --frozen-lockfile',
    'corepack.cmd pnpm@11.13.1 run typecheck', 'corepack.cmd pnpm@11.13.1 run build'
  ])
  assert(commands.every(item => item.exitCode === 0), 'A build command failed')
  const pnpm = readFileSync(join(artifactDir, 'pnpm-version.txt'), 'utf8').replace(/^\uFEFF/u, '').trim()
  assert.equal(pnpm, '11.13.1')
  assert.equal(process.versions.node.split('.')[0], '24')
  assert.equal(process.platform, 'win32')
  assert.equal(process.arch, 'x64')
  const env = process.env
  for (const name of ['GITHUB_SHA', 'GITHUB_WORKFLOW_SHA', 'GITHUB_WORKFLOW_REF', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_REPOSITORY', 'GITHUB_SERVER_URL', 'RUNNER_OS', 'RUNNER_ARCH']) {
    assert(env[name], `Missing runner provenance: ${name}`)
  }
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true })
  assert(!commit.error && commit.status === 0, 'Cannot read actual checkout commit')
  assert.equal(commit.stdout.trim(), env.GITHUB_SHA, 'Checkout commit changed')
  const outputs = scanOutputs(root)
  const outputManifest = { schemaVersion: 'devhub-ci-output-v1', sourceManifestSha256: expectedSha256, files: outputs }
  const electronPackage = createRequire(join(root, 'package.json')).resolve('electron/package.json')
  assert(inside(join(root, 'node_modules'), electronPackage), 'Electron metadata is outside the runner dependency tree')
  writeJson(join(artifactDir, 'output-manifest.json'), outputManifest)
  copyFileSync(join(root, MANIFEST), join(artifactDir, 'source-manifest.json'), constants.COPYFILE_EXCL)
  writeJson(join(artifactDir, 'build-receipt.json'), {
    schemaVersion: 'devhub-ci-build-receipt-v1', candidateScope: 'build-input-snapshot', target: 'compile-only-not-runnable-package',
    source: { ...verification, pre, post },
    github: { repository: env.GITHUB_REPOSITORY, checkoutCommit: commit.stdout.trim(), workflowRevision: env.GITHUB_WORKFLOW_SHA,
      workflowRef: env.GITHUB_WORKFLOW_REF, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
      runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` },
    runner: { label: 'windows-2022', os: env.RUNNER_OS, arch: env.RUNNER_ARCH, imageVersion: env.ImageVersion ?? null },
    versions: { app: readJson(join(root, 'package.json')).version, node: process.version, nodeModulesAbi: process.versions.modules, pnpm,
      electron: readJson(electronPackage).version, electronModulesAbi: 'not-probed' },
    commands, outputManifestSha256: digest(jsonBytes(outputManifest)),
    limitations: ['Not the entire dirty tree or a source-secret audit', 'No native ABI/load, package, install, UI, OS notification, G5 or user acceptance',
      'Hashes detect observed drift; no writer-exclusion lease or atomic snapshot', 'Node link/junction/realpath checks are not an exhaustive Windows reparse-tag audit']
  })
}

if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  try {
    const [mode, root, value, phase, ...extra] = process.argv.slice(2)
    assert(root && value && extra.length === 0, 'Usage: capture <source> <new-destination> | verify <snapshot> <sha256> <pre|post> | receipt <snapshot> <sha256>')
    if (mode === 'capture' && !phase) console.log(JSON.stringify(captureSnapshot(root, value), null, 2))
    else if (mode === 'verify' && ['pre', 'post'].includes(phase)) {
      const result = verifySnapshot(resolve(root), value, phase === 'post')
      const artifactDir = join(resolve(root), 'ci-artifacts')
      if (phase === 'pre') mkdirSync(artifactDir)
      assert(plainPath(artifactDir).isDirectory(), 'Invalid receipt directory')
      writeJson(join(artifactDir, `source-${phase}check.json`), result)
      console.log(JSON.stringify(result, null, 2))
    } else if (mode === 'receipt' && !phase) receipt(resolve(root), value)
    else throw new Error('Unknown command/phase')
  } catch (error) {
    console.error(`[ci-source-snapshot] ${error.message}`)
    process.exitCode = 1
  }
}
