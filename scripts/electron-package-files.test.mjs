import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const fromBuilder = createRequire(require.resolve('electron-builder/package.json'))
const { getMainFileMatchers, getNodeModuleFileMatcher } = fromBuilder('app-builder-lib/out/fileMatcher.js')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { build } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const destination = join(root, build.directories.output)
const packager = {
  config: build,
  projectDir: root,
  buildResourcesDir: 'build',
  debugLogger: { isEnabled: false }
}
const expand = value => value
const dependencyMatcher = getNodeModuleFileMatcher(root, destination, expand, build.win, packager)
const [appMatcher] = getMainFileMatchers(root, destination, expand, build.win, { info: packager }, destination, false)
const dependencyFilter = dependencyMatcher.isEmpty() ? () => true : dependencyMatcher.createFilter()
const appFilter = appMatcher.createFilter()

function includesDependency(relativePath, directory = false) {
  const file = join(...relativePath.split('/'))
  return dependencyFilter(join(root, file), { moduleFullFilePath: file, isDirectory: () => directory })
}

test('Windows package omits dependency debug maps and the unused Monaco distributions', () => {
  for (const file of [
    '@tabler/icons-react/dist/cjs/tabler-icons-react.cjs.map',
    'lucide-react/dist/cjs/lucide-react.js.map',
    'motion-dom/dist/es/frame.mjs.map',
    'monaco-editor/esm/vs/editor/editor.main.css.map',
    'monaco-editor/dev/vs/loader.js',
    'monaco-editor/min/vs/editor/editor.main.js',
    'monaco-editor/min-maps/vs/editor/editor.main.js.map'
  ]) assert.equal(includesDependency(`node_modules/${file}`), false, file)

  for (const folder of ['dev', 'min', 'min-maps']) {
    assert.equal(includesDependency(`node_modules/monaco-editor/${folder}`, true), false, folder)
  }
})

test('retains runtime dependencies, notices, and Vite-built editor assets', () => {
  for (const file of [
    'monaco-editor/esm/vs/editor/editor.main.js',
    'monaco-editor/LICENSE',
    'monaco-editor/ThirdPartyNotices.txt',
    'better-sqlite3/build/Release/better_sqlite3.node',
    'koffi/build/koffi/win32_x64/koffi.node',
    // Electron Builder auto-unpacks these dependencies; keep their sidecars intact.
    'extract-file-icon/dist/index.js.map',
    'node-pty/lib/index.js.map',
    'node-window-manager/dist/index.js.map',
    'package-with-data/assets/counter.map'
  ]) assert.equal(includesDependency(`node_modules/${file}`), true, file)

  for (const file of [
    'package.json',
    'out/main/index.js',
    'out/preload/index.cjs',
    'out/renderer/.devhub-monaco-worker/ts.worker.js',
    'out/renderer/assets/editor.main-compiled.js',
    'resources/icon.ico',
    'sbom.cyclonedx.json'
  ]) assert.equal(appFilter(join(root, file), { isDirectory: () => false }), true, file)
})

test('ships bundled icons without the duplicate icon libraries', () => {
  for (const [packageName, payload, notice] of [
    ['@heroicons/react', '24/outline/BellIcon.js', 'LICENSE'],
    ['@icons-pack/react-simple-icons', 'icons/SiGithub.mjs', 'LICENSE'],
    ['@tabler/icons', 'icons/outline/terminal.svg', 'LICENSE'],
    ['@tabler/icons-react', 'dist/cjs/tabler-icons-react.cjs', 'LICENSE'],
    ['lucide-react', 'dist/esm/icons/check.mjs', 'LICENSE'],
    ['simple-icons', 'index.mjs', 'DISCLAIMER.md']
  ]) {
    const prefix = `node_modules/${packageName}`
    assert.equal(includesDependency(`${prefix}/${payload}`), false, packageName)
    assert.equal(includesDependency(`${prefix}/package.json`), true, packageName)
    assert.equal(includesDependency(`${prefix}/${notice}`), true, packageName)
  }
  assert.equal(includesDependency('node_modules/simple-icons/LICENSE.md'), true)
  // Simple Icons links its per-icon license and brand guidelines from DISCLAIMER.md.
  assert.equal(includesDependency('node_modules/simple-icons/data', true), true)
  assert.equal(includesDependency('node_modules/simple-icons/data/simple-icons.json'), true)
})
