import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import {
  captureConfigInputs, captureWorkerInputs, checkWorkerCache, electronTargetBinding, isolatedRenderer, prepareWorkerCache
} from './prepare-monaco-worker.mjs'

// The bounded task runner supplies an owned fixture directory; never use the product cache or OS temp.
const parent = process.env.DEVHUB_MONACO_TEST_TMPDIR
assert(parent && isAbsolute(parent), 'Set DEVHUB_MONACO_TEST_TMPDIR to an existing owned test directory')
assert.equal(realpathSync.native(parent).toLowerCase(), resolve(parent).toLowerCase())
const sha = value => createHash('sha256').update(value).digest('hex')
const payload = Buffer.from('(function() {\n  "use strict";\n  self.fixture = 1;\n})();\n')
const marker = '\n/* devhub-monaco-worker-cache-v1 '
const end = ' */\n'

function fixture() {
  const root = mkdtempSync(join(parent, 'case-'))
  const monaco = join(root, 'node_modules/.pnpm/monaco-editor@fixture/node_modules/monaco-editor')
  const entry = join(monaco, 'esm/vs/language/typescript/ts.worker.js')
  const dependency = join(monaco, 'esm/vs/editor/editor.worker.js')
  for (const file of [entry, dependency]) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'export const fixture = 1\n') }
  mkdirSync(join(root, 'src/renderer'), { recursive: true })
  writeFileSync(join(root, 'electron.vite.config.ts'), 'export default { renderer: {} }\n')
  return { root, monaco, entry, dependency, cache: join(root, 'src/renderer/public/.devhub-monaco-worker'),
    work: join(root, 'node_modules/.cache/devhub-monaco-worker'),
    bindingSha256: '1'.repeat(64), versions: [{ name: 'monaco-editor', version: 'fixture' }] }
}

function record(context, file) {
  const value = readFileSync(file)
  return { path: relative(context.root, file).split(sep).join('/'), bytes: value.length, sha256: sha(value) }
}

function generated(context, stage) {
  const file = join(stage, 'generated-worker.js')
  writeFileSync(file, payload, { flag: 'wx' })
  return { payload: file,
    inputs: [context.entry, context.dependency].map(file => record(context, file)).sort((a, b) => a.path < b.path ? -1 : 1),
    configInputs: [record(context, join(context.root, 'electron.vite.config.ts'))] }
}

const asset = context => join(context.cache, 'ts.worker.js')
const seed = context => prepareWorkerCache(context, generated, () => context)
const stages = context => readdirSync(context.work).filter(name => name.startsWith('.stage-'))

test('effective Electron target treats unset/empty/default auto-fill equally and preserves explicit override keys', () => {
  const initial = electronTargetBinding('39.2.5', undefined)
  assert.deepEqual(initial, { installedVersion: '39.2.5', effectiveMajor: '39' })
  assert.deepEqual(electronTargetBinding('39.2.5', ''), initial)
  assert.deepEqual(electronTargetBinding('39.2.5', '39'), initial)
  assert.deepEqual(electronTargetBinding('39.2.5', '38'), { installedVersion: '39.2.5', effectiveMajor: '38' })
  assert.notDeepEqual(electronTargetBinding('39.2.5', '039'), initial)
  assert.throws(() => electronTargetBinding('39.2.5', true), /ELECTRON_MAJOR_OVERRIDE/u)
  assert.throws(() => electronTargetBinding('39.2.5', '39x'), /ELECTRON_MAJOR_VALUE/u)
  assert.throws(() => electronTargetBinding('../not-a-version', undefined), /ELECTRON_VERSION/u)
})

test('actual cache binding stays valid after default major auto-fill; explicit target/installed major/version drift invalidates', async () => {
  const context = fixture()
  const binding = (version, override) => sha(JSON.stringify(electronTargetBinding(version, override)))
  context.bindingSha256 = binding('39.2.5', undefined)
  await seed(context)
  assert(checkWorkerCache({ ...context, bindingSha256: binding('39.2.5', '39') }).valid)
  for (const [version, override] of [['39.2.5', '38'], ['40.0.0', undefined], ['39.2.6', undefined], ['39.2.6', '38']]) {
    assert.equal(checkWorkerCache({ ...context, bindingSha256: binding(version, override) }).valid, false)
  }
})

function manifest(context) {
  const bytes = readFileSync(asset(context))
  const start = bytes.lastIndexOf(marker)
  return JSON.parse(Buffer.from(bytes.subarray(start + marker.length, bytes.length - end.length).toString(), 'base64').toString())
}

