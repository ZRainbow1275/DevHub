import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const here = fileURLToPath(new URL('.', import.meta.url))
const project = resolve(here, '../..')
const outDir = resolve('E:/DevHub-WebView2-contrast-20261127-r1/renderer-r1')
assert.deepEqual(process.argv.slice(2), ['--appearance-contrast-only'])
assert.equal(resolve(process.cwd()), project)
assert(!existsSync(outDir))
await build({
  root: here,
  base: './',
  configFile: false,
  publicDir: false,
  plugins: [react()],
  resolve: { alias: { '@shared': resolve(project, 'src/shared') } },
  css: { postcss: project },
  build: { outDir, emptyOutDir: false, sourcemap: false },
})
