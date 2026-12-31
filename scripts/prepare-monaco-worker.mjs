import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync, closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertRelativePath } from './ci-source-snapshot.mjs'

const SELF = fileURLToPath(import.meta.url)
const SCHEMA = 'devhub-monaco-ts-worker-cache-v1'
const TRAILER = '\n/* devhub-monaco-worker-cache-v1 '
const END = ' */\n'
const FILE_LIMIT = 64 * 1024 * 1024
const JSON_LIMIT = 1024 * 1024
const TRAILER_LIMIT = 2 * JSON_LIMIT
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const inside = (root, path) => { const part = relative(root, path); return part && !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`) }
const hash = value => createHash('sha256').update(value).digest('hex')
const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String).join(':')
const json = value => JSON.stringify(value)

function plain(path) {
  path = resolve(path)
  if (dirname(path) !== path) plain(dirname(path))
  const stat = lstatSync(path, { bigint: true })
  assert(!stat.isSymbolicLink() && same(realpathSync.native(path), path), 'CACHE_PATH_REDIRECTED')
  return stat
}

function digestFile(path, limit = FILE_LIMIT) {
  const before = plain(path)
  assert(before.isFile() && before.size <= BigInt(limit), 'CACHE_FILE_BUDGET')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), 'CACHE_FILE_CHANGED')
    const buffer = Buffer.allocUnsafe(65536)
    const sha = createHash('sha256')
    let bytes = 0
    for (let size; (size = readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      bytes += size
      assert(bytes <= limit, 'CACHE_FILE_BUDGET')
      sha.update(buffer.subarray(0, size))
    }
    assert.equal(BigInt(bytes), before.size, 'CACHE_FILE_CHANGED')
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), 'CACHE_FILE_CHANGED')
    assert.equal(identity(plain(path)), identity(before), 'CACHE_FILE_CHANGED')
    return { bytes, sha256: sha.digest('hex') }
  } finally { closeSync(fd) }
}

function record(root, path, limit) {
  path = resolve(path)
  const name = relative(root, path).split(sep).join('/')
  assertRelativePath(name)
  return { path: name, ...digestFile(path, limit) }
}

function readAt(fd, length, position) {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const count = readSync(fd, buffer, offset, length - offset, position + offset)
    assert(count > 0, 'CACHE_ASSET_SHORT_READ')
    offset += count
  }
  return buffer
}

function assertIife(fd, bytes) {
  const first = readAt(fd, Math.min(bytes, 128), 0).toString('utf8')
  const last = readAt(fd, Math.min(bytes, 128), Math.max(0, bytes - 128)).toString('utf8')
  assert(/^(?:var [\w$]+\s*=\s*)?\((?:function\s*\(|\(\)\s*=>)/u.test(first)
    && /\}\)\(\);?\s*$/u.test(last), 'CACHE_NOT_COMPLETE_IIFE')
}

function keys(value, names) {
  assert(value && typeof value === 'object' && !Array.isArray(value) && json(Object.keys(value).sort()) === json([...names].sort()), 'CACHE_MANIFEST_FIELDS')
}

function rows(root, values, scope, required) {
  assert(Array.isArray(values) && values.length > 0 && values.length <= 512, 'CACHE_INPUT_COUNT')
  let previous = ''
  let total = 0
  const seen = new Set()
  for (const row of values) {
    keys(row, ['path', 'bytes', 'sha256'])
    assertRelativePath(row.path)
    assert(row.path > previous && !seen.has(row.path.toLowerCase()), 'CACHE_INPUT_ORDER')
    assert(Number.isSafeInteger(row.bytes) && row.bytes >= 0 && row.bytes <= FILE_LIMIT
      && typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(row.sha256), 'CACHE_INPUT_RECORD')
    const path = resolve(root, row.path)
    assert(inside(scope, path), 'CACHE_INPUT_OUTSIDE_SCOPE')
    assert.deepEqual(record(root, path), row, 'CACHE_INPUT_DRIFT')
    total += row.bytes
    assert(total <= 128 * 1024 * 1024, 'CACHE_INPUT_BYTES')
    previous = row.path
    seen.add(row.path.toLowerCase())
  }
  if (required) assert(values.some(row => same(resolve(root, row.path), required)), 'CACHE_ENTRY_MISSING')
}

function trailer(manifest) {
  const text = json(manifest)
  assert(Buffer.byteLength(text) <= JSON_LIMIT, 'CACHE_MANIFEST_BUDGET')
  return Buffer.from(TRAILER + Buffer.from(text).toString('base64') + END)
}

function readAsset(path) {
  const before = plain(path)
  assert(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= BigInt(FILE_LIMIT + TRAILER_LIMIT), 'CACHE_ASSET_BUDGET')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), 'CACHE_ASSET_CHANGED')
    const size = Number(before.size)
    const tail = readAt(fd, Math.min(size, TRAILER_LIMIT), Math.max(0, size - TRAILER_LIMIT))
    const start = tail.lastIndexOf(TRAILER)
    assert(start >= 0 && tail.subarray(-END.length).toString() === END, 'CACHE_MANIFEST_MISSING')
    const encoded = tail.subarray(start + Buffer.byteLength(TRAILER), tail.length - END.length).toString('ascii')
    assert(encoded.length > 0 && /^[A-Za-z0-9+/]*={0,2}$/u.test(encoded), 'CACHE_MANIFEST_ENCODING')
    const decoded = Buffer.from(encoded, 'base64')
    assert(decoded.length <= JSON_LIMIT && decoded.toString('base64') === encoded, 'CACHE_MANIFEST_ENCODING')
    const manifest = JSON.parse(decoded.toString('utf8'))
    assert.equal(json(manifest), decoded.toString('utf8'), 'CACHE_MANIFEST_NONCANONICAL')
    keys(manifest, ['schemaVersion', 'bindingSha256', 'versions', 'inputs', 'configInputs', 'output'])
    keys(manifest.output, ['bytes', 'sha256'])
    assert(manifest.schemaVersion === SCHEMA && typeof manifest.bindingSha256 === 'string' && /^[a-f0-9]{64}$/u.test(manifest.bindingSha256), 'CACHE_MANIFEST_SCHEMA')
    assert(Number.isSafeInteger(manifest.output.bytes) && manifest.output.bytes > 0 && manifest.output.bytes <= FILE_LIMIT
      && typeof manifest.output.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(manifest.output.sha256), 'CACHE_OUTPUT_RECORD')
    const payloadBytes = size - tail.length + start
    assert.equal(payloadBytes, manifest.output.bytes, 'CACHE_PAYLOAD_LENGTH')
    assert.equal(payloadBytes + trailer(manifest).length, size, 'CACHE_ASSET_LENGTH')
    assertIife(fd, payloadBytes)
    const buffer = Buffer.allocUnsafe(65536)
    const sha = createHash('sha256')
    const fullSha = createHash('sha256')
    let offset = 0
    while (offset < payloadBytes) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, payloadBytes - offset), offset)
      assert(count > 0, 'CACHE_ASSET_SHORT_READ')
      sha.update(buffer.subarray(0, count))
      fullSha.update(buffer.subarray(0, count))
      offset += count
    }
    assert.equal(sha.digest('hex'), manifest.output.sha256, 'CACHE_PAYLOAD_HASH')
    fullSha.update(trailer(manifest))
    assert.equal(identity(fstatSync(fd, { bigint: true })), identity(before), 'CACHE_ASSET_CHANGED')
    assert.equal(identity(plain(path)), identity(before), 'CACHE_ASSET_CHANGED')
    return { manifest, cacheBytes: size, cacheSha256: fullSha.digest('hex') }
  } finally { closeSync(fd) }
}

function publicOutputOnly(cache) {
  if (!existsSync(cache)) return
  assert(plain(cache).isDirectory(), 'CACHE_PUBLIC_DIRECTORY')
  const names = readdirSync(cache)
  assert(names.every(name => name === 'ts.worker.js'), 'CACHE_PUBLIC_EXTRA_FILES')
  if (names.length) {
    const asset = plain(join(cache, 'ts.worker.js'))
    assert(asset.isFile() && asset.nlink === 1n, 'CACHE_PUBLIC_FILE')
  }
}

export function checkWorkerCache(context, path = join(context.cache, 'ts.worker.js')) {
  try {
    publicOutputOnly(context.cache)
    const result = readAsset(path)
    const { manifest } = result
    assert.equal(manifest.bindingSha256, context.bindingSha256, 'CACHE_BINDING_DRIFT')
    assert.equal(json(manifest.versions), json(context.versions), 'CACHE_TOOL_VERSION_DRIFT')
    rows(context.root, manifest.inputs, context.monaco, context.entry)
    rows(context.root, manifest.configInputs, context.root, join(context.root, 'electron.vite.config.ts'))
    assert(manifest.configInputs.every(row => !inside(context.cache, resolve(context.root, row.path))
      && !inside(context.work, resolve(context.root, row.path))), 'CACHE_CONFIG_IN_TEMP')
    return { valid: true, ...result }
  } catch (error) {
    return { valid: false, reason: error.code === 'ENOENT' ? 'CACHE_MISSING' : error.message }
  }
}

function packageRoot(name, owner, root) {
  const req = createRequire(join(owner, 'package.json'))
  for (const modules of req.resolve.paths(name) ?? []) {
    const path = join(modules, name, 'package.json')
    if (!existsSync(path)) continue
    const directory = realpathSync.native(dirname(path))
    assert(inside(join(root, 'node_modules'), directory), 'BUILD_TOOL_OUTSIDE_PROJECT')
    const metadataFile = join(directory, 'package.json')
    assert(plain(metadataFile).size <= BigInt(JSON_LIMIT), 'BUILD_TOOL_METADATA_BUDGET')
    const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'))
    assert.equal(metadata.name, name, 'BUILD_TOOL_PACKAGE_NAME')
    assert(typeof metadata.version === 'string' && /^[0-9A-Za-z.+-]+$/u.test(metadata.version), 'BUILD_TOOL_VERSION')
    return { directory, metadata }
  }
  throw Object.assign(new Error('BUILD_TOOL_MISSING'), { code: 'MODULE_NOT_FOUND' })
}

export function electronTargetBinding(installedVersion, override) {
  assert(typeof installedVersion === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?$/u.test(installedVersion), 'ELECTRON_VERSION')
  assert(override === undefined || typeof override === 'string', 'ELECTRON_MAJOR_OVERRIDE')
  // Same truthy fallback as electron-vite; keep literal override keys (e.g. "039") distinct.
  const effectiveMajor = override || installedVersion.split('.')[0]
  assert(/^[0-9]+$/u.test(effectiveMajor) && Number.isSafeInteger(Number(effectiveMajor)), 'ELECTRON_MAJOR_VALUE')
  return { installedVersion, effectiveMajor }
}

function collectBinding(root) {
  root = resolve(root)
  assert(plain(root).isDirectory(), 'PROJECT_ROOT')
  const cache = join(root, 'src/renderer/public/.devhub-monaco-worker')
  const work = join(root, 'node_modules/.cache/devhub-monaco-worker')
  const packages = new Map()
  const files = new Set([SELF, join(dirname(SELF), 'ci-source-snapshot.mjs')])
  function add(name, owner, optional = false) {
    let found
    try { found = packageRoot(name, owner, root) }
    catch (error) { if (optional && error.code === 'MODULE_NOT_FOUND') return; throw error }
    const { directory, metadata } = found
    if (packages.has(directory)) return
    assert(packages.size < 512, 'BUILD_TOOL_PACKAGE_BUDGET')
    packages.set(directory, { name, version: metadata.version })
    function walk(path) {
      for (const item of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, item.name)
        assert(!item.isSymbolicLink(), 'BUILD_TOOL_LINK')
        if (item.isDirectory() && item.name !== 'node_modules') walk(child)
        else if (item.isFile() && (/\.(?:[cm]?js|json|node|exe|dll|wasm)$/u.test(item.name) || path.endsWith(`${sep}bin`))) files.add(child)
        assert(files.size <= 8192, 'BUILD_TOOL_FILE_BUDGET')
      }
    }
    walk(directory)
    for (const dependency of Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies, ...metadata.peerDependencies })) {
      add(dependency, directory, Boolean(metadata.optionalDependencies?.[dependency] || metadata.peerDependenciesMeta?.[dependency]?.optional))
    }
  }
  for (const name of ['electron-vite', '@vitejs/plugin-react']) add(name, root)
  const electronVite = packageRoot('electron-vite', root, root)
  // Resolve from the actual installed v5 getElectronMajorVer module, not the project's owner.
  const electronOwner = join(electronVite.directory, 'dist/chunks/lib-q6ns0vZr.js')
  assert(plain(electronOwner).isFile(), 'ELECTRON_TARGET_OWNER')
  const electronMetadata = realpathSync.native(createRequire(electronOwner).resolve('electron/package.json'))
  assert(inside(join(root, 'node_modules'), electronMetadata) && plain(electronMetadata).size <= BigInt(JSON_LIMIT), 'ELECTRON_METADATA_SCOPE_OR_SIZE')
  const electron = JSON.parse(readFileSync(electronMetadata, 'utf8'))
  assert.equal(electron.name, 'electron', 'ELECTRON_PACKAGE_NAME')
  const electronTarget = electronTargetBinding(electron.version, process.env.ELECTRON_MAJOR_VER)
  files.add(electronMetadata) // Metadata only: never traverse Electron's executable/DLL directory.
  const monaco = packageRoot('monaco-editor', root, root)
  files.add(join(monaco.directory, 'package.json'))
  const optional = []
  for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'electron.vite.config.ts', 'postcss.config.js', 'tailwind.config.js',
    ...readdirSync(root).filter(name => /^tsconfig.*\.json$/u.test(name))]) {
    const path = join(root, name)
    optional.push({ path: name, present: existsSync(path) })
    if (existsSync(path)) files.add(path)
  }
  for (const directory of [root, join(root, 'src/renderer')]) {
    for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
      const path = join(directory, name)
      optional.push({ path: relative(root, path).split(sep).join('/'), present: existsSync(path) })
      if (existsSync(path)) files.add(path)
    }
  }
  let total = 0
  const sourceRows = [...files].sort().map(path => {
    const row = record(root, path, 256 * 1024 * 1024)
    total += row.bytes
    assert(total <= 512 * 1024 * 1024, 'BUILD_TOOL_BYTES')
    return row
  })
  const versions = [...packages.values(), { name: 'electron', version: electronTarget.installedVersion }, { name: 'monaco-editor', version: monaco.metadata.version },
    { name: 'node', version: process.version }, { name: 'platform', version: `${process.platform}-${process.arch}` }]
    .sort((a, b) => json(a).localeCompare(json(b), 'en'))
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:VITE_|MAIN_VITE_|PRELOAD_VITE_|RENDERER_VITE_|NODE_OPTIONS$|NODE_PATH$)/u.test(name)).sort())
  const bindingSha256 = hash(json({ root, sourceRows, optional, versions, electronTarget, environmentSha256: hash(json(environment)), node: digestFile(process.execPath, 256 * 1024 * 1024) }))
  return { root, cache, work, monaco: monaco.directory, entry: join(monaco.directory, 'esm/vs/language/typescript/ts.worker.js'), bindingSha256, versions }
}

export function captureWorkerInputs({ root, monaco, entry, stage }) {
  const loaded = new Map()
  return {
    name: 'devhub-complete-monaco-worker-inputs', enforce: 'pre',
    load(id) {
      assert(isAbsolute(id) && !id.includes('\0') && !id.includes('?') && inside(monaco, id), 'WORKER_MODULE_OUTSIDE_MONACO')
      assert(loaded.size < 512 || loaded.has(id), 'WORKER_MODULE_BUDGET')
      loaded.set(id, record(root, id))
      return null
    },
    buildEnd(error) {
      if (error) return
      const ids = [...this.getModuleIds()]
      assert(ids.length > 0 && ids.length <= 512 && ids.some(id => same(resolve(id), entry)), 'WORKER_GRAPH_ENTRY')
      assert(ids.every(id => loaded.has(id)) && loaded.size === ids.length, 'WORKER_GRAPH_INCOMPLETE')
      const inputs = ids.map(id => loaded.get(id)).sort((a, b) => a.path < b.path ? -1 : 1)
      rows(root, inputs, monaco, entry)
      writeFileSync(join(stage, 'worker-inputs.json'), json(inputs), { flag: 'wx' })
    },
    generateBundle(options, bundle) {
      const chunks = Object.values(bundle).filter(item => item.type === 'chunk')
      assert(options.format === 'iife' && chunks.length === 1 && chunks[0].isEntry && !chunks[0].imports.length
        && !chunks[0].dynamicImports.length && !chunks[0].referencedFiles.length && !chunks[0].map, 'WORKER_NOT_SELF_CONTAINED_IIFE')
      assertRelativePath(chunks[0].fileName)
      writeFileSync(join(stage, 'worker-output.json'), json({ fileName: chunks[0].fileName }), { flag: 'wx' })
    }
  }
}

export function isolatedRenderer(renderer, options) {
  const previous = renderer.worker?.plugins
  return { ...renderer, root: options.probe,
    build: { ...renderer.build, rollupOptions: { ...renderer.build?.rollupOptions, input: { index: join(options.probe, 'index.html') } } },
    worker: { ...renderer.worker, plugins: () => [previous ? previous() : [], captureWorkerInputs(options)] }
  }
}

export function captureConfigInputs(root, dependencies, stage) {
  return [...new Set([join(root, 'electron.vite.config.ts'), ...dependencies].map(path => resolve(path)))]
    .filter(path => !inside(stage, path)).map(path => record(root, path)).sort((a, b) => a.path < b.path ? -1 : 1)
}

async function generateWorker(context, stage) {
  const probe = join(stage, 'probe')
  mkdirSync(probe)
  writeFileSync(join(probe, 'index.html'), '<!doctype html>\n<script type="module">\nimport TSWorker from ' +
    json('/@fs/' + context.entry.replaceAll('\\', '/') + '?worker') + '\nglobalThis.__DEVHUB_PREPARED_TS_WORKER__ = TSWorker\n</script>\n', { flag: 'wx' })
  const selector = join(stage, 'only-monaco-worker.mjs')
  // A variable import stays external to the config bundle and reuses this evaluated module.
  writeFileSync(selector, 'import original from ' + json(join(context.root, 'electron.vite.config.ts').replaceAll('\\', '/')) + '\n' +
    'const preparationModule = ' + json(pathToFileURL(SELF).href) + '\n' +
    'const { isolatedRenderer } = await import(preparationModule)\nexport default { renderer: isolatedRenderer(original.renderer, ' +
    json({ root: context.root, monaco: context.monaco, entry: context.entry, stage, probe }) + ') }\n', { flag: 'wx' })
  const req = createRequire(join(context.root, 'package.json'))
  const electronVite = await import(pathToFileURL(req.resolve('electron-vite')))
  process.env.NODE_ENV_ELECTRON_VITE = 'production'
  const resolved = await electronVite.resolveConfig({ configFile: selector, root: context.root, build: { outDir: join(stage, 'out') } }, 'build', 'production')
  assert(resolved.config?.renderer && Object.keys(resolved.config).length === 1, 'WORKER_RENDERER_ONLY')
  const renderer = resolved.config.renderer
  if (renderer.build?.watch) renderer.build.watch = null // Same production behavior as electron-vite.build.
  const configInputs = captureConfigInputs(context.root, resolved.configFileDependencies, stage)
  const vite = await import(pathToFileURL(req.resolve('vite')))
  await vite.build(renderer)
  const inputs = JSON.parse(readFileSync(join(stage, 'worker-inputs.json'), 'utf8'))
  const output = JSON.parse(readFileSync(join(stage, 'worker-output.json'), 'utf8'))
  keys(output, ['fileName'])
  assertRelativePath(output.fileName)
  return { payload: join(stage, 'out/renderer', output.fileName), inputs, configInputs }
}

export async function prepareWorkerCache(context, generate, refreshContext, publish = renameSync) {
  const { root, cache, work } = context
  assert(same(cache, join(root, 'src/renderer/public/.devhub-monaco-worker')), 'CACHE_DIRECTORY_SCOPE')
  assert(same(work, join(root, 'node_modules/.cache/devhub-monaco-worker')), 'CACHE_WORK_SCOPE')
  assert(plain(join(root, 'src/renderer')).isDirectory(), 'CACHE_RENDERER_PARENT')
  if (!existsSync(dirname(cache))) mkdirSync(dirname(cache))
  assert(plain(dirname(cache)).isDirectory(), 'CACHE_PARENT')
  if (!existsSync(cache)) mkdirSync(cache)
  assert(plain(cache).isDirectory(), 'CACHE_DIRECTORY')
  publicOutputOnly(cache)
  assert(plain(join(root, 'node_modules')).isDirectory(), 'CACHE_MODULES_PARENT')
  if (!existsSync(dirname(work))) mkdirSync(dirname(work))
  assert(plain(dirname(work)).isDirectory(), 'CACHE_WORK_PARENT')
  if (!existsSync(work)) mkdirSync(work)
  assert(plain(work).isDirectory() && plain(work).dev === plain(cache).dev, 'CACHE_WORK_SAME_VOLUME')
  const lock = join(work, '.prepare.lock')
  let fd
  try { fd = openSync(lock, 'wx') }
  catch (error) { if (error.code === 'EEXIST') throw new Error('CACHE_BUSY: another preparation or retained interrupted lock'); throw error }
  let lockIdentity, stage, stageIdentity, previous, previousSha256, failure, result, published = false
  try {
    lockIdentity = identity(fstatSync(fd, { bigint: true }))
    const hit = checkWorkerCache(context)
    if (hit.valid) result = { ...hit, hit: true }
    else {
      console.error(`[prepare-monaco-worker] ${hit.reason}; generating a fresh complete worker`)
      // Windows mkdtemp has a legacy MAX_PATH limit even when ordinary file APIs support this path.
      const newStage = join(work, `.stage-${randomUUID()}`)
      mkdirSync(newStage) // Exclusive creation: never adopt or clean up an existing directory.
      stage = newStage
      stageIdentity = [plain(stage).dev, plain(stage).ino].map(String).join(':')
      const built = await generate(context, stage)
      assert(inside(stage, resolve(built.payload)), 'CACHE_PAYLOAD_SCOPE')
      const output = digestFile(built.payload)
      assert(output.bytes > 0, 'CACHE_EMPTY_WORKER')
      rows(root, built.inputs, context.monaco, context.entry)
      rows(root, built.configInputs, root, join(root, 'electron.vite.config.ts'))
      assert.equal(refreshContext().bindingSha256, context.bindingSha256, 'CACHE_BINDING_CHANGED_DURING_BUILD')
      const manifest = { schemaVersion: SCHEMA, bindingSha256: context.bindingSha256, versions: context.versions,
        inputs: built.inputs, configInputs: built.configInputs, output }
      const candidate = join(stage, 'ts.worker.js')
      copyFileSync(built.payload, candidate, constants.COPYFILE_EXCL)
      appendFileSync(candidate, trailer(manifest))
      const flush = openSync(candidate, 'r+')
      try { fsyncSync(flush) } finally { closeSync(flush) }
      const checked = checkWorkerCache(context, candidate)
      assert(checked.valid, checked.reason)
      const target = join(cache, 'ts.worker.js')
      if (existsSync(target)) {
        assert(plain(target).isFile() && plain(target).nlink === 1n, 'CACHE_TARGET_KIND')
        previousSha256 = digestFile(target, FILE_LIMIT + TRAILER_LIMIT).sha256
        const backup = join(work, `.previous-${basename(stage)}.js`)
        copyFileSync(target, backup, constants.COPYFILE_EXCL)
        assert(digestFile(backup, FILE_LIMIT + TRAILER_LIMIT).sha256 === previousSha256
          && digestFile(target, FILE_LIMIT + TRAILER_LIMIT).sha256 === previousSha256, 'CACHE_PREVIOUS_CHANGED')
        previous = backup
      }
      publish(candidate, target)
      published = true
      publicOutputOnly(cache)
      result = { ...checked, hit: false }
    }
  } catch (error) { failure = error }
  finally {
    const errors = []
    if (stage) {
      try {
        const state = plain(stage)
        assert(inside(work, stage) && state.isDirectory() && [state.dev, state.ino].map(String).join(':') === stageIdentity, 'CACHE_STAGE_SCOPE')
        rmSync(stage, { recursive: true })
      }
      catch (error) { errors.push(error) }
    }
    try { closeSync(fd) } catch (error) { errors.push(error) }
    try { assert.equal(identity(plain(lock)), lockIdentity, 'CACHE_LOCK_REPLACED'); unlinkSync(lock) }
    catch (error) { errors.push(error) }
    if (previous && !failure && !errors.length) {
      try { assert.equal(digestFile(previous, FILE_LIMIT + TRAILER_LIMIT).sha256, previousSha256, 'CACHE_PREVIOUS_CHANGED'); unlinkSync(previous); previous = undefined }
      catch (error) { errors.push(error) }
    }
    if (errors.length) failure = new AggregateError(failure ? [failure, ...errors] : errors, 'CACHE_CLEANUP_FAILED')
  }
  if (failure) {
    failure.published = published
    failure.previousCache = previous ? relative(root, previous).split(sep).join('/') : null
    failure.previousCacheSha256 = previous ? previousSha256 : null
    throw failure
  }
  return result
}

export async function prepareMonacoWorker({ projectRoot = resolve(dirname(SELF), '..'), check = false } = {}) {
  const context = collectBinding(projectRoot)
  if (check) {
    if (existsSync(context.work)) assert(plain(context.work).isDirectory(), 'CACHE_WORK_DIRECTORY')
    assert(!existsSync(join(context.work, '.prepare.lock')), 'CACHE_BUSY')
    const result = checkWorkerCache(context)
    assert(result.valid, result.reason)
    return { ...result, hit: true }
  }
  return prepareWorkerCache(context, generateWorker, () => collectBinding(projectRoot))
}

async function main() {
  const args = process.argv.slice(2)
  assert(args.length === 0 || args.length === 1 && args[0] === '--check', 'Usage: prepare-monaco-worker.mjs [--check]')
  process.env.GOMAXPROCS = '1'
  const result = await prepareMonacoWorker({ check: args[0] === '--check' })
  console.log(json({ cacheFile: 'src/renderer/public/.devhub-monaco-worker/ts.worker.js', hit: result.hit,
    payloadBytes: result.manifest.output.bytes, payloadSha256: result.manifest.output.sha256,
    cacheBytes: result.cacheBytes, cacheSha256: result.cacheSha256, inputFiles: result.manifest.inputs.length,
    bindingSha256: result.manifest.bindingSha256 }))
}

if (process.argv[1] && same(resolve(process.argv[1]), SELF)) {
  main().catch(error => {
    console.error(`[prepare-monaco-worker] ${json({ error: error.message, published: error.published ?? false,
      previousCache: error.previousCache ?? null, previousCacheSha256: error.previousCacheSha256 ?? null })}`)
    process.exitCode = 1
  })
}