function rewrite(context, change) {
  const value = manifest(context)
  change(value)
  writeFileSync(asset(context), Buffer.concat([payload, Buffer.from(marker + Buffer.from(JSON.stringify(value)).toString('base64') + end)]))
}

test('import has no CLI side effects; a miss publishes one complete IIFE and a hit never generates', async () => {
  const context = fixture()
  const before = process.env.GOMAXPROCS
  await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'prepare-monaco-worker.mjs')).href + '?import-only')
  assert.equal(process.env.GOMAXPROCS, before)
  assert(!existsSync(context.cache))
  let calls = 0
  const first = await prepareWorkerCache(context, (...args) => { calls++; return generated(...args) }, () => context)
  assert.equal(calls, 1)
  assert.equal(first.hit, false)
  assert.equal(first.manifest.output.sha256, sha(payload))
  assert.equal(first.manifest.output.bytes, payload.length)
  assert.notEqual(first.cacheSha256, sha(payload))
  assert.equal(first.cacheSha256, sha(readFileSync(asset(context))))
  assert(readFileSync(asset(context)).subarray(0, payload.length).equals(payload))
  assert(!JSON.stringify(first.manifest).includes(context.root))
  assert(first.manifest.inputs.every(row => !isAbsolute(row.path) && !row.path.includes('\\')))
  const hit = await prepareWorkerCache(context, () => assert.fail('A verified hit must not generate'), () => context)
  assert.equal(hit.hit, true)
  assert.equal(hit.cacheSha256, first.cacheSha256)
  assert(!existsSync(join(context.work, '.prepare.lock')))
  assert.deepEqual(stages(context), [])
})

test('every worker/config byte and tool binding/version is checked; drift cold-generates instead of hitting', async () => {
  for (const file of ['entry', 'dependency', 'config']) {
    const context = fixture()
    await seed(context)
    writeFileSync(file === 'config' ? join(context.root, 'electron.vite.config.ts') : context[file], 'export const changed = 2\n')
    assert.equal(checkWorkerCache(context).valid, false)
    let generatedOnce = 0
    const result = await prepareWorkerCache(context, (...args) => { generatedOnce++; return generated(...args) }, () => context)
    assert.equal(result.hit, false)
    assert.equal(generatedOnce, 1)
    assert(checkWorkerCache(context).valid)
  }
  const context = fixture()
  await seed(context)
  assert.equal(checkWorkerCache({ ...context, bindingSha256: '2'.repeat(64) }).valid, false)
  assert.equal(checkWorkerCache({ ...context, versions: [{ name: 'monaco-editor', version: 'changed' }] }).valid, false)
})

test('payload corruption and an incomplete/non-IIFE payload are refused', async () => {
  const context = fixture()
  await seed(context)
  const bytes = readFileSync(asset(context))
  bytes[bytes.indexOf('fixture = 1') + 'fixture = '.length] = '2'.charCodeAt(0)
  writeFileSync(asset(context), bytes)
  assert.equal(checkWorkerCache(context).valid, false)
  const incomplete = fixture()
  await assert.rejects(prepareWorkerCache(incomplete, (ctx, stage) => {
    const result = generated(ctx, stage)
    writeFileSync(result.payload, 'export const truncated = true\n')
    return result
  }, () => incomplete), /CACHE_NOT_COMPLETE_IIFE/u)
})

for (const [name, change] of [
  ['parent traversal', value => { value.inputs[0].path = '../escape.js' }],
  ['absolute path', value => { value.inputs[0].path = 'C:/private/escape.js' }],
  ['backslash traversal', value => { value.inputs[0].path = '..\\escape.js' }],
  ['empty graph', value => { value.inputs = [] }],
  ['missing entry', value => { value.inputs = value.inputs.filter(row => !row.path.endsWith('/typescript/ts.worker.js')) }],
  ['duplicate/case-alias path', value => { value.inputs.push({ ...value.inputs[0], path: value.inputs[0].path.toUpperCase() }) }],
  ['boolean byte count', value => { value.inputs[0].bytes = true }],
  ['unknown field', value => { value.extra = 'ignored data' }],
  ['wrong output length', value => { value.output.bytes-- }],
  ['invalid digest', value => { value.inputs[0].sha256 = [] }]
]) {
  test(`malformed manifest refuses ${name}`, async () => {
    const context = fixture()
    await seed(context)
    rewrite(context, change)
    assert.equal(checkWorkerCache(context).valid, false)
  })
}

test('canonical JSON rejects duplicate keys and non-object manifests before accepting metadata', async () => {
  for (const text of ['null', '[]', '{"output":0,"output":1}', '{"\\u0061":1,"a":2}']) {
    const context = fixture()
    await seed(context)
    writeFileSync(asset(context), Buffer.concat([payload, Buffer.from(marker + Buffer.from(text).toString('base64') + end)]))
    assert.equal(checkWorkerCache(context).valid, false)
  }
})

