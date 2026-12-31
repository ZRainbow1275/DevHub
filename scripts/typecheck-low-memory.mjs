import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const SELF = fileURLToPath(import.meta.url)
const hash = value => createHash('sha256').update(value).digest('hex')
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const slash = file => resolve(file).replaceAll('\\', '/')

export function loadProgram(configPath) {
  const config = slash(configPath)
  const tsPath = createRequire(resolve(dirname(config), 'package.json')).resolve('typescript')
  const ts = createRequire(import.meta.url)(tsPath)
  const fatal = [], readInputs = new Map()
  const readFile = file => {
    const text = ts.sys.readFile(file)
    if (text !== undefined) readInputs.set(slash(file), hash(text))
    return text
  }
  const parsed = ts.getParsedCommandLineOfConfigFile(config, { noEmit: true },
    { ...ts.sys, readFile, onUnRecoverableConfigFileDiagnostic: diagnostic => fatal.push(diagnostic) })
  assert.ok(parsed && fatal.length === 0, `Cannot read config: ${config}`)
  const host = ts.createCompilerHost(parsed.options)
  host.readFile = readFile
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options,
    projectReferences: parsed.projectReferences, host,
    configFileParsingDiagnostics: [...(parsed.options.configFile?.parseDiagnostics ?? []), ...parsed.errors] })
  const configs = [], seen = new Set()
  function addConfig(file) {
    const name = slash(file)
    if (!seen.has(name)) { seen.add(name);configs.push({ file: name, sha256: hash(readFileSync(name)) }) }
  }
  addConfig(config)
  for (const file of parsed.options.configFile?.extendedSourceFiles ?? []) addConfig(file)
  function references(items) {
    for (const item of items ?? []) if (item && !seen.has(slash(item.sourceFile.fileName))) {
      addConfig(item.sourceFile.fileName)
      for (const file of item.sourceFile.extendedSourceFiles ?? []) addConfig(file)
      references(item.references)
    }
  }
  references(program.getResolvedProjectReferences())
  const sources = program.getSourceFiles().map(file => ({ file: slash(file.fileName),
    sha256: hash(file.text), declaration: file.isDeclarationFile, characters: file.text.length }))
    .sort((a, b) => a.file.localeCompare(b.file, 'en'))
  const options = { ...parsed.options }
  delete options.configFile
  const sourceNames = new Set(sources.map(row => row.file))
  const metadata = [...readInputs].filter(([file]) => !sourceNames.has(file))
    .map(([file, sha256]) => ({ file, sha256 })).sort((a, b) => a.file.localeCompare(b.file, 'en'))
  const context = { config: slash(config), typescript: ts.version, compilerSha256: hash(readFileSync(tsPath)),
    rootNames: parsed.fileNames.map(slash), options, projectReferences: parsed.projectReferences ?? [],
    configs: configs.sort((a, b) => a.file.localeCompare(b.file, 'en')), sources, metadata }
  return { ts, parsed, program, context, fingerprint: hash(JSON.stringify(context)) }
}

export function diagnosticRows(ts, diagnostics) {
  const row = item => ({ file: item.file ? slash(item.file.fileName) : null,
    start: item.start ?? null, length: item.length ?? null, code: item.code,
    category: ts.DiagnosticCategory[item.category], message: ts.flattenDiagnosticMessageText(item.messageText, '\n'),
    related: (item.relatedInformation ?? []).map(row) })
  return diagnostics.map(row)
}

export function uniqueDiagnostics(rows) {
  return [...new Map(rows.map(row => [JSON.stringify(row), row])).entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'en')).map(([, row]) => row)
}

export function collectBatch(loaded, files) {
  const { ts, program } = loaded
  const byName = new Map(program.getSourceFiles().map(file => [slash(file.fileName), file]))
  const rows = []
  // Every worker has the original complete program. Only accumulated diagnostic work is partitioned.
  for (const name of files) {
    const source = byName.get(name)
    assert.ok(source, `Source not in complete program: ${name}`)
    rows.push(...diagnosticRows(ts, ts.getPreEmitDiagnostics(program, source)))
  }
  if (files.length === 0) rows.push(...diagnosticRows(ts, ts.getPreEmitDiagnostics(program)))
  return uniqueDiagnostics(rows)
}

