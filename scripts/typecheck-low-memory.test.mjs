import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const source = fileURLToPath(new URL('./typecheck-low-memory.mjs', import.meta.url))
const typescript = dirname(createRequire(import.meta.url).resolve('typescript/package.json'))

function project(t, main, config = 'const value = 1; export default value') {
  const root = mkdtempSync(join(tmpdir(), 'devhub-types-test-'))
  const link = join(root, 'node_modules/typescript'), scratch = join(root, 'scratch')
  mkdirSync(join(root, 'node_modules'))
  mkdirSync(join(root, 'scripts'))
  mkdirSync(scratch)
  writeFileSync(join(scratch, 'keep.txt'), 'not a report')
  symlinkSync(typescript, link, process.platform === 'win32' ? 'junction' : 'dir')
  t.after(() => {
    const target = realpathSync(root)
    assert.equal(dirname(target), realpathSync(tmpdir()))
    unlinkSync(link)
    rmSync(target, { recursive: true })
  })
  const options = { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler',
    types: [], lib: ['ES2022'], skipLibCheck: true, strict: true }
  const files = {
    'package.json': JSON.stringify({ type: 'module' }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { ...options, noEmit: false },
      files: ['main.ts'], references: [{ path: './tsconfig.node.json' }] }),
    'tsconfig.node.json': JSON.stringify({ compilerOptions: { ...options, composite: true }, files: ['config.ts'] }),
    'main.ts': main,
    'config.ts': config,
    'scripts/typecheck-low-memory.mjs': readFileSync(source, 'utf8')
  }
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text)
  const result = spawnSync(process.execPath, ['--max-old-space-size=128', join(root, 'scripts/typecheck-low-memory.mjs')],
    { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 1048576,
      env: { ...process.env, TMP: scratch, TEMP: scratch, TMPDIR: scratch } })
  assert.equal(result.error, undefined)
  assert.equal(result.signal, null)
  return { root, scratch, result }
}

test('default entry builds real reference declarations, forces noEmit and cleans only its reports', t => {
  const { root, scratch, result } = project(t, 'import config from "./config"; export const value: number = config')
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, /"passed":true/u)
  assert.ok(existsSync(join(root, 'config.d.ts')))
  assert.equal(existsSync(join(root, 'config.js')), false)
  assert.equal(existsSync(join(root, 'main.js')), false)
  assert.deepEqual(readdirSync(scratch).filter(name => name.startsWith('devhub-typecheck-')), [])
  assert.equal(readFileSync(join(scratch, 'keep.txt'), 'utf8'), 'not a report')
})

test('BOM/CRLF diagnostic locations and failed full-program reports are preserved', t => {
  const { root, scratch, result } = project(t,
    '\uFEFFimport config from "./config";\r\nexport const value: string = config\r\n')
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stderr, /main\.ts\(2,\d+\): error TS2322/u)
  assert.equal(existsSync(join(root, 'main.js')), false)
  const reports = readdirSync(scratch).filter(name => name.startsWith('devhub-typecheck-'))
  assert.equal(reports.length, 1)
  const report = JSON.parse(readFileSync(join(scratch, reports[0], 'program/report.json'), 'utf8'))
  assert.equal(report.passed, false)
  assert.equal(report.completedSourceCount, report.programSourceCount)
  assert.ok(report.diagnostics.some(row => row.code === 2322))
  const build = JSON.parse(readFileSync(join(scratch, reports[0], 'reference-build.json'), 'utf8'))
  assert.equal(build.status, 0)
})

test('reference compiler failure is propagated before any root-program batch can run', t => {
  const { scratch, result } = project(t, 'export const value = 1', 'const value: number = "bad"; export default value')
  assert.notEqual(result.status, 0)
  assert.match(result.stdout + result.stderr, /TS2322/u)
  const reports = readdirSync(scratch).filter(name => name.startsWith('devhub-typecheck-'))
  assert.equal(reports.length, 1)
  const folder = join(scratch, reports[0])
  const build = JSON.parse(readFileSync(join(folder, 'reference-build.json'), 'utf8'))
  assert.equal(result.status, build.status)
  assert.equal(existsSync(join(folder, 'program')), false)
})
