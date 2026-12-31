#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import electronPath from 'electron'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vitestEntry = resolve(projectRoot, 'node_modules', 'vitest', 'vitest.mjs')
const vitestArgs = process.argv.slice(2)
if (vitestArgs[0] === '--') {
  vitestArgs.shift()
}

const child = spawn(electronPath, [vitestEntry, ...vitestArgs], {
  cwd: projectRoot,
  env: {
    ...process.env,
    DEVHUB_VITEST_HOST_NODE_EXECUTABLE: process.execPath,
    ELECTRON_RUN_AS_NODE: '1'
  },
  stdio: 'inherit',
  windowsHide: true
})

child.once('error', (error) => {
  console.error(`[DevHub][Vitest] Failed to start with the Electron native ABI: ${error.message}`)
  process.exitCode = 1
})

child.once('exit', (code, signal) => {
  if (signal) {
    console.error(`[DevHub][Vitest] Exited from signal ${signal}`)
  }
  process.exitCode = code ?? 1
})