function assertSourceCurrent(loaded) {
  assert.deepEqual(loaded.program.getSourceFiles().map(file => slash(file.fileName)).sort(),
    loaded.context.sources.map(row => row.file).sort(), 'Program source set changed during diagnostics')
  for (const file of loaded.program.getSourceFiles()) assert.equal(loaded.ts.sys.readFile(file.fileName), file.text, `Source drift: ${file.fileName}`)
  for (const row of loaded.context.configs) assert.equal(hash(readFileSync(row.file)), row.sha256, `Config drift: ${row.file}`)
  for (const row of loaded.context.metadata) {
    const text = loaded.ts.sys.readFile(row.file)
    assert.ok(text !== undefined, `Metadata disappeared: ${row.file}`)
    assert.equal(hash(text), row.sha256, `Metadata drift: ${row.file}`)
  }
}

function makeBatches(sources) {
  const batches = []
  const declarations = sources.filter(row => row.declaration).map(row => row.file)
  if (declarations.length) batches.push(declarations)
  let small = []
  const flush = () => { if (small.length) batches.push(small);small = [] }
  for (const row of sources.filter(row => !row.declaration)) {
    if (row.characters > 131072) { flush();batches.push([row.file]) }
    else { small.push(row.file);if (small.length === 16) flush() }
  }
  flush()
  if (batches.length === 0) batches.push([])
  return batches
}

function readPlan(file) {
  const plan = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(plan.schemaVersion, 'devhub-full-type-plan-v1')
  assert.equal(hash(JSON.stringify(plan.context)), plan.fingerprint, 'Plan context hash mismatch')
  assert.ok(Array.isArray(plan.batches) && plan.batches.length > 0, 'Plan batches missing')
  return plan
}

function worker(mode, config, output, planPath, batchPath) {
  const loaded = loadProgram(config)
  console.log(JSON.stringify({ stage: 'complete-program-created', sources: loaded.context.sources.length,
    heapMiB: process.memoryUsage().heapUsed / 2 ** 20, rssMiB: process.memoryUsage().rss / 2 ** 20 }))
  if (mode === 'plan') {
    assertSourceCurrent(loaded)
    save(output, { schemaVersion: 'devhub-full-type-plan-v1', context: loaded.context, fingerprint: loaded.fingerprint,
      batches: makeBatches(loaded.context.sources) })
    return
  }
  const plan = readPlan(planPath)
  assert.equal(loaded.fingerprint, plan.fingerprint, 'Complete program changed between workers')
  const files = JSON.parse(readFileSync(batchPath, 'utf8'))
  assert.ok(Array.isArray(files) && new Set(files).size === files.length)
  const rows = collectBatch(loaded, files)
  assertSourceCurrent(loaded)
  save(output, { schemaVersion: 'devhub-full-type-batch-v1', fingerprint: loaded.fingerprint,
    files, diagnostics: rows, sourceCas: true })
  console.log(JSON.stringify({ stage: 'complete-batch-saved', checked: files.length,
    errors: rows.filter(row => row.category === 'Error').length,
    heapMiB: process.memoryUsage().heapUsed / 2 ** 20, rssMiB: process.memoryUsage().rss / 2 ** 20 }))
}