test('a competing producer is rejected without generating or replacing the first producer lock', async () => {
  const context = fixture()
  let release
  const pending = prepareWorkerCache(context, async (...args) => {
    await new Promise(resolve => { release = resolve })
    return generated(...args)
  }, () => context)
  assert(existsSync(join(context.work, '.prepare.lock')))
  await assert.rejects(prepareWorkerCache(context, () => assert.fail('Competing generation started'), () => context), /CACHE_BUSY/u)
  release()
  assert.equal((await pending).hit, false)
  assert(checkWorkerCache(context).valid)
  assert(!existsSync(join(context.work, '.prepare.lock')))
})

test('an interrupted/stale lock is retained and never automatically stolen', async () => {
  const context = fixture()
  mkdirSync(context.work, { recursive: true })
  const lock = join(context.work, '.prepare.lock')
  writeFileSync(lock, 'retained interrupted producer evidence', { flag: 'wx' })
  const before = readFileSync(lock)
  await assert.rejects(prepareWorkerCache(context, () => assert.fail('Stale-lock generation started'), () => context), /CACHE_BUSY/u)
  assert(readFileSync(lock).equals(before))
  assert(!existsSync(asset(context)))
})

test('generation, post-load input drift and binding drift fail before publication and settle their own stage/lock', async () => {
  for (const mode of ['generation', 'input', 'binding']) {
    const context = fixture()
    await seed(context)
    const old = readFileSync(asset(context))
    const next = { ...context, bindingSha256: '2'.repeat(64) }
    let publications = 0
    await assert.rejects(prepareWorkerCache(next, (ctx, stage) => {
      if (mode === 'generation') throw new Error('CONTROLLED_GENERATION_FAILURE')
      const result = generated(ctx, stage)
      if (mode === 'input') writeFileSync(context.dependency, 'changed after graph load\n')
      return result
    }, () => mode === 'binding' ? { ...next, bindingSha256: '3'.repeat(64) } : next,
    () => { publications++; assert.fail('Invalid result reached publication') }))
    assert.equal(publications, 0)
    assert(readFileSync(asset(context)).equals(old))
    assert(!existsSync(join(context.work, '.prepare.lock')))
    assert.deepEqual(stages(context), [])
  }
})

test('one atomic publish retains the old verified asset until commit; a failed rename keeps its bytes and backup', async () => {
  const context = fixture()
  await seed(context)
  const old = readFileSync(asset(context))
  const next = { ...context, bindingSha256: '2'.repeat(64) }
  let calls = 0
  let caught
  try {
    await prepareWorkerCache(next, generated, () => next, (candidate, target) => {
      calls++
      assert(readFileSync(target).equals(old))
      assert(checkWorkerCache(next, candidate).valid)
      throw Object.assign(new Error('CONTROLLED_RENAME_FAILURE'), { code: 'EACCES' })
    })
  } catch (error) { caught = error }
  assert.equal(calls, 1)
  assert(caught && caught.published === false && caught.previousCache)
  assert.equal(caught.previousCacheSha256, sha(old))
  assert(checkWorkerCache(context, join(context.root, caught.previousCache)).valid)
  assert(readFileSync(asset(context)).equals(old))
  assert(!existsSync(join(context.work, '.prepare.lock')))
  assert.deepEqual(stages(context), [])
  let commits = 0
  const result = await prepareWorkerCache(next, generated, () => next, (candidate, target) => {
    commits++
    assert(readFileSync(target).equals(old))
    renameSync(candidate, target)
  })
  assert.equal(commits, 1)
  assert.equal(result.hit, false)
  assert(checkWorkerCache(next).valid)
})

test('post-commit cleanup failure is nonzero/explicitly published and preserves a verifiable old backup', async () => {
  const context = fixture()
  await seed(context)
  const old = readFileSync(asset(context))
  const next = { ...context, bindingSha256: '2'.repeat(64) }
  let caught
  try {
    await prepareWorkerCache(next, generated, () => next, (candidate, target) => {
      renameSync(candidate, target)
      writeFileSync(join(context.work, '.prepare.lock'), 'controlled replacement metadata')
    })
  } catch (error) { caught = error }
  assert(caught instanceof AggregateError && caught.published === true)
  assert(caught.previousCache && caught.previousCacheSha256 === sha(old))
  assert(checkWorkerCache(context, join(context.root, caught.previousCache)).valid)
  assert(checkWorkerCache(next).valid)
  assert.deepEqual(stages(context), [])
  assert(existsSync(join(context.work, '.prepare.lock')), 'Replaced lock evidence must not be deleted')
})

