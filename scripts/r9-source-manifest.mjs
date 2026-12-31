import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

const SOURCE_DIRS = ['src', 'scripts', 'e2e', 'patches']
const ROOT_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'electron.vite.config.ts',
  'eslint.config.js',
  'postcss.config.js',
  'tailwind.config.js',
  'vitest.config.ts',
  'playwright.config.ts',
  'tsconfig.json',
  'tsconfig.node.json'
]

function collectRegularFiles(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) collectRegularFiles(path, files)
    else if (entry.isFile() && lstatSync(path).nlink === 1) files.push(path)
  }
}

export function buildR9SourceManifest(repoRoot) {
  const root = resolve(repoRoot)
  const files = []
  for (const dir of SOURCE_DIRS) collectRegularFiles(join(root, dir), files)
  for (const file of ROOT_FILES) files.push(join(root, file))

  const entries = files
    .map(file => {
      const bytes = readFileSync(file)
      return {
        path: relative(root, file).replaceAll('\\', '/'),
        sizeBytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    })
    .sort((left, right) => left.path.localeCompare(right.path))
  const sha256 = createHash('sha256')
  for (const entry of entries) sha256.update(`${entry.path}\0${entry.sizeBytes}\0${entry.sha256}\n`)

  return {
    schemaVersion: 'devhub-r9-source-manifest-v1',
    scope: [...SOURCE_DIRS, ...ROOT_FILES.map(file => basename(file))],
    fileCount: entries.length,
    sha256: sha256.digest('hex'),
    entries
  }
}