export function coordinate(configPath, outputDirectory, workerHeapMiB = 1280) {
  const config = resolve(configPath), out = resolve(outputDirectory)
  mkdirSync(out, { recursive: false })
  let attempt = 0
  function execute(mode, file, plan = '', batch = '') {
    const args = ['--max-old-space-size=' + workerHeapMiB, '--max-semi-space-size=16', SELF, '--worker', mode, config, file, plan, batch]
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1048576 })
    const log = { status: result.status, signal: result.signal, error: result.error?.message ?? null,
      stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
    save(resolve(out, `worker-${String(attempt++).padStart(3, '0')}.json`), log)
    return log
  }
  const planPath = resolve(out, 'plan.json')
  const planRun = execute('plan', planPath)
  assert.equal(planRun.status, 0, 'Complete-program planning did not finish')
  const plan = readPlan(planPath)
  const queue = [...plan.batches], completed = [], diagnostics = []
  while (queue.length) {
    const files = queue.shift(), tag = String(attempt).padStart(3, '0')
    const input = resolve(out, `batch-${tag}.json`), resultPath = resolve(out, `result-${tag}.json`)
    save(input, files)
    const result = execute('batch', resultPath, planPath, input)
    if (result.status !== 0) {
      const oom = result.status === 134 && /heap out of memory/u.test(result.stderr)
      if (oom && files.length > 1) {
        const half = Math.ceil(files.length / 2)
        queue.unshift(files.slice(0, half), files.slice(half))
        continue
      }
      throw new Error(`Typecheck worker failed: status=${result.status}, signal=${result.signal}`)
    }
    const value = JSON.parse(readFileSync(resultPath, 'utf8'))
    assert.equal(value.schemaVersion, 'devhub-full-type-batch-v1')
    assert.equal(value.fingerprint, plan.fingerprint)
    assert.equal(value.sourceCas, true)
    assert.deepEqual(value.files, files)
    completed.push(...files)
    diagnostics.push(...value.diagnostics)
    console.log(JSON.stringify({ stage: 'batch-complete', done: completed.length,
      total: plan.context.sources.length, remainingBatches: queue.length }))
  }
  assert.deepEqual([...completed].sort(), plan.context.sources.map(row => row.file).sort())
  const rows = uniqueDiagnostics(diagnostics)
  const report = { schemaVersion: 'devhub-complete-low-memory-typecheck-v1', fingerprint: plan.fingerprint,
    typescript: plan.context.typescript, rootCount: plan.context.rootNames.length,
    programSourceCount: plan.context.sources.length, completedSourceCount: completed.length,
    diagnostics: rows, passed: rows.length === 0,
    workerHeapMiB, maximumConcurrentWorkers: 1, fullProgramContextPreserved: true }
  save(resolve(out, 'report.json'), report)
  return report
}


function printDiagnostic(row, indent = '') {
  let location = row.file ?? 'TypeScript'
  if (row.file && row.start !== null) {
    const text = readFileSync(row.file, 'utf8').replace(/^\uFEFF/u, '')
    const before = text.slice(0, row.start).split(/\r\n?|\n/u)
    location += '(' + before.length + ',' + (before.at(-1).length + 1) + ')'
  }
  console.error(indent + location + ': ' + row.category.toLowerCase() + ' TS' + row.code + ': ' + row.message)
  for (const related of row.related) printDiagnostic(related, indent + '  ')
}

function runCli() {
  assert.ok(process.argv.length === 2 || process.argv.length === 4,
    'Usage: typecheck-low-memory.mjs [<tsconfig> <new-report-directory>]')
  const project = resolve(dirname(SELF), '..')
  const config = resolve(process.argv[2] ?? join(project, 'tsconfig.json'))
  const owned = process.argv.length === 2 ? mkdtempSync(join(tmpdir(), 'devhub-typecheck-')) : null
  const out = owned ?? resolve(process.argv[3])
  if (!owned) mkdirSync(out, { recursive: false })
  try {
    if (config === resolve(project, 'tsconfig.json')) {
      const compiler = createRequire(import.meta.url).resolve('typescript/bin/tsc')
      const args = ['--max-old-space-size=512', compiler, '--build', join(project, 'tsconfig.node.json'),
        '--emitDeclarationOnly', '--pretty', 'false']
      const result = spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8',
        windowsHide: true, maxBuffer: 1048576 })
      save(join(out, 'reference-build.json'), { command: [process.execPath, ...args],
        status: result.status, signal: result.signal, error: result.error?.message ?? null,
        stdout: result.stdout ?? '', stderr: result.stderr ?? '' })
      if (result.stdout) process.stdout.write(result.stdout)
      if (result.stderr) process.stderr.write(result.stderr)
      if (result.error || result.signal || result.status !== 0) {
        process.exitCode = typeof result.status === 'number' && result.status !== 0 ? result.status : 1
        return
      }
    }
    const report = coordinate(config, join(out, 'program'))
    for (const row of report.diagnostics) printDiagnostic(row)
    console.log(JSON.stringify({ stage: 'typecheck-complete', passed: report.passed,
      rootCount: report.rootCount, sourceCount: report.completedSourceCount, fingerprint: report.fingerprint }))
    process.exitCode = report.passed ? 0 : 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  } finally {
    if (owned && process.exitCode === 0) {
      const target = realpathSync(owned)
      assert.equal(dirname(target), realpathSync(tmpdir()), 'Temporary report escaped its owned parent')
      rmSync(target, { recursive: true })
    } else if (process.exitCode !== 0) console.error('Typecheck reports: ' + out)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  if (process.argv[2] === '--worker') worker(...process.argv.slice(3))
  else runCli()
}