test('cache output cannot be redirected outside its single dedicated directory', async () => {
  const context = fixture()
  await assert.rejects(prepareWorkerCache({ ...context, cache: join(context.root, 'outside') }, generated, () => context), /CACHE_DIRECTORY_SCOPE/u)
  await assert.rejects(prepareWorkerCache({ ...context, work: join(context.root, 'outside') }, generated, () => context), /CACHE_WORK_SCOPE/u)
  assert(!existsSync(join(context.root, 'outside')))
})

test('generation/rename failures followed by a valid cache hit expose only the worker file in public', async () => {
  for (const failure of ['generation', 'rename']) {
    const context = fixture()
    await seed(context)
    const old = readFileSync(asset(context))
    const next = { ...context, bindingSha256: '2'.repeat(64) }
    let caught
    try {
      await prepareWorkerCache(next, (ctx, stage) => {
        assert.equal(dirname(stage), context.work)
        mkdirSync(join(stage, 'probe'))
        writeFileSync(join(stage, 'probe/index.html'), '<script>controlled diagnostic probe</script>')
        writeFileSync(join(stage, 'only-monaco-worker.mjs'), JSON.stringify({ privateAbsolutePath: context.root }))
        if (failure === 'generation') throw new Error('CONTROLLED_GENERATION_FAILURE')
        return generated(ctx, stage)
      }, () => next, () => { throw new Error('CONTROLLED_RENAME_FAILURE') })
    } catch (error) { caught = error }
    assert(caught && caught.published === false)
    assert(readFileSync(asset(context)).equals(old))
    if (caught.previousCache) assert.equal(dirname(join(context.root, caught.previousCache)), context.work)
    const hit = await prepareWorkerCache(context, () => assert.fail('Old verified cache must hit'), () => context)
    assert.equal(hit.hit, true)
    assert.deepEqual(readdirSync(context.cache), ['ts.worker.js'])
    assert(!readFileSync(asset(context)).includes(Buffer.from(context.root)))
  }
})

test('retained private stage/config/probe and previous backup after cleanup failure cannot leak on a subsequent cache hit', async () => {
  const context = fixture()
  await seed(context)
  const next = { ...context, bindingSha256: '2'.repeat(64) }
  const retained = join(context.work, 'retained-controlled-stage')
  let caught
  try {
    await prepareWorkerCache(next, (ctx, stage) => {
      mkdirSync(join(stage, 'probe'))
      writeFileSync(join(stage, 'probe/index.html'), '<script>private probe</script>')
      writeFileSync(join(stage, 'only-monaco-worker.mjs'), JSON.stringify({ privateAbsolutePath: context.root }))
      return generated(ctx, stage)
    }, () => next, (candidate, target) => {
      renameSync(candidate, target)
      // Actual finalizer cannot find its original stage; it must still close/remove the private lock.
      renameSync(dirname(candidate), retained)
    })
  } catch (error) { caught = error }
  assert(caught instanceof AggregateError && caught.published === true && caught.previousCache)
  assert.equal(dirname(join(context.root, caught.previousCache)), context.work)
  assert(existsSync(join(retained, 'only-monaco-worker.mjs')))
  assert(existsSync(join(retained, 'probe/index.html')))
  assert(!existsSync(join(context.work, '.prepare.lock')))
  const hit = await prepareWorkerCache(next, () => assert.fail('Published verified cache must hit'), () => next)
  assert.equal(hit.hit, true)
  assert.deepEqual(readdirSync(context.cache), ['ts.worker.js'])
  assert(!readFileSync(asset(context)).includes(Buffer.from(context.root)))
  assert(existsSync(join(context.root, caught.previousCache)), 'Cache hit must not scavenge prior failure evidence')
})

test('unexpected public files refuse a cache hit without generating or deleting the foreign evidence', async () => {
  const context = fixture()
  await seed(context)
  const file = join(context.cache, 'unexpected-selector.mjs')
  writeFileSync(file, 'retained foreign evidence', { flag: 'wx' })
  assert.equal(checkWorkerCache(context).valid, false)
  await assert.rejects(prepareWorkerCache(context, () => assert.fail('Unexpected public tree reached generation'), () => context), /CACHE_PUBLIC_EXTRA_FILES/u)
  assert.equal(readFileSync(file, 'utf8'), 'retained foreign evidence')
  assert(readFileSync(asset(context)).subarray(0, payload.length).equals(payload))
})

