import assert from 'node:assert/strict'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { assertManifest, assertRelativePath, captureSnapshot, INPUT_DIRS, INPUT_FILES, scanInputs, scanOutputs, verifySnapshot } from './ci-source-snapshot.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
assert(process.env.DEVHUB_CI_TEST_TMPDIR, 'Set DEVHUB_CI_TEST_TMPDIR to an authorized existing fixture parent')
const parent = resolve(process.env.DEVHUB_CI_TEST_TMPDIR)
const scratch = mkdtempSync(join(parent, 'snapshot-selfcheck-'))
const source = join(scratch, 'source')
const write = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes) }
let checks = 0
const check = (label, run) => { run(); checks++; console.log(`ok ${checks} - ${label}`) }

try {
  mkdirSync(source)
  for (const dir of INPUT_DIRS) mkdirSync(join(source, dir))
  for (const path of INPUT_FILES) write(join(source, path), `${path}\n`)
  write(join(source, 'tsconfig.json'), '{}\n')
  write(join(source, 'src/current.ts'), 'current\r\n')
  write(join(source, 'src/untracked.ts'), 'untracked\n')
  write(join(source, 'src/deleted.ts'), 'must remain absent\n')
  rmSync(join(source, 'src/deleted.ts'))
  write(join(source, 'resources/icon.ico'), Buffer.from([0, 0, 1, 0]))
  write(join(source, 'shim/codex/source.cjs'), 'shim source\n')
  write(join(source, 'src/.env.local'), 'private-fixture\n')
  write(join(source, 'scripts/tmp-old.mjs'), 'temporary fixture\n')
  write(join(source, 'resources/shims/codex/codex-shim-win32-x64.exe'), 'generated\n')
  write(join(source, '.github/workflows/ci.yml'), 'old auto CI must not travel\n')
  write(join(source, '.trellis/history/fixture.txt'), 'outer private history\n')
  const snapshot = join(scratch, 'snapshot')
  const result = captureSnapshot(source, snapshot)
  const expected = result.manifestSha256
  const current = join(snapshot, 'src/current.ts')
  const original = readFileSync(current)
  check('current/untracked bytes, resources/shim and deletion survive a fresh complete export', () => {
    assert.deepEqual(readFileSync(current), Buffer.from('current\r\n'))
    assert.equal(readFileSync(join(snapshot, 'src/untracked.ts'), 'utf8'), 'untracked\n')
    assert(existsSync(join(snapshot, 'resources/icon.ico')) && existsSync(join(snapshot, 'shim/codex/source.cjs')))
    assert(!existsSync(join(snapshot, 'src/deleted.ts')))
    assert.equal(verifySnapshot(snapshot, expected).manifestSha256, expected)
  })
  check('old CI, environment, history, temporary inputs and generated shim binaries are excluded', () => {
    for (const path of ['.github/workflows/ci.yml', '.trellis', 'src/.env.local', 'scripts/tmp-old.mjs', 'resources/shims/codex/codex-shim-win32-x64.exe']) {
      assert(!existsSync(join(snapshot, path)), path)
    }
    assert(existsSync(join(snapshot, '.github/workflows/windows-manual-build.yml')))
  })
  for (const [label, bytes] of [['same-length tamper', 'CURRENT\r\n'], ['length drift', 'longer current\r\n'], ['CRLF conversion', 'current\n']]) {
    check(`${label} fails byte validation`, () => {
      writeFileSync(current, bytes)
      assert.throws(() => verifySnapshot(snapshot, expected), /mismatch/u)
      writeFileSync(current, original)
    })
  }
  check('added/deleted source files and excluded-but-build-affecting files fail the complete set', () => {
    write(join(snapshot, 'src/extra.ts'), 'extra')
    assert.throws(() => verifySnapshot(snapshot, expected), /mismatch/u)
    rmSync(join(snapshot, 'src/extra.ts'))
    rmSync(current)
    assert.throws(() => verifySnapshot(snapshot, expected), /mismatch/u)
    writeFileSync(current, original)
    write(join(snapshot, '.npmrc'), 'ignore-scripts=true')
    assert.throws(() => verifySnapshot(snapshot, expected), /Unexpected snapshot file/u)
    rmSync(join(snapshot, '.npmrc'))
    write(join(snapshot, '.github/workflows/ci.yml'), 'old CI')
    assert.throws(() => verifySnapshot(snapshot, expected), /Unexpected snapshot file/u)
    rmSync(join(snapshot, '.github/workflows/ci.yml'))
  })
  check('raw manifest tamper or missing/full-wrong SHA is refused', () => {
    const path = join(snapshot, 'ci-source-manifest.json')
    const originalManifest = readFileSync(path)
    writeFileSync(path, Buffer.concat([originalManifest, Buffer.from(' ')]))
    assert.throws(() => verifySnapshot(snapshot, expected), /Manifest SHA-256/u)
    writeFileSync(path, originalManifest)
    for (const sha of ['', expected.slice(0, 12), '0'.repeat(64)]) assert.throws(() => verifySnapshot(snapshot, sha))
  })
  check('pre-install validation rejects stale outputs/dependencies; post-build permits only known generated roots', () => {
    for (const path of ['out/main/old.js', 'node_modules/fixture.txt', 'ci-artifacts/fixture.txt']) write(join(snapshot, path), 'stale')
    assert.throws(() => verifySnapshot(snapshot, expected), /Unexpected snapshot file/u)
    verifySnapshot(snapshot, expected, true)
    for (const path of ['out', 'node_modules', 'ci-artifacts']) rmSync(join(snapshot, path), { recursive: true })
  })
  check('output manifests cover all three trees and refuse empty/hidden outputs the artifact would omit', () => {
    for (const path of ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html']) write(join(snapshot, path), 'compiled fixture')
    assert.equal(scanOutputs(snapshot).length, 3)
    write(join(snapshot, 'out/renderer/.hidden'), 'must not silently disappear from artifact')
    assert.throws(() => scanOutputs(snapshot), /Hidden output/u)
    rmSync(join(snapshot, 'out/renderer/.hidden'))
    rmSync(join(snapshot, 'out/preload/index.cjs'))
    assert.throws(() => scanOutputs(snapshot), /Empty build output/u)
    const outputRoot = resolve(snapshot, 'out')
    assert.equal(relative(snapshot, outputRoot), 'out')
    rmSync(outputRoot, { recursive: true })
  })
  check('manifest SHA-256 rejects arrays and non-string coercion without invoking it', () => {
    const hash = '0'.repeat(64)
    const manifest = { schemaVersion: 'devhub-ci-source-v1', candidateScope: 'build-input-snapshot', files: [{ path: 'src/a.ts', type: 'file', size: 1, sha256: hash }] }
    assertManifest(manifest)
    let coercions = 0
    for (const sha256 of [[hash], { toString: () => { coercions++; return hash } }, null, true, 0]) {
      assert.throws(() => assertManifest({ ...manifest, files: [{ ...manifest.files[0], sha256 }] }), /Invalid file record/u)
    }
    assert.equal(coercions, 0)
  })
  check('Windows COM/LPT superscript aliases are rejected without opening device paths', () => {
    for (const prefix of ['COM', 'lpt']) {
      for (const digit of ['¹', '²', '³']) {
        for (const suffix of ['', '.txt']) assert.throws(() => assertRelativePath(`src/${prefix}${digit}${suffix}`), /Unsafe path/u)
      }
    }
    for (const path of ['src/COM10.txt', 'src/LPT0.txt', 'src/COM¹suffix.txt']) assertRelativePath(path)
  })
  check('traversal, Windows reserved paths, duplicate and case-colliding manifest entries are refused', () => {
    for (const path of ['../escape', '/absolute', 'C:/escape', 'src/../escape', 'src\\escape', 'src/a:stream', 'src/CON.txt', 'src/end.']) assert.throws(() => assertRelativePath(path))
    const manifest = scanInputs(snapshot).manifest
    const file = manifest.files[0]
    assert.throws(() => assertManifest({ ...manifest, files: [{ ...file, path: '../escape' }] }))
    assert.throws(() => assertManifest({ ...manifest, files: [file, file] }))
    assert.throws(() => assertManifest({ ...manifest, files: [{ ...file, path: 'src/A.ts' }, { ...file, path: 'src/a.ts' }] }))
  })
  check('detected directory symlinks/junctions and hardlinked files are refused', () => {
    const outside = join(scratch, 'outside')
    mkdirSync(outside)
    write(join(outside, 'fixture.txt'), 'outside')
    const link = join(source, 'src/link')
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    assert.throws(() => scanInputs(source), /link\/junction|Redirected/u)
    rmSync(link)
    const hardlink = join(source, 'src/hardlink.ts')
    linkSync(join(source, 'src/current.ts'), hardlink)
    assert.throws(() => scanInputs(source), /single-link/u)
    rmSync(hardlink)
  })
  check('export pre/post mutation fails without publishing a valid manifest; destinations are never overlaid', () => {
    const failed = join(scratch, 'drifted')
    let copied = false
    assert.throws(() => captureSnapshot(source, failed, (from, to, flags) => {
      copyFileSync(from, to, flags)
      if (!copied) { copied = true; write(join(source, 'src/untracked.ts'), 'changed during export\n') }
    }), /Source drift/u)
    assert(!existsSync(join(failed, 'ci-source-manifest.json')))
    assert.throws(() => captureSnapshot(source, snapshot), /must not exist/u)
    assert.throws(() => captureSnapshot(source, join(source, 'nested')), /separate/u)
  })
  check('mutation after a passing precheck fails the postcheck', () => {
    verifySnapshot(snapshot, expected)
    writeFileSync(current, 'changed after precheck')
    assert.throws(() => verifySnapshot(snapshot, expected), /mismatch/u)
    writeFileSync(current, original)
  })
  check('workflow YAML is dispatch-only, serial, pinned, scoped and propagates every native exit', () => {
    const text = readFileSync(join(project, '.github/workflows/windows-manual-build.yml'), 'utf8')
    const workflow = load(text)
    assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
    assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ['expected_manifest_sha256'])
    assert.deepEqual(workflow.permissions, { contents: 'read' })
    assert.deepEqual(workflow.concurrency, { group: 'devhub-windows-manual-build', 'cancel-in-progress': false })
    assert.deepEqual(Object.keys(workflow.jobs), ['compile'])
    const job = workflow.jobs.compile
    assert.equal(job['runs-on'], 'windows-2022')
    assert.equal(job['timeout-minutes'], 60)
    assert.equal(job.defaults.run.shell, 'pwsh')
    const actions = job.steps.filter(step => step.uses)
    assert.deepEqual(actions.map(step => step.uses), ['actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5', 'actions/setup-node@2028fbc5c25fe9cf00d9f06a71cc4710d4507903', 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'])
    assert.equal(actions[0].with['persist-credentials'], false)
    assert.equal(actions[0].env.GIT_CONFIG_VALUE_0, 'false')
    assert.equal(actions[1].with['node-version'], '24')
    assert.equal(actions[1].with.architecture, 'x64')
    assert.equal(actions[1].with['package-manager-cache'], false)
    const upload = actions[2].with
    assert.equal(upload['retention-days'], 1)
    assert.equal(upload['if-no-files-found'], 'error')
    assert.equal(upload['include-hidden-files'], false)
    assert.deepEqual(upload.path.trim().split('\n'), ['out/main/**', 'out/preload/**', 'out/renderer/**', 'ci-artifacts/source-manifest.json', 'ci-artifacts/source-precheck.json', 'ci-artifacts/source-postcheck.json', 'ci-artifacts/output-manifest.json', 'ci-artifacts/commands.json', 'ci-artifacts/pnpm-version.txt', 'ci-artifacts/build-receipt.json'])
    const runs = job.steps.filter(step => step.run).map(step => step.run)
    for (const run of runs.filter(run => run.includes('node scripts/ci-source-snapshot.mjs'))) assert.match(run, /if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}/u)
    const build = runs.find(run => run.includes('function Invoke-Checked'))
    assert.match(build, /\$code = \$LASTEXITCODE[\s\S]+if \(\$code -ne 0\) \{ throw/u)
    assert.deepEqual([...build.matchAll(/Invoke-Checked -File (?:node|corepack\.cmd) -Arguments @\(([^\n)]*)\)/gu)].map(match => match[1]), ["'--version'", "'--version'", "'pnpm@11.13.1', '--version'", "'pnpm@11.13.1', 'install', '--frozen-lockfile'", "'pnpm@11.13.1', 'run', 'typecheck'", "'pnpm@11.13.1', 'run', 'build'"])
    assert(job.steps.find(step => step.name.startsWith('Reject post-build')).if.includes("always() && steps.precheck.outcome == 'success'"))
    assert(text.indexOf('id: precheck') < text.indexOf('function Invoke-Checked'))
    assert(text.indexOf('Reject post-build') < text.indexOf('Bind successful compile'))
    assert(!/secrets\.|pull_request|\bpush:|continue-on-error|--no-frozen|--publish|rebuild:native|package:win/iu.test(text))
  })
  console.log(JSON.stringify({ checks, status: 'passed', scope: 'fixture source integrity and workflow syntax/static contract only' }))
} finally {
  const rel = relative(parent, scratch)
  assert(rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`), 'Unsafe fixture cleanup')
  rmSync(scratch, { recursive: true, force: true })
}