test('worker plugin captures all original module bytes without changing load results; IIFE-only metadata is bounded', () => {
  const context = fixture()
  const stage = mkdtempSync(join(parent, 'plugin-'))
  const plugin = captureWorkerInputs({ ...context, stage })
  for (const id of [context.entry, context.dependency]) assert.equal(plugin.load(id), null)
  plugin.buildEnd.call({ getModuleIds: () => [context.entry, context.dependency] })
  assert.equal(JSON.parse(readFileSync(join(stage, 'worker-inputs.json'))).length, 2)
  assert(!existsSync(join(stage, 'worker-output.json')))
  const chunk = { type: 'chunk', fileName: 'assets/ts.worker-fixture.js', isEntry: true,
    imports: [], dynamicImports: [], referencedFiles: [], map: null }
  assert.throws(() => plugin.generateBundle({ format: 'es' }, { fixture: chunk }), /WORKER_NOT_SELF_CONTAINED_IIFE/u)
  plugin.generateBundle({ format: 'iife' }, { fixture: chunk })
  assert.deepEqual(JSON.parse(readFileSync(join(stage, 'worker-output.json'))), { fileName: chunk.fileName })
  assert.throws(() => plugin.load('\0virtual'), /WORKER_MODULE_OUTSIDE_MONACO/u)
  assert.throws(() => plugin.load(context.entry + '?query'), /WORKER_MODULE_OUTSIDE_MONACO/u)
  assert.throws(() => plugin.load(join(context.root, 'electron.vite.config.ts')), /WORKER_MODULE_OUTSIDE_MONACO/u)
})

test('worker plugin refuses missing graph IDs, missing entry and source drift after load', () => {
  for (const mode of ['missing', 'entry', 'drift']) {
    const context = fixture()
    const stage = mkdtempSync(join(parent, 'plugin-refusal-'))
    const plugin = captureWorkerInputs({ ...context, stage })
    assert.equal(plugin.load(context.entry), null)
    if (mode === 'drift') writeFileSync(context.entry, 'changed after load\n')
    const ids = mode === 'missing' ? [context.entry, context.dependency] : mode === 'entry' ? [context.dependency] : [context.entry]
    assert.throws(() => plugin.buildEnd.call({ getModuleIds: () => ids }))
    assert(!existsSync(join(stage, 'worker-inputs.json')))
  }
})

test('isolated renderer retains all original plugins/options and zero-argument worker callback; only probe/input/capture change', async () => {
  const context = fixture()
  const stage = mkdtempSync(join(parent, 'selector-'))
  const mainPlugin = { name: 'original-react' }
  const workerPlugin = { name: 'original-worker' }
  const output = { manualChunks: { kept: ['kept'] } }
  let calls = 0
  const original = { root: 'original-root', plugins: [mainPlugin], resolve: { alias: { kept: 'same' } },
    build: { minify: true, sourcemap: false, rollupOptions: { output, input: { old: 'old.html' } } },
    worker: { format: 'iife', rollupOptions: { treeshake: false }, plugins: (...args) => { assert.equal(args.length, 0); calls++; return [workerPlugin] } } }
  const selected = isolatedRenderer(original, { ...context, stage, probe: stage })
  assert.equal(calls, 0)
  assert.equal(selected.plugins, original.plugins)
  assert.equal(selected.resolve, original.resolve)
  assert.equal(selected.build.minify, original.build.minify)
  assert.equal(selected.build.sourcemap, original.build.sourcemap)
  assert.equal(selected.build.rollupOptions.output, output)
  assert.deepEqual(selected.build.rollupOptions.input, { index: join(stage, 'index.html') })
  assert.equal(selected.worker.rollupOptions, original.worker.rollupOptions)
  assert.equal(selected.worker.format, 'iife')
  const rawWorkerPlugins = selected.worker.plugins()
  assert(Array.isArray(rawWorkerPlugins), 'Vite worker plugin factory must return an array synchronously')
  const plugins = (await Promise.all(rawWorkerPlugins)).flat(Infinity)
  assert.equal(calls, 1)
  assert.equal(plugins[0], workerPlugin)
  assert.equal(plugins[1].name, 'devhub-complete-monaco-worker-inputs')
  assert.deepEqual(original.build.rollupOptions.input, { old: 'old.html' })
})

test('config inputs normalize absolute, relative and separator aliases before deduplication', () => {
  const context = fixture()
  const config = join(context.root, 'electron.vite.config.ts')
  const stage = join(context.work, '.stage-config')
  const dependencies = [config, config.split(sep).join('/'), relative(process.cwd(), config), join(stage, 'selector.mjs')]
  assert.deepEqual(captureConfigInputs(context.root, dependencies, stage), [record(context, config)])
})
